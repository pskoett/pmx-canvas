import { expect, test } from 'bun:test';
import { attachmentKind } from '../../src/client/nodes/attachments';
import type { CanvasNodeState } from '../../src/client/types';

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
