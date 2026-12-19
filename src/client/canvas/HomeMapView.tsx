import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { memoryKey, type MemoryGraph, type MemoryGraphEdge, type MemoryGraphNode } from '../../shared/memory-graph.js';
import { relationDefinition, relationText } from '../../shared/relations.js';
import {
  boardList,
  browsingMemory,
  catalogEpoch,
  memoryGraphRevision,
  openMemoryTarget,
  updateBoard,
} from '../state/boards-store';
import { requestJson } from '../state/intent-bridge';
import { isSelectionEscape } from '../utils/keyboard';
import { BoardPinButton } from './BoardPinButton';
import { MemoryInspector } from './MemoryInspector';
import { mapScene } from './map-scene';
import { MAP_CARD, mapLayout, type Point } from './memory-layout';
import { useMemoryGraph } from './use-memory-graph';

const linkNames = { portal: 'Portals', wiki: 'Wiki links', card: 'Card relations', previous: 'Previous boards' };
type LinkKind = keyof typeof linkNames;

type MapFrame = {
  scope?: MemoryGraphNode;
  saved?: {
    selectedKey: string | null;
    offset: Point;
    zoom: number;
    collapsed: Set<string>;
    query: string;
    moved: Record<string, Point>;
    slots: Map<string, Map<string, number>>;
    stackRegions: boolean;
    hiddenFolders: Set<string>;
    hiddenLinks: Set<LinkKind>;
    context: boolean;
    unfiled: boolean;
    showBoards: boolean;
  };
};

export function HomeMapView() {
  const [path, setPath] = useState<MapFrame[]>([{}]);
  const frame = path.at(-1)!;
  return (
    <MapProjection
      key={frame.scope ? 'full' : 'boards'}
      path={path}
      back={(i) => setPath(path.slice(0, i + 1))}
      enter={(scope, saved) => {
        if (scope.key !== frame.scope?.key) setPath([...path.slice(0, -1), { ...frame, saved }, { scope }]);
      }}
    />
  );
}

type MapNavigation = {
  path: MapFrame[];
  back: (index: number) => void;
  enter: (node: MemoryGraphNode, saved: NonNullable<MapFrame['saved']>) => void;
};

function MapProjection(props: MapNavigation) {
  const scope = props.path.at(-1)?.scope;
  const memory = useMemoryGraph(scope ? 'full' : 'boards');
  return <MapLevel key={scope?.key ?? 'library'} {...props} {...memory} />;
}

function MapLevel({
  path,
  back,
  enter,
  graph,
  loading,
  error,
  retry,
}: MapNavigation & ReturnType<typeof useMemoryGraph>) {
  const { scope, saved } = path.at(-1)!;
  const boards = boardList.value;
  const liveRevision = memoryGraphRevision.value;
  useEffect(() => {
    if (!scope || !graph || loading || error) return;
    const missing = path.findIndex((f) => f.scope && !graph.nodes.some((n) => n.key === f.scope!.key));
    if (missing > 0) back(missing - 1);
  }, [graph, loading, error]);
  const [query, setQuery] = useState(saved?.query ?? '');
  const [showBoards, setShowBoards] = useState(saved?.showBoards ?? true);
  const [context, setContext] = useState(saved?.context ?? false);
  const [unfiled, setUnfiled] = useState(saved?.unfiled ?? true);
  const [hiddenFolders, setHiddenFolders] = useState(saved?.hiddenFolders ?? new Set<string>());
  const [hiddenLinks, setHiddenLinks] = useState(saved?.hiddenLinks ?? new Set<LinkKind>());
  const [collapsed, setCollapsed] = useState(saved?.collapsed ?? new Set<string>());
  const [selectedKey, setSelectedKey] = useState<string | null>(saved?.selectedKey ?? null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [details, setDetails] = useState<{ key: string; graph: MemoryGraph | null } | null>(null);
  const [offset, setOffset] = useState<Point>(saved?.offset ?? { x: 0, y: 0 });
  const [zoom, setZoom] = useState(saved?.zoom ?? 1);
  const [moved, setMoved] = useState<Record<string, Point>>(saved?.moved ?? {});
  const slots = useRef(saved?.slots ?? new Map<string, Map<string, number>>());
  const explore = (node: MemoryGraphNode, origin = node.key) =>
    enter(node, {
      selectedKey: origin,
      offset,
      zoom,
      moved,
      slots: slots.current,
      stackRegions,
      query,
      collapsed,
      hiddenFolders,
      hiddenLinks,
      context,
      unfiled,
      showBoards,
    });
  const [sidebar, setSidebar] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const fitPending = useRef(!saved);
  const restoreFocus = useRef(saved?.selectedKey);
  const restoring = useRef(false);
  const suppressClick = useRef(false);
  const gesture = useRef<{
    id: number;
    start: Point;
    origin: Point;
    key?: string;
    boardId?: string;
    current?: Point;
    moved: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    browsingMemory.value = true;
  }, []);
  useLayoutEffect(() => {
    if (!selectedKey && !scope) return;
    const onKey = (event: KeyboardEvent) => {
      if (isSelectionEscape(event)) {
        event.preventDefault();
        if (selectedKey) setSelectedKey(null);
        else back(path.length - 2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedKey, path]);
  useEffect(() => {
    if (!selectedKey || scope) return;
    let cancelled = false;
    setDetails(null);
    const epoch = catalogEpoch;
    const revision = memoryGraphRevision.peek();
    const params = new URLSearchParams({ focus: selectedKey, depth: '2' });
    void requestJson<MemoryGraph | null>('memoryGraph', `/api/canvas/memory-graph?${params}`, null).then((result) => {
      if (!cancelled && epoch === catalogEpoch && revision === memoryGraphRevision.peek())
        setDetails({
          key: selectedKey,
          graph: result && Array.isArray(result.nodes) && Array.isArray(result.edges) ? result : null,
        });
    });
    return () => {
      cancelled = true;
    };
  }, [selectedKey, graph, liveRevision]);
  const { nodes, edges, keyFor } = useMemo(() => mapScene(graph, scope, boards), [graph, scope, boards]);
  // Keep a visited scene's orientation when resizing or returning through history.
  const [stackRegions] = useState(saved?.stackRegions ?? (scope?.kind === 'board' && window.innerWidth <= 700));
  const generated = useMemo(
    () => mapLayout(nodes, collapsed, scope?.kind === 'card', scope ? slots.current : undefined, stackRegions),
    [nodes, collapsed, scope, stackRegions],
  );
  useLayoutEffect(() => {
    if (!graph || !restoreFocus.current) return;
    const tile = [...(viewport.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find(
      (el) => el.dataset.key === restoreFocus.current,
    );
    restoring.current = true;
    tile?.querySelector('button')?.focus({ preventScroll: true });
    restoring.current = false;
    restoreFocus.current = null;
  }, [graph]);
  const folderCounts = new Map<string, number>();
  for (const node of nodes) {
    const folder = node.folder?.split('/')[0] ?? '';
    folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
  }
  const visible = nodes.filter(
    (node) =>
      showBoards &&
      (!context || node.inContext) &&
      (unfiled || !!node.folder) &&
      !hiddenFolders.has(node.folder?.split('/')[0] ?? '') &&
      !generated.hidden.has(node.key) &&
      `${node.title} ${node.summary} ${node.folder ?? ''}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const keys = new Set(visible.map((node) => node.key));
  const position = (key: string) => moved[key] ?? generated.positions.get(key);
  const selected = nodes.find((node) => node.key === selectedKey);
  const currentCard = scope?.kind === 'card' ? nodes.find((node) => node.key === scope.key) : undefined;
  const hovered = nodes.find((node) => node.key === hoverKey);
  const emphasized = hovered === currentCard ? selected : (hovered ?? selected);
  const tileFocus = currentCard ? selected : emphasized;
  const bundles = new Map<string, { from: string; to: string; edges: MemoryGraphEdge[] }>();
  for (const edge of edges) {
    if (edge.kind === 'member' || hiddenLinks.has(edge.kind)) continue;
    const from = keyFor(edge.source),
      to = keyFor(edge.target);
    if (!keys.has(from) || (!edge.missing && (!keys.has(to) || from === to))) continue;
    const key = JSON.stringify([from, to, edge.kind, edge.relationKind, edge.missing]);
    const old = bundles.get(key);
    if (old) old.edges.push(edge);
    else bundles.set(key, { from, to, edges: [edge] });
  }
  const neighbors = new Set<string>(tileFocus ? [tileFocus.key] : []);
  for (const { from, to } of bundles.values())
    if (tileFocus && (from === tileFocus.key || to === tileFocus.key)) {
      neighbors.add(from);
      neighbors.add(to);
    }
  const connectionCount = (node: MemoryGraphNode) =>
    new Set(
      (graph?.edges ?? [])
        .filter(
          (edge) =>
            edge.kind !== 'member' && (edge.source.boardId === node.boardId || edge.target.boardId === node.boardId),
        )
        .map((edge) => (edge.source.boardId === node.boardId ? edge.target.boardId : edge.source.boardId))
        .filter((id) => id !== node.boardId),
    ).size;
  const fitView = () => {
    const stage = viewport.current;
    if (!stage?.clientWidth || !stage.clientHeight) return;
    const bounds = visible.flatMap((node) => {
      const p = position(node.key);
      return p
        ? [
            { x: p.x - 110, y: p.y - 46 },
            { x: p.x + 110, y: p.y + 46 },
          ]
        : [];
    });
    for (const region of generated.regions) {
      if (query.trim() || hiddenFolders.has(region.path.split('/')[0] ?? '') || (!unfiled && !region.path)) continue;
      bounds.push({ x: region.x, y: region.y }, { x: region.x + region.width, y: region.y + region.height });
    }
    if (!bounds.length) return;
    const x = Math.min(...bounds.map((p) => p.x)),
      y = Math.min(...bounds.map((p) => p.y));
    const width = Math.max(...bounds.map((p) => p.x)) - x,
      height = Math.max(...bounds.map((p) => p.y)) - y;
    const scale = Math.min(
      1.25,
      Math.max(
        0.08,
        Math.min((stage.clientWidth - 64) / Math.max(1, width), (stage.clientHeight - 100) / Math.max(1, height)),
      ),
    );
    setZoom(scale);
    setOffset({
      x: (stage.clientWidth - width * scale) / 2 - x * scale,
      y: (stage.clientHeight - height * scale) / 2 - y * scale - 12,
    });
  };
  useEffect(() => {
    if (fitPending.current && graph && (visible.length || generated.regions.length) && !gesture.current) {
      fitPending.current = false;
      fitView();
    }
  }, [graph, collapsed]);
  const previousQuery = useRef(query);
  useLayoutEffect(() => {
    if (query !== previousQuery.current && query.trim() && visible.length === 1) fitView();
    previousQuery.current = query;
  }, [query]);
  const zoomAt = (next: number, center?: Point) => {
    const stage = viewport.current;
    if (!stage) return;
    const p = center ?? { x: stage.clientWidth / 2, y: stage.clientHeight / 2 },
      scale = Math.min(3, Math.max(0.08, next));
    setOffset({ x: p.x - ((p.x - offset.x) * scale) / zoom, y: p.y - ((p.y - offset.y) * scale) / zoom });
    setZoom(scale);
  };
  const select = (node: MemoryGraphNode, recenter = false) => {
    setSelectedKey(node.key);
    const p = position(node.key),
      stage = viewport.current;
    if (recenter && p && stage)
      setOffset({ x: stage.clientWidth / 2 - p.x * zoom, y: stage.clientHeight / 2 - p.y * zoom });
  };
  const endGesture = (cancelled: boolean) => {
    const drag = gesture.current;
    gesture.current = null;
    if (!drag) return;
    suppressClick.current = drag.moved;
    if (!drag.key) return;
    const key = drag.key;
    const clear = () =>
      setMoved((old) => {
        const next = { ...old };
        delete next[key];
        return next;
      });
    if (drag.boardId && drag.moved && !cancelled) {
      const p = drag.current ?? drag.origin;
      void updateBoard(drag.boardId, {
        mapPosition: { x: p.x - MAP_CARD.width / 2, y: p.y - MAP_CARD.height / 2 },
      }).finally(clear);
    } else if (cancelled && scope) setMoved((old) => ({ ...old, [key]: drag.origin }));
    else if (!scope) clear();
  };
  const detailGraph = scope ? graph : details?.key === selectedKey ? details.graph : null;
  const selectedConnections = (scope ? edges : (detailGraph?.edges ?? [])).filter(
    (edge) =>
      selected &&
      edge.kind !== 'member' &&
      (keyFor(edge.source) === selected.key || keyFor(edge.target) === selected.key),
  );
  const selectedBoard = selected?.kind === 'board' ? boards.find((board) => board.id === selected.boardId) : undefined;
  const filter = (label: string, count: number, checked: boolean, change: () => void) => (
    <label class="home-memory-check">
      <input type="checkbox" aria-label={label} checked={checked} onChange={change} />
      <span>{label}</span>
      <small>{count}</small>
    </label>
  );
  return (
    <main
      class={`home-memory is-map${zoom < 0.8 ? ' map-compact' : ''}${sidebar ? ' sidebar-open' : ''}`}
      aria-label="Library Map"
    >
      <div class="home-memory-toolbar">
        {scope && (
          <nav class="map-breadcrumb" aria-label="Map path">
            <button class="home-button" onClick={() => back(path.length - 2)}>
              ← Back
            </button>
            {path.map((f, i) =>
              i === path.length - 1 ? (
                <strong key={i} aria-current="page">
                  {graph?.nodes.find((n) => n.key === scope.key)?.title ?? scope.title}
                </strong>
              ) : (
                <span key={i}>
                  <button class="home-button" onClick={() => back(i)}>
                    {graph?.nodes.find((n) => n.key === f.scope?.key)?.title ?? f.scope?.title ?? 'Library map'}
                  </button>{' '}
                  ›{' '}
                </span>
              ),
            )}
          </nav>
        )}
        <span>
          {scope
            ? `${nodes.length} tiles · ${edges.length} ${scope.kind === 'board' ? 'connections' : 'direct connections'}`
            : `${nodes.length} boards · ${boards.reduce((sum, board) => sum + board.nodeCount, 0)} cards · ${edges.length} links between boards`}
        </span>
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
            event.preventDefault();
            const r = event.currentTarget.getBoundingClientRect();
            zoomAt(zoom * Math.exp(-event.deltaY * 0.0015), { x: event.clientX - r.left, y: event.clientY - r.top });
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
            suppressClick.current = false;
            gesture.current = {
              id: event.pointerId,
              start: { x: event.clientX, y: event.clientY },
              origin: offset,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = gesture.current;
            if (!drag || drag.id !== event.pointerId) return;
            const dx = event.clientX - drag.start.x,
              dy = event.clientY - drag.start.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
            if (!drag.moved) return;
            const p = { x: drag.origin.x + dx / (drag.key ? zoom : 1), y: drag.origin.y + dy / (drag.key ? zoom : 1) };
            drag.current = p;
            if (drag.key) setMoved((old) => ({ ...old, [drag.key!]: p }));
            else setOffset(p);
          }}
          onPointerUp={() => endGesture(false)}
          onPointerCancel={() => endGesture(true)}
        >
          <div
            class="home-memory-world"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`, '--memory-zoom': zoom }}
          >
            {generated.regions
              .filter((region) => !hiddenFolders.has(region.path.split('/')[0] ?? '') && (unfiled || region.path))
              .map((region) => (
                <div
                  key={region.path}
                  class={`home-memory-region${region.depth ? ' is-nested' : ''}`}
                  style={{ left: region.x, top: region.y, width: region.width, height: region.height }}
                >
                  <button
                    type="button"
                    aria-expanded={!region.collapsed}
                    onClick={() =>
                      setCollapsed((old) => {
                        fitPending.current = true;
                        const next = new Set(old);
                        if (next.has(region.path)) next.delete(region.path);
                        else next.add(region.path);
                        return next;
                      })
                    }
                  >
                    {region.collapsed ? '▸' : '▾'} {region.path.split('/').at(-1) || 'Unfiled'}{' '}
                    <small>
                      {region.count}
                      {scope ? '' : region.count === 1 ? ' board' : ' boards'}
                    </small>
                  </button>
                </div>
              ))}
            <svg class="home-memory-links" aria-hidden="true">
              {scope?.kind === 'card' &&
                keys.has(scope.key) &&
                !emphasized &&
                generated.regions.map((region) => {
                  if (
                    region.path === 'Focus' ||
                    !visible.some(
                      (n) =>
                        n.folder === region.path &&
                        [...bundles.values()].some((b) => b.from === n.key || b.to === n.key),
                    )
                  )
                    return null;
                  const focus = position(scope.key)!;
                  const x =
                    region.path === 'Incoming'
                      ? region.x + region.width
                      : region.path === 'Outgoing'
                        ? region.x
                        : focus.x;
                  const y = region.path === 'Related' ? region.y : focus.y;
                  return (
                    <path class="map-region-connection" key={region.path} d={`M ${focus.x} ${focus.y} L ${x} ${y}`} />
                  );
                })}
              {[...bundles].map(([key, { from, to, edges }]) => {
                const edge = edges[0],
                  a = position(from),
                  b = position(to);
                if (!a) return null;
                const end = b ?? { x: a.x + 100, y: a.y - 70 },
                  startY = a.y + (end.y > a.y ? 46 : -46),
                  endY = b ? end.y + (end.y > a.y ? -46 : 46) : end.y;
                const hi = emphasized && (from === emphasized.key || to === emphasized.key);
                if (scope && !hi && !edge.missing) return null;
                const side = end.x > a.x ? 1 : -1;
                const across = Math.abs(a.x - end.x) > Math.abs(a.y - end.y);
                // Trace the Related column from the outside so intervening tiles don't hide the link.
                const stacked = currentCard && b && a.x === b.x;
                const traceSide = from === currentCard?.key ? 1 : -1;
                const outerX = a.x + traceSide * (MAP_CARD.width / 2);
                const bendX = outerX + traceSide * 60;
                const definition = relationDefinition(
                  { kind: edge.relationKind, type: edge.type },
                  boards.find((board) => board.id === edge.source.boardId)?.relationVocabulary,
                );
                const ink = edge.missing
                  ? 'var(--c-warn)'
                  : edge.kind === 'card'
                    ? `var(--c-rel-${definition.ink})`
                    : undefined;
                return (
                  <g
                    key={key}
                    data-from={from}
                    data-to={to}
                    data-count={edges.length}
                    style={ink ? { stroke: ink } : undefined}
                    class={`memory-edge edge-${edge.kind}${edge.missing ? ' is-missing' : ''}${hi ? ' is-emphasized' : emphasized ? ' is-dimmed' : ''}`}
                  >
                    <path
                      d={
                        stacked
                          ? `M ${outerX} ${a.y} C ${bendX} ${a.y}, ${bendX} ${end.y}, ${outerX} ${end.y}`
                          : across && b
                            ? `M ${a.x + side * 110} ${a.y} C ${(a.x + end.x) / 2} ${a.y}, ${(a.x + end.x) / 2} ${end.y}, ${end.x - side * 110} ${end.y}`
                            : `M ${a.x} ${startY} C ${a.x} ${(startY + endY) / 2}, ${end.x} ${(startY + endY) / 2}, ${end.x} ${endY}`
                      }
                    />
                    {!scope && hi && edges.length > 1 && zoom >= 0.8 && (
                      <text x={(a.x + end.x) / 2} y={(a.y + end.y) / 2 - 6}>
                        {edges.length} links
                      </text>
                    )}
                    {edge.missing && (
                      <text x={end.x} y={end.y - 5}>
                        ⚠ Missing {edge.kind} link
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            {visible.map((node, index) => {
              const p = position(node.key);
              if (!p) return null;
              const board = boards.find((entry) => entry.id === node.boardId);
              const current = node === currentCard;
              const preview = currentCard && node === hovered && !current;
              const highlight = preview || neighbors.has(node.key);
              const dimmed = tileFocus && !highlight && !current;
              return (
                <article
                  key={node.key}
                  data-key={node.key}
                  class={[
                    `home-memory-node is-${node.kind}`,
                    current && 'is-current-card',
                    node.inContext && 'in-context',
                    node === selected && 'is-selected',
                    highlight && 'is-emphasized',
                    preview && 'is-previewed',
                    dimmed && (currentCard ? 'is-muted' : 'is-dimmed'),
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={{ left: p.x, top: p.y }}
                  onPointerEnter={() => {
                    if (!gesture.current) setHoverKey(node.key);
                  }}
                  onPointerLeave={() => setHoverKey(null)}
                >
                  <button
                    type="button"
                    class="home-memory-select"
                    aria-label={`${node.kind}: ${node.title}`}
                    aria-current={current ? 'location' : undefined}
                    aria-pressed={selectedKey === node.key}
                    onFocus={(event) => {
                      if (!restoring.current && !gesture.current && event.currentTarget.matches(':focus-visible'))
                        select(node, true);
                    }}
                    onClick={() => {
                      if (!suppressClick.current) select(node);
                      suppressClick.current = false;
                    }}
                    onDblClick={() => explore(node)}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      suppressClick.current = false;
                      gesture.current = {
                        id: event.pointerId,
                        start: { x: event.clientX, y: event.clientY },
                        origin: p,
                        key: node.key,
                        boardId: scope ? undefined : node.boardId,
                        moved: false,
                      };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        explore(node);
                      }
                      if (event.key.startsWith('Arrow')) {
                        event.preventDefault();
                        const nextIndex =
                          (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + visible.length) %
                          visible.length;
                        const next = visible[nextIndex];
                        if (next) {
                          select(next, true);
                          viewport.current
                            ?.querySelectorAll<HTMLButtonElement>('.home-memory-select')
                            [nextIndex]?.focus({ preventScroll: true });
                        }
                      }
                    }}
                  >
                    {current && <small>Current card</small>}
                    <strong>{node.title}</strong>
                    {!current && (
                      <span>
                        {node.kind === 'card'
                          ? `${board?.name ?? node.boardId} · ${node.type ?? 'Card'}`
                          : `${node.nodeCount ?? 0} cards · ${connectionCount(node)} connected boards`}
                      </span>
                    )}
                    {!current && <span class="home-memory-summary">{node.summary || 'No summary yet'}</span>}
                    {node.inContext && <span class="home-memory-context">⌖ In context</span>}
                  </button>
                  {node.kind === 'board' && board && <BoardPinButton board={board} />}
                </article>
              );
            })}
          </div>
          <div class="home-memory-zoom">
            <button type="button" class="home-button" aria-label="Zoom out" onClick={() => zoomAt(zoom / 1.2)}>
              −
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button type="button" class="home-button" aria-label="Zoom in" onClick={() => zoomAt(zoom * 1.2)}>
              +
            </button>
            <button type="button" class="home-button" onClick={fitView}>
              Fit view
            </button>
          </div>
          {(!graph || !visible.length || error) && (
            <div class="home-memory-status" role="status">
              {error ? (
                <>
                  Memory update failed.{' '}
                  <button type="button" class="home-button" onClick={retry}>
                    Retry
                  </button>
                </>
              ) : !graph ? (
                'Loading memory…'
              ) : generated.hidden.size ? (
                'Folders collapsed. Expand a folder to see its boards.'
              ) : scope ? (
                'No matching tiles.'
              ) : (
                'No matching boards.'
              )}
            </div>
          )}
        </div>
        <aside class="home-memory-sidebar" aria-label="Map settings">
          <section>
            <h2>Filters</h2>
            <label class="home-memory-search">
              <span>Find boards and cards</span>
              <input
                type="search"
                value={query}
                placeholder="Search boards and cards…"
                onInput={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            {filter(scope ? 'Tiles' : 'Boards', nodes.length, showBoards, () => setShowBoards(!showBoards))}
            {filter('Only in context', nodes.filter((node) => node.inContext).length, context, () =>
              setContext(!context),
            )}
            {!scope &&
              filter('Include unfiled', nodes.filter((node) => !node.folder).length, unfiled, () =>
                setUnfiled(!unfiled),
              )}
          </section>
          <section>
            <h2>{scope ? 'Map regions' : 'Groups · by folder'}</h2>
            {[...folderCounts]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([folder, count]) => (
                <div key={folder}>
                  {filter(folder || 'Unfiled', count, !hiddenFolders.has(folder), () =>
                    setHiddenFolders((old) => {
                      const next = new Set(old);
                      if (next.has(folder)) next.delete(folder);
                      else next.add(folder);
                      return next;
                    }),
                  )}
                </div>
              ))}
          </section>
          <section>
            <h2>Links</h2>
            {(Object.keys(linkNames) as LinkKind[]).map((kind) => (
              <div key={kind} class={`memory-legend-${kind}`}>
                {filter(
                  linkNames[kind],
                  edges.filter((edge) => edge.kind === kind).length,
                  !hiddenLinks.has(kind),
                  () =>
                    setHiddenLinks((old) => {
                      const next = new Set(old);
                      if (next.has(kind)) next.delete(kind);
                      else next.add(kind);
                      return next;
                    }),
                )}
              </div>
            ))}
          </section>
        </aside>
      </div>
      <div class="home-memory-legend" aria-label="Legend">
        <span>▣ Board</span>
        <span class="memory-context-legend">⌖ In context</span>
        <span class="memory-legend-portal">━ Portal</span>
        <span class="memory-legend-wiki">┄ Wiki</span>
        <span class="memory-legend-card">━ Relation</span>
        <span>Double-click to explore · drag background to pan · scroll to zoom</span>
      </div>
      <MemoryInspector initiallyCollapsed>
        {selected ? (
          <section class="home-memory-details" role="complementary" aria-label="Selection details">
            <button
              type="button"
              class="home-memory-clear"
              aria-label="Close details"
              onClick={() => setSelectedKey(null)}
            >
              ×
            </button>
            <div class="home-memory-detail-header">
              <div class="home-memory-selection-title">
                <h3>
                  {selected.title} · {selectedConnections.length} connections
                </h3>
                <p>
                  {selected.folder || 'Unfiled'} · {selected.kind}
                </p>
              </div>
              <div class="home-memory-actions">
                <button
                  type="button"
                  class="home-button is-primary"
                  disabled={selected.key === scope?.key}
                  onClick={() => explore(selected)}
                >
                  Explore connections
                </button>
                <button type="button" class="home-button" onClick={() => void openMemoryTarget(selected)}>
                  Open {selected.kind}
                </button>
                {selectedBoard && <BoardPinButton board={selectedBoard} />}
                {!scope && (
                  <button
                    type="button"
                    class="home-button"
                    onClick={() => void updateBoard(selected.boardId, { mapPosition: null })}
                  >
                    Reset position
                  </button>
                )}
              </div>
            </div>
            <div class="home-memory-detail-body">
              <p>
                {selected.kind === 'card'
                  ? selected.type
                  : `${selected.nodeCount ?? 0} cards · ${connectionCount(selected)} connected boards`}
              </p>
              <p>{selected.summary || 'No summary yet.'}</p>
              <p class={selected.inContext ? 'memory-context-legend' : ''}>
                {selected.inContext ? '⌖ In context' : 'Not in context'}
              </p>
              <details class="home-memory-connections" open>
                <summary>Connections</summary>
                {!detailGraph && (
                  <p role="status">
                    {details?.key === selectedKey ? 'Connections could not be loaded.' : 'Loading connections…'}
                  </p>
                )}
                <ul>
                  {selectedConnections.map((edge) => {
                    const outgoing =
                        edge.from === selected.key ||
                        (edge.to !== selected.key && keyFor(edge.source) === selected.key),
                      target = outgoing ? edge.target : edge.source;
                    const other = detailGraph?.nodes.find((node) => node.key === memoryKey(target));
                    const directed =
                      edge.kind !== 'card' ||
                      relationDefinition(
                        { kind: edge.relationKind, type: edge.type },
                        boards.find((b) => b.id === edge.source.boardId)?.relationVocabulary,
                      ).directed;
                    return (
                      <li key={edge.id}>
                        <span>
                          {directed ? (outgoing ? '→' : '←') : '↔'}{' '}
                          {edge.kind === 'card'
                            ? relationText({ ...edge, kind: edge.relationKind })
                            : `${edge.kind}${edge.label ? ` · ${edge.label}` : ''}`}
                        </span>
                        {scope && (
                          <small>
                            {[edge.source, edge.target]
                              .map(
                                (t) =>
                                  detailGraph?.nodes.find((n) => n.key === memoryKey(t))?.title ??
                                  t.cardId ??
                                  t.boardId,
                              )
                              .join(directed ? ' → ' : ' ↔ ')}
                          </small>
                        )}
                        {edge.missing ? (
                          <span class="home-memory-missing">
                            ⚠ Missing target: {edge.target.boardId}
                            {edge.target.cardId ? ` / ${edge.target.cardId}` : ''}
                          </span>
                        ) : (
                          <button
                            type="button"
                            class="home-button"
                            disabled={!other}
                            onClick={() => other && explore(other, selected.key)}
                          >
                            {other?.title ?? target.boardId}
                          </button>
                        )}
                      </li>
                    );
                  })}
                  {(detailGraph?.unresolvedLinks ?? [])
                    .filter(
                      (link) =>
                        (!scope ||
                          (scope.kind === 'board'
                            ? link.source.boardId === scope.boardId
                            : memoryKey(link.source) === scope.key)) &&
                        keyFor(link.source) === selected.key,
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
        ) : currentCard ? (
          <div class="home-memory-empty-details map-current-actions">
            <button class="home-button" onClick={() => void openMemoryTarget(currentCard)}>
              Open {currentCard.title}
            </button>
            <span>Select a neighbor to trace its connection.</span>
          </div>
        ) : (
          <div class="home-memory-empty-details">
            <h3>{scope ? 'Select a tile to trace its connections' : 'Select a board to explore or open it'}</h3>
            <p class="home-memory-help">Double-click a tile or press Enter to explore. Use Open to go to its canvas.</p>
          </div>
        )}
      </MemoryInspector>
    </main>
  );
}
