import { signal } from '@preact/signals';
import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { usePanZoom } from '../../src/client/canvas/use-pan-zoom.ts';
import type { ViewportState } from '../../src/client/types.ts';

afterEach(cleanup);

test('wheel commits survive consumer rerenders and use the latest callback', async () => {
  const viewport = signal<ViewportState>({ x: 13, y: 29, scale: 1 });
  const commits: Array<{ camera: ViewportState; renderedScale: number }> = [];
  function Canvas() {
    const renderedScale = viewport.value.scale;
    const ref = usePanZoom({
      viewport,
      onViewportChange: (next) => {
        viewport.value = next;
      },
      onViewportCommit: (camera) => {
        commits.push({ camera, renderedScale });
      },
    });
    return (
      <div ref={ref} data-testid="canvas">
        {renderedScale}
      </div>
    );
  }
  const page = render(<Canvas />);
  const wheel = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheel, { deltaX: 0, deltaY: 100, deltaMode: 0, clientX: 200, clientY: 150, ctrlKey: false });
  act(() => {
    fireEvent(page.getByTestId('canvas'), wheel);
  });
  await waitFor(() => expect(page.getByTestId('canvas').textContent).toBe('0.8'));
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(commits[0].renderedScale).toBe(0.8);
  expect(commits[0].camera.x).toBeCloseTo(50.4);
  expect(commits[0].camera.y).toBeCloseTo(53.2);
  expect(commits[0].camera.scale).toBe(0.8);
});

test('a pan that starts before a wheel save lands is not rolled back by that save', async () => {
  const viewport = signal<ViewportState>({ x: 0, y: 0, scale: 1 });
  function Canvas() {
    // Like CanvasViewport, a commit also moves the camera.
    const move = (next: ViewportState) => {
      viewport.value = next;
    };
    const ref = usePanZoom({ viewport, onViewportChange: move, onViewportCommit: move });
    return <div ref={ref} data-testid="canvas" />;
  }
  const page = render(<Canvas />);
  const canvas = page.getByTestId('canvas');
  canvas.setPointerCapture = () => {};
  const wheel = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheel, { deltaX: 0, deltaY: 100, deltaMode: 0, clientX: 0, clientY: 0, ctrlKey: false });
  act(() => {
    fireEvent(canvas, wheel);
  });
  expect(viewport.value).toEqual({ x: 0, y: 0, scale: 0.8 });
  const pointer = (type: string, x: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { button: 2, pointerId: 1, clientX: x, clientY: 0 });
    fireEvent(canvas, event);
  };
  act(() => {
    pointer('pointerdown', 0);
    pointer('pointermove', 60);
  });
  expect(viewport.value.x).toBe(60);
  // Outlive the wheel's save delay while the pan is still held.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(viewport.value.x).toBe(60);
  act(() => {
    pointer('pointerup', 60);
  });
  expect(viewport.value).toEqual({ x: 60, y: 0, scale: 0.8 });

  // A right-click that never drags still lets the wheel save land.
  const saves: ViewportState[] = [];
  function Menu() {
    const ref = usePanZoom({ viewport, onViewportChange: () => {}, onViewportCommit: (next) => saves.push(next) });
    return <div ref={ref} data-testid="menu" />;
  }
  cleanup();
  const menu = render(<Menu />).getByTestId('menu');
  menu.setPointerCapture = () => {};
  act(() => {
    fireEvent(menu, wheel);
    for (const type of ['pointerdown', 'pointerup']) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { button: 2, pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent(menu, event);
    }
  });
  await waitFor(() => expect(saves).toHaveLength(1));
});

test('a gesture surface that mounts after the first render still receives gestures', async () => {
  const viewport = signal<ViewportState>({ x: 0, y: 0, scale: 1 });
  const shown = signal(false);
  function Surface() {
    const ref = usePanZoom({
      viewport,
      onViewportChange: (next) => {
        viewport.value = next;
      },
      onViewportCommit: () => {},
    });
    // Presentation mounts its navigation surface only once a tour is active.
    return shown.value ? <div ref={ref} data-testid="surface" /> : null;
  }
  const page = render(<Surface />);
  act(() => {
    shown.value = true;
  });
  const wheel = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheel, { deltaX: 0, deltaY: 100, deltaMode: 0, clientX: 200, clientY: 150, ctrlKey: false });
  act(() => {
    fireEvent(page.getByTestId('surface'), wheel);
  });
  await waitFor(() => expect(viewport.value.scale).toBe(0.8));
});
