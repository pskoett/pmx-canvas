// Must run before any module that mints per-mount nonces at import/render time.
import './uuid-polyfill';
import { render } from 'preact';
import { canvasFaviconSvg, normalizeCanvasThemeName } from '../shared/themes.js';
import { App } from './App';
import { canvasTheme } from './state/canvas-store';
import { resolveIframeMode } from './state/iframe-mode';

// Start the embed probe before first paint so iframe-backed nodes know whether
// src-URL iframes work in this context (Amp orb portals block them).
void resolveIframeMode();

const root = document.getElementById('app');
if (root) {
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    canvasTheme.value = normalizeCanvasThemeName(document.documentElement.dataset.theme);
    canvasTheme.subscribe((theme) => {
      icon.href = `data:image/svg+xml,${encodeURIComponent(canvasFaviconSvg(normalizeCanvasThemeName(theme)))}`;
    });
  }
  render(<App />, root);
}
