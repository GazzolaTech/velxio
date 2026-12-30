/** How a wire let loose is drawn: its line stops short of the pin at its end. */
import type { Wire } from '../../types/wire';
import { drawnPoints } from '../../utils/wireUtils';

interface Point {
  x: number;
  y: number;
}

/** How far from its pin a loose end is left. */
const GAP = 22;

const lengthOf = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** The corners of a loose wire: as it was, less its last stretch. A short wire
 *  keeps half of itself. */
export function looseWirePoints(wire: Wire): Point[] {
  const pts = drawnPoints(wire.start, wire.waypoints, wire.end);
  const total = pts.slice(1).reduce((sum, p, i) => sum + lengthOf(pts[i]!, p), 0);
  let cut = Math.min(GAP, total / 2);
  while (pts.length > 1) {
    const end = pts[pts.length - 1]!;
    const prev = pts[pts.length - 2]!;
    const length = lengthOf(prev, end);
    if (length > cut) {
      const t = cut / length;
      pts[pts.length - 1] = { x: end.x + (prev.x - end.x) * t, y: end.y + (prev.y - end.y) * t };
      break;
    }
    cut -= length;
    pts.pop();
  }
  return pts.map(({ x, y }) => ({ x, y }));
}

/** Where its tag goes: the middle of its longest straight stretch. */
export function looseWireTagAt(wire: Wire): Point {
  const pts = looseWirePoints(wire);
  let at = pts[0]!;
  let longest = -1;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1]!, pts[i]!];
    const length = lengthOf(a, b);
    if (length <= longest) continue;
    longest = length;
    at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  return at;
}
