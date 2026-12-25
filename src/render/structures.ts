/** Bridges, viaducts and earth-retaining approaches (Expansion 01). Pure geometry: every builder writes into a StructCtx. */
import { clamp, lerp } from '../core/geometry';
import type { RailingStyle, StructureMaterial } from '../core/infra';
import type { RGB } from '../core/types';
import type { PropKind } from './instances';
import { MAT, type MeshBuilder } from './MeshBuilder';
import { gapAt, RAIL_CORRIDORS } from './roadGeo';
import { pointAt, type HeightAt, type RoadGeo, type RoadPoint3 } from './roadNetwork';

export interface StructCtx {
  h: HeightAt;
  water: number;
  /** 0..2 */
  detail: number;
  mesh(x: number, z: number): MeshBuilder;
  light(x: number, y: number, z: number, size: number, color: RGB, strength: number): void;
  prop(kind: PropKind, x: number, y: number, z: number, rot: number, scale: number, color?: RGB): void;
  /** True when a carriageway passes below `top` within `r` metres (piers must not stand on it). */
  blocked(x: number, z: number, top: number, r: number): boolean;
}

/** Slab / Interior material pattern index (material p1). */
export const PATTERN: Record<StructureMaterial, number> = { concrete: 0, steel: 1, stone: 2, timber: 3, composite: 4, brick: 5 };
export const MATERIAL_RGB: Record<StructureMaterial, RGB> = {
  concrete: [180, 176, 168], steel: [116, 132, 144], stone: [176, 162, 138], timber: [138, 102, 70], composite: [204, 208, 210], brick: [160, 88, 68],
};
export const edgeWidth = (g: RoadGeo): number => g.hw + (g.sw > 0.3 ? g.sw : 0.9);
/** Clearance above which a deck stands on piers; below it the deck sits on a retained embankment. */
export const ALOFT = 2.6;

const P = (): RoadPoint3 => ({ x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 });
type V3 = [number, number, number];
type Profile = (s: number) => [number, number][];

export interface Leaf { s0: number; s1: number; open: boolean; style: 'bascule' | 'draw' | 'lift' }
/** Opening span of movable bridges (null for fixed ones). */
export function leafOf(g: RoadGeo): Leaf | null {
  const t = g.bridge?.type;
  if (t !== 'movable' && t !== 'bascule' && t !== 'drawbridge') return null;
  const w = clamp(g.length * 0.34, 8, t === 'drawbridge' ? 22 : 46), c = g.length / 2;
  return { s0: c - w / 2, s1: c + w / 2, open: !!g.road.condition?.open, style: t === 'bascule' ? 'bascule' : t === 'drawbridge' ? 'draw' : 'lift' };
}

/** Contiguous station runs where `ok` holds, sharing boundary stations. */
export function runs(st: number[], ok: (s: number) => boolean): number[][] {
  const out: number[][] = [];
  let cur: number[] | null = null;
  for (let i = 0; i < st.length - 1; i++) {
    if (ok((st[i] + st[i + 1]) / 2)) { if (!cur) { cur = [st[i]]; out.push(cur); } cur.push(st[i + 1]); } else cur = null;
  }
  return out;
}

export function structStations(g: RoadGeo, step: number, s0 = 0, s1 = g.length): number[] {
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  return Array.from({ length: n + 1 }, (_, i) => s0 + ((s1 - s0) * i) / n);
}

/** Railings stop where ramps merge: stations inside a junction belong to no section. */
export const clearOfJunctions = (g: RoadGeo, s: number): boolean => !g.sections.length || g.sections.some((q) => s >= q.s0 - 0.1 && s <= q.s1 + 0.1);

/** Tower or pier stations dividing a length into roughly `spacing` bays (ends excluded). */
export function bays(length: number, spacing: number): number[] {
  const n = Math.max(1, Math.ceil(length / Math.max(4, spacing) - 0.05));
  return Array.from({ length: n - 1 }, (_, i) => ((i + 1) * length) / n);
}

/** Drawing helper bound to one road: everything is expressed as (station, lateral, height above road). */
export class Rig {
  readonly W: number;
  private p = P(); private q = P();
  private rgb: RGB = [180, 176, 168]; private matId = 0; private p1 = 0;
  fine = false;
  constructor(readonly g: RoadGeo, readonly c: StructCtx) { this.W = edgeWidth(g); }

  skin(mat: StructureMaterial, colour?: RGB, shade = 1): this {
    const c = colour ?? MATERIAL_RGB[mat];
    this.rgb = [Math.min(255, c[0] * shade), Math.min(255, c[1] * shade), Math.min(255, c[2] * shade)]; this.matId = MAT.Slab; this.p1 = PATTERN[mat];
    return this;
  }
  paint(c: RGB, mat: number = MAT.Paint, p1 = 0): this { this.rgb = c; this.matId = mat; this.p1 = p1; return this; }
  /** Builder for the chunk under station s, in world space. */
  m(s: number): MeshBuilder { pointAt(this.g, s, this.p); return this.mAt(this.p.x, this.p.z).origin(0, 0, 0, 0); }
  private mAt(x: number, z: number): MeshBuilder { const m = this.c.mesh(x, z).ids(0, this.g.index * 97).color(this.rgb).mat(this.matId, this.p1); m.detail = this.fine; return m; }
  pt(s: number, lat: number, up: number): V3 { const p = pointAt(this.g, s, this.q); return [p.x + p.nx * lat, p.y + up, p.z + p.nz * lat]; }
  /** Ground height below a point of the deck. */
  bed(s: number, lat = 0): number { const p = pointAt(this.g, s, this.q); return this.c.h(p.x + p.nx * lat, p.z + p.nz * lat); }
  gap(s: number): number { return gapAt(this.g, s); }

  bar(a: V3, b: V3, t: number, th = t, s = -1): void {
    const m = s >= 0 ? this.m(s) : this.mAt((a[0] + b[0]) / 2, (a[2] + b[2]) / 2).origin(0, 0, 0, 0);
    m.beam(a[0], a[1], a[2], b[0], b[1], b[2], t, th);
  }
  link(s0: number, l0: number, u0: number, s1: number, l1: number, u1: number, t: number, th = t): void { this.bar(this.pt(s0, l0, u0), this.pt(s1, l1, u1), t, th); }
  /** Box aligned with the road; `up` is its base above the road, or an absolute height with `abs`. */
  box(s: number, lat: number, up: number, w: number, h: number, d: number, abs = false, bottom = true): void {
    const p = pointAt(this.g, s, this.p);
    this.mAt(p.x, p.z).origin(p.x, abs ? 0 : p.y, p.z, Math.atan2(p.tx, p.tz)).box(-lat, up, 0, w, h, d, true, bottom);
  }
  cyl(s: number, lat: number, y0: number, r0: number, r1: number, h: number, seg = 12): void {
    const p = pointAt(this.g, s, this.p);
    this.mAt(p.x, p.z).origin(p.x, 0, p.z, Math.atan2(p.tx, p.tz)).cylinder(-lat, y0, 0, r0, r1, h, seg);
  }

  /** Sweep a convex cross-section (lateral, up) along stations. `open` leaves out the closing edge; `caps` seals the ends. */
  sweep(st: number[], profile: Profile, open = false, caps = false): void {
    for (let i = 0; i < st.length - 1; i++) {
      const A = profile(st[i]), B = profile(st[i + 1]), n = A.length, a = pointAt(this.g, st[i], this.p), ax = a.x, ay = a.y, az = a.z, anx = a.nx, anz = a.nz;
      const b = pointAt(this.g, st[i + 1], this.q), m = this.mAt((ax + b.x) / 2, (az + b.z) / 2).origin(0, 0, 0, 0);
      let cl = 0, cu = 0;
      for (const [l, u] of A) { cl += l / n; cu += u / n; }
      const len = st[i + 1] - st[i];
      for (let k = 0; k < (open ? n - 1 : n); k++) {
        const j = (k + 1) % n, dl = A[j][0] - A[k][0], du = A[j][1] - A[k][1], l = Math.hypot(dl, du);
        if (l < 1e-3) continue;
        let nl = du / l, nu = -dl / l;
        if (!open && nl * ((A[k][0] + A[j][0]) / 2 - cl) + nu * ((A[k][1] + A[j][1]) / 2 - cu) < 0) { nl = -nl; nu = -nu; }
        m.quad(ax + anx * A[k][0], ay + A[k][1], az + anz * A[k][0], b.x + b.nx * B[k][0], b.y + B[k][1], b.z + b.nz * B[k][0],
          b.x + b.nx * B[j][0], b.y + B[j][1], b.z + b.nz * B[j][0], ax + anx * A[j][0], ay + A[j][1], az + anz * A[j][0], anx * nl, nu, anz * nl, len, l);
      }
    }
    if (caps && !open) for (const [s, d] of [[st[0], -1], [st[st.length - 1], 1]] as const) {
      const A = profile(s), p = pointAt(this.g, s, this.p), m = this.mAt(p.x, p.z).origin(0, 0, 0, 0);
      for (let k = 1; k < A.length - 1; k++) {
        const v = [A[0], A[k], A[k + 1]].map(([l, u]) => [p.x + p.nx * l, p.y + u, p.z + p.nz * l]);
        m.face(v[0][0], v[0][1], v[0][2], v[1][0], v[1][1], v[1][2], v[2][0], v[2][1], v[2][2], p.tx * d, 0, p.tz * d, 2, 2);
      }
    }
  }
  /** Rectangular rail / kerb / chord following the road. */
  rail(st: number[], lat: number, up: number, w: number, h: number, open = false): void {
    if (open) this.sweep(st, () => [[lat + w / 2, up], [lat + w / 2, up + h], [lat - w / 2, up + h], [lat - w / 2, up]], true);
    else this.sweep(st, () => [[lat - w / 2, up], [lat + w / 2, up], [lat + w / 2, up + h], [lat - w / 2, up + h]]);
  }
  detail(tier: number, fn: () => void): void { if (this.c.detail < tier) return; const f = this.fine; this.fine = true; fn(); this.fine = f; }
}

/* ------------------------------------------------------------------ */
/* Supports                                                            */
/* ------------------------------------------------------------------ */

export interface PierStyle { width: number; depth: number; form: 'wall' | 'columns' | 'hammer' | 'round' | 'trestle'; reach?: number }

/**
 * Pier from the terrain (or riverbed) up to a soffit `drop` below the road. Slides along the road when the spot is occupied by
 * another carriageway. Returns the station used, or -1 when no pier was built.
 */
export function pier(r: Rig, s: number, drop: number, o: PierStyle, slide = 12): number {
  const { g, c } = r;
  let at = -1;
  for (const d of [0, slide * 0.5, -slide * 0.5, slide, -slide]) {
    const q = s + d;
    if (q < 1 || q > g.length - 1) continue;
    const p = r.pt(q, 0, -drop);
    if (!c.blocked(p[0], p[2], p[1] - 1, o.width / 2 + 0.6)) { at = q; break; }
  }
  if (at < 0) return -1;
  const W = o.reach ?? r.W, top = r.pt(at, 0, -drop)[1], legs = o.form === 'columns' || o.form === 'trestle' ? (W > 13 ? [-0.72, 0, 0.72] : [-0.62, 0.62]).map((k) => k * W) : [0];
  if (top - r.bed(at) < 1) return -1;
  const cap = o.form === 'wall' ? 0 : clamp(W * 0.16, 0.7, 2);
  for (const l of legs) {
    const bed = r.bed(at, l), wet = c.water - bed;
    if (wet > 0.3) {
      // cofferdam footing standing proud of the water, on piles in deep channels
      const fy = wet > 9 ? c.water - 2.2 : bed - 1;
      r.box(at, l, fy, o.width + 2.4, c.water + 0.9 - fy, o.depth + 2.8, true);
      if (wet > 9) for (const px of [-1, 1]) for (const pz of [-1, 1]) r.cyl(Math.min(g.length, Math.max(0, at + pz * o.depth * 0.45)), l + px * o.width * 0.4, bed - 2, 0.7, 0.7, fy - bed + 2, 8);
    } else r.box(at, l, bed - 1.4, o.width + 1.4, 1.9, o.depth + 1.6, true, false);
    const y0 = bed - 1, h = top - cap - y0;
    if (h < 0.4) continue;
    if (o.form === 'round') r.cyl(at, l, y0, o.width / 2, o.width / 2, h, 14);
    else if (o.form === 'trestle') {
      for (const e of [-1, 1]) { const a = r.pt(at, l + e * o.width * 0.9, 0), b = r.pt(at, l + e * o.width * 0.3, 0); r.bar([a[0], y0, a[2]], [b[0], y0 + h, b[2]], 0.4, 0.4); }
      for (let y = 3; y < h - 1; y += 4) r.box(at, l, y0 + y, o.width * 1.5, 0.25, 0.3, true);
    } else r.box(at, l, y0, o.form === 'wall' ? Math.min(W * 1.7, Math.max(o.width, W * 0.9)) : o.width, h, o.depth, true, false);
  }
  if (cap) {
    // hammerhead: tapered cantilevers carrying the deck
    const p = pointAt(g, at, P()), m = r.m(at).origin(p.x, top, p.z, Math.atan2(p.tx, p.tz)), w1 = W * 0.94, w0 = legs.length > 1 ? w1 : Math.min(w1, o.width * 0.6), d = o.depth / 2 + 0.15;
    for (const e of [-1, 1]) m.quad(-w0, -cap, e * d, w0, -cap, e * d, w1, 0, e * d, -w1, 0, e * d, 0, 0, e, w1 * 2, cap);
    for (const e of [-1, 1]) m.quad(e * w0, -cap, -d, e * w0, -cap, d, e * w1, 0, d, e * w1, 0, -d, e * 0.6, -0.8, 0, d * 2, cap);
    m.quad(-w0, -cap, -d, w0, -cap, -d, w0, -cap, d, -w0, -cap, d, 0, -1, 0, w0 * 2, d * 2);
  }
  return at;
}

/* ------------------------------------------------------------------ */
/* Decks, railings, approaches                                          */
/* ------------------------------------------------------------------ */

const post = (r: Rig, s: number, lat: number, up: number, h: number, t = 0.09): void => r.box(s, lat, up, t, h, t, false, false);

export function railing(r: Rig, st: number[], lat: number, style: RailingStyle, up: number, colour: RGB, mat: StructureMaterial): void {
  if (style === 'none' || st.length < 2) return;
  const s0 = st[0], len = st[st.length - 1] - s0, steel: RGB = [92, 100, 108];
  const posts = (gap: number, fn: (s: number) => void): void => { const n = Math.max(1, Math.round(len / gap)); for (let i = 0; i <= n; i++) fn(s0 + (len * i) / n); };
  if (style === 'concrete') { r.skin(mat === 'steel' ? 'concrete' : mat, mat === 'steel' ? undefined : colour, 1.05).rail(st, lat, up - 0.1, 0.26, 1.05); return; }
  if (style === 'glass') {
    r.paint([170, 205, 215], MAT.Glass).rail(st, lat, up, 0.05, 1.05);
    r.paint([200, 206, 210], MAT.Metal).rail(st, lat, up + 1.05, 0.09, 0.07);
    r.detail(1, () => posts(3, (s) => post(r, s, lat, up, 1.05, 0.07)));
    return;
  }
  if (style === 'ornate') {
    r.skin(mat === 'steel' ? 'stone' : mat, mat === 'steel' ? undefined : colour, 1.08).rail(st, lat, up, 0.3, 0.2); r.rail(st, lat, up + 0.85, 0.34, 0.16);
    r.detail(1, () => { posts(1.6, (s) => post(r, s, lat, up + 0.2, 0.65, 0.17)); posts(12, (s) => { r.box(s, lat, up, 0.55, 1.35, 0.55); const p = r.pt(s, lat, up + 1.35); r.m(s).blob(p[0], p[1] + 0.2, p[2], 0.26, 0.28, 0.26, 7, 5, 0, 1); }); });
    return;
  }
  r.paint(style === 'cable' ? [186, 192, 196] : steel, MAT.Metal).rail(st, lat, up + 1.05, 0.08, 0.08);
  r.detail(1, () => {
    for (const y of style === 'cable' ? [0.25, 0.5, 0.75] : [0.35, 0.7]) r.rail(st, lat, up + y, 0.03, style === 'cable' ? 0.03 : 0.06, true);
    posts(style === 'cable' ? 4 : 2.5, (s) => post(r, s, lat, up, 1.05));
  });
}

/** Deck slab, fascia and girders below the carriageway ribbon. */
function deckBody(r: Rig, st: number[], form: 'slab' | 'girders' | 'box' | 'beam' | 'thin', depth: (s: number) => number, mat: StructureMaterial, colour?: RGB): void {
  const W = r.W, t = form === 'thin' ? 0.28 : 0.45;
  r.skin(mat === 'timber' || mat === 'brick' ? mat : mat === 'steel' ? 'steel' : mat, colour).sweep(st, () => [[-W - 0.12, -t], [W + 0.12, -t], [W + 0.12, -0.12], [-W - 0.12, -0.12]]);
  for (const e of [-1, 1]) r.rail(st, e * (W + 0.06), -t, 0.14, t + 0.2);
  if (form === 'slab' || form === 'thin') return;
  if (form === 'box') { r.skin(mat, colour, 0.94).sweep(st, (s) => { const d = Math.max(t + 0.3, depth(s)); return [[-W * 0.62, -t], [W * 0.62, -t], [W * 0.42, -d], [-W * 0.42, -d]]; }, false, true); return; }
  const n = clamp(Math.round((W * 2) / 3.6), 2, 9);
  r.skin(mat, colour, 0.9);
  for (let i = 0; i < n; i++) { const l = lerp(-W * 0.82, W * 0.82, i / (n - 1)), w = form === 'girders' ? 0.45 : 0.7; r.sweep(st, (s) => [[l - w / 2, -t], [l + w / 2, -t], [l + w / 2, -Math.max(t + 0.3, depth(s))], [l - w / 2, -Math.max(t + 0.3, depth(s))]]); }
}

/** Retaining walls beside low decks and cuttings, plus the abutment faces where the deck takes off. */
export function approaches(r: Rig, st: number[], mat: StructureMaterial, colour?: RGB): void {
  const { g, c } = r, W = r.W + 0.12;
  const stone: StructureMaterial = mat === 'steel' || mat === 'timber' || mat === 'composite' ? 'concrete' : mat;
  r.skin(stone, mat === stone ? colour : undefined, 0.95);
  for (const run of runs(st, (s) => { const v = r.gap(s); return v < ALOFT && v > -30; })) {
    for (let i = 0; i < run.length - 1; i++) for (const side of [-1, 1]) {
      const a = r.pt(run[i], side * W, 0), b = r.pt(run[i + 1], side * W, 0), ha = c.h(a[0], a[2]), hb = c.h(b[0], b[2]), m = r.m((run[i] + run[i + 1]) / 2), p = pointAt(g, run[i], P()), len = run[i + 1] - run[i];
      // embankment face (outwards) and cutting face (inwards)
      if (a[1] > ha - 0.6 || b[1] > hb - 0.6) m.quad(a[0], Math.min(ha, a[1]) - 1, a[2], b[0], Math.min(hb, b[1]) - 1, b[2], b[0], b[1] + 0.2, b[2], a[0], a[1] + 0.2, a[2], p.nx * side, 0, p.nz * side, len, 2);
      if (ha > a[1] + 0.25 || hb > b[1] + 0.25) m.quad(a[0], a[1] - 0.3, a[2], b[0], b[1] - 0.3, b[2], b[0], Math.max(b[1] + 0.2, hb + 0.5), b[2], a[0], Math.max(a[1] + 0.2, ha + 0.5), a[2], -p.nx * side, 0, -p.nz * side, len, 2);
    }
    for (const s of [run[0], run[run.length - 1]]) if (s > 0.5 && s < g.length - 0.5 && r.gap(s) > 1) {
      const y0 = Math.min(r.bed(s, -W), r.bed(s, W), r.bed(s)) - 1, top = r.pt(s, 0, 0)[1] - 0.3;
      r.box(s, 0, y0, W * 2, top - y0, 1.8, true, false);
    }
  }
}

/** Slightly raised lamps, handrail lighting and tower floodlights glow through the shared light sprites. */
function deckLights(r: Rig, run: number[], up: number, tint: RGB): void {
  const s0 = run[0], len = run[run.length - 1] - s0, n = Math.floor(len / 9);
  r.fine = true; r.paint(tint, MAT.InteriorLight, 1);
  for (let i = 0; i <= n; i++) for (const e of [-1, 1]) r.box(s0 + (len * (i + 0.5)) / (n + 1), e * (r.W + 0.2), up, 0.12, 0.12, 1.6);
  r.fine = false;
}
const beacon = (r: Rig, s: number, lat: number, up: number): void => { r.paint([250, 60, 40], MAT.Beacon).box(s, lat, up, 0.6, 0.8, 0.6); };

/* ------------------------------------------------------------------ */
/* Bridges                                                             */
/* ------------------------------------------------------------------ */

/** Tower stations of a suspension bridge: equal main spans with shorter side spans. */
export function suspensionTowers(length: number, spacing: number): number[] {
  let span = spacing >= 60 ? Math.min(spacing, length * 0.72) : length * 0.56;
  let n = Math.max(1, Math.floor((length - span * 0.3) / span));
  while (n > 1 && (length - n * span) / 2 < span * 0.16) n--;
  if ((length - n * span) / 2 < length * 0.1) span = (length * 0.72) / n;
  const side = (length - n * span) / 2;
  return Array.from({ length: n + 1 }, (_, i) => side + i * span);
}
export function pylonStations(length: number, spacing: number): number[] {
  const n = spacing >= 60 ? clamp(Math.round(length / spacing), 1, 10) : length > 320 ? 2 : 1;
  return Array.from({ length: n }, (_, i) => ((i + 0.5) * length) / n);
}

function tower(r: Rig, s: number, H: number, lat: number, topLat: number, w: number, d: number): void {
  for (const e of [-1, 1]) {
    const bed = r.bed(s, e * lat), foot = r.pt(s, e * lat, 0), top = r.pt(s, e * topLat, H);
    if (r.c.water > bed + 0.3) r.box(s, e * lat, bed - 1, w + 4, r.c.water + 1.4 - bed + 1, d + 5, true, false); else r.box(s, e * lat, bed - 1.5, w + 2.5, 2.4, d + 3, true, false);
    r.bar([foot[0], bed - 1, foot[2]], foot, w, d, s); r.bar(foot, top, w * 0.92, d * 0.92, s);
  }
}

function suspension(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, T = suspensionTowers(L, b.pierSpacing), span = T.length > 1 ? T[1] - T[0] : L * 0.5, H = b.towerHeight || clamp(span / 7, 13, 170), lat = r.W + 0.9, low = 2.2;
  const w = clamp(H * 0.055, 1.3, 5), step = clamp(span / 26, 5, 15);
  // cable height above the road at s
  const cable = (s: number): number => {
    if (s < T[0]) { const t = s / T[0]; return lerp(1.2, H, t) - 4 * H * 0.06 * t * (1 - t); }
    if (s > T[T.length - 1]) { const t = (L - s) / (L - T[T.length - 1]); return lerp(1.2, H, t) - 4 * H * 0.06 * t * (1 - t); }
    let i = 0; while (i < T.length - 2 && s > T[i + 1]) i++;
    const t = (s - T[i]) / (T[i + 1] - T[i]); return low + (H - low) * (2 * t - 1) ** 2;
  };
  for (const s of T) {
    r.skin(b.material, b.colour); tower(r, s, H, lat, lat, w, w * 1.25);
    for (const u of [-3, H * 0.5, H - w * 0.8]) r.box(s, 0, u, lat * 2, w * 0.8, w * 0.8);
    if (H > 40) r.box(s, 0, H * 0.75, lat * 2, w * 0.7, w * 0.7);
    for (const e of [-1, 1]) beacon(r, s, e * lat, H + 0.4);
    if (b.lights) for (const e of [-1, 1]) for (const u of [3, H * 0.6, H]) { const q = r.pt(s, e * lat, u); r.c.light(q[0], q[1], q[2], 3.2, [255, 214, 150], 0.7); }
  }
  const marks = [0, ...T, L];
  r.paint(b.colour ?? [70, 78, 86], MAT.Metal);
  for (let i = 0; i < marks.length - 1; i++) {
    const n = Math.max(3, Math.round((marks[i + 1] - marks[i]) / step));
    for (let k = 0; k < n; k++) {
      const a = lerp(marks[i], marks[i + 1], k / n), c = lerp(marks[i], marks[i + 1], (k + 1) / n);
      for (const e of [-1, 1]) {
        r.link(a, e * lat, cable(a), c, e * lat, cable(c), clamp(H * 0.011, 0.32, 0.9));
        if (k && cable(a) > 1.5) r.link(a, e * lat, 0, a, e * lat, cable(a), 0.12);
      }
    }
  }
  r.skin('concrete');
  for (const [s, d] of [[0, 1], [L, -1]] as const) for (const e of [-1, 1]) { const q = Math.min(L, Math.max(0, s + d * 2)), y = r.bed(q, e * (lat + 1)) - 2; r.box(q, e * (lat + 1.4), y, 4.6, r.pt(q, 0, 1.6)[1] - y, 9, true, false); }
  const st = structStations(g, 7);
  for (const run of runs(st, (s) => r.gap(s) > ALOFT)) {
    deckBody(r, run, 'slab', () => 0.5, b.material, b.colour);
    r.paint(b.colour ?? [96, 106, 114], MAT.Metal); for (const e of [-1, 1]) r.rail(run, e * (r.W - 0.2), -2.6, 0.45, 0.45);
    for (let i = 0; i < run.length; i++) { r.link(run[i], -r.W, -2.4, run[i], r.W, -2.4, 0.4); for (const e of [-1, 1]) { r.link(run[i], e * (r.W - 0.2), -2.4, run[i], e * (r.W - 0.2), -0.4, 0.28); if (i) r.link(run[i - 1], e * (r.W - 0.2), i & 1 ? -2.4 : -0.5, run[i], e * (r.W - 0.2), i & 1 ? -0.5 : -2.4, 0.24); } }
  }
}

function cableStayed(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, T = pylonStations(L, b.pierSpacing), bay = L / T.length, reach = Math.min(bay * 0.48, 260), H = b.towerHeight || clamp(reach * 0.46, 14, 210);
  const centre = g.spec.medianWidth >= 2.4 && !RAIL_CORRIDORS.has(g.corridor), form = centre ? 'mast' : g.index % 2 ? 'A' : 'H', w = clamp(H * 0.05, 1.2, 5), lat = r.W + w * 0.6 + 0.3;
  for (const s of T) {
    r.skin(b.material === 'steel' ? 'steel' : b.material, b.colour ?? (b.material === 'concrete' ? [222, 224, 224] : undefined));
    if (form === 'mast') {
      r.box(s, 0, 0, Math.min(w, g.spec.medianWidth * 0.8), H, w * 1.5); pier(r, s, 2.2, { width: Math.max(b.pierWidth, w * 2), depth: Math.max(b.pierDepth, w * 1.6), form: 'wall' }, 0);
    } else {
      const topLat = form === 'A' ? w * 0.45 : lat * 0.78;
      tower(r, s, H, lat, topLat, w, w * 1.3); r.box(s, 0, -3.4, lat * 2, w * 0.9, w * 0.9);
      if (form === 'A') r.box(s, 0, H - w * 2.6, w * 1.9, w * 2.8, w * 1.25); else { r.box(s, 0, H * 0.62, lat * 1.75, w * 0.8, w * 0.8); r.box(s, 0, H - w, lat * 1.6, w * 0.8, w * 0.8); }
    }
    beacon(r, s, 0, H + 0.3);
    if (b.lights) for (const u of [4, H * 0.5, H]) { const q = r.pt(s, 0, u); r.c.light(q[0], q[1], q[2], 4, [214, 228, 255], 0.75); }
    r.paint(b.colour ?? [236, 238, 240], MAT.Metal);
    const n = clamp(Math.round(reach / 9), 4, 20);
    for (let k = 1; k <= n; k++) for (const d of [-1, 1]) {
      const q = s + (d * reach * (k + 0.4)) / (n + 0.4); if (q < 1 || q > L - 1) continue;
      const u = H * (0.45 + 0.52 * (k / n)), tl = form === 'H' ? lat * (1 - 0.22 * (u / H)) : 0;
      for (const e of form === 'mast' ? [0] : [-1, 1]) r.link(s, e * tl, u, q, e * (r.W - 0.1), 0.3, clamp(H * 0.0028, 0.12, 0.34));
    }
  }
  const st = structStations(g, 7);
  for (const run of runs(st, (s) => r.gap(s) > ALOFT)) deckBody(r, run, 'box', () => clamp(bay * 0.012 + 1.1, 1.4, 3), b.material, b.colour);
  // back-span piers where the stays do not reach
  r.skin('concrete'); for (const s of bays(L, 60)) if (T.every((t) => Math.abs(t - s) > reach * 1.02)) pier(r, s, 2, { width: b.pierWidth, depth: b.pierDepth, form: 'hammer' });
}

export type ArchKind = 'deck' | 'through' | 'tied';
export function archKind(clearance: number, span: number, spans: number): ArchKind { return clearance > span * 0.2 + 3 ? 'deck' : spans === 1 ? 'tied' : 'through'; }

function arch(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, inner = bays(L, Math.max(24, b.pierSpacing)), marks = [0, ...inner, L], st = structStations(g, 6);
  for (const run of runs(st, (s) => r.gap(s) > ALOFT)) deckBody(r, run, 'beam', () => 1.3, b.material, b.colour);
  for (let i = 0; i < marks.length - 1; i++) {
    let a = marks[i], c = marks[i + 1];
    const clear = r.gap((a + c) / 2), span = c - a, kind = archKind(clear, span, marks.length - 1), N = clamp(Math.round(span / 5), 8, 28);
    if (clear < 1.5) continue;
    r.skin(b.material, b.colour);
    if (kind === 'deck') {
      const rise = clear - 2.2, y = (t: number): number => -1.6 - rise * (2 * t - 1) ** 2, t0 = clamp(span * 0.02, 0.9, 2.4), ribs = r.W > 9 ? [-0.75, 0, 0.75] : [-0.7, 0.7];
      for (const k of ribs) for (let j = 0; j < N; j++) {
        r.link(lerp(a, c, j / N), k * r.W, y(j / N), lerp(a, c, (j + 1) / N), k * r.W, y((j + 1) / N), t0 * 0.9, t0 * 1.3);
        if (j && -y(j / N) > 3) r.link(lerp(a, c, j / N), k * r.W, y(j / N), lerp(a, c, j / N), k * r.W, -1.2, t0 * 0.5);
      }
      for (let j = 1; j < N; j += 2) r.link(lerp(a, c, j / N), -r.W * 0.7, y(j / N), lerp(a, c, j / N), r.W * 0.7, y(j / N), t0 * 0.5);
    } else {
      a += 1; c -= 1;
      const rise = b.towerHeight || clamp(span * 0.2, 6, 80), lat = r.W + 0.7, y = (t: number): number => rise * (1 - (2 * t - 1) ** 2), t0 = clamp(span * 0.013, 0.6, 2.2);
      for (const e of [-1, 1]) for (let j = 0; j < N; j++) {
        r.link(lerp(a, c, j / N), e * lat, y(j / N), lerp(a, c, (j + 1) / N), e * lat, y((j + 1) / N), t0, t0 * 1.35);
        if (j && y(j / N) > 1.5) r.link(lerp(a, c, j / N), e * lat, 0, lerp(a, c, j / N), e * lat, y(j / N), 0.16);
      }
      for (let j = 1; j < N; j++) if (y(j / N) > 6.2) { r.link(lerp(a, c, j / N), -lat, y(j / N), lerp(a, c, j / N), lat, y(j / N), t0 * 0.55); if (y((j + 1) / N) > 6.2) r.link(lerp(a, c, j / N), j & 1 ? -lat : lat, y(j / N), lerp(a, c, (j + 1) / N), j & 1 ? lat : -lat, y((j + 1) / N), t0 * 0.35); }
      if (kind === 'tied') { const run = structStations(g, 8, a, c); for (const e of [-1, 1]) r.rail(run, e * lat, -1.2, t0 * 0.9, 1.3); }
    }
  }
  r.skin(b.material === 'steel' ? 'concrete' : b.material, b.material === 'steel' ? undefined : b.colour);
  for (const s of inner) pier(r, s, 1.5, { width: b.pierWidth, depth: Math.max(b.pierDepth, 2.4), form: 'wall' });
}

/** Side trusses. `height(s)` is the top chord above the road; `pratt` picks verticals with inward diagonals over zigzag bracing. */
function trussPlanes(r: Rig, s0: number, s1: number, height: (t: number) => number, pratt: boolean, panel: number, t0: number, sloped: boolean): void {
  const n = Math.max(2, 2 * Math.round((s1 - s0) / panel / 2)), lat = r.W + 0.55, S = (i: number): number => lerp(s0, s1, i / n), top = (i: number): number => (sloped && (i === 0 || i === n) ? 0 : height(i / n));
  for (const e of [-1, 1]) for (let i = 0; i < n; i++) {
    r.link(S(i), e * lat, -0.4, S(i + 1), e * lat, -0.4, t0, t0 * 1.3); r.link(S(i), e * lat, top(i), S(i + 1), e * lat, top(i + 1), t0, t0 * 1.2);
    if (top(i) > 0.5 && (pratt || i % 2 === 0)) r.link(S(i), e * lat, -0.4, S(i), e * lat, top(i), t0 * 0.62);
    if ((sloped && i === 0) || (sloped && i === n - 1)) continue;
    const up = pratt ? i < n / 2 ? 1 : 0 : i & 1; // diagonals fall towards midspan (Pratt) or alternate (Warren)
    r.link(S(i), e * lat, up ? top(i) : -0.4, S(i + 1), e * lat, up ? -0.4 : top(i + 1), t0 * 0.6);
  }
  for (let i = 0; i <= n; i++) if (top(i) > 5.6) { r.link(S(i), -lat, top(i), S(i), lat, top(i), t0 * 0.7); if (i < n && top(i + 1) > 5.6) r.link(S(i), i & 1 ? lat : -lat, top(i), S(i + 1), i & 1 ? -lat : lat, top(i + 1), t0 * 0.36); }
}

function truss(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, inner = bays(L, Math.max(24, b.pierSpacing)), marks = [0, ...inner, L], H = b.towerHeight || clamp(5.8 + (L / (marks.length - 1)) * 0.035, 6.2, 14);
  for (const run of runs(structStations(g, 7), (s) => r.gap(s) > ALOFT)) deckBody(r, run, 'girders', () => 1.2, b.material, b.colour);
  r.skin(b.material, b.colour);
  for (let i = 0; i < marks.length - 1; i++) { const m = (marks[i] + marks[i + 1]) / 2; if (r.gap(m) > 1) trussPlanes(r, marks[i] + 0.6, marks[i + 1] - 0.6, () => H, g.index % 2 === 0, 6.5, 0.42, true); }
  r.skin(b.material === 'steel' ? 'concrete' : b.material);
  for (const s of inner) pier(r, s, 1.3, { width: b.pierWidth, depth: b.pierDepth, form: 'columns', reach: r.W + 0.8 });
}

function cantilever(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, spacing = b.pierSpacing >= 50 ? b.pierSpacing : Math.max(50, L * 0.5);
  const n = Math.max(2, Math.round(L / spacing)), T = Array.from({ length: n }, (_, i) => (L * (i + 0.5)) / n), bay = L / n, H = b.towerHeight || clamp(bay * 0.2, 9, 90);
  const height = (s: number): number => { const d = Math.min(...T.map((t) => Math.abs(t - s))) / (bay / 2); return lerp(6.4, H, Math.max(0, 1 - d) ** 1.5); };
  for (const run of runs(structStations(g, 7), (s) => r.gap(s) > ALOFT)) deckBody(r, run, 'girders', () => 1.4, b.material, b.colour);
  r.skin(b.material, b.colour); trussPlanes(r, Math.min(6, L * 0.05), L - Math.min(6, L * 0.05), (t) => height(lerp(0, L, t)), false, clamp(bay / 14, 6, 12), clamp(H * 0.022, 0.45, 1.3), true);
  for (const s of T) {
    r.skin(b.material, b.colour); for (const e of [-1, 1]) r.link(s, e * (r.W + 0.55), -0.4, s, e * (r.W + 0.55), H + 1.5, clamp(H * 0.035, 0.8, 2.2));
    for (const e of [-1, 1]) beacon(r, s, e * (r.W + 0.55), H + 1.6);
    r.skin('concrete'); pier(r, s, 1.5, { width: Math.max(b.pierWidth, 2.6), depth: Math.max(b.pierDepth, 3), form: 'columns', reach: r.W + 1 });
  }
}

function movable(r: Rig, leaf: Leaf): void {
  const g = r.g, b = g.bridge!, w = leaf.s1 - leaf.s0, W = r.W;
  const fixed = structStations(g, 6, 0, leaf.s0), rest = structStations(g, 6, leaf.s1, g.length);
  for (const part of [fixed, rest]) for (const run of runs(part, (s) => r.gap(s) > ALOFT)) deckBody(r, run, 'beam', () => 1.6, b.material, b.colour);
  r.skin('concrete');
  for (const s of bays(g.length, b.pierSpacing)) if (s < leaf.s0 - 8 || s > leaf.s1 + 8) pier(r, s, 1.6, { width: b.pierWidth, depth: b.pierDepth, form: 'wall' });
  for (const s of [leaf.s0 - 2, leaf.s1 + 2]) pier(r, s, 0.5, { width: W * 1.9, depth: 5, form: 'wall' }, 0);
  // moving parts are drawn as rigid leaves about their hinge; closed leaves lie flush below the carriageway ribbon
  const lift = leaf.style === 'lift' && leaf.open ? Math.max(8, b.clearance) : 0;
  const slab = (hinge: number, dir: 1 | -1, len: number, ang: number, up: number): void => {
    const p = pointAt(g, hinge, P()), m = r.m(hinge), c = Math.cos(ang), s = Math.sin(ang), at = (d: number, lat: number, y: number): V3 => { const f = (d * c - y * s) * dir; return [p.x + p.tx * f + p.nx * lat, p.y + up + d * s + y * c, p.z + p.tz * f + p.nz * lat]; };
    const quad = (q: [number, number, number][], nd: number, nl: number, ny: number): void => { const v = q.map((k) => at(...k)), f = (nd * c - ny * s) * dir; m.quad(...v[0], ...v[1], ...v[2], ...v[3], p.tx * f + p.nx * nl, nd * s + ny * c, p.tz * f + p.nz * nl, len, W * 2); };
    const T = leaf.open ? 0.02 : -0.06, B = -1.5;
    m.color([255, 255, 255]).mat(leaf.open ? MAT.Asphalt : MAT.Metal); quad([[0, -W, T], [len, -W, T], [len, W, T], [0, W, T]], 0, 0, 1);
    r.skin('steel', b.colour); r.m(hinge);
    quad([[0, -W, B], [len, -W, B * 0.6], [len, W, B * 0.6], [0, W, B]], 0, 0, -1); quad([[len, -W, B * 0.6], [len, W, B * 0.6], [len, W, T], [len, -W, T]], 1, 0, 0); quad([[0, -W, B], [0, W, B], [0, W, T], [0, -W, T]], -1, 0, 0);
    for (const e of [-1, 1]) { quad([[0, e * W, B], [len, e * W, B * 0.6], [len, e * W, T], [0, e * W, T]], 0, e, 0); if (leaf.open) for (const o of [0.5, 1]) { const a = at(0, e * (W - 0.1), o), z = at(len, e * (W - 0.1), o); m.beam(...a, ...z, 0.08); } }
  };
  if (leaf.style === 'lift') {
    slab(leaf.s0, 1, w, 0, lift);
    const H = Math.max(b.towerHeight, b.clearance + 9);
    for (const s of [leaf.s0 - 1.6, leaf.s1 + 1.6]) {
      r.skin(b.material, b.colour); for (const e of [-1, 1]) for (const d of [-1.2, 1.2]) r.link(s + d, e * (W + 0.9), -1, s + d, e * (W + 0.9), H, 0.55);
      for (let u = 1; u < H - 3; u += 4) for (const e of [-1, 1]) r.link(s - 1.2, e * (W + 0.9), u, s + 1.2, e * (W + 0.9), u + 4, 0.22);
      r.box(s, 0, H, W * 2 + 3, 1.6, 4); r.paint([70, 76, 82], MAT.Metal); for (const e of [-1, 1]) { r.box(s, e * (W + 0.9), Math.max(1, H - 4 - lift), 1.5, 3, 1.9); r.link(s, e * (W + 0.9), H, s < g.length / 2 ? leaf.s0 + 0.3 : leaf.s1 - 0.3, e * (W - 0.2), lift, 0.1); }
      beacon(r, s, 0, H + 1.6);
    }
    r.skin(b.material, b.colour); r.box(g.length / 2, 0, H, 1.2, 1.2, w);
  } else if (leaf.style === 'bascule') {
    const ang = leaf.open ? 1.12 : 0; slab(leaf.s0, 1, w / 2, ang, 0); slab(leaf.s1, -1, w / 2, ang, 0);
  } else {
    const ang = leaf.open ? 1.2 : 0, H = b.towerHeight || 9; slab(leaf.s0, 1, w, ang, 0);
    r.skin(b.material === 'steel' ? 'timber' : b.material, b.material === 'steel' ? undefined : b.colour); for (const e of [-1, 1]) r.box(leaf.s0 - 0.8, e * (W + 0.7), -1, 0.9, H + 1, 0.9); r.box(leaf.s0 - 0.8, 0, H - 0.4, W * 2 + 3, 0.8, 0.9);
    r.paint([60, 62, 66], MAT.Metal); for (const e of [-1, 1]) { const a = r.pt(leaf.s0 - 0.8, e * (W + 0.7), H), q = pointAt(g, leaf.s0, P()), f = Math.cos(ang) * w * 0.92; r.bar(a, [q.x + q.tx * f + q.nx * e * (W - 0.2), q.y + Math.sin(ang) * w * 0.92 + 0.4, q.z + q.tz * f + q.nz * e * (W - 0.2)], 0.12); }
  }
  // operator cabins, warning lights and traffic barriers
  for (const [s, d] of [[leaf.s0 - 3.5, -1], [leaf.s1 + 3.5, 1]] as const) {
    r.skin('brick').box(s, W + 2.4, -2, 3.4, 5, 3.4); r.paint([120, 160, 180], MAT.Glass).box(s, W + 2.4, 3, 3.2, 1.8, 3.2); r.paint([70, 84, 92]).box(s, W + 2.4, 4.8, 4, 0.35, 4);
    const q = clamp(s + d * 7, 1, g.length - 1); r.paint([210, 214, 216], MAT.Metal);
    for (const e of [-1, 1]) { r.box(q, e * (g.hw + 0.4), 0, 0.35, 1.2, 0.35); r.paint([250, 50, 40], leaf.open ? MAT.Beacon : MAT.Paint).box(q, e * (g.hw + 0.4), 1.9, 0.3, 0.3, 0.3); r.paint([224, 60, 50]); if (leaf.open) r.link(q, e * (g.hw + 0.3), 1.05, q, e * 0.15, 1.05, 0.14); else r.link(q, e * (g.hw + 0.4), 1.1, q, e * (g.hw + 0.6), 5, 0.14); }
  }
}

/** Masonry arcade with a trough on top; tall valleys get a second, wider tier. */
function aqueduct(r: Rig): void {
  const g = r.g, b = g.bridge!, L = g.length, inner = bays(L, clamp(b.pierSpacing, 8, 40)), marks = [0, ...inner, L], mat = b.material === 'steel' || b.material === 'composite' ? 'stone' : b.material, W = r.W + 0.2;
  for (const run of runs(structStations(g, 6), (s) => r.gap(s) > 0.6)) r.skin(mat, b.colour, 1.05).sweep(run, () => [[-W - 0.25, -0.7], [W + 0.25, -0.7], [W + 0.25, 0], [-W - 0.25, 0]]);
  const tier = (top: number, half: number): void => {
    for (let i = 0; i < marks.length - 1; i++) {
      const pw = Math.min(b.pierDepth * 0.5 + 0.4, (marks[i + 1] - marks[i]) * 0.2), a = marks[i] + (i ? pw : 0), c = marks[i + 1] - (i < marks.length - 2 ? pw : 0), mid = (a + c) / 2, R = (c - a) / 2, gap = r.gap(mid) - top;
      if (gap < 1.2) continue;
      const rise = Math.min(R, gap * 0.8), N = 10, y = (t: number): number => -top - 0.5 - rise * (1 - Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)));
      r.skin(mat, b.colour);
      for (let j = 0; j < N; j++) {
        const s0 = lerp(a, c, j / N), s1 = lerp(a, c, (j + 1) / N), m = r.m((s0 + s1) / 2), p = pointAt(g, (s0 + s1) / 2, P());
        for (const e of [-1, 1]) { const q = [r.pt(s0, e * half, y(j / N)), r.pt(s1, e * half, y((j + 1) / N)), r.pt(s1, e * half, -top), r.pt(s0, e * half, -top)]; m.quad(...q[0], ...q[1], ...q[2], ...q[3], p.nx * e, 0, p.nz * e, (c - a) / N, 1.5); }
        const q = [r.pt(s0, -half, y(j / N)), r.pt(s1, -half, y((j + 1) / N)), r.pt(s1, half, y((j + 1) / N)), r.pt(s0, half, y(j / N))]; m.quad(...q[0], ...q[1], ...q[2], ...q[3], 0, -1, 0, 1.5, half * 2);
      }
    }
    for (const s of inner) if (r.gap(s) - top > 0.8) { const y0 = Math.min(r.bed(s, half), r.bed(s, -half)) - 1.2, y1 = r.pt(s, 0, -top)[1]; r.skin(mat, b.colour, 0.97).box(s, 0, y0, half * 2, y1 - y0, b.pierDepth + 0.8, true, false); }
  };
  tier(0.7, W);
  const deep = Math.max(...marks.map((s) => r.gap(s)));
  if (deep > 17) { const t = 9.5; for (const run of runs(structStations(g, 6), (s) => r.gap(s) > t + 2)) r.skin(mat, b.colour, 1.05).sweep(run, () => [[-W - 0.9, -t - 0.7], [W + 0.9, -t - 0.7], [W + 0.9, -t], [-W - 0.9, -t]], false, true); tier(t + 0.7, W + 0.7); }
}

function beamLike(r: Rig, form: 'girders' | 'box' | 'beam' | 'thin', drop: number, style: PierStyle['form'], haunch = 0): void {
  const g = r.g, b = g.bridge!, S = bays(g.length, b.pierSpacing), bay = g.length / (S.length + 1);
  const depth = (s: number): number => { if (!haunch || !S.length) return drop; const d = Math.min(...S.map((q) => Math.abs(q - s))) / (bay / 2); return drop + haunch * Math.max(0, 1 - d) ** 2; };
  for (const run of runs(structStations(g, haunch ? 4 : 7), (s) => r.gap(s) > ALOFT)) deckBody(r, run, form, depth, b.material, b.colour);
  r.skin(b.material === 'steel' || b.material === 'composite' ? 'concrete' : b.material, b.material === 'steel' ? undefined : b.colour);
  for (const s of S) pier(r, s, depth(s), { width: b.pierWidth, depth: b.pierDepth, form: style });
}

/** Additional decks of multi-level structures: below the carriageway while they clear the ground, otherwise above it. */
export function extraDecks(r: Rig, count: number, spacing: number, mat: StructureMaterial, colour: RGB | undefined, columnGap: number): { below: number; above: number } {
  const g = r.g, mid = Math.max(r.gap(g.length * 0.3), r.gap(g.length * 0.5), r.gap(g.length * 0.7)), W = r.W;
  let below = 0; while (below < count - 1 && mid > (below + 1) * spacing + 5) below++;
  const above = count - 1 - below, st = structStations(g, 7), levels = [...Array.from({ length: below }, (_, i) => -(i + 1) * spacing), ...Array.from({ length: above }, (_, i) => (i + 1) * spacing)];
  for (const u of levels) for (const run of runs(st, (s) => (u < 0 ? r.gap(s) + u > 4 : r.gap(s) > Math.min(4, mid * 0.6)))) {
    r.skin(mat, colour).sweep(run, () => [[-W, u - 1.1], [W, u - 1.1], [W, u], [-W, u]], false, true);
    r.paint([255, 255, 255], MAT.Asphalt); r.sweep(run, () => [[-g.hw, u + 0.03], [g.hw, u + 0.03]].reverse() as [number, number][], true);
    r.skin(mat, colour, 1.05); for (const e of [-1, 1]) r.rail(run, e * (W - 0.15), u, 0.3, 1);
    r.paint([235, 236, 230]); r.detail(1, () => { for (let i = 0; i < run.length - 1; i += 1) { const a = run[i], q = [r.pt(a, 0.07, u + 0.05), r.pt(a + 3, 0.07, u + 0.05), r.pt(a + 3, -0.07, u + 0.05), r.pt(a, -0.07, u + 0.05)]; r.m(a).quad(...q[0], ...q[1], ...q[2], ...q[3], 0, 1, 0, 1, 1); } });
    const lo = Math.min(u, u < 0 ? u : u - spacing), n = Math.max(1, Math.round((run[run.length - 1] - run[0]) / columnGap)); r.skin(mat, colour);
    for (let i = 0; i <= n; i++) { const s = lerp(run[0] + 1, run[run.length - 1] - 1, i / n); for (const e of [-1, 1]) r.link(s, e * (W + 0.35), lo, s, e * (W + 0.35), lo + spacing, 0.8); r.link(s, -W - 0.7, u - 0.6, s, W + 0.7, u - 0.6, 0.9); }
  }
  return { below, above };
}

function decorations(r: Rig, run: number[], list: string[]): void {
  if (!list.length || run.length < 2) return;
  const s0 = run[0], len = run[run.length - 1] - s0, g = r.g, along = (gap: number, fn: (s: number, side: number, i: number) => void): void => { const n = Math.max(1, Math.floor(len / gap)); for (let i = 0; i < n; i++) for (const e of [-1, 1]) fn(s0 + ((i + 0.5) * len) / n, e, i); };
  const lat = r.W - 0.45;
  if (list.includes('planters')) r.detail(1, () => along(14, (s, e, i) => { r.skin('stone').box(s, e * lat, 0.15, 0.7, 0.5, 2.2); const p = r.pt(s, e * lat, 0.8); r.paint(i & 1 ? [92, 128, 60] : [150, 90, 96], MAT.Foliage); r.m(s).blob(p[0], p[1], p[2], 0.55, 0.4, 0.55, 7, 4, 0.3, i); }));
  if (list.includes('banners') || list.includes('flags')) along(list.includes('flags') ? 24 : 36, (s, e, i) => { r.paint([190, 194, 198], MAT.Metal).box(s, e * (r.W - 0.05), 0.1, 0.12, 6.4, 0.12); const c: RGB[] = [[232, 120, 40], [40, 110, 190], [40, 150, 90], [200, 50, 70]]; r.paint(c[i % 4], MAT.Paint); if (list.includes('banners')) r.box(s, e * (r.W - 0.65), 3.2, 1, 2.8, 0.05); else r.box(Math.min(g.length, s + 0.9), e * (r.W - 0.05), 5.3, 0.05, 1.1, 1.7); });
  if (list.includes('statues')) for (const s of [s0 + 1.5, s0 + len - 1.5]) for (const e of [-1, 1]) { const p = r.pt(s, e * (r.W + 1.2), 0); r.skin('stone').box(s, e * (r.W + 1.2), -3, 2.2, 4.6, 2.2); r.c.prop('statue', p[0], p[1] + 1.6, p[2], 0, 0.7); }
  if (list.includes('viewpoint') && r.gap(s0 + len / 2) > ALOFT) for (const e of [-1, 1]) { const s = s0 + len / 2; r.skin('concrete').box(s, e * (r.W + 1.6), -0.6, 3.4, 0.75, 9); r.paint([170, 205, 215], MAT.Glass).box(s, e * (r.W + 3.2), 0.15, 0.06, 1.1, 9); const p = r.pt(s, e * (r.W + 1.4), 0.15); r.c.prop('bench', p[0], p[1], p[2], 0, 1); }
}

export function buildBridge(g: RoadGeo, c: StructCtx): void {
  const b = g.bridge!, r = new Rig(g, c), st = structStations(g, 5), leaf = leafOf(g), type = b.type;
  if (leaf) movable(r, leaf);
  else if (type === 'suspension') suspension(r);
  else if (type === 'cable_stayed') cableStayed(r);
  else if (type === 'arch') arch(r);
  else if (type === 'truss') truss(r);
  else if (type === 'cantilever') cantilever(r);
  else if (type === 'aqueduct') aqueduct(r);
  else if (type === 'box_girder') beamLike(r, 'box', clamp(b.pierSpacing * 0.035, 1.4, 4), 'wall', clamp(b.pierSpacing * 0.045, 0.8, 6));
  else if (type === 'pedestrian') {
    beamLike(r, 'thin', 0.35, b.material === 'timber' ? 'trestle' : 'round');
    // slender stiffening arch gives footbridges their silhouette
    if (g.length > 40 && b.material !== 'timber') { r.paint(b.colour ?? [226, 230, 232], MAT.Metal); const H = b.towerHeight || clamp(g.length * 0.09, 4, 16), N = 24, a = g.length * 0.12, z = g.length * 0.88, y = (t: number): number => H * 4 * t * (1 - t); for (let j = 0; j < N; j++) for (const e of [-1, 1]) { const l = (t: number): number => e * (r.W + 0.4 + 0.10 * y(t)); r.link(lerp(a, z, j / N), l(j / N), y(j / N), lerp(a, z, (j + 1) / N), l((j + 1) / N), y((j + 1) / N), 0.42); if (j) r.link(lerp(a, z, j / N), l(j / N), y(j / N), lerp(a, z, j / N), e * r.W, 0.1, 0.06); } }
  } else if (type === 'railway') { beamLike(r, 'girders', 2.4, 'wall'); r.skin(b.material, b.colour, 0.92); for (const run of runs(st, (s) => r.gap(s) > ALOFT)) for (const e of [-1, 1]) r.rail(run, e * (r.W + 0.2), -2, 0.35, 3); } else if (type === 'highway') beamLike(r, 'girders', 1.9, 'columns');
  else if (type === 'multi_level') beamLike(r, 'box', 1.8, 'columns');
  else beamLike(r, 'beam', 1.6, 'hammer');
  if (b.deckCount > 1 && !leaf && type !== 'aqueduct') extraDecks(r, b.deckCount, b.deckSpacing, b.material, b.colour, Math.min(18, b.pierSpacing));
  approaches(r, st, b.material, b.colour);

  const open = leaf?.open ? leaf : null, shown = runs(st, (s) => r.gap(s) > 0.7 && clearOfJunctions(g, s) && !(open && s > open.s0 && s < open.s1)), up = g.sw > 0.3 ? 0.16 : 0.02;
  for (const run of shown) {
    if (type !== 'aqueduct') for (const e of [-1, 1]) railing(r, run, e * (r.W - 0.12), b.railing, up, b.colour ?? MATERIAL_RGB[b.material], b.material);
    if (b.barriers && g.sw > 0.3) for (const e of [-1, 1]) { r.paint([196, 200, 202], MAT.Metal); r.rail(run, e * (g.hw + 0.25), 0.5, 0.1, 0.32); r.detail(1, () => { for (let i = 0; i < run.length; i++) post(r, run[i], e * (g.hw + 0.25), 0.1, 0.6, 0.12); }); } else if (b.barriers) { r.skin('concrete'); for (const e of [-1, 1]) r.sweep(run, () => [[e * (g.hw + 0.3) - 0.3, 0], [e * (g.hw + 0.3) + 0.3, 0], [e * (g.hw + 0.3) + 0.1, 0.9], [e * (g.hw + 0.3) - 0.1, 0.9]]); }
    if (b.lights) deckLights(r, run, -0.25, type === 'pedestrian' ? [190, 225, 255] : [255, 214, 150]);
    if (type === 'pedestrian' && b.lights) for (let s = run[0] + 6; s < run[run.length - 1]; s += 18) { const p = r.pt(s, 0, 1); c.light(p[0], p[1], p[2], 1.2, [210, 230, 255], 0.5); }
    decorations(r, run, b.decorations);
  }
}

/* ------------------------------------------------------------------ */
/* Elevated viaducts                                                   */
/* ------------------------------------------------------------------ */

export function buildElevated(g: RoadGeo, c: StructCtx): void {
  const e = g.elevated!, r = new Rig(g, c), st = structStations(g, 5), rail = RAIL_CORRIDORS.has(g.corridor), light = g.corridor === 'pedestrian' || g.corridor === 'bicycle', drop = light ? 0.9 : rail ? 2 : clamp(0.9 + e.pillarSpacing * 0.028, 1.3, 3);
  for (const run of runs(st, (s) => r.gap(s) > ALOFT)) deckBody(r, run, light ? 'thin' : 'box', () => drop, e.material, e.colour);
  r.skin(e.material === 'steel' ? 'steel' : e.material, e.colour);
  for (const s of bays(g.length, e.pillarSpacing)) if (r.gap(s) > ALOFT) pier(r, s, drop, { width: light ? Math.min(1, e.pillarWidth) : e.pillarWidth, depth: Math.max(0.8, e.pillarWidth * 0.8), form: light || r.W < 4 ? 'round' : r.W > 12 ? 'columns' : 'hammer' });
  if (e.levels > 1) extraDecks(r, e.levels, 6.5, e.material, e.colour, Math.min(20, e.pillarSpacing));
  approaches(r, st, e.material, e.colour);
  for (const run of runs(st, (s) => r.gap(s) > 0.7 && clearOfJunctions(g, s))) {
    for (const k of [-1, 1]) if (light) railing(r, run, k * (r.W - 0.1), 'steel', 0.16, [90, 98, 106], 'steel'); else if (e.barriers) { r.skin(e.material === 'steel' ? 'concrete' : e.material, e.colour, 1.04); r.rail(run, k * (r.W - 0.12), 0, 0.26, rail ? 1.25 : 0.95); } else railing(r, run, k * (r.W - 0.1), 'steel', 0.02, [90, 98, 106], 'steel');
    if (e.lights) deckLights(r, run, -0.3, [255, 220, 160]);
  }
}

