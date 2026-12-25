/**
 * Growable vertex/index builder for all static and instanced meshes.
 *
 * 32-byte vertex: position f32x3 | normal i8x4n | colour u8x4n (a = baked AO) |
 * uv i16x2 (1/64 units) | material u8x4 (id, p1, p2, p3) | ids u16x2 (building slot, seed).
 */
import type { RGB } from '../core/types';

export const VERTEX_STRIDE = 32;
export const UV_SCALE = 64;

/** Material ids understood by the mesh fragment shader. */
export const MAT = {
  Paint: 0, Facade: 1, RoofTile: 2, RoofFlat: 3, Metal: 4, Solar: 5, Lawn: 6, Pool: 7, Foliage: 8,
  Lamp: 9, Sign: 10, Paving: 11, Wood: 12, Glass: 13, Asphalt: 14, Turf: 15, Beacon: 16, Body: 17,
  HeadLight: 18, TailLight: 19, Bark: 20, Siren: 21, Track: 22, Flower: 23, Signal: 24, Interior: 25, InteriorLight: 26, Neon: 27, Slab: 28, Far: 29,
} as const;

/** Facade window layouts (material p1). */
export const WIN = {
  None: 0, Punched: 1, Curtain: 2, Ribbon: 3, Arched: 4, Shop: 5, Corrugated: 6, Fins: 7, Brick: 8, Balcony: 9, Jali: 10, Garage: 11, Grid: 12, DoubleSkin: 13,
} as const;

const S16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);

export class MeshBuilder {
  private buf: ArrayBuffer;
  private f32: Float32Array;
  private i8: Int8Array;
  private u8: Uint8Array;
  private i16: Int16Array;
  private u16: Uint16Array;
  private cap: number;
  private ia: Uint32Array;
  private da: Uint32Array;
  vertexCount = 0;
  indexCount = 0;
  detailCount = 0;
  /** When set, new triangles go to the detail range (dropped with distance). */
  detail = false;

  minX = Infinity; minY = Infinity; minZ = Infinity;
  maxX = -Infinity; maxY = -Infinity; maxZ = -Infinity;

  private ox = 0; private oy = 0; private oz = 0; private c = 1; private s = 0;
  private r = 255; private g = 255; private b = 255; private a = 255;
  private m0 = 0; private m1 = 0; private m2 = 0; private m3 = 0;
  private slot = 0; private seed = 0;

  constructor(vertices = 4096) {
    this.cap = vertices;
    this.buf = new ArrayBuffer(vertices * VERTEX_STRIDE);
    this.f32 = new Float32Array(this.buf);
    this.i8 = new Int8Array(this.buf);
    this.u8 = new Uint8Array(this.buf);
    this.i16 = new Int16Array(this.buf);
    this.u16 = new Uint16Array(this.buf);
    this.ia = new Uint32Array(vertices * 2);
    this.da = new Uint32Array(vertices * 2);
  }

  reset(): this {
    this.vertexCount = this.indexCount = this.detailCount = 0;
    this.detail = false;
    this.minX = this.minY = this.minZ = Infinity;
    this.maxX = this.maxY = this.maxZ = -Infinity;
    this.origin(0, 0, 0, 0);
    this.ids(0, 0);
    return this.color([255, 255, 255]).mat(0);
  }

  origin(x: number, y: number, z: number, rotation: number): this {
    this.ox = x; this.oy = y; this.oz = z;
    this.c = Math.cos(rotation); this.s = Math.sin(rotation);
    return this;
  }
  ids(slot: number, seed: number): this { this.slot = slot; this.seed = seed & 0xffff; return this; }
  color(c: RGB, ao = 1): this {
    this.r = c[0]; this.g = c[1]; this.b = c[2]; this.a = ao * 255;
    return this;
  }
  mat(id: number, p1 = 0, p2 = 0, p3 = 0): this { this.m0 = id; this.m1 = p1; this.m2 = p2; this.m3 = p3; return this; }

  private grow(): void {
    this.cap *= 2;
    const n = new ArrayBuffer(this.cap * VERTEX_STRIDE);
    new Uint8Array(n).set(this.u8);
    this.buf = n;
    this.f32 = new Float32Array(n);
    this.i8 = new Int8Array(n);
    this.u8 = new Uint8Array(n);
    this.i16 = new Int16Array(n);
    this.u16 = new Uint16Array(n);
  }

  /** Emit a vertex in local space (transformed by origin/rotation). */
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u = 0, w = 0): number {
    if (this.vertexCount >= this.cap) this.grow();
    const i = this.vertexCount++;
    const f = i * 8, by = i * 32, sh = i * 16;
    const wx = this.ox + x * this.c + z * this.s;
    const wy = this.oy + y;
    const wz = this.oz - x * this.s + z * this.c;
    this.f32[f] = wx; this.f32[f + 1] = wy; this.f32[f + 2] = wz;
    if (wx < this.minX) this.minX = wx;
    if (wx > this.maxX) this.maxX = wx;
    if (wy < this.minY) this.minY = wy;
    if (wy > this.maxY) this.maxY = wy;
    if (wz < this.minZ) this.minZ = wz;
    if (wz > this.maxZ) this.maxZ = wz;
    this.i8[by + 12] = (nx * this.c + nz * this.s) * 127;
    this.i8[by + 13] = ny * 127;
    this.i8[by + 14] = (-nx * this.s + nz * this.c) * 127;
    this.i8[by + 15] = 0;
    this.u8[by + 16] = this.r; this.u8[by + 17] = this.g; this.u8[by + 18] = this.b; this.u8[by + 19] = this.a;
    this.i16[sh + 10] = S16(Math.round(u * UV_SCALE));
    this.i16[sh + 11] = S16(Math.round(w * UV_SCALE));
    this.u8[by + 24] = this.m0; this.u8[by + 25] = this.m1; this.u8[by + 26] = this.m2; this.u8[by + 27] = this.m3;
    this.u16[sh + 14] = this.slot; this.u16[sh + 15] = this.seed;
    return i;
  }

  tri(a: number, b: number, c: number): void {
    if (this.detail) {
      if (this.detailCount + 3 > this.da.length) { const n = new Uint32Array(this.da.length * 2); n.set(this.da); this.da = n; }
      this.da[this.detailCount++] = a; this.da[this.detailCount++] = b; this.da[this.detailCount++] = c;
    } else {
      if (this.indexCount + 3 > this.ia.length) { const n = new Uint32Array(this.ia.length * 2); n.set(this.ia); this.ia = n; }
      this.ia[this.indexCount++] = a; this.ia[this.indexCount++] = b; this.ia[this.indexCount++] = c;
    }
  }

  /** Quad p0..p3 around its perimeter. Winding is corrected to face `n`; uv maps p0=(0,0) p1=(u,0) p2=(u,v) p3=(0,v). */
  quad(
    x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number, x3: number, y3: number, z3: number,
    nx: number, ny: number, nz: number, u1 = 0, v1 = 0, u0 = 0, v0 = 0,
  ): void {
    const a = this.v(x0, y0, z0, nx, ny, nz, u0, v0);
    const b = this.v(x1, y1, z1, nx, ny, nz, u1, v0);
    const c = this.v(x2, y2, z2, nx, ny, nz, u1, v1);
    const d = this.v(x3, y3, z3, nx, ny, nz, u0, v1);
    const ax = x1 - x0, ay = y1 - y0, az = z1 - z0, bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
    const k = (ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz;
    if (k >= 0) { this.tri(a, b, c); this.tri(a, c, d); } else { this.tri(a, c, b); this.tri(a, d, c); }
  }

  /** Flat-shaded triangle with automatic normal pointing away from (or up from) the origin hint. */
  face(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number,
    hx: number, hy: number, hz: number, u1 = 0, v1 = 0): void {
    const ax = x1 - x0, ay = y1 - y0, az = z1 - z0, bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    const flip = nx * hx + ny * hy + nz * hz < 0;
    const k = (flip ? -1 : 1) / l;
    nx *= k; ny *= k; nz *= k;
    const a = this.v(x0, y0, z0, nx, ny, nz, 0, 0);
    const b = this.v(x1, y1, z1, nx, ny, nz, u1, 0);
    const c = this.v(x2, y2, z2, nx, ny, nz, u1 / 2, v1);
    if (flip) this.tri(a, c, b); else this.tri(a, b, c);
  }

  /** Axis-aligned local box, base at y. uv in metres. `top`/`bottom` toggle caps. */
  box(cx: number, y: number, cz: number, w: number, h: number, d: number, top = true, bottom = false): this {
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y + h;
    this.quad(x0, y, z1, x1, y, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, w, h);
    this.quad(x1, y, z0, x0, y, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, w, h);
    this.quad(x1, y, z1, x1, y, z0, x1, y1, z0, x1, y1, z1, 1, 0, 0, d, h);
    this.quad(x0, y, z0, x0, y, z1, x0, y1, z1, x0, y1, z0, -1, 0, 0, d, h);
    if (top) this.quad(x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, 0, 1, 0, w, d);
    if (bottom) this.quad(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1, 0, -1, 0, w, d);
    return this;
  }

  /** Horizontal rectangle facing up. */
  plate(cx: number, y: number, cz: number, w: number, d: number): this {
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
    this.quad(x0, y, z1, x1, y, z1, x1, y, z0, x0, y, z0, 0, 1, 0, w, d);
    return this;
  }

  /** Box between two points with square-ish section (beams, struts, cables). */
  beam(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, t: number, th = t): this {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const l = Math.hypot(dx, dy, dz) || 1;
    const hx = dx / l, hy = dy / l, hz = dz / l;
    // side = dir x up (or x-axis when vertical)
    let sx = -hz, sy = 0, sz = hx;
    let sl = Math.hypot(sx, sz);
    if (sl < 1e-3) { sx = 1; sz = 0; sl = 1; }
    sx /= sl; sz /= sl;
    const ux = sy * hz - sz * hy, uy = sz * hx - sx * hz, uz = sx * hy - sy * hx;
    const a = t / 2, b = th / 2;
    for (let k = 0; k < 4; k++) {
      const nx = k === 0 ? sx : k === 1 ? -sx : k === 2 ? ux : -ux;
      const ny = k === 0 ? sy : k === 1 ? -sy : k === 2 ? uy : -uy;
      const nz = k === 0 ? sz : k === 1 ? -sz : k === 2 ? uz : -uz;
      const px = k < 2 ? ux : sx, py = k < 2 ? uy : sy, pz = k < 2 ? uz : sz;
      const n = k < 2 ? a : b, p = k < 2 ? b : a;
      this.quad(
        x0 + nx * n - px * p, y0 + ny * n - py * p, z0 + nz * n - pz * p,
        x1 + nx * n - px * p, y1 + ny * n - py * p, z1 + nz * n - pz * p,
        x1 + nx * n + px * p, y1 + ny * n + py * p, z1 + nz * n + pz * p,
        x0 + nx * n + px * p, y0 + ny * n + py * p, z0 + nz * n + pz * p, nx, ny, nz, l, t);
    }
    return this;
  }

  /** Elliptical frustum / cylinder / cone. uv: u in `uMax` units around, v in `vMax` units up. */
  cylinder(
    cx: number, y: number, cz: number, rx0: number, rx1: number, h: number, seg = 12, cap = true,
    rz0 = rx0, rz1 = rx1, uMax = 0, vMax = h,
  ): this {
    const slope = h !== 0 ? (rx0 - rx1) / h : 0;
    const nl = 1 / Math.hypot(1, slope);
    const uM = uMax || Math.PI * (rx0 + rz0);
    const base = this.vertexCount;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const nx = ca * nl, ny = slope * nl, nz = sa * nl;
      this.v(cx + ca * rx0, y, cz + sa * rz0, nx, ny, nz, (1 - i / seg) * uM, 0);
      this.v(cx + ca * rx1, y + h, cz + sa * rz1, nx, ny, nz, (1 - i / seg) * uM, vMax);
    }
    for (let i = 0; i < seg; i++) {
      const k = base + i * 2;
      this.tri(k, k + 1, k + 2);
      this.tri(k + 2, k + 1, k + 3);
    }
    if (cap && rx1 > 0.01) this.disc(cx, y + h, cz, rx1, seg, rz1);
    return this;
  }

  disc(cx: number, y: number, cz: number, rx: number, seg = 12, rz = rx): this {
    const c = this.v(cx, y, cz, 0, 1, 0, 0, 0);
    const b = this.vertexCount;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      this.v(cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz, 0, 1, 0, Math.cos(a) * rx, Math.sin(a) * rz);
    }
    for (let i = 0; i < seg; i++) this.tri(c, b + i + 1, b + i);
    return this;
  }

  /** Surface of revolution from [radius, height] profile points (bottom to top). */
  lathe(cx: number, y: number, cz: number, profile: readonly (readonly [number, number])[], seg = 12, uMax = 0): this {
    const n = profile.length;
    const base = this.vertexCount;
    for (let j = 0; j < n; j++) {
      const p = profile[Math.max(0, j - 1)], q = profile[Math.min(n - 1, j + 1)];
      const dr = q[0] - p[0], dh = q[1] - p[1];
      const l = Math.hypot(dr, dh) || 1;
      const nr = dh / l, ny = -dr / l;
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        this.v(cx + ca * profile[j][0], y + profile[j][1], cz + sa * profile[j][0], ca * nr, ny, sa * nr, (1 - i / seg) * (uMax || 8), profile[j][1]);
      }
    }
    const w = seg + 1;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < seg; i++) {
        const k = base + j * w + i;
        this.tri(k, k + w, k + 1);
        this.tri(k + 1, k + w, k + w + 1);
      }
    }
    return this;
  }

  /** Hemisphere (or taller/flatter dome). */
  dome(cx: number, y: number, cz: number, r: number, h = r, seg = 14, rings = 5): this {
    const p: [number, number][] = [];
    for (let j = 0; j <= rings; j++) {
      const a = (j / rings) * Math.PI * 0.5;
      p.push([Math.cos(a) * r, Math.sin(a) * h]);
    }
    return this.lathe(cx, y, cz, p, seg);
  }

  /** Bulbous onion dome with finial, typical of Indian architecture. */
  onion(cx: number, y: number, cz: number, r: number, seg = 14): this {
    const p: [number, number][] = [[0.86, 0], [1.02, 0.22], [1.05, 0.45], [0.95, 0.75], [0.72, 1.02], [0.42, 1.24], [0.16, 1.4], [0.05, 1.55], [0.03, 1.9], [0, 1.95]];
    return this.lathe(cx, y, cz, p.map(([a, b]) => [a * r, b * r] as [number, number]), seg);
  }

  /** Blobby sphere displaced by a cheap hash; used for foliage and rocks. */
  blob(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, seg: number, rings: number, rough: number, seed: number, shadeLow = 0.55): this {
    const ao = this.a;
    const base = this.vertexCount;
    for (let j = 0; j <= rings; j++) {
      const p = (j / rings) * Math.PI;
      for (let i = 0; i <= seg; i++) {
        const t = ((i % seg) / seg) * Math.PI * 2 + (j & 1 ? Math.PI / seg : 0);
        const n = Math.sin((i % seg) * 12.9898 + j * 78.233 + seed * 3.7) * 43758.5453;
        const k = j === 0 || j === rings ? 1 : 1 + (n - Math.floor(n) - 0.5) * rough;
        const nx = Math.sin(p) * Math.cos(t), ny = Math.cos(p), nz = Math.sin(p) * Math.sin(t);
        this.a = ao * (shadeLow + (1 - shadeLow) * (ny * 0.5 + 0.5));
        this.v(cx + nx * rx * k, cy + ny * ry * k, cz + nz * rz * k, nx, ny, nz, i, j);
      }
    }
    this.a = ao;
    const w = seg + 1;
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const k = base + j * w + i;
        if (j > 0) this.tri(k, k + 1, k + w);
        if (j < rings - 1) this.tri(k + 1, k + w + 1, k + w);
      }
    }
    return this;
  }

  /** Extrude a convex/concave-ish outline ([x,z] list, any winding) with facade UVs in bays/floors. */
  prism(pts: readonly (readonly [number, number])[], y: number, h: number, bay: number, floors: number, cap = true): this {
    let area = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    const s = area > 0 ? 1 : -1;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const l = Math.hypot(dx, dz);
      if (l < 0.01) continue;
      this.quad(p[0], y, p[1], q[0], y, q[1], q[0], y + h, q[1], p[0], y + h, p[1], (s * dz) / l, 0, (-s * dx) / l,
        bay > 0 ? Math.max(1, Math.round(l / bay)) : l, floors > 0 ? floors : h);
    }
    if (cap) this.fan(pts, y + h);
    return this;
  }

  /** Upward-facing fan polygon (convex outlines). */
  fan(pts: readonly (readonly [number, number])[], y: number): this {
    let cx = 0, cz = 0;
    for (const p of pts) { cx += p[0]; cz += p[1]; }
    cx /= pts.length; cz /= pts.length;
    let area = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    const c = this.v(cx, y, cz, 0, 1, 0, cx, cz);
    const b = this.vertexCount;
    for (const p of pts) this.v(p[0], y, p[1], 0, 1, 0, p[0], p[1]);
    for (let i = 0; i < pts.length; i++) {
      const n = (i + 1) % pts.length;
      if (area > 0) this.tri(c, b + n, b + i); else this.tri(c, b + i, b + n);
    }
    return this;
  }

  /** Merge another builder's finished geometry (both index ranges). */
  append(o: MeshBuilder): this {
    if (!o.vertexCount) return this;
    while (this.vertexCount + o.vertexCount > this.cap) this.grow();
    const base = this.vertexCount;
    this.u8.set(o.vertexBytes(), base * VERTEX_STRIDE);
    this.vertexCount += o.vertexCount;
    const room = (a: Uint32Array, n: number): Uint32Array => { if (n <= a.length) return a; const g = new Uint32Array(Math.max(n, a.length * 2)); g.set(a); return g; };
    this.ia = room(this.ia, this.indexCount + o.indexCount); this.da = room(this.da, this.detailCount + o.detailCount);
    for (let i = 0; i < o.indexCount; i++) this.ia[this.indexCount++] = o.ia[i] + base;
    for (let i = 0; i < o.detailCount; i++) this.da[this.detailCount++] = o.da[i] + base;
    this.minX = Math.min(this.minX, o.minX); this.minY = Math.min(this.minY, o.minY); this.minZ = Math.min(this.minZ, o.minZ);
    this.maxX = Math.max(this.maxX, o.maxX); this.maxY = Math.max(this.maxY, o.maxY); this.maxZ = Math.max(this.maxZ, o.maxZ);
    return this;
  }

  vertexBytes(): Uint8Array { return this.u8.subarray(0, this.vertexCount * VERTEX_STRIDE); }
  /** Core indices followed by detail indices. */
  indices(): Uint32Array {
    const out = new Uint32Array(this.indexCount + this.detailCount);
    out.set(this.ia.subarray(0, this.indexCount));
    out.set(this.da.subarray(0, this.detailCount), this.indexCount);
    return out;
  }
  position(i: number): [number, number, number] { return [this.f32[i * 8], this.f32[i * 8 + 1], this.f32[i * 8 + 2]]; }
  normal(i: number): [number, number, number] { return [this.i8[i * 32 + 12] / 127, this.i8[i * 32 + 13] / 127, this.i8[i * 32 + 14] / 127]; }
}
