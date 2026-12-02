/** A browser-only pause in sign-in or approval. No scripts or external resources. */
export function interstitial(theme: string, title: string, body: string, status = 200, extra?: Headers) {
  const headers = new Headers(extra);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  return new Response(
    `<!doctype html><html lang="en" data-theme="${Bun.escapeHTML(theme)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${Bun.escapeHTML(title)} · PMX Canvas</title><link rel="stylesheet" href="/canvas/global.css"><style>
    body{margin:0;overflow:auto;background:var(--c-bg,#081524);color:var(--c-text,#e6eef7);font:14px/1.5 var(--font-ui,system-ui)}main{max-width:460px;margin:8vh auto;padding:24px;background:var(--c-panel,#0f1d31);border:1px solid var(--c-line,#1b2c44);border-radius:14px}small{font-family:var(--font-code,monospace);color:var(--c-muted,#8ea3bd)}h1{font-size:20px}h2{font-size:15px}p,ul,form{margin:12px 0}ul{padding-left:1.5em}button{font:inherit;color:inherit;background:var(--c-panel-soft,#13243b);border:1px solid var(--c-line,#1b2c44);border-radius:6px;padding:7px 12px;cursor:pointer}button:first-of-type{background:var(--c-accent,#4bbcff);color:var(--c-contrast-fg,#081524)}</style><main><small>PMX Canvas / Access</small><h1>${Bun.escapeHTML(title)}</h1>${body}</main></html>`,
    { status, headers },
  );
}
