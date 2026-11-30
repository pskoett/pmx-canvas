import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { boardsPayload } from '../src/server/operations/ops/boards.js';
import { OperationError } from '../src/server/operations/types.js';
import { startBoxCanvasServer, stopCanvasServer } from '../src/server/server.js';
import { boxAuth, type OwnerConfig } from './auth.js';
import { boardGrants } from './grants.js';
import { hostedMcp } from './mcp.js';
import { sharedBoard } from './shared-board.js';
import { sharedHttp, sharedShell, viewerScript } from './shared-http.js';
import { writerStore } from './writers.js';

const readRoutes = new Set([
  '/',
  '/workbench',
  '/favicon.ico',
  '/favicon.svg',
  '/api/workbench/state',
  '/api/workbench/poll',
  ...[
    'state',
    'boards',
    'theme',
    'settings',
    'tour',
    'pinned-context',
    'memory-graph',
    'context',
    'history',
    'human-presence',
    'search',
    'knowledge',
    'iframe-probe',
    'ax/context-status',
    'ax/context-reads',
    'ax/surface-snapshot',
    'ax/activity',
    'ax/presence',
    'imports',
  ].map((name) => `/api/canvas/${name}`),
]);
const readAsset = /^\/canvas\/[\w./-]+\.(?:js|css|woff2)$/;
const readObject = /^\/api\/canvas\/(?:(?:imports|node)\/[\w-]+|attachments\/[\w-]+\/bytes)$/;
const postRoutes = new Set([
  '/api/render',
  ...['update', 'edge', 'arrange', 'theme', 'settings', 'context-pins', 'human-presence', 'boards'].map(
    (name) => `/api/canvas/${name}`,
  ),
]);
const reviewImport = /^\/api\/canvas\/imports\/[\w-]+\/(?:request|cancel|commit)$/;
const nodeFields = {
  title: z.string().optional(),
  content: z.string().optional(),
  expectedBoardId: z.string().nullable().optional(),
  data: z
    .strictObject({
      rendered: z.string().optional(),
      userResized: z.boolean().optional(),
      color: z.string().optional(),
      display: z.string().optional(),
    })
    .optional(),
};
const create = z.strictObject({
  ...nodeFields,
  type: z.enum(['markdown', 'status', 'context', 'ledger', 'trace', 'diff', 'group']),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});
const edit = z.strictObject({
  ...nodeFields,
  pinned: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  expectedContentRevision: z.number().int().optional(),
  persistFile: z.literal(false).optional(),
});

/** Only reviewed requests reach the workbench, already bound to their board. */
export function boxGate(
  config: OwnerConfig | null,
  writers: ReturnType<typeof writerStore>,
  grants: ReturnType<typeof boardGrants>,
  issuer?: string,
) {
  const auth = config && boxAuth(config, (subject, board) => grants.permission(subject, board) !== null, issuer);
  return async (req: Request, serve: () => Promise<Response>): Promise<Response> => {
    const url = new URL(req.url),
      path = url.pathname;
    if (path === '/health' && req.method === 'GET') {
      const { ok } = canvasState.persistenceHealth;
      return Response.json(
        { ok, configured: !!auth },
        { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (!auth || !config) return new Response('Owner sign-in is not configured.', { status: 503 });
    const origin = req.headers.get('origin');
    if (origin && origin !== config.origin) return new Response('Origin refused', { status: 403 });
    const onBoard = async (id: string | null, run: () => Promise<Response>) => {
      if (!id) return new Response('Board target required', { status: 400 });
      try {
        return await canvasState.withBoard(id, run);
      } catch (error) {
        if (error instanceof OperationError)
          return Response.json({ ok: false, error: error.message }, { status: error.status });
        throw error;
      }
    };
    if (path === '/mcp') {
      const writer = writers.identify(req.headers.get('authorization'));
      if (!writer)
        return new Response('Writer token required', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
      const board = url.searchParams.get('board');
      if (writer.sponsor !== config.owner) {
        if (!board || !grants.permission(writer.sponsor, board)) return new Response('Access denied', { status: 403 });
        return hostedMcp(req, writer.name, sharedBoard(writer.sponsor, config.owner, grants, board));
      }
      return onBoard(board, () => hostedMcp(req, writer.name));
    }
    const principal = await auth(req);
    if (principal instanceof Response) return principal;
    if (principal !== config.owner || path === '/shared' || path.startsWith('/shared/')) {
      if (req.method === 'GET' && path === '/shared/view.js') return viewerScript();
      if (req.method === 'GET' && (path === '/canvas/global.css' || /^\/canvas\/[\w/-]+\.woff2$/.test(path)))
        return serve();
      const id = url.searchParams.get('board');
      if (!id) return new Response('Board unavailable.', { status: 403 });
      const view = sharedBoard(principal, config.owner, grants, id);
      try {
        view.requireBoard();
        if (req.method === 'GET' && ['/', '/shared', '/workbench'].includes(path))
          return sharedShell(canvasState.theme);
        return await sharedHttp(req, view, id, config.origin, async () => (await auth(req)) === principal);
      } catch (error) {
        if (error instanceof OperationError)
          return new Response(error.message, { status: error.status, headers: { 'Cache-Control': 'no-store' } });
        throw error;
      }
    }
    const board = req.headers.get('x-pmx-board');
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/api/canvas/boards') {
        const catalog = async () => Response.json({ ok: true, ...boardsPayload(false, true) });
        return board ? onBoard(board, catalog) : catalog();
      }
      if (readRoutes.has(path) || readAsset.test(path) || readObject.test(path))
        return board ? onBoard(board, serve) : serve();
    } else {
      if (origin !== config.origin) return new Response('Same-origin browser required', { status: 403 });
      if (req.method === 'POST' && path === '/api/canvas/attachments') return onBoard(board, serve);
      if (!url.search) {
        if (
          !board &&
          req.method === 'POST' &&
          ['/api/canvas/boards', '/api/canvas/settings', '/api/canvas/theme', '/api/canvas/human-presence'].includes(
            path,
          )
        )
          return serve();
        if (req.method === 'POST' && (postRoutes.has(path) || reviewImport.test(path))) return onBoard(board, serve);
        if (req.method === 'DELETE' && /^\/api\/canvas\/node\/[\w-]+$/.test(path)) return onBoard(board, serve);
        const schema =
          req.method === 'POST' && path === '/api/canvas/node'
            ? create
            : req.method === 'PATCH' && /^\/api\/canvas\/node\/[\w-]+$/.test(path)
              ? edit
              : null;
        if (
          schema?.safeParse(
            await req
              .clone()
              .json()
              .catch(() => null),
          ).success
        )
          return onBoard(board, serve);
      }
    }
    return Response.json(
      { ok: false, error: 'Unavailable on the hosted canvas. Upload a file instead of using a workspace path.' },
      { status: 403 },
    );
  };
}

if (import.meta.main) {
  const {
    AMP_DEPLOYMENT_DATA_DIRECTORY: directory,
    AMP_DEPLOYMENT_URL: origin,
    PMX_OWNER_ID: owner,
    AMP_OAUTH_CLIENT_ID: clientId,
    AMP_OAUTH_CLIENT_SECRET: clientSecret,
    APP_SESSION_SECRET: sessionSecret,
    PORT,
  } = process.env;
  if (
    !directory ||
    !isAbsolute(directory) ||
    !origin ||
    new URL(origin).protocol !== 'https:' ||
    !PORT ||
    !/^\d+$/.test(PORT) ||
    +PORT < 1 ||
    +PORT > 65535
  )
    throw new Error('Expected Box data directory, HTTPS URL and PORT.');
  const config =
    owner && clientId && clientSecret && sessionSecret && sessionSecret.length >= 32
      ? { origin: new URL(origin).origin, owner, clientId, clientSecret, sessionSecret }
      : null;
  const writers = writerStore(directory);
  const grants = boardGrants(directory);
  process.env.PMX_CANVAS_DB_PATH = join(directory, '.pmx-canvas', 'canvas.db');
  if (!startBoxCanvasServer(directory, +PORT, boxGate(config, writers, grants)))
    throw new Error('Could not start hosted canvas.');
  if (!canvasState.databasePath) throw new Error('Hosted workspace requires a writable canvas database.');
  const stop = () => {
    stopCanvasServer();
    writers.close();
    grants.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
