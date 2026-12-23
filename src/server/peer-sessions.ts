/**
 * Live local sessions for agent messages. A client registers once and holds an
 * unguessable bearer; the mailbox only ever sees this registry's internal IDs,
 * and routing IDs come from the mailbox. A session is bound to the board that
 * was active when it started: after the workbench switches boards its calls
 * are refused, never retargeted, and the client starts a fresh session.
 * Sessions and messages live as long as this process (the mailbox is
 * `:memory:`); a session ends when it is ended, when its lease lapses without
 * renewal, or when the process exits.
 */
import { Database } from 'bun:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { canvasState } from './canvas-state.js';
import { OperationError } from './operations/types.js';
import { z } from 'zod';
import { messageShape, peerMessages } from './peer-messages.js';

const messageRequest = z.object(messageShape);
/** One `canvas_messages` request: the sender is always the calling session. */
export type PeerMessageRequest = z.input<typeof messageRequest>;
export type PeerMessageResult = ReturnType<ReturnType<typeof peerMessages>['run']>;

export const DEFAULT_SESSION_TTL_SECONDS = 60;

interface LocalSession {
  /** Internal mailbox session ID; also the human UI handle (never a bearer). */
  id: string;
  label: string;
  source: string;
  agentId?: string;
  starterLabel?: string;
  board: string;
  ttlMs: number;
  expiresAt: number;
}

function cardOnBoard(board: string, cardId: string): boolean {
  const nodes =
    board === canvasState.activeBoardId
      ? canvasState.getLayout().nodes
      : (canvasState.readBoard(board, false)?.state.nodes ?? []);
  return nodes.some((node) => node.id === cardId);
}

export class LocalPeerSessions {
  private readonly byToken = new Map<string, LocalSession>();
  private readonly mailbox = peerMessages(new Database(':memory:'), (board) =>
    this.live(board).map((session) => ({
      id: session.id,
      label: session.label,
      owner: 'local',
      ...(session.starterLabel ? { starterLabel: session.starterLabel } : {}),
      canShare: false,
      visible: (cardId: string) => cardOnBoard(board, cardId),
    })),
  );

  /** Expire lapsed leases first, so the mailbox never treats them as live. */
  private sweep(now = Date.now()): void {
    for (const [token, session] of this.byToken) {
      if (session.expiresAt > now) continue;
      this.byToken.delete(token);
      this.mailbox.end(session.id);
    }
  }

  private live(board: string): LocalSession[] {
    this.sweep();
    return [...this.byToken.values()].filter((session) => session.board === board);
  }

  private bearer(token: string | undefined): LocalSession {
    this.sweep();
    const session = token ? this.byToken.get(token) : undefined;
    if (!session) throw new OperationError('Session unavailable.', 403, { sessionEnded: true });
    session.expiresAt = Date.now() + session.ttlMs;
    return session;
  }

  private static activeBoard(): string {
    const board = canvasState.activeBoardId;
    if (!board) throw new OperationError('Open a board before exchanging agent messages.', 409);
    return board;
  }

  start(input: { label: string; source: string; agentId?: string; starterLabel?: string; ttlSeconds?: number }): {
    session: string;
    board: string;
    expiresAt: number;
  } {
    this.sweep();
    const board = LocalPeerSessions.activeBoard();
    const token = randomBytes(32).toString('base64url');
    const ttlMs = (input.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS) * 1000;
    const session: LocalSession = {
      id: randomUUID(),
      label: input.label,
      source: input.source,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.starterLabel ? { starterLabel: input.starterLabel } : {}),
      board,
      ttlMs,
      expiresAt: Date.now() + ttlMs,
    };
    this.byToken.set(token, session);
    return { session: token, board, expiresAt: session.expiresAt };
  }

  renew(token: string | undefined): { board: string; expiresAt: number } {
    const session = this.bearer(token);
    return { board: session.board, expiresAt: session.expiresAt };
  }

  /** Returns the board the session was bound to. */
  end(token: string | undefined): string {
    const session = this.bearer(token);
    this.byToken.delete(token!);
    this.mailbox.end(session.id);
    return session.board;
  }

  run(token: string | undefined, input: unknown) {
    const session = this.bearer(token);
    if (session.board !== canvasState.activeBoardId) {
      // Never retarget: the session ends with its board's pending messages.
      this.end(token);
      throw new OperationError(
        'This message session belongs to another board. Start a new session on the open board.',
        409,
        {
          sessionEnded: true,
        },
      );
    }
    return { board: session.board, result: this.mailbox.run(session.board, session.id, input) };
  }

  /**
   * Human only: the live sessions bound to the active board, each with its
   * routing ID and mode, and the board's recent exchange including ended
   * sessions. Callers must authorize.
   */
  list() {
    const board = canvasState.activeBoardId;
    if (!board) return { board, sessions: [], messages: [] };
    const { live, messages } = this.mailbox.history(board);
    const sessions = [...this.byToken.values()].filter((session) => session.board === board);
    return {
      board,
      sessions: sessions.map((session) => ({
        session: session.id,
        route: live.get(session.id)!.route,
        mode: live.get(session.id)!.mode,
        label: session.label,
        source: session.source,
        ...(session.agentId ? { agentId: session.agentId } : {}),
        ...(session.starterLabel ? { starterLabel: session.starterLabel } : {}),
        expiresAt: session.expiresAt,
      })),
      messages,
    };
  }

  /** Human only: turn one active-board session's messages off or back on. Callers must authorize. */
  setMode(id: string, mode: 'off' | 'own') {
    const session = this.live(LocalPeerSessions.activeBoard()).find((entry) => entry.id === id);
    if (!session) throw new OperationError('Session unavailable.', 403);
    this.mailbox.setMode(session.board, session.id, mode);
    return this.list();
  }
}

export const localPeerSessions = new LocalPeerSessions();
