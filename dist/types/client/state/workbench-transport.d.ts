import type { CanvasNodeState } from '../types';
/** The normal workbench uses HTTP; an MCP App installs its host transport before mounting. */
type WorkbenchFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export declare function installWorkbenchTransport(transport: WorkbenchFetch | undefined): void;
export declare function isHostedWorkbench(): boolean;
export declare function isBoxWorkbench(): boolean;
export declare function isLocalWorkbench(): boolean;
export declare function boxBoard(): string | null;
export declare let visitBoard: string | null;
export declare function bindPortalVisit(): void;
/** The main pointer is a finger: a phone or tablet, not a PC or Mac that also has a touch screen. */
export declare function isTouchDevice(): boolean;
/**
 * This tab keeps its camera to itself: a hosted board, a portal visit, or a phone
 * or tablet, whose panning must not move the board on someone's desktop.
 */
export declare function keepsOwnCamera(): boolean;
export declare function boxCardTab(): string | null;
export declare function canManageLibrary(): boolean;
export declare function canPinBoard(id: string): boolean;
export declare function isReadOnlyBoard(): boolean;
export declare function observeBoxLayout(board: string, revision: number, update: CanvasNodeState[] | CanvasNodeState): void;
export declare function savedBoxCards(): Map<string, CanvasNodeState> | undefined;
export declare function boxLayoutRevision(): number | undefined;
export declare const workbenchFetch: WorkbenchFetch;
/** `blob` is base64, as MCP resources carry binary content. */
type DownloadFile = {
    name: string;
    mimeType: string;
} & ({
    text: string;
} | {
    blob: string;
});
type WorkbenchDownload = (file: DownloadFile) => Promise<{
    isError?: boolean;
}>;
export declare function installWorkbenchDownload(download: WorkbenchDownload | undefined): void;
/** An MCP App's frame may not start downloads itself, so the host saves the file. */
export declare function downloadThroughHost(file: DownloadFile): Promise<void>;
/** Export files live on PMX, not on the embedded frame's sandbox origin. */
export declare function downloadWorkbenchExport(path: string): Promise<void>;
export {};
