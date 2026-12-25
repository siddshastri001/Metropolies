/**
 * Thin, defensive bridge to the world module (src/world/*) and terrain sampling.
 * Everything the urban sim needs from world goes through this file so contract
 * differences stay in one place.
 */
import { sampleRoadPath, type RoadSample } from '../../core/geometry';
import {
  HALF_WORLD,
  TERRAIN_RES,
  WORLD_SIZE,
  type Building,
  type BuildingTemplate,
  type GameState,
  type Road,
  type RoadTypeDef,
  type TerrainState,
} from '../../core/types';
import { getRoadType, resolveRoadSpec, roadGeometry, nearestRoadPoint } from '../../world/roads';
import { getBuildingTemplate } from '../../world/catalog';

/** Bilinear terrain height (metres) from state.terrain.heights; 0 when terrain is missing. */
export function terrainHeight(terrain: TerrainState | undefined | null, x: number, z: number): number {
  if (!terrain || !terrain.heights || terrain.heights.length < TERRAIN_RES * TERRAIN_RES) return 0;
  const res = TERRAIN_RES;
  const fx = ((x + HALF_WORLD) / WORLD_SIZE) * (res - 1);
  const fz = ((z + HALF_WORLD) / WORLD_SIZE) * (res - 1);
  const cx = fx < 0 ? 0 : fx > res - 1 ? res - 1 : fx;
  const cz = fz < 0 ? 0 : fz > res - 1 ? res - 1 : fz;
  const ix = Math.min(res - 2, Math.floor(cx));
  const iz = Math.min(res - 2, Math.floor(cz));
  const tx = cx - ix;
  const tz = cz - iz;
  const h = terrain.heights;
  const i = iz * res + ix;
  const a = h[i] + (h[i + 1] - h[i]) * tx;
  const b = h[i + res] + (h[i + res + 1] - h[i + res]) * tx;
  return a + (b - a) * tz;
}

/** Terrain sampler bound to a TerrainState (cheap, no allocations per call). */
export function terrainSampler(terrain: TerrainState | undefined | null): (x: number, z: number) => number {
  const ok = !!terrain && !!terrain.heights && terrain.heights.length >= TERRAIN_RES * TERRAIN_RES;
  if (!ok) return () => 0;
  const h = terrain!.heights;
  const res = TERRAIN_RES;
  const scale = (res - 1) / WORLD_SIZE;
  return (x: number, z: number): number => {
    let fx = (x + HALF_WORLD) * scale;
    let fz = (z + HALF_WORLD) * scale;
    fx = fx < 0 ? 0 : fx > res - 1 ? res - 1 : fx;
    fz = fz < 0 ? 0 : fz > res - 1 ? res - 1 : fz;
    const ix = fx >= res - 1 ? res - 2 : fx | 0;
    const iz = fz >= res - 1 ? res - 2 : fz | 0;
    const tx = fx - ix;
    const tz = fz - iz;
    const i = iz * res + ix;
    const a = h[i] + (h[i + 1] - h[i]) * tx;
    const b = h[i + res] + (h[i + res + 1] - h[i + res]) * tx;
    return a + (b - a) * tz;
  };
}

const FALLBACK_SPEC: RoadTypeDef = {
  id: 'street_2',
  name: 'Residential Street',
  category: 'residential',
  laneCount: 2,
  laneWidth: 3.5,
  medianWidth: 0,
  sidewalkWidth: 2,
  hasBikeLane: false,
  hasParking: true,
  oneWay: false,
  speedLimit: 40,
  costPerMeter: 4000,
  maintenancePerMeter: 12,
  canElevate: true,
  surface: 'asphalt',
};

/**
 * Resolve the effective road type for a road (type defaults + per-road overrides).
 * Never throws; returns a sane fallback if world data is unavailable.
 */
export function roadSpecOf(road: Road): RoadTypeDef {
  let base: RoadTypeDef | undefined;
  try {
    const r = resolveRoadSpec(road);
    if (r && typeof r === 'object') base = r;
  } catch {
    base = undefined;
  }
  if (!base) {
    try {
      base = { ...getRoadType(road.typeId) };
    } catch {
      base = { ...FALLBACK_SPEC };
    }
  }
  let def: RoadTypeDef;
  try {
    def = getRoadType(road.typeId);
  } catch {
    def = FALLBACK_SPEC;
  }
  if (!def) def = FALLBACK_SPEC;
  const numOr = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
  const spec: RoadTypeDef = {
    ...base,
    id: base.id ?? def.id ?? road.typeId,
    name: base.name ?? def.name ?? 'Road',
    category: base.category ?? def.category ?? 'residential',
    laneCount: Math.max(1, Math.round(numOr(base.laneCount, numOr(road.laneCount, def.laneCount ?? 2)))),
    laneWidth: Math.max(1.5, numOr(base.laneWidth, numOr(road.laneWidth, def.laneWidth ?? 3.5))),
    medianWidth: Math.max(0, numOr(base.medianWidth, numOr(road.medianWidth, def.medianWidth ?? 0))),
    sidewalkWidth: Math.max(0, numOr(base.sidewalkWidth, numOr(road.sidewalkWidth, def.sidewalkWidth ?? 0))),
    speedLimit: Math.max(5, numOr(base.speedLimit, numOr(road.speedLimit, def.speedLimit ?? 40))),
    oneWay: base.oneWay ?? road.oneWay ?? def.oneWay ?? false,
    hasBikeLane: base.hasBikeLane ?? road.hasBikeLane ?? def.hasBikeLane ?? false,
    hasParking: base.hasParking ?? road.hasParking ?? def.hasParking ?? false,
    canElevate: base.canElevate ?? def.canElevate ?? true,
    surface: base.surface ?? def.surface ?? 'asphalt',
    costPerMeter: numOr(base.costPerMeter, def.costPerMeter ?? 4000),
    maintenancePerMeter: numOr(base.maintenancePerMeter, def.maintenancePerMeter ?? 10),
  };
  // Apply per-road overrides explicitly on top (in case world's resolver missed one).
  if (typeof road.laneCount === 'number' && Number.isFinite(road.laneCount)) spec.laneCount = Math.max(1, Math.round(road.laneCount));
  if (typeof road.laneWidth === 'number' && Number.isFinite(road.laneWidth)) spec.laneWidth = Math.max(1.5, road.laneWidth);
  if (typeof road.medianWidth === 'number' && Number.isFinite(road.medianWidth)) spec.medianWidth = Math.max(0, road.medianWidth);
  if (typeof road.speedLimit === 'number' && Number.isFinite(road.speedLimit)) spec.speedLimit = Math.max(5, road.speedLimit);
  if (typeof road.oneWay === 'boolean') spec.oneWay = road.oneWay;
  return spec;
}

/** Sample a road centreline in 3D (world roadGeometry, fallback: core sampleRoadPath). */
export function sampleRoad3D(road: Road, terrain: TerrainState | undefined | null, spacing = 3): RoadSample[] {
  try {
    const geo = roadGeometry(road, terrain as TerrainState, spacing);
    if (Array.isArray(geo) && geo.length >= 1) return geo;
  } catch {
    /* fall through to core sampler */
  }
  try {
    const pts = sampleRoadPath(road, terrainSampler(terrain), spacing);
    return Array.isArray(pts) ? pts : [];
  } catch {
    return [];
  }
}

/** Cheap content hash of a road's simulation-relevant geometry/infra fields (for the sample cache). */
export function roadGeomHash(road: Road, terrainRev: number): string {
  let h = 2166136261 ^ Math.imul(terrainRev + 1, 0x9e3779b1);
  const mix = (v: number): void => {
    h ^= Math.imul(v | 0, 0x27d4eb2d);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  };
  const mixStr = (s: string | undefined): void => {
    if (!s) { mix(0); return; }
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };
  const r = road as Road & { corridor?: string; elevations?: number[]; level?: number; interchangeId?: string; structure?: { kind?: string } };
  mixStr(r.id); mixStr(r.typeId); mixStr(r.corridor); mixStr(r.elevation); mixStr(r.interchangeId); mixStr(r.structure?.kind);
  mix(r.heightOffset * 100); mix(r.level ?? 0); mix(r.laneCount ?? -1); mix(r.laneWidth ? r.laneWidth * 100 : -1);
  mix(r.medianWidth ? r.medianWidth * 100 : -1); mix(r.speedLimit ?? -1); mix(r.oneWay === undefined ? -1 : r.oneWay ? 1 : 0);
  mix(r.closed ? 1 : 0);
  const pts = r.points ?? [];
  mix(pts.length);
  for (let i = 0; i < pts.length; i++) { mix(Math.round(pts[i].x * 100)); mix(Math.round(pts[i].z * 100)); }
  const ev = r.elevations;
  if (Array.isArray(ev)) { mix(ev.length + 7001); for (let i = 0; i < ev.length; i++) mix(Math.round((ev[i] ?? 0) * 100)); }
  return `${h >>> 0}:${pts.length}:${Array.isArray(ev) ? ev.length : 0}`;
}

/** Get a building's catalog template (or undefined when a template id is unknown). */
export function templateOf(b: Pick<Building, 'templateId'>): BuildingTemplate | undefined {
  try {
    return getBuildingTemplate(b.templateId);
  } catch {
    return undefined;
  }
}

/** Nearest point on any road (world helper). Returns null on failure / no roads. */
export function nearestRoad(
  state: GameState,
  x: number,
  z: number,
  maxDist: number,
): { roadId: string; x: number; z: number; t: number; dist: number } | null {
  if (!state.roads || state.roads.length === 0) return null;
  try {
    const res = nearestRoadPoint(state, x, z, maxDist);
    if (!res || typeof res.roadId !== 'string') return null;
    if (!Number.isFinite(res.x) || !Number.isFinite(res.z)) return null;
    return { roadId: res.roadId, x: res.x, z: res.z, t: Number.isFinite(res.t) ? res.t : 0, dist: Number.isFinite(res.dist) ? res.dist : 0 };
  } catch {
    return null;
  }
}
