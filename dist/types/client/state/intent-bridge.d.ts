import type { CanvasNodeState } from '../types';
/** Direct user actions only. Never call from layout reconciliation, steering playback or iframe messages. */
export declare function hasBoardChat(): boolean;
export declare function boardAction(surface: string, source: string): {
    readonly pending: boolean;
    send(message: string, deliver: (id: string) => Promise<boolean>): Promise<boolean>;
};
export declare function askBoardChat(message: string, board?: string | null, job?: string, requestId?: string, audience?: string | undefined): Promise<boolean>;
/**
 * Per-tab identity: an AGENT driving the workbench UI from its own pane opens
 * `/workbench?agent=<key>` and every write from that tab is booked as that
 * agent — before this, UI-driven agent tests carried the human marker and the
 * human was told "you rejected a gate" they never saw (0.5.0 readiness).
 */
export declare const tabAgentKey: string | null;
export declare function attachDocumentFromClient(file: File, boardId: string, x: number, y: number, placement: 'auto' | 'click'): Promise<void>;
export declare function requestJson<T>(action: string, url: string, fallback: T, init?: RequestInit): Promise<T>;
export declare function requestOk(action: string, url: string, init?: RequestInit): Promise<{
    ok: boolean;
}>;
export declare function requestBestEffort(action: string, url: string, init?: RequestInit, incidental?: boolean): Promise<void>;
/** Dispatch user intents from the canvas to the server (for TUI consumption). */
export declare function sendIntent(type: string, payload?: Record<string, unknown>): Promise<{
    ok: boolean;
}>;
/**
 * Veto a forming ghost intent at the mutation gate, then queue steering for the
 * active agent session only when the server accepted the veto.
 */
export declare function vetoGhostIntent(intent: {
    id: string;
    kind: string;
    label?: string;
    reason?: string;
}): Promise<boolean>;
/** A refused obsolete read is distinct from a failed preview the human can retry. */
export declare function renderMarkdown(markdown: string, nodeId?: string, expectedBoardId?: string | null): Promise<{
    html: string | null;
    obsolete: boolean;
}>;
/** Fetch file content from the server. `content` is undefined when the read failed — never `''`. */
export declare function fetchFile(path: string): Promise<{
    content?: string;
    provenance?: unknown;
}>;
/** Fetch current workbench state. */
export declare function fetchWorkbenchState(): Promise<Record<string, unknown>>;
/** Open a markdown file in the workbench/canvas. */
export declare function openWorkbenchFile(path: string): Promise<{
    ok: boolean;
}>;
/** Fetch canvas state from server. */
export declare function fetchCanvasState(expectedBoardId: string | null): Promise<Record<string, unknown>>;
export declare function saveCanvasTheme(theme: string): Promise<{
    ok: boolean;
    theme?: string;
}>;
/** Fetch available slash commands for prompt completion. */
export declare function fetchSlashCommands(): Promise<Array<{
    name: string;
    description: string;
}>>;
/** Submit a new canvas prompt. */
export declare function submitCanvasPrompt(text: string, position?: {
    x: number;
    y: number;
}, parentNodeId?: string, contextNodeIds?: string[], threadNodeId?: string): Promise<{
    ok: boolean;
    nodeId?: string;
    error?: string;
}>;
/** Submit a reply into an existing prompt thread. */
export declare function submitThreadReply(threadNodeId: string, text: string): Promise<{
    ok: boolean;
    nodeId?: string;
    error?: string;
}>;
/** Push canvas node updates to server. */
export declare function pushCanvasUpdate(updates: Array<{
    id: string;
    position?: {
        x: number;
        y: number;
    };
    size?: {
        width: number;
        height: number;
    };
    collapsed?: boolean;
    zIndex?: number;
}>, options?: {
    recordHistory?: boolean;
    expectedBoardRevision?: number;
    fullLayout?: boolean;
    arrange?: boolean;
}): Promise<void>;
/** Render the server-confirmed edge immediately, without waiting for SSE/polling. */
export declare function createEdgeFromClient(from: string, to: string, type: string, label?: string, options?: {
    toBoardId?: string;
    expectedBoardId?: string | null;
    expectedTargetRevisions?: Record<string, number>;
}): Promise<{
    ok: boolean;
    id?: string;
}>;
/** Create a canvas node via the server. Returns the new node ID. */
export declare function createNodeFromClient(opts: {
    type?: string;
    title?: string;
    content?: string;
    data?: Record<string, unknown>;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    boardId?: string;
    expectedBoardId?: string;
}): Promise<{
    ok: boolean;
    id?: string;
    node?: CanvasNodeState;
}>;
/** Update a canvas node via the server. */
export declare function updateNodeFromClient(id: string, patch: {
    position?: {
        x: number;
        y: number;
    };
    size?: {
        width: number;
        height: number;
    };
    collapsed?: boolean;
    pinned?: boolean;
    title?: string;
    content?: string;
    data?: Record<string, unknown>;
    /** Groups: replace the membership list (positions preserved). */
    children?: string[];
    refresh?: boolean;
    expectedContentRevision?: number;
    expectedBoardId?: string | null;
    expectedFileContent?: string;
    persistFile?: boolean;
}): Promise<{
    ok: boolean;
    id?: string;
    node?: CanvasNodeState;
    contentRevision?: number;
    lastEditedBy?: CanvasNodeState['lastEditedBy'];
}>;
/** Refresh a webpage node from its persisted URL on the server. */
export declare function refreshWebpageNodeFromClient(id: string, url?: string): Promise<{
    ok: boolean;
    id?: string;
    error?: string;
}>;
/** Remove a canvas node via the server. */
export declare function removeNodeFromClient(id: string, guard?: {
    expectedBoardId: string;
    expectedContentRevision: number;
} | undefined): Promise<{
    ok: boolean;
    removed?: string;
}>;
export interface AxInteractionRequest {
    type: string;
    sourceNodeId: string;
    payload?: Record<string, unknown>;
    sourceSurface?: 'native-node' | 'json-render' | 'html-node' | 'mcp-app' | 'adapter';
}
export interface AxInteractionResponse {
    ok: boolean;
    type?: string;
    sourceNodeId?: string;
    primitive?: unknown;
    status?: number;
    code?: string;
    error?: string;
}
/** Fetch the compact AX state snapshot pushed into AX-enabled surfaces. */
export declare function fetchAxSurfaceState(): Promise<unknown>;
/** Ask the server to open a node's surface in the system browser. */
export declare function openNodeInSystemBrowserRequest(nodeId: string, url?: string): Promise<{
    ok: boolean;
    opened: boolean;
}>;
/** Submit a capability-gated AX interaction from a native node control. */
export declare function submitAxInteractionFromClient(input: AxInteractionRequest): Promise<AxInteractionResponse>;
/** Commit the current viewport to the authoritative server state. */
export declare function updateViewportFromClient(viewport: {
    x: number;
    y: number;
    scale: number;
}, options?: {
    recordHistory?: boolean;
}): Promise<{
    ok: boolean;
}>;
/**
 * Report this window's size WITHOUT touching the stored viewport. The
 * viewport op defaults every omitted coordinate to the server's CURRENT
 * viewport, so a body carrying only the size records the size and leaves the
 * viewport exactly as it was — never echoing a stale client viewport back over
 * the server's. Called on connect and on resize so an agent `fit` has the real
 * window size before the human ever pans or zooms.
 */
export declare function reportClientViewportSize(): Promise<void>;
export declare function boxViewport(): {
    x: number;
    y: number;
    scale: number;
} | undefined;
/** Create a group containing the given child node IDs. */
export declare function createGroupFromClient(opts: {
    title?: string;
    childIds?: string[];
    color?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
}): Promise<{
    ok: boolean;
    id?: string;
}>;
/** Add nodes to an existing group; `childLayout` packs the children (the header's auto-arrange). */
export declare function addToGroupFromClient(groupId: string, childIds: string[], childLayout?: 'grid' | 'column' | 'flow'): Promise<{
    ok: boolean;
}>;
/** Replace a group's membership (positions preserved) — how a single child leaves. */
export declare function setGroupChildrenFromClient(groupId: string, children: string[]): Promise<{
    ok: boolean;
}>;
/**
 * Ungroup = dissolve (children released, frame removed). The SAME server op
 * an agent's `canvas_group { action: "ungroup" }` runs, so both sides get the
 * identical board and one undo step.
 */
export declare function ungroupFromClient(groupId: string): Promise<{
    ok: boolean;
}>;
export interface CanvasSnapshotInfo {
    id: string;
    name: string;
    createdAt: string;
    nodeCount: number;
    edgeCount: number;
}
export declare function listSnapshots(): Promise<CanvasSnapshotInfo[]>;
export declare function saveSnapshot(name: string): Promise<{
    ok: boolean;
    snapshot?: CanvasSnapshotInfo;
}>;
export declare function restoreSnapshot(id: string): Promise<{
    ok: boolean;
}>;
export declare function deleteSnapshot(id: string): Promise<{
    ok: boolean;
}>;
/** Patch an edge in place (label/type/style/animated) via the server. */
export declare function updateEdgeFromClient(edgeId: string, patch: {
    kind?: string | null;
    reason?: string | null;
    label?: string;
    type?: string;
    style?: string;
    animated?: boolean;
}, expectedBoardId?: string | null): Promise<{
    ok: boolean;
}>;
/** Remove a canvas edge via the server. */
export declare function removeEdgeFromClient(edgeId: string, expectedBoardId?: string | null): Promise<{
    ok: boolean;
}>;
