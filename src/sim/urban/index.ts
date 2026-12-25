/**
 * METROPOLIS urban simulation module (traffic + transit + citizens).
 *
 * Public API (per core/contracts.ts UrbanSimulationApi):
 *   const sim = new UrbanSimulation(seed)  // or createUrbanSimulation(seed)
 *   sim.reset(state); sim.update(state, { dtMinutes, dtSeconds, notify }); sim.renderAgents()
 *   snapStopToRoad(state, x, z, maxDist = 35)
 *
 * Determinism: all randomness flows through a seeded Rng (re-seeded on reset);
 * simulation time comes from state.time.totalMinutes and ctx.dtMinutes only.
 * State ownership: mutates state.traffic, state.transport, state.citizens and the
 * occupancy / jobsFilled fields of ACTIVE buildings. Never bumps state.revisions.
 */
import { clamp } from '../../core/geometry';
import type {
  CitizenState,
  GameState,
  NotificationKind,
  RenderPedestrian,
  RenderVehicle,
  TrafficState,
  TransportState,
} from '../../core/types';
import { Rng, finiteOr } from './rng';
import {
  buildRoadGraph,
  refreshBlocked,
  roadSignature,
  type GraphSampleCache,
  type RoadGraph,
} from './roadGraph';
import { clearRailRuntime, createRailRuntime, railTick, renderFreightTrains, type RailRuntime } from './rail';
import {
  clearTrafficAgents,
  createTrafficRuntime,
  isNightLightsOn,
  prewarmTraffic,
  rerouteBlocked,
  thinEvenly,
  trafficRenderAgents,
  trafficTick,
  type TrafficRuntime,
} from './traffic';
import {
  ALL_MODES,
  createTransitRuntime,
  renderTransitVehicles,
  resetTransitRuntime,
  snapStopToRoad,
  softResetTransitRuntime,
  transitTick,
  type TransitRuntime,
} from './transit';
import {
  citizensRenderPeds,
  citizensTick,
  citizenTrafficSource,
  createCitizenRuntime,
  resetCitizenRuntime,
  softResetCitizenRuntime,
  type CitizenRuntime,
} from './citizens';

export { snapStopToRoad };
export { createTrafficRuntime, createTransitRuntime, createCitizenRuntime };
export { buildRoadGraph, roadSignature };

const NOOP_NOTIFY = (_text: string, _kind?: NotificationKind): void => {};

function ensureUrbanState(state: GameState): void {
  if (!state) return;
  if (!state.traffic || typeof state.traffic !== 'object') {
    const t: TrafficState = { totalVehicles: 0, averageSpeed: 0, congestionIndex: 0, roadCongestion: {}, accidents: [] };
    state.traffic = t;
  }
  const tr = state.traffic;
  if (!Number.isFinite(tr.totalVehicles)) tr.totalVehicles = 0;
  if (!Number.isFinite(tr.averageSpeed)) tr.averageSpeed = 0;
  if (!Number.isFinite(tr.congestionIndex)) tr.congestionIndex = 0;
  if (!tr.roadCongestion || typeof tr.roadCongestion !== 'object') tr.roadCongestion = {};
  if (!Array.isArray(tr.accidents)) tr.accidents = [];

  if (!state.transport || typeof state.transport !== 'object') {
    const defaultFares = { bus: 18, tram: 22, metro: 28, train: 45, taxi: 140, air: 4200, ship: 900 };
    const stats = {} as TransportState['stats'];
    for (const m of ALL_MODES) stats[m] = { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 };
    state.transport = { stops: [], routes: [], vehicles: [], fares: defaultFares, stats, airportPassengers: 0, portCargo: 0, freightTons: 0 };
  }
  const tr2 = state.transport;
  if (!Array.isArray(tr2.stops)) tr2.stops = [];
  if (!Array.isArray(tr2.routes)) tr2.routes = [];
  if (!Array.isArray(tr2.vehicles)) tr2.vehicles = [];
  if (!tr2.fares || typeof tr2.fares !== 'object') tr2.fares = { bus: 18, tram: 22, metro: 28, train: 45, taxi: 140, air: 4200, ship: 900 } as TransportState['fares'];
  if (!tr2.stats || typeof tr2.stats !== 'object') tr2.stats = {} as TransportState['stats'];
  for (const m of ALL_MODES) {
    if (!tr2.stats[m] || typeof tr2.stats[m] !== 'object') {
      tr2.stats[m] = { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 };
    }
  }
  if (!Number.isFinite(tr2.airportPassengers)) tr2.airportPassengers = 0;
  if (!Number.isFinite(tr2.portCargo)) tr2.portCargo = 0;
  if (!Number.isFinite(tr2.freightTons)) tr2.freightTons = 0;

  if (!state.citizens || typeof state.citizens !== 'object') {
    const cs: CitizenState = {
      citizens: [], nextId: 1, population: 0, households: 0, workforce: 0, employed: 0,
      unemployed: 0, students: 0, averageHappiness: 0, averageIncome: 0, migrationNet: 0,
      tourists: 0, ageGroups: { children: 0, adults: 0, seniors: 0 },
    };
    state.citizens = cs;
  }
  if (!Array.isArray(state.citizens.citizens)) state.citizens.citizens = [];
  if (!state.citizens.ageGroups) state.citizens.ageGroups = { children: 0, adults: 0, seniors: 0 };
  if (!Number.isFinite(state.citizens.nextId) || state.citizens.nextId < 1) state.citizens.nextId = 1;
}

function refreshTransitModes(state: GameState, citizens: CitizenRuntime): void {
  const modes = new Set<CitizenRuntime['transitModes'] extends Set<infer T> ? T : never>();
  const routes = Array.isArray(state.transport?.routes) ? state.transport.routes : [];
  for (const r of routes) {
    if (!r || r.active === false) continue;
    if (r.mode === 'bus' || r.mode === 'tram' || r.mode === 'metro' || r.mode === 'train' || r.mode === 'taxi') modes.add(r.mode);
  }
  citizens.transitModes = modes;
}

export class UrbanSimulation {
  private readonly seed: number;
  private rng: Rng;
  private citizens: CitizenRuntime = createCitizenRuntime();
  private traffic: TrafficRuntime = createTrafficRuntime();
  private transit: TransitRuntime = createTransitRuntime();
  private rail: RailRuntime = createRailRuntime();
  private sampleCache: GraphSampleCache = new Map();
  private graph: RoadGraph | null = null;
  private graphVersion = 0;
  private roadSig = '';
  private lastState: GameState | null = null;

  constructor(seed = 1) {
    const s = Number.isFinite(seed) ? Math.floor(seed) : 1;
    this.seed = s;
    this.rng = new Rng(s);
  }

  private resetRuntime(): void {
    this.rng = new Rng(this.seed);
    resetCitizenRuntime(this.citizens);
    resetTransitRuntime(this.transit);
    clearTrafficAgents(this.traffic);
    clearRailRuntime(this.rail);
    this.rail.nextId = 1;
    this.sampleCache.clear();
    this.graph = null;
    this.graphVersion = 0;
    this.roadSig = '';
    this.lastState = null;
  }

  private softResetRuntime(): void {
    softResetCitizenRuntime(this.citizens);
    softResetTransitRuntime(this.transit);
    clearTrafficAgents(this.traffic);
    clearRailRuntime(this.rail);
    this.sampleCache.clear();
    this.graph = null;
    this.roadSig = '';
  }

  /** Rebuild the road graph if roads/terrain changed since last build. */
  private ensureGraph(state: GameState): boolean {
    const sig = roadSignature(state);
    if (this.graph && sig === this.roadSig) return false;
    this.roadSig = sig;
    this.graphVersion++;
    this.graph = buildRoadGraph(state, this.graphVersion, this.sampleCache);
    clearTrafficAgents(this.traffic);
    clearRailRuntime(this.rail);
    // Anchors depend on graph nodes: force a light building refresh on next aggregate.
    this.citizens.buildingSig = '';
    return true;
  }

  reset(state: GameState): void {
    if (!state) return;
    ensureUrbanState(state);
    // Strong reset: clear persisted detail agents and transient traffic so the run
    // replays deterministically from the seed (onStateChanged keeps persisted citizens).
    state.citizens.citizens = [];
    state.citizens.nextId = 1;
    state.traffic.accidents = [];
    state.traffic.roadCongestion = {};
    this.resetRuntime();
    this.lastState = state;
    this.ensureGraph(state);
    refreshTransitModes(state, this.citizens);
    const total = finiteOr(state.time?.totalMinutes, 0);
    citizensTick(state, this.citizens, { graph: this.graph, rng: this.rng });
    transitTick(state, this.transit, 0, total, { graph: this.graph, citizens: this.citizens });
    const source = citizenTrafficSource(this.citizens, this.transit.transitUse);
    prewarmTraffic(state, this.graph, this.traffic, this.rng, source, total);
    // Publish initial traffic stats without advancing time.
    trafficTick(state, this.traffic, this.rng, 0, total, {
      graph: this.graph,
      source,
      notify: NOOP_NOTIFY,
      transitSurfaceVehicles: this.transit.surfaceVehicles,
    });
    // Start the rolling revenue day at the state's current day.
    this.transit.day = Math.floor(total / 1440);
  }

  onStateChanged(state: GameState): void {
    // A different state object replaced the current one (load / new game).
    // Keep persisted citizen list; rebuild everything else lazily on next update.
    if (!state) return;
    this.softResetRuntime();
    this.lastState = null;
  }

  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: (text: string, kind?: NotificationKind) => void }): void {
    if (!state) return;
    ensureUrbanState(state);
    if (this.lastState && this.lastState !== state) this.softResetRuntime();
    this.lastState = state;

    const dt = clamp(finiteOr(ctx?.dtMinutes, 0), 0, 5);
    const total = finiteOr(state.time?.totalMinutes, this.citizens.lastAggMinute + dt);
    const notify = typeof ctx?.notify === 'function' ? ctx.notify : NOOP_NOTIFY;

    this.ensureGraph(state);
    if (this.graph && refreshBlocked(state, this.graph)) rerouteBlocked(this.graph, this.traffic);
    refreshTransitModes(state, this.citizens);

    // 1. Citizens (schedule + aggregate throttled internally).
    citizensTick(state, this.citizens, { graph: this.graph, rng: this.rng });

    // 2. Transit (routes, vehicles, demand, stats, airport/port/freight).
    transitTick(state, this.transit, dt, total, { graph: this.graph, citizens: this.citizens });

    // 3. Road traffic.
    const source = citizenTrafficSource(this.citizens, this.transit.transitUse);
    trafficTick(state, this.traffic, this.rng, dt, total, {
      graph: this.graph,
      source,
      notify,
      transitSurfaceVehicles: this.transit.surfaceVehicles,
    });

    // 4. Freight trains on freight corridors.
    railTick(this.graph, this.rail, this.rng, dt, total, this.citizens.agg.jobsBySector.industrial);
  }

  renderAgents(): { vehicles: RenderVehicle[]; pedestrians: RenderPedestrian[] } {
    const state = this.lastState;
    const vehicles: RenderVehicle[] = [];
    const pedestrians: RenderPedestrian[] = [];
    if (!state) return { vehicles, pedestrians };

    const density = clamp(finiteOr(state.settings?.simulationDensity, 0.75), 0.25, 1.5);
    const trafficVisual = clamp(finiteOr((state.settings as any)?.trafficVisualDensity, 0.8), 0.1, 1);
    const lightsOn = isNightLightsOn(state);

    // Vehicle budget: ≤ 220 total, including transit vehicles.
    const vehicleBudget = Math.min(220, Math.round(clamp(180 + 36 * trafficVisual, 150, 220) * clamp(0.74 + 0.34 * density, 0.7, 1.08)));
    const transitCap = Math.min(64, Math.max(8, Math.round(vehicleBudget * 0.3)));
    const transitV = renderTransitVehicles(this.transit, transitCap, lightsOn);
    const freightV = renderFreightTrains(this.rail, 10, lightsOn);
    const roadBudget = Math.max(0, vehicleBudget - transitV.length - freightV.length);
    const roadV = trafficRenderAgents(this.traffic, roadBudget, lightsOn);
    for (const v of roadV) vehicles.push(v);
    for (const v of freightV) vehicles.push(v);
    for (const v of transitV) if (vehicles.length < 220) vehicles.push(v);

    // Pedestrians: ≤ 160.
    const pedBudget = Math.round(clamp(150 * (0.55 + 0.45 * trafficVisual) * clamp(0.6 + 0.4 * density, 0.6, 1.15), 40, 160));
    const peds = citizensRenderPeds(this.citizens, pedBudget);
    for (const p of thinEvenly(peds, 160)) pedestrians.push(p);

    return { vehicles, pedestrians };
  }
}

export function createUrbanSimulation(seed = 1): UrbanSimulation {
  return new UrbanSimulation(seed);
}

export default UrbanSimulation;
