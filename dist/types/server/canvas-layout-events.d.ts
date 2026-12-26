export declare function beginLayoutUpdate(emit: (event: string, payload: Record<string, unknown>) => void, id?: string, moving?: boolean): () => void;
export declare function setCanvasLayoutUpdateEmitter(emitter: (() => void) | null): void;
export declare function emitCanvasLayoutUpdate(): void;
