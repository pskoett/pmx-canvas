import { createHash, randomBytes } from 'node:crypto';
import { agentTaskPrompt, type AgentTask } from '../src/server/agent-launch.js';
import { OperationError } from '../src/server/operations/types.js';
import type { writerStore } from './writers.js';

const CLAIM_SECONDS = 15 * 60;
const OPEN_CLAIMS_PER_PERSON = 5;
const LAUNCHES_KEPT = 200;
const digest = (code: string) => createHash('sha256').update(code).digest('hex');

export interface HostedLaunch {
  writer: string;
  sponsor: string;
  boardId: string;
  startedBy: string;
  startedAt: string;
  status: 'waiting' | 'connected' | 'expired';
}

/**
 * Hosted agents run on the Amp account of the person who starts them: the Box
 * only fills ampcode.com's composer for them and never holds an Amp credential.
 * The prompt carries a single-use claim that becomes a writer token sponsored by
 * that same person, so every MCP call is checked against their own live grants.
 */
export function agentLaunches(
  writers: ReturnType<typeof writerStore>,
  origin: string,
  canRead: (sponsor: string, boardId: string) => boolean,
  /** The sponsor's current agent-policy generation; null while their agents are not allowed. */
  generation: (sponsor: string) => string | null,
) {
  const claims = new Map<string, { writer: string; sponsor: string; expires: number }>();
  const launches = new Map<string, HostedLaunch>();
  const sweep = (now = Date.now()) => {
    for (const [key, claim] of claims)
      if (claim.expires <= now) {
        claims.delete(key);
        const launch = launches.get(claim.writer);
        if (launch?.status === 'waiting') launch.status = 'expired';
      }
    // Maps keep insertion order: drop the oldest launches beyond the cap.
    for (const writer of launches.keys()) {
      if (launches.size <= LAUNCHES_KEPT) break;
      launches.delete(writer);
    }
  };
  return {
    start(sponsor: string, displayName: string, role: string, task: AgentTask) {
      sweep();
      if ([...claims.values()].filter((claim) => claim.sponsor === sponsor).length >= OPEN_CLAIMS_PER_PERSON)
        throw new OperationError('Too many agents waiting to connect. Send or let expire the ones you started.', 409);
      const code = randomBytes(24).toString('base64url');
      const writer = `amp-${randomBytes(4).toString('hex')}`;
      claims.set(digest(code), { writer, sponsor, expires: Date.now() + CLAIM_SECONDS * 1000 });
      const launch: HostedLaunch = {
        writer,
        sponsor,
        boardId: task.boardId,
        startedBy: displayName,
        startedAt: new Date().toISOString(),
        status: 'waiting',
      };
      launches.set(writer, launch);
      const mcp = `${origin}/mcp?board=${encodeURIComponent(task.boardId)}`;
      const connection = `Connect to the board first. This single-use code expires in 15 minutes:
(umask 077; curl -sS -o "$HOME/.pmx-${writer}.json" -w '%{http_code}\\n' -X POST ${origin}/agent/claim -H 'content-type: application/json' -d '{"code":"${code}"}')
Run it exactly as written: it saves {"access_token","mcp_url"} to that file and prints only the HTTP status (201 when it worked). Never print the file or the token, or paste them into chat; read the token from the file into each request's "Authorization: Bearer <token>" header.
The token acts as ${displayName} with their ${role} access to this board, checked on every call. Calls beyond that role are refused: do not try to work around them.
The board is a stateless MCP server over HTTP at ${mcp}. POST one JSON-RPC request per call with the headers Content-Type: application/json and Accept: application/json, text/event-stream. Start with {"jsonrpc":"2.0","id":1,"method":"tools/list"}, then use tools/call, for example {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"canvas_get_layout","arguments":{}}}.
Verify the layout belongs to board ${task.boardId}. Use canvas_help before canvas_edit_board and expectedBoardId on writes. This fixed writer connection uses no OAuth session keys. For media use canvas_upload_file; keep upload links private. Never substitute a local board.
Your board label is ${writer}; changes you make appear on the board under it, started by ${displayName}.
Steering: ${displayName} can steer you from the board. Between steps, call canvas_steering {"action":"claim"}, act on each message, then call canvas_steering {"action":"mark","id":"<id>"}. When the task is done, keep waiting with canvas_steering {"action":"claim","timeoutMs":60000} for up to 10 minutes and act on what arrives, then delete $HOME/.pmx-${writer}.json and end. Claim again at the start of any later turn.`;
      const prompt = agentTaskPrompt(task, connection);
      return { launch, launchUrl: `https://ampcode.com/new?prompt=${encodeURIComponent(prompt)}`, prompt };
    },
    /** Exchange a claim once. The token inherits the sponsor's grants at each call, never a copy. */
    claim(code: unknown) {
      sweep();
      if (typeof code !== 'string') return null;
      const key = digest(code);
      const claim = claims.get(key);
      if (!claim) return null;
      claims.delete(key);
      const launch = launches.get(claim.writer);
      // The starter may have lost the board since; never mint a token for a board they cannot read.
      const current = generation(claim.sponsor);
      if (!launch || !current || !canRead(claim.sponsor, launch.boardId)) return null;
      let token: string;
      try {
        token = writers.issue(claim.writer, claim.sponsor, current);
      } catch {
        return null;
      }
      launch.status = 'connected';
      const board = launch.boardId;
      return {
        launch,
        response: {
          access_token: token,
          token_type: 'Bearer',
          mcp_url: `${origin}/mcp?board=${encodeURIComponent(board)}`,
          writer: claim.writer,
        },
      };
    },
    list(boardId: string): HostedLaunch[] {
      sweep();
      return [...launches.values()].filter((launch) => launch.boardId === boardId).reverse();
    },
  };
}
