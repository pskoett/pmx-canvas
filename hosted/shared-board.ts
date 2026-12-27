import { createHash } from 'node:crypto';
import type { IdeaAction } from './idea-voting.js';
import { isIdeaCard } from '../src/shared/canvas-node-kind.js';
import { z } from 'zod';
import { beginLayoutUpdate } from '../src/server/canvas-layout-events.js';
import { canvasState, type CanvasNodeState, type CanvasEdge } from '../src/server/canvas-state.js';
import { renderSharedBoardPage } from '../src/server/board-export.js';
import { OperationError } from '../src/server/operations/types.js';
import { buildNodePatch } from '../src/server/operations/ops/nodes.js';
import { assertAgentWriteAllowed } from '../src/server/operations/registry.js';
import { wikiLinksFromData } from '../src/shared/memory-graph.js';
import { boardNotes, type CommentCard } from './board-notes.js';
import { namedEdgeActor, withCurrentActor } from '../src/server/attribution.js';
import { edgeAuthorName } from '../src/shared/relations.js';
import type { boardGrants } from './grants.js';
import { boardsPayload } from '../src/server/operations/ops/boards.js';
import { emitPrimaryWorkbenchEvent } from '../src/server/server.js';

export const requestId = z
  .uuid()
  .describe('Generate a UUID (e.g. crypto.randomUUID()) for each new action. Reuse it only to retry that action.');
export const boardName = z.string().trim().min(1).max(120);
export function createHostedBoard(
  subject: string,
  key: string,
  name: string,
  folder: string | null,
  agent: string | null,
) {
  return canvasState.createJournaledBoard(
    subject,
    key,
    name,
    folder,
    () => emitPrimaryWorkbenchEvent('boards-changed', boardsPayload()),
    agent,
  );
}
export const commentInput = z.strictObject({
  body: z.string().trim().min(1).max(8000),
  parent: z.string().uuid().nullable().default(null),
  requestId,
});
const revision = z.number().int().nonnegative();
const card = { requestId: z.string().uuid(), id: z.string().min(1) };
export const editInput = z.discriminatedUnion('action', [
  z.strictObject({ ...card, action: z.literal('delete'), expectedBoardRevision: revision }),
  z.strictObject({
    ...card,
    action: z.literal('geometry'),
    expectedGeometryRevision: revision,
    expectedBoardRevision: revision.optional(),
    position: z.strictObject({ x: z.number(), y: z.number() }).optional(),
    size: z.strictObject({ width: z.number().positive(), height: z.number().positive() }).optional(),
  }),
  z.strictObject({ ...card, action: z.literal('text'), expectedContentRevision: revision, content: z.string() }),
]);
const locked = 'Locked board';
const text = (v: unknown) => (typeof v === 'string' ? v : '');
// Only authored display values enter the read-only renderer. In particular, never pass it a workspace path.
const displayFields = {
  markdown: ['content', 'display'],
  group: [],
  board: [],
  file: ['fileContent', 'content'],
  html: ['html', 'content'],
  mermaid: ['content', 'fit'],
  graph: ['spec'],
  'json-render': ['spec', 'workOverview', 'workboard'],
  'mcp-app': ['content'],
  webpage: [
    'description',
    'excerpt',
    'url',
    'content',
    'status',
    'pageTitle',
    'frameBlocked',
    'frameBlockedReason',
    'fetchedAt',
    'statusCode',
    'error',
  ],
  image: ['alt', 'caption'],
  prompt: ['text', 'content'],
  response: ['content', 'status'],
  diff: ['content'],
  ledger: ['content', 'entries'],
  trace: ['toolName', 'status', 'duration', 'resultSummary', 'content', 'error'],
  status: ['workState', 'phase', 'content', 'status', 'message', 'detail', 'activeTool', 'progress'],
  context: ['currentTokens', 'tokenLimit', 'messagesLength', 'content'],
} satisfies Record<CanvasNodeState['type'], string[]>;

// Only cache proofs of unchanged delivery, never a person's board or permissions.
const deliveries = new WeakMap<ReturnType<typeof boardGrants>, Map<string, string>>();
const notesChanged = new EventTarget();
const presenceChanged = new EventTarget();

export function notifyPresence(board: string, clientId: string) {
  presenceChanged.dispatchEvent(new CustomEvent(board, { detail: clientId }));
}

export function watchPresence(board: string, listener: (event: Event) => void) {
  presenceChanged.addEventListener(board, listener);
  return () => presenceChanged.removeEventListener(board, listener);
}

type PeerWatch = { clientId: string | null; changed: () => boolean };

/** All hosted guest transports consume this projection, never the raw workbench layout or its event ring. */
export function sharedBoard(
  subject: string,
  owner: string,
  grants: ReturnType<typeof boardGrants>,
  board: string,
  taskBound = false,
) {
  const openedEpoch = subject === owner ? 'owner' : grants.historyWindow(subject, board)?.epoch;
  const level = (id: string) =>
    taskBound && id !== board ? null : subject === owner ? 'edit' : grants.permission(subject, id);
  const mayEdit = (id: string) => level(id) === 'edit';
  const catalog = () =>
    canvasState
      .listBoards()
      .filter((b) => level(b.id))
      .map(({ id, name, nodeCount, relationVocabulary }) => ({
        id,
        name,
        nodeCount,
        ...(id === board && relationVocabulary ? { relationVocabulary } : {}),
      }));
  const requireBoard = () => {
    historyWindow();
    const permission = level(board);
    if (!permission || !canvasState.listBoards().some((b) => b.id === board))
      throw new OperationError('Board unavailable.', 403);
    return permission;
  };
  const notes = <T>(run: (store: ReturnType<typeof boardNotes>) => T) => {
    const store = boardNotes(canvasState.databasePath!);
    try {
      return run(store);
    } finally {
      store.close();
    }
  };
  function ideaTotals(id: string) {
    if (!grants.isShared(id, owner)) return;
    const state = notes((store) => store.voting(id, subject).read());
    const likes = new Map(state.likes.map((c) => [c.card, c.total]));
    const votes = new Map(state.round?.cards.map((card) => [card, 0]));
    for (const c of state.votes) votes.set(c.card, c.total);
    return (card: string) => ({ likes: likes.get(card) ?? 0, votes: votes.get(card) ?? null });
  }
  function projectNode(
    id: string,
    boards: ReturnType<typeof catalog>,
    node: CanvasNodeState,
    geometryRevision: number,
    totals?: ReturnType<typeof ideaTotals>,
  ) {
    const data = node.data,
      bindings = wikiLinksFromData(data);
    const redact = (s: string) =>
      s.replace(/\[\[([^\]\n]+)\]\]/g, (_, ref: string) => {
        const target = bindings.find((link) => link.ref === ref.split('|')[0].trim())?.target;
        return target && boards.some((b) => b.id === target.boardId) ? `[[${ref}]]` : locked;
      });
    const foreignTask =
      node.type === 'status' &&
      typeof data.workItemId === 'string' &&
      typeof data.workItemBoardId === 'string' &&
      !boards.some((b) => b.id === data.workItemBoardId);
    const portal = node.type === 'board' || foreignTask;
    const destination = node.type === 'board' ? boards.find((b) => b.id === data.boardId) : undefined;
    const links = bindings.map((link) => boards.find((b) => b.id === link.target?.boardId)).filter((b) => !!b);
    // Preserve authored content, not cached foreign titles, rendered markup, provenance or transport config.
    const attachment = typeof data.attachmentId === 'string' ? canvasState.getAttachment(data.attachmentId) : null;
    const display: Record<string, unknown> = {};
    if (node.type === 'file' && attachment?.boardId === id) {
      display.size = attachment.size;
      display.mime = attachment.mime;
    }
    if (!portal)
      for (const k of displayFields[node.type])
        if (data[k] !== undefined) {
          display[k] =
            typeof data[k] === 'string'
              ? redact(data[k])
              : JSON.parse(JSON.stringify(data[k], (_key, v: unknown) => (typeof v === 'string' ? redact(v) : v)));
        }
    if (node.type === 'status' && (data.axStep || data.workItemId)) {
      // Generated steps and task mirrors are not authored plans. Only local links anchor evidence.
      if (data.workItemBoardId === id && typeof data.workItemId === 'string') {
        display.workItemId = data.workItemId;
        display.workItemBoardId = id;
      } else delete display.workState;
    }
    if (node.type === 'image' && /^(?:data:image\/|https?:\/\/)/i.test(text(data.src))) display.src = data.src;
    if (node.type === 'group' && Array.isArray(data.children))
      display.children = data.children.filter((v) => typeof v === 'string');
    if (typeof data.parentGroup === 'string') display.parentGroup = data.parentGroup;
    if (destination) display.boardId = destination.id;
    if (node.type === 'context' && Array.isArray(data.cards))
      display.cards = data.cards.map((c) => ({
        title: redact(text(c?.title) || text(c?.label)),
        summary: redact(text(c?.summary)),
      }));
    return {
      id: node.id,
      type: foreignTask ? ('board' as const) : node.type,
      ...(isIdeaCard(node.type) && totals ? totals(node.id) : {}),
      position: node.position,
      size: node.size,
      zIndex: node.zIndex,
      collapsed: node.collapsed,
      geometryRevision,
      contentRevision: node.contentRevision ?? 0,
      title: portal
        ? destination
          ? redact(text(data.title)) || destination.name
          : locked
        : redact(text(data.title) || node.type),
      content: Object.entries(display)
        .filter(
          ([k]) =>
            !['src', 'display', 'fit', 'parentGroup'].includes(k) && !(node.type === 'response' && k === 'status'),
        )
        .map(([, v]) => (typeof v === 'string' ? v : JSON.stringify(v)))
        .join('\n'),
      display,
      links: (portal ? (destination ? [destination] : []) : links).map(({ id, name }) => ({ id, name })),
      ...(attachment?.boardId === id ? { attachmentId: attachment.id } : {}),
    };
  }
  function readCard(id: string) {
    requireBoard();
    const { node } = canvasState.readBoardNode(board, id);
    if (!node) return;
    const boards = catalog();
    const revision = canvasState.geometryRevision(board, id);
    const card = projectNode(board, boards, node, revision, isIdeaCard(node.type) ? ideaTotals(board) : undefined);
    // Receipts are visible to readers who may not have access to linked boards.
    const title = taskBound
      ? card.title
      : projectNode(
          board,
          boards.filter((b) => b.id === board),
          node,
          revision,
        ).title;
    return { card, title };
  }
  const project = (id: string, boards: ReturnType<typeof catalog>) => {
    const current = boards.find((b) => b.id === id);
    if (!current) throw new OperationError('Board unavailable.', 403);
    const { layout, board: meta, state } = canvasState.readBoard(id)!;
    const geometry = canvasState.geometryRevisions(id);
    const totals = ideaTotals(id);
    const nodes = layout.nodes.map((node) => projectNode(id, boards, node, geometry.get(node.id) ?? 0, totals));
    const since = subject === owner ? 0 : grants.historyWindow(subject, id)?.openedAt;
    function publicAuthor(actor: CanvasEdge['createdBy'], at?: string) {
      if (!actor || !at || since === undefined || !(Date.parse(at) >= since)) return;
      const displayName = edgeAuthorName(namedEdgeActor(actor));
      return displayName ? { actor: actor.actor, source: actor.actor, displayName } : undefined;
    }
    const edges = layout.edges.map((e) => {
      if (e.toBoardId && !boards.some((b) => b.id === e.toBoardId)) return { from: e.from, locked: true as const };
      return {
        id: e.id,
        style: e.style,
        animated: e.animated,
        from: e.from,
        to: e.to,
        board: e.toBoardId ?? id,
        label: e.label,
        kind: e.kind,
        type: e.type,
        reason: e.reason,
        createdBy: publicAuthor(e.createdBy, e.createdAt),
        changedBy: publicAuthor(e.changedBy, e.changedAt),
        createdAt: e.createdAt,
        changedAt: e.changedAt,
      };
    });
    return {
      ...current,
      revision: state.storageVersion ?? 0,
      // Only board work belongs in the shared layout. Never forward the owner's
      // full AX snapshot (policy, approvals, focus or private session state).
      ...(id === board && state.ax && (state.ax.workItems.length || state.ax.elicitations.length)
        ? {
            work: {
              workItems: state.ax.workItems,
              elicitations: state.ax.elicitations.map(
                ({ id, prompt, fields, choices, status, response, requestedBy }) => ({
                  id,
                  prompt,
                  fields,
                  choices,
                  status,
                  ...(requestedBy && {
                    requestedBy: {
                      actor: requestedBy.actor,
                      source: requestedBy.source,
                      displayName: edgeAuthorName(namedEdgeActor(requestedBy)),
                    },
                  }),
                  ...(mayEdit(board) && { response }),
                }),
              ),
            },
          }
        : {}),
      viewport: layout.viewport,
      nodes,
      edges,
      annotations: layout.annotations,
      readme: nodes.find((n) => n.id === meta.readmeNodeId) ?? null,
    };
  };
  function personalPins(store: ReturnType<typeof boardNotes>, id: string) {
    if (subject !== owner) return store.pins(subject, id);
    return canvasState.withBoard(id, () => ({
      boardPinned: !!canvasState.listBoards().find((b) => b.id === id)?.pin,
      nodeIds: [...canvasState.contextPinnedNodeIds],
    }));
  }
  function displayComment({ subject: author, ...card }: CommentCard) {
    return { ...card, authorLabel: grants.profile(author).label };
  }
  function snapshot() {
    const permission = requireBoard(),
      boards = catalog(),
      data = project(board, boards);
    return notes((store) => ({
      board: data,
      boards,
      permission,
      pins: personalPins(store, board),
      comments: store.comments(board).map(displayComment),
    }));
  }
  function historyWindow() {
    if (subject === owner) return { epoch: 'owner', floor: 0 };
    const window = grants.historyWindow(subject, board);
    if (!window || window.epoch !== openedEpoch) throw new OperationError('Board unavailable.', 403);
    return window;
  }
  function history() {
    requireBoard();
    const { floor } = historyWindow();
    return notes((store) =>
      store
        .changes(board, floor)
        .slice(-128)
        .map((row) => ({
          seq: row.seq - floor,
          operation: row.operation,
          authorLabel: row.subject ? grants.profile(row.subject).label : null,
          agent: row.agent || null,
          createdAt: row.committed_at,
        })),
    );
  }
  function editFloor() {
    if (!mayEdit(board)) throw new OperationError('Edit permission required.', 403);
    return historyWindow().floor;
  }
  const pinEvent = JSON.stringify([board, subject]);
  function waitForChange(signal: AbortSignal, peers?: PeerWatch) {
    return new Promise<void>((resolve) => {
      const onPresence = (event: Event) => {
        if ((event as CustomEvent<string>).detail !== peers?.clientId) finish();
      };
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        presenceChanged.removeEventListener(board, onPresence);
        notesChanged.removeEventListener(board, finish);
        notesChanged.removeEventListener(pinEvent, finish);
        signal.removeEventListener('abort', finish);
        // Yield a timer turn so the writer can send its receipt before projecting for readers.
        setTimeout(resolve, 1);
      };
      const unsubscribe = canvasState.onChange((type) => {
        if (type !== 'ax-timeline' && canvasState.activeBoardId === board) finish();
      });
      // Other processes and access changes need a bounded recheck even without a local wakeup.
      const timer = setTimeout(finish, 500);
      if (peers) presenceChanged.addEventListener(board, onPresence);
      notesChanged.addEventListener(board, finish);
      notesChanged.addEventListener(pinEvent, finish);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
  }
  function delivery(cursor: string | null) {
    const permission = requireBoard();
    const stamp = canvasState.projectionStamp();
    const key =
      stamp && JSON.stringify([subject, owner, board, taskBound, openedEpoch, permission, stamp, grants.changeStamp()]);
    let recent = deliveries.get(grants);
    if (!recent) {
      recent = new Map();
      deliveries.set(grants, recent);
    }
    if (key && cursor && recent.get(cursor) === key) return { tag: cursor, changes: [], snapshot: false, data: null };

    const data = snapshot();
    const { epoch, floor } = historyWindow();
    const rows = notes((store) => store.changes(board, floor)).map((row) => ({ ...row, seq: row.seq - floor }));
    const seq = rows.at(-1)?.seq ?? 0;
    const scope = JSON.stringify([
      board,
      subject,
      epoch,
      data.permission,
      data.boards.map(({ id, name }) => [id, name]),
    ]);
    const anchor = (row: (typeof rows)[number] | undefined) => snapshotTag(JSON.stringify([scope, row ?? null]));
    const tag = `${seq}:${anchor(rows.at(-1))}:${snapshotTag(JSON.stringify(data))}`;
    const match = /^(0|[1-9]\d*):([0-9a-f]{64}):[0-9a-f]{64}$/.exec(cursor ?? '');
    const since = match ? Number(match[1]) : -1;
    const base = rows.find((row) => row.seq === since);
    const replay =
      !!match && since <= seq && seq - since <= 128 && (since === 0 || !!base) && match[2] === anchor(base);
    // Capture the stamp before reading: a concurrent commit must invalidate this proof.
    if (key) {
      recent.delete(tag);
      recent.set(tag, key);
      if (recent.size > 128) recent.delete(recent.keys().next().value!);
    }
    return {
      tag,
      changes: replay ? rows.filter((row) => row.seq > since).map((row) => row.seq) : [],
      snapshot: !replay,
      data: tag === cursor ? null : data,
    };
  }
  async function poll(
    cursor: string | null,
    signal: AbortSignal,
    authenticated: () => Promise<boolean>,
    peers?: PeerWatch,
  ) {
    if (!(await authenticated())) throw new OperationError('Board unavailable.', 403);
    const update = delivery(cursor);
    if (update.data || peers?.changed()) return update;
    await waitForChange(signal, peers);
    if (!(await authenticated())) throw new OperationError('Board unavailable.', 403);
    return delivery(cursor);
  }
  function brief() {
    requireBoard();
    const boards = catalog();
    return notes((store) =>
      boards.flatMap((b) => {
        const pins = personalPins(store, b.id);
        if (b.id !== board && !pins.boardPinned) return [];
        const data = project(b.id, boards);
        return [
          { id: b.id, name: b.name, readme: data.readme, cards: data.nodes.filter((n) => pins.nodeIds.includes(n.id)) },
        ];
      }),
    );
  }
  function pinBoard(pinned: boolean) {
    requireBoard();
    if (subject !== owner) notes((store) => store.pin(subject, board, null, pinned));
    else if (pinned) canvasState.pinBoard(board);
    else canvasState.unpinBoard(board);
    notesChanged.dispatchEvent(new Event(pinEvent));
  }
  function comment(input: z.infer<typeof commentInput>, agent: string | null) {
    const { subject: _author, ...receipt } = notes((store) =>
      store.append(board, subject, agent, input.parent, input.body, input.requestId, () => {
        if (requireBoard() === 'read') throw new OperationError('Comment permission required.', 403);
        return historyWindow().floor;
      }),
    );
    notesChanged.dispatchEvent(new Event(board));
    return receipt;
  }
  function edit(input: z.infer<typeof editInput>, agent: string | null) {
    if (requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
    const conflict = (currentRevision: number) => {
      throw new OperationError('Card changed. Refresh before applying your edit.', 409, { currentRevision });
    };
    return canvasState.withBoardWriter(
      subject,
      agent,
      () =>
        canvasState.withBoard(board, () =>
          withCurrentActor(
            agent ? { actor: 'agent', source: 'mcp', agentId: agent } : { actor: 'human', source: 'browser' },
            () => {
              const publish = input.action === 'text' ? beginLayoutUpdate(emitPrimaryWorkbenchEvent, input.id) : null;
              let applied = false;
              const receipt = canvasState.commitEdit(
                input.requestId,
                `card.${input.action}`,
                snapshotTag(JSON.stringify(editInput.parse(input))),
                () => {
                  applied = true;
                  if (agent)
                    assertAgentWriteAllowed(input.action === 'delete' ? 'node.remove' : 'node.update', input, agent);
                  const node = canvasState.getNode(input.id);
                  if (!node) throw new OperationError('Card no longer exists.', 409, { currentRevision: null });
                  if (input.action === 'text') {
                    if (input.expectedContentRevision !== (node.contentRevision ?? 0))
                      conflict(node.contentRevision ?? 0);
                    const content = editableText(node, input.content);
                    canvasState.updateNode(node.id, buildNodePatch(node, { content }).patch);
                  } else {
                    if (input.action === 'delete' || node.type === 'group' || node.data.parentGroup) {
                      const current = canvasState.boardStorageRevision;
                      if (input.expectedBoardRevision !== current) conflict(current);
                    }
                    if (input.action === 'delete') canvasState.removeNode(node.id);
                    else {
                      const current = canvasState.geometryRevisions(board).get(node.id) ?? 0;
                      if (input.expectedGeometryRevision !== current) conflict(current);
                      canvasState.applyUpdates([{ id: node.id, position: input.position, size: input.size }]);
                    }
                  }
                  return { ok: true, id: node.id };
                },
              );
              // Owner tabs follow workbench events. A replay returns its receipt without running the edit.
              if (applied) publish?.();
              return receipt;
            },
          ),
        ),
      mayEdit,
      editFloor,
    );
  }
  // Restore hidden references only where their displayed placeholders survive unchanged.
  // Never allow a projected label to silently replace the private source text.
  function editableText(node: CanvasNodeState, next: string) {
    if ((subject === owner && !taskBound) || typeof node.data.content !== 'string') return next;
    const bindings = wikiLinksFromData(node.data);
    const originals: string[] = [];
    const before = node.data.content.replace(/\[\[([^\]\n]+)\]\]/g, (raw, ref: string) => {
      const target = bindings.find((link) => link.ref === ref.split('|')[0].trim())?.target;
      if (target && level(target.boardId)) return raw;
      originals.push(raw);
      return locked;
    });
    if (!originals.length) return next;
    if (before.split(locked).length !== originals.length + 1 || next.split(locked).length !== originals.length + 1)
      throw new OperationError('Keep the locked references when editing this text.', 409);
    let i = 0;
    return next.replaceAll(locked, () => originals[i++]);
  }
  function render(s: ReturnType<typeof snapshot>) {
    const nodes: CanvasNodeState[] = s.board.nodes.map((n) => ({
      id: n.id,
      type: n.type === 'board' ? 'markdown' : n.type,
      position: n.position,
      size: n.size,
      zIndex: 0,
      collapsed: false,
      pinned: false,
      data: {
        ...n.display,
        title: n.title,
        ...(n.attachmentId ? { attachmentId: n.attachmentId } : {}),
        ...(n.type === 'board'
          ? { content: n.links.length ? 'Shared board link' : 'This board is not shared with you.' }
          : {}),
      },
    }));
    const left = Math.min(0, ...nodes.map((n) => n.position.x)),
      top = Math.max(0, ...nodes.map((n) => n.position.y + n.size.height)) + 32;
    for (const [i, c] of s.comments.entries())
      nodes.push({
        id: c.id,
        type: 'markdown',
        position: { x: left, y: top + i * 150 },
        size: { width: 360, height: 132 },
        zIndex: 0,
        collapsed: false,
        pinned: false,
        data: { title: c.parent ? `Reply from ${c.authorLabel}` : `${c.authorLabel} to owner`, content: c.body },
      });
    const edges: CanvasEdge[] = s.board.edges.flatMap((e, i) =>
      e.to
        ? [
            {
              id: String(i),
              type: e.type!,
              from: e.from,
              to: e.to,
              toBoardId: e.board === board ? undefined : e.board,
              label: e.label,
            },
          ]
        : [],
    );
    return renderSharedBoardPage(board, s.board.name, nodes, edges, canvasState.theme, s.board.annotations ?? []);
  }
  function replacePins(ids: string[]) {
    notes((store) => store.replacePins(subject, board, ids));
    notesChanged.dispatchEvent(new Event(pinEvent));
  }
  return {
    mayManageLibrary: subject === owner && !taskBound,
    requireBoard,
    mayEdit,
    linkTargets() {
      if (requireBoard() !== 'edit') throw new OperationError('Edit permission required.', 403);
      const boards = catalog();
      return boards
        .filter((b) => b.id !== board && mayEdit(b.id))
        .map((b) => {
          const target = project(b.id, boards);
          return { ...b, revision: target.revision, cards: target.nodes.map(({ id, title }) => ({ id, title })) };
        });
    },
    editableText,
    snapshot,
    readCard,
    historyWindow,
    editFloor,
    history,
    delivery,
    poll,
    brief,
    pinBoard,
    replacePins,
    voting() {
      const permission = requireBoard();
      if (!grants.isShared(board, owner)) return null;
      return notes((store) => ({ permission, ...store.voting(board, subject).read() }));
    },
    vote(input: IdeaAction) {
      return notes((store) =>
        store.voting(board, subject).write(
          input,
          () => {
            const role = requireBoard();
            if (!grants.isShared(board, owner)) throw new OperationError('Voting requires a shared board.', 403);
            if (role === 'read' || ((input.action === 'start' || input.action === 'close') && role !== 'edit'))
              throw new OperationError('Insufficient board permission.', 403);
            return historyWindow().floor;
          },
          (id) => isIdeaCard(canvasState.readBoardNode(board, id).node?.type),
        ),
      );
    },
    comments() {
      const permission = requireBoard();
      return { permission, comments: notes((store) => store.comments(board).map(displayComment)) };
    },
    comment,
    edit,
    render,
  };
}

export type SharedBoard = ReturnType<typeof sharedBoard>;
export type SharedSnapshot = ReturnType<SharedBoard['snapshot']>;
const snapshotTag = (body: string) => createHash('sha256').update(body).digest('hex');
