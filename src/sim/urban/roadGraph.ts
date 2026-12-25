/**
 * Road graph for the urban simulation (Expansion 01 aware).
 *
 * - Samples every road at 3 m (world `roadGeometry` / core `sampleRoadPath`, which already
 *   applies `Road.elevations`) so bridges, tunnels, elevated decks, ramps and
 *   stacked interchange levels live in one 3D graph.
 * - Connections (junctions):
 *     * interior (mid-road) crossings only when both roads are in the same corridor family,
 *       on the same `level`, of the same elevation class (ground vs structure), within 2.5 m
 *       vertically; plain ground roads use a 9 m XZ radius, structures / interchange ramps 3 m.
 *     * endpoints (road ends / ramp ends) connect within 4 m XZ and 2.5 m vertically to any
 *       same-family road sample — so bridge/tunnel ramps and interchange ramps join where they
 *       actually meet, never where they merely cross in plan.
 *     * grade-separated roads on different levels therefore never create junctions.
 * - Corridors: `road` (cars, bikes, sidewalk pedestrians), `bicycle`, `pedestrian`,
 *   `rail` / `metro` / `tram` / `freight` (rail vehicles) and `utility` / `water` (no traffic).
 *   Mode filtering happens in the path search via per-edge bitmasks.
 * - Curvature speed limit: v <= sqrt(a_lat * R) per sample (a_lat = 2.5 m/s² road, 1.5 m/s² rail).
 * - `condition.status === 'closed'` and open movable bridges (`condition.open === true`) are
 *   impassable and handled live (no graph rebuild needed).
 * - Dijkstra / A* with per-mode path caches; travel-time edge cost prefers fast highways.
 */
import { clamp, type RoadSample } from '../../core/geometry';
import type { Corridor } from '../../core/infra';
import type { GameState, Road, RoadTypeDef } from '../../core/types';
import { roadCorridor } from '../../world/roads';
import { isRoadClosed, structureRiskFactor as municipalRiskFactor, structureSpeedFactor } from '../municipal/infrastructure';
import { roadGeomHash, roadSpecOf, sampleRoad3D } from './world';

export const SAMPLE_SPACING = 3;
export const JUNCTION_XZ = 9;
export const JUNCTION_ENDPOINT_XZ = 4;
export const JUNCTION_STRUCT_XZ = 3;
export const JUNCTION_Y = 2.5;
/** Lateral acceleration limits for the curvature speed cap (m/s²). */
export const A_LAT_ROAD = 2.5;
export const A_LAT_RAIL = 1.5;

const KMH_TO_MMIN = 1000 / 60; // km/h -> metres per simulated minute
const MS2_TO_MMIN2 = 3600; // m/s² -> m/min²

export type PathMode = 'car' | 'bike' | 'train' | 'metro' | 'tram' | 'freight' | 'walk';

export const MODE_CAR = 1;
export const MODE_BIKE = 2;
export const MODE_TRAIN = 4;
export const MODE_METRO = 8;
export const MODE_TRAM = 16;
export const MODE_FREIGHT = 32;
export const MODE_WALK = 64;
export const MODE_ALL = MODE_CAR | MODE_BIKE | MODE_TRAIN | MODE_METRO | MODE_TRAM | MODE_FREIGHT | MODE_WALK;

export function modeMaskOf(mode: PathMode): number {
  switch (mode) {
    case 'car': return MODE_CAR;
    case 'bike': return MODE_BIKE;
    case 'train': return MODE_TRAIN;
    case 'metro': return MODE_METRO;
    case 'tram': return MODE_TRAM;
    case 'freight': return MODE_FREIGHT;
    case 'walk': return MODE_WALK;
    default: return MODE_CAR;
  }
}

const CORRIDOR_MASK: Record<Corridor, number> = {
  road: MODE_CAR | MODE_BIKE | MODE_WALK,
  bicycle: MODE_BIKE | MODE_WALK,
  pedestrian: MODE_WALK,
  rail: MODE_TRAIN | MODE_FREIGHT,
  metro: MODE_METRO,
  tram: MODE_TRAM,
  freight: MODE_FREIGHT,
  utility: 0,
  water: 0,
};

const CORRIDOR_FAMILY: Record<Corridor, number> = {
  road: 1,
  bicycle: 1,
  pedestrian: 1,
  rail: 2,
  metro: 2,
  tram: 2,
  freight: 2,
  utility: 0,
  water: 0,
};

export type StructureKind = 'ground' | 'bridge' | 'tunnel';

export function corridorOf(road: Road | undefined | null): Corridor {
  const c = road ? roadCorridor(road) : 'road';
  if (c in CORRIDOR_MASK) return c;
  return 'road';
}

export function isRailCorridor(c: Corridor): boolean {
  return c === 'rail' || c === 'metro' || c === 'tram' || c === 'freight';
}

export function levelOf(road: Road | undefined | null): number {
  const l = (road as Road & { level?: number } | null | undefined)?.level;
  return typeof l === 'number' && Number.isFinite(l) ? Math.round(l) : 0;
}

export function structureKindOf(road: Road | undefined | null): StructureKind {
  if (!road) return 'ground';
  const el = road.elevation ?? 'ground';
  const lvl = levelOf(road);
  if (el === 'tunnel' || lvl < 0) return 'tunnel';
  if (el === 'bridge' || lvl > 0) return 'bridge';
  const st = (road as Road & { structure?: { kind?: string } }).structure;
  if (st && st.kind === 'tunnel') return 'tunnel';
  if (st && st.kind === 'bridge') return 'bridge';
  return 'ground';
}

/** Is this road currently impassable? (closed structure, or an open movable bridge) */
export function isRoadBlocked(road: Road | undefined | null): boolean {
  return !!road && isRoadClosed(road);
}

/**
 * Accident risk multiplier from the structure condition (read-only). Missing condition → 1.
 * `warnings` and a poor/critical status raise the risk; an optional numeric `riskFactor`
 * override (if a future municipal helper writes one) is honoured.
 */
export function structureRiskFactor(road: Road | undefined | null): number {
  const cond = road?.condition as (Road['condition'] & { riskFactor?: number }) | undefined;
  if (!cond) return 1;
  let f = 1;
  const warnings = Array.isArray(cond.warnings) ? cond.warnings.length : 0;
  f += Math.min(4, warnings) * 0.2;
  if (cond.status === 'fair') f += 0.15;
  else if (cond.status === 'poor') f += 0.6;
  else if (cond.status === 'critical') f += 1.2;
  else if (cond.status === 'closed') f += 1.5;
  if (typeof cond.riskFactor === 'number' && Number.isFinite(cond.riskFactor) && cond.riskFactor > 0) f *= cond.riskFactor;
  return clamp(f, 0.5, 8);
}

export interface RoadInfo {
  roadId: string;
  index: number;
  spec: RoadTypeDef;
  samples: RoadSample[];
  length: number;
  closed: boolean;
  /** Free-flow speed limit in m/min (road type / override, before curvature). */
  speedLimit: number;
  lanesTotal: number;
  /** Lanes available per direction (one-way: all lanes). */
  lanesPerDir: number;
  laneWidth: number;
  medianWidth: number;
  oneWay: boolean;
  /** Motor ribbon half-width (lanes + median), metres. */
  halfWidth: number;
  /** Jam-ish reference vehicle count used to normalize congestion. */
  capacity: number;
  edgeIds: number[];
  corridor: Corridor;
  /** 0 = none (utility/water), 1 = surface (road/bike/pedestrian), 2 = rail. */
  family: number;
  level: number;
  structureKind: StructureKind;
  isStructure: boolean;
  /** Present on interchange roads (ramps, loops, flyovers). */
  isRamp: boolean;
  interchangeId: string | null;
  /** True while closed / movable bridge open: no vehicle or pedestrian may use it. */
  blocked: boolean;
  /** Design throughput (vehicles/h or trains/h) used for structure bottlenecks. */
  designFlowPerHour: number;
  /** Lowest curvature-limited speed along the road (m/min). */
  minCurvatureSpeed: number;
  /** Accident risk multiplier derived from `condition`. */
  riskFactor: number;
  /** Speed multiplier for degraded structures (municipal helper). */
  speedFactor: number;
}

export interface GraphNode {
  id: number;
  x: number;
  y: number;
  z: number;
  roadIds: string[];
  edgeIds: number[];
  /** True when 2+ roads meet here. */
  isJunction: boolean;
  /** True only for signalised same-level at-grade junctions. */
  signalised: boolean;
  signalPhase: number;
  signalTimer: number;
  /** OR of the mode masks of all incident edges. */
  modeMask: number;
  level: number;
  structureKind: StructureKind;
}

export interface GraphEdge {
  id: number;
  roadId: string;
  roadIndex: number;
  from: number;
  to: number;
  /** +1 = along road forward direction, -1 = against it. */
  dir: 1 | -1;
  /** Samples in travel order (from -> to), y includes elevations / bridge / tunnel heights. */
  samples: RoadSample[];
  /** Cumulative distance along the edge for each sample (cum[0] = 0). */
  cum: number[];
  length: number;
  /** Road speed limit (m/min), before curvature. */
  speedLimit: number;
  /** Free-flow travel time in minutes (uses the curvature-limited speed profile). */
  travelTime: number;
  oneWay: boolean;
  lanesDir: number;
  laneWidth: number;
  medianWidth: number;
  medianWidthHalf: number;
  /** Signal group at `from` node (which phase gives green). */
  signalGroup: number;
  corridor: Corridor;
  modeMask: number;
  level: number;
  isRamp: boolean;
  interchangeId: string | null;
  structureKind: StructureKind;
  isStructure: boolean;
  /** Per-sample speed limit (m/min): min(road limit, curvature limit). */
  vLim: number[];
  /** Lowest value of vLim (m/min). */
  minCurvatureSpeed: number;
}

export interface RoadGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  roads: Map<string, RoadInfo>;
  roadList: RoadInfo[];
  /** Outgoing directed edge ids per node. */
  outEdges: number[][];
  pathCache: Map<string, number[] | null>;
  walkCache: Map<string, number[] | null>;
  version: number;
  /** Fastest road speed (m/min); A* heuristic. */
  maxSpeed: number;
  /** Incoming edge ids per node (merge priority). */
  inEdges: number[][];
  /** Diagnostics: build timing and sample-cache hits (for perf tests). */
  stats: { buildMs: number; sampledRoads: number; cachedRoads: number; activeSamples: number };
}

/** Per-road sample cache entry (used for incremental rebuilds). */
export interface SampleCacheEntry {
  key: string;
  spec: RoadTypeDef;
  samples: RoadSample[];
}
export type GraphSampleCache = Map<string, SampleCacheEntry>;

/* ------------------------------------------------------------------ */
/* Edge geometry helpers                                               */
/* ------------------------------------------------------------------ */

/** Lateral offset (metres) toward the right of travel for a lane on an edge. */
export function laneOffsetFor(edge: GraphEdge, laneIdx: number): number {
  if (isRailCorridor(edge.corridor) || edge.oneWay) {
    return (laneIdx - (edge.lanesDir - 1) / 2) * (isRailCorridor(edge.corridor) ? Math.max(3.2, edge.laneWidth) : edge.laneWidth);
  }
  return edge.medianWidthHalf + (laneIdx + 0.5) * edge.laneWidth;
}

export interface EdgePoint {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  heading: number;
}

/** Position/heading on an edge at distance s (m) from edge.from, offset into a lane. */
export function edgePointAt(edge: GraphEdge, s: number, laneIdx: number, out?: EdgePoint): EdgePoint {
  const res = out ?? { x: 0, y: 0, z: 0, tx: 0, tz: 1, heading: 0 };
  const n = edge.samples.length;
  if (n === 0) {
    res.x = 0; res.y = 0; res.z = 0; res.tx = 0; res.tz = 1; res.heading = 0;
    return res;
  }
  if (n === 1) {
    const p = edge.samples[0];
    res.x = p.x; res.y = p.y; res.z = p.z; res.tx = p.tx; res.tz = p.tz; res.heading = Math.atan2(p.tx, p.tz);
    return res;
  }
  const ds = clamp(s, 0, edge.length);
  const cum = edge.cum;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= ds) lo = mid;
    else hi = mid;
  }
  const a = edge.samples[lo];
  const b = edge.samples[hi];
  const seg = cum[hi] - cum[lo];
  const f = seg > 1e-9 ? clamp((ds - cum[lo]) / seg, 0, 1) : 0;
  const x = a.x + (b.x - a.x) * f;
  const y = a.y + (b.y - a.y) * f;
  const z = a.z + (b.z - a.z) * f;
  let tx = a.tx + (b.tx - a.tx) * f;
  let tz = a.tz + (b.tz - a.tz) * f;
  const l = Math.hypot(tx, tz) || 1;
  tx /= l;
  tz /= l;
  const off = laneOffsetFor(edge, laneIdx);
  // Right-hand normal of travel direction: (-tz, tx).
  res.x = x - tz * off;
  res.y = y;
  res.z = z + tx * off;
  res.tx = tx;
  res.tz = tz;
  res.heading = Math.atan2(tx, tz);
  return res;
}

/** Curvature speed cap v = sqrt(a_lat * R) in m/min. */
export function curvatureSpeedLimit(radiusM: number, aLatMS2: number = A_LAT_ROAD): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0) return Infinity;
  return Math.sqrt(Math.max(0, aLatMS2 * MS2_TO_MMIN2 * radiusM));
}

/** Effective speed limit (m/min) at distance s along an edge (road limit ∩ curvature limit). */
export function effectiveSpeedAt(edge: GraphEdge, s: number): number {
  const vl = edge.vLim;
  if (!vl || vl.length === 0) return edge.speedLimit;
  const n = vl.length;
  if (n === 1) return vl[0];
  if (s <= 0) return vl[0];
  if (s >= edge.length) return vl[n - 1];
  const cum = edge.cum;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const f = seg > 1e-9 ? clamp((s - cum[lo]) / seg, 0, 1) : 0;
  return vl[lo] + (vl[hi] - vl[lo]) * f;
}

/* ------------------------------------------------------------------ */
/* Graph build                                                         */
/* ------------------------------------------------------------------ */

/** Road corridors without footways (highways, decks built without sidewalks). */
function walkless(road: Road, info: RoadInfo): boolean {
  if (info.corridor !== 'road') return false;
  const st = road.structure as { kind?: string; sidewalks?: boolean } | undefined;
  return info.spec.sidewalkWidth <= 0 || (st?.kind === 'bridge' && st.sidewalks === false);
}

function cumulative(samples: RoadSample[]): { cum: number[]; length: number } {
  const cum: number[] = [0];
  let acc = 0;
  for (let i = 1; i < samples.length; i++) {
    acc += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].z - samples[i - 1].z);
    cum.push(acc);
  }
  return { cum, length: acc };
}

function makePlaceholderInfo(road: Road | undefined | null, index: number): RoadInfo {
  const spec: RoadTypeDef = {
    id: 'street_2', name: 'Residential Street', category: 'residential', laneCount: 2, laneWidth: 3.5, medianWidth: 0,
    sidewalkWidth: 2, hasBikeLane: false, hasParking: true, oneWay: false, speedLimit: 40, costPerMeter: 4000,
    maintenancePerMeter: 12, canElevate: true, surface: 'asphalt',
  };
  return {
    roadId: road?.id ?? `__road_${index}`, index, spec, samples: [], length: 0, closed: false,
    speedLimit: spec.speedLimit * KMH_TO_MMIN, lanesTotal: 2, lanesPerDir: 1, laneWidth: 3.5, medianWidth: 0,
    oneWay: false, halfWidth: 3.5, capacity: 3, edgeIds: [], corridor: corridorOf(road), family: 0, level: 0,
    structureKind: 'ground', isStructure: false, isRamp: false, interchangeId: null, blocked: false,
    designFlowPerHour: 0, minCurvatureSpeed: spec.speedLimit * KMH_TO_MMIN, riskFactor: 1, speedFactor: 1,
  };
}

function computeVLim(
  slice: RoadSample[],
  cum: number[],
  roadLimit: number,
  aLatMS2: number,
  isRail: boolean,
): number[] {
  const n = slice.length;
  const out = new Array<number>(n);
  const floor = isRail ? 200 : 300; // m/min (12 / 18 km/h) absolute minimum
  if (n < 3) {
    for (let i = 0; i < n; i++) out[i] = roadLimit;
    return out;
  }
  const win = 2;
  for (let i = 0; i < n; i++) {
    const k0 = Math.max(0, i - win);
    const k1 = Math.min(n - 1, i + win);
    let v = roadLimit;
    if (k1 - k0 >= 2) {
      const a = slice[k0];
      const b = slice[k1];
      const dot = clamp(a.tx * b.tx + a.tz * b.tz, -1, 1);
      const ang = Math.acos(dot);
      const arc = cum[k1] - cum[k0];
      if (ang > 1e-4 && arc > 0.2) {
        const R = arc / ang;
        const vc = curvatureSpeedLimit(R, aLatMS2);
        if (vc < v) v = vc;
      }
    }
    v = Math.max(v, floor);
    out[i] = Math.min(roadLimit, v);
  }
  return out;
}

/**
 * Build the full directed road graph from state.roads. Deterministic, never throws.
 * Pass a persistent `cache` (Map) to get incremental sampling: only new/changed roads are
 * re-sampled on rebuilds.
 */
export function buildRoadGraph(state: GameState, version: number, cache?: GraphSampleCache): RoadGraph {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const roads: Road[] = Array.isArray(state.roads) ? state.roads : [];
  const n = roads.length;
  const terrainRev = state.revisions?.terrain ?? 0;
  const rawSamples: RoadSample[][] = new Array(n);
  const closedFlags: Uint8Array = new Uint8Array(n);
  const offsets = new Int32Array(n + 1);
  const roadInfos: RoadInfo[] = new Array(n);
  const activeRoad = new Uint8Array(n); // family != 0 (blocked roads stay in the graph; checked live)
  let total = 0;
  let sampled = 0;
  let cachedCount = 0;

  if (cache && cache.size > n * 2 + 64) cache.clear();

  for (let r = 0; r < n; r++) {
    const road = roads[r];
    if (!road || !road.id) {
      rawSamples[r] = [];
      offsets[r] = total;
      roadInfos[r] = makePlaceholderInfo(road, r);
      continue;
    }
    let spec: RoadTypeDef;
    let samples: RoadSample[];
    const key = roadGeomHash(road, terrainRev);
    const hit = cache?.get(road.id);
    if (hit && hit.key === key) {
      spec = hit.spec;
      samples = hit.samples;
      cachedCount++;
    } else {
      spec = roadSpecOf(road);
      samples = sampleRoad3D(road, state.terrain, SAMPLE_SPACING);
      if (!Array.isArray(samples)) samples = [];
      if (samples.length >= 2) {
        const closed = !!road.closed && samples.length > 2;
        if (closed) {
          const a = samples[0];
          const b = samples[samples.length - 1];
          if (Math.hypot(a.x - b.x, a.z - b.z) < 0.75) samples = samples.slice(0, samples.length - 1);
        }
      }
      cache?.set(road.id, { key, spec, samples });
      sampled++;
    }
    offsets[r] = total;
    if (!samples || samples.length < 2) {
      rawSamples[r] = [];
      const ph = makePlaceholderInfo(road, r);
      roadInfos[r] = ph;
      continue;
    }
    const closed = !!road.closed && samples.length > 2;
    closedFlags[r] = closed ? 1 : 0;
    rawSamples[r] = samples;
    total += samples.length;

    const corridor = corridorOf(road);
    const family = CORRIDOR_FAMILY[corridor];
    const blocked = isRoadBlocked(road);
    if (family !== 0) activeRoad[r] = 1;

    const oneWay = spec.oneWay;
    const lanesTotal = Math.max(1, spec.laneCount);
    const lanesPerDir = oneWay ? lanesTotal : Math.max(1, Math.floor(lanesTotal / 2));
    const level = levelOf(road);
    const structureKind = structureKindOf(road);
    const isStructure = structureKind !== 'ground' || level !== 0 || !!road.structure;
    const interchangeId = (road as Road & { interchangeId?: string }).interchangeId ?? null;
    const cond = road.condition;
    const condCap = cond && typeof cond.capacity === 'number' && Number.isFinite(cond.capacity) && cond.capacity > 0 ? cond.capacity : 0;
    const railC = isRailCorridor(corridor);
    const speedLimit = spec.speedLimit * KMH_TO_MMIN;
    roadInfos[r] = {
      roadId: road.id,
      index: r,
      spec,
      samples,
      length: 0,
      closed,
      speedLimit,
      lanesTotal,
      lanesPerDir,
      laneWidth: spec.laneWidth,
      medianWidth: spec.medianWidth,
      oneWay,
      halfWidth: (lanesTotal * spec.laneWidth + spec.medianWidth) / 2,
      capacity: 1,
      edgeIds: [],
      corridor,
      family,
      level,
      structureKind,
      isStructure,
      isRamp: !!interchangeId,
      interchangeId,
      blocked,
      designFlowPerHour: condCap > 0 ? condCap : railC ? Math.max(1, lanesTotal) * 14 : lanesTotal * 1700,
      minCurvatureSpeed: speedLimit,
      riskFactor: structureRiskFactor(road),
      speedFactor: road.condition ? structureSpeedFactor(road) || 1 : 1,
    };
  }
  offsets[n] = total;

  // ---- flat sample arrays + union-find ------------------------------
  const fx = new Float64Array(total);
  const fy = new Float64Array(total);
  const fz = new Float64Array(total);
  const fRoad = new Int32Array(total).fill(-1);
  const fFamily = new Uint8Array(total);
  const fEndpoint = new Uint8Array(total);
  const fLevel = new Int32Array(total);
  const fStruct = new Uint8Array(total);
  const fRamp = new Uint8Array(total);
  const fInterchange = new Int32Array(total);
  const interchangeKeys = new Map<string, number>();
  let activeCount = 0;
  for (let r = 0; r < n; r++) {
    if (!activeRoad[r]) continue;
    const info = roadInfos[r];
    const s = rawSamples[r];
    const m = s.length;
    const off = offsets[r];
    const epLast = info.closed ? -1 : m - 1;
    const level = info.level;
    const struct = info.structureKind !== 'ground' || info.isStructure ? 1 : 0;
    const ramp = info.isRamp ? 1 : 0;
    let ix = 0;
    if (info.interchangeId) {
      ix = interchangeKeys.get(info.interchangeId) ?? interchangeKeys.size + 1;
      interchangeKeys.set(info.interchangeId, ix);
    }
    const fam = info.family;
    for (let k = 0; k < m; k++) {
      const gi = off + k;
      const p = s[k];
      fx[gi] = p.x; fy[gi] = p.y; fz[gi] = p.z;
      fRoad[gi] = r;
      fFamily[gi] = fam;
      fEndpoint[gi] = k === 0 || k === epLast ? 1 : 0;
      fLevel[gi] = level;
      fStruct[gi] = struct;
      fRamp[gi] = ramp;
      fInterchange[gi] = ix;
      activeCount++;
    }
  }

  const parent = new Int32Array(total);
  for (let i = 0; i < total; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const next = parent[i];
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  if (activeCount > 1) {
    const cell = JUNCTION_XZ;
    let tableSize = 16;
    while (tableSize < activeCount * 2) tableSize <<= 1;
    const maskT = tableSize - 1;
    const keys = new Int32Array(tableSize).fill(-1);
    const head = new Int32Array(tableSize).fill(-1);
    const next = new Int32Array(total).fill(-1);
    const hashCell = (k: number): number => (Math.imul(k ^ (k >>> 15), 0x2c1b3c6d) >>> 0) & maskT;
    const slotOf = (k: number): number => {
      let slot = hashCell(k);
      while (keys[slot] !== -1 && keys[slot] !== k) slot = (slot + 1) & maskT;
      if (keys[slot] === -1) keys[slot] = k;
      return slot;
    };
    // Insert active samples into the spatial hash.
    for (let gi = 0; gi < total; gi++) {
      if (fRoad[gi] < 0) continue;
      const cx = Math.floor(fx[gi] / cell);
      const cz = Math.floor(fz[gi] / cell);
      const k = (cx + 4096) * 8192 + (cz + 4096);
      const slot = slotOf(k);
      next[gi] = head[slot];
      head[slot] = gi;
    }
    const RX = JUNCTION_XZ;
    const RY = JUNCTION_Y;
    const J2 = RX * RX;
    const EP2 = JUNCTION_ENDPOINT_XZ * JUNCTION_ENDPOINT_XZ;
    const ST2 = JUNCTION_STRUCT_XZ * JUNCTION_STRUCT_XZ;
    for (let gi = 0; gi < total; gi++) {
      const ri = fRoad[gi];
      if (ri < 0) continue;
      const x = fx[gi];
      const y = fy[gi];
      const z = fz[gi];
      const famI = fFamily[gi];
      const cx = Math.floor(x / cell);
      const cz = Math.floor(z / cell);
      const epI = fEndpoint[gi];
      const lvlI = fLevel[gi];
      const stI = fStruct[gi];
      const rampI = fRamp[gi];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const k = (cx + dx + 4096) * 8192 + (cz + dz + 4096);
          let slot = hashCell(k);
          while (keys[slot] !== -1) {
            if (keys[slot] === k) {
              for (let gj = head[slot]; gj !== -1; gj = next[gj]) {
                if (gj <= gi) continue;
                const rj = fRoad[gj];
                if (rj < 0 || rj === ri) continue;
                if (fFamily[gj] !== famI) continue;
                const ddx = x - fx[gj];
                if (ddx > RX || ddx < -RX) continue;
                const ddz = z - fz[gj];
                if (ddz > RX || ddz < -RX) continue;
                const d2 = ddx * ddx + ddz * ddz;
                if (d2 > J2) continue;
                const ddy = y - fy[gj];
                if (ddy > RY || ddy < -RY) continue;
                if (epI === 1 || fEndpoint[gj] === 1) {
                  // Road / ramp endpoints join within ~4 m in plan and 2.5 m vertically.
                  if (d2 > EP2) continue;
                } else {
                  // Roads of one interchange join only where one of them ends (ramp tapers run alongside).
                  if (fInterchange[gi] !== 0 && fInterchange[gi] === fInterchange[gj]) continue;
                  // Mid-road crossings: same level, same elevation class only.
                  if (lvlI !== fLevel[gj]) continue;
                  if (stI !== fStruct[gj]) continue;
                  if (stI === 1 || rampI === 1 || fRamp[gj] === 1) {
                    if (d2 > ST2) continue;
                  }
                }
                union(gi, gj);
              }
            }
            slot = (slot + 1) & maskT;
          }
        }
      }
    }
  }

  // ---- classify clusters --------------------------------------------
  const rootFirstRoad = new Int32Array(total).fill(-1);
  const rootMultiRoad = new Uint8Array(total);
  const rootEndpoint = new Uint8Array(total);
  const aggX = new Float64Array(total);
  const aggY = new Float64Array(total);
  const aggZ = new Float64Array(total);
  const aggC = new Int32Array(total);
  for (let r = 0; r < n; r++) {
    if (!activeRoad[r]) continue;
    const s = rawSamples[r];
    const m = s.length;
    const off = offsets[r];
    const closed = closedFlags[r] === 1;
    for (let k = 0; k < m; k++) {
      const gi = off + k;
      const root = find(gi);
      const first = rootFirstRoad[root];
      if (first === -1) rootFirstRoad[root] = r;
      else if (first !== r) rootMultiRoad[root] = 1;
      aggX[root] += fx[gi];
      aggY[root] += fy[gi];
      aggZ[root] += fz[gi];
      aggC[root] += 1;
      if (k === 0 || (!closed && k === m - 1)) rootEndpoint[root] = 1;
    }
  }

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeIdByRoot = new Int32Array(total).fill(-1);
  const getNode = (root: number): number => {
    const existing = nodeIdByRoot[root];
    if (existing !== -1) return existing;
    const c = aggC[root] > 0 ? aggC[root] : 1;
    const id = nodes.length;
    nodes.push({
      id,
      x: aggX[root] / c,
      y: aggY[root] / c,
      z: aggZ[root] / c,
      roadIds: [],
      edgeIds: [],
      isJunction: false,
      signalised: false,
      signalPhase: id % 2,
      signalTimer: 0.5 + (id % 4) * 0.12,
      modeMask: 0,
      level: 0,
      structureKind: 'ground',
    });
    nodeIdByRoot[root] = id;
    return id;
  };

  const makeEdge = (
    ri: number,
    info: RoadInfo,
    from: number,
    to: number,
    dir: 1 | -1,
    slice: RoadSample[],
  ): void => {
    if (slice.length < 2) return;
    const { cum, length } = cumulative(slice);
    if (length < 0.05) return;
    const railC = isRailCorridor(info.corridor);
    const vLim = computeVLim(slice, cum, info.speedLimit, railC ? A_LAT_RAIL : A_LAT_ROAD, railC);
    let travelTime = 0;
    let minV = Infinity;
    for (let i = 0; i < vLim.length; i++) if (vLim[i] < minV) minV = vLim[i];
    for (let i = 1; i < vLim.length; i++) {
      const ds = cum[i] - cum[i - 1];
      const v = Math.max(1, Math.min(vLim[i - 1], vLim[i]));
      travelTime += ds / v;
    }
    if (!Number.isFinite(travelTime) || travelTime <= 0) travelTime = length / Math.max(1, info.speedLimit);
    const edge: GraphEdge = {
      id: edges.length,
      roadId: info.roadId,
      roadIndex: ri,
      from,
      to,
      dir,
      samples: slice,
      cum,
      length,
      speedLimit: info.speedLimit,
      travelTime,
      oneWay: info.oneWay,
      lanesDir: info.lanesPerDir,
      laneWidth: info.laneWidth,
      medianWidth: info.medianWidth,
      medianWidthHalf: info.medianWidth / 2,
      signalGroup: 0,
      corridor: info.corridor,
      modeMask: walkless(roads[ri], info) ? CORRIDOR_MASK[info.corridor] & ~MODE_WALK : CORRIDOR_MASK[info.corridor],
      level: info.level,
      isRamp: info.isRamp,
      interchangeId: info.interchangeId,
      structureKind: info.structureKind,
      isStructure: info.isStructure,
      vLim,
      minCurvatureSpeed: Number.isFinite(minV) ? minV : info.speedLimit,
    };
    edges.push(edge);
    info.edgeIds.push(edge.id);
    nodes[from].edgeIds.push(edge.id);
    if (minV < info.minCurvatureSpeed) info.minCurvatureSpeed = minV;
  };

  for (let r = 0; r < n; r++) {
    const info = roadInfos[r];
    const s = rawSamples[r];
    const m = s.length;
    if (!activeRoad[r] || m < 2) {
      if (info) info.length = 0;
      continue;
    }
    const off = offsets[r];
    const entries: { idx: number; node: number }[] = [];
    for (let k = 0; k < m; k++) {
      const root = find(off + k);
      if (!rootMultiRoad[root] && !rootEndpoint[root]) continue;
      const nodeId = getNode(root);
      const last = entries[entries.length - 1];
      if (last && last.node === nodeId) continue;
      entries.push({ idx: k, node: nodeId });
      const nd = nodes[nodeId];
      if (!nd.roadIds.includes(info.roadId)) nd.roadIds.push(info.roadId);
    }
    if (entries.length === 0) {
      const a = getNode(find(off));
      const p = s[m - 1];
      const id = nodes.length;
      nodes.push({
        id, x: p.x, y: p.y, z: p.z, roadIds: [info.roadId], edgeIds: [], isJunction: false, signalised: false,
        signalPhase: id % 2, signalTimer: 0.5 + (id % 4) * 0.12, modeMask: 0, level: info.level, structureKind: info.structureKind,
      });
      entries.push({ idx: 0, node: a }, { idx: m - 1, node: id });
    } else if (info.closed && entries.length === 1 && m >= 3) {
      const midIdx = Math.floor(m / 2);
      const p = s[midIdx];
      const id = nodes.length;
      nodes.push({
        id, x: p.x, y: p.y, z: p.z, roadIds: [info.roadId], edgeIds: [], isJunction: false, signalised: false,
        signalPhase: id % 2, signalTimer: 0.5 + (id % 4) * 0.12, modeMask: 0, level: info.level, structureKind: info.structureKind,
      });
      entries.push({ idx: midIdx, node: id });
      entries.sort((x, y) => x.idx - y.idx);
    }
    const dc = cumulative(s);
    info.length = dc.length;

    for (let e = 0; e < entries.length - 1; e++) {
      const A = entries[e];
      const B = entries[e + 1];
      if (B.idx <= A.idx) continue;
      const fwd = s.slice(A.idx, B.idx + 1);
      makeEdge(r, info, A.node, B.node, 1, fwd);
      if (!info.oneWay) {
        const bwd = fwd.slice().reverse().map((p) => ({ ...p, tx: -p.tx, tz: -p.tz }));
        makeEdge(r, info, B.node, A.node, -1, bwd);
      }
    }
    if (info.closed && entries.length >= 1) {
      const lastE = entries[entries.length - 1];
      const firstE = entries[0];
      const slice: RoadSample[] = s.slice(lastE.idx);
      const lastPt = slice[slice.length - 1];
      const target = s[firstE.idx];
      const gap = Math.hypot(target.x - lastPt.x, target.z - lastPt.z);
      if (gap > 0.05) slice.push({ ...target, s: (lastPt.s ?? 0) + gap });
      const closeLen = cumulative(slice).length;
      if (slice.length >= 2 && closeLen > 0.05) {
        makeEdge(r, info, lastE.node, firstE.node, 1, slice);
        if (!info.oneWay) {
          const bwd = slice.slice().reverse().map((p) => ({ ...p, tx: -p.tx, tz: -p.tz }));
          makeEdge(r, info, firstE.node, lastE.node, -1, bwd);
        }
        info.length += closeLen;
      }
    }
    // Capacity reference: jam-ish vehicles on the whole road (all lanes).
    const perLane = isRailCorridor(info.corridor) ? 30 : 12;
    info.capacity = Math.max(3, (info.lanesTotal * info.length) / perLane);
  }

  // ---- node classifications, signal groups, mode masks --------------
  const outEdges: number[][] = nodes.map(() => []);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    outEdges[e.from].push(e.id);
    const ndF = nodes[e.from];
    const ndT = nodes[e.to];
    ndF.modeMask |= e.modeMask;
    ndT.modeMask |= e.modeMask;
    if (!ndF.roadIds.includes(e.roadId)) ndF.roadIds.push(e.roadId);
    if (!ndT.roadIds.includes(e.roadId)) ndT.roadIds.push(e.roadId);
  }
  const roadInfoById = new Map<string, RoadInfo>();
  for (let r = 0; r < n; r++) roadInfoById.set(roadInfos[r].roadId, roadInfos[r]);

  for (let ni = 0; ni < nodes.length; ni++) {
    const node = nodes[ni];
    const ids = outEdges[ni];
    const uniqueRoads: string[] = [];
    for (let k = 0; k < ids.length; k++) {
      const rid = edges[ids[k]].roadId;
      if (!uniqueRoads.includes(rid)) uniqueRoads.push(rid);
    }
    for (let k = 0; k < node.roadIds.length; k++) {
      const rid = node.roadIds[k];
      if (!uniqueRoads.includes(rid)) uniqueRoads.push(rid);
    }
    // Distinct motor-road (corridor 'road') count + level/signal eligibility.
    let motorRoads = 0;
    let anyRamp = false;
    let allGround = true;
    let signalAllowed = true;
    let levelSum = 0;
    let levelN = 0;
    let structKind: StructureKind = 'ground';
    for (let k = 0; k < uniqueRoads.length; k++) {
      const ri = roadInfoById.get(uniqueRoads[k]);
      if (!ri || ri.family === 0) continue;
      if (ri.corridor === 'road') motorRoads++;
      if (ri.isRamp) anyRamp = true;
      if (ri.structureKind !== 'ground' || ri.level !== 0) { allGround = false; if (ri.structureKind !== 'ground') structKind = ri.structureKind; }
      levelSum += ri.level;
      levelN++;
      const rawRoad = roads[ri.index] as (Road & { signals?: boolean }) | undefined;
      if (rawRoad && rawRoad.signals === false) signalAllowed = false;
    }
    node.isJunction = uniqueRoads.length >= 2;
    node.level = levelN > 0 ? Math.round(levelSum / levelN) : 0;
    node.structureKind = structKind;
    node.signalised = node.isJunction && motorRoads >= 2 && !anyRamp && allGround && signalAllowed;
    if (!node.signalised) { node.signalPhase = 0; }
    for (let k = 0; k < ids.length; k++) {
      const e = edges[ids[k]];
      const idx = uniqueRoads.indexOf(e.roadId);
      e.signalGroup = idx >= 0 ? idx % 2 : 0;
    }
  }

  const roadsMap = new Map<string, RoadInfo>();
  for (let r = 0; r < n; r++) roadsMap.set(roadInfos[r].roadId, roadInfos[r]);

  const t1 = typeof performance !== 'undefined' ? performance.now() : 0;
  return {
    nodes, edges, roads: roadsMap, roadList: roadInfos, outEdges,
    pathCache: new Map(), walkCache: new Map(), version,
    maxSpeed: edges.reduce((m, e) => Math.max(m, e.speedLimit), 1),
    inEdges: edges.reduce((acc, e) => { acc[e.to].push(e.id); return acc; }, nodes.map((): number[] => [])),
    stats: { buildMs: t1 - t0, sampledRoads: sampled, cachedRoads: cachedCount, activeSamples: activeCount },
  };
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

/** Nearest graph node to (x,z) by euclidean distance; optionally only nodes reachable in `mode`. */
export function nearestNode(
  graph: RoadGraph,
  x: number,
  z: number,
  mode?: PathMode,
  maxDist?: number,
): { node: GraphNode; dist: number } | null {
  const nodes = graph.nodes;
  const want = mode ? modeMaskOf(mode) : 0;
  let best: GraphNode | null = null;
  let bestD = maxDist !== undefined ? maxDist * maxDist : Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    if (want && (nd.modeMask & want) === 0) continue;
    const dx = nd.x - x;
    const dz = nd.z - z;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = nd;
    }
  }
  return best ? { node: best, dist: Math.sqrt(bestD) } : null;
}

const PATH_CACHE_LIMIT = 12000;

/** Shortest edge-id path for `mode` (travel-time cost; highways win long trips). */
export function findPath(graph: RoadGraph, from: number, to: number, mode: PathMode = 'car'): number[] | null {
  if (from === to) return [];
  if (from < 0 || to < 0 || from >= graph.nodes.length || to >= graph.nodes.length) return null;
  const key = `${mode}|${from}>${to}`;
  const cached = graph.pathCache.get(key);
  if (cached !== undefined) return cached;
  const result = runDijkstra(graph, from, to, modeMaskOf(mode));
  if (graph.pathCache.size > PATH_CACHE_LIMIT) graph.pathCache.clear();
  graph.pathCache.set(key, result);
  return result;
}

/** A turn back on itself (more than ~135°): impossible at a ramp nose. */
function isReversal(a: GraphEdge, b: GraphEdge): boolean {
  const p = a.samples[a.samples.length - 1];
  const q = b.samples[0];
  return p.tx * q.tx + p.tz * q.tz < -0.7;
}

function runDijkstra(graph: RoadGraph, from: number, to: number, mask: number): number[] | null {
  const n = graph.nodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prevNode = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  // Binary heap of (node, dist) pairs (stale entries are skipped lazily).
  const heapN: number[] = [];
  const heapD: number[] = [];
  const push = (node: number, d: number): void => {
    let i = heapN.length;
    heapN.push(node);
    heapD.push(d);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapD[p] <= heapD[i]) break;
      const tn = heapN[p]; heapN[p] = heapN[i]; heapN[i] = tn;
      const td = heapD[p]; heapD[p] = heapD[i]; heapD[i] = td;
      i = p;
    }
  };
  const pop = (): number => {
    const top = heapN[0];
    const lastN = heapN.pop()!;
    const lastD = heapD.pop()!;
    const len0 = heapN.length;
    if (len0 > 0) {
      heapN[0] = lastN;
      heapD[0] = lastD;
      let i = 0;
      const len = len0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < len && heapD[l] < heapD[m]) m = l;
        if (r < len && heapD[r] < heapD[m]) m = r;
        if (m === i) break;
        const tn = heapN[m]; heapN[m] = heapN[i]; heapN[i] = tn;
        const td = heapD[m]; heapD[m] = heapD[i]; heapD[i] = td;
        i = m;
      }
    }
    return top;
  };

  const goal = graph.nodes[to];
  const h = (i: number): number => Math.hypot(graph.nodes[i].x - goal.x, graph.nodes[i].z - goal.z) / graph.maxSpeed;
  const done = new Uint8Array(n);
  dist[from] = 0;
  push(from, h(from));
  while (heapN.length > 0) {
    const u = pop();
    if (done[u]) continue; // stale heap entry
    done[u] = 1;
    if (u === to) break;
    const du = dist[u];
    const outs = graph.outEdges[u];
    for (let k = 0; k < outs.length; k++) {
      const e = graph.edges[outs[k]];
      if ((e.modeMask & mask) === 0) continue;
      const info = graph.roadList[e.roadIndex];
      if (info && info.blocked) continue;
      const came = prevEdge[u] >= 0 ? graph.edges[prevEdge[u]] : null;
      if (came && (came.isRamp || e.isRamp) && isReversal(came, e)) continue;
      const nd = du + e.travelTime + 0.03;
      if (nd < dist[e.to]) {
        dist[e.to] = nd;
        prevNode[e.to] = u;
        prevEdge[e.to] = e.id;
        push(e.to, nd + h(e.to));
      }
    }
  }
  if (prevNode[to] === -1) return null;
  const path: number[] = [];
  let cur = to;
  let guard = 0;
  while (cur !== from && guard++ < 100000) {
    const pe = prevEdge[cur];
    if (pe < 0) return null;
    path.push(pe);
    cur = prevNode[cur];
  }
  path.reverse();
  return path;
}

/* ------------------------------------------------------------------ */
/* Pedestrian / bicycle walk routing (A*)                              */
/* ------------------------------------------------------------------ */

const WALK_CACHE_LIMIT = 6000;

function walkEdgeFactor(corridor: Corridor): number {
  if (corridor === 'pedestrian') return 1.0;
  if (corridor === 'bicycle') return 1.05;
  return 1.15; // sidewalk along a road
}

/** Shortest walkable edge-id path (pedestrian ways, cycle tracks, sidewalks). */
export function findWalkPath(graph: RoadGraph, from: number, to: number): number[] | null {
  if (from === to) return [];
  if (from < 0 || to < 0 || from >= graph.nodes.length || to >= graph.nodes.length) return null;
  const key = `${from}>${to}`;
  const cached = graph.walkCache.get(key);
  if (cached !== undefined) return cached;
  const result = runAStarWalk(graph, from, to);
  if (graph.walkCache.size > WALK_CACHE_LIMIT) graph.walkCache.clear();
  graph.walkCache.set(key, result);
  return result;
}

function runAStarWalk(graph: RoadGraph, from: number, to: number): number[] | null {
  const nodes = graph.nodes;
  const n = nodes.length;
  const tx = nodes[to].x;
  const tz = nodes[to].z;
  const g = new Float64Array(n).fill(Infinity);
  const prevNode = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const heapN: number[] = [];
  const heapF: number[] = [];
  const push = (node: number, f: number): void => {
    let i = heapN.length;
    heapN.push(node);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      const tn = heapN[p]; heapN[p] = heapN[i]; heapN[i] = tn;
      const tf = heapF[p]; heapF[p] = heapF[i]; heapF[i] = tf;
      i = p;
    }
  };
  const pop = (): number => {
    const top = heapN[0];
    const lastN = heapN.pop()!;
    const lastF = heapF.pop()!;
    const len0 = heapN.length;
    if (len0 > 0) {
      heapN[0] = lastN;
      heapF[0] = lastF;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < len0 && heapF[l] < heapF[m]) m = l;
        if (r < len0 && heapF[r] < heapF[m]) m = r;
        if (m === i) break;
        const tn = heapN[m]; heapN[m] = heapN[i]; heapN[i] = tn;
        const tf = heapF[m]; heapF[m] = heapF[i]; heapF[i] = tf;
        i = m;
      }
    }
    return top;
  };
  g[from] = 0;
  push(from, Math.hypot(nodes[from].x - tx, nodes[from].z - tz));
  while (heapN.length > 0) {
    const u = pop();
    if (closed[u]) continue;
    closed[u] = 1;
    if (u === to) break;
    const outs = graph.outEdges[u];
    for (let k = 0; k < outs.length; k++) {
      const e = graph.edges[outs[k]];
      if ((e.modeMask & MODE_WALK) === 0) continue;
      const info = graph.roadList[e.roadIndex];
      if (info && info.blocked) continue;
      const step = e.length * walkEdgeFactor(e.corridor) + 0.5;
      const ng = g[u] + step;
      if (ng < g[e.to]) {
        g[e.to] = ng;
        prevNode[e.to] = u;
        prevEdge[e.to] = e.id;
        const h = Math.hypot(nodes[e.to].x - tx, nodes[e.to].z - tz);
        push(e.to, ng + h);
      }
    }
  }
  if (prevNode[to] === -1) return null;
  const path: number[] = [];
  let cur = to;
  let guard = 0;
  while (cur !== from && guard++ < 100000) {
    const pe = prevEdge[cur];
    if (pe < 0) return null;
    path.push(pe);
    cur = prevNode[cur];
  }
  path.reverse();
  return path;
}

export interface WalkPoint {
  x: number;
  y: number;
  z: number;
  /** True while on an underground pedestrian tunnel / underpass. */
  tunnel: boolean;
}

export interface WalkRoute {
  points: WalkPoint[];
  length: number;
  /** True when the route uses an elevated or underground pedestrian structure (bridge/tunnel). */
  usesStructure: boolean;
}

/** Convert a walk edge-id path into a polyline (sidewalk offset on road edges, centre on ped ways). */
export function walkPathPolyline(graph: RoadGraph, edgePath: number[]): WalkRoute | null {
  if (!edgePath || edgePath.length === 0) return null;
  const points: WalkPoint[] = [];
  const scratch: EdgePoint = { x: 0, y: 0, z: 0, tx: 0, tz: 1, heading: 0 };
  let length = 0;
  let usesStructure = false;
  for (let pi = 0; pi < edgePath.length; pi++) {
    const e = graph.edges[edgePath[pi]];
    if (!e) return null;
    length += e.length;
    if (e.corridor === 'pedestrian' && e.isStructure) usesStructure = true;
    const tunnel = e.structureKind === 'tunnel';
    const steps = Math.max(1, Math.ceil(e.length / 6));
    const laneIdx = e.corridor === 'road' ? e.lanesDir : 0;
    for (let k = 0; k <= steps; k++) {
      if (pi > 0 && k === 0) continue; // skip duplicated junction point
      const s = (e.length * k) / steps;
      edgePointAt(e, s, laneIdx, scratch);
      points.push({ x: scratch.x, y: scratch.y + 0.06, z: scratch.z, tunnel });
    }
  }
  if (points.length < 2) return null;
  return { points, length, usesStructure };
}

/** Convenience: nearest walkable node for (x,z) and routed polyline to another point. */
export function findWalkRoute(
  graph: RoadGraph,
  from: { x: number; z: number },
  to: { x: number; z: number },
  maxSnapDist = 120,
): WalkRoute | null {
  const na = nearestNode(graph, from.x, from.z, 'walk', maxSnapDist);
  const nb = nearestNode(graph, to.x, to.z, 'walk', maxSnapDist);
  if (!na || !nb) return null;
  if (na.node.id === nb.node.id) return null;
  const path = findWalkPath(graph, na.node.id, nb.node.id);
  if (!path || path.length === 0) return null;
  return walkPathPolyline(graph, path);
}

/* ------------------------------------------------------------------ */
/* Signals & signature                                                 */
/* ------------------------------------------------------------------ */

/** Throttle signal timers for signalised junctions only (dt in simulated minutes). */
export function updateSignals(graph: RoadGraph, dtMin: number): void {
  if (dtMin <= 0) return;
  const nodes = graph.nodes;
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    if (!nd.signalised) continue;
    nd.signalTimer -= dtMin;
    if (nd.signalTimer <= 0) {
      nd.signalPhase = nd.signalPhase === 0 ? 1 : 0;
      nd.signalTimer = 0.55 + (nd.id % 5) * 0.07;
    }
  }
}

function hashStr(h: number, s: string | undefined | null): number {
  if (!s) { h ^= 0x9e3779b1; return Math.imul(h, 16777619) >>> 0; }
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Cheap numeric-hash signature of road state so the graph rebuilds even if a caller forgot
 * to bump revisions, and when geometry / level / elevations / corridor / interchange fields
 * change. Condition (closed / movable bridge) is handled live without a rebuild.
 */
export function roadSignature(state: GameState): string {
  const roads: Road[] = Array.isArray(state.roads) ? state.roads : [];
  let h = (roads.length ^ Math.imul((state.revisions?.roads ?? 0) + 1, 0x9e3779b1) ^ Math.imul((state.revisions?.terrain ?? 0) + 7, 0x85ebca6b)) >>> 0;
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i] as Road & { corridor?: string; elevations?: number[]; level?: number; interchangeId?: string; structure?: { kind?: string }; signals?: boolean };
    if (!r) { h = Math.imul(h ^ 1, 16777619); continue; }
    h = hashStr(h, r.id);
    h = hashStr(h, r.typeId);
    h = hashStr(h, r.corridor);
    h = hashStr(h, r.elevation);
    h = hashStr(h, r.interchangeId);
    h = hashStr(h, r.structure?.kind);
    h = Math.imul(h ^ Math.round((r.heightOffset ?? 0) * 100), 0x27d4eb2d);
    h = Math.imul(h ^ ((r.level ?? 0) * 31 + (r.laneCount ?? -1) * 131 + (r.speedLimit ?? -1) * 17), 0x27d4eb2d);
    h = Math.imul(h ^ (r.oneWay ? 7 : 0) ^ (r.closed ? 13 : 0) ^ (r.signals === false ? 29 : 0) ^ Math.round((r.laneWidth ?? 0) * 10), 0x27d4eb2d);
    const pts = r.points;
    const np = pts ? pts.length : 0;
    h = Math.imul(h ^ np, 0x27d4eb2d);
    if (pts) {
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k];
        h = Math.imul(h ^ Math.round(p.x * 100), 0x27d4eb2d);
        h = Math.imul(h ^ Math.round(p.z * 100), 0x27d4eb2d);
      }
    }
    const ev = r.elevations;
    if (ev && ev.length) {
      h = Math.imul(h ^ (ev.length + 101), 0x27d4eb2d);
      for (let k = 0; k < ev.length; k++) h = Math.imul(h ^ Math.round((ev[k] ?? 0) * 100), 0x27d4eb2d);
    }
    h = (h ^ (h >>> 15)) >>> 0;
  }
  return `${h}:${roads.length}`;
}

/** Re-read closures / open movable bridges without rebuilding. Returns true when any road changed. */
export function refreshBlocked(state: GameState, graph: RoadGraph): boolean {
  let changed = false;
  for (const info of graph.roadList) {
    const raw = state.roads?.[info.index];
    if (!raw || raw.id !== info.roadId) continue;
    const blocked = isRoadBlocked(raw);
    if (blocked !== info.blocked) { info.blocked = blocked; changed = true; }
    info.riskFactor = raw.condition ? Math.max(structureRiskFactor(raw), municipalRiskFactor(state, raw.id)) : 1;
    info.speedFactor = blocked || !raw.condition ? 1 : structureSpeedFactor(raw);
    const cap = raw.condition?.capacity;
    if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) info.designFlowPerHour = cap;
  }
  if (changed) {
    graph.pathCache.clear();
    graph.walkCache.clear();
  }
  return changed;
}

export interface EdgeHit { edge: GraphEdge; s: number; dist: number }

/** Projections of (x,z) onto the nearest open edge(s) usable by `mode` (both directions of a two-way road). */
export function nearestEdges(graph: RoadGraph, x: number, z: number, mode: PathMode, maxDist: number): EdgeHit[] {
  const mask = modeMaskOf(mode);
  const hits: EdgeHit[] = [];
  let best = maxDist;
  for (const edge of graph.edges) {
    if ((edge.modeMask & mask) === 0 || graph.roadList[edge.roadIndex]?.blocked) continue;
    let d = Infinity;
    let at = 0;
    const p = edge.samples;
    for (let i = 1; i < p.length; i++) {
      const dx = p[i].x - p[i - 1].x;
      const dz = p[i].z - p[i - 1].z;
      const l2 = dx * dx + dz * dz;
      const f = l2 > 0 ? clamp(((x - p[i - 1].x) * dx + (z - p[i - 1].z) * dz) / l2, 0, 1) : 0;
      const di = Math.hypot(p[i - 1].x + dx * f - x, p[i - 1].z + dz * f - z);
      if (di < d) { d = di; at = edge.cum[i - 1] + (edge.cum[i] - edge.cum[i - 1]) * f; }
    }
    if (d > best + 0.5) continue;
    if (d < best) best = d;
    hits.push({ edge, s: at, dist: d });
  }
  return hits.filter((h) => h.dist <= best + 0.5).slice(0, 4);
}
