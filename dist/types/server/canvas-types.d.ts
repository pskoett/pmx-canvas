import type { Tour } from '../shared/tour.js';
import type { ActorAttribution } from './attribution.js';
import type { CanvasThemeName } from '../shared/themes.js';
export declare const PMX_CANVAS_DIR = ".pmx-canvas";
export interface PersistedBlobRef {
    __pmxCanvasBlob: 'v1';
    path: string;
    sha256: string;
    encoding: 'json+gzip';
    bytes: number;
    jsonBytes: number;
}
export { IMAGE_MIME_MAP } from '../shared/workbench-images.js';
export interface CanvasSnapshot {
    id: string;
    name: string;
    createdAt: string;
    nodeCount: number;
    edgeCount: number;
}
export interface CanvasSnapshotListOptions {
    limit?: number;
    query?: string;
    before?: string;
    after?: string;
    all?: boolean;
}
export interface CanvasSnapshotGcOptions {
    keep?: number;
    dryRun?: boolean;
}
export interface CanvasSnapshotGcResult {
    ok: boolean;
    kept: number;
    deleted: CanvasSnapshot[];
    dryRun: boolean;
}
/** The frame a move, resize, raise or collapse changes; see `canvas-geometry-update`. */
export type CanvasNodeGeometry = Pick<CanvasNodeState, 'id' | 'position' | 'size' | 'zIndex' | 'collapsed'> & {
    geometryRevision: number;
};
export interface CanvasNodeState {
    id: string;
    type: 'markdown' | 'mcp-app' | 'webpage' | 'json-render' | 'graph' | 'board' | 'prompt' | 'response' | 'status' | 'context' | 'ledger' | 'trace' | 'file' | 'diff' | 'mermaid' | 'image' | 'html' | 'group';
    position: {
        x: number;
        y: number;
    };
    size: {
        width: number;
        height: number;
    };
    zIndex: number;
    collapsed: boolean;
    pinned: boolean;
    data: Record<string, unknown>;
    /** Server-owned provenance. Legacy rows normalize to unknown. */
    createdBy?: ActorAttribution;
    lastEditedBy?: ActorAttribution;
    /** Board-monotonic revision of this node's latest semantic content. */
    contentRevision?: number;
    /** Time of that semantic change; absent for content created before this clock was recorded. */
    contentChangedAt?: string;
    /** Initial authored freshness, not evidence validation. Imports and undated existing content have none. */
    freshnessStartedAt?: string;
    /** Board-monotonic revision of this node's latest link change, kept apart from its text. */
    linksRevision?: number;
}
export interface NodeDeletionTombstone {
    nodeId: string;
    revision: number;
    deletedBy: ActorAttribution;
}
export interface BoardContentRevision {
    revision: number;
    /** Cursors below this value are expired and must perform a full reset. */
    retentionFloor: number;
}
export interface BoardContentDelta extends BoardContentRevision {
    since: number;
    reset: boolean;
    nodes: CanvasNodeState[];
    deleted: NodeDeletionTombstone[];
}
export interface ViewportState {
    x: number;
    y: number;
    scale: number;
}
export interface CanvasEdge {
    id: string;
    from: string;
    to: string;
    /** Target on another board. Source and mutation ownership stay on the active board. */
    toBoardId?: string;
    type: 'relation' | 'depends-on' | 'flow' | 'references';
    /** Open semantic relation kind, independent of the structural edge type. */
    kind?: string;
    reason?: string;
    /** Source content observed when an explicit dependency was authored. Never refreshed by reads. */
    sourceRevision?: number;
    label?: string;
    style?: 'solid' | 'dashed' | 'dotted';
    animated?: boolean;
    /** Board revision of this link's latest add, retype or relabel (0 = never stamped). */
    revision?: number;
    /** Who made that change, and when: the link's author until a person changes it again. */
    changedBy?: ActorAttribution;
    changedAt?: string;
    /** Who first drew the link, and when (docs/design/LinkAuthorship.dc.html). */
    createdBy?: ActorAttribution;
    createdAt?: string;
}
export interface CanvasAnnotationPoint {
    x: number;
    y: number;
}
export interface CanvasAnnotation {
    id: string;
    type: 'freehand' | 'text';
    points: CanvasAnnotationPoint[];
    bounds: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    color: string;
    width: number;
    text?: string;
    label?: string;
    createdAt: string;
}
export interface CanvasLayout {
    /** Present on Home only. Empty arrays describe no open board, not the last board's contents. */
    boardContext?: {
        status: 'no-board-open';
        message: 'No board open.';
        lastBoard: {
            id: string;
            name: string;
        } | null;
    };
    tour?: Tour;
    viewport: ViewportState;
    theme: CanvasThemeName;
    nodes: CanvasNodeState[];
    edges: CanvasEdge[];
    annotations: CanvasAnnotation[];
}
export interface CanvasNodeUpdate {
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
}
export type CanvasChangeType = 'pins' | 'nodes' | 'ax' | 'ax-timeline';
/** Name for a board nobody named yet. Identity remains its board id. */
export declare function defaultBoardName(): string;
export interface MutationRecordInfo {
    operationType: 'addNode' | 'updateNode' | 'removeNode' | 'addEdge' | 'updateEdge' | 'removeEdge' | 'addAnnotation' | 'updateAnnotation' | 'removeAnnotation' | 'clear' | 'restoreSnapshot' | 'setPins' | 'setAxFocus' | 'addWorkItem' | 'updateWorkItem' | 'requestApproval' | 'resolveApproval' | 'addReviewAnnotation' | 'updateReviewAnnotation' | 'requestElicitation' | 'respondElicitation' | 'requestMode' | 'resolveModeRequest' | 'setPolicy' | 'arrange' | 'batch' | 'groupNodes' | 'releaseGroupChildren' | 'viewport';
    description: string;
    forward: () => void;
    inverse: () => void;
}
