import { z } from 'zod';
import type { CanvasLayout, CanvasNodeState } from './canvas-state.js';
import type { AxApprovalStatus, AxEventKind, AxWorkItemStatus } from '../shared/ax-kinds.js';
import type { AgentContextNode } from '../shared/agent-context.js';
import type { ActorAttribution } from './attribution.js';
export type PmxAxSource = 'agent' | 'amp' | 'api' | 'browser' | 'cli' | 'codex' | 'copilot' | 'mcp' | 'sdk' | 'system';
export interface PmxAxFocusState {
    nodeIds: string[];
    primaryNodeId: string | null;
    updatedAt: string | null;
    source: PmxAxSource | null;
}
export type PmxAxEventKind = AxEventKind;
export type PmxAxEvidenceKind = 'logs' | 'tool-result' | 'screenshot' | 'file' | 'diff' | 'test-output';
export type PmxAxWorkItemStatus = AxWorkItemStatus;
export type PmxAxApprovalStatus = AxApprovalStatus;
export type PmxAxReviewKind = 'comment' | 'finding';
export type PmxAxReviewSeverity = 'info' | 'warning' | 'error';
export type PmxAxReviewStatus = 'open' | 'resolved' | 'dismissed';
export type PmxAxReviewAnchorType = 'node' | 'file' | 'region';
export interface PmxAxWorkItem {
    id: string;
    title: string;
    status: PmxAxWorkItemStatus;
    detail: string | null;
    nodeIds: string[];
    createdAt: string;
    updatedAt: string;
    source: PmxAxSource | null;
    agentId: string | null;
}
export interface PmxAxApprovalGate {
    id: string;
    title: string;
    detail: string | null;
    action: string | null;
    status: PmxAxApprovalStatus;
    nodeIds: string[];
    createdAt: string;
    /** When a still-pending gate auto-holds (unattended-approval policy). */
    expiresAt: string | null;
    resolvedAt: string | null;
    resolution: string | null;
    source: PmxAxSource | null;
    requestedBy?: ActorAttribution;
    resolvedBy?: ActorAttribution | null;
    selfAnswer?: boolean;
}
export interface PmxAxReviewRegion {
    line?: number;
    endLine?: number;
    label?: string;
}
export interface PmxAxReviewAnnotation {
    id: string;
    kind: PmxAxReviewKind;
    body: string;
    severity: PmxAxReviewSeverity;
    status: PmxAxReviewStatus;
    anchorType: PmxAxReviewAnchorType;
    nodeId: string | null;
    file: string | null;
    region: PmxAxReviewRegion | null;
    author: string | null;
    createdAt: string;
    updatedAt: string;
    source: PmxAxSource | null;
}
export interface PmxAxEvent {
    id: string;
    seq: number;
    kind: PmxAxEventKind;
    summary: string;
    detail: string | null;
    nodeIds: string[];
    data: Record<string, unknown> | null;
    createdAt: string;
    source: PmxAxSource | null;
    agentId: string | null;
}
export interface PmxAxEvidence {
    id: string;
    seq: number;
    kind: PmxAxEvidenceKind;
    title: string;
    body: string | null;
    ref: string | null;
    nodeIds: string[];
    data: Record<string, unknown> | null;
    createdAt: string;
    source: PmxAxSource | null;
}
export interface PmxAxSteeringMessage {
    id: string;
    seq: number;
    message: string;
    delivered: boolean;
    /** Broadcast pickups: which consumers marked this steer (per-consumer delivery). */
    deliveredTo?: string[];
    createdAt: string;
    source: PmxAxSource | null;
    agentId: string | null;
    /** The agentId/consumer this steer is addressed to; null = broadcast to all consumers. */
    target: string | null;
}
export interface PmxAxHostCapability {
    host: string | null;
    canvas: boolean;
    hooks: boolean;
    tools: boolean;
    sessionMessaging: boolean;
    permissions: boolean;
    files: boolean;
    uiPrompts: boolean;
    reportedAt: string | null;
    raw: Record<string, unknown> | null;
}
export interface PmxAxTimelineSummary {
    recentEvents: PmxAxEvent[];
    recentEvidence: PmxAxEvidence[];
    pendingSteering: PmxAxSteeringMessage[];
    counts: {
        events: number;
        evidence: number;
        steering: number;
    };
}
export declare const AX_TIMELINE_RETENTION = 500;
export declare const AX_TIMELINE_DEFAULT_LIMIT = 50;
export declare const AX_TIMELINE_MAX_LIMIT = 200;
export declare const AX_CONTEXT_EVENT_LIMIT = 20;
export declare const AX_CONTEXT_EVIDENCE_LIMIT = 10;
export declare const AX_CONTEXT_STEERING_LIMIT = 10;
export interface PmxAxState {
    version: 1;
    focus: PmxAxFocusState;
    workItems: PmxAxWorkItem[];
    approvalGates: PmxAxApprovalGate[];
    reviewAnnotations: PmxAxReviewAnnotation[];
    elicitations: PmxAxElicitation[];
    modeRequests: PmxAxModeRequest[];
    policy: PmxAxPolicy;
}
export interface PmxAxPinnedContext {
    preamble: string;
    nodeIds: string[];
    count: number;
    nodes: AgentContextNode[];
}
export interface PmxAxFocusContext extends PmxAxFocusState {
    nodes: AgentContextNode[];
}
export interface PendingAxActivityItem {
    kind: 'work-item' | 'approval-gate' | 'elicitation' | 'mode-request';
    id: string;
    title: string;
    status: string;
    nodeIds: string[];
    source: PmxAxSource | null;
}
export interface PmxAxDeliveryContext {
    pendingSteering: PmxAxSteeringMessage[];
    totalPending: number;
    omittedPending: number;
    pendingActivity: PendingAxActivityItem[];
}
/** Human ink on the board — freehand strokes and text notes, anchored to the nodes they overlap. */
export interface PmxAxHumanAnnotation {
    id: string;
    type: string;
    /** The human's words, when this is a text note (or a labelled stroke). */
    text: string | null;
    /** Nodes whose padded frame the annotation overlaps — what it is "on". */
    onNodes: Array<{
        id: string;
        title: string | null;
    }>;
    center: {
        x: number;
        y: number;
    };
}
export interface PmxAxContext {
    version: 1;
    generatedAt: string;
    surface: {
        nodeCount: number;
        edgeCount: number;
    };
    delivery: PmxAxDeliveryContext;
    pinned: PmxAxPinnedContext;
    focus: PmxAxFocusContext;
    workItems: PmxAxWorkItem[];
    approvalGates: PmxAxApprovalGate[];
    reviewAnnotations: PmxAxReviewAnnotation[];
    /** What the human drew/wrote on the board (the annotate tool) — not agent review comments. */
    humanAnnotations: PmxAxHumanAnnotation[];
    elicitations: PmxAxElicitation[];
    modeRequests: PmxAxModeRequest[];
    policy: PmxAxPolicy;
    timeline: PmxAxTimelineSummary;
    host: PmxAxHostCapability | null;
}
/**
 * Open, agent-actionable canvas-bound AX items (open work items + pending approval
 * gates / elicitations / mode requests). Unlike steering (a directive routed through
 * the claim/ack delivery queue), these are STATE the human curates in the browser —
 * they fire `ax-state-changed` (so resource-subscribers are pushed canvas://ax-work),
 * but an adapterless client that only POLLS the delivery surface never saw them.
 * Optionally excludes items the consumer itself originated (loop prevention),
 * mirroring getPendingSteering. Shared by the MCP delivery surface and the HTTP
 * context lead block so the digest never drifts between the two.
 */
export declare function buildPendingAxActivity(state: PmxAxState, consumer?: string): PendingAxActivityItem[];
export type PmxAxActivityKind = 'tool-start' | 'tool-result' | 'failure' | 'error' | 'session-start' | 'session-end' | 'command' | 'note';
export declare function isAxActivityKind(value: unknown): value is PmxAxActivityKind;
export declare function mapAxActivityKindToEventKind(kind: PmxAxActivityKind): PmxAxEventKind;
export interface PmxAxCommandDescriptor {
    name: string;
    description: string;
}
export declare const AX_COMMAND_REGISTRY: Record<string, PmxAxCommandDescriptor>;
export declare function isAxCommand(name: unknown): name is string;
export declare function listAxCommands(): PmxAxCommandDescriptor[];
/**
 * Scope fence (rail-chrome-v2 design item 4): the region an attached agent
 * may WRITE to — the fenced node set plus `padding` px around its bounding
 * box for new nodes. Reads are never fenced. `null` = unscoped.
 */
export interface PmxAxScopeFence {
    nodeIds: string[];
    padding: number;
}
export declare const DEFAULT_SCOPE_FENCE_PADDING = 40;
export interface PmxAxPolicy {
    tools: {
        allowed: string[];
        excluded: string[];
        approvalRequired: string[];
    };
    prompt: {
        systemAppend: string | null;
        mode: string | null;
    };
    scope: PmxAxScopeFence | null;
    /**
     * Per-agent territories (fleet orchestration): writer key (agentId when the
     * write carries one, else its source label) → fence. Overrides `scope` for
     * that writer; agents without an entry fall under the global fence.
     */
    agentScopes: Record<string, PmxAxScopeFence>;
}
export declare function createEmptyAxPolicy(): PmxAxPolicy;
export declare function normalizeAxScopeFence(input: unknown): PmxAxScopeFence | null;
export declare function normalizeAxPolicy(input: unknown): PmxAxPolicy;
export declare function normalizeAxAgentScopes(input: unknown): Record<string, PmxAxScopeFence>;
export declare function isAxEventKind(value: unknown): value is PmxAxEventKind;
export declare function isAxEvidenceKind(value: unknown): value is PmxAxEvidenceKind;
export declare function createEmptyAxFocusState(): PmxAxFocusState;
export type PmxAxElicitationStatus = 'pending' | 'answered' | 'cancelled';
export declare const elicitationInput: z.ZodObject<{
    prompt: z.ZodString;
    fields: z.ZodOptional<z.ZodArray<z.ZodString>>;
    choices: z.ZodOptional<z.ZodArray<z.ZodString>>;
    nodeIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type PmxAxElicitationInput = z.infer<typeof elicitationInput>;
export interface PmxAxElicitation {
    id: string;
    prompt: string;
    fields: string[];
    choices?: string[];
    status: PmxAxElicitationStatus;
    response: Record<string, unknown> | null;
    nodeIds: string[];
    createdAt: string;
    resolvedAt: string | null;
    source: PmxAxSource | null;
    requestedBy?: ActorAttribution;
    resolvedBy?: ActorAttribution | null;
    selfAnswer?: boolean;
}
export declare function normalizeAxElicitation(input: unknown, validNodeIds?: Set<string>): PmxAxElicitation | null;
export declare function createAxElicitation(input: PmxAxElicitationInput, source: PmxAxSource | null, validNodeIds?: Set<string>, requestedBy?: ActorAttribution): PmxAxElicitation;
export type PmxAxMode = 'plan' | 'execute' | 'autonomous';
export type PmxAxModeRequestStatus = 'pending' | 'approved' | 'rejected';
export interface PmxAxModeRequest {
    id: string;
    mode: PmxAxMode;
    reason: string | null;
    status: PmxAxModeRequestStatus;
    nodeIds: string[];
    createdAt: string;
    resolvedAt: string | null;
    resolution: string | null;
    source: PmxAxSource | null;
    requestedBy?: ActorAttribution;
    resolvedBy?: ActorAttribution | null;
    selfAnswer?: boolean;
}
export declare function normalizeAxModeRequest(input: unknown, validNodeIds?: Set<string>): PmxAxModeRequest | null;
export declare function createAxModeRequest(input: {
    mode: PmxAxMode;
    reason?: string | null;
    nodeIds?: string[];
}, source: PmxAxSource | null, validNodeIds?: Set<string>, requestedBy?: ActorAttribution): PmxAxModeRequest;
export declare function createEmptyAxState(): PmxAxState;
export declare function createEmptyAxHostCapability(): PmxAxHostCapability;
export declare function normalizeAxFocusState(input: unknown, validNodeIds?: Set<string>): PmxAxFocusState;
export declare function normalizeAxWorkItem(input: unknown, validNodeIds?: Set<string>): PmxAxWorkItem | null;
export declare function normalizeAxApprovalGate(input: unknown, validNodeIds?: Set<string>): PmxAxApprovalGate | null;
export declare function normalizeAxReviewAnnotation(input: unknown, validNodeIds?: Set<string>): PmxAxReviewAnnotation | null;
export declare function normalizeAxHostCapability(input: unknown): PmxAxHostCapability | null;
export declare function normalizeAxEvent(input: unknown): PmxAxEvent | null;
export declare function normalizeAxEvidence(input: unknown): PmxAxEvidence | null;
export declare function normalizeAxSteeringMessage(input: unknown): PmxAxSteeringMessage | null;
export declare function createAxWorkItem(input: {
    title: string;
    status?: PmxAxWorkItemStatus;
    detail?: string | null;
    nodeIds?: string[];
    agentId?: string | null;
}, source: PmxAxSource | null, validNodeIds?: Set<string>): PmxAxWorkItem;
export declare function createAxApprovalGate(input: {
    title: string;
    detail?: string | null;
    action?: string | null;
    nodeIds?: string[];
    ttlMs?: number;
}, source: PmxAxSource | null, validNodeIds?: Set<string>, requestedBy?: ActorAttribution): PmxAxApprovalGate;
/** Server default for a gate's TTL: `PMX_CANVAS_GATE_TTL_MS`, else five minutes. */
export declare function defaultGateTtlMs(): number;
export declare function createAxReviewAnnotation(input: {
    body: string;
    kind?: PmxAxReviewKind;
    severity?: PmxAxReviewSeverity;
    anchorType?: PmxAxReviewAnchorType;
    nodeId?: string | null;
    file?: string | null;
    region?: PmxAxReviewRegion | null;
    author?: string | null;
}, source: PmxAxSource | null): PmxAxReviewAnnotation;
export declare function createAxEvent(input: {
    kind: PmxAxEventKind;
    summary: string;
    detail?: string | null;
    nodeIds?: string[];
    data?: Record<string, unknown> | null;
}, source: PmxAxSource | null, agentId?: string | null): Omit<PmxAxEvent, 'seq'>;
export declare function createAxEvidence(input: {
    kind: PmxAxEvidenceKind;
    title: string;
    body?: string | null;
    ref?: string | null;
    nodeIds?: string[];
    data?: Record<string, unknown> | null;
}, source: PmxAxSource | null): Omit<PmxAxEvidence, 'seq'>;
export declare function createAxSteeringMessage(message: string, source: PmxAxSource | null, agentId?: string | null, target?: string | null): Omit<PmxAxSteeringMessage, 'seq'>;
export declare function normalizeAxState(input: unknown, validNodeIds?: Set<string>): PmxAxState;
export declare function buildAxContext(input: {
    layout: CanvasLayout;
    delivery: PmxAxDeliveryContext;
    pinned: PmxAxPinnedContext;
    focus: PmxAxFocusState;
    focusNodes: AgentContextNode[];
    workItems: PmxAxWorkItem[];
    approvalGates: PmxAxApprovalGate[];
    reviewAnnotations: PmxAxReviewAnnotation[];
    humanAnnotations: PmxAxHumanAnnotation[];
    elicitations: PmxAxElicitation[];
    modeRequests: PmxAxModeRequest[];
    policy: PmxAxPolicy;
    timeline: PmxAxTimelineSummary;
    host: PmxAxHostCapability | null;
}): PmxAxContext;
export declare function nodeSetFromLayout(nodes: CanvasNodeState[]): Set<string>;
