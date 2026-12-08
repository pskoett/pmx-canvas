import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { relationshipGroups } from './graph-model';
import type { Point } from './memory-layout';

type Link = { from: string; to: string; id: string; edges: readonly unknown[] };
type Props = {
  groups: ReturnType<typeof relationshipGroups>;
  links: Link[];
  view: { camera: Point & { scale: number }; offsets: Map<string, Point> };
  selected?: string;
  onActivate: (key?: string) => void;
  width: number;
};

/** All groups share a coordinate space. Authored board-pair links, including
 * bridges, are springs; a weaker anchor preserves the initial community shape. */
export function GraphConstellation({ groups, links, selected, onActivate, width, view }: Props) {
  const columns = Math.min(
    groups.length || 1,
    width < 560 ? 2 : Math.max(2, Math.ceil(Math.sqrt(groups.length * 1.45))),
  );
  const rows = Math.max(1, Math.ceil(groups.length / columns));
  const anchors = useMemo(() => {
    const result = new Map<string, Point>();
    groups.forEach((g, i) => {
      const row = Math.floor(i / columns),
        col = i % columns;
      const cx = 132 + col * 252 + (row % 2) * 30,
        cy = 96 + row * 208 + (col % 2) * 29;
      g.members.forEach((n, j) => {
        const angle = (2 * Math.PI * (j - 1)) / Math.max(1, g.members.length - 1) + i * 0.61;
        result.set(n.key, j === 0 ? { x: cx, y: cy } : { x: cx + 82 * Math.cos(angle), y: cy + 49 * Math.sin(angle) });
      });
    });
    return result;
  }, [columns, groups]);
  const [hover, setHover] = useState<string | null>(null);
  const [tapPreview, setTapPreview] = useState<string>();
  const [camera, setCamera] = useState(view.camera);
  useEffect(() => {
    view.camera = camera;
  }, [camera, view]);
  const [, redraw] = useState(0);
  const svg = useRef<SVGSVGElement>(null);
  const offsets = view.offsets;
  const raf = useRef(0);
  const gesture = useRef<{ key?: string; start: Point; origin: Point; id: number; moved: boolean } | null>(null);
  const pinned = useRef<string>();
  const touchOpen = useRef<string>();
  const local = (x: number, y: number) => new DOMPoint(x, y).matrixTransform(svg.current!.getScreenCTM()!.inverse());
  const position = (key: string) => {
    const p = anchors.get(key)!,
      d = offsets.get(key);
    return { x: p.x + (d?.x ?? 0), y: p.y + (d?.y ?? 0) };
  };
  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      gesture.current = null;
    },
    [anchors],
  );
  const relax = () => {
    if (raf.current) return;
    // Relax displacement rather than absolute positions, so unrelated components stay still.
    const step = () => {
      const force = new Map<string, Point>();
      const add = (k: string, x: number, y: number) => {
        const f = force.get(k) ?? { x: 0, y: 0 };
        f.x += x;
        f.y += y;
        force.set(k, f);
      };
      for (const l of links) {
        const a = offsets.get(l.from),
          b = offsets.get(l.to);
        if (!a && !b) continue;
        const dx = (a?.x ?? 0) - (b?.x ?? 0),
          dy = (a?.y ?? 0) - (b?.y ?? 0);
        add(l.from, -dx, -dy);
        add(l.to, dx, dy);
      }
      let moving = false;
      for (const [k, f] of force) {
        if (k === pinned.current) continue;
        const d = offsets.get(k) ?? { x: 0, y: 0 };
        const degree = links.filter((l) => l.from === k || l.to === k).length;
        const dx = (f.x * 0.24) / degree - d.x * 0.045,
          dy = (f.y * 0.24) / degree - d.y * 0.045;
        if (Math.abs(dx) + Math.abs(dy) < 0.06) continue;
        offsets.set(k, { x: d.x + dx, y: d.y + dy });
        moving = true;
      }
      redraw((v) => v + 1);
      raf.current = moving ? requestAnimationFrame(step) : 0;
    };
    raf.current = requestAnimationFrame(step);
  };
  const shown = hover ?? tapPreview ?? selected;
  const node = groups.flatMap((g) => g.members).find((n) => n.key === shown);
  const owner = new Map(groups.flatMap((g) => g.members.map((n) => [n.key, g.id] as const)));
  const zoom = (scale: number, p: Point) =>
    setCamera((c) => {
      const next = Math.max(0.4, Math.min(4, scale));
      return { scale: next, x: p.x - ((p.x - c.x) * next) / c.scale, y: p.y - ((p.y - c.y) * next) / c.scale };
    });
  return (
    <section class="graph-constellation" aria-label="Relationship groups" onPointerDown={(e) => e.stopPropagation()}>
      <header>
        <h2>Relationship groups</h2>
        <span class="atlas-orb-caption">
          {node
            ? `${node.title} · ${node.folder || 'Unfiled'}${shown === tapPreview ? ' · Tap again to explore' : ''}`
            : window.matchMedia('(pointer: coarse)').matches
              ? 'Tap a board to preview its links. Tap it again to explore. Drag to rearrange.'
              : 'Hover to preview links. Click a board to explore its cards. Drag to rearrange.'}
        </span>
      </header>
      {!groups.length && <p>No relationships match the current filters.</p>}
      <svg
        ref={svg}
        viewBox={`0 0 ${columns * 252 + 48} ${rows * 208 + 48}`}
        role="group"
        aria-label="Live board clusters"
        onWheel={(e) => {
          e.preventDefault();
          zoom(camera.scale * Math.exp(-e.deltaY * 0.0015), local(e.clientX, e.clientY));
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          touchOpen.current = undefined;
          const key = (e.target as Element).closest('[data-orb]')?.getAttribute('data-orb') ?? undefined;
          gesture.current = {
            key,
            start: local(e.clientX, e.clientY),
            origin: key ? (offsets.get(key) ?? { x: 0, y: 0 }) : camera,
            id: e.pointerId,
            moved: false,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = gesture.current;
          if (!d || d.id !== e.pointerId) return;
          const p = local(e.clientX, e.clientY),
            dx = p.x - d.start.x,
            dy = p.y - d.start.y;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          d.moved = true;
          setTapPreview(undefined);
          if (d.key) {
            pinned.current = d.key;
            setHover(d.key);
            offsets.set(d.key, { x: d.origin.x + dx / camera.scale, y: d.origin.y + dy / camera.scale });
            relax();
            redraw((v) => v + 1);
          } else setCamera({ ...camera, x: d.origin.x + dx, y: d.origin.y + dy });
        }}
        onPointerUp={(e) => {
          const d = gesture.current;
          if (d?.id !== e.pointerId) return;
          if (!d.moved) {
            if (e.pointerType === 'touch' && d.key) {
              if (d.key === tapPreview) touchOpen.current = d.key;
              else setTapPreview(d.key);
            } else {
              setTapPreview(undefined);
              onActivate(d.key);
            }
          }
          gesture.current = null;
          setHover(null);
        }}
        onClick={() => {
          // Wait for the touch-generated click before replacing the SVG, or it can hit the next scene.
          const key = touchOpen.current;
          touchOpen.current = undefined;
          if (key) onActivate(key);
        }}
        onPointerCancel={() => {
          gesture.current = null;
          setTapPreview(undefined);
          setHover(null);
        }}
      >
        <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.scale})`}>
          {links.map((l) => {
            const a = position(l.from),
              b = position(l.to),
              incident = l.from === shown || l.to === shown;
            return (
              <line
                key={l.id}
                class={`${owner.get(l.from) === owner.get(l.to) ? 'within' : 'bridge'} ${shown ? (incident ? 'lit' : 'muted') : ''}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
              />
            );
          })}
          {groups.map((g) => {
            const center = position(g.members[0].key);
            return (
              <g key={g.id}>
                <text class="cluster-name" x={center.x} y={center.y + 78}>
                  {g.members[0].title}
                </text>
                {g.members.map((n, j) => {
                  const p = position(n.key);
                  return (
                    <g
                      key={n.key}
                      class={`atlas-orb${shown === n.key ? ' active' : ''}`}
                      role="button"
                      tabindex={0}
                      data-orb={n.key}
                      aria-label={`Explore ${n.title} (${n.folder || 'Unfiled'})`}
                      transform={`translate(${p.x} ${p.y})`}
                      onPointerEnter={(e) => {
                        if (e.pointerType !== 'touch' && !gesture.current) setHover(n.key);
                      }}
                      onPointerLeave={() => {
                        if (!gesture.current) setHover(null);
                      }}
                      onFocus={() => setHover(n.key)}
                      onBlur={() => setHover(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onActivate(n.key);
                        }
                      }}
                    >
                      <g data-graph-anchor={n.key} transform={`scale(${j === 0 ? 0.77 : 0.43})`} aria-hidden="true">
                        <use href="#constellation-crystal" />
                        {j === 0 && (
                          <path
                            d="M0 -17 2 -2 0 16 M-14 -7 2 -2 14 -6"
                            fill="none"
                            stroke="var(--crystal-ridge)"
                            opacity=".7"
                            stroke-width=".6"
                          />
                        )}
                      </g>
                      <circle class="orb-hit" r={j === 0 ? 16 : 10} />
                    </g>
                  );
                })}
              </g>
            );
          })}
        </g>
      </svg>
      <button
        class="home-button constellation-fit"
        type="button"
        onClick={() => {
          setCamera({ x: 0, y: 0, scale: 1 });
          offsets.clear();
          setTapPreview(undefined);
          pinned.current = undefined;
          redraw((v) => v + 1);
        }}
      >
        Reset view
      </button>
    </section>
  );
}
