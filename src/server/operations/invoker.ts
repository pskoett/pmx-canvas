/**
 * Operation invokers: both return the canonical wire-shaped result (the same
 * JSON body the HTTP route serves), so MCP/CLI callers format one shape
 * regardless of transport. Failures throw `OperationError`.
 */
import { SOURCE_LABEL_RE } from '../agent-presence.js';
import { executeOperation, getOperation } from './registry.js';
import { OperationError, type OperationErrorStatus, type OperationExecutionOptions } from './types.js';
import type { OperationStreamFrame } from './http.js';

export interface OperationInvoker {
  invoke(name: string, input: Record<string, unknown>, options?: OperationExecutionOptions): Promise<unknown>;
}

/**
 * The agent-presence label for a transport: `PMX_CANVAS_AGENT_SOURCE` lets a
 * host name its agent ('codex', 'claude-code', …) so writes, attach and cursor
 * all key on one identity; otherwise the transport's own label.
 */
export function agentSourceLabel(fallback: string): string {
  const raw = process.env.PMX_CANVAS_AGENT_SOURCE?.trim();
  return raw && SOURCE_LABEL_RE.test(raw) ? raw : fallback;
}

/** `ax.presence.set` without an explicit source attaches under the caller's own label. */
function defaultPresenceSource(name: string, input: Record<string, unknown>, source: string): Record<string, unknown> {
  return name === 'ax.presence.set' && typeof input.source !== 'string' ? { ...input, source } : input;
}

/** Runs operations in-process against the shared canvasState singleton. */
export class LocalOperationInvoker implements OperationInvoker {
  private readonly source: string;
  private readonly proxiedRead: boolean;

  /** `source` labels this caller's agent presence ('mcp', 'sdk', …). */
  constructor(
    source = 'api',
    private readonly allowExternalMcp = true,
  ) {
    this.source = agentSourceLabel(source);
    this.proxiedRead = source === 'mcp';
  }

  async invoke(
    name: string,
    input: Record<string, unknown>,
    options: OperationExecutionOptions = {},
  ): Promise<unknown> {
    const args = this.allowExternalMcp ? input : { ...input, allowExternalMcp: false };
    return await executeOperation(name, defaultPresenceSource(name, args, this.source), {
      ...options,
      source: this.source,
      proxiedRead: this.proxiedRead,
    });
  }
}

function toOperationErrorStatus(status: number): OperationErrorStatus {
  return status === 403 || status === 404 || status === 409 || status === 503 ? status : 400;
}

async function readProgressResponse(response: Response, options: OperationExecutionOptions): Promise<Response> {
  if (!response.body) throw new OperationError('Missing operation progress stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let end = buffer.indexOf('\n');
      while (end !== -1) {
        const frame = JSON.parse(buffer.slice(0, end)) as OperationStreamFrame;
        buffer = buffer.slice(end + 1);
        if (frame.type === 'result') return Response.json(frame.body, { status: frame.status });
        if (frame.type !== 'progress') throw new OperationError('Invalid operation progress frame.');
        try {
          await options.onProgress?.(frame.progress);
        } catch (error) {
          if (!options.signal?.aborted) console.error('[operation] progress callback failed:', error);
        }
        end = buffer.indexOf('\n');
      }
      if (done) throw new OperationError('Operation progress stream ended without a result.');
    }
  } finally {
    // A fetch abort already errors the reader; preserve that original failure.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Builds the HTTP request from the op's route template (`:id` from input, GET flags to query). */
export class HttpOperationInvoker implements OperationInvoker {
  private readonly baseUrl: string;
  private readonly source: string;
  private readonly proxiedRead: boolean;

  /** `source` labels this caller's agent presence on the server ('cli', 'mcp', …). */
  constructor(
    baseUrl: string,
    source = 'api',
    private readonly allowExternalMcp = true,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.source = agentSourceLabel(source);
    this.proxiedRead = source === 'mcp';
  }

  async invoke(
    name: string,
    rawInput: Record<string, unknown>,
    options: OperationExecutionOptions = {},
  ): Promise<unknown> {
    options.signal?.throwIfAborted();
    const args = this.allowExternalMcp ? rawInput : { ...rawInput, allowExternalMcp: false };
    const input = defaultPresenceSource(name, args, this.source);
    const op = getOperation(name);
    const route = op.http;
    if (!route) throw new OperationError(`Operation "${name}" has no HTTP route.`, 400);

    const consumed = new Set<string>();
    const path = route.path
      .split('/')
      .map((segment) => {
        if (!segment.startsWith(':')) return segment;
        const key = segment.slice(1);
        consumed.add(key);
        const value = input[key];
        return encodeURIComponent(value === undefined || value === null ? '' : String(value));
      })
      .join('/');

    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (!consumed.has(key) && value !== undefined) rest[key] = value;
    }

    let url = `${this.baseUrl}${path}`;
    const proxyHeaders: Record<string, string> = this.proxiedRead ? { 'x-pmx-proxied-read': '1' } : {};
    if (options.onProgress) proxyHeaders.accept = 'application/x-ndjson';
    if (options.session) proxyHeaders['x-pmx-session'] = options.session;
    const init: RequestInit = {
      method: route.method,
      signal: options.signal,
      headers: { 'x-pmx-source': this.source, ...proxyHeaders },
    };
    if (route.method === 'GET' || route.method === 'DELETE') {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(rest)) {
        params.set(key, typeof value === 'string' ? value : JSON.stringify(value));
      }
      const query = params.toString();
      if (query) url += `?${query}`;
    } else {
      init.headers = { 'Content-Type': 'application/json', 'x-pmx-source': this.source, ...proxyHeaders };
      init.body = JSON.stringify(rest);
    }

    let response = await fetch(url, init);
    if (response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
      response = await readProgressResponse(response, options);
    }
    const text = await response.text();
    let parsed: unknown = null;
    let parsedAsJson = false;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
        parsedAsJson = true;
      } catch {
        parsed = { error: text };
      }
    }
    if (!response.ok) {
      if (response.status === 499) throw new DOMException('Operation cancelled.', 'AbortError');
      // errorBodyAsResult carries the route's STRUCTURED partial-failure
      // envelope (e.g. canvas_batch { ok:false, failedIndex, ... }) through as
      // a result. A non-JSON error body (an HTML 502 from a proxy, a foreign
      // service) is not that envelope — fall through to the throw path so the
      // caller still fails loudly with a nonzero exit.
      if (route.errorBodyAsResult && parsedAsJson) return parsed;
      const body =
        parsedAsJson && parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      const message =
        body && 'error' in body
          ? String(body.error)
          : `HTTP ${response.status}${text.length > 0 ? `: ${text.slice(0, 200)}` : ''}`;
      // Keep the server's structured fields, as a local invocation would.
      const { ok: _ok, error: _error, ...details } = body ?? {};
      throw new OperationError(
        message,
        toOperationErrorStatus(response.status),
        Object.keys(details).length > 0 ? details : undefined,
      );
    }
    return parsed;
  }
}
