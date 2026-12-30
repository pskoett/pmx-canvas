import { afterEach, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@testing-library/preact';
import { HtmlNode } from '../../src/client/nodes/HtmlNode.tsx';
import { activeBoardId } from '../../src/client/state/boards-store.ts';
import { nodes, persistLayout, toggleCollapsed } from '../../src/client/state/canvas-store.ts';
import { AppControls } from '../../src/client/nodes/CardApp.tsx';
import { ShortcutOverlay } from '../../src/client/canvas/ShortcutOverlay.tsx';
import { ToolRail } from '../../src/client/canvas/ToolRail.tsx';
import { ImageNode } from '../../src/client/nodes/ImageNode.tsx';
import { installWorkbenchTransport } from '../../src/client/state/workbench-transport.ts';
import { undoFromKeyboard } from '../../src/client/state/session-store.ts';
import { attentionHistory } from '../../src/client/state/attention-store.ts';

afterEach(() => {
  cleanup();
  installWorkbenchTransport(undefined);
});

test('Roam resize and group drag exclude unrelated geometry', async () => {
  const previous = nodes.value;
  document.documentElement.dataset.singleBoard = '';
  const writes: { id: string; size?: { width: number; height: number }; collapsed?: boolean }[][] = [];
  installWorkbenchTransport(async (_, init) => {
    writes.push(JSON.parse(String(init?.body)).updates);
    return Response.json({ ok: true });
  });
  try {
    const size = { width: 502, height: 235 };
    nodes.value = new Map(
      ['a', 'b', 'frame'].map((id) => [
        id,
        {
          id,
          type: id === 'frame' ? 'group' : 'markdown',
          position: { x: 100, y: 55 },
          size,
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: id === 'frame' ? { children: ['a'] } : id === 'a' ? { parentGroup: 'frame' } : {},
        },
      ]),
    );
    persistLayout({ resizedNodeId: 'a' });
    persistLayout({ raisedNodeId: 'frame' });
    persistLayout();
    toggleCollapsed('frame');
    nodes.value = new Map([...nodes.value].filter(([id]) => id !== 'b'));
    persistLayout({ raisedNodeId: 'b' });
    await Promise.resolve();
    expect(writes[0]).toEqual([{ id: 'a', size }]);
    expect(writes[1].map((n) => n.id).sort()).toEqual(['a', 'frame']);
    expect(writes.slice(2)).toEqual([[{ id: 'frame', collapsed: true }]]);
  } finally {
    nodes.value = previous;
    delete document.documentElement.dataset.singleBoard;
  }
});

test('a write conflict survives saving a different field', async () => {
  const fields = ['Trials', 'Price'].map((key) => ({
    key,
    prompt: key,
    scope: 'shared' as const,
    options: [`${key} up`, `${key} down`],
  }));
  const state = {
    ok: true,
    writable: true,
    versions: [1],
    results: [],
    fields: fields.map(() => ({ revision: 1, value: 1, history: [] })),
  };
  let reject = true;
  installWorkbenchTransport(async (_, init) => {
    const { change } = JSON.parse(String(init?.body)).command;
    if (change && reject) {
      reject = false;
      return Response.json({ ok: false });
    }
    if (change) state.fields[change.field === 'Trials' ? 0 : 1].value = change.value;
    return Response.json(state);
  });
  const view = render(
    <AppControls
      spec={{ version: 1, key: 'scenario', scope: 'compose', fields, outputs: [], columns: 1, prompt: 'Scenario' }}
      board="board"
      revision={1}
      card="card"
    />,
  );
  fireEvent.click(await view.findByText('Trials up'));
  await view.findByText(/Not saved/);
  fireEvent.click(await view.findByText('Price up'));
  await view.findByText('✓ Price up');
  expect(view.getByRole('alert').textContent).toContain('Trials');
  fireEvent.click(view.getByText('Trials up'));
  await view.findByText('✓ Trials up');
  expect(view.queryByRole('alert')).toBeNull();
});

test('ordinary MCP shows an unsupported interactive card without polling for answers', () => {
  const transport = mock(async () => new Response('{}'));
  installWorkbenchTransport(transport);
  const previous = activeBoardId.value;
  activeBoardId.value = 'board';
  try {
    const view = render(
      <HtmlNode
        node={{
          id: 'ballot',
          type: 'html',
          position: { x: 0, y: 0 },
          size: { width: 300, height: 200 },
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: {
            html: '<script type="application/pmx+json">{"key":"poll","version":1,"scope":"sealed","prompt":"Ready?","options":["Yes","No"]}</script>',
          },
        }}
      />,
    );
    expect(view.getByText(/unavailable in this MCP App/)).toBeTruthy();
    expect(transport).not.toHaveBeenCalled();
  } finally {
    activeBoardId.value = previous;
  }
});

test('a write conflict survives the next successful watch and clears on a successful retry', async () => {
  const previous = activeBoardId.value;
  activeBoardId.value = 'board';
  document.documentElement.dataset.singleBoard = '';
  let answer: number | null = null;
  installWorkbenchTransport(async (_, init) => {
    const { change } = JSON.parse(String(init?.body)).command;
    if (change && answer === null) {
      answer = 1;
      return Response.json({ ok: false });
    }
    if (change) answer = change.value;
    return Response.json({
      ok: true,
      writable: true,
      revision: 1,
      value: answer,
      history: [],
      versions: [1],
      online: 2,
    });
  });
  try {
    const view = render(
      <HtmlNode
        node={{
          id: 'choice',
          type: 'html',
          position: { x: 0, y: 0 },
          size: { width: 300, height: 200 },
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: {
            html: '<script type="application/pmx+json">{"key":"choice","version":1,"scope":"shared","prompt":"Ready?","options":["Yes","No"]}</script>',
          },
        }}
      />,
    );
    fireEvent.click(await view.findByText('Yes'));
    await view.findByText('✓ No');
    expect(view.getByText(/Not saved/)).toBeTruthy();
    fireEvent.click(view.getByText('Yes'));
    await view.findByText('✓ Yes');
    expect(view.queryByText(/Not saved/)).toBeNull();
  } finally {
    delete document.documentElement.dataset.singleBoard;
    activeBoardId.value = previous;
  }
});

test('a hosted image whose asset read fails shows its error instead of loading forever', async () => {
  installWorkbenchTransport(mock(async () => new Response('', { status: 500 })));
  const view = render(
    <ImageNode
      node={{
        id: 'hosted-image',
        type: 'image',
        position: { x: 0, y: 0 },
        size: { width: 300, height: 200 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: { src: 'diagram.png' },
      }}
    />,
  );
  expect(await view.findByText('Failed to load image')).toBeTruthy();
  expect(view.queryByText('Loading…')).toBeNull();
});

test('hosted controls explain unavailable history and omit local trace capture', async () => {
  const transport = mock(async () => new Response('{}'));
  installWorkbenchTransport(transport);
  const rail = render(
    <ToolRail
      minimapVisible={true}
      onToggleMinimap={() => {}}
      snapshotOpen={false}
      onToggleSnapshot={() => {}}
      snapshotBtnRef={{ current: null }}
      onOpenPalette={() => {}}
      onOpenShortcuts={() => {}}
      annotationTool={null}
      onSetAnnotationTool={() => {}}
    />,
  );
  expect(rail.queryByRole('button', { name: 'Enable trace' }) === null).toBe(true);
  expect(rail.queryByRole('button', { name: 'Clear trace' }) === null).toBe(true);
  const shortcuts = render(<ShortcutOverlay onClose={() => {}} />);
  expect(shortcuts.getByText('Undo / redo — available in the local workbench only')).toBeTruthy();
  expect(await undoFromKeyboard()).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  expect(attentionHistory.value.some((entry) => entry.title === 'Undo / redo unavailable')).toBe(true);
});
