import logo from '../../docs/design/PluginLogo.svg' with { type: 'text' };
import accessCss from '../access.css.txt' with { type: 'text' };

// Use the workbench Access panel in both runtimes, without loading the canvas SPA.
export function oauthPage(title: string, message: string, action = '', callbackOrigin = '') {
  const text = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'strict-origin',
    'content-security-policy':
      `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${callbackOrigin}`.trim(),
  };
  const html = `<!doctype html><html lang="en" data-theme="harbor"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${text(title)} · PMX Canvas</title><style>
  :root{color-scheme:dark;--c-bg:#081524;--c-panel:#0f1d31;--c-panel-soft:#13243b;--c-line:#1b2c44;--c-text:#e6eef7;--c-text-soft:#b9c6d6;--c-muted:#8ea3bd;--c-accent:#4bbcff;--c-accent-hover:#76ccff;--c-contrast-fg:#081524;--font-ui:"IBM Plex Sans",system-ui,sans-serif;--font-code:"IBM Plex Mono",monospace;--r-overlay:14px;--e-2:0 10px 30px #0009}
  ${accessCss}
  a.primary{display:inline-flex;align-items:center;justify-self:start;box-sizing:border-box;border-radius:6px;font-weight:600;color:var(--c-contrast-fg);background:var(--c-accent);text-decoration:none}
  body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--c-bg)}h1{font-size:20px;margin:0;line-height:1.3}.share-body p{color:var(--c-text-soft);font-size:14px}.share-dialog .primary{padding:7px 14px;min-height:40px}.share-head{background:var(--c-panel-soft)}
  .share-head{justify-content:flex-start;gap:12px}.brand-mark,.brand-mark svg{display:block;width:36px;height:36px;flex:none}
  .share-dialog form:has(button[name=provider]){gap:12px}
  .share-dialog button[name=provider]{justify-self:stretch;display:grid;grid-template-columns:48px 1fr 48px;align-items:center;gap:12px;min-height:48px;padding:8px 12px;font-size:.9375rem;font-weight:600;outline-offset:3px}
  button[name=provider] svg{display:block;margin:auto;width:24px;height:24px}
  button[value=amp] svg{width:46px;height:auto}
  .share-dialog button[value=amp]{background:#13261c;color:#fffef0;border-color:#91ab9a}
  .share-dialog button[value=amp]:hover{background:#244332}
  .share-dialog button[value=github]{background:#fff;color:#151b23;border-color:#fff}
  .share-dialog button[value=github]:hover{background:#e2e8ef}
  @media(max-width:23rem){.share-dialog button[name=provider]{grid-template-columns:48px 1fr;text-align:left}}
  </style><main class="share-dialog"><header class="share-head"><span class="brand-mark" aria-hidden="true">${logo}</span><div><small>PMX Canvas / Access</small><h1>${text(title)}</h1></div></header><div class="share-body"><p>${text(message)}</p>${action}</div></main></html>`;
  return { html, headers };
}
