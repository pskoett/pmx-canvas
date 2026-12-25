import { afterEach, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@testing-library/preact';
import { useRef } from 'preact/hooks';
import { useIframeContentHeight } from '../../src/client/nodes/use-iframe-content-height';
import { nodes } from '../../src/client/state/canvas-store';
import { grabbingNodeId, humans, resetHumanPresence } from '../../src/client/state/human-store';
import type { CanvasNodeState } from '../../src/client/types';

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  resetHumanPresence();
  nodes.value = new Map();
  globalThis.fetch = originalFetch;
});

function Harness({ node, documentVersion = 0 }: { node: CanvasNodeState; documentVersion?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useIframeContentHeight(node, ref, 'test-token');
  return (
    <div class="canvas-node">
      <iframe key={documentVersion} ref={ref} title="measured" />
    </div>
  );
}

/** Lay out the frame like a browser: its viewport follows its style, and the reporter answers a resize. */
function layOut(frame: HTMLIFrameElement, contentHeight: (viewport: number) => number) {
  const viewport = () => (frame.style.height.endsWith('px') ? Number.parseFloat(frame.style.height) : 241);
  Object.defineProperty(frame, 'clientHeight', { get: viewport });
  const report = (measured = viewport()) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: frame.contentWindow,
        data: {
          source: 'pmx-canvas-frame',
          type: 'content-height',
          token: 'test-token',
          height: contentHeight(measured),
          viewport: measured,
        },
      }),
    );
  new MutationObserver(() => report()).observe(frame, { attributes: true, attributeFilter: ['style'] });
  return report;
}

test('a page sized to its viewport keeps the authored card height, and later content still fits', async () => {
  globalThis.fetch = (async (_url, _init) => new Response('{}', { status: 200 })) as typeof fetch;
  const node: CanvasNodeState = {
    id: 'viewport-page',
    type: 'html',
    position: { x: 100, y: 100 },
    size: { width: 420, height: 280 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: {},
  };
  nodes.value = new Map([[node.id, node]]);
  const { container } = render(<Harness node={node} />);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const frame = container.querySelector('iframe')!;
  Object.defineProperty(container.querySelector('.canvas-node')!, 'offsetHeight', { value: 280 });
  let content = (viewport: number) => viewport + 32;
  const report = layOut(frame, (viewport) => content(viewport));
  report();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(nodes.value.get(node.id)).toEqual(node);
  expect(frame.style.height).toBe('100%');

  // An answer measured before the trial, or while hidden, does not decide it.
  content = (viewport) => viewport + 40;
  report();
  await waitFor(() => expect(frame.style.height).toBe('281px'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  report(241);
  report(0);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(nodes.value.get(node.id)).toEqual(node);
  expect(frame.style.height).toBe('100%');

  content = (viewport) => Math.max(viewport, 500);
  report();
  await waitFor(() => expect(nodes.value.get(node.id)?.size.height).toBe(539));
  expect(frame.style.height).toBe('100%');
});

for (const remote of [false, true]) {
  test(`defers fitting during a ${remote ? 'remote' : 'local'} grab and records only relocation`, async () => {
    const writes: Array<{
      updates: Array<{ id: string; position?: { x: number; y: number } }>;
      recordHistory?: boolean;
    }> = [];
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith('/api/canvas/update')) {
        const body = JSON.parse(String(init?.body));
        if (body.updates?.some((update: { id: string }) => update.id === 'growing')) writes.push(body);
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const node: CanvasNodeState = {
      id: 'growing',
      type: 'json-render',
      position: { x: 100, y: 100 },
      size: { width: 420, height: 280 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: {},
    };
    const neighbor = { ...node, id: 'neighbor', position: { x: 100, y: 420 } };
    nodes.value = new Map([
      [node.id, node],
      [neighbor.id, neighbor],
    ]);
    const { container, rerender } = render(<Harness node={node} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (remote)
      humans.value = [
        {
          clientId: 'other-tab',
          name: 'Other',
          cursor: null,
          grabbingNodeId: node.id,
          lastSeenAt: new Date().toISOString(),
        },
      ];
    else grabbingNodeId.value = node.id;
    let frame = container.querySelector('iframe')!;
    Object.defineProperty(container.querySelector('.canvas-node')!, 'offsetHeight', { value: 280 });
    let contentHeight = 0;
    let send = layOut(frame, () => contentHeight);
    const report = (height: number) => {
      contentHeight = height;
      send();
    };
    report(500);
    report(600);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(nodes.value.get(node.id)).toEqual(node);
    expect(writes).toHaveLength(0);
    if (remote) humans.value = [];
    else grabbingNodeId.value = null;
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(nodes.value.get(node.id)?.size.height).toBe(639);
    expect(nodes.value.get(node.id)?.position).toEqual({ x: 100, y: 724 });
    expect(writes[0]?.updates).toHaveLength(1);
    expect(writes[0]?.updates[0]?.id).toBe(node.id);
    expect(writes[0]?.recordHistory).not.toBe(false);
    expect(nodes.value.get(neighbor.id)).toEqual(neighbor);
    report(700);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.recordHistory).toBe(false);
    expect(writes[1]?.updates[0]?.position).toBeUndefined();

    // Undo restores geometry without resetting the viewer's interactive content.
    // Its resize report must not immediately replay the growth we just undid.
    nodes.value = new Map([
      [node.id, node],
      [neighbor.id, neighbor],
    ]);
    report(700);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(nodes.value.get(node.id)).toEqual(node);
    expect(writes).toHaveLength(2);
    // A subsequent content change still fits normally.
    report(800);
    await waitFor(() => expect(writes).toHaveLength(3));
    expect(nodes.value.get(node.id)?.size.height).toBe(839);

    // Authored replacement content owns a fresh fit even at the same height.
    nodes.value = new Map([
      [node.id, node],
      [neighbor.id, neighbor],
    ]);
    // A report already queued by the old document cannot size its replacement.
    report(800);
    rerender(<Harness node={node} documentVersion={1} />);
    frame = container.querySelector('iframe')!;
    send = layOut(frame, () => contentHeight);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(nodes.value.get(node.id)).toEqual(node);
    expect(writes).toHaveLength(3);
    report(800);
    await waitFor(() => expect(nodes.value.get(node.id)?.size.height).toBe(839));
    expect(writes).toHaveLength(4);
  });
}
