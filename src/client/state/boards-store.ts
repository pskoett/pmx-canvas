import { batch, effect, signal } from '@preact/signals';
import { knowledgeLifecycleEnabled } from './workspace-settings';
import { requestJson } from './intent-bridge';
import { boxBoard, isBoxWorkbench, visitBoard } from './workbench-transport';
import {
  focusNode,
  hasInitialServerLayout,
  hiddenByCollapsedGroup,
  nodes,
  toggleCollapsed,
  viewport,
} from './canvas-store';
import type { MemoryTarget } from '../../shared/memory-graph.js';
import type { RelationDefinition } from '../../shared/relations.js';

/**
 * Many boards (plan 012): the workspace's boards and which one is open. The
 * server is the authority; this mirrors GET /api/canvas/boards and the
 * `boards-changed` SSE frame. Null means no server board is open; browsingMemory
 * separately keeps a human in the library while agents open boards.
 */
export interface BoardSummary {
  id: string;
  name: string;
  folder: string | null;
  createdAt: string;
  lastOpenedAt: string | null;
  nodeCount: number;
  readmeNodeId?: string | null;
  mapPosition?: { x: number; y: number } | null;
  previousBoardId?: string | null;
  relationVocabulary?: RelationDefinition[];
  summary?: string | null;
  pinnedTitles?: Array<{ nodeId: string; title: string }>;
  links?: Array<{
    id?: string;
    nodeId: string;
    boardId: string;
    cardId?: string;
    cardTitle?: string | null;
    title: string | null;
    missing: boolean;
    kind?: string;
  }>;
  backlinks?: Array<{ id?: string; boardId: string; title: string; nodeId: string; cardId?: string; kind?: string }>;
  /** Home thumbnail (docs/design/Home.dc.html): cards as 0–1 rectangles of the board's extent. */
  preview?: Array<{ x: number; y: number; w: number; h: number; pinned?: true }>;
  /** Roughly what this board's map costs in the brief when pinned (README + pinned card summaries). */
  mapChars?: number;
  /** In the agent's working set (vision move 0a); null when not pinned. */
  pin?: { pinnedBy: { actor: string; source: string; agentId?: string }; pinnedAt: string; reason?: string } | null;
}

interface BoardsPayload {
  catalogEpoch: string;
  catalogRevision: number;
  reloadRevision: number;
  boardGeneration: number;
  activeBoardId: string | null;
  boards: BoardSummary[];
}

export const boardList = signal<BoardSummary[]>([]);
export const activeBoardId = signal<string | null>(null);
/** An explicitly opened library view stays visible while agents switch boards. */
export const browsingMemory = signal(false);
/** Review belongs to this navigation incarnation, never merely a reused card ID. */
export const lifecycleTarget = signal<{ boardId: string; nodeId: string; incarnation: number } | null>(null);
export const lifecycleFilter = signal<'All' | 'To review' | 'Retired'>('All');
effect(() => {
  activeBoardId.value;
  lifecycleFilter.value = 'All';
});
/** Layout/pin/reconnect invalidation for the library's shared graph projection. */
export const memoryGraphRevision = signal(0);
/** False until the first list arrives — Home must not flash before the server answers. */
export const boardsLoaded = signal(false);

let onBoardSwitched: ((initial: boolean) => void) | null = null;
export let catalogEpoch: string | null = null;
export let boardGeneration: number | null = null;
/** Invalidates suspended writes when the canonical board/library is replaced. */
export let boardIncarnation = 0;
let catalogRevision = 0;
let reloadRevision: number | null = null;
let openRequestSequence = 0;
let openRequestQueue: Promise<void> = Promise.resolve();
let navigationSequence = 0;
/** Invalidates lifecycle UI work across suspension, including an off/on round trip. */
export let lifecycleUiGeneration = 0;
effect(() => {
  knowledgeLifecycleEnabled.value;
  lifecycleUiGeneration++;
});

/** Only the current transport's connected handshake may replace the server epoch. */
export function connectBoardCatalog(epoch: string): void {
  if (epoch === catalogEpoch) return;
  catalogEpoch = epoch;
  boardGeneration = null;
  boardIncarnation++;
  catalogRevision = 0;
  reloadRevision = null;
  openRequestSequence++;
  navigationSequence++;
  lifecycleTarget.value = null;
}

/** The SSE bridge resyncs the canvas when the open board changes under it. */
export function setBoardSwitchHandler(handler: ((initial: boolean) => void) | null): void {
  onBoardSwitched = handler;
}

export function applyBoards(
  data: {
    activeBoardId?: unknown;
    boards?: unknown;
    catalogEpoch?: unknown;
    catalogRevision?: unknown;
    reloadRevision?: unknown;
    boardGeneration?: unknown;
  } | null,
): void {
  if (
    !data ||
    !Array.isArray(data.boards) ||
    ((isBoxWorkbench() || visitBoard) && data.activeBoardId !== (isBoxWorkbench() ? boxBoard() : visitBoard)) ||
    data.catalogEpoch !== catalogEpoch ||
    typeof data.catalogRevision !== 'number' ||
    typeof data.reloadRevision !== 'number' ||
    data.catalogRevision <= catalogRevision
  )
    return;
  catalogRevision = data.catalogRevision;
  const nextActive = typeof data.activeBoardId === 'string' ? data.activeBoardId : null;
  const initial = !boardsLoaded.value;
  const establishesGeneration = boardGeneration === null && typeof data.boardGeneration === 'number';
  // A restore stays observable even when a later GET overtakes its notification.
  const switched =
    !initial &&
    (nextActive !== activeBoardId.value ||
      (reloadRevision !== null && data.reloadRevision !== reloadRevision) ||
      (boardGeneration !== null &&
        typeof data.boardGeneration === 'number' &&
        data.boardGeneration !== boardGeneration));
  if (switched) {
    boardIncarnation++;
    lifecycleTarget.value = null;
  }
  if (typeof data.boardGeneration === 'number') boardGeneration = data.boardGeneration;
  reloadRevision = data.reloadRevision;
  batch(() => {
    boardList.value = data.boards as BoardSummary[];
    activeBoardId.value = nextActive;
    boardsLoaded.value = true;
    // Never render old cards with the replacement board's identity/draft keys.
    if (switched || initial) onBoardSwitched?.(initial);
    // A same-board restart may deliver its tagged snapshot before the first
    // catalog. Drain it without detaching the editor or losing its selection.
    else if (establishesGeneration) onBoardSwitched?.(true);
  });
}

export async function loadBoards(): Promise<void> {
  const payload = await requestJson<BoardsPayload | null>('loadBoards', '/api/canvas/boards', null);
  applyBoards(payload);
}

async function post(action: string, url: string, method: string, body?: unknown): Promise<BoardsPayload | null> {
  return requestJson<BoardsPayload | null>(action, url, null, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Reserve navigation before an async save; later navigation cancels the pending jump. */
export function claimNavigation(): () => boolean {
  const sequence = ++navigationSequence;
  return () => sequence === navigationSequence;
}

/** Each history entry owns its return card and camera, including nested visits. */
export function visitPortal(destination: string, cardId: string) {
  const source = activeBoard();
  if (!source || source.id === destination) return;
  const url = new URL(location.href);
  const param = isBoxWorkbench() ? 'board' : 'visit';
  url.searchParams.set(param, source.id);
  url.searchParams.delete('card');
  history.replaceState(
    { ...history.state, portalVisit: true, portalFocus: cardId, portalCamera: viewport.value },
    '',
    url,
  );
  url.searchParams.set(param, destination);
  history.pushState({ portalVisit: true, portalFrom: source.name }, '', url);
  window.dispatchEvent(new Event('pmx-portal-visit'));
}

/** The next connect snapshot supplies the catalog, layout and pins together. */
export function beginPortalVisit() {
  openRequestSequence++;
  navigationSequence++;
  boardIncarnation++;
  boardGeneration = null;
  catalogRevision = 0;
  reloadRevision = null;
  lifecycleTarget.value = null;
  boardsLoaded.value = false;
  activeBoardId.value = null;
  browsingMemory.value = false;
}

/** Open a board, or Home with null. */
export async function openBoard(id: string | null): Promise<void> {
  const sequence = ++openRequestSequence;
  navigationSequence++;
  lifecycleTarget.value = null;
  const epoch = catalogEpoch;
  let payload: BoardsPayload | null = null;
  const request = openRequestQueue.then(async () => {
    if (epoch !== catalogEpoch) return;
    if (isBoxWorkbench()) {
      if (!document.documentElement.hasAttribute('data-box-owner') && id !== boxBoard()) {
        location.assign(id ? `/?${new URLSearchParams({ board: id })}` : '/access');
        return;
      }
      payload = await requestJson<BoardsPayload | null>('viewBoard', '/api/canvas/boards', null, {
        headers: { 'x-pmx-board': id ?? '' },
      });
      if (payload?.activeBoardId !== id || sequence !== openRequestSequence || epoch !== catalogEpoch) return;
      const url = new URL(location.href);
      if (id) url.searchParams.set('board', id);
      else url.searchParams.delete('board');
      history.replaceState(history.state?.portalVisit ? { portalVisit: true } : null, '', url);
      window.dispatchEvent(new Event('pmx-board-navigation'));
      catalogRevision = 0;
    } else {
      payload = await post('openBoard', '/api/canvas/boards/open', 'POST', { id });
      if (visitBoard && payload?.activeBoardId === id && sequence === openRequestSequence) {
        const url = new URL(location.href);
        url.searchParams.delete('visit');
        history.replaceState(null, '', url);
        location.reload();
      }
    }
  });
  openRequestQueue = request.catch(() => undefined);
  await request;
  if (sequence === openRequestSequence && epoch === catalogEpoch && payload) {
    batch(() => {
      applyBoards(payload);
      if (id !== null) browsingMemory.value = false;
    });
  }
}

/** Used by wiki links, graph nodes and qualified library hits; never focus a stale board's same-ID card. */
export async function openMemoryTarget(target: MemoryTarget, options: { review?: boolean } = {}): Promise<boolean> {
  if (options.review && !knowledgeLifecycleEnabled.value) return false;
  const lifecycleGeneration = lifecycleUiGeneration;
  const opening = openBoard(target.boardId);
  const sequence = navigationSequence;
  await opening;
  const incarnation = boardIncarnation;
  if (!target.cardId) return sequence === navigationSequence && activeBoardId.value === target.boardId;
  // A slow layout fetch must not turn a card jump into only a board switch.
  for (let attempt = 0; attempt < 400; attempt++) {
    if (
      sequence !== navigationSequence ||
      activeBoardId.value !== target.boardId ||
      boardIncarnation !== incarnation ||
      browsingMemory.value ||
      (options.review && (!knowledgeLifecycleEnabled.value || lifecycleGeneration !== lifecycleUiGeneration))
    )
      return false;
    if (hasInitialServerLayout.value && nodes.value.has(target.cardId)) {
      const group = hiddenByCollapsedGroup.value.get(target.cardId);
      if (group) toggleCollapsed(group);
      focusNode(target.cardId);
      if (options.review) lifecycleTarget.value = { boardId: target.boardId, nodeId: target.cardId, incarnation };
      return true;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 25));
  }
  return false;
}

/** Create a board (filed in `folder` when given) and open it. */
export async function createAndOpenBoard(name: string, folder?: string | null): Promise<string | null> {
  const sequence = ++openRequestSequence;
  navigationSequence++;
  lifecycleTarget.value = null;
  const epoch = catalogEpoch;
  const created = await requestJson<{ board?: BoardSummary } | null>('createBoard', '/api/canvas/boards', null, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name.trim() || 'Untitled board', ...(folder ? { folder } : {}) }),
  });
  if (created?.board && sequence === openRequestSequence && epoch === catalogEpoch) {
    const opening = openBoard(created.board.id);
    const navigation = navigationSequence;
    await opening;
    if (
      navigation === navigationSequence &&
      epoch === catalogEpoch &&
      activeBoardId.value === created.board.id &&
      !browsingMemory.value
    )
      return created.board.id;
  }
  return null;
}

export interface BoardCopyCard {
  id: string;
  type: string;
  title: string | null;
  reusable: boolean;
}

export interface BoardCopyPreview {
  sourceBoardId: string;
  readmeNodeId: string | null;
  cards: BoardCopyCard[];
  edges: Array<{ id: string; from: string; to: string; type: string }>;
}

export async function previewBoardCopy(sourceBoardId: string): Promise<BoardCopyPreview | null> {
  return requestJson<BoardCopyPreview | null>('previewBoardCopy', '/api/canvas/boards/from', null, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceBoardId, name: 'Preview', preview: true }),
  });
}

export async function createBoardFrom(opts: {
  sourceBoardId: string;
  name: string;
  folder?: string;
  nodeIds: string[];
  includeReadme: boolean;
  includeStructure: boolean;
}): Promise<BoardSummary | null> {
  const result = await requestJson<{ board?: BoardSummary } | null>(
    'createBoardFrom',
    '/api/canvas/boards/from',
    null,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
  );
  await loadBoards();
  return result?.board ?? null;
}

/** Rename and/or re-file a board; `folder: null` unfiles it. */
export async function updateBoard(
  id: string,
  patch: {
    name?: string;
    folder?: string | null;
    mapPosition?: { x: number; y: number } | null;
    relationVocabulary?: RelationDefinition[];
  },
): Promise<boolean> {
  const payload = await post('updateBoard', `/api/canvas/boards/${encodeURIComponent(id)}`, 'PATCH', {
    ...patch,
    ...(patch.folder === null ? { folder: '' } : {}),
  });
  applyBoards(payload);
  return payload !== null;
}

/** Pin a board into the agent's working set, or unpin it. */
export async function setBoardPinned(id: string, pinned: boolean): Promise<void> {
  const url = `/api/canvas/boards/${encodeURIComponent(id)}/${pinned ? 'pin' : 'unpin'}`;
  const result = await post(pinned ? 'pinBoard' : 'unpinBoard', url, 'POST', {});
  if (result && isBoxWorkbench() && result.activeBoardId !== boxBoard()) await loadBoards();
  else applyBoards(result);
}

export async function setBoardReadme(id: string, readmeNodeId: string | null): Promise<void> {
  const payload = await post('setBoardReadme', `/api/canvas/boards/${encodeURIComponent(id)}`, 'PATCH', {
    readmeNodeId,
  });
  applyBoards(payload);
}

export async function deleteBoard(id: string): Promise<void> {
  const payload = await post('deleteBoard', `/api/canvas/boards/${encodeURIComponent(id)}`, 'DELETE');
  applyBoards(payload);
}

export function activeBoard(): BoardSummary | null {
  return boardList.value.find((board) => board.id === activeBoardId.value) ?? null;
}
