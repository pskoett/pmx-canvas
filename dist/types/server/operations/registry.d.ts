import { type Operation, type OperationContext, type OperationExecutionOptions } from './types.js';
export declare function registerOperation(op: Operation): void;
export declare function getOperation(name: string): Operation;
export declare function listOperations(): Operation[];
type OperationEventEmitter = (event: string, payload: Record<string, unknown>) => void;
export declare function setOperationEventEmitter(emitter: OperationEventEmitter | null): void;
export declare function getOperationEventEmitter(): OperationEventEmitter | null;
/** True while operation SSE emits are being suppressed (inside a meta-op such as
 * canvas.batch). Ops whose effect depends on a live SSE emit firing — e.g.
 * mcpapp.open, whose canvas node is created as a side-effect of `ext-app-open` —
 * use this to reject loudly instead of silently no-op'ing in a suppressed run. */
export declare function isEmitSuppressed(): boolean;
/** Suppress this call chain's per-entry frames; the batch emits its final frame afterward. */
export declare function runWithSuppressedEmits<T>(fn: () => Promise<T>): Promise<T>;
export interface ExecuteOperationMeta extends OperationExecutionOptions {
    /** Apply hosted projection rules to a new command, never to a replayed receipt. */
    prepareBoardEdit?: (input: Record<string, unknown>) => Record<string, unknown>;
    /** Hosted batches run synchronously on the checked draft, never via the local partial-success handler. */
    boardBatch?: (ctx: OperationContext) => object & {
        then?: never;
    };
    /**
     * Skip the synthesized auto-ghost: set by the workbench's own HTTP calls
     * (a human dragging a node is not agent activity) and by canvas.batch for
     * its inner dispatches (batch churn is exempt, matching the skill contract).
     */
    suppressAutoGhost?: boolean;
    /**
     * Who is calling — the presence writer label ('mcp', 'sdk', 'api', …).
     * Defaults to 'api'. Workbench calls (suppressAutoGhost) never touch presence.
     */
    source?: string;
    /**
     * The human's own browser issued this call. Distinct from suppressAutoGhost
     * (which batch also sets for its inner dispatches): the scope fence applies
     * to agents only, and batch inner writes are always agent-originated.
     */
    fromWorkbench?: boolean;
    /** Authorship only: true when the per-boot workbench token matched. */
    humanAuthor?: boolean;
    /**
     * An MCP server attached to this daemon, or a host adapter, fetching on an
     * agent's behalf. It records the read the agent actually made itself
     * (POST /api/canvas/ax/context-reads), so this fetch is not recorded.
     */
    proxiedRead?: boolean;
}
/** Also used by batch's internal node path, which does not dispatch an operation. */
export declare function validateOperationTarget(name: string, input: Record<string, unknown>): string | undefined;
export declare function executeOperation(name: string, rawInput: unknown, meta?: ExecuteOperationMeta): Promise<unknown>;
export declare function assertAgentWriteAllowed(name: string, rawInput: unknown, writerKey: string): void;
export {};
