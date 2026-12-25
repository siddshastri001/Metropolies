/**
 * Curve generator for the road editor (Expansion 01). OWNER: World agent.
 * Turns CurveParams into the (<= 8) Catmull-Rom control points stored on Road.points.
 *
 * Conventions: angles are radians with x = cx + r·cos(a), z = cz + r·sin(a).
 * A positive `bend` bulges to the right of the start→end direction (normal = (-tz, tx)).
 * A full ring returns 8 distinct points: the road must be built with `closed: true` (see isFullRing).
 */
import type { CurveParams } from '../core/infra';
import { dist2D, sampleSpline } from '../core/geometry';
import type { RoadPoint, Vec2 } from '../core/types';

export const MAX_CURVE_POINTS = 8;
/** Eight points cannot follow more turns than this accurately. */
export const MAX_SPIRAL_TURNS = 1.5;
const TAU = Math.PI * 2;

export function isFullRing(params: CurveParams): boolean {
  return params.kind === 'circle' && Math.abs(params.sweep ?? TAU) >= TAU - 1e-3;
}

const finite = (v: number | undefined, fallback: number): number => (v !== undefined && Number.isFinite(v) ? v : fallback);

function arcPoints(cx: number, cz: number, startRadius: number, endRadius: number, start: number, sweep: number): RoadPoint[] {
  const n = Math.min(MAX_CURVE_POINTS, Math.max(5, Math.ceil(Math.abs(sweep) / (Math.PI / 12)) + 1));
  return Array.from({ length: n }, (_, i) => {
    // Shorter first and last steps offset the end-tangent error of the Catmull-Rom spline.
    const end = 0.75;
    const t = i === 0 ? 0 : i === n - 1 ? 1 : (end + i - 1) / (n - 3 + 2 * end);
    const r = startRadius + (endRadius - startRadius) * t;
    const a = start + sweep * t;
    return { x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r };
  });
}

/** Circular arc from a to b with signed sagitta `bend`. */
function arcBetween(a: Vec2, b: Vec2, bend: number): RoadPoint[] {
  const chord = dist2D(a.x, a.z, b.x, b.z);
  const tx = (b.x - a.x) / chord;
  const tz = (b.z - a.z) / chord;
  const nx = -tz;
  const nz = tx;
  const h = Math.max(-chord * 2, Math.min(chord * 2, bend));
  const radius = (chord * chord) / (8 * Math.abs(h)) + Math.abs(h) / 2;
  const side = Math.sign(h);
  const cx = (a.x + b.x) / 2 + nx * side * (Math.abs(h) - radius);
  const cz = (a.z + b.z) / 2 + nz * side * (Math.abs(h) - radius);
  const start = Math.atan2(a.z - cz, a.x - cx);
  const mid = Math.atan2((a.z + b.z) / 2 + nz * h - cz, (a.x + b.x) / 2 + nx * h - cx);
  const half = (((mid - start) % TAU) + TAU + Math.PI) % TAU - Math.PI;
  const pts = arcPoints(cx, cz, radius, radius, start, half * 2);
  pts[0] = { x: a.x, z: a.z };
  pts[pts.length - 1] = { x: b.x, z: b.z };
  return pts;
}

/** Reduces any polyline/control list to at most `max` points that follow the same spline. */
export function resamplePoints(points: RoadPoint[], max = MAX_CURVE_POINTS): RoadPoint[] {
  if (points.length <= max) return points.map((p) => ({ x: p.x, z: p.z }));
  const dense = sampleSpline(points, false, 2);
  return Array.from({ length: max }, (_, i) => {
    const p = dense[Math.round((i / (max - 1)) * (dense.length - 1))];
    return { x: p.x, z: p.z };
  });
}

/** Returns 2..8 control points. */
export function generateCurve(params: CurveParams): RoadPoint[] {
  const cps = params.controlPoints;
  if ((params.kind === 'spline' || params.kind === 'free') && cps && cps.length >= 2) return resamplePoints(cps);

  const a = params.start ?? cps?.[0] ?? { x: 0, z: 0 };
  const b = params.end ?? cps?.[cps.length - 1] ?? { x: a.x + 100, z: a.z };

  if (params.kind === 'circle' || params.kind === 'spiral') {
    const centre = params.centre ?? a;
    const radius = Math.max(5, finite(params.radius, dist2D(centre.x, centre.z, b.x, b.z)));
    const start = finite(params.startAngle, 0);
    if (params.kind === 'circle') {
      if (isFullRing(params)) {
        return Array.from({ length: 8 }, (_, i) => ({
          x: centre.x + Math.cos(start + (i * TAU) / 8) * radius,
          z: centre.z + Math.sin(start + (i * TAU) / 8) * radius,
        }));
      }
      return arcPoints(centre.x, centre.z, radius, radius, start, finite(params.sweep, TAU / 4));
    }
    const endRadius = Math.max(5, finite(params.endRadius, radius / 2));
    const raw = finite(params.sweep, finite(params.turns, 1) * TAU);
    const limit = MAX_SPIRAL_TURNS * TAU;
    return arcPoints(centre.x, centre.z, radius, endRadius, start, Math.max(-limit, Math.min(limit, raw)));
  }

  const chord = dist2D(a.x, a.z, b.x, b.z);
  const straight = [{ x: a.x, z: a.z }, { x: b.x, z: b.z }];
  if (params.kind === 'straight' || chord < 1) return straight;

  if (params.kind === 'curve') {
    let bend = finite(params.bend, 0);
    if (!bend && params.radius && params.radius > chord / 2) bend = params.radius - Math.sqrt(params.radius ** 2 - (chord / 2) ** 2);
    return Math.abs(bend) < 0.5 ? straight : arcBetween(a, b, bend);
  }
  if (params.kind === 's_curve') {
    const bend = finite(params.bend, chord * 0.15);
    const nx = -(b.z - a.z) / chord;
    const nz = (b.x - a.x) / chord;
    return Array.from({ length: 8 }, (_, i) => {
      const t = i / 7;
      const off = Math.sin(t * TAU) * bend;
      return { x: a.x + (b.x - a.x) * t + nx * off, z: a.z + (b.z - a.z) * t + nz * off };
    });
  }
  return cps && cps.length >= 2 ? resamplePoints(cps) : straight;
}

/**
 * Minimum horizontal radius (m) measured on the sampled spline; Infinity when straight.
 * Heading change is averaged over a window of about 3/4 of a control segment (10..60 m), which is the
 * radius a vehicle experiences and ignores the curvature ripple inherent in Catmull-Rom splines.
 */
export function minCurveRadius(points: RoadPoint[], closed = false): number {
  if (points.length < 3) return Infinity;
  const path = sampleSpline(points, closed, 2);
  if (path.length < 3) return Infinity;
  const length = path[path.length - 1].s;
  const step = length / (path.length - 1);
  const window = Math.max(10, Math.min(60, (length / (closed ? points.length : points.length - 1)) * 0.75));
  const k = Math.max(1, Math.min(path.length - 2, Math.round(window / step)));
  const heading = (i: number): number => Math.atan2(path[i + 1].z - path[i].z, path[i + 1].x - path[i].x);
  let radius = Infinity;
  for (let i = 0; i + k < path.length - 1; i++) {
    let turn = Math.abs(heading(i + k) - heading(i)) % TAU;
    if (turn > Math.PI) turn = TAU - turn;
    if (turn > 1e-4) radius = Math.min(radius, (k * step) / turn);
  }
  return radius > 1e5 ? Infinity : radius;
}
