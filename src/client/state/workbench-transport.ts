import type { CanvasNodeState } from '../types';

/** The normal workbench uses HTTP; an MCP App installs its host transport before mounting. */
type WorkbenchFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
let hostFetch: WorkbenchFetch | undefined;

export function installWorkbenchTransport(transport: WorkbenchFetch | undefined): void {
  hostFetch = transport;
}

export function isHostedWorkbench(): boolean {
  return hostFetch !== undefined;
}

export function isBoxWorkbench(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-personal-box');
}

export function isLocalWorkbench(): boolean {
  return !isHostedWorkbench() && !isBoxWorkbench() && !document.documentElement.hasAttribute('data-board-role');
}

export function boxBoard(): string | null {
  return new URLSearchParams(location.search).get('board');
}

// Bind the visit explicitly, after disconnecting the previous board's transport.
export let visitBoard = visitFromLocation();
function visitFromLocation() {
  return typeof location === 'undefined' || isBoxWorkbench() ? null : new URLSearchParams(location.search).get('visit');
}

export function bindPortalVisit() {
  visitBoard = visitFromLocation();
}

/** The main pointer is a finger: a phone or tablet, not a PC or Mac that also has a touch screen. */
export function isTouchDevice(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/**
 * This tab keeps its camera to itself: a hosted board, a portal visit, or a phone
 * or tablet, whose panning must not move the board on someone's desktop.
 */
export function keepsOwnCamera(): boolean {
  return isBoxWorkbench() || !!visitBoard || (isTouchDevice() && !isHostedWorkbench());
}

export function boxCardTab(): string | null {
  return isBoxWorkbench() ? new URLSearchParams(location.search).get('card') : null;
}

export function canManageLibrary(): boolean {
  return (
    typeof document === 'undefined' || !document.documentElement.matches('[data-board-role]:not([data-box-owner])')
  );
}

export function canPinBoard(id: string): boolean {
  return canManageLibrary() || id === boxBoard();
}

export function isReadOnlyBoard(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.matches('[data-board-role="read"], [data-board-role="comment"]')
  );
}

// The stamp belongs to the layout the browser actually applied, not the latest HTTP response.
let boxLayout: { board: string; revision: number; cards: Map<string, CanvasNodeState> } | undefined;
export function observeBoxLayout(board: string, revision: number, update: CanvasNodeState[] | CanvasNodeState) {
  const cards =
    Array.isArray(update) || boxLayout?.board !== board ? new Map<string, CanvasNodeState>() : boxLayout.cards;
  for (const node of Array.isArray(update) ? update : [update]) cards.set(node.id, node);
  boxLayout = { board, revision, cards };
}
export function savedBoxCards() {
  return boxLayout?.board === boxBoard() ? boxLayout?.cards : undefined;
}
export function boxLayoutRevision() {
  return isBoxWorkbench() && boxLayout?.board === boxBoard() ? boxLayout?.revision : undefined;
}

// Only consecutive receipts from this tab can advance a gesture's captured revision.
// A gap belongs to another writer. Leave the server's conflict check in place.
let cardWrites = Promise.resolve();
let ownChanges: { board: string; account: string | null; from: number; to: number } | undefined;

export const workbenchFetch: WorkbenchFetch = (input, init) => {
  if (hostFetch) return hostFetch(input, init);
  if (
    typeof input === 'string' &&
    (input.startsWith('/api/') ||
      input.startsWith('/agent/') ||
      input.startsWith('/shared/') ||
      /^\/(owner\/)?access(\?|$)/.test(input))
  ) {
    const account = globalThis.document?.documentElement.dataset.workbenchAccount;
    if (account) {
      const headers = new Headers(init?.headers);
      headers.set('x-pmx-account', account);
      init = { ...init, headers };
    }
  }
  if (visitBoard && typeof input === 'string' && input.startsWith('/api/') && input !== '/api/canvas/boards/open') {
    const headers = new Headers(init?.headers);
    headers.set('x-pmx-visit', visitBoard);
    return globalThis.fetch(input, { ...init, headers });
  }
  if (isBoxWorkbench() && typeof input === 'string' && input.startsWith('/api/')) {
    const headers = new Headers(init?.headers);
    if (!headers.has('x-pmx-board')) headers.set('x-pmx-board', boxBoard() ?? '');
    if (init?.method && !['GET', 'HEAD'].includes(init.method)) {
      if (!headers.has('idempotency-key')) headers.set('idempotency-key', crypto.randomUUID());
      const revision = headers.has('x-pmx-board-revision')
        ? Number(headers.get('x-pmx-board-revision'))
        : boxLayoutRevision();
      if (revision !== undefined) headers.set('x-pmx-board-revision', String(revision));
      const board = headers.get('x-pmx-board');
      const account = headers.get('x-pmx-account');
      if (
        board &&
        (input === '/api/canvas/update' ||
          input === '/api/canvas/context-pins' ||
          /^\/api\/canvas\/node\/[\w-]+(?:\?|$)/.test(input))
      ) {
        const request = cardWrites.then(async () => {
          const prior = ownChanges?.board === board && ownChanges.account === account ? ownChanges : undefined;
          if (prior && revision !== undefined && revision >= prior.from && revision <= prior.to)
            headers.set('x-pmx-board-revision', String(prior.to));
          const response = await globalThis.fetch(input, { ...init, headers });
          if (response.ok) {
            const { beforeRevision, afterRevision } = await response.clone().json();
            if (typeof beforeRevision === 'number' && typeof afterRevision === 'number')
              ownChanges = {
                board,
                account,
                from: prior?.to === beforeRevision ? prior.from : beforeRevision,
                to: afterRevision,
              };
          }
          return response;
        });
        cardWrites = request.then(
          () => {},
          () => {},
        );
        return request;
      }
    }
    return globalThis.fetch(input, { ...init, headers });
  }
  return globalThis.fetch(input, init);
};

/** `blob` is base64, as MCP resources carry binary content. */
type DownloadFile = { name: string; mimeType: string } & ({ text: string } | { blob: string });
type WorkbenchDownload = (file: DownloadFile) => Promise<{ isError?: boolean }>;
let hostDownload: WorkbenchDownload | undefined;

export function installWorkbenchDownload(download: WorkbenchDownload | undefined): void {
  hostDownload = download;
}

/** An MCP App's frame may not start downloads itself, so the host saves the file. */
export async function downloadThroughHost(file: DownloadFile): Promise<void> {
  if (!hostDownload) throw new Error('This host does not support downloads. Open the board in a browser.');
  const result = await hostDownload(file);
  if (result.isError) throw new Error('The download was cancelled or declined by the host.');
}

/** Export files live on PMX, not on the embedded frame's sandbox origin. */
export async function downloadWorkbenchExport(path: string): Promise<void> {
  if (!hostDownload)
    throw new Error('This host does not support downloads. The export is saved in the local PMX workspace.');
  if (!/^\/api\/canvas\/exports\/[^/?#]+$/.test(path)) throw new Error('Invalid export path.');
  const response = await workbenchFetch(path);
  if (!response.ok) throw new Error('Could not read the export. Try again.');
  await downloadThroughHost({
    name: decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)),
    mimeType: 'text/html',
    text: await response.text(),
  });
}
