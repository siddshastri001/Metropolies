/**
 * Infrastructure simulation (Expansion 01). OWNER: Municipal agent.
 *
 * - Structure condition for bridges / tunnels / elevated roads / rail-metro-tram corridors (`road.condition`):
 *   decay from age, load, weather, material and type; inspections; closures; repairs; maintenance costs.
 * - Tunnel operations: ventilation / lighting / drainage health, power draw, flooding, fires.
 * - Movable bridges opening for ships.
 * - Skyscraper runtime (`building.skyState`, see towers.ts).
 *
 * Helpers for other sims: `isRoadClosed(road)`, `structureRiskFactor(state, roadId)`, `structureSpeedFactor(road)`.
 */
import type { RoadInspection, StructureCondition, StructureStatus, TunnelSpec } from '../../core/infra';
import type { GameState, Road } from '../../core/types';
import { hash01, num, clamp, clamp01 } from './util';
import { roadLength, safeSpec } from './worldlink';
import { terrainHeightAt } from './environment';
import { departmentFundMul } from './services';
import { fireStationsOf, towerSummary, updateTowers } from './towers';

type Notify = (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;

export const INSPECTION_INTERVAL_DAYS = 90;
export const OPEN_PERIOD_MINUTES = 360;
export const OPEN_DURATION_MINUTES = 20;
/** Decay scale: condition points per day for a reference structure (accelerated so play sessions show wear). */
export const DECAY_SCALE = 1;

/* ------------------------------------------------------------------ */
/* Classification                                                      */
/* ------------------------------------------------------------------ */

export type StructureFamily = 'bridge' | 'tunnel' | 'elevated' | 'rail';

export function structureFamily(r: Road): StructureFamily | null {
  const s = r.structure;
  if (s?.kind === 'bridge') return 'bridge';
  if (s?.kind === 'tunnel') return 'tunnel';
  if (s?.kind === 'elevated') return 'elevated';
  if (r.elevation === 'bridge') return 'bridge';
  if (r.elevation === 'tunnel') return 'tunnel';
  if (r.corridor === 'rail' || r.corridor === 'metro' || r.corridor === 'tram' || r.corridor === 'freight') return 'rail';
  return null;
}

export const isStructureRoad = (r: Road): boolean => structureFamily(r) !== null;

function typeOf(r: Road): string {
  const s = r.structure;
  if (s?.kind === 'bridge' || s?.kind === 'tunnel') return s.type;
  if (s?.kind === 'elevated') return 'elevated';
  const f = structureFamily(r);
  return f === 'bridge' ? 'beam' : f === 'tunnel' ? 'road' : f === 'rail' ? 'rail' : 'surface';
}

function materialOf(r: Road): string {
  const s = r.structure;
  if (s?.kind === 'bridge' || s?.kind === 'elevated') return s.material;
  if (s?.kind === 'tunnel') return s.wallMaterial;
  return 'concrete';
}

const BASE_DECAY: Record<string, number> = {
  suspension: 0.14, cable_stayed: 0.16, arch: 0.1, beam: 0.2, truss: 0.24, cantilever: 0.2, box_girder: 0.17, movable: 0.34, bascule: 0.34,
  drawbridge: 0.36, pedestrian: 0.22, railway: 0.22, highway: 0.17, multi_level: 0.2, aqueduct: 0.2, elevated: 0.2, rail: 0.22,
  road: 0.1, metro: 0.1, tram: 0.12, freight: 0.12, utility: 0.08, service: 0.09,
};
const MATERIAL_DECAY: Record<string, number> = { timber: 2.2, steel: 1.05, concrete: 0.85, stone: 0.5, brick: 0.9, composite: 0.65 };
const BASE_UPKEEP_KM: Record<string, number> = {
  suspension: 0.45, cable_stayed: 0.35, arch: 0.2, beam: 0.12, truss: 0.16, cantilever: 0.2, box_girder: 0.18, movable: 0.3, bascule: 0.32,
  drawbridge: 0.3, pedestrian: 0.05, railway: 0.2, highway: 0.14, multi_level: 0.28, aqueduct: 0.1, elevated: 0.1, rail: 0.06,
  road: 0.35, metro: 0.5, tram: 0.25, freight: 0.35, utility: 0.08, service: 0.1,
};
const MATERIAL_UPKEEP: Record<string, number> = { timber: 1.3, steel: 1.2, concrete: 1, stone: 0.9, brick: 0.95, composite: 1.1 };
const MOVABLE: ReadonlySet<string> = new Set(['movable', 'bascule', 'drawbridge']);

export function statusFor(condition: number): StructureStatus {
  if (condition < 12) return 'closed';
  if (condition < 25) return 'critical';
  if (condition < 50) return 'poor';
  if (condition < 75) return 'fair';
  return 'good';
}

/* ------------------------------------------------------------------ */
/* Runtime blob (persisted via municipal.runtime.infra)                */
/* ------------------------------------------------------------------ */

interface InfraRuntime {
  /** roadId -> minute until which the named subsystem is broken. */
  ventFail: Record<string, number>;
  lightFail: Record<string, number>;
  fireUntil: Record<string, number>;
  /** Movable bridge openings during the current month. */
  openings: number;
  /** roadIds whose tunnel mouth is flooded. */
  flooded: Record<string, boolean>;
  lastPassMinute: number;
}

function runtimeOf(state: GameState): InfraRuntime {
  const m = state.municipal;
  if (!m.runtime) m.runtime = {};
  let rt = m.runtime.infra as InfraRuntime | undefined;
  if (!rt || typeof rt !== 'object') {
    rt = { ventFail: {}, lightFail: {}, fireUntil: {}, openings: 0, flooded: {}, lastPassMinute: -1 };
    m.runtime.infra = rt;
  }
  rt.ventFail ??= {};
  rt.lightFail ??= {};
  rt.fireUntil ??= {};
  rt.flooded ??= {};
  rt.openings = num(rt.openings);
  rt.lastPassMinute = num(rt.lastPassMinute, -1);
  return rt;
}

/* ------------------------------------------------------------------ */
/* Public helpers for other simulations                                */
/* ------------------------------------------------------------------ */

/** True when traffic must not use this road (structurally closed, ops closure, or movable span open). */
export function isRoadClosed(road: Road): boolean {
  const c = road.condition;
  if (!c) return false;
  return c.status === 'closed' || c.open === true;
}

/** Speed multiplier (0..1) for traffic on this road because of its condition / tunnel failures. */
export function structureSpeedFactor(road: Road): number {
  const c = road.condition;
  if (!c) return 1;
  if (c.status === 'closed' || c.open) return 0;
  let f = c.status === 'critical' ? 0.5 : c.status === 'poor' ? 0.8 : 1;
  if (c.ventilationOk !== undefined && c.ventilationOk < 0.5) f *= 0.7;
  if (c.lightingOk !== undefined && c.lightingOk < 0.5) f *= 0.8;
  if (c.drainageOk !== undefined && c.drainageOk < 0.3) f *= 0.8;
  return f;
}

/** Accident-risk multiplier (>= 1) from structure condition and tunnel failures. */
export function structureRiskFactor(state: GameState, roadId: string): number {
  const r = state.roads.find((x) => x.id === roadId);
  const c = r?.condition;
  if (!r || !c) return 1;
  let f = 1 + ((100 - c.condition) / 100) * 1.6;
  if (c.inspectionDue) f += 0.1;
  if (c.ventilationOk !== undefined) f += (1 - c.ventilationOk) * 0.5;
  if (c.lightingOk !== undefined) f += (1 - c.lightingOk) * 0.5;
  return Math.round(f * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* Per-road computations                                               */
/* ------------------------------------------------------------------ */

function capacityOf(r: Road, family: StructureFamily): number {
  if (family === 'rail') return (r.structure?.kind === 'bridge' ? Math.max(1, r.structure.tracks) : 2) * 20;
  const s = r.structure;
  if (s?.kind === 'tunnel' && s.tracks > 0) return s.tracks * 20;
  if (s?.kind === 'bridge' && s.tracks > 0) return s.tracks * 20;
  if (r.corridor === 'pedestrian' || r.corridor === 'bicycle') return 4000;
  let lanes = r.laneCount ?? safeSpec(r)?.laneCount ?? 2;
  if (s?.kind === 'tunnel' && s.lanes > 0) lanes = s.lanes;
  const decks = s?.kind === 'bridge' ? Math.max(1, s.deckCount) : 1;
  return lanes * 1800 * decks;
}

export function monthlyMaintenanceOf(r: Road, condition: number, lengthM: number): number {
  const fam = structureFamily(r);
  if (!fam) return 0;
  const type = typeOf(r);
  const km = lengthM / 1000;
  let lanes = r.laneCount ?? safeSpec(r)?.laneCount ?? 2;
  if (r.structure?.kind === 'tunnel' && r.structure.lanes > 0) lanes = r.structure.lanes;
  const widthF = fam === 'rail' ? 1 : 0.6 + 0.4 * (lanes / 2);
  const decks = r.structure?.kind === 'bridge' ? Math.max(1, r.structure.deckCount) : 1;
  let cost = (BASE_UPKEEP_KM[type] ?? 0.15) * km * widthF * decks * (MATERIAL_UPKEEP[materialOf(r)] ?? 1);
  cost *= 1 + ((100 - condition) / 100) * 0.8;
  if (fam === 'tunnel' && r.structure?.kind === 'tunnel') {
    const t = r.structure;
    const vent = t.ventilation === 'mechanical' ? 0.06 : t.ventilation === 'jet_fans' ? 0.08 : t.ventilation === 'longitudinal' ? 0.07 : 0;
    const light = t.lighting === 'basic' ? 0.04 : t.lighting === 'led' ? 0.03 : t.lighting === 'led_adaptive' ? 0.025 : 0;
    cost += km * (vent + light + (t.drainage ? 0.02 : 0) + (t.safetyEquipment ? 0.02 : 0));
  }
  return Math.round(cost * 10000) / 10000;
}

export function repairCostOf(r: Road, c: StructureCondition, lengthM: number): number {
  const missing = (100 - c.condition) / 100;
  const base = monthlyMaintenanceOf(r, 100, lengthM) * 12 * missing;
  return Math.round((base + (c.warnings.length > 0 ? 0.02 : 0)) * 1000) / 1000;
}

function spansWater(state: GameState, r: Road): boolean {
  const wl = num(state.terrain?.waterLevel, 2);
  const pts = r.points;
  for (let i = 0; i < pts.length; i++) {
    if (terrainHeightAt(state, pts[i].x, pts[i].z) <= wl + 0.5) return true;
    if (i > 0) {
      const mx = (pts[i].x + pts[i - 1].x) / 2;
      const mz = (pts[i].z + pts[i - 1].z) / 2;
      if (terrainHeightAt(state, mx, mz) <= wl + 0.5) return true;
    }
  }
  return false;
}

function ensureCondition(state: GameState, r: Road, day: number): StructureCondition {
  if (!r.condition) {
    r.condition = {
      condition: 100,
      status: 'good',
      lastInspectionDay: Math.max(num(r.builtAtDay, day), 0),
      inspectionDue: false,
      load: 0,
      capacity: 0,
      monthlyMaintenance: 0,
      warnings: [],
    };
  }
  return r.condition;
}

interface PassCtx {
  state: GameState;
  day: number;
  minute: number;
  dtDays: number;
  fundMul: number;
  broke: boolean;
  seed: number;
  notify: Notify;
  rt: InfraRuntime;
  powerOk: number; // 0..1 availability of electricity for tunnel systems
  rtTransitLoad: number;
  ventBrokenFactor(broken: boolean): number;
}

const lengthCache = new WeakMap<Road, { n: number; x0: number; z0: number; xe: number; ze: number; len: number }>();
function lengthOf(r: Road): number {
  const p = r.points;
  const key = { n: p.length, x0: p[0]?.x ?? 0, z0: p[0]?.z ?? 0, xe: p[p.length - 1]?.x ?? 0, ze: p[p.length - 1]?.z ?? 0 };
  const c = lengthCache.get(r);
  if (c && c.n === key.n && c.x0 === key.x0 && c.z0 === key.z0 && c.xe === key.xe && c.ze === key.ze) return c.len;
  const len = roadLength(r);
  lengthCache.set(r, { ...key, len });
  return len;
}

function updateOne(r: Road, fam: StructureFamily, pc: PassCtx): void {
  const { state, day } = pc;
  const c = ensureCondition(state, r, day);
  const type = typeOf(r);
  const len = lengthOf(r);
  const w = state.weather;
  const congestion = clamp01(num(state.traffic?.roadCongestion?.[r.id], fam === 'rail' ? pc.rtTransitLoad : 0));
  c.load = Math.round(congestion * 1000) / 1000;
  c.capacity = capacityOf(r, fam);

  const age = Math.max(0, day - num(r.builtAtDay, day));
  const ageMul = 1 + Math.min(1.5, (age / 365) * 0.04 * 12);
  const loadMul = 1 + 1.5 * c.load * c.load;
  let weatherMul = 1;
  if (w.kind === 'storm') weatherMul = 1.5;
  else if (w.kind === 'rain') weatherMul = 1.1;
  else if (w.kind === 'snow') weatherMul = 1.3;
  else if (w.kind === 'heatwave' && materialOf(r) === 'steel') weatherMul = 1.25;
  if (fam === 'bridge' && num(w.floodSurge) > 0.2) weatherMul *= 1 + 0.4 * w.floodSurge;
  const overdueDays = day - c.lastInspectionDay;
  const overdue = overdueDays > INSPECTION_INTERVAL_DAYS * 2 ? 1.15 : 1;
  const fundMul = 1.6 - 0.6 * (pc.fundMul / 1);
  let perDay = (BASE_DECAY[type] ?? 0.2) * DECAY_SCALE * (MATERIAL_DECAY[materialOf(r)] ?? 1) * ageMul * loadMul * weatherMul * overdue * clamp(fundMul, 0.9, 1.5);
  if (pc.broke) perDay *= 1.6;
  c.condition = clamp(c.condition - perDay * pc.dtDays, 0, 100);

  // Status with hysteresis for structural closures.
  let status = statusFor(c.condition);
  if (c.status === 'closed' && status !== 'closed' && c.condition < 30) status = 'closed';
  const warnings: string[] = [];
  const prevStatus = c.status;

  c.inspectionDue = overdueDays >= INSPECTION_INTERVAL_DAYS;
  if (c.inspectionDue) warnings.push(`Inspection overdue (${Math.round(overdueDays)} days since last).`);
  if (c.load > 0.85) warnings.push(`Heavy traffic load (${Math.round(c.load * 100)}% of capacity) is accelerating wear.`);
  if (c.condition < 50) warnings.push(`Structural condition ${Math.round(c.condition)}% — repairs recommended.`);

  // Tunnel operations.
  let opsClosed: string | null = null;
  if (fam === 'tunnel') {
    const spec = r.structure?.kind === 'tunnel' ? (r.structure as TunnelSpec) : undefined;
    const kmLen = len / 1000;
    const needVent = len > 250;
    let ventSpec = 1;
    if (spec && needVent) {
      ventSpec = spec.ventilation === 'none' ? 0.2 : spec.ventilation === 'natural' ? (len < 500 ? 0.9 : 0.5) : spec.ventilation === 'mechanical' ? 0.9 : spec.ventilation === 'jet_fans' ? 1 : 0.95;
      if (len > 1500 && (spec.ventilation === 'natural' || spec.ventilation === 'none')) ventSpec = 0.2;
    }
    const lightSpec = spec ? (spec.lighting === 'none' ? 0.2 : spec.lighting === 'basic' ? 0.8 : 1) : 0.8;
    const drainSpec = spec ? (spec.drainage ? 0.95 : 0.45) : 0.7;
    const ventBroken = (pc.rt.ventFail[r.id] ?? -1) > pc.minute;
    const lightBroken = (pc.rt.lightFail[r.id] ?? -1) > pc.minute;
    // Random equipment failures (chance grows with low condition / poor funding).
    const failP = 0.0012 * (2 - clamp01(c.condition / 100)) * (spec?.ventilation && spec.ventilation !== 'none' && spec.ventilation !== 'natural' ? 1 : 0);
    if (!ventBroken && hash01(pc.seed, hashId(r.id), Math.floor(pc.minute / 60), 31) < failP * Math.max(1, pc.dtDays * 24)) {
      pc.rt.ventFail[r.id] = pc.minute + 24 * 60;
      pc.notify(`Ventilation fans failed in ${r.name ?? 'a tunnel'}.`, 'warning');
    }
    if (!lightBroken && hash01(pc.seed, hashId(r.id), Math.floor(pc.minute / 60), 32) < failP * 0.7 * Math.max(1, pc.dtDays * 24)) {
      pc.rt.lightFail[r.id] = pc.minute + 12 * 60;
    }
    const wear = 0.5 + 0.5 * (c.condition / 100);
    const ventOk = clamp01(ventSpec * wear * (pc.ventBrokenFactor(ventBroken)) * (0.4 + 0.6 * pc.powerOk));
    const lightOk = clamp01(lightSpec * wear * (lightBroken ? 0.25 : 1) * (0.1 + 0.9 * pc.powerOk));
    const drainOk = clamp01(drainSpec * wear);
    c.ventilationOk = Math.round(ventOk * 1000) / 1000;
    c.lightingOk = Math.round(lightOk * 1000) / 1000;
    c.drainageOk = Math.round(drainOk * 1000) / 1000;
    if (ventOk < 0.5) warnings.push(needVent ? 'Ventilation inadequate — air quality unsafe, speed reduced.' : 'Ventilation degraded.');
    if (lightOk < 0.5) warnings.push('Tunnel lighting failure — speed reduced.');
    if (drainOk < 0.4) warnings.push('Drainage blocked or missing — flood risk.');
    if (pc.powerOk < 0.5) warnings.push('Tunnel systems lack electricity.');
    if (spec && len > 800 && spec.emergencyExitSpacing === 0) warnings.push('Long tunnel has no emergency exits.');
    if (spec && len > 500 && !spec.safetyEquipment) warnings.push('No fire-safety equipment in tunnel.');
    if (ventOk <= 0.25 && needVent && len > 600) opsClosed = 'ventilation failure';

    // Flooding of low tunnels.
    const surge = num(w.floodSurge);
    const depthShallow = spec ? spec.depth < 12 : true;
    const mouthLow = r.points.length > 0 && (terrainHeightAt(state, r.points[0].x, r.points[0].z) < num(state.terrain?.waterLevel, 2) + surge + 1.5 ||
      terrainHeightAt(state, r.points[r.points.length - 1].x, r.points[r.points.length - 1].z) < num(state.terrain?.waterLevel, 2) + surge + 1.5);
    const rainFlood = w.precipitation > 0.7 && drainOk < 0.4;
    const flooded = (surge > 0.5 && depthShallow && mouthLow) || rainFlood;
    pc.rt.flooded[r.id] = flooded;
    if (flooded) {
      warnings.push('Tunnel flooded.');
      opsClosed = opsClosed ?? 'flooding';
    }
    // Fire.
    const firing = (pc.rt.fireUntil[r.id] ?? -1) > pc.minute;
    if (!firing) {
      const safety = spec ? (spec.safetyEquipment ? 0.45 : 0) + (spec.emergencyExitSpacing > 0 && spec.emergencyExitSpacing <= 400 ? 0.3 : 0) : 0;
      const p = 0.00004 * (1 + 3 * c.load) * (1 - 0.6 * safety) * (1 + kmLen) * Math.max(1, pc.dtDays * 24);
      if (state.settings.disastersEnabled !== false && c.load > 0.05 && hash01(pc.seed, hashId(r.id), Math.floor(pc.minute / 60), 33) < p) {
        pc.rt.fireUntil[r.id] = pc.minute + (safety > 0.5 ? 90 : 240);
        pc.notify(`Fire in ${r.name ?? 'a tunnel'} — closed to traffic${safety > 0.5 ? '' : '. No safety equipment: expect heavy damage'}.`, 'error');
        c.condition = clamp(c.condition - (safety > 0.5 ? 3 : 10), 0, 100);
      }
    }
    if ((pc.rt.fireUntil[r.id] ?? -1) > pc.minute) {
      warnings.push('Fire in tunnel.');
      opsClosed = opsClosed ?? 'fire';
    }
  } else {
    c.ventilationOk = undefined;
    c.lightingOk = undefined;
    c.drainageOk = undefined;
  }

  // Movable bridges: closed to road traffic while open for ships.
  if (MOVABLE.has(type)) {
    if (c.open) warnings.push('Span open for ships — traffic stopped.');
  } else c.open = undefined;

  if (status === 'closed') warnings.push('CLOSED: structure unsafe. Repair required.');
  else if (status === 'critical') warnings.push('Critical condition: speed cut, high accident risk, closure imminent.');
  if (opsClosed && status !== 'closed') {
    status = 'closed';
    warnings.push(`Closed: ${opsClosed}.`);
  }
  c.status = status;
  c.warnings = warnings;
  c.monthlyMaintenance = monthlyMaintenanceOf(r, c.condition, len);
  if (prevStatus !== status && (status === 'critical' || status === 'closed') && prevStatus !== 'closed') {
    pc.notify(`${r.name ?? r.typeId} is now ${status === 'closed' ? 'CLOSED' : 'in critical condition'} (${Math.round(c.condition)}%).`, status === 'closed' ? 'error' : 'warning');
  }
}

function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return h;
}

/* ------------------------------------------------------------------ */
/* Main update                                                         */
/* ------------------------------------------------------------------ */

interface Sched {
  acc: number;
  revKey: string;
  init: boolean;
}
const sched = new WeakMap<object, Sched>();

export interface InfraUpdateCtx {
  notify?: Notify;
  seed?: number;
}

/** Cached list of structure roads per state (rebuilt when roads change). */
const listCache = new WeakMap<object, { key: string; roads: Road[]; movables: Road[] }>();
function structureRoads(state: GameState): { roads: Road[]; movables: Road[] } {
  const key = `${state.revisions?.roads ?? 0}:${state.roads.length}:${state.roads[state.roads.length - 1]?.id ?? ''}`;
  const c = listCache.get(state);
  if (c && c.key === key) return c;
  const roads = state.roads.filter(isStructureRoad);
  const movables = roads.filter((r) => MOVABLE.has(typeOf(r)));
  const out = { key, roads, movables };
  listCache.set(state, out);
  return out;
}

/** Called from MunicipalSimulation.update (every call; the heavy pass is throttled to ~1 game hour). */
export function updateInfrastructure(state: GameState, dtMinutes: number, ctx: InfraUpdateCtx = {}): void {
  const notify = ctx.notify ?? (() => undefined);
  const seed = ctx.seed ?? (state.seed | 0);
  let s = sched.get(state);
  if (!s) {
    s = { acc: 0, revKey: '', init: false };
    sched.set(state, s);
  }
  s.acc += Math.max(0, dtMinutes);
  const minute = num(state.time?.totalMinutes, 0);
  const rt = runtimeOf(state);
  const lists = structureRoads(state);

  // Movable bridge open/close is evaluated on every call (cheap).
  for (const r of lists.movables) {
    const c = r.condition;
    if (!c) continue;
    const offset = Math.abs(hashId(r.id)) % OPEN_PERIOD_MINUTES;
    const want = spansWater(state, r) && c.status !== 'closed' && ((minute + offset) % OPEN_PERIOD_MINUTES) < OPEN_DURATION_MINUTES;
    if (want && !c.open) rt.openings++;
    if (want !== !!c.open) c.open = want;
  }

  const rev = state.revisions;
  const revKey = rev ? `${rev.roads}|${rev.buildings}` : '';
  const due = !s.init || s.acc >= 60 || (revKey !== s.revKey && s.acc >= 5);
  if (!due) return;
  const dtDays = s.init ? s.acc / 1440 : 0;
  s.acc = 0;
  s.init = true;
  s.revKey = revKey;
  runPass(state, dtDays, minute, seed, notify, rt, lists.roads);
}

/** Force a full pass now (used by inspect/repair/tests). */
export function refreshInfrastructure(state: GameState, dtDays = 0, ctx: InfraUpdateCtx = {}): void {
  const s = sched.get(state);
  if (s) s.acc = 0;
  const rt = runtimeOf(state);
  runPass(state, dtDays, num(state.time?.totalMinutes, 0), ctx.seed ?? (state.seed | 0), ctx.notify ?? (() => undefined), rt, structureRoads(state).roads);
}

function runPass(state: GameState, dtDays: number, minute: number, seed: number, notify: Notify, rt: InfraRuntime, roads: Road[]): void {
  const day = Math.floor(minute / 1440);
  const fundMul = departmentFundMul(state, 'public_works');
  const util = state.services.utilities.power;
  const powerOk = util.plants > 0 || util.capacity > 0 ? clamp01(util.coverage * (util.shortage > 0 ? 0.5 : 1) + 0.15) : 0;
  let railVehicles = 0;
  let railRoads = 0;
  for (const r of roads) if (structureFamily(r) === 'rail') railRoads++;
  railVehicles = state.transport?.vehicles?.length ?? 0;
  const pc: PassCtx = {
    state, day, minute, dtDays, fundMul, broke: Number.isFinite(state.municipal.finance.funds) && state.municipal.finance.funds < 0,
    seed, notify, rt, powerOk: Math.min(1, powerOk), rtTransitLoad: railRoads > 0 ? clamp01(railVehicles / (railRoads * 6)) : 0,
    ventBrokenFactor: (b: boolean) => (b ? 0.3 : 1),
  };
  for (const r of roads) {
    const fam = structureFamily(r);
    if (fam) updateOne(r, fam, pc);
  }
  // Drop runtime entries for removed roads.
  if (roads.length === 0) {
    rt.ventFail = {};
    rt.lightFail = {};
    rt.fireUntil = {};
    rt.flooded = {};
  }
  updateTowers(state, { dtMinutes: dtDays * 1440, fireStations: fireStationsOf(state), fundMul });
}

/* ------------------------------------------------------------------ */
/* Finance & utilities hooks                                           */
/* ------------------------------------------------------------------ */

/** Monthly engineering upkeep (₹M) incl. movable-bridge openings, charged as the `infrastructure` expense. */
export function infrastructureMonthlyCost(state: GameState): number {
  let sum = 0;
  for (const r of state.roads) if (r.condition) sum += r.condition.monthlyMaintenance;
  const rt = state.municipal.runtime?.infra as InfraRuntime | undefined;
  sum += num(rt?.openings) * 0.004;
  return Math.round(sum * 10000) / 10000;
}

export function resetMonthlyInfrastructure(state: GameState): void {
  const rt = state.municipal.runtime?.infra as InfraRuntime | undefined;
  if (rt) rt.openings = 0;
}

/** Electricity draw of tunnel lighting/ventilation (MW). Scaled by working equipment. */
export function tunnelPowerMW(state: GameState): number {
  let mw = 0;
  for (const r of state.roads) {
    const s = r.structure;
    if (!s || s.kind !== 'tunnel') continue;
    const km = lengthOf(r) / 1000;
    const vent = s.ventilation === 'mechanical' ? 0.05 : s.ventilation === 'jet_fans' ? 0.08 : s.ventilation === 'longitudinal' ? 0.06 : 0;
    const light = s.lighting === 'basic' ? 0.02 : s.lighting === 'led' ? 0.012 : s.lighting === 'led_adaptive' ? 0.008 : 0;
    mw += km * (vent + light + (s.drainage ? 0.01 : 0) + (s.type === 'metro' || s.type === 'railway' ? 0.03 : 0));
  }
  return mw;
}

export interface InfraSummary {
  structures: number;
  poor: number;
  critical: number;
  closed: number;
  overdue: number;
  monthlyCost: number;
  towers: number;
  troubledTowers: number;
  emptyTowers: number;
}

export function summarizeInfrastructure(state: GameState): InfraSummary {
  let structures = 0;
  let poor = 0;
  let critical = 0;
  let closed = 0;
  let overdue = 0;
  for (const r of state.roads) {
    const c = r.condition;
    if (!c) continue;
    structures++;
    if (c.status === 'poor') poor++;
    else if (c.status === 'critical') critical++;
    else if (c.status === 'closed') closed++;
    if (c.inspectionDue) overdue++;
  }
  const t = towerSummary(state);
  return { structures, poor, critical, closed, overdue, monthlyCost: infrastructureMonthlyCost(state), towers: t.towers, troubledTowers: t.troubled, emptyTowers: t.empty };
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

function surfaceLabel(r: Road): RoadInspection['structure'] {
  const f = structureFamily(r);
  return f === 'bridge' ? 'bridge' : f === 'tunnel' ? 'tunnel' : f === 'elevated' ? 'elevated' : 'surface';
}

/** Mark a structure inspected: refreshes its condition and returns the report (repairCost in ₹M). */
export function inspectRoadInState(state: GameState, roadId: string): RoadInspection | null {
  const r = state.roads.find((x) => x.id === roadId);
  if (!r) return null;
  const day = Math.floor(num(state.time?.totalMinutes, 0) / 1440);
  const fam = structureFamily(r);
  const len = lengthOf(r);
  if (!fam) {
    return { roadId, name: r.name ?? r.typeId, structure: 'surface', type: r.typeId, lengthM: Math.round(len), ageDays: Math.max(0, day - num(r.builtAtDay, day)), condition: null, monthlyMaintenance: 0, repairCost: 0 };
  }
  const rt = runtimeOf(state);
  const pc: PassCtx = {
    state, day, minute: num(state.time?.totalMinutes, 0), dtDays: 0, fundMul: departmentFundMul(state, 'public_works'),
    broke: false, seed: state.seed | 0, notify: () => undefined, rt, powerOk: 1, rtTransitLoad: 0, ventBrokenFactor: (b: boolean) => (b ? 0.3 : 1),
  };
  const u = state.services.utilities.power;
  pc.powerOk = u.plants > 0 || u.capacity > 0 ? clamp01(u.coverage + 0.15) : 0;
  updateOne(r, fam, pc);
  const c = r.condition!;
  c.lastInspectionDay = day;
  c.inspectionDue = false;
  c.warnings = c.warnings.filter((w) => !w.startsWith('Inspection overdue'));
  return {
    roadId,
    name: r.name ?? r.typeId,
    structure: surfaceLabel(r),
    type: typeOf(r),
    lengthM: Math.round(len),
    ageDays: Math.max(0, day - num(r.builtAtDay, day)),
    condition: { ...c, warnings: [...c.warnings] },
    monthlyMaintenance: c.monthlyMaintenance,
    repairCost: repairCostOf(r, c, len),
  };
}

/** Restore condition to 100 %; returns the cost (₹M). Game charges the funds. */
export function repairRoadInState(state: GameState, roadId: string): { ok: boolean; cost: number; error?: string } {
  const r = state.roads.find((x) => x.id === roadId);
  if (!r) return { ok: false, cost: 0, error: 'Road not found.' };
  const fam = structureFamily(r);
  if (!fam) return { ok: false, cost: 0, error: 'Only bridges, tunnels, elevated and rail structures need structural repairs.' };
  const day = Math.floor(num(state.time?.totalMinutes, 0) / 1440);
  const rt = runtimeOf(state);
  const c = ensureCondition(state, r, day);
  const len = lengthOf(r);
  const failing = (rt.ventFail[r.id] ?? -1) > num(state.time?.totalMinutes) || (rt.lightFail[r.id] ?? -1) > num(state.time?.totalMinutes);
  if (c.condition >= 99.5 && !failing) return { ok: false, cost: 0, error: 'Structure is already in perfect condition.' };
  const cost = repairCostOf(r, c, len) + (failing ? 0.05 : 0);
  c.condition = 100;
  c.status = 'good';
  c.lastInspectionDay = day;
  c.inspectionDue = false;
  c.warnings = [];
  delete rt.ventFail[r.id];
  delete rt.lightFail[r.id];
  refreshInfrastructure(state, 0);
  return { ok: true, cost: Math.round(cost * 1000) / 1000 };
}
