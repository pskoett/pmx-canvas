import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canvasState, type CanvasNodeState, type CanvasEdge } from '../src/server/canvas-state.js';
import { renderSharedBoardPage } from '../src/server/board-export.js';
import { OperationError } from '../src/server/operations/types.js';
import { wikiLinksFromData } from '../src/shared/memory-graph.js';
import { boardNotes } from './board-notes.js';
import type { boardGrants } from './grants.js';

export const commentInput = z.strictObject({
  body: z.string().trim().min(1).max(8000),
  parent: z.string().uuid().nullable().default(null),
  requestId: z.string().uuid(),
});
export const pinInput = z.strictObject({ cardId: z.string().min(1).nullable(), pinned: z.boolean() });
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
  'json-render': ['spec'],
  'mcp-app': [],
  webpage: ['description', 'excerpt', 'url'],
  image: ['alt', 'caption'],
  prompt: ['text'],
  response: ['content'],
  diff: ['content'],
  ledger: ['content', 'entries'],
  trace: ['toolName', 'status', 'duration', 'resultSummary', 'content', 'error'],
  status: ['workState', 'phase', 'content', 'status', 'message', 'detail', 'activeTool', 'progress'],
  context: ['currentTokens', 'tokenLimit', 'messagesLength', 'content'],
} satisfies Record<CanvasNodeState['type'], string[]>;

/** All hosted guest transports consume this projection, never the raw workbench layout or its event ring. */
export function sharedBoard(subject: string, owner: string, grants: ReturnType<typeof boardGrants>, board: string) {
  const level = (id: string) => (subject === owner ? 'comment' : grants.permission(subject, id));
  const catalog = () =>
    canvasState
      .listBoards()
      .filter((b) => level(b.id))
      .map(({ id, name }) => ({ id, name }));
  const requireBoard = () => {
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
  const project = (id: string, boards: ReturnType<typeof catalog>) => {
    const current = boards.find((b) => b.id === id);
    if (!current) throw new OperationError('Board unavailable.', 403);
    const { layout, board: meta } = canvasState.readBoard(id)!;
    const nodes = layout.nodes.map((node) => {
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
      if (!portal)
        for (const k of displayFields[node.type])
          if (data[k] !== undefined) {
            display[k] =
              typeof data[k] === 'string'
                ? redact(data[k])
                : JSON.parse(JSON.stringify(data[k], (_key, v: unknown) => (typeof v === 'string' ? redact(v) : v)));
          }
      if (node.type === 'image' && /^(?:data:image\/|https?:\/\/)/i.test(text(data.src))) display.src = data.src;
      if (node.type === 'context' && Array.isArray(data.cards))
        display.cards = data.cards.map((c) => ({
          title: redact(text(c?.title) || text(c?.label)),
          summary: redact(text(c?.summary)),
        }));
      return {
        id: node.id,
        type: foreignTask ? ('board' as const) : node.type,
        position: node.position,
        size: node.size,
        title: portal ? (destination?.name ?? locked) : redact(text(data.title) || node.type),
        content: Object.entries(display)
          .filter(([k]) => !['src', 'display', 'fit'].includes(k))
          .map(([, v]) => (typeof v === 'string' ? v : JSON.stringify(v)))
          .join('\n'),
        display,
        links: portal ? (destination ? [destination] : []) : links,
        ...(attachment?.boardId === id ? { attachmentId: attachment.id } : {}),
      };
    });
    const edges = layout.edges.map((e) => {
      if (e.toBoardId && !boards.some((b) => b.id === e.toBoardId)) return { from: e.from, locked: true as const };
      return {
        from: e.from,
        to: e.to,
        board: e.toBoardId ?? id,
        label: e.label,
        kind: e.kind,
        type: e.type,
        reason: e.reason,
      };
    });
    return {
      ...current,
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
  function snapshot() {
    const permission = requireBoard(),
      boards = catalog(),
      data = project(board, boards);
    return notes((store) => ({
      board: data,
      boards,
      permission,
      pins: personalPins(store, board),
      comments: store.comments(board),
    }));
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
  function pin(input: z.infer<typeof pinInput>) {
    requireBoard();
    if (input.cardId && !canvasState.withBoard(board, () => canvasState.getNode(input.cardId!)))
      throw new OperationError('Card unavailable.', 404);
    return notes((store) => {
      if (subject !== owner) store.pin(subject, board, input.cardId, input.pinned);
      else if (input.cardId === null) {
        if (input.pinned) canvasState.pinBoard(board);
        else canvasState.unpinBoard(board);
      } else
        canvasState.withBoard(board, () => {
          const pins = canvasState.contextPinnedNodeIds;
          if (input.pinned) pins.add(input.cardId!);
          else pins.delete(input.cardId!);
          canvasState.setContextPins([...pins]);
        });
      return personalPins(store, board);
    });
  }
  function comment(input: z.infer<typeof commentInput>, agent: string | null) {
    if (requireBoard() !== 'comment') throw new OperationError('Comment permission required.', 403);
    return notes((store) => store.append(board, subject, agent, input.parent, input.body, input.requestId));
  }
  function render(s: ReturnType<typeof snapshot>, live: boolean) {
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
        data: { title: c.parent ? `Reply from ${c.subject}` : `${c.subject} to owner`, content: c.body },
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
    return renderSharedBoardPage(board, s.board.name, nodes, edges, canvasState.theme, s.board.annotations ?? [], live);
  }
  return { requireBoard, snapshot, brief, pin, comment, render };
}

export type SharedBoard = ReturnType<typeof sharedBoard>;
export type SharedSnapshot = ReturnType<SharedBoard['snapshot']>;
export const snapshotTag = (body: string) => createHash('sha256').update(body).digest('hex');
