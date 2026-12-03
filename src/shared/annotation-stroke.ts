type Point = { x: number; y: number };

// Bisect the incoming/outgoing directions, independent of the distance between samples.
// At a sharp reversal (the point of an arrowhead) keep a corner rather than making a loop.
function tangent(a: Point, b: Point, c: Point): Point {
  const ab = Math.hypot(b.x - a.x, b.y - a.y),
    bc = Math.hypot(c.x - b.x, c.y - b.y);
  if (!ab || !bc) return { x: 0, y: 0 };
  const x = (b.x - a.x) / ab + (c.x - b.x) / bc,
    y = (b.y - a.y) / ab + (c.y - b.y) / bc;
  return x * x + y * y < 1 ? { x: 0, y: 0 } : { x: x / 2, y: y / 2 };
}

function* segments(points: Point[], first = 1, end = points.length) {
  for (let i = first; i < end; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const t = tangent(points[i - 2] ?? a, a, b),
      u = tangent(a, b, points[i + 1] ?? b);
    const d = Math.hypot(a.x - b.x, a.y - b.y) / 3;
    yield { a, b, c: { x: a.x + d * t.x, y: a.y + d * t.y }, e: { x: b.x - d * u.x, y: b.y - d * u.y } };
  }
}

export function annotationPath(points: Point[], first = 0, end = points.length) {
  if (!points.length) return '';
  let path = first === 0 ? `M ${points[0]!.x} ${points[0]!.y}` : '';
  for (const { a, b, c, e } of segments(points, Math.max(1, first), end)) {
    path +=
      c.x === a.x && c.y === a.y && e.x === b.x && e.y === b.y
        ? ` L ${b.x} ${b.y}`
        : ` C ${c.x} ${c.y} ${e.x} ${e.y} ${b.x} ${b.y}`;
  }
  return path;
}

/** Sample the same curve for cursor playback without sending the entire original stroke. */
export function strokeTrail(points: Point[]): Point[] {
  if (points.length < 2) return points;
  const result = [points[0]!];
  let i = 0;
  const steps = Math.min(64, 8 * (points.length - 1));
  for (const { a, b, c, e } of segments(points)) {
    i++;
    while (result.length <= steps && result.length * (points.length - 1) <= i * steps) {
      const t = (result.length * (points.length - 1)) / steps - (i - 1),
        s = 1 - t;
      result.push({
        x: s ** 3 * a.x + 3 * s * s * t * c.x + 3 * s * t * t * e.x + t ** 3 * b.x,
        y: s ** 3 * a.y + 3 * s * s * t * c.y + 3 * s * t * t * e.y + t ** 3 * b.y,
      });
    }
  }
  return result;
}
