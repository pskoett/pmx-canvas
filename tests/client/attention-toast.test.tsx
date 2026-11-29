import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { AttentionHistory } from '../../src/client/canvas/AttentionHistory.tsx';
import { AttentionToast } from '../../src/client/canvas/AttentionToast.tsx';
import {
  resetAttentionBridge,
  resetAttentionStream,
  showToast,
  syncAttentionFromSse,
} from '../../src/client/state/attention-bridge.ts';
import { attentionHistory, attentionToast } from '../../src/client/state/attention-store.ts';
import { activeBoardId } from '../../src/client/state/boards-store.ts';

beforeEach(resetAttentionBridge);

afterEach(() => {
  cleanup();
  resetAttentionBridge();
  jest.useRealTimers();
  activeBoardId.value = null;
});

test('refusal reason is visible text and remains available in change history', () => {
  showToast('remove', 'Change refused', 'Node is held by the human.');
  const view = render(
    <>
      <AttentionToast />
      <AttentionHistory />
    </>,
  );
  expect(view.getByText('Node is held by the human.')).toBeTruthy();
  const toast = view.getByRole('button', { name: /Change refused/ });
  expect(toast.hasAttribute('title')).toBe(false);
  fireEvent.click(toast);
  expect(view.queryByRole('button', { name: /Change refused/ })).toBeNull();
  expect(view.getByRole('complementary', { name: 'Recent semantic changes' }).textContent).toContain(
    'Node is held by the human.',
  );
  fireEvent.click(view.getByRole('button', { name: 'Collapse changes panel' }));
  expect(view.queryByRole('button', { name: /Change refused/ })).toBeNull();
  expect(attentionHistory.value[0]?.detail).toBe('Node is held by the human.');
});

// 0.14.0 aggregate failure: the SSE reconnect attempt that followed a refused save reset attention
// 21 ms after the refusal toast appeared, so "Reconnect before saving" vanished unread.
test('a connection reset keeps this client refusal but drops stream-derived attention', () => {
  jest.useFakeTimers();
  activeBoardId.value = 'A';
  const node = (id: string) => ({
    id,
    type: 'markdown',
    position: { x: id === 's' ? 0 : 500, y: 0 },
    size: { width: 200, height: 100 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: { title: id },
  });
  const send = (edges: Array<{ id: string; from: string; to: string; type: string }>) =>
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: { boardId: 'A', layout: { nodes: [node('s'), node('x')], edges } },
    });
  send([]);
  send([{ id: 'link', from: 's', to: 'x', type: 'references' }]);
  expect(attentionToast.value?.tone).toBe('relationship');
  resetAttentionStream();
  expect(attentionToast.value).toBeNull();
  expect(attentionHistory.value).toEqual([]);

  showToast('remove', 'Change refused', 'Workbench connection changed. Reconnect before saving.');
  resetAttentionStream();
  const view = render(<AttentionToast />);
  const history = render(<AttentionHistory />);
  expect(view.getByText('Workbench connection changed. Reconnect before saving.')).toBeTruthy();
  expect(attentionHistory.value.map((entry) => entry.title)).toEqual(['Change refused']);
  act(() => {
    jest.advanceTimersByTime(2800);
  });
  expect(view.queryByRole('button', { name: /Change refused/ })).toBeNull();
  fireEvent.click(history.getByRole('button', { name: /Recent updates.*1 new/ }));
  fireEvent.click(history.getByRole('button', { name: 'Collapse changes panel' }));
  act(() => {
    send([]);
    send([{ id: 'link', from: 's', to: 'x', type: 'references' }]);
  });
  expect(history.getByRole('button', { name: /Recent updates.*1 new/ })).toBeTruthy();
  act(resetAttentionStream);
  expect(history.getByRole('button', { name: 'Recent updates', exact: true })).toBeTruthy();
});

test('queued notices stay in history without covering the open panel', () => {
  jest.useFakeTimers();
  showToast('remove', 'First refusal', 'First reason');
  showToast('remove', 'Second refusal', 'Second reason');
  const view = render(
    <>
      <AttentionToast />
      <AttentionHistory />
    </>,
  );
  fireEvent.click(view.getByRole('button', { name: /First refusal/ }));
  act(() => {
    jest.advanceTimersByTime(2800);
  });
  expect(view.queryByRole('button', { name: /Second refusal/ })).toBeNull();
  expect(view.getByRole('complementary', { name: 'Recent semantic changes' }).textContent).toContain('Second reason');
});

test.each([undefined, 'A', 'B'])('relationship attention qualifies duplicate target ids (%s)', (toBoardId) => {
  activeBoardId.value = 'A';
  const nodes = ['s', 'x'].map((id) => ({
    id,
    type: 'markdown',
    position: { x: id === 's' ? 0 : 500, y: 0 },
    size: { width: 200, height: 100 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: { title: id },
  }));
  const edge = { id: 'link', from: 's', to: 'x', type: 'references', ...(toBoardId ? { toBoardId } : {}) };
  const send = (edges: (typeof edge)[]) =>
    syncAttentionFromSse({
      event: 'canvas-layout-update',
      data: { boardId: 'A', layout: { nodes, edges } },
    });
  send([]);
  send([edge]);
  const expected = toBoardId === 'B' ? ['s'] : ['s', 'x'];
  expect(attentionHistory.value.find((entry) => entry.tone === 'relationship')?.nodeIds).toEqual(expected);
  send([]);
  expect(attentionHistory.value.find((entry) => entry.tone === 'remove')?.nodeIds).toEqual(expected);
});
