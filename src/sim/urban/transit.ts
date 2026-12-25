/**
 * Public transport simulation: stops snapped to roads, routes looping over the
 * road graph, vehicles matching route.vehicleCount with dwell/board/alight,
 * commuter/tourist demand, rolling 30-day ridership/revenue, monthly costs,
 * coverage, and airport/port/freight throughput.
 */
import { clamp } from '../../core/geometry';
import type {
  BuildingTemplate,
  GameState,
  RenderVehicle,
  RouteMode,
  TransitFacilityKind,
  TransitMode,
  TransitModeStats,
  TransitVehicle,
  TransportStop,
} from '../../core/types';
import {
  edgePointAt,
  findPath,
  nearestEdges,
  nearestNode,
  type EdgePoint,
  type GraphEdge,
  type GraphNode,
  type RoadGraph,
} from './roadGraph';
import { finiteOr, roundTo } from './rng';
import type { CitizenRuntime } from './citizens';
import type { TripAnchor } from './shared';
import { KIND_SPECS, thinEvenly } from './traffic';
import { nearestRoad, sampleRoad3D } from './world';

export const ALL_MODES: TransitMode[] = ['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'];
export const ROUTE_MODES: RouteMode[] = ['bus', 'tram', 'metro', 'train', 'taxi'];

export const MODE_CAPACITY: Record<RouteMode, number> = { bus: 45, tram: 110, metro: 320, train: 480, taxi: 4 };
const MODE_SPEED_KMH: Record<RouteMode, number> = { bus: 24, tram: 26, metro: 40, train: 58, taxi: 36 };
const MODE_DWELL_MIN: Record<RouteMode, number> = { bus: 0.35, tram: 0.3, metro: 0.25, train: 0.6, taxi: 0.1 };
const MODE_DEMAND: Record<RouteMode, number> = { bus: 0.55, tram: 0.5, metro: 0.7, train: 0.65, taxi: 0.25 };
const MODE_COST_PER_VEHICLE: Record<RouteMode, number> = { bus: 0.06, tram: 0.08, metro: 0.35, train: 0.6, taxi: 0.03 };
const DEFAULT_FARES: Record<TransitMode, number> = { bus: 18, tram: 22, metro: 28, train: 45, taxi: 140, air: 4200, ship: 900 };
const KMH_TO_MMIN = 1000 / 60;
const LEG_SPACING = 6;
const WAITING_CAP = 400;
const ROUTE_VEHICLE_CAP = 60;
const GLOBAL_VEHICLE_CAP = 260;
const STOP_RADIUS = 560;

/* ------------------------------------------------------------------ */
/* Runtime types                                                       */
/* ------------------------------------------------------------------ */

export interface StopRuntime {
  stop: TransportStop;
  x: number;
  y: number;
  z: number;
  nodeId: number;
  roadId: string | null;
  weight: number;
}

export interface RouteStopRuntime {
  stopId: string;
  x: number;
  y: number;
  z: number;
  nodeId: number;
  roadId: string | null;
}

interface PolyPoint {
  x: number;
  y: number;
  z: number;
  heading: number;
  dist: number;
  roadId: string | null;
  /** True while on a tunnel / underground corridor edge. */
  underground?: boolean;
}

/** Route modes that can run on rail/metro/tram corridors (Expansion 01). */
const RAIL_PATH_MODE: Partial<Record<RouteMode, 'metro' | 'tram' | 'train'>> = {
  metro: 'metro',
  tram: 'tram',
  train: 'train',
};

export interface VehicleRuntime {
  id: string;
  routeId: string;
  mode: RouteMode;
  color: [number, number, number];
  capacity: number;
  passengers: number;
  s: number;
  speed: number; // m/min (current, for TransitVehicle.speed reporting)
  dwellLeft: number;
  nextStop: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  roadId: string | null;
  underground: boolean;
}

export interface RouteRuntime {
  routeId: string;
  mode: RouteMode;
  signature: string;
  stops: RouteStopRuntime[];
  poly: PolyPoint[];
  stopS: number[];
  loopLen: number;
  vehicles: VehicleRuntime[];
}

export interface TransitRuntime {
  routes: Map<string, RouteRuntime>;
  routeList: RouteRuntime[];
  routeSig: string;
  stopSig: string;
  stopCache: Map<string, StopRuntime>;
  stopModes: Map<string, RouteMode[]>;
  stopDemandVersion: number;
  waiting: Map<string, number>;
  passengerRing: Record<TransitMode, Float64Array>;
  revenueRing: Record<TransitMode, Float64Array>;
  day: number;
  coverage: Record<TransitMode, number>;
  surfaceVehicles: number;
  transitUse: number;
  airportPassengers: number;
  portCargo: number;
  freightTons: number;
  facilityRefreshMinute: number;
  lastState: GameState | null;
}

function emptyRings(): Record<TransitMode, Float64Array> {
  const out = {} as Record<TransitMode, Float64Array>;
  for (const m of ALL_MODES) out[m] = new Float64Array(30);
  return out;
}

function emptyCoverage(): Record<TransitMode, number> {
  const out = {} as Record<TransitMode, number>;
  for (const m of ALL_MODES) out[m] = 0;
  return out;
}

export function createTransitRuntime(): TransitRuntime {
  return {
    routes: new Map(),
    routeList: [],
    routeSig: '',
    stopSig: '',
    stopCache: new Map(),
    stopModes: new Map(),
    stopDemandVersion: -1,
    waiting: new Map(),
    passengerRing: emptyRings(),
    revenueRing: emptyRings(),
    day: -1,
    coverage: emptyCoverage(),
    surfaceVehicles: 0,
    transitUse: 0,
    airportPassengers: 0,
    portCargo: 0,
    freightTons: 0,
    facilityRefreshMinute: -1e9,
    lastState: null,
  };
}

export function resetTransitRuntime(rt: TransitRuntime): void {
  rt.routes.clear();
  rt.routeList = [];
  rt.routeSig = '';
  rt.stopSig = '';
  rt.stopCache.clear();
  rt.stopModes.clear();
  rt.stopDemandVersion = -1;
  rt.waiting.clear();
  rt.passengerRing = emptyRings();
  rt.revenueRing = emptyRings();
  rt.day = -1;
  rt.coverage = emptyCoverage();
  rt.surfaceVehicles = 0;
  rt.transitUse = 0;
  rt.airportPassengers = 0;
  rt.portCargo = 0;
  rt.freightTons = 0;
  rt.facilityRefreshMinute = -1e9;
  rt.lastState = null;
}

export function softResetTransitRuntime(rt: TransitRuntime): void {
  rt.routes.clear();
  rt.routeList = [];
  rt.routeSig = '';
  rt.stopSig = '';
  rt.stopCache.clear();
  rt.stopModes.clear();
  rt.stopDemandVersion = -1;
  rt.waiting.clear();
  rt.passengerRing = emptyRings();
  rt.revenueRing = emptyRings();
  rt.day = -1;
  rt.coverage = emptyCoverage();
  rt.surfaceVehicles = 0;
  rt.transitUse = 0;
  rt.airportPassengers = 0;
  rt.portCargo = 0;
  rt.freightTons = 0;
  rt.facilityRefreshMinute = -1e9;
  rt.lastState = null;
}

/* ------------------------------------------------------------------ */
/* Stop snapping (exported from urban index)                           */
/* ------------------------------------------------------------------ */

/**
 * Snap a proposed stop coordinate to the nearest road within maxDist (metres).
 * Returns null when no road is close enough.
 */
export function snapStopToRoad(
  state: GameState,
  x: number,
  z: number,
  maxDist = 35,
): { x: number; z: number; roadId: string; t: number } | null {
  if (!state || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  const hit = nearestRoad(state, x, z, maxDist);
  if (hit) return { x: hit.x, z: hit.z, roadId: hit.roadId, t: hit.t };
  // Local fallback: scan road geometry samples.
  const roads = Array.isArray(state.roads) ? state.roads : [];
  let best: { x: number; z: number; roadId: string; t: number; d2: number } | null = null;
  for (const r of roads) {
    if (!r) continue;
    const samples = sampleRoad3D(r, state.terrain, 4);
    for (let i = 0; i < samples.length; i++) {
      const p = samples[i];
      const d2 = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
      if (d2 > maxDist * maxDist) continue;
      if (!best || d2 < best.d2) best = { x: p.x, z: p.z, roadId: r.id, t: p.t, d2 };
    }
  }
  if (!best) return null;
  return { x: best.x, z: best.z, roadId: best.roadId, t: best.t };
}

/* ------------------------------------------------------------------ */
/* Stop & route path construction                                      */
/* ------------------------------------------------------------------ */

function nearestGraphNode(graph: RoadGraph, x: number, z: number): GraphNode | null {
  const nn = nearestNode(graph, x, z, 'car');
  return nn ? nn.node : null;
}

function refreshStopCache(
  state: GameState,
  rt: TransitRuntime,
  graph: RoadGraph | null,
  citizens: CitizenRuntime,
): void {
  rt.stopCache.clear();
  const stops = Array.isArray(state.transport?.stops) ? state.transport.stops : [];
  for (const stop of stops) {
    if (!stop || typeof stop.id !== 'string') continue;
    let sx = finiteOr(stop.x, 0);
    let sz = finiteOr(stop.z, 0);
    let roadId: string | null = stop.roadId ?? null;
    const snap = snapStopToRoad(state, sx, sz, 35);
    if (snap) {
      sx = snap.x;
      sz = snap.z;
      roadId = snap.roadId;
    }
    const node = graph ? nearestGraphNode(graph, sx, sz) : null;
    let weight = 0;
    // Demand weight: nearby residents, jobs, hotel rooms and attractions.
    const infos = citizens.buildings;
    for (let i = 0; i < infos.length; i++) {
      const info = infos[i];
      const dx = info.x - sx;
      const dz = info.z - sz;
      if (dx * dx + dz * dz > STOP_RADIUS * STOP_RADIUS) continue;
      const occ = info.residential ? clamp(citizens.occFloat.get(info.id) ?? info.building.occupancy ?? 0, 0, info.housing) : 0;
      const jobs = clamp(citizens.jobFloat.get(info.id) ?? info.building.jobsFilled ?? 0, 0, info.jobs * 1.5);
      weight += occ + jobs * 0.7 + info.hotelRooms * 1.1 + info.attractiveness * 9;
    }
    if (weight > 0 && weight < 15) weight = 15;
    rt.stopCache.set(stop.id, {
      stop,
      x: sx,
      y: node ? node.y : 0,
      z: sz,
      nodeId: node ? node.id : -1,
      roadId,
      weight,
    });
  }
}

interface RawPt {
  x: number;
  y: number;
  z: number;
  heading: number;
  roadId: string | null;
  underground?: boolean;
}

function sampleEdgePoly(edge: GraphEdge, lane: number, scratch: EdgePoint, out: RawPt[]): void {
  const steps = Math.max(1, Math.ceil(edge.length / LEG_SPACING));
  const under = edge.structureKind === 'tunnel';
  for (let k = 0; k <= steps; k++) {
    const s = (edge.length * k) / steps;
    edgePointAt(edge, s, lane, scratch);
    out.push({ x: scratch.x, y: scratch.y, z: scratch.z, heading: scratch.heading, roadId: edge.roadId, underground: under });
  }
}

/** Leg along the matching track network, starting and ending mid-track at the stops. */
function buildRailLeg(
  graph: RoadGraph,
  a: { x: number; z: number },
  b: { x: number; z: number },
  mode: 'metro' | 'tram' | 'train',
  scratch: EdgePoint,
): RawPt[] | null {
  let best: { cost: number; from: number; to: number; edges: GraphEdge[] } | null = null;
  for (const ha of nearestEdges(graph, a.x, a.z, mode, 60)) {
    for (const hb of nearestEdges(graph, b.x, b.z, mode, 60)) {
      let edges: GraphEdge[];
      if (ha.edge === hb.edge && hb.s >= ha.s) edges = [ha.edge];
      else {
        const path = findPath(graph, ha.edge.to, hb.edge.from, mode);
        if (!path) continue;
        edges = [ha.edge, ...path.map((id) => graph.edges[id]), hb.edge];
      }
      let cost = hb.s - ha.s;
      for (let i = 0; i < edges.length - 1; i++) cost += edges[i].length;
      if (!best || cost < best.cost) best = { cost, from: ha.s, to: hb.s, edges };
    }
  }
  if (!best) return null;
  const out: RawPt[] = [];
  best.edges.forEach((edge, i) => {
    const s0 = i === 0 ? best!.from : 0;
    const s1 = i === best!.edges.length - 1 ? best!.to : edge.length;
    const steps = Math.max(1, Math.ceil((s1 - s0) / LEG_SPACING));
    for (let k = 0; k <= steps; k++) {
      edgePointAt(edge, s0 + ((s1 - s0) * k) / steps, (edge.lanesDir - 1) / 2, scratch);
      out.push({ x: scratch.x, y: scratch.y, z: scratch.z, heading: scratch.heading, roadId: edge.roadId, underground: edge.structureKind === 'tunnel' });
    }
  });
  return out;
}

/**
 * Sample a leg between two stops along the road graph (or straight fallback).
 * Metro / tram / train routes prefer the matching rail/metro/tram corridor network
 * (including railway bridges and tunnels); if the stops don't lie on one, they fall back to the
 * road-graph path as before.
 */
function buildLeg(
  graph: RoadGraph | null,
  a: { x: number; y: number; z: number; nodeId: number },
  b: { x: number; y: number; z: number; nodeId: number },
  scratch: EdgePoint,
  mode?: RouteMode,
): RawPt[] {
  const out: RawPt[] = [];
  const railMode = mode ? RAIL_PATH_MODE[mode] : undefined;
  if (graph && railMode) {
    const rail = buildRailLeg(graph, a, b, railMode, scratch);
    if (rail) return rail;
  }
  if (graph && a.nodeId >= 0 && b.nodeId >= 0) {
    if (a.nodeId === b.nodeId) return out;
    const path = findPath(graph, a.nodeId, b.nodeId);
    if (path && path.length > 0) {
      for (const eid of path) {
        const edge = graph.edges[eid];
        if (!edge) continue;
        sampleEdgePoly(edge, 0, scratch, out);
      }
      if (out.length > 0) return out;
    }
  }
  out.length = 0;
  // Straight fallback (no graph connection): interpolate with terrain-neutral y.
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const steps = Math.max(1, Math.ceil(len / 12));
  const hdg = Math.atan2(b.x - a.x, b.z - a.z);
  for (let k = 0; k <= steps; k++) {
    const f = k / steps;
    out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, heading: hdg, roadId: null, underground: false });
  }
  return out;
}

function finalizeLoop(stops: RouteStopRuntime[], rawLegs: RawPt[][], stopS: number[]): { poly: PolyPoint[]; loopLen: number } {
  const poly: PolyPoint[] = [];
  let dist = 0;
  const pushPoint = (p: { x: number; y: number; z: number; heading: number; roadId: string | null; underground?: boolean }): void => {
    if (poly.length > 0) {
      const last = poly[poly.length - 1];
      const d = Math.hypot(p.x - last.x, p.z - last.z);
      if (d < 0.05) return;
      dist += d;
      const heading = Math.atan2(p.x - last.x, p.z - last.z);
      poly.push({ x: p.x, y: p.y, z: p.z, heading, dist, roadId: p.roadId, underground: p.underground === true });
    } else {
      poly.push({ x: p.x, y: p.y, z: p.z, heading: p.heading, dist: 0, roadId: p.roadId, underground: p.underground === true });
    }
  };
  const n = stops.length;
  for (let i = 0; i < n; i++) {
    // Stop point itself.
    const s = stops[i];
    if (i === 0 && !(rawLegs[0]?.length)) {
      pushPoint({ x: s.x, y: s.y, z: s.z, heading: 0, roadId: s.roadId });
      stopS[0] = 0;
    }
    const leg = rawLegs[i] ?? [];
    for (const p of leg) pushPoint(p);
    // End of leg i is stop (i+1) mod n (for the last leg it's the closing point).
    if (i < n - 1) stopS[i + 1] = dist;
  }
  // Close the loop back to stop 0 if needed.
  if (n >= 2) {
    const first = stops[0];
    const last = poly[poly.length - 1];
    if (last) {
      const d = Math.hypot(first.x - last.x, first.z - last.z);
      if (d > 0.05 && d < 20) {
        dist += d;
        poly.push({ x: first.x, y: first.y, z: first.z, heading: Math.atan2(first.x - last.x, first.z - last.z), dist, roadId: first.roadId });
      }
    }
    // Stop 0 is reached at loopLen (equivalent to 0).
    stopS[0] = dist;
  }
  return { poly, loopLen: dist };
}

function routeSigOf(route: any, graphVersion: number): string {
  const stops = Array.isArray(route.stopIds) ? route.stopIds.join(',') : '';
  return `${route.id}|${route.mode}|${route.active === false ? 0 : 1}|${route.vehicleCount ?? 0}|${route.fare ?? 0}|${stops}|g${graphVersion}`;
}

function buildRouteRuntime(
  route: any,
  state: GameState,
  rt: TransitRuntime,
  graph: RoadGraph | null,
  signature: string,
): RouteRuntime | null {
  const mode = route.mode as RouteMode;
  if (!ROUTE_MODES.includes(mode)) return null;
  const stopIds: string[] = Array.isArray(route.stopIds) ? route.stopIds : [];
  const stops: RouteStopRuntime[] = [];
  for (const sid of stopIds) {
    const sr = rt.stopCache.get(sid);
    if (!sr) continue;
    stops.push({ stopId: sid, x: sr.x, y: sr.y, z: sr.z, nodeId: sr.nodeId, roadId: sr.roadId });
  }
  if (stops.length === 0) return null;
  const scratch: EdgePoint = { x: 0, y: 0, z: 0, tx: 0, tz: 1, heading: 0 };
  const n = stops.length;
  const stopS = new Array<number>(n).fill(0);
  const rawLegs: RawPt[][] = [];
  for (let i = 0; i < n; i++) {
    if (n < 2) { rawLegs.push([]); break; }
    const a = stops[i];
    const b = stops[(i + 1) % n];
    rawLegs.push(buildLeg(graph, a, b, scratch, mode));
  }
  const { poly, loopLen } = finalizeLoop(stops, rawLegs, stopS);
  // Normalise stopS for single-stop routes and ensure monotonic for ordering.
  if (n === 1) stopS[0] = 0;
  for (let i = 0; i < n; i++) if (!Number.isFinite(stopS[i])) stopS[i] = 0;
  const rr: RouteRuntime = {
    routeId: route.id,
    mode,
    signature,
    stops,
    poly,
    stopS,
    loopLen: Math.max(0, loopLen),
    vehicles: [],
  };
  syncRouteVehicles(rr, route, stops.length);
  return rr;
}

function stopTarget(rr: RouteRuntime, nextStop: number): number {
  const n = rr.stops.length;
  if (n <= 0) return 0;
  if (rr.loopLen <= 0) return 0;
  const idx = ((nextStop % n) + n) % n;
  if (idx === 0) return rr.loopLen;
  const t = rr.stopS[idx];
  return t > 0 ? t : rr.loopLen;
}

function stopIndexAfter(rr: RouteRuntime, s: number): number {
  const n = rr.stops.length;
  if (n <= 1 || rr.loopLen <= 0) return 0;
  for (let i = 1; i < n; i++) {
    if (rr.stopS[i] > s + 1e-6) return i;
  }
  return 0;
}

function makeVehicle(rr: RouteRuntime, route: any, idx: number, s: number): VehicleRuntime {
  const mode = rr.mode;
  const color = Array.isArray(route.color) ? route.color as [number, number, number] : [60, 120, 200] as [number, number, number];
  const nextStop = stopIndexAfter(rr, s);
  const v: VehicleRuntime = {
    id: `tv_${route.id}_${idx}`,
    routeId: route.id,
    mode,
    color,
    capacity: MODE_CAPACITY[mode],
    passengers: 0,
    s,
    speed: 0,
    dwellLeft: 0,
    nextStop,
    x: 0, y: 0, z: 0, heading: 0, roadId: null, underground: false,
  };
  placeVehicle(rr, v);
  return v;
}

function syncRouteVehicles(rr: RouteRuntime, route: any, stopCount: number): void {
  const want = Math.round(clamp(finiteOr(route.vehicleCount, 0), 0, ROUTE_VEHICLE_CAP));
  if (stopCount < 2 || rr.loopLen <= 0) {
    rr.vehicles.length = 0;
    return;
  }
  if (rr.vehicles.length === want) return;
  if (rr.vehicles.length > want) {
    rr.vehicles.length = want;
    return;
  }
  // Add vehicles evenly spaced along the loop.
  const existing = rr.vehicles.length;
  for (let j = existing; j < want; j++) {
    const s = (rr.loopLen * (j + 0.5)) / want;
    rr.vehicles.push(makeVehicle(rr, route, j, s));
  }
}

function placeVehicle(rr: RouteRuntime, v: VehicleRuntime): void {
  const poly = rr.poly;
  const n = poly.length;
  if (n === 0) return;
  const loopLen = rr.loopLen;
  let s = loopLen > 0 ? ((v.s % loopLen) + loopLen) % loopLen : 0;
  if (loopLen <= 0 || n === 1) {
    v.x = poly[0].x; v.y = poly[0].y; v.z = poly[0].z; v.heading = poly[0].heading; v.roadId = poly[0].roadId;
    return;
  }
  // Binary search for the segment containing s.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (poly[mid].dist <= s) lo = mid;
    else hi = mid;
  }
  const a = poly[lo];
  const b = poly[hi];
  const seg = b.dist - a.dist;
  const f = seg > 1e-6 ? clamp((s - a.dist) / seg, 0, 1) : 0;
  v.x = a.x + (b.x - a.x) * f;
  v.y = a.y + (b.y - a.y) * f;
  v.z = a.z + (b.z - a.z) * f;
  v.heading = b.heading;
  v.roadId = f > 0.5 ? b.roadId : a.roadId;
  v.underground = (f > 0.5 ? b.underground : a.underground) === true;
  v.s = s;
}

/* ------------------------------------------------------------------ */
/* Demand & service helpers                                            */
/* ------------------------------------------------------------------ */

function peakFactor(hour: number): number {
  if (hour >= 7 && hour < 10) return 1.25;
  if (hour >= 17 && hour < 20.5) return 1.2;
  if (hour >= 10 && hour < 17) return 0.72;
  if (hour >= 20.5 && hour < 23) return 0.55;
  if (hour >= 5 && hour < 7) return 0.5;
  return 0.2;
}

function fareFor(state: GameState, route: any): number {
  const f = finiteOr(route.fare, 0);
  if (f > 0) return f;
  const mode = route.mode as TransitMode;
  const fromState = finiteOr(state.transport?.fares?.[mode], NaN);
  if (Number.isFinite(fromState) && fromState > 0) return fromState;
  return DEFAULT_FARES[mode] ?? 20;
}

function fareFactor(fare: number, mode: TransitMode): number {
  const base = DEFAULT_FARES[mode] ?? 20;
  return clamp(1 - ((fare - base) / base) * 0.4, 0.35, 1.35);
}

function advanceDayRings(rt: TransitRuntime, totalMinutes: number): void {
  const day = Math.floor(totalMinutes / 1440);
  if (rt.day === day) return;
  if (rt.day < 0 || day < rt.day || day - rt.day > 31) {
    for (const m of ALL_MODES) {
      rt.passengerRing[m].fill(0);
      rt.revenueRing[m].fill(0);
    }
  } else {
    for (let d = rt.day + 1; d <= day; d++) {
      const slot = ((d % 30) + 30) % 30;
      for (const m of ALL_MODES) {
        rt.passengerRing[m][slot] = 0;
        rt.revenueRing[m][slot] = 0;
      }
    }
  }
  rt.day = day;
}

function ringTotal(arr: Float64Array): number {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s;
}

/** Recompute stop weights when demand changed and refresh stop modes. */
function refreshDemandIfNeeded(state: GameState, rt: TransitRuntime, graph: RoadGraph | null, citizens: CitizenRuntime): void {
  const stops = Array.isArray(state.transport?.stops) ? state.transport.stops : [];
  const sig = `${stops.length}|${stops.map((s) => `${s.id}:${Math.round(s.x * 10)}:${Math.round(s.z * 10)}`).join(',')}|g${graph ? graph.version : 0}`;
  const changed = rt.stopDemandVersion !== citizens.aggVersion || rt.stopSig !== sig;
  if (changed) {
    rt.stopSig = sig;
    refreshStopCache(state, rt, graph, citizens);
    rt.stopModes.clear();
    for (const rr of rt.routeList) {
      for (const s of rr.stops) {
        let arr = rt.stopModes.get(s.stopId);
        if (!arr) { arr = []; rt.stopModes.set(s.stopId, arr); }
        if (!arr.includes(rr.mode)) arr.push(rr.mode);
      }
    }
    rt.stopDemandVersion = citizens.aggVersion;
  }
}

function serviceStop(
  rt: TransitRuntime,
  rr: RouteRuntime,
  v: VehicleRuntime,
  stopIdx: number,
  state: GameState,
  routeFare: number,
): void {
  const n = rr.stops.length;
  const stop = rr.stops[stopIdx];
  if (!stop) return;
  const alightShare = clamp(1 / Math.max(1, n - 1), 0.2, 1);
  const alight = Math.min(v.passengers, Math.round(v.passengers * alightShare));
  v.passengers -= alight;
  const key = `${rr.mode}:${stop.stopId}`;
  const waiting = rt.waiting.get(key) ?? 0;
  const room = Math.max(0, v.capacity - v.passengers);
  const board = Math.min(Math.floor(waiting), room);
  if (board > 0) {
    v.passengers += board;
    rt.waiting.set(key, Math.max(0, waiting - board));
    const day = rt.day >= 0 ? rt.day : Math.floor(finiteOr(state.time?.totalMinutes, 0) / 1440);
    const slot = ((day % 30) + 30) % 30;
    const rid = rt.passengerRing[rr.mode];
    const rev = rt.revenueRing[rr.mode];
    if (rid && rev) {
      rid[slot] += board;
      rev[slot] += board * routeFare;
    }
  }
}

function moveVehicles(
  state: GameState,
  rt: TransitRuntime,
  rr: RouteRuntime,
  routeFare: number,
  dtMin: number,
): void {
  const mode = rr.mode;
  const n = rr.stops.length;
  const loopLen = rr.loopLen;
  const congestion = clamp(finiteOr(state.traffic?.congestionIndex, 0), 0, 1);
  const congSlow = mode === 'bus' || mode === 'tram' || mode === 'taxi' ? 1 - 0.42 * congestion : 1 - 0.08 * congestion;
  const baseSpeed = MODE_SPEED_KMH[mode] * KMH_TO_MMIN * congSlow;
  const dwell = MODE_DWELL_MIN[mode];
  for (const v of rr.vehicles) {
    if (loopLen <= 0 || n < 2) {
      v.speed = 0;
      placeVehicle(rr, v);
      continue;
    }
    let remaining = dtMin;
    let guard = 0;
    while (remaining > 1e-6 && guard++ < 12) {
      if (v.dwellLeft > 0) {
        const step = Math.min(remaining, v.dwellLeft);
        v.dwellLeft -= step;
        remaining -= step;
        v.speed = 0;
        continue;
      }
      const target = stopTarget(rr, v.nextStop);
      const distToStop = Math.max(0, target - v.s);
      // Accelerate toward base speed (transit vehicles are heavy; quick ramp).
      v.speed = Math.min(baseSpeed, v.speed + 2400 * remaining);
      const canTravel = v.speed * remaining;
      if (canTravel < distToStop) {
        v.s += canTravel;
        remaining = 0;
      } else {
        const need = v.speed > 0 ? distToStop / v.speed : remaining;
        remaining -= Math.min(remaining, need);
        v.s = target;
        // Arrive at stop index (target === loopLen means stop 0).
        const idx = ((v.nextStop % n) + n) % n;
        serviceStop(rt, rr, v, idx, state, routeFare);
        v.speed = 0;
        v.dwellLeft = dwell;
        v.nextStop = (idx + 1) % n;
        if (v.s >= loopLen - 1e-6) v.s = 0;
      }
    }
    placeVehicle(rr, v);
  }
}

function facilityCounts(citizens: CitizenRuntime): {
  airports: number; ports: number; cargoPorts: number; freightStations: number; staff: number; buildings: number;
} {
  let airports = 0, ports = 0, cargoPorts = 0, freightStations = 0;
  let staffSum = 0, staffN = 0;
  for (const info of citizens.buildings) {
    const f: TransitFacilityKind | null = info.transitFacility;
    if (f === 'airport') airports++;
    else if (f === 'port') ports++;
    else if (f === 'cargo_port') cargoPorts++;
    else if (f === 'freight_station') freightStations++;
    staffSum += clamp(finiteOr(info.building.staffing, 1), 0, 1.5);
    staffN++;
  }
  return { airports, ports, cargoPorts, freightStations, staff: staffN > 0 ? staffSum / staffN : 1, buildings: staffN };
}

function computeCoverage(
  state: GameState,
  rt: TransitRuntime,
  citizens: CitizenRuntime,
  facilities: ReturnType<typeof facilityCounts>,
): Record<TransitMode, number> {
  const out = emptyCoverage();
  const agg = citizens.agg;
  // For each route mode: fraction of population/jobs near an active stop of that mode.
  const covered = new Map<TransitMode, number>();
  const totalW = Math.max(1, citizens.buildings.reduce((s, i) => {
    const occ = i.residential ? clamp(citizens.occFloat.get(i.id) ?? 0, 0, i.housing) : 0;
    return s + occ + i.jobs * 0.7 + i.hotelRooms + i.attractiveness * 0.5;
  }, 0));
  for (const rr of rt.routeList) {
    let w = 0;
    for (const info of citizens.buildings) {
      let near = false;
      for (const s of rr.stops) {
        const dx = info.x - s.x;
        const dz = info.z - s.z;
        if (dx * dx + dz * dz <= 900 * 900) { near = true; break; }
      }
      if (!near) continue;
      const occ = info.residential ? clamp(citizens.occFloat.get(info.id) ?? 0, 0, info.housing) : 0;
      w += occ + info.jobs * 0.7 + info.hotelRooms + info.attractiveness * 0.5;
    }
    covered.set(rr.mode, (covered.get(rr.mode) ?? 0) + w);
  }
  for (const m of ROUTE_MODES) {
    const lines = rt.routeList.filter((r) => r.mode === m).length;
    if (lines <= 0) { out[m] = 0; continue; }
    // Diminishing returns with overlapping lines; baseline from network density.
    const raw = Math.min(1, (covered.get(m) ?? 0) / totalW);
    const net = clamp(lines * 0.12, 0, 0.45);
    out[m] = clamp(Math.max(raw, net * (agg.population > 0 ? 1 : 0)), 0, 1);
  }
  out.air = clamp(facilities.airports * 0.5, 0, 1);
  out.ship = clamp((facilities.ports + facilities.cargoPorts) * 0.5, 0, 1);
  return out;
}

/* ------------------------------------------------------------------ */
/* Tick                                                                */
/* ------------------------------------------------------------------ */

export interface TransitTickDeps {
  graph: RoadGraph | null;
  citizens: CitizenRuntime;
}

export function transitTick(state: GameState, rt: TransitRuntime, dtMin: number, totalMinutes: number, deps: TransitTickDeps): void {
  const transport = state.transport;
  if (!transport) return;
  // Defensive defaults for transport fields.
  if (!Array.isArray(transport.stops)) transport.stops = [];
  if (!Array.isArray(transport.routes)) transport.routes = [];
  if (!Array.isArray(transport.vehicles)) transport.vehicles = [];
  if (!transport.stats) transport.stats = {} as Record<TransitMode, TransitModeStats>;
  if (!transport.fares) transport.fares = { ...DEFAULT_FARES };
  const graphVersion = deps.graph ? deps.graph.version : 0;
  const citizens = deps.citizens;

  if (rt.lastState && rt.lastState !== state) softResetTransitRuntime(rt);
  rt.lastState = state;

  advanceDayRings(rt, totalMinutes);

  // --- active route signatures ----------------------------------------
  const activeRoutes: any[] = [];
  let routeSig = `g${graphVersion}|`;
  for (const route of transport.routes) {
    if (!route || typeof route.id !== 'string') continue;
    if (route.active === false) continue;
    if (!ROUTE_MODES.includes(route.mode)) continue;
    activeRoutes.push(route);
    routeSig += routeSigOf(route, graphVersion) + ';';
  }
  // Stops signature participates indirectly: route stops resolve from stopCache and routeSig uses ids;
  // a stop move changes stop coords → include coords for stops referenced.
  const stopSig = transport.stops.map((s) => `${s?.id}:${Math.round(finiteOr(s?.x, 0) * 10)}:${Math.round(finiteOr(s?.z, 0) * 10)}`).join(',');
  routeSig += '|' + stopSig;
  if (deps.graph) for (const info of deps.graph.roadList) if (info.blocked) routeSig += `|x${info.roadId}`;

  if (routeSig !== rt.routeSig) {
    rt.routeSig = routeSig;
    refreshStopCache(state, rt, deps.graph, citizens);
    rt.stopDemandVersion = -1;
    const nextRoutes = new Map<string, RouteRuntime>();
    const list: RouteRuntime[] = [];
    let totalVeh = 0;
    for (const route of activeRoutes) {
      const sig = routeSig.includes('|x') ? routeSig : routeSigOf(route, graphVersion);
      const existing = rt.routes.get(route.id);
      let rr: RouteRuntime | null = existing && existing.signature === sig ? existing : null;
      if (!rr) rr = buildRouteRuntime(route, state, rt, deps.graph, sig);
      if (!rr) continue;
      // Enforce global vehicle cap.
      const want = Math.min(rr.vehicles.length, ROUTE_VEHICLE_CAP, Math.max(0, GLOBAL_VEHICLE_CAP - totalVeh));
      if (rr.vehicles.length > want) rr.vehicles.length = want;
      if (rr.vehicles.length === 0 && (route.vehicleCount ?? 0) > 0 && rr.stops.length >= 2 && rr.loopLen > 0 && want > 0) {
        syncRouteVehicles(rr, route, rr.stops.length);
        if (rr.vehicles.length > want) rr.vehicles.length = want;
      }
      totalVeh += rr.vehicles.length;
      nextRoutes.set(route.id, rr);
      list.push(rr);
    }
    rt.routes = nextRoutes;
    rt.routeList = list;
  }

  // --- data refresh (stop weights / modes) ----------------------------
  refreshDemandIfNeeded(state, rt, deps.graph, citizens);

  // --- demand accumulation --------------------------------------------
  const agg = citizens.agg;
  const hour = ((((totalMinutes % 1440) + 1440) % 1440)) / 60;
  const peak = peakFactor(hour);
  const densityScale = clamp(0.25 + agg.population / 60000 + agg.tourists / 25000, 0.08, 3);
  const simDensity = clamp(finiteOr(state.settings?.simulationDensity, 0.75) / 0.75, 0.5, 1.4);
  if (dtMin > 0) {
    for (const [stopId, sr] of rt.stopCache) {
      const modes = rt.stopModes.get(stopId);
      if (!modes || modes.length === 0) continue;
      if (sr.weight <= 0) continue;
      for (const mode of modes) {
        // Find an active route of this mode serving the stop for its fare factor.
        let fare = DEFAULT_FARES[mode] ?? 20;
        for (const rr of rt.routeList) {
          if (rr.mode !== mode) continue;
          if (!rr.stops.some((s) => s.stopId === stopId)) continue;
          const route = activeRoutes.find((r) => r.id === rr.routeId);
          if (route) { fare = fareFor(state, route); break; }
        }
        const rate = sr.weight * 0.0011 * peak * MODE_DEMAND[mode] * fareFactor(fare, mode) * densityScale * simDensity;
        const key = `${mode}:${stopId}`;
        const cur = rt.waiting.get(key) ?? 0;
        rt.waiting.set(key, Math.min(WAITING_CAP, cur + rate * dtMin));
      }
    }
  }

  // --- move vehicles ---------------------------------------------------
  if (dtMin > 0) {
    for (const rr of rt.routeList) {
      const route = activeRoutes.find((r) => r.id === rr.routeId);
      const fare = route ? fareFor(state, route) : (DEFAULT_FARES[rr.mode] ?? 20);
      moveVehicles(state, rt, rr, fare, dtMin);
    }
  } else {
    for (const rr of rt.routeList) for (const v of rr.vehicles) placeVehicle(rr, v);
  }

  // --- publish vehicles ------------------------------------------------
  const outVehicles: TransitVehicle[] = [];
  let surface = 0;
  for (const rr of rt.routeList) {
    for (const v of rr.vehicles) {
      outVehicles.push({
        id: v.id,
        routeId: v.routeId,
        mode: v.mode,
        x: v.x,
        y: v.y,
        z: v.z,
        heading: v.heading,
        passengers: v.passengers,
        capacity: v.capacity,
        speed: roundTo(v.speed * 0.06, 2), // km/h
      });
      if (rr.mode === 'bus' || rr.mode === 'tram' || rr.mode === 'taxi') surface++;
    }
  }
  transport.vehicles = outVehicles;
  rt.surfaceVehicles = surface;

  // --- coverage, facilities, stats -------------------------------------
  const facilities = facilityCounts(citizens);
  rt.coverage = computeCoverage(state, rt, citizens, facilities);

  // --- transit use share (for road traffic reduction) -----------------
  const sched = citizens.schedule;
  const detailCommuters = sched.commutingCar + sched.commutingTransit + sched.walking;
  const detailShare = detailCommuters > 0 ? sched.commutingTransit / detailCommuters : 0;
  let netCoverage = 0;
  for (const m of ROUTE_MODES) netCoverage = Math.max(netCoverage, rt.coverage[m] ?? 0);
  rt.transitUse = clamp(0.35 * detailShare + 0.65 * netCoverage * 0.5, 0, 0.6);

  const facilitiesDue = rt.facilityRefreshMinute < 0 || totalMinutes - rt.facilityRefreshMinute >= 30 || totalMinutes < rt.facilityRefreshMinute;
  if (facilitiesDue || dtMin > 0) {
    rt.facilityRefreshMinute = totalMinutes;
    let roadConnected = 0;
    let roadsTotal = 0;
    for (const info of citizens.buildings) {
      roadsTotal++;
      if (info.roadConnected) roadConnected++;
    }
    const roadCov = roadsTotal > 0 ? roadConnected / roadsTotal : (state.roads?.length ? 1 : 0);
    const railCov = Math.max(rt.coverage.train, rt.coverage.metro, rt.coverage.tram, rt.coverage.bus);
    const connectivity = clamp(0.45 * roadCov + 0.55 * railCov, 0, 1);
    const staffFactor = clamp(0.45 + 0.55 * clamp(facilities.staff / 1.0, 0, 1.2), 0, 1.2);
    const attrAvg = clamp(citizens.agg.attractions / Math.max(1, facilities.buildings) / 100, 0, 1);
    const scale = clamp(agg.population / 120000 + agg.tourists / 30000 + attrAvg * 0.45, 0, 3.5) * (0.45 + 0.55 * connectivity) * staffFactor;
    rt.airportPassengers = Math.round(facilities.airports * 52000 * scale);
    const indShare = agg.jobsTotal > 0 ? clamp(agg.jobsBySector.industrial / agg.jobsTotal, 0, 1) : 0.15;
    rt.portCargo = Math.round((facilities.ports * 26000 + facilities.cargoPorts * 78000) * scale * (0.65 + 0.6 * indShare + 0.35 * connectivity));
    rt.freightTons = Math.round(
      (facilities.freightStations * 30000 + facilities.cargoPorts * 42000 + facilities.ports * 14000 + facilities.airports * 9000) *
      scale * (0.7 + 0.8 * indShare),
    );
    transport.airportPassengers = rt.airportPassengers;
    transport.portCargo = rt.portCargo;
    transport.freightTons = rt.freightTons;
  }

  // --- stats per mode ---------------------------------------------------
  const stats = transport.stats;
  for (const mode of ALL_MODES) {
    const passengers = Math.round(ringTotal(rt.passengerRing[mode] ?? new Float64Array(30)));
    const fareRevM = ringTotal(rt.revenueRing[mode] ?? new Float64Array(30)) / 1e6; // ₹ -> ₹ millions
    let vehicles = 0;
    let lines = 0;
    let cost = 0;
    if ((ROUTE_MODES as string[]).includes(mode)) {
      const rm = mode as RouteMode;
      for (const rr of rt.routeList) {
        if (rr.mode !== rm) continue;
        lines++;
        vehicles += rr.vehicles.length;
      }
      cost = vehicles * MODE_COST_PER_VEHICLE[rm];
    } else if (mode === 'air') {
      vehicles = facilities.airports;
      lines = facilities.airports;
      cost = facilities.airports * 2.4;
    } else if (mode === 'ship') {
      vehicles = facilities.ports + facilities.cargoPorts;
      lines = facilities.ports + facilities.cargoPorts;
      cost = facilities.ports * 0.9 + facilities.cargoPorts * 1.6;
    }
    const subsidised = mode !== 'taxi' && mode !== 'air' && mode !== 'ship';
    const subsidy = subsidised ? cost * 0.12 : 0;
    let paxDisplay = passengers;
    let extraRevenueM = 0;
    if (mode === 'air') {
      paxDisplay = rt.airportPassengers;
      extraRevenueM = (paxDisplay * finiteOr(transport.fares.air, DEFAULT_FARES.air)) / 1e6;
    } else if (mode === 'ship') {
      paxDisplay = Math.round(rt.portCargo * 0.04);
      extraRevenueM = (paxDisplay * finiteOr(transport.fares.ship, DEFAULT_FARES.ship)) / 1e6;
    }
    const revenue = fareRevM + extraRevenueM + subsidy;
    const prev = stats[mode];
    stats[mode] = {
      passengers: paxDisplay,
      revenue: roundTo(Math.max(0, revenue), 6),
      cost: roundTo(Math.max(0, cost), 6),
      vehicles,
      lines,
      coverage: roundTo(clamp(rt.coverage[mode] ?? 0, 0, 1), 3),
    };
    void prev;
  }
  // Note: airport passengers' ticket revenue is reflected in air.stat revenue via stats pass above.
}

/** Render transit vehicles (bus/tram/metro/train/taxi) as RenderVehicle[]. */
export function renderTransitVehicles(rt: TransitRuntime, maxCount: number, lightsOn: boolean): RenderVehicle[] {
  const all: VehicleRuntime[] = [];
  for (const rr of rt.routeList) {
    for (const v of rr.vehicles) all.push(v);
  }
  const picked = thinEvenly(all, Math.max(0, maxCount));
  const out: RenderVehicle[] = [];
  for (const v of picked) {
    const kind = v.mode as 'bus' | 'tram' | 'metro' | 'train' | 'taxi';
    const spec = KIND_SPECS[kind] ?? KIND_SPECS.bus;
    out.push({
      id: v.id,
      kind,
      x: v.x,
      y: v.y,
      z: v.z,
      heading: v.heading,
      color: v.color,
      length: spec.len,
      width: spec.width,
      height: spec.height,
      braking: v.dwellLeft > 0 || v.speed < 1,
      nightLights: lightsOn,
      underground: v.underground,
    });
  }
  return out;
}
