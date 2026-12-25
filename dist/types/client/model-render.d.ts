/** A failure whose message tells the viewer more than "the file may be damaged". */
export declare class ModelError extends Error {
}
export interface Model {
    draw(canvas: HTMLCanvasElement, yaw: number, pitch: number): void;
    dispose(): void;
}
/** Read a single-file GLB. Files it links to are never fetched. */
export declare function openModel(blob: Blob): Promise<Model>;
