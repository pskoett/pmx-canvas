import { basename } from 'node:path';
import { type CanvasNodeState, canvasState } from './canvas-state.js';
import { findCanvasExtAppNodeId as findCanvasExtAppNodeIdShared } from './ext-app-lookup.js';
import { normalizeExtAppToolResult } from './ext-app-tool-result.js';
import { closeMcpAppSession } from './mcp-app-runtime.js';
import { findOpenCanvasPosition } from './placement.js';
import { buildAgentContextPreamble } from '../shared/agent-context.js';
import { setPromptProducerLive } from './canvas-operations.js';
import { agentPresence } from './agent-presence.js';
import { cardText, changeExcerpts, describeEdit } from './edit-summary.js';
import { HUMAN_STARTED_SESSION_LABEL } from '../shared/agent-presence.js';
import { diffLayouts } from './mutation-history.js';
import { closeNodeAppSession, nodeAppSessionId } from './operations/ops/nodes.js';
import { readJson, responseJson, responseText, malformedJsonResponse } from './http-responses.js';
import type {
  PrimaryWorkbenchCanvasPromptHandler,
  PrimaryWorkbenchCanvasPromptRequest,
  PrimaryWorkbenchIntent,
  PrimaryWorkbenchEventPayload,
} from './workbench-events.js';

function hashPath(path: string): string {
  let h = 0;
  for (let i = 0; i < path.length; i++) {
    h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

function getMarkdownPlacement(): { x: number; y: number } {
  return findOpenCanvasPosition(canvasState.getLayout().nodes, 720, 600);
}

function findCanvasExtAppNodeId(toolCallId: string): string | null {
  return findCanvasExtAppNodeIdShared(toolCallId, {
    getNode: (id) => canvasState.getNode(id),
    listNodes: () => canvasState.getLayout().nodes,
  });
}

/** A pending placeholder for this tool. A node another call already owns (has a toolCallId) is never taken over. */
function findReusableCanvasExtAppNodeId(serverName: string, toolName: string): string | null {
  for (const node of canvasState.getLayout().nodes) {
    if (
      node.type === 'mcp-app' &&
      node.data.mode === 'ext-app' &&
      node.data.serverName === serverName &&
      node.data.toolName === toolName &&
      !node.data.toolResult &&
      !node.data.toolCallId
    ) {
      return node.id;
    }
  }
  return null;
}

function findOnlyPendingCanvasExtAppNodeId(serverName: string, toolName: string): string | null {
  let matchId: string | null = null;
  for (const node of canvasState.getLayout().nodes) {
    if (
      node.type === 'mcp-app' &&
      node.data.mode === 'ext-app' &&
      node.data.serverName === serverName &&
      node.data.toolName === toolName &&
      !node.data.toolResult
    ) {
      if (matchId) return null;
      matchId = node.id;
    }
  }
  return matchId;
}

function extAppEventGeometryPatch(
  node: CanvasNodeState,
  payload: PrimaryWorkbenchEventPayload,
): Partial<Pick<CanvasNodeState, 'position' | 'size'>> {
  const x = typeof payload.x === 'number' ? payload.x : undefined;
  const y = typeof payload.y === 'number' ? payload.y : undefined;
  const width = typeof payload.width === 'number' ? payload.width : undefined;
  const height = typeof payload.height === 'number' ? payload.height : undefined;
  return {
    ...(x !== undefined || y !== undefined ? { position: { x: x ?? node.position.x, y: y ?? node.position.y } } : {}),
    ...(width !== undefined || height !== undefined
      ? { size: { width: width ?? node.size.width, height: height ?? node.size.height } }
      : {}),
  };
}

function buildSelectionContextPreamble(contextNodeIds: string[]): string {
  const nodes = contextNodeIds
    .map((id) => canvasState.getNode(id))
    .filter((node): node is CanvasNodeState => node !== undefined);
  return buildAgentContextPreamble(nodes, {
    defaultTextLength: 700,
    webpageTextLength: 1600,
  });
}

// ── Sync SSE events to canvas state ───────────────────────────

function syncContextNodeToCanvasState(
  dataPatch: Record<string, unknown>,
  options: { forceCreate?: boolean } = {},
): void {
  const id = 'context-main';
  const existing = canvasState.getNode(id);
  const mergedData = { ...(existing?.data ?? {}), ...dataPatch };
  const cards = Array.isArray(mergedData.cards) ? mergedData.cards : [];
  const auxTabs = Array.isArray(mergedData.auxTabs) ? mergedData.auxTabs : [];
  const hasUsage =
    mergedData.currentTokens !== undefined ||
    mergedData.tokenLimit !== undefined ||
    mergedData.messagesLength !== undefined ||
    mergedData.utilization !== undefined ||
    mergedData.nearLimit !== undefined;
  const shouldCreate = options.forceCreate === true || cards.length > 0 || auxTabs.length > 0 || hasUsage;

  if (!existing) {
    if (!shouldCreate) return;
    canvasState.addNode({
      id,
      type: 'context',
      position: { x: 1130, y: 80 },
      size: { width: 320, height: 400 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: mergedData,
    });
    return;
  }

  canvasState.updateNode(id, { data: mergedData });
}

interface ReceiptNode {
  id: string;
  title: string;
  boardId: string | null;
  reason?: string;
  /** Edited cards: what the edit did ("rewrote the second paragraph"). */
  change?: string;
  /** Edited cards: the text before and after, cut around the first difference, for "See change". */
  before?: string;
  after?: string;
}

/**
 * What an agent session did with the board's context (docs/design/AgentContext.dc.html
 * lens and receipt): nodes read since it attached, pins it made, nodes it created and
 * edited, and pinned nodes whose content changed after the latest read.
 */
function sessionContextActivity(
  nodes: CanvasNodeState[],
  startedAt: string | null,
  addedIds: Set<string>,
  modifiedIds: Set<string>,
  beforeNodes: Map<string, CanvasNodeState>,
): {
  read: ReceiptNode[];
  pinned: ReceiptNode[];
  created: ReceiptNode[];
  edited: ReceiptNode[];
  changedSinceRead: ReceiptNode[];
} {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boardId = canvasState.activeBoardId;
  const entry = (node: CanvasNodeState): ReceiptNode => ({
    id: node.id,
    boardId,
    title: typeof node.data.title === 'string' && node.data.title.trim() ? node.data.title : node.id,
  });
  const read = startedAt
    ? canvasState.getReadNodeIdsSince(boardId, startedAt).flatMap((id) => {
        const node = byId.get(id);
        return node ? [entry(node)] : [];
      })
    : [];
  const pinned = Object.entries(canvasState.getContextPinMeta()).flatMap(([id, meta]) => {
    const node = byId.get(id);
    if (!node || meta.pinnedBy.actor !== 'agent' || !startedAt || meta.pinnedAt < startedAt) return [];
    return [{ ...entry(node), ...(meta.reason ? { reason: meta.reason } : {}) }];
  });
  const created = nodes.filter((node) => addedIds.has(node.id) && node.createdBy?.actor === 'agent').map(entry);
  const edited = nodes
    .filter((node) => modifiedIds.has(node.id) && node.lastEditedBy?.actor === 'agent')
    .map((node) => {
      const before = beforeNodes.get(node.id);
      return before
        ? { ...entry(node), change: describeEdit(before, node), ...changeExcerpts(cardText(before), cardText(node)) }
        : entry(node);
    });
  const readStatus = new Map(canvasState.getNodeReadStatus(boardId).map((status) => [status.nodeId, status]));
  const changedSinceRead = [...canvasState.contextPinnedNodeIds].flatMap((id) => {
    const node = byId.get(id);
    const status = readStatus.get(id);
    // Only pins this session read: the receipt says "changed after <agent> read it".
    const readThisSession = status && startedAt !== null && status.lastReadAt >= startedAt;
    return node && status && readThisSession && (node.contentRevision ?? 0) > status.readRevision ? [entry(node)] : [];
  });
  return { read, pinned, created, edited, changedSinceRead };
}
export function wireSessionReceipts(
  emitPrimaryWorkbenchEvent: (event: string, payload: PrimaryWorkbenchEventPayload) => void,
) {
  // Session receipt (rail-chrome-v2 phase 5, design item 2). The snapshot is
  // taken when a session ATTACHES — the board before the agent touched it — so
  // the receipt's View diff shows exactly what the session did and a restore
  // undoes it. (A detach-time snapshot would equal the current board.)
  agentPresence.setSessionStartListener((presence) => {
    if (canvasState.getLayout().nodes.length === 0) return null;
    const startedAt = new Date().toISOString();
    return canvasState.saveSnapshot(`Before session · ${presence.label} · ${startedAt.slice(11, 16)}`)?.id ?? null;
  });
  agentPresence.setSessionEndListener((presence, startSnapshotId, endedBy, startedAt) => {
    const ax = canvasState.getAxState();
    const endedAt = new Date().toISOString();
    const layout = canvasState.getLayout();
    let snapshot = startSnapshotId
      ? (canvasState.listSnapshots({ all: true }).find((entry) => entry.id === startSnapshotId) ?? null)
      : null;
    let unchanged = !startSnapshotId && layout.nodes.length === 0;
    // Nodes the session added and changed: the diff against the start snapshot,
    // or every node when the board was empty at attach (no snapshot was taken).
    let addedIds = startSnapshotId ? new Set<string>() : new Set(layout.nodes.map((node) => node.id));
    let modifiedIds = new Set<string>();
    let beforeNodes = new Map<string, CanvasNodeState>();
    // A session that changed NOTHING on the board leaves no snapshot behind —
    // session churn (idle timeouts, receipt tests, attach/detach cycles) was
    // flooding the History drawer with identical boards.
    if (snapshot) {
      const snapData = canvasState.getSnapshotData(snapshot.id);
      if (snapData) {
        const diff = diffLayouts(snapData.name, snapData, layout);
        addedIds = new Set(diff.addedNodes.map((node) => node.id));
        modifiedIds = new Set(diff.modifiedNodes.map((node) => node.id));
        beforeNodes = new Map(snapData.nodes.map((node) => [node.id, node]));
        if (
          diff.addedNodes.length === 0 &&
          diff.removedNodes.length === 0 &&
          diff.modifiedNodes.length === 0 &&
          diff.addedEdges.length === 0 &&
          diff.removedEdges.length === 0
        ) {
          canvasState.deleteSnapshot(snapshot.id);
          snapshot = null;
          unchanged = true;
        }
      }
    }
    // A human-started session was named after the agent that filled it; the
    // snapshot taken at attach still carries the placeholder — settle it now.
    if (snapshot?.name.includes(HUMAN_STARTED_SESSION_LABEL) && presence.label !== HUMAN_STARTED_SESSION_LABEL) {
      const name = snapshot.name.replace(HUMAN_STARTED_SESSION_LABEL, presence.label);
      if (canvasState.renameSnapshot(snapshot.id, name)) snapshot.name = name;
    }
    // Three DIFFERENT outcomes, never one "vetoed" pile: a cancelled item was
    // withdrawn (duplicate, scratch), a rejected gate is a human's explicit no,
    // and a held gate is a TTL expiry nobody answered. The receipt tells them apart.
    const counts = {
      items: ax.workItems.length,
      done: ax.workItems.filter((item) => item.status === 'done').length,
      cancelled: ax.workItems.filter((item) => item.status === 'cancelled').length,
      rejected: ax.approvalGates.filter((gate) => gate.status === 'rejected').length,
      held: ax.approvalGates.filter((gate) => gate.status === 'held').length,
    };
    const context = sessionContextActivity(layout.nodes, startedAt, addedIds, modifiedIds, beforeNodes);
    // Reading or pinning is something the human wants to see even when the
    // board itself did not change ("did the agent read what I pinned?").
    if (context.read.length > 0 || context.pinned.length > 0) unchanged = false;
    // No agent `sessionId` here: the SSE envelope reserves that key for the
    // workbench session and would overwrite it. The label is what the receipt shows.
    emitPrimaryWorkbenchEvent('agent-session-ended', {
      label: presence.label,
      // The writer key (the envelope reserves `sessionId`): the client's live lens matches on it.
      writer: presence.sessionId,
      parentAgentId: presence.parentAgentId ?? null,
      startedAt,
      endedAt,
      endedBy,
      counts,
      unchanged,
      snapshot: snapshot ? { id: snapshot.id, name: snapshot.name, boardId: canvasState.activeBoardId } : null,
      context,
    });
  });
}
export function createWorkbenchSync(
  primaryWorkbenchSessionId: string,
  broadcastWorkbenchEvent: (event: string, payload: PrimaryWorkbenchEventPayload) => void,
  enqueuePrimaryWorkbenchIntent: (
    type: PrimaryWorkbenchIntent['type'],
    payload: PrimaryWorkbenchEventPayload,
  ) => PrimaryWorkbenchIntent,
  disposed: () => boolean,
) {
  // Maps responseNodeId -> thread prompt node ID for O(1) routing of response events
  const serverResponseToThreadMap = new Map<string, string>();

  let primaryWorkbenchCanvasPromptHandler: PrimaryWorkbenchCanvasPromptHandler | null = null;

  function setPrimaryWorkbenchCanvasPromptHandler(handler: PrimaryWorkbenchCanvasPromptHandler | null): void {
    primaryWorkbenchCanvasPromptHandler = handler;
  }

  async function handleCanvasPrompt(req: Request): Promise<Response> {
    const body = await readJson(req);
    if (disposed()) return responseText('Workbench session ended', 409);
    if (body === null) return malformedJsonResponse();
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return responseText('Missing prompt text', 400);

    const threadNodeId = typeof body.threadNodeId === 'string' ? body.threadNodeId : undefined;
    const position = body.position as { x: number; y: number } | undefined;
    const parentNodeId = typeof body.parentNodeId === 'string' ? body.parentNodeId : undefined;
    const MAX_CONTEXT_NODES = 20;
    let contextNodeIds = Array.isArray(body.contextNodeIds)
      ? (body.contextNodeIds.filter((id: unknown) => typeof id === 'string') as string[]).slice(0, MAX_CONTEXT_NODES)
      : [];

    if (contextNodeIds.length === 0 && canvasState.contextPinnedNodeIds.size > 0) {
      contextNodeIds = Array.from(canvasState.contextPinnedNodeIds).slice(0, MAX_CONTEXT_NODES);
    }

    // ── Thread reply: append user turn to existing thread node ──
    if (threadNodeId) {
      let threadNode = canvasState.getNode(threadNodeId);
      if (!threadNode) {
        const promptCount = canvasState
          .getLayout()
          .nodes.filter((n) => n.type === 'prompt' || n.type === 'response').length;
        const pos = position ?? { x: 380 + promptCount * 30, y: 1260 + promptCount * 30 };
        canvasState.addNode({
          id: threadNodeId,
          type: 'prompt',
          position: pos,
          size: { width: 520, height: 400 },
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: {
            text,
            turns: [],
            threadStatus: 'draft',
            contextNodeIds: contextNodeIds.length > 0 ? contextNodeIds : undefined,
          },
        });
        if (parentNodeId && canvasState.getNode(parentNodeId)) {
          canvasState.addEdge({
            id: `edge-${parentNodeId}-${threadNodeId}`,
            from: parentNodeId,
            to: threadNodeId,
            type: 'flow',
            style: 'dashed',
          });
        }
        for (const ctxId of contextNodeIds) {
          if (canvasState.getNode(ctxId)) {
            canvasState.addEdge({
              id: `edge-ctx-${ctxId}-${threadNodeId}`,
              from: ctxId,
              to: threadNodeId,
              type: 'references',
              style: 'dashed',
            });
          }
        }
        const createdThreadNode = canvasState.getNode(threadNodeId);
        if (!createdThreadNode) {
          return responseJson({ ok: false, error: 'Failed to initialize canvas thread.' }, 500);
        }
        threadNode = createdThreadNode;
      }

      const MAX_THREAD_TURNS = 100;
      const existingTurnCount = Array.isArray(threadNode.data.turns) ? (threadNode.data.turns as unknown[]).length : 0;
      if (existingTurnCount >= MAX_THREAD_TURNS) {
        return responseText('Thread has reached the maximum number of turns', 400);
      }

      const currentTurns = Array.isArray(threadNode.data.turns)
        ? [...(threadNode.data.turns as Array<Record<string, unknown>>)]
        : [];
      currentTurns.push({ role: 'user', text, status: 'pending' });

      if (contextNodeIds.length === 0 && Array.isArray(threadNode.data.contextNodeIds)) {
        contextNodeIds = threadNode.data.contextNodeIds as string[];
      }

      // Turns are only appended or updated in place, so this index stays the reply's.
      const replyIndex = currentTurns.length - 1;
      canvasState.updateNode(threadNodeId, {
        data: { ...threadNode.data, turns: currentTurns, threadStatus: 'pending' },
      });
      setPromptProducerLive(threadNodeId, true);

      let enrichedText = text;
      if (contextNodeIds.length > 0) {
        const preamble = buildSelectionContextPreamble(contextNodeIds);
        if (preamble) {
          enrichedText = `${preamble}User question: ${text}`;
        }
      }

      broadcastWorkbenchEvent('canvas-prompt-created', {
        nodeId: threadNodeId,
        threadNodeId,
        text,
        sessionId: primaryWorkbenchSessionId,
        timestamp: new Date().toISOString(),
      });

      broadcastWorkbenchEvent('canvas-prompt-status', {
        nodeId: threadNodeId,
        status: 'pending',
      });

      const promptRequest: PrimaryWorkbenchCanvasPromptRequest = {
        nodeId: threadNodeId,
        text: enrichedText,
        displayText: text,
        parentNodeId: threadNodeId,
        contextNodeIds,
      };

      if (primaryWorkbenchCanvasPromptHandler) {
        try {
          await primaryWorkbenchCanvasPromptHandler(promptRequest);
        } catch (error) {
          if (disposed()) return responseText('Workbench session ended', 409);
          const message = error instanceof Error ? error.message : String(error);
          // Withdraw only this reply, as the client does; a thread left `pending` blocks board moves
          // forever. Responses that streamed while the handler ran stay.
          const current = canvasState.getNode(threadNodeId);
          const latestTurns = (Array.isArray(current?.data.turns) ? current?.data.turns : []) as Array<
            Record<string, unknown>
          >;
          const reply = latestTurns[replyIndex];
          if (current && reply?.role === 'user' && reply.text === text) {
            const turns = latestTurns.filter((_turn, index) => index !== replyIndex);
            const streaming = turns.some((turn) => turn.role === 'assistant' && turn.status === 'streaming');
            const threadStatus = streaming ? 'streaming' : turns.length > 0 ? 'answered' : 'draft';
            canvasState.updateNode(threadNodeId, { data: { ...current.data, turns, threadStatus } });
            if (!streaming) setPromptProducerLive(threadNodeId, false);
          }
          broadcastWorkbenchEvent('canvas-prompt-status', {
            nodeId: threadNodeId,
            status: 'error',
            error: message,
          });
          return responseJson({ ok: false, error: message }, 409);
        }
      } else {
        enqueuePrimaryWorkbenchIntent('canvas-prompt', {
          nodeId: threadNodeId,
          text: enrichedText,
          parentNodeId: threadNodeId,
          contextNodeIds,
        });
      }

      return responseJson({ ok: true, nodeId: threadNodeId });
    }

    // ── New prompt: create fresh prompt node ──
    const suffix = Math.random().toString(36).slice(2, 8);
    const nodeId = `prompt-${Date.now()}-${suffix}`;

    const promptCount = canvasState
      .getLayout()
      .nodes.filter((n) => n.type === 'prompt' || n.type === 'response').length;
    const pos = position ?? { x: 380 + promptCount * 30, y: 1260 + promptCount * 30 };

    let enrichedText = text;
    if (contextNodeIds.length > 0) {
      const preamble = buildSelectionContextPreamble(contextNodeIds);
      if (preamble) {
        enrichedText = `${preamble}User question: ${text}`;
      }
    }

    canvasState.addNode({
      id: nodeId,
      type: 'prompt',
      position: pos,
      size: { width: 520, height: 400 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: {
        text,
        turns: [{ role: 'user', text, status: 'pending' }],
        threadStatus: 'pending',
        status: 'pending',
        parentNodeId,
        contextNodeIds: contextNodeIds.length > 0 ? contextNodeIds : undefined,
      },
    });
    setPromptProducerLive(nodeId, true);

    if (parentNodeId && canvasState.getNode(parentNodeId)) {
      canvasState.addEdge({
        id: `edge-${parentNodeId}-${nodeId}`,
        from: parentNodeId,
        to: nodeId,
        type: 'flow',
        style: 'dashed',
      });
    }

    for (const ctxId of contextNodeIds) {
      if (canvasState.getNode(ctxId)) {
        canvasState.addEdge({
          id: `edge-ctx-${ctxId}-${nodeId}`,
          from: ctxId,
          to: nodeId,
          type: 'references',
          style: 'dashed',
        });
      }
    }

    broadcastWorkbenchEvent('canvas-prompt-created', {
      nodeId,
      text,
      position: pos,
      parentNodeId,
      contextNodeIds,
      sessionId: primaryWorkbenchSessionId,
      timestamp: new Date().toISOString(),
    });

    const promptRequest: PrimaryWorkbenchCanvasPromptRequest = {
      nodeId,
      text: enrichedText,
      displayText: text,
      ...(parentNodeId ? { parentNodeId } : {}),
      contextNodeIds,
    };

    if (primaryWorkbenchCanvasPromptHandler) {
      try {
        await primaryWorkbenchCanvasPromptHandler(promptRequest);
      } catch (error) {
        if (disposed()) return responseText('Workbench session ended', 409);
        const message = error instanceof Error ? error.message : String(error);
        // The caller gets the error; a prompt card left `pending` would block board moves forever.
        if (canvasState.getNode(nodeId)?.data.threadStatus === 'pending') {
          canvasState.removeNode(nodeId);
          setPromptProducerLive(nodeId, false);
        }
        broadcastWorkbenchEvent('canvas-prompt-status', {
          nodeId,
          status: 'error',
          error: message,
        });
        return responseJson({ ok: false, error: message }, 409);
      }
    } else {
      enqueuePrimaryWorkbenchIntent('canvas-prompt', {
        nodeId,
        text: enrichedText,
        parentNodeId,
        contextNodeIds,
      });
    }

    return responseJson({ ok: true, nodeId });
  }

  function syncEventToCanvasState(event: string, payload: PrimaryWorkbenchEventPayload): void {
    if (event === 'workbench-open') {
      const path = payload.path as string;
      if (!path) return;
      const title = (payload.title as string) || basename(path);
      const id = `md-${hashPath(path)}`;

      if (!canvasState.getNode(id)) {
        const placement = getMarkdownPlacement();
        canvasState.addNode({
          id,
          type: 'markdown',
          position: placement,
          size: { width: 720, height: 600 },
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: { path, title, content: '', rendered: '' },
        });
      } else {
        const existing = canvasState.getNode(id);
        if (!existing) return;
        canvasState.updateNode(id, { data: { ...existing.data, path, title } });
      }

      broadcastWorkbenchEvent('canvas-layout-update', {
        layout: canvasState.getLayout(),
        sessionId: primaryWorkbenchSessionId,
        timestamp: new Date().toISOString(),
      });
    } else if (event === 'ext-app-open') {
      const toolCallId = payload.toolCallId as string;
      if (!toolCallId) return;
      const id =
        typeof payload.nodeId === 'string' && payload.nodeId.length > 0
          ? payload.nodeId
          : toolCallId.startsWith('ext-app-')
            ? toolCallId
            : `ext-app-${toolCallId}`;
      const dataPatch = {
        mode: 'ext-app',
        toolCallId,
        nodeId: id,
        ...(typeof payload.title === 'string' && payload.title.trim().length > 0
          ? { title: payload.title.trim() }
          : {}),
        html: payload.html,
        toolInput: payload.toolInput,
        serverName: payload.serverName,
        toolName: payload.toolName,
        appSessionId: payload.appSessionId,
        transportConfig: payload.transportConfig,
        resourceUri: payload.resourceUri,
        toolDefinition: payload.toolDefinition,
        resourceMeta: payload.resourceMeta,
        sessionStatus: payload.sessionStatus,
        sessionError: payload.sessionError,
        hostMode: 'hosted',
        trustedDomain: true,
        ...(payload.chartConfig ? { chartConfig: payload.chartConfig } : {}),
      };
      const existing = canvasState.getNode(id);
      if (existing) {
        const previousSessionId = nodeAppSessionId(existing);
        const nextSessionId = typeof payload.appSessionId === 'string' ? payload.appSessionId : null;
        if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) {
          closeMcpAppSession(previousSessionId);
        }
        canvasState.updateNode(id, {
          data: { ...existing.data, ...dataPatch },
          ...extAppEventGeometryPatch(existing, payload),
        });
      } else {
        const reusableNodeId =
          typeof payload.serverName === 'string' &&
          typeof payload.toolName === 'string' &&
          payload.serverName &&
          payload.toolName
            ? findReusableCanvasExtAppNodeId(payload.serverName, payload.toolName)
            : null;
        if (reusableNodeId) {
          const reusableNode = canvasState.getNode(reusableNodeId);
          if (!reusableNode) return;
          const previousSessionId = nodeAppSessionId(reusableNode);
          const nextSessionId = typeof payload.appSessionId === 'string' ? payload.appSessionId : null;
          if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) {
            closeMcpAppSession(previousSessionId);
          }
          canvasState.updateNode(reusableNodeId, {
            data: { ...reusableNode.data, ...dataPatch },
            ...extAppEventGeometryPatch(reusableNode, payload),
          });
          return;
        }
        const pw = typeof payload.width === 'number' ? payload.width : 720;
        const ph = typeof payload.height === 'number' ? payload.height : 500;
        const autoPos = findOpenCanvasPosition(canvasState.getLayout().nodes, pw, ph);
        const px = typeof payload.x === 'number' ? payload.x : autoPos.x;
        const py = typeof payload.y === 'number' ? payload.y : autoPos.y;
        canvasState.addNode({
          id,
          type: 'mcp-app',
          position: { x: px, y: py },
          size: { width: pw, height: ph },
          zIndex: 1,
          collapsed: false,
          pinned: false,
          data: dataPatch,
        });
      }
    } else if (event === 'ext-app-update') {
      canvasState.withSuppressedRecording(() => {
        const toolCallId = payload.toolCallId as string;
        if (!toolCallId) return;
        const payloadNodeId = typeof payload.nodeId === 'string' ? payload.nodeId : '';
        const id =
          (payloadNodeId && canvasState.getNode(payloadNodeId) ? payloadNodeId : null) ||
          findCanvasExtAppNodeId(toolCallId) ||
          (typeof payload.serverName === 'string' && typeof payload.toolName === 'string'
            ? findOnlyPendingCanvasExtAppNodeId(payload.serverName, payload.toolName)
            : null);
        if (!id) return;
        const existing = canvasState.getNode(id);
        if (existing) {
          canvasState.updateNode(id, { data: { ...existing.data, html: payload.html } });
        }
      });
    } else if (event === 'ext-app-result') {
      canvasState.withSuppressedRecording(() => {
        const toolCallId = payload.toolCallId as string;
        if (!toolCallId) return;
        const payloadNodeId = typeof payload.nodeId === 'string' ? payload.nodeId : '';
        const id =
          (payloadNodeId && canvasState.getNode(payloadNodeId) ? payloadNodeId : null) ||
          findCanvasExtAppNodeId(toolCallId) ||
          (typeof payload.serverName === 'string' && typeof payload.toolName === 'string'
            ? findOnlyPendingCanvasExtAppNodeId(payload.serverName, payload.toolName)
            : null);
        if (!id) return;
        if (payload.success === false) {
          closeNodeAppSession(canvasState.getNode(id));
          canvasState.removeNode(id);
          return;
        }
        const existing = canvasState.getNode(id);
        if (existing) {
          canvasState.updateNode(id, {
            data: {
              ...existing.data,
              toolResult: normalizeExtAppToolResult({
                result: payload.result,
                success: typeof payload.success === 'boolean' ? payload.success : undefined,
                error: typeof payload.error === 'string' ? payload.error : undefined,
                content: typeof payload.content === 'string' ? payload.content : undefined,
                detailedContent: typeof payload.detailedContent === 'string' ? payload.detailedContent : undefined,
              }),
            },
          });
        }
      });
    } else if (event === 'context-cards') {
      syncContextNodeToCanvasState({ cards: Array.isArray(payload.cards) ? payload.cards : [] }, { forceCreate: true });
    } else if (event === 'context-usage') {
      syncContextNodeToCanvasState({
        currentTokens: payload.currentTokens,
        tokenLimit: payload.tokenLimit,
        messagesLength: payload.messagesLength,
        utilization: payload.utilization,
        nearLimit: payload.nearLimit,
      });
      // The same numbers feed the top-bar context meter of the attached session.
      const used = Number(payload.currentTokens);
      const total = Number(payload.tokenLimit);
      if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
        agentPresence.reportContextUsage({ used: Math.max(0, used), total });
      }
    } else if (event === 'aux-open') {
      const existing = canvasState.getNode('context-main');
      const auxTabs = Array.isArray(existing?.data.auxTabs)
        ? [...(existing.data.auxTabs as Array<Record<string, unknown>>), payload]
        : [payload];
      syncContextNodeToCanvasState({ auxTabs }, { forceCreate: true });
    } else if (event === 'aux-close') {
      const existing = canvasState.getNode('context-main');
      if (!existing) return;
      if (payload.mode === 'all') {
        syncContextNodeToCanvasState({ auxTabs: [] });
        return;
      }
      const auxTabs = Array.isArray(existing.data.auxTabs)
        ? (existing.data.auxTabs as Array<Record<string, unknown>>).filter((tab) => tab.id !== payload.id)
        : [];
      syncContextNodeToCanvasState({ auxTabs });
    } else if (event === 'canvas-status' || event === 'execution-phase') {
      const id = 'status-main';
      if (!canvasState.getNode(id)) {
        canvasState.addNode({
          id,
          type: 'status',
          position: { x: 40, y: 80 },
          size: { width: 300, height: 120 },
          zIndex: 0,
          collapsed: false,
          pinned: false,
          data: { phase: 'idle', message: '', elapsed: 0 },
        });
      }
    } else if (event === 'canvas-response-start') {
      const responseNodeId = payload.responseNodeId as string;
      const promptNodeId = payload.promptNodeId as string;
      if (!responseNodeId) return;

      const promptNode = promptNodeId ? canvasState.getNode(promptNodeId) : null;
      if (promptNode && Array.isArray(promptNode.data.turns)) {
        // A new response supersedes the thread's active one: its stream ends here,
        // and its late deltas no longer route to this thread.
        const superseded = promptNode.data._activeResponseId;
        if (typeof superseded === 'string') serverResponseToThreadMap.delete(superseded);
        serverResponseToThreadMap.set(responseNodeId, promptNodeId);
        setPromptProducerLive(promptNodeId, true);
        const currentTurns = (promptNode.data.turns as Array<Record<string, unknown>>).map((turn) =>
          turn.role === 'assistant' && turn.status === 'streaming' ? { ...turn, status: 'complete' } : turn,
        );
        currentTurns.push({ role: 'assistant', text: '', status: 'streaming', responseId: responseNodeId });
        canvasState.updateNode(promptNodeId, {
          data: {
            ...promptNode.data,
            turns: currentTurns,
            threadStatus: 'streaming',
            _activeResponseId: responseNodeId,
          },
        });
        return;
      }

      const pos = promptNode
        ? { x: promptNode.position.x, y: promptNode.position.y + promptNode.size.height + 24 }
        : { x: 380, y: 1480 };

      canvasState.addNode({
        id: responseNodeId,
        type: 'response',
        position: pos,
        size: { width: 720, height: 400 },
        zIndex: 1,
        collapsed: false,
        pinned: false,
        data: { content: '', status: 'streaming', promptNodeId },
      });
      setPromptProducerLive(responseNodeId, true);

      if (promptNodeId) {
        canvasState.addEdge({
          id: `edge-${promptNodeId}-${responseNodeId}`,
          from: promptNodeId,
          to: responseNodeId,
          type: 'flow',
          animated: true,
        });
      }
    } else if (event === 'canvas-response-delta') {
      const responseNodeId = payload.responseNodeId as string;
      if (!responseNodeId) return;

      const threadId = serverResponseToThreadMap.get(responseNodeId);
      if (threadId) {
        const node = canvasState.getNode(threadId);
        if (node && Array.isArray(node.data.turns)) {
          // Write to this response's own turn: a reply sent mid-stream is now the last turn.
          const currentTurns = (node.data.turns as Array<Record<string, unknown>>).map((turn) =>
            turn.responseId === responseNodeId
              ? { ...turn, text: payload.content as string, status: 'streaming' }
              : turn,
          );
          const threadStatus = node.data.threadStatus === 'pending' ? 'pending' : 'streaming';
          canvasState.updateNode(threadId, { data: { ...node.data, turns: currentTurns, threadStatus } });
          return;
        }
      }

      const existing = canvasState.getNode(responseNodeId);
      if (existing) {
        canvasState.updateNode(responseNodeId, {
          data: { ...existing.data, content: payload.content, status: 'streaming' },
        });
      }
    } else if (event === 'canvas-response-complete') {
      const responseNodeId = payload.responseNodeId as string;
      if (!responseNodeId) return;

      const threadId = serverResponseToThreadMap.get(responseNodeId);
      if (threadId) {
        const node = canvasState.getNode(threadId);
        if (node && Array.isArray(node.data.turns)) {
          const currentTurns = (node.data.turns as Array<Record<string, unknown>>).map((turn) =>
            turn.responseId === responseNodeId
              ? { ...turn, text: payload.content as string, status: 'complete' }
              : turn,
          );
          // A reply sent while this response streamed keeps the thread pending for its own answer.
          const awaitingReply = node.data.threadStatus === 'pending';
          canvasState.updateNode(threadId, {
            data: {
              ...node.data,
              turns: currentTurns,
              threadStatus: awaitingReply ? 'pending' : 'answered',
              _activeResponseId: undefined,
            },
          });
          if (!awaitingReply) setPromptProducerLive(threadId, false);
        }
        serverResponseToThreadMap.delete(responseNodeId);
        return;
      }

      const existing = canvasState.getNode(responseNodeId);
      if (existing) {
        canvasState.updateNode(responseNodeId, {
          data: { ...existing.data, content: payload.content, status: 'complete' },
        });
      }
      setPromptProducerLive(responseNodeId, false);
      const promptNodeId = existing?.data.promptNodeId as string | undefined;
      if (promptNodeId) {
        const edgeId = `edge-${promptNodeId}-${responseNodeId}`;
        const edge = canvasState.getEdges().find((e) => e.id === edgeId);
        if (edge) {
          canvasState.removeEdge(edgeId);
          canvasState.addEdge({ ...edge, animated: false });
        }
      }

      if (promptNodeId) {
        const promptNode = canvasState.getNode(promptNodeId);
        if (promptNode) {
          canvasState.updateNode(promptNodeId, {
            data: { ...promptNode.data, status: 'answered', responseNodeId },
          });
        }
      }
    }
  }
  return {
    setPrimaryWorkbenchCanvasPromptHandler,
    handleCanvasPrompt,
    syncEventToCanvasState,
    serverResponseToThreadMap,
  };
}
