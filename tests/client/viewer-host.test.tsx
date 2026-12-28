import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/preact';
import { ViewerHost } from '../../src/client/nodes/ViewerHost.tsx';
import type { CanvasNodeState } from '../../src/client/types.ts';

const original = globalThis.IntersectionObserver;
let report: (...visible: boolean[]) => void;

beforeEach(() => {
  globalThis.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback) {
      report = (...visible) =>
        callback(
          visible.map((isIntersecting) => ({ isIntersecting }) as IntersectionObserverEntry),
          this as unknown as IntersectionObserver,
        );
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  cleanup();
  globalThis.IntersectionObserver = original;
});

// The browser may deliver several visibility changes for one card in a single callback, oldest first.
for (const type of ['markdown', 'json-render'] as const)
  test(`a ${type} card draws when one batch reports it off screen and then on screen`, () => {
    const node = { id: 'card', type, data: {} } as CanvasNodeState;
    const view = render(<ViewerHost node={node}>Body text</ViewerHost>);
    act(() => report(false));
    expect(view.container.textContent).not.toContain('Body text');
    act(() => report(false, true));
    expect(view.container.textContent).toContain('Body text');
  });
