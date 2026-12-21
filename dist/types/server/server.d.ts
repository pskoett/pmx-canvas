import { type WorkbenchRuntime } from './workbench-events.js';
export declare function openPrimaryWorkbenchPath(pathLike: string, workspaceRoot?: string): string | null;
export declare function initializeLocalWorkbench(): void;
export declare const onWorkbenchEvent: WorkbenchRuntime['onWorkbenchEvent'];
export declare const setPrimaryWorkbenchAutoOpenEnabled: WorkbenchRuntime['setPrimaryWorkbenchAutoOpenEnabled'];
export declare const isPrimaryWorkbenchAutoOpenEnabled: WorkbenchRuntime['isPrimaryWorkbenchAutoOpenEnabled'];
export declare const hasWorkbenchSubscribers: WorkbenchRuntime['hasWorkbenchSubscribers'];
export declare const syncCanvasBrowserOpenedFromSubscribers: WorkbenchRuntime['syncCanvasBrowserOpenedFromSubscribers'];
export declare const setPrimaryWorkbenchCanvasPromptHandler: WorkbenchRuntime['setPrimaryWorkbenchCanvasPromptHandler'];
export declare const consumePrimaryWorkbenchIntents: WorkbenchRuntime['consumePrimaryWorkbenchIntents'];
export declare const emitPrimaryWorkbenchEvent: WorkbenchRuntime['emitPrimaryWorkbenchEvent'];
export interface CanvasServerOptions {
    port?: number;
    workspaceRoot?: string;
    autoOpenBrowser?: boolean;
    allowPortFallback?: boolean;
    allowExternalMcp?: boolean;
}
export declare function startCanvasServer(options?: CanvasServerOptions): string | null;
/** Only the hosted entrypoint binds publicly. Its gate runs before every route, including assets and SSE. */
export declare function startBoxCanvasServer(workspaceRoot: string, port: number, gate: BoxGate, host?: string): string | null;
export interface BoxSocket {
    message(socket: Bun.ServerWebSocket<BoxSocket>, text: string): void;
    close(): void;
}
type BoxGate = (request: Request, serve: () => Promise<Response>, upgrade: (data: BoxSocket) => boolean) => Promise<Response | undefined>;
export declare function stopCanvasServer(): void;
export declare function getCanvasServerPort(): number | null;
export { buildMacBrowserOpenScript, openUrlInExternalBrowser, isCanvasBrowserOpened, isCanvasBrowserOpening, } from './browser-launcher.js';
export { isCanvasBundlePath } from './canvas-assets.js';
export { getCanvasAutomationWebViewStatus, stopCanvasAutomationWebView, startCanvasAutomationWebView, evaluateCanvasAutomationWebView, resizeCanvasAutomationWebView, screenshotCanvasAutomationWebView, wrapCanvasAutomationScript, type CanvasAutomationWebViewStatus, type CanvasAutomationWebViewOptions, } from './webview-automation.js';
export type { PrimaryWorkbenchEventPayload, PrimaryWorkbenchIntent, PrimaryWorkbenchCanvasPromptRequest, } from './workbench-events.js';
export { closeMcpAppHostSession, focusMcpAppHostSession, getMcpAppHostSnapshot, isTrustedMcpAppDomain, listMcpAppHostSessions, markMcpAppHostSessionOpenedExternally, preRegisterKnownMcpAppHostCapabilities, registerMcpAppHostCapability, routeMcpAppCandidateToHost, } from './mcp-app-host.js';
export type { McpAppCandidateInput, McpAppHostCapability, McpAppHostCapabilityState, McpAppHostRoutingResult, McpAppHostSession, McpAppHostSnapshot, } from './mcp-app-host.js';
