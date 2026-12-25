/** CPU-side texture payloads: terrain normals/splat, zoning, overlays, occupancy and wild vegetation. */
import {
  FIELD_RES, GRID_CELLS, HALF_WORLD, TERRAIN_RES, WORLD_SIZE,
  type EnvironmentFields, type GameState, type OverlayMode, type RGB, type TerrainState, type ZoneGridState,
} from '../core/types';
import { clamp, smoothstep } from '../core/geometry';
import { elevationColor } from '../core/settings';
import { zoneDef, zoneFromCode } from '../core/zones';
import { hash2, valueNoise } from './math';
import { PropPool, type PropKind } from './instances';

const N = TERRAIN_RES, STEP = WORLD_SIZE / (N - 1);

/** RG = normal.xz, B = slope, A = cavity/ambient occlusion. */
export function terrainNormals(h: Float32Array): Uint8Array {
  const out = new Uint8Array(N * N * 4);
  const at = (x: number, z: number): number => h[(z < 0 ? 0 : z >= N ? N - 1 : z) * N + (x < 0 ? 0 : x >= N ? N - 1 : x)];
  for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
    const dx = (at(x + 1, z) - at(x - 1, z)) / (2 * STEP), dz = (at(x, z + 1) - at(x, z - 1)) / (2 * STEP);
    const l = 1 / Math.sqrt(1 + dx * dx + dz * dz), i = (z * N + x) * 4, c = h[z * N + x];
    const ring = (at(x + 3, z) + at(x - 3, z) + at(x, z + 3) + at(x, z - 3) + at(x + 2, z + 2) + at(x - 2, z - 2) + at(x + 2, z - 2) + at(x - 2, z + 2)) / 8;
    out[i] = (-dx * l * 0.5 + 0.5) * 255;
    out[i + 1] = (-dz * l * 0.5 + 0.5) * 255;
    out[i + 2] = (1 - l) * 255;
    out[i + 3] = clamp(1 - (ring - c) * 0.022, 0.55, 1) * 255;
  }
  return out;
}

/** Material ids to two RGBA weight maps (grass, sand, rock, soil | forest, concrete, snow, -). */
export function terrainSplat(materials: Uint8Array): [Uint8Array, Uint8Array] {
  const a = new Uint8Array(N * N * 4), b = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const m = materials[i];
    if (m < 4) a[i * 4 + m] = 255; else if (m < 7) b[i * 4 + m - 4] = 255; else a[i * 4] = 255;
  }
  return [a, b];
}

export function zonePixels(z: ZoneGridState): Uint8Array {
  const out = new Uint8Array(GRID_CELLS * GRID_CELLS * 4);
  const lut: (RGB | null)[] = [];
  for (let c = 0; c < 256; c++) lut.push(zoneDef(zoneFromCode(c))?.color ?? null);
  for (let i = 0; i < z.cells.length; i++) {
    const c = lut[z.cells[i]];
    if (c) { out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255; }
  }
  return out;
}

/* ------------------------------ occupancy ------------------------------ */

export const OCC = 1000;
const OCC_CELL = WORLD_SIZE / OCC;
/** 5 m bitmap: 1 = road, 2 = building. */
export class Occupancy {
  readonly d = new Uint8Array(OCC * OCC);
  clear(): void { this.d.fill(0); }
  disc(x: number, z: number, r: number, bit: number): void {
    const x0 = Math.max(0, Math.floor((x - r + HALF_WORLD) / OCC_CELL)), x1 = Math.min(OCC - 1, Math.floor((x + r + HALF_WORLD) / OCC_CELL));
    const z0 = Math.max(0, Math.floor((z - r + HALF_WORLD) / OCC_CELL)), z1 = Math.min(OCC - 1, Math.floor((z + r + HALF_WORLD) / OCC_CELL));
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) this.d[j * OCC + i] |= bit;
  }
  rect(x: number, z: number, w: number, d: number, rot: number, bit: number): void {
    const c = Math.cos(rot), s = Math.sin(rot), r = Math.hypot(w, d) / 2;
    const x0 = Math.max(0, Math.floor((x - r + HALF_WORLD) / OCC_CELL)), x1 = Math.min(OCC - 1, Math.floor((x + r + HALF_WORLD) / OCC_CELL));
    const z0 = Math.max(0, Math.floor((z - r + HALF_WORLD) / OCC_CELL)), z1 = Math.min(OCC - 1, Math.floor((z + r + HALF_WORLD) / OCC_CELL));
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      const dx = (i + 0.5) * OCC_CELL - HALF_WORLD - x, dz = (j + 0.5) * OCC_CELL - HALF_WORLD - z;
      if (Math.abs(dx * c - dz * s) <= w / 2 && Math.abs(dx * s + dz * c) <= d / 2) this.d[j * OCC + i] |= bit;
    }
  }
  at(x: number, z: number): number {
    const i = Math.floor((x + HALF_WORLD) / OCC_CELL), j = Math.floor((z + HALF_WORLD) / OCC_CELL);
    return i < 0 || j < 0 || i >= OCC || j >= OCC ? 0 : this.d[j * OCC + i];
  }
}

/* --------------------------- wild vegetation --------------------------- */

const SPACING = 13;
export function scatterTrees(t: TerrainState, heightAt: (x: number, z: number) => number, seed: number, density: number, occ: Occupancy, preset: string): PropPool {
  const pool = new PropPool();
  if (density <= 0) return pool;
  const n = Math.floor(WORLD_SIZE / SPACING), lim = t.waterLevel + 1.6;
  const wet = preset === 'coastal' || preset === 'archipelago' || preset === 'lakes';
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const r0 = hash2(i, j, seed + 3);
    if (r0 > 0.86 * density) continue;
    const x = -HALF_WORLD + (i + hash2(i, j, seed + 1)) * SPACING, z = -HALF_WORLD + (j + hash2(i, j, seed + 2)) * SPACING;
    const ix = Math.min(N - 1, Math.round((x + HALF_WORLD) / STEP)), iz = Math.min(N - 1, Math.round((z + HALF_WORLD) / STEP));
    const m = t.materials[iz * N + ix];
    if (m !== 0 && m !== 4 && m !== 1 && m !== 3) continue;
    // groves: clustered in low-frequency noise so meadows stay open
    const grove = valueNoise(x / 210 + 40, z / 210 + 40, seed) * 0.65 + valueNoise(x / 70 + 9, z / 70 + 9, seed + 1) * 0.35;
    const p = m === 4 ? 0.62 + grove * 0.38 : m === 0 ? smoothstep(0.54, 0.74, grove) * 0.62 + 0.012 : m === 3 ? 0.03 : 0.02;
    if (r0 > p * density) continue;
    const y = heightAt(x, z);
    if (y < lim) { if (m !== 1 || y < t.waterLevel + 0.7) continue; }
    if (Math.hypot(heightAt(x + 5, z) - y, heightAt(x, z + 5) - y) > 3.6) continue;
    if (occ.at(x, z)) continue;
    const r1 = hash2(i, j, seed + 5), r2 = hash2(i, j, seed + 6);
    let kind: PropKind;
    if (m === 1 || (wet && y < t.waterLevel + 5 && r1 < 0.6)) kind = 'palm';
    else if (y > 95 || (m === 4 && y > 55 && r1 < 0.75)) kind = 'pine';
    else kind = r1 < 0.45 ? 'oak' : r1 < 0.8 ? 'neem' : r1 < 0.9 && m === 0 ? 'bush' : 'oak';
    const v = 0.80 + 0.3 * r2, warm = grove > 0.7 ? 1.06 : 0.97;
    pool.add(kind, x, y - 0.1, z, r2 * 6.283, (kind === 'bush' ? 1.5 : 0.62) + 0.5 * r1 * r2, [Math.min(255, 236 * v * warm), Math.min(255, 246 * v), 220 * v], (kind === 'bush' ? 1.5 : 0.62) + 0.5 * r2);
  }
  return pool;
}

/* ------------------------------- overlays ------------------------------ */

type Stop = [number, RGB];
const GOOD: Stop[] = [[0, [196, 48, 56]], [0.35, [236, 142, 60]], [0.6, [240, 214, 96]], [1, [44, 174, 108]]];
const BAD: Stop[] = [[0, [52, 160, 116]], [0.3, [190, 206, 92]], [0.6, [244, 162, 52]], [1, [206, 38, 48]]];
const seq = (a: RGB, b: RGB, c: RGB): Stop[] => [[0, a], [0.45, b], [1, c]];
const RAMPS: Record<Exclude<OverlayMode, 'none' | 'elevation'>, Stop[]> = {
  traffic: BAD, crime: BAD, pollution: [[0, [74, 160, 150]], [0.3, [178, 178, 90]], [0.6, [178, 96, 60]], [1, [104, 34, 90]]], noise: seq([54, 78, 120], [196, 96, 160], [255, 208, 90]),
  land_value: seq([52, 58, 110], [66, 158, 150], [252, 226, 110]), healthcare: GOOD, education: seq([92, 60, 70], [96, 120, 190], [110, 216, 236]),
  electricity: seq([58, 52, 72], [206, 130, 40], [255, 234, 112]), water: seq([110, 86, 66], [70, 136, 176], [90, 214, 250]), transport: seq([84, 70, 80], [70, 130, 190], [80, 230, 190]),
  employment: GOOD, population: seq([46, 60, 100], [140, 80, 170], [255, 150, 110]), accessibility: GOOD, safety: GOOD,
};
export function overlayRamp(mode: OverlayMode): Uint8Array {
  const px = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let c: RGB = [128, 128, 128];
    if (mode === 'elevation') c = elevationColor(t * 240 - 20);
    else if (mode !== 'none') {
      const s = RAMPS[mode] ?? GOOD;
      let k = 1;
      while (k < s.length - 1 && t > s[k][0]) k++;
      const f = clamp((t - s[k - 1][0]) / (s[k][0] - s[k - 1][0]), 0, 1), a = s[k - 1][1], b = s[k][1];
      c = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    }
    px.set([c[0], c[1], c[2], 255], i * 4);
  }
  return px;
}

const FIELD_OF: Partial<Record<OverlayMode, keyof EnvironmentFields>> = {
  traffic: 'traffic', crime: 'crime', pollution: 'air', noise: 'noise', land_value: 'landValue', healthcare: 'health', education: 'education', electricity: 'power',
  water: 'water', transport: 'transit', employment: 'employment', population: 'population', safety: 'safety',
};

/** Single-channel texture for an overlay: `res` x `res` bytes. */
export function overlayField(state: GameState, mode: OverlayMode, occ: Occupancy): { res: number; data: Uint8Array } {
  if (mode === 'elevation') {
    const h = state.terrain.heights, data = new Uint8Array(N * N);
    for (let i = 0; i < data.length; i++) data[i] = clamp(((h[i] + 20) / 240) * 255, 0, 255);
    return { res: N, data };
  }
  const R = FIELD_RES, data = new Uint8Array(R * R), f = state.environment?.fields;
  const put = (src: ArrayLike<number> | undefined): void => { if (src) for (let i = 0; i < data.length; i++) data[i] = clamp((src[i] || 0) * 255, 0, 255); };
  if (mode === 'accessibility') {
    // walking distance to streets blended with transit reach
    const near = new Float32Array(R * R), cell = OCC / R;
    for (let z = 0; z < R; z++) for (let x = 0; x < R; x++) {
      let c = 0;
      for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) if (occ.d[Math.floor((z + (j + 0.5) / 5) * cell) * OCC + Math.floor((x + (i + 0.5) / 5) * cell)] & 1) c++;
      near[z * R + x] = Math.min(1, c / 4);
    }
    const s = near.slice();
    for (let z = 1; z < R - 1; z++) for (let x = 1; x < R - 1; x++) { const i = z * R + x; s[i] = near[i] * 0.4 + (near[i - 1] + near[i + 1] + near[i - R] + near[i + R]) * 0.15; }
    for (let i = 0; i < s.length; i++) s[i] = s[i] * 0.62 + (f?.transit?.[i] ?? 0) * 0.38;
    put(s);
  } else put(f?.[FIELD_OF[mode] ?? 'landValue']);
  return { res: R, data };
}
