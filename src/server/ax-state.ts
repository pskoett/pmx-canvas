import { z } from 'zod';
import { OperationError } from './operations/types.js';
import type { CanvasLayout, CanvasNodeState } from './canvas-state.js';
import { clampGateTtlMs, DEFAULT_GATE_TTL_MS } from '../shared/approval-gates.js';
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

// ── New enums ──────────────────────────────────────────────────────
export type PmxAxEventKind = AxEventKind;
export type PmxAxEvidenceKind = 'logs' | 'tool-result' | 'screenshot' | 'file' | 'diff' | 'test-output';
export type PmxAxWorkItemStatus = AxWorkItemStatus;
export type PmxAxApprovalStatus = AxApprovalStatus;
export type PmxAxReviewKind = 'comment' | 'finding';
export type PmxAxReviewSeverity = 'info' | 'warning' | 'error';
export type PmxAxReviewStatus = 'open' | 'resolved' | 'dismissed';
export type PmxAxReviewAnchorType = 'node' | 'file' | 'region';

// ── Canvas-bound records (live inside PmxAxState; snapshotted) ──────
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

// ── Timeline records (separate DB tables; NOT in PmxAxState) ────────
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

// ── Host/session capability (own table; reported by adapters) ──────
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

// ── Bounded timeline summary for context export ────────────────────
export interface PmxAxTimelineSummary {
  recentEvents: PmxAxEvent[];
  recentEvidence: PmxAxEvidence[];
  pendingSteering: PmxAxSteeringMessage[];
  counts: { events: number; evidence: number; steering: number };
}

// ── Constants ──────────────────────────────────────────────────────
export const AX_TIMELINE_RETENTION = 500;
export const AX_TIMELINE_DEFAULT_LIMIT = 50;
export const AX_TIMELINE_MAX_LIMIT = 200;
export const AX_CONTEXT_EVENT_LIMIT = 20;
export const AX_CONTEXT_EVIDENCE_LIMIT = 10;
export const AX_CONTEXT_STEERING_LIMIT = 10;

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

// ── Pending agent-actionable digest (open canvas-bound items) ──────
export interface PendingAxActivityItem {
  kind: 'work-item' | 'approval-gate' | 'elicitation' | 'mode-request';
  id: string;
  title: string;
  status: string;
  nodeIds: string[];
  source: PmxAxSource | null;
}

// ── Delivery lead block (compact, un-truncated; for per-turn injection) ──
// `pendingSteering` here is NEWEST-first (most recent at index 0), capped at
// AX_CONTEXT_STEERING_LIMIT, so a fresh steer is always visible even behind a long
// backlog (report #57). This is "what's new?" awareness — distinct from the FIFO
// claim/ack delivery queue (`/api/canvas/ax/delivery/pending`, getPendingSteering),
// which stays OLDEST-first for ordered processing. The counts let an agent detect a
// backlog the compact block omits.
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
  onNodes: Array<{ id: string; title: string | null }>;
  center: { x: number; y: number };
}

export interface PmxAxContext {
  version: 1;
  generatedAt: string;
  surface: {
    nodeCount: number;
    edgeCount: number;
  };
  // Compact, loop-safe lead block of what's awaiting the agent right now
  // (undelivered steering + open work/approvals/elicitations/mode requests).
  // Sits ABOVE the full dump so a host adapter can inject it un-truncated.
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

const OPEN_AX_WORK_STATUSES = new Set<PmxAxWorkItemStatus>(['todo', 'in-progress', 'blocked']);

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
export function buildPendingAxActivity(state: PmxAxState, consumer?: string): PendingAxActivityItem[] {
  const notMine = (source: PmxAxSource | null) => !consumer || source !== consumer;
  const out: PendingAxActivityItem[] = [];
  for (const w of state.workItems) {
    if (OPEN_AX_WORK_STATUSES.has(w.status) && notMine(w.source)) {
      out.push({ kind: 'work-item', id: w.id, title: w.title, status: w.status, nodeIds: w.nodeIds, source: w.source });
    }
  }
  for (const g of state.approvalGates) {
    if (g.status === 'pending' && notMine(g.source)) {
      out.push({
        kind: 'approval-gate',
        id: g.id,
        title: g.title,
        status: g.status,
        nodeIds: g.nodeIds,
        source: g.source,
      });
    }
  }
  for (const e of state.elicitations) {
    if (e.status === 'pending' && notMine(e.source)) {
      out.push({
        kind: 'elicitation',
        id: e.id,
        title: e.prompt,
        status: e.status,
        nodeIds: e.nodeIds,
        source: e.source,
      });
    }
  }
  for (const m of state.modeRequests) {
    if (m.status === 'pending' && notMine(m.source)) {
      out.push({
        kind: 'mode-request',
        id: m.id,
        title: m.reason ? `${m.mode}: ${m.reason}` : `mode: ${m.mode}`,
        status: m.status,
        nodeIds: m.nodeIds,
        source: m.source,
      });
    }
  }
  return out;
}

const AX_SOURCES = new Set<PmxAxSource>([
  'agent',
  'amp',
  'api',
  'browser',
  'cli',
  'codex',
  'copilot',
  'mcp',
  'sdk',
  'system',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAttribution(value: unknown): ActorAttribution {
  if (!isRecord(value)) return { actor: 'unknown', source: 'unknown' };
  const actor = value.actor;
  return {
    actor: actor === 'human' || actor === 'agent' || actor === 'system' ? actor : 'unknown',
    source: typeof value.source === 'string' ? value.source : 'unknown',
    ...(typeof value.agentId === 'string' ? { agentId: value.agentId } : {}),
  };
}

function normalizeSource(value: unknown): PmxAxSource | null {
  return typeof value === 'string' && AX_SOURCES.has(value as PmxAxSource) ? (value as PmxAxSource) : null;
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function normalizeNodeIds(value: unknown, validNodeIds?: Set<string>): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    if (validNodeIds && !validNodeIds.has(item)) continue;
    if (!ids.includes(item)) ids.push(item);
  }
  return ids;
}

const AX_EVENT_KINDS = new Set<PmxAxEventKind>([
  'prompt',
  'assistant-message',
  'tool-start',
  'tool-result',
  'failure',
  'approval',
  'steering',
  'command',
  'note',
  'policy',
  'yield',
]);

// ── Activity ingestion (harness-forwarded tool/session events) ─────
// A normalized activity the agent's harness forwards; the board auto-reacts.
// The precise activity kind is preserved on the recorded event's `data.activityKind`;
// only the (coarser) timeline event kind is constrained to PmxAxEventKind.
export type PmxAxActivityKind =
  | 'tool-start'
  | 'tool-result'
  | 'failure'
  | 'error'
  | 'session-start'
  | 'session-end'
  | 'command'
  | 'note';
const AX_ACTIVITY_KINDS = new Set<PmxAxActivityKind>([
  'tool-start',
  'tool-result',
  'failure',
  'error',
  'session-start',
  'session-end',
  'command',
  'note',
]);
const ACTIVITY_TO_EVENT_KIND: Record<PmxAxActivityKind, PmxAxEventKind> = {
  'tool-start': 'tool-start',
  'tool-result': 'tool-result',
  failure: 'failure',
  error: 'failure',
  'session-start': 'assistant-message',
  'session-end': 'assistant-message',
  command: 'command',
  note: 'assistant-message',
};
export function isAxActivityKind(value: unknown): value is PmxAxActivityKind {
  return typeof value === 'string' && AX_ACTIVITY_KINDS.has(value as PmxAxActivityKind);
}
export function mapAxActivityKindToEventKind(kind: PmxAxActivityKind): PmxAxEventKind {
  return ACTIVITY_TO_EVENT_KIND[kind];
}

// ── Command registry (plan-004 Phase 5) ────────────────────────
// Named, registry-gated PMX intents — NOT arbitrary execution. Invoking a command
// records a timeline event a host/agent can observe and act on; unknown names are
// rejected. Seeded with conservative built-ins; project-extensible later.
export interface PmxAxCommandDescriptor {
  name: string;
  description: string;
}

export const AX_COMMAND_REGISTRY: Record<string, PmxAxCommandDescriptor> = {
  'pmx.plan': { name: 'pmx.plan', description: 'Enter planning: outline the approach before executing.' },
  'pmx.execute': { name: 'pmx.execute', description: 'Proceed from plan to execution.' },
  'pmx.promote-context': {
    name: 'pmx.promote-context',
    description: 'Promote focused/pinned nodes into durable agent context.',
  },
  'pmx.summarize': { name: 'pmx.summarize', description: 'Summarize the current canvas/work state.' },
  'pmx.review': { name: 'pmx.review', description: 'Start a review pass over the focused nodes.' },
};

export function isAxCommand(name: unknown): name is string {
  return typeof name === 'string' && Object.hasOwn(AX_COMMAND_REGISTRY, name);
}

export function listAxCommands(): PmxAxCommandDescriptor[] {
  return Object.values(AX_COMMAND_REGISTRY);
}

// ── Tool/prompt policy (plan-004 Phase 5) ──────────────────────
// Declarative policy PMX stores and exposes; host adapters READ and enforce it.
// PMX does not mutate host prompts or block tools itself. Default = empty (no
// restrictions) — that is the conservative answer to "how much by default".
/**
 * Scope fence (rail-chrome-v2 design item 4): the region an attached agent
 * may WRITE to — the fenced node set plus `padding` px around its bounding
 * box for new nodes. Reads are never fenced. `null` = unscoped.
 */
export interface PmxAxScopeFence {
  nodeIds: string[];
  padding: number;
}

export const DEFAULT_SCOPE_FENCE_PADDING = 40;

export interface PmxAxPolicy {
  tools: { allowed: string[]; excluded: string[]; approvalRequired: string[] };
  prompt: { systemAppend: string | null; mode: string | null };
  scope: PmxAxScopeFence | null;
  /**
   * Per-agent territories (fleet orchestration): writer key (agentId when the
   * write carries one, else its source label) → fence. Overrides `scope` for
   * that writer; agents without an entry fall under the global fence.
   */
  agentScopes: Record<string, PmxAxScopeFence>;
}

export function createEmptyAxPolicy(): PmxAxPolicy {
  return {
    tools: { allowed: [], excluded: [], approvalRequired: [] },
    prompt: { systemAppend: null, mode: null },
    scope: null,
    agentScopes: {},
  };
}

export function normalizeAxScopeFence(input: unknown): PmxAxScopeFence | null {
  if (!isRecord(input)) return null;
  const nodeIds = normalizeStringArray(input.nodeIds);
  if (nodeIds.length === 0) return null;
  const padding = Number(input.padding);
  return {
    nodeIds,
    padding: Number.isFinite(padding) && padding >= 0 ? Math.min(400, padding) : DEFAULT_SCOPE_FENCE_PADDING,
  };
}

function normalizeStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function normalizeAxPolicy(input: unknown): PmxAxPolicy {
  if (!isRecord(input)) return createEmptyAxPolicy();
  const tools = isRecord(input.tools) ? input.tools : {};
  const prompt = isRecord(input.prompt) ? input.prompt : {};
  return {
    tools: {
      allowed: normalizeStringArray(tools.allowed),
      excluded: normalizeStringArray(tools.excluded),
      approvalRequired: normalizeStringArray(tools.approvalRequired),
    },
    prompt: {
      systemAppend: optionalString(prompt.systemAppend),
      mode: optionalString(prompt.mode),
    },
    scope: normalizeAxScopeFence(input.scope),
    agentScopes: normalizeAxAgentScopes(input.agentScopes),
  };
}

export function normalizeAxAgentScopes(input: unknown): Record<string, PmxAxScopeFence> {
  if (!isRecord(input)) return {};
  const out: Record<string, PmxAxScopeFence> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!key.trim()) continue;
    const fence = normalizeAxScopeFence(value);
    if (fence) out[key.trim()] = fence;
  }
  return out;
}
const AX_EVIDENCE_KINDS = new Set<PmxAxEvidenceKind>([
  'logs',
  'tool-result',
  'screenshot',
  'file',
  'diff',
  'test-output',
]);
const AX_WORK_STATUSES = new Set<PmxAxWorkItemStatus>(['todo', 'in-progress', 'blocked', 'done', 'cancelled']);
const AX_APPROVAL_STATUSES = new Set<PmxAxApprovalStatus>(['pending', 'approved', 'rejected', 'held']);
const AX_REVIEW_KINDS = new Set<PmxAxReviewKind>(['comment', 'finding']);
const AX_REVIEW_SEVERITIES = new Set<PmxAxReviewSeverity>(['info', 'warning', 'error']);
const AX_REVIEW_STATUSES = new Set<PmxAxReviewStatus>(['open', 'resolved', 'dismissed']);
const AX_REVIEW_ANCHORS = new Set<PmxAxReviewAnchorType>(['node', 'file', 'region']);

export function isAxEventKind(value: unknown): value is PmxAxEventKind {
  return typeof value === 'string' && AX_EVENT_KINDS.has(value as PmxAxEventKind);
}

export function isAxEvidenceKind(value: unknown): value is PmxAxEvidenceKind {
  return typeof value === 'string' && AX_EVIDENCE_KINDS.has(value as PmxAxEvidenceKind);
}

function nowIso(): string {
  return new Date().toISOString();
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function boundedRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function axId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyAxFocusState(): PmxAxFocusState {
  return {
    nodeIds: [],
    primaryNodeId: null,
    updatedAt: null,
    source: null,
  };
}

// ── Elicitation (structured human input request) — plan-004 Phase 5 ──

export type PmxAxElicitationStatus = 'pending' | 'answered' | 'cancelled';
const AX_ELICITATION_STATUSES = new Set<PmxAxElicitationStatus>(['pending', 'answered', 'cancelled']);

export const elicitationInput = z
  .object({
    prompt: z.string().min(1),
    fields: z.array(z.string()).optional(),
    choices: z
      .array(z.string().trim().min(1))
      .min(2)
      .refine((labels) => new Set(labels).size === labels.length, 'Choices must be distinct.')
      .optional()
      .describe('Offer a single choice from two or more distinct labels. Use at most one field, default Answer.'),
    nodeIds: z.array(z.string()).optional(),
  })
  .refine(
    (q) => !q.choices || !q.fields?.length || (q.fields.length === 1 && !!q.fields[0]?.trim()),
    'Choices require a single field name or no fields.',
  );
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

export function normalizeAxElicitation(input: unknown, validNodeIds?: Set<string>): PmxAxElicitation | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  const decision = input.choices === undefined ? null : elicitationInput.safeParse(input);
  if (decision && !decision.success) return null;
  return {
    id: input.id,
    prompt: typeof input.prompt === 'string' ? input.prompt : '(input requested)',
    ...(decision && { choices: decision.data.choices }),
    fields: Array.isArray(input.fields) ? input.fields.filter((f): f is string => typeof f === 'string') : [],
    status: AX_ELICITATION_STATUSES.has(input.status as PmxAxElicitationStatus)
      ? (input.status as PmxAxElicitationStatus)
      : 'pending',
    response: isRecord(input.response) ? input.response : null,
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    resolvedAt: normalizeTimestamp(input.resolvedAt),
    source: normalizeSource(input.source),
    requestedBy: normalizeAttribution(input.requestedBy),
    resolvedBy: input.resolvedBy ? normalizeAttribution(input.resolvedBy) : null,
    selfAnswer: input.selfAnswer === true,
  };
}

export function createAxElicitation(
  input: PmxAxElicitationInput,
  source: PmxAxSource | null,
  validNodeIds?: Set<string>,
  requestedBy: ActorAttribution = { actor: 'unknown', source: 'unknown' },
): PmxAxElicitation {
  const parsed = elicitationInput.safeParse(input);
  if (!parsed.success) throw new OperationError(parsed.error.issues[0]!.message);
  return {
    id: axId('elic'),
    prompt: input.prompt,
    ...(parsed.data.choices && { choices: parsed.data.choices }),
    fields: Array.isArray(input.fields) ? input.fields.filter((f) => typeof f === 'string') : [],
    status: 'pending',
    response: null,
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: nowIso(),
    resolvedAt: null,
    source,
    requestedBy,
    resolvedBy: null,
    selfAnswer: false,
  };
}

// ── Mode request (plan/execute/autonomous transition) — plan-004 Phase 5 ──

export type PmxAxMode = 'plan' | 'execute' | 'autonomous';
export type PmxAxModeRequestStatus = 'pending' | 'approved' | 'rejected';
const AX_MODES = new Set<PmxAxMode>(['plan', 'execute', 'autonomous']);
const AX_MODE_REQUEST_STATUSES = new Set<PmxAxModeRequestStatus>(['pending', 'approved', 'rejected']);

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

export function normalizeAxModeRequest(input: unknown, validNodeIds?: Set<string>): PmxAxModeRequest | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  return {
    id: input.id,
    mode: AX_MODES.has(input.mode as PmxAxMode) ? (input.mode as PmxAxMode) : 'execute',
    reason: optionalString(input.reason),
    status: AX_MODE_REQUEST_STATUSES.has(input.status as PmxAxModeRequestStatus)
      ? (input.status as PmxAxModeRequestStatus)
      : 'pending',
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    resolvedAt: normalizeTimestamp(input.resolvedAt),
    resolution: optionalString(input.resolution),
    source: normalizeSource(input.source),
    requestedBy: normalizeAttribution(input.requestedBy),
    resolvedBy: input.resolvedBy ? normalizeAttribution(input.resolvedBy) : null,
    selfAnswer: input.selfAnswer === true,
  };
}

export function createAxModeRequest(
  input: { mode: PmxAxMode; reason?: string | null; nodeIds?: string[] },
  source: PmxAxSource | null,
  validNodeIds?: Set<string>,
  requestedBy: ActorAttribution = { actor: 'unknown', source: 'unknown' },
): PmxAxModeRequest {
  return {
    id: axId('mode'),
    mode: input.mode,
    reason: input.reason ?? null,
    status: 'pending',
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: nowIso(),
    resolvedAt: null,
    resolution: null,
    source,
    requestedBy,
    resolvedBy: null,
    selfAnswer: false,
  };
}

export function createEmptyAxState(): PmxAxState {
  return {
    version: 1,
    focus: createEmptyAxFocusState(),
    workItems: [],
    approvalGates: [],
    reviewAnnotations: [],
    elicitations: [],
    modeRequests: [],
    policy: createEmptyAxPolicy(),
  };
}

export function createEmptyAxHostCapability(): PmxAxHostCapability {
  return {
    host: null,
    canvas: false,
    hooks: false,
    tools: false,
    sessionMessaging: false,
    permissions: false,
    files: false,
    uiPrompts: false,
    reportedAt: null,
    raw: null,
  };
}

export function normalizeAxFocusState(input: unknown, validNodeIds?: Set<string>): PmxAxFocusState {
  if (!isRecord(input)) return createEmptyAxFocusState();
  const nodeIds = normalizeNodeIds(input.nodeIds, validNodeIds);
  const primaryNodeId =
    typeof input.primaryNodeId === 'string' && nodeIds.includes(input.primaryNodeId)
      ? input.primaryNodeId
      : (nodeIds[0] ?? null);
  return {
    nodeIds,
    primaryNodeId,
    updatedAt: normalizeTimestamp(input.updatedAt),
    source: normalizeSource(input.source),
  };
}

// ── Canvas-bound normalizers (drop on missing id) ──────────────────
export function normalizeAxWorkItem(input: unknown, validNodeIds?: Set<string>): PmxAxWorkItem | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  const createdAt = normalizeTimestamp(input.createdAt) ?? nowIso();
  return {
    id: input.id,
    title: typeof input.title === 'string' ? input.title : '(untitled)',
    status: AX_WORK_STATUSES.has(input.status as PmxAxWorkItemStatus) ? (input.status as PmxAxWorkItemStatus) : 'todo',
    detail: optionalString(input.detail),
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt,
    updatedAt: normalizeTimestamp(input.updatedAt) ?? createdAt,
    source: normalizeSource(input.source),
    agentId: optionalString(input.agentId),
  };
}

export function normalizeAxApprovalGate(input: unknown, validNodeIds?: Set<string>): PmxAxApprovalGate | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  return {
    id: input.id,
    title: typeof input.title === 'string' ? input.title : '(approval)',
    detail: optionalString(input.detail),
    action: optionalString(input.action),
    status: AX_APPROVAL_STATUSES.has(input.status as PmxAxApprovalStatus)
      ? (input.status as PmxAxApprovalStatus)
      : 'pending',
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    expiresAt: normalizeTimestamp(input.expiresAt),
    resolvedAt: normalizeTimestamp(input.resolvedAt),
    resolution: optionalString(input.resolution),
    source: normalizeSource(input.source),
    requestedBy: normalizeAttribution(input.requestedBy),
    resolvedBy: input.resolvedBy ? normalizeAttribution(input.resolvedBy) : null,
    selfAnswer: input.selfAnswer === true,
  };
}

export function normalizeAxReviewAnnotation(input: unknown, validNodeIds?: Set<string>): PmxAxReviewAnnotation | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  const createdAt = normalizeTimestamp(input.createdAt) ?? nowIso();
  const anchorType = AX_REVIEW_ANCHORS.has(input.anchorType as PmxAxReviewAnchorType)
    ? (input.anchorType as PmxAxReviewAnchorType)
    : 'node';
  // node anchor pruned to a valid node; if invalid, drop the whole annotation (mirrors focus pruning)
  let nodeId: string | null = null;
  if (anchorType === 'node') {
    if (typeof input.nodeId !== 'string') return null;
    if (validNodeIds && !validNodeIds.has(input.nodeId)) return null;
    nodeId = input.nodeId;
  }
  const region = isRecord(input.region)
    ? {
        ...(typeof input.region.line === 'number' ? { line: input.region.line } : {}),
        ...(typeof input.region.endLine === 'number' ? { endLine: input.region.endLine } : {}),
        ...(typeof input.region.label === 'string' ? { label: input.region.label } : {}),
      }
    : null;
  return {
    id: input.id,
    kind: AX_REVIEW_KINDS.has(input.kind as PmxAxReviewKind) ? (input.kind as PmxAxReviewKind) : 'comment',
    body: typeof input.body === 'string' ? input.body : '',
    severity: AX_REVIEW_SEVERITIES.has(input.severity as PmxAxReviewSeverity)
      ? (input.severity as PmxAxReviewSeverity)
      : 'info',
    status: AX_REVIEW_STATUSES.has(input.status as PmxAxReviewStatus) ? (input.status as PmxAxReviewStatus) : 'open',
    anchorType,
    nodeId,
    file: anchorType === 'file' ? optionalString(input.file) : null,
    region: anchorType === 'region' ? region : null,
    author: optionalString(input.author),
    createdAt,
    updatedAt: normalizeTimestamp(input.updatedAt) ?? createdAt,
    source: normalizeSource(input.source),
  };
}

export function normalizeAxHostCapability(input: unknown): PmxAxHostCapability | null {
  if (!isRecord(input)) return null;
  const caps = isRecord(input.capabilities) ? input.capabilities : input;
  const flag = (v: unknown): boolean => v === true;
  return {
    host: optionalString(input.host),
    canvas: flag(caps.canvas),
    hooks: flag(caps.hooks),
    tools: flag(caps.tools),
    sessionMessaging: flag(caps.sessionMessaging),
    permissions: flag(caps.permissions),
    files: flag(caps.files),
    uiPrompts: flag(caps.uiPrompts),
    reportedAt: normalizeTimestamp(input.reportedAt),
    raw: boundedRecord(input.raw),
  };
}

// ── Timeline normalizers (DB row parse; node ids kept as recorded) ──
export function normalizeAxEvent(input: unknown): PmxAxEvent | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  const kind = AX_EVENT_KINDS.has(input.kind as PmxAxEventKind) ? (input.kind as PmxAxEventKind) : null;
  if (!kind) return null;
  return {
    id: input.id,
    seq: typeof input.seq === 'number' ? input.seq : 0,
    kind,
    summary: typeof input.summary === 'string' ? input.summary : '',
    detail: optionalString(input.detail),
    nodeIds: normalizeNodeIds(input.nodeIds),
    data: boundedRecord(input.data),
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    source: normalizeSource(input.source),
    agentId: optionalString(input.agentId),
  };
}

export function normalizeAxEvidence(input: unknown): PmxAxEvidence | null {
  if (!isRecord(input) || typeof input.id !== 'string') return null;
  const kind = AX_EVIDENCE_KINDS.has(input.kind as PmxAxEvidenceKind) ? (input.kind as PmxAxEvidenceKind) : null;
  if (!kind) return null;
  return {
    id: input.id,
    seq: typeof input.seq === 'number' ? input.seq : 0,
    kind,
    title: typeof input.title === 'string' ? input.title : '',
    body: typeof input.body === 'string' ? input.body : null,
    ref: optionalString(input.ref),
    nodeIds: normalizeNodeIds(input.nodeIds),
    data: boundedRecord(input.data),
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    source: normalizeSource(input.source),
  };
}

export function normalizeAxSteeringMessage(input: unknown): PmxAxSteeringMessage | null {
  if (!isRecord(input) || typeof input.id !== 'string' || typeof input.message !== 'string') return null;
  return {
    id: input.id,
    seq: typeof input.seq === 'number' ? input.seq : 0,
    message: input.message,
    delivered: input.delivered === true,
    createdAt: normalizeTimestamp(input.createdAt) ?? nowIso(),
    source: normalizeSource(input.source),
    agentId: optionalString(input.agentId),
    target: optionalString(input.target),
  };
}

// ── Factories ──────────────────────────────────────────────────────
export function createAxWorkItem(
  input: {
    title: string;
    status?: PmxAxWorkItemStatus;
    detail?: string | null;
    nodeIds?: string[];
    agentId?: string | null;
  },
  source: PmxAxSource | null,
  validNodeIds?: Set<string>,
): PmxAxWorkItem {
  const now = nowIso();
  return {
    id: axId('work'),
    title: input.title,
    status: input.status ?? 'todo',
    detail: input.detail ?? null,
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: now,
    updatedAt: now,
    source,
    agentId: input.agentId ?? null,
  };
}

export function createAxApprovalGate(
  input: { title: string; detail?: string | null; action?: string | null; nodeIds?: string[]; ttlMs?: number },
  source: PmxAxSource | null,
  validNodeIds?: Set<string>,
  requestedBy: ActorAttribution = { actor: 'unknown', source: 'unknown' },
): PmxAxApprovalGate {
  const created = Date.now();
  return {
    id: axId('appr'),
    title: input.title,
    detail: input.detail ?? null,
    action: input.action ?? null,
    status: 'pending',
    nodeIds: normalizeNodeIds(input.nodeIds, validNodeIds),
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(created + clampGateTtlMs(input.ttlMs, defaultGateTtlMs())).toISOString(),
    resolvedAt: null,
    resolution: null,
    source,
    requestedBy,
    resolvedBy: null,
    selfAnswer: false,
  };
}

/** Server default for a gate's TTL: `PMX_CANVAS_GATE_TTL_MS`, else five minutes. */
export function defaultGateTtlMs(): number {
  return clampGateTtlMs(process.env.PMX_CANVAS_GATE_TTL_MS, DEFAULT_GATE_TTL_MS);
}

export function createAxReviewAnnotation(
  input: {
    body: string;
    kind?: PmxAxReviewKind;
    severity?: PmxAxReviewSeverity;
    anchorType?: PmxAxReviewAnchorType;
    nodeId?: string | null;
    file?: string | null;
    region?: PmxAxReviewRegion | null;
    author?: string | null;
  },
  source: PmxAxSource | null,
): PmxAxReviewAnnotation {
  const now = nowIso();
  // Mirror addReviewAnnotation's context-aware default so a body-only annotation
  // (no anchorType, no nodeId) becomes an unanchored note instead of a node anchor.
  const anchorType = input.anchorType ?? (typeof input.nodeId === 'string' && input.nodeId ? 'node' : 'file');
  return {
    id: axId('rev'),
    kind: input.kind ?? 'comment',
    body: input.body,
    severity: input.severity ?? 'info',
    status: 'open',
    anchorType,
    nodeId: anchorType === 'node' ? (input.nodeId ?? null) : null,
    file: anchorType === 'file' ? (input.file ?? null) : null,
    region: anchorType === 'region' ? (input.region ?? null) : null,
    author: input.author ?? null,
    createdAt: now,
    updatedAt: now,
    source,
  };
}

export function createAxEvent(
  input: {
    kind: PmxAxEventKind;
    summary: string;
    detail?: string | null;
    nodeIds?: string[];
    data?: Record<string, unknown> | null;
  },
  source: PmxAxSource | null,
  agentId: string | null = null,
): Omit<PmxAxEvent, 'seq'> {
  return {
    id: axId('evt'),
    kind: input.kind,
    summary: input.summary,
    detail: input.detail ?? null,
    nodeIds: normalizeNodeIds(input.nodeIds),
    data: input.data ?? null,
    createdAt: nowIso(),
    source,
    agentId,
  };
}

export function createAxEvidence(
  input: {
    kind: PmxAxEvidenceKind;
    title: string;
    body?: string | null;
    ref?: string | null;
    nodeIds?: string[];
    data?: Record<string, unknown> | null;
  },
  source: PmxAxSource | null,
): Omit<PmxAxEvidence, 'seq'> {
  return {
    id: axId('evd'),
    kind: input.kind,
    title: input.title,
    body: input.body ?? null,
    ref: input.ref ?? null,
    nodeIds: normalizeNodeIds(input.nodeIds),
    data: input.data ?? null,
    createdAt: nowIso(),
    source,
  };
}

export function createAxSteeringMessage(
  message: string,
  source: PmxAxSource | null,
  agentId: string | null = null,
  target: string | null = null,
): Omit<PmxAxSteeringMessage, 'seq'> {
  return {
    id: axId('steer'),
    message,
    delivered: false,
    createdAt: nowIso(),
    source,
    agentId,
    target,
  };
}

export function normalizeAxState(input: unknown, validNodeIds?: Set<string>): PmxAxState {
  if (!isRecord(input)) return createEmptyAxState();
  return {
    version: 1,
    focus: normalizeAxFocusState(input.focus, validNodeIds),
    workItems: Array.isArray(input.workItems)
      ? input.workItems.map((w) => normalizeAxWorkItem(w, validNodeIds)).filter((w): w is PmxAxWorkItem => w !== null)
      : [],
    approvalGates: Array.isArray(input.approvalGates)
      ? input.approvalGates
          .map((g) => normalizeAxApprovalGate(g, validNodeIds))
          .filter((g): g is PmxAxApprovalGate => g !== null)
      : [],
    reviewAnnotations: Array.isArray(input.reviewAnnotations)
      ? input.reviewAnnotations
          .map((r) => normalizeAxReviewAnnotation(r, validNodeIds))
          .filter((r): r is PmxAxReviewAnnotation => r !== null)
      : [],
    elicitations: Array.isArray(input.elicitations)
      ? input.elicitations
          .map((e) => normalizeAxElicitation(e, validNodeIds))
          .filter((e): e is PmxAxElicitation => e !== null)
      : [],
    modeRequests: Array.isArray(input.modeRequests)
      ? input.modeRequests
          .map((m) => normalizeAxModeRequest(m, validNodeIds))
          .filter((m): m is PmxAxModeRequest => m !== null)
      : [],
    policy: normalizeAxPolicy(input.policy),
  };
}

export function buildAxContext(input: {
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
}): PmxAxContext {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    surface: {
      nodeCount: input.layout.nodes.length,
      edgeCount: input.layout.edges.length,
    },
    delivery: input.delivery,
    pinned: input.pinned,
    focus: {
      ...input.focus,
      nodes: input.focusNodes,
    },
    workItems: input.workItems,
    approvalGates: input.approvalGates,
    reviewAnnotations: input.reviewAnnotations,
    humanAnnotations: input.humanAnnotations,
    elicitations: input.elicitations,
    modeRequests: input.modeRequests,
    policy: input.policy,
    timeline: input.timeline,
    host: input.host,
  };
}

export function nodeSetFromLayout(nodes: CanvasNodeState[]): Set<string> {
  return new Set(nodes.map((node) => node.id));
}
