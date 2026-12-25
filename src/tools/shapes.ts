/** Turns clicks into `CurveParams` for the world curve generator. Pure; no DOM. */
import type { CurveKind, CurveParams } from '../core/infra';
import type { RoadPoint, Vec2 } from '../core/types';
import { dist2D, sampleSpline } from '../core/geometry';
import { generateCurve, isFullRing, MAX_SPIRAL_TURNS } from '../world/curves';

export const SHAPES: { id: CurveKind; label: string; clicks: number; hint: string }[] = [
  { id: 'straight', label: 'Straight', clicks: 2, hint: 'Click start, then end.' },
  { id: 'curve', label: 'Curve', clicks: 3, hint: 'Click start, end, then the side to bend towards.' },
  { id: 's_curve', label: 'S-curve', clicks: 3, hint: 'Click start, end, then set the swing.' },
  { id: 'circle', label: 'Circle', clicks: 2, hint: 'Click the centre, then a point on the rim.' },
  { id: 'spiral', label: 'Spiral', clicks: 2, hint: 'Click the centre, then the outer radius.' },
  { id: 'spline', label: 'Spline', clicks: 8, hint: 'Click up to 8 points; Enter or double-click finishes.' },
  { id: 'free', label: 'Free', clicks: 8, hint: 'Click up to 8 points; Enter or double-click finishes.' },
];

export { MAX_SPIRAL_TURNS };

export const shapeDef = (kind: CurveKind) => SHAPES.find((s) => s.id === kind) ?? SHAPES[0];
export const isFreeShape = (kind: CurveKind) => kind === 'spline' || kind === 'free';

export interface ShapeOptions {
  sweepDeg: number;
  turns: number;
  endRadius: number;
}

export interface Alignment {
  points: RoadPoint[];
  params: CurveParams;
  closed: boolean;
  error?: string;
}

/** Signed distance of p from the line a->b, positive on the right-hand side. */
export function sideOffset(a: Vec2, b: Vec2, p: Vec2): number {
  const len = dist2D(a.x, a.z, b.x, b.z) || 1;
  return ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / len;
}

export function paramsFor(kind: CurveKind, pts: Vec2[], o: ShapeOptions): CurveParams | null {
  const [a, b, c] = pts;
  if (!a || !b) return null;
  if (isFreeShape(kind)) return { kind, controlPoints: pts.slice(0, 8) };
  if (kind === 'circle' || kind === 'spiral') {
    const radius = dist2D(a.x, a.z, b.x, b.z);
    if (radius < 4) return null;
    const startAngle = Math.atan2(b.z - a.z, b.x - a.x);
    if (kind === 'circle') return { kind, centre: a, radius, startAngle, sweep: (o.sweepDeg * Math.PI) / 180 };
    return { kind, centre: a, radius, startAngle, endRadius: o.endRadius, turns: o.turns, sweep: o.turns * Math.PI * 2 };
  }
  if (kind === 'straight' || !c) return { kind: 'straight', start: a, end: b };
  return { kind, start: a, end: b, bend: sideOffset(a, b, c) };
}

/** Run the generator and reject output that does not correspond to what was clicked. */
export function buildAlignment(kind: CurveKind, pts: Vec2[], o: ShapeOptions): Alignment | null {
  let params = paramsFor(kind, pts, o);
  if (!params) return null;
  let points = generateCurve(params);
  // Whatever sign convention the generator uses, the bend must go towards the click.
  if (params.kind === 'curve' && params.bend && points.length > 2 && params.start && params.end) {
    const mid = sampleSpline(points, false, 2);
    const m = mid[Math.floor(mid.length / 2)];
    if (m && sideOffset(params.start, params.end, m) * params.bend < 0) {
      params = { ...params, bend: -params.bend };
      points = generateCurve(params);
    }
  }
  if (points.length < 2) return { points: [], params, closed: false, error: 'This shape produced no alignment.' };
  if ((params.kind === 'circle' || params.kind === 'spiral') && params.centre && params.radius) {
    const d = dist2D(points[0].x, points[0].z, params.centre.x, params.centre.z);
    if (Math.abs(d - params.radius) > params.radius * 0.35 + 2) {
      return { points: [], params, closed: false, error: 'The curve generator does not support this shape yet.' };
    }
  }
  // A full ring comes back as distinct points and must be built closed.
  let closed = isFullRing(params);
  if (!closed && points.length > 3) {
    const first = points[0];
    const last = points[points.length - 1];
    if (dist2D(first.x, first.z, last.x, last.z) < 1) {
      points = points.slice(0, -1);
      closed = true;
    }
  }
  return { points, params, closed };
}

/** Index at which a new control point should be inserted to lie between its neighbours. */
export function insertionIndex(points: RoadPoint[], p: Vec2): number {
  let best = 1;
  let bd = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const d = dist2D(p.x, p.z, a.x + dx * t, a.z + dz * t);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/** Keep a per-point list the same length as the control points. */
export function fitElevations(values: number[], length: number): number[] {
  return Array.from({ length }, (_, i) => values[i] ?? 0);
}
