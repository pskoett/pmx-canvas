import { Database } from 'bun:sqlite';
import { createHash, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  PRESENCE_ACTIVITY_TTL_MS,
  PRESENCE_TOOLING_SETTLE_MS,
  type BoardCursor,
  type CursorPoint,
  type CursorTrail,
} from '../src/shared/agent-presence.js';
import { strokeTrail } from '../src/shared/annotation-stroke.js';
import { canvasState } from '../src/server/canvas-state.js';
import { OperationError } from '../src/server/operations/types.js';
import { peerMessages } from '../src/server/peer-messages.js';
import type { boardGrants } from './grants.js';
import { sharedBoard, type SharedSnapshot } from './shared-board.js';
import type { BoardActivity } from './mcp.js';
import { clients, clientName, copilotLauncher, isClaude, type ClientName } from './oauth/clients.js';

export const steeringWaitMs = 900_000;
const roles = ['read', 'comment', 'edit'] as const;
type Role = (typeof roles)[number];
const start = z.strictObject({
  boardId: z.string().min(1),
  provider: z.enum(clients.map((c) => c.name)),
  requestId: z.uuid(),
  instruction: z.string().trim().min(1).max(4000),
  scope: z.enum(['selected', 'pinned', 'board']),
  selectedNodeIds: z.array(z.string().min(1)).max(100),
  connectionId: z.string().min(1),
});
// People address an agent by name on a board; only the server knows its sessions.
const steer = z.strictObject({
  boardId: z.string().min(1),
  provider: start.shape.provider,
  message: z.string().trim().min(1).max(4000),
  requestId: z.uuid(),
});
const confirmation = z.strictObject({
  boardId: start.shape.boardId,
  provider: start.shape.provider,
  sessions: z
    .array(
      z.strictObject({
        sessionId: z.string(),
        state: z.enum(['waiting', 'connected', 'idle']),
        unread: z.array(z.uuid()),
      }),
    )
    .min(1),
});
type Session = {
  id: string;
  board: string;
  subject: string;
  provider: ClientName;
  epoch: string;
  generation: string;
  instruction: string;
  selection: string;
  connection: string | null;
  state: 'waiting' | 'connected' | 'ended' | 'revoked' | 'expired';
  created: number;
  seen: number | null;
  request: string;
  body: string;
  cursor_trail: string | null;
  message_key: string | null;
};
const deny = (): never => {
  throw new OperationError('Session unavailable.', 403);
};
export function boardSessions(
  directory: string,
  grants: ReturnType<typeof boardGrants>,
  owner: string,
  namespace: string | string[],
  origin: string,
) {
  const db = new Database(join(directory, 'grants.sqlite'));
  // Group live agents without exposing an account identifier across boards or past receipts.
  const salt = crypto.randomUUID();
  const starterKey = (s: Session) =>
    createHash('sha256')
      .update(JSON.stringify([salt, s.board, s.subject]))
      .digest('base64url');
  db.exec('PRAGMA busy_timeout=1000');
  db.exec(`CREATE TABLE IF NOT EXISTS board_sessions(id TEXT PRIMARY KEY,board TEXT NOT NULL,subject TEXT NOT NULL,provider TEXT NOT NULL,epoch TEXT NOT NULL,generation TEXT NOT NULL,instruction TEXT NOT NULL,selection TEXT NOT NULL,connection TEXT,state TEXT NOT NULL,created INTEGER NOT NULL,seen INTEGER,request TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(subject,request)) STRICT;
    CREATE TABLE IF NOT EXISTS session_inbox(id TEXT PRIMARY KEY,session TEXT NOT NULL,request TEXT NOT NULL,message TEXT NOT NULL,lease INTEGER,acked INTEGER,UNIQUE(session,request)) STRICT;
    CREATE TABLE IF NOT EXISTS session_touches(session TEXT NOT NULL,node TEXT NOT NULL,kind TEXT NOT NULL,stamp INTEGER NOT NULL,PRIMARY KEY(session,node,kind)) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_board ON board_sessions(board,created);`);
  if (!db.query("SELECT 1 FROM pragma_table_info('session_touches') WHERE name='title'").get())
    db.exec('ALTER TABLE session_touches ADD COLUMN title TEXT');
  if (!db.query("SELECT 1 FROM pragma_table_info('board_sessions') WHERE name='cursor_trail'").get())
    db.exec('ALTER TABLE board_sessions ADD COLUMN cursor_trail TEXT');
  if (!db.query("SELECT 1 FROM pragma_table_info('board_sessions') WHERE name='message_key'").get())
    db.exec('ALTER TABLE board_sessions ADD COLUMN message_key TEXT');
  const since = Date.now();
  // Only a live HTTP claim counts. Never persist a listener across a disconnect or restart.
  const listeners = new Map<string, { wake: AbortController; timeoutMs: number }>();
  const changes = new Map<string, { version: string; wake: AbortController }>();
  function changed(board: string) {
    changes.get(board)?.wake.abort();
    changes.set(board, { version: crypto.randomUUID(), wake: new AbortController() });
  }
  const idle = (s: Session) => !listeners.has(s.id) && (!s.seen || s.seen < since || Date.now() - s.seen > 60000);
  const role = (s: string, b: string): Role | null => (s === owner ? 'edit' : grants.permission(s, b));
  const epoch = (s: string, b: string) => (s === owner ? 'owner' : grants.historyWindow(s, b)?.epoch);
  const row = (id: string) => db.query<Session, [string]>('SELECT * FROM board_sessions WHERE id=?').get(id) ?? deny();
  const connected = (id: string) => grants.connection(id, namespace, owner) ?? deny();
  const keyHash = (key: string) => createHash('sha256').update(key).digest();
  // Board viewers see session IDs, so a mailbox needs a proof only its agent holds: the
  // handoff's join-once messageKey or a direct session's threadKey. The default direct session
  // is shared by every agent on a connection and cannot message. This callback runs inside the
  // mailbox's IMMEDIATE transaction; it writes only through this connection and only reads grants.
  const peers = peerMessages(db, (board) =>
    db
      .query<Session, [string]>(
        "SELECT * FROM board_sessions WHERE board=? AND state='connected' AND (message_key IS NOT NULL OR (body='' AND request LIKE '[%')) ORDER BY created,id",
      )
      .all(board)
      .filter((s) => refresh(s).state === 'connected')
      .map((s) => ({
        id: s.id,
        label: s.provider,
        owner: s.subject,
        starterLabel: grants.profile(s.subject).label,
        canShare: role(s.subject, board) === 'edit',
        visible: (card: string) => !!sharedBoard(s.subject, owner, grants, board, true).readCard(card),
      })),
  );
  // Enforce retention even on a quiet server with no inbox reads.
  peers.prune();
  const retention = setInterval(peers.prune, 60_000);
  retention.unref();
  function refresh(s: Session) {
    if (s.state !== 'waiting' && s.state !== 'connected') return s;
    const p = grants.policy(s.subject);
    if (
      !p.enabled ||
      p.version !== s.generation ||
      !role(s.subject, s.board) ||
      epoch(s.subject, s.board) !== s.epoch ||
      (s.connection && !grants.connection(s.connection, namespace, owner))
    )
      s.state = 'revoked';
    else if (Date.now() - (s.seen ?? s.created) > (s.state === 'waiting' ? 900000 : 86400000)) s.state = 'expired';
    if (s.state === 'revoked' || s.state === 'expired') {
      db.query('UPDATE board_sessions SET state=? WHERE id=?').run(s.state, s.id);
      peers.end(s.id);
    }
    return s;
  }
  function access(id: string, connection: string, join = false) {
    const c = connected(connection),
      client = clientName(c.client) ?? deny(),
      s = refresh(row(id)),
      joining = join && s.state === 'waiting';
    if (
      s.subject !== c.subject ||
      !(joining || s.state === 'connected') ||
      ((s.connection !== connection || s.provider !== client) && !(joining && isClaude(client) && isClaude(s.provider)))
    )
      deny();
    if (joining) {
      // The first of the starter's Claude connections to join owns the session from then on.
      db.query("UPDATE board_sessions SET state='connected',connection=?,provider=? WHERE id=?").run(
        connection,
        client,
        s.id,
      );
      s.connection = connection;
      s.provider = client;
    }
    const effective = role(s.subject, s.board)!;
    return { s, effective, view: sharedBoard(s.subject, owner, grants, s.board, s.body !== '') };
  }
  /** Every session one person's agent has opened on one board. */
  const siblings = (board: string, subject: string, provider: string) =>
    db
      .query<Session, [string, string, string]>(
        'SELECT * FROM board_sessions WHERE board=? AND subject=? AND provider=? ORDER BY seen DESC,rowid DESC',
      )
      .all(board, subject, provider)
      .map(refresh);
  /**
   * An instruction is addressed to the agent, not to the session picked for it. A session takes
   * what was never handed out from one that went quiet before this one started (a restart) or has
   * been silent for five minutes. Ending a session or revoking its grant closes its queue for good.
   */
  const leftFor = (s: Pick<Session, 'board' | 'subject' | 'provider' | 'epoch' | 'generation' | 'created'>) =>
    siblings(s.board, s.subject, s.provider).filter((old) => {
      if (old.epoch !== s.epoch || old.generation !== s.generation) return false;
      const seen = old.seen ?? 0;
      const quiet = Date.now() - seen;
      return old.state === 'connected' && idle(old) && (s.created > seen || quiet > PRESENCE_ACTIVITY_TTL_MS);
    });
  const unread = (id: string) =>
    db
      .query<{ n: number }, [string]>(
        'SELECT count(*) AS n FROM session_inbox WHERE session=? AND lease IS NULL AND acked IS NULL',
      )
      .get(id)!.n;
  function takeOver(s: Session) {
    for (const old of leftFor(s))
      if (old.id !== s.id)
        db.query('UPDATE session_inbox SET session=? WHERE session=? AND lease IS NULL AND acked IS NULL').run(
          s.id,
          old.id,
        );
  }
  function closeSession(id: string) {
    db.query("UPDATE board_sessions SET state='ended' WHERE id=?").run(id);
    listeners.get(id)?.wake.abort();
    peers.end(id);
  }
  function contact(id: string) {
    db.query('UPDATE board_sessions SET seen=? WHERE id=?').run(Date.now(), id);
  }
  function activity(
    s: Session,
    kind: 'read' | 'edit' | 'comment' | 'delete',
    node = '',
    title?: string,
    trail?: CursorTrail,
    spatial = true,
  ) {
    const stamp = Date.now();
    // Keep one latest target, independent of session heartbeats and receipt upserts.
    if (spatial && (node || trail || kind === 'comment')) {
      const action =
        kind === 'edit' && trail?.annotationId
          ? 'Drawing'
          : kind === 'edit' && trail?.edgeId
            ? 'Connecting'
            : ({ read: 'Reading', edit: 'Editing', delete: 'Deleting', comment: 'Commenting' } as const)[kind];
      db.query('UPDATE board_sessions SET cursor_trail=? WHERE id=?').run(
        JSON.stringify({ stamp, node, action, trail }),
        s.id,
      );
    }
    db.query(
      'INSERT INTO session_touches(session,node,kind,stamp,title) VALUES(?,?,?,?,?) ON CONFLICT(session,node,kind) DO UPDATE SET stamp=excluded.stamp,title=coalesce(excluded.title,title)',
    ).run(s.id, node, kind, stamp, title ?? null);
    changed(s.board);
  }
  const followUp =
    'Report the result and leave the session open. Unless your person asks you to stop, listen for follow-ups until End: call canvas_steering with action claim, the same sessionId and timeoutMs 900000. If the client or gateway times out on that long call, switch to timeoutMs 45000 for the rest of this session. Handle each instruction within scope and mark its ID. Repeat after an empty result or after handling messages, one wait at a time. Stop on End, cancellation, lost access, a short-call timeout or any other error. Never reopen the session to keep listening.';
  function handoff(s: Session) {
    const prompt = `Use your personal PMX Canvas MCP connection at ${origin}/mcp. Read skill://working-on-canvas/SKILL.md if available. Generate a private messageKey UUID. Call canvas_session with action join and sessionId ${s.id}. Pass messageKey on that first join and retries; keep it for canvas_messages. Check the returned board, role and scope. Stay within the selection for selected or pinned tasks. Visible tools do not grant access. Pass that sessionId on every board tool, including uploads, imports and attachment reads. Never fall back to another board or connection. Between steps check canvas_steering, then canvas_messages claim. ${followUp} Call canvas_session with action end only when they ask you to end it, and only report it closed if it returns ok: true.`;
    return {
      prompt,
      ...(s.provider === 'Amp' ? { url: `https://ampcode.com/new?${new URLSearchParams({ prompt })}` } : {}),
      ...(s.provider === 'GitHub Copilot'
        ? { url: copilotLauncher(`ghapp://session/new?prompt=${encodeURIComponent(prompt)}`) }
        : {}),
    };
  }
  // For the starter only: their own agents go by name, another person's carries its starter.
  // Agents see routes alone; this browser projection never reaches MCP.
  function transcript(s: Session, titles: Map<string, string>) {
    const { mode, messages } = peers.view(s.board, s.id);
    const own = new Set(
      db
        .query<{ route: string }, [string, string]>(
          'SELECT r.route FROM peer_routes r JOIN board_sessions b ON b.id=r.session WHERE r.board=? AND b.subject=?',
        )
        .all(s.board, s.subject)
        .map((r) => r.route),
    );
    const party = ({ id, label, starterLabel }: { id: string; label: string; starterLabel?: string }) => ({
      label,
      ...(starterLabel && !own.has(id) && { starterLabel }),
    });
    return {
      mode,
      messages: messages.map(({ from, to, ...m }) => ({
        ...m,
        from: party(from),
        to: party(to),
        ...(m.cardId ? { cardTitle: titles.get(m.cardId) ?? 'Removed card' } : {}),
      })),
    };
  }
  function project(s: Session, subject: string, titles: Map<string, string>) {
    refresh(s);
    const mine = s.subject === subject,
      live = s.state === 'connected',
      touches = db
        .query<{ node: string; kind: string; stamp: number; title: string | null }, [string]>(
          'SELECT node,kind,stamp,title FROM session_touches WHERE session=? ORDER BY stamp DESC,rowid DESC',
        )
        .all(s.id);
    const last = touches[0],
      active = live && last && last.stamp >= since && Date.now() - last.stamp < 15000;
    // Match live cursor attribution without identifying people on past receipts.
    const starterLabel = mine
      ? 'you'
      : live
        ? grants.profile(s.subject).label
        : s.subject === owner
          ? 'the owner'
          : `Member ${createHash('sha256')
              .update(s.board + s.subject)
              .digest('hex')
              .slice(0, 6)}`;
    return {
      sessionId: s.id,
      boardId: s.board,
      provider: s.provider,
      starterLabel,
      ...((live || s.state === 'waiting') && { starterKey: starterKey(s) }),
      mine,
      state: live && idle(s) ? 'idle' : s.state,
      lastSeenAt: s.seen,
      createdAt: s.created,
      activity: active ? last.kind : null,
      focusNodeId: active && titles.has(last.node) ? last.node : null,
      focusTitle: active ? (titles.get(last.node) ?? null) : null,
      visibleTouches: touches.map(({ node, kind, title }, index) => ({
        node: titles.has(node) ? node : `touch-${index}`,
        kind,
        title: node ? (titles.get(node) ?? title ?? 'Removed card') : 'Board',
      })),
      canSteer: mine && live,
      canEnd: mine && (live || s.state === 'waiting'),
      deliveryMode: mine && live && listeners.has(s.id) ? 'listening' : 'cooperative',
      ...(mine
        ? {
            ownerLabel: grants.profile(s.subject).label,
            instruction: s.instruction,
            ...(s.state === 'waiting' ? { handoff: handoff(s) } : {}),
            ...(s.message_key || (s.body === '' && s.request.startsWith('['))
              ? {
                  messages: {
                    ...transcript(s, titles),
                    canShare: live && role(subject, s.board) === 'edit',
                  },
                }
              : {}),
            steering: {
              ...db
                .query<{ queued: number; claimed: number; received: number }, [string]>(
                  `SELECT count(*) FILTER(WHERE acked IS NULL AND lease IS NULL) AS queued,
                          count(lease) FILTER(WHERE acked IS NULL) AS claimed,count(acked) AS received FROM session_inbox WHERE session=?`,
                )
                .get(s.id)!,
              // End must preview every unread request. Only the history is bounded.
              latest: db
                .query<{ id: string; message: string; state: 'waiting' | 'claimed' | 'received' }, [string]>(
                  `SELECT id,message,CASE WHEN acked IS NOT NULL THEN 'received' WHEN lease IS NOT NULL THEN 'claimed' ELSE 'waiting' END AS state
                   FROM session_inbox WHERE session=?1 AND ((lease IS NULL AND acked IS NULL) OR rowid IN (
                     SELECT rowid FROM session_inbox WHERE session=?1 AND (lease IS NOT NULL OR acked IS NOT NULL)
                     ORDER BY acked IS NOT NULL,rowid DESC LIMIT 20
                   )) ORDER BY acked IS NOT NULL,rowid DESC`,
                )
                .all(s.id),
            },
          }
        : {}),
    };
  }
  return {
    origin,
    receiptTargets(
      s: Session,
      action: BoardActivity,
      result?: unknown,
    ): { key: string; title?: string; points?: CursorPoint[]; annotationId?: string; relationTargetId?: string }[] {
      // Persist only what any reader of this board can see, never a linked board's private title.
      const view = sharedBoard(s.subject, owner, grants, s.board, true);
      const record = z.record(z.string(), z.unknown()).safeParse(result).data ?? {};
      const { operation: op, args = {} } = action;
      const id = action.node ?? record.nodeId ?? record.groupId ?? record.id ?? args.id ?? args.edge_id ?? args.groupId;
      const center = (n: SharedSnapshot['board']['nodes'][number]) => ({
        x: n.position.x + n.size.width / 2,
        y: n.position.y + n.size.height / 2,
      });
      if (op === 'canvas.apply-updates' && Array.isArray(args.updates)) {
        const nodes = new Map(view.snapshot().board.nodes.map((n) => [n.id, n]));
        return args.updates.flatMap((u) => {
          const n = nodes.get(u.id);
          return n ? [{ key: n.id, title: n.title, points: [center(n)] }] : [];
        });
      }
      if (op?.startsWith('annotation.')) {
        const a = view.snapshot().board.annotations.find((a) => a.id === id);
        return a
          ? [
              {
                key: `annotation:${a.id}`,
                title: `Drawing: ${a.label ?? a.id}`,
                annotationId: op === 'annotation.remove' ? undefined : a.id,
                points: op === 'annotation.update' ? a.points.slice(-1) : strokeTrail(a.points),
              },
            ]
          : [];
      }
      if (op?.startsWith('edge.')) {
        const { board } = view.snapshot();
        const e = board.edges.find((e) => e.id === id);
        return e && !e.locked
          ? [
              {
                key: `edge:${e.id}`,
                relationTargetId: e.board === s.board ? e.to : undefined,
                points: [e.from, ...(e.board === s.board ? [e.to] : [])].flatMap((id) => {
                  const n = board.nodes.find((n) => n.id === id);
                  return n ? [center(n)] : [];
                }),
                title: `Relation: ${e.label || `${board.nodes.find((n) => n.id === e.from)?.title ?? e.from} → ${board.nodes.find((n) => n.id === e.to)?.title ?? e.to}`}`,
              },
            ]
          : [];
      }
      if (op?.startsWith('import.')) {
        const { board } = view.snapshot();
        const jobs = op === 'import.list' ? (Array.isArray(result) ? result : []) : [record.import];
        const touches = jobs.flatMap((job) => {
          const n = board.nodes.find((n) => n.attachmentId && n.attachmentId === job?.attachmentId);
          return n
            ? [
                {
                  key: `${op}:${job.id}`,
                  title: `${op === 'import.submit' ? 'Import draft' : op === 'import.unavailable' ? 'Unavailable import' : 'Requested import'}: ${n.title}`,
                },
              ]
            : [];
        });
        return touches.length ? touches : [{ key: 'import:list', title: 'Requested imports' }];
      }
      if (typeof id !== 'string') {
        view.requireBoard();
        return [];
      }
      const focused = view.readCard(id);
      return focused ? [{ key: id, title: focused.title }] : [];
    },
    async waitForCursor(board: string, version: string | null, signal: AbortSignal) {
      if (!changes.has(board)) changed(board);
      const current = changes.get(board)!;
      if (version === current.version) {
        const until = AbortSignal.any([signal, current.wake.signal]);
        await delay(1600, undefined, { signal: until }).catch((error) => {
          if (!until.aborted) throw error;
        });
      }
    },
    cursors(board: string) {
      const live = db
        .query<Session, [string, number]>(
          "SELECT * FROM board_sessions WHERE board=? AND state='connected' AND seen>=? ORDER BY created,id",
        )
        .all(board, Math.max(since, Date.now() - steeringWaitMs));
      const cursors: BoardCursor[] = [];
      for (const s of live) {
        if (idle(s) || refresh(s).state !== 'connected') continue;
        const latest: { stamp: number; node: string; action: BoardCursor['action']; trail?: CursorTrail } | null =
          s.cursor_trail && JSON.parse(s.cursor_trail);
        const touch =
          latest && latest.stamp >= since && Date.now() - latest.stamp < PRESENCE_TOOLING_SETTLE_MS ? latest : null;
        const focusNodeId =
          touch?.node && canvasState.withBoard(board, () => !!canvasState.getNode(touch.node)) ? touch.node : null;
        cursors.push({
          sessionId: s.id,
          provider: s.provider,
          starterKey: starterKey(s),
          ownerLabel: grants.profile(s.subject).label,
          focusNodeId,
          ...(touch?.trail ? { trail: touch.trail } : {}),
          action: touch?.action ?? 'Connected',
          ...(!touch && Date.now() - s.created >= PRESENCE_TOOLING_SETTLE_MS ? { idle: true } : {}),
        });
      }
      return { cursors, version: changes.get(board)!.version };
    },
    client(connection: string) {
      const { subject } = connected(connection);
      if (subject !== owner && !grants.discoveryLevel(subject)) return deny();
      return { subject, owner: subject === owner };
    },
    grantStamp(subject: string) {
      return JSON.stringify(
        canvasState
          .listBoards()
          .flatMap(({ id }) => {
            const permission = role(subject, id);
            return permission ? [[id, permission, epoch(subject, id)]] : [];
          })
          .sort(([a], [b]) => a!.localeCompare(b!)),
      );
    },
    boards(connection: string) {
      const c = connected(connection);
      return canvasState.listBoards().flatMap(({ id, name }) => {
        const permission = role(c.subject, id);
        return permission ? [{ id, name, permission }] : [];
      });
    },
    direct(board: string, connection: string, create: boolean, threadKey?: string) {
      const c = connected(connection),
        permission = role(c.subject, board),
        window = epoch(c.subject, board);
      if (!permission || !window || !canvasState.listBoards().some((b) => b.id === board)) return deny();
      const request = threadKey && JSON.stringify([board, connection, window, threadKey]);
      const prior = request
        ? db
            .query<Session, [string, string]>('SELECT * FROM board_sessions WHERE subject=? AND request=?')
            .get(c.subject, request)
        : db
            .query<Session, [string, string, string]>(
              "SELECT * FROM board_sessions WHERE board=? AND connection=? AND epoch=? AND state='connected' AND body='' AND request=id ORDER BY created DESC LIMIT 1",
            )
            .get(board, connection, window);
      if (prior && refresh(prior).state === 'connected') return prior.id;
      if (prior && request) return deny();
      if (!create) return null;
      const id = crypto.randomUUID(),
        now = Date.now();
      db.query("INSERT INTO board_sessions VALUES(?,?,?,?,?,?,'','[]',?,'connected',?,?,?,'',NULL,NULL)").run(
        id,
        board,
        c.subject,
        clientName(c.client) ?? deny(),
        window,
        c.generation,
        connection,
        now,
        now,
        request ?? id,
      );
      return id;
    },
    access,
    contact,
    activity,
    connected,
    admit: <T>(run: () => T) => db.transaction(run).immediate(),
    join(id: string, c: string, messageKey?: string) {
      const { s, effective, view } = access(id, c, true);
      // The agent's own key binds the mailbox on the first join only; a retry must repeat it.
      // Anyone else who learns the advertised ID can neither set nor replace it.
      const hash = messageKey && keyHash(messageKey).toString('hex');
      if (s.state === 'waiting') {
        if (hash) db.query('UPDATE board_sessions SET message_key=? WHERE id=?').run(hash, id);
      } else if (hash && hash !== s.message_key)
        throw new OperationError('Message key does not match this session.', 403);
      contact(id);
      changed(s.board);
      const ids = z.array(z.string()).parse(JSON.parse(s.selection));
      if (!ids.length) view.requireBoard();
      const nodes = ids.length > 1 ? view.snapshot().board.nodes : null;
      const scope =
        start.shape.scope.safeParse(s.body && JSON.parse(s.body).scope).data ?? (ids.length ? 'selected' : 'board');
      return {
        sessionId: id,
        boardId: s.board,
        role: effective,
        instruction: s.instruction,
        ...(s.body && { followUp }),
        // selected holds the cards of the starter's chosen scope; a board scope sends none.
        scope,
        selected: ids.map((id) => {
          const node = nodes ? nodes.find((n) => n.id === id) : view.readCard(id)?.card;
          // Personal pins are delivered to the agent, never copied into shared receipts.
          if (node && scope === 'selected') activity(s, 'read', id, undefined, undefined, ids.length === 1);
          return node ?? { id, unavailable: true };
        }),
      };
    },
    // The browser route holds one IMMEDIATE transaction across validation and every close.
    confirmEnd(subject: string, input: unknown) {
      const { boardId, provider, sessions } = confirmation.parse(input);
      if (!role(subject, boardId)) deny();
      const ids = new Set<string>();
      let taskCount = 0,
        messageCount = 0;
      for (const { sessionId, state, unread } of sessions) {
        const s = row(sessionId);
        if (s.subject !== subject || s.board !== boardId || s.provider !== provider || ids.has(sessionId)) deny();
        ids.add(sessionId);
        refresh(s);
        const pending = db
          .query<{ id: string }, [string]>(
            'SELECT id FROM session_inbox WHERE session=? AND lease IS NULL AND acked IS NULL ORDER BY rowid DESC',
          )
          .all(sessionId);
        if (
          s.state !== (state === 'idle' ? 'connected' : state) ||
          pending.length !== unread.length ||
          pending.some((m, i) => m.id !== unread[i])
        )
          throw new OperationError(
            'Sessions or messages changed. Nothing was ended. Review the details and try again.',
            409,
          );
        if (s.state === 'waiting') taskCount++;
        messageCount += pending.length;
      }
      for (const id of ids) closeSession(id);
      changed(boardId);
      return { sessionCount: ids.size - taskCount, taskCount, messageCount };
    },
    end(id: string, subject: string) {
      const s = refresh(row(id));
      if (subject !== s.subject || !role(subject, s.board)) deny();
      if (s.state === 'waiting' || s.state === 'connected') closeSession(id);
      changed(s.board);
      return { ok: true };
    },
    /** An agent that finishes as an instruction arrives reads it first. People end a session outright. */
    finish(id: string, c: string) {
      const { s } = access(id, c);
      const waiting = unread(id);
      if (!waiting) return this.end(id, s.subject);
      return {
        ok: false,
        waiting,
        next: 'Your person sent instructions you have not read. Claim canvas_steering, carry them out and mark each one. The session is still open.',
      };
    },
    /** Instructions this session has not been handed yet, including those left by the agent's earlier ones. */
    waiting(id: string, c: string) {
      const { s } = access(id, c);
      takeOver(s);
      return unread(s.id);
    },
    /** True when the agent has instructions on this board that only a new session of it can read. */
    leftBehind(board: string, connection: string) {
      const c = connected(connection);
      const window = epoch(c.subject, board);
      const provider = clientName(c.client);
      return (
        !!window &&
        !!provider &&
        leftFor({
          board,
          subject: c.subject,
          provider,
          epoch: window,
          generation: c.generation,
          created: Date.now(),
        }).some((s) => unread(s.id) > 0)
      );
    },
    // Resolve the caller's mailbox from a proof, never from a sessionId alone.
    messageSession(
      t: { boardId?: string; sessionId?: string; threadKey?: string; messageKey?: string },
      c: string,
      create: boolean,
    ) {
      if (t.threadKey && t.boardId) {
        const id = this.direct(t.boardId, c, create, t.threadKey);
        if (id && t.sessionId && t.sessionId !== id) deny();
        return id;
      }
      const s = t.sessionId && t.messageKey ? row(t.sessionId) : null;
      if (!s?.message_key || !timingSafeEqual(keyHash(t.messageKey!), Buffer.from(s.message_key, 'hex')))
        throw new OperationError(
          'Pass sessionId with the messageKey you joined with, or boardId with your threadKey.',
          403,
        );
      return s.id;
    },
    messages(id: string, c: string, input: unknown) {
      const { s } = access(id, c);
      return peers.run(s.board, s.id, input);
    },
    // Recheck both participants and consent just before claimed text leaves the server.
    assertDelivery(id: string, c: string, ids: string[]) {
      const { s } = access(id, c);
      peers.assertDelivery(s.board, s.id, ids);
    },
    messageMode(id: string, subject: string, input: unknown) {
      const { mode } = z.strictObject({ mode: z.enum(['off', 'own', 'shared']) }).parse(input);
      const s = refresh(row(id));
      if (s.subject !== subject || s.state !== 'connected' || !role(subject, s.board)) deny();
      return peers.setMode(s.board, s.id, mode);
    },
    async waitForSteering(id: string, connection: string, timeoutMs: number, signal: AbortSignal) {
      if (listeners.has(id)) throw new OperationError('Already listening in this session.', 409);
      const wake = new AbortController();
      const until = AbortSignal.any([signal, wake.signal]);
      const deadline = Date.now() + timeoutMs;
      listeners.set(id, { wake, timeoutMs });
      try {
        // Send and End wake this session directly. Recheck revocation and expired leases
        // periodically, without holding a SQLite transaction while the client waits.
        while (!until.aborted && Date.now() < deadline) {
          await delay(Math.min(2000, deadline - Date.now()), undefined, { signal: until }).catch((error) => {
            if (!until.aborted) throw error;
          });
          if (until.aborted) break;
          access(id, connection);
          if (
            db
              .query(
                'SELECT 1 FROM session_inbox WHERE session=? AND acked IS NULL AND (lease IS NULL OR lease<?) LIMIT 1',
              )
              .get(id, Date.now())
          )
            break;
        }
        signal.throwIfAborted();
        return listeners.get(id)?.wake === wake;
      } finally {
        if (listeners.get(id)?.wake === wake) listeners.delete(id);
      }
    },
    inbox(id: string, c: string, { mark, timeoutMs }: { mark?: string; timeoutMs?: number }) {
      const { s } = access(id, c);
      const now = Date.now();
      if (mark) {
        if (
          !db
            .query('UPDATE session_inbox SET acked=coalesce(acked,?) WHERE session=? AND id=? AND lease IS NOT NULL')
            .run(now, id, mark).changes
        )
          deny();
        return { acknowledged: true };
      }
      // A gateway timeout can leave the long request open upstream. Retire it before
      // the fallback claims anything, even when a message is already queued.
      const previous = listeners.get(id);
      if (timeoutMs === 45000 && previous?.timeoutMs === steeringWaitMs) {
        listeners.delete(id);
        previous.wake.abort();
      }
      takeOver(s);
      const pending = db
        .query<{ id: string; message: string }, [string, number]>(
          'SELECT id,message FROM session_inbox WHERE session=? AND acked IS NULL AND (lease IS NULL OR lease<?) ORDER BY rowid LIMIT 50',
        )
        .all(id, now);
      for (const p of pending) db.query('UPDATE session_inbox SET lease=? WHERE id=?').run(now + 30000, p.id);
      return pending;
    },
    list(subject: string, board: string) {
      if (!role(subject, board) || !canvasState.readBoard(board)) deny();
      const all = db
        .query<Session, [string]>(
          `SELECT * FROM board_sessions WHERE board=?1 AND (state IN ('connected','waiting') OR id IN (
             SELECT id FROM board_sessions WHERE board=?1 AND state NOT IN ('connected','waiting') ORDER BY created DESC LIMIT 100
           )) ORDER BY created DESC`,
        )
        .all(board)
        .filter((s) => subject === owner || s.created > (grants.historyWindow(subject, board)?.openedAt ?? Infinity));
      if (!all.length) return [];
      const titles = new Map(
        sharedBoard(subject, owner, grants, board, true)
          .snapshot()
          .board.nodes.map((n) => [n.id, n.title]),
      );
      return all.map((s) => project(s, subject, titles));
    },
    steer(subject: string, input: unknown) {
      const { boardId, provider, message, requestId } = steer.parse(input);
      if (!role(subject, boardId)) deny();
      // Look the request up across sessions: a retry must not reach a second one because the choice changed.
      const lookup = () =>
        db
          .query<
            { id: string; message: string; acked: number | null; lease: number | null; session: string },
            [string, string]
          >(
            'SELECT i.id,i.message,i.acked,i.lease,i.session FROM session_inbox i JOIN board_sessions s ON s.id=i.session WHERE s.subject=? AND i.request=?',
          )
          .get(subject, requestId);
      if (!lookup()) {
        const live = siblings(boardId, subject, provider).filter((s) => s.state === 'connected');
        const target = live.find((s) => listeners.has(s.id)) ?? live[0] ?? deny();
        db.query('INSERT INTO session_inbox VALUES(?,?,?,?,NULL,NULL)').run(
          crypto.randomUUID(),
          target.id,
          requestId,
          message,
        );
        listeners.get(target.id)?.wake.abort();
      }
      const sent = lookup()!;
      const s = refresh(row(sent.session));
      if (sent.message !== message || s.board !== boardId || s.provider !== provider)
        throw new OperationError('Request already used.', 409);
      if (sent.acked === null && s.state === 'ended')
        return { messageId: sent.id, state: sent.lease === null ? 'cancelled' : 'claimed' };
      // Never report an instruction as waiting in a queue that has closed.
      if (sent.acked === null && (s.state === 'revoked' || s.state === 'expired')) deny();
      return {
        messageId: sent.id,
        state: sent.acked !== null ? 'received' : sent.lease !== null ? 'claimed' : 'queued',
      };
    },
    start(subject: string, input: unknown) {
      const task = start.parse(input),
        b = task.boardId,
        p = grants.policy(subject),
        opened = epoch(subject, b);
      const board = canvasState.readBoard(b);
      if (!p.enabled || !role(subject, b) || !board || !opened) return deny();
      const client = connected(task.connectionId),
        name = clientName(client.client);
      if (client.subject !== subject || (task.provider !== name && !(isClaude(task.provider) && isClaude(name))))
        deny();
      const body = JSON.stringify(task);
      const lookup = () =>
        db
          .query<Session, [string, string]>('SELECT * FROM board_sessions WHERE subject=? AND request=?')
          .get(subject, task.requestId);
      const result = (s: Session) => {
        if (s.body !== body) throw new OperationError('Request already used.', 409);
        return { sessionId: s.id, state: refresh(s).state, handoff: handoff(s) };
      };
      // A lost response must not turn an accepted handoff into a stale-pins error.
      const prior = lookup();
      if (prior) return result(prior);
      if ((task.scope === 'board') !== (task.selectedNodeIds.length === 0))
        throw new OperationError('Choose cards for this scope, or use the whole board.', 400);
      if (task.selectedNodeIds.some((id) => !board.layout.nodes.some((n) => n.id === id)))
        throw new OperationError('Selected card unavailable.', 409);
      if (task.scope === 'pinned') {
        // The agent is told these are the person's pins, so they must still be exactly that set.
        const pinned = new Set(sharedBoard(subject, owner, grants, b, true).snapshot().pins.nodeIds);
        const current = board.layout.nodes.filter((n) => pinned.has(n.id));
        if (current.length !== task.selectedNodeIds.length || current.some((n) => !task.selectedNodeIds.includes(n.id)))
          throw new OperationError('Pinned cards changed. Review the task scope.', 409);
      }
      db.query("INSERT OR IGNORE INTO board_sessions VALUES(?,?,?,?,?,?,?,?,?,'waiting',?,NULL,?,?,NULL,NULL)").run(
        crypto.randomUUID(),
        b,
        subject,
        task.provider,
        opened,
        p.version,
        task.instruction,
        JSON.stringify(task.selectedNodeIds),
        task.connectionId,
        Date.now(),
        task.requestId,
        body,
      );
      return result(lookup()!);
    },
    close() {
      clearInterval(retention);
      for (const { wake } of listeners.values()) wake.abort();
      db.close(true);
    },
  };
}
export type BoardSessions = ReturnType<typeof boardSessions>;
