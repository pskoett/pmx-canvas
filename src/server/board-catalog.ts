import {
  prepareBoardMove,
  type BoardMoveInput,
  type BoardMovePreview,
  type BoardMoveResult,
  type MoveBoard,
} from './board-move.js';
import { recordCardRelocation } from './card-relocation.js';
import type { CanvasPersistence, LiveBoardState } from './canvas-persistence.js';
import { randomUUID } from 'node:crypto';
import { currentActor } from './attribution.js';
import type { CanvasEdge, CanvasLayout, CanvasNodeState } from './canvas-types.js';
import { resolveWikiLinks } from './wiki-links.js';
import { wikiLinksFromData } from '../shared/memory-graph.js';
import { relationSourceEnd } from '../shared/relations.js';
import { humanPresence } from './human-presence.js';
import { OperationError } from './operations/types.js';
import { createEmptyAxState } from './ax-state.js';
import { computeGroupBounds, computeManualGroupLayout, computePackedGroupLayout } from './placement.js';
import {
  saveStateToDB,
  commitBoardChange,
  assertBoardStorageVersion,
  type CanvasTheme,
  advanceContextBriefCursor,
  readContextBriefCursor,
  createBoardInDB,
  createBoardWithStateInDB,
  loadStateFromDB,
  listBoardsFromDB,
  updateBoardInDB,
  setBoardPinInDB,
  getBoardFromDB,
  type CanvasBoard,
  type PersistedCanvasState,
} from './canvas-db.js';
import {
  copyBoardAttachments,
  createImport,
  getImport,
  getAttachment,
  listImports,
  readAttachmentBytes,
  storeAttachment,
  updateImport,
  type Attachment,
  type DocumentImport,
  type DocumentImportStatus,
  type ImportSection,
} from './document-import.js';

/** The relation itself, without its authorship and revision fields. */
export function edgeWithoutStamp(edge: CanvasEdge): CanvasEdge {
  const { revision: _r, changedBy: _cb, changedAt: _ca, createdBy: _crb, createdAt: _cra, ...rest } = edge;
  return rest;
}
interface CatalogHost {
  activeBoardId(): string | null;
  liveBoard(id: string): LiveBoardState | undefined;
  pinsChanged(): void;
  flushToDisk(): void;
  readBoard(
    id: string,
    blobs?: boolean,
  ): { board: CanvasBoard; layout: CanvasLayout; state: PersistedCanvasState } | null;
  normalizeNode(node: CanvasNodeState): CanvasNodeState;
  invalidateRelationTarget(boardId: string, nodeId: string): void;
  createStoredCreation<T extends CanvasNodeState | CanvasEdge>(
    boardId: string,
    requestId: string | undefined,
    fingerprint: string,
    build: (state: PersistedCanvasState, invalidate: (boardId: string, nodeId: string) => void) => T,
  ): T;
}
export class BoardCatalog {
  constructor(
    private readonly persistence: CanvasPersistence,
    private readonly host: CatalogHost,
  ) {}

  getHomeBoardContext(): CanvasLayout['boardContext'] {
    if (this.host.activeBoardId()) return undefined;
    const last = this.listBoards().find((board) => board.lastOpenedAt !== null);
    return {
      status: 'no-board-open',
      message: 'No board open.',
      lastBoard: last ? { id: last.id, name: last.name } : null,
    };
  }

  /** Synchronous, owner-controlled static creation. No board activation or runtime hydration. */
  createStoredNode(
    boardId: string,
    requestId: string | undefined,
    fingerprint: string,
    build: (nodes: CanvasNodeState[]) => CanvasNodeState,
  ): CanvasNodeState {
    return this.host.createStoredCreation(boardId, requestId, fingerprint, (state, invalidate) => {
      const next = this.stampStoredNode(this.host.normalizeNode(build(state.nodes)), state);
      if (next.type === 'markdown') {
        const catalog = listBoardsFromDB(this.persistence.db!).map((board) => ({
          id: board.id,
          name: board.name,
          cards: (board.id === boardId
            ? [...state.nodes, next]
            : (loadStateFromDB(this.persistence.db!, board.id)?.nodes ?? [])
          ).map((card) => ({ id: card.id, title: typeof card.data.title === 'string' ? card.data.title : card.id })),
        }));
        next.data.wikiLinks = resolveWikiLinks(String(next.data.content ?? ''), [], catalog);
      }
      state.nodes.push(next);
      const links = next.type === 'markdown' ? wikiLinksFromData(next.data) : [];
      if (links.length) {
        invalidate(boardId, next.id);
        const targets = new Map(
          links.flatMap(({ target }) => (target?.cardId ? [[JSON.stringify(target), target] as const] : [])),
        );
        for (const target of targets.values()) invalidate(target.boardId, target.cardId!);
      }
      return next;
    });
  }

  private stampStoredNode(node: CanvasNodeState, state: PersistedCanvasState): CanvasNodeState {
    const now = new Date().toISOString();
    const provenance = node.data.provenance as { sourceKind?: string } | undefined;
    const imported =
      node.data.contentOrigin === 'imported' ||
      node.data.source !== undefined ||
      (provenance !== undefined && provenance.sourceKind !== 'recipe');
    return {
      ...node,
      createdBy: currentActor(),
      lastEditedBy: currentActor(),
      contentRevision: ++state.revisionState!.revision,
      contentChangedAt: now,
      freshnessStartedAt: imported ? undefined : now,
    };
  }

  createStoredGroup(
    boardId: string,
    requestId: string | undefined,
    fingerprint: string,
    build: (nodes: CanvasNodeState[]) => CanvasNodeState,
    childLayout?: 'grid' | 'column' | 'flow',
  ): CanvasNodeState {
    return this.host.createStoredCreation(boardId, requestId, fingerprint, (state) => {
      const group = this.stampStoredNode(this.host.normalizeNode(build(state.nodes)), state);
      const ids = group.data.children as string[];
      const children = ids.map((id) => state.nodes.find((node) => node.id === id)!);
      const affected = new Set(ids);
      // A group can itself be a member; moving its frame moves its descendants too.
      const move = (node: CanvasNodeState, position: { x: number; y: number }) => {
        const dx = position.x - node.position.x,
          dy = position.y - node.position.y;
        const descendants = new Set<string>([node.id]);
        for (const id of descendants) {
          const child = state.nodes.find((item) => item.id === id)!;
          affected.add(id);
          if (child.type === 'group') for (const nested of child.data.children as string[]) descendants.add(nested);
          child.position = { x: child.position.x + dx, y: child.position.y + dy };
        }
      };
      if (childLayout) {
        if (group.data.frameMode === 'manual') {
          const positions = computeManualGroupLayout(children, group, childLayout);
          for (const child of children) move(child, positions.get(child.id)!);
        } else {
          const packed = computePackedGroupLayout(children);
          for (const child of children) move(child, packed.positions.get(child.id)!);
          if (packed.bounds) {
            group.position = { x: packed.bounds.x, y: packed.bounds.y };
            group.size = { width: packed.bounds.width, height: packed.bounds.height };
          }
        }
      }
      // Detach from old parents before attaching. Refit only affected ancestors.
      const parents = new Set<string>();
      for (const child of children) {
        if (typeof child.data.parentGroup === 'string') parents.add(child.data.parentGroup);
        child.data = { ...child.data, parentGroup: group.id };
      }
      for (const parentId of parents) {
        const parent = state.nodes.find((node) => node.id === parentId)!;
        affected.add(parentId);
        parent.data = {
          ...parent.data,
          children: (parent.data.children as string[]).filter((id) => !ids.includes(id)),
        };
      }
      const refit = (parentId: string) => {
        const parent = state.nodes.find((node) => node.id === parentId)!;
        if (parent.data.frameMode === 'manual') return;
        affected.add(parentId);
        const bounds = computeGroupBounds(
          state.nodes.filter((node) => (parent.data.children as string[]).includes(node.id)),
        );
        if (bounds) {
          parent.position = { x: bounds.x, y: bounds.y };
          parent.size = { width: bounds.width, height: bounds.height };
        }
        if (typeof parent.data.parentGroup === 'string') {
          refit(parent.data.parentGroup);
        }
      };
      for (const parentId of parents) refit(parentId);
      for (const node of state.nodes.filter((item) => affected.has(item.id))) {
        const held = humanPresence.lockedNodes().get(node.id);
        if (held) throw new OperationError(`Node "${node.id}" is being edited by ${held} right now.`, 409);
        // Group membership is semantic; geometry alone does not renew freshness.
        if (ids.includes(node.id) || parents.has(node.id)) {
          delete node.data.agentSummary;
          delete node.data.summary;
          node.contentRevision = ++state.revisionState!.revision;
          node.lastEditedBy = currentActor();
          node.contentChangedAt = new Date().toISOString();
        }
      }
      state.nodes.push(group);
      return group;
    });
  }

  createStoredEdge(
    boardId: string,
    requestId: string | undefined,
    fingerprint: string,
    build: (nodes: CanvasNodeState[]) => CanvasEdge,
  ): CanvasEdge {
    return this.host.createStoredCreation(boardId, requestId, fingerprint, (state, invalidate) => {
      const edge = build(state.nodes);
      if (
        (!edge.toBoardId && edge.from === edge.to) ||
        state.edges.some(
          (item) =>
            item.from === edge.from &&
            item.to === edge.to &&
            item.toBoardId === edge.toBoardId &&
            item.type === edge.type &&
            item.kind === edge.kind,
        )
      )
        throw new OperationError('Duplicate or self-edge.');
      const targetBoard = edge.toBoardId ?? boardId;
      const target =
        targetBoard === boardId
          ? state.nodes.find((node) => node.id === edge.to)
          : this.host.readBoard(targetBoard)?.layout.nodes.find((node) => node.id === edge.to);
      for (const id of [edge.from, edge.to]) {
        const held = humanPresence.lockedNodes().get(id);
        if (held) throw new OperationError(`Node "${id}" is being edited by ${held} right now.`, 409);
      }
      const sourceEnd = relationSourceEnd(edge);
      const source = sourceEnd === 'to' ? target : state.nodes.find((node) => node.id === edge.from);
      const stamped = {
        ...edge,
        sourceRevision: sourceEnd ? source?.contentRevision : undefined,
        revision: ++state.revisionState!.revision,
        createdBy: currentActor(),
        changedBy: currentActor(),
        createdAt: new Date().toISOString(),
        changedAt: new Date().toISOString(),
      };
      state.edges.push(stamped);
      invalidate(boardId, edge.from);
      invalidate(targetBoard, edge.to);
      return stamped;
    });
  }

  /** Every board in the workspace, most recently opened first. */
  listBoards(): CanvasBoard[] {
    if (!this.persistence.db) return [];
    return listBoardsFromDB(this.persistence.db).map((board) => {
      const live = this.host.liveBoard(board.id);
      return live ? { ...board, nodeCount: live.nodes.size } : board;
    });
  }

  storeAttachment(input: {
    boardId: string;
    name: string;
    mime: string;
    bytes: Uint8Array;
    boardLimit?: { bytes: number; files: number };
  }): Attachment | null {
    if (!this.persistence.db) return null;
    if (input.boardId === this.host.activeBoardId()) this.host.flushToDisk();
    if (!getBoardFromDB(this.persistence.db, input.boardId)) return null;
    return storeAttachment(this.persistence.db, input);
  }
  getAttachment(id: string): Attachment | null {
    return this.persistence.db ? getAttachment(this.persistence.db, id) : null;
  }
  readAttachmentBytes(id: string): Uint8Array | null {
    return this.persistence.db ? readAttachmentBytes(this.persistence.db, id) : null;
  }
  createDocumentImport(attachmentId: string, position: { x: number; y: number }): DocumentImport | null {
    return this.persistence.db ? createImport(this.persistence.db, attachmentId, position) : null;
  }
  getDocumentImport(id: string): DocumentImport | null {
    return this.persistence.db ? getImport(this.persistence.db, id) : null;
  }
  listDocumentImports(boardId?: string): DocumentImport[] {
    return this.persistence.db ? listImports(this.persistence.db, boardId) : [];
  }
  updateDocumentImport(
    id: string,
    status: DocumentImportStatus,
    fields?: {
      sections?: ImportSection[];
      warnings?: string[];
      agentDescription?: string;
      reason?: string;
      committedNodeIds?: string[];
    },
  ): DocumentImport | null {
    return this.persistence.db ? updateImport(this.persistence.db, id, status, fields) : null;
  }

  getContextBriefCursor(boardId: string, consumer: string): number | null {
    return this.persistence.db ? readContextBriefCursor(this.persistence.db, boardId, consumer) : null;
  }

  advanceContextBriefCursor(boardId: string, consumer: string, revision: number): void {
    // A durable cursor must never get ahead of the board content it describes.
    if (boardId === this.host.activeBoardId()) this.host.flushToDisk();
    if (this.persistence.db) advanceContextBriefCursor(this.persistence.db, boardId, consumer, revision);
  }

  /** Creates a board without opening it. */
  createBoard(name: string, folder: string | null = null): CanvasBoard | null {
    if (!this.persistence.db) return null;
    return createBoardInDB(this.persistence.db, name, folder);
  }

  updateBoard(
    id: string,
    patch: Pick<Parameters<typeof updateBoardInDB>[2], 'name' | 'folder' | 'mapPosition' | 'relationVocabulary'>,
  ): boolean {
    return this.persistence.db ? updateBoardInDB(this.persistence.db, id, patch) : false;
  }

  setBoardReadme(id: string, nodeId: string | null): boolean {
    if (!this.persistence.db) return false;
    const read = this.host.readBoard(id, false);
    if (!read) return false;
    if (nodeId && !read.layout.nodes.some((node) => node.id === nodeId && node.type === 'markdown')) return false;
    return updateBoardInDB(this.persistence.db, id, { readmeNodeId: nodeId });
  }

  /**
   * Pin a board into the agent's working set (vision move 0a). Workspace-level:
   * survives board switches and restarts. A repeat pin keeps its first
   * attribution, like card pins. False when the board does not exist.
   */
  pinBoard(id: string, reason?: string): boolean {
    if (!this.persistence.db) return false;
    const board = this.listBoards().find((entry) => entry.id === id);
    if (!board) return false;
    if (board.pin) return true;
    const pinned = setBoardPinInDB(this.persistence.db, id, {
      pinnedBy: currentActor(),
      pinnedAt: new Date().toISOString(),
      ...(reason ? { reason } : {}),
    });
    if (pinned) this.host.pinsChanged();
    return pinned;
  }

  unpinBoard(id: string): boolean {
    if (!this.persistence.db) return false;
    const unpinned = setBoardPinInDB(this.persistence.db, id, null);
    if (unpinned) this.host.pinsChanged();
    return unpinned;
  }

  /** Bounded inactive-board creation; never replaces the state the human has open. */
  createBoardFromBoard(input: {
    sourceBoardId: string;
    name: string;
    folder?: string | null;
    nodeIds?: string[];
    includeReadme?: boolean;
    includeStructure?: boolean;
    requestId?: string;
  }): CanvasBoard | null {
    if (!this.persistence.db) return null;
    const source = this.host.readBoard(input.sourceBoardId, true);
    if (!source) return null;
    if (input.requestId) {
      const { requestId, ...options } = input;
      const actor = currentActor();
      const copy = commitBoardChange(
        this.persistence.db,
        source.board.id,
        'library',
        actor.agentId ?? null,
        requestId,
        'board.copy',
        JSON.stringify(options),
        () =>
          this.createBoardFromBoard({ ...options, nodeIds: options.nodeIds ?? source.layout.nodes.map((n) => n.id) })!,
      );
      if (!getBoardFromDB(this.persistence.db, copy.id))
        throw new OperationError('The copy has since been deleted.', 409);
      return copy;
    }
    const selected = new Set(input.nodeIds ?? []);
    if (input.includeReadme && source.board.readmeNodeId) selected.add(source.board.readmeNodeId);
    if (input.includeStructure) {
      for (const node of source.layout.nodes) {
        if (node.type === 'group') selected.add(node.id);
      }
    }
    const copied = source.layout.nodes.filter(
      (node) => selected.has(node.id) && !['prompt', 'response', 'trace', 'mcp-app'].includes(node.type),
    );
    const ids = new Map(copied.map((node) => [node.id, randomUUID()]));
    const referenceKeys = new Set([
      'nodeId',
      'nodeIds',
      'sourceNodeId',
      'targetNodeId',
      'embeddedNodeId',
      'embeddedNodeIds',
      'embeddedGraphId',
    ]);
    const remap = (value: unknown, key = ''): unknown => {
      if (typeof value === 'string') return referenceKeys.has(key) ? (ids.get(value) ?? null) : value;
      if (Array.isArray(value)) return value.map((item) => remap(item, key)).filter((item) => item !== null);
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, remap(item, key)]),
        );
      }
      return value;
    };
    const actor = currentActor();
    const nodes: CanvasNodeState[] = copied.map((node, index) => {
      const data = remap(node.data) as Record<string, unknown>;
      if (node.type === 'graph' || node.type === 'json-render') {
        data.url = `/api/canvas/json-render/view?nodeId=${encodeURIComponent(ids.get(node.id)!)}`;
      }
      delete data.axStep;
      delete data.axWorkStatus;
      delete data.workItemId;
      delete data.workItemBoardId;
      delete data.liveWorkAvailable;
      delete data.liveWorkSource;
      delete data.approvalGateId;
      delete data.parentGroup;
      if (typeof node.data.parentGroup === 'string' && ids.has(node.data.parentGroup)) {
        data.parentGroup = ids.get(node.data.parentGroup);
      }
      if (node.type === 'group')
        data.children = Array.isArray(node.data.children)
          ? node.data.children.flatMap((id) => (typeof id === 'string' && ids.has(id) ? [ids.get(id)!] : []))
          : [];
      return {
        ...node,
        id: ids.get(node.id)!,
        pinned: false,
        data,
        createdBy: actor,
        lastEditedBy: actor,
        contentRevision: index + 1,
        // The copy starts its own revision history; no read on it has carried links yet.
        linksRevision: 0,
      };
    });
    nodes.push({
      id: randomUUID(),
      type: 'board' as const,
      position: { x: 40, y: Math.max(40, ...nodes.map((node) => node.position.y + node.size.height + 40)) },
      size: { width: 360, height: 160 },
      zIndex: 1,
      collapsed: false,
      pinned: false,
      data: { title: source.board.name, boardId: source.board.id },
      createdBy: actor,
      lastEditedBy: actor,
      contentRevision: nodes.length + 1,
    });
    const edges = source.layout.edges
      .filter((edge) => ids.has(edge.from) && (edge.toBoardId || ids.has(edge.to)))
      .map((source) => edgeWithoutStamp(source))
      .map((edge) => ({
        ...edge,
        id: `${edge.id.startsWith('codegraph-') ? 'codegraph-' : edge.id.startsWith('boardmap-') ? 'boardmap-' : ''}${randomUUID()}`,
        from: ids.get(edge.from)!,
        to: edge.toBoardId ? edge.to : ids.get(edge.to)!,
      }));
    const state: PersistedCanvasState = {
      version: 1,
      theme: source.state.theme,
      viewport: { x: 0, y: 0, scale: 1 },
      nodes,
      edges,
      annotations: [],
      contextPins: [],
      ax: createEmptyAxState(),
      revisionState: { revision: nodes.length, floor: 0, tombstones: [] },
    };
    const board = createBoardWithStateInDB(
      this.persistence.db,
      input.name,
      input.folder ?? null,
      this.persistence.externalizePersistedStateBlobs(state),
      input.includeReadme && source.board.readmeNodeId ? (ids.get(source.board.readmeNodeId) ?? null) : null,
      (boardId, nodeId) => this.host.invalidateRelationTarget(boardId, nodeId),
    );
    updateBoardInDB(this.persistence.db, board.id, {
      previousBoardId: source.board.id,
      relationVocabulary: source.board.relationVocabulary,
    });
    board.previousBoardId = source.board.id;
    board.relationVocabulary = source.board.relationVocabulary;
    const referencedAttachmentIds = new Set<string>();
    for (const node of nodes) {
      if (typeof node.data.attachmentId === 'string') referencedAttachmentIds.add(node.data.attachmentId);
      const provenance = node.data.source;
      if (provenance && typeof provenance === 'object') {
        const sourceAttachmentId = (provenance as Record<string, unknown>).attachmentId;
        if (typeof sourceAttachmentId === 'string') referencedAttachmentIds.add(sourceAttachmentId);
      }
      delete node.data.importId;
    }
    const attachmentIds = copyBoardAttachments(this.persistence.db, source.board.id, board.id, referencedAttachmentIds);
    if (attachmentIds.size > 0) {
      const createdImportAttachments = new Set<string>();
      for (const row of this.persistence.db
        .query<{ id: string; data: string }, [string]>('SELECT id,data FROM nodes WHERE board_id=?')
        .all(board.id)) {
        const data = JSON.parse(row.data) as Record<string, unknown>;
        const old = typeof data.attachmentId === 'string' ? data.attachmentId : null;
        const sourceData =
          data.source && typeof data.source === 'object' ? (data.source as Record<string, unknown>) : null;
        const sourceOld = typeof sourceData?.attachmentId === 'string' ? sourceData.attachmentId : null;
        if (old && attachmentIds.has(old)) data.attachmentId = attachmentIds.get(old);
        if (sourceOld && attachmentIds.has(sourceOld))
          data.source = { ...sourceData, attachmentId: attachmentIds.get(sourceOld) };
        delete data.importId;
        this.persistence.db.run('UPDATE nodes SET data=? WHERE board_id=? AND id=?', [
          JSON.stringify(data),
          board.id,
          row.id,
        ]);
        if (old && attachmentIds.has(old) && !createdImportAttachments.has(old)) {
          createImport(this.persistence.db, attachmentIds.get(old)!, { x: 40, y: 260 });
          createdImportAttachments.add(old);
        }
      }
    }
    return board;
  }
  moveSelectionToNewBoard(
    input: BoardMoveInput,
    active: { id: string | null; storageVersion: number; theme: CanvasTheme },
    liveState: (id: string) => PersistedCanvasState | undefined,
    runtimeBlockers: () => ReadonlyMap<string, string>,
    apply: (state: PersistedCanvasState, affected: string[]) => void,
  ): { preview: BoardMovePreview } | { result: BoardMoveResult; replayed: boolean } {
    const db = this.persistence.db;
    if (!db) throw new OperationError('Moving cards requires persistent workspace storage.', 409);
    const name = input.name.trim();
    if (!name || name.length > 120) throw new OperationError('Board names must be 1–120 characters.');
    if (!input.requestId.trim() || input.requestId.length > 200)
      throw new OperationError('A move requires a requestId of 1–200 characters.');
    const normalized = { ...input, name, nodeIds: [...new Set(input.nodeIds)].sort() };
    const fingerprint = JSON.stringify({
      sourceBoardId: input.sourceBoardId,
      nodeIds: normalized.nodeIds,
      name,
      expectedRevision: input.expectedRevision,
    });
    let committed: PersistedCanvasState | undefined;
    const perform = () => {
      const previous = db
        .query<{ fingerprint: string; result: string }, [string]>(
          'SELECT fingerprint, result FROM board_moves WHERE request_id = ?',
        )
        .get(input.requestId);
      if (previous && !input.preview) {
        if (previous.fingerprint !== fingerprint)
          throw new OperationError('requestId was already used for a different move.', 409);
        return { result: JSON.parse(previous.result) as BoardMoveResult, replayed: true };
      }
      if (input.sourceBoardId !== active.id)
        throw new OperationError('The source board is no longer open. Preview the move again.', 409);
      assertBoardStorageVersion(db, input.sourceBoardId, active.storageVersion);
      const library = new Map<string, MoveBoard>();
      for (const board of listBoardsFromDB(db)) {
        const state = liveState(board.id) ?? loadStateFromDB(db, board.id)!;
        state.nodes = state.nodes.map((node) => this.persistence.resolveNodeDataBlobs(node));
        library.set(board.id, { board, state });
      }
      const source = library.get(input.sourceBoardId)!;
      const destinationId = `board-${randomUUID()}`;
      const portalId = `board-portal-${randomUUID()}`;
      const at = new Date().toISOString();
      const plan = prepareBoardMove(
        normalized,
        library,
        destinationId,
        portalId,
        listImports(db, input.sourceBoardId),
        runtimeBlockers(),
        currentActor(),
        at,
      );
      for (const id of plan.preview.affectedBoardIds) {
        const policy = library.get(id)!.state.ax?.policy;
        if (policy && (policy.scope || Object.keys(policy.agentScopes ?? {}).length))
          plan.preview.blockers.push(`${id}: clear the scope fence before relocating board-owned cards/references`);
      }
      for (const [id, state] of plan.states) {
        const original = library.get(id)?.state;
        if (!original) continue;
        const locked = humanPresence.lockedNodes(Date.now(), id);
        for (const node of original.nodes)
          if (
            locked.has(node.id) &&
            JSON.stringify(node) !== JSON.stringify(state.nodes.find((next) => next.id === node.id))
          )
            plan.preview.blockers.push(`${node.id}: being edited by ${locked.get(node.id)}`);
      }
      if (input.preview) return { preview: plan.preview };
      if (plan.preview.blockers.length)
        throw new OperationError('Move refused. Resolve the listed bindings, then preview again.', 409, {
          blockers: plan.preview.blockers,
        });
      db.run(
        'INSERT INTO boards (id, name, folder, created_at, relation_vocabulary, readme_node_id) VALUES (?, ?, ?, ?, ?, ?)',
        [
          destinationId,
          name,
          source.board.folder,
          at,
          JSON.stringify(source.board.relationVocabulary ?? null),
          plan.preview.readmeNodeId,
        ],
      );
      for (const [id, state] of plan.states) {
        state.theme = active.theme;
        saveStateToDB(db, id, this.persistence.externalizePersistedStateBlobs(state));
        db.run(
          'INSERT INTO board_move_boundaries VALUES (?, ?) ON CONFLICT(board_id) DO UPDATE SET request_id = excluded.request_id',
          [id, input.requestId],
        );
      }
      if (plan.preview.readmeNodeId) updateBoardInDB(db, input.sourceBoardId, { readmeNodeId: null });
      for (const attachment of plan.preview.attachmentIds) {
        db.run('UPDATE attachments SET board_id = ? WHERE id = ? AND board_id = ?', [
          destinationId,
          attachment,
          input.sourceBoardId,
        ]);
        db.run('UPDATE document_imports SET board_id = ? WHERE attachment_id = ? AND board_id = ?', [
          destinationId,
          attachment,
          input.sourceBoardId,
        ]);
      }
      recordCardRelocation(db, input.requestId, input.sourceBoardId, destinationId, plan.preview.nodeIds);
      const result: BoardMoveResult = {
        sourceBoardId: input.sourceBoardId,
        destinationBoardId: destinationId,
        portalId,
        nodeIds: plan.preview.nodeIds,
        affectedBoardIds: [...plan.preview.affectedBoardIds, destinationId],
      };
      db.run('INSERT INTO board_moves VALUES (?, ?, ?, ?)', [input.requestId, fingerprint, JSON.stringify(result), at]);
      committed = loadStateFromDB(db, input.sourceBoardId)!;
      return { result, replayed: false };
    };
    const transaction = db.transaction(perform);
    const result = input.preview ? transaction() : transaction.immediate();
    if (committed && result.result) apply(committed, result.result.affectedBoardIds);
    return result;
  }
}
