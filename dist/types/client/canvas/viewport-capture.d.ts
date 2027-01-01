export declare const isolatedViewers: WeakSet<HTMLIFrameElement>;
export declare function prepareViewportCapture(area: HTMLElement, board: string, expected: string, nodeId: string): Promise<{
    rect: number[];
    finish(): boolean;
    restore: () => void;
    current: () => boolean;
} | undefined>;
