import type { PrimaryWorkbenchCanvasPromptHandler, PrimaryWorkbenchIntent, PrimaryWorkbenchEventPayload } from './workbench-events.js';
export declare function wireSessionReceipts(emitPrimaryWorkbenchEvent: (event: string, payload: PrimaryWorkbenchEventPayload) => void): void;
export declare function createWorkbenchSync(primaryWorkbenchSessionId: string, broadcastWorkbenchEvent: (event: string, payload: PrimaryWorkbenchEventPayload) => void, enqueuePrimaryWorkbenchIntent: (type: PrimaryWorkbenchIntent['type'], payload: PrimaryWorkbenchEventPayload) => PrimaryWorkbenchIntent, disposed: () => boolean): {
    setPrimaryWorkbenchCanvasPromptHandler: (handler: PrimaryWorkbenchCanvasPromptHandler | null) => void;
    handleCanvasPrompt: (req: Request) => Promise<Response>;
    syncEventToCanvasState: (event: string, payload: PrimaryWorkbenchEventPayload) => void;
    serverResponseToThreadMap: Map<string, string>;
};
