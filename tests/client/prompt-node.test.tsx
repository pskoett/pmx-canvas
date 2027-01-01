import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { PromptNode } from '../../src/client/nodes/PromptNode.tsx';
import { CommandBar } from '../../src/client/canvas/CommandBar.tsx';
import { AxStepControls } from '../../src/client/nodes/AxStepControls.tsx';
import { nodes, updateNodeData } from '../../src/client/state/canvas-store.ts';
import { activeBoardId } from '../../src/client/state/boards-store.ts';
import { bindPortalVisit } from '../../src/client/state/workbench-transport.ts';
import type { CanvasNodeState } from '../../src/client/types.ts';

const originalFetch = globalThis.fetch;
for (const surface of ['prompt', 'flow', 'command'])
  test(`linked ${surface} sends once and retries the same request`, async () => {
    const original = location.href;
    const { happyDOM } = window as typeof window & { happyDOM: { setURL(url: string): void } };
    const prior = activeBoardId.value;
    const ids: string[] = [];
    const messages: string[] = [];
    const receive = (e: Event) => {
      const request = JSON.parse((e as CustomEvent<string>).detail);
      ids.push(request.id);
      messages.push(request.message);
    };
    const ack = (error: string) =>
      window.dispatchEvent(new CustomEvent(`pmx-agent-reply-${ids.at(-1)}`, { detail: error }));
    try {
      // Opening via Home has no visit query; Return and the session chooser use a scoped visit.
      happyDOM.setURL(surface === 'prompt' ? 'http://localhost/' : 'http://localhost/?visit=orders');
      bindPortalVisit();
      activeBoardId.value = 'orders';
      document.documentElement.dataset.pmxChatBoard = 'orders';
      window.addEventListener('pmx-agent-request', receive);
      globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ ok: true })) as typeof fetch;
      const node: CanvasNodeState = {
        id: 'question',
        type: 'prompt',
        position: { x: 0, y: 0 },
        size: { width: 400, height: 200 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: {
          status: 'draft',
          content: 'Inspect approved files',
          axStep: { flowId: 'f', index: 1, total: 1, workItemId: 'one' },
          axFlow: {
            flowId: 'f',
            title: 'Check',
            steps: [{ index: 1, nodeId: 'question', workItemId: 'one', title: 'Check' }],
            loop: { running: false, run: 0, maxRuns: 3 },
          },
        },
      };
      const mount = () =>
        render(
          surface === 'prompt' ? (
            <PromptNode node={node} />
          ) : surface === 'flow' ? (
            <AxStepControls node={node} />
          ) : (
            <CommandBar />
          ),
        );
      let view = mount();
      let input = view.getByRole('textbox');
      fireEvent.input(input, { target: { value: 'Inspect only page 2' } });
      const remount = () => {
        view.unmount();
        view = mount();
        input = view.getByRole('textbox');
      };
      const submit = () => fireEvent.keyDown(input, { key: 'Enter', metaKey: surface === 'prompt' });
      submit();
      await waitFor(() => expect(ids).toHaveLength(1));
      if (surface === 'prompt') {
        remount();
        expect((input as HTMLTextAreaElement).value).toBe('Inspect only page 2');
      }
      submit();
      await act(async () => {});
      expect(ids).toHaveLength(1);
      await act(async () => {
        ack('Check Chat');
      });
      await waitFor(() =>
        expect((input as HTMLInputElement).disabled || (input as HTMLInputElement).readOnly).toBe(false),
      );
      if (surface === 'prompt') {
        activeBoardId.value = 'control';
        remount();
        expect((input as HTMLTextAreaElement).value).toBe('Inspect approved files');
        activeBoardId.value = 'orders';
        remount();
      }
      submit();
      await waitFor(() => expect(ids).toHaveLength(2));
      expect(messages).toEqual(['Inspect only page 2', 'Inspect only page 2']);
      expect(ids).toEqual([ids[0], ids[0]]);
      if (surface === 'prompt') remount();
      await act(async () => {
        ack('');
      });
      await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
      if (surface === 'prompt') {
        remount();
        expect((input as HTMLTextAreaElement).value).toBe('');
        fireEvent.input(input, { target: { value: 'Inspect only page 2' } });
        submit();
        await waitFor(() => expect(ids).toHaveLength(3));
        expect(ids[2]).not.toBe(ids[0]);
        await act(async () => {
          ack('');
        });
      }
      if (surface === 'flow') {
        const response = Promise.withResolvers<Response>();
        globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => response.promise) as typeof fetch;
        fireEvent.input(input, { target: { value: 'Stay on Orders' } });
        submit();
        happyDOM.setURL('http://localhost/?visit=control');
        bindPortalVisit();
        activeBoardId.value = 'control';
        response.resolve(Response.json({ ok: true }));
        await act(async () => {
          await response.promise;
        });
        expect(ids).toHaveLength(2);
      }
    } finally {
      window.removeEventListener('pmx-agent-request', receive);
      delete document.documentElement.dataset.pmxChatBoard;
      happyDOM.setURL(original);
      bindPortalVisit();
      activeBoardId.value = prior;
    }
  });
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  nodes.value = new Map();
});

test('a failed reply removes only its own turn, keeping turns that arrived while it was sending', async () => {
  const thread: CanvasNodeState = {
    id: 'thread',
    type: 'prompt',
    position: { x: 0, y: 0 },
    size: { width: 520, height: 400 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: {
      threadStatus: 'answered',
      turns: [
        { role: 'user', text: 'First question', status: 'pending' },
        { role: 'assistant', text: 'First answer', status: 'complete', responseId: 'r1' },
      ],
    },
  };
  nodes.value = new Map([[thread.id, thread]]);
  let fail: (response: Response) => void = () => {};
  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Promise<Response>((resolve) => (fail = resolve))) as typeof fetch;

  const view = render(<PromptNode node={nodes.value.get('thread') as CanvasNodeState} />);
  const reply = view.getByPlaceholderText('Reply…') as HTMLTextAreaElement;
  fireEvent.input(reply, { target: { value: 'Follow-up' } });
  fireEvent.keyDown(reply, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect((nodes.value.get('thread')?.data.turns as unknown[]).length).toBe(3));

  // The server echoes the reply (as new turn objects) and another agent's answer lands
  // while this reply is still in flight.
  const latest = nodes.value.get('thread')?.data.turns as Array<Record<string, unknown>>;
  act(() =>
    updateNodeData('thread', {
      turns: [
        ...latest.map((turn) => ({ ...turn })),
        { role: 'assistant', text: 'Late answer', status: 'complete', responseId: 'r2' },
      ],
    }),
  );
  await act(async () => fail(Response.json({ ok: false, error: 'Rejected.' }, { status: 409 })));

  await waitFor(() => expect(view.queryByText('Failed to send reply. Your draft has been restored.')).not.toBeNull());
  const turns = (nodes.value.get('thread')?.data.turns as Array<{ text: string }>).map((turn) => turn.text);
  expect(turns).toEqual(['First question', 'First answer', 'Late answer']);
});
