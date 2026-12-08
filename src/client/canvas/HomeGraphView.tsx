import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { memoryKey, type MemoryGraphEdge, type MemoryGraphNode } from '../../shared/memory-graph.js';
import { relationDefinition, relationText } from '../../shared/relations.js';
import { boardList, browsingMemory, openMemoryTarget } from '../state/boards-store';
import { isSelectionEscape } from '../utils/keyboard';
import { BoardPinButton } from './BoardPinButton';
import { GraphConstellation } from './GraphConstellation';
import { MemoryInspector } from './MemoryInspector';
import { GRAPH_NODE, graphRoutes } from './graph-geometry';
import {
  graphEvidence,
  graphPositions,
  graphSceneKey,
  relationshipGroups,
  relaxGraphPositions,
  type GraphScene,
} from './graph-model';
import type { Point } from './memory-layout';
import { useMemoryGraph } from './use-memory-graph';

const linkNames = { portal: 'Portals', wiki: 'Wiki links', card: 'Card relations', previous: 'Previous boards' };
type LinkKind = keyof typeof linkNames;
type Camera = Point & { scale: number };
interface Frame {
  scene: GraphScene;
  camera: Camera | null;
  query: string;
  context: boolean;
  folders: Set<string>;
  hiddenLinks: Set<LinkKind>;
  inspection: string | null;
  network?: boolean;
  trace?: string;
  limit: number;
}
interface GraphLink {
  id: string;
  from: string;
  to: string;
  edges: MemoryGraphEdge[];
  bundle: boolean;
}
const newFrame = (scene: GraphScene): Frame => ({
  scene,
  camera: null,
  query: '',
  context: false,
  folders: new Set(),
  hiddenLinks: new Set(),
  inspection: null,
  limit: 80,
});

/** One explorer. Ownership defines scope; authored relationships define geometry. */
export function HomeGraphView() {
  const boards = boardList.value;
  const { graph, loading, error, retry } = useMemoryGraph('full');
  const [frames, setFrames] = useState<Frame[]>([newFrame({ kind: 'overview' })]);
  const frame = frames.at(-1)!;
  const scene = frame.scene;
  const sceneKey = graphSceneKey(scene);
  const [sidebar, setSidebar] = useState(false);
  const [reveal, setReveal] = useState(0);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const layouts = useRef(new Map<string, Map<string, Point>>());
  const constellationView = useRef({ camera: { x: 0, y: 0, scale: 1 }, offsets: new Map<string, Point>() });
  const viewport = useRef<HTMLDivElement>(null);
  const traveler = useRef<SVGSVGElement>(null);
  const departure = useRef<{ key: string; kind: 'board' | 'card'; rect: DOMRect }>();
  const transitions = useRef<Animation[]>([]);
  const stopTransition = () => {
    for (const animation of transitions.current) animation.cancel();
    transitions.current = [];
  };
  const anchor = (key: string) =>
    Array.from(viewport.current?.closest('main')?.querySelectorAll('[data-graph-anchor]') ?? []).find(
      (element) => element.getAttribute('data-graph-anchor') === key,
    );
  const depart = (item: GraphScene) => {
    stopTransition();
    departure.current = undefined;
    if (item.kind === 'overview' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const key = memoryKey(item),
      rect = anchor(key)?.getBoundingClientRect();
    if (rect?.width) departure.current = { key, kind: item.kind, rect };
  };
  useEffect(() => stopTransition, []);
  const gesture = useRef<{
    id: number;
    start: Point;
    origin: Point;
    key?: string;
    layout?: Map<string, Point>;
    moved: boolean;
  } | null>(null);
  const motion = useRef<number | null>(null);
  const motionTarget = useRef<Point | null>(null);
  const stopMotion = () => {
    if (motion.current !== null) cancelAnimationFrame(motion.current);
    motion.current = null;
    motionTarget.current = null;
  };
  const suppressClick = useRef(false);
  const update = (patch: Partial<Frame>) => setFrames((old) => [...old.slice(0, -1), { ...old.at(-1)!, ...patch }]);
  const back = () => {
    depart(scene);
    setFrames((old) => (old.length > 1 ? old.slice(0, -1) : old));
    setSidebar(false);
    setHover(null);
    setNotice('');
  };
  const go = (next: GraphScene) => {
    if (graphSceneKey(next) === sceneKey) {
      setReveal((value) => value + 1);
      return;
    }
    depart(next);
    setFrames((old) => [...old, newFrame(next)]);
    setSidebar(false);
    setHover(null);
    setNotice('');
  };
  const breadcrumb = (next: GraphScene) => {
    const index = frames.map((entry) => graphSceneKey(entry.scene)).lastIndexOf(graphSceneKey(next));
    if (index >= 0) {
      const child = frames[index + 1];
      if (child) depart(child.scene);
      setFrames((old) => old.slice(0, index + 1));
    } else go(next);
    setSidebar(false);
  };
  useLayoutEffect(() => {
    browsingMemory.value = true;
  }, []);
  useLayoutEffect(() => {
    const stage = viewport.current!;
    const measure = () => setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!isSelectionEscape(event)) return;
      if (frame.inspection || frame.trace || frames.length > 1) {
        event.preventDefault();
        if (frame.inspection) update({ inspection: null });
        else if (frame.trace) update({ trace: undefined });
        else back();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [frame.inspection, frame.trace, frames.length]);
  const nodes = useMemo(
    () =>
      (graph?.nodes ?? []).map((node) => {
        const board = boards.find((entry) => entry.id === node.boardId);
        return board
          ? {
              ...node,
              folder: board.folder,
              ...(node.kind === 'board'
                ? { title: board.name, nodeCount: board.nodeCount, inContext: !!board.pin }
                : {}),
            }
          : node;
      }),
    [graph, boards],
  );
  const byKey = useMemo(() => new Map(nodes.map((node) => [node.key, node])), [nodes]);
  const facts = useMemo(() => graphEvidence(graph?.edges ?? []), [graph]);
  const focusKey = scene.kind === 'overview' ? null : memoryKey(scene);
  const focus = focusKey ? byKey.get(focusKey) : undefined;
  const boardName = (id: string) => boards.find((board) => board.id === id)?.name ?? id;
  const own = (node: MemoryGraphNode) => scene.kind !== 'overview' && node.boardId === scene.boardId;
  const evidence =
    scene.kind === 'overview'
      ? facts.evidence
      : facts.evidence.filter((edge) =>
          scene.kind === 'board'
            ? edge.source.boardId === scene.boardId || edge.target.boardId === scene.boardId
            : edge.from === focusKey || edge.to === focusKey,
        );
  const scope = useMemo(() => {
    if (scene.kind === 'overview')
      return {
        nodes: nodes.filter((node) => node.kind === 'board'),
        links: [...facts.pairs].map(
          ([id, entry]): GraphLink => ({
            id,
            from: memoryKey({ boardId: entry.boardId }),
            to: memoryKey({ boardId: entry.peerId }),
            edges: entry.edges,
            bundle: true,
          }),
        ),
      };
    const keys = new Set<string>();
    if (scene.kind === 'board') {
      for (const node of nodes) if (own(node) && node.kind === 'card') keys.add(node.key);
    } else if (focusKey && byKey.has(focusKey)) keys.add(focusKey);
    const grouped = new Map<string, GraphLink>();
    for (const edge of evidence) {
      if (edge.missing || !byKey.has(edge.from) || !byKey.has(edge.to)) continue;
      const from =
        scene.kind === 'board' && edge.source.boardId !== scene.boardId
          ? memoryKey({ boardId: edge.source.boardId })
          : edge.from;
      const to =
        scene.kind === 'board' && edge.target.boardId !== scene.boardId
          ? memoryKey({ boardId: edge.target.boardId })
          : edge.to;
      keys.add(from);
      keys.add(to);
      const id = scene.kind === 'card' ? edge.id : JSON.stringify([from, to].sort());
      const old = grouped.get(id);
      if (old) {
        old.edges.push(edge);
        old.bundle = true;
      } else grouped.set(id, { id, from, to, edges: [edge], bundle: from !== edge.from || to !== edge.to });
    }
    return { nodes: nodes.filter((node) => keys.has(node.key)), links: [...grouped.values()] };
  }, [nodes, graph, sceneKey]);
  const degree = new Map<string, number>();
  for (const link of scope.links)
    for (const key of [link.from, link.to]) degree.set(key, (degree.get(key) ?? 0) + link.edges.length);
  const connected = scope.nodes.filter((node) => degree.has(node.key) || node.key === focusKey);
  const unlinked = scope.nodes.filter((node) => !degree.has(node.key) && node.key !== focusKey);
  const overview = scene.kind === 'overview';
  const qualifiers = useMemo(() => {
    const titles = new Map<string, MemoryGraphNode[]>();
    for (const board of scope.nodes.filter((node) => node.kind === 'board')) {
      const group = titles.get(board.title) ?? [];
      group.push(board);
      titles.set(board.title, group);
    }
    const names = new Map<string, string>();
    for (const group of titles.values())
      if (group.length > 1)
        for (const board of group) {
          const parts = (board.folder || 'Unfiled').split('/');
          let suffix = parts.pop()!;
          while (
            parts.length &&
            group.some((other) => other !== board && `/${other.folder || 'Unfiled'}`.endsWith(`/${suffix}`))
          )
            suffix = `${parts.pop()}/${suffix}`;
          names.set(board.key, suffix);
        }
    return names;
  }, [scope]);
  const allowed = (node: MemoryGraphNode) =>
    (!frame.context || node.inContext) && !frame.folders.has(node.folder?.split('/')[0] ?? '');
  const matches = (node: MemoryGraphNode) =>
    node.key === focusKey ||
    (allowed(node) &&
      `${node.title} ${node.summary} ${boardName(node.boardId)} ${node.folder ?? ''}`
        .toLocaleLowerCase()
        .includes(frame.query.trim().toLocaleLowerCase()));
  const ranked = connected
    .filter(overview ? allowed : matches)
    .sort(
      (a, b) =>
        Number(b.key === focusKey) - Number(a.key === focusKey) ||
        (degree.get(b.key) ?? 0) - (degree.get(a.key) ?? 0) ||
        a.key.localeCompare(b.key),
    );
  const visible = ranked.slice(0, frame.limit);
  const keys = new Set(visible.map((node) => node.key));
  const tray = unlinked.filter(matches);
  const links = scope.links
    .map((link) => ({ ...link, edges: link.edges.filter((edge) => !frame.hiddenLinks.has(edge.kind as LinkKind)) }))
    .filter((link) => link.edges.length && keys.has(link.from) && keys.has(link.to));
  const canGroup = overview && connected.length >= 12;
  const grouped = canGroup && !frame.network;
  const groups = useMemo(() => {
    if (!grouped) return [];
    const endpoints = new Set(links.flatMap((l) => [l.from, l.to]));
    return relationshipGroups(
      visible.filter((n) => endpoints.has(n.key)),
      links,
    );
  }, [grouped, scope, frame.limit, frame.context, frame.folders, frame.hiddenLinks]);
  const traced = overview && frame.trace && keys.has(frame.trace) ? byKey.get(frame.trace) : undefined;
  const active = traced?.key ?? hover;
  const neighbors = new Set(
    links.filter((link) => link.from === active || link.to === active).flatMap((link) => [link.from, link.to]),
  );
  const results = traced
    ? visible
        .filter((node) => node !== traced && neighbors.has(node.key))
        .sort((a, b) => a.title.localeCompare(b.title))
    : frame.query
      ? [...connected, ...unlinked].filter(matches).slice(0, 30)
      : [];
  useEffect(
    () => () => {
      stopMotion();
      suppressClick.current ||= !!gesture.current?.moved;
      gesture.current = null;
    },
    [scope, frame.limit, frame.query, frame.context, frame.folders, frame.hiddenLinks],
  );
  const animate = (held: string) => {
    if (motion.current !== null) return;
    let remaining = 180;
    const step = () => {
      const dragging = gesture.current?.key === held;
      const retained = layouts.current.get(sceneKey)!;
      if (motionTarget.current) retained.set(held, motionTarget.current);
      motionTarget.current = null;
      const moving = new Map(visible.map((node) => [node.key, retained.get(node.key)!]));
      const movement = relaxGraphPositions(
        moving,
        links.map((link) => ({ ...link, weight: link.edges.length })),
        held,
        dragging ? 1 : remaining / 180,
      );
      for (const [key, point] of moving) retained.set(key, point);
      setLayoutRevision((value) => value + 1);
      if (dragging || (--remaining > 0 && movement > 0.02)) motion.current = requestAnimationFrame(step);
      else motion.current = null;
    };
    motion.current = requestAnimationFrame(step);
  };
  const positions = useMemo(() => {
    let retained = layouts.current.get(sceneKey);
    if (!retained) {
      retained = new Map();
      layouts.current.set(sceneKey, retained);
    }
    if (scene.kind !== 'card')
      return graphPositions(
        connected,
        scope.links.map((link) => ({ ...link, weight: link.edges.length })),
        retained,
      );
    if (!retained.has(focusKey!)) retained.set(focusKey!, { x: 0, y: 0 });
    const directed = evidence.filter(
      (edge) =>
        edge.kind !== 'card' ||
        relationDefinition(
          { kind: edge.relationKind, type: edge.type },
          boards.find((board) => board.id === edge.source.boardId)?.relationVocabulary,
        ).directed,
    );
    const incoming = new Set(directed.filter((edge) => edge.to === focusKey).map((edge) => edge.from));
    const outgoing = new Set(directed.filter((edge) => edge.from === focusKey).map((edge) => edge.to));
    const peers = connected.filter((node) => node.key !== focusKey).sort((a, b) => a.key.localeCompare(b.key));
    const xStep = GRAPH_NODE.width + GRAPH_NODE.gap,
      yStep = GRAPH_NODE.height + GRAPH_NODE.gap;
    for (const bankId of ['incoming', 'outgoing', 'mutual'] as const) {
      const bank = peers.filter(
        (node) =>
          (incoming.has(node.key) && !outgoing.has(node.key)
            ? 'incoming'
            : outgoing.has(node.key) && !incoming.has(node.key)
              ? 'outgoing'
              : 'mutual') === bankId,
      );
      const existing = bank.filter((node) => retained.has(node.key)).map((node) => retained.get(node.key)!);
      const mutualY = retained.get(focusKey!)!.y + yStep;
      let added = 0;
      for (const [index, node] of bank.entries())
        if (!retained.has(node.key)) {
          const offset = existing.length
            ? Math.max(...existing.map((point) => (bankId === 'mutual' ? point.x : point.y))) +
              (added + 1) * (bankId === 'mutual' ? xStep : yStep)
            : (index - (bank.length - 1) / 2) * (bankId === 'mutual' ? xStep : yStep);
          const point =
            bankId === 'mutual' ? { x: offset, y: mutualY } : { x: bankId === 'incoming' ? -360 : 360, y: offset };
          while ([...retained.values()].some((p) => Math.abs(p.x - point.x) < xStep && Math.abs(p.y - point.y) < yStep))
            point.y += yStep;
          retained.set(node.key, point);
          added++;
        }
    }
    return new Map(retained);
  }, [scope, sceneKey, layoutRevision]);
  const labelFor = (link: GraphLink) =>
    link.bundle
      ? `${link.edges.length} links`
      : link.edges[0].kind === 'card'
        ? relationDefinition(
            { kind: link.edges[0].relationKind, type: link.edges[0].type },
            boards.find((board) => board.id === link.edges[0].source.boardId)?.relationVocabulary,
          ).kind
        : link.edges[0].kind;
  const routes = useMemo(
    () =>
      graphRoutes(
        new Map(visible.map((node) => [node.key, positions.get(node.key)!])),
        links
          .map((link) => ({ ...link, label: link.edges.length > 1 || scene.kind === 'card' ? labelFor(link) : '' }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      ),
    [positions, scope, frame.limit, frame.query, frame.context, frame.folders, frame.hiddenLinks],
  );
  const camera = frame.camera ?? { x: 0, y: 0, scale: 1 };
  const outside = visible.filter((node) => {
    const p = positions.get(node.key)!;
    return (
      (p.x - GRAPH_NODE.width / 2) * camera.scale + camera.x < 8 ||
      (p.x + GRAPH_NODE.width / 2) * camera.scale + camera.x > stageSize.width - 8 ||
      (p.y - GRAPH_NODE.height / 2) * camera.scale + camera.y < (scene.kind === 'card' ? 40 : 8) ||
      (p.y + GRAPH_NODE.height / 2) * camera.scale + camera.y > stageSize.height - 64
    );
  }).length;
  const fit = (initial = false) => {
    const stage = viewport.current;
    if (!stage || !visible.length) return;
    const topMargin = scene.kind === 'card' ? 40 : 16;
    // Fit inside the usable area, not exactly on its bottom counting boundary.
    const availableHeight = stage.clientHeight - topMargin - 64 - 8;
    const points = visible.flatMap((node) => {
      const p = positions.get(node.key)!;
      return [
        { x: p.x - GRAPH_NODE.width / 2, y: p.y - GRAPH_NODE.height / 2 },
        { x: p.x + GRAPH_NODE.width / 2, y: p.y + GRAPH_NODE.height / 2 },
      ];
    });
    for (const route of routes.values()) {
      points.push(...route.points);
      if (route.label)
        points.push({ x: route.label.left, y: route.label.top }, { x: route.label.right, y: route.label.bottom });
    }
    const left = Math.min(...points.map((p) => p.x)),
      top = Math.min(...points.map((p) => p.y));
    const width = Math.max(...points.map((p) => p.x)) - left,
      height = Math.max(...points.map((p) => p.y)) - top;
    const extent = Math.min((stage.clientWidth - 64) / width, availableHeight / height);
    const denseEntry = initial && overview && visible.length >= 12;
    const scale = Math.min(1, Math.max(denseEntry ? 0.72 : initial ? 1 : 0.005, extent));
    const anchor =
      initial && scene.kind === 'card'
        ? positions.get(focusKey!)
        : denseEntry && extent < scale
          ? positions.get(visible[0].key)
          : null;
    update({
      camera: anchor
        ? {
            x: stage.clientWidth / 2 - anchor.x * scale,
            y: topMargin + availableHeight / 2 - anchor.y * scale,
            scale,
          }
        : {
            x: (stage.clientWidth - width * scale) / 2 - left * scale,
            y: topMargin + (availableHeight - height * scale) / 2 - top * scale,
            scale,
          },
    });
  };
  useLayoutEffect(() => {
    if (graph && !frame.camera && visible.length) fit(true);
  }, [graph, sceneKey, frame.camera]);
  useLayoutEffect(() => {
    const trip = departure.current;
    // Measure the destination after Fit or history has restored the scene camera.
    if (!trip || (!grouped && visible.length && !frame.camera)) return;
    departure.current = undefined;
    const target = anchor(trip.key),
      flight = traveler.current;
    if (!target || !flight) return;
    const end = target.getBoundingClientRect();
    if (!end.width) return;
    const pose = (r: DOMRect) =>
      `translate(${r.x + r.width / 2 - 16}px, ${r.y + r.height / 2 - 16}px) scale(${r.width / 32}, ${r.height / 32})`;
    flight.dataset.kind = trip.kind;
    const timing = { duration: 280, easing: 'cubic-bezier(.2,.75,.25,1)' };
    transitions.current = [
      flight.animate(
        [
          { transform: pose(trip.rect), opacity: 1 },
          { transform: pose(end), opacity: 1 },
        ],
        timing,
      ),
      target.animate([{ opacity: 0 }, { opacity: 0, offset: 0.78 }, { opacity: 1 }], timing),
    ];
    const drawing = viewport.current?.querySelector(grouped ? '.graph-constellation svg' : '.home-memory-world');
    if (drawing)
      transitions.current.push(
        drawing.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' }),
      );
  }, [sceneKey, frame.camera, grouped, visible.length]);
  useEffect(() => {
    if (!graph || scene.kind === 'overview' || focus) return;
    const boardExists = byKey.has(memoryKey({ boardId: scene.boardId }));
    setFrames((old) => {
      const valid = old.filter((entry) => entry.scene.kind === 'overview' || byKey.has(memoryKey(entry.scene)));
      const next: GraphScene =
        scene.kind === 'card' && boardExists ? { kind: 'board', boardId: scene.boardId } : { kind: 'overview' };
      return graphSceneKey(valid.at(-1)!.scene) === graphSceneKey(next) ? valid : [...valid, newFrame(next)];
    });
    setNotice('The focused endpoint was removed. Returned to its nearest available level.');
  }, [graph, focusKey, focus]);
  const panTo = (node: MemoryGraphNode, trace = false) => {
    const p = positions.get(node.key),
      stage = viewport.current;
    if (!p || !stage) return;
    const scale = Math.max(1, camera.scale);
    update({
      camera: { x: stage.clientWidth / 2 - p.x * scale, y: stage.clientHeight / 2 - p.y * scale - 20, scale },
      limit: Math.max(frame.limit, ranked.indexOf(node) + 1),
      ...(trace ? { trace: node.key, network: true } : {}),
    });
    setSidebar(false);
  };
  const activate = (node: MemoryGraphNode) => {
    if (node.kind === 'card' && node.cardId) go({ kind: 'card', boardId: node.boardId, cardId: node.cardId });
    else go({ kind: 'board', boardId: node.boardId });
  };
  const zoomAt = (scale: number, center?: Point) => {
    const stage = viewport.current;
    if (!stage) return;
    const point = center ?? { x: stage.clientWidth / 2, y: stage.clientHeight / 2 };
    const next = Math.max(0.005, Math.min(3, scale));
    update({
      camera: {
        x: point.x - ((point.x - camera.x) * next) / camera.scale,
        y: point.y - ((point.y - camera.y) * next) / camera.scale,
        scale: next,
      },
    });
  };
  const inspection = scope.links.find((link) => link.id === frame.inspection);
  const detailEdges = inspection?.edges ?? evidence;
  const selectedBoard = focus ? boards.find((board) => board.id === focus.boardId) : undefined;
  const inspect = (link: GraphLink) => {
    update({ inspection: link.id });
    setReveal((value) => value + 1);
  };
  const filter = (label: string, checked: boolean, change: () => void) => (
    <label class="home-memory-check">
      <input type="checkbox" aria-label={label} checked={checked} onChange={change} />
      <span>{label}</span>
    </label>
  );
  const unavailable = scene.kind !== 'overview' && !focus;
  const title =
    scene.kind === 'overview'
      ? 'Library'
      : scene.kind === 'board'
        ? boardName(scene.boardId)
        : (focus?.title ?? 'Missing card');
  return (
    <main
      class={`home-memory graph-view${sidebar ? ' sidebar-open' : ''}${overview ? ' graph-overview' : ''}${overview && visible.length >= 12 ? ' graph-dense' : ''}${overview && active && keys.has(active) ? ' graph-tracing' : ''}${overview && camera.scale < 0.8 ? ' graph-compact' : ''}`}
      aria-label="Library Graph"
      onPointerDownCapture={stopTransition}
      onWheelCapture={stopTransition}
      style={{ '--graph-node-width': `${GRAPH_NODE.width}px`, '--graph-node-height': `${GRAPH_NODE.height}px` }}
    >
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        <defs>
          <g id="constellation-crystal">
            <path
              d="M0 -17 14 -6 12 10 0 16 -13 7 -14 -7Z"
              fill="var(--crystal-base)"
              stroke="var(--crystal-outline)"
              stroke-width=".7"
            />
            <path d="M0 -17 14 -6 2 -2 -14 -7Z" fill="var(--crystal-crown)" />
            <path d="M-14 -7 2 -2 0 16 -13 7Z" fill="var(--crystal-left)" />
            <path d="M2 -2 14 -6 12 10 0 16Z" fill="var(--crystal-right)" />
          </g>
        </defs>
      </svg>
      {createPortal(
        <svg ref={traveler} class="graph-traveler" viewBox="-16 -17 32 34" aria-hidden="true">
          <use href="#constellation-crystal" />
          <rect
            x="-15"
            y="-16"
            width="30"
            height="32"
            rx="4"
            fill="var(--c-bg)"
            stroke="var(--c-text-soft)"
            stroke-width="2"
          />
        </svg>,
        document.body,
      )}
      <div class="home-memory-toolbar">
        {frames.length > 1 && (
          <button type="button" class="home-button" onClick={back}>
            Back
          </button>
        )}
        <nav class="graph-breadcrumb" aria-label="Graph path">
          {overview ? (
            <strong aria-current="page">Library</strong>
          ) : (
            <button type="button" class="home-button" onClick={() => breadcrumb({ kind: 'overview' })}>
              Library
            </button>
          )}
          {scene.kind !== 'overview' && (
            <>
              <span aria-hidden="true">›</span>
              {scene.kind === 'board' ? (
                <strong aria-current="page">
                  <svg class="graph-board-mark" data-graph-anchor={focusKey} viewBox="-16 -17 32 34" aria-hidden="true">
                    <use href="#constellation-crystal" />
                  </svg>
                  {boardName(scene.boardId)}
                </strong>
              ) : (
                <button
                  type="button"
                  class="home-button"
                  onClick={() => breadcrumb({ kind: 'board', boardId: scene.boardId })}
                >
                  {boardName(scene.boardId)}
                </button>
              )}
            </>
          )}
          {scene.kind === 'card' && (
            <>
              <span aria-hidden="true">›</span>
              <strong aria-current="page">{title}</strong>
            </>
          )}
        </nav>
        {canGroup && (
          <button
            class="home-button"
            type="button"
            onClick={() => update({ network: grouped, trace: undefined, inspection: null })}
          >
            {grouped ? 'Show board network' : 'Relationship groups'}
          </button>
        )}
        {traced && (
          <button
            type="button"
            class="home-button graph-clear-trace"
            aria-label="Clear traced board"
            onClick={() => update({ trace: undefined })}
          >
            Tracing: {traced.title} · {Math.max(0, neighbors.size - 1)} connected · ×
          </button>
        )}
        <span>
          {grouped
            ? `${groups.length} groups · ${groups.reduce((n, g) => n + g.members.length, 0)} of ${connected.length} connected boards grouped`
            : `${visible.length} of ${connected.length} connected drawn · ${outside} partly/outside view`}{' '}
          · {connected.length - ranked.length} filtered · {Math.max(0, ranked.length - visible.length)} hidden ·{' '}
          {unlinked.length} without links
        </span>
        {ranked.length > frame.limit && (
          <button type="button" class="home-button" onClick={() => update({ limit: frame.limit + 80 })}>
            Show more connections
          </button>
        )}
        <span class={`home-memory-live${error ? ' is-error' : ''}`} role="status">
          {error ? 'Update failed' : loading ? 'Updating…' : 'Live'}
        </span>
        <button
          type="button"
          class="home-button home-memory-sidebar-toggle"
          aria-expanded={sidebar}
          onClick={() => setSidebar(!sidebar)}
        >
          Filters
        </button>
      </div>
      <div class="home-memory-body">
        <div
          class="home-memory-stage"
          ref={viewport}
          aria-label="Pan the memory view"
          onWheel={(event) => {
            if (grouped) return;
            event.preventDefault();
            const r = event.currentTarget.getBoundingClientRect();
            zoomAt(camera.scale * Math.exp(-event.deltaY * 0.0015), {
              x: event.clientX - r.left,
              y: event.clientY - r.top,
            });
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as Element).closest('button, [role="button"]')) return;
            stopMotion();
            suppressClick.current = false;
            gesture.current = {
              id: event.pointerId,
              start: { x: event.clientX, y: event.clientY },
              origin: camera,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = gesture.current;
            if (!drag || drag.id !== event.pointerId || !(event.buttons & 1)) return;
            const dx = event.clientX - drag.start.x,
              dy = event.clientY - drag.start.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
            if (!drag.moved) return;
            const point = {
              x: drag.origin.x + dx / (drag.key ? camera.scale : 1),
              y: drag.origin.y + dy / (drag.key ? camera.scale : 1),
            };
            if (drag.key) {
              motionTarget.current = point;
              animate(drag.key);
            } else update({ camera: { ...point, scale: camera.scale } });
          }}
          onPointerUp={() => {
            if (!gesture.current) return;
            suppressClick.current = gesture.current.moved;
            gesture.current = null;
          }}
          onPointerCancel={() => {
            const drag = gesture.current;
            stopMotion();
            if (drag?.layout) {
              layouts.current.set(sceneKey, drag.layout);
              setLayoutRevision((value) => value + 1);
            } else if (drag) update({ camera: { ...drag.origin, scale: camera.scale } });
            suppressClick.current = !!drag?.moved;
            gesture.current = null;
          }}
        >
          {grouped && (
            <GraphConstellation
              view={constellationView.current}
              groups={groups}
              links={links}
              selected={traced?.key}
              width={stageSize.width}
              onActivate={(key) => (key ? activate(byKey.get(key)!) : update({ trace: undefined }))}
            />
          )}
          {!grouped && (
            <>
              <div
                class="home-memory-world"
                style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}
              >
                <svg class="home-memory-links graph-links" aria-label="Graph connections">
                  {links.map((link, index) => {
                    const route = routes.get(link.id);
                    if (!route) return null;
                    const edge = link.edges[0];
                    const definition = relationDefinition(
                      { kind: edge.relationKind, type: edge.type },
                      boards.find((board) => board.id === edge.source.boardId)?.relationVocabulary,
                    );
                    const directed = !link.bundle && (edge.kind !== 'card' || definition.directed);
                    const ink = link.bundle
                      ? 'var(--c-muted)'
                      : edge.kind === 'card'
                        ? `var(--c-rel-${definition.ink})`
                        : edge.kind === 'wiki'
                          ? 'var(--c-rel-cites)'
                          : 'var(--c-rel-derived)';
                    const name = `${link.edges.length} ${link.bundle ? 'links' : 'link'} between ${byKey.get(link.from)?.title} and ${byKey.get(link.to)?.title}`;
                    return (
                      <g
                        key={link.id}
                        class={`graph-link${link.bundle ? ' is-bundle' : ' is-exact'}${link.from === active || link.to === active ? ' is-highlighted' : ''}${frame.inspection === link.id ? ' is-selected' : ''}`}
                        data-from={link.from}
                        data-to={link.to}
                        data-count={link.edges.length}
                        data-link-id={link.id}
                        role="button"
                        tabindex={0}
                        aria-label={`Inspect ${name}`}
                        style={{ stroke: ink }}
                        onClick={() => inspect(link)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            inspect(link);
                          }
                        }}
                      >
                        <defs>
                          <marker
                            id={`graph-arrow-${index}`}
                            viewBox="0 0 10 10"
                            refX="9"
                            refY="5"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto"
                          >
                            <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: ink, stroke: 'none' }} />
                          </marker>
                        </defs>
                        <path class="graph-link-hit" d={route.path} />
                        <path
                          class="graph-link-line"
                          d={route.path}
                          marker-end={directed ? `url(#graph-arrow-${index})` : undefined}
                        />
                        {route.label && (link.edges.length > 1 || scene.kind === 'card') && (
                          <text x={route.label.x} y={route.label.y}>
                            {labelFor(link)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
                {visible.map((node, index) => {
                  const point = positions.get(node.key)!;
                  const board = boards.find((entry) => entry.id === node.boardId);
                  const marked =
                    node.kind === 'board'
                      ? node.inContext
                      : !!board?.pinnedTitles?.some((entry) => entry.nodeId === node.cardId) ||
                        (node.inContext && !board?.pin);
                  return (
                    <article
                      key={node.key}
                      data-key={node.key}
                      class={`graph-node is-${node.kind}${focusKey === node.key || (overview && active === node.key) ? ' is-selected' : ''}${neighbors.has(node.key) ? ' is-neighbor' : ''}${marked ? ' in-context' : ''}${scene.kind !== 'overview' && !own(node) ? ' is-external' : ''}`}
                      style={{ left: point.x, top: point.y }}
                      onPointerEnter={() => setHover(node.key)}
                      onPointerLeave={() => setHover(null)}
                      onFocusIn={() => setHover(node.key)}
                      onFocusOut={() => setHover(null)}
                    >
                      <button
                        type="button"
                        class="home-memory-select"
                        aria-label={`${node.kind}: ${node.title}${qualifiers.has(node.key) ? ` (${qualifiers.get(node.key)})` : ''}`}
                        aria-pressed={focusKey === node.key}
                        onClick={() => {
                          if (!suppressClick.current) activate(node);
                          suppressClick.current = false;
                        }}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          event.stopPropagation();
                          stopMotion();
                          suppressClick.current = false;
                          gesture.current = {
                            id: event.pointerId,
                            start: { x: event.clientX, y: event.clientY },
                            origin: point,
                            key: node.key,
                            layout: new Map(layouts.current.get(sceneKey)),
                            moved: false,
                          };
                          event.currentTarget.setPointerCapture(event.pointerId);
                        }}
                        onKeyDown={(event) => {
                          if (!event.key.startsWith('Arrow')) return;
                          event.preventDefault();
                          const nextIndex =
                            (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + visible.length) %
                            visible.length;
                          const next = visible[nextIndex];
                          if (next) {
                            panTo(next);
                            viewport.current
                              ?.querySelectorAll<HTMLButtonElement>('.home-memory-select')
                              [nextIndex]?.focus({ preventScroll: true });
                          }
                        }}
                      >
                        <span class="graph-glyph" data-graph-anchor={node.key} aria-hidden="true" />
                        <strong>{node.title}</strong>
                        <span>
                          {node.kind === 'board'
                            ? `${node.nodeCount ?? 0} cards · ${facts.internal.get(node.boardId) ?? 0} internal`
                            : `${boardName(node.boardId)} · ${node.type ?? 'card'}`}
                        </span>
                        <span class={marked ? 'memory-context-legend' : ''}>
                          {marked ? '⌖ In context' : ''}
                          {marked && qualifiers.has(node.key) ? ' · ' : ''}
                          {qualifiers.get(node.key) ?? (!marked && (node.folder || 'Unfiled'))}
                        </span>
                      </button>
                      {overview && (
                        <button
                          type="button"
                          class="graph-trace-glyph"
                          aria-label={`Trace links: ${node.title} (${node.folder || 'Unfiled'})`}
                          aria-pressed={traced?.key === node.key}
                          onClick={() => (traced?.key === node.key ? update({ trace: undefined }) : panTo(node, true))}
                        >
                          ◎
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
              <div class="home-memory-zoom">
                <button
                  type="button"
                  class="home-button"
                  aria-label="Zoom out"
                  onClick={() => zoomAt(camera.scale / 1.2)}
                >
                  −
                </button>
                <span>{Math.round(camera.scale * 100)}%</span>
                <button
                  type="button"
                  class="home-button"
                  aria-label="Zoom in"
                  onClick={() => zoomAt(camera.scale * 1.2)}
                >
                  +
                </button>
                <button type="button" class="home-button" onClick={() => fit()}>
                  Fit view
                </button>
              </div>
            </>
          )}
          {(notice || unavailable || !graph || !visible.length || error) && (
            <div class="home-memory-status" role="status">
              {notice ||
                (unavailable ? (
                  'This endpoint is no longer available. Use Back to return.'
                ) : error ? (
                  <>
                    Memory update failed.{' '}
                    <button type="button" class="home-button" onClick={retry}>
                      Retry
                    </button>
                  </>
                ) : !graph ? (
                  'Loading memory…'
                ) : tray.length ? (
                  'No linked boards or cards in this view. Choose one in No connections below.'
                ) : (
                  'No matching boards or cards.'
                ))}
            </div>
          )}
        </div>
        <aside class="home-memory-sidebar" aria-label="Graph settings">
          <section>
            <h2>{scene.kind === 'overview' ? 'Find boards' : 'Find cards and neighbors'}</h2>
            <label class="home-memory-search">
              <span>Search graph</span>
              <input
                type="search"
                value={frame.query}
                placeholder="Search this graph…"
                onInput={(event) => update({ query: event.currentTarget.value, trace: undefined })}
              />
            </label>
            {traced && <h2>Follow a connection</h2>}
            {(traced || frame.query) && (
              <ul class="graph-search-results">
                {!results.length && <li>{traced ? 'No visible connections.' : 'No matches.'}</li>}
                {results.map((node) => (
                  <li key={node.key}>
                    <button
                      type="button"
                      class="home-button"
                      onClick={() => {
                        if (grouped && keys.has(node.key)) {
                          update({ trace: node.key });
                          setSidebar(false);
                        } else if (degree.has(node.key) || node.key === focusKey) panTo(node, overview);
                        else activate(node);
                      }}
                    >
                      {node.title}
                      {qualifiers.has(node.key) && <small>{node.folder || 'Unfiled'}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {filter('Only in context', frame.context, () => update({ context: !frame.context }))}
          </section>
          <section>
            <h2>Folders</h2>
            {[...new Set(scope.nodes.map((node) => node.folder?.split('/')[0] ?? ''))].sort().map((folder) => (
              <div key={folder}>
                {filter(folder || 'Unfiled', !frame.folders.has(folder), () => {
                  const next = new Set(frame.folders);
                  if (next.has(folder)) next.delete(folder);
                  else next.add(folder);
                  update({ folders: next });
                })}
              </div>
            ))}
          </section>
          <section>
            <h2>Links</h2>
            {(Object.keys(linkNames) as LinkKind[]).map((kind) => (
              <div key={kind}>
                {filter(linkNames[kind], !frame.hiddenLinks.has(kind), () => {
                  const next = new Set(frame.hiddenLinks);
                  if (next.has(kind)) next.delete(kind);
                  else next.add(kind);
                  update({ hiddenLinks: next });
                })}
              </div>
            ))}
          </section>
          <section>
            <h2>Library evidence</h2>
            <p class="graph-accounting">
              {facts.evidence.length} links ·{' '}
              {[...facts.pairs.values()].reduce((sum, entry) => sum + entry.edges.length, 0)} between boards ·{' '}
              {[...facts.internal.values()].reduce((sum, count) => sum + count, 0)} inside boards ·{' '}
              {facts.missing.length} missing
            </p>
            <p class="home-memory-help">Totals include filtered links. Shared folders do not count as links.</p>
          </section>
        </aside>
      </div>
      {tray.length > 0 && (
        <details class="graph-unlinked" open={tray.length <= 8 || !!frame.query}>
          <summary>No connections ({tray.length})</summary>
          <div>
            {tray.map((node) => (
              <button
                key={node.key}
                type="button"
                class="home-button graph-tray-node"
                aria-label={`${node.kind}: ${node.title}`}
                onClick={() => activate(node)}
              >
                {node.title}
                <small>{node.kind === 'board' ? `${node.nodeCount ?? 0} cards` : boardName(node.boardId)}</small>
              </button>
            ))}
          </div>
        </details>
      )}
      <div class="home-memory-legend" aria-label="Legend">
        <span>
          {grouped
            ? 'Each orb is a board. Lines connect related boards. Closely linked boards form a group.'
            : overview
              ? 'Hover to trace links · click a circle to keep tracing · click a title to explore · click a line for evidence'
              : scene.kind === 'board'
                ? 'Board view: choose a card to see its direct connections, or a line to see what links the two items.'
                : 'Card view: incoming links start on the left, outgoing on the right. Choose a neighbor to follow its connections.'}
        </span>
        <span class="memory-context-legend">⌖ In context</span>
      </div>
      <MemoryInspector key="inspector" initiallyCollapsed reveal={reveal}>
        {focus || inspection ? (
          <section class="home-memory-details" role="complementary" aria-label="Selection details">
            {inspection && (
              <button
                type="button"
                class="home-memory-clear"
                aria-label="Close details"
                onClick={() => update({ inspection: null })}
              >
                ×
              </button>
            )}
            <div class="home-memory-detail-header">
              <div class="home-memory-selection-title">
                <h3>
                  {inspection ? `${byKey.get(inspection.from)?.title} ↔ ${byKey.get(inspection.to)?.title}` : title} ·{' '}
                  {detailEdges.length} connections
                </h3>
                <p>
                  {inspection
                    ? 'Original evidence, not a new aggregate relation'
                    : `${focus?.folder || 'Unfiled'} / ${boardName(focus!.boardId)}`}
                </p>
              </div>
              <div class="home-memory-actions">
                {focus && (
                  <>
                    <button type="button" class="home-button is-primary" onClick={() => void openMemoryTarget(focus)}>
                      Open {focus.kind}
                    </button>
                    {selectedBoard && <BoardPinButton board={selectedBoard} />}
                  </>
                )}
              </div>
            </div>
            <div class="home-memory-detail-body">
              {focus && (
                <p class={focus.inContext ? 'memory-context-legend' : ''}>
                  {focus.inContext ? '⌖ In context' : 'Not in context'}
                  {focus.linksComplete === false ? ' · Partial discovery' : ''}
                </p>
              )}
              <details class="home-memory-connections" open>
                <summary>Connections{inspection ? ' within this pair' : ''}</summary>
                <ul>
                  {detailEdges.map((edge) => {
                    const outgoing =
                      scene.kind === 'card'
                        ? edge.from === focusKey
                        : scene.kind === 'board'
                          ? edge.source.boardId === scene.boardId
                          : true;
                    const target = outgoing ? edge.target : edge.source;
                    const other = byKey.get(memoryKey(target));
                    const definition = relationDefinition(
                      { kind: edge.relationKind, type: edge.type },
                      boards.find((board) => board.id === edge.source.boardId)?.relationVocabulary,
                    );
                    const directed = edge.kind !== 'card' || definition.directed;
                    return (
                      <li key={edge.id}>
                        <span>
                          {directed ? (outgoing ? '→' : '←') : '↔'}{' '}
                          {edge.kind === 'card'
                            ? relationText({ ...edge, kind: edge.relationKind })
                            : `${edge.kind}${edge.label ? ` · ${edge.label}` : ''}`}
                        </span>
                        <small>
                          {byKey.get(edge.from)?.title ?? edge.source.cardId ?? boardName(edge.source.boardId)}{' '}
                          {directed ? '→' : '↔'}{' '}
                          {byKey.get(edge.to)?.title ?? edge.target.cardId ?? boardName(edge.target.boardId)} ·{' '}
                          {boardName(target.boardId)}
                        </small>
                        {!other || edge.missing ? (
                          <span class="home-memory-missing">
                            ⚠ Missing target: {target.boardId}
                            {target.cardId ? ` / ${target.cardId}` : ''}
                          </span>
                        ) : (
                          <button type="button" class="home-button" onClick={() => activate(other)}>
                            Follow {other.title}
                          </button>
                        )}
                      </li>
                    );
                  })}
                  {(graph?.unresolvedLinks ?? [])
                    .filter((link) =>
                      scene.kind === 'board'
                        ? link.source.boardId === scene.boardId
                        : memoryKey(link.source) === focusKey,
                    )
                    .map((link) => (
                      <li key={`${memoryKey(link.source)}:${link.ref}`} class="home-memory-missing">
                        ⚠ Unresolved wiki: [[{link.ref}]]
                      </li>
                    ))}
                </ul>
              </details>
            </div>
          </section>
        ) : (
          <div class="home-memory-empty-details">
            <h3>Connections</h3>
            <p class="home-memory-help">
              Explore a board, then choose a card to see its direct connections. Back returns to your previous view.
            </p>
          </div>
        )}
      </MemoryInspector>
    </main>
  );
}
