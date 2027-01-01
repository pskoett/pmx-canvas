import { isAbsolute, join } from 'node:path';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { humanPresence, HUMAN_PRESENCE_SHAPE } from '../src/server/human-presence.js';
import { canvasState } from '../src/server/canvas-state.js';
import { canvasBundleStamp, serverPackageVersion } from '../src/server/canvas-assets.js';
import { edgeAuthorDirectory } from '../src/server/attribution.js';
import { edgeAuthorName } from '../src/shared/relations.js';
import { boardsPayload } from '../src/server/operations/ops/boards.js';
import { OperationError } from '../src/server/operations/types.js';
import { executeOperation } from '../src/server/operations/index.js';
import { type BoxSocket, startBoxCanvasServer, stopCanvasServer } from '../src/server/server.js';
import { cursorSocket, presenceClient } from './cursor-socket.js';
import { boardViewers } from './board-viewers.js';
import { refuseStaleWorkbenchWrite } from '../src/server/workbench-auth.js';
import { boxAuth } from './auth.js';
import { agentConnect } from './agent-connect.js';
import { ownerAccess } from './owner-access.js';
import { interstitial } from './interstitial.js';
import { bundleAccess } from './build-access' with { type: 'macro' };
import accessCss from './access.css.txt' with { type: 'text' };
import {
  acceptsPrincipal,
  inviteNamespace,
  loginIssuer,
  loginNamespaces,
  subjectNamespace,
  type OwnerConfig,
  ownerConfig,
} from './oidc.js';
import { boardGrants } from './grants.js';
import { hostedMcp } from './mcp.js';
import { agentLaunches } from './agent-launch.js';
import { agentPresence } from '../src/server/agent-presence.js';
import { agentTaskInput } from '../src/server/agent-launch.js';
import { boardName, createHostedBoard, notifyPresence, sharedBoard } from './shared-board.js';
import { editorHttp } from './editor.js';
import { sharedHttp } from './shared-http.js';
import { writerStore } from './writers.js';
import { oauthGateway } from './oauth-gateway.js';
import { clientName } from './oauth/clients.js';
import { boardSessions } from './board-sessions.js';
import { sessionMcp } from './session-mcp.js';
import { agentUploads } from './uploads.js';
import { iconBytes, iconPath } from './connector-brand.js';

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
  ...['update', 'edge', 'arrange', 'theme', 'settings', 'context-pins', 'boards'].map((name) => `/api/canvas/${name}`),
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

// Probe the database volume, not the release directory. Keep paths, SQLite
// messages and capacity figures out of the unauthenticated response.
function storageWarning() {
  const path = canvasState.databasePath;
  if (!path) return 'storage-unavailable';
  try {
    const { bavail, bsize } = fs.statfsSync(path);
    if (bavail <= 0) return 'disk-full';
    if (bavail * bsize <= 1024 ** 3) return 'low-disk-space';
  } catch {
    return 'storage-unavailable';
  }
}

/** Only reviewed requests reach the workbench, already bound to their board. */
export function boxGate(
  config: OwnerConfig | null,
  agentAuth: ReturnType<typeof writerStore> | { oauthDirectory: string },
  grants: ReturnType<typeof boardGrants>,
  issuer?: string,
) {
  const directory = 'oauthDirectory' in agentAuth ? agentAuth.oauthDirectory : null;
  const writers = 'oauthDirectory' in agentAuth ? null : agentAuth;
  const identityIssuer = config ? loginIssuer(config) : undefined;
  const provider = config ? loginNamespaces(config) : [];
  const oauth = config && directory ? oauthGateway(directory, config, grants, provider) : null;
  const sessions = config && directory ? boardSessions(directory, grants, config.owner, provider, config.origin) : null;
  const uploads = config && agentUploads(config.origin);
  const viewerSocket = boardViewers();
  const presenceGrant = (subject: string, board: string | null) => {
    if (subject === config?.owner) return undefined;
    const epoch = board && grants.historyWindow(subject, board)?.epoch;
    return () =>
      !!board &&
      !!epoch &&
      grants.historyWindow(subject, board)?.epoch === epoch &&
      grants.permission(subject, board) === 'edit';
  };
  const available = (scope: string) =>
    scope === 'canvas' || canvasState.listBoards().some((b) => `board:${b.id}` === scope);
  const auth =
    config &&
    boxAuth(
      config,
      (subject, board) => grants.permission(subject, board) !== null,
      issuer,
      {
        redeem: (subject, code) =>
          grants.redeem([subjectNamespace(provider, subject), inviteNamespace(provider)], code, subject, available),
        reopen: (subject, code) => grants.reopen(code, subject, available),
        hasAccess: (subject) =>
          !!grants.discoveryLevel(subject) ||
          (writers
            ? writers.list().some((w) => w.sponsor === subject)
            : grants.connections(provider, subject, config.owner).length > 0),
      },
      grants.saveProfile,
    );
  const connect = config && writers && agentConnect(config, grants, writers);
  const launches =
    config &&
    connect &&
    agentLaunches(
      connect.writers,
      config.origin,
      (sponsor, board) => sponsor === config.owner || grants.permission(sponsor, board) !== null,
      connect.generation,
    );
  const handle = async (
    req: Request,
    serve: () => Promise<Response>,
    upgrade?: (data: BoxSocket) => boolean,
  ): Promise<Response | undefined> => {
    const url = new URL(req.url),
      path = url.pathname;
    if (path === iconPath && (req.method === 'GET' || req.method === 'HEAD'))
      return new Response(req.method === 'GET' ? iconBytes : null, { headers: { 'content-type': 'image/png' } });
    if (path === '/health' && req.method === 'GET') {
      const warning = storageWarning();
      const persisted = canvasState.persistenceHealth.ok;
      const ok = persisted && (!warning || warning === 'low-disk-space') && (!oauth || (await oauth.ready()));
      return Response.json(
        { ok, configured: !!auth, warning, ...(!persisted && { persistence: 'degraded' }) },
        { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (!auth || !config || !uploads) return new Response('Owner sign-in is not configured.', { status: 503 });
    // A stale-page guard, never a credential. Keep the same account valid across restarts.
    const accountStamp = (principal: string) =>
      createHmac('sha256', config.sessionSecret)
        .update(JSON.stringify(['workbench-account', config.origin, subjectNamespace(provider, principal), principal]))
        .digest('base64url');
    const account = req.headers.get('x-pmx-account');
    const staleAccount = (principal: string, stamp = account) =>
      stamp !== null && stamp !== accountStamp(principal)
        ? Response.json({ error: 'Account changed. Reload before saving.' }, { status: 409 })
        : null;
    if (req.method === 'GET' && path === '/shared') {
      const id = url.searchParams.get('board');
      return new Response(null, {
        status: 303,
        headers: {
          Location: id ? `/?${new URLSearchParams({ board: id })}` : '/',
          'Cache-Control': 'private, no-store',
        },
      });
    }
    const origin = req.headers.get('origin');
    if (origin && origin !== config.origin) return new Response('Origin refused', { status: 403 });
    // The link itself is the credential: curl sends no session. Its writer's access is checked again.
    const uploaded = await uploads.receive(req);
    if (uploaded) return uploaded;
    if (oauth && sessions) {
      // A board link is a locator, not a bearer credential. A non-browser following it
      // can discover the Box's MCP endpoint without learning whether the board exists.
      if (
        req.method === 'GET' &&
        path === '/' &&
        url.searchParams.has('board') &&
        !req.headers.get('accept')?.includes('text/html') &&
        !req.headers.has('cookie')
      ) {
        return Response.json(
          {
            mcp: `${config.origin}/mcp`,
            auth: 'oauth',
            boardId: url.searchParams.get('board'),
            next: 'Call canvas_get_layout with boardId and a fresh threadKey UUID on your personal MCP connection. Pass its sessionId on subsequent calls.',
          },
          { headers: { Vary: 'Accept, Cookie', 'Cache-Control': 'no-store' } },
        );
      }
      const response = await oauth.route(req, auth);
      if (response) return response;
      if (path === '/mcp') {
        if (url.search) return new Response('Pass boardId to the MCP tool.', { status: 400 });
        const connection = await oauth.identify(req);
        if (connection instanceof Response) return connection;
        try {
          return await sessionMcp(req, sessions, connection, uploads.issue);
        } catch (error) {
          if (error instanceof OperationError) return Response.json({ error: error.message }, { status: error.status });
          throw error;
        }
      }
      if (path.startsWith('/agent/') || path === '/api/canvas/ax/steer') {
        const action = /^\/agent\/sessions\/([\w-]+)\/messages$/.exec(path);
        const ending = path === '/agent/sessions/end';
        const steering = path === '/agent/steer';
        const presence = path === '/agent/presence' && req.method === 'GET';
        if (!action && !ending && !steering && path !== '/agent/sessions' && !presence)
          return new Response(null, { status: 404 });
        if (req.headers.has('authorization') || (req.method === 'POST' && origin !== config.origin))
          return new Response('Same-origin browser required', { status: 403 });
        const principal = await auth(req);
        if (principal instanceof Response) return principal;
        const stale = staleAccount(principal);
        if (stale) return stale;
        const json = (value: unknown, status = 200) =>
          Response.json(value, { status, headers: { 'cache-control': 'private, no-store' } });
        try {
          if (presence) {
            const board = url.searchParams.get('board') ?? '';
            const view = sharedBoard(principal, config.owner, grants, board);
            view.requireBoard();
            await sessions.waitForCursor(board, url.searchParams.get('since'), req.signal);
            if ((await auth(req)) !== principal) return json({ error: 'Board unavailable.' }, 403);
            view.requireBoard();
            return json(sessions.cursors(board));
          }
          if (path === '/agent/sessions' && req.method === 'GET')
            return json({ sessions: sessions.list(principal, url.searchParams.get('board') ?? '') });
          if (req.method !== 'POST') return new Response(null, { status: 405 });
          if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
            return json({ error: 'Expected JSON.' }, 415);
          const body = await req.json().catch(() => null);
          return sessions.admit(() => {
            if (ending) return json(sessions.confirmEnd(principal, body));
            if (steering) return json(sessions.steer(principal, body));
            if (action) return json(sessions.messageMode(action[1]!, principal, body));
            return json(sessions.start(principal, body), 201);
          });
        } catch (error) {
          if (error instanceof OperationError) return json({ error: error.message }, error.status);
          if (error instanceof z.ZodError) return json({ error: 'Invalid board task.' }, 400);
          throw error;
        }
      }
    }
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
    if (connect && path === '/mcp') {
      const identify = () => {
        const writer = connect.writers.identify(req.headers.get('authorization'));
        return writer &&
          acceptsPrincipal(identityIssuer, writer.sponsor, !!config.additionalGitHub) &&
          connect.generation(writer.sponsor) === writer.generation
          ? writer
          : null;
      };
      const writer = identify();
      if (!writer)
        return new Response('Writer token required', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
      return hostedMcp(
        req,
        writer,
        config.owner,
        grants,
        url.searchParams.get('board'),
        (save) =>
          uploads.issue((bytes) => {
            if (!identify()) throw new OperationError('Agent access was revoked.', 403);
            return save(bytes);
          }),
        () => !!identify(),
      );
    }
    if (connect && (path.startsWith('/agent/connect/') || path === '/agent/token')) return connect.device(req);
    if (path === '/agent/claim' && req.method === 'POST' && launches) {
      // The agent proves possession of the single-use code its starter's prompt carried.
      const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
      const claimed = launches.claim(body?.code);
      if (!claimed)
        return Response.json({ error: 'Code unavailable. Start the agent again from the board.' }, { status: 403 });
      const { launch } = claimed;
      // The workbench names the agent by who started it, not just its writer label.
      if (canvasState.listBoards().some(({ id }) => id === launch.boardId))
        canvasState.withBoard(launch.boardId, () =>
          agentPresence.set({ source: 'mcp', agentId: launch.writer, label: `Amp · ${launch.startedBy}` }, 'mcp'),
        );
      return Response.json(claimed.response, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    }
    const viewing = path === '/api/canvas/board-viewers';
    if (viewing || path === '/api/canvas/cursor-socket') {
      const board = url.searchParams.get('board');
      const tab = HUMAN_PRESENCE_SHAPE.clientId.safeParse(url.searchParams.get('tab'));
      const denied = () => new Response('Board unavailable.', { status: 403 });
      if (
        (!viewing && !sessions) ||
        !board ||
        (!viewing && !tab.success) ||
        req.method !== 'GET' ||
        origin !== config.origin ||
        req.headers.has('authorization')
      )
        return denied();
      let expires = 0;
      const user = await auth(req, (seconds) => {
        expires = seconds * 1000;
      });
      if (user instanceof Response) return user;
      const stale = staleAccount(user, url.searchParams.get('account') ?? account);
      if (stale) return stale;
      const view = sharedBoard(user, config.owner, grants, board);
      try {
        if (view.requireBoard() !== 'edit' && !viewing) return denied();
      } catch (error) {
        if (error instanceof OperationError) return denied();
        throw error;
      }
      const currentName = () => grants.profile(user).label;
      const socket = viewing
        ? viewerSocket(board, view, expires, user, currentName)
        : cursorSocket(board, view, expires, presenceClient(user, tab.data!), currentName, presenceGrant(user, board));
      if (upgrade?.(socket)) return;
      return new Response('WebSocket required', { status: 426 });
    }
    const principal = await auth(req);
    if (principal instanceof Response) return principal;
    const stale = staleAccount(principal);
    if (stale) return stale;
    if (req.method === 'GET' && path === '/workbench/version') {
      return Response.json(
        { version: serverPackageVersion(), bundleStamp: canvasBundleStamp() },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (req.method === 'POST' && path === '/api/canvas/human-presence') {
      const stale = refuseStaleWorkbenchWrite(req);
      if (stale) return stale;
      const board = req.headers.get('x-pmx-board');
      if (origin !== config.origin) return new Response('Same-origin browser required', { status: 403 });
      const stillAllowed = presenceGrant(principal, board);
      const input = z
        .object(HUMAN_PRESENCE_SHAPE)
        .omit({ name: true })
        .safeParse(await req.json().catch(() => null));
      if (!input.success) return new Response('Invalid presence.', { status: 400 });
      if (stillAllowed && !stillAllowed()) return new Response('Edit permission required.', { status: 403 });
      const clientId = presenceClient(principal, input.data.clientId);
      const update = async () => {
        humanPresence.set({ ...input.data, clientId, name: grants.profile(principal).label }, Date.now(), stillAllowed);
        if (board) notifyPresence(board, clientId);
        return Response.json({ ok: true, clientId });
      };
      return board ? onBoard(board, update) : update();
    }
    if (connect && path === '/agent/approve') return connect.approve(req, principal);
    if (connect && path === '/api/canvas/ax/steer' && req.method === 'POST') {
      // Box steering is addressed to one agent its sender started: steering spends the agent's
      // sponsor's Amp account, so nobody else may steer it and broadcasts are refused.
      if (origin !== config.origin || req.headers.has('authorization'))
        return new Response('Same-origin browser required', { status: 403 });
      const body = (await req.json().catch(() => null)) as { message?: unknown; target?: unknown } | null;
      const target = body?.target;
      const current = connect.generation(principal);
      if (
        typeof target !== 'string' ||
        !current ||
        !connect.writers.list().some((w) => w.name === target && w.sponsor === principal && w.generation === current)
      )
        return Response.json({ ok: false, error: 'You can steer only agents you started.' }, { status: 403 });
      if (typeof body?.message !== 'string' || body.message.length > 4000)
        return Response.json({ ok: false, error: 'Write a steer of at most 4000 characters.' }, { status: 400 });
      try {
        return Response.json(
          await executeOperation(
            'ax.steer',
            { message: body?.message, source: 'browser', target },
            // The human's own message: never booked as an agent writer.
            { source: 'browser', suppressAutoGhost: true, fromWorkbench: true, humanAuthor: true },
          ),
        );
      } catch (error) {
        if (error instanceof OperationError)
          return Response.json({ ok: false, error: error.message }, { status: error.status });
        throw error;
      }
    }
    if ((path === '/agent/start' || path === '/agent/launches') && launches && connect) {
      if (req.headers.has('authorization')) return new Response('Browser session required', { status: 403 });
      const boardId = path === '/agent/launches' ? url.searchParams.get('board') : req.headers.get('x-pmx-board');
      const role = !boardId ? null : principal === config.owner ? 'edit' : grants.permission(principal, boardId);
      const board = boardId ? canvasState.listBoards().find(({ id }) => id === boardId) : undefined;
      if (!role || !board) return new Response('Board unavailable.', { status: 403 });
      if (path === '/agent/start' && !connect.generation(principal))
        return Response.json({ ok: false, error: 'The owner has not allowed agents for you.' }, { status: 403 });
      const startedBy = principal === config.owner ? 'the owner' : grants.profile(principal).label;
      if (req.method === 'GET' && path === '/agent/launches') {
        // The composer steers a person's first connected launch: the one heard from last leads.
        const seen = new Map(agentPresence.snapshot().presences.map((p) => [p.sessionId, Date.parse(p.lastSeenAt)]));
        const valid = new Set(
          connect.writers
            .list()
            .filter((w) => w.sponsor && w.generation === connect.generation(w.sponsor))
            .map((w) => w.name),
        );
        return Response.json(
          {
            launches: launches
              .list(board.id)
              .sort((x, y) => (seen.get(y.writer) ?? 0) - (seen.get(x.writer) ?? 0))
              .map(({ sponsor, ...launch }) => ({
                ...launch,
                status: launch.status === 'connected' && !valid.has(launch.writer) ? 'expired' : launch.status,
                mine: sponsor === principal,
              })),
          },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      if (req.method !== 'POST' || path !== '/agent/start' || origin !== config.origin)
        return new Response('Same-origin browser required', { status: 403 });
      try {
        const body = await req.json().catch(() => null);
        const nodes = await canvasState.withBoard(board.id, () => canvasState.getLayout().nodes);
        const task = { boardId: board.id, boardName: board.name, startedBy, ...agentTaskInput(body, nodes) };
        const { launch, launchUrl } = launches.start(principal, startedBy, role, task);
        const { sponsor: _sponsor, ...shown } = launch;
        return Response.json({ ok: true, mode: 'hosted', role, launchUrl, ...shown }, { status: 201 });
      } catch (error) {
        if (error instanceof OperationError)
          return Response.json({ ok: false, error: error.message }, { status: error.status });
        throw error;
      }
    }
    if (sessions && req.method === 'GET' && path === '/sessions.js')
      return new Response(bundleAccess('session-ui.tsx'), {
        headers: { 'Content-Type': 'application/javascript', 'X-Content-Type-Options': 'nosniff' },
      });
    if (req.method === 'GET' && (path === '/access.js' || path === '/access.css'))
      return new Response(path === '/access.js' ? bundleAccess() : accessCss, {
        headers: {
          'Content-Type': path === '/access.js' ? 'application/javascript' : 'text/css',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    if (['/owner/access', '/access'].includes(path)) {
      if ((path === '/owner/access' && principal !== config.owner) || req.headers.has('authorization'))
        return new Response('Browser access required', { status: 403 });
      return ownerAccess(req, config, grants, principal, provider, connect);
    }
    if (
      path === '/' &&
      req.method === 'GET' &&
      !url.searchParams.has('board') &&
      principal !== config.owner &&
      !url.searchParams.has('settings') &&
      grants.discoveryLevel(principal)
    )
      return new Response(null, { status: 303, headers: { Location: '/access', 'Cache-Control': 'no-store' } });
    const bench = (shell: Response, role: string = 'edit') => {
      const profile = grants.profile(principal);
      const [issuer]: [string] = JSON.parse(subjectNamespace(provider, principal)!);
      const response = new HTMLRewriter()
        .on('html', {
          element(el) {
            el.setAttribute('data-board-role', role);
            el.setAttribute('data-workbench-account', accountStamp(principal));
            el.setAttribute('data-account-name', Bun.escapeHTML(profile.label));
            if (profile.picture) el.setAttribute('data-account-picture', Bun.escapeHTML(profile.picture));
            if (['Amp', 'GitHub'].includes(issuer)) el.setAttribute('data-account-provider', issuer);
            if (principal === config.owner) el.setAttribute('data-box-owner', '');
            if (principal === config.owner || grants.isAdmin(principal)) el.setAttribute('data-manages-access', '');
            if (sessions) {
              el.setAttribute('data-task-sessions', '');
              el.setAttribute('data-personal-box', '');
            }
          },
        })
        .on('head', {
          element(el) {
            if (sessions) el.append('<script defer src="/sessions.js"></script>', { html: true });
            el.append('<link rel="stylesheet" href="/access.css"><script defer src="/access.js"></script>', {
              html: true,
            });
          },
        })
        .transform(shell);
      response.headers.append('Content-Security-Policy', "frame-ancestors 'none'");
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    };
    if (principal !== config.owner || path === '/shared' || path.startsWith('/shared/')) {
      if (req.method === 'GET' && readAsset.test(path)) return serve();
      const id = path.startsWith('/api/') ? req.headers.get('x-pmx-board') : url.searchParams.get('board');
      // No board remains to mount. Keep the person's own token revocation available,
      // without starting the editor and its board-bound subscriptions.
      if (!id && path === '/' && req.method === 'GET' && url.searchParams.get('settings') === 'access')
        return bench(
          new Response(
            `<!doctype html><html lang="en" data-theme="${Bun.escapeHTML(canvasState.theme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Home · PMX Canvas</title><link rel="stylesheet" href="/canvas/global.css"></head><body><div class="top-bar"><b>PMX Canvas</b><span>Home</span><span class="top-bar-spacer"></span><button class="present-button" data-pmx-access="share">Your access</button></div><main class="share-body">Choose a shared board in Your access.</main></body></html>`,
            { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' } },
          ),
        );
      if (!id) return new Response('Board unavailable.', { status: 403 });
      const view = sharedBoard(principal, config.owner, grants, id);
      try {
        const access = view.requireBoard();
        if (req.method === 'GET' && ['/', '/workbench'].includes(path)) return bench(await serve(), access);
        if (path.startsWith('/api/')) {
          const stale = refuseStaleWorkbenchWrite(req);
          if (stale) return stale;
          if (
            access === 'edit' &&
            origin === config.origin &&
            req.method === 'POST' &&
            (path === '/api/canvas/attachments' || reviewImport.test(path))
          )
            return canvasState.withBoardWriter(principal, null, () => onBoard(id, serve), view.mayEdit, view.editFloor);
          return await editorHttp(req, view, id, principal, config.origin, async () => (await auth(req)) === principal);
        }
        return await sharedHttp(req, view, id, config.origin, async () => (await auth(req)) === principal);
      } catch (error) {
        if (
          error instanceof OperationError &&
          req.method === 'GET' &&
          ['/', '/workbench', '/shared'].includes(path) &&
          req.headers.get('accept')?.includes('text/html')
        )
          return interstitial(
            'Board unavailable.',
            '<form action="/access"><button class="primary">Your access</button></form>',
            error.status,
          );
        if (error instanceof OperationError && path === '/shared/edit' && error.status === 409)
          return Response.json(
            {
              ok: false,
              error: 'Board changed. Refresh before retrying.',
              currentRevision: error.details?.currentRevision ?? null,
            },
            { status: 409, headers: { 'Cache-Control': 'no-store' } },
          );
        if (error instanceof OperationError)
          return Response.json(
            { ok: false, error: error.message },
            { status: error.status, headers: { 'Cache-Control': 'no-store' } },
          );
        throw error;
      }
    }
    const board = req.headers.get('x-pmx-board');
    if (req.method === 'POST' && path === '/api/canvas/boards' && origin === config.origin) {
      const stale = refuseStaleWorkbenchWrite(req);
      if (stale) return stale;
      const key = z.uuid().safeParse(req.headers.get('idempotency-key'));
      const body = z
        .strictObject({ name: boardName, folder: z.string().nullable().optional() })
        .safeParse(await req.json().catch(() => null));
      if (!key.success || !body.success)
        return Response.json(
          { ok: false, error: 'A board name and UUID idempotency key are required.' },
          { status: 400 },
        );
      try {
        const board = createHostedBoard(principal, key.data, body.data.name, body.data.folder ?? null, null);
        return Response.json({ ok: true, board });
      } catch (error) {
        if (error instanceof OperationError)
          return Response.json({ ok: false, error: error.message }, { status: error.status });
        throw error;
      }
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (req.method === 'GET' && (path === '/' || path === '/workbench')) {
        const shell = board ? await onBoard(board, serve) : await serve();
        return bench(shell);
      }
      if (path === '/api/canvas/boards') {
        const catalog = async () => Response.json({ ok: true, ...boardsPayload(false, true) });
        return board ? onBoard(board, catalog) : catalog();
      }
      if (readRoutes.has(path) || readAsset.test(path) || readObject.test(path))
        return board ? onBoard(board, serve) : serve();
    } else {
      if (origin !== config.origin) return new Response('Same-origin browser required', { status: 403 });
      if (req.method === 'POST' && path === '/api/canvas/attachments')
        return canvasState.withBoardWriter(principal, null, () => onBoard(board, serve));
      if (!url.search) {
        // Library operations name their target in the route or body, not the viewer's open board.
        // Guests have already gone through the grant-filtered editor and personal-pin store above.
        if (req.method === 'POST' && /^\/api\/canvas\/boards\/[\w-]+\/(?:pin|unpin)$/.test(path)) return serve();
        if (
          !board &&
          ((['PATCH', 'DELETE'].includes(req.method) && /^\/api\/canvas\/boards\/[\w-]+$/.test(path)) ||
            (req.method === 'POST' &&
              (path === '/api/canvas/boards/from' ||
                /^\/api\/canvas\/knowledge\/(?:category|folder|relation-preset)$/.test(path))) ||
            (req.method === 'DELETE' && /^\/api\/canvas\/knowledge\/(?:category|relation-preset)\/[\w-]+$/.test(path)))
        )
          return serve();
        if (
          !board &&
          req.method === 'POST' &&
          ['/api/canvas/boards', '/api/canvas/settings', '/api/canvas/theme'].includes(path)
        )
          return serve();
        if (
          req.method === 'POST' &&
          (reviewImport.test(path) ||
            /^\/api\/canvas\/(?:context-pins|update|edge|arrange|group(?:\/(?:add|ungroup))?)$/.test(path))
        )
          return canvasState.withBoardWriter(principal, null, () => onBoard(board, serve));
        if (req.method === 'POST' && postRoutes.has(path)) return onBoard(board, serve);
        if (
          (req.method === 'DELETE' && (/^\/api\/canvas\/node\/[\w-]+$/.test(path) || path === '/api/canvas/edge')) ||
          (req.method === 'PATCH' && /^\/api\/canvas\/edge\/[\w-]+$/.test(path))
        )
          return canvasState.withBoardWriter(principal, null, () => onBoard(board, serve));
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
          return canvasState.withBoardWriter(principal, null, () => onBoard(board, serve));
      }
    }
    if (board && path.startsWith('/api/')) {
      const view = sharedBoard(principal, config.owner, grants, board);
      return onBoard(board, () =>
        editorHttp(req, view, board, principal, config.origin, async () => (await auth(req)) === principal),
      );
    }
    return Response.json(
      { ok: false, error: 'Unavailable on the hosted canvas. Upload a file instead of using a workspace path.' },
      { status: 403 },
    );
  };
  return (...args: Parameters<typeof handle>) => {
    const agents = new Map<string, ReturnType<typeof grants.historicalClient>>();
    return edgeAuthorDirectory.run(
      (actor, subject) => {
        if (actor.actor === 'human' && subject) {
          return edgeAuthorName({ ...actor, displayName: grants.profile(subject).label });
        }
        if (actor.actor !== 'agent' || !actor.agentId) return;
        const id = actor.agentId;
        if (!agents.has(id)) agents.set(id, grants.historicalClient(id, provider));
        const connection = agents.get(id);
        const product = connection && clientName(connection.client);
        if (!product) return;
        // Store the product at write time. Only a read with a matching directory may name its owner.
        const owner =
          !subject &&
          edgeAuthorName({ actor: 'human', source: 'profile', displayName: connection.ownerLabel ?? undefined });
        return owner ? `${owner}’s ${product}` : product;
      },
      () => handle(...args),
    );
  };
}

if (import.meta.main) {
  const { AMP_DEPLOYMENT_DATA_DIRECTORY: directory, AMP_DEPLOYMENT_URL: origin, PORT } = process.env;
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
  startHosted(directory, +PORT, ownerConfig(new URL(origin).origin, process.env), undefined, true);
}

export function startHosted(
  directory: string,
  port: number,
  config: OwnerConfig | null,
  host?: string,
  withIssuer = false,
) {
  const writers = withIssuer ? null : writerStore(directory);
  const grants = boardGrants(directory);
  process.env.PMX_CANVAS_DB_PATH = join(directory, '.pmx-canvas', 'canvas.db');
  if (!startBoxCanvasServer(directory, port, boxGate(config, writers ?? { oauthDirectory: directory }, grants), host))
    throw new Error('Could not start hosted canvas.');
  if (!canvasState.databasePath) throw new Error('Hosted workspace requires a writable canvas database.');
  let previous: ReturnType<typeof storageWarning>;
  const checkStorage = () => {
    const warning = storageWarning();
    if (warning && warning !== previous) console.warn(`[canvas] ${warning}: check the data volume`);
    previous = warning;
  };
  checkStorage();
  setInterval(checkStorage, 60_000).unref();
  const stop = () => {
    stopCanvasServer();
    writers?.close();
    grants.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
