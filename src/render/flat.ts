/** Immediate-mode translucent geometry for previews, selections and transit lines. */
import type { Vec2 } from '../core/types';
import type { HeightAt } from './roadNetwork';

export type Rgba = [number, number, number, number]; // rgb 0..255, a 0..1

export class FlatBatch {
  f = new Float32Array(7 * 3 * 512);
  count = 0;
  constructor(private height: HeightAt = () => 0) {}
  setHeight(h: HeightAt): void { this.height = h; }
  clear(): void { this.count = 0; }
  v(x: number, y: number, z: number, c: Rgba): void {
    if ((this.count + 1) * 7 > this.f.length) { const n = new Float32Array(this.f.length * 2); n.set(this.f); this.f = n; }
    const i = this.count++ * 7, f = this.f;
    f[i] = x; f[i + 1] = y; f[i + 2] = z; f[i + 3] = c[0] / 255; f[i + 4] = c[1] / 255; f[i + 5] = c[2] / 255; f[i + 6] = c[3];
  }
  quad(a: number[], b: number[], c: number[], d: number[], col: Rgba, col2 = col): void {
    this.v(a[0], a[1], a[2], col); this.v(b[0], b[1], b[2], col); this.v(c[0], c[1], c[2], col2);
    this.v(a[0], a[1], a[2], col); this.v(c[0], c[1], c[2], col2); this.v(d[0], d[1], d[2], col2);
  }
  /** Terrain-draped ribbon through points; optionally dashed. */
  line(pts: Vec2[], width: number, c: Rgba, lift = 0.6, dash = 0, closed = false): void {
    const n = closed ? pts.length : pts.length - 1;
    let s = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
      if (L < 0.01) continue;
      const step = dash > 0 ? dash : 8, k = Math.max(1, Math.ceil(L / step)), nx = (-dz / L) * width * 0.5, nz = (dx / L) * width * 0.5;
      for (let j = 0; j < k; j++) {
        s += L / k;
        if (dash > 0 && Math.floor(s / dash) % 2) continue;
        const x0 = a.x + (dx * j) / k, z0 = a.z + (dz * j) / k, x1 = a.x + (dx * (j + 1)) / k, z1 = a.z + (dz * (j + 1)) / k;
        const y0 = this.height(x0, z0) + lift, y1 = this.height(x1, z1) + lift;
        this.quad([x0 - nx, y0, z0 - nz], [x1 - nx, y1, z1 - nz], [x1 + nx, y1, z1 + nz], [x0 + nx, y0, z0 + nz], c);
      }
    }
  }
  ring(x: number, z: number, r0: number, r1: number, c: Rgba, lift = 0.5, y?: number, inner = c): void {
    const n = Math.max(24, Math.min(96, Math.ceil(r1 * 0.9)));
    const p = (t: number, r: number): number[] => { const px = x + Math.cos(t) * r, pz = z + Math.sin(t) * r; return [px, (y ?? this.height(px, pz)) + lift, pz]; };
    const rings = Math.max(1, Math.min(6, Math.ceil((r1 - r0) / 24)));
    for (let q = 0; q < rings; q++) {
      const a = r0 + ((r1 - r0) * q) / rings, b = r0 + ((r1 - r0) * (q + 1)) / rings;
      for (let i = 0; i < n; i++) { const t0 = (i / n) * Math.PI * 2, t1 = ((i + 1) / n) * Math.PI * 2; this.quad(p(t0, a), p(t1, a), p(t1, b), p(t0, b), q ? c : inner, c); }
    }
  }
  /** Translucent wall rising from the ground along a polyline, fading upwards. */
  curtain(pts: Vec2[], h: number, c: Rgba, closed: boolean): void {
    const top: Rgba = [c[0], c[1], c[2], 0], n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], L = Math.hypot(b.x - a.x, b.z - a.z), k = Math.max(1, Math.ceil(L / 20));
      for (let j = 0; j < k; j++) {
        const x0 = a.x + ((b.x - a.x) * j) / k, z0 = a.z + ((b.z - a.z) * j) / k, x1 = a.x + ((b.x - a.x) * (j + 1)) / k, z1 = a.z + ((b.z - a.z) * (j + 1)) / k, y0 = this.height(x0, z0), y1 = this.height(x1, z1);
        this.quad([x0, y0, z0], [x1, y1, z1], [x1, y1 + h, z1], [x0, y0 + h, z0], c, top);
      }
    }
  }
  polygon(pts: Vec2[], c: Rgba, lift = 0.4): void {
    for (const [a, b, d] of triangulate(pts)) {
      // subdivide so the fill follows the ground
      const L = Math.max(Math.hypot(a.x - b.x, a.z - b.z), Math.hypot(b.x - d.x, b.z - d.z), Math.hypot(a.x - d.x, a.z - d.z)), n = Math.max(1, Math.min(14, Math.ceil(L / 45)));
      const p = (i: number, j: number): [number, number] => { const u = i / n, v = j / n; return [a.x + (b.x - a.x) * u + (d.x - a.x) * v, a.z + (b.z - a.z) * u + (d.z - a.z) * v]; };
      const put = (i: number, j: number): void => { const [x, z] = p(i, j); this.v(x, this.height(x, z) + lift, z, c); };
      for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) { put(i, j); put(i + 1, j); put(i, j + 1); if (i + j < n - 1) { put(i + 1, j); put(i + 1, j + 1); put(i, j + 1); } }
    }
  }
  /** Oriented box shell. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, rot: number, c: Rgba): void {
    const co = Math.cos(rot), s = Math.sin(rot), P = (lx: number, ly: number, lz: number): number[] => [x + lx * co + lz * s, y + ly, z - lx * s + lz * co];
    const a = w / 2, b = d / 2, sh = (k: number): Rgba => [c[0] * k, c[1] * k, c[2] * k, c[3]];
    this.quad(P(-a, 0, b), P(a, 0, b), P(a, h, b), P(-a, h, b), sh(0.95)); this.quad(P(-a, 0, -b), P(a, 0, -b), P(a, h, -b), P(-a, h, -b), sh(0.8));
    this.quad(P(a, 0, -b), P(a, 0, b), P(a, h, b), P(a, h, -b), sh(0.88)); this.quad(P(-a, 0, -b), P(-a, 0, b), P(-a, h, b), P(-a, h, -b), sh(0.74));
    this.quad(P(-a, h, b), P(a, h, b), P(a, h, -b), P(-a, h, -b), sh(1.1));
  }
}

/** Ear clipping for simple polygons; tolerates either winding and degenerate input. */
export function triangulate(input: Vec2[]): [Vec2, Vec2, Vec2][] {
  const p = input.slice(), out: [Vec2, Vec2, Vec2][] = [];
  if (p.length < 3) return out;
  let area = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) area += p[j].x * p[i].z - p[i].x * p[j].z;
  if (area < 0) p.reverse();
  const cross = (a: Vec2, b: Vec2, c: Vec2): number => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  let guard = p.length * p.length;
  while (p.length > 3 && guard-- > 0) {
    let cut = false;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length];
      if (cross(a, b, c) <= 0) continue;
      if (p.some((q) => q !== a && q !== b && q !== c && cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0)) continue;
      out.push([a, b, c]); p.splice(i, 1); cut = true;
      break;
    }
    if (!cut) p.pop();
  }
  if (p.length === 3) out.push([p[0], p[1], p[2]]);
  return out;
}
