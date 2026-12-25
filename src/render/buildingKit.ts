/** Architectural vocabulary shared by every procedural building. */
import type { Building, BuildingTemplate, RGB } from '../core/types';
import { clamp } from '../core/geometry';
import { hexToRgb, makeRng, mixRgb, scaleRgb, type Rng } from './math';
import { MAT, MeshBuilder, WIN } from './MeshBuilder';
import type { LightSource, PropKind, PropPool } from './instances';

export interface SmokeSource { x: number; y: number; z: number; size: number; color: RGB; alpha: number }

/** Where non-mesh by-products of a building go. */
export interface BuildingSinks {
  props: PropPool | null;
  lights: LightSource[];
  smoke: SmokeSource[];
  /** x, z, radius, strength ground glow. */
  pools: [number, number, number, number][];
}
export const emptySinks = (): BuildingSinks => ({ props: null, lights: [], smoke: [], pools: [] });

export const WHITE: RGB = [236, 237, 234];
export const CONCRETE: RGB = [172, 170, 164];
export const DARK: RGB = [58, 62, 68];
export const STEEL: RGB = [150, 157, 163];
export const PAVE: RGB = [176, 170, 158];
export const TILE_RED: RGB = [158, 74, 48];

export class Kit {
  readonly rng: Rng;
  readonly c1: RGB; readonly c2: RGB; readonly c3: RGB;
  readonly w: number; readonly d: number; readonly h: number;
  readonly floors: number; readonly fh: number;
  readonly tags: Set<string>;
  readonly id: string;
  readonly cos: number; readonly sin: number;

  constructor(
    readonly m: MeshBuilder, readonly b: Building, readonly t: BuildingTemplate | undefined,
    readonly baseY: number, readonly detail: number, readonly out: BuildingSinks, seed: number,
  ) {
    this.rng = makeRng(seed + (b.variant | 0) * 7919);
    const pal = b.palette?.length ? b.palette : t?.palette ?? [];
    const j = 0.94 + this.rng() * 0.12;
    this.c1 = b.customColor ? hexToRgb(b.customColor) : scaleRgb(hexToRgb(pal[0]), j);
    this.c2 = scaleRgb(hexToRgb(pal[1], WHITE), j);
    this.c3 = hexToRgb(pal[2], DARK);
    this.w = clamp(b.width || 10, 2, 900); this.d = clamp(b.depth || 10, 2, 900);
    this.floors = clamp(Math.round(b.floors || 1), 1, 120);
    this.h = clamp(b.height || this.floors * 3.3, 1, 600);
    this.fh = this.h / this.floors;
    this.tags = new Set(t?.tags ?? []);
    this.id = b.templateId;
    this.cos = Math.cos(b.rotation); this.sin = Math.sin(b.rotation);
  }

  pick<T>(a: readonly T[]): T { return a[Math.floor(this.rng() * a.length) % a.length]; }
  chance(p: number): boolean { return this.rng() < p; }
  range(a: number, b: number): number { return a + (b - a) * this.rng(); }
  has(...t: string[]): boolean { return t.some((x) => this.tags.has(x)); }

  /** Run geometry that disappears with distance; skipped entirely below the needed detail tier. */
  fine(tier: number, fn: () => void): void {
    if (this.detail < tier) return;
    const p = this.m.detail;
    this.m.detail = true;
    fn();
    this.m.detail = p;
  }

  world(x: number, z: number): [number, number] {
    return [this.b.x + x * this.cos + z * this.sin, this.b.z - x * this.sin + z * this.cos];
  }
  prop(kind: PropKind, x: number, z: number, scale = 1, rot = 0, color: RGB = [255, 255, 255], y = 0.05, alpha = 255): void {
    const [wx, wz] = this.world(x, z);
    this.out.props?.add(kind, wx, this.baseY + y, wz, this.b.rotation + rot, scale, color, scale, alpha);
  }
  tree(x: number, z: number, scale = 1, kind?: PropKind): void {
    const k = kind ?? this.pick(this.b.style === 'indian' ? ['neem', 'oak', 'palm', 'neem'] as const : ['oak', 'oak', 'neem', 'pine'] as const);
    const t = this.range(0.84, 1.08);
    this.prop(k, x, z, scale * this.range(0.8, 1.15), this.rng() * 6.28, [240 * t, 250 * t, 232 * t]);
  }
  light(x: number, y: number, z: number, size: number, color: RGB, strength = 1): void {
    const [wx, wz] = this.world(x, z);
    this.out.lights.push({ x: wx, y: this.baseY + y, z: wz, size, color, strength });
  }
  glow(x: number, z: number, r: number, s: number): void { const [wx, wz] = this.world(x, z); this.out.pools.push([wx, wz, r, s]); }
  smoke(x: number, y: number, z: number, size: number, color: RGB = [214, 214, 214], alpha = 0.34): void {
    if (this.b.status !== 'active') return;
    const [wx, wz] = this.world(x, z);
    this.out.smoke.push({ x: wx, y: this.baseY + y, z: wz, size, color, alpha });
  }

  /* ------------------------------ massing ----------------------------- */

  paint(c: RGB, ao = 1): MeshBuilder { return this.m.color(c, ao).mat(MAT.Paint); }

  /** Windowed box without a roof. `bay` is the target window spacing. */
  walls(cx: number, cz: number, w: number, d: number, y: number, floors: number, fh: number, win: number, c: RGB, bay = 3.2): void {
    this.outline([[cx - w / 2, cz - d / 2], [cx + w / 2, cz - d / 2], [cx + w / 2, cz + d / 2], [cx - w / 2, cz + d / 2]], y, floors, fh, win, c, bay);
  }
  outline(pts: readonly (readonly [number, number])[], y: number, floors: number, fh: number, win: number, c: RGB, bay = 3.2): void {
    this.m.color(c).mat(MAT.Facade, win, clamp(Math.round(fh * 10), 5, 255), clamp(Math.round(bay * 10), 5, 255));
    this.m.prism(pts, y, floors * fh, bay, floors, false);
  }
  /** Windowed ellipse / cylinder tower. */
  drum(cx: number, cz: number, r0: number, r1: number, y: number, floors: number, fh: number, win: number, c: RGB, bay = 3, seg = 24, rz0 = r0, rz1 = r1): void {
    this.m.color(c).mat(MAT.Facade, win, clamp(Math.round(fh * 10), 5, 255), clamp(Math.round(bay * 10), 5, 255));
    this.m.cylinder(cx, y, cz, r0, r1, floors * fh, seg, false, rz0, rz1, Math.max(4, Math.round((Math.PI * (r0 + rz0)) / bay)), floors);
  }
  shopfront(cx: number, cz: number, w: number, d: number, y: number, h: number, c: RGB): void { this.walls(cx, cz, w, d, y, 1, h, WIN.Shop, c, 4.2); }

  slab(cx: number, cz: number, w: number, d: number, y: number, t: number, c: RGB): void { this.paint(c).box(cx, y, cz, w, t, d, true, true); }

  roof(cx: number, cz: number, w: number, d: number, y: number, c: RGB = [138, 134, 126]): void { this.m.color(c).mat(MAT.RoofFlat).plate(cx, y, cz, w, d); }

  parapet(cx: number, cz: number, w: number, d: number, y: number, h: number, c: RGB, t = 0.3): void {
    const m = this.paint(c);
    m.box(cx, y, cz + d / 2 - t / 2, w, h, t).box(cx, y, cz - d / 2 + t / 2, w, h, t);
    m.box(cx - w / 2 + t / 2, y, cz, t, h, d - t * 2).box(cx + w / 2 - t / 2, y, cz, t, h, d - t * 2);
  }
  flatRoof(cx: number, cz: number, w: number, d: number, y: number, c: RGB, h = 0.9): void { this.roof(cx, cz, w, d, y); this.parapet(cx, cz, w, d, y, h, c); }

  /** Pitched roof; ridge runs along x when alongX. Gable ends are filled with wall colour. */
  gable(cx: number, cz: number, w: number, d: number, y: number, rise: number, alongX: boolean, c: RGB, wall: RGB, over = 0.5, mat: number = MAT.RoofTile): void {
    const m = this.m, L = (alongX ? w : d) / 2, S = (alongX ? d : w) / 2;
    const P = (l: number, yy: number, s: number): [number, number, number] => (alongX ? [cx + l, yy, cz + s] : [cx + s, yy, cz + l]);
    const slope = rise / S, eo = over * slope, len = Math.hypot(S + over, rise + eo), ny = S / Math.hypot(S, rise), ns = rise / Math.hypot(S, rise);
    m.color(c).mat(mat);
    for (const s of [-1, 1]) {
      const a = P(-L - over, y - eo, s * (S + over)), b = P(L + over, y - eo, s * (S + over)), e = P(L + over, y + rise, 0), f = P(-L - over, y + rise, 0);
      m.quad(...a, ...b, ...e, ...f, alongX ? 0 : s * ns, ny, alongX ? s * ns : 0, L * 2, len);
      const a2 = P(-L - over, y - eo - 0.18, s * (S + over)), b2 = P(L + over, y - eo - 0.18, s * (S + over));
      m.quad(...a2, ...b2, ...b, ...a, alongX ? 0 : s, 0, alongX ? s : 0, 1, 0.1);
    }
    m.color(wall).mat(MAT.Paint);
    for (const e of [-1, 1]) m.face(...P(e * L, y, -S), ...P(e * L, y, S), ...P(e * L, y + rise, 0), alongX ? e : 0, 0, alongX ? 0 : e);
    // verge underside reads as thickness
    for (const e of [-1, 1]) for (const s of [-1, 1]) {
      const p = P(e * (L + over), y - eo, s * (S + over)), q = P(e * (L + over), y + rise, 0);
      m.quad(...p, ...q, q[0], q[1] - 0.18, q[2], p[0], p[1] - 0.18, p[2], alongX ? e : 0, 0, alongX ? 0 : e);
    }
  }

  hip(cx: number, cz: number, w: number, d: number, y: number, rise: number, c: RGB, over = 0.5, ridge = -1, mat: number = MAT.RoofTile): void {
    const m = this.m.color(c).mat(mat), W = w / 2 + over, D = d / 2 + over;
    const r = ridge >= 0 ? ridge : Math.max(0, Math.abs(W - D));
    const rx = W >= D ? r : 0, rz = W >= D ? 0 : r, t = y + rise;
    const nl = (run: number): [number, number] => { const l = Math.hypot(run, rise); return [rise / l, run / l]; };
    const [nz, ny] = nl(D - rz), [nx, ny2] = nl(W - rx);
    const lz = Math.hypot(D - rz, rise), lx = Math.hypot(W - rx, rise);
    for (const s of [-1, 1]) {
      m.quad(cx - W, y, cz + s * D, cx + W, y, cz + s * D, cx + rx, t, cz + s * rz, cx - rx, t, cz + s * rz, 0, ny, s * nz, W * 2, lz);
      m.quad(cx + s * W, y, cz - D, cx + s * W, y, cz + D, cx + s * rx, t, cz + rz, cx + s * rx, t, cz - rz, s * nx, ny2, 0, D * 2, lx);
    }
    m.color(scaleRgb(c, 0.6)).mat(MAT.Paint);
    m.quad(cx - W, y, cz - D, cx + W, y, cz - D, cx + W, y, cz + D, cx - W, y, cz + D, 0, -1, 0);
  }

  /** Mansard: steep tiled skirt with dormers, flat top. */
  mansard(cx: number, cz: number, w: number, d: number, y: number, rise: number, c: RGB): void {
    const i = rise * 0.42;
    this.m.color(c).mat(MAT.RoofTile);
    this.frustum(cx, cz, w + 0.4, d + 0.4, w - i * 2, d - i * 2, y, rise);
    this.roof(cx, cz, w - i * 2, d - i * 2, y + rise, [104, 104, 106]);
    this.fine(1, () => {
      for (const s of [-1, 1]) for (let x = -w / 2 + 2.2; x < w / 2 - 1.6; x += 3.6) this.dormer(cx + x, cz + s * (d / 2 - i * 0.35), y + 0.35, s, c);
    });
  }
  private dormer(x: number, z: number, y: number, s: number, c: RGB): void {
    this.paint(WHITE).box(x, y, z, 1.3, 1.6, 1.1);
    this.m.color([88, 104, 116]).mat(MAT.Glass).box(x, y + 0.2, z + s * 0.53, 0.9, 1.15, 0.08);
    this.paint(scaleRgb(c, 0.85)).box(x, y + 1.6, z, 1.6, 0.18, 1.3);
  }

  /** Four-sided tapered block using the current colour/material. */
  frustum(cx: number, cz: number, w0: number, d0: number, w1: number, d1: number, y: number, h: number): void {
    const m = this.m, a = w0 / 2, b = d0 / 2, c = w1 / 2, e = d1 / 2, t = y + h;
    const lx = Math.hypot(h, a - c) || 1, lz = Math.hypot(h, b - e) || 1;
    for (const s of [-1, 1]) {
      m.quad(cx - a, y, cz + s * b, cx + a, y, cz + s * b, cx + c, t, cz + s * e, cx - c, t, cz + s * e, 0, (b - e) / lz, (s * h) / lz, w0, lz);
      m.quad(cx + s * a, y, cz - b, cx + s * a, y, cz + b, cx + s * c, t, cz + e, cx + s * c, t, cz - e, (s * h) / lx, (a - c) / lx, 0, d0, lx);
    }
  }

  /** Barrel vault along x or z. */
  vault(cx: number, cz: number, w: number, d: number, y: number, rise: number, alongX: boolean, c: RGB, mat: number = MAT.Metal, seg = 8): void {
    const m = this.m.color(c).mat(mat), L = (alongX ? w : d) / 2, S = (alongX ? d : w) / 2;
    for (let i = 0; i < seg; i++) {
      const a = Math.PI * (i / seg), b = Math.PI * ((i + 1) / seg);
      const s0 = Math.cos(a) * S, y0 = Math.sin(a) * rise, s1 = Math.cos(b) * S, y1 = Math.sin(b) * rise, mid = (a + b) / 2;
      const ns = Math.cos(mid) * rise, nyy = Math.sin(mid) * S, l = Math.hypot(ns, nyy) || 1;
      if (alongX) m.quad(cx - L, y + y0, cz + s0, cx + L, y + y0, cz + s0, cx + L, y + y1, cz + s1, cx - L, y + y1, cz + s1, 0, nyy / l, ns / l, L * 2, 1.5);
      else m.quad(cx + s0, y + y0, cz - L, cx + s0, y + y0, cz + L, cx + s1, y + y1, cz + L, cx + s1, y + y1, cz - L, ns / l, nyy / l, 0, L * 2, 1.5);
    }
    for (const e of [-1, 1]) for (let i = 1; i < seg - 1; i++) {
      const q = (k: number): [number, number, number] => { const a = Math.PI * (k / seg), s = Math.cos(a) * S, yy = y + Math.sin(a) * rise; return alongX ? [cx + e * L, yy, cz + s] : [cx + s, yy, cz + e * L]; };
      m.face(...q(0), ...q(i), ...q(i + 1), alongX ? e : 0, 0, alongX ? 0 : e);
      if (i === seg - 2) m.face(...q(0), ...q(i + 1), ...q(seg), alongX ? e : 0, 0, alongX ? 0 : e);
    }
  }

  /* ------------------------------ details ----------------------------- */

  column(x: number, z: number, y: number, h: number, r: number, c: RGB, seg = 8): void {
    this.paint(c).cylinder(x, y, z, r, r * 0.86, h, seg, false);
    this.m.box(x, y, z, r * 2.5, 0.25, r * 2.5).box(x, y + h - 0.3, z, r * 2.5, 0.3, r * 2.5);
  }
  /** Row of columns with entablature and pediment on the +Z face. */
  portico(cx: number, z: number, w: number, y: number, h: number, depth: number, n: number, c: RGB, pediment = true): void {
    for (let i = 0; i < n; i++) this.column(cx - w / 2 + 0.7 + ((w - 1.4) * i) / Math.max(1, n - 1), z + depth - 0.8, y, h, Math.min(0.55, w / n / 3.2), c);
    this.slab(cx, z + depth / 2, w + 0.6, depth + 0.4, y + h, 0.8, c);
    if (pediment) this.gable(cx, z + depth / 2, w + 0.6, depth + 0.4, y + h + 0.8, w * 0.16, false, scaleRgb(c, 0.86), c, 0.25, MAT.Paint);
    for (let i = 0; i < 4; i++) this.slab(cx, z + depth / 2 + 0.4 + (3 - i) * 0.35, w + 1.6, depth + 0.4, y - 0.2 - (4 - i - 1) * 0.001 - (0.18 * (3 - i)), 0.2, scaleRgb(c, 0.94));
  }

  /** Continuous balcony slabs with railings on the ±Z faces. */
  balconies(cx: number, cz: number, w: number, d: number, y: number, floors: number, fh: number, c: RGB, rail: 'solid' | 'glass' | 'jali', bays = 3, sides: number[] = [-1, 1]): void {
    const bw = (w / bays) * 0.62;
    for (const s of sides) for (let f = 1; f < floors; f++) for (let i = 0; i < bays; i++) {
      const x = cx - w / 2 + (w * (i + 0.5)) / bays, z = cz + s * (d / 2 + 0.65), yy = y + f * fh;
      this.paint(scaleRgb(c, 0.96)).box(x, yy - 0.12, z, bw, 0.16, 1.3, true, true);
      if (rail === 'glass') this.m.color([150, 190, 200]).mat(MAT.Glass); else this.m.color(rail === 'jali' ? scaleRgb(c, 0.82) : c).mat(MAT.Paint);
      this.m.box(x, yy, z + s * 0.6, bw, 0.95, 0.08);
      this.m.box(x - bw / 2, yy, z, 0.08, 0.95, 1.2).box(x + bw / 2, yy, z, 0.08, 0.95, 1.2);
    }
  }

  /** Projecting string courses at every nth floor. */
  bands(cx: number, cz: number, w: number, d: number, y: number, floors: number, fh: number, c: RGB, every = 1, out = 0.18, t = 0.22): void {
    for (let f = every; f <= floors; f += every) this.slab(cx, cz, w + out * 2, d + out * 2, y + f * fh - t, t, c);
  }
  /** Classical cornice. */
  cornice(cx: number, cz: number, w: number, d: number, y: number, c: RGB): void {
    this.slab(cx, cz, w + 0.5, d + 0.5, y - 0.45, 0.25, c);
    this.slab(cx, cz, w + 1.0, d + 1.0, y - 0.2, 0.3, c);
  }

  awning(x: number, z: number, y: number, w: number, depth: number, c: RGB, s = 1): void {
    const m = this.m.color(c).mat(MAT.Paint);
    const l = Math.hypot(depth, 0.7);
    m.quad(x - w / 2, y, z, x + w / 2, y, z, x + w / 2, y - 0.7, z + s * depth, x - w / 2, y - 0.7, z + s * depth, 0, depth / l, (s * 0.7) / l, w, depth);
    m.quad(x - w / 2, y - 0.04, z, x + w / 2, y - 0.04, z, x + w / 2, y - 0.74, z + s * depth, x - w / 2, y - 0.74, z + s * depth, 0, -depth / l, (-s * 0.7) / l);
    m.quad(x - w / 2, y - 0.7, z + s * depth, x + w / 2, y - 0.7, z + s * depth, x + w / 2, y - 0.95, z + s * depth, x - w / 2, y - 0.95, z + s * depth, 0, 0, s);
  }
  sign(x: number, y: number, z: number, w: number, h: number, c: RGB, d = 0.25): void {
    this.m.color(c).mat(MAT.Sign).box(x, y, z, w, h, d);
    this.fine(1, () => { // letter strokes
      const n = Math.min(9, Math.floor(w / (h * 0.75)));
      this.m.color([250, 250, 244]).mat(MAT.Sign);
      for (let i = 0; i < n; i++) this.m.box(x - (n - 1) * h * 0.32 + i * h * 0.64, y + h * 0.26, z + d / 2 + 0.03, h * this.range(0.24, 0.44), h * this.range(0.36, 0.5), 0.05);
    });
  }

  /** Rooftop clutter: stair head, tanks, condensers, dishes. */
  rooftop(cx: number, cz: number, w: number, d: number, y: number, indian: boolean): void {
    if (Math.min(w, d) < 4.5) return;
    const sx = this.pick([-1, 1]);
    this.paint(indian ? this.c2 : [186, 184, 178]).box(cx + sx * w * 0.24, y, cz - d * 0.16, Math.min(4.4, w * 0.3), 2.5, Math.min(4.4, d * 0.32));
    this.fine(1, () => {
      if (indian) {
        const n = 1 + Math.floor(this.rng() * 3);
        for (let i = 0; i < n; i++) {
          const x = cx - sx * w * 0.24 + i * 1.9 * sx, z = cz - d * 0.22;
          this.paint([150, 146, 140]).box(x, y, z, 1.5, 0.5, 1.5);
          this.paint(this.chance(0.75) ? [30, 31, 34] : [214, 216, 218]).cylinder(x, y + 0.5, z, 0.68, 0.68, 1.35, 10);
        }
      }
      const n = clamp(Math.round((w * d) / 90), 1, 9);
      for (let i = 0; i < n; i++) {
        const x = cx + this.range(-0.38, 0.38) * w, z = cz + this.range(0.02, 0.4) * d;
        this.paint([196, 198, 198]).box(x, y + 0.15, z, 1.5, 1, 1);
        this.paint([60, 64, 68]).cylinder(x, y + 1.15, z, 0.38, 0.38, 0.08, 8);
      }
    });
  }
  solarRoof(cx: number, cz: number, w: number, d: number, y: number): void {
    for (let z = -d / 2 + 1.4; z < d / 2 - 1; z += 2.4) this.panelRow(cx, cz + z, y + 0.35, w, 1.8);
  }
  /** Tilted photovoltaic row facing +Z (south at rotation 0). */
  panelRow(cx: number, z: number, y: number, w: number, len: number): void {
    const c = Math.cos(0.42) * len, s = Math.sin(0.42) * len, m = this.m.color([40, 58, 96]).mat(MAT.Solar);
    m.quad(cx - w / 2, y, z + c / 2, cx + w / 2, y, z + c / 2, cx + w / 2, y + s, z - c / 2, cx - w / 2, y + s, z - c / 2, 0, Math.cos(0.42), Math.sin(0.42), Math.round(w / 1.1), 2);
    m.color([120, 124, 128]).mat(MAT.Paint).quad(cx - w / 2, y - 0.03, z + c / 2, cx + w / 2, y - 0.03, z + c / 2, cx + w / 2, y + s - 0.03, z - c / 2, cx - w / 2, y + s - 0.03, z - c / 2, 0, -Math.cos(0.42), -Math.sin(0.42));
  }
  helipad(cx: number, cz: number, y: number, r: number): void {
    this.paint([92, 98, 104]).cylinder(cx, y, cz, r, r, 0.5, 20);
    this.paint([236, 236, 230]);
    const p = y + 0.56;
    this.m.plate(cx - r * 0.3, p, cz, r * 0.16, r).plate(cx + r * 0.3, p, cz, r * 0.16, r).plate(cx, p, cz, r * 0.5, r * 0.16);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283; this.m.color([90, 255, 120]).mat(MAT.Lamp).box(cx + Math.cos(a) * r * 0.94, y + 0.5, cz + Math.sin(a) * r * 0.94, 0.25, 0.15, 0.25); }
  }
  /** Small domed Rajput pavilion. */
  chhatri(x: number, z: number, y: number, s: number, c: RGB): void {
    this.slab(x, z, s * 1.25, s * 1.25, y, 0.25, c);
    for (const a of [-1, 1]) for (const b of [-1, 1]) this.paint(c).box(x + a * s * 0.42, y + 0.25, z + b * s * 0.42, s * 0.14, s * 0.95, s * 0.14);
    this.slab(x, z, s * 1.45, s * 1.45, y + 0.25 + s * 0.95, s * 0.12, c);
    this.paint(mixRgb(c, WHITE, 0.25)).onion(x, y + 0.25 + s * 1.07, z, s * 0.52, 10);
  }
  /** Flat (or raised, when h > 0) elliptical ring. */
  ring(cx: number, y: number, cz: number, rx: number, rz: number, t: number, c: RGB, h = 0): void {
    const m = this.m.color(c).mat(MAT.Paint), n = 32;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
      const x0 = Math.cos(a), z0 = Math.sin(a), x1 = Math.cos(b), z1 = Math.sin(b), ix = rx - t, iz = rz - t;
      m.quad(cx + x0 * ix, y + h, cz + z0 * iz, cx + x1 * ix, y + h, cz + z1 * iz, cx + x1 * rx, y + h, cz + z1 * rz, cx + x0 * rx, y + h, cz + z0 * rz, 0, 1, 0, 1, 1);
      if (h > 0) {
        m.quad(cx + x0 * rx, y, cz + z0 * rz, cx + x1 * rx, y, cz + z1 * rz, cx + x1 * rx, y + h, cz + z1 * rz, cx + x0 * rx, y + h, cz + z0 * rz, x0, 0, z0);
        m.quad(cx + x0 * ix, y, cz + z0 * iz, cx + x1 * ix, y, cz + z1 * iz, cx + x1 * ix, y + h, cz + z1 * iz, cx + x0 * ix, y + h, cz + z0 * iz, -x0, 0, -z0);
      }
    }
  }
  chimney(x: number, z: number, y: number, h: number, r: number, bands = true): void {
    this.paint([196, 190, 182]).cylinder(x, y, z, r, r * 0.68, h, 14, false);
    if (bands) for (const f of [0.82, 0.92]) this.paint([186, 52, 40]).cylinder(x, y + h * f, z, r * (1 - 0.32 * f) + 0.06, r * (1 - 0.32 * (f + 0.05)) + 0.06, h * 0.05, 14, false);
    this.paint([40, 38, 36]).disc(x, y + h - 0.2, z, r * 0.62, 12);
    if (h > 24) this.m.color([255, 40, 30]).mat(MAT.Beacon).box(x + r * 0.7, y + h, z, 0.5, 0.6, 0.5);
  }
  tank(x: number, z: number, y: number, r: number, h: number, c: RGB): void {
    this.m.color(c).mat(MAT.Metal).cylinder(x, y, z, r, r, h, 18, false);
    this.paint(scaleRgb(c, 0.95)).dome(x, y + h, z, r, r * 0.22, 18, 3);
  }
  coolingTower(x: number, z: number, r: number, h: number): void {
    const p: [number, number][] = [];
    for (let i = 0; i <= 9; i++) { const t = i / 9; p.push([r * (0.62 + 0.38 * Math.pow(Math.abs(t - 0.74) / 0.74, 1.7)), h * t]); }
    this.paint([198, 196, 190]).lathe(x, 0, z, p, 26);
    this.paint([150, 150, 148]).disc(x, h * 0.93, z, p[8][0] * 0.96, 24);
    this.smoke(x, h, z, r * 0.42, [246, 247, 250], 0.42);
  }

  fence(w: number, d: number, h: number, c: RGB, gate: number, solid = true): void {
    const W = w / 2 - 0.15, D = d / 2 - 0.15, m = this.paint(c);
    const t = solid ? 0.2 : 0.07;
    m.box(0, 0, -D, W * 2, h, t).box(-W, 0, 0, t, h, D * 2).box(W, 0, 0, t, h, D * 2);
    const s = (W * 2 - gate) / 2;
    if (s > 0.3) m.box(-W + s / 2, 0, D, s, h, t).box(W - s / 2, 0, D, s, h, t);
    m.box(-gate / 2, 0, D, 0.45, h + 0.45, 0.45).box(gate / 2, 0, D, 0.45, h + 0.45, 0.45);
  }

  /** Lot surface with a foundation that reaches down to uneven ground. */
  lot(depth: number, surface: 'lawn' | 'pave' | 'asphalt' | 'dirt' | 'none', c: RGB = PAVE): void {
    const { w, d, m } = this;
    m.color(scaleRgb(c, 0.8)).mat(MAT.Paint).box(0, -depth, 0, w, depth + 0.06, d, false);
    if (surface === 'lawn') m.color([90, 140, 60]).mat(MAT.Lawn);
    else if (surface === 'asphalt') m.color([70, 70, 72]).mat(MAT.Asphalt);
    else if (surface === 'dirt') m.color([140, 112, 82]).mat(MAT.RoofFlat);
    else m.color(c).mat(MAT.Paving);
    m.plate(0, 0.06, 0, w, d);
  }
  pathway(cx: number, cz: number, w: number, d: number, y = 0.1, c: RGB = [188, 180, 164]): void { this.m.color(c).mat(MAT.Paving).plate(cx, y, cz, w, d); }
  parkingBays(cx: number, cz: number, w: number, d: number, fill = 0.55): void {
    this.m.color([70, 70, 72]).mat(MAT.Asphalt, 1).plate(cx, 0.1, cz, w, d);
    this.fine(1, () => {
      const rows = Math.max(1, Math.floor(d / 16 + 0.35));
      for (let r = 0; r < rows; r++) for (const s of [0, 1]) for (let i = 0; i < Math.floor(w / 2.6); i++) {
        if (this.rng() > fill) continue;
        const z = cz + d / 2 - r * 16 - (s ? 13.4 : 2.6);
        if (z < cz - d / 2 + 2) continue;
        this.prop('parkedcar', cx - w / 2 + (i + 0.5) * 2.6, z, 1, s ? 0 : Math.PI, this.pick(PARKED), 0.12, 40);
      }
    });
  }
  containerStack(cx: number, cz: number, nx: number, nz: number, max: number, y = 0.08): void {
    const cols: RGB[] = [[178, 62, 44], [44, 92, 142], [56, 124, 92], [206, 142, 48], [150, 152, 154], [98, 52, 44], [220, 220, 214]];
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
      const n = Math.floor(this.rng() * (max + 1));
      for (let q = 0; q < n; q++) this.m.color(this.pick(cols)).mat(MAT.Metal).box(cx + (i - (nx - 1) / 2) * 12.6, y + q * 2.6, cz + (k - (nz - 1) / 2) * 2.75, 12.2, 2.55, 2.44, q === n - 1);
    }
  }
  flag(x: number, z: number, y: number, h: number): void {
    this.paint([210, 212, 214]).cylinder(x, y, z, 0.09, 0.06, h, 6);
    for (const [i, c] of ([[255, 153, 51], [255, 255, 255], [19, 136, 8]] as RGB[]).entries()) this.paint(c).box(x + 1.1, y + h - 0.5 - i * 0.42, z, 2.1, 0.42, 0.04);
  }
  dish(x: number, z: number, y: number, r: number): void {
    this.paint([206, 208, 210]).cylinder(x, y, z, r * 0.22, r * 0.14, r * 1.1, 10);
    this.paint(WHITE).lathe(x, y + r * 0.95, z, [[0.05 * r, 0], [0.5 * r, 0.12 * r], [0.85 * r, 0.36 * r], [r, 0.55 * r], [0.94 * r, 0.52 * r], [0.5 * r, 0.2 * r], [0.02, 0.1 * r]], 18);
    this.m.beam(x, y + r, z, x, y + r * 1.75, z, 0.12);
  }
}

const PARKED: RGB[] = [[236, 238, 240], [198, 202, 206], [120, 126, 132], [44, 47, 52], [168, 36, 34], [34, 74, 138], [226, 224, 214], [54, 92, 82]];
