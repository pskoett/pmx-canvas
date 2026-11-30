let canvasLayoutUpdateEmitter: (() => void) | null = null;

export function setCanvasLayoutUpdateEmitter(emitter: (() => void) | null): void {
  canvasLayoutUpdateEmitter = emitter;
}

export function emitCanvasLayoutUpdate(): void {
  canvasLayoutUpdateEmitter?.();
}
