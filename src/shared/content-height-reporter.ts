/**
 * Content-height reporter — injected into iframe-backed canvas surfaces so the
 * parent canvas can grow the node to fit its content (the #48 graph-clipping fix).
 *
 * The surface posts its natural `document` scrollHeight to `window.parent` over a
 * nonce-validated channel; the parent (use-iframe-content-height) grows the node
 * grow-only to fit. Debounced (~100ms) + dead-banded (>4px) so a stray re-measure
 * can't spam, and grow-only growth on the parent side cannot oscillate.
 *
 * Shared by both injection sites — src/server/html-surface.ts (html / web-artifact
 * surfaces) and src/json-render/server.ts (the json-render/graph viewer) — so the
 * two stay byte-identical. This module is framework-agnostic and imports nothing
 * from src/server, preserving the json-render package's decoupling.
 */

/** Sanitize a nonce for safe interpolation into an inline script literal. */
export function sanitizeFrameToken(token: string): string {
  return token.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

/** Inline JS (no `<script>` wrapper) that reports content height to the parent. */
export function contentHeightReporterSource(frameToken: string): string {
  const token = JSON.stringify(sanitizeFrameToken(frameToken));
  return (
    `(function(){var T=${token};var last=0,lastViewport=0,timer=null;` +
    `function m(){var d=document.documentElement;return Math.max(d?d.scrollHeight:0,document.body?document.body.scrollHeight:0);}` +
    `function r(force){var h=m(),v=window.innerHeight;if(!force&&Math.abs(h-last)<=4&&v===lastViewport)return;last=h;lastViewport=v;window.parent.postMessage({source:'pmx-canvas-frame',type:'content-height',token:T,height:h,viewport:v},'*');}` +
    `function s(){if(timer)return;timer=setTimeout(function(){timer=null;r();},100);}` +
    `window.addEventListener('message',function(e){var d=e.data;if(e.source===window.parent&&d&&d.source==='pmx-canvas-frame'&&d.type==='measure-content'&&d.token===T)r(true);});` +
    `if(document.readyState!=='loading')s();window.addEventListener('load',s,true);window.addEventListener('resize',s);` +
    `try{new ResizeObserver(s).observe(document.documentElement);}catch(e){}` +
    `new MutationObserver(s).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});` +
    `if(document.fonts)document.fonts.ready.then(s);setTimeout(s,60);})();`
  );
}

/** `<script>`-wrapped reporter for injection into an HTML `<head>` / document. */
export function contentHeightReporterTag(frameToken: string): string {
  return `<script data-pmx-canvas-content-height>${contentHeightReporterSource(frameToken)}</script>`;
}
