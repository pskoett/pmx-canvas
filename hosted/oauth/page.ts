import logo from '../../docs/design/PluginLogo.svg' with { type: 'text' };
import accessCss from '../access.css.txt' with { type: 'text' };

// Use the workbench Access panel in both runtimes, without loading the canvas SPA.
export function oauthPage(title: string | null, message: string, action = '', callbackOrigin = '') {
  const text = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'strict-origin',
    'content-security-policy':
      `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${callbackOrigin}`.trim(),
  };
  const html = `<!doctype html><html lang="en" data-theme="harbor"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${text(title ?? 'Sign in')} · PMX Canvas</title><style>
  :root{color-scheme:dark;--c-bg:#081524;--c-panel:#0f1d31;--c-panel-soft:#13243b;--c-line:#1b2c44;--c-text:#e6eef7;--c-text-soft:#b9c6d6;--c-muted:#8ea3bd;--c-accent:#4bbcff;--c-accent-hover:#76ccff;--c-contrast-fg:#081524;--font-ui:"IBM Plex Sans",system-ui,sans-serif;--font-code:"IBM Plex Mono",monospace;--r-overlay:14px;--e-2:0 10px 30px #0009}
  ${accessCss}
  body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--c-bg)}
  .share-dialog{padding:20px;font-size:.875rem}
  @media(max-width:480px){.share-dialog{padding:16px}}
  h1{display:flex;align-items:center;gap:10px;margin:0 0 12px;font-size:1.25rem;font-weight:600;line-height:1.3}
  h1 span,h1 svg{display:block;width:32px;height:32px;flex:none}
  .share-dialog h2{font-size:1rem;margin-bottom:6px}
  .share-dialog p,.share-dialog ul{color:var(--c-text-soft)}
  .share-dialog ul{margin:0;padding-left:1.5em}.share-dialog p+p,.share-dialog p+h3{margin-top:12px}
  .share-dialog form,.providers{display:grid;margin-top:16px;gap:12px}
  a.primary{display:flex;align-items:center;justify-content:center;box-sizing:border-box;margin-top:16px;border-radius:6px;color:var(--c-contrast-fg);background:var(--c-accent);text-decoration:none}
  .share-dialog form button,.share-dialog form button.primary,.share-dialog a.primary,.providers a{justify-self:stretch;min-height:48px;padding:8px 12px;font-size:.9375rem;font-weight:600;outline-offset:3px}
  .providers a{display:grid;grid-template-columns:48px 1fr 48px;align-items:center;gap:12px;box-sizing:border-box;border:1px solid;border-radius:6px;text-align:center;text-decoration:none}
  .providers a:focus-visible{outline:2px solid var(--c-accent)}
  .providers svg{display:block;margin:auto;width:24px;height:24px}
  .providers .amp svg{width:46px;height:auto}
  .providers .amp{background:#13261c;color:#fffef0;border-color:#91ab9a}
  .providers .amp:hover{background:#244332}
  .providers .github{background:#fff;color:#151b23;border-color:#fff}
  .providers .github:hover{background:#cbd5e1}
  .share-dialog button[value=decline]{border-color:var(--c-muted)}
  .share-dialog button[value=decline]:hover{background:var(--c-line)}
  @media(max-width:23rem){.providers a{grid-template-columns:48px 1fr;text-align:left}}
  </style><main class="share-dialog"><h1><span aria-hidden="true">${logo}</span>PMX Canvas</h1>
  ${title ? `<h2>${text(title)}</h2>` : ''}${message ? `<p>${text(message)}</p>` : ''}${action}</main></html>`;
  return { html, headers };
}
