import type { CanvasLayout } from './canvas-types.js';
export declare const boardImageDescription = "See a fresh offline render of the board, or pass nodeId for one card. Shows saved layout and initial interactive content, not a live viewport, remote pages, or private UI.";
type ImageLayout = Pick<CanvasLayout, 'nodes' | 'edges' | 'annotations' | 'theme'>;
/** Callers authorize the projection before rendering and recheck their grant before delivery. */
export declare function renderBoardImage(boardId: string, layout: ImageLayout, nodeId?: string): Promise<{
    data: string;
    mimeType: "image/jpeg";
    text: string;
}>;
export declare function boardImageReply({ text, ...image }: Awaited<ReturnType<typeof renderBoardImage>>): {
    content: ({
        type: "text";
        text: string;
    } | {
        data: string;
        mimeType: "image/jpeg";
        type: "image";
        text?: undefined;
    })[];
};
export {};
