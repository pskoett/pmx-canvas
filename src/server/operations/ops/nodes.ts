/**
 * Slice 1 operations (plan-005): node.add / node.get / node.update /
 * node.remove / layout.get — plus the shared cores the SDK wraps directly
 * (`createBasicCanvasNode`, `buildNodePatch`, `removeNodeCore`) and the
 * shared helpers that used to live in server.ts / mcp/server.ts
 * (buildNodeResponse, geometry resolvers, group-children helpers,
 * closeNodeAppSession, MCP payload formatters).
 *
 * This module must never import server.ts or index.ts.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { appCommand } from '../../../shared/card-app.js';
import { embeddedRaster } from '../../../shared/canvas-node-kind.js';
import { canvasState, type CanvasLayout, type CanvasNodeState } from '../../canvas-state.js';
import { beginLayoutUpdate } from '../../canvas-layout-events.js';
import {
  addCanvasNode,
  buildImageNodeData,
  createCanvasGroup,
  storedCreationTarget,
  buildStructuredNodeUpdate,
  hasStructuredNodeUpdateFields,
  hasTraceNodeDataFields,
  mergeTraceNodeDataFields,
  refreshCanvasWebpageNode,
  removeCanvasNode,
  resolveHtmlContent,
  scheduleCodeGraphRecompute,
  MARKDOWN_NODE_DEFAULT_SIZE,
  MCP_APP_NODE_DEFAULT_SIZE,
  IMAGE_NODE_DEFAULT_SIZE,
  LEDGER_NODE_DEFAULT_SIZE,
  type CanvasSizeAdjustment,
} from '../../canvas-operations.js';
import { resolveCreateGeometry, resolvePatchGeometry, validateCanvasNodePatch } from '../../canvas-geometry.js';
import { normalizeNodeAxCapabilities } from '../../ax-interaction.js';
import { isWorkCardState } from '../../../shared/ax-kinds.js';
import { applyFileContentToNodeData, readFileNodeContent } from '../../file-content.js';
import { resolveWorkspaceArtifactPath } from '../../canvas-assets.js';
import { unwatchFileForNode, watchFileForNode } from '../../file-watcher.js';
import {
  buildHtmlPrimitive,
  getHtmlPrimitiveDescriptor,
  getHtmlPrimitiveSemanticMetadata,
  isHtmlPrimitiveKind,
} from '../../html-primitives.js';
import { closeMcpAppSession } from '../../mcp-app-runtime.js';
import {
  buildCanvasSummary,
  type SerializedCanvasNode,
  serializeCanvasLayout,
  serializeCanvasLayoutForAgent,
  serializeCanvasLayoutWithBlobSummaries,
  serializeCanvasNode,
  serializeCanvasNodeForAgent,
  serializeCanvasNodeWithBlobSummaries,
  summarizeCanvasAnnotationForContext,
} from '../../canvas-serialization.js';
import { WEBPAGE_NODE_DEFAULT_SIZE, normalizeWebpageUrl } from '../../webpage-node.js';
import { defineOperation, OperationError, type Operation, type OperationContext } from '../types.js';
import { readTargetBoard } from './boards.js';
import { lifecycleQualification } from '../../lifecycle-status.js';

// ── Node types ────────────────────────────────────────────────
// Single definition site for the basic node-type list: drives the HTTP type
// guard (formerly the VALID_NODE_TYPES Set in server.ts), the error message,
// and the MCP type enum.
export const NODE_TYPES = [
  'markdown',
  'board',
  'status',
  'context',
  'ledger',
  'trace',
  'file',
  'diff',
  'mermaid',
  'image',
  'mcp-app',
  'webpage',
  'html',
  'group',
] as const;

const NODE_TYPE_SET = new Set<string>(NODE_TYPES);

/** Per-type default node frame size (formerly copy-pasted ladders). */
export function defaultNodeSize(type: string): { width: number; height: number } {
  switch (type) {
    case 'webpage':
      return WEBPAGE_NODE_DEFAULT_SIZE;
    case 'html':
      return { width: 720, height: 640 };
    case 'file':
      // Code preview needs real width and enough height for the header bar +
      // a useful snippet — the generic default rendered as a content-less bar
      // (0.4.4 portal feedback).
      return { width: 520, height: 360 };
    case 'diff':
      return { width: 640, height: 420 };
    case 'mermaid':
      return { width: 640, height: 460 };
    case 'markdown':
      return MARKDOWN_NODE_DEFAULT_SIZE;
    case 'board':
      return { width: 360, height: 160 };
    case 'mcp-app':
      return MCP_APP_NODE_DEFAULT_SIZE;
    case 'image':
      return IMAGE_NODE_DEFAULT_SIZE;
    case 'ledger':
      return LEDGER_NODE_DEFAULT_SIZE;
    default:
      return { width: 360, height: 200 };
  }
}

// ── Shared helpers (moved from server.ts) ─────────────────────

/** Parent traversal in a relative path, using the path implementation's separator. */
export function isParentTraversal(path: string, separator: string): boolean {
  return path === '..' || path.startsWith(`..${separator}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function pickFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function getRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

export function pickPositiveNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = pickFiniteNumber(record, key);
  return value !== undefined && value > 0 ? value : undefined;
}

type StringListField = { value?: string[]; error?: string };

function parseStringListField(field: string, value: unknown): StringListField {
  if (value === undefined) return {};
  if (!Array.isArray(value)) return { error: `"${field}" must be an array of node IDs.` };
  const invalid = value.find((item) => typeof item !== 'string' || item.trim().length === 0);
  if (invalid !== undefined) return { error: `"${field}" must contain only non-empty node IDs.` };
  return { value };
}

function pickGroupChildIds(body: Record<string, unknown>): StringListField {
  if ('children' in body) return parseStringListField('children', body.children);
  if ('childIds' in body) return parseStringListField('childIds', body.childIds);
  const data = isRecord(body.data) ? body.data : undefined;
  return data && 'children' in data ? parseStringListField('data.children', data.children) : {};
}

export function groupChildrenForCreate(body: Record<string, unknown>): string[] {
  const childList = pickGroupChildIds(body);
  if (childList.error) throw new OperationError(`Cannot create group: ${childList.error}`);
  return childList.value ?? [];
}

function validateGroupChildIds(groupId: string, childIds: string[]): string | null {
  const missingChildIds = childIds.filter((id) => !canvasState.getNode(id));
  if (missingChildIds.length > 0) {
    return `Missing child node ID${missingChildIds.length === 1 ? '' : 's'}: ${missingChildIds.join(', ')}.`;
  }
  const invalidChildIds = childIds.filter((id) => {
    const node = canvasState.getNode(id);
    return id === groupId || node?.type === 'group';
  });
  if (invalidChildIds.length > 0) {
    return `Invalid group child ID${invalidChildIds.length === 1 ? '' : 's'}: ${invalidChildIds.join(', ')}.`;
  }
  return null;
}

export function setGroupChildrenFromApi(groupId: string, childIds: string[]): boolean {
  return canvasState.groupNodes(groupId, childIds, { preservePositions: true, replace: true });
}

export function nodeAppSessionId(node: CanvasNodeState | undefined): string | null {
  if (!node || node.type !== 'mcp-app') return null;
  const sessionId = node.data.appSessionId;
  return typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId : null;
}

export function closeNodeAppSession(node: CanvasNodeState | undefined): void {
  const sessionId = nodeAppSessionId(node);
  if (sessionId) closeMcpAppSession(sessionId);
}

export function buildNodeResponse(node: CanvasNodeState): Record<string, unknown> {
  const serialized = serializeCanvasNode(node);
  return {
    ok: true,
    node: serialized,
    ...serialized,
    // `nodeId` aliases `id` so HTTP/CLI node-create responses match the MCP
    // createdNodePayload — agents using either key (or a cached schema) work.
    nodeId: node.id,
  };
}

function withContextPinReadState(node: CanvasNodeState): CanvasNodeState {
  return {
    ...node,
    pinned: node.pinned || canvasState.contextPinnedNodeIds.has(node.id),
  };
}

function withContextPinLayoutReadState(layout: CanvasLayout): CanvasLayout {
  return {
    ...layout,
    nodes: layout.nodes.map(withContextPinReadState),
  };
}

// ── MCP payload formatters (moved from mcp/server.ts) ─────────

export function wantsFullPayload(input: Record<string, unknown> = {}): boolean {
  return input.full === true || input.verbose === true || input.includeData === true;
}

export function compactNodePayload(node: CanvasNodeState | undefined): Record<string, unknown> | null {
  if (!node) return null;
  const serialized = serializeCanvasNode(node);
  return {
    id: serialized.id,
    type: serialized.type,
    kind: serialized.kind,
    title: serialized.title,
    content: serialized.content,
    position: serialized.position,
    size: serialized.size,
    pinned: serialized.pinned,
    collapsed: serialized.collapsed,
    provenance: serialized.provenance,
  };
}

export function compactLayoutPayload(layout: CanvasLayout, pinnedIds: string[]): Record<string, unknown> {
  return {
    ...(layout.boardContext ? { boardContext: layout.boardContext } : {}),
    summary: buildCanvasSummary(layout, new Set(pinnedIds)),
    viewport: layout.viewport,
    annotations: (layout.annotations ?? []).map((annotation) =>
      summarizeCanvasAnnotationForContext(annotation, layout.nodes),
    ),
    nodes: layout.nodes
      .map((node) => compactNodePayload(node))
      .filter((node): node is Record<string, unknown> => node !== null),
    edges: layout.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      ...(edge.toBoardId !== undefined ? { toBoardId: edge.toBoardId } : {}),
      type: edge.type,
      ...(edge.label ? { label: edge.label } : {}),
      ...(edge.style ? { style: edge.style } : {}),
      ...(edge.animated !== undefined ? { animated: edge.animated } : {}),
    })),
  };
}

export function agentSafeFullLayoutPayload(layout: CanvasLayout): Record<string, unknown> {
  return {
    ...serializeCanvasLayoutForAgent(layout),
    annotations: (layout.annotations ?? []).map((annotation) =>
      summarizeCanvasAnnotationForContext(annotation, layout.nodes),
    ),
  };
}

/**
 * Node-create/update MCP payload: exposes both `id` and a `nodeId` alias so
 * agents using either key (or a cached schema) work — matching the
 * external-app responses that already return both.
 */
export function createdNodePayloadFromNode(
  node: CanvasNodeState,
  options: Record<string, unknown> = {},
  extras: Record<string, unknown> = {},
): Record<string, unknown> {
  if (!wantsFullPayload(options)) {
    return { ok: true, node: compactNodePayload(node), id: node.id, nodeId: node.id, ...extras };
  }
  const serialized = serializeCanvasNodeForAgent(node);
  return { ok: true, node: serialized, ...serialized, nodeId: node.id, ...extras };
}

// ── Operation cores (the SDK wraps these directly) ────────────

function validateWorkCardData(data: Record<string, unknown> | undefined): void {
  if (!data || data.workState === undefined) return;
  if (!isWorkCardState(data.workState))
    throw new OperationError('workState must be todo, in-progress, blocked, done or cancelled.');
  if (data.detail !== undefined && typeof data.detail !== 'string')
    throw new OperationError('Work card detail must be a string.');
  if (
    data.progress !== undefined &&
    data.progress !== null &&
    (typeof data.progress !== 'number' || !Number.isFinite(data.progress) || data.progress < 0 || data.progress > 100)
  ) {
    throw new OperationError('Work card progress must be a number from 0 to 100, or null to clear it.');
  }
}

function validateMermaidInput(body: Record<string, unknown>): void {
  const data = isRecord(body.data) ? body.data : undefined;
  for (const source of [body.content, data?.content]) {
    if (source !== undefined && typeof source !== 'string')
      throw new OperationError('Mermaid content must be a string.');
  }
  if (data?.fit !== undefined && data.fit !== 'contain' && data.fit !== 'none') {
    throw new OperationError('Mermaid data.fit must be "contain" or "none".');
  }
}

/**
 * Create a basic (non-webpage / non-group / non-primitive) node. Union of the
 * legacy handleCanvasAddNode generic branch; the SDK passes fileMode 'path',
 * the HTTP/MCP operation passes fileMode 'auto'.
 */
export function createBasicCanvasNode(
  body: Record<string, unknown>,
  options: { fileMode: 'auto' | 'path'; prepareOnlyNodes?: CanvasNodeState[] },
): { node: CanvasNodeState; needsCodeGraphRecompute: boolean; sizeAdjustment?: CanvasSizeAdjustment } {
  const type = typeof body.type === 'string' ? body.type : '';
  const extraData = isRecord(body.data) ? body.data : undefined;
  // Box validates its self-contained content document in prepareBoardEdit.
  if (type === 'mcp-app' && !canvasState.boardWriter) {
    const source = extraData?.mode === 'ext-app' ? extraData.html : extraData?.url;
    if (typeof source !== 'string' || !source.trim()) {
      throw new OperationError(
        'MCP apps require data.url or data.mode="ext-app" with data.html. For live apps, use canvas_app (action:"open-mcp-app").',
      );
    }
  }
  if (type === 'status' && extraData?.workItemId !== undefined) {
    if (body.boardId !== undefined || options.prepareOnlyNodes)
      throw new OperationError('Live work cards must be created on the active board.');
    const owner = extraData.workItemBoardId ?? canvasState.activeBoardId;
    if (
      typeof extraData.workItemId !== 'string' ||
      (owner !== null && typeof owner !== 'string') ||
      !(owner === null ? canvasState.getWorkItems() : canvasState.getWorkItemsOnBoard(owner)).some(
        (item) => item.id === extraData.workItemId,
      )
    )
      throw new OperationError('Live work card requires an existing work item on its owning board.');
    if (
      ['title', 'content'].some((key) => body[key] !== undefined) ||
      [
        'title',
        'content',
        'workState',
        'detail',
        'progress',
        'axWorkStatus',
        'liveWorkAvailable',
        'liveWorkSource',
      ].some((key) => key in extraData)
    )
      throw new OperationError('Live work card fields are read-only; update the work item instead.');
  }
  if (type === 'status') validateWorkCardData(extraData);
  if (type === 'mermaid') validateMermaidInput(body);
  if (
    extraData &&
    ('attachmentId' in extraData || (isRecord(extraData.source) && 'attachmentId' in extraData.source))
  ) {
    throw new OperationError('Attachment identity and import provenance are server-managed.');
  }
  if (type === 'html') {
    if ('html' in body && typeof body.html !== 'string') {
      throw new OperationError('HTML node field "html" must be a string.');
    }
    if (extraData && 'html' in extraData && typeof extraData.html !== 'string') {
      throw new OperationError('HTML node field "data.html" must be a string.');
    }
  }
  // Loud rejection of the two dead-field traps (gauntlet, 2026-08-27): these
  // names read as if they work, were dropped silently, and the node rendered
  // empty. The canonical create field is `content` for every type.
  if (body.src !== undefined) {
    throw new OperationError(
      type === 'image'
        ? 'Unknown field "src" — pass the image source (path, URL, or data: URI) as `content`.'
        : 'Unknown field "src" — node content lives in `content`.',
    );
  }
  if (body.path !== undefined && type !== 'image') {
    throw new OperationError(
      type === 'file'
        ? 'Unknown field "path" for file nodes — pass the workspace path as `content`.'
        : '"path" is only an image-node compatibility alias — use `content`.',
    );
  }
  // Docking was removed in 0.5.0 — a create that still sends it silently
  // succeeded and read as "docking works" (0.5.0 Copilot report, PASS-ish).
  if (body.dockPosition !== undefined) {
    throw new OperationError(
      'Unknown field "dockPosition" — docking was removed in 0.5.0; use `position` and `pinned`.',
    );
  }
  const content =
    type === 'image' && typeof body.path === 'string' && typeof body.content !== 'string' ? body.path : body.content;
  // For html nodes, accept top-level `html` AND `axCapabilities` and merge into data
  // so callers can POST { type: 'html', title, html, axCapabilities } without nesting
  // under `data` (report #53 — transport parity with MCP canvas_add_html_node). A
  // top-level value overrides the same key under `data` (mirrors the `html` precedence).
  const topAxCapabilities = type === 'html' ? normalizeNodeAxCapabilities(body.axCapabilities) : null;
  const htmlMergedData =
    type === 'html'
      ? {
          ...(extraData ?? {}),
          ...(typeof body.html === 'string' ? { html: resolveHtmlContent(body.html) } : {}),
          ...(typeof body.summary === 'string' ? { summary: body.summary } : {}),
          ...(typeof body.agentSummary === 'string' ? { agentSummary: body.agentSummary } : {}),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          ...(body.presentation === true ? { presentation: true } : {}),
          ...(Array.isArray(body.slideTitles) ? { slideTitles: body.slideTitles } : {}),
          ...(Array.isArray(body.embeddedNodeIds) ? { embeddedNodeIds: body.embeddedNodeIds } : {}),
          ...(Array.isArray(body.embeddedUrls) ? { embeddedUrls: body.embeddedUrls } : {}),
          ...(topAxCapabilities ? { axCapabilities: topAxCapabilities } : {}),
        }
      : extraData;
  const geometry = resolveCreateGeometry(body);
  const defaults = defaultNodeSize(type);
  try {
    const { node, needsCodeGraphRecompute, sizeAdjustment } = addCanvasNode({
      type: type as CanvasNodeState['type'],
      ...(typeof body.title === 'string'
        ? { title: body.title }
        : // Untitled file nodes get the filename — otherwise the title bar
          // reads as a bare "FILE" chip with nothing identifying the file.
          type === 'file' && typeof content === 'string' && content.trim()
          ? // Separator-agnostic: Windows paths use backslashes (0.3.2's
            // basename fix class — a '/'-only split makes the whole path
            // the title there).
            { title: content.trim().split(/[\\/]/).pop() }
          : {}),
      ...(typeof content === 'string' ? { content } : {}),
      ...(htmlMergedData && Object.keys(htmlMergedData).length > 0 ? { data: htmlMergedData } : {}),
      ...(type === 'status' && typeof extraData?.workItemId === 'string'
        ? { data: { ...extraData, workItemBoardId: extraData.workItemBoardId ?? canvasState.activeBoardId } }
        : {}),
      ...(type === 'trace' && typeof body.toolName === 'string' ? { toolName: body.toolName } : {}),
      ...(type === 'trace' && typeof body.category === 'string' ? { category: body.category } : {}),
      ...(type === 'trace' && typeof body.status === 'string' ? { status: body.status } : {}),
      ...(type === 'trace' && typeof body.duration === 'string' ? { duration: body.duration } : {}),
      ...(type === 'trace' && typeof body.resultSummary === 'string' ? { resultSummary: body.resultSummary } : {}),
      ...(type === 'trace' && typeof body.error === 'string' ? { error: body.error } : {}),
      ...(body.strictSize === true ? { strictSize: true } : {}),
      ...geometry,
      defaultWidth: defaults.width,
      defaultHeight: defaults.height,
      fileMode: options.fileMode,
      prepareOnlyNodes: options.prepareOnlyNodes,
    });
    return { node, needsCodeGraphRecompute, ...(sizeAdjustment ? { sizeAdjustment } : {}) };
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Build a node patch with the full HTTP superset semantics (webpage
 * titleSource, html top-level fields, axCapabilities merge, group children,
 * structured spec/graph updates, trace fields). Throws OperationError on
 * validation failures. The SDK's updateNode delegates here.
 */
export function buildNodePatch(
  existing: CanvasNodeState,
  body: Record<string, unknown>,
): { patch: Partial<CanvasNodeState>; groupChildIds?: string[] } {
  if (body.type !== undefined && body.type !== existing.type) throw new OperationError('Node type is immutable.');
  if (existing.type === 'mermaid') validateMermaidInput(body);
  if (existing.type === 'status') {
    const data = isRecord(body.data) ? body.data : {};
    if (
      'workItemId' in data ||
      'workItemBoardId' in data ||
      (typeof existing.data.workItemId === 'string' &&
        (body.title !== undefined ||
          body.content !== undefined ||
          [
            'title',
            'content',
            'workState',
            'detail',
            'progress',
            'axWorkStatus',
            'liveWorkAvailable',
            'liveWorkSource',
          ].some((key) => key in data)))
    ) {
      throw new OperationError('Live work cards are read-only; create a presentation or update the work item instead.');
    }
  }
  if (
    existing.type === 'file' &&
    typeof existing.data.attachmentId === 'string' &&
    (body.path !== undefined || body.content !== undefined)
  ) {
    throw new OperationError('Attached file nodes cannot be repointed or changed into disk-backed files.');
  }
  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    const data = body.data as Record<string, unknown>;
    if (existing.type === 'json-render' || existing.type === 'graph') {
      // Keep the raw metadata merge from overwriting the normalized spec or its server-owned version.
      const { spec, specVersion: _version, ...metadata } = data;
      if (spec !== undefined && body.spec !== undefined) {
        throw new OperationError('Pass either spec or data.spec, not both.');
      }
      body = { ...body, data: metadata, ...(spec !== undefined ? { spec } : {}) };
    }
    if (Object.hasOwn(data, 'lifecycleOverride'))
      throw new OperationError('Update lifecycle overrides through node.lifecycle-set, not a content patch.');
    const source = data.source;
    const importedSource = source && typeof source === 'object' && 'attachmentId' in source;
    const attachedFileContent =
      existing.type === 'file' &&
      typeof existing.data.attachmentId === 'string' &&
      ('path' in data || 'content' in data || 'fileContent' in data);
    if ('attachmentId' in data || importedSource || attachedFileContent)
      throw new OperationError('Attachment identity and import provenance are immutable.');
  }
  // Same dead-field traps as create (gauntlet, 2026-08-27): reject loudly
  // instead of dropping — and note that patching `content` on a file node
  // updates the FILE CONTENT snapshot, it does not re-point the node.
  if (body.src !== undefined) {
    throw new OperationError('Unknown field "src" — update the image source via `content`.');
  }
  if (body.dockPosition !== undefined) {
    throw new OperationError(
      'Unknown field "dockPosition" — docking was removed in 0.5.0; use `position` and `pinned`.',
    );
  }
  if (body.path !== undefined && existing.type !== 'image') {
    if (existing.type === 'file') {
      // Repoint: `path` on a file-node patch moves the node to another file
      // (content re-read, watcher rewired) while keeping its edges and pins.
      if (typeof body.path !== 'string' || !body.path.trim()) {
        throw new OperationError('File node "path" must be a non-empty string.');
      }
    } else {
      throw new OperationError('"path" is only an image-node compatibility alias — use `content`.');
    }
  }
  const groupChildList = existing.type === 'group' ? pickGroupChildIds(body) : {};
  if (groupChildList.error) throw new OperationError(`Cannot update group: ${groupChildList.error}`);
  const groupChildIds = groupChildList.value;
  if (groupChildIds !== undefined) {
    const childError = validateGroupChildIds(existing.id, groupChildIds);
    if (childError) throw new OperationError(`Cannot update group: ${childError}`);
  }
  const patch: Record<string, unknown> = resolvePatchGeometry(body, existing);
  if (body.collapsed !== undefined) patch.collapsed = body.collapsed;
  if (body.pinned !== undefined) patch.pinned = Boolean(body.pinned);
  if (hasStructuredNodeUpdateFields(body)) {
    try {
      patch.data = buildStructuredNodeUpdate(existing, body).data;
    } catch (error) {
      throw new OperationError(error instanceof Error ? error.message : String(error));
    }
  } else if (
    body.title !== undefined ||
    body.content !== undefined ||
    (existing.type === 'webpage' && body.url !== undefined) ||
    body.data ||
    typeof body.arrangeLocked === 'boolean' ||
    typeof body.strictSize === 'boolean' ||
    (existing.type === 'trace' && hasTraceNodeDataFields(body)) ||
    (existing.type === 'html' && body.html !== undefined) ||
    ((existing.type === 'file' || existing.type === 'image') && body.path !== undefined) ||
    body.axCapabilities !== undefined
  ) {
    const data = { ...existing.data };
    if (existing.type === 'file' && typeof body.path === 'string') data.path = body.path.trim();
    if (body.title !== undefined) {
      data.title = String(body.title);
      if (existing.type === 'webpage') {
        data.titleSource = 'user';
      }
    }
    if (body.content !== undefined && existing.type !== 'image') data.content = String(body.content);
    if (typeof body.arrangeLocked === 'boolean') data.arrangeLocked = body.arrangeLocked;
    if (typeof body.strictSize === 'boolean') data.strictSize = body.strictSize;
    // Merge extra data fields (for status, context, ledger, trace nodes)
    if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
      Object.assign(data, body.data as Record<string, unknown>);
      if (groupChildIds) data.children = existing.data.children;
    }
    if (existing.type === 'image') {
      const incoming = isRecord(body.data) ? body.data : {};
      const source = [body.content, body.path, incoming.src, incoming.path].find((value) => value !== undefined);
      if (source !== undefined) {
        if (typeof source !== 'string' || !source.trim())
          throw new OperationError('Expected a non-empty image source.');
        delete data.content;
        delete data.path;
        delete data.mimeType;
        delete data.provenance;
        try {
          const image = buildImageNodeData({ type: 'image', content: source });
          Object.assign(data, image, { title: data.title ?? image.title });
        } catch (error) {
          throw new OperationError(error instanceof Error ? error.message : String(error));
        }
      }
    }
    // Report #53: accept top-level `html` on PATCH too (top-level overrides the
    // `data.*` merge above — matches POST + MCP parity).
    if (existing.type === 'html' && body.html !== undefined) {
      if (typeof body.html !== 'string') {
        throw new OperationError('HTML node field "html" must be a string.');
      }
      data.html = resolveHtmlContent(body.html);
    }
    // Top-level `axCapabilities` merges into node data for any node type (the
    // legacy MCP canvas_update_node behavior; the html-only HTTP special case
    // is generalized here). Capabilities are clamped to the node-type ceiling
    // at interaction time.
    const patchAxCapabilities = normalizeNodeAxCapabilities(body.axCapabilities);
    if (patchAxCapabilities) data.axCapabilities = patchAxCapabilities;
    if (existing.type === 'webpage') {
      const nextUrl =
        typeof body.url === 'string'
          ? body.url
          : typeof (body.data as Record<string, unknown> | undefined)?.url === 'string'
            ? ((body.data as Record<string, unknown>).url as string)
            : undefined;
      if (typeof nextUrl === 'string') {
        try {
          data.url = normalizeWebpageUrl(nextUrl);
        } catch (error) {
          throw new OperationError(error instanceof Error ? error.message : 'Invalid webpage URL.');
        }
        if (data.url !== existing.data.url) {
          const incoming = isRecord(body.data) ? body.data : {};
          for (const key of [
            'pageTitle',
            'description',
            'imageUrl',
            'content',
            'excerpt',
            'fetchedAt',
            'statusCode',
            'contentType',
            'frameBlocked',
            'frameBlockedReason',
            'error',
          ]) {
            if (!(key in incoming)) delete data[key];
          }
          data.status = incoming.status ?? 'idle';
          if (data.titleSource !== 'user') data.title = incoming.pageTitle ?? data.url;
        }
      }
    }
    patch.data = existing.type === 'trace' ? mergeTraceNodeDataFields(data, body) : data;
  }
  if (existing.type === 'status' && isRecord(patch.data)) validateWorkCardData(patch.data);
  const error = validateCanvasNodePatch({
    ...(patch.position ? { position: patch.position as { x: number; y: number } } : {}),
    ...(patch.size ? { size: patch.size as { width: number; height: number } } : {}),
  });
  if (error) throw new OperationError(error);
  return {
    patch: patch as Partial<CanvasNodeState>,
    ...(groupChildIds !== undefined ? { groupChildIds } : {}),
  };
}

function nodeForRemoval(id: string, expectedContentRevision?: number) {
  const existing = canvasState.getNode(id);
  if (!existing && canvasState.boardWriter) throw new OperationError('Card no longer exists.', 409);
  if (
    expectedContentRevision !== undefined &&
    (!existing || expectedContentRevision !== (existing.contentRevision ?? 0))
  )
    throw new OperationError('This node changed. Refresh before removing it.', 409);
  if (!existing) throw new OperationError(`Node "${id}" not found.`, 404);
  return existing;
}

/** Remove a node (closing any mcp-app session) only after checking the revision. */
export function removeNodeCore(id: string, expectedContentRevision?: number): { needsCodeGraphRecompute: boolean } {
  const existing = nodeForRemoval(id, expectedContentRevision);
  closeNodeAppSession(existing);
  const { removed, needsCodeGraphRecompute } = removeCanvasNode(id);
  if (!removed) throw new OperationError(`Node "${id}" not found.`, 404);
  return { needsCodeGraphRecompute };
}

// ── node.add ──────────────────────────────────────────────────

/** Explicit creation identity is opt-in, not content-based deduplication. */
export function createDestinationNode(body: Record<string, unknown>): CanvasNodeState {
  const { boardId, requestId, fingerprint } = storedCreationTarget(body, 'node.add');
  const supported = ['markdown', 'status', 'context', 'ledger', 'trace', 'diff', 'mermaid', 'html'];
  if (body.type === 'image' && typeof body.content === 'string' && embeddedRaster.test(body.content))
    supported.push('image');
  if (!supported.includes(String(body.type)) || body.primitive !== undefined || body.kind !== undefined)
    throw new OperationError(
      'destinationBoardId/requestId support static markdown, status, context, ledger, trace, diff, mermaid and plain html creation only.',
    );
  const data = isRecord(body.data) ? body.data : {};
  if (
    body.intentId !== undefined ||
    ['children', 'childIds', 'childLayout', 'groupId', 'parentId', 'parentGroup'].some(
      (key) => body[key] !== undefined || data[key] !== undefined,
    )
  )
    throw new OperationError('Destination/retry creation does not support ghost intents or membership mutations.');
  return canvasState.createStoredNode(
    boardId,
    requestId,
    fingerprint,
    (nodes) => createBasicCanvasNode(body, { fileMode: 'auto', prepareOnlyNodes: nodes }).node,
  );
}

interface NodeAddResult {
  node: CanvasNodeState;
  extras?: Record<string, unknown>;
}

async function createWebpageNode(body: Record<string, unknown>, ctx: OperationContext): Promise<NodeAddResult> {
  const extraData = isRecord(body.data) ? body.data : undefined;
  const rawUrl = [body.url, extraData?.url, body.content].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  let normalizedUrl: string;
  try {
    normalizedUrl = normalizeWebpageUrl(rawUrl ?? '');
  } catch (error) {
    throw new OperationError(error instanceof Error ? error.message : 'Invalid webpage URL.');
  }

  const geometry = resolveCreateGeometry(body);
  ctx.signal?.throwIfAborted();
  const { id, node, sizeAdjustment } = addCanvasNode({
    type: 'webpage',
    ...(typeof body.title === 'string' ? { title: body.title } : {}),
    data: { ...extraData, url: normalizedUrl },
    ...(body.strictSize === true ? { strictSize: true } : {}),
    ...geometry,
    defaultWidth: WEBPAGE_NODE_DEFAULT_SIZE.width,
    defaultHeight: WEBPAGE_NODE_DEFAULT_SIZE.height,
  });

  // The node should appear before the (slow) page fetch completes; the
  // registry emits the final layout update after the handler returns.
  ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
  const boardGeneration = canvasState.boardGeneration;
  let refreshed: Awaited<ReturnType<typeof refreshCanvasWebpageNode>>;
  try {
    refreshed = await refreshCanvasWebpageNode(id, { signal: ctx.signal });
  } catch (error) {
    if (!ctx.signal?.aborted) throw error;
    // Creation already committed. Return its receipt without writing an error
    // status; batches retain this node and stop before their next entry.
    return {
      node,
      extras: {
        fetch: { ok: false, cancelled: true, error: 'Webpage fetch cancelled.' },
        ...(sizeAdjustment ? { sizeAdjustment } : {}),
      },
    };
  }
  if (canvasState.boardGeneration !== boardGeneration) {
    throw new OperationError('The board changed while the webpage was loading.', 409);
  }
  const created = canvasState.getNode(id) ?? node;
  return {
    node: created,
    extras: {
      fetch: refreshed.ok ? { ok: true } : { ok: false, error: refreshed.error ?? 'Failed to fetch webpage content.' },
      ...(refreshed.ok ? {} : { error: refreshed.error }),
      ...(sizeAdjustment ? { sizeAdjustment } : {}),
    },
  };
}

function createHtmlPrimitiveNode(body: Record<string, unknown>): NodeAddResult {
  const rawKind = typeof body.primitive === 'string' ? body.primitive : body.kind;
  if (typeof rawKind !== 'string' || !isHtmlPrimitiveKind(rawKind)) {
    throw new OperationError(`Unknown HTML primitive: ${String(rawKind)}.`);
  }
  const data = isRecord(body.data) ? body.data : {};
  let built: ReturnType<typeof buildHtmlPrimitive>;
  try {
    built = buildHtmlPrimitive({
      kind: rawKind,
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      data,
    });
  } catch (error) {
    throw new OperationError(error instanceof Error ? error.message : String(error));
  }
  const geometry = resolveCreateGeometry(body);
  // `html` is AX-opt-in, so an emitting primitive is inert without capabilities:
  // apply the ones its descriptor declares. An explicit caller value wins (both are
  // clamped to the `html` type ceiling by resolveNodeAxCapabilities). The declared
  // set is copied — the descriptor is a module constant shared by every node.
  const declared = getHtmlPrimitiveDescriptor(built.kind).axCapabilities;
  const axCapabilities =
    normalizeNodeAxCapabilities(body.axCapabilities) ??
    (declared ? { enabled: declared.enabled, allowed: [...declared.allowed] } : undefined);
  const { node, sizeAdjustment } = addCanvasNode({
    type: 'html',
    title: built.title,
    data: {
      html: built.html,
      htmlPrimitive: built.kind,
      primitiveData: built.data,
      description: built.summary,
      agentSummary: typeof data.agentSummary === 'string' ? data.agentSummary : built.summary,
      ...(typeof data.summary === 'string' ? { summary: data.summary } : {}),
      ...(axCapabilities ? { axCapabilities } : {}),
      ...getHtmlPrimitiveSemanticMetadata(built.data),
    },
    ...(body.strictSize === true ? { strictSize: true } : {}),
    ...geometry,
    defaultWidth: built.defaultSize.width,
    defaultHeight: built.defaultSize.height,
  });
  return {
    node,
    extras: {
      primitive: {
        kind: built.kind,
        title: built.title,
        htmlBytes: Buffer.byteLength(built.html, 'utf-8'),
        defaultSize: built.defaultSize,
      },
      ...(sizeAdjustment ? { sizeAdjustment } : {}),
    },
  };
}

function createGroupNode(body: Record<string, unknown>): NodeAddResult {
  const geometry = resolveCreateGeometry(body);
  const childIds = groupChildrenForCreate(body);
  const childLayout =
    body.childLayout === 'grid' || body.childLayout === 'column' || body.childLayout === 'flow'
      ? body.childLayout
      : undefined;
  const { node, sizeAdjustment } = createCanvasGroup({
    ...(typeof body.title === 'string' ? { title: body.title } : {}),
    childIds,
    ...(typeof body.color === 'string' ? { color: body.color } : {}),
    ...(childLayout ? { childLayout } : {}),
    ...geometry,
  });
  return { node, ...(sizeAdjustment ? { extras: { sizeAdjustment } } : {}) };
}

const nodeAddShape = {
  destinationBoardId: z
    .string()
    .min(1)
    .optional()
    .describe('Create a static node on this board without opening it. expectedBoardId still guards the ACTIVE board.'),
  requestId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Persistent logical creation identity. Reuse only for retries with identical input and destination; new identical content needs a new id. Static types only.',
    ),
  intentId: z
    .string()
    .optional()
    .catch(undefined)
    .describe(
      'Ghost intent id returned by canvas_intent signal. A human veto blocks this mutation; quiet expiry lets it proceed unlinked.',
    ),
  type: z.string().optional().catch(undefined).describe('Node type (prefer canvas_group {action:"create"} for groups)'),
  title: z.string().optional().catch(undefined).describe('Node title'),
  content: z
    .string()
    .optional()
    .describe(
      'For markdown, supply the full editable text; a source URL or path can accompany it. For file, supply a workspace path; for image, a path/URL/data-URI; for webpage, a URL.',
    ),
  path: z
    .string()
    .optional()
    .catch(undefined)
    .describe('Compatibility alias for image node content. Prefer content for image paths.'),
  url: z.string().optional().catch(undefined).describe('Webpage URL. Takes precedence over data.url, then content.'),
  x: z.number().optional().catch(undefined).describe('X position (auto-placed if omitted)'),
  y: z.number().optional().catch(undefined).describe('Y position (auto-placed if omitted)'),
  width: z.number().optional().catch(undefined).describe('Width in pixels (default: 720)'),
  height: z.number().optional().catch(undefined).describe('Height in pixels (default: 600)'),
  strictSize: z
    .boolean()
    .optional()
    .catch(undefined)
    .describe('Keep explicit width/height fixed and scroll overflowing content instead of browser auto-fitting'),
  children: z
    .unknown()
    .optional()
    .describe('Group-only alias for childIds. Node IDs to include in a generic group node.'),
  childIds: z
    .unknown()
    .optional()
    .describe(
      'Group-only field. Node IDs to include in a generic group node. Prefer canvas_group {action:"create"} for groups.',
    ),
  childLayout: z
    .enum(['grid', 'column', 'flow'])
    .optional()
    .catch(undefined)
    .describe('Group-only optional layout for grouped children.'),
  color: z.string().optional().catch(undefined).describe('Group-only frame accent color.'),
  toolName: z.string().optional().catch(undefined).describe('Trace node tool or operation label'),
  category: z.string().optional().catch(undefined).describe('Trace node category: mcp, file, subagent, or other'),
  status: z.string().optional().catch(undefined).describe('Trace node status: running, success, or failed'),
  duration: z.string().optional().catch(undefined).describe('Trace node duration badge text'),
  resultSummary: z.string().optional().catch(undefined).describe('Trace node result summary'),
  error: z.string().optional().catch(undefined).describe('Trace node error message'),
  data: z.unknown().optional().describe('Extra node data merged into the created node.'),
  html: z.unknown().optional().describe('HTML node document/fragment (html nodes only).'),
  primitive: z.unknown().optional().describe('HTML primitive kind (html-primitive creation).'),
  kind: z.unknown().optional().describe('Alias for primitive.'),
  summary: z.string().optional().catch(undefined).describe('Agent-readable semantic summary (html nodes).'),
  agentSummary: z.string().optional().catch(undefined).describe('Explicit agent-readable summary (html nodes).'),
  description: z
    .string()
    .optional()
    .catch(undefined)
    .describe('Short description included in search and pinned/spatial context (html nodes).'),
  presentation: z
    .boolean()
    .optional()
    .catch(undefined)
    .describe('Marks an html node as a fullscreen presentation/deck.'),
  slideTitles: z.unknown().optional().describe('Agent-readable slide titles for presentation HTML.'),
  embeddedNodeIds: z.unknown().optional().describe('Canvas node IDs embedded or represented by this HTML surface.'),
  embeddedUrls: z.unknown().optional().describe('URLs embedded or represented by this HTML surface.'),
  axCapabilities: z
    .unknown()
    .optional()
    .describe(
      'Opt an html node into AX interactions. Merged into node data for html nodes; clamped to the node-type ceiling server-side.',
    ),
  position: z.unknown().optional().describe('Geometry alias: { x, y } object form.'),
  size: z.unknown().optional().describe('Geometry alias: { width, height } object form.'),
};

const nodeAddSchema = z.looseObject(nodeAddShape);

const fullVerboseShape = {
  full: z
    .boolean()
    .optional()
    .describe('Return the full created node payload. Default false returns compact metadata.'),
  verbose: z.boolean().optional().describe('Alias for full:true.'),
};

const nodeAddOperation = defineOperation<z.infer<typeof nodeAddSchema>, NodeAddResult>({
  name: 'node.add',
  mutates: true,
  input: nodeAddSchema,
  transactionHandler: (input) => {
    const { node } =
      input.type === 'group' ? createGroupNode(input) : createBasicCanvasNode(input, { fileMode: 'auto' });
    return buildNodeResponse(node);
  },
  inputShape: nodeAddShape,
  http: {
    method: 'POST',
    path: '/api/canvas/node',
  },
  mcp: {
    toolName: 'canvas_add_node',
    description:
      'Add a basic node to the canvas. Returns the created node with normalized title/content and rendered geometry. Supported here: markdown, board (data.boardId is the target), status, context, ledger, trace, file, diff, mermaid, image, webpage, mcp-app, html, group. Dedicated routes: json-render -> canvas_render {action:"add-json-render"}, graph -> canvas_render {action:"add-graph"}, external apps -> canvas_app {action:"open-mcp-app"}, groups -> canvas_group {action:"create"}. Call canvas_render {action:"describe-schema"} for the full nodeTypeRouting table.',
    extraShape: {
      type: z.enum(NODE_TYPES).describe('Node type (prefer canvas_group {action:"create"} for groups)'),
      children: z
        .array(z.string())
        .optional()
        .describe('Group-only alias for childIds. Node IDs to include in a generic group node.'),
      childIds: z
        .array(z.string())
        .optional()
        .describe(
          'Group-only field. Node IDs to include in a generic group node. Prefer canvas_group {action:"create"} for groups.',
        ),
      axCapabilities: z
        .object({
          enabled: z.boolean().optional(),
          allowed: z.array(z.string()).optional(),
        })
        .optional()
        .describe(
          'Opt an html node into AX interactions (e.g. { enabled: true, allowed: ["ax.work.create"] }) so its sandboxed UI can emit ax.* via window.PMX_AX.emit. html nodes are AX-disabled by default; merged into node data, clamped to the node-type ceiling server-side.',
        ),
      ...fullVerboseShape,
    },
    formatResult: (result, input) => {
      const body = isRecord(result) ? result : {};
      if (input.type === 'webpage') {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(body) }],
          ...(body.ok === false ? { isError: true } : {}),
        };
      }
      const node = body.node as CanvasNodeState | undefined;
      const extras = body.sizeAdjustment ? { sizeAdjustment: body.sizeAdjustment } : {};
      const payload = node ? createdNodePayloadFromNode(node, input, extras) : { ok: true };
      return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
    },
  },
  handler: async (input, ctx) => {
    const body: Record<string, unknown> = input;
    if (body.destinationBoardId !== undefined || body.requestId !== undefined)
      return { node: createDestinationNode(body) };
    const type = typeof body.type === 'string' ? body.type : '';
    // Report #50: require a resolvable type rather than silently defaulting to a
    // markdown node — an empty / type-less body created a phantom node before.
    if (!type) {
      throw new OperationError(
        `node creation requires a 'type' — pass it in the JSON body ({ "type": "markdown", ... }) or as a ?type= query param. Valid types: ${NODE_TYPES.join(', ')} (json-render / graph have dedicated endpoints).`,
      );
    }
    if (!NODE_TYPE_SET.has(type)) {
      if (type === 'json-render') {
        throw new OperationError(
          'Node type "json-render" is created via POST /api/canvas/json-render. See /api/canvas/schema for the required spec shape.',
        );
      }
      if (type === 'graph') {
        throw new OperationError(
          'Node type "graph" is created via POST /api/canvas/graph. See /api/canvas/schema for graphType + data fields.',
        );
      }
      if (type === 'html-primitive') {
        return createHtmlPrimitiveNode(body);
      }
      throw new OperationError(`Invalid node type: "${type}".`);
    }
    if (type === 'webpage') {
      return await createWebpageNode(body, ctx);
    }
    if (type === 'html' && (typeof body.primitive === 'string' || typeof body.kind === 'string')) {
      return createHtmlPrimitiveNode(body);
    }
    if (type === 'group') {
      return createGroupNode(body);
    }
    const { node, needsCodeGraphRecompute, sizeAdjustment } = createBasicCanvasNode(body, { fileMode: 'auto' });
    if (needsCodeGraphRecompute) {
      scheduleCodeGraphRecompute(() => {
        ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
      });
    }
    return { node, ...(sizeAdjustment ? { extras: { sizeAdjustment } } : {}) };
  },
  serialize: ({ node, extras }) => ({ ...buildNodeResponse(node), ...(extras ?? {}) }),
});

// ── node.get ──────────────────────────────────────────────────

const nodeGetShape = {
  id: z.string().describe('The node ID to retrieve'),
  board: z.unknown().optional().describe('Board id to read without opening it.'),
  includeBlobs: z.unknown().optional().describe('Include full blob payloads instead of blob summaries.'),
};

const nodeGetSchema = z.looseObject(nodeGetShape);

const nodeGetOperation = defineOperation<z.infer<typeof nodeGetSchema>, SerializedCanvasNode>({
  name: 'node.get',
  mutates: false,
  input: nodeGetSchema,
  inputShape: nodeGetShape,
  http: {
    method: 'GET',
    path: '/api/canvas/node/:id',
  },
  mcp: {
    toolName: 'canvas_get_node',
    description:
      'Get a single node by ID. Defaults to compact metadata; pass full:true to include full data/tool results.',
    extraShape: {
      board: z.string().optional().describe('Board id to read without opening it.'),
      full: z.boolean().optional().describe('Include full node data, including mcp-app tool results. Default false.'),
      verbose: z.boolean().optional().describe('Alias for full:true.'),
    },
    buildInput: (input) => ({ id: input.id, board: input.board, includeBlobs: true }),
    formatResult: (result, input) => {
      const node = result as SerializedCanvasNode;
      const payload = {
        ...(wantsFullPayload(input) ? serializeCanvasNodeForAgent(node) : compactNodePayload(node)),
        qualification: node.qualification,
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
    },
  },
  handler: ({ id, includeBlobs, board }) => {
    const full = includeBlobs === true || includeBlobs === 'true';
    const qualify = (node: CanvasNodeState, boardId: string | null) => ({
      ...(full ? serializeCanvasNode(node) : serializeCanvasNodeWithBlobSummaries(node)),
      qualification: boardId ? lifecycleQualification({ boardId, cardId: id }) : undefined,
    });
    if (typeof board === 'string' && board.trim()) {
      const target = board.trim();
      const { node } = canvasState.readBoardNode(target, id, full);
      if (!node) throw new OperationError(`Node "${id}" not found on board "${board}".`, 404);
      return qualify(node, target);
    }
    const node = full ? canvasState.getNode(id) : canvasState.getNodeForPersistence(id);
    if (!node) throw new OperationError(`Node "${id}" not found.`, 404);
    const responseNode = withContextPinReadState(node);
    return qualify(responseNode, canvasState.activeBoardId);
  },
});

// ── node.update ───────────────────────────────────────────────

const nodeUpdateShape = {
  id: z.string().describe('Node ID to update'),
  expectedContentRevision: z.number().int().nonnegative().optional().describe('Reject an edit based on stale content'),
  expectedFileContent: z.string().optional().describe('Exact text read from disk before editing file-backed Markdown'),
  persistFile: z
    .boolean()
    .optional()
    .describe('Save file-backed Markdown to disk and card together; requires board and content revision preconditions'),
  intentId: z
    .string()
    .optional()
    .catch(undefined)
    .describe(
      'Ghost intent id returned by canvas_intent signal. A human veto blocks this mutation; quiet expiry lets it proceed unlinked.',
    ),
  title: z.unknown().optional().describe('New title'),
  content: z.unknown().optional().describe('New content'),
  x: z.number().optional().catch(undefined).describe('New X position'),
  y: z.number().optional().catch(undefined).describe('New Y position'),
  width: z.number().optional().catch(undefined).describe('New width'),
  height: z.number().optional().catch(undefined).describe('New height'),
  position: z.unknown().optional().describe('Geometry alias: { x, y } object form.'),
  size: z.unknown().optional().describe('Geometry alias: { width, height } object form.'),
  spec: z.unknown().optional().describe('New json-render spec, or a graph payload with graphType/data for graph nodes'),
  graphType: z.unknown().optional().describe('Graph type when updating a graph node'),
  data: z
    .unknown()
    .optional()
    .describe(
      'Graph dataset (array) when updating a graph node, or extra data fields (object) merged into the node data',
    ),
  xKey: z.unknown().optional().describe('Graph x/category key'),
  yKey: z.unknown().optional().describe('Graph y/value key'),
  chartHeight: z.unknown().optional().describe('Graph chart content height, distinct from node height'),
  toolName: z.string().optional().catch(undefined).describe('Trace node tool or operation label'),
  category: z.string().optional().catch(undefined).describe('Trace node category: mcp, file, subagent, or other'),
  status: z.string().optional().catch(undefined).describe('Trace node status: running, success, or failed'),
  duration: z.string().optional().catch(undefined).describe('Trace node duration badge text'),
  resultSummary: z.string().optional().catch(undefined).describe('Trace node result summary'),
  error: z.string().optional().catch(undefined).describe('Trace node error message'),
  collapsed: z.unknown().optional().describe('Collapse or expand the node'),
  pinned: z.unknown().optional().describe('Pin or unpin the node to exclude it from auto-arrange'),
  arrangeLocked: z
    .boolean()
    .optional()
    .catch(undefined)
    .describe('Prevent auto-arrange from moving this node. Pinned nodes are also skipped.'),
  strictSize: z
    .boolean()
    .optional()
    .catch(undefined)
    .describe('Keep explicit width/height fixed and scroll overflowing content.'),
  axCapabilities: z
    .unknown()
    .optional()
    .describe(
      'Enable/disable AX interactions on an existing node. Merged into the node data; clamped to the node-type ceiling server-side.',
    ),
  html: z.unknown().optional().describe('New HTML document/fragment (html nodes only).'),
  url: z.unknown().optional().describe('New URL for webpage nodes.'),
  refresh: z.unknown().optional().describe('Pass true to re-fetch a webpage or reload a workspace file from disk.'),
  children: z.unknown().optional().describe('Group nodes: replacement child node ID list.'),
  childIds: z.unknown().optional().describe('Group nodes: alias for children.'),
};

const nodeUpdateSchema = z.looseObject(nodeUpdateShape);

const nodeUpdateOperation = defineOperation<z.infer<typeof nodeUpdateSchema>, Record<string, unknown>>({
  name: 'node.update',
  mutates: true,
  input: nodeUpdateSchema,
  transactionHandler: (input) => {
    const node = canvasState.getNode(input.id);
    if (!node) throw new OperationError('Card no longer exists.', 409);
    const { patch, groupChildIds } = buildNodePatch(node, input);
    canvasState.updateNode(node.id, patch);
    if (groupChildIds) setGroupChildrenFromApi(node.id, groupChildIds);
    return buildNodeResponse(canvasState.getNode(node.id)!);
  },
  inputShape: nodeUpdateShape,
  http: {
    method: 'PATCH',
    path: '/api/canvas/node/:id',
    // The webpage refresh delegation keeps the legacy non-2xx status when the
    // re-fetch fails ({ ok:false, id, error } with HTTP 400).
    status: (result) => (isRecord(result) && result.ok === false ? 400 : 200),
  },
  mcp: {
    toolName: 'canvas_update_node',
    description: 'Update an existing node. You can change its content, title, position, size, or data.',
    extraShape: {
      title: z.string().optional().describe('New title'),
      content: z.string().optional().describe('New content'),
      spec: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('New json-render spec, or a graph payload with graphType/data for graph nodes'),
      graphType: z.string().optional().describe('Graph type when updating a graph node'),
      data: z.array(z.record(z.string(), z.unknown())).optional().describe('Graph dataset when updating a graph node'),
      xKey: z.string().optional().describe('Graph x/category key'),
      yKey: z.string().optional().describe('Graph y/value key'),
      chartHeight: z.number().optional().describe('Graph chart content height, distinct from node height'),
      collapsed: z.boolean().optional().describe('Collapse or expand the node'),
      pinned: z.boolean().optional().describe('Pin or unpin the node to exclude it from auto-arrange'),
      arrangeLocked: z
        .boolean()
        .optional()
        .describe('Prevent auto-arrange from moving this node. Pinned nodes are also skipped.'),
      axCapabilities: z
        .object({
          enabled: z.boolean().optional(),
          allowed: z.array(z.string()).optional(),
        })
        .optional()
        .describe(
          'Enable/disable AX interactions on an existing node (e.g. flip an html node on with { enabled: true, allowed: ["ax.work.create"] }). Merged into the node data; clamped to the node-type ceiling server-side.',
        ),
      full: z
        .boolean()
        .optional()
        .describe('Return the full updated node payload. Default false returns compact metadata.'),
      verbose: z.boolean().optional().describe('Alias for full:true.'),
    },
    buildInput: (input) => {
      // A graph dataset update (`data` array) and an axCapabilities toggle collide
      // on the node-data merge (array vs object) — reject rather than silently
      // dropping the dataset.
      if (input.axCapabilities !== undefined && Array.isArray(input.data)) {
        throw new OperationError('Update the graph dataset and axCapabilities in separate canvas_update_node calls.');
      }
      return input;
    },
    formatResult: (result, input) => {
      const body = isRecord(result) ? result : {};
      const node = body.node as CanvasNodeState | undefined;
      if (node) {
        const payload = {
          ...createdNodePayloadFromNode(node, input),
          ...(body.sizeAdjustment ? { sizeAdjustment: body.sizeAdjustment } : {}),
        };
        return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
      }
      // No `node` field: a webpage-refresh result ({ ok, id, fetch?, error? }) or
      // the node-vanished fallback. Pass the body through verbatim and surface a
      // FAILED refresh as isError — matching the HTTP 400 status mapping above and
      // the legacy canvas_refresh_webpage_node tool. Without this, a failed
      // refresh via canvas_node { action:'update', refresh:true } leaked back as a
      // false { ok:true } over the local invoker (no isError).
      const payload = body.ok !== undefined ? body : { ok: true, id: input.id };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
        ...(payload.ok === false ? { isError: true } : {}),
      };
    },
  },
  handler: async (input, ctx) => {
    let body: Record<string, unknown> = input;
    const id = input.id;
    const existing = canvasState.getNode(id);
    if (!existing) throw new OperationError(`Node "${id}" not found.`, 404);
    if (body.localOnly === true) canvasState.checkLocalCards([id]);
    if (input.expectedContentRevision !== undefined) {
      if (body.refresh === true) throw new OperationError('Conditional edits do not support refresh.');
      if (input.expectedContentRevision !== (existing.contentRevision ?? 0)) {
        throw new OperationError('This node changed. Reopen the editor before saving your changes.', 409);
      }
    }
    if (existing.type === 'webpage' && body.refresh === true) {
      const rawUrl = typeof body.url === 'string' ? body.url : undefined;
      let url: string | undefined;
      if (rawUrl && rawUrl.trim().length > 0) {
        try {
          url = normalizeWebpageUrl(rawUrl);
        } catch (error) {
          throw new OperationError(error instanceof Error ? error.message : 'Invalid webpage URL.');
        }
      }
      const result = await refreshCanvasWebpageNode(id, { ...(url ? { url } : {}), signal: ctx.signal });
      return result as unknown as Record<string, unknown>;
    }

    let nextFilePath: string | null = null;
    let nextFileContent: ReturnType<typeof readFileNodeContent> | null = null;
    if (existing.type === 'file' && body.refresh === true) {
      if (body.path !== undefined || body.data !== undefined || body.content !== undefined || input.persistFile) {
        throw new OperationError('Refresh a file separately from changing its path or content.');
      }
      const { path, attachmentId } = existing.data;
      if (typeof path !== 'string' || !path || attachmentId !== undefined) {
        throw new OperationError('Only disk-backed file cards can be refreshed.');
      }
      const safePath = resolveWorkspaceArtifactPath(canvasState.getWorkspaceRoot(), path);
      if (!safePath) throw new OperationError('File path is outside the workspace.', 403);
      const content = readFileNodeContent(safePath);
      if (content.kind === 'unavailable') throw new OperationError('File is missing or unreadable.', 404);
      nextFileContent = content;
    } else if (existing.type === 'file') {
      const nestedData = isRecord(body.data) ? body.data : undefined;
      const hasTopLevelPath = body.path !== undefined;
      const hasNestedPath = nestedData?.path !== undefined;
      if (hasTopLevelPath || hasNestedPath) {
        const normalizePath = (value: unknown): string => {
          if (typeof value !== 'string' || !value.trim()) {
            throw new OperationError('File node "path" must be a non-empty string.');
          }
          return resolve(canvasState.getWorkspaceRoot(), value.trim());
        };
        const normalizedTopLevelPath = hasTopLevelPath ? normalizePath(body.path) : undefined;
        const normalizedNestedPath = hasNestedPath ? normalizePath(nestedData?.path) : undefined;
        body = {
          ...body,
          ...(normalizedTopLevelPath ? { path: normalizedTopLevelPath } : {}),
          ...(nestedData
            ? { data: { ...nestedData, ...(normalizedNestedPath ? { path: normalizedNestedPath } : {}) } }
            : {}),
        };
        nextFilePath = normalizedNestedPath ?? normalizedTopLevelPath ?? null;
        nextFileContent = nextFilePath ? readFileNodeContent(nextFilePath) : null;
        if (!nextFileContent || nextFileContent.kind === 'unavailable') {
          throw new OperationError(`File node target "${nextFilePath}" is missing or unreadable.`);
        }
      }
    }

    let markdownPath: string | undefined;
    if (input.persistFile) {
      if (
        existing.type !== 'markdown' ||
        typeof existing.data.path !== 'string' ||
        !existing.data.path ||
        typeof input.content !== 'string' ||
        input.expectedContentRevision === undefined ||
        typeof input.expectedBoardId !== 'string'
      ) {
        throw new OperationError(
          'File persistence requires file-backed Markdown, content, expectedBoardId and expectedContentRevision.',
        );
      }
      const data = isRecord(body.data) ? body.data : {};
      if (Object.keys(data).some((key) => key !== 'rendered'))
        throw new OperationError('File persistence accepts only data.rendered; update metadata separately.');
      markdownPath = realpathSync(resolve(canvasState.getWorkspaceRoot(), existing.data.path));
      const workspacePath = relative(realpathSync(canvasState.getWorkspaceRoot()), markdownPath);
      if (
        isParentTraversal(workspacePath, sep) ||
        isAbsolute(workspacePath) ||
        extname(markdownPath).toLowerCase() !== '.md' ||
        !statSync(markdownPath).isFile()
      ) {
        throw new OperationError('File persistence requires a Markdown file inside the workspace.');
      }
      body = { ...body, content: input.content.replace(/\r\n?/g, '\n') };
    }
    const { patch, groupChildIds } = buildNodePatch(existing, body);
    const prevPath = existing.type === 'file' && typeof existing.data.path === 'string' ? existing.data.path : null;
    if (nextFileContent) {
      const data = { ...(patch.data ?? existing.data) };
      const prevBase = prevPath?.split(/[\\/]/).pop();
      if (nextFilePath && typeof body.title !== 'string' && (!data.title || data.title === prevBase)) {
        data.title = nextFilePath.split(/[\\/]/).pop();
      }
      applyFileContentToNodeData(data, nextFileContent);
      patch.data = data;
    }
    if (markdownPath && patch.data) {
      // No await between revision validation, disk persistence and the card
      // update: a refused/stale attempt must not write either half.
      const expected = input.expectedFileContent ?? existing.data.content;
      if (
        typeof expected !== 'string' ||
        statSync(markdownPath).size !== Buffer.byteLength(expected) ||
        !readFileSync(markdownPath).equals(Buffer.from(expected))
      ) {
        throw new OperationError(
          'The file changed on disk. Your draft was not saved. Open a fresh tab to compare before reapplying your changes.',
          409,
        );
      }
      writeFileSync(markdownPath, String(patch.data.content), 'utf8');
      patch.data.savedAt = new Date().toISOString();
    }
    canvasState.updateNode(id, patch);
    if (groupChildIds !== undefined && !setGroupChildrenFromApi(id, groupChildIds)) {
      throw new OperationError(`Group "${id}" not found.`, 404);
    }
    // File repoint: a data.path change re-reads the new file and rewires the
    // watcher IN PLACE — before this, pointing a file node elsewhere meant
    // recreating it, which lost its edges, pins, and position.
    if (existing.type === 'file') {
      const repointed = canvasState.getNode(id);
      const nextPath = repointed && typeof repointed.data.path === 'string' ? repointed.data.path : null;
      if (nextPath && nextPath !== prevPath) {
        if (prevPath) unwatchFileForNode(id, prevPath);
        watchFileForNode(id, nextPath);
        scheduleCodeGraphRecompute(() => {
          ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
        });
      }
    }
    const updated = canvasState.getNode(id);
    const fitted =
      updated &&
      existing.type === 'group' &&
      (updated.size.width !== (patch.size?.width ?? existing.size.width) ||
        updated.size.height !== (patch.size?.height ?? existing.size.height));
    return updated
      ? {
          ...buildNodeResponse(updated),
          ...(fitted
            ? {
                sizeAdjustment: {
                  requested: { width: patch.size?.width ?? null, height: patch.size?.height ?? null },
                  applied: updated.size,
                  reason: 'fit-to-children',
                },
              }
            : {}),
        }
      : { ok: true, id };
  },
});

// ── node.remove ───────────────────────────────────────────────

const nodeRemoveShape = {
  id: z.string().describe('Node ID to remove'),
  expectedContentRevision: z.number().int().nonnegative().optional().describe('Reject removal of changed content'),
  intentId: z
    .string()
    .optional()
    .catch(undefined)
    .describe(
      'Ghost intent id returned by canvas_intent signal. A human veto blocks this mutation; quiet expiry lets it proceed unlinked.',
    ),
};

const nodeRemoveSchema = z.looseObject({
  ...nodeRemoveShape,
  // DELETE carries preconditions in the query string.
  expectedContentRevision: z.preprocess(
    (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value),
    nodeRemoveShape.expectedContentRevision,
  ),
});

const nodeRemoveOperation = defineOperation<z.infer<typeof nodeRemoveSchema>, Record<string, unknown>>({
  name: 'node.remove',
  mutates: true,
  input: nodeRemoveSchema,
  transactionHandler: ({ id, expectedContentRevision }) => {
    nodeForRemoval(id, expectedContentRevision);
    canvasState.removeNode(id);
    return { ok: true, removed: id };
  },
  inputShape: nodeRemoveShape,
  http: {
    method: 'DELETE',
    path: '/api/canvas/node/:id',
  },
  mcp: {
    toolName: 'canvas_remove_node',
    description: 'Remove a node from the canvas. Also removes all edges connected to it.',
    formatResult: (result) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    }),
  },
  handler: ({ id, expectedContentRevision }, ctx) => {
    const { needsCodeGraphRecompute } = removeNodeCore(id, expectedContentRevision);
    if (needsCodeGraphRecompute) {
      scheduleCodeGraphRecompute(() => {
        ctx.emit('canvas-layout-update', { layout: canvasState.getLayout() });
      });
    }
    return { ok: true, removed: id };
  },
});

const appInput = z.object({
  targetBoardId: z.string().min(1),
  command: appCommand,
  roam: z
    .strictObject({
      subject: z.string().min(1),
      role: z.enum(['read', 'comment']),
      facilitator: z.boolean(),
      issued: z.number().int(),
      signature: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
});
const appOperation = defineOperation({
  name: 'node.app',
  mutates: true,
  input: appInput,
  inputShape: appInput.shape,
  http: { method: 'POST', path: '/api/canvas/card-app' },
  handler: ({ targetBoardId, command, roam }) => {
    if (roam) {
      const key = process.env.PMX_ROAM_SECRET;
      if (!key || Math.abs(Date.now() - roam.issued) > 30000) throw new OperationError('Invalid Roam delegation.', 403);
      const payload = [
        targetBoardId,
        roam.subject,
        roam.role,
        roam.facilitator,
        roam.issued,
        command.card,
        command.revision,
        null, // Reserved slot in the Canvas 0.15.1 signed card request.
        command.change?.expected,
        command.change?.value,
      ];
      const expected = createHmac('sha256', key).update(JSON.stringify(payload)).digest();
      if (!timingSafeEqual(expected, Buffer.from(roam.signature, 'hex')))
        throw new OperationError('Invalid Roam delegation.', 403);
    }
    return canvasState.cardApp(
      targetBoardId,
      roam ? { ...roam, subject: `roam:${roam.subject}` } : { subject: 'local', role: 'edit', facilitator: true },
      command,
    );
  },
});

// A host with a filtered view must never fall back to unrestricted node.remove.
const localRemoval = z.object({
  id: z.string(),
  targetBoardId: z.string(),
  expectedBoardId: z.string(),
  expectedType: z.string(),
  expectedContentRevision: z.number().int().nonnegative(),
});
const localRemovalOperations = (['remove-local', 'remove-shared'] as const).map((action) =>
  defineOperation({
    name: `node.${action}`,
    mutates: true,
    input: localRemoval,
    inputShape: localRemoval.shape,
    http: { method: 'POST', path: `/api/canvas/node/:id/${action}` },
    handler: ({ id, expectedType, expectedContentRevision }) => {
      if (nodeForRemoval(id, expectedContentRevision).type !== expectedType)
        throw new OperationError('Card type changed.', 409);
      canvasState.removeLocalNode(id);
      return { ok: true, removed: id };
    },
  }),
);

// ── layout.get ────────────────────────────────────────────────

const layoutGetShape = {
  board: z.unknown().optional().describe('Board id to read without opening it.'),
  includeBlobs: z.unknown().optional().describe('Include full blob payloads instead of blob summaries.'),
};

const layoutGetSchema = z.looseObject(layoutGetShape);

const layoutGetOperation = defineOperation<z.infer<typeof layoutGetSchema>, Record<string, unknown>>({
  name: 'layout.get',
  mutates: false,
  input: layoutGetSchema,
  inputShape: layoutGetShape,
  http: {
    method: 'GET',
    path: '/api/canvas/state',
  },
  mcp: {
    toolName: 'canvas_get_layout',
    description:
      'Get the canvas layout. Defaults to a compact agent-safe projection; pass full:true for full node data. On Home, without an explicit board target, includes boardContext with status "no-board-open" and lastBoard ({id, name} or null), without reading that board.',
    extraShape: {
      board: z.string().optional().describe('Board id to read without opening it.'),
      full: z
        .boolean()
        .optional()
        .describe('Return the full layout including node data. Default false keeps responses compact.'),
      verbose: z.boolean().optional().describe('Alias for full:true.'),
    },
    buildInput: (input) => ({ board: input.board, includeBlobs: true }),
    formatResult: async (result, input, host) => {
      const layout = result as CanvasLayout;
      const payload = wantsFullPayload(input)
        ? agentSafeFullLayoutPayload(layout)
        : compactLayoutPayload(
            layout,
            await host.getPinnedNodeIds(typeof input.board === 'string' ? input.board : undefined),
          );
      return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
    },
  },
  handler: ({ includeBlobs, board, expectedBoardId, incidentTo }) => {
    const full = includeBlobs === true || includeBlobs === 'true';
    if (typeof board === 'string' && board.trim()) {
      // The MCP App needs one editable card and its incident edges from the same read.
      if (full && typeof incidentTo === 'string') {
        const { node, edges } = canvasState.readBoardNode(board.trim(), incidentTo, true, true);
        return { nodes: node ? [serializeCanvasNode(node)] : [], edges };
      }
      const target = readTargetBoard(board, full);
      return (full
        ? serializeCanvasLayout(target.layout)
        : serializeCanvasLayoutWithBlobSummaries(target.layout)) as unknown as Record<string, unknown>;
    }
    return (full
      ? {
          ...serializeCanvasLayout(canvasState.getLayout()),
          ...(expectedBoardId === canvasState.activeBoardId && {
            boardRevision: canvasState.boardStorageRevision,
            geometryRevision: canvasState.liveGeometryRevision,
          }),
        }
      : serializeCanvasLayoutWithBlobSummaries(
          withContextPinLayoutReadState({
            ...canvasState.getLayoutForPersistence(),
            ...(canvasState.activeBoardId ? {} : { boardContext: canvasState.getHomeBoardContext() }),
          }),
        )) as unknown as Record<string, unknown>;
  },
});

// ── node.refresh (plan-009 C1 slice 3) ────────────────────────

const nodeRefreshShape = {
  id: z.string().optional().catch(undefined).describe('Webpage node ID to refresh'),
  url: z.unknown().optional().describe('Optional replacement page URL'),
};

const nodeRefreshSchema = z.looseObject(nodeRefreshShape);

const nodeRefreshOperation = defineOperation<z.infer<typeof nodeRefreshSchema>, Record<string, unknown>>({
  name: 'node.refresh',
  mutates: false,
  input: nodeRefreshSchema,
  inputShape: nodeRefreshShape,
  http: {
    method: 'POST',
    path: '/api/canvas/node/:id/refresh',
    // Legacy wire: 200 on success, 400 with the refresh failure body otherwise.
    status: (result) => (isRecord(result) && result.ok === false ? 400 : 200),
  },
  handler: async (input, ctx) => {
    const nodeId = input.id ?? '';
    const existing = canvasState.getNode(nodeId);
    if (existing?.type !== 'webpage') {
      throw new OperationError(`Webpage node "${nodeId}" not found.`, 404);
    }
    const rawUrl = typeof input.url === 'string' ? input.url : undefined;
    let url: string | undefined;
    if (rawUrl && rawUrl.trim().length > 0) {
      try {
        url = normalizeWebpageUrl(rawUrl);
      } catch (error) {
        throw new OperationError(error instanceof Error ? error.message : 'Invalid webpage URL.');
      }
    }
    // Even a failed refresh can update the card's status.
    const publish = beginLayoutUpdate(ctx.emit, nodeId);
    const result = await refreshCanvasWebpageNode(nodeId, { ...(url ? { url } : {}), signal: ctx.signal });
    publish();
    return result as unknown as Record<string, unknown>;
  },
});

export const nodeOperations: Operation[] = [
  nodeAddOperation,
  nodeGetOperation,
  nodeUpdateOperation,
  nodeRemoveOperation,
  ...localRemovalOperations,
  appOperation,
  layoutGetOperation,
  nodeRefreshOperation,
];
