/**
 * Road traffic simulation: vehicle agents routed over the road graph.
 *
 * Expansion 01:
 * - Cars/bikes route over `road` corridors only (bikes may also use `bicycle` corridors).
 * - Speed follows the edge's curvature-limited profile v <= sqrt(a_lat * R), road speed limit,
 *   congestion, accident zones and structure flow bottlenecks.
 * - Car-following per (edge, lane) via sorted lane groups; lane changing on multi-lane roads;
 *   ramp / unsignalised-junction merging with gap acceptance and yielding to through traffic.
 * - Turning speed reduction at junctions based on the heading change angle.
 * - Traffic signals only at signalised same-level at-grade junctions.
 * - Structure load: vehicles entering each structure are counted; hourly flow is EWMA-tracked
 *   and throttled against the structure's design capacity (condition.capacity or lanes*1700/h)
 *   so bottlenecks form on weak / narrow bridges and tunnels. Published per-road load goes to
 *   `state.traffic.roadCongestion` for ALL roads (including structures and closed roads = 0).
 * - Accident risk scales with `road.condition.warnings.length` / poor status.
 * - `renderAgents()` carries true 3D y and an `underground` flag for tunnel vehicles.
 */
import { clamp } from '../../core/geometry';
import type {
  GameState,
  NotificationKind,
  RGB,
  RenderVehicle,
  TrafficAccident,
  VehicleKind,
} from '../../core/types';
import {
  MODE_BIKE,
  MODE_CAR,
  edgePointAt,
  effectiveSpeedAt,
  findPath,
  updateSignals,
  type EdgePoint,
  type GraphEdge,
  type RoadGraph,
} from './roadGraph';
import { Rng, finiteOr, hash01, roundTo } from './rng';
import type { TripAnchor } from './shared';

/* ------------------------------------------------------------------ */
/* Constants & vehicle specs                                           */
/* ------------------------------------------------------------------ */

const ACCEL = 5400; // 1.5 m/s^2 expressed in m/min^2 (speed is m/min, dt is min)
const DECEL = 10800; // 3.0 m/s^2

export interface KindSpec {
  len: number;
  width: number;
  height: number;
  speedFactor: number;
  accel: number;
  brake: number;
}

export const KIND_SPECS: Record<string, KindSpec> = {
  car: { len: 4.3, width: 1.8, height: 1.45, speedFactor: 1.0, accel: ACCEL, brake: DECEL },
  taxi: { len: 4.4, width: 1.8, height: 1.5, speedFactor: 1.04, accel: ACCEL, brake: DECEL },
  truck: { len: 7.6, width: 2.45, height: 3.1, speedFactor: 0.78, accel: ACCEL * 0.45, brake: DECEL * 0.6 },
  van: { len: 5.2, width: 2.0, height: 2.2, speedFactor: 0.9, accel: ACCEL * 0.65, brake: DECEL * 0.8 },
  motorcycle: { len: 2.1, width: 0.85, height: 1.3, speedFactor: 1.05, accel: ACCEL * 1.35, brake: DECEL * 1.2 },
  bike: { len: 1.75, width: 0.6, height: 1.15, speedFactor: 0.55, accel: ACCEL * 0.7, brake: DECEL * 0.9 },
  emergency: { len: 5.6, width: 2.2, height: 2.5, speedFactor: 1.5, accel: ACCEL * 1.5, brake: DECEL * 1.3 },
  // Transit kinds are rendered from transit.ts but specs live here for consistency.
  bus: { len: 11, width: 2.55, height: 3.1, speedFactor: 0.85, accel: ACCEL * 0.5, brake: DECEL * 0.7 },
  tram: { len: 22, width: 2.6, height: 3.3, speedFactor: 0.8, accel: ACCEL * 0.5, brake: DECEL * 0.75 },
  metro: { len: 46, width: 2.9, height: 3.4, speedFactor: 1.0, accel: ACCEL * 0.6, brake: DECEL * 0.8 },
  train: { len: 62, width: 3.0, height: 3.8, speedFactor: 1.0, accel: ACCEL * 0.45, brake: DECEL * 0.6 },
};

const CAR_COLORS: RGB[] = [
  [226, 228, 232], [40, 44, 56], [138, 146, 158], [190, 46, 40], [31, 78, 121], [232, 196, 88],
  [70, 130, 100], [208, 112, 52], [246, 246, 250], [96, 100, 110], [122, 60, 150], [58, 138, 162],
];
const TRUCK_COLORS: RGB[] = [[192, 57, 43], [41, 128, 185], [211, 84, 0], [127, 140, 141], [22, 160, 133], [176, 137, 104]];
const VAN_COLORS: RGB[] = [[244, 244, 246], [208, 211, 216], [61, 90, 128], [229, 228, 223]];
const MOTO_COLORS: RGB[] = [[34, 34, 38], [181, 23, 158], [58, 134, 255], [202, 50, 60]];
const BIKE_COLORS: RGB[] = [[42, 157, 143], [231, 111, 81], [233, 196, 106], [108, 117, 125]];
const TAXI_COLOR: RGB = [244, 196, 48];
const EMERGENCY_COLOR: RGB = [230, 57, 70];

/* ------------------------------------------------------------------ */
/* Agent & runtime                                                     */
/* ------------------------------------------------------------------ */

export type TrafficPurpose = 'commute' | 'freight' | 'taxi' | 'service' | 'emergency' | 'leisure';

export interface TrafficAgent {
  id: string;
  kind: VehicleKind;
  purpose: TrafficPurpose;
  edgeId: number;
  /** Edge ids from the spawn edge to the destination edge. */
  route: number[];
  routeIdx: number;
  /** Distance (m) from edge.from along the current edge. */
  s: number;
  lane: number;
  /** m/min */
  speed: number;
  /** Free-flow desired speed (m/min) before congestion/signals. */
  vFree: number;
  len: number;
  width: number;
  height: number;
  color: RGB;
  x: number;
  y: number;
  z: number;
  heading: number;
  braking: boolean;
  waiting: boolean;
  /** Seconds-ish (minutes) until this vehicle may change lanes again. */
  laneCooldown: number;
  /** True while on a tunnel edge. */
  underground: boolean;
  /** Despawn when totalMinutes exceeds this (stuck safety). */
  ttlMinute: number;
}

export interface TrafficDemandSource {
  agg: {
    population: number;
    jobsTotal: number;
    jobsBySector: { industrial: number; commercial: number; office: number; other: number };
  };
  resAnchors: TripAnchor[];
  jobAnchors: TripAnchor[];
  indAnchors: TripAnchor[];
  comAnchors: TripAnchor[];
  safetyAnchors: TripAnchor[];
  hotelAnchors: TripAnchor[];
  /** Detailed citizens currently on a car commute (sample of population). */
  commutingCars: number;
  residentDetailCount: number;
  /** 0..1 share of trips absorbed by transit (reduces road traffic target). */
  transitUse: number;
}

export interface TrafficRuntime {
  agents: TrafficAgent[];
  nextId: number;
  /** roadId -> smoothed congestion 0..1. */
  congestionByRoad: Map<string, number>;
  averageSpeed: number;
  congestionIndex: number;
  spawnCarry: number;
  lastAccidentMinute: number;
  lastNotifyMinute: number;
  totalSpawned: number;
  scratch: EdgePoint;
  /** Per road index EWMA of vehicle entries (veh/min). */
  flow: Float64Array;
  /** Per road index entries counted in the current tick. */
  crossings: Float64Array;
  /** Per road index structure entry allowance (vehicles). */
  tokens: Float64Array;
}

export function createTrafficRuntime(): TrafficRuntime {
  return {
    agents: [],
    nextId: 1,
    congestionByRoad: new Map(),
    averageSpeed: 0,
    congestionIndex: 0,
    spawnCarry: 0,
    lastAccidentMinute: -1000,
    lastNotifyMinute: -1000,
    totalSpawned: 0,
    scratch: { x: 0, y: 0, z: 0, tx: 0, tz: 1, heading: 0 },
    flow: new Float64Array(0),
    crossings: new Float64Array(0),
    tokens: new Float64Array(0),
  };
}

/** Remove all agents (graph rebuild / reset). */
export function clearTrafficAgents(rt: TrafficRuntime): void {
  rt.agents.length = 0;
  rt.congestionByRoad.clear();
  rt.spawnCarry = 0;
  rt.averageSpeed = 0;
  rt.congestionIndex = 0;
  rt.flow = new Float64Array(0);
  rt.crossings = new Float64Array(0);
  rt.tokens = new Float64Array(0);
}

/* ------------------------------------------------------------------ */
/* Time of day helpers                                                 */
/* ------------------------------------------------------------------ */

function trafficTimeFactor(hour: number): number {
  if (hour >= 7 && hour < 10) return 1.0; // AM peak
  if (hour >= 17 && hour < 20.5) return 1.0; // PM peak
  if (hour >= 10 && hour < 17) return 0.74;
  if (hour >= 20.5 && hour < 23) return 0.6;
  if (hour >= 5 && hour < 7) return 0.45;
  return 0.22; // late night
}

/** Is it dark enough for headlights? (hour of day + weather). */
export function isNightLightsOn(state: GameState): boolean {
  const total = finiteOr(state?.time?.totalMinutes, 0);
  const mod = ((total % 1440) + 1440) % 1440;
  const mins = mod / 60;
  const dayNight = state?.settings?.dayNightCycle !== false;
  if (!dayNight) return false;
  let on = mins < 6.1 || mins >= 18.4;
  const w = state?.weather;
  if (w && (w.precipitation > 0.35 || w.kind === 'storm' || w.kind === 'fog' || w.kind === 'snow')) on = true;
  return on;
}

/* ------------------------------------------------------------------ */
/* Spawning                                                            */
/* ------------------------------------------------------------------ */

function densityOf(state: GameState): number {
  return clamp(finiteOr(state?.settings?.simulationDensity, 0.75), 0.25, 1.5);
}

function maxAgentsOf(state: GameState): number {
  return Math.round(clamp(50 + 210 * densityOf(state), 60, 320));
}

interface SpawnTargets {
  total: number;
  kinds: { car: number; taxi: number; motorcycle: number; bike: number; truck: number; van: number; emergency: number };
}

function computeTargets(state: GameState, src: TrafficDemandSource, totalMinutes: number): SpawnTargets {
  const pop = Math.max(0, src.agg.population);
  const jobs = Math.max(0, src.agg.jobsTotal);
  const citySize = pop + jobs * 0.9;
  if (citySize <= 0) {
    return { total: 0, kinds: { car: 0, taxi: 0, motorcycle: 0, bike: 0, truck: 0, van: 0, emergency: 0 } };
  }
  const density = densityOf(state);
  const maxAgents = maxAgentsOf(state);
  const activity = clamp(Math.sqrt(citySize / 4000), 0, 1);
  const hour = (((totalMinutes % 1440) + 1440) % 1440) / 60;
  const timeFactor = trafficTimeFactor(hour);
  // Detailed commuters currently driving (extrapolated to full population) add peak pressure.
  let commuterBoost = 0;
  if (src.commutingCars > 0 && src.residentDetailCount > 0) {
    const scale = Math.min(12, pop / Math.max(1, src.residentDetailCount));
    const estCommuters = Math.min(pop * 0.45, src.commutingCars * scale);
    commuterBoost = Math.min(0.35, (estCommuters / Math.max(1, pop)) * 0.9);
  }
  const transitFactor = 1 - clamp(src.transitUse, 0, 0.6) * 0.45;
  const weatherFactor = clamp(1 - finiteOr(state?.weather?.precipitation, 0) * 0.12, 0.85, 1);
  const target = Math.round(clamp(maxAgents * (0.1 + 0.9 * activity) * clamp(timeFactor + commuterBoost, 0.2, 1.3) * transitFactor * weatherFactor, 0, maxAgents));
  const ind = src.agg.jobsBySector.industrial;
  const com = src.agg.jobsBySector.commercial + src.agg.jobsBySector.office;
  const freightShare = clamp((ind * 1.3 + com * 0.35) / Math.max(120, jobs), 0, 1);
  const truckShare = 0.02 + 0.085 * freightShare;
  const vanShare = 0.02 + 0.05 * freightShare;
  const taxiShare = 0.05 + (src.hotelAnchors.length > 0 ? 0.02 : 0);
  const motoShare = 0.12;
  const bikeShare = 0.05;
  const emergencyShare = 0.018;
  const carShare = Math.max(0.1, 1 - (truckShare + vanShare + taxiShare + motoShare + bikeShare + emergencyShare));
  const kinds = {
    car: Math.round(target * carShare),
    taxi: Math.round(target * taxiShare),
    motorcycle: Math.round(target * motoShare),
    bike: Math.round(target * bikeShare),
    truck: Math.round(target * truckShare),
    van: Math.round(target * vanShare),
    emergency: Math.max(0, Math.round(target * emergencyShare)),
  };
  return { total: target, kinds };
}

const KIND_FOR_PURPOSE: Record<string, { colors: RGB[]; purpose: TrafficPurpose }> = {
  car: { colors: CAR_COLORS, purpose: 'commute' },
  taxi: { colors: [TAXI_COLOR], purpose: 'taxi' },
  motorcycle: { colors: MOTO_COLORS, purpose: 'commute' },
  bike: { colors: BIKE_COLORS, purpose: 'commute' },
  truck: { colors: TRUCK_COLORS, purpose: 'freight' },
  van: { colors: VAN_COLORS, purpose: 'freight' },
  emergency: { colors: [EMERGENCY_COLOR], purpose: 'emergency' },
};

function pickAnchor(
  rng: Rng,
  anchors: TripAnchor[],
  excludeNode: number = -1,
): TripAnchor | null {
  if (!anchors.length) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const a = rng.weighted(anchors, anchors.map((x) => x.weight));
    if (a.nodeId !== excludeNode || anchors.length === 1) return a;
  }
  return anchors[rng.int(0, anchors.length)];
}

function randomNodePair(graph: RoadGraph, rng: Rng, mask = MODE_CAR): [number, number] | null {
  const n = graph.nodes.length;
  if (n < 2) return null;
  let a = -1;
  let b = -1;
  for (let tries = 0; tries < 16 && (a < 0 || b < 0); tries++) {
    const cand = rng.int(0, n);
    if ((graph.nodes[cand].modeMask & mask) === 0) continue;
    if (a < 0) a = cand;
    else if (cand !== a) b = cand;
  }
  if (a < 0 || b < 0) return null;
  if (b < a) { const t = a; a = b; b = t; }
  return [a, b];
}

/**
 * Spawn one vehicle of the given kind. Returns true when an agent was created.
 */
export function spawnTrafficAgent(
  state: GameState,
  graph: RoadGraph,
  rt: TrafficRuntime,
  rng: Rng,
  src: TrafficDemandSource,
  kind: VehicleKind,
  totalMinutes: number,
): boolean {
  if (!graph || graph.edges.length === 0) return false;
  const maxAgents = maxAgentsOf(state);
  if (rt.agents.length >= maxAgents) return false;
  const spec = KIND_SPECS[kind];
  if (!spec) return false;
  const pathMode = kind === 'bike' ? 'bike' : 'car';
  const modeMask = kind === 'bike' ? MODE_CAR | MODE_BIKE : MODE_CAR;

  // Destination override for emergency trips: nearest node to an active accident.
  const accidents = state.traffic?.accidents ?? [];
  let destNode: number | null = null;
  if (kind === 'emergency' && accidents.length > 0) {
    const acc = accidents[rng.int(0, accidents.length)];
    let best = -1;
    let bestD = Infinity;
    for (const nd of graph.nodes) {
      if ((nd.modeMask & MODE_CAR) === 0) continue;
      const d = (nd.x - acc.x) * (nd.x - acc.x) + (nd.z - acc.z) * (nd.z - acc.z);
      if (d < bestD) { bestD = d; best = nd.id; }
    }
    if (best >= 0) destNode = best;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    let originNode = -1;
    let targetNode = destNode;

    const pickNodesFromAnchors = (): [number, number] | null => {
      let fromList: TripAnchor[] = src.resAnchors;
      let toList: TripAnchor[] = src.jobAnchors;
      const hour = (((totalMinutes % 1440) + 1440) % 1440) / 60;
      const pm = hour >= 15;
      if (kind === 'truck' || kind === 'van') {
        fromList = src.indAnchors.length ? src.indAnchors : src.jobAnchors;
        toList = src.comAnchors.length ? src.comAnchors : src.jobAnchors.length ? src.jobAnchors : src.indAnchors;
      } else if (kind === 'taxi') {
        fromList = src.hotelAnchors.length && rng.chance(0.35) ? src.hotelAnchors : src.comAnchors.length ? src.comAnchors : src.resAnchors;
        toList = pm ? src.resAnchors : src.jobAnchors.length ? src.jobAnchors : src.hotelAnchors;
      } else if (kind === 'emergency') {
        fromList = src.safetyAnchors.length ? src.safetyAnchors : src.jobAnchors;
        toList = src.jobAnchors.length ? src.jobAnchors : src.hotelAnchors;
      } else if (pm && rng.chance(0.62)) {
        fromList = src.jobAnchors.length ? src.jobAnchors : src.resAnchors;
        toList = src.resAnchors.length ? src.resAnchors : src.comAnchors;
      }
      if (!fromList.length || !toList.length) return null;
      const a = pickAnchor(rng, fromList);
      if (!a) return null;
      if (targetNode !== null) return [a.nodeId, targetNode];
      const b = pickAnchor(rng, toList, a.nodeId);
      if (!b) return null;
      return [a.nodeId, b.nodeId];
    };

    const pair = pickNodesFromAnchors();
    if (pair) {
      originNode = pair[0];
      targetNode = pair[1];
    } else {
      const rp = randomNodePair(graph, rng, modeMask);
      if (!rp) return false;
      originNode = rp[0];
      if (targetNode === null) targetNode = rp[1];
    }
    if (originNode < 0 || targetNode === null || targetNode < 0) return false;

    let path: number[] | null = null;
    if (originNode !== targetNode) {
      path = findPathSafe(graph, originNode, targetNode, pathMode);
    }
    if ((!path || path.length === 0) && attempt < 3) {
      if (destNode !== null && attempt < 2) continue;
      // Fallback: pick a different destination (unreachable, closed bridge, one-way roads ...).
      const alt = randomNodePair(graph, rng, modeMask);
      if (!alt) continue;
      originNode = alt[0];
      targetNode = alt[1];
      path = findPathSafe(graph, originNode, targetNode, pathMode);
    }
    if (!path || path.length === 0) continue;
    const firstEdge = graph.edges[path[0]];
    if (!firstEdge || (firstEdge.modeMask & modeMask) === 0) continue;
    const def = KIND_FOR_PURPOSE[kind] ?? KIND_FOR_PURPOSE.car;
    const color = def.colors[rng.int(0, def.colors.length)];
    const lane = rng.int(0, Math.max(1, firstEdge.lanesDir));
    const s0 = rng.range(0, Math.min(firstEdge.length * 0.5, 9));
    const vFree = Math.max(20, effectiveSpeedAt(firstEdge, s0) * spec.speedFactor);
    const agent: TrafficAgent = {
      id: `veh_${rt.nextId++}`,
      kind,
      purpose: def.purpose,
      edgeId: firstEdge.id,
      route: path,
      routeIdx: 0,
      s: s0,
      lane,
      speed: vFree * 0.55,
      vFree,
      len: spec.len,
      width: spec.width,
      height: spec.height,
      color,
      x: 0, y: 0, z: 0, heading: 0,
      braking: false,
      waiting: false,
      laneCooldown: 0.05,
      underground: false,
      ttlMinute: totalMinutes + 240,
    };
    placeAgent(firstEdge, agent, rt.scratch);
    rt.agents.push(agent);
    rt.totalSpawned++;
    if (rt.crossings.length > firstEdge.roadIndex) rt.crossings[firstEdge.roadIndex] += 1;
    return true;
  }
  return false;
}

function findPathSafe(graph: RoadGraph, from: number, to: number, mode: 'car' | 'bike' = 'car'): number[] | null {
  if (from === to) return null;
  return findPath(graph, from, to, mode);
}

function placeAgent(edge: GraphEdge, a: TrafficAgent, scratch: EdgePoint): void {
  edgePointAt(edge, a.s, a.lane, scratch);
  a.x = scratch.x;
  a.y = scratch.y;
  a.z = scratch.z;
  a.heading = scratch.heading;
  a.underground = edge.structureKind === 'tunnel';
}

/**
 * Pre-populate traffic on reset so the city is alive immediately (deterministic).
 */
export function prewarmTraffic(
  state: GameState,
  graph: RoadGraph | null,
  rt: TrafficRuntime,
  rng: Rng,
  src: TrafficDemandSource,
  totalMinutes: number,
): void {
  if (!graph || graph.edges.length === 0) return;
  const targets = computeTargets(state, src, totalMinutes);
  if (targets.total <= 0) return;
  const goal = Math.min(targets.total, 70, maxAgentsOf(state));
  const kinds: VehicleKind[] = ['car', 'car', 'car', 'motorcycle', 'car', 'taxi', 'bike', 'van', 'truck', 'car'];
  let created = 0;
  let tries = 0;
  while (created < goal && tries < goal * 4) {
    tries++;
    const kind = kinds[(rt.nextId + tries) % kinds.length];
    if (spawnTrafficAgent(state, graph, rt, rng, src, kind, totalMinutes)) created++;
  }
  ensureFlowArrays(graph, rt);
  updateCongestion(graph, rt, 1, state.traffic?.accidents ?? []);
}

/* ------------------------------------------------------------------ */
/* Congestion & structure flow                                         */
/* ------------------------------------------------------------------ */

function ensureFlowArrays(graph: RoadGraph, rt: TrafficRuntime): void {
  const R = graph.roadList.length;
  if (rt.flow.length !== R) rt.flow = new Float64Array(R);
  if (rt.crossings.length !== R) rt.crossings = new Float64Array(R);
  if (rt.tokens.length !== R) rt.tokens = new Float64Array(R).fill(1);
}

function updateCongestion(
  graph: RoadGraph,
  rt: TrafficRuntime,
  dtMin: number,
  accidents: TrafficAccident[],
): void {
  const infos = graph.roadList;
  const R = infos.length;
  const count = new Float64Array(R);
  const wait = new Float64Array(R);
  let accidentMask: Uint8Array | null = null;
  if (accidents.length > 0) {
    accidentMask = new Uint8Array(R);
    for (const acc of accidents) {
      const info = graph.roads.get(acc.roadId);
      if (info) accidentMask[info.index] = 1;
    }
  }
  for (let i = 0; i < rt.agents.length; i++) {
    const a = rt.agents[i];
    const e = graph.edges[a.edgeId];
    if (!e) continue;
    count[e.roadIndex] += 1;
    if (a.waiting) wait[e.roadIndex] += 1;
  }
  const hasFlow = rt.flow.length === R;
  const k = dtMin <= 0 ? 1 : clamp(dtMin * 2.2, 0.06, 1);
  for (let r = 0; r < R; r++) {
    const info = infos[r];
    const n = count[r];
    let target = 0;
    if (n > 0) {
      const density = clamp(n / Math.max(1, info.capacity), 0, 1.2);
      const waitShare = wait[r] / n;
      target = clamp(density, 0, 1) * (1 + 0.35 * waitShare) + 0.16 * waitShare;
      if (density > 1) target += (density - 1) * 0.4;
    }
    // Structure bottleneck: throughput capped at the design flow (vehicles/hour).
    if (info.isStructure && info.designFlowPerHour > 0 && hasFlow && rt.flow[r] > 0) {
      const ratio = (rt.flow[r] * 60) / info.designFlowPerHour;
      if (ratio > 0.7) target = Math.max(target, clamp(0.45 + (ratio - 0.7) * 1.2, 0, 1));
    }
    if (accidentMask && accidentMask[r]) target = Math.max(target, 0.62);
    target = clamp(target, 0, 1);
    const prev = rt.congestionByRoad.get(info.roadId) ?? 0;
    const next = prev + (target - prev) * k;
    rt.congestionByRoad.set(info.roadId, next);
  }
}

/* ------------------------------------------------------------------ */
/* Movement                                                            */
/* ------------------------------------------------------------------ */

function turnAngleBetween(e1: GraphEdge, e2: GraphEdge): number {
  const s1 = e1.samples;
  const s2 = e2.samples;
  if (!s1 || !s2 || s1.length === 0 || s2.length === 0) return 0;
  const a = s1[s1.length - 1];
  const b = s2[0];
  return Math.acos(clamp(a.tx * b.tx + a.tz * b.tz, -1, 1));
}

/** Speed cap (m/min) for taking a turn of `angle` radians onto an edge with `edgeSpeed`. */
function turnSpeedCap(angle: number, edgeSpeed: number, spec: KindSpec): number {
  const f = clamp(1 - 0.8 * (angle / (Math.PI / 2)), 0.2, 1);
  return Math.max(130, edgeSpeed * spec.speedFactor * f);
}

/** Right of way at merges: faster, wider approaches win. */
function priorityOf(e: GraphEdge): number {
  return e.speedLimit * e.lanesDir;
}

function isExit(from: GraphEdge, to: GraphEdge): boolean {
  return to.isRamp && priorityOf(to) < priorityOf(from);
}

/** Re-plan vehicles whose remaining route crosses a newly closed road; drop those with no way round. */
export function rerouteBlocked(graph: RoadGraph, rt: TrafficRuntime): void {
  const blocked = (id: number): boolean => graph.roadList[graph.edges[id].roadIndex].blocked;
  rt.agents = rt.agents.filter((a) => {
    const edge = graph.edges[a.edgeId];
    if (!edge || blocked(edge.id)) return false;
    if (!a.route.slice(a.routeIdx + 1).some(blocked)) return true;
    const dest = graph.edges[a.route[a.route.length - 1]].to;
    const rest = findPath(graph, edge.to, dest, a.kind === 'bike' ? 'bike' : 'car');
    if (!rest) return false;
    a.route = [edge.id, ...rest];
    a.routeIdx = 0;
    return true;
  });
}

function moveAgents(
  graph: RoadGraph,
  rt: TrafficRuntime,
  dt: number,
  accidents: TrafficAccident[],
): void {
  const agents = rt.agents;
  const n = agents.length;
  if (n === 0) return;
  ensureFlowArrays(graph, rt);

  // Sort by (edgeId, lane, s) so each lane's vehicles are ordered by position.
  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((ia, ib) => {
    const a = agents[ia];
    const b = agents[ib];
    if (a.edgeId !== b.edgeId) return a.edgeId - b.edgeId;
    if (a.lane !== b.lane) return a.lane - b.lane;
    return a.s - b.s;
  });
  const leaderOf = new Int32Array(n).fill(-1);
  const laneGroups = new Map<number, number[]>();
  for (let k = 0; k < n; k++) {
    const ia = order[k];
    const a = agents[ia];
    const key = a.edgeId * 32 + a.lane;
    let g = laneGroups.get(key);
    if (!g) { g = []; laneGroups.set(key, g); }
    g.push(ia);
    if (k > 0) {
      const ib = order[k - 1];
      const b = agents[ib];
      if (a.edgeId === b.edgeId && a.lane === b.lane) leaderOf[ib] = ia;
    }
  }
  const laneKey = (edgeId: number, lane: number): number => edgeId * 32 + lane;
  const findAheadPos = (g: number[], s: number): number => {
    let lo = 0;
    let hi = g.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (agents[g[mid]].s <= s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const scratch = rt.scratch;
  const list = graph.roadList;

  for (let i = 0; i < n; i++) {
    const a = agents[i];
    let edge = graph.edges[a.edgeId];
    const mask = a.kind === 'bike' ? MODE_BIKE : MODE_CAR;
    if (!edge || (edge.modeMask & mask) === 0) {
      a.ttlMinute = -1;
      continue;
    }
    const info0 = list[edge.roadIndex];
    if (info0 && info0.blocked) {
      // Road / bridge closed while the vehicle is on it: it cannot proceed.
      a.ttlMinute = -1;
      continue;
    }
    const spec = KIND_SPECS[a.kind] ?? KIND_SPECS.car;
    const congestion = rt.congestionByRoad.get(edge.roadId) ?? 0;
    let v0 = effectiveSpeedAt(edge, a.s) * spec.speedFactor;
    const congFactor = a.kind === 'emergency' ? 1 - 0.35 * Math.pow(congestion, 1.2) : 1 - 0.72 * Math.pow(congestion, 1.25);
    v0 *= congFactor * (info0?.speedFactor ?? 1);

    // Accident slowdown near the incident.
    if (accidents.length > 0) {
      for (let k = 0; k < accidents.length; k++) {
        const acc = accidents[k];
        const dx = a.x - acc.x;
        const dz = a.z - acc.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 45 * 45) {
          v0 *= d2 < 18 * 18 ? 0.3 : 0.55;
          break;
        }
      }
    }
    if (v0 < 8) v0 = 8;

    // Next edge along the route (for signal checks and edge transitions).
    let nextEdge: GraphEdge | null = null;
    if (a.routeIdx + 1 < a.route.length) {
      const ne = graph.edges[a.route[a.routeIdx + 1]];
      if (ne && ne.from === edge.to && (ne.modeMask & mask) !== 0) nextEdge = ne;
      else {
        // Route broken (e.g. graph changed) — truncate to this edge.
        a.route.length = a.routeIdx + 1;
      }
    }
    const node = graph.nodes[edge.to];
    let red = false;
    if (nextEdge && node && node.signalised && nextEdge.signalGroup !== node.signalPhase) red = true;

    // ---- lane changing on multi-lane roads --------------------------
    if (dt > 0) a.laneCooldown -= dt;
    let leaderIdx = leaderOf[i];
    let gap = Infinity;
    let leaderSpeed = 0;
    if (leaderIdx >= 0) {
      const leader = agents[leaderIdx];
      if (leader.edgeId === a.edgeId && leader.lane === a.lane) {
        gap = leader.s - a.s - (leader.len + a.len) * 0.5;
        leaderSpeed = leader.speed;
      } else leaderIdx = -1;
    }
    if (a.laneCooldown <= 0 && edge.lanesDir > 1 && a.s < edge.length - 14 && a.speed > 6) {
      const blockedAhead = gap < 34 && (leaderSpeed < a.speed * 0.8 || gap < 7);
      if (blockedAhead) {
        for (let t = 0; t < 2; t++) {
          const target = t === 0 ? a.lane + 1 : a.lane - 1;
          if (target < 0 || target >= edge.lanesDir) continue;
          const tg = laneGroups.get(laneKey(edge.id, target));
          let aheadIdx = -1;
          let behindIdx = -1;
          let pos = 0;
          if (tg && tg.length > 0) {
            pos = findAheadPos(tg, a.s);
            if (pos < tg.length) aheadIdx = tg[pos];
            if (pos > 0) behindIdx = tg[pos - 1];
          }
          const ahead = aheadIdx >= 0 ? agents[aheadIdx] : null;
          const behind = behindIdx >= 0 ? agents[behindIdx] : null;
          const gapA = ahead ? ahead.s - a.s - (ahead.len + a.len) * 0.5 : Infinity;
          const gapB = behind ? a.s - behind.s - (behind.len + a.len) * 0.5 : Infinity;
          const needA = Math.max(8, a.speed * 0.045);
          const needB = 6 + Math.max(0, (behind ? behind.speed : 0) - a.speed) * 0.06;
          const speedOk = !ahead || ahead.speed >= a.speed * 0.72 || gapA > 35;
          if (gapA > needA && gapB > needB && speedOk) {
            // Move from the old lane group to the new one (keeps ordering for later checks).
            const og = laneGroups.get(laneKey(edge.id, a.lane));
            if (og) {
              const at = og.indexOf(i);
              if (at >= 0) og.splice(at, 1);
            }
            a.lane = target;
            if (tg) tg.splice(pos, 0, i);
            a.laneCooldown = 0.07 + (Math.abs(a.routeIdx) % 3) * 0.015;
            leaderIdx = aheadIdx;
            gap = gapA;
            leaderSpeed = ahead ? ahead.speed : 0;
            break;
          }
        }
      }
    }

    // ---- move to the outer (kerb) lane ahead of an exit ramp ---------
    if (a.laneCooldown <= 0 && nextEdge && a.lane < edge.lanesDir - 1 && nextEdge.roadIndex !== edge.roadIndex && edge.length - a.s < 150 && isExit(edge, nextEdge)) {
      const tg = laneGroups.get(laneKey(edge.id, a.lane + 1));
      const pos = tg ? findAheadPos(tg, a.s) : 0;
      const ahead = tg && pos < tg.length ? agents[tg[pos]] : null;
      const behind = tg && pos > 0 ? agents[tg[pos - 1]] : null;
      if ((!ahead || ahead.s - a.s - (ahead.len + a.len) * 0.5 > 5) && (!behind || a.s - behind.s - (behind.len + a.len) * 0.5 > 6)) {
        const og = laneGroups.get(laneKey(edge.id, a.lane));
        const at = og ? og.indexOf(i) : -1;
        if (og && at >= 0) og.splice(at, 1);
        a.lane++;
        tg?.splice(pos, 0, i);
        a.laneCooldown = 0.08;
        leaderIdx = ahead && tg ? tg[pos + 1] : -1;
        gap = ahead ? ahead.s - a.s - (ahead.len + a.len) * 0.5 : Infinity;
        leaderSpeed = ahead ? ahead.speed : 0;
      }
    }

    // ---- yield / gap acceptance at unsignalised junctions & ramp merges
    let yieldStop = false;
    if (nextEdge && !red && node && !node.signalised && dt > 0) {
      const toEnd = edge.length - a.s;
      if (toEnd < 60 + a.speed * dt + spec.accel * dt * dt) {
        const targetLane = Math.min(a.lane, nextEdge.lanesDir - 1);
        const tg = laneGroups.get(laneKey(nextEdge.id, targetLane));
        if (tg && tg.length > 0) {
          const required = 3 + Math.max(0, a.speed) * 0.04;
          const mouthBlock = (a.len + 6) * 0.5 + 1.2;
          for (let jj = 0; jj < tg.length; jj++) {
            const j = tg[jj];
            if (j === i) continue;
            const b = agents[j];
            if (b.edgeId !== nextEdge.id) continue;
            const bs = b.s;
            const clear = bs - (b.len + a.len) * 0.5;
            if (clear >= required) break; // sorted by s: everything further is clear too
            let blocking = false;
            if (bs < mouthBlock + b.len * 0.0) blocking = true; // mouth physically occupied
            else if (b.speed > 3) blocking = true; // moving through traffic has priority
            else if (j < i) blocking = true; // stopped conflict: lower index wins (no deadlock)
            if (blocking) { yieldStop = true; break; }
          }
        }
      }
    }
    // How far this vehicle could get in this sub-step; gates must look at least that far ahead.
    const reach = (a.speed + spec.accel * dt) * dt;
    // Merging from a minor road / ramp: give way to through traffic about to use the same exit edge.
    if (!yieldStop && !red && nextEdge && node && !node.signalised && edge.length - a.s < 30 + reach) {
      const incoming = graph.inEdges[edge.to];
      for (let k = 0; k < incoming.length && !yieldStop; k++) {
        const other = graph.edges[incoming[k]];
        if (other.roadIndex === edge.roadIndex || other.from === nextEdge.to || priorityOf(other) <= priorityOf(edge)) continue;
        for (let lane = 0; lane < other.lanesDir && !yieldStop; lane++) {
          const g = laneGroups.get(laneKey(other.id, lane));
          if (!g || g.length === 0) continue;
          const b = agents[g[g.length - 1]];
          if (b.edgeId === other.id && b.speed > 3 && other.length - b.s < Math.max(14, b.speed * 0.035)) yieldStop = true;
        }
      }
    }
    // Structure bottleneck: a bridge / tunnel only admits its design flow.
    if (nextEdge && nextEdge.roadIndex !== edge.roadIndex && nextEdge.isStructure && edge.length - a.s < 8 + reach && rt.tokens[nextEdge.roadIndex] < 1) yieldStop = true;
    let mustStop = red || yieldStop;

    // Signal stop line / yield line as virtual leader.
    const stopLineS = edge.length - 0.5;
    let stopLineActive = false;
    if (mustStop) {
      const sg = stopLineS - a.s - a.len * 0.5;
      if (sg < gap) {
        gap = sg;
        leaderSpeed = 0;
        stopLineActive = true;
      }
    }

    // Desired speed from gap + free-flow.
    let limit = v0;
    const minGap = 1.1;
    if (gap !== Infinity) {
      if (gap <= 0.35) limit = 0;
      else if (stopLineActive) {
        // Approaching a stop line: brake smoothly to stop at the line.
        const kin = Math.sqrt(leaderSpeed * leaderSpeed + 2 * spec.brake * Math.max(0, gap - 0.5));
        if (kin < limit) limit = kin;
      } else {
        const safe = minGap + Math.max(0, a.speed) * 0.024;
        if (gap < safe) {
          limit = Math.min(limit, leaderSpeed * clamp((gap - 0.35) / Math.max(0.4, safe - 0.35), 0, 1));
        }
        const kin = Math.sqrt(leaderSpeed * leaderSpeed + 2 * spec.brake * Math.max(0, gap - 0.6));
        if (kin < limit) limit = kin;
      }
    }
    limit = Math.max(0, limit);

    // Integrate speed.
    let braking = false;
    if (limit < a.speed) {
      a.speed = Math.max(limit, a.speed - spec.brake * dt);
      braking = true;
    } else {
      a.speed = Math.min(limit, a.speed + spec.accel * dt);
    }
    if (a.speed < 0.01) a.speed = 0;
    const wasWaiting = a.waiting;
    a.waiting = a.speed < 1.5 && limit < 4;
    a.braking = braking || (a.speed < 1.5 && v0 > 20 && wasWaiting);
    if (a.waiting && gap > 2.5 && mustStop) a.braking = true;

    // Move along edge(s).
    let remaining = a.speed * dt;
    let guard = 0;
    let arrived = false;
    while (remaining > 0 && guard++ < 24) {
      edge = graph.edges[a.edgeId];
      if (!edge) { arrived = true; break; }
      if (nextEdge && mustStop && remaining > 0) {
        const stopS = edge.length - 0.5;
        if (a.s + remaining >= stopS) {
          a.s = Math.max(a.s, stopS);
          remaining = 0;
          a.speed = 0;
          a.waiting = true;
          a.braking = true;
          break;
        }
      }
      const toEnd = edge.length - a.s;
      if (remaining < toEnd) {
        a.s += remaining;
        remaining = 0;
        break;
      }
      remaining -= toEnd;
      if (!nextEdge) {
        arrived = true;
        break;
      }
      const prevEdge = edge;
      const angle = turnAngleBetween(prevEdge, nextEdge);
      // Transition to next edge.
      a.routeIdx++;
      a.edgeId = nextEdge.id;
      a.s = 0;
      edge = nextEdge;
      if (a.lane >= edge.lanesDir) a.lane = Math.max(0, edge.lanesDir - 1);
      const cap = turnSpeedCap(angle, effectiveSpeedAt(edge, 0), spec);
      if (a.speed > cap) a.speed = cap;
      a.vFree = edge.speedLimit * spec.speedFactor;
      if (a.laneCooldown < 0.08) a.laneCooldown = 0.08;
      // Count entries into a new road (structure load / flow measurement).
      if (prevEdge.roadIndex !== edge.roadIndex) {
        rt.crossings[edge.roadIndex] += 1;
        if (edge.isStructure) rt.tokens[edge.roadIndex] -= 1;
      }
      // Recompute next edge / stop requirement for subsequent loop iterations.
      nextEdge = null;
      red = false;
      let newNext: GraphEdge | null = null;
      if (a.routeIdx + 1 < a.route.length) {
        const ne = graph.edges[a.route[a.routeIdx + 1]];
        if (ne && ne.from === edge.to && (ne.modeMask & mask) !== 0) newNext = ne;
        else a.route.length = a.routeIdx + 1;
      }
      nextEdge = newNext;
      if (nextEdge) {
        const nd = graph.nodes[edge.to];
        if (nd && nd.signalised && nextEdge.signalGroup !== nd.signalPhase) red = true;
      }
      mustStop = red; // yielding is re-evaluated next tick for the new edge
    }
    if (arrived) {
      a.ttlMinute = -1;
      continue;
    }
    const cur = graph.edges[a.edgeId];
    if (!cur) { a.ttlMinute = -1; continue; }
    placeAgent(cur, a, scratch);
  }

  // Remove arrived/invalid vehicles.
  let hasDead = false;
  for (let i = 0; i < agents.length; i++) if (agents[i].ttlMinute < 0) { hasDead = true; break; }
  if (hasDead) {
    let w = 0;
    for (let i = 0; i < agents.length; i++) {
      if (agents[i].ttlMinute >= 0) agents[w++] = agents[i];
    }
    agents.length = w;
  }
}

/* ------------------------------------------------------------------ */
/* Accidents                                                           */
/* ------------------------------------------------------------------ */

function updateAccidents(
  state: GameState,
  graph: RoadGraph,
  rt: TrafficRuntime,
  rng: Rng,
  totalMinutes: number,
  dt: number,
  notify: (text: string, kind?: NotificationKind) => void,
): void {
  const existing = Array.isArray(state.traffic?.accidents) ? state.traffic.accidents : [];
  const alive: TrafficAccident[] = [];
  for (const acc of existing) {
    if (acc && acc.untilMinute > totalMinutes) alive.push(acc);
  }
  state.traffic.accidents = alive;

  if (dt <= 0 || rt.agents.length < 18 || alive.length >= 6) return;
  if (totalMinutes - rt.lastAccidentMinute < 25) return;
  const rain = finiteOr(state.weather?.precipitation, 0) > 0.3 || state.weather?.kind === 'storm' ? 1.7 : 1;
  const nightFactor = isNightLightsOn(state) ? 1.25 : 1;
  const baseP = 0.0016 * Math.pow(clamp(rt.congestionIndex, 0, 1), 1.5) * rain * nightFactor * dt;
  if (baseP <= 0) return;

  // Pick a vehicle on a congested road to be the incident.
  let chosen: TrafficAgent | null = null;
  for (let tries = 0; tries < 14; tries++) {
    const cand = rt.agents[rng.int(0, rt.agents.length)];
    if (!cand) continue;
    const c = rt.congestionByRoad.get(graph.edges[cand.edgeId]?.roadId ?? '') ?? 0;
    if (c > 0.28) { chosen = cand; break; }
  }
  if (!chosen) return;
  const roadId = graph.edges[chosen.edgeId]?.roadId;
  if (!roadId) return;
  const info = graph.roads.get(roadId);
  // Accidents are more likely on structures in poor condition / with warnings.
  const risk = info ? info.riskFactor : 1;
  if (!rng.chance(baseP * risk)) return;
  const roadName = info?.spec.name ?? 'road';
  const accident: TrafficAccident = {
    id: `acc_${Math.round(totalMinutes)}_${rt.nextId}`,
    x: roundTo(chosen.x, 2),
    z: roundTo(chosen.z, 2),
    roadId,
    untilMinute: totalMinutes + rng.range(8, 22),
  };
  alive.push(accident);
  // Remove the crashed vehicle.
  const idx = rt.agents.indexOf(chosen);
  if (idx >= 0) rt.agents.splice(idx, 1);
  rt.lastAccidentMinute = totalMinutes;
  if (totalMinutes - rt.lastNotifyMinute > 30) {
    rt.lastNotifyMinute = totalMinutes;
    notify(`Traffic accident on ${roadName} — expect delays for a while.`, 'warning');
  }
}

/* ------------------------------------------------------------------ */
/* Tick                                                               */
/* ------------------------------------------------------------------ */

export interface TrafficTickDeps {
  graph: RoadGraph | null;
  source: TrafficDemandSource;
  notify: (text: string, kind?: NotificationKind) => void;
  /** Number of transit vehicles (bus/tram/taxi) counted in totalVehicles. */
  transitSurfaceVehicles: number;
}

export function trafficTick(
  state: GameState,
  rt: TrafficRuntime,
  rng: Rng,
  dtMin: number,
  totalMinutes: number,
  deps: TrafficTickDeps,
): void {
  const graph = deps.graph;
  const traffic = state.traffic;
  if (!graph || graph.edges.length === 0) {
    rt.agents.length = 0;
    rt.congestionByRoad.clear();
    rt.averageSpeed = 0;
    rt.congestionIndex = 0;
    traffic.totalVehicles = 0;
    traffic.averageSpeed = 0;
    traffic.congestionIndex = 0;
    traffic.roadCongestion = {};
    if (traffic.accidents.length > 0) traffic.accidents = [];
    return;
  }

  const list = graph.roadList;
  ensureFlowArrays(graph, rt);

  // Validate agents against the current graph (ids may be stale after a rebuild, though
  // index.ts clears agents on graph rebuild as well).
  if (rt.agents.length > 0) {
    const edges = graph.edges;
    let w = 0;
    for (let i = 0; i < rt.agents.length; i++) {
      const a = rt.agents[i];
      const e = edges[a.edgeId];
      if (!e) continue;
      // Route must still be valid on the graph.
      let ok = true;
      for (let k = a.routeIdx; k < Math.min(a.route.length, a.routeIdx + 2); k++) {
        const re = edges[a.route[k]];
        if (!re) { ok = false; break; }
      }
      if (!ok) {
        a.route.length = a.routeIdx + 1;
      }
      if (a.routeIdx < a.route.length) a.route[a.routeIdx] = a.edgeId;
      if (a.ttlMinute >= totalMinutes) rt.agents[w++] = a;
    }
    rt.agents.length = w;
  }

  if (dtMin > 0) {
    const steps = Math.min(8, Math.max(1, Math.ceil(dtMin / 0.2)));
    const subDt = dtMin / steps;
    for (let k = 0; k < steps; k++) {
      updateSignals(graph, subDt);
      for (let r = 0; r < list.length; r++) {
        if (list[r].isStructure) rt.tokens[r] = Math.min(2, rt.tokens[r] + (list[r].designFlowPerHour / 60) * subDt);
      }
      updateCongestion(graph, rt, subDt, state.traffic.accidents);
      moveAgents(graph, rt, subDt, state.traffic.accidents);
    }
    // Accident lifecycle + possible new incident.
    updateAccidents(state, graph, rt, rng, totalMinutes, dtMin, deps.notify);

    // Structure flow EWMA (veh/min): crossings counted this tick / dt, ~2 min time constant.
    const kf = clamp(dtMin / 2, 0.03, 1);
    const R = list.length;
    for (let r = 0; r < R; r++) {
      const c = rt.crossings[r];
      if (c > 0 || rt.flow[r] > 0) {
        const inst = c / dtMin;
        rt.flow[r] += (inst - rt.flow[r]) * kf;
        if (rt.flow[r] < 0.002) rt.flow[r] = 0;
      }
      rt.crossings[r] = 0;
    }

    // Spawn toward the demand target. The arrival rate is high on short road
    // networks, so scale spawns with the target itself rather than a fixed trickle.
    const targets = computeTargets(state, deps.source, totalMinutes);
    const share = Math.max(0, rt.congestionIndex);
    const desiredRate = targets.total * clamp(0.35 + 0.5 * share, 0.35, 1.3);
    rt.spawnCarry += dtMin * desiredRate;
    if (rt.spawnCarry > 80) rt.spawnCarry = 80;
    const counts: Record<string, number> = { car: 0, taxi: 0, motorcycle: 0, bike: 0, truck: 0, van: 0, emergency: 0 };
    for (const a of rt.agents) if (a.kind in counts) counts[a.kind] += 1;
    let guard = 0;
    while (rt.spawnCarry >= 1 && guard++ < 64) {
      rt.spawnCarry -= 1;
      // Choose the kind with the largest relative deficit.
      let bestKind: VehicleKind | null = null;
      let bestDeficit = 0;
      for (const k of Object.keys(targets.kinds) as (keyof SpawnTargets['kinds'])[]) {
        const deficit = targets.kinds[k] - counts[k];
        // Weight emergency/taxi slightly lower so rare kinds still appear when wanted.
        const score = k === 'emergency' ? deficit * 4 : deficit;
        if (deficit > 0.5 && score > bestDeficit) {
          bestDeficit = score;
          bestKind = k;
        }
      }
      if (!bestKind) break;
      if (spawnTrafficAgent(state, graph, rt, rng, deps.source, bestKind, totalMinutes)) {
        counts[bestKind] += 1;
        continue;
      }
      if (bestKind !== 'car') {
        if (spawnTrafficAgent(state, graph, rt, rng, deps.source, 'car', totalMinutes)) {
          counts.car += 1;
          continue;
        }
      }
      break;
    }
  }

  // Final congestion, congestion values & stats (snap smoothed values to current target).
  updateCongestion(graph, rt, 0, state.traffic.accidents);

  const roadCongestion: Record<string, number> = {};
  let weightedCong = 0;
  let totalLen = 0;
  for (const info of list) {
    const c = info.blocked ? 0 : clamp(rt.congestionByRoad.get(info.roadId) ?? 0, 0, 1);
    roadCongestion[info.roadId] = roundTo(c, 3);
    weightedCong += c * info.length;
    totalLen += info.length;
  }
  let sumSpeed = 0;
  let sumFree = 0;
  for (const a of rt.agents) {
    sumSpeed += a.speed;
    const e = graph.edges[a.edgeId];
    if (e) sumFree += e.speedLimit * (KIND_SPECS[a.kind]?.speedFactor ?? 1);
  }
  const avgSpeedM = rt.agents.length > 0 ? sumSpeed / rt.agents.length : 0;
  const meanFree = rt.agents.length > 0 ? sumFree / rt.agents.length : 0;
  const roadPart = totalLen > 0 ? weightedCong / totalLen : 0;
  const speedPart = meanFree > 0 ? clamp(1 - avgSpeedM / meanFree, 0, 1) : 0;
  const congestionIndex = rt.agents.length > 0 ? clamp(0.45 * roadPart + 0.55 * speedPart, 0, 1) : 0;

  rt.averageSpeed = avgSpeedM * 0.06; // m/min -> km/h
  rt.congestionIndex = congestionIndex;
  traffic.totalVehicles = rt.agents.length + Math.max(0, Math.round(deps.transitSurfaceVehicles));
  traffic.averageSpeed = roundTo(rt.averageSpeed, 2);
  traffic.congestionIndex = roundTo(congestionIndex, 4);
  traffic.roadCongestion = roadCongestion;
}

/* ------------------------------------------------------------------ */
/* Rendering helpers                                                   */
/* ------------------------------------------------------------------ */

/** Deterministic even thinning of a list to at most max items. */
export function thinEvenly<T>(items: T[], max: number): T[] {
  if (max <= 0 || items.length === 0) return [];
  if (items.length <= max) return items.slice();
  const out = new Array<T>(max);
  for (let i = 0; i < max; i++) {
    out[i] = items[Math.min(items.length - 1, Math.floor(((i + 0.5) * items.length) / max))];
  }
  return out;
}

export function trafficRenderAgents(
  rt: TrafficRuntime,
  maxCount: number,
  lightsOn: boolean,
): RenderVehicle[] {
  const picked = thinEvenly(rt.agents, maxCount);
  const out = new Array<RenderVehicle>(picked.length);
  for (let i = 0; i < picked.length; i++) {
    const a = picked[i];
    out[i] = {
      id: a.id,
      kind: a.kind,
      x: a.x,
      y: a.y,
      z: a.z,
      heading: a.heading,
      color: a.color,
      length: a.len,
      width: a.width,
      height: a.height,
      braking: a.braking,
      nightLights: lightsOn || a.kind === 'emergency',
      underground: a.underground,
    };
  }
  return out;
}

/** Deterministic ambient offset helper for pedestrians (not used by traffic, kept here for reuse). */
export function orbitOffset(key: string, timeMin: number, baseR: number, speed = 0.04): { dx: number; dz: number } {
  const h1 = hash01(key + ':a');
  const h2 = hash01(key + ':b');
  const ang = h1 * Math.PI * 2 + timeMin * speed * (0.5 + h2);
  const r = baseR * (0.55 + 0.45 * h2);
  return { dx: Math.cos(ang) * r, dz: Math.sin(ang) * r };
}
