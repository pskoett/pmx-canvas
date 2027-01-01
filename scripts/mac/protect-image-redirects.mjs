// Run with the packaged Node and Pi, before signing. The hook adds pixels after
// Pi builds the request, so testing only the input messages misses this path.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// Pi 1.12's payload hook cannot set fetch options. Set them at the SDK boundary.
const file = process.argv[2];
const source = readFileSync(file, 'utf8');
const anchor = 'let requestOptions={';
assert.equal(source.split(anchor).length, 2, 'Review Pi image redirect protection before packaging');
writeFileSync(file, source.replace(anchor, `${anchor}
  ...(params.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))
    ? { fetchOptions: { redirect: 'error' } } : {}),`));
const { stream } = createRequire(import.meta.url)(file);

let forwarded = 0;
let received = 0;
const target = createServer((_, res) => {
  forwarded++;
  res.writeHead(400).end();
});
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (body.includes('data:image/png;base64,')) received++;
  res.writeHead(Number(req.url.split('/')[1]), { location: `http://127.0.0.1:${target.address().port}/other` }).end();
});
try {
  for (const server of [target, provider]) await once(server.listen(0, '127.0.0.1'), 'listening');
  for (const code of [307, 308]) {
    const model = {
      id: 'fixture', provider: 'compatible', api: 'openai-completions', input: ['text', 'image'],
      baseUrl: `http://127.0.0.1:${provider.address().port}/${code}`,
    };
    const result = await stream(model, { messages: [] }, {
      apiKey: 'fixture',
      onPayload: (body) => ({ ...body, messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
      ] }] }),
    }).result();
    assert.equal(result.stopReason, 'error');
  }
  assert.equal(received, 2, 'each approved request must reach the selected provider once');
  assert.equal(forwarded, 0, 'Pi followed a redirect with board pixels');
} finally {
  provider.close();
  target.close();
}
