import { randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { boxGate } from '../../hosted/server.js';
import { boardGrants } from '../../hosted/grants.js';
import { writerStore } from '../../hosted/writers.js';
import { startBoxCanvasServer, stopCanvasServer } from '../../src/server/server.js';
import { canvasState } from '../../src/server/canvas-state.js';
import { executeOperation } from '../../src/server/operations/index.js';

// Disposable Box with the real owner gate and a loopback-only fixture issuer.
const directory = process.argv[2]!;
const oauth = process.argv[3] === 'oauth';
const { privateKey, publicKey } = await generateKeyPair('RS256');
const key = { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256' };
const codes = new Map<string, { nonce: string; subject: string }>();
const issuer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/oauth2/jwks') return Response.json({ keys: [key] });
    if (url.pathname === '/oauth2/authorize') {
      const code = crypto.randomUUID();
      codes.set(code, {
        nonce: url.searchParams.get('nonce')!,
        subject: new Bun.CookieMap(req.headers.get('cookie') ?? '').get('fixture-subject') ?? 'owner',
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
      id_token: await new SignJWT({ nonce: tx.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setSubject(tx.subject)
        .setAudience('fixture')
        .setIssuer(issuer.url.origin)
        .setExpirationTime('5m')
        .sign(privateKey),
    });
  },
});
const writers = writerStore(directory);
const grants = boardGrants(directory);
const origin: string = startBoxCanvasServer(directory, 0, (req, serve) => gate(req, serve))!;
const gate = boxGate(
  {
    origin,
    clientId: 'fixture',
    clientSecret: 'fixture',
    owner: 'owner',
    sessionSecret: randomBytes(32).toString('hex'),
  },
  writers,
  grants,
  issuer.url.origin,
  oauth ? directory : undefined,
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
grants.set('Alex', `board:${boards[0]}`, 'comment');
grants.set('Robin', `board:${boards[0]}`, 'read');
grants.set('Editor', `board:${boards[0]}`, 'edit');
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
    position: { x: 100, y: 340 },
    size: { width: 385, height: 145 },
    zIndex: 0,
    collapsed: false,
    pinned: false,
    data: { title: 'Reference', url: 'https://example.org', description: 'Reading list for the review' },
  });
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
console.log(JSON.stringify({ origin, boards }));
process.on('SIGTERM', () => {
  stopCanvasServer();
  writers.close();
  grants.close();
  issuer.stop(true);
  process.exit(0);
});
