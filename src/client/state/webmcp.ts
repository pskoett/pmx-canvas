import { marked } from 'marked';
import { effect } from '@preact/signals';
import { relationDefinition } from '../../shared/relations.js';
import type { CanvasNodeState } from '../types';
import { deferViewerMounts } from '../nodes/ViewerHost';
import { activeBoard, activeBoardId, boardIncarnation, browsingMemory } from './boards-store';
import {
  activeNodeId,
  edges,
  expandedNodeId,
  focusNode,
  groupContents,
  groupPath,
  hiddenByCollapsedGroup,
  hasInitialServerLayout,
  nodes,
  selectedNodeIds,
} from './canvas-store';
import { highlightRelations } from './relation-store';
import { boxBoard, boxCardTab, boxLayoutRevision, isBoxWorkbench, savedBoxCards } from './workbench-transport';

interface BoardTool {
  name: string;
  description: string;
  inputSchema: object;
  execute(input: Record<string, unknown>): unknown;
}

function titleOf({ type, data }: CanvasNodeState) {
  return typeof data.title === 'string' ? data.title.slice(0, 160) : type;
}

function savedText({ type, data }: CanvasNodeState) {
  const raw =
    type === 'markdown' ? data.content : type === 'webpage' ? data.description : type === 'image' ? data.caption : null;
  if (typeof raw !== 'string' || raw.includes('<') || /^---/m.test(raw)) return '';
  if (type !== 'markdown') return raw.trim();
  // Read text leaves, never a link destination, reference definition or rendered HTML.
  const parts: string[] = [];
  marked.walkTokens(
    marked.lexer(raw.replace(/\[\[([^\]\n]+)\]\]/g, (_, ref: string) => ref.split('|').at(-1) ?? '')),
    (token) => {
      if ((token.type === 'text' && !token.tokens) || token.type === 'codespan' || token.type === 'escape')
        parts.push(token.text);
      else if (['paragraph', 'heading', 'list_item', 'br', 'space'].includes(token.type)) parts.push(' ');
    },
  );
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function describeCard(node: CanvasNodeState) {
  return { id: node.id, type: node.type, title: titleOf(node), excerpt: savedText(node).slice(0, 320) };
}

function openBoard() {
  const board = activeBoard();
  if (!board || board.id !== boxBoard() || boxCardTab() || browsingMemory.value || !hasInitialServerLayout.value)
    throw new Error('No hosted board is ready in this tab.');
  return board;
}

function selection() {
  const ids = [...selectedNodeIds.value];
  if (!ids.length && activeNodeId.value) ids.push(activeNodeId.value);
  return ids;
}

function expectedCard(input: Record<string, unknown>) {
  const board = openBoard();
  const { boardId, cardId } = input;
  const current = expandedNodeId.value ? [expandedNodeId.value] : selection();
  if (board.id !== boardId || typeof cardId !== 'string' || !current.includes(cardId) || !nodes.value.has(cardId))
    throw new Error('The board or selection changed. Inspect the selection again.');
  return { board, cardId };
}

const id = { type: 'string', minLength: 1 };
const target = { boardId: id, cardId: id };
function schema(properties: Record<string, typeof id>, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

// Only the latest search in this tab can authorize focusing one of its returned matches.
let search: { token: string; incarnation: number; revision: number | undefined; ids: Set<string> } | undefined;
const editorSelector = 'textarea,input:not([type=button]),[contenteditable=true],[contenteditable=""]';

const tools: BoardTool[] = [
  {
    name: 'inspect_selection',
    description: 'Read the open board and selected or expanded cards in this tab.',
    inputSchema: schema({}),
    execute() {
      const { id, name } = openBoard();
      const cards = savedBoxCards();
      const expanded = cards?.get(expandedNodeId.value ?? '');
      return {
        board: { id, name: name.slice(0, 160) },
        selectedCount: selection().length,
        selected: selection()
          .slice(0, 8)
          .flatMap((id) => {
            const node = cards?.get(id);
            return node ? [describeCard(node)] : [];
          }),
        expanded: expanded ? describeCard(expanded) : null,
      };
    },
  },
  {
    name: 'find_cards',
    description:
      'Search this board’s saved titles and text using keywords. Returns up to five matches with passages; does not move the view. Use show_card only if the user asks to see a match and a searchToken is returned.',
    inputSchema: schema({ query: id }),
    execute({ query }) {
      const board = openBoard();
      if (typeof query !== 'string' || query.length > 240)
        throw new Error('Supply up to 240 characters of search terms.');
      const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
      if (!terms.length) throw new Error('Supply a search term.');
      const hits = [];
      for (const node of savedBoxCards()?.values() ?? []) {
        const title = titleOf(node),
          text = savedText(node),
          body = text.toLowerCase(),
          heading = title.toLowerCase();
        let score = 0,
          at = -1;
        for (const term of terms) {
          const index = body.indexOf(term);
          if (heading.includes(term)) score += 2;
          if (index >= 0) {
            score++;
            if (at < 0) at = index;
          }
        }
        if (score)
          hits.push({
            score,
            card: {
              id: node.id,
              type: node.type,
              title,
              passage: text.slice(Math.max(0, at - 80), Math.max(0, at - 80) + 320),
            },
          });
      }
      const matches = hits
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map((hit) => hit.card);
      search =
        matches.length && !expandedNodeId.value && !document.activeElement?.matches(editorSelector)
          ? {
              token: crypto.randomUUID(),
              incarnation: boardIncarnation,
              revision: boxLayoutRevision(),
              ids: new Set(matches.map((m) => m.id)),
            }
          : undefined;
      return { boardId: board.id, matches, searchToken: search?.token ?? null };
    },
  },
  {
    name: 'show_connections',
    description:
      'Highlight one-hop connections of the expanded or selected card. Use its boardId and cardId from inspect_selection.',
    inputSchema: schema(target),
    execute(input) {
      const { board, cardId } = expectedCard(input);
      const connections = [];
      let connectionCount = 0;
      for (const edge of edges.value.values()) {
        if ((edge.toBoardId && edge.toBoardId !== board.id) || (edge.from !== cardId && edge.to !== cardId)) continue;
        const other = savedBoxCards()?.get(edge.from === cardId ? edge.to : edge.from);
        if (!other) continue;
        connectionCount++;
        if (connections.length >= 12) continue;
        const { kind, directed } = relationDefinition(edge, board.relationVocabulary);
        connections.push({
          kind,
          direction: !directed ? 'undirected' : edge.from === cardId ? 'outgoing' : 'incoming',
          cardId: other.id,
          title: titleOf(other),
        });
      }
      highlightRelations(board.id, cardId, 'connections');
      return { boardId: board.id, cardId, connectionCount, connections };
    },
  },
  {
    name: 'show_card',
    description:
      'Focus targetCardId only when asked. Supply boardId and either the searchToken from find_cards or the source cardId from the current selection. Never close an editor.',
    inputSchema: schema({ ...target, targetCardId: id, searchToken: id }, ['boardId', 'targetCardId']),
    execute(input) {
      const board = openBoard();
      const target = input.targetCardId;
      if (input.searchToken !== undefined) {
        if (
          !search ||
          search.token !== input.searchToken ||
          search.incarnation !== boardIncarnation ||
          search.revision !== boxLayoutRevision() ||
          input.boardId !== board.id ||
          typeof target !== 'string' ||
          !search.ids.has(target) ||
          expandedNodeId.value
        )
          throw new Error('Search or view changed. Find the card again.');
      } else {
        const { cardId } = expectedCard(input);
        if (
          target !== cardId &&
          !Array.from(edges.value.values()).some(
            (edge) =>
              (!edge.toBoardId || edge.toBoardId === board.id) &&
              ((edge.from === cardId && edge.to === target) || (edge.to === cardId && edge.from === target)),
          )
        )
          throw new Error('The target is not connected to this card.');
      }
      if (typeof target !== 'string' || !nodes.value.has(target)) throw new Error('Card unavailable on this board.');
      if (expandedNodeId.value && expandedNodeId.value !== target) throw new Error('Close the expanded card first.');
      if (!expandedNodeId.value) {
        if (document.activeElement?.matches(editorSelector)) throw new Error('Leave the editor first.');
        // Entering/leaving a group remounts its editors, which can render or save via POST.
        if (hiddenByCollapsedGroup.value.has(target) || (groupContents.value && !groupContents.value.has(target)))
          throw new Error('Open the target group view first.');
        deferViewerMounts.value = true;
        focusNode(target, { recordHistory: false, persistStacking: false });
        selectedNodeIds.value = new Set([target]);
      }
      return { boardId: board.id, cardId: target };
    },
  },
];

/** One menu for the mounted board surface; handlers resolve its projected layout at invocation. */
export function registerBoardTools(): (() => void) | undefined {
  if (
    !isBoxWorkbench() ||
    !document.documentElement.hasAttribute('data-board-role') ||
    window.top !== window ||
    boxCardTab()
  )
    return;
  const { modelContext } = document as Document & {
    modelContext?: {
      registerTool(
        tool: BoardTool & { annotations: { readOnlyHint: boolean; untrustedContentHint: boolean } },
        options: { signal: AbortSignal },
      ): Promise<void>;
    };
  };
  if (typeof modelContext?.registerTool !== 'function') return;
  const controller = new AbortController();
  const resumeViewers = () => {
    deferViewerMounts.value = false;
  };
  for (const event of ['pointerdown', 'wheel', 'keydown'])
    document.addEventListener(event, resumeViewers, { capture: true, passive: true, signal: controller.signal });
  const invalidate = () => {
    search = undefined;
  };
  const dispose = effect(() => {
    activeBoardId.value;
    selectedNodeIds.value;
    activeNodeId.value;
    expandedNodeId.value;
    groupPath.value;
    invalidate();
  });
  document.addEventListener(
    'focusin',
    (e) => {
      if (e.target instanceof Element && e.target.matches(editorSelector)) invalidate();
    },
    { signal: controller.signal },
  );
  controller.signal.addEventListener('abort', () => {
    resumeViewers();
    dispose();
    invalidate();
  });
  void Promise.all(
    tools.map(async (tool) =>
      modelContext.registerTool(
        {
          ...tool,
          execute(input) {
            const result = tool.execute(input);
            if (JSON.stringify(result).length > 8192) throw new Error('Result exceeds the board tool response limit.');
            return result;
          },
          annotations: { readOnlyHint: true, untrustedContentHint: true },
        },
        { signal: controller.signal },
      ),
    ),
  ).catch(() => controller.abort());
  return () => controller.abort();
}
