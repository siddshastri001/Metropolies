/**
 * Road catalogue, validation, costing and spatial queries.
 * Units: costPerMeter / maintenancePerMeter are in RUPEES per metre;
 * estimateRoadCost / roadMaintenance / validate().cost return ₹ MILLIONS.
 */
import {
  dist2D,
  distanceToSegment,
  rotateY,
  sampleRoadAtParam,
  sampleRoadPath,
  sampleSpline,
  type PathPoint,
  type RoadSample,
} from '../core/geometry';
import {
  HALF_WORLD,
  type Building,
  type GameState,
  type NewRoadSpec,
  type Road,
  type RoadCategory,
  type RoadElevation,
  type RoadPoint,
  type RoadSurface,
  type RoadTypeDef,
  type TerrainState,
} from '../core/types';
import type { Corridor } from '../core/infra';
import { minCurveRadius } from './curves';
import { analyzeStructure, structureExtraCost, structureMaintenance } from './structures';
import { terrainAt } from './terrain';

type Extra = Partial<RoadTypeDef>;

function road(
  id: string,
  name: string,
  category: RoadCategory,
  laneCount: number,
  speedLimit: number,
  costPerMeter: number,
  extra: Extra = {},
): RoadTypeDef {
  return {
    id,
    name,
    category,
    laneCount,
    laneWidth: 3.25,
    medianWidth: 0,
    sidewalkWidth: 2.5,
    hasBikeLane: false,
    hasParking: false,
    oneWay: false,
    speedLimit,
    costPerMeter,
    maintenancePerMeter: Math.round(costPerMeter * 0.004),
    canElevate: true,
    surface: 'asphalt',
    ...extra,
  };
}

const RAIL: Extra = { laneWidth: 4.5, sidewalkWidth: 0, surface: 'gravel' };
const HW: Extra = { sidewalkWidth: 0, laneWidth: 3.6, tags: ['barrier'], medianWidth: 3 };

export const ROAD_TYPES: RoadTypeDef[] = [
  road('street_2', 'Residential Street', 'residential', 2, 40, 4000, { hasParking: true, sidewalkWidth: 2, description: 'Two-lane neighbourhood street with parking.', tags: ['trees'] }),
  road('street_narrow', 'Narrow Lane', 'residential', 2, 30, 3000, { laneWidth: 2.6, sidewalkWidth: 1.2, description: 'Compact gali for dense colonies.' }),
  road('street_3', 'Three-lane Street', 'medium', 3, 50, 5500, { description: 'Two lanes plus a turning lane.' }),
  road('road_4', 'Four-lane Road', 'medium', 4, 50, 7000, { description: 'Urban collector road.' }),
  road('avenue_4d', 'Four-lane Divided Avenue', 'medium', 4, 60, 8500, { medianWidth: 3, tags: ['trees'], description: 'Tree-lined avenue with a central median.' }),
  road('road_6', 'Six-lane Arterial', 'large', 6, 60, 11000, { medianWidth: 2, tags: ['trees'] }),
  road('road_8', 'Eight-lane Arterial', 'large', 8, 60, 14000, { medianWidth: 4, tags: ['trees'] }),
  road('boulevard_10', 'Ten-lane Boulevard', 'large', 10, 60, 17000, { medianWidth: 5, sidewalkWidth: 4, tags: ['trees'] }),
  road('boulevard_12', 'Twelve-lane Boulevard', 'large', 12, 60, 20000, { medianWidth: 6, sidewalkWidth: 4, tags: ['trees'] }),
  road('mega_16', 'Sixteen-lane Mega Boulevard', 'large', 16, 70, 24000, { medianWidth: 8, sidewalkWidth: 5, hasBikeLane: true, tags: ['trees', 'bus_lane'] }),
  road('mega_20', 'Twenty-lane Grand Boulevard', 'large', 20, 70, 28000, { medianWidth: 10, sidewalkWidth: 6, hasBikeLane: true, tags: ['trees', 'bus_lane'] }),
  road('highway_2', 'Two-lane Highway', 'highway', 2, 80, 6500, { ...HW, medianWidth: 0 }),
  road('highway_4', 'Four-lane Highway', 'highway', 4, 100, 12000, HW),
  road('highway_6', 'Six-lane Highway', 'highway', 6, 100, 16000, HW),
  road('highway_8', 'Eight-lane Highway', 'highway', 8, 100, 20000, HW),
  road('highway_10', 'Ten-lane Highway', 'highway', 10, 100, 24000, HW),
  road('expressway_4', 'Expressway', 'highway', 4, 120, 15000, { ...HW, medianWidth: 5 }),
  road('tollway', 'Toll Expressway', 'highway', 6, 120, 19000, { ...HW, medianWidth: 4, tags: ['barrier', 'toll'] }),
  road('oneway_2', 'One-way Street', 'medium', 2, 50, 4200, { oneWay: true, hasParking: true }),
  road('oneway_3', 'One-way Road', 'medium', 3, 50, 5800, { oneWay: true }),
  road('bus_only', 'Bus Corridor', 'special', 2, 50, 6000, { laneWidth: 3.5, tags: ['bus_lane'], surface: 'concrete' }),
  road('tram_boulevard', 'Tram Boulevard', 'special', 4, 50, 11000, { medianWidth: 4, tags: ['tram', 'trees'] }),
  road('bike_road', 'Cycle Track', 'special', 2, 20, 3000, { laneWidth: 2, sidewalkWidth: 1.5, hasBikeLane: false, tags: ['bike', 'trees'] }),
  road('pedestrian_street', 'Pedestrian Street', 'special', 2, 8, 3800, { laneWidth: 4, sidewalkWidth: 1.5, canElevate: false, surface: 'cobblestone', tags: ['pedestrian', 'trees'] }),
  road('service_road', 'Service Road', 'special', 2, 30, 3200, { laneWidth: 3, sidewalkWidth: 0, tags: ['service'] }),
  road('freight_road', 'Industrial Freight Road', 'special', 4, 60, 9500, { laneWidth: 3.75, sidewalkWidth: 1, surface: 'concrete', tags: ['freight'] }),
  road('rail_single', 'Railway (single track)', 'special', 1, 120, 9000, { ...RAIL, tags: ['rail'] }),
  road('rail_double', 'Railway (double track)', 'special', 2, 140, 14000, { ...RAIL, tags: ['rail'] }),
  road('rail_highspeed', 'High-speed Railway', 'special', 2, 160, 22000, { ...RAIL, medianWidth: 1, tags: ['rail', 'barrier'] }),
  road('freight_rail', 'Freight Line', 'special', 2, 80, 12000, { ...RAIL, tags: ['rail', 'freight'] }),
  road('metro_single', 'Metro Line (single)', 'special', 1, 80, 14000, { ...RAIL, tags: ['metro'] }),
  road('metro_double', 'Metro Line (double)', 'special', 2, 90, 24000, { ...RAIL, tags: ['metro'] }),
  road('tram_single', 'Tram Track (single)', 'special', 1, 50, 6000, { ...RAIL, laneWidth: 3.5, tags: ['tram'] }),
  road('tram_double', 'Tram Track (double)', 'special', 2, 50, 9000, { ...RAIL, laneWidth: 3.5, tags: ['tram'] }),
  road('walkway_narrow', 'Footpath', 'special', 1, 5, 3000, { laneWidth: 2.5, sidewalkWidth: 0, surface: 'brick', tags: ['pedestrian'] }),
  road('walkway_wide', 'Promenade Walkway', 'special', 2, 5, 3400, { laneWidth: 3, sidewalkWidth: 0, surface: 'brick', tags: ['pedestrian', 'trees'] }),
  road('bikepath_2', 'Bicycle Path', 'special', 2, 25, 3000, { laneWidth: 2, sidewalkWidth: 0, tags: ['bike'] }),
  road('utility_corridor', 'Utility Corridor', 'special', 1, 10, 3500, { laneWidth: 4, sidewalkWidth: 0, surface: 'gravel', tags: ['service'] }),
  road('utility_aqueduct', 'Water Channel', 'special', 1, 10, 6000, { laneWidth: 5, sidewalkWidth: 0, surface: 'concrete', tags: ['water'] }),
  road('ramp_1', 'Slip Ramp', 'highway', 1, 40, 6000, { laneWidth: 3.8, sidewalkWidth: 0, oneWay: true, tags: ['barrier', 'ramp'] }),
  road('ramp_2', 'Two-lane Ramp', 'highway', 2, 50, 9000, { laneWidth: 3.6, sidewalkWidth: 0, oneWay: true, tags: ['barrier', 'ramp'] }),
  road('gravel_track', 'Gravel Track', 'special', 2, 30, 3000, { laneWidth: 2.8, sidewalkWidth: 0, surface: 'gravel', maintenancePerMeter: 9 }),
];

const ROAD_BY_ID = new Map(ROAD_TYPES.map((t) => [t.id, t]));

export const ROAD_MATERIAL_LABELS: Record<RoadSurface, string> = {
  asphalt: 'Asphalt',
  concrete: 'Concrete',
  cobblestone: 'Cobblestone',
  brick: 'Brick pavers',
  gravel: 'Gravel',
};

const TYPE_CORRIDOR: Record<string, Corridor> = {
  rail_single: 'rail', rail_double: 'rail', rail_highspeed: 'rail', freight_rail: 'freight',
  metro_single: 'metro', metro_double: 'metro', tram_single: 'tram', tram_double: 'tram',
  walkway_narrow: 'pedestrian', walkway_wide: 'pedestrian', bikepath_2: 'bicycle',
  utility_corridor: 'utility', utility_aqueduct: 'water',
};

/** What runs on a road: the explicit `corridor`, else implied by the type. */
export function roadCorridor(spec: { typeId: string; corridor?: Corridor }): Corridor {
  return spec.corridor ?? TYPE_CORRIDOR[spec.typeId] ?? 'road';
}

export function getRoadType(id: string): RoadTypeDef {
  return ROAD_BY_ID.get(id) ?? ROAD_TYPES[0];
}

type SpecLike = Pick<Road, 'typeId'> &
  Partial<Pick<Road, 'laneCount' | 'laneWidth' | 'medianWidth' | 'sidewalkWidth' | 'hasBikeLane' | 'hasParking' | 'oneWay' | 'speedLimit' | 'surface' | 'trees' | 'barrier' | 'toll'>>;

const num = (v: number | undefined, fallback: number, lo: number, hi: number): number =>
  v === undefined || !Number.isFinite(v) ? fallback : Math.min(hi, Math.max(lo, v));

export function resolveRoadSpec(spec: SpecLike): RoadTypeDef {
  const t = getRoadType(spec.typeId);
  const tags = new Set(t.tags ?? []);
  for (const [flag, tag] of [[spec.trees, 'trees'], [spec.barrier, 'barrier'], [spec.toll, 'toll']] as const) {
    if (flag === true) tags.add(tag);
    else if (flag === false) tags.delete(tag);
  }
  return {
    ...t,
    laneCount: Math.round(num(spec.laneCount, t.laneCount, 1, 20)),
    laneWidth: num(spec.laneWidth, t.laneWidth, 2, 5),
    medianWidth: num(spec.medianWidth, t.medianWidth, 0, 20),
    sidewalkWidth: num(spec.sidewalkWidth, t.sidewalkWidth, 0, 10),
    hasBikeLane: spec.hasBikeLane ?? t.hasBikeLane,
    hasParking: spec.hasParking ?? t.hasParking,
    oneWay: spec.oneWay ?? t.oneWay,
    speedLimit: num(spec.speedLimit, t.speedLimit, 5, 160),
    surface: spec.surface ?? t.surface,
    tags: [...tags],
  };
}

export const BIKE_LANE_WIDTH = 1.8;
export const PARKING_WIDTH = 2.2;

/** Full corridor width in metres: lanes + median + sidewalks + bike lanes + parking. */
export function roadWidth(spec: SpecLike): number {
  const r = resolveRoadSpec(spec);
  return r.laneCount * r.laneWidth + r.medianWidth + 2 * r.sidewalkWidth + (r.hasBikeLane ? 2 * BIKE_LANE_WIDTH : 0) + (r.hasParking ? 2 * PARKING_WIDTH : 0);
}

export const roadHalfWidth = (spec: SpecLike): number => roadWidth(spec) / 2;

export function defaultHeightOffset(elevation: RoadElevation): number {
  return elevation === 'ground' ? 0 : 9;
}

export function defaultElevation(elevation: RoadElevation): RoadElevation {
  return elevation === 'bridge' || elevation === 'tunnel' ? elevation : 'ground';
}

/* ------------------------------------------------------------------ */
/* Sampling cache                                                      */
/* ------------------------------------------------------------------ */

interface CachedPath {
  key: string;
  pts: PathPoint[];
  length: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const pathCache = new WeakMap<object, CachedPath>();

/** Cached XZ centreline of a road (spacing 4 m) with its bounding box. */
export function roadPathXZ(r: { points: RoadPoint[]; closed?: boolean }): CachedPath {
  let key = r.closed ? 'c' : 'o';
  for (const p of r.points) key += `|${p.x},${p.z}`;
  const hit = pathCache.get(r);
  if (hit && hit.key === key) return hit;
  const pts = sampleSpline(r.points, !!r.closed, 4);
  const entry: CachedPath = { key, pts, length: pts.length ? pts[pts.length - 1].s : 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const p of pts) {
    entry.minX = Math.min(entry.minX, p.x);
    entry.maxX = Math.max(entry.maxX, p.x);
    entry.minZ = Math.min(entry.minZ, p.z);
    entry.maxZ = Math.max(entry.maxZ, p.z);
  }
  pathCache.set(r, entry);
  return entry;
}

export function roadGeometry(r: Road, terrain: TerrainState, spacing = 3): RoadSample[] {
  return sampleRoadPath(r, terrainAt(terrain), spacing);
}

/* ------------------------------------------------------------------ */
/* Cost                                                                */
/* ------------------------------------------------------------------ */

function costFor(spec: NewRoadSpec, path: { x: number; z: number; s: number }[], terrain?: TerrainState): number {
  if (path.length < 2) return 0;
  const length = path[path.length - 1].s;
  const t = getRoadType(spec.typeId);
  const resolved = resolveRoadSpec(spec);
  let perMeter = t.costPerMeter * (0.4 + (0.6 * resolved.laneCount) / t.laneCount);
  const elevation = spec.elevation ?? 'ground';
  const offset = spec.heightOffset ?? defaultHeightOffset(elevation);
  if (elevation === 'bridge') perMeter *= 2.6 + Math.max(0, offset - 9) * 0.05;
  else if (elevation === 'tunnel') perMeter *= 4.2 + Math.max(0, offset - 9) * 0.08;
  let total = perMeter * length;
  if (terrain && elevation === 'ground') {
    // Earthworks surcharge for uneven ground.
    const h = terrainAt(terrain);
    let climb = 0;
    for (let i = 1; i < path.length; i++) climb += Math.abs(h(path[i].x, path[i].z) - h(path[i - 1].x, path[i - 1].z));
    total += climb * t.costPerMeter * 2;
  }
  return total / 1e6 + structureExtraCost(spec, length, terrain);
}

export function estimateRoadCost(spec: NewRoadSpec, terrain?: TerrainState): number {
  return costFor(spec, sampleSpline(spec.points, !!spec.closed, 5), terrain);
}

/** Alias used by the coordination board. */
export const roadCost = estimateRoadCost;

export function roadMaintenance(r: Road): number {
  const t = getRoadType(r.typeId);
  const resolved = resolveRoadSpec(r);
  const factor = r.elevation === 'bridge' ? 2 : r.elevation === 'tunnel' ? 2.5 : 1;
  const length = roadPathXZ(r).length;
  return (t.maintenancePerMeter * length * (0.4 + (0.6 * resolved.laneCount) / t.laneCount) * factor) / 1e6 + structureMaintenance(r, length);
}

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                    */
/* ------------------------------------------------------------------ */

/** Exact distance from segment AB to a rotated rectangle (0 when they intersect). */
export function segmentRectDistance(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, width: number, depth: number, rotation: number,
): number {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const x0 = (ax - cx) * c - (az - cz) * s;
  const z0 = (ax - cx) * s + (az - cz) * c;
  const x1 = (bx - cx) * c - (bz - cz) * s;
  const z1 = (bx - cx) * s + (bz - cz) * c;
  const hw = width / 2;
  const hd = depth / 2;
  // Liang–Barsky: does the segment enter the box?
  let lo = 0;
  let hi = 1;
  let inside = true;
  for (const [p, q] of [[x0 - x1, x0 + hw], [x1 - x0, hw - x0], [z0 - z1, z0 + hd], [z1 - z0, hd - z0]]) {
    if (p === 0) {
      if (q < 0) inside = false;
    } else {
      const r = q / p;
      if (p < 0) lo = Math.max(lo, r);
      else hi = Math.min(hi, r);
    }
  }
  if (inside && lo <= hi) return 0;
  const pointBox = (x: number, z: number): number => Math.hypot(Math.max(0, Math.abs(x) - hw), Math.max(0, Math.abs(z) - hd));
  let best = Math.min(pointBox(x0, z0), pointBox(x1, z1));
  for (const [px, pz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
    best = Math.min(best, distanceToSegment(px, pz, x0, z0, x1, z1).dist);
  }
  return best;
}

function segmentsCross(a: PathPoint, b: PathPoint, c: PathPoint, d: PathPoint): boolean {
  const o = (p: PathPoint, q: PathPoint, r: PathPoint): number => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function selfIntersects(path: PathPoint[], closed: boolean): boolean {
  const n = path.length;
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + 2; j < n - 1; j++) {
      if (closed && i === 0 && j >= n - 3) continue;
      if (segmentsCross(path[i], path[i + 1], path[j], path[j + 1])) return true;
    }
  }
  return false;
}

function buildingHit(buildings: Building[], path: PathPoint[], half: number): Building | null {
  for (const b of buildings) {
    const reach = Math.hypot(b.width, b.depth) / 2 + half;
    for (let i = 0; i < path.length - 1; i++) {
      const p = path[i];
      const q = path[i + 1];
      if (distanceToSegment(b.x, b.z, p.x, p.z, q.x, q.z).dist > reach) continue;
      if (segmentRectDistance(p.x, p.z, q.x, q.z, b.x, b.z, b.width, b.depth, b.rotation) < half - 0.1) return b;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export const MIN_ROAD_LENGTH = 8;
export const MAX_ROAD_POINTS = 24;

export function validateRoadSpec(
  spec: NewRoadSpec,
  state: GameState,
  options: { ignoreRoadId?: string; /** Roads of one generated interchange may cross each other on different levels. */ interchangeId?: string } = {},
): { valid: boolean; error?: string; length: number; cost: number; warnings?: string[] } {
  let length = 0;
  let cost = 0;
  const fail = (error: string) => ({ valid: false, error, length, cost });
  const type = ROAD_BY_ID.get(spec.typeId);
  if (!type) return fail('Unknown road type.');
  const pts = spec.points ?? [];
  if (pts.length < 2) return fail('A road needs at least two points.');
  if (pts.length > MAX_ROAD_POINTS) return fail(`Too many control points (maximum ${MAX_ROAD_POINTS}).`);
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.z))) return fail('Road has invalid coordinates.');
  if (pts.some((p) => Math.abs(p.x) > HALF_WORLD || Math.abs(p.z) > HALF_WORLD)) return fail('Road leaves the city boundary.');
  for (let i = 1; i < pts.length; i++) {
    if (dist2D(pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z) < 1) return fail('Two road points are on top of each other.');
  }
  const path = sampleSpline(pts, !!spec.closed, 5);
  length = path.length ? path[path.length - 1].s : 0;
  cost = costFor(spec, path, state.terrain);
  if (length < MIN_ROAD_LENGTH) return fail(`Road is too short (minimum ${MIN_ROAD_LENGTH} m).`);
  if (path.some((p) => Math.abs(p.x) > HALF_WORLD || Math.abs(p.z) > HALF_WORLD)) return fail('The curve leaves the city boundary.');
  for (let i = 1; i < pts.length - 1; i++) {
    const ax = pts[i].x - pts[i - 1].x;
    const az = pts[i].z - pts[i - 1].z;
    const bx = pts[i + 1].x - pts[i].x;
    const bz = pts[i + 1].z - pts[i].z;
    if ((ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz)) < -0.9) return fail('Turn is too sharp — the road doubles back on itself.');
  }
  // Ramps with varying elevation may pass over themselves; analyzeStructure checks their 3D clearance.
  if (!spec.elevations && selfIntersects(path, !!spec.closed)) return fail('Road crosses over itself. Build it as separate segments.');
  if (spec.elevations && (spec.elevations.length !== pts.length || spec.elevations.some((v) => !Number.isFinite(v) || Math.abs(v) > 60))) {
    return fail('Elevation list must have one value (-60..60 m) per control point.');
  }

  const elevation = spec.elevation ?? 'ground';
  if (elevation !== 'ground' && !type.canElevate) return fail(`${type.name} can't be built as a ${elevation}.`);
  const offset = spec.heightOffset ?? defaultHeightOffset(elevation);
  if (elevation !== 'ground' && !(offset >= 0 && offset <= 60)) return fail('Bridge height / tunnel depth must be between 0 and 60 m.');

  const h = terrainAt(state.terrain);
  if (elevation === 'ground') {
    if (path.some((p) => h(p.x, p.z) < state.terrain.waterLevel - 0.3)) return fail("Ground roads can't cross water — use a bridge.");
  }
  if (elevation === 'ground' && !spec.elevations) {
    const hit = buildingHit(state.buildings, path, roadHalfWidth(spec));
    if (hit) return fail(`Road would run through ${hit.name}.`);
  }

  const first = path[0];
  const last = path[path.length - 1];
  const mid = path[Math.floor(path.length / 2)];
  for (const r of state.roads) {
    if (r.id === options.ignoreRoadId || r.elevation !== elevation) continue;
    const other = roadPathXZ(r);
    if (other.pts.length < 2 || Math.abs(other.length - length) > 6) continue;
    const a = other.pts[0];
    const b = other.pts[other.pts.length - 1];
    const near = (p: PathPoint, q: PathPoint): boolean => dist2D(p.x, p.z, q.x, q.z) < 2;
    if (!((near(first, a) && near(last, b)) || (near(first, b) && near(last, a)))) continue;
    if (other.pts.some((p) => dist2D(p.x, p.z, mid.x, mid.z) < 4)) return fail('There is already a road here.');
  }

  const analysis = analyzeStructure(state, spec, options);
  if (analysis.errors.length) return fail(analysis.errors[0]);
  const warnings = analysis.warnings;
  if (spec.minRadius && minCurveRadius(pts, spec.closed) < spec.minRadius) warnings.push(`Curve is tighter than the ${spec.minRadius} m minimum.`);

  if (state.mode !== 'sandbox' && state.mode !== 'creative') {
    const previous = state.roads.find((r) => r.id === options.ignoreRoadId);
    const extra = previous ? cost - costFor(previous, roadPathXZ(previous).pts, state.terrain) : cost;
    if (extra > state.municipal.finance.funds) return fail(`Not enough funds — this road costs ₹${cost.toFixed(2)}M.`);
  }
  return { valid: true, length, cost, warnings };
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

export function nearestRoadPoint(
  state: GameState,
  x: number,
  z: number,
  maxDist = 60,
): { roadId: string; x: number; z: number; t: number; dist: number; sample: RoadSample } | null {
  let best: { road: Road; x: number; z: number; t: number; dist: number } | null = null;
  let limit = maxDist;
  for (const r of state.roads) {
    const c = roadPathXZ(r);
    if (x < c.minX - limit || x > c.maxX + limit || z < c.minZ - limit || z > c.maxZ + limit) continue;
    for (let i = 0; i < c.pts.length - 1; i++) {
      const a = c.pts[i];
      const b = c.pts[i + 1];
      const d = distanceToSegment(x, z, a.x, a.z, b.x, b.z);
      if (d.dist <= limit) {
        limit = d.dist;
        best = { road: r, x: d.x, z: d.z, t: a.t + (b.t - a.t) * d.t, dist: d.dist };
      }
    }
  }
  if (!best) return null;
  const sample = sampleRoadAtParam(roadGeometry(best.road, state.terrain, 4), best.t)!;
  return { roadId: best.road.id, x: best.x, z: best.z, t: best.t, dist: best.dist, sample };
}

export function findRoadAt(state: GameState, x: number, z: number, tolerance = 2): Road | null {
  let found: Road | null = null;
  let bestScore = Infinity;
  for (const r of state.roads) {
    const c = roadPathXZ(r);
    const reach = roadHalfWidth(r) + tolerance;
    if (x < c.minX - reach || x > c.maxX + reach || z < c.minZ - reach || z > c.maxZ + reach) continue;
    for (let i = 0; i < c.pts.length - 1; i++) {
      const d = distanceToSegment(x, z, c.pts[i].x, c.pts[i].z, c.pts[i + 1].x, c.pts[i + 1].z).dist;
      if (d <= reach && d < bestScore) {
        bestScore = d;
        found = r;
      }
    }
  }
  return found;
}

/** Rotation (radians, rotateY convention) that points local +Z from (x,z) towards a road sample. */
export function facingRotation(x: number, z: number, sample: RoadSample): number {
  const a = Math.atan2(-sample.tz, sample.tx);
  const front = rotateY(0, 1, a);
  return front.x * (sample.x - x) + front.z * (sample.z - z) >= 0 ? a : a + Math.PI;
}
