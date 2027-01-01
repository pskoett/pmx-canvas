import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import * as diagrams from '../../src/client/mermaid-render';
import { MermaidNode } from '../../src/client/nodes/MermaidNode.tsx';
import { iframeMode } from '../../src/client/state/iframe-mode.ts';
import type { CanvasNodeState } from '../../src/client/types.ts';

function makeMermaidNode(data: Record<string, unknown>): CanvasNodeState {
  return {
    id: 'mermaid-test',
    type: 'mermaid',
    position: { x: 0, y: 0 },
    size: { width: 640, height: 460 },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data,
  };
}

beforeEach(() => {
  // Skip the boot-wide embed probe: render surface iframes in src mode.
  iframeMode.value = 'src';
});

afterEach(() => {
  cleanup();
  iframeMode.value = null;
});

describe('MermaidNode render', () => {
  test('blocks sharing retained diagram pixels through failure and retry', async () => {
    const replacement = Promise.withResolvers<string>();
    const paint = spyOn(diagrams, 'renderMermaid')
      .mockResolvedValueOnce('<div>Old</div>')
      .mockReturnValueOnce(replacement.promise)
      .mockResolvedValueOnce('<div>New</div>');
    try {
      const diagram = (content: string) => <MermaidNode node={makeMermaidNode({ content })} />;
      const view = render(diagram('graph TD; Old;'));
      await view.findByText('Old');
      view.rerender(diagram('graph TD; New;'));
      expect(view.getByText('Old').closest('[data-viewer-stale]')).toBeTruthy();
      replacement.reject(new Error('Render failed'));
      const retry = await view.findByText('Retry');
      expect(view.container.querySelector('[data-viewer-stale]')).toBeTruthy();
      fireEvent.click(retry);
      await waitFor(() => expect(view.getByText('New').closest('[data-viewer-stale]')).toBeNull());
    } finally {
      paint.mockRestore();
    }
  });

  test('renders diagrams inline without allocating an iframe', () => {
    const { container } = render(<MermaidNode node={makeMermaidNode({ content: 'graph TD; A-->B;' })} />);
    expect(container.querySelector('.mermaid-diagram')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
  });

  test('renders a muted placeholder when no source is set', () => {
    const { container, getByText } = render(<MermaidNode node={makeMermaidNode({})} />);
    expect(getByText('No diagram source set')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
  });

  test('switches the inline fit mode', () => {
    const node = makeMermaidNode({ content: 'graph TD; A-->B;' });
    const { container, rerender } = render(<MermaidNode node={node} />);
    expect(container.querySelector('.mermaid-viewer')?.getAttribute('data-fit')).toBe('contain');
    rerender(<MermaidNode node={{ ...node, data: { ...node.data, fit: 'none' } }} />);
    expect(container.querySelector('.mermaid-viewer')?.getAttribute('data-fit')).toBe('none');
  });
});
