import { expect, test } from 'bun:test';
import { prepareViewportCapture } from '../../src/client/canvas/viewport-capture';
import { activeBoardId } from '../../src/client/state/boards-store';
import { nodes } from '../../src/client/state/canvas-store';
import type { CanvasNodeState } from '../../src/client/types';

test('viewport approval excludes local inputs and default AX viewers and expires on board switch', async () => {
  const board = activeBoardId.value;
  const cards = nodes.value;
  const area = document.body.appendChild(document.createElement('div'));
  area.getBoundingClientRect = () => new DOMRect(10, 20, 480, 320);
  const capture = () => prepareViewportCapture(area, 'lake', '[["card",1]]', '');
  const show = (type: CanvasNodeState['type']) => {
    nodes.value = new Map([
      [
        'card',
        {
          id: 'card',
          type,
          position: { x: 0, y: 0 },
          size: { width: 400, height: 300 },
          pinned: false,
          collapsed: false,
          zIndex: 1,
          contentRevision: 1,
          data: {},
        },
      ],
    ]);
  };
  try {
    activeBoardId.value = 'lake';
    show('markdown');
    const shot = await capture();
    expect(shot?.finish()).toBe(true);
    activeBoardId.value = 'harbor';
    expect(shot?.current()).toBe(false);
    activeBoardId.value = 'lake';
    area.append(document.createElement('input'));
    const input = await capture();
    input?.restore();
    area.replaceChildren();
    show('json-render');
    const viewer = await capture();
    viewer?.restore();
    expect([!!input, !!viewer]).toEqual([false, false]);
    show('markdown');
    const image = area.appendChild(document.createElement('img'));
    image.src = '/api/canvas/image/other-board';
    const external = await capture();
    external?.restore();
    image.src = 'data:image/png;base64,AA==';
    expect((await capture())?.finish()).toBe(true);
    image.srcset = '/artifacts/local.png 2x';
    const alternative = await capture();
    alternative?.restore();
    area.replaceChildren(document.createElement('iframe'));
    const opaque = await capture();
    opaque?.restore();
    expect([!!external, !!alternative, !!opaque]).toEqual([false, false, false]);
  } finally {
    area.remove();
    activeBoardId.value = board;
    nodes.value = cards;
  }
});
