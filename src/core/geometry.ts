import type { RoadElevation, RoadPoint, Vec2 } from './types';
import { HALF_WORLD, WORLD_SIZE } from './types';

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0 || 1e-9), 0, 1);
  return t * t * (3 - 2 * t);
};
export const dist2D = (ax: number, az: number, bx: number, bz: number): number => Math.hypot(ax - bx, az - bz);
export const clampWorld = (x: number, z: number): Vec2 => ({
  x: clamp(x, -HALF_WORLD + 1, HALF_WORLD - 1),
  z: clamp(z, -HALF_WORLD + 1, HALF_WORLD - 1),
});

/** Shortest signed angular difference from a to b, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function lerpAngle(a: number, b: number, t: number): number {
  return a + angleDelta(a, b) * t;
}

export function formatMoney(millions: number): string {
  const abs = Math.abs(millions);
  const sign = millions < 0 ? '−' : '';
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(2)}B`;
  if (abs >= 100) return `${sign}₹${abs.toFixed(0)}M`;
  if (abs >= 1) return `${sign}₹${abs.toFixed(1)}M`;
  return `${sign}₹${(abs * 1000).toFixed(0)}K`;
}

export function formatNumber(n: number, digits = 0): string {
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/* ------------------------------------------------------------------ */
/* Splines                                                             */
/* ------------------------------------------------------------------ */

export interface PathPoint {
  x: number;
  z: number;
  s: number;
  t: number;
}

function catmullRom(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, u: number): Vec2 {
  const u2 = u * u;
  const u3 = u2 * u;
  // Uniform Catmull-Rom with tension 0.5.
  return {
    x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * u + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3),
    z: 0.5 * (2 * p1.z + (-p0.z + p2.z) * u + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * u2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * u3),
  };
}

/**
 * Sample a smooth path through control points.
 * 2 points => straight line, 3+ points => uniform Catmull-Rom spline.
 * The returned samples are evenly spaced by arc length and include both endpoints.
 */
export function sampleSpline(points: RoadPoint[], closed: boolean, spacing: number): PathPoint[] {
  const cleaned: RoadPoint[] = [];
  for (const p of points) {
    const last = cleaned[cleaned.length - 1];
    if (!last || dist2D(last.x, last.z, p.x, p.z) > 0.05) cleaned.push({ x: p.x, z: p.z });
  }
  if (closed && cleaned.length > 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (dist2D(first.x, first.z, last.x, last.z) < 0.05) cleaned.pop();
  }
  if (cleaned.length < 2) {
    return cleaned.length === 1 ? [{ ...cleaned[0], s: 0, t: 0 }] : [];
  }
  const n = cleaned.length;
  const dense: { x: number; z: number }[] = [];
  const segCount = closed ? n : n - 1;
  const get = (i: number): Vec2 => {
    if (closed) return cleaned[((i % n) + n) % n];
    if (i < 0) return { x: 2 * cleaned[0].x - cleaned[1].x, z: 2 * cleaned[0].z - cleaned[1].z };
    if (i >= n) return { x: 2 * cleaned[n - 1].x - cleaned[n - 2].x, z: 2 * cleaned[n - 1].z - cleaned[n - 2].z };
    return cleaned[i];
  };
  const sub = 14;
  for (let seg = 0; seg < segCount; seg++) {
    const p0 = get(seg - 1);
    const p1 = get(seg);
    const p2 = get(seg + 1);
    const p3 = get(seg + 2);
    for (let k = 0; k < sub; k++) dense.push(catmullRom(p0, p1, p2, p3, k / sub));
  }
  if (closed) dense.push({ x: get(0).x, z: get(0).z });
  else dense.push({ x: cleaned[n - 1].x, z: cleaned[n - 1].z });

  // Arc-length table.
  const cum: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    cum.push(cum[i - 1] + dist2D(dense[i - 1].x, dense[i - 1].z, dense[i].x, dense[i].z));
  }
  const total = cum[cum.length - 1];
  if (total < 0.01) return [{ x: dense[0].x, z: dense[0].z, s: 0, t: 0 }];

  const step = Math.max(0.5, spacing);
  const count = Math.max(1, Math.round(total / step));
  const out: PathPoint[] = [];
  let cursor = 0;
  for (let k = 0; k <= count; k++) {
    const target = (total * k) / count;
    while (cursor < dense.length - 2 && cum[cursor + 1] < target) cursor++;
    const segLen = cum[cursor + 1] - cum[cursor] || 1e-9;
    const f = clamp((target - cum[cursor]) / segLen, 0, 1);
    out.push({
      x: lerp(dense[cursor].x, dense[cursor + 1].x, f),
      z: lerp(dense[cursor].z, dense[cursor + 1].z, f),
      s: target,
      t: target / total,
    });
  }
  return out;
}

export function splineLength(points: RoadPoint[], closed = false): number {
  const s = sampleSpline(points, closed, 5);
  return s.length ? s[s.length - 1].s : 0;
}

/* ------------------------------------------------------------------ */
/* Road path sampling (3D)                                             */
/* ------------------------------------------------------------------ */

export interface RoadLike {
  points: RoadPoint[];
  closed?: boolean;
  elevation?: RoadElevation;
  heightOffset?: number;
  /** Optional per control point offsets added on top of the profile (vertical curves, ramps). */
  elevations?: number[];
  /** A `kind: 'tunnel'` structure bores a chord between the portals instead of following the terrain. */
  structure?: { kind: string };
}

export interface RoadSample {
  x: number;
  y: number;
  z: number;
  /** Unit tangent in XZ. */
  tx: number;
  tz: number;
  /** Unit right-hand normal in XZ (pointing to the right of travel direction). */
  nx: number;
  nz: number;
  /** Distance along road in metres from the first control point. */
  s: number;
  /** Normalized 0..1 progress along the road. */
  t: number;
  /** Total road length in metres. */
  length: number;
}

/** Monotone cubic (no overshoot) interpolation of per-control-point offsets over arc length. */
function elevationProfile(road: RoadLike, path: PathPoint[]): ((s: number) => number) | null {
  const values = road.elevations;
  if (!values || values.length !== road.points.length || !values.some((v) => v !== 0)) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  let cursor = 0;
  road.points.forEach((p, i) => {
    let best = cursor;
    let bestDist = Infinity;
    for (let j = cursor; j < path.length; j++) {
      const d = dist2D(p.x, p.z, path[j].x, path[j].z);
      if (d < bestDist - 1e-6) {
        bestDist = d;
        best = j;
      }
      if (bestDist < 1 && d > bestDist + 8) break;
    }
    cursor = best;
    const at = i === road.points.length - 1 && !road.closed ? path[path.length - 1].s : path[best].s;
    if (!xs.length || at > xs[xs.length - 1] + 1e-6) {
      xs.push(at);
      ys.push(Number.isFinite(values[i]) ? values[i] : 0);
    }
  });
  if (road.closed && path[path.length - 1].s > xs[xs.length - 1]) {
    xs.push(path[path.length - 1].s);
    ys.push(ys[0]);
  }
  const n = xs.length;
  if (n < 2) return () => ys[0] ?? 0;
  const delta = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i]));
  const slope = xs.map((_, i) => {
    if (i === 0) return delta[0];
    if (i === n - 1) return delta[n - 2];
    const a = delta[i - 1];
    const b = delta[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (s) => {
    let i = 0;
    while (i < n - 2 && s > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = clamp((s - xs[i]) / h, 0, 1);
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * slope[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * slope[i + 1];
  };
}

/**
 * Full 3D road centreline, including elevation profile for ground, bridge and tunnel roads.
 * `terrainAt(x,z)` returns the terrain height in metres.
 */
export function sampleRoadPath(
  road: RoadLike,
  terrainAt: (x: number, z: number) => number,
  spacing = 3,
): RoadSample[] {
  const flat = sampleSpline(road.points, !!road.closed, spacing);
  const length = flat.length ? flat[flat.length - 1].s : 0;
  if (!flat.length) return [];
  const elev: RoadElevation = road.elevation ?? 'ground';
  const offset = road.heightOffset ?? 0;
  const y0 = terrainAt(flat[0].x, flat[0].z);
  const y1 = terrainAt(flat[flat.length - 1].x, flat[flat.length - 1].z);
  const arch = elev === 'bridge' ? Math.min(2.2, length * 0.006) : 0;
  const ramp = Math.min(14, length * 0.12);
  const extra = elevationProfile(road, flat);
  const bored = elev === 'tunnel' && road.structure?.kind === 'tunnel';
  const boreRamp = Math.min(length * 0.45, Math.max(4, offset) * 50);
  const samples: RoadSample[] = [];
  for (let i = 0; i < flat.length; i++) {
    const p = flat[i];
    const prev = flat[Math.max(0, i - 1)];
    const next = flat[Math.min(flat.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const dl = Math.hypot(dx, dz) || 1;
    const tx = dx / dl;
    const tz = dz / dl;
    const ground = terrainAt(p.x, p.z);
    let y: number;
    if (elev === 'bridge' && extra) {
      y = lerp(y0, y1, p.t) + offset + extra(p.s) + 0.15;
    } else if (elev === 'bridge') {
      // Ramp the deck up from / down to ground level at both ends so it meets joining ground roads.
      const lift = Math.max(1.2, offset);
      const edge = Math.min(p.s, length - p.s);
      // Engineered roads (with a `structure`) get approach ramps of a drivable gradient (about 3% when long enough).
      const approach = road.structure ? Math.min(length * 0.45, lift * 50) : Math.min(48, length * 0.3);
      const blend = smoothstep(0, Math.max(1, approach), edge);
      y = lerp(y0, y1, p.t) + 0.15 + blend * (lift + Math.sin(Math.PI * p.t) * arch);
    } else if (bored) {
      const depth = Math.max(4, offset);
      const blend = smoothstep(0, Math.max(1, boreRamp), Math.min(p.s, Math.max(0, length - p.s)));
      y = Math.min(lerp(y0, y1, p.t) - depth * blend, ground - depth * blend) + (extra?.(p.s) ?? 0) + 0.15;
    } else if (elev === 'tunnel') {
      const depth = Math.max(4, offset);
      const sEdge = Math.min(p.s, Math.max(0, length - p.s));
      const blend = smoothstep(0, Math.max(1, ramp), sEdge);
      y = ground - depth * blend + (extra?.(p.s) ?? 0) + 0.15;
    } else {
      y = ground + (extra?.(p.s) ?? 0) + 0.15;
    }
    samples.push({
      x: p.x,
      y,
      z: p.z,
      tx,
      tz,
      nx: -tz, // right-hand side when looking along tangent in XZ (x east, z south)
      nz: tx,
      s: p.s,
      t: p.t,
      length,
    });
  }
  return samples;
}

/** Position + tangent at a normalized distance t (0..1) along a sampled road. */
export function sampleRoadAtParam(samples: RoadSample[], t: number): RoadSample | null {
  if (!samples.length) return null;
  const idx = clamp(t, 0, 1) * (samples.length - 1);
  const i0 = Math.floor(idx);
  const i1 = Math.min(samples.length - 1, i0 + 1);
  const f = idx - i0;
  const a = samples[i0];
  const b = samples[i1];
  let tx = lerp(a.tx, b.tx, f);
  let tz = lerp(a.tz, b.tz, f);
  const l = Math.hypot(tx, tz) || 1;
  tx /= l;
  tz /= l;
  return {
    x: lerp(a.x, b.x, f),
    y: lerp(a.y, b.y, f),
    z: lerp(a.z, b.z, f),
    tx,
    tz,
    nx: -tz,
    nz: tx,
    s: lerp(a.s, b.s, f),
    t: clamp(t, 0, 1),
    length: samples[0].length,
  };
}

/* ------------------------------------------------------------------ */
/* Polygons & distances                                                */
/* ------------------------------------------------------------------ */

export function pointInPolygon(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polygonArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j].x + poly[i].x) * (poly[j].z - poly[i].z);
  }
  return Math.abs(a / 2);
}

export function polygonCentroid(poly: Vec2[]): Vec2 {
  if (!poly.length) return { x: 0, z: 0 };
  let x = 0;
  let z = 0;
  for (const p of poly) {
    x += p.x;
    z += p.z;
  }
  return { x: x / poly.length, z: z / poly.length };
}

export function distanceToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { dist: number; t: number; x: number; z: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz || 1e-9;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  const x = ax + dx * t;
  const z = az + dz * t;
  return { dist: Math.hypot(px - x, pz - z), t, x, z };
}

export function distanceToPolyline(px: number, pz: number, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distanceToSegment(px, pz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z).dist;
    if (d < best) best = d;
  }
  return best;
}

/** Rotate a local (x,z) offset around the origin by a Y-rotation (radians). */
export function rotateY(lx: number, lz: number, angle: number): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: lx * c + lz * s, z: -lx * s + lz * c };
}

/** Axis-aligned bounding box of a rotated rectangle footprint. */
export function footprintAABB(x: number, z: number, width: number, depth: number, rotation: number): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const hw = width / 2;
  const hd = depth / 2;
  const corners = [
    rotateY(-hw, -hd, rotation),
    rotateY(hw, -hd, rotation),
    rotateY(hw, hd, rotation),
    rotateY(-hw, hd, rotation),
  ];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, x + c.x);
    maxX = Math.max(maxX, x + c.x);
    minZ = Math.min(minZ, z + c.z);
    maxZ = Math.max(maxZ, z + c.z);
  }
  return { minX, maxX, minZ, maxZ };
}

export function pointInRotatedRect(px: number, pz: number, cx: number, cz: number, width: number, depth: number, rotation: number): boolean {
  // Inverse rotation.
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const dx = px - cx;
  const dz = pz - cz;
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.abs(lx) <= width / 2 && Math.abs(lz) <= depth / 2;
}

/** Deterministic string hash (FNV-1a) -> uint32. */
export function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Convert world X/Z to the edge coordinates used by the terrain grid. */
export function worldToTerrain(x: number, z: number, res: number): { fx: number; fz: number; x: number; z: number } {
  const half = WORLD_SIZE / 2;
  const fx = clamp(((x + half) / WORLD_SIZE) * (res - 1), 0, res - 1);
  const fz = clamp(((z + half) / WORLD_SIZE) * (res - 1), 0, res - 1);
  return { fx, fz, x, z };
}

/** World-space centre of planning grid cell (cx, cz). */
export function cellCenter(cx: number, cz: number): Vec2 {
  return { x: -HALF_WORLD + (cx + 0.5) * 10, z: -HALF_WORLD + (cz + 0.5) * 10 };
}

export function worldToCell(x: number, z: number): { cx: number; cz: number } {
  return {
    cx: clamp(Math.floor((x + HALF_WORLD) / 10), 0, 499),
    cz: clamp(Math.floor((z + HALF_WORLD) / 10), 0, 499),
  };
}
