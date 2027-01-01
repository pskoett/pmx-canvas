import { embeddedRaster, isLocalSharedCard } from '../../shared/canvas-node-kind.js';
import { cardApp } from '../../shared/card-app.js';
import { activeBoardId, boardIncarnation, browsingMemory } from '../state/boards-store';
import { expandedNodeId, nodes, viewport } from '../state/canvas-store';
import { isReadOnlyBoard } from '../state/workbench-transport';

// Opaque documents cannot be audited from their parent after scripts have run.
// Put policy before any author bytes. A viewer needing network resources can
// reload normally, but its unrestricted document is never eligible to share.
export const isolatedViewers = new WeakSet<HTMLIFrameElement>();

// A host supplies the actual compositor snapshot and owns consent. Never reconstruct
// cards from source: a blank iframe must remain blank in the image.
export async function prepareViewportCapture(area: HTMLElement, board: string, expected: string, nodeId: string) {
  const epoch = boardIncarnation;
  // A revision can reach the store while ViewerFrame is still showing its predecessor.
  const loading = '[data-viewer-stale], [data-private-preview]';
  const synced = () =>
    expected === JSON.stringify([...nodes.value.values()].map((n) => [n.id, n.contentRevision ?? 0]).sort());
  const until = performance.now() + 2000;
  let settled = 0;
  do {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!synced() || area.querySelector(loading)) settled = 0;
    else if (!settled) settled = performance.now();
  } while ((!settled || performance.now() - settled < 200) && performance.now() < until);
  const camera = viewport.value;
  const cards = nodes.value;
  const bounds = area.getBoundingClientRect();
  const current = () =>
    area.isConnected &&
    !document.documentElement.hasAttribute('data-private-frame') &&
    JSON.stringify(area.getBoundingClientRect()) === JSON.stringify(bounds) &&
    document.visibilityState === 'visible' &&
    activeBoardId.value === board &&
    boardIncarnation === epoch &&
    viewport.value === camera &&
    nodes.value === cards &&
    !browsingMemory.value &&
    !expandedNodeId.value &&
    !area.querySelector(loading) &&
    !isReadOnlyBoard() &&
    [...area.querySelectorAll('iframe')].every(
      (frame) => isolatedViewers.has(frame) && frame.getAttribute('sandbox') === 'allow-scripts',
    ) &&
    [...area.querySelectorAll('img')].every(
      (image) => embeddedRaster.test(image.src) && (!image.currentSrc || image.currentSrc === image.src),
    ) &&
    !area.querySelector(
      'picture, [srcset], video, audio, object, embed, svg image, [background], .md-card-content > div :is(style, link, [style])',
    ) &&
    !area.querySelector(
      'input:not([type=checkbox][data-pmx-task]), select, textarea, [contenteditable], .md-import-source, [data-card-app], .node-ax-status',
    );
  if (!current() || document.querySelector('[data-capturing]')) return;
  const list = [...cards.values()];
  if (
    list.some(
      (n) =>
        !isLocalSharedCard(n) ||
        (n.type === 'graph' || n.type === 'json-render'
          ? (n.data.axCapabilities as { enabled?: boolean } | undefined)?.enabled !== false
          : n.data.axCapabilities) ||
        n.data.axStep ||
        n.data.activeTool ||
        n.data.subagent ||
        n.data.source ||
        (n.type === 'html' && cardApp(String(n.data.html ?? n.data.content ?? ''))),
    )
  )
    return;
  if (!settled || !synced()) return;

  // Mask siblings at every level, including floating panels, notifications and
  // unrelated portals. Keep the live viewer frames mounted and at their real zoom.
  const style = document.createElement('style');
  style.textContent = `
    /* Intent and presence layers can use display: contents, which ignores opacity. */
    [data-capturing] .canvas-world > :not([data-world-card], svg[aria-label="Canvas connections"]) {
      display: none !important;
    }
    body > :not(:has([data-capturing])),
    body *:has([data-capturing]) > :not([data-capturing], :has([data-capturing])),
    [data-capturing] > :not(.canvas-world),
    [data-capturing] :is(.node-yield-pill,.node-memory-links,.node-lifecycle-warning,.node-context-mark,.node-near-mark,.node-type-icon,.ctx-pin-btn,.near-hint,.toolbar-tooltip) {
      opacity: 0 !important; transition: none !important;
    }
    [data-capturing] .canvas-node.context-pinned { border-color: var(--c-line) !important; }
    [data-capturing] .canvas-node.context-pinned .node-titlebar { background: var(--c-panel) !important; }
  `;
  if (nodeId)
    style.textContent += `[data-capturing] .canvas-node:not([data-node-id="${CSS.escape(nodeId)}"]), [data-capturing] .canvas-world > svg { opacity:0 !important; transition:none !important; }`;
  area.dataset.capturing = '';
  document.head.append(style);
  let changed = false;
  const observer = new MutationObserver(() => {
    changed = true;
  });
  const restore = () => {
    observer.disconnect();
    style.remove();
    delete area.dataset.capturing;
  };
  const timer = setTimeout(restore, 3000);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (!current() || !style.sheet) {
    restore();
    return;
  }
  observer.observe(area, { attributes: true, childList: true, subtree: true, characterData: true });
  const rect = area.getBoundingClientRect();
  const target = nodeId
    ? area.querySelector(`.canvas-node[data-node-id="${CSS.escape(nodeId)}"]`)?.getBoundingClientRect()
    : rect;
  if (!target || target.width === 0 || target.height === 0 || (nodeId && !cards.has(nodeId))) {
    restore();
    return;
  }
  const x = Math.max(rect.x, target.x);
  const y = Math.max(rect.y, target.y);
  const width = Math.min(rect.right, target.right) - x;
  const height = Math.min(rect.bottom, target.bottom) - y;
  if (width <= 0 || height <= 0) {
    restore();
    return;
  }
  return {
    rect: [x, y, width, height],
    finish() {
      const valid = current() && !changed && style.isConnected;
      clearTimeout(timer);
      restore();
      return valid;
    },
    restore,
    current,
  };
}
