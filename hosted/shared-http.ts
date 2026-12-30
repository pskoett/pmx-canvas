import { OperationError } from '../src/server/operations/types.js';
import { ideaAction } from './idea-voting.js';
import { appCommand } from '../src/shared/card-app.js';
import { canvasState } from '../src/server/canvas-state.js';
import { commentInput, editInput, type SharedBoard } from './shared-board.js';

const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (data: unknown) => Response.json(data, { headers });

/** Never reuse raw event payloads. Recheck the live session and rebuild against current grants on each delivery. */
export async function sharedHttp(
  req: Request,
  view: SharedBoard,
  board: string,
  origin: string,
  authenticated: () => Promise<boolean>,
) {
  const url = new URL(req.url),
    path = url.pathname;
  const check = async () => {
    if (!(await authenticated())) throw new OperationError('Sign-in required.', 403);
    view.requireBoard();
  };
  view.requireBoard();
  if (req.method === 'GET') {
    if (path === '/shared/voting') return json(view.voting());
    if (path === '/shared/snapshot') return json(view.snapshot());
    if (path === '/shared/link-targets') return json(view.linkTargets());
    if (path === '/shared/history') return json(view.history());
    if (path === '/shared/brief') return json(view.brief());
    if (path === '/shared/comments') return json(view.comments());
    if (path === '/shared/export') {
      const before = view.snapshot(),
        html = await view.render(before);
      await check();
      // Private pins and the commenter's current role do not enter the page.
      const after = view.snapshot();
      if (JSON.stringify([after.board, after.comments]) !== JSON.stringify([before.board, before.comments]))
        throw new OperationError('Board changed. Refresh to retry.', 409);
      return new Response(html, {
        headers: {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "sandbox allow-scripts; default-src 'none'; frame-src about: data:; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; font-src data:; img-src data: https:; base-uri 'none'; form-action 'none'",
          'Content-Disposition': 'attachment; filename="board.html"',
        },
      });
    }
    if (path === '/shared/search') {
      const query = (url.searchParams.get('q') ?? '').toLowerCase();
      return json(view.snapshot().board.nodes.filter((n) => `${n.title} ${n.content}`.toLowerCase().includes(query)));
    }
    if (path === '/shared/bytes') {
      const id = url.searchParams.get('id') ?? '',
        attachment = canvasState.getAttachment(id);
      if (
        !attachment ||
        attachment.boardId !== board ||
        !view.snapshot().board.nodes.some((n) => n.attachmentId === id)
      )
        throw new OperationError('Attachment unavailable.', 404);
      const bytes = canvasState.readAttachmentBytes(id);
      if (!bytes) throw new OperationError('Attachment unavailable.', 404);
      return new Response(new Blob([Uint8Array.from(bytes)]), {
        headers: {
          ...headers,
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
        },
      });
    }
    if (path === '/shared/poll') {
      return json(await view.poll(url.searchParams.get('since'), req.signal, authenticated));
    }
    if (path === '/shared/events') {
      let previous = req.headers.get('last-event-id'),
        closed = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (closed) return;
          try {
            const update = await view.poll(previous, req.signal, authenticated);
            if (closed) return;
            if (req.signal.aborted) {
              controller.close();
              return;
            }
            const frames = update.changes.map((seq) => `event: change\ndata: ${seq}\n\n`).join('');
            controller.enqueue(
              new TextEncoder().encode(
                update.data
                  ? `${frames}id: ${update.tag}\nevent: snapshot\ndata: ${JSON.stringify(update.data)}\n\n`
                  : ': ok\n\n',
              ),
            );
            previous = update.tag;
          } catch {
            if (!closed) controller.close();
          }
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, { headers: { ...headers, 'Content-Type': 'text/event-stream' } });
    }
  }
  if (
    req.method === 'POST' &&
    req.headers.get('origin') === origin &&
    (path === '/shared/comment' || path === '/shared/edit' || path === '/shared/voting' || path === '/shared/card-app')
  ) {
    const body: unknown = await req.json().catch(() => null);
    await check();
    if (path === '/shared/card-app') {
      const input = appCommand.safeParse(body);
      if (input.success) return json(view.cardApp(input.data));
    } else if (path === '/shared/voting') {
      const input = ideaAction.safeParse(body);
      if (input.success) return json(view.vote(input.data));
    } else if (path === '/shared/comment') {
      const input = commentInput.safeParse(body);
      if (input.success) return json(view.comment(input.data, null));
    } else {
      const input = editInput.safeParse(body);
      if (input.success) return json(view.edit(input.data, null));
    }
    throw new OperationError('Invalid request.', 400);
  }
  throw new OperationError('Access denied.', 403);
}
