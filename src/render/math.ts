/** Small allocation-conscious math kit for the renderer (column-major mat4). */
import type { RGB } from '../core/types';

export type Mat4 = Float32Array;

export const mat4 = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
};

export function perspective(out: Mat4, fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

export function ortho(out: Mat4, l: number, r: number, b: number, t: number, n: number, f: number): Mat4 {
  out.fill(0);
  out[0] = 2 / (r - l);
  out[5] = 2 / (t - b);
  out[10] = -2 / (f - n);
  out[12] = -(r + l) / (r - l);
  out[13] = -(t + b) / (t - b);
  out[14] = -(f + n) / (f - n);
  out[15] = 1;
  return out;
}

/** Right-handed view matrix. Falls back to a safe up vector when up is parallel to the view direction. */
export function lookAt(
  out: Mat4,
  ex: number, ey: number, ez: number,
  tx: number, ty: number, tz: number,
  ux: number, uy: number, uz: number,
): Mat4 {
  let fx = ex - tx;
  let fy = ey - ty;
  let fz = ez - tz;
  let l = Math.hypot(fx, fy, fz) || 1;
  if (l < 1e-6) { fz = 1; l = 1; }
  fx /= l; fy /= l; fz /= l;
  let rx = uy * fz - uz * fy;
  let ry = uz * fx - ux * fz;
  let rz = ux * fy - uy * fx;
  l = Math.hypot(rx, ry, rz);
  if (l < 1e-5) {
    // up is parallel to the view direction: use north (-Z) as up.
    rx = 0 * fz - -1 * fy;
    ry = -1 * fx - 0 * fz;
    rz = 0;
    l = Math.hypot(rx, ry, rz);
    if (l < 1e-5) { rx = 1; ry = 0; rz = 0; l = 1; }
  }
  rx /= l; ry /= l; rz /= l;
  const vx = fy * rz - fz * ry;
  const vy = fz * rx - fx * rz;
  const vz = fx * ry - fy * rx;
  out[0] = rx; out[1] = vx; out[2] = fx; out[3] = 0;
  out[4] = ry; out[5] = vy; out[6] = fy; out[7] = 0;
  out[8] = rz; out[9] = vz; out[10] = fz; out[11] = 0;
  out[12] = -(rx * ex + ry * ey + rz * ez);
  out[13] = -(vx * ex + vy * ey + vz * ez);
  out[14] = -(fx * ex + fy * ey + fz * ez);
  out[15] = 1;
  return out;
}

const tmpMul = new Float32Array(16);
export function multiply(out: Mat4, a: Mat4, b: Mat4): Mat4 {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      tmpMul[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  out.set(tmpMul);
  return out;
}

/** General 4x4 inverse. Returns false (and identity) when singular. */
export function invert(out: Mat4, m: Mat4): boolean {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m as unknown as number[];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det || !Number.isFinite(det)) {
    out.fill(0);
    out[0] = out[5] = out[10] = out[15] = 1;
    return false;
  }
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return true;
}

/** Transform a point; writes [x,y,z,w] in clip space. */
export function transformPoint(out: Float32Array | number[], m: Mat4, x: number, y: number, z: number): void {
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  out[3] = m[3] * x + m[7] * y + m[11] * z + m[15];
}

/** Six frustum planes (24 floats: a,b,c,d per plane, inward normals, normalised). */
export function frustumPlanes(out: Float32Array, m: Mat4): Float32Array {
  for (let i = 0; i < 6; i++) {
    const row = i >> 1;
    const sign = i & 1 ? -1 : 1;
    const a = m[3] + sign * m[row];
    const b = m[7] + sign * m[4 + row];
    const c = m[11] + sign * m[8 + row];
    const d = m[15] + sign * m[12 + row];
    const l = Math.hypot(a, b, c) || 1;
    out[i * 4] = a / l;
    out[i * 4 + 1] = b / l;
    out[i * 4 + 2] = c / l;
    out[i * 4 + 3] = d / l;
  }
  return out;
}

export function aabbInFrustum(
  p: Float32Array, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number,
): boolean {
  for (let i = 0; i < 24; i += 4) {
    const a = p[i], b = p[i + 1], c = p[i + 2];
    if (a * (a > 0 ? maxX : minX) + b * (b > 0 ? maxY : minY) + c * (c > 0 ? maxZ : minZ) + p[i + 3] < 0) return false;
  }
  return true;
}

export function sphereInFrustum(p: Float32Array, x: number, y: number, z: number, r: number): boolean {
  for (let i = 0; i < 24; i += 4) {
    if (p[i] * x + p[i + 1] * y + p[i + 2] * z + p[i + 3] < -r) return false;
  }
  return true;
}

/** Distance from a point to the nearest point of an XZ rectangle (0 when inside). */
export function distToRect(x: number, z: number, minX: number, minZ: number, maxX: number, maxZ: number): number {
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  return Math.hypot(dx, dz);
}

/** Deterministically keep a fraction of agents by index (stable under count changes). */
export function keepByDensity(index: number, density: number): boolean {
  if (density >= 1) return true;
  if (density <= 0) return false;
  return (index * 0.61803398875) % 1 < density;
}

/* ------------------------------ colour ------------------------------ */

export function hexToRgb(hex: string | null | undefined, fallback: RGB = [190, 184, 174]): RGB {
  if (!hex) return fallback;
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (!/^[0-9a-fA-F]{6}/.test(h)) return fallback;
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const linearToSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

export const mixRgb = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const scaleRgb = (a: RGB, k: number): RGB => [
  Math.min(255, a[0] * k),
  Math.min(255, a[1] * k),
  Math.min(255, a[2] * k),
];

/* ------------------------------ random ------------------------------ */

export type Rng = () => number;

/** mulberry32: fast seeded generator. */
export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise; `period` (integer) makes it tile. */
export function valueNoise(x: number, y: number, seed = 0, period = 0): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const w = (v: number): number => (period > 0 ? ((v % period) + period) % period : v);
  const a = hash2(w(ix), w(iy), seed), b = hash2(w(ix + 1), w(iy), seed);
  const c = hash2(w(ix), w(iy + 1), seed), d = hash2(w(ix + 1), w(iy + 1), seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** RGBA tileable noise used by every procedural material. */
export function buildNoisePixels(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let r = 0, g = 0, b = 0, amp = 0.5;
      for (let o = 0; o < 5; o++) {
        const p = 4 << o;
        r += amp * valueNoise(u * p, v * p, 11 + o, p);
        g += amp * valueNoise(u * p, v * p, 47 + o, p);
        if (o < 3) b += amp * valueNoise(u * p * 8, v * p * 8, 83 + o, p * 8);
        amp *= 0.5;
      }
      const i = (y * size + x) * 4;
      px[i] = Math.min(255, Math.max(0, ((r / 0.97 - 0.5) * 1.7 + 0.5) * 255));
      px[i + 1] = Math.min(255, Math.max(0, ((g / 0.97 - 0.5) * 1.7 + 0.5) * 255));
      px[i + 2] = Math.min(255, Math.max(0, ((b / 0.875 - 0.5) * 1.5 + 0.5) * 255));
      px[i + 3] = hash2(x, y, 5) * 255;
    }
  }
  return px;
}
