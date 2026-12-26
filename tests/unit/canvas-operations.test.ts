import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canvasState } from '../../src/server/canvas-state.ts';
import { addCanvasNode, arrangeCanvasNodes, setCanvasContextPins } from '../../src/server/canvas-operations.ts';
import { validateCanvasLayout } from '../../src/server/canvas-validation.ts';
import { mutationHistory } from '../../src/server/mutation-history.ts';
import { createTestWorkspace, makeNode, removeTestWorkspace, resetCanvasForTests } from './helpers.ts';

const imageFixtures: Record<string, Buffer | string> = {
  png: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
  jpg: Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
  gif: Buffer.from('GIF89a'),
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>',
  webp: Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'),
  bmp: Buffer.from('BM\x00\x00\x00\x00', 'binary'),
  ico: Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]),
  avif: Buffer.from('\x00\x00\x00\x18ftypavif\x00\x00\x00\x00', 'binary'),
};

describe('canvas operations', () => {
  let workspaceRoot = '';

  beforeEach(() => {
    workspaceRoot = createTestWorkspace('pmx-canvas-ops-');
    resetCanvasForTests(workspaceRoot);
  });

  afterEach(() => {
    removeTestWorkspace(workspaceRoot);
  });

  test('resolves explicit and auto-detected file paths against the configured workspace, not cwd', () => {
    expect(workspaceRoot).not.toBe(process.cwd());
    const path = join(workspaceRoot, 'isolated-table.csv');
    const content = 'region,value\nNorth,17\nSouth,29';
    writeFileSync(path, content);
    for (const input of [
      { content: './isolated-table.csv' },
      { content: 'isolated-table.csv', title: 'Bare filename' },
      { content: path },
      { content: '', data: { path: './isolated-table.csv' }, fileMode: 'path' as const },
    ]) {
      const result = addCanvasNode({ type: 'file', ...input });
      const node = canvasState.getNode(result.id)!;
      expect(node.data.path).toBe(path);
      expect(node.data.fileContent).toBe(content);
    }
    const inline = addCanvasNode({ type: 'file', title: 'Inline', content: 'isolated-table.csv', fileMode: 'inline' });
    expect(canvasState.getNode(inline.id)!.data.path).toBeUndefined();
  });

  test('supports set, add, and remove pin modes with shared pin limits', () => {
    const nodeIds: string[] = [];
    for (let index = 0; index < 25; index++) {
      const id = `node-${index}`;
      nodeIds.push(id);
      canvasState.addNode(makeNode({ id, type: 'markdown', data: { title: id } }));
    }

    const setResult = setCanvasContextPins([...nodeIds, nodeIds[0]!], 'set');
    expect(setResult.count).toBe(20);
    expect(setResult.nodeIds).toEqual(nodeIds.slice(0, 20));

    const addResult = setCanvasContextPins([nodeIds[18]!, nodeIds[20]!, 'missing-node'], 'add');
    expect(addResult.count).toBe(20);
    expect(addResult.nodeIds).toEqual(nodeIds.slice(0, 20));

    const removeResult = setCanvasContextPins([nodeIds[0]!, nodeIds[5]!, 'missing-node'], 'remove');
    expect(removeResult.nodeIds).toEqual(nodeIds.slice(1, 5).concat(nodeIds.slice(6, 20)));
    expect(Array.from(canvasState.contextPinnedNodeIds)).toEqual(removeResult.nodeIds);

    // Merged receipts can record more IDs than one session's live pin limit.
    setCanvasContextPins([nodeIds[20]!, nodeIds[24]!], 'set');
    const mergedRemoval = setCanvasContextPins(nodeIds.slice(0, 21), 'remove');
    expect(mergedRemoval.nodeIds).toEqual([nodeIds[24]!]);
    expect(mergedRemoval.count).toBe(1);
  });

  test('grid arrange spaces columns by the widest movable node', () => {
    canvasState.addNode(makeNode({ id: 'wide', type: 'markdown', size: { width: 960, height: 240 } }));
    canvasState.addNode(makeNode({ id: 'small-1', type: 'markdown', size: { width: 360, height: 200 } }));
    canvasState.addNode(makeNode({ id: 'small-2', type: 'markdown', size: { width: 360, height: 200 } }));
    canvasState.addNode(makeNode({ id: 'small-3', type: 'markdown', size: { width: 360, height: 200 } }));

    arrangeCanvasNodes('grid');

    const validation = validateCanvasLayout(canvasState.getLayout());
    expect(validation.ok).toBe(true);
    expect(validation.summary.collisions).toBe(0);
  });

  test('validation reports a child entirely outside its frame in either node order', () => {
    const group = makeNode({ id: 'frame', type: 'group', data: { children: ['child'] } });
    const child = makeNode({ id: 'child', type: 'markdown', position: { x: 5000, y: 100 } });
    for (const nodes of [
      [group, child],
      [child, group],
    ]) {
      const result = validateCanvasLayout({ ...canvasState.getLayout(), nodes });
      expect(result.ok).toBe(false);
      expect(result.containmentViolations).toMatchObject([{ groupId: 'frame', childId: 'child' }]);
      expect(result.collisions).toEqual([]);
    }
  });

  test('grid arrange moves group frames without arranging grouped children separately', () => {
    canvasState.addNode(
      makeNode({
        id: 'group-a',
        type: 'group',
        position: { x: 40, y: 40 },
        size: { width: 600, height: 360 },
        data: { title: 'Group A', children: ['child-a'] },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-a',
        type: 'markdown',
        position: { x: 64, y: 84 },
        size: { width: 360, height: 200 },
        data: { title: 'Child A', parentGroup: 'group-a' },
      }),
    );
    canvasState.addNode(makeNode({ id: 'loose-a', type: 'markdown', size: { width: 360, height: 200 } }));

    arrangeCanvasNodes('grid');

    const validation = validateCanvasLayout(canvasState.getLayout());
    expect(validation.summary.containmentViolations).toBe(0);
    expect(canvasState.getNode('child-a')?.data.parentGroup).toBe('group-a');
    // Cluster-aware arrange: the group's cluster stays in its neighborhood —
    // the child does not move, the frame just tightens around it.
    expect(canvasState.getNode('child-a')?.position).toEqual({ x: 64, y: 84 });
    expect(canvasState.getNode('group-a')?.position).toEqual({ x: 24, y: 12 });
  });

  test('grid arrange preserves grouped child offsets without double translation', () => {
    canvasState.addNode(
      makeNode({
        id: 'group-a',
        type: 'group',
        position: { x: 0, y: 168 },
        size: { width: 680, height: 1272 },
        data: { title: 'Group A', children: ['child-a', 'child-b'] },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-a',
        type: 'markdown',
        position: { x: 40, y: 240 },
        size: { width: 600, height: 200 },
        data: { title: 'Child A', parentGroup: 'group-a' },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-b',
        type: 'markdown',
        position: { x: 40, y: 540 },
        size: { width: 600, height: 200 },
        data: { title: 'Child B', parentGroup: 'group-a' },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'loose-a',
        type: 'markdown',
        position: { x: 1800, y: 500 },
        size: { width: 360, height: 200 },
        data: { title: 'Loose A' },
      }),
    );

    arrangeCanvasNodes('grid');

    const group = canvasState.getNode('group-a');
    const childA = canvasState.getNode('child-a');
    const childB = canvasState.getNode('child-b');

    // Anchored in place — and the ORIGINAL child offsets survive verbatim
    // (the test's name, finally literally true: no double translation, no
    // pad-normalization drift).
    expect(group?.position).toEqual({ x: 0, y: 168 });
    expect(childA?.position.x).toBe((group?.position.x ?? 0) + 40);
    expect(childA?.position.y).toBe((group?.position.y ?? 0) + 72);
    expect(childB?.position.x).toBe((group?.position.x ?? 0) + 40);
    expect(childB?.position.y).toBe((group?.position.y ?? 0) + 372);
    expect(validateCanvasLayout(canvasState.getLayout()).summary.containmentViolations).toBe(0);
  });

  test('grid arrange undo preserves grouped child offsets', () => {
    canvasState.addNode(
      makeNode({
        id: 'group-a',
        type: 'group',
        position: { x: 0, y: 168 },
        size: { width: 680, height: 1272 },
        data: { title: 'Group A', children: ['child-a', 'child-b'] },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-a',
        type: 'markdown',
        position: { x: 40, y: 240 },
        size: { width: 600, height: 200 },
        data: { title: 'Child A', parentGroup: 'group-a' },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-b',
        type: 'markdown',
        position: { x: 40, y: 540 },
        size: { width: 600, height: 200 },
        data: { title: 'Child B', parentGroup: 'group-a' },
      }),
    );

    arrangeCanvasNodes('grid');
    mutationHistory.undo();

    // Undo restores the EXACT original frame position now (the old algorithm
    // left a pad-drifted {-16,152} behind).
    expect(canvasState.getNode('group-a')?.position).toEqual({ x: 0, y: 168 });
    expect(canvasState.getNode('child-a')?.position).toEqual({ x: 40, y: 240 });
    expect(canvasState.getNode('child-b')?.position).toEqual({ x: 40, y: 540 });
    expect(validateCanvasLayout(canvasState.getLayout()).summary.containmentViolations).toBe(0);
  });

  test('validation treats group children list containment as non-collision', () => {
    canvasState.addNode(
      makeNode({
        id: 'group-a',
        type: 'group',
        position: { x: 40, y: 40 },
        size: { width: 600, height: 360 },
        data: { title: 'Group A', children: ['child-a'] },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'child-a',
        type: 'markdown',
        position: { x: 64, y: 84 },
        size: { width: 360, height: 200 },
        data: { title: 'Child A' },
      }),
    );

    const validation = validateCanvasLayout(canvasState.getLayout());

    expect(validation.ok).toBe(true);
    expect(validation.collisions).toEqual([]);
    expect(validation.containments).toEqual([expect.objectContaining({ groupId: 'group-a', childId: 'child-a' })]);
  });

  test('validation identifies group frame overlap with a non-child node', () => {
    canvasState.addNode(
      makeNode({ id: 'group-a', type: 'group', position: { x: 40, y: 40 }, size: { width: 600, height: 360 } }),
    );
    canvasState.addNode(
      makeNode({ id: 'outsider', type: 'markdown', position: { x: 100, y: 100 }, size: { width: 360, height: 200 } }),
    );

    const validation = validateCanvasLayout(canvasState.getLayout());

    expect(validation.groupFrameOverlaps).toEqual([expect.objectContaining({ aId: 'group-a', bId: 'outsider' })]);
    expect(validation.summary.groupFrameOverlaps).toBe(1);
  });

  test('validation treats a nested group member as inside every ancestor frame', () => {
    canvasState.addNode(
      makeNode({
        id: 'outer',
        type: 'group',
        position: { x: 0, y: 0 },
        size: { width: 800, height: 500 },
        data: { children: ['inner'] },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'inner',
        type: 'group',
        position: { x: 40, y: 40 },
        size: { width: 600, height: 360 },
        data: { children: ['leaf'], parentGroup: 'outer' },
      }),
    );
    canvasState.addNode(
      makeNode({
        id: 'leaf',
        type: 'markdown',
        position: { x: 80, y: 100 },
        size: { width: 360, height: 200 },
        data: { parentGroup: 'inner' },
      }),
    );

    const validation = validateCanvasLayout(canvasState.getLayout());

    expect(validation.groupFrameOverlaps).toEqual([]);
    expect(validation.collisions).toEqual([]);
    expect(validation.ok).toBe(true);
  });
});

describe('image node validation', () => {
  let workspaceRoot = '';

  beforeEach(() => {
    workspaceRoot = createTestWorkspace('pmx-canvas-image-');
    resetCanvasForTests(workspaceRoot);
  });

  afterEach(() => {
    removeTestWorkspace(workspaceRoot);
  });

  test('accepts common local image files with matching image bytes', () => {
    for (const [ext, fixture] of Object.entries(imageFixtures)) {
      const imagePath = join(workspaceRoot, `screenshot.${ext}`);
      writeFileSync(imagePath, fixture);
      const created = addCanvasNode({ type: 'image', content: imagePath });
      expect(created.node.type).toBe('image');
    }
  });

  test('resolves relative images against the workspace instead of the launch cwd', () => {
    expect(workspaceRoot).not.toBe(process.cwd());
    const imagePath = join(workspaceRoot, 'workspace-image.png');
    writeFileSync(imagePath, imageFixtures.png);
    for (const content of ['workspace-image.png', './workspace-image.png', imagePath]) {
      const { node } = addCanvasNode({ type: 'image', content, title: 'Workspace picture' });
      expect(node.data.src).toBe(imagePath);
      expect(node.data.path).toBe(imagePath);
      expect(node.data.title).toBe('Workspace picture');
      expect(node.data.mimeType).toBe('image/png');
    }
  });

  test('accepts http(s) URLs and data: URIs with image/* media type', () => {
    expect(() => addCanvasNode({ type: 'image', content: 'https://example.com/cat.png' })).not.toThrow();
    expect(() => addCanvasNode({ type: 'image', content: 'data:image/png;base64,iVBORw0KGgo=' })).not.toThrow();
    expect(() => addCanvasNode({ type: 'image', content: 'data:image/svg+xml;utf8,<svg/>' })).not.toThrow();
  });

  test('rejects non-image file paths with a helpful message', () => {
    const filePath = join(workspaceRoot, 'Development_Platform_Roadmap.pptx');
    writeFileSync(filePath, 'not image bytes', 'utf-8');
    expect(() => addCanvasNode({ type: 'image', content: filePath })).toThrow(
      /Invalid image node.*unsupported extension.*\.pptx/,
    );
  });

  test('rejects fake image files with image extensions', () => {
    const filePath = join(workspaceRoot, 'fake.png');
    writeFileSync(filePath, 'not image bytes', 'utf-8');
    expect(() => addCanvasNode({ type: 'image', content: filePath })).toThrow(
      /Invalid image node.*not a recognized image file/,
    );
  });

  test('rejects non-image data URIs', () => {
    expect(() => addCanvasNode({ type: 'image', content: 'data:application/pdf;base64,JVBERi0x' })).toThrow(
      /Invalid image node.*image\/\*/,
    );
  });
});
