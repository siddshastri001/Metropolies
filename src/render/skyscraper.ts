/** Parametric skyscrapers from a SkyscraperSpec. Meshes are local to the tower (y = 0 at grade) and built by a resumable generator. */
import { clamp, lerp } from '../core/geometry';
import type { FacadeKind, SkyscraperSpec } from '../core/infra';
import type { Building, RGB } from '../core/types';
import type { BuildingSinks } from './buildingKit';
import { triangulate } from './flat';
import type { PropKind } from './instances';
import { hash2 } from './math';
import { MAT, WIN, type MeshBuilder } from './MeshBuilder';

export type Pt = [number, number];
export interface TowerOptions { foundation: number; /** 0..1 construction progress, 1 = complete. */ progress: number; seed: number; detail: number }

const num = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
const rgb = (c: unknown, d: RGB): RGB => (Array.isArray(c) && c.length >= 3 && c.every((v) => Number.isFinite(v)) ? [clamp(c[0], 0, 255), clamp(c[1], 0, 255), clamp(c[2], 0, 255)] : d);
const mul = (c: RGB, k: number): RGB => [Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k)];

/** Clamp a possibly partial or hostile spec into buildable ranges. */
export function sanitizeSpec(s: SkyscraperSpec): SkyscraperSpec {
  const floors = Math.round(num(s.floors, 30, 1, 260));
  return {
    ...s, floors, floorHeight: num(s.floorHeight, 3.6, 2.4, 8), width: num(s.width, 40, 6, 220), depth: num(s.depth, 40, 6, 220), taper: num(s.taper, 0, 0, 1), twist: num(s.twist, 0, -720, 720),
    podiumFloors: Math.round(num(s.podiumFloors, 0, 0, Math.max(0, Math.min(16, floors - 2)))), windowDensity: num(s.windowDensity, 0.7, 0.2, 1), entrances: Math.round(num(s.entrances, 2, 0, 8)),
    colour: rgb(s.colour, [190, 200, 210]), accent: rgb(s.accent, [70, 84, 110]), glassTint: rgb(s.glassTint, [120, 170, 200]), extras: Array.isArray(s.extras) ? s.extras : [], parkingFloors: Math.round(num(s.parkingFloors, 0, 0, 12)),
  };
}

/** Plan outline centred on the origin, spanning w x d. */
export function footprint(shape: SkyscraperSpec['footprint'], w: number, d: number): Pt[] {
  const x = w / 2, z = d / 2, ring = (n: number, o = 0): Pt[] => Array.from({ length: n }, (_, i) => { const a = ((i + o) / n) * Math.PI * 2; return [Math.cos(a) * x, Math.sin(a) * z]; });
  switch (shape) {
    case 'l_shape': return [[-x, -z], [x, -z], [x, -z + d * 0.45], [-x + w * 0.45, -z + d * 0.45], [-x + w * 0.45, z], [-x, z]];
    case 'u_shape': return [[-x, -z], [x, -z], [x, z], [x - w * 0.32, z], [x - w * 0.32, -z + d * 0.4], [-x + w * 0.32, -z + d * 0.4], [-x + w * 0.32, z], [-x, z]];
    case 'circle': return ring(28);
    case 'triangle': { const c = 0.12; return [[-x + w * c, -z], [x - w * c, -z], [x - w * c * 0.35, -z + d * c], [w * c * 0.6, z], [-w * c * 0.6, z], [-x + w * c * 0.35, -z + d * c]]; }
    case 'hexagon': return ring(6);
    case 'cross': { const a = x * 0.42, b = z * 0.42; return [[-a, -z], [a, -z], [a, -b], [x, -b], [x, b], [a, b], [a, z], [-a, z], [-a, b], [-x, b], [-x, -b], [-a, -b]]; }
    case 'twisted': { const c = 0.18; return [[-x + w * c, -z], [x - w * c, -z], [x, -z + d * c], [x, z - d * c], [x - w * c, z], [-x + w * c, z], [-x, z - d * c], [-x, -z + d * c]]; }
    default: return [[-x, -z], [x, -z], [x, z], [-x, z]];
  }
}
export const place = (pts: Pt[], k: number, a: number): Pt[] => { const c = Math.cos(a) * k, s = Math.sin(a) * k; return pts.map(([x, z]) => [x * c + z * s, -x * s + z * c]); };

/** Scale and rotation of the plan at shaft fraction t (0 = shaft base, 1 = roof). */
export function shaftAt(s: SkyscraperSpec, t: number): { k: number; a: number } {
  const twist = s.footprint === 'twisted' && Math.abs(s.twist) < 1 ? 75 : s.twist;
  let k = 1 - s.taper * 0.92 * t;
  if (s.facade === 'terraced') k = Math.min(k, 1 - 0.34 * (Math.floor(t * 5) / 5));
  return { k: Math.max(0.05, k), a: (twist * t * Math.PI) / 180 };
}
const SHAFT_IN = 0.8;

const FACADE: Record<FacadeKind, { win: number; bay: number; glass: boolean }> = {
  glass_curtain: { win: WIN.Curtain, bay: 3, glass: true }, glass_stripes: { win: WIN.Ribbon, bay: 3.2, glass: false }, concrete_grid: { win: WIN.Grid, bay: 3.4, glass: false }, stone_cladding: { win: WIN.Punched, bay: 3.1, glass: false },
  brick: { win: WIN.Brick, bay: 3, glass: false }, metal_panels: { win: WIN.Fins, bay: 2.6, glass: false }, double_skin: { win: WIN.DoubleSkin, bay: 3, glass: true }, terraced: { win: WIN.Balcony, bay: 3.6, glass: false },
};
export const facadeCode = (win: number, density: number): number => win | (clamp(Math.round(density * 15), 1, 15) << 4);

/** Overall height including crown, for silhouettes and culling. */
export function towerHeight(raw: SkyscraperSpec): number {
  const s = sanitizeSpec(raw), H = s.floors * s.floorHeight, r = s.roof, m = Math.min(s.width, s.depth) * shaftAt(s, 1).k;
  return H + (r === 'spire' ? clamp(H * 0.22, 8, 160) : r === 'crown' || r === 'lattice' ? clamp(H * 0.06, 4, 26) : r === 'pyramid' ? clamp(m * 0.8, 3, 60) : r === 'dome' ? m * 0.36 : r === 'slanted' ? clamp(m * 0.4, 3, 30) : r === 'stepped' ? clamp(H * 0.08, 5, 36) : 5);
}
export type Silhouette = 'box' | 'cyl' | 'taper';
export const silhouetteOf = (s: SkyscraperSpec): Silhouette => (s.taper > 0.35 ? 'taper' : s.footprint === 'circle' || s.footprint === 'hexagon' ? 'cyl' : 'box');

/** Mesh cache key: identical designs share one mesh whatever their position. */
export const towerKey = (s: SkyscraperSpec, o: TowerOptions): string => JSON.stringify([s.floors, s.floorHeight, s.width, s.depth, s.footprint, s.taper, s.twist, s.podiumFloors, s.facade, s.glassTint, s.windowDensity, s.roof, s.balconies, s.entrances, s.colour, s.accent, s.exteriorLighting, s.signs, s.extras, s.parkingFloors, s.style, Math.ceil(o.foundation), Math.floor(o.progress * 12), o.detail]);

/** Plan polygon (any winding, concave allowed) as an upward cap. */
function cap(m: MeshBuilder, pts: Pt[], y: number): void {
  for (const t of triangulate(pts.map(([x, z]) => ({ x, z })))) m.face(t[0].x, y, t[0].z, t[1].x, y, t[1].z, t[2].x, y, t[2].z, 0, 1, 0);
}
const windingOf = (pts: Pt[]): number => { let a = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]; return a > 0 ? 1 : -1; };

/** Walls between two matching outlines; `bays` holds the horizontal window count per edge, v0..v1 the floor range. */
function band(m: MeshBuilder, A: Pt[], B: Pt[], y0: number, y1: number, bays: number[], v0: number, v1: number, inward = false): void {
  const w = windingOf(A) * (inward ? -1 : 1), n = A.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = A[j][0] - A[i][0], dz = A[j][1] - A[i][1], l = Math.hypot(dx, dz);
    if (l < 0.02) continue;
    const nx = (w * dz) / l, nz = (-w * dx) / l, mx = (B[i][0] + B[j][0] - A[i][0] - A[j][0]) / 2, mz = (B[i][1] + B[j][1] - A[i][1] - A[j][1]) / 2, ny = clamp(-(mx * nx + mz * nz) / Math.max(0.1, y1 - y0), -0.9, 0.9), k = 1 / Math.hypot(1, ny);
    m.quad(A[i][0], y0, A[i][1], A[j][0], y0, A[j][1], B[j][0], y1, B[j][1], B[i][0], y1, B[i][1], nx * k, ny * k, nz * k, bays[i], v1, 0, v0);
  }
}
/** Upright ring wall (parapet) following an outline. */
function ring(m: MeshBuilder, pts: Pt[], y: number, h: number, k = 1): void { const q = place(pts, k, 0), one = pts.map(() => 1), inner = place(pts, k * 0.985, 0); band(m, q, q, y, y + h, one, 0, 1); band(m, inner, inner, y, y + h, one, 0, 1, true); }

/** Yields between small batches of work so callers can spread construction over frames. */
export function* buildTower(m: MeshBuilder, raw: SkyscraperSpec, o: TowerOptions): Generator<void, void, void> {
  const s = sanitizeSpec(raw), fh = s.floorHeight, F = s.floors, H = F * fh, pf = s.podiumFloors, has = (e: string): boolean => s.extras.includes(e), done = o.progress >= 0.999;
  const f = FACADE[s.facade] ?? FACADE.glass_curtain, wall: RGB = f.glass ? s.glassTint : s.colour, base = footprint(s.footprint, s.width, s.depth), shaft = place(base, pf ? SHAFT_IN : 0.96, 0), fine = (tier: number, fn: () => void): void => { if (o.detail < tier) return; m.detail = true; fn(); m.detail = false; };
  const facade = (win: number, c: RGB): MeshBuilder => m.color(c).mat(MAT.Facade, facadeCode(win, s.windowDensity), clamp(Math.round(fh * 10), 5, 255), clamp(Math.round(f.bay * 10), 5, 255));
  const len = (p: Pt[]): number[] => p.map((q, i) => { const e = p[(i + 1) % p.length]; return Math.max(1, Math.round(Math.hypot(e[0] - q[0], e[1] - q[1]) / f.bay)); });
  const paint = (c: RGB, mat: number = MAT.Paint, p1 = 0): MeshBuilder => m.color(c).mat(mat, p1);
  m.detail = false;

  // plot
  const lw = s.width + 4, ld = s.depth + 4;
  paint([178, 172, 160]).box(0, -o.foundation, 0, lw, o.foundation + 0.02, ld, false); paint([186, 180, 168], MAT.Paving).plate(0, 0.03, 0, lw, ld);

  const built = done ? F : Math.floor(F * o.progress), clad = done ? F : Math.max(0, built - 5), lobby = Math.min(1, clad), at = (floor: number): Pt[] => { const q = shaftAt(s, clamp((floor - pf) / Math.max(1, F - pf), 0, 1)); return place(shaft, q.k, q.a); };
  const mechEvery = has('mechanical') ? 18 : F > 45 ? 28 : 0, isMech = (fl: number): boolean => mechEvery > 0 && fl > pf + 4 && fl < F - 4 && (fl - pf) % mechEvery === mechEvery - 1;

  // podium
  if (pf && clad > 0) {
    const top = Math.min(pf, clad), b = len(base), arched = s.style === 'indian' || s.style === 'traditional' || s.style === 'european', garage = has('parking') ? Math.min(s.parkingFloors, top - 1) : 0;
    const q = place(base, 0.985, 0); facade(WIN.Shop, mul(s.colour, 0.96)); band(m, q, q, 0, fh, b, 0, 1);
    if (garage > 0) { facade(WIN.Garage, [150, 152, 154]); band(m, base, base, fh, fh * (1 + garage), b, 1, 1 + garage); }
    if (top > 1 + garage) { facade(arched ? WIN.Arched : f.win, arched ? s.colour : wall); band(m, base, base, fh * (1 + garage), fh * top, b, 1 + garage, top); }
    paint(s.accent); band(m, place(base, 1.012, 0), place(base, 1.012, 0), fh - 0.35, fh + 0.35, base.map(() => 1), 0, 1);
    paint(has('pool') || has('rooftop_garden') ? [94, 136, 66] : [150, 146, 138], has('rooftop_garden') ? MAT.Lawn : MAT.RoofFlat); cap(m, base, fh * top); paint(mul(s.colour, 1.04)); ring(m, base, fh * top, 1.1);
    if (has('pool') && top === pf) paint([120, 200, 215], MAT.Pool).box(0, fh * top + 0.05, s.depth * 0.445, Math.max(4, s.width * 0.42), 0.35, Math.max(2, s.depth * 0.07));
    yield;
  }

  // shaft, split at twist steps, terraces and mechanical floors
  const twisting = Math.abs(shaftAt(s, 1).a) > 0.01, perStep = twisting ? Math.max(1, Math.floor(((F - pf) * 0.055) / Math.abs(shaftAt(s, 1).a))) : 400, bs = len(shaft), terr = s.facade === 'terraced' ? Math.max(1, Math.ceil((F - pf) / 5)) : 400;
  let fl = pf ? pf : 0;
  if (!pf && lobby) { facade(WIN.Shop, wall); band(m, at(0), at(0), 0, fh, bs, 0, 1); fl = 1; }
  while (fl < clad) {
    let to = Math.min(clad, fl + perStep, pf + (Math.floor((fl - pf) / terr) + 1) * terr);
    const mech = isMech(fl); if (mech) to = fl + 1; else for (let k = fl + 1; k < to; k++) if (isMech(k)) { to = k; break; }
    const stepTop = s.facade === 'terraced', A = at(fl), B = stepTop ? A : at(to);
    if (mech) paint(mul(s.accent, 0.8), MAT.Metal); else facade(f.win, wall);
    band(m, A, B, fl * fh, to * fh, mech ? bs.map((v) => v * 2) : bs, fl, to);
    if (stepTop && to < F) { const N = at(to); if (Math.abs(N[0][0] - A[0][0]) > 0.1) { paint([96, 134, 70], MAT.Lawn); cap(m, A, to * fh); paint(mul(s.colour, 1.05)); ring(m, A, to * fh, 1); } }
    fl = to; yield;
  }
  const topY = clad * fh, topPts = at(clad);

  // expression of structure: corner piers, fins and floor lines
  if (clad > pf + 1 && !twisting && s.taper < 0.02 && s.facade !== 'terraced') {
    if (!f.glass) { paint(mul(s.colour, 0.92)); for (const [x, z] of shaft) if (shaft.length < 13) m.box(x * 0.995, pf * fh, z * 0.995, 1, topY - pf * fh, 1, false); }
    fine(1, () => {
      const w = windingOf(shaft), step = s.facade === 'metal_panels' ? 1 : s.facade === 'concrete_grid' ? 1 : 2; paint(f.glass ? s.accent : mul(s.colour, 1.06), f.glass ? MAT.Metal : MAT.Paint);
      shaft.forEach((p, i) => { const q = shaft[(i + 1) % shaft.length], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz), n = bs[i], nx = (w * dz) / l, nz = (-w * dx) / l; if (shaft.length > 16) return; for (let k = step; k < n; k += step) { const x = p[0] + (dx * k) / n, z = p[1] + (dz * k) / n, y = pf * fh; m.quad(x - (dx / l) * 0.1, y, z - (dz / l) * 0.1, x + nx * 0.38, y, z + nz * 0.38, x + nx * 0.38, topY, z + nz * 0.38, x - (dx / l) * 0.1, topY, z - (dz / l) * 0.1, -dx / l, 0, -dz / l, 0.4, 4); m.quad(x + (dx / l) * 0.1, y, z + (dz / l) * 0.1, x + nx * 0.38, y, z + nz * 0.38, x + nx * 0.38, topY, z + nz * 0.38, x + (dx / l) * 0.1, topY, z + (dz / l) * 0.1, dx / l, 0, dz / l, 0.4, 4); } });
    });
    yield;
  }
  if (s.balconies || s.facade === 'terraced') for (let k = Math.max(pf, 1) + 1; k < clad; k++) {
    if (isMech(k)) continue;
    fine(1, () => {
      const A = at(k), w = windingOf(A), y = k * fh; if (A.length > 12) { const out = place(A, 1 + 1.3 / Math.max(6, Math.hypot(...A[0])), 0); paint(mul(s.colour, 1.05)); band(m, out, out, y - 0.12, y + 0.12, A.map(() => 1), 0, 1); cap(m, out, y + 0.12); paint([176, 206, 214], MAT.Glass); band(m, out, out, y + 0.12, y + 1.1, A.map(() => 1), 0, 1); return; }
      A.forEach((p, i) => {
        const q = A[(i + 1) % A.length], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz); if (l < 7) return;
        const ux = dx / l, uz = dz / l, nx = w * uz, nz = -w * ux, n = Math.max(1, Math.floor(l / 9)), bw = Math.min(6, l / n - 1.6);
        for (let b = 0; b < n; b++) { if (hash2(k, i * 31 + b, o.seed) > 0.86) continue; const c = ((b + 0.5) / n) * l, P = (a: number, d: number): Pt => [p[0] + ux * (c + a) + nx * d, p[1] + uz * (c + a) + nz * d], a0 = P(-bw / 2, 0), a1 = P(bw / 2, 0), b0 = P(-bw / 2, 1.5), b1 = P(bw / 2, 1.5);
          paint(mul(s.colour, 1.06)); m.quad(a0[0], y + 0.1, a0[1], a1[0], y + 0.1, a1[1], b1[0], y + 0.1, b1[1], b0[0], y + 0.1, b0[1], 0, 1, 0, bw, 1.5); m.quad(a0[0], y - 0.12, a0[1], a1[0], y - 0.12, a1[1], b1[0], y - 0.12, b1[1], b0[0], y - 0.12, b0[1], 0, -1, 0, bw, 1.5); m.quad(b0[0], y - 0.12, b0[1], b1[0], y - 0.12, b1[1], b1[0], y + 0.1, b1[1], b0[0], y + 0.1, b0[1], nx, 0, nz, bw, 0.2);
          paint([176, 206, 214], MAT.Glass); m.quad(b0[0], y + 0.1, b0[1], b1[0], y + 0.1, b1[1], b1[0], y + 1.15, b1[1], b0[0], y + 1.15, b0[1], nx, 0, nz, bw, 1); for (const [e0, e1, g] of [[a0, b0, -1], [a1, b1, 1]] as const) m.quad(e0[0], y + 0.1, e0[1], e1[0], y + 0.1, e1[1], e1[0], y + 1.15, e1[1], e0[0], y + 1.15, e0[1], ux * g, 0, uz * g, 1.5, 1); }
      });
    });
    if (k % 3 === 0) yield;
  }

  if (!done) { yield* frameAndCrane(m, s, at, clad, built, fh); return; }
  yield* crown(m, s, topPts, topY, o, fine);

  // entrances and address
  const front = s.depth / 2 * (pf ? 1 : 0.96), side = s.width / 2 * (pf ? 1 : 0.96), doors: [number, number, number][] = [[0, front, 0], [0, -front, Math.PI], [side, 0, Math.PI / 2], [-side, 0, -Math.PI / 2], [s.width * 0.28, front, 0], [-s.width * 0.28, front, 0], [s.width * 0.28, -front, Math.PI], [-s.width * 0.28, -front, Math.PI]];
  for (const [x, z, a] of doors.slice(0, s.entrances)) {
    const S = Math.sin(a), C = Math.cos(a), B = (lx: number, y: number, lz: number, w: number, h: number, d: number): void => { const sw = Math.abs(S) > 0.5; m.box(x + lx * C + lz * S, y, z - lx * S + lz * C, sw ? d : w, h, sw ? w : d, true, true); };
    paint(s.accent, MAT.Metal); B(0, 4.1, 1.7, 8, 0.35, 4); for (const e of [-1, 1]) B(e * 3.6, 0, 3.3, 0.28, 4.1, 0.28); paint([190, 215, 225], MAT.Glass); B(0, 0, 0.1, 5, 3.8, 0.7); paint([255, 226, 170], MAT.Lamp); B(0, 4.02, 1.7, 5.5, 0.06, 0.25);
  }
  if (s.signs) {
    paint(mul(s.accent, 1.5), MAT.Sign); for (const e of [-1, 1]) { const n = 5, w = Math.min(s.width * 0.5, 22) / n; for (let i = 0; i < n; i++) m.box((i - (n - 1) / 2) * w, pf ? pf * fh + 1.4 : 5.2, e * (front - (pf ? 0.4 : -0.3)), w * 0.62, Math.min(3.2, w * 0.9) * (i % 2 ? 0.75 : 1), 0.35, true, true); }
    m.box(side + 0.5, fh * 1.3, front * 0.7, 0.9, Math.min(H * 0.3, 12), 0.35, true, true);
  }
  yield;

  // exterior lighting: edge lines climbing the shaft and a crown band
  const mode = { none: 0, warm: 1, cool: 2, rgb: 3, facade_show: 4 }[s.exteriorLighting] ?? 0;
  if (mode) {
    const segs = twisting ? Math.min(60, Math.ceil((F - pf) / perStep)) : s.facade === 'terraced' ? 5 : 1, every = shaft.length > 16 ? 7 : shaft.length > 8 ? 2 : 1; paint([255, 255, 255], MAT.Neon, mode);
    for (let k = 0; k < segs; k++) { const f0 = lerp(pf, F, k / segs), f1 = lerp(pf, F, (k + 1) / segs), A = at(f0 + 0.001), B = s.facade === 'terraced' ? A : at(f1), g = 1 + 0.35 / Math.max(3, Math.hypot(...A[0])); for (let i = 0; i < shaft.length; i += every) m.beam(A[i][0] * g, f0 * fh, A[i][1] * g, B[i][0] * g, f1 * fh, B[i][1] * g, 0.32); }
    const T = place(topPts, 1.01, 0); band(m, T, T, topY - 0.8, topY - 0.2, T.map(() => 1), 0, 1);
    if (mode === 4 && !twisting) for (let k = pf + 6; k < F - 2; k += 8) { const A = place(at(k), 1.008, 0); band(m, A, A, k * fh - 0.18, k * fh + 0.18, A.map(() => 1), 0, 1); }
    yield;
  }

  // sky modules part-way up
  if (has('observation_deck') && F > 8) { const k = Math.floor(F * 0.93), A = at(k), a = place(A, 1.02, 0), b = place(A, 1.16, 0), y = k * fh; paint(s.accent, MAT.Metal); band(m, a, b, y - 2, y, A.map(() => 1), 0, 1); facade(WIN.Curtain, [170, 205, 220]); band(m, b, b, y, y + fh, bs, 0, 1); paint([150, 156, 160], MAT.RoofFlat); cap(m, b, y + fh); fine(1, () => { paint([176, 206, 214], MAT.Glass); band(m, b, b, y + fh, y + fh + 1.2, A.map(() => 1), 0, 1); }); yield; }
  if (has('sky_bridge') && F > 10) {
    const k = Math.floor(lerp(pf, F, 0.55)), q = shaftAt(s, (k - pf) / Math.max(1, F - pf)).k * (pf ? SHAFT_IN : 0.96), y = k * fh, w = s.width * q; facade(WIN.Curtain, s.glassTint);
    if (s.footprint === 'u_shape') { const pts: Pt[] = [[-w * 0.2, s.depth * q * 0.28], [w * 0.2, s.depth * q * 0.28], [w * 0.2, s.depth * q * 0.42], [-w * 0.2, s.depth * q * 0.42]]; band(m, pts, pts, y, y + fh * 2, [4, 2, 4, 2], 0, 2); paint([150, 156, 160], MAT.RoofFlat); cap(m, pts, y + fh * 2); }
    else { const x0 = w * 0.5 - 1, x1 = Math.max(x0 + 5, s.width * 0.5 + 2), pts: Pt[] = [[x0, -3], [x1, -3], [x1, 3], [x0, 3]]; band(m, pts, pts, y, y + fh, [3, 2, 3, 2], 0, 1); paint(s.accent, MAT.Metal); cap(m, pts, y + fh); m.box((x0 + x1) / 2, y - 0.4, 0, x1 - x0, 0.4, 6, false, true); for (const e of [-1, 1]) m.beam(x0, y - 6, e * 2.6, x1 - 0.5, y - 0.4, e * 2.6, 0.4); }
    yield;
  }
}

function* crown(m: MeshBuilder, s: SkyscraperSpec, pts: Pt[], y: number, o: TowerOptions, fine: (tier: number, fn: () => void) => void): Generator<void, void, void> {
  const has = (e: string): boolean => s.extras.includes(e), H = y, R = Math.min(...pts.map(([x, z]) => Math.hypot(x, z))), one = pts.map(() => 1), paint = (c: RGB, mat: number = MAT.Paint, p1 = 0): MeshBuilder => m.color(c).mat(mat, p1);
  let minX = 0, maxX = 0, minZ = 0, maxZ = 0; for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const w = maxX - minX, d = maxZ - minZ, extra = towerHeight(s) - s.floors * s.floorHeight, roofC: RGB = [146, 142, 134], concave = s.footprint === 'l_shape' || s.footprint === 'u_shape', cx = concave ? minX + w * 0.2 : 0, cz = concave ? minZ + d * 0.2 : 0, plant = (k = 1): void => { if (w < 8) return; paint([164, 166, 168], MAT.Metal).box(cx, y, cz, w * 0.3 * k, 3.4, d * 0.24 * k); fine(1, () => { for (let i = 0; i < 4; i++) paint([134, 140, 144], MAT.Metal).cylinder(cx + (i - 1.5) * w * 0.07 * k, y + 3.4, cz, 0.8, 0.8, 0.8, 8); }); };
  let deck = y; // top usable level for rooftop modules, -1 when the roof is not flat
  switch (s.roof) {
    case 'pyramid': paint(s.accent, MAT.Metal); band(m, pts, place(pts, 0.02, 0), y, y + extra, one, 0, 1); paint([240, 200, 90], MAT.Metal).cylinder(0, y + extra - 0.4, 0, 0.3, 0.05, extra * 0.2 + 1, 6, false); deck = -1; break;
    case 'dome': paint(roofC, MAT.RoofFlat); cap(m, pts, y); paint(s.accent, MAT.Metal).cylinder(cx, y, cz, R * 0.74, R * 0.74, 1.6, 24, false).dome(cx, y + 1.6, cz, R * 0.72, extra, 24, 7); paint([240, 200, 90], MAT.Metal).cylinder(cx, y + 1.4 + extra, cz, 0.3, 0.05, 4, 6, false); deck = -1; break;
    case 'slanted': {
      const lift = pts.map(([x]) => ((x - minX) / Math.max(1, w)) * extra), sgn = windingOf(pts); paint(s.glassTint, MAT.Metal);
      pts.forEach((p, i) => { const j = (i + 1) % pts.length, q = pts[j], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1; m.quad(p[0], y, p[1], q[0], y, q[1], q[0], y + lift[j], q[1], p[0], y + lift[i], p[1], (sgn * dz) / l, 0, (-sgn * dx) / l, l, extra); });
      paint(s.accent, MAT.Metal); const yAt = (x: number): number => y + ((x - minX) / Math.max(1, w)) * extra; for (const t of triangulate(pts.map(([x, z]) => ({ x, z })))) m.face(t[0].x, yAt(t[0].x), t[0].z, t[1].x, yAt(t[1].x), t[1].z, t[2].x, yAt(t[2].x), t[2].z, -0.2, 1, 0, 4, 4); deck = -1; break;
    }
    case 'stepped': { let A = pts, yy = y; for (let k = 0; k < 3; k++) { paint(roofC, MAT.RoofFlat); cap(m, A, yy); const B = place(pts, 0.78 - k * 0.22, 0); m.color(s.colour).mat(MAT.Facade, facadeCode(FACADE[s.facade]?.win ?? WIN.Curtain, s.windowDensity), clamp(Math.round(s.floorHeight * 10), 5, 255), 30); const n = Math.max(1, Math.round(extra / 3 / s.floorHeight)); band(m, B, B, yy, yy + extra / 3, B.map((p, i) => { const q = B[(i + 1) % B.length]; return Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 3)); }), 0, n); A = B; yy += extra / 3; } paint(s.accent); cap(m, A, yy); deck = -1; break; }
    default: {
      paint(roofC, s.roof === 'garden' || has('rooftop_garden') ? MAT.Lawn : MAT.RoofFlat); cap(m, pts, y); paint(s.colour); ring(m, pts, y, 1.2);
      if (s.roof === 'crown') { m.color(s.accent).mat(MAT.Metal); const a = place(pts, 0.98, 0), b = place(pts, 1.05, 0); band(m, a, b, y, y + extra, one, 0, 1); band(m, place(pts, 0.95, 0), place(pts, 1.02, 0), y, y + extra, one, 0, 1, true); for (let i = 0; i < b.length; i++) m.beam(b[i][0], y, b[i][1], b[i][0], y + extra * 1.25, b[i][1], 0.6); deck = -2; }
      else if (s.roof === 'lattice') { paint(mul(s.accent, 1.2), MAT.Metal); const A = place(pts, 0.97, 0), T = place(pts, 0.6, 0), n = A.length, sk = n > 12 ? 4 : 1; for (let i = 0; i < n; i += sk) { const j = (i + sk) % n; m.beam(A[i][0], y, A[i][1], T[i][0], y + extra, T[i][1], 0.5); m.beam(A[i][0], y, A[i][1], T[j][0], y + extra, T[j][1], 0.3); m.beam(A[j][0], y, A[j][1], T[i][0], y + extra, T[i][1], 0.3); m.beam(T[i][0], y + extra, T[i][1], T[j][0], y + extra, T[j][1], 0.5); m.beam((A[i][0] + T[i][0]) / 2, y + extra / 2, (A[i][1] + T[i][1]) / 2, (A[j][0] + T[j][0]) / 2, y + extra / 2, (A[j][1] + T[j][1]) / 2, 0.35); } deck = -2; }
      else if (s.roof === 'spire') { const B = place(pts, 0.55, 0), C = place(pts, 0.22, 0); paint(s.accent, MAT.Metal); band(m, B, C, y, y + extra * 0.3, one, 0, 1); paint([214, 218, 222], MAT.Metal).cylinder(0, y + extra * 0.28, 0, Math.max(0.5, R * 0.09), 0.12, extra * 0.72, 10, false); deck = -2; }
    }
  }
  yield;
  const pad = (px: number, pz: number, r: number, h: number): void => { paint([150, 156, 160], MAT.Metal).cylinder(px, y, pz, r * 0.5, r * 0.6, h, 10, false).cylinder(px, y + h, pz, r * 1.02, r * 1.02, 0.5, 24, false); paint([62, 68, 74]).disc(px, y + h + 0.5, pz, r, 24); paint([240, 240, 236]); for (const e of [-1, 1]) m.box(px + e * r * 0.24, y + h + 0.5, pz, r * 0.12, 0.04, r * 0.8); m.box(px, y + h + 0.5, pz, r * 0.4, 0.04, r * 0.12); fine(1, () => { for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; paint([90, 255, 140], MAT.Lamp).box(px + Math.cos(a) * r * 0.95, y + h + 0.5, pz + Math.sin(a) * r * 0.95, 0.3, 0.14, 0.3); } }); };
  if (s.roof === 'helipad') { plant(0.8); pad(concave ? cx : 0, concave ? cz : 0, clamp(R * 0.8, 4, 12), 4.6); deck = -2; }
  else if (has('helipad') && deck >= 0 && R > 7) pad(cx + w * 0.22, cz - d * 0.2, clamp(R * 0.38, 4, 11), 3);
  if (deck === y) {
    if (!has('rooftop_restaurant')) plant(); else { m.color([190, 220, 228]).mat(MAT.Facade, facadeCode(WIN.Curtain, 0.9), 42, 30); m.prism([[cx - w * 0.22, cz - d * 0.2], [cx + w * 0.22, cz - d * 0.2], [cx + w * 0.22, cz + d * 0.12], [cx - w * 0.22, cz + d * 0.12]], y, 4.2, 3, 1, false); paint(s.accent).box(cx, y + 4.2, cz - d * 0.04, w * 0.48, 0.3, d * 0.36, true, true); }
    if (has('pool') && !s.podiumFloors) paint([120, 200, 215], MAT.Pool).box(cx, y, cz + d * 0.3, w * 0.4, 0.5, d * 0.14);
    if (has('solar')) for (let i = 0; i < 4; i++) for (const e of [-1, 1]) { const px = cx + (i - 1.5) * w * 0.17, pz = cz + e * d * 0.33, a = w * 0.07, b = d * 0.07; if (e > 0 && has('pool')) continue; m.color([30, 44, 84]).mat(MAT.Solar); m.quad(px - a, y + 0.7, pz + b, px + a, y + 0.7, pz + b, px + a, y + 1.7, pz - b, px - a, y + 1.7, pz - b, 0, 0.96, 0.28, 3, 2); }
    if (s.roof === 'garden' || has('rooftop_garden')) fine(1, () => { for (let i = 0; i < 14; i++) { const a = i * 2.4, r = R * (0.45 + 0.4 * hash2(i, 3, o.seed)); m.color([84 + (i % 3) * 10, 122, 58]).mat(MAT.Foliage).blob(Math.cos(a) * r, y + 1.4, Math.sin(a) * r, 1.6, 1.5, 1.6, 7, 5, 0.35, i); } });
  }
  if (has('wind_turbines') && deck !== -1) for (const [x, z] of turbineSpots(s)) paint([224, 228, 230], MAT.Metal).cylinder(x, y, z, 0.35, 0.2, 11, 8, false);
  if (H > 60) { const t = towerHeight(s) + (s.roof === 'pyramid' ? 2 : 0.5); paint([250, 60, 40], MAT.Beacon).box(s.roof === 'spire' || s.roof === 'pyramid' ? 0 : cx, t - 0.4, s.roof === 'spire' || s.roof === 'pyramid' ? 0 : cz, 0.7, 0.8, 0.7); if (!['spire', 'pyramid', 'dome'].includes(s.roof)) paint([170, 176, 180], MAT.Metal).cylinder(cx, y, cz, 0.3, 0.15, t - y, 6, false); }
  yield;
}

const turbineSpots = (s: SkyscraperSpec): Pt[] => { const q = shaftAt(s, 1).k * (s.podiumFloors ? SHAFT_IN : 0.96), a = shaftAt(s, 1).a; return place([[-s.width * 0.3 * q, -s.depth * 0.36 * q], [0, -s.depth * 0.36 * q], [s.width * 0.3 * q, -s.depth * 0.36 * q]], 1, a); };

/** Exposed slabs, columns, core and tower crane above the finished cladding. */
function* frameAndCrane(m: MeshBuilder, s: SkyscraperSpec, at: (f: number) => Pt[], clad: number, built: number, fh: number): Generator<void, void, void> {
  const cw = s.width * 0.28 * shaftAt(s, 0.5).k, cd = s.depth * 0.28 * shaftAt(s, 0.5).k, top = built * fh + 5;
  m.color([176, 172, 164]).mat(MAT.Slab, 0);
  for (let k = clad; k <= built; k++) { const A = at(k); band(m, A, A, k * fh, k * fh + 0.3, A.map(() => 1), 0, 1); cap(m, A, k * fh + 0.3); if (k < built) for (let i = 0; i < A.length; i += A.length > 12 ? 4 : 1) m.box(A[i][0] * 0.95, k * fh, A[i][1] * 0.95, 0.9, fh, 0.9, false); if (k % 2) yield; }
  m.box(0, clad * fh, 0, cw, top - clad * fh, cd); const cx = s.width * 0.5 + 3, H = top + 16, L = Math.max(24, s.width * 0.9);
  m.color([240, 180, 40]).mat(MAT.Metal); for (const x of [-0.9, 0.9]) for (const z of [-0.9, 0.9]) m.beam(cx + x, 0, z, cx + x, H, z, 0.22); for (let y = 0; y < H; y += 6) { m.beam(cx - 0.9, y, 0.9, cx + 0.9, Math.min(H, y + 6), 0.9, 0.14); m.beam(cx + 0.9, y, -0.9, cx - 0.9, Math.min(H, y + 6), -0.9, 0.14); }
  m.beam(cx + 11, H, 0, cx - L, H, 0, 1, 1.2).beam(cx, H, 0, cx, H + 7, 0, 0.8).beam(cx, H + 7, 0, cx - L * 0.8, H + 0.6, 0, 0.14).beam(cx, H + 7, 0, cx + 10, H + 0.6, 0, 0.14); m.color([120, 122, 124]).mat(MAT.Paint).box(cx + 9.5, H - 2.4, 0, 3, 2.6, 2);
  yield;
}

/** Props, lights and ground glow around a tower. Cheap; runs with the chunk build. */
export function towerSurroundings(b: Building, raw: SkyscraperSpec, baseY: number, out: BuildingSinks, seed: number): void {
  const s = sanitizeSpec(raw), c = Math.cos(b.rotation), n = Math.sin(b.rotation), has = (e: string): boolean => s.extras.includes(e), W = (x: number, z: number): Pt => [b.x + x * c + z * n, b.z - x * n + z * c];
  const prop = (k: PropKind, x: number, z: number, sc: number, y = 0.05, rot = 0): void => { const [wx, wz] = W(x, z); out.props?.add(k, wx, baseY + y, wz, b.rotation + rot, sc); }, light = (x: number, y: number, z: number, size: number, col: RGB, k: number): void => { const [wx, wz] = W(x, z); out.lights.push({ x: wx, y: baseY + y, z: wz, size, color: col, strength: k }); };
  if (b.status === 'construction') return;
  const hw = s.width / 2, hd = s.depth / 2, H = s.floors * s.floorHeight, [gx, gz] = W(0, hd + 2); out.pools.push([gx, gz, Math.min(34, s.width * 0.6), 0.6]);
  if (has('trees') || has('plaza')) for (let i = 0; i < 8; i++) { const e = i & 1 ? 1 : -1, x = lerp(-hw, hw, (i >> 1) / 3); if (Math.abs(x) < 5) continue; prop(i % 3 ? 'neem' : 'palm', x, e * (hd + 1.2), 0.42 + 0.12 * hash2(i, 1, seed), 0.05, i); }
  if (has('fountain')) prop('fountain', hw * 0.55, hd + 1, 0.55);
  if (has('plaza')) for (const e of [-1, 1]) { prop('bench', e * hw * 0.4, hd + 1.4, 1, 0.05, Math.PI); prop('flowerbed', e * hw * 0.6, hd + 1.2, 0.8); }
  if (has('wind_turbines') && !['pyramid', 'dome', 'slanted', 'stepped'].includes(s.roof)) for (const [x, z] of turbineSpots(s)) prop('rotor', x, z, 0.16, H + 11);
  const tint: Record<string, RGB> = { warm: [255, 200, 120], cool: [170, 205, 255], rgb: [220, 90, 255], facade_show: [120, 220, 255] }, col = tint[s.exteriorLighting];
  if (col) { const k = shaftAt(s, 1).k * SHAFT_IN; for (const x of [-1, 1]) for (const z of [-1, 1]) light(x * hw * k, H, z * hd * k, 4.5, col, 0.7); }
  if (s.signs) light(0, 6, hd + 0.6, 3.4, s.accent, 0.8);
}
