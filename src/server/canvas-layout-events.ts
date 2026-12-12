import { canvasState } from './canvas-state.js';

export function beginLayoutUpdate(emit: (event: string, payload: Record<string, unknown>) => void, id?: string) {
  const edited = id ? canvasState.captureNodeEdit(id) : undefined;
  return () => {
    const node = edited?.();
    if (node) emit('canvas-node-update', { node });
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
