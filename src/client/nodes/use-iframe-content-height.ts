import { effect } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { nodes, updateNode } from '../state/canvas-store';
import { grabbingNodeId, otherHumans } from '../state/human-store';
import { pushCanvasUpdate } from '../state/intent-bridge';
import { isReadOnlyBoard } from '../state/workbench-transport';
import { computeContentGrowHeight, contentFitPosition } from '../canvas/auto-fit';
import type { CanvasNodeState } from '../types';

const TRIAL_DEADLINE_MS = 5000;

/**
 * Grow an iframe-surface node to fit the content height its surface reports over
 * the nonce-validated `content-height` postMessage bridge. Grow-only and gated
 * (see computeContentGrowHeight / shouldContentFitIframeNode), so it never clips,
 * never shrinks, never fights a manual resize / strictSize / docked node, and —
 * because growth is monotonic with a dead-band — cannot oscillate. This is the
 * fix for iframe nodes whose body scrollHeight the parent can't measure.
 *
 * Debounce before changing geometry, retaining the latest measurement during a
 * human grab. Read current geometry at application time; persist only this node.
 * Try each growth on the frame alone first: a page sized to its viewport (100vh,
 * a full-window canvas) grows with the frame and would never fit, so its card
 * keeps the authored height.
 * Relocations are undoable, height-only adjustments do not fill the undo stack.
 */
export function useIframeContentHeight(
  node: CanvasNodeState,
  iframeRef: { current: HTMLIFrameElement | null },
  frameToken: string,
): () => void {
  useEffect(() => {
    if (!frameToken || isReadOnlyBoard()) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: { frame: HTMLIFrameElement; height: number; viewport: number } | null = null;
    let lastMeasurement: { frame: HTMLIFrameElement; height: number; width: number; chrome: number } | null = null;
    let trial: {
      frame: HTMLIFrameElement;
      height: number;
      viewport: number;
      chrome: number;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    const endTrial = () => {
      if (trial) {
        clearTimeout(trial.timer);
        trial.frame.style.height = '100%';
      }
      trial = null;
    };
    const held = () =>
      grabbingNodeId.value === node.id || otherHumans.value.some((human) => human.grabbingNodeId === node.id);
    function apply() {
      timer = null;
      if (held() || pending === null) return;
      const { frame, height: reported, viewport } = pending;
      pending = null;
      const tried = trial?.frame === frame ? trial : null;
      const frameHeight = frame.clientHeight;
      endTrial();
      if (frame !== iframeRef.current) return;
      if (tried && reported - tried.height >= viewport - tried.viewport - 4) return;
      const current = nodes.value.get(node.id);
      const card = frame.closest<HTMLElement>('.canvas-node');
      if (!current || !card) return;
      const chrome = tried?.chrome ?? card.offsetHeight - frameHeight;
      // Undo changes the viewport, which makes the reporter resend unchanged
      // content. A replacement document owns a fresh fit even at the same size.
      if (
        !tried &&
        lastMeasurement?.frame === frame &&
        lastMeasurement.height === reported &&
        lastMeasurement.width === current.size.width &&
        lastMeasurement.chrome === chrome
      )
        return;
      lastMeasurement = { frame, height: reported, width: current.size.width, chrome };
      const target = computeContentGrowHeight(current, reported, chrome);
      if (target === null) return;
      if (!tried) {
        // The reporter answers a viewport change, which resumes this fit. A page
        // that navigated away or hung never does, and must not stay clipped.
        trial = { frame, height: reported, viewport, chrome, timer: setTimeout(endTrial, TRIAL_DEADLINE_MS) };
        frame.style.height = `${target - chrome}px`;
        return;
      }
      const position = contentFitPosition(current, target, Array.from(nodes.value.values()));
      const moved = position.x !== current.position.x || position.y !== current.position.y;
      const patch = {
        size: { width: current.size.width, height: target },
        ...(moved ? { position } : {}),
      };
      updateNode(current.id, patch);
      void pushCanvasUpdate([{ id: current.id, ...patch }], { recordHistory: moved });
    }
    function schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = pending !== null && !held() ? setTimeout(apply, 300) : null;
    }
    const dispose = effect(() => {
      held();
      schedule();
    });
    function onMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const d = event.data as {
        source?: string;
        type?: string;
        token?: string;
        height?: unknown;
        viewport?: unknown;
      } | null;
      if (!d || d.source !== 'pmx-canvas-frame' || d.type !== 'content-height' || d.token !== frameToken) return;
      if (typeof d.height !== 'number' || !Number.isFinite(d.height) || d.height <= 0) return;
      // A hidden frame has no viewport. During a trial, a report from the old
      // viewport is not the answer.
      if (typeof d.viewport !== 'number' || d.viewport <= 0) return;
      if (trial?.frame === frame && d.viewport === trial.viewport) return;
      pending = { frame, height: d.height, viewport: d.viewport };
      schedule();
    }
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      dispose();
      endTrial();
      if (timer !== null) clearTimeout(timer);
    };
  }, [node.id, frameToken]);
  // Pending documents can report before promotion, when they are deliberately
  // not the active ref. Ask the promoted document for a fresh measurement.
  return () => {
    if (!frameToken) return;
    iframeRef.current?.contentWindow?.postMessage(
      { source: 'pmx-canvas-frame', type: 'measure-content', token: frameToken },
      '*',
    );
  };
}
