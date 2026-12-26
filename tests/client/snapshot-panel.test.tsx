import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { SnapshotPanel } from '../../src/client/canvas/SnapshotPanel.tsx';

const originalFetch = globalThis.fetch;
const snapshot = {
  id: 'before-session',
  name: 'Before session · Agent · 12:00',
  createdAt: '2026-11-01T12:00:00Z',
  nodeCount: 2,
  edgeCount: 1,
};

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

test('failed snapshot diff stays unavailable and retries to real counts', async () => {
  let fail = true;
  globalThis.fetch = (async (input, init) => {
    expect(new Headers(init?.headers).get('x-pmx-workbench')).toBe('1');
    if (String(input).endsWith('/diff')) {
      return fail
        ? Response.json({ error: 'Unavailable' }, { status: 503 })
        : Response.json({
            diff: { addedNodes: ['a', 'b'], removedEdges: ['e'], modifiedNodes: ['m'], modifiedEdges: ['link'] },
          });
    }
    return Response.json([snapshot]);
  }) as typeof fetch;
  const panel = render(<SnapshotPanel open onClose={() => {}} anchorRef={{ current: null }} />);
  fireEvent.click(await panel.findByRole('button', { name: 'View diff' }));
  await waitFor(() => expect(panel.getByRole('alert').textContent).toContain('Could not compare'));
  expect(panel.queryByText(/0 added/)).toBeNull();
  fail = false;
  fireEvent.click(panel.getByRole('button', { name: /Retry diff/ }));
  await waitFor(() => expect(panel.getByText(/2 added · 1 removed · 2 modified/)).toBeTruthy());
  expect(panel.queryByRole('alert')).toBeNull();
});

test('failed snapshot save retains its name and can be retried', async () => {
  let fail = true;
  globalThis.fetch = (async (_input, init) => {
    if (init?.method !== 'POST') return Response.json([]);
    expect(new Headers(init.headers).get('x-pmx-workbench')).toBe('1');
    return Response.json(fail ? { ok: false } : { ok: true, snapshot: { ...snapshot, name: 'Before changes' } });
  }) as typeof fetch;
  const panel = render(<SnapshotPanel open onClose={() => {}} anchorRef={{ current: null }} />);
  fireEvent.input(panel.getByRole('textbox', { name: 'Snapshot name' }), { target: { value: 'Before changes' } });
  fireEvent.click(panel.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() => expect(panel.getByRole('alert').textContent).toContain('Could not save'));
  expect((panel.getByRole('textbox') as HTMLInputElement).value).toBe('Before changes');
  fail = false;
  fireEvent.click(panel.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() => expect(panel.getByText('Before changes')).toBeTruthy());
  expect((panel.getByRole('textbox') as HTMLInputElement).value).toBe('');
  expect(panel.queryByRole('alert')).toBeNull();
});

for (const action of ['restore', 'delete'] as const) {
  test(`failed snapshot ${action} keeps the panel and row, then retries with confirmation`, async () => {
    let fail = true;
    let closed = false;
    globalThis.fetch = (async (_input, init) => {
      if (!init?.method || init.method === 'GET') return Response.json([snapshot]);
      expect(new Headers(init.headers).get('x-pmx-workbench')).toBe('1');
      return Response.json({ ok: !fail });
    }) as typeof fetch;
    const panel = render(
      <SnapshotPanel
        open
        onClose={() => {
          closed = true;
        }}
        anchorRef={{ current: null }}
      />,
    );
    const buttonName = action === 'restore' ? 'Restore pre-state' : 'Delete snapshot';
    fireEvent.click(await panel.findByRole('button', { name: buttonName }));
    fireEvent.click(panel.getByRole('button', { name: action === 'restore' ? 'Confirm' : 'Delete', exact: true }));
    await waitFor(() => expect(panel.getByRole('alert').textContent).toContain(action));
    expect(closed).toBe(false);
    expect(panel.getByText('Agent session — Agent')).toBeTruthy();
    fail = false;
    fireEvent.click(panel.getByRole('button', { name: buttonName }));
    fireEvent.click(panel.getByRole('button', { name: action === 'restore' ? 'Confirm' : 'Delete', exact: true }));
    await waitFor(() => {
      if (action === 'restore') expect(closed).toBe(true);
      else expect(panel.queryByText('Agent session — Agent')).toBeNull();
    });
    expect(panel.queryByRole('alert')).toBeNull();
  });
}
