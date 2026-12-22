/** Extract plain text only. Page previews prefer the first main or article over navigation. */
export declare function extractHtmlText(html: string, preferMain?: boolean): string;
export declare function summarizeHtmlText(html: string): string | null;
export declare function normalizeHtmlNodeSemanticData<T extends Record<string, unknown>>(data: T): T;
