/**
 * Operation registry: register/get/list plus the ONE execution path
 * (`executeOperation`: validate → run → emit) shared by HTTP, MCP, and CLI.
 *
 * SSE wiring: server.ts injects the workbench event emitter via
 * `setOperationEventEmitter` (same pattern as `setCanvasLayoutUpdateEmitter`).
 * Handlers never emit `canvas-layout-update` themselves for the final state —
 * `mutates: true` is the single source; extra events go through `ctx.emit`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canvasState } from '../canvas-state.js';
import { beginLayoutUpdate } from '../canvas-layout-events.js';
import { intentRegistry } from '../intent-registry.js';
import { humanPresence } from '../human-presence.js';
import { withCurrentActor } from '../attribution.js';
import { operationMutations } from '../mutation-history.js';
import { withoutExternalMcp } from '../mcp-app-runtime.js';
import { agentPresence, describeWrite } from '../agent-presence.js';
import type { CursorPoint } from '../../shared/agent-presence.js';
import { strokeTrail } from '../../shared/annotation-stroke.js';
import { checkScopeFence, checkScopeOwnership, describeOpTarget } from '../scope-fence.js';
import { CONTEXT_READ_OPS, contextReadFromPayload, pinnedBoardReads, graphReads } from '../context-reads.js';
import type { MemoryGraph } from '../../shared/memory-graph.js';
import { openBoardForWrite } from '../canvas-operations.js';
import { boardsPayload } from './ops/boards.js';
import type { PmxAxIntent, PmxAxIntentKind } from '../../shared/ax-intent.js';
import { OperationError, type Operation, type OperationContext, type OperationExecutionOptions } from './types.js';

const operations = new Map<string, Operation>();

export function registerOperation(op: Operation): void {
  if (operations.has(op.name)) {
    throw new Error(`Operation "${op.name}" is already registered.`);
  }
  operations.set(op.name, op);
}

export function getOperation(name: string): Operation {
  const op = operations.get(name);
  if (!op) throw new OperationError(`Unknown operation "${name}".`, 400);
  return op;
}

export function listOperations(): Operation[] {
  return [...operations.values()];
}

type OperationEventEmitter = (event: string, payload: Record<string, unknown>) => void;

let operationEventEmitter: OperationEventEmitter | null = null;

export function setOperationEventEmitter(emitter: OperationEventEmitter | null): void {
  operationEventEmitter = emitter;
}

export function getOperationEventEmitter(): OperationEventEmitter | null {
  return operationEventEmitter;
}

// Batch suppression belongs to its async call chain, never concurrent human
// operations (especially board switches while a batch waits on the network).
const suppressedEmits = new AsyncLocalStorage<boolean>();

function emitOperationEvent(event: string, payload: Record<string, unknown> = {}): void {
  if (isEmitSuppressed()) return;
  operationEventEmitter?.(event, payload);
}

function beginLayoutEmit(name: string, input: unknown): () => void {
  // A batch entry's frames are dropped; its batch publishes one layout afterwards.
  if (isEmitSuppressed()) return () => {};
  const record = asRecord(input);
  const id = name === 'node.update' ? record.id : name === 'jsonrender.stream' ? record.nodeId : undefined;
  const moving =
    name === 'canvas.apply-updates' ||
    (name === 'node.update' && (record.x !== undefined || record.y !== undefined || record.position !== undefined));
  return beginLayoutUpdate(emitOperationEvent, typeof id === 'string' ? id : undefined, moving);
}

/** True while operation SSE emits are being suppressed (inside a meta-op such as
 * canvas.batch). Ops whose effect depends on a live SSE emit firing — e.g.
 * mcpapp.open, whose canvas node is created as a side-effect of `ext-app-open` —
 * use this to reject loudly instead of silently no-op'ing in a suppressed run. */
export function isEmitSuppressed(): boolean {
  return suppressedEmits.getStore() === true;
}

/** Suppress this call chain's per-entry frames; the batch emits its final frame afterward. */
export async function runWithSuppressedEmits<T>(fn: () => Promise<T>): Promise<T> {
  return suppressedEmits.run(true, fn);
}

const INTENT_KINDS_BY_OPERATION: Record<string, readonly PmxAxIntentKind[]> = {
  'node.add': ['create'],
  'jsonrender.add': ['create'],
  'graph.add': ['create'],
  'group.create': ['create'],
  'node.update': ['move', 'edit'],
  'group.add': ['edit'],
  'group.remove': ['edit'],
  'edge.add': ['connect'],
  'node.remove': ['remove'],
};

function linkedIntentId(rawInput: unknown): string | undefined {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return undefined;
  const record = rawInput as Record<string, unknown>;
  if (record.intentId === undefined) return undefined;
  if (typeof record.intentId !== 'string' || record.intentId.trim().length === 0) {
    throw new OperationError('intentId must be a non-empty string.');
  }
  return record.intentId;
}

function allowedIntentKinds(name: string, rawInput: unknown): readonly PmxAxIntentKind[] | undefined {
  if (name === 'jsonrender.stream') {
    const input =
      rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {};
    return typeof input.nodeId === 'string' && input.nodeId.length > 0 ? ['edit'] : ['create'];
  }
  return INTENT_KINDS_BY_OPERATION[name];
}

/**
 * Ops exempt from auto-ghost SYNTHESIS only (explicit intent linking above is
 * unaffected). Stream appends arrive in rapid succession — a fresh ghost per
 * chunk is exactly the high-frequency churn class the batch exemption exists
 * for; the stream's CREATING call (no nodeId yet) still ghosts once.
 */
/**
 * A linked create that carries no x/y lands on its ghost, so the node appears
 * where the human watched it form. A group built from children keeps the frame
 * its children give it.
 */
function landOnGhost(name: string, rawInput: unknown, intentId: string): unknown {
  if (!INTENT_KINDS_BY_OPERATION[name]?.includes('create')) return rawInput;
  const input = asRecord(rawInput);
  if (typeof input.x === 'number' || typeof input.y === 'number') return rawInput;
  if (name === 'group.create' && Array.isArray(input.childIds) && input.childIds.length > 0) return rawInput;
  const position = intentRegistry.list().find((intent) => intent.id === intentId)?.position;
  return position ? { ...input, x: position.x, y: position.y } : rawInput;
}

function autoGhostExempt(name: string, rawInput: unknown): boolean {
  if (name !== 'jsonrender.stream') return false;
  const input =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {};
  return typeof input.nodeId === 'string' && input.nodeId.length > 0;
}

function settledNodeId(result: unknown, intent: PmxAxIntent): string | undefined {
  if (intent.kind === 'connect' || intent.kind === 'remove') return undefined;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined;
  const record = result as Record<string, unknown>;
  if (typeof record.nodeId === 'string') return record.nodeId;
  if (record.node && typeof record.node === 'object' && !Array.isArray(record.node)) {
    const id = (record.node as Record<string, unknown>).id;
    if (typeof id === 'string') return id;
  }
  if (typeof record.groupId === 'string') return record.groupId;
  return typeof record.id === 'string' ? record.id : undefined;
}

/** Verb for the synthesized auto-ghost chip, per intent kind. */
const AUTO_GHOST_VERBS: Record<string, string> = {
  create: 'Adding',
  move: 'Moving',
  edit: 'Updating',
  connect: 'Connecting',
  remove: 'Removing',
};

const AUTO_GHOST_EDGE_TYPES = new Set(['flow', 'depends-on', 'relation', 'references']);

/**
 * Build a valid signal input for a synthesized ghost, or null when the raw
 * input can't satisfy the kind's required fields (e.g. a create with server
 * auto-placement has no position to ghost at) — in that case the mutation
 * simply runs unghosted.
 */
function autoGhostInput(name: string, rawInput: unknown, kind: string): Record<string, unknown> | null {
  const body =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {};
  const subject =
    typeof body.title === 'string' && body.title.trim()
      ? body.title.trim().slice(0, 80)
      : typeof body.type === 'string'
        ? `${body.type} node`
        : typeof body.id === 'string'
          ? body.id
          : name.split('.')[0];
  const base = {
    kind,
    label: `${AUTO_GHOST_VERBS[kind] ?? 'Changing'} ${subject}`,
    ...(typeof body.type === 'string' ? { nodeType: body.type } : {}),
    source: 'auto',
    auto: true,
    ttlMs: 6000,
  };
  const position = typeof body.x === 'number' && typeof body.y === 'number' ? { x: body.x, y: body.y } : undefined;
  switch (kind) {
    case 'create':
      return position ? { ...base, position } : null;
    case 'move':
      return typeof body.id === 'string' && position ? { ...base, nodeId: body.id, position } : null;
    case 'edit':
    case 'remove':
      return typeof body.id === 'string' ? { ...base, nodeId: body.id } : null;
    case 'connect': {
      if (typeof body.from !== 'string' || typeof body.to !== 'string') return null;
      if (body.toBoardId && body.toBoardId !== canvasState.activeBoardId) return null;
      const edgeType = typeof body.type === 'string' && AUTO_GHOST_EDGE_TYPES.has(body.type) ? body.type : 'flow';
      return { ...base, nodeType: undefined, edge: { from: body.from, to: body.to, type: edgeType } };
    }
    default:
      return null;
  }
}

export interface ExecuteOperationMeta extends OperationExecutionOptions {
  /** Apply hosted projection rules to a new command, never to a replayed receipt. */
  prepareBoardEdit?: (input: Record<string, unknown>) => Record<string, unknown>;
  /** Hosted batches run synchronously on the checked draft, never via the local partial-success handler. */
  boardBatch?: (ctx: OperationContext) => object & { then?: never };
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

/**
 * Agent presence (rail-chrome-v2 phase 2): every agent-originated MUTATION —
 * the same calls that synthesize auto-ghosts — touches the caller's presence
 * as `tooling`. Reads never do (polling an agent's own context is not work).
 * Presence must never break the mutation, so this is fire-and-forget.
 */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * Ops that change which group a node belongs to — a held member is a held
 * target. `node.update` is here because `node.update {id:G, children:[X]}`
 * reparents X: the scope fence already counts that as a write to X
 * (`scope-fence.ts` `groupChildren`), and the edit-lock must agree, or a
 * human's in-progress drag is overridden through the ordinary reparent path.
 */
const MEMBERSHIP_OPS = new Set(['node.remove', 'group.remove', 'group.add', 'group.create', 'node.update']);

/** The node an agent write targets, if a human currently holds it. */
function heldByHuman(name: string, rawInput: unknown): { nodeId: string; name: string } | null {
  const locked = humanPresence.lockedNodes();
  if (locked.size === 0) return null;
  const input = asRecord(rawInput);
  const foreignTarget = name === 'edge.add' && input.toBoardId && input.toBoardId !== canvasState.activeBoardId;
  const ids = [input.id, input.nodeId, input.groupId, input.from, ...(foreignTarget ? [] : [input.to])].filter(
    isString,
  );
  if (
    [
      'canvas.apply-updates',
      'node.update',
      'node.remove-shared',
      'edge.connect-selection',
      'group.add',
      'group.create',
    ].includes(name) ||
    (name === 'node.add' && input.type === 'group')
  ) {
    // Fence and lock targets must agree, including translated children and
    // the automatic parent frames re-fitted by a child write.
    ids.push(...(describeOpTarget(getOperation(name), rawInput).nodeIds ?? []));
  }
  if (MEMBERSHIP_OPS.has(name) || (canvasState.boardWriter && name === 'node.add' && input.type === 'group')) {
    for (const key of ['childIds', 'children']) {
      const list = input[key];
      if (Array.isArray(list)) ids.push(...list.filter(isString));
    }
    // node.update carries the reparent list under data.children too.
    const data = asRecord(input.data);
    if (Array.isArray(data.children)) ids.push(...data.children.filter(isString));
  }
  if (name === 'node.remove' || name === 'node.remove-shared' || name === 'group.remove') {
    // Removing a group dissolves it: every member changes hands too.
    for (const id of [...ids]) {
      const node = canvasState.getNode(id);
      if (node?.type === 'group' && Array.isArray(node.data.children)) ids.push(...node.data.children.filter(isString));
    }
  }
  for (const id of ids) {
    const name = locked.get(id);
    if (name) return { nodeId: id, name };
  }
  return null;
}

/** The node an operation touched — the agent cursor glides there. */
function nodeIdFromResult(record: Record<string, unknown>): string | null {
  if (typeof record.id === 'string') return record.id;
  const node = asRecord(record.node);
  return typeof node.id === 'string' ? node.id : null;
}

function touchedNodeId(rawInput: unknown, result: unknown): string | null {
  const input = asRecord(rawInput);
  if (typeof input.id === 'string') return input.id;
  if (typeof input.nodeId === 'string') return input.nodeId;
  const res = asRecord(result);
  const direct = nodeIdFromResult(res);
  if (direct) return direct;
  // canvas.batch: park the presence cursor on the LAST op that touched a node —
  // batch-writing agents (ghost-approved creates) otherwise never get a focus,
  // which left their cursor invisible through entire rounds of work.
  if (Array.isArray(res.results)) {
    for (let i = res.results.length - 1; i >= 0; i -= 1) {
      const id = nodeIdFromResult(asRecord(res.results[i]));
      if (id) return id;
    }
  }
  return null;
}

/**
 * Ops that are writes for PRESENCE purposes but must not touch it themselves:
 * the presence endpoint (it IS the explicit phase — a derived `tooling` touch
 * would clobber it) and activity ingest (observeActivity already mapped it,
 * and re-touching after a `session-end` would resurrect the writer).
 */
const PRESENCE_EXEMPT_OPS = new Set([
  'node.app', // A person's app reads and responses never enter the shared timeline.
  'board.library', // Filing or listing boards is not an edit to the open board.
  'settings.set',
  'ax.presence.set',
  'ax.presence.get',
  'ax.activity.ingest',
  'human.presence.set',
  'human.presence.get',
  // Recording a context read is instrumentation of a read, not a write.
  'ax.reads.record',
  // Backup and restore are maintenance of the library file, not edits.
  'backup.run',
  'backup.schedule',
  'backup.restore',
  // Writing an export file shares nothing by itself and edits nothing.
  'export.run',
  // Camera and attention controls are observation/navigation, not edits.
  // They must not create a writer, bump opCount, or refresh an existing one.
  'viewport.set',
  'view.fit',
  'node.focus',
  'tour.go',
  'tour.exit',
  'camera.move',
  'ax.focus.set',
  // Agent messages are not board edits and stay out of the shared activity feed.
  'messages.run',
  'messages.session.start',
  'messages.session.renew',
  'messages.session.end',
  'messages.mode.set',
]);

/** Layout mutations AND non-GET AX writes (work items, gates, evidence, steering) are agent activity. */
function isPresenceWrite(op: Operation): boolean {
  if (PRESENCE_EXEMPT_OPS.has(op.name)) return false;
  return op.mutates || (op.http != null && op.http.method !== 'GET');
}

function notePresence(
  name: string,
  rawInput: unknown,
  meta: ExecuteOperationMeta,
  op: Operation,
  result: unknown,
  activity: ReturnType<typeof describeWrite> | undefined,
  erasedStroke?: CursorPoint[],
): void {
  if (!isPresenceWrite(op) || meta.suppressAutoGhost) return;
  const input = asRecord(rawInput);
  if (name === 'board.move-selection' && (input.preview === true || asRecord(result).replayed === true)) return;
  // Delivery plumbing (claim/mark) must not book an anonymous transport
  // writer nor spam the timeline: attribute it to the consumer that marked,
  // and record no activity row — the Steer row flipping to delivered IS the
  // signal the human reads.
  const isDeliveryOp = name.startsWith('ax.delivery.');
  try {
    const touched = touchedNodeId(rawInput, result);
    // Work items, gates, and evidence results carry ids too — only a REAL
    // canvas node may become the cursor's focus (orchestration review #9:
    // the cursor aimed at a work-item id and pointed at nothing).
    const focusNodeId = touched && canvasState.getNode(touched) ? touched : null;
    const annotation =
      name === 'annotation.add' || name === 'annotation.update'
        ? canvasState.getAnnotations().find((a) => a.id === asRecord(asRecord(result).annotation).id)
        : undefined;
    const points = erasedStroke ?? annotation?.points;
    const edge = name === 'edge.add' ? asRecord(result) : null;
    const destination =
      edge && (!edge.toBoardId || edge.toBoardId === canvasState.activeBoardId) && typeof edge.to === 'string'
        ? canvasState.getNode(edge.to)
        : undefined;
    const { summary, nodeId } = activity ?? describeWrite(name, rawInput, result);
    // One click can only revert one entry. Never label a partial undo as the whole write.
    const mutations = operationMutations.getStore();
    const mutationId = mutations?.length === 1 ? mutations[0] : undefined;
    const consumerIdentity =
      isDeliveryOp && typeof input.consumer === 'string' && input.consumer.trim() ? input.consumer.trim() : null;
    agentPresence.touch({
      source: meta.source ?? 'api',
      agentId: typeof input.agentId === 'string' ? input.agentId : (consumerIdentity ?? null),
      phase: 'tooling',
      derivedTooling: true,
      detail: name,
      ...(edge && nodeId ? { focusNodeId: nodeId } : focusNodeId ? { focusNodeId } : {}),
      ...(destination && typeof edge?.id === 'string'
        ? { trail: { id: crypto.randomUUID(), edgeId: edge.id, relationTargetId: destination.id, points: [] } }
        : {}),
      ...(points?.length
        ? {
            trail: {
              id: crypto.randomUUID(),
              points: name === 'annotation.update' ? points.slice(-1) : strokeTrail(points),
              ...(annotation ? { annotationId: annotation.id } : {}),
            },
          }
        : {}),
      // Marking a steer is not board work: it must not move the agent to the board that happens to be open.
      op: !isDeliveryOp,
      ...(isDeliveryOp ? {} : { activity: { op: name, summary, nodeId, mutationId } }),
    });
  } catch {
    // never let presence bookkeeping fail a mutation
  }
}

const operationTarget = new AsyncLocalStorage<{ boardId: string; agentId?: string }>();

/** Also used by batch's internal node path, which does not dispatch an operation. */
export function validateOperationTarget(name: string, input: Record<string, unknown>): string | undefined {
  const inherited = operationTarget.getStore();
  const target = input.targetBoardId === undefined ? inherited?.boardId : input.targetBoardId;
  if (target === undefined) return undefined;
  if (typeof target !== 'string' || !target.trim())
    throw new OperationError('targetBoardId must be an existing board ID.');
  if (
    inherited &&
    (target !== inherited.boardId || (input.agentId !== undefined && input.agentId !== inherited.agentId))
  )
    throw new OperationError('Nested operations must retain their board and agent identity.', 409);
  if (name === 'board.update' && input.id !== target)
    throw new OperationError('Board id conflicts with targetBoardId. Rebind before editing another board.', 409);
  for (const key of [
    'board',
    'expectedBoardId',
    'destinationBoardId',
    ...(name === 'board.image' ? ['boardId'] : []),
    ...(name === 'board.move-selection' ? ['sourceBoardId'] : []),
  ]) {
    if (input[key] !== undefined && input[key] !== target)
      throw new OperationError(`${key} conflicts with targetBoardId. Rebind before targeting another board.`, 409);
  }
  if (
    [
      'board.open',
      'board.create',
      'board.create-from',
      'board.pin',
      'board.unpin',
      'board.delete',
      'board.delete-confirmed',
      'board.approval',
      'board.library',
      'backup.restore',
    ].includes(name) ||
    name.startsWith('knowledge.') ||
    name.startsWith('webview.')
  )
    throw new OperationError('This operation controls the shared view or workspace, not a scoped board.', 409);
  return target;
}

export async function executeOperation(
  name: string,
  rawInput: unknown,
  meta: ExecuteOperationMeta = {},
): Promise<unknown> {
  const input = asRecord(rawInput);
  if (canvasState.boardWriter && input.targetBoardId !== undefined && input.targetBoardId !== canvasState.activeBoardId)
    throw new OperationError('Use the board bound to this request.', 403);
  const target = validateOperationTarget(name, input);
  if (target === undefined) return executeOnCurrentBoard(name, rawInput, meta);
  const agentId =
    operationTarget.getStore()?.agentId ?? (typeof input.agentId === 'string' ? input.agentId : undefined);
  return operationTarget.run({ boardId: target, agentId }, () =>
    canvasState.withBoard(target, () => executeOnCurrentBoard(name, { ...input, agentId }, meta)),
  );
}

async function executeOnCurrentBoard(name: string, rawInput: unknown, meta: ExecuteOperationMeta): Promise<unknown> {
  // Check before attribution, board auto-open, ghosts, or any handler writes.
  meta.signal?.throwIfAborted();
  // Attribution follows this call chain across awaits and nested operations.
  const inputAgentId = asRecord(rawInput).agentId;
  return withCurrentActor(
    {
      actor: meta.humanAuthor ? 'human' : 'agent',
      source: meta.humanAuthor ? 'browser' : (meta.source ?? 'api'),
      ...(typeof inputAgentId === 'string' && inputAgentId.trim() ? { agentId: inputAgentId.trim() } : {}),
    },
    async () => {
      const input = asRecord(rawInput);
      const deliversContext =
        !['node.get', 'context.get'].includes(name) ||
        (input.contextDelivery !== false && input.contextDelivery !== 'false');
      const recordRead = CONTEXT_READ_OPS.has(name) && deliversContext && !meta.fromWorkbench && !meta.proxiedRead;
      const requestedBoard =
        recordRead && 'board' in getOperation(name).inputShape && isString(input.board) && input.board.trim()
          ? input.board.trim()
          : null;
      const readBoardId = requestedBoard ?? canvasState.activeBoardId;
      const readPins = recordRead
        ? requestedBoard
          ? (canvasState.readBoard(requestedBoard, false)?.state.contextPins ?? [])
          : [...canvasState.contextPinnedNodeIds]
        : [];
      const execute = () => operationMutations.run([], () => executeOperationInner(name, rawInput, meta));
      // Camera and drag frames keep their trailing save. Only boards that
      // schedule a write in this call chain participate in the commit.
      const op = getOperation(name);
      const run = () =>
        !['canvas.apply-updates', 'node.focus', 'viewport.set', 'view.fit', 'camera.move', 'tour.go'].includes(name) &&
        (op.mutates || (op.http && op.http.method !== 'GET'))
          ? canvasState.withLocalSaves(execute)
          : execute();
      // False is a caller-imposed restriction, never a grant of authority.
      // DELETE invokers encode it as a query string.
      const result = await (input.allowExternalMcp === false || input.allowExternalMcp === 'false'
        ? withoutExternalMcp(run)
        : run());
      if (recordRead) {
        const base = {
          channel: 'operation' as const,
          resource: name,
          source: meta.source ?? 'api',
          consumer: isString(input.consumer) && input.consumer.trim() ? input.consumer.trim() : null,
          agentId: isString(input.agentId) && input.agentId.trim() ? input.agentId.trim() : null,
        };
        if (name === 'memory-graph.get') {
          for (const read of graphReads(base, result as MemoryGraph)) canvasState.recordContextRead(read, read.boardId);
        } else {
          canvasState.recordContextRead(
            contextReadFromPayload({ ...base, pinnedNodeIds: readPins }, result),
            readBoardId,
          );
        }
        if (name === 'context.get') {
          for (const read of pinnedBoardReads(base, result)) canvasState.recordContextRead(read, read.boardId);
        }
      }
      return result;
    },
  );
}

/** Workspace preferences, board deletion and import review require the human workbench. */
const HUMAN_ONLY_OPS = new Set(['settings.set', 'board.delete', 'import.request', 'import.cancel', 'import.commit']);
const TRUSTED_HUMAN_ONLY_OPS = new Set([
  'board.delete',
  'board.delete-confirmed',
  'board.approval',
  'canvas.clear-with-snapshot',
  'node.remove-local',
  'node.app',
  'import.request',
  'import.cancel',
  'import.commit',
  // Agent-message transcripts and consent belong to the person at the workbench.
  'messages.sessions.get',
  'messages.mode.set',
]);

/**
 * Writes that need a board beyond the layout mutations: canvas-bound AX items,
 * pins, snapshots and app nodes. `canvas.clear` on Home clears nothing, so it
 * never opens a board it would then wipe.
 */
const BOARD_WRITE_OPS = new Set(['pin.set', 'snapshot.save', 'mcpapp.open', 'diagram.open']);

const CANVAS_BOUND_AX_WRITE_PREFIXES = [
  'ax.work.',
  'ax.review.',
  'ax.approval.',
  'ax.elicitation.',
  'ax.mode.',
] as const;

function isCanvasBoundAxWrite(name: string): boolean {
  if (name === 'ax.focus.set' || name === 'ax.policy.set') return true;
  return CANVAS_BOUND_AX_WRITE_PREFIXES.some((prefix) => name.startsWith(prefix)) && !name.endsWith('.await');
}

function needsOpenBoard(op: Operation): boolean {
  if (op.name === 'canvas.clear' || PRESENCE_EXEMPT_OPS.has(op.name)) return false;
  return op.mutates || BOARD_WRITE_OPS.has(op.name) || isCanvasBoundAxWrite(op.name);
}

export function assertAgentWriteAllowed(name: string, rawInput: unknown, writerKey: string) {
  const op = getOperation(name);
  const historyWrite =
    !!canvasState.boardWriter && (name === 'canvas.undo' || name === 'canvas.redo' || name === 'snapshot.restore');
  if ((historyWrite || (canvasState.boardWriter && name === 'arrange')) && humanPresence.lockedNodes().size)
    throw new OperationError('A card is being edited. Retry after the gesture ends.', 409);
  const refusal =
    op.mutates ||
    historyWrite ||
    name === 'knowledge.category-set' ||
    name === 'knowledge.category-remove' ||
    name === 'knowledge.relation-preset-set' ||
    name === 'knowledge.relation-preset-remove' ||
    name === 'knowledge.folder-set' ||
    (name === 'board.library' && asRecord(rawInput).operation !== 'list') ||
    (name === 'board.update' && ['folder', 'relationVocabulary'].some((key) => Object.hasOwn(asRecord(rawInput), key)))
      ? checkScopeFence(op, rawInput, writerKey)
      : name === 'ax.policy.set'
        ? checkScopeOwnership(rawInput, writerKey)
        : null;
  if (refusal) throw new OperationError(`Outside the agent scope: ${refusal}`, 403);
  const held = op.mutates && heldByHuman(name, rawInput);
  if (held)
    throw new OperationError(
      `Node "${held.nodeId}" is being edited by ${held.name} right now — requeue this change and try again in a moment.`,
      409,
    );
}

async function executeOperationInner(name: string, rawInput: unknown, meta: ExecuteOperationMeta): Promise<unknown> {
  meta.signal?.throwIfAborted();
  const operationContext: OperationContext = {
    emit: emitOperationEvent,
    signal: meta.signal,
    proxiedRead: meta.proxiedRead,
    session: meta.session,
    source: meta.source,
    // Progress is observational. A disconnected observer must not erase the
    // receipt of a completed write or strand a batch's final layout emit.
    onProgress: meta.onProgress
      ? async (progress) => {
          try {
            await meta.onProgress!(progress);
          } catch (error) {
            if (!meta.signal?.aborted) console.error(`[operation] progress callback failed for ${name}:`, error);
          }
        }
      : undefined,
  };
  const op = getOperation(name);
  const storedCreation =
    (['node.add', 'group.create', 'edge.add'].includes(name) &&
      (asRecord(rawInput).destinationBoardId !== undefined || asRecord(rawInput).requestId !== undefined)) ||
    (['graph.add', 'jsonrender.add'].includes(name) &&
      asRecord(rawInput).destinationBoardId !== undefined &&
      !canvasState.boardWriter);
  if (HUMAN_ONLY_OPS.has(name) && !meta.fromWorkbench) {
    throw new OperationError('This action requires the human in the workbench.', 403);
  }
  if (TRUSTED_HUMAN_ONLY_OPS.has(name) && !meta.humanAuthor) {
    throw new OperationError('This action requires trusted human authority.', 403);
  }
  // Steering is the human's channel to agents; no agent transport may write it,
  // directly or as a node interaction.
  if (
    (name === 'ax.steer' || (name === 'ax.interaction.submit' && asRecord(rawInput).type === 'ax.steer')) &&
    !meta.humanAuthor
  ) {
    // Same envelope as an interaction rejection, so transports that relay one keep the 403.
    throw new OperationError('Only the human in the workbench can send steering.', 403, {
      status: 403,
      code: 'human-only',
    });
  }
  const writer = canvasState.boardWriter;
  if (name === 'node.app') {
    if (writer) throw new OperationError('Use the authenticated shared card route.', 403);
    return op.execute(rawInput, operationContext);
  }
  const batch = name === 'canvas.batch' && meta.boardBatch;
  if (batch && !writer?.agent) throw new OperationError('Authenticated board writer required.', 403);
  if (writer && (op.executeInTransaction || batch)) {
    const input = asRecord(rawInput);
    const key = z.uuid().safeParse(input.requestId);
    if (!key.success) throw new OperationError('A UUID requestId is required.');
    const events: Array<[string, Record<string, unknown>]> = [];
    let changed = false;
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const emitLayout = beginLayoutEmit(name, input);
    const result = canvasState.commitEdit(
      key.data,
      name === 'canvas.apply-updates' && input.arrange === true ? 'arrange' : name,
      fingerprint,
      () => {
        if (writer.agent) assertAgentWriteAllowed(name, input, writer.agent);
        if (input.expectedBoardId !== undefined && input.expectedBoardId !== canvasState.activeBoardId)
          throw new OperationError('Board changed.', 409);
        if (name.startsWith('import.')) {
          const job = typeof input.id === 'string' && canvasState.getDocumentImport(input.id);
          if (!job || job.boardId !== canvasState.activeBoardId || !canvasState.hasAttachmentCard(job.attachmentId))
            throw new OperationError('Import unavailable.', 403);
          if (writer.agent && !canvasState.sponsoredImportRequests().some((entry) => entry.id === job.id))
            throw new OperationError('Import unavailable.', 403);
          if (job.status !== input.expectedStatus)
            throw new OperationError('Import changed. Refresh before retrying.', 409);
        } else if (
          name === 'node.update' &&
          input.expectedContentRevision !== undefined &&
          !['children', 'collapsed', 'pinned', 'position', 'size'].some((k) => k in input)
        ) {
          const node = typeof input.id === 'string' ? canvasState.getNode(input.id) : null;
          if (!node || input.expectedContentRevision !== (node.contentRevision ?? 0))
            throw new OperationError('Card changed. Your draft was not saved.', 409, {
              currentRevision: node?.contentRevision ?? null,
            });
        } else if (
          !(name === 'node.add' && input.type !== 'group') &&
          // A person's new mark appends to the current board. The add operation rejects ID collisions.
          !(name === 'annotation.add' && !writer.agent) &&
          // A question is immutable. Its pending status guards the first answer even if other cards changed.
          !(name === 'ax.elicitation.respond' && !writer.agent) &&
          // A human pin delta merges into the current set without replacing another tab's pins.
          !(name === 'pin.set' && !writer.agent && (input.mode === 'add' || input.mode === 'remove')) &&
          input.expectedBoardRevision !== canvasState.boardStorageRevision
        ) {
          console.warn(
            '[board-conflict]',
            JSON.stringify({
              board: canvasState.activeBoardId,
              operation: name,
              nodeId:
                name.startsWith('node.') && typeof input.id === 'string' && /^[\w-]{1,100}$/.test(input.id)
                  ? input.id
                  : undefined,
              status: 409,
              requestId: key.data,
              actor: writer.agent ? 'agent' : 'human',
              subjectHash: createHash('sha256').update(writer.subject).digest('hex').slice(0, 16),
              expected: typeof input.expectedBoardRevision === 'number' ? input.expectedBoardRevision : null,
              actual: canvasState.boardStorageRevision,
            }),
          );
          throw new OperationError('Board changed. Refresh before retrying.', 409, {
            currentRevision: canvasState.boardStorageRevision,
          });
        }
        if (input.destinationBoardId !== undefined) throw new OperationError('Use the board bound to this request.');
        changed = true;
        const ctx: OperationContext = {
          ...operationContext,
          emit: (event, payload = {}) => events.push([event, payload]),
        };
        if (batch) return batch(ctx);
        const { requestId: _, ...command } = meta.prepareBoardEdit?.(input) ?? input;
        return op.executeInTransaction!(command, ctx);
      },
      z.record(z.string(), z.number().int().nonnegative()).parse(input.expectedTargetRevisions ?? {}),
    );
    for (const [event, payload] of events) emitOperationEvent(event, payload);
    if (changed && ['canvas.undo', 'canvas.redo', 'snapshot.restore'].includes(name))
      emitOperationEvent('ax-state-changed', {});
    if (changed && (op.mutates || batch)) emitLayout();
    return result;
  }
  // Embedded clients carry their captured board through the transport. Refuse
  // stale writes before Home can auto-open a recent board or any mutation runs.
  const rawExpectedBoard = asRecord(rawInput).expectedBoardId;
  // HTTP DELETE query values are strings, including Home's JSON null.
  const expectedBoard = rawExpectedBoard === 'null' ? null : rawExpectedBoard;
  // Relocations check their durable receipt first, then their explicit source board.
  if (name !== 'board.move-selection' && expectedBoard !== undefined && expectedBoard !== canvasState.activeBoardId) {
    throw new OperationError('The active board changed. Refresh before retrying this action.', 409);
  }
  // File drops carry their captured board through the HTTP round trip. Check
  // before opening a recent board from Home, not just before reading the file.
  const capturedBoard = asRecord(rawInput).boardId;
  if (name === 'node.add' && typeof capturedBoard === 'string' && capturedBoard !== canvasState.activeBoardId) {
    throw new OperationError('The board changed while the file was loading.', 409);
  }
  if (!canvasState.activeBoardId && needsOpenBoard(op) && !storedCreation) {
    openBoardForWrite();
    if (canvasState.activeBoardId) emitOperationEvent('boards-changed', boardsPayload());
  }
  // Scope fence (design item 4): an attached agent's writes must stay inside
  // the fence the human granted. Reads and the human's own writes pass, and
  // the fence itself is the human's to set — an agent cannot clear or widen it.
  if (!meta.fromWorkbench) {
    // Fence identity: the same key presence uses — the write's agentId when it
    // carries one, else its transport/source label.
    const rawAgentId = asRecord(rawInput).agentId;
    const writerKey = typeof rawAgentId === 'string' && rawAgentId.trim() ? rawAgentId.trim() : (meta.source ?? 'api');
    assertAgentWriteAllowed(name, rawInput, writerKey);
  }
  // Some responses contain only IDs. Capture titles in the synchronous handler
  // before another write can rename a card while the registry awaits the result.
  let activity: ReturnType<typeof describeWrite> | undefined;
  if (!meta.suppressAutoGhost) {
    operationContext.captureActivity = (result) => {
      try {
        activity = describeWrite(name, rawInput, result);
      } catch {
        // Presence must never fail a completed mutation or mislabel its Undo.
        activity = { summary: '', nodeId: null };
      }
    };
  }
  if (storedCreation) {
    const revision = canvasState.getContentRevision().revision;
    meta.signal?.throwIfAborted();
    const result = await op.execute(rawInput, operationContext);
    const destination = asRecord(rawInput).destinationBoardId ?? canvasState.activeBoardId;
    if (destination === canvasState.activeBoardId || revision !== canvasState.getContentRevision().revision)
      emitOperationEvent('canvas-layout-update', { layout: canvasState.getLayout() });
    emitOperationEvent('boards-changed', boardsPayload());
    if (destination === canvasState.activeBoardId) notePresence(name, rawInput, meta, op, result, activity);
    return result;
  }
  const linkedId = linkedIntentId(rawInput);
  // A ghost that expired QUIETLY (no veto) does not block its mutation — the
  // write proceeds unlinked (and takes the auto-ghost path below). Vetoed and
  // already-committing intents still refuse inside runCommit.
  const intentId = linkedId && intentRegistry.commitDisposition(linkedId) !== 'absent' ? linkedId : undefined;
  const allowedKinds = intentId ? allowedIntentKinds(name, rawInput) : undefined;
  if (intentId && !allowedKinds) {
    throw new OperationError(`Operation "${name}" cannot be committed through a ghost intent.`);
  }
  if (intentId) {
    const input = landOnGhost(name, rawInput, intentId);
    return intentRegistry.runCommit(
      intentId,
      allowedKinds!,
      async () => {
        meta.signal?.throwIfAborted();
        const emitLayout = beginLayoutEmit(name, input);
        const result = await op.execute(input, operationContext);
        if (op.mutates) emitLayout();
        notePresence(name, input, meta, op, result, activity);
        return result;
      },
      settledNodeId,
    );
  }

  // Auto-ghost: an agent-originated visible mutation with NO explicit intent
  // still shows its move on the canvas — a server-synthesized ghost that
  // settles the moment the mutation lands (the client's minimum-dwell keeps
  // the flash perceptible). Explicit canvas_intent signalling stays the
  // richer path (labels, reasons, a real veto window before the mutation).
  const autoKinds = allowedIntentKinds(name, rawInput);
  if (
    autoKinds &&
    !meta.suppressAutoGhost &&
    !autoGhostExempt(name, rawInput) &&
    process.env.PMX_CANVAS_AUTO_INTENT !== '0'
  ) {
    // Ghost synthesis must NEVER break the mutation: skip silently when the
    // input can't satisfy a kind's required fields or signalling throws.
    let ghost: PmxAxIntent | null = null;
    try {
      for (const kind of autoKinds) {
        const input = autoGhostInput(name, rawInput, kind);
        if (input) {
          ghost = intentRegistry.signal(input);
          break;
        }
      }
    } catch {
      ghost = null;
    }
    if (ghost) {
      const ghostId = ghost.id;
      try {
        meta.signal?.throwIfAborted();
        const emitLayout = beginLayoutEmit(name, rawInput);
        const result = await op.execute(rawInput, operationContext);
        if (op.mutates) emitLayout();
        intentRegistry.clear(ghostId, { settledNodeId: settledNodeId(result, ghost) ?? undefined });
        notePresence(name, rawInput, meta, op, result, activity);
        return result;
      } catch (error) {
        intentRegistry.clear(ghostId);
        throw error;
      }
    }
  }

  const beforeBoard = canvasState.activeBoardId;
  const erasedStroke =
    name === 'annotation.remove'
      ? canvasState.getAnnotations().find((a) => a.id === asRecord(rawInput).id)?.points
      : undefined;
  const beforeRevision = ['board.create-from', 'board.delete', 'board.move-selection'].includes(name)
    ? canvasState.getContentRevision().revision
    : null;
  meta.signal?.throwIfAborted();
  const emitLayout = beginLayoutEmit(name, rawInput);
  const result = await op.execute(rawInput, operationContext);
  // Library writes can invalidate relations on the open board without being
  // layout mutations themselves. Publish those clocks once, after the write.
  if (
    op.mutates ||
    (beforeRevision !== null &&
      beforeBoard === canvasState.activeBoardId &&
      beforeRevision !== canvasState.getContentRevision().revision)
  )
    emitLayout();
  notePresence(name, rawInput, meta, op, result, activity, erasedStroke);
  return result;
}
