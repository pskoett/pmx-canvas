import type { DocumentImport } from '../../server/document-import';
import { desktop } from '../../shared/desktop.js';
import { showToast } from '../state/attention-bridge';
import { activeBoardId } from '../state/boards-store';
import { askBoardChat, hasBoardChat, requestJson } from '../state/intent-bridge';
import { downloadThroughHost, isBoxWorkbench, isHostedWorkbench, workbenchFetch } from '../state/workbench-transport';
import type { CanvasNodeState } from '../types';
import { readDataUrl, usesHostTransport } from './use-workbench-asset';

export type AttachmentKind = 'model' | 'video' | 'audio' | 'document' | 'other';

export function fileExtension(name: unknown): string {
  return /\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1]?.toLowerCase() ?? '';
}

const DOCUMENT_MIME =
  /^text\/|^video\/mp2t$|pdf|rtf|msword|ms-excel|ms-powerpoint|officedocument|opendocument|epub|json|yaml|toml|sql|javascript|x-sh$|xml$/;

/** Hosted boards attach every file that is not an image, often without a type, so text and code are listed too. */
const DOCUMENT_EXTENSIONS = new Set(
  (
    'pdf doc docx docm ppt pptx pptm xls xlsx xlsm xlsb odt odp ods rtf epub pages numbers key ' +
    'txt text md mdx markdown rst adoc tex csv tsv log diff patch srt vtt ics eml ' +
    'json jsonl json5 ipynb yaml yml toml ini cfg conf env xml html htm css scss less ' +
    'js jsx mjs cjs ts tsx mts cts vue svelte py rb php pl lua r go rs java kt swift dart scala ' +
    'c h cc cpp hpp cs m sh bash zsh ps1 bat sql graphql proto tf'
  ).split(' '),
);

/** What a file card holds, or null for a card without an attached original. */
export function attachmentKind(node: CanvasNodeState): AttachmentKind | null {
  if (node.type !== 'file' || typeof node.data.attachmentId !== 'string') return null;
  // The type survives a rename; the extension covers files the browser had no type for.
  const mime = String(node.data.mime ?? '').toLowerCase();
  const ext = fileExtension(node.data.title);
  // Documents go first: browsers report TypeScript files as MPEG transport streams.
  if (DOCUMENT_MIME.test(mime) || DOCUMENT_EXTENSIONS.has(ext)) return 'document';
  if (mime === 'model/gltf-binary' || ext === 'glb') return 'model';
  if (mime.startsWith('video/') || /^(mp4|m4v|webm|mov|ogv|avi|mkv)$/.test(ext)) return 'video';
  if (mime.startsWith('audio/') || /^(mp3|m4a|wav|ogg|oga|opus|flac|aac|aiff?)$/.test(ext)) return 'audio';
  return 'other';
}

/** The icon key: media and models have their own, every other card its type's. */
export function nodeIconKey(node: CanvasNodeState): string {
  const kind = attachmentKind(node);
  return kind === 'model' || kind === 'video' || kind === 'audio' ? kind : node.type;
}

export const attachmentPath = (id: unknown) => `/api/canvas/attachments/${encodeURIComponent(String(id))}/bytes`;

export async function downloadAttachment(node: CanvasNodeState): Promise<void> {
  const name = String(node.data.title ?? 'attachment');
  const path = attachmentPath(node.data.attachmentId);
  try {
    let url = path;
    if (usesHostTransport()) {
      const response = await workbenchFetch(path);
      if (!response.ok) throw new Error(`The server answered ${response.status}.`);
      const bytes = await response.blob();
      if (isHostedWorkbench()) {
        const base64 = (await readDataUrl(bytes)).split(',')[1] ?? '';
        const mimeType = String(node.data.mime || 'application/octet-stream');
        return await downloadThroughHost({ name, mimeType, blob: base64 });
      }
      url = URL.createObjectURL(bytes);
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    if (url !== path) window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    console.error('[attachment-download]', error);
    const reason =
      isHostedWorkbench() && error instanceof Error ? error.message : 'Check your connection and try again.';
    showToast('remove', 'Not downloaded', `${name}: ${reason}`);
  }
}

export async function readImport(attachmentId: string, boardId: string | null): Promise<DocumentImport | null> {
  const result = await requestJson<{ imports?: DocumentImport[] } | null>(
    'readImports',
    `/api/canvas/imports?boardId=${encodeURIComponent(boardId ?? '')}`,
    null,
  );
  return result?.imports?.find((entry) => entry.attachmentId === attachmentId) ?? null;
}

export const canRequestImport = (job: DocumentImport) => ['attached', 'cancelled', 'unavailable'].includes(job.status);

export async function changeImport(
  job: DocumentImport,
  action: 'request' | 'cancel' | 'commit',
  requestId: string,
): Promise<DocumentImport | null> {
  const direct = action === 'request' && hasBoardChat();
  const audience = desktop().audience;
  const result = await requestJson<{ import?: DocumentImport } | null>(
    `import.${action}`,
    `/api/canvas/imports/${job.id}/${action}`,
    null,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consent: true,
        ...(direct ? { direct } : {}),
        ...(isBoxWorkbench() ? { requestId, expectedStatus: job.status } : {}),
      }),
    },
  );
  const next = result?.import ?? null;
  if (direct && next?.status === 'requested') {
    void askBoardChat('', next.boardId, next.id, undefined, audience);
  }
  return next;
}

/** The card menu's import request. The card itself then shows its progress. */
export async function askAgentToImport(node: CanvasNodeState): Promise<void> {
  const name = String(node.data.title ?? 'attachment');
  const job = await readImport(String(node.data.attachmentId), activeBoardId.value);
  if (!job) return showToast('remove', 'Import not requested', `${name}: check your connection and try again.`);
  if (!canRequestImport(job))
    return showToast(
      'context',
      job.status === 'committed' ? 'Already imported' : 'Import already requested',
      job.status === 'committed' ? `${name} has its Markdown on the board.` : `${name}: see the card for progress.`,
    );
  if (await changeImport(job, 'request', crypto.randomUUID())) showToast('context', 'Import requested', name);
  // A refusal has shown the server's reason. Without a server to ask, the outcome is unknown.
  else if (!(await readImport(job.attachmentId, job.boardId)))
    showToast('remove', 'Import not confirmed', `${name}: check your connection, then the card.`);
}
