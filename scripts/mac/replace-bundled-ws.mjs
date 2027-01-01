// Roam 1.12 and Playwright 1.58 inline ws. npm overrides only replace the loose
// package. Remove each complete, known block before signing, or fail on drift.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const modules = process.argv[2];
const roam = '@earendil-works/pi-roam/dist/';
const names = ['websocket', 'websocket_server', 'receiver', 'sender', 'stream', 'extension', 'permessage_deflate', 'subprotocol'];
const exports = ['WebSocket', 'WebSocketServer', 'Receiver', 'Sender', 'createWebSocketStream', 'extension', 'PerMessageDeflate', 'subprotocol'];

function replace(file, anchor, length, digest, loaders) {
  const path = resolve(modules, file);
  const require = createRequire(path);
  assert.equal(require('ws/package.json').version, '8.23.4');
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, file);
  const block = source.slice(start, start + length);
  assert.equal(createHash('sha256').update(block).digest('hex'), digest, `Review bundled ws in ${file}`);
  const bindings = loaders.map((loader, index) => {
    assert.ok(require('ws')[exports[index]]);
    return `var ${loader}=()=>require("ws").${exports[index]};`;
  });
  writeFileSync(path, source.slice(0, start) + bindings.join('') + source.slice(start + length));
}

const pi = names.map(name => `require_${name}`);
replace(roam + 'main.js', 'var require_constants=__commonJS(', 68187,
  '4d8e3326934a8017572b14d20fec75275389bebfb05e1b11197edf57b492de72', pi);
replace(roam + 'main.js', 'var require_constants2=__commonJS(', 67957,
  '7d7f1da466b84474b504f82e5dede8120c2031ff8e09f01b2beb45d55ea7537c', pi.map(name => name + '2'));
replace(roam + 'chunks/chunk-MZ3WXD5I.js', 'var require_constants=__commonJS(', 66380,
  '80b73698ecbf18bbb971dc586cf365b61d6bc56c64fb9e25f20508838845d166', pi);
replace('playwright-core/lib/utilsBundleImpl/index.js', 'var Wm=x((', 44990,
  'b99d32a9b9f468933fb29c0d2d4cc4cee9b81cc7d119f2b51b1a43b932d6c4d3', ['Ec', 'Vg', 'mc', 'vc', 'Wm']);
