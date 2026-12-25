/** Instance lists: 32 bytes each = pos xyz, rotation, scale xyz, rgba8 colour. */
import { HALF_WORLD, WORLD_SIZE, type RGB } from '../core/types';

export const INSTANCE_FLOATS = 8;

export class InstanceList {
  f: Float32Array;
  u: Uint8ClampedArray;
  count = 0;
  constructor(cap = 64) {
    this.f = new Float32Array(cap * INSTANCE_FLOATS);
    this.u = new Uint8ClampedArray(this.f.buffer);
  }
  clear(): void { this.count = 0; }
  private reserve(n: number): void {
    const need = n * INSTANCE_FLOATS;
    if (need <= this.f.length) return;
    const g = new Float32Array(Math.max(need, this.f.length * 2));
    g.set(this.f.subarray(0, this.count * INSTANCE_FLOATS));
    this.f = g;
    this.u = new Uint8ClampedArray(g.buffer);
  }
  push(x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number, r = 255, g = 255, b = 255, a = 255): void {
    this.reserve(this.count + 1);
    const i = this.count++ * INSTANCE_FLOATS, f = this.f;
    f[i] = x; f[i + 1] = y; f[i + 2] = z; f[i + 3] = rot; f[i + 4] = sx; f[i + 5] = sy; f[i + 6] = sz;
    const c = i * 4 + 28;
    this.u[c] = r; this.u[c + 1] = g; this.u[c + 2] = b; this.u[c + 3] = a;
  }
  append(o: InstanceList): void {
    if (!o.count) return;
    this.reserve(this.count + o.count);
    this.f.set(o.f.subarray(0, o.count * INSTANCE_FLOATS), this.count * INSTANCE_FLOATS);
    this.count += o.count;
  }
}

export const POOL_GRID = 16;
const CELL = WORLD_SIZE / POOL_GRID;
export const poolCell = (x: number, z: number): number => {
  const cx = Math.min(POOL_GRID - 1, Math.max(0, Math.floor((x + HALF_WORLD) / CELL)));
  const cz = Math.min(POOL_GRID - 1, Math.max(0, Math.floor((z + HALF_WORLD) / CELL)));
  return cz * POOL_GRID + cx;
};

export type PropKind =
  | 'oak' | 'palm' | 'pine' | 'neem' | 'bush' | 'flowerbed' | 'fountain' | 'statue' | 'monument' | 'bench' | 'lamp' | 'lamp2'
  | 'shelter' | 'bollard' | 'path' | 'playground' | 'sign' | 'barrier' | 'terrace' | 'signal' | 'rotor' | 'stop' | 'parkedcar';

/** Spatially bucketed instances for one source (roads, buildings, wild trees...). */
export class PropPool {
  readonly cells = new Map<PropKind, (InstanceList | undefined)[]>();
  clear(): void { this.cells.clear(); }
  add(kind: PropKind, x: number, y: number, z: number, rot: number, scale = 1, color: RGB = [255, 255, 255], sy = scale, alpha = 255): void {
    let c = this.cells.get(kind);
    if (!c) { c = []; this.cells.set(kind, c); }
    const i = poolCell(x, z);
    (c[i] ??= new InstanceList(8)).push(x, y, z, rot, scale, sy, scale, color[0], color[1], color[2], alpha);
  }
  append(o: PropPool): void {
    for (const [kind, src] of o.cells) {
      let c = this.cells.get(kind);
      if (!c) { c = []; this.cells.set(kind, c); }
      src.forEach((l, i) => { if (l?.count) (c[i] ??= new InstanceList(l.count * 2)).append(l); });
    }
  }
}

/** Flat list of soft light sources: x, y, z, radius, rgb, strength. */
export interface LightSource { x: number; y: number; z: number; size: number; color: RGB; strength: number }
