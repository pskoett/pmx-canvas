import { canvasState } from './canvas-state.js';

export function beginLayoutUpdate(
  emit: (event: string, payload: Record<string, unknown>) => void,
  id?: string,
  moving = false,
) {
  const edited = id ? canvasState.captureNodeEdit(id) : undefined;
  const moved = moving ? canvasState.captureGeometryEdit() : undefined;
  return () => {
    const node = edited?.();
    const nodes = node ? undefined : moved?.();
    if (node) emit('canvas-node-update', { node });
    else if (nodes) emit('canvas-geometry-update', { nodes });
    else emit('canvas-layout-update', { layout: canvasState.getLayout() });
  };
}

let canvasLayoutUpdateEmitter: (() => void) | null = null;

export function setCanvasLayoutUpdateEmitter(emitter: (() => void) | null): void {
  canvasLayoutUpdateEmitter = emitter;
}

export function emitCanvasLayoutUpdate(): void {
  canvasLayoutUpdateEmitter?.();
}
