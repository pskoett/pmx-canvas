import type { CanvasNodeState } from '../types';
import { attachmentKind } from '../nodes/attachments';
import { nodeMinSize } from '../../shared/node-sizes.js';
import { findBlocker } from '../../shared/placement.js';

export const AUTO_FIT_TITLEBAR_HEIGHT = 37;
export const AUTO_FIT_MAX_HEIGHT = 600;
// Iframe surfaces (charts/dashboards/rich html) can legitimately need more room
// than a text node, so they grow to a higher ceiling before scrolling.
export const AUTO_FIT_MAX_HEIGHT_IFRAME = 1400;

/** Node types the DOM auto-fit can't measure: iframe-backed surfaces (html/
 *  json-render/graph/mcp-app), where the body's scrollHeight equals the iframe
 *  height (circular), and webpage (its card uses a bounded flex/overflow layout,
 *  so auto-fit was already a no-op). Iframe surfaces are sized by the content-
 *  height bridge (use-iframe-content-height) instead; webpage intentionally
 *  scrolls. Excluding them from the DOM path is behaviour-neutral. */
function isIframeNode(node: CanvasNodeState): boolean {
  return (
    node.type === 'html' ||
    node.type === 'mermaid' ||
    node.type === 'json-render' ||
    node.type === 'graph' ||
    node.type === 'mcp-app' ||
    node.type === 'webpage'
  );
}

/** Authored iframe surfaces whose content has a bounded natural height — they may
 *  grow to fit it. Excludes presentation decks, hosted ext-apps, and URL/webpage
 *  viewers (unbounded/scrolling content that must not drive node height). */
function isContentFitSurface(node: CanvasNodeState): boolean {
  if (node.type === 'html') return node.data.presentation !== true;
  if (node.type === 'mermaid') return true;
  if (node.type === 'json-render' || node.type === 'graph') return true;
  if (node.type === 'mcp-app') return node.data.viewerType === 'web-artifact';
  return false;
}

/** A model or media preview fills the height it is given; measuring it would only repeat that height. */
function isAttachmentPreview(node: CanvasNodeState): boolean {
  const kind = attachmentKind(node);
  return kind !== null && kind !== 'document';
}

/** Shared exemptions: never auto-size a node the user/agent has fixed or a node
 *  whose height is controlled elsewhere. */
function isAutoSizeExempt(node: CanvasNodeState): boolean {
  return (
    node.collapsed === true ||
    node.data.strictSize === true ||
    node.data.userResized === true ||
    node.type === 'group' ||
    isAttachmentPreview(node)
  );
}

/** DOM-content nodes (markdown/status/file/…) whose body scrollHeight is directly
 *  measurable — the one-shot ResizeObserver auto-fit in CanvasNode handles these.
 *  A trace fills its authored height and has no titlebar; measuring that body
 *  then adding titlebar space grows it on every mount. */
export function shouldAutoFitNode(node: CanvasNodeState): boolean {
  return !isAutoSizeExempt(node) && !isIframeNode(node) && node.type !== 'trace';
}

export function computeAutoFitHeight(node: CanvasNodeState, contentHeight: number): number | null {
  if (!shouldAutoFitNode(node) || contentHeight <= 0) return null;
  const fitted = Math.min(contentHeight + AUTO_FIT_TITLEBAR_HEIGHT, AUTO_FIT_MAX_HEIGHT);
  // Honor the shared readability floor (0.4.6 report Finding AA): the server
  // clamps an undersized create up to the floor, then this auto-fit measured
  // the short content and persisted a SMALLER height — undoing the clamp on
  // the most common path (a connected workbench). Auto-fit may grow a node and
  // may shrink it toward its content, but never below the type's floor.
  // strictSize nodes never reach here (isAutoSizeExempt).
  const min = nodeMinSize(node.type);
  return min ? Math.max(fitted, min.height) : fitted;
}

/** Iframe surfaces that should GROW to fit their reported content height. */
export function shouldContentFitIframeNode(node: CanvasNodeState): boolean {
  return isContentFitSurface(node) && !isAutoSizeExempt(node);
}

/**
 * Grow-only target height from a surface-reported content height. Returns null
 * when the node is exempt, the report is non-positive, or the node already fits
 * (so it never shrinks). Callers measure the actual chrome in world pixels,
 * including zoom-compensated headers and any captions. A fixed padding allowance
 * makes a full-height viewer grow again on every content-height report.
 */
export function computeContentGrowHeight(
  node: CanvasNodeState,
  contentHeight: number,
  chromeHeight: number,
): number | null {
  if (!shouldContentFitIframeNode(node) || !Number.isFinite(contentHeight) || contentHeight <= 0) return null;
  const want = Math.min(Math.ceil(contentHeight + chromeHeight), AUTO_FIT_MAX_HEIGHT_IFRAME);
  return want > node.size.height + 8 ? want : null;
}

/** Keep an automatically growing card clear without moving its neighbors or
 * changing its column. Groups and screen-pinned cards retain authored placement. */
export function contentFitPosition(
  node: CanvasNodeState,
  height: number,
  allNodes: CanvasNodeState[],
): CanvasNodeState['position'] {
  if (height <= node.size.height || node.pinned || node.data.parentGroup) return node.position;
  const obstacles = allNodes.filter((other) => other.id !== node.id && !other.pinned && other.type !== 'group');
  const position = { ...node.position };
  let blocker = findBlocker(position, node.size.width, height, obstacles, 24);
  while (blocker) {
    position.y = blocker.position.y + blocker.size.height + 24;
    blocker = findBlocker(position, node.size.width, height, obstacles, 24);
  }
  return position;
}
