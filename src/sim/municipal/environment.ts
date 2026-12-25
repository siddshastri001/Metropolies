/**
 * Weather, environmental indices (air / water / ground / noise / green space) and the 64×64 overlay fields.
 */
import { FIELD_RES, HALF_WORLD, WORLD_SIZE, TERRAIN_RES, TerrainMaterial } from '../../core/types';
import type { GameState, Season, WeatherKind } from '../../core/types';
import { sampleSpline } from '../../core/geometry';
import type { CityScan } from './scan';
import { facilityText } from './scan';
import { coverageAt, powerKindOf } from './services';
import type { UtilityNetwork } from './services';
import { approach, clamp, clamp01, hash01, num, saturate } from './util';
import { roadIsTolled, roadLength, roadUpkeep, safeSpec } from './worldlink';
import { FIELD_CELLS } from './state';

/* ------------------------------------------------------------------ */
/* Weather                                                             */
/* ------------------------------------------------------------------ */

const SEASONS: Season[] = ['spring', 'summer', 'autumn', 'winter'];
export const seasonOf = (day: number): Season => SEASONS[Math.floor((((day % 120) + 120) % 120) / 30)];

const SEASON_BASE: Record<Season, number> = { spring: 28, summer: 35, autumn: 27, winter: 13 };

const SEASON_WEIGHTS: Record<Season, [WeatherKind, number][]> = {
  spring: [['clear', 0.4], ['cloudy', 0.3], ['rain', 0.2], ['fog', 0.05], ['storm', 0.05]],
  summer: [['clear', 0.33], ['cloudy', 0.17], ['rain', 0.2], ['storm', 0.1], ['heatwave', 0.2]],
  autumn: [['clear', 0.35], ['cloudy', 0.3], ['rain', 0.2], ['fog', 0.1], ['storm', 0.05]],
  winter: [['clear', 0.3], ['cloudy', 0.3], ['fog', 0.15], ['snow', 0.15], ['rain', 0.1]],
};

const KIND_TEMP: Record<WeatherKind, number> = { clear: 0, cloudy: -1.5, rain: -4, storm: -5, fog: -3, snow: -9, heatwave: 8 };

export interface HazardState {
  floodTarget: number;
  floodUntil: number;
  floodAnnounced: boolean;
  heatAnnounced: boolean;
}

export function newHazards(): HazardState {
  return { floodTarget: 0, floodUntil: -1, floodAnnounced: false, heatAnnounced: false };
}

export function updateWeather(
  state: GameState,
  dtMinutes: number,
  seed: number,
  hz: HazardState,
  notify: (t: string, k?: 'info' | 'success' | 'warning' | 'error') => void,
): void {
  const w = state.weather;
  const now = state.time.totalMinutes;
  const day = Math.floor(now / 1440);
  const hour = (now % 1440) / 60;
  const disasters = state.settings.disastersEnabled !== false;
  w.season = seasonOf(day);
  const diurnal = 5 * Math.cos(((hour - 15) / 12) * Math.PI);

  if (!state.settings.weatherEnabled) {
    w.kind = 'clear';
    w.intensity = 0.1;
    w.cloudCover = 0.1;
    w.precipitation = 0;
    w.windSpeed = 8;
    w.temperature = 22 + diurnal * 0.8;
    w.untilMinute = now + 600;
    w.floodSurge = Math.max(0, w.floodSurge - dtMinutes * 0.05);
    hz.floodUntil = -1;
    return;
  }

  if (!Number.isFinite(w.untilMinute) || now >= w.untilMinute) {
    const key = Math.floor(now / 30);
    const r = hash01(seed, key, 11);
    const r2 = hash01(seed, key, 12);
    const r3 = hash01(seed, key, 13);
    let acc = 0;
    let kind: WeatherKind = 'clear';
    for (const [k, p] of SEASON_WEIGHTS[w.season]) {
      acc += p;
      if (r <= acc) {
        kind = k;
        break;
      }
    }
    if (kind === 'heatwave' && !disasters) kind = 'clear';
    const baseT = SEASON_BASE[w.season] + KIND_TEMP[kind] + diurnal;
    if (kind === 'snow' && baseT > 4) kind = 'rain';
    if (kind === 'rain' && w.season === 'winter' && baseT < 1) kind = 'snow';
    const duration = 120 + r2 * 180; // 2–5 hours
    w.kind = kind;
    w.untilMinute = now + duration;
    const ang = hash01(seed, key, 14) * Math.PI * 2;
    w.windX = Math.cos(ang);
    w.windZ = Math.sin(ang);
    switch (kind) {
      case 'clear': w.cloudCover = 0.05 + 0.15 * r3; w.precipitation = 0; w.windSpeed = 4 + 10 * r3; w.intensity = 0.1 + 0.2 * r3; break;
      case 'cloudy': w.cloudCover = 0.55 + 0.3 * r3; w.precipitation = 0; w.windSpeed = 8 + 12 * r3; w.intensity = 0.3 + 0.2 * r3; break;
      case 'rain': w.cloudCover = 0.75 + 0.2 * r3; w.precipitation = 0.35 + 0.4 * r3; w.windSpeed = 10 + 15 * r3; w.intensity = 0.4 + 0.3 * r3; break;
      case 'storm': w.cloudCover = 0.95; w.precipitation = 0.75 + 0.25 * r3; w.windSpeed = 35 + 30 * r3; w.intensity = 0.8 + 0.2 * r3; break;
      case 'fog': w.cloudCover = 0.6; w.precipitation = 0; w.windSpeed = 2 + 3 * r3; w.intensity = 0.5 + 0.4 * r3; break;
      case 'snow': w.cloudCover = 0.8; w.precipitation = 0.35 + 0.3 * r3; w.windSpeed = 8 + 10 * r3; w.intensity = 0.4 + 0.4 * r3; break;
      case 'heatwave': w.cloudCover = 0.04; w.precipitation = 0; w.windSpeed = 3 + 5 * r3; w.intensity = 0.7 + 0.3 * r3; break;
    }
    if (kind === 'storm' && disasters && hash01(seed, key, 15) < 0.4) {
      hz.floodTarget = 0.5 + 2 * hash01(seed, key, 16);
      hz.floodUntil = now + duration + 180;
      hz.floodAnnounced = false;
    }
    if (kind === 'heatwave') {
      if (!hz.heatAnnounced) notify('Heatwave: temperatures soaring — expect higher power demand and more patients.', 'warning');
      hz.heatAnnounced = true;
    } else hz.heatAnnounced = false;
  }

  const target = SEASON_BASE[w.season] + KIND_TEMP[w.kind] + diurnal;
  w.temperature = Math.round(approach(num(w.temperature, target), target, dtMinutes, 90) * 10) / 10;

  // Flood surge: rises with the storm, recedes slowly afterwards.
  const want = now < hz.floodUntil ? hz.floodTarget : 0;
  if (want > w.floodSurge) w.floodSurge = Math.min(want, w.floodSurge + dtMinutes * 0.03);
  else if (w.floodSurge > want) w.floodSurge = Math.max(want, w.floodSurge - dtMinutes * 0.01);
  if (w.floodSurge < 0.01 && want === 0) w.floodSurge = 0;
  if (w.floodSurge > 0.3 && !hz.floodAnnounced) {
    hz.floodAnnounced = true;
    notify(`Flood warning: water levels rising up to ${hz.floodTarget.toFixed(1)} m along the shoreline.`, 'error');
  }
  if (w.floodSurge === 0) hz.floodAnnounced = false;
}

/* ------------------------------------------------------------------ */
/* Helpers: terrain, roads                                             */
/* ------------------------------------------------------------------ */

export function terrainHeightAt(state: GameState, x: number, z: number): number {
  const h = state.terrain?.heights;
  if (!h || h.length < TERRAIN_RES * TERRAIN_RES) return 10;
  const fx = clamp(((x + HALF_WORLD) / WORLD_SIZE) * (TERRAIN_RES - 1), 0, TERRAIN_RES - 1);
  const fz = clamp(((z + HALF_WORLD) / WORLD_SIZE) * (TERRAIN_RES - 1), 0, TERRAIN_RES - 1);
  return h[Math.round(fz) * TERRAIN_RES + Math.round(fx)];
}

export function fieldIndexOf(x: number, z: number): number {
  const ix = clamp(Math.floor(((x + HALF_WORLD) / WORLD_SIZE) * FIELD_RES), 0, FIELD_RES - 1);
  const iz = clamp(Math.floor(((z + HALF_WORLD) / WORLD_SIZE) * FIELD_RES), 0, FIELD_RES - 1);
  return iz * FIELD_RES + ix;
}

const CELL = WORLD_SIZE / FIELD_RES;
const cellCenterX = (ix: number): number => -HALF_WORLD + (ix + 0.5) * CELL;

export interface RoadCache {
  key: string;
  pts: { x: number; z: number; id: string; w: number }[];
  km: number;
  /** Monthly maintenance of all roads (₹M). */
  upkeep: number;
  tolled: { id: string; km: number }[];
}

export function buildRoadCache(state: GameState, prev: RoadCache | null): RoadCache {
  const key = `${state.revisions?.roads ?? 0}:${state.roads?.length ?? 0}`;
  if (prev && prev.key === key) return prev;
  const pts: RoadCache['pts'] = [];
  const tolled: RoadCache['tolled'] = [];
  let km = 0;
  let upkeep = 0;
  for (const r of state.roads ?? []) {
    const len = roadLength(r);
    km += len / 1000;
    upkeep += roadUpkeep(r);
    if (roadIsTolled(r)) tolled.push({ id: r.id, km: len / 1000 });
    const spec = safeSpec(r);
    const lanes = r.laneCount ?? spec?.laneCount ?? 2;
    const w = clamp(0.1 + lanes * 0.03, 0.1, 0.5);
    let path: { x: number; z: number }[];
    try {
      path = sampleSpline(r.points, !!r.closed, 60);
    } catch {
      path = r.points;
    }
    for (const p of path) pts.push({ x: p.x, z: p.z, id: r.id, w });
  }
  return { key, pts, km, upkeep, tolled };
}

let forestCache: { rev: number; v: number; water: number; ref: unknown } | null = null;
/** Fraction of land with forest/grass cover (cached by terrain revision). */
export function terrainGreenFraction(state: GameState): number {
  const t = state.terrain;
  if (!t || !t.materials || t.materials.length < TERRAIN_RES * TERRAIN_RES) return 0.2;
  if (forestCache && forestCache.ref === t.materials && forestCache.rev === t.revision) return forestCache.v;
  let forest = 0;
  let grass = 0;
  let land = 0;
  const step = 4;
  for (let z = 0; z < TERRAIN_RES; z += step) {
    for (let x = 0; x < TERRAIN_RES; x += step) {
      const i = z * TERRAIN_RES + x;
      if (t.heights[i] <= t.waterLevel) continue;
      land++;
      const m = t.materials[i];
      if (m === TerrainMaterial.Forest) forest++;
      else if (m === TerrainMaterial.Grass) grass++;
    }
  }
  const v = land > 0 ? (forest + 0.25 * grass) / land : 0.2;
  forestCache = { rev: t.revision, v, water: 0, ref: t.materials };
  return v;
}

/* ------------------------------------------------------------------ */
/* Environmental indices                                               */
/* ------------------------------------------------------------------ */

export interface EnvIndicesInput {
  dtMinutes: number;
  trafficIndex: number; // 0..1
  vehicles: number;
  roadsKm: number;
}

export function computeEnvironmentIndices(state: GameState, scan: CityScan, input: EnvIndicesInput): void {
  const env = state.environment;
  const svc = state.services;
  const mods = scan.mods;
  const w = state.weather;
  let airLoad = 0;
  let industrialWater = 0;
  let noiseSum = 0;
  let heavy = 0;
  for (const i of scan.active) {
    const pol = num(i.t.pollution);
    const noise = num(i.t.noise);
    if (noise > 0) noiseSum += noise;
    if (pol <= 0) continue;
    let f = 1;
    if (i.cat === 'industrial') {
      f = (i.slots > 0 ? i.filled / i.slots : 0.5) * mods.industrialPollutionMul;
      industrialWater += pol * f;
      if (pol > 50) heavy++;
    } else if (num(i.t.powerOutput) > 0) {
      const kind = powerKindOf(facilityText(i.t));
      const fossil = kind === 'coal' || kind === 'gas' || kind === 'other';
      f = (i.b.powered ? 1 : 0.5) * (fossil ? mods.powerPollutionMul : 1);
    }
    airLoad += pol * f * 0.06;
  }
  const trafficLoad = (input.trafficIndex * 10 + input.vehicles / 150) * mods.trafficPollutionMul;
  const wasteLoad = Math.min(8, num(svc.waste.uncollected) * 1.5);
  const green = env.greenSpace;
  const dispersion = 1 - 0.3 * Math.min(1, w.windSpeed / 30);
  const rainWash = 1 - 0.15 * clamp01(w.precipitation);
  const pollutionTarget = clamp((airLoad + trafficLoad + wasteLoad) * dispersion * rainWash * (1 - 0.35 * (green / 100)), 0, 100);
  const dt = input.dtMinutes;
  env.pollution = Math.round(approach(num(env.pollution, 10), pollutionTarget, dt, 6 * 60) * 10) / 10;
  env.airQuality = Math.round(clamp(100 - env.pollution, 0, 100) * 10) / 10;

  const sew = svc.utilities.sewage;
  const sewProduced = Math.max(1, sew.consumed);
  const overflowFrac = clamp01(num(sew.overflow) / sewProduced) * (sew.consumed > 0 ? 1 : 0);
  const uncollFrac = svc.waste.produced > 0 ? clamp01(svc.waste.uncollected / svc.waste.produced) : 0;
  const waterTarget = clamp(100 - 55 * overflowFrac - Math.min(25, industrialWater * 0.04) - 15 * uncollFrac - (w.floodSurge > 0.3 ? 8 : 0), 0, 100);
  env.waterQuality = Math.round(approach(num(env.waterQuality, 90), waterTarget, dt, 12 * 60) * 10) / 10;
  const fill = svc.waste.landfillCapacity > 0 ? clamp01(svc.waste.landfillUsed / svc.waste.landfillCapacity) : 0;
  const groundTarget = clamp(100 - 35 * fill - 22 * uncollFrac - Math.min(20, heavy * 2), 0, 100);
  env.groundQuality = Math.round(approach(num(env.groundQuality, 90), groundTarget, dt, 24 * 60) * 10) / 10;

  const noiseTarget = clamp((8 + noiseSum * 0.04 + input.trafficIndex * 25 + input.vehicles / 200 + Math.min(10, input.roadsKm * 0.15)) * mods.noiseMul, 0, 100);
  env.noiseLevel = Math.round(approach(num(env.noiseLevel, 15), noiseTarget, dt, 4 * 60) * 10) / 10;

  let trees = 0;
  for (const d of state.decorations ?? []) {
    if (d.kind === 'tree_oak' || d.kind === 'tree_palm' || d.kind === 'tree_pine' || d.kind === 'tree_neem') trees++;
    else if (d.kind === 'terrace_garden') trees += 2;
    else if (d.kind === 'bush' || d.kind === 'flowerbed') trees += 0.2;
  }
  const perCap = (scan.parkArea + trees * 25) / Math.max(100, scan.pop) / 9;
  const terrainGreen = terrainGreenFraction(state);
  const greenTarget = clamp(100 * (0.55 * Math.min(1, perCap) + 0.45 * Math.min(1, terrainGreen * 1.2)), 0, 100);
  env.greenSpace = Math.round(approach(num(env.greenSpace, 50), greenTarget, dt, 6 * 60) * 10) / 10;
}

/* ------------------------------------------------------------------ */
/* Fields                                                              */
/* ------------------------------------------------------------------ */

function splat(arr: Float32Array, x: number, z: number, v: number, r: number): void {
  const cx = clamp(Math.floor(((x + HALF_WORLD) / WORLD_SIZE) * FIELD_RES), 0, FIELD_RES - 1);
  const cz = clamp(Math.floor(((z + HALF_WORLD) / WORLD_SIZE) * FIELD_RES), 0, FIELD_RES - 1);
  for (let dz = -r; dz <= r; dz++) {
    const iz = cz + dz;
    if (iz < 0 || iz >= FIELD_RES) continue;
    for (let dx = -r; dx <= r; dx++) {
      const ix = cx + dx;
      if (ix < 0 || ix >= FIELD_RES) continue;
      const d = Math.hypot(dx, dz);
      if (d > r + 0.5) continue;
      arr[iz * FIELD_RES + ix] += v * (1 - d / (r + 1));
    }
  }
}

/** Separable [1 2 1]/4 blur, `passes` times (edge-replicated). Returns `src` itself when it is all zeros. */
function blur(src: Float32Array, passes: number): Float32Array {
  let any = false;
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== 0) {
      any = true;
      break;
    }
  }
  if (!any) return src;
  const R = FIELD_RES;
  let a = src;
  for (let p = 0; p < passes; p++) {
    const tmp = new Float32Array(FIELD_CELLS);
    for (let z = 0; z < R; z++) {
      const row = z * R;
      for (let x = 0; x < R; x++) {
        const c = a[row + x];
        const l = x > 0 ? a[row + x - 1] : c;
        const r = x < R - 1 ? a[row + x + 1] : c;
        tmp[row + x] = (l + 2 * c + r) * 0.25;
      }
    }
    const out = new Float32Array(FIELD_CELLS);
    for (let z = 0; z < R; z++) {
      const row = z * R;
      const up = (z > 0 ? z - 1 : z) * R;
      const dn = (z < R - 1 ? z + 1 : z) * R;
      for (let x = 0; x < R; x++) out[row + x] = (tmp[up + x] + 2 * tmp[row + x] + tmp[dn + x]) * 0.25;
    }
    a = out;
  }
  return a;
}

export interface FieldsInput {
  roads: RoadCache;
  net: UtilityNetwork | null;
}

export function computeFields(state: GameState, scan: CityScan, input: FieldsInput): void {
  const f = state.environment.fields;
  const svc = state.services;
  const mods = scan.mods;
  const w = state.weather;
  const cong = state.traffic?.roadCongestion ?? {};
  const unemp = scan.laborForce > 0 ? scan.unemployed / scan.laborForce : 0;
  const happy = num(state.citizens?.averageHappiness) > 0 ? num(state.citizens.averageHappiness) : num(state.stats.averageHappiness, 70);

  // Raw accumulators
  const pop = new Float32Array(FIELD_CELLS);
  const jobs = new Float32Array(FIELD_CELLS);
  const air = new Float32Array(FIELD_CELLS);
  const noise = new Float32Array(FIELD_CELLS);
  const lvSum = new Float32Array(FIELD_CELLS);
  const lvW = new Float32Array(FIELD_CELLS);
  const pServed = new Float32Array(FIELD_CELLS);
  const pAll = new Float32Array(FIELD_CELLS);
  const wServed = new Float32Array(FIELD_CELLS);
  const traffic = new Float32Array(FIELD_CELLS);

  const driftX = w.windX * (w.windSpeed / 30) * 150;
  const driftZ = w.windZ * (w.windSpeed / 30) * 150;
  for (const i of scan.active) {
    const b = i.b;
    if (i.pop > 0) splat(pop, i.x, i.z, i.pop, 1);
    if (i.slots > 0) splat(jobs, i.x, i.z, i.filled > 0 ? i.filled : i.slots * 0.5, 1);
    const pol = num(i.t.pollution);
    if (pol > 0) {
      let m = 1;
      if (i.cat === 'industrial') m = mods.industrialPollutionMul;
      else if (num(i.t.powerOutput) > 0) m = mods.powerPollutionMul;
      splat(air, i.x + driftX, i.z + driftZ, pol * m * 0.06, 3);
    }
    const nz = num(i.t.noise);
    if (nz > 0) splat(noise, i.x, i.z, nz * 0.05, 2);
    if (i.cat !== 'decorative') {
      const idx = fieldIndexOf(i.x, i.z);
      lvSum[idx] += num(b.landValue, 40);
      lvW[idx] += 1;
      pAll[idx] += 1;
      if (b.powered) pServed[idx] += 1;
      if (b.watered) wServed[idx] += 1;
    }
  }
  for (const p of input.roads.pts) {
    const c = cong[p.id];
    const v = c !== undefined ? clamp01(c) : p.w;
    const idx = fieldIndexOf(p.x, p.z);
    if (v > traffic[idx]) traffic[idx] = v;
    noise[idx] += 0.05 + v * 0.25;
  }
  // spread traffic to neighbours
  const trafficS = new Float32Array(FIELD_CELLS);
  for (let z = 0; z < FIELD_RES; z++) {
    for (let x = 0; x < FIELD_RES; x++) {
      const v = traffic[z * FIELD_RES + x];
      if (v <= 0) continue;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const zz = z + dz;
          if (xx < 0 || zz < 0 || xx >= FIELD_RES || zz >= FIELD_RES) continue;
          const val = dx === 0 && dz === 0 ? v : v * 0.45;
          const k = zz * FIELD_RES + xx;
          if (val > trafficS[k]) trafficS[k] = val;
        }
      }
    }
  }
  const lvBlur = blur(lvSum, 2);
  const lvWBlur = blur(lvW, 2);
  const poweredBlur = blur(pServed, 1);
  const wateredBlur = blur(wServed, 1);
  const allBlur = blur(pAll, 1);

  const policeSupport = scan.facilities.police.filter((x) => !/prison|jail|court|forensic/.test(x.text));
  const healthQ = 0.6 + 0.4 * (svc.health.quality / 100);
  const eduQ = 0.6 + 0.4 * (svc.education.quality / 100);
  const fireQ = 0.6 + 0.4 * (svc.fire.quality / 100);
  const policeQ = 0.6 + 0.4 * (svc.police.quality / 100);
  const stops = state.transport?.stops ?? [];
  const activeStopIds = new Set<string>();
  for (const r of state.transport?.routes ?? []) if (r.active) for (const id of r.stopIds) activeStopIds.add(id);
  const haveRoutes = activeStopIds.size > 0;
  const nodes = input.net;

  for (let iz = 0; iz < FIELD_RES; iz++) {
    const z = -HALF_WORLD + (iz + 0.5) * CELL;
    for (let ix = 0; ix < FIELD_RES; ix++) {
      const k = iz * FIELD_RES + ix;
      const x = cellCenterX(ix);
      const popN = saturate(pop[k], 1500);
      f.population[k] = popN;
      f.employment[k] = saturate(jobs[k], 1200);
      f.traffic[k] = clamp01(trafficS[k] * (1 - 0 * mods.trafficMul));
      const pollution = clamp01(saturate(air[k], 6) * 0.85 + trafficS[k] * 0.25);
      f.air[k] = pollution;
      f.noise[k] = clamp01(saturate(noise[k], 2.5) * mods.noiseMul);
      const pc = coverageAt(policeSupport, x, z) * policeQ * Math.min(1, svc.police.officers > 0 ? 1 : 0);
      const crime = clamp01(popN * (0.25 + unemp * 1.5 + Math.max(0, (70 - happy) / 100)) * (1 - 0.75 * pc) * mods.crimeMul * 1.4);
      f.crime[k] = crime;
      const lvw = lvWBlur[k];
      f.landValue[k] = lvw > 0.02 ? clamp01(lvBlur[k] / lvw / 100) : 0.1;
      f.health[k] = clamp01(coverageAt(scan.facilities.health, x, z) * healthQ);
      f.education[k] = clamp01(coverageAt(scan.facilities.education, x, z) * eduQ);
      const fc = coverageAt(scan.facilities.fire, x, z) * fireQ;
      f.fire[k] = clamp01(fc);
      f.safety[k] = clamp01(0.5 * pc + 0.35 * fc + 0.15 * (1 - crime));
      // Utilities: building-based where buildings exist, otherwise network reach.
      let pReach = 0;
      let wReach = 0;
      if (nodes) {
        let dP = Infinity;
        for (const n of nodes.powerNodes) dP = Math.min(dP, Math.sqrt((n.x - x) * (n.x - x) + (n.z - z) * (n.z - z)));
        let dW = Infinity;
        for (const n of nodes.waterNodes) dW = Math.min(dW, Math.sqrt((n.x - x) * (n.x - x) + (n.z - z) * (n.z - z)));
        if (dP <= 1500) pReach = (1 - 0.3 * (dP / 1500)) * Math.min(1, nodes.powerSupplyRatio);
        if (dW <= 2500) wReach = (1 - 0.3 * (dW / 2500)) * Math.min(1, nodes.waterSupplyRatio);
      }
      const bAll = allBlur[k];
      f.power[k] = clamp01(bAll > 0.05 ? poweredBlur[k] / bAll : pReach);
      f.water[k] = clamp01(bAll > 0.05 ? wateredBlur[k] / bAll : wReach);
      // Transit coverage
      let tc = 0;
      for (const s of stops) {
        const dx = s.x - x;
        const dz = s.z - z;
        const rad = s.mode === 'metro' || s.mode === 'train' ? 900 : 450;
        const d2 = dx * dx + dz * dz;
        if (d2 > rad * rad) continue;
        let c = 1 - Math.sqrt(d2) / rad;
        if (haveRoutes && !activeStopIds.has(s.id)) c *= 0.3;
        if (c > tc) tc = c;
      }
      f.transit[k] = clamp01(tc);
    }
  }
  state.environment.fieldsRevision++;
}
