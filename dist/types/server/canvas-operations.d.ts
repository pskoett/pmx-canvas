export { emitCanvasLayoutUpdate, setCanvasLayoutUpdateEmitter } from './canvas-layout-events.js';
import { canvasState } from './canvas-state.js';
import { type CanvasEdge, type CanvasNodeState, type CanvasNodeUpdate, type CanvasSnapshot } from './canvas-types.js';
import { type GraphNodeInput, type JsonRenderNodeInput, type JsonRenderSpec } from '../json-render/server.js';
export type CanvasArrangeMode = 'grid' | 'column' | 'flow';
export type CanvasPinMode = 'set' | 'add' | 'remove';
export interface CanvasFitViewOptions {
    width?: number;
    height?: number;
    padding?: number;
    maxScale?: number;
    nodeIds?: string[];
}
export interface CanvasFitViewResult {
    ok: true;
    viewport: {
        x: number;
        y: number;
        scale: number;
    };
    nodeCount: number;
    bounds: {
        x: number;
        y: number;
        width: number;
        height: number;
    } | null;
}
export interface CanvasGraphNodeUpdateInput extends Partial<GraphNodeInput> {
    spec?: unknown;
    type?: string;
}
export interface CanvasStructuredNodeUpdateInput extends Omit<CanvasGraphNodeUpdateInput, 'data'> {
    content?: unknown;
    data?: unknown;
    arrangeLocked?: unknown;
    strictSize?: boolean;
    chartHeight?: unknown;
}
interface CanvasAddNodeInput {
    prepareOnlyNodes?: CanvasNodeState[];
    type: CanvasNodeState['type'];
    title?: string;
    content?: string;
    data?: Record<string, unknown>;
    toolName?: string;
    category?: string;
    status?: string;
    duration?: string;
    resultSummary?: string;
    error?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    defaultWidth?: number;
    defaultHeight?: number;
    fileMode?: 'path' | 'inline' | 'auto';
    strictSize?: boolean;
}
export declare const MARKDOWN_NODE_DEFAULT_SIZE: {
    width: number;
    height: number;
};
export declare const MCP_APP_NODE_DEFAULT_SIZE: {
    width: number;
    height: number;
};
export declare const IMAGE_NODE_DEFAULT_SIZE: {
    width: number;
    height: number;
};
export declare const LEDGER_NODE_DEFAULT_SIZE: {
    width: number;
    height: number;
};
export interface CanvasSizeAdjustment {
    requested: {
        width: number | null;
        height: number | null;
    };
    applied: {
        width: number;
        height: number;
    };
    reason: 'defaulted' | 'clamped-to-minimum' | 'defaulted-and-clamped-to-minimum' | 'fit-to-children';
}
export declare function describeCreateSize(requestedWidth: number | undefined, requestedHeight: number | undefined, resolvedWidth: number, resolvedHeight: number, applied: {
    width: number;
    height: number;
}): CanvasSizeAdjustment | undefined;
interface CanvasCreateGroupInput {
    localOnly?: boolean;
    destinationBoardId?: string;
    requestId?: string;
    expectedBoardId?: string | null;
    intentId?: string;
    title?: string;
    childIds?: string[];
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: string;
    childLayout?: CanvasArrangeMode;
}
interface CanvasNodeLookupInput {
    id?: string;
    search?: string;
    board?: string;
}
export declare function hasStructuredNodeUpdateFields(input: Record<string, unknown>): boolean;
export declare function buildStructuredNodeUpdate(node: CanvasNodeState, input: CanvasStructuredNodeUpdateInput): {
    data: Record<string, unknown>;
};
export declare function buildGraphNodeUpdate(node: CanvasNodeState, input: CanvasGraphNodeUpdateInput): {
    data: Record<string, unknown>;
    spec: JsonRenderSpec;
    graphConfig: Record<string, unknown>;
};
export declare function primeCanvasRuntimeBackends(options?: {
    forceRehydrateExtApps?: boolean;
}): {
    targetIds: string[];
};
export declare function syncCanvasRuntimeBackends(options?: {
    forceRehydrateExtApps?: boolean;
    alreadyPrimed?: boolean;
}): Promise<{
    rehydrated: number;
    failed: number;
}>;
/** The file card, original bytes and pending import belong to one board write. */
export declare function attachBoardFile(input: {
    boardId: string;
    name: string;
    mime: string;
    bytes: Uint8Array;
    x: number;
    y: number;
    atClick?: boolean;
    boardLimit?: {
        bytes: number;
        files: number;
    };
}, requestId?: string, checkPosition?: (p: {
    x: number;
    y: number;
}) => void): {
    ok: boolean;
    attachment: import("./document-import.js").Attachment;
    nodeId: string;
    import: import("./document-import.js").DocumentImport;
};
export declare function buildImageNodeData(input: CanvasAddNodeInput): Record<string, unknown>;
export declare function mergeTraceNodeDataFields(base: Record<string, unknown>, input: Record<string, unknown>): Record<string, unknown>;
export declare function hasTraceNodeDataFields(input: Record<string, unknown>): boolean;
export declare function scheduleCodeGraphRecompute(onComplete?: () => void): void;
/** Clear a pending recompute so the timer cannot outlive its server (start/stop cycles, tests). */
export declare function cancelCodeGraphRecompute(): void;
/**
 * Resolve an html-node `html` field that may be a path to a local .html/.htm file.
 *
 * If the string looks like a bare filesystem path to an existing HTML file
 * (no markup, no newlines, short, ends in .html/.htm, exists on disk), read the
 * file and return its contents. Otherwise return the string unchanged as raw HTML.
 * On read failure, fall back to the raw string and warn — never throw.
 *
 * This is a local dev tool, so reading a user-pointed-at local file is acceptable;
 * the markup/newline guards prevent misclassifying genuine HTML as a path.
 */
export declare function resolveHtmlContent(html: string): string;
export declare function addCanvasNode(input: CanvasAddNodeInput): {
    id: string;
    node: CanvasNodeState;
    needsCodeGraphRecompute: boolean;
    sizeAdjustment?: CanvasSizeAdjustment;
};
export declare function resolveCanvasNode(nodeRef: CanvasNodeLookupInput): {
    ok: true;
    node: CanvasNodeState;
} | {
    ok: false;
    error: string;
};
export declare function refreshCanvasWebpageNode(id: string, options?: {
    url?: string;
    signal?: AbortSignal;
}): Promise<{
    ok: boolean;
    id: string;
    error?: string;
}>;
export declare function removeCanvasNode(id: string): {
    removed: boolean;
    needsCodeGraphRecompute: boolean;
};
export declare function arrangeCanvasNodes(layout: CanvasArrangeMode): {
    arranged: number;
    layout: CanvasArrangeMode;
};
export declare function applyCanvasNodeUpdates(updates: CanvasNodeUpdate[], arrange?: boolean): {
    applied: number;
    skipped: number;
};
export declare function setCanvasContextPins(nodeIds: string[], mode?: CanvasPinMode, reason?: string): {
    count: number;
    nodeIds: string[];
};
export declare function listCanvasSnapshots(options?: Parameters<typeof canvasState.listSnapshots>[0]): CanvasSnapshot[];
/**
 * Snapshot save with unchanged-board reuse — the ONE path every surface must
 * take (op registry, SDK). The SDK once called saveCanvasSnapshot directly and
 * stacked identical snapshots the HTTP/MCP path deduplicated (0.5.0 Codex
 * finding V).
 */
export declare function saveCanvasSnapshotWithReuse(name: string): {
    snapshot: CanvasSnapshot | null;
    reused: boolean;
};
export declare function saveCanvasSnapshot(name: string): CanvasSnapshot | null;
export declare function restoreCanvasSnapshot(idOrName: string): Promise<{
    ok: boolean;
}>;
/**
 * Open a board (or Home for null), retaining other live boards and their
 * undo history, intents, watchers and app sessions for background operations.
 */
export declare function openCanvasBoard(id: string | null): {
    ok: boolean;
};
export declare function setPromptProducerLive(nodeId: string, live: boolean): void;
/** Settle a busy prompt thread or response card whose producer is gone: withdraw the unsent turn, keep streamed text. */
export declare function settleAbandonedPromptNode(nodeId: string): void;
export declare function startBoardRuntime(options?: {
    forceRehydrateExtApps?: boolean;
}): void;
/**
 * Restore the whole library from a backup file (the current file is kept as
 * `<db>.before-restore`); the restored library opens on its last open board.
 */
export declare function restoreCanvasLibrary(file: string): void;
/**
 * A write that arrives while no board is open (Home) lands on the most recently
 * opened board, or on a new board when the workspace has none — nothing on
 * Home is displaced, because Home holds nothing. Intents and undo history are
 * kept: whatever was signalled on Home was aimed at the board this opens.
 */
export declare function openBoardForWrite(): void;
export declare function deleteCanvasSnapshot(id: string): {
    ok: boolean;
};
export declare function gcCanvasSnapshots(options?: Parameters<typeof canvasState.gcSnapshots>[0]): ReturnType<typeof canvasState.gcSnapshots>;
export declare function addCanvasEdge(input: {
    destinationBoardId?: string;
    requestId?: string;
    expectedBoardId?: string | null;
    intentId?: string;
    from?: string;
    to?: string;
    toBoardId?: string;
    fromSearch?: string;
    toSearch?: string;
    type: CanvasEdge['type'];
    kind?: string;
    reason?: string;
    label?: string;
    style?: CanvasEdge['style'];
    animated?: boolean;
}): CanvasEdge;
export declare function updateCanvasEdge(id: string, patch: Partial<Pick<CanvasEdge, 'type' | 'kind' | 'reason' | 'label' | 'style' | 'animated'>>): CanvasEdge;
export declare function removeCanvasEdge(id: string): {
    removed: boolean;
};
export declare function checkLocalGroup(nodes: CanvasNodeState[], children: string[], groupId?: string): void;
export declare function createCanvasGroup(input: CanvasCreateGroupInput): {
    id: string;
    node: CanvasNodeState;
    sizeAdjustment?: CanvasSizeAdjustment;
};
/** One logical creation identity across node, frame and link operations. */
export declare function storedCreationTarget(input: object, operation: string): {
    boardId: string;
    requestId: string | undefined;
    fingerprint: string;
};
export declare function groupCanvasNodes(groupId: string, childIds: string[], options?: {
    childLayout?: CanvasArrangeMode;
}): {
    ok: boolean;
    sizeAdjustment?: CanvasSizeAdjustment;
};
export declare function ungroupCanvasNodes(groupId: string): {
    ok: boolean;
};
export declare function clearCanvas(): {
    ok: boolean;
};
export declare function createCanvasJsonRenderNode(input: JsonRenderNodeInput & {
    workCard?: 'board' | 'overview';
}, receipt?: Record<string, unknown>): {
    id: string;
    url: string;
    spec: JsonRenderSpec;
    node: CanvasNodeState;
    warnings: string[];
    sizeAdjustment?: CanvasSizeAdjustment;
};
/**
 * Create an empty streaming json-render node. Unlike createCanvasJsonRenderNode
 * this does NOT validate a complete spec — the node starts blank and is filled
 * in by appendCanvasJsonRenderStream as SpecStream patches arrive.
 */
export declare function createCanvasStreamingJsonRenderNode(input: {
    title?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    strictSize?: boolean;
}): {
    id: string;
    url: string;
    spec: JsonRenderSpec;
    node: CanvasNodeState;
    sizeAdjustment?: CanvasSizeAdjustment;
};
/**
 * Apply a batch of SpecStream patches to an existing json-render node, bumping
 * its specVersion so the browser reloads the viewer with the accumulated spec.
 * Throws without changing the node when the patches fail validation.
 */
export declare function appendCanvasJsonRenderStream(nodeId: string, patches: unknown[], done: boolean): {
    ok: true;
    applied: number;
    skipped: number;
    specVersion: number;
    elementCount: number;
    streamStatus: 'open' | 'closed';
} | {
    ok: false;
    error: string;
};
export declare function createCanvasGraphNode(input: GraphNodeInput, receipt?: Record<string, unknown>): {
    id: string;
    url: string;
    spec: JsonRenderSpec;
    node: CanvasNodeState;
    sizeAdjustment?: CanvasSizeAdjustment;
};
export declare function setClientViewportSize(width: unknown, height: unknown, insets?: {
    top: number;
    bottom: number;
}): void;
export declare function getClientViewportSize(): {
    width: number;
    height: number;
} | null;
export declare function fitCanvasView(options?: CanvasFitViewOptions): CanvasFitViewResult;
