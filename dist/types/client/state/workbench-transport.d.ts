import type { CanvasNodeState } from '../types';
/** The normal workbench uses HTTP; an MCP App installs its host transport before mounting. */
type WorkbenchFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export declare function installWorkbenchTransport(transport: WorkbenchFetch | undefined): void;
export declare function isHostedWorkbench(): boolean;
export declare function isBoxWorkbench(): boolean;
export declare function boxBoard(): string | null;
export declare let visitBoard: string | null;
export declare function bindPortalVisit(): void;
export declare function boxCardTab(): string | null;
export declare function canManageLibrary(): boolean;
export declare function canPinBoard(id: string): boolean;
export declare function isReadOnlyBoard(): boolean;
export declare function observeBoxLayout(board: string, revision: number, update: CanvasNodeState[] | CanvasNodeState): void;
export declare function savedBoxCards(): Map<string, CanvasNodeState> | undefined;
export declare function boxLayoutRevision(): number | undefined;
export declare const workbenchFetch: WorkbenchFetch;
type WorkbenchDownload = (file: {
    name: string;
    mimeType: string;
    text: string;
}) => Promise<{
    isError?: boolean;
}>;
export declare function installWorkbenchDownload(download: WorkbenchDownload | undefined): void;
/** Export files live on PMX, not on the embedded frame's sandbox origin. */
export declare function downloadWorkbenchExport(path: string): Promise<void>;
export {};
