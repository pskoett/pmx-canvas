import { type OperationInvoker } from '../server/operations/index.js';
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
export declare class McpMessageSession {
    private readonly sessions;
    /** On shutdown: end every session so peers stop seeing it now, not when its lease lapses. */
    endAll(timeoutMs: number): Promise<void>;
    token(invoker: OperationInvoker, key: string, targetBoardId: string | undefined): Promise<string>;
    /** Forget the key's session; ending it is best effort because it may already be gone. */
    reset(key: string): void;
}
export declare function ended(error: unknown): boolean;
