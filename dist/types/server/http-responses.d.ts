export declare function logWorkbenchWarning(action: string, error: unknown, details?: Record<string, unknown>): void;
/** Null means a non-empty body failed to parse — handlers must 400, not silently no-op. */
export declare function readJson(req: Request): Promise<Record<string, unknown> | null>;
export declare function malformedJsonResponse(): Response;
export declare function responseJson(data: unknown, status?: number): Response;
export declare function responseText(text: string, status?: number): Response;
