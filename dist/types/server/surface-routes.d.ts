export declare function handleNodeSurface(pathname: string, url: URL): Response;
export declare function handleCanvasImage(activeWorkspaceRoot: string, pathname: string): Promise<Response>;
export declare function handleBoardExportFile(url: URL): Response;
export declare function handleCanvasFileBytes(activeWorkspaceRoot: string, url: URL): Promise<Response>;
export declare function handleJsonRenderView(url: URL): Promise<Response>;
