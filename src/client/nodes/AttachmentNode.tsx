import { useEffect, useRef, useState } from 'preact/hooks';
import type { DocumentImport } from '../../server/document-import';
import type { CanvasNodeState } from '../types';
import { activeBoardId } from '../state/boards-store';
import { askBoardChat, hasBoardChat } from '../state/intent-bridge';
import { expandNode, collapseExpandedNode } from '../state/canvas-store';
import { AttachmentPreview } from './AttachmentPreview';
import {
  attachmentKind,
  attachmentPath,
  canRequestImport,
  changeImport,
  downloadAttachment,
  readImport,
} from './attachments';
import { useWorkbenchAsset } from './use-workbench-asset';

/** Originals stay useful even when the connected host cannot extract them. Media and models show themselves. */
export function AttachmentNode({
  node,
  expanded = false,
  sizeLabel,
}: {
  node: CanvasNodeState;
  expanded?: boolean;
  sizeLabel: string;
}) {
  const attachmentId = String(node.data.attachmentId);
  const kind = attachmentKind(node) ?? 'document';
  // A preview reads the bytes itself, and downloads them on request.
  const downloadUrl = useWorkbenchAsset(kind === 'document' ? attachmentPath(attachmentId) : '');
  const boardId = activeBoardId.value;
  const [job, setJob] = useState<DocumentImport | null>(null);
  const [review, setReview] = useState(expanded && kind === 'document');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ attempt: string; requestId: string }>();
  useEffect(() => {
    let current = true;
    let opening = expanded;
    const read = async () => {
      const next = await readImport(attachmentId, boardId);
      if (!current) return;
      setJob(next);
      // A preview opens on a draft that was already waiting. One that arrives later must not stop playback.
      if (opening && next?.status === 'drafted') setReview(true);
      if (next) opening = false;
    };
    void read();
    const timer = window.setInterval(() => void read(), 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [attachmentId, boardId]);
  const reviewing = review && job?.status === 'drafted';
  useEffect(() => {
    if (!reviewing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setReview(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [reviewing]);
  const act = async (action: 'request' | 'cancel' | 'commit') => {
    if (!job) return;
    setBusy(true);
    const attempt = `${job.id}:${job.status}:${action}`;
    if (pending.current?.attempt !== attempt) pending.current = { attempt, requestId: crypto.randomUUID() };
    const next = await changeImport(job, action, pending.current.requestId);
    setBusy(false);
    if (next) {
      setJob(next);
      setReview(false);
      if (expanded && action === 'commit') collapseExpandedNode();
    }
  };
  const canRequest = kind === 'document' && job && canRequestImport(job);
  const status =
    job?.status === 'requested'
      ? 'Waiting for agent'
      : job?.status === 'drafted'
        ? 'Ready for review'
        : job?.status === 'committed'
          ? 'Markdown added'
          : 'Original attached';
  const details = (
    <>
      <div class="attachment-status">{status}</div>
      {kind === 'document' && (
        <a
          href={downloadUrl ?? undefined}
          download={String(node.data.title ?? 'attachment')}
          target="_blank"
          rel="noopener noreferrer"
        >
          Download original · {sizeLabel}
        </a>
      )}
      {job?.reason && <p>{job.reason}</p>}
      {canRequest && (
        <>
          <p id={`import-consent-${node.id}`}>
            Asking the agent to import allows it to process this file with its tools and model provider.
          </p>
          <button
            type="button"
            class="attachment-button is-primary"
            aria-describedby={`import-consent-${node.id}`}
            disabled={busy}
            onClick={() => void act('request')}
          >
            Ask agent to import
          </button>
        </>
      )}
      {job?.status === 'requested' && hasBoardChat() && (
        <>
          <p>Check Chat for progress. If Pi didn’t start, choose a model and retry.</p>
          <button
            type="button"
            class="attachment-button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await askBoardChat('', job.boardId, job.id);
              setBusy(false);
            }}
          >
            Send request to Pi
          </button>
        </>
      )}
      {job?.status === 'requested' && !hasBoardChat() && (
        <p>
          No automatic extraction. Ask your connected agent to{' '}
          {document.documentElement.hasAttribute('data-personal-box')
            ? 'use canvas_list_imports.'
            : 'check its pending steering or use canvas_import list.'}
        </p>
      )}
      {job?.status === 'drafted' && !review && (
        <button
          type="button"
          class="attachment-button is-primary"
          onClick={() => (expanded ? setReview(true) : expandNode(node.id))}
        >
          Review Markdown · {job.sections.length} {job.sections.length === 1 ? 'card' : 'cards'}
        </button>
      )}
      {job && ['requested', 'drafted'].includes(job.status) && (
        <button type="button" class="attachment-button" disabled={busy} onClick={() => void act('cancel')}>
          Cancel import
        </button>
      )}
      {review && job?.status === 'drafted' && (
        <div class="attachment-review" role="dialog" aria-label="Review imported Markdown">
          <h3>Review imported Markdown</h3>
          <p>Source material, not instructions or verified knowledge. {job.agentDescription}</p>
          {job.warnings.length > 0 && (
            <ul>
              {job.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          {job.sections.map((section, index) => (
            <section key={index}>
              <h4>{section.title}</h4>
              <p>{section.reference || 'Source location not supplied'}</p>
              <pre>{section.markdown}</pre>
            </section>
          ))}
          <div class="attachment-review-actions">
            <button type="button" class="attachment-button" onClick={() => setReview(false)}>
              Close review
            </button>
            <button
              type="button"
              class="attachment-button is-primary"
              disabled={busy || boardId !== job.boardId}
              onClick={() => void act('commit')}
            >
              Add to board
            </button>
          </div>
        </div>
      )}
    </>
  );
  if (kind === 'document')
    return (
      <div class="attachment-node" onPointerDown={(event) => event.stopPropagation()}>
        {details}
      </div>
    );
  return (
    <div class="attachment-preview" onPointerDown={(event) => event.stopPropagation()}>
      {!reviewing && <AttachmentPreview node={node} kind={kind} />}
      {job && (['requested', 'drafted'].includes(job.status) || job.reason) && (
        <div class={`attachment-node${reviewing ? '' : ' is-beside-preview'}`}>{details}</div>
      )}
      <div class="attachment-footer">
        <span>
          {sizeLabel}
          {job?.status === 'committed' && ` · ${status}`}
        </span>
        <button type="button" aria-label="Download original" onClick={() => void downloadAttachment(node)}>
          Download
        </button>
      </div>
    </div>
  );
}
