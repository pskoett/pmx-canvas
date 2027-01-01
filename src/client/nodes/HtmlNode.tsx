import { computed } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { isolatedViewers } from '../canvas/viewport-capture';
import { isMacBoard } from '../state/human-store';
import { HTML_SURFACE_PUSH_SOURCE } from '../../shared/ax-surface-protocol.js';
import { axSurfaceState, canvasTheme, edges, nodes } from '../state/canvas-store';
import type { CanvasNodeState } from '../types';
import { nodeSurfaceUrl, surfaceContentHash } from './surface-url';
import { RefreshingViewerFrame, waitForViewerPaint } from './ViewerFrame';
import { useAxSurfaceBridge } from './use-ax-surface-bridge';
import { useIframeContentHeight } from './use-iframe-content-height';
import { useSurfaceFrame } from './use-surface-frame';
import { usePrimitiveJson } from './primitive-copy';
import { cardApp, type CardApp } from '../../shared/card-app.js';
import { activeBoardId } from '../state/boards-store';
import { isHostedWorkbench } from '../state/workbench-transport';
import { AppControls, LinkedDigest } from './CardApp';

export function shouldShowPresentationControls(node: CanvasNodeState): boolean {
  return node.type === 'html' && node.data.presentation === true;
}

export function htmlAxCapabilitySignature(value: unknown): string {
  const capabilities = value as { enabled?: unknown; allowed?: unknown } | undefined;
  if (capabilities?.enabled !== true) return 'disabled';
  if (!Array.isArray(capabilities.allowed)) return 'enabled:default';
  const allowed = [...new Set(capabilities.allowed.filter((item): item is string => typeof item === 'string'))].sort();
  return allowed.length > 0 ? `enabled:${allowed.join(',')}` : 'disabled';
}

export function HtmlNode(props: Parameters<typeof HtmlFrame>[0]) {
  const { node } = props;
  const spec = cardApp(String(node.data.html ?? node.data.content ?? ''));
  if (spec === null) return <p style={{ padding: 20 }}>Invalid interactive card. Check the PMX JSON definition.</p>;
  if (!spec)
    return (
      <>
        <HtmlFrame {...props} />
        {!props.presentation && <LinkedPoll from={node.id} />}
      </>
    );
  if (spec.scope === 'digest') return <LinkedDigest card={node.id} prompt={spec.prompt} />;
  return <NativeApp node={node} spec={spec} />;
}

// Index once per link change. Never choose between competing ballots by insertion order.
const pollTargets = computed(() => {
  const targets = new Map<string, string | null>();
  for (const edge of edges.value.values()) {
    if (edge.toBoardId || edge.label !== 'embed-poll') continue;
    targets.set(edge.from, targets.has(edge.from) ? null : edge.to);
  }
  return targets;
});

// Resolve only visible, same-board targets. The frame never handles poll data or commands.
export function LinkedPoll({ from }: { from: string }) {
  const target = pollTargets.value.get(from);
  if (!target) return null;
  const node = nodes.value.get(target);
  if (node?.type !== 'html') return null;
  const spec = cardApp(String(node.data.html ?? node.data.content ?? ''));
  if (spec?.scope !== 'poll' && spec?.scope !== 'sealed') return null;
  return (
    <div class="linked-poll">
      <NativeApp node={node} spec={spec} />
    </div>
  );
}

function NativeApp({ node, spec }: { node: CanvasNodeState; spec: CardApp }) {
  if (isHostedWorkbench() && !document.documentElement.hasAttribute('data-single-board'))
    return (
      <p style={{ padding: 20 }}>Interactive answers are unavailable in this MCP App. Open the board in Canvas.</p>
    );
  const board = activeBoardId.value;
  return board ? (
    <AppControls
      key={`${board}:${node.id}:${node.contentRevision}`}
      board={board}
      card={node.id}
      revision={node.contentRevision ?? 0}
      spec={spec}
    />
  ) : null;
}

function HtmlFrame({
  node,
  expanded = false,
  presentation = false,
  presentationExitToken,
  autoFocus = false,
}: {
  node: CanvasNodeState;
  expanded?: boolean;
  presentation?: boolean;
  presentationExitToken?: string;
  autoFocus?: boolean;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const theme = canvasTheme.value;
  const axCapabilitySignature = htmlAxCapabilitySignature(node.data.axCapabilities);
  // Rotate the nonce when capabilities change: both the URL and injected srcdoc
  // change, rebootstrapping the bridge and rejecting emits from the old document.
  const axToken = useMemo(() => `ax-${crypto.randomUUID()}`, [axCapabilitySignature]);
  // Per-mount nonce for the content-height reporter (node grows to fit content).
  const frameToken = useMemo(() => `frame-${crypto.randomUUID()}`, []);
  const html =
    typeof node.data.html === 'string'
      ? node.data.html
      : typeof node.data.content === 'string'
        ? node.data.content
        : '';
  const v = useMemo(() => surfaceContentHash(html), [html]);
  // A replacement must not answer a copy request with the old document's data.
  const themeToken = useMemo(() => `theme-${crypto.randomUUID()}`, [html]);
  usePrimitiveJson(node, themeToken, iframeRef, expanded);

  // The in-canvas iframe and the "Open as site" tab load the SAME server-rendered
  // surface URL (/api/canvas/surface/:id) — one render path, no content fork.
  // `theme` is intentionally excluded from the deps: live theme changes are pushed
  // via postMessage below (no reload), while `v` reloads the frame when the HTML
  // itself changes.
  const surfaceSrc = useMemo(
    () =>
      html
        ? nodeSurfaceUrl(node.id, {
            theme,
            themeToken,
            present: presentation,
            presentToken: presentationExitToken,
            v,
            axToken,
            frameToken,
          })
        : '',
    [html, presentation, presentationExitToken, themeToken, v, node.id, axToken, frameToken],
  );

  // src vs fetch()+srcdoc, decided by the boot-wide embed probe (Amp portals).
  const inline = isMacBoard && !expanded && !presentation;
  const surfaceFrame = useSurfaceFrame(surfaceSrc, inline);
  const [unrestricted, setUnrestricted] = useState<string>();
  const isolated = inline && surfaceFrame.srcdoc && surfaceFrame.srcdoc !== unrestricted;
  const isolatedViewerPrefix = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'">`;

  // Grow the node to fit the surface's reported content height (grow-only, gated).
  // Never in the expanded overlay — there the surface fills the large overlay frame.
  const measureContent = useIframeContentHeight(node, iframeRef, expanded ? '' : frameToken);

  // Phase 3 HTML bridge — the shared sandboxed-surface trust boundary (M2).
  useAxSurfaceBridge({ enabled: true, token: axToken, nodeId: node.id, sourceSurface: 'html-node', iframeRef });

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: HTML_SURFACE_PUSH_SOURCE,
        type: 'theme-update',
        token: themeToken,
        theme,
      },
      '*',
    );
    if (autoFocus) iframeRef.current?.focus();
  }, [theme, themeToken]);

  // Read-side AX bridge: push live AX state into the surface so an AX-enabled
  // board reflects the work queue / focus. Validated by the surface against axToken.
  // Gate matches the server's bridge-injection gate (enabled && allowed not empty)
  // so we never push state to a surface the server left without the bridge.
  const axCaps = node.data.axCapabilities as { enabled?: boolean; allowed?: unknown } | undefined;
  const axEnabled = axCaps?.enabled === true && (!Array.isArray(axCaps.allowed) || axCaps.allowed.length > 0);
  const axStateValue = axSurfaceState.value;
  useEffect(() => {
    if (!axEnabled || axStateValue == null) return;
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: HTML_SURFACE_PUSH_SOURCE,
        type: 'ax-update',
        token: axToken,
        state: axStateValue,
      },
      '*',
    );
  }, [axEnabled, axStateValue, axToken]);

  useEffect(() => {
    if (!autoFocus) return;
    const id = window.setTimeout(() => iframeRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [autoFocus, surfaceSrc]);

  const handleFrameLoad = () => {
    measureContent();
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: HTML_SURFACE_PUSH_SOURCE,
        type: 'theme-update',
        token: themeToken,
        theme,
      },
      '*',
    );
    if (axEnabled && axSurfaceState.value != null) {
      iframeRef.current?.contentWindow?.postMessage(
        {
          source: HTML_SURFACE_PUSH_SOURCE,
          type: 'ax-update',
          token: axToken,
          state: axSurfaceState.value,
        },
        '*',
      );
    }
    if (autoFocus) iframeRef.current?.focus();
  };

  if (!html) {
    return <div style={{ color: 'var(--c-dim)', fontStyle: 'italic', padding: '12px' }}>No HTML content set</div>;
  }

  // SECURITY: sandbox is intentionally `allow-scripts` ONLY. Do NOT add
  // `allow-same-origin` (would grant the iframe access to parent localStorage
  // and credentialed requests to the canvas origin), `allow-top-navigation`
  // (would let scripts redirect the parent window), or `allow-forms` (would
  // let the iframe POST back to the host). The surface route reinforces this
  // with a matching `Content-Security-Policy: sandbox allow-scripts` response
  // header, so the document stays on an opaque origin even when opened as a
  // standalone tab. The whole html-node tier assumes arbitrary author code runs
  // inside this exact sandbox.
  return (
    <RefreshingViewerFrame
      source={isolated ? { ...surfaceFrame, srcdoc: isolatedViewerPrefix + surfaceFrame.srcdoc } : surfaceFrame}
      onMount={
        isolated
          ? (frame) => {
              isolatedViewers.add(frame);
              const allowBrowsing = (event: MessageEvent) => {
                if (event.source === frame.contentWindow && event.data === 'pmx-viewer-resource') {
                  isolatedViewers.delete(frame);
                  setUnrestricted(surfaceFrame.srcdoc);
                }
              };
              window.addEventListener('message', allowBrowsing);
              return () => window.removeEventListener('message', allowBrowsing);
            }
          : undefined
      }
      iframeRef={iframeRef}
      className={
        presentation
          ? 'html-node-frame html-node-frame-presentation'
          : expanded
            ? 'html-node-frame html-node-frame-expanded'
            : 'html-node-frame'
      }
      title={typeof node.data.title === 'string' ? node.data.title : 'HTML card'}
      sandbox="allow-scripts"
      allow=""
      tabIndex={autoFocus ? 0 : undefined}
      onLoad={handleFrameLoad}
      onDocumentLoad={(frame, signal) => waitForViewerPaint(frame, themeToken, signal)}
    />
  );
}
