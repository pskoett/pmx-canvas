export declare function isMarkdownFile(pathLike: string): boolean;
export declare function resolveWorkspaceMarkdownPath(activeWorkspaceRoot: string, pathLike: string): string | null;
export declare function resolveWorkspaceArtifactPath(activeWorkspaceRoot: string, pathLike: string): string | null;
export declare function readBoundedBody(req: Request, limit: number): Promise<Uint8Array | null>;
export declare function attachmentDisposition(name: string): string;
export declare function canvasSpaHtml(url: URL, personalBox?: boolean): string;
export declare function canvasBundleStamp(): string;
export declare function mermaidEntryJsInline(): string | null;
export declare function surfaceThemeCssInline(): string | null;
/**
 * Containment check for bundle-asset serving. Separator-agnostic: on Windows,
 * `resolve()` returns backslash paths, so comparing against a `${dir}/` template
 * rejected every asset — /canvas/index.js 404'd and the SPA never booted (the
 * 0.3.1 Windows report). Normalizing both sides keeps the check exact on POSIX
 * and correct on win32, and testable with win32-shaped fixtures on any host.
 */
export declare function isCanvasBundlePath(distPath: string, bundleDir: string): boolean;
export declare function serveCanvasStatic(pathname: string): Response | null;
export declare function serveCanvasFavicon(): Response;
export declare function handleCreateFrameDocument(req: Request): Promise<Response>;
export declare function handleFrameDocument(pathname: string): Response;
export declare function handleIframeProbe(): Response;
export declare function serverPackageVersion(): string;
export declare function handleArtifactView(activeWorkspaceRoot: string, url: URL): Response;
export declare function handleRead(activeWorkspaceRoot: string, pathLike: string): Response;
export declare function handleSave(activeWorkspaceRoot: string, req: Request): Promise<Response>;
export declare function handleRender(req: Request): Promise<Response>;
export declare function clearFrameDocuments(): void;
