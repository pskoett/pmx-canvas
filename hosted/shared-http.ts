import { OperationError } from '../src/server/operations/types.js';
import { canvasState } from '../src/server/canvas-state.js';
import { commentInput, editInput, pinInput, type SharedBoard } from './shared-board.js';
import script from './shared-view.js.txt' with { type: 'text' };

const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (data: unknown) => Response.json(data, { headers });
const css = `*{box-sizing:border-box}body{margin:0;font:14px system-ui;color:var(--c-text);background:var(--c-bg)}
main{display:grid;height:100dvh;grid-template-rows:auto 1fr}header,aside,article{background:var(--c-panel);border:1px solid var(--c-line)}
header,aside{padding:14px}header{display:flex;align-items:center;gap:12px;flex-wrap:wrap}h1,h2,h3,p{margin:0}h1{font-size:18px}h2{font-size:15px}h3{font-size:14px}
button,a,select,textarea,input{font:inherit;color:inherit}button,select,input,textarea{padding:6px 10px;border:1px solid var(--c-line);background:var(--c-panel-soft);border-radius:5px}button,a{cursor:pointer}a{color:var(--c-accent)}
section{display:grid;grid-template-columns:minmax(0,1fr) minmax(230px,25%);min-height:0}aside{overflow:auto}article{padding:12px;border-radius:8px;overflow-wrap:anywhere}article>*+*{margin-top:8px}small{color:var(--c-muted)}aside>*{margin-bottom:12px}aside article{margin:6px 0}textarea{width:100%;min-height:64px}
@media(max-width:700px){section{grid-template-columns:1fr;grid-template-rows:minmax(200px,3fr) minmax(150px,2fr)}}`;

export function sharedShell(theme: string, board: string) {
  return new Response(
    `<!doctype html><html lang="en" data-theme="${Bun.escapeHTML(theme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shared board · PMX Canvas</title><link rel="stylesheet" href="/canvas/global.css"><style>${css}</style></head>
    <main><header><h1>Shared board</h1><select aria-label="Boards" id="boards"></select><button id="pinBoard">Pin board</button><small>Pins are private</small><label>Find <input type="search" id="find"></label><a id="download">Export</a><button data-pmx-access="share" data-board="${Bun.escapeHTML(board)}" class="share-trigger">Share</button></header>
    <section><iframe title="Board canvas" id="stage" style="border:0;width:100%;height:100%" sandbox="allow-scripts"></iframe><aside><details id="cards"><summary>Cards and private pins</summary><div id="world"></div></details><h2>Comments</h2><small>Visible to everyone who can read this board.</small><div id="comments"></div>
    <form id="composer" hidden><p id="reply"></p><label>Comment to the owner<textarea aria-label="Comment" maxlength="8000" required></textarea></label><button>Post comment</button></form><div id="launch-controls"><h2>Agents</h2><small>Agents run on the Amp account of whoever starts them, with that person's access to this board.</small><div id="agents"></div><form id="agentForm"><label>Start an Amp agent on your pinned cards<textarea id="agentTask" aria-label="Agent task" maxlength="4000" required></textarea></label><button>Start agent</button></form></div><p role="status" id="status"></p></aside></section></main><script src="/shared/view.js" defer></script></html>`,
    {
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'",
      },
    },
  );
}
export const viewerScript = () =>
  new Response(script, { headers: { ...headers, 'Content-Type': 'application/javascript' } });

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
    if (path === '/shared/snapshot') return json(view.snapshot());
    if (path === '/shared/link-targets') return json(view.linkTargets());
    if (path === '/shared/history') return json(view.history());
    if (path === '/shared/brief') return json(view.brief());
    if (path === '/shared/export' || path === '/shared/page') {
      const before = view.snapshot(),
        html = await view.render(before, path === '/shared/page');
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
          ...(path === '/shared/export' ? { 'Content-Disposition': 'attachment; filename="board.html"' } : {}),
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
      if (url.searchParams.has('since')) await Bun.sleep(500);
      await check();
      return json(view.delivery(url.searchParams.get('since')));
    }
    if (path === '/shared/events') {
      let previous = req.headers.get('last-event-id'),
        delivered = false,
        closed = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (delivered) await Bun.sleep(500);
          if (closed) return;
          try {
            await check();
            if (closed) return;
            if (req.signal.aborted) {
              controller.close();
              return;
            }
            const update = view.delivery(previous);
            const frames = update.changes.map((seq) => `event: change\ndata: ${seq}\n\n`).join('');
            controller.enqueue(
              new TextEncoder().encode(
                update.data
                  ? `${frames}id: ${update.tag}\nevent: snapshot\ndata: ${JSON.stringify(update.data)}\n\n`
                  : ': ok\n\n',
              ),
            );
            previous = update.tag;
            delivered = true;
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
    (path === '/shared/comment' || path === '/shared/pin' || path === '/shared/edit')
  ) {
    const body: unknown = await req.json().catch(() => null);
    await check();
    if (path === '/shared/comment') {
      const input = commentInput.safeParse(body);
      if (input.success) return json(view.comment(input.data, null));
    } else if (path === '/shared/edit') {
      const input = editInput.safeParse(body);
      if (input.success) return json(view.edit(input.data, null));
    } else {
      const input = pinInput.safeParse(body);
      if (input.success) return json(view.pin(input.data));
    }
    throw new OperationError('Invalid request.', 400);
  }
  throw new OperationError('Access denied.', 403);
}
