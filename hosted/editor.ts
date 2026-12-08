import { z } from 'zod';
import { humanPresence } from '../src/server/human-presence.js';
import { boardCatalogEpoch, canvasState } from '../src/server/canvas-state.js';
import { canvasBundleStamp, serverPackageVersion } from '../src/server/canvas-assets.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { matchOperationPath, readOperationInput } from '../src/server/operations/http.js';
import { OperationError } from '../src/server/operations/types.js';
import { workbenchToken } from '../src/server/workbench-auth.js';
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
] as const;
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

/** Only board-authoring fields enter the registry. Raw nodes and catalogs never leave it. */
export async function editOperation(
  view: SharedBoard,
  board: string,
  subject: string,
  agent: string | null,
  name: (typeof editorOps)[number],
  raw: Record<string, unknown>,
  webpage?: Record<string, unknown>,
) {
  if (view.requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
  const {
    requestId,
    expectedBoardRevision,
    expectedBoardId,
    expectedContentRevision,
    expectedTargetRevisions,
    ...body
  } = raw;
  if (expectedBoardId !== undefined && expectedBoardId !== board) throw new OperationError('Board changed.', 409);
  const op = getOperation(name);
  const schema =
    name === 'node.add'
      ? nodeCreate
      : name === 'node.update'
        ? nodePatch
        : name === 'canvas.apply-updates'
          ? batch
          : z.strictObject(
              Object.fromEntries(
                Object.entries(op.inputShape).filter(
                  ([k]) => !['intentId', 'destinationBoardId', 'fromSearch', 'toSearch'].includes(k),
                ),
              ),
            );
  const parsed = schema.safeParse(body);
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
  if (name === 'board.update' && ('folder' in parsed.data || 'mapPosition' in parsed.data) && !view.mayManageLibrary)
    throw new OperationError('Library management requires the owner’s direct connection.', 403);
  if (!op.executeInTransaction) throw new OperationError(`${name} is not available as a board edit.`);
  const command = {
    ...parsed.data,
    requestId,
    expectedBoardRevision,
    expectedBoardId,
    expectedContentRevision,
    expectedTargetRevisions,
    ...(agent ? { agentId: agent } : {}),
  };
  const result = await canvasState.withBoardWriter(
    subject,
    agent,
    () =>
      canvasState.withBoard(board, () =>
        executeOperation(name, command, {
          source: agent ? 'mcp' : 'browser',
          humanAuthor: !agent,
          fromWorkbench: !agent,
          prepareBoardEdit(input) {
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
              name === 'edge.add'
                ? input.toBoardId
                : (edge?.toBoardId ?? (data.success ? data.data.boardId : undefined));
            if (typeof target === 'string' && target !== board) {
              if (!view.mayEdit(target)) throw new OperationError('Target board unavailable.', 403);
              if (
                canvasState.readBoard(target, false)?.state.storageVersion !==
                z.record(z.string(), z.number()).parse(input.expectedTargetRevisions ?? {})[target]
              )
                throw new OperationError('Target board changed.', 409);
            }
            if (input.type === 'image' && !/^(https?:\/\/|data:image\/)/i.test(String(input.content ?? '')))
              throw new OperationError('Use an uploaded image or URL.');
            if (
              (input.type === 'mcp-app' || (node?.type === 'mcp-app' && input.content !== undefined)) &&
              !String(input.content ?? '').trim()
            )
              throw new OperationError('Supply the self-contained MCP app viewer document in content.');
            if (node && typeof input.content === 'string')
              return { ...input, content: view.editableText(node, input.content) };
            return input;
          },
        }),
      ),
    view.mayEdit,
    view.editFloor,
  );
  if (view.requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
  const record = z.record(z.string(), z.unknown()).parse(result);
  if (
    (name === 'annotation.add' || name === 'annotation.update') &&
    typeof record.annotation === 'object' &&
    record.annotation &&
    'id' in record.annotation
  )
    return { ok: true, id: record.annotation.id };
  if (name === 'snapshot.save') return record;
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
      if (url.searchParams.has('since')) await Bun.sleep(500);
      if (!(await authenticated())) throw new OperationError('Board unavailable.', 403);
      const update = view.delivery(url.searchParams.get('since'));
      const events: Array<{ event: string; payload: unknown }> = [];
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
        events.push(
          { event: 'boards-changed', payload: catalog(data) },
          {
            event: 'canvas-layout-update',
            payload: {
              boardId: board,
              boardRevision: data.board.revision,
              boardGeneration: 1,
              catalogEpoch: boardCatalogEpoch,
              layout: layout(data),
            },
          },
          { event: 'context-pins-changed', payload: { boardId: board, ...data.pins } },
        );
      }
      const role = view.requireBoard();
      if (role === 'edit')
        events.push({
          event: 'human-presence',
          payload: canvasState.withBoard(board, () => humanPresence.snapshot(Date.now(), board)),
        });
      const response = json({
        ok: true,
        seq: update.tag,
        sessionId: boardCatalogEpoch,
        snapshot: update.snapshot,
        events,
      });
      response.headers.set('X-PMX-Board-Role', role);
      return response;
    }
    if (path === '/api/canvas/boards') return json({ ok: true, ...catalog(view.snapshot()) });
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
  for (const name of editorOps) {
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
