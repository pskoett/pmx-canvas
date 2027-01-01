import { createHash } from 'node:crypto';
import { z } from 'zod';
import { namedEdgeActor } from '../src/server/attribution.js';
import { edgeAuthorName } from '../src/shared/relations.js';
import { humanPresence } from '../src/server/human-presence.js';
import { boardCatalogEpoch, canvasState } from '../src/server/canvas-state.js';
import { canvasBundleStamp, serverPackageVersion } from '../src/server/canvas-assets.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { assertAgentWriteAllowed } from '../src/server/operations/registry.js';
import { matchOperationPath, readOperationInput } from '../src/server/operations/http.js';
import { OperationError } from '../src/server/operations/types.js';
import { workbenchToken } from '../src/server/workbench-auth.js';
import { packPollImages } from '../src/server/workbench-images.js';
import { renderWikiMarkdown } from '../src/server/wiki-links.js';
import type { SharedBoard, SharedSnapshot } from './shared-board.js';
import { sharedHttp } from './shared-http.js';
import { handleJsonRenderView, handleNodeSurface } from '../src/server/surface-routes.js';
import { normalizeWebpageUrl } from '../src/server/webpage-node.js';

/** Fetch outside the transaction, after authorization and the replay check. */
export class WebpageSnapshotRequired extends Error {}

const rect = { x: z.number(), y: z.number() };
const size = { width: z.number().positive(), height: z.number().positive() };
const geometry = {
  ...z.object({ ...rect, ...size }).partial().shape,
  position: z.strictObject(rect).optional(),
  size: z.strictObject(size).optional(),
};
const fields = {
  title: z.string().optional(),
  content: z.string().optional(),
  html: z.string().optional(),
  children: z.array(z.string()).optional(),
  collapsed: z.boolean().optional(),
  pinned: z.boolean().optional(),
  data: z
    .strictObject({
      display: z.string().optional(),
      userResized: z.boolean().optional(),
      rendered: z.string().optional(),
      color: z.string().optional(),
      boardId: z.string().optional(),
    })
    .optional(),
};
const nodeCreate = z.strictObject({
  ...fields,
  type: z.enum([
    'markdown',
    'context',
    'trace',
    'ledger',
    'diff',
    'status',
    'board',
    'prompt',
    'response',
    'group',
    'html',
    'mermaid',
    'image',
    'webpage',
    'mcp-app',
  ]),
  ...geometry,
  url: z.string().optional(),
});
const planCreate = z.strictObject({
  type: z.literal('status'),
  title: z.string().trim().min(1),
  data: z.strictObject({ workState: z.literal('todo'), detail: z.string() }),
});
// People edit the whole task form. Agents keep the strict update schema.
const taskPatch = z.strictObject({
  id: z.string(),
  title: z.string(),
  data: z.strictObject({ workState: z.string(), detail: z.string(), progress: z.number().nullable() }),
});
const nodePatch = z.strictObject({
  ...fields,
  id: z.string(),
  url: z.string().optional(),
  persistFile: z.literal(false).optional(),
  spec: z.record(z.string(), z.unknown()).optional(),
  graphType: z.string().optional(),
  data: z.union([fields.data.unwrap(), z.array(z.record(z.string(), z.unknown()))]).optional(),
  xKey: z.string().optional(),
  yKey: z.string().optional(),
  chartHeight: z.number().positive().optional(),
  strictSize: z.boolean().optional(),
  arrangeLocked: z.boolean().optional(),
});
const batch = z.strictObject({
  updates: z.array(
    z.strictObject({
      id: z.string(),
      position: z.object(rect).optional(),
      size: z.object(size).optional(),
      zIndex: z.number().optional(),
      collapsed: z.boolean().optional(),
      pinned: z.boolean().optional(),
    }),
  ),
  recordHistory: z.boolean().optional(),
});
export const editorOps = [
  'node.add',
  'node.update',
  'node.remove',
  'edge.add',
  'edge.connect-selection',
  'edge.update',
  'edge.remove',
  'group.create',
  'group.add',
  'group.remove',
  'annotation.add',
  'annotation.update',
  'annotation.remove',
  'arrange',
  'canvas.apply-updates',
  'canvas.undo',
  'canvas.redo',
  'snapshot.save',
  'snapshot.restore',
  'snapshot.delete',
  'board.update',
  'jsonrender.add',
  'graph.add',
  'render.workboard',
  'ax.work.create',
  'ax.work.update',
  'ax.elicitation.request',
] as const;
// Agents can ask a question, but only a person in the workbench can answer it.
const browserOps = [...editorOps, 'ax.elicitation.respond'] as const;
let catalogRevision = 0;
function catalog(data: SharedSnapshot) {
  return {
    catalogEpoch: boardCatalogEpoch,
    catalogRevision: ++catalogRevision,
    reloadRevision: 0,
    boardGeneration: 1,
    activeBoardId: data.board.id,
    boards: data.boards.map((b) => ({
      ...b,
      ...(b.id === data.board.id && data.pins.boardPinned
        ? { pin: { pinnedBy: { actor: 'human', source: 'browser' } } }
        : {}),
      folder: null,
    })),
  };
}
function layout(data: SharedSnapshot) {
  return {
    viewport: data.board.viewport,
    annotations: data.board.annotations,
    nodes: data.board.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      size: n.size,
      zIndex: n.zIndex,
      collapsed: n.collapsed,
      pinned: false,
      contentRevision: n.contentRevision,
      data: {
        ...n.display,
        title: n.title,
        axCapabilities: { enabled: false },
        ...(n.type === 'graph' || n.type === 'json-render'
          ? {
              url: `/api/canvas/json-render/view?nodeId=${encodeURIComponent(n.id)}`,
              specVersion: n.contentRevision,
              trustedDomain: true,
            }
          : {}),
        ...(n.attachmentId ? { attachmentId: n.attachmentId } : {}),
      },
    })),
    edges: data.board.edges
      .filter((e) => !e.locked)
      .map((e) => ({ ...e, toBoardId: e.board === data.board.id ? undefined : e.board })),
  };
}

// Compare only the guest projection. An old cursor, changed frame or second changed card
// requires a full layout: the client's node event deliberately preserves local geometry.
const layouts = new Map<string, { frame: string; cards: string[] }>();
function guestUpdate(current: ReturnType<typeof layout>, tag: string, since: string | null) {
  const previous = since && layouts.get(since);
  const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { nodes, ...rest } = current;
  const frame = digest([
    rest,
    nodes.map(({ data, contentRevision: _, ...geometry }) => {
      const { parentGroup, children }: Record<string, unknown> = data;
      return [geometry, parentGroup, children];
    }),
  ]);
  const cards = nodes.map(({ data, contentRevision }) => digest([contentRevision, data]));
  layouts.set(tag, { frame, cards });
  if (layouts.size > 64) layouts.delete(layouts.keys().next().value!);
  if (previous && previous.frame === frame) {
    const i = cards.findIndex((hash, index) => hash !== previous.cards[index]);
    if (i >= 0 && cards.every((hash, index) => index === i || hash === previous.cards[index]))
      return { event: 'canvas-node-update', node: nodes[i] };
  }
  return { event: 'canvas-layout-update', layout: current };
}

type EditorOp = (typeof browserOps)[number];
export const batchOps = [
  'node.add',
  'node.remove',
  'edge.add',
  'edge.update',
  'edge.remove',
  'group.create',
  'group.add',
  'group.remove',
  'annotation.add',
  'annotation.update',
  'annotation.remove',
  'canvas.apply-updates',
  'arrange',
  'graph.add',
  'jsonrender.add',
] as const satisfies readonly EditorOp[];
const batchArgs = z.strictObject({
  operations: z
    .array(z.strictObject({ operation: z.enum(batchOps), args: z.record(z.string(), z.unknown()) }))
    .min(1)
    .max(100),
});

export function editorArgs(name: EditorOp) {
  const op = getOperation(name);
  return name === 'node.add'
    ? nodeCreate
    : name === 'node.update'
      ? nodePatch
      : name === 'canvas.apply-updates'
        ? batch
        : z.strictObject(
            Object.fromEntries(
              Object.entries(op.inputShape).filter(
                ([k]) => !['intentId', 'requestId', 'destinationBoardId', 'fromSearch', 'toSearch'].includes(k),
              ),
            ),
          );
}

function parseEdit(name: EditorOp, body: Record<string, unknown>) {
  const parsed = editorArgs(name).safeParse(body);
  if (!parsed.success) {
    const hint =
      name === 'node.add' && body.type === 'checklist'
        ? ' Use type markdown and content with - [ ] checkboxes.'
        : name === 'node.update' && Object.keys(geometry).some((k) => k in body)
          ? ' Move or resize with canvas.apply-updates: updates: [{id, position: {x, y}}] and expectedBoardRevision.'
          : name === 'annotation.add' && 'title' in body
            ? ' Use label instead of title.'
            : '';
    throw new OperationError(
      `${name}: ${parsed.error.issues.map((i) => `args${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}`).join('; ')}.${hint}`,
    );
  }
  if (!getOperation(name).executeInTransaction) throw new OperationError(`${name} is not available as a board edit.`);
  return parsed.data;
}

function batchInput(operation: (typeof batchOps)[number], args: Record<string, unknown>, agentId: string) {
  const input = { ...parseEdit(operation, args), agentId };
  if (operation === 'node.add' && args.type === 'webpage') throw new OperationError('Add webpages separately.');
  assertAgentWriteAllowed(operation, input, agentId);
  // Local group.add accepts a valid subset. A checked batch must apply every requested child.
  if (
    operation === 'group.add' &&
    Array.isArray(args.childIds) &&
    args.childIds.some((id) => typeof id !== 'string' || id === args.groupId || !canvasState.getNode(id))
  )
    throw new OperationError('Invalid group child.');
  return input;
}

/** Only board-authoring fields enter the registry. Raw nodes and catalogs never leave it. */
export async function editOperation(
  view: SharedBoard,
  board: string,
  subject: string,
  agent: string | null,
  name: EditorOp | 'batch',
  raw: Record<string, unknown>,
  webpage?: Record<string, unknown>,
) {
  if (view.requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
  if (agent && name === 'ax.elicitation.respond') throw new OperationError('Human answer required.', 403);
  const {
    requestId,
    expectedBoardRevision,
    expectedBoardId,
    expectedContentRevision,
    expectedTargetRevisions,
    ...body
  } = raw;
  if (expectedBoardId !== undefined && expectedBoardId !== board) throw new OperationError('Board changed.', 409);
  function prepare(name: EditorOp, input: Record<string, unknown>) {
    if (name === 'ax.elicitation.request' && input.fields !== undefined) {
      const fields = z.array(z.string().trim().min(1)).safeParse(input.fields);
      if (!fields.success || fields.data.includes('__proto__') || new Set(fields.data).size !== fields.data.length)
        throw new OperationError('Use distinct, nonempty field names.');
      input = { ...input, fields: fields.data };
    }
    if (name === 'ax.elicitation.respond' && typeof input.id === 'string') {
      const question = canvasState.getElicitation(input.id);
      if (question?.status === 'pending' && !question.choices) {
        const fields = question.fields.length ? question.fields : ['Answer'];
        const answer = z.record(z.string(), z.string().trim().min(1)).safeParse(input.response);
        if (
          !answer.success ||
          Object.keys(answer.data).length !== fields.length ||
          fields.some((k) => !Object.hasOwn(answer.data, k))
        )
          throw new OperationError('Answer every field.');
      }
    }
    if (name.startsWith('ax.')) {
      // Work item badges are public. Never materialize an OAuth connection ID.
      const actor = agent && namedEdgeActor({ actor: 'agent', agentId: agent, source: 'mcp' }, subject);
      return {
        ...input,
        source: agent ? 'mcp' : 'browser',
        agentId: actor ? (edgeAuthorName(actor) ?? 'Agent') : undefined,
      };
    }
    if (name === 'node.add' && input.type === 'webpage') {
      const url = normalizeWebpageUrl(String(input.url ?? input.content ?? ''));
      if (agent && !webpage) throw new WebpageSnapshotRequired(url);
      return {
        ...input,
        content: url,
        data: webpage,
      };
    }
    if (name === 'board.update' && input.id !== board)
      throw new OperationError('Use the board bound to this request.', 403);
    const node = typeof input.id === 'string' ? canvasState.getNode(input.id) : undefined;
    if (name === 'node.update' && typeof input.url === 'string') {
      if (node?.type !== 'webpage') throw new OperationError('Only webpage cards have a URL.');
      const url = normalizeWebpageUrl(input.url);
      if (agent && !webpage) throw new WebpageSnapshotRequired(url);
      return { ...input, url: webpage?.url ?? url, data: webpage };
    }
    const data = z.record(z.string(), z.unknown()).safeParse(input.data);
    const edge =
      name === 'edge.update' || name === 'edge.remove'
        ? canvasState.getEdges().find((e) => e.id === (input.edge_id ?? input.id))
        : undefined;
    const target =
      name === 'edge.add' ? input.toBoardId : (edge?.toBoardId ?? (data.success ? data.data.boardId : undefined));
    if (typeof target === 'string' && target !== board) {
      if (!view.mayEdit(target)) throw new OperationError('Target board unavailable.', 403);
      const currentRevision = canvasState.readBoard(target, false)?.state.storageVersion;
      if (currentRevision === undefined) throw new OperationError('Target board unavailable.', 403);
      if (currentRevision !== z.record(z.string(), z.number()).parse(expectedTargetRevisions ?? {})[target])
        throw new OperationError('Target board changed.', 409, { currentRevision, targetBoardId: target });
    }
    if (input.type === 'image' && !/^(https?:\/\/|data:image\/)/i.test(String(input.content ?? '')))
      throw new OperationError('Use an uploaded image or URL.');
    if (
      (input.type === 'mcp-app' || (node?.type === 'mcp-app' && input.content !== undefined)) &&
      !String(input.content ?? '').trim()
    )
      throw new OperationError('Supply the self-contained MCP app viewer document in content.');
    if (node && typeof input.content === 'string')
      return { ...input, content: view.editableText(node, input.content, node.data.content) };
    if (name === 'node.update' && node?.type === 'status' && data.success && typeof data.data.detail === 'string')
      return {
        ...input,
        title: view.editableText(node, String(input.title), node.data.title),
        data: { ...data.data, detail: view.editableText(node, data.data.detail, node.data.detail) },
      };
    return input;
  }
  const preconditions = {
    requestId,
    expectedBoardRevision,
    expectedBoardId,
    expectedContentRevision,
    expectedTargetRevisions,
    ...(agent ? { agentId: agent } : {}),
  };
  function run() {
    if (name === 'batch') {
      if (!agent) throw new OperationError('Agent required.', 403);
      if (expectedBoardRevision === undefined || expectedContentRevision !== undefined)
        throw new OperationError('Use one expectedBoardRevision for the batch.');
      const { operations } = batchArgs.parse(body);
      return executeOperation(
        'canvas.batch',
        { operations, ...preconditions },
        {
          source: 'mcp',
          boardBatch(ctx) {
            const results = operations.map(({ operation, args }, index) => {
              try {
                const input = batchInput(operation, args, agent);
                const output = getOperation(operation).executeInTransaction!(prepare(operation, input), ctx);
                const result = editReceipt(operation, output);
                if (result.ok === false || result.skipped) throw new OperationError('Edit was not fully applied.');
                return result;
              } catch (error) {
                if (!(error instanceof OperationError)) throw error;
                throw new OperationError(
                  `operations[${index}] ${operation}: ${error.message}`,
                  error.status,
                  error.details,
                );
              }
            });
            return { ok: true, results };
          },
        },
      );
    }
    // Only the workbench supplies a confirmed Arrange plan. Keep agent edits on the strict update schema.
    const arrange = !agent && name === 'canvas.apply-updates' && body.arrange === true;
    if (arrange) delete body.arrange;
    const plan = !agent && name === 'node.add' ? planCreate.safeParse(body) : undefined;
    const task = !agent && name === 'node.update' ? taskPatch.safeParse(body) : undefined;
    const card = task?.success ? canvasState.getNode(task.data.id) : undefined;
    const authoredTask = card?.type === 'status' && card.data.workState !== undefined && !card.data.axStep;
    const data = plan?.success ? plan.data : task?.success && authoredTask ? task.data : parseEdit(name, body);
    if (name === 'board.update' && ('folder' in data || 'mapPosition' in data) && !view.mayManageLibrary)
      throw new OperationError('Library management requires the owner’s direct connection.', 403);
    return executeOperation(
      name,
      { ...data, ...preconditions, ...(arrange && { arrange: true }) },
      {
        source: agent ? 'mcp' : 'browser',
        humanAuthor: !agent,
        fromWorkbench: !agent,
        prepareBoardEdit: (input) => prepare(name, input),
      },
    );
  }
  const result = await canvasState.withBoardWriter(
    subject,
    agent,
    () => canvasState.withBoard(board, run),
    view.mayEdit,
    view.editFloor,
  );
  if (view.requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
  return name === 'batch' ? z.record(z.string(), z.unknown()).parse(result) : editReceipt(name, result);
}

function editReceipt(name: EditorOp, result: unknown) {
  const record = z.record(z.string(), z.unknown()).parse(result);
  if (
    (name === 'annotation.add' || name === 'annotation.update') &&
    typeof record.annotation === 'object' &&
    record.annotation &&
    'id' in record.annotation
  ) {
    record.ok = true;
    record.id = record.annotation.id;
  }
  if (name === 'snapshot.save') return record;
  if (name.startsWith('ax.')) {
    const item = z.object({ id: z.string() }).parse(record.elicitation ?? record.workItem);
    record.id = item.id;
  }
  return Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) =>
        [
          'ok',
          'id',
          'nodeId',
          'groupId',
          'removed',
          'contentRevision',
          'beforeRevision',
          'afterRevision',
          'created',
          'itemCount',
          'arranged',
          'applied',
          'skipped',
        ].includes(key) && ['boolean', 'string', 'number'].includes(typeof value),
    ),
  );
}

export async function editorHttp(
  req: Request,
  view: SharedBoard,
  board: string,
  subject: string,
  origin: string,
  authenticated: () => Promise<boolean>,
) {
  const url = new URL(req.url),
    path = url.pathname;
  const json = (body: unknown) => Response.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  const editable = view.requireBoard() === 'edit';
  if (req.method === 'GET') {
    if (path === '/api/workbench/poll') {
      const since = url.searchParams.get('since');
      const clientId = req.headers.get('x-pmx-presence-client');
      const presence = () => canvasState.withBoard(board, () => humanPresence.snapshot(Date.now(), board));
      // A move (including the final stop) can land between polls. Keep this cursor
      // separate from the layout tag so motion never invalidates a board projection.
      const version = ({ humans }: ReturnType<typeof presence>) =>
        createHash('sha256')
          .update(JSON.stringify(humans.filter((h) => h.clientId !== clientId)))
          .digest('base64url');
      const previous = url.searchParams.get('presence');
      const peers =
        editable && url.searchParams.get('cursorStream') !== '1'
          ? { clientId, changed: () => previous !== null && previous !== version(presence()) }
          : undefined;
      const update = await view.poll(since, req.signal, authenticated, peers);
      const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
      if (update.data) {
        const data = update.data;
        if (update.snapshot)
          events.push({
            event: 'connected',
            payload: {
              sessionId: boardCatalogEpoch,
              catalogEpoch: boardCatalogEpoch,
              theme: canvasState.theme,
              ...(data.permission === 'edit' ? { workbenchToken } : {}),
              bundleStamp: canvasBundleStamp(),
              version: serverPackageVersion(),
            },
          });
        // Multiple writes can hide a drag followed by Undo. Reconcile optimistic positions in full.
        const { event, ...change } = guestUpdate(layout(data), update.tag, update.changes.length === 1 ? since : null);
        events.push(
          { event: 'boards-changed', payload: catalog(data) },
          {
            event,
            payload: {
              boardId: board,
              boardRevision: data.board.revision,
              boardGeneration: 1,
              catalogEpoch: boardCatalogEpoch,
              ...change,
            },
          },
          { event: 'context-pins-changed', payload: { boardId: board, ...data.pins } },
        );
        if (data.board.nodes.some((n) => n.display.workOverview))
          events.push({ event: 'ax-state-changed', payload: { boardId: board } });
      }
      const role = view.requireBoard();
      const snapshot = peers && role === 'edit' ? presence() : null;
      if (snapshot) events.push({ event: 'human-presence', payload: { ...snapshot } });
      const response = json({
        ok: true,
        presence: snapshot ? version(snapshot) : undefined,
        seq: update.tag,
        sessionId: boardCatalogEpoch,
        snapshot: update.snapshot,
        events: packPollImages(req, events),
      });
      response.headers.set('X-PMX-Board-Role', role);
      return response;
    }
    if (path === '/api/canvas/boards') return json({ ok: true, ...catalog(view.snapshot()) });
    if (path === '/api/canvas/ax/surface-snapshot')
      return json(view.snapshot().board.work ?? { workItems: [], elicitations: [] });
    if (editable && path === '/api/canvas/snapshots')
      return json(
        canvasState.withBoard(board, () =>
          canvasState.journalBookmarks(view.historyWindow().floor).map((item) => item.snapshot),
        ),
      );
    if (path === '/api/canvas/history') {
      if (!editable) return json({ entries: view.history(), top: null, canUndo: false, canRedo: false });
      const { undo, redo } = canvasState.withBoard(board, () =>
        canvasState.journalHistoryHead(view.historyWindow().floor),
      );
      return json({ entries: view.history(), top: null, canUndo: undo !== undefined, canRedo: redo !== undefined });
    }
    if (editable && path === '/api/canvas/human-presence')
      return json(canvasState.withBoard(board, () => humanPresence.snapshot(Date.now(), board)));
    if (path === '/api/canvas/state') {
      const data = view.snapshot();
      return json({ ...layout(data), boardRevision: data.board.revision });
    }
    if (path === '/api/canvas/pinned-context') return json(view.snapshot().pins);
    if (path.startsWith('/api/canvas/surface/') || path === '/api/canvas/json-render/view') {
      const viewer = path === '/api/canvas/json-render/view';
      const id = viewer
        ? url.searchParams.get('nodeId')
        : decodeURIComponent(path.slice('/api/canvas/surface/'.length));
      const projected = () => layout(view.snapshot()).nodes.find((n) => n.id === id);
      const node = projected();
      if (!node || !(viewer ? ['graph', 'json-render'] : ['html', 'mermaid']).includes(node.type))
        throw new OperationError('Surface unavailable.', 404);
      const result = viewer ? await handleJsonRenderView(url, node) : handleNodeSurface(path, url, node);
      if (!(await authenticated())) throw new OperationError('Board unavailable.', 403);
      // A grant to a linked board can disappear while rendering without revoking this board.
      if (JSON.stringify(node.data) !== JSON.stringify(projected()?.data))
        throw new OperationError('Surface changed. Refresh to retry.', 409);
      result.headers.set(
        'Content-Security-Policy',
        "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' data:; font-src data:; img-src data: https:; base-uri 'none'; form-action 'none'",
      );
      return result;
    }
    if (editable && path === '/api/canvas/imports') {
      const attachments = new Set(view.snapshot().board.nodes.map((node) => node.attachmentId));
      return json({
        ok: true,
        imports: canvasState.listDocumentImports(board).filter((job) => attachments.has(job.attachmentId)),
      });
    }
    const attachment = /^\/api\/canvas\/attachments\/([\w-]+)\/bytes$/.exec(path);
    if (attachment) {
      const bytes = new URL('/shared/bytes', url);
      bytes.searchParams.set('id', attachment[1]);
      return sharedHttp(new Request(bytes), view, board, origin, authenticated);
    }
    if (path.startsWith('/api/canvas/node/')) {
      const node = layout(view.snapshot()).nodes.find(
        (n) => n.id === decodeURIComponent(path.slice('/api/canvas/node/'.length)),
      );
      return node ? json({ ok: true, ...node, node }) : new Response(null, { status: 404 });
    }
  }
  if (req.headers.get('origin') !== origin) throw new OperationError('Same-origin browser required.', 403);
  if (
    req.method === 'POST' &&
    (path === `/api/canvas/boards/${encodeURIComponent(board)}/pin` ||
      path === `/api/canvas/boards/${encodeURIComponent(board)}/unpin`)
  ) {
    view.pinBoard(path.endsWith('/pin'));
    return json({ ok: true, ...catalog(view.snapshot()) });
  }
  if (!editable && !(req.method === 'POST' && ['/api/render', '/api/canvas/context-pins'].includes(path)))
    throw new OperationError('Edit permission required.', 403);
  if (req.method === 'POST' && path === '/api/canvas/context-pins') {
    const parsed = z
      .strictObject({
        nodeIds: z.array(z.string()),
        mode: z.enum(['set', 'add', 'remove']).default('set'),
        expectedBoardId: z.literal(board).optional(),
      })
      .safeParse(await req.json());
    if (!parsed.success) throw new OperationError('Invalid personal pins.');
    const snapshot = view.snapshot(),
      ids = new Set(parsed.data.nodeIds);
    if ([...ids].some((id) => !snapshot.board.nodes.some((n) => n.id === id)))
      throw new OperationError('Card unavailable.', 404);
    const next = parsed.data.mode === 'set' ? ids : new Set(snapshot.pins.nodeIds);
    for (const id of ids) {
      if (parsed.data.mode === 'add') next.add(id);
      if (parsed.data.mode === 'remove') next.delete(id);
    }
    view.replacePins([...next]);
    return json({ ok: true, count: next.size });
  }
  if (req.method === 'POST' && path === '/api/render') {
    const body = await req.json();
    return json({ html: renderWikiMarkdown(typeof body.markdown === 'string' ? body.markdown : '', [], () => false) });
  }
  for (const name of browserOps) {
    const route = getOperation(name).http;
    if (!route || route.method !== req.method) continue;
    const params = matchOperationPath(route.path, path);
    if (!params) continue;
    const input = await (route.readInput ?? readOperationInput)(req, params, url);
    input.requestId ??= req.headers.get('idempotency-key');
    const revision = req.headers.get('x-pmx-board-revision');
    if (revision !== null && /^\d+$/.test(revision)) input.expectedBoardRevision ??= Number(revision);
    return json(await editOperation(view, board, subject, null, name, input));
  }
  throw new OperationError('Unavailable on this board.', 403);
}
