export interface CanvasAutomationWebViewOptions {
    backend?: 'webkit' | 'chrome';
    width?: number;
    height?: number;
    chromePath?: string;
    chromeArgv?: string[];
    dataStoreDir?: string;
}
export interface CanvasAutomationWebViewStatus {
    supported: boolean;
    active: boolean;
    headlessOnly: true;
    url: string | null;
    backend: 'webkit' | 'chrome' | null;
    width: number | null;
    height: number | null;
    dataStoreDir: string | null;
    startedAt: string | null;
    lastError: string | null;
}
export declare function wrapCanvasAutomationScript(script: string): string;
export declare function createWebViewAutomationManager(): {
    getCanvasAutomationWebViewStatus: () => CanvasAutomationWebViewStatus;
    stopCanvasAutomationWebView: () => Promise<boolean>;
    startCanvasAutomationWebView: (url: string, options?: CanvasAutomationWebViewOptions) => Promise<CanvasAutomationWebViewStatus>;
    evaluateCanvasAutomationWebView: (expression: string) => Promise<unknown>;
    resizeCanvasAutomationWebView: (width: number, height: number) => Promise<CanvasAutomationWebViewStatus>;
    screenshotCanvasAutomationWebView: (options?: Record<string, unknown>) => Promise<Uint8Array>;
};
export declare const getCanvasAutomationWebViewStatus: () => CanvasAutomationWebViewStatus, stopCanvasAutomationWebView: () => Promise<boolean>, startCanvasAutomationWebView: (url: string, options?: CanvasAutomationWebViewOptions) => Promise<CanvasAutomationWebViewStatus>, evaluateCanvasAutomationWebView: (expression: string) => Promise<unknown>, resizeCanvasAutomationWebView: (width: number, height: number) => Promise<CanvasAutomationWebViewStatus>, screenshotCanvasAutomationWebView: (options?: Record<string, unknown>) => Promise<Uint8Array>;
