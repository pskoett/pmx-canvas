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

export function boxBoard(): string | null {
  return new URLSearchParams(location.search).get('board');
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
let boxLayout: { board: string; revision: number } | undefined;
export function observeBoxLayout(board: string, revision: number) {
  boxLayout = { board, revision };
}
export function boxLayoutRevision() {
  return isBoxWorkbench() && boxLayout?.board === boxBoard() ? boxLayout?.revision : undefined;
}

export const workbenchFetch: WorkbenchFetch = (input, init) => {
  if (hostFetch) return hostFetch(input, init);
  if (isBoxWorkbench() && typeof input === 'string' && input.startsWith('/api/')) {
    const headers = new Headers(init?.headers);
    if (!headers.has('x-pmx-board')) headers.set('x-pmx-board', boxBoard() ?? '');
    if (init?.method && !['GET', 'HEAD'].includes(init.method)) {
      if (!headers.has('idempotency-key')) headers.set('idempotency-key', crypto.randomUUID());
      const revision = boxLayoutRevision();
      if (revision !== undefined) headers.set('x-pmx-board-revision', String(revision));
    }
    return globalThis.fetch(input, { ...init, headers });
  }
  return globalThis.fetch(input, init);
};

type WorkbenchDownload = (file: { name: string; mimeType: string; text: string }) => Promise<{ isError?: boolean }>;
let hostDownload: WorkbenchDownload | undefined;

export function installWorkbenchDownload(download: WorkbenchDownload | undefined): void {
  hostDownload = download;
}

/** Export files live on PMX, not on the embedded frame's sandbox origin. */
export async function downloadWorkbenchExport(path: string): Promise<void> {
  if (!hostDownload)
    throw new Error('This host does not support downloads. The export is saved in the local PMX workspace.');
  if (!/^\/api\/canvas\/exports\/[^/?#]+$/.test(path)) throw new Error('Invalid export path.');
  const response = await workbenchFetch(path);
  if (!response.ok) throw new Error('Could not read the export. Try again.');
  const result = await hostDownload({
    name: decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)),
    mimeType: 'text/html',
    text: await response.text(),
  });
  if (result.isError) throw new Error('The download was cancelled or declined by the host.');
}
