import { OperationError, type OperationInvoker } from '../server/operations/index.js';

const TTL_SECONDS = 60;

interface Current {
  invoker: OperationInvoker;
  token: Promise<string>;
  timer: ReturnType<typeof setInterval>;
}

/**
 * This MCP server's agent-message sessions, one per private `threadKey` the
 * calling agent generated, so conversations sharing one server never share a
 * mailbox or claim each other's identity. A session starts on first use, on
 * the call's `targetBoardId` or else the board open at that moment, and the
 * server refuses it on any other board. It renews while this process lives
 * and ends when the process shuts down. A session the server ended (board
 * change, lapsed lease, daemon restart) is replaced on the next call, never
 * retried into a new session automatically.
 */
export class McpMessageSession {
  private readonly sessions = new Map<string, Current>();

  /** On shutdown: end every session so peers stop seeing it now, not when its lease lapses. */
  async endAll(timeoutMs: number): Promise<void> {
    const ends = [...this.sessions.values()].map((current) => {
      clearInterval(current.timer);
      return current.token.then((session) => current.invoker.invoke('messages.session.end', {}, { session }));
    });
    this.sessions.clear();
    await Promise.race([Promise.allSettled(ends), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }

  token(invoker: OperationInvoker, key: string, targetBoardId: string | undefined): Promise<string> {
    const current = this.sessions.get(key);
    // The canvas access can move to another daemon; a session never follows it.
    if (current?.invoker === invoker) return current.token;
    if (current) this.reset(key);
    const token = invoker
      .invoke('messages.session.start', { ttlSeconds: TTL_SECONDS, ...(targetBoardId ? { targetBoardId } : {}) })
      .then((result) => (result as { session: string }).session);
    const timer = setInterval(
      () => {
        void token
          .then((session) => invoker.invoke('messages.session.renew', {}, { session }))
          .catch((error: unknown) => {
            if (ended(error) && this.sessions.get(key)?.token === token) this.reset(key);
          });
      },
      (TTL_SECONDS * 1000) / 3,
    );
    timer.unref?.();
    this.sessions.set(key, { invoker, token, timer });
    token.catch(() => {
      if (this.sessions.get(key)?.token === token) this.reset(key);
    });
    return token;
  }

  /** Forget the key's session; ending it is best effort because it may already be gone. */
  reset(key: string): void {
    const current = this.sessions.get(key);
    if (!current) return;
    this.sessions.delete(key);
    clearInterval(current.timer);
    void current.token
      .then((session) => current.invoker.invoke('messages.session.end', {}, { session }))
      .catch(() => {});
  }
}

export function ended(error: unknown): boolean {
  return error instanceof OperationError && error.details?.sessionEnded === true;
}
