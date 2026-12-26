/**
 * Operation registry core types (plan-005).
 *
 * One `Operation` describes a canvas operation once: input schema, the single
 * handler implementation, and how the operation surfaces over HTTP and MCP.
 * `defineOperation` wraps the typed pieces into a transport-agnostic record.
 *
 * Modules in `operations/` must never import `../server.ts` or `../index.ts`
 * (the SSE emitter is injected via `setOperationEventEmitter`; the SDK imports
 * the operation cores directly).
 */
import type { ZodRawShape } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type OperationErrorStatus = 400 | 403 | 404 | 409 | 503;

/** Operation failure that maps to an HTTP status + `{ ok:false, error }` body and MCP `isError`. */
export class OperationError extends Error {
  readonly status: OperationErrorStatus;
  /** Extra fields merged into the HTTP `{ ok:false, error }` body (e.g. the legacy
   *  webview-failure `webview` status snapshot). Omit for the plain envelope. */
  readonly details?: Record<string, unknown>;

  constructor(message: string, status: OperationErrorStatus = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'OperationError';
    this.status = status;
    if (details) this.details = details;
  }
}

export interface OperationProgress {
  progress: number;
  total?: number;
  message?: string;
}

/** Cooperative cancellation: completed writes are never rolled back. */
export interface OperationExecutionOptions {
  signal?: AbortSignal;
  onProgress?: (progress: OperationProgress) => void | Promise<void>;
  /** Bearer of a live agent-message session (`x-pmx-session`), kept out of operation input. */
  session?: string;
}

export interface OperationContext extends OperationExecutionOptions {
  /** The MCP proxy records delivery after formatting the response. */
  proxiedRead?: boolean;
  /** The caller's presence writer label ('mcp', 'cli', …). */
  source?: string;
  /** Snapshot names of related cards before another operation can rename them. */
  captureActivity?(result: object): void;
  /** Emit a workbench SSE event (e.g. extra `canvas-layout-update` frames, focus, viewport). */
  emit(event: string, payload?: Record<string, unknown>): void;
}

export interface OperationHttpRoute {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** EXACT legacy path; `:param` segments capture path parameters. */
  path: string;
  /**
   * Per-op input reader. The default merges query params, a JSON object body
   * (arrays/primitives are preserved by the shared reader — a per-op reader
   * decides how to use them), and path params (params win).
   */
  readInput?: (
    req: Request,
    params: Record<string, string>,
    url: URL,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** HTTP status for a successful result. Defaults to 200. */
  status?: (result: unknown) => number;
  /**
   * Return parsed non-2xx JSON bodies to operation callers instead of throwing.
   * Use only for operations whose MCP contract formats structured failure bodies
   * itself (for example canvas.batch partial failures).
   */
  errorBodyAsResult?: boolean;
}

/** Host capabilities available to MCP result formatters. */
export interface OperationMcpToolHost {
  getPinnedNodeIds(board?: string): Promise<string[]>;
  /**
   * Invoke another registered operation over the host's transport (local or
   * HTTP) — structural subset of OperationInvoker to avoid an import cycle.
   * Used by formatters that need a follow-up read (undo/redo history flags,
   * restore summary).
   */
  invoker(): {
    invoke(name: string, input: Record<string, unknown>, options?: OperationExecutionOptions): Promise<unknown>;
  };
}

export interface OperationMcpTool {
  /** Frozen legacy tool name (see tests/unit/mcp-tool-freeze.test.ts). */
  toolName: string;
  description: string;
  /**
   * MCP-only presentation flags and typed overrides merged over the operation
   * input shape when advertising the tool schema (e.g. `full` / `verbose`).
   */
  extraShape?: ZodRawShape;
  /** Invoke with this MCP server's own agent-message session (`OperationToolHost.messageSession`). */
  session?: boolean;
  /** Map raw MCP args onto operation input. May throw OperationError. */
  buildInput?: (input: Record<string, unknown>) => Record<string, unknown>;
  /** Format the wire-shaped operation result into a tool result. */
  formatResult?: (
    result: unknown,
    input: Record<string, unknown>,
    host: OperationMcpToolHost,
  ) => Promise<CallToolResult> | CallToolResult;
}

/** Registered, transport-agnostic operation record. */
export interface Operation {
  name: string;
  /** On success the registry publishes an isolated card edit or the full layout. */
  mutates: boolean;
  /** Raw zod shape (for MCP tool schemas). */
  inputShape: ZodRawShape;
  http: OperationHttpRoute | null;
  mcp: OperationMcpTool | null;
  /** Validate raw input, run the handler, serialize to the canonical wire shape. */
  execute(rawInput: unknown, ctx: OperationContext): Promise<unknown>;
  /** Synchronous core for hosted board operations that commit inside a SQLite transaction. */
  executeInTransaction?(rawInput: unknown, ctx: OperationContext): object & { then?: never };
}

/**
 * Structural view of a zod schema (avoids fighting zod's generic variance).
 * Any `z.looseObject(...)` satisfies this.
 */
export interface OperationInputSchema<I> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: I }
    | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

export interface OperationDefinition<I extends Record<string, unknown>, O> {
  name: string;
  mutates: boolean;
  /** MUST be loose (z.looseObject / .passthrough()) — legacy ignores unknown keys. */
  input: OperationInputSchema<I>;
  inputShape: ZodRawShape;
  http?: OperationHttpRoute;
  mcp?: OperationMcpTool;
  /** The single implementation. Mutate via canvasState/canvas-operations so history records. */
  handler: (input: I, ctx: OperationContext) => O | Promise<O>;
  /** In-memory board edits only. Local file, network and host-session effects do not run on the Box. */
  transactionHandler?: (input: I, ctx: OperationContext) => BoardResult;
  /** Map handler output to the HTTP wire body. Defaults to identity. */
  serialize?: (output: O) => unknown;
}

export function defineOperation<I extends Record<string, unknown>, O>(def: OperationDefinition<I, O>): Operation {
  return {
    name: def.name,
    mutates: def.mutates,
    inputShape: def.inputShape,
    http: def.http ?? null,
    mcp: def.mcp ?? null,
    ...(def.transactionHandler
      ? {
          executeInTransaction: (raw: unknown, ctx: OperationContext) =>
            def.transactionHandler!(parseInput(def, raw), ctx),
        }
      : {}),
    async execute(rawInput: unknown, ctx: OperationContext): Promise<unknown> {
      const output = await def.handler(parseInput(def, rawInput), ctx);
      return def.serialize ? def.serialize(output) : output;
    },
  };
}

function parseInput<I>(def: { name: string; input: OperationInputSchema<I> }, rawInput: unknown): I {
  const parsed = def.input.safeParse(rawInput ?? {});
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ${issue.message}` : issue.message))
    .join('; ');
  throw new OperationError(`Invalid input for ${def.name}: ${detail}`, 400);
}

type BoardResult = object & { then?: never };

export function defineBoardOperation<I extends Record<string, unknown>, O extends object>(
  def: Omit<OperationDefinition<I, O>, 'handler' | 'serialize'> & {
    handler: (input: I, ctx: OperationContext) => O & { then?: never };
    serialize?: (output: O) => BoardResult;
  },
): Operation {
  return {
    ...defineOperation(def),
    executeInTransaction: (input, ctx) => {
      const output = def.handler(parseInput(def, input), ctx);
      return def.serialize ? def.serialize(output) : output;
    },
  };
}
