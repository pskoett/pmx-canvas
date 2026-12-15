import { type CanvasSizeAdjustment } from './canvas-operations.js';
export interface WebArtifactCanvasOpenResult {
    nodeId: string;
    url: string;
    sizeAdjustment: CanvasSizeAdjustment;
}
export declare function resolveWorkspacePath(pathLike: string, cwd?: string): string;
export declare function openWebArtifactInCanvas(input: {
    title: string;
    filePath: string;
    fileSize?: number;
    projectPath?: string;
    content?: string;
    sourceFiles?: string[];
    sourceFileCount?: number;
    sourcePreview?: string;
    deps?: string[];
}): WebArtifactCanvasOpenResult;
