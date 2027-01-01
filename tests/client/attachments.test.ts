import { expect, test } from 'bun:test';
import { attachmentKind, changeImport, readImport } from '../../src/client/nodes/attachments';
import { activeBoardId } from '../../src/client/state/boards-store';
import type { CanvasNodeState } from '../../src/client/types';

test('an import chooses one delivery path even when Chat changes during the request', async () => {
  const original = globalThis.fetch;
  const board = activeBoardId.value;
  const job = { id: 'job', attachmentId: 'file', boardId: 'orders', status: 'attached' };
  const sends: string[] = [];
  const receive = (event: Event) => {
    const { id } = JSON.parse((event as CustomEvent<string>).detail);
    sends.push(id);
    window.dispatchEvent(new CustomEvent(`pmx-agent-reply-${id}`, { detail: '' }));
  };
  window.addEventListener('pmx-agent-request', receive);
  try {
    activeBoardId.value = job.boardId;
    const routes: boolean[] = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.body) return Response.json({ imports: [job] });
      routes.push(!!JSON.parse(String(init.body)).direct);
      if (routes.length === 2) delete document.documentElement.dataset.pmxChatBoard;
      else document.documentElement.dataset.pmxChatBoard = job.boardId;
      if (routes.length === 3) document.documentElement.dataset.pmxAudience = 'replacement';
      return Response.json({ import: { ...job, status: 'requested' } });
    }) as typeof fetch;
    const file = await readImport('file', job.boardId);
    if (!file) throw new Error('Missing import');
    await changeImport(file, 'request', 'connect');
    await changeImport(file, 'request', 'disconnect');
    expect(sends).toEqual([]);
    document.documentElement.dataset.pmxChatBoard = job.boardId;
    document.documentElement.dataset.pmxAudience = 'original';
    await changeImport(file, 'request', 'switch-conversation');
    expect(sends).toEqual([]);
    await changeImport(file, 'request', 'linked');
    expect(routes).toEqual([false, true, true, true]);
    expect(sends).toEqual(['pmx-import:job']);
  } finally {
    globalThis.fetch = original;
    activeBoardId.value = board;
    delete document.documentElement.dataset.pmxChatBoard;
    delete document.documentElement.dataset.pmxAudience;
    window.removeEventListener('pmx-agent-request', receive);
  }
});

const kind = (title: string, mime: string) =>
  attachmentKind({ type: 'file', data: { attachmentId: 'a', title, mime } } as unknown as CanvasNodeState);

// Hosted boards attach every file that is not an image, and browsers leave many types empty.
test('text, code and Office files keep the import card, whatever type the browser reports', () => {
  const untyped = 'application/octet-stream';
  for (const name of ['config.yaml', 'main.rs', 'server.log', 'data.json', 'page.HTML', 'budget.xlsm', 'notes.rtf'])
    expect([name, kind(name, untyped)]).toEqual([name, 'document']);
  expect(kind('renamed', 'application/rtf')).toBe('document');
  expect(kind('renamed', 'application/x-yaml')).toBe('document');
  // Browsers report TypeScript as an MPEG transport stream.
  expect(kind('index.ts', 'video/mp2t')).toBe('document');
});

test('models and media preview by type after a rename and by extension without a type', () => {
  expect(kind('Oak chair', 'model/gltf-binary')).toBe('model');
  expect(kind('chair.glb', 'application/octet-stream')).toBe('model');
  expect(kind('Tour', 'video/webm')).toBe('video');
  expect(kind('jingle.mp3', 'application/octet-stream')).toBe('audio');
  expect(kind('chair.blend', 'application/octet-stream')).toBe('other');
});
