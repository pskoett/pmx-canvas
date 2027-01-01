import { randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { boardSessions } from '../../hosted/board-sessions.js';
import { sharedBoard } from '../../hosted/shared-board.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { boxGate } from '../../hosted/server.js';
import { boardGrants } from '../../hosted/grants.js';
import { copilotId } from '../../hosted/oauth/clients.js';
import { writerStore } from '../../hosted/writers.js';
import { startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { executeOperation } from '../../src/server/operations/index.js';

// Disposable Box with the real owner gate and a loopback-only fixture issuer.
const directory = process.argv[2]!;
const oauth = process.argv[3] === 'oauth';
const { privateKey, publicKey } = await generateKeyPair('RS256');
const key = { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256' };
const codes = new Map<string, { nonce: string; subject: string; missingProfile: boolean }>();
const issuer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/oauth2/jwks') return Response.json({ keys: [key] });
    if (
      req.method === 'POST' &&
      url.pathname === '/oauth2/userinfo' &&
      req.headers.get('authorization') === 'Bearer fixture-editor'
    )
      return Response.json({ sub: 'Editor', given_name: 'Morgan', family_name: 'Lee' });
    if (url.pathname === '/oauth2/authorize') {
      const code = crypto.randomUUID();
      const cookies = new Bun.CookieMap(req.headers.get('cookie') ?? '');
      codes.set(code, {
        nonce: url.searchParams.get('nonce')!,
        subject: cookies.get('fixture-subject') ?? 'owner',
        missingProfile: cookies.has('fixture-missing-profile'),
      });
      const callback = new URL('/auth/callback', origin);
      callback.search = new URLSearchParams({ code, state: url.searchParams.get('state')! }).toString();
      return Response.redirect(callback);
    }
    if (req.method !== 'POST' || url.pathname !== '/oauth2/token') return new Response(null, { status: 404 });
    const code = String((await req.formData()).get('code'));
    const tx = codes.get(code);
    if (!tx) return new Response(null, { status: 403 });
    codes.delete(code);
    return Response.json({
      ...(tx.subject === 'Editor' && {
        token_type: 'Bearer',
        access_token: tx.missingProfile ? 'unavailable' : 'fixture-editor',
      }),
      id_token: await new SignJWT({
        nonce: tx.nonce,
        ...(tx.missingProfile && { name: 'private@example.org' }),
        ...(tx.subject !== 'Editor' && { name: tx.subject === 'owner' ? 'River Lin' : tx.subject }),
        ...(tx.subject === 'owner' && { picture: 'https://profiles.example/river.svg' }),
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setSubject(tx.subject)
        .setAudience('fixture')
        .setIssuer(issuer.url.origin)
        .setExpirationTime('5m')
        .sign(privateKey),
    });
  },
});
const writers = !process.argv[3] || process.argv[3] === 'writer' ? writerStore(directory) : null;
const grants = boardGrants(directory);
const origin: string = startBoxCanvasServer(directory, 0, (req, serve, upgrade) => gate(req, serve, upgrade))!;
const gate = boxGate(
  {
    origin,
    clientId: 'fixture',
    clientSecret: 'fixture',
    owner: 'owner',
    sessionSecret: randomBytes(32).toString('hex'),
  },
  writers ?? { oauthDirectory: directory },
  grants,
  issuer.url.origin,
);
const boards: string[] = [];
for (const name of ['Research', 'Review']) {
  const board = canvasState.createBoard(name)!;
  await executeOperation('node.add', {
    targetBoardId: board.id,
    type: 'markdown',
    title: `${name} note`,
    content: `Reading ${name}`,
    width: 300,
    height: 160,
    x: 100,
    y: 100,
  });
  boards.push(board.id);
}
if (process.argv[3] === 'card-app') {
  await executeOperation('node.add', {
    targetBoardId: boards[0],
    type: 'html',
    title: 'Confidence',
    x: 560,
    y: 320,
    height: 400,
    strictSize: true,
    content:
      '<script type="application/pmx+json">{"version":1,"key":"confidence","scope":"sealed","prompt":"Ship?","options":["Wait","Ready"]}</script>',
  });
  canvasState.withBoard(boards[0]!, () => {
    const vote = canvasState.getLayout().nodes.find((n) => n.type === 'html')!;
    canvasState.addNode({
      id: 'launch-app',
      type: 'mcp-app',
      position: { x: 1350, y: 100 },
      size: { width: 430, height: 600 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: {
        title: 'Launch review',
        content: '<h2 style="color:#91add0;font-family:system-ui">Release candidate</h2>',
      },
    });
    canvasState.addEdge({
      id: 'launch-vote',
      from: 'launch-app',
      to: vote.id,
      type: 'references',
      label: 'embed-poll',
    });
  });
}
if (process.argv[3] === 'voting')
  await executeOperation('node.add', {
    targetBoardId: boards[0],
    type: 'markdown',
    title: 'Second idea',
    content: 'Another option',
    x: 440,
    y: 330,
    width: 300,
    height: 180,
  });
grants.set('Alex', `board:${boards[0]}`, 'comment', null, true);
if (process.argv[3] === 'viewers') {
  canvasState.setTheme('daylight');
  grants.set('Peter', `board:${boards[0]}`, 'edit', null, true);
  grants.set('Peter', `board:${boards[1]}`, 'read');
}
grants.set('Robin', `board:${boards[0]}`, 'read', null, true);
grants.set('Editor', `board:${boards[0]}`, 'edit', null, true);
grants.set('Past reviewer', 'board:retired', 'read');
if (oauth) {
  using db = new Database(join(directory, 'grants.sqlite'));
  grants.set('Alex', `board:${boards[1]}`, 'read');
  const now = Date.now();
  for (const [subject, label] of [
    ['Alex', 'Amp'],
    ['Alex', 'Claude Code'],
    ['Robin', 'Other client'],
  ] as const) {
    grants.saveProfile(subject, { label: subject, picture: null });
    const account = grants.oauthAccount(JSON.stringify(['Amp', 'fixture']), subject, 'owner')!;
    db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run(
      label,
      `https://${label.split(' ')[0]!.toLowerCase()}.example`,
      label,
    );
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,?,NULL,?,?)').run(
      crypto.randomUUID(),
      account,
      label,
      now,
      label === 'Amp' ? now : null,
      crypto.randomUUID(),
      now + 86400000,
    );
  }
}
await executeOperation('node.add', {
  targetBoardId: boards[0],
  type: 'board',
  title: 'Review',
  data: { boardId: boards[1] },
  width: 280,
  height: 160,
  x: 600,
  y: 100,
});
canvasState.withBoard(boards[0]!, () => {
  canvasState.addNode({
    id: 'reference-card',
    type: 'webpage',
    position: { x: process.argv[3] === 'webmcp' ? 2400 : 100, y: 340 },
    size: { width: 385, height: 230 },
    zIndex: 0,
    collapsed: false,
    pinned: false,
    data: { title: 'Reference', url: 'https://example.org', description: 'Reading list for the review' },
  });
  if (process.argv[3] === 'webmcp') {
    const note = canvasState.getLayout().nodes.find((n) => n.type === 'markdown')!;
    for (const [id, title, content, x] of [
      ['rollout-decision', 'Rollout decision', 'Rollout was deferred. See the canary log for the measurements.', 1200],
      [
        'canary-log',
        'Canary log',
        'We deferred rollout because [three of twelve canaries lost their saved filters](https://example.org/internal/audit-marker) after reconnecting.',
        3600,
      ],
    ] as const)
      canvasState.addNode({ ...note, id, position: { x, y: 600 }, data: { title, content } });
    canvasState.addNode({
      ...note,
      id: 'tall-surface',
      type: 'html',
      position: { x: 3600, y: 320 },
      size: { width: 260, height: 160 },
      data: { title: 'Tall surface', html: '<div style="height:900px">Tall content</div>' },
    });
    canvasState.addEdge({ id: 'decision-evidence', from: 'rollout-decision', to: 'canary-log', type: 'references' });
    canvasState.addEdge({ id: 'citation', from: note.id, to: 'reference-card', type: 'references' });
    canvasState.addEdge({ id: 'foreign', from: note.id, to: 'reference-card', toBoardId: boards[1], type: 'flow' });
  }
  canvasState.addAnnotation({
    id: 'annotation',
    type: 'text',
    text: 'Research sources',
    points: [{ x: 100, y: 80 }],
    bounds: { x: 100, y: 60, width: 125, height: 24 },
    width: 2,
    color: '#a9b9ca',
    createdAt: new Date().toISOString(),
  });
});
if (process.argv[3] === 'edge-authors') {
  using db = new Database(join(directory, 'grants.sqlite'));
  db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run(copilotId, 'https://github.com', 'GitHub Copilot');
  for (const [subject, label, key] of [
    ['Alex', 'Peter', 'a'],
    ['Robin', 'private@example.org', 'c'],
  ] as const) {
    grants.saveProfile(subject, { label, picture: null });
    const account = grants.oauthAccount(JSON.stringify(['Amp', 'fixture']), subject, 'owner');
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,?,?,?)').run(
      key.repeat(64),
      account,
      copilotId,
      Date.now(),
      Date.now(),
      'fixture',
      Date.now(),
    );
  }
  grants.revoke('Alex', `board:${boards[0]}`);
  canvasState.withBoard(boards[0]!, () => {
    const { nodes } = canvasState.getLayout();
    const from = nodes.find((n) => n.type === 'markdown')!.id;
    canvasState.addNode({
      ...nodes.find((n) => n.id === from)!,
      id: 'summary',
      position: { x: 560, y: 540 },
      data: { title: 'Summary', content: 'Review notes' },
    });
    for (const [id, to, agentId] of [
      ['known', nodes.find((n) => n.type === 'board')!.id, 'a'.repeat(64)],
      ['unknown', 'reference-card', 'b'.repeat(64)],
      ['product', 'summary', 'c'.repeat(64)],
    ] as const) {
      const actor = {
        actor: 'agent' as const,
        source: 'mcp',
        agentId,
        ...(id === 'known' && { displayName: 'GitHub Copilot' }),
      };
      const at = new Date().toISOString();
      canvasState.addEdge({
        id,
        from: id === 'product' ? 'reference-card' : from,
        to,
        type: 'flow',
        label: id === 'product' ? 'supports summary' : id === 'known' ? 'informs review' : 'cites reference',
        createdBy: actor,
        changedBy: actor,
        createdAt: at,
        changedAt: at,
      });
    }
  });
}
if (process.argv[3] === 'sessions' || process.argv[3] === 'messages') {
  sharedBoard('Editor', 'owner', grants, boards[0]!).replacePins(['reference-card']);
  const provider = JSON.stringify(['Amp', 'fixture']);
  const sessions = boardSessions(directory, grants, 'owner', provider, origin);
  grants.toggleAgents('Robin', false, grants.policy('Robin').version, 'owner');
  const db = new Database(`${directory}/grants.sqlite`);
  db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('amp-cli', 'Native client', 'Amp');
  db.query('INSERT INTO oauth_clients VALUES(?,?,?)').run('claude-code', 'Native client', 'Claude Code');
  for (const subject of ['owner', 'Editor', 'Alex']) {
    grants.toggleAgents(subject, true, grants.policy(subject).version, 'owner');
    const account = grants.oauthAccount(provider, subject, 'owner');
    if (subject === 'Alex') continue;
    if (subject === 'Editor')
      db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
        'editor-claude',
        account,
        'claude-code',
        Date.now(),
        'fixture-claude',
        Date.now() + 86400000,
      );
    db.query('INSERT INTO oauth_connections VALUES(?,?,?,?,NULL,NULL,?,?)').run(
      subject,
      account,
      'amp-cli',
      Date.now(),
      'fixture',
      Date.now() + 3600000,
    );
  }
  const task = {
    boardId: boards[0],
    provider: 'Amp',
    connectionId: 'owner',
    requestId: crypto.randomUUID(),
    instruction: 'Private fixture instruction',
    scope: 'selected',
    selectedNodeIds: ['reference-card'],
  };
  const completed = sessions.start('owner', {
    ...task,
    requestId: crypto.randomUUID(),
    instruction: 'Private completed task',
  });
  sessions.join(completed.sessionId, 'owner');
  sessions.end(completed.sessionId, 'owner');
  const { sessionId } = sessions.start('owner', task);
  sessions.join(sessionId, 'owner', crypto.randomUUID());
  const { s } = sessions.access(sessionId, 'owner');
  setInterval(() => {
    sessions.contact(sessionId);
    sessions.activity(s, 'read', 'reference-card');
  }, 1000);
  if (process.argv[3] === 'messages') {
    // A second owner agent asks the first about the reference card; the first answers.
    const second = sessions.start('owner', { ...task, requestId: crypto.randomUUID(), instruction: 'Browser check' });
    sessions.join(second.sessionId, 'owner', crypto.randomUUID());
    const [route] = sessions.messages(second.sessionId, 'owner', { action: 'peers' }).peers;
    const asked = sessions.messages(second.sessionId, 'owner', {
      action: 'send',
      target: route.id,
      message: 'Does the failure survive a hard reload?',
      cardId: 'reference-card',
      requestId: crypto.randomUUID(),
    });
    sessions.messages(sessionId, 'owner', { action: 'claim' });
    sessions.messages(sessionId, 'owner', { action: 'mark', id: asked.id });
    const [back] = sessions.messages(sessionId, 'owner', { action: 'peers' }).peers;
    sessions.messages(sessionId, 'owner', {
      action: 'send',
      target: back.id,
      message: 'Yes. See the recording on the reference card.',
      replyTo: asked.id,
      requestId: crypto.randomUUID(),
    });
    // Another editor's agent reaches the owner's first agent once both starters allow it.
    grants.saveProfile('owner', { label: 'River Lin', picture: null });
    grants.saveProfile('Editor', { label: 'Morgan Lee', picture: null });
    const theirs = sessions.start('Editor', {
      ...task,
      connectionId: 'Editor',
      requestId: crypto.randomUUID(),
      instruction: 'Editor check',
    }).sessionId;
    sessions.join(theirs, 'Editor', crypto.randomUUID());
    sessions.messageMode(sessionId, 'owner', { mode: 'shared' });
    sessions.messageMode(theirs, 'Editor', { mode: 'shared' });
    const [ownerAgent] = sessions.messages(theirs, 'Editor', { action: 'peers' }).peers;
    sessions.messages(theirs, 'Editor', {
      action: 'send',
      target: ownerAgent.id,
      message: 'API logs show the same failure.',
      requestId: crypto.randomUUID(),
    });
  }
  db.close();
}
canvasState.flushToDisk();
const writer = process.argv[3] === 'writer' ? writers!.issue('fixture-agent', 'owner') : undefined;
console.log(JSON.stringify({ origin, boards, writer }));
process.on('SIGTERM', () => {
  stopCanvasServer();
  writers?.close();
  grants.close();
  issuer.stop(true);
  process.exit(0);
});
