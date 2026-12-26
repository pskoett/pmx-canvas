import type { CanvasThemeName } from '../shared/themes.js';
export interface ViewportState {
    x: number;
    y: number;
    scale: number;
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
    geometryRevision?: number;
    contentRevision?: number;
    /** Revision of this node's latest link change, kept apart from its text. */
    linksRevision?: number;
    /** Who created / last edited the node's content (server attribution). */
    createdBy?: NodeActor;
    lastEditedBy?: NodeActor;
    data: Record<string, unknown>;
}
export interface NodeActor {
    actor: 'human' | 'agent' | 'system' | 'unknown';
    source: string;
    agentId?: string;
    displayName?: string;
}
export interface CanvasEdge {
    id: string;
    from: string;
    to: string;
    toBoardId?: string;
    type: 'relation' | 'depends-on' | 'flow' | 'references';
    kind?: string;
    reason?: string;
    label?: string;
    style?: 'solid' | 'dashed' | 'dotted';
    animated?: boolean;
    /** Board revision of this link's latest add, retype or relabel. */
    revision?: number;
    changedBy?: NodeActor;
    changedAt?: string;
    /** Who first drew the link, and when (LinkAuthorship.dc.html). */
    createdBy?: NodeActor;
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
/** The rail's annotate modes; null = not annotating. */
export type AnnotationTool = 'pen' | 'eraser' | 'text' | null;
export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';
export declare const TYPE_LABELS: Record<CanvasNodeState['type'], string>;
/** Node types that support the full-viewport expand/focus overlay. */
export declare const EXPANDABLE_TYPES: Set<"prompt" | "file" | "markdown" | "image" | "webpage" | "html" | "mcp-app" | "json-render" | "graph" | "board" | "response" | "status" | "context" | "ledger" | "trace" | "diff" | "mermaid" | "group">;
export declare const EXCALIDRAW_SERVER_NAME = "Excalidraw";
export declare const EXCALIDRAW_CREATE_VIEW_TOOL = "create_view";
export declare function isExcalidrawNode(node: CanvasNodeState): boolean;
export interface CanvasLayout {
    viewport: ViewportState;
    theme?: CanvasThemeName;
    nodes: CanvasNodeState[];
    edges: CanvasEdge[];
    annotations?: CanvasAnnotation[];
}
