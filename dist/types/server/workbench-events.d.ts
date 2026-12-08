export interface PrimaryWorkbenchEventPayload {
    [key: string]: unknown;
}
export interface PrimaryWorkbenchIntent {
    id: number;
    type: 'focus-primary' | 'refresh-artifact' | 'review-artifact' | 'focus-approval' | 'open-aux' | 'close-aux' | 'mcp-app-focus' | 'mcp-app-close' | 'trace-toggle' | 'trace-clear' | 'canvas-prompt';
    payload: PrimaryWorkbenchEventPayload;
    createdAt: string;
}
export interface PrimaryWorkbenchCanvasPromptRequest {
    nodeId: string;
    text: string;
    displayText: string;
    parentNodeId?: string;
    contextNodeIds: string[];
}
export type PrimaryWorkbenchCanvasPromptHandler = (request: PrimaryWorkbenchCanvasPromptRequest) => Promise<void>;
export declare function createWorkbenchRuntime(getWorkspaceRoot: () => string, getCanvasServerPort: () => number | null, independentViewers?: boolean): {
    onWorkbenchEvent: (listener: (event: string) => void) => () => void;
    setPrimaryWorkbenchAutoOpenEnabled: (enabled: boolean) => void;
    isPrimaryWorkbenchAutoOpenEnabled: () => boolean;
    hasWorkbenchSubscribers: () => boolean;
    syncCanvasBrowserOpenedFromSubscribers: () => void;
    setPrimaryWorkbenchCanvasPromptHandler: (handler: PrimaryWorkbenchCanvasPromptHandler | null) => void;
    consumePrimaryWorkbenchIntents: (limit?: number) => PrimaryWorkbenchIntent[];
    emitPrimaryWorkbenchEvent: (event: string, payload?: PrimaryWorkbenchEventPayload) => void;
    handleCanvasPrompt: (req: Request) => Promise<Response>;
    handleWorkbenchState: () => Response;
    handleWorkbenchOpen: (req: Request) => Promise<Response>;
    handleWorkbenchIntent: (req: Request) => Promise<Response>;
    handleWorkbenchEvents: (req: Request) => Response;
    handleWorkbenchPoll: (req: Request, url: URL, visiting?: boolean) => Promise<Response>;
    setPrimaryWorkbenchPath: (safePath: string, source: string) => void;
    moveRuntimeBlockers: () => Map<string, string>;
    dispose: () => void;
};
export type WorkbenchRuntime = ReturnType<typeof createWorkbenchRuntime>;
