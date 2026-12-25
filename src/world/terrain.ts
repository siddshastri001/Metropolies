/** Procedural terrain generation, sampling and sculpting. */
import { clamp, distanceToPolyline, lerp, smoothstep } from '../core/geometry';
import {
  HALF_WORLD,
  TERRAIN_RES,
  TerrainMaterial,
  WATER_LEVEL_DEFAULT,
  WORLD_SIZE,
  type MapPreset,
  type TerrainBrushOp,
  type TerrainState,
  type Vec2,
  type Vec3,
} from '../core/types';
import { fbm, mulberry32, ridged, valueNoise } from './noise';

export const MIN_HEIGHT = -40;
export const MAX_HEIGHT = 320;
const RES = TERRAIN_RES;
const SPACING = WORLD_SIZE / (RES - 1);

export interface TerrainPresetDef {
  id: MapPreset;
  name: string;
  description: string;
  defaultWaterLevel: number;
}

export const TERRAIN_PRESETS: TerrainPresetDef[] = [
  { id: 'flat', name: 'Flat Plains', description: 'Level farmland with a few ponds. Easiest to build on.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'rolling', name: 'Rolling Hills', description: 'Gentle hills and hollows around an open centre.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'mountain', name: 'Mountain Basin', description: 'A buildable basin ringed by snow-capped peaks.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'valley', name: 'River Valley', description: 'A wide river winding between high valley walls.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'coastal', name: 'Coastal', description: 'Open sea and sandy beaches to the west.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'lakes', name: 'Lake District', description: 'Many lakes scattered through low hills.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'archipelago', name: 'Archipelago', description: 'A main island with smaller islands around it. Bridges required.', defaultWaterLevel: 8 },
  { id: 'river_delta', name: 'River Delta', description: 'A river splitting into branches on its way to the southern sea.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
  { id: 'forest', name: 'Deep Forest', description: 'Woodland hills crossed by a stream, with a central clearing.', defaultWaterLevel: WATER_LEVEL_DEFAULT },
];

/** Carve a channel/basin: blends h towards `bed` within `halfWidth`, easing out over `bank`. */
const carve = (h: number, dist: number, halfWidth: number, bank: number, bed: number): number =>
  dist >= halfWidth + bank ? h : Math.min(h, lerp(bed, h, smoothstep(halfWidth, halfWidth + bank, dist)));

type HeightFn = (x: number, z: number) => number;

function heightFunction(preset: MapPreset, seed: number, wl: number): HeightFn {
  const base = wl + 4;
  const rnd = mulberry32(seed ^ 0x51ab);
  const n = (x: number, z: number, scale: number, salt: number, oct = 4): number => fbm(x / scale, z / scale, seed + salt, oct);
  /** Flatten the starter area around the origin. */
  const starter = (x: number, z: number, h: number, inner = 420, outer = 850): number => {
    const k = 1 - smoothstep(inner, outer, Math.hypot(x, z));
    return k <= 0 ? h : lerp(h, base + n(x, z, 260, 900, 2) * 0.5, k);
  };
  const blobs = (count: number, minDist: number, maxDist: number, minR: number, maxR: number) =>
    Array.from({ length: count }, (_, i) => {
      const angle = ((i + rnd() * 0.7) / count) * Math.PI * 2;
      const d = lerp(minDist, maxDist, rnd());
      return { x: Math.cos(angle) * d, z: Math.sin(angle) * d, r: lerp(minR, maxR, rnd()) };
    });
  const warped = (x: number, z: number, cx: number, cz: number): number =>
    Math.hypot(x - cx, z - cz) + n(x, z, 220, 333, 3) * 90;

  switch (preset) {
    case 'flat': {
      const ponds = blobs(3, 1300, 2100, 90, 180);
      return (x, z) => {
        let h = starter(x, z, base + n(x, z, 700, 1) * 2);
        for (const p of ponds) h = carve(h, warped(x, z, p.x, p.z), p.r, 90, wl - 3);
        return h;
      };
    }
    case 'rolling': {
      const ponds = blobs(3, 1100, 1900, 120, 220);
      return (x, z) => {
        let h = starter(x, z, base + 6 + n(x, z, 650, 2) * 30 + n(x, z, 1700, 3) * 18);
        h = Math.max(h, wl + 1.5);
        for (const p of ponds) h = carve(h, warped(x, z, p.x, p.z), p.r, 140, wl - 4);
        return h;
      };
    }
    case 'mountain': {
      return (x, z) => {
        const d = Math.hypot(x, z) + n(x, z, 500, 4) * 250;
        const rise = smoothstep(750, 2100, d);
        const peaks = Math.pow(ridged(x / 900, z / 900, seed + 5), 1.6) * 330 * rise;
        let h = starter(x, z, base + 4 + n(x, z, 500, 6) * 10 + peaks);
        h = carve(h, warped(x, z, -950, 450), 150, 130, wl - 6); // alpine tarn
        return h;
      };
    }
    case 'valley': {
      const phase = rnd() * Math.PI * 2;
      const riverX = (z: number): number => 720 + Math.sin(z / 620 + phase) * 110 + n(0, z, 400, 7, 2) * 40;
      return (x, z) => {
        const d = Math.abs(x - riverX(z));
        const walls = smoothstep(500, 1700, Math.abs(x - 250)) * (70 + n(x, z, 500, 8) * 45);
        let h = starter(x, z, base + 2 + n(x, z, 420, 9) * 5 + walls);
        h = carve(h, d, 70, 80, wl - 7);
        return h;
      };
    }
    case 'coastal': {
      return (x, z) => {
        const shore = -1050 + n(0, z, 800, 10) * 260 + n(x, z, 250, 11, 3) * 60;
        const inland = x - shore; // >0 on land
        const hills = smoothstep(900, 2400, inland) * (35 + n(x, z, 600, 12) * 30);
        let h = starter(x, z, base + n(x, z, 500, 13) * 6 + hills);
        h = Math.max(h, wl + 1.5);
        if (inland < 260) h = lerp(wl + 0.2, h, smoothstep(0, 260, inland)); // beach ramp
        if (inland < 0) h = lerp(wl + 0.2, wl - 22, smoothstep(0, 700, -inland));
        return h;
      };
    }
    case 'lakes': {
      const lakes = [...blobs(7, 1150, 2100, 170, 370), { x: -620, z: 580, r: 150 }];
      return (x, z) => {
        let h = starter(x, z, base + 4 + n(x, z, 550, 14) * 14);
        h = Math.max(h, wl + 1.5);
        for (const l of lakes) h = carve(h, warped(x, z, l.x, l.z), l.r, 150, wl - 8);
        return h;
      };
    }
    case 'archipelago': {
      const islands = [{ x: 0, z: 0, r: 1050 }, ...blobs(7, 1600, 2150, 300, 540)];
      return (x, z) => {
        const coast = n(x, z, 320, 15) * 160;
        let land = 0;
        for (const i of islands) {
          const d = Math.hypot(x - i.x, z - i.z) + coast;
          land = Math.max(land, 1 - smoothstep(i.r - 220, i.r + 120, d));
        }
        const top = base + 2 + Math.max(0, n(x, z, 420, 16)) * 28;
        return starter(x, z, lerp(wl - 16 + n(x, z, 600, 17) * 5, top, land), 380, 650);
      };
    }
    case 'river_delta': {
      const channel = (pts: number[][], width: number) => ({ width, pts: pts.map(([x, z]): Vec2 => ({ x, z })) });
      const channels = [
        channel([[-200, -2500], [-560, -1500], [-750, -780]], 85),
        channel([[-750, -780], [-720, 0], [-860, 800], [-950, 1700], [-1050, 2500]], 55),
        channel([[-750, -780], [-100, -880], [620, -520], [760, 300], [880, 1100], [1150, 2500]], 55),
        channel([[-860, 800], [-1450, 1300], [-1850, 2500]], 35),
        channel([[760, 300], [1450, 900], [1900, 2500]], 35),
      ];
      return (x, z) => {
        let h = starter(x, z, base - 1 + n(x, z, 500, 18) * 3);
        h = Math.max(h, wl + 1);
        const wobble = n(x, z, 200, 19, 3) * 30;
        for (const c of channels) h = carve(h, distanceToPolyline(x, z, c.pts) + wobble, c.width, 70, wl - 5);
        const coast = 1550 + n(x, 0, 600, 20) * 220;
        if (z > coast - 200) h = lerp(h, Math.min(h, wl + 0.3), smoothstep(coast - 200, coast, z));
        if (z > coast) h = lerp(wl + 0.3, wl - 18, smoothstep(coast, coast + 500, z));
        return h;
      };
    }
    case 'forest':
    default: {
      const streamZ = (x: number): number => -780 + Math.sin(x / 480) * 120 + n(x, 0, 350, 21, 2) * 50;
      return (x, z) => {
        let h = starter(x, z, base + 8 + n(x, z, 600, 22) * 28);
        h = Math.max(h, wl + 1.5);
        h = carve(h, Math.abs(z - streamZ(x)), 28, 70, wl - 3);
        h = carve(h, warped(x, z, 1150, 900), 210, 160, wl - 6);
        return h;
      };
    }
  }
}

function deriveMaterials(terrain: TerrainState, preset: MapPreset, seed: number): void {
  const { heights, materials, waterLevel: wl } = terrain;
  for (let iz = 0; iz < RES; iz++) {
    for (let ix = 0; ix < RES; ix++) {
      const i = iz * RES + ix;
      const x = -HALF_WORLD + ix * SPACING;
      const z = -HALF_WORLD + iz * SPACING;
      const h = heights[i];
      const gx = (heights[iz * RES + Math.min(RES - 1, ix + 1)] - heights[iz * RES + Math.max(0, ix - 1)]) / (2 * SPACING);
      const gz = (heights[Math.min(RES - 1, iz + 1) * RES + ix] - heights[Math.max(0, iz - 1) * RES + ix]) / (2 * SPACING);
      const slope = Math.hypot(gx, gz);
      const d = Math.hypot(x, z);
      const snowLine = 170 + valueNoise(x / 130, z / 130, seed + 41) * 18;
      let m = TerrainMaterial.Grass;
      if (h > snowLine) m = TerrainMaterial.Snow;
      else if (slope > 0.62 || h > 135) m = TerrainMaterial.Rock;
      else if (h < wl + 1.4) m = TerrainMaterial.Sand;
      else if (d > 520 && fbm(x / 380, z / 380, seed + 42, 3) > (preset === 'forest' ? -0.28 : preset === 'flat' ? 0.34 : 0.18)) m = TerrainMaterial.Forest;
      else if (d > 450 && fbm(x / 300, z / 300, seed + 43, 3) > 0.36) m = TerrainMaterial.Soil;
      materials[i] = m;
    }
  }
}

export function createTerrain(preset: MapPreset = 'rolling', seed = 1, waterLevel?: number): TerrainState {
  const def = TERRAIN_PRESETS.find((p) => p.id === preset) ?? TERRAIN_PRESETS[1];
  const wl = waterLevel ?? def.defaultWaterLevel;
  const terrain: TerrainState = {
    heights: new Float32Array(RES * RES),
    materials: new Uint8Array(RES * RES),
    waterLevel: wl,
    revision: 0,
  };
  const fn = heightFunction(def.id, seed | 0, wl);
  for (let iz = 0; iz < RES; iz++) {
    for (let ix = 0; ix < RES; ix++) {
      terrain.heights[iz * RES + ix] = clamp(fn(-HALF_WORLD + ix * SPACING, -HALF_WORLD + iz * SPACING), MIN_HEIGHT, MAX_HEIGHT);
    }
  }
  deriveMaterials(terrain, def.id, seed | 0);
  return terrain;
}

/* ------------------------------------------------------------------ */
/* Sampling                                                            */
/* ------------------------------------------------------------------ */

function bilinear(h: Float32Array, x: number, z: number): number {
  let fx = (x + HALF_WORLD) / SPACING;
  let fz = (z + HALF_WORLD) / SPACING;
  fx = fx < 0 ? 0 : fx > RES - 1 ? RES - 1 : fx;
  fz = fz < 0 ? 0 : fz > RES - 1 ? RES - 1 : fz;
  const ix = fx >= RES - 2 ? RES - 2 : Math.floor(fx);
  const iz = fz >= RES - 2 ? RES - 2 : Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const i = iz * RES + ix;
  const a = h[i] + (h[i + 1] - h[i]) * tx;
  const b = h[i + RES] + (h[i + RES + 1] - h[i + RES]) * tx;
  return a + (b - a) * tz;
}

export function sampleHeight(terrain: TerrainState, x: number, z: number): number {
  return bilinear(terrain.heights, x, z);
}

export function terrainAt(terrain: TerrainState): (x: number, z: number) => number {
  const h = terrain.heights;
  return (x, z) => bilinear(h, x, z);
}

const gridIndex = (v: number): number => clamp(Math.round((v + HALF_WORLD) / SPACING), 0, RES - 1);

export function sampleMaterial(terrain: TerrainState, x: number, z: number): TerrainMaterial {
  return terrain.materials[gridIndex(z) * RES + gridIndex(x)] as TerrainMaterial;
}

function gradient(terrain: TerrainState, x: number, z: number): { gx: number; gz: number } {
  const d = SPACING / 2;
  const h = terrain.heights;
  return {
    gx: (bilinear(h, x + d, z) - bilinear(h, x - d, z)) / SPACING,
    gz: (bilinear(h, x, z + d) - bilinear(h, x, z - d)) / SPACING,
  };
}

export function sampleTerrainNormal(terrain: TerrainState, x: number, z: number): Vec3 {
  const { gx, gz } = gradient(terrain, x, z);
  const l = Math.hypot(gx, 1, gz);
  return { x: -gx / l, y: 1 / l, z: -gz / l };
}

export function slopeAt(terrain: TerrainState, x: number, z: number): number {
  const { gx, gz } = gradient(terrain, x, z);
  return Math.hypot(gx, gz);
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

/** Keep shore materials plausible when a sample is moved across the water line (painted surfaces are kept). */
function updateShore(terrain: TerrainState, i: number, before: number, after: number): void {
  const line = terrain.waterLevel + 1.4;
  const m = terrain.materials[i];
  if (before >= line && after < line && (m === TerrainMaterial.Grass || m === TerrainMaterial.Forest || m === TerrainMaterial.Soil)) {
    terrain.materials[i] = TerrainMaterial.Sand;
  } else if (before < line && after >= line && m === TerrainMaterial.Sand) {
    terrain.materials[i] = TerrainMaterial.Grass;
  }
}

export function applyTerrainBrush(terrain: TerrainState, op: TerrainBrushOp): number {
  const { x, z, radius, mode } = op;
  if (![x, z, radius, op.strength].every(Number.isFinite) || radius <= 0) return 0;
  const strength = clamp(op.strength, 0, 1);
  if (strength === 0) return 0;
  const falloff = clamp(Number.isFinite(op.falloff) ? op.falloff : 0.5, 0, 1);
  // Always reach at least one sample, even with brushes smaller than the grid spacing.
  const r = Math.max(radius, SPACING * 0.75);
  const x0 = Math.max(0, Math.ceil((x - r + HALF_WORLD) / SPACING));
  const x1 = Math.min(RES - 1, Math.floor((x + r + HALF_WORLD) / SPACING));
  const z0 = Math.max(0, Math.ceil((z - r + HALF_WORLD) / SPACING));
  const z1 = Math.min(RES - 1, Math.floor((z + r + HALF_WORLD) / SPACING));
  if (x0 > x1 || z0 > z1) return 0;

  const { heights } = terrain;
  // Smoothing reads from a copy of the affected window so results do not depend on scan order.
  const wx0 = Math.max(0, x0 - 1);
  const wz0 = Math.max(0, z0 - 1);
  const ww = Math.min(RES - 1, x1 + 1) - wx0 + 1;
  const wh = Math.min(RES - 1, z1 + 1) - wz0 + 1;
  let copy: Float32Array | null = null;
  if (mode === 'smooth') {
    copy = new Float32Array(ww * wh);
    for (let j = 0; j < wh; j++) {
      const start = (wz0 + j) * RES + wx0;
      copy.set(heights.subarray(start, start + ww), j * ww);
    }
  }
  const target = Number.isFinite(op.targetHeight) ? (op.targetHeight as number) : sampleHeight(terrain, x, z);
  let affected = 0;
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      const px = -HALF_WORLD + ix * SPACING;
      const pz = -HALF_WORLD + iz * SPACING;
      const d = Math.hypot(px - x, pz - z) / r;
      if (d > 1) continue;
      const w = falloff <= 0 ? 1 : 1 - smoothstep(1 - falloff, 1.0001, d);
      if (w <= 0.001) continue;
      const i = iz * RES + ix;
      const before = heights[i];
      let h = before;
      switch (mode) {
        case 'raise':
          h += strength * w * 4;
          break;
        case 'lower':
          h -= strength * w * 4;
          break;
        case 'flatten':
          h += (target - h) * strength * w;
          break;
        case 'noise':
          h += valueNoise(px / 37, pz / 37, 7001) * strength * w * 5;
          break;
        case 'smooth': {
          let sum = 0;
          let count = 0;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              const cx = ix + dx - wx0;
              const cz = iz + dz - wz0;
              if (cx < 0 || cz < 0 || cx >= ww || cz >= wh) continue;
              sum += copy![cz * ww + cx];
              count++;
            }
          }
          h += (sum / count - h) * strength * w;
          break;
        }
        case 'paint':
          if (w < 0.15) continue;
          terrain.materials[i] = op.material ?? TerrainMaterial.Grass;
          affected++;
          continue;
      }
      heights[i] = clamp(h, MIN_HEIGHT, MAX_HEIGHT);
      updateShore(terrain, i, before, heights[i]);
      affected++;
    }
  }
  if (affected) terrain.revision++;
  return affected;
}

/** Sets the elevation at a point (writes the four surrounding samples so sampleHeight(x,z) === height). */
export function setTerrainHeight(terrain: TerrainState, x: number, z: number, height: number): void {
  if (![x, z, height].every(Number.isFinite)) return;
  const ix = clamp(Math.floor((x + HALF_WORLD) / SPACING), 0, RES - 2);
  const iz = clamp(Math.floor((z + HALF_WORLD) / SPACING), 0, RES - 2);
  const h = clamp(height, MIN_HEIGHT, MAX_HEIGHT);
  for (const i of [iz * RES + ix, iz * RES + ix + 1, (iz + 1) * RES + ix, (iz + 1) * RES + ix + 1]) {
    const before = terrain.heights[i];
    terrain.heights[i] = h;
    updateShore(terrain, i, before, h);
  }
  terrain.revision++;
}

export function terrainStats(terrain: TerrainState): { min: number; max: number; mean: number; waterFraction: number } {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let wet = 0;
  const h = terrain.heights;
  for (let i = 0; i < h.length; i++) {
    const v = h[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    if (v < terrain.waterLevel) wet++;
  }
  return { min, max, mean: sum / h.length, waterFraction: wet / h.length };
}
