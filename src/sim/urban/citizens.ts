/**
 * Citizen simulation: detailed agents (capped), aggregate demographics, employment,
 * education, migration, happiness, daily schedules, pedestrian visuals and the
 * building occupancy / jobsFilled coupling used by the municipal sim.
 *
 * Heavy aggregate work runs throttled (every 15 sim minutes, or when buildings/settings
 * change). Per-tick work is O(detailed agents) for schedules/needs/pedestrians.
 */
import { clamp } from '../../core/geometry';
import type {
  Building,
  BuildingCategory,
  BuildingTemplate,
  Citizen,
  CitizenActivity,
  CitizenState,
  CommuteMode,
  GameState,
  RenderPedestrian,
  RouteMode,
  TransitFacilityKind,
} from '../../core/types';
import { findWalkRoute, nearestNode, type RoadGraph, type WalkRoute } from './roadGraph';
import { Rng, finiteOr, hash01, roundTo } from './rng';
import { colorFromKey, randomPersonName } from './names';
import { emptyAggregate, type CitizenAggregate, type SectorJobs, type TripAnchor } from './shared';
import { templateOf, terrainHeight } from './world';
import { thinEvenly } from './traffic';

export const AGG_INTERVAL_MIN = 15;
const EDU_WAGE = [17000, 26000, 44000, 78000];
const LABOR_PARTICIPATION = 0.42;
const CHILD_SHARE = 0.24;
const ADULT_SHARE = 0.66;
const SCHOOL_AGE_SHARE = 0.27;
const PED_RAW_CAP = 400;
const PED_RENDER_CAP = 160;

export interface BuildingInfo {
  id: string;
  building: Building;
  template?: BuildingTemplate;
  x: number;
  z: number;
  radius: number;
  category: BuildingCategory;
  residential: boolean;
  housing: number;
  jobs: number;
  eduCapacity: number;
  eduKind: 'school' | 'college' | 'university' | null;
  healthCapacity: number;
  hotelRooms: number;
  attractiveness: number;
  transitFacility: TransitFacilityKind | null;
  safety: boolean;
  powered: boolean;
  watered: boolean;
  roadConnected: boolean;
  shopping: boolean;
  leisure: boolean;
  tourism: boolean;
  sector: keyof SectorJobs | null;
}

export interface ScheduleCounts {
  commutingCar: number;
  commutingTransit: number;
  walking: number;
  working: number;
  school: number;
  shoppingLeisure: number;
  touristsActive: number;
  healthcare: number;
}

interface DetailProfile {
  off: number;
  shop: number;
  lei: number;
  health: number;
}

export interface CitizenRuntime {
  agg: CitizenAggregate;
  aggVersion: number;
  buildings: BuildingInfo[];
  byId: Map<string, BuildingInfo>;
  resInfos: BuildingInfo[];
  jobInfos: BuildingInfo[];
  eduInfos: BuildingInfo[];
  healthInfos: BuildingInfo[];
  hotelInfos: BuildingInfo[];
  amenityInfos: BuildingInfo[];
  resAnchors: TripAnchor[];
  jobAnchors: TripAnchor[];
  indAnchors: TripAnchor[];
  comAnchors: TripAnchor[];
  safetyAnchors: TripAnchor[];
  hotelAnchors: TripAnchor[];
  occFloat: Map<string, number>;
  jobFloat: Map<string, number>;
  buildingSig: string;
  initialized: boolean;
  lastAggMinute: number;
  lastState: GameState | null;
  migPop: number;
  migDay: number;
  migRing: number[];
  profiles: Map<string, DetailProfile>;
  detailDay: number;
  detailResCount: number;
  schedule: ScheduleCounts;
  peds: RenderPedestrian[];
  graph: RoadGraph | null;
  /** home|destination -> walking route (null = none). Cleared when the graph or closures change. */
  walkRoutes: Map<string, WalkRoute | null>;
  walkKey: string;
  transitModes: Set<RouteMode>;
  communityRatio: number;
  utilCoverage: number;
  serviceCoverage: number;
  envScore: number;
}

export function createCitizenRuntime(): CitizenRuntime {
  return {
    agg: emptyAggregate(),
    aggVersion: 0,
    buildings: [],
    byId: new Map(),
    resInfos: [],
    jobInfos: [],
    eduInfos: [],
    healthInfos: [],
    hotelInfos: [],
    amenityInfos: [],
    resAnchors: [],
    jobAnchors: [],
    indAnchors: [],
    comAnchors: [],
    safetyAnchors: [],
    hotelAnchors: [],
    occFloat: new Map(),
    jobFloat: new Map(),
    buildingSig: '',
    initialized: false,
    lastAggMinute: -1e9,
    lastState: null,
    migPop: 0,
    migDay: 0,
    migRing: new Array<number>(30).fill(0),
    profiles: new Map(),
    detailDay: -1,
    detailResCount: 0,
    schedule: {
      commutingCar: 0, commutingTransit: 0, walking: 0, working: 0, school: 0,
      shoppingLeisure: 0, touristsActive: 0, healthcare: 0,
    },
    peds: [],
    graph: null,
    walkRoutes: new Map(),
    walkKey: '',
    transitModes: new Set(),
    communityRatio: 0,
    utilCoverage: 0,
    serviceCoverage: 0,
    envScore: 65,
  };
}

/** Clear transient runtime (reset). Persisted citizens are re-created deterministically. */
export function resetCitizenRuntime(rt: CitizenRuntime): void {
  rt.agg = emptyAggregate();
  rt.aggVersion++;
  rt.buildings = [];
  rt.byId.clear();
  rt.resInfos = [];
  rt.jobInfos = [];
  rt.eduInfos = [];
  rt.healthInfos = [];
  rt.hotelInfos = [];
  rt.amenityInfos = [];
  rt.resAnchors = [];
  rt.jobAnchors = [];
  rt.indAnchors = [];
  rt.comAnchors = [];
  rt.safetyAnchors = [];
  rt.hotelAnchors = [];
  rt.occFloat.clear();
  rt.jobFloat.clear();
  rt.buildingSig = '';
  rt.initialized = false;
  rt.lastAggMinute = -1e9;
  rt.lastState = null;
  rt.migPop = 0;
  rt.migDay = 0;
  rt.migRing.fill(0);
  rt.profiles.clear();
  rt.detailDay = -1;
  rt.detailResCount = 0;
  rt.schedule = { commutingCar: 0, commutingTransit: 0, walking: 0, working: 0, school: 0, shoppingLeisure: 0, touristsActive: 0, healthcare: 0 };
  rt.peds = [];
  rt.graph = null;
  rt.walkRoutes.clear();
  rt.walkKey = '';
  rt.transitModes = new Set();
  rt.communityRatio = 0;
  rt.utilCoverage = 0;
  rt.serviceCoverage = 0;
  rt.envScore = 65;
}

/** Soft reset when a different state object is passed (keeps persisted detail citizens). */
export function softResetCitizenRuntime(rt: CitizenRuntime): void {
  rt.buildingSig = '';
  rt.lastAggMinute = -1e9;
  rt.initialized = false;
  rt.occFloat.clear();
  rt.jobFloat.clear();
  rt.migRing.fill(0);
  rt.migPop = 0;
  rt.detailDay = -1;
  rt.lastState = null;
  rt.transitModes = new Set();
}

export function detailedCapOf(state: GameState): number {
  const raw = finiteOr(state?.settings?.detailedAgentsCap, 700);
  return Math.round(clamp(raw, 50, 2000));
}

function ensureCitizenState(state: GameState): CitizenState {
  let cs = state.citizens as CitizenState | undefined;
  if (!cs || typeof cs !== 'object') {
    cs = {
      citizens: [], nextId: 1, population: 0, households: 0, workforce: 0, employed: 0,
      unemployed: 0, students: 0, averageHappiness: 0, averageIncome: 0, migrationNet: 0,
      tourists: 0, ageGroups: { children: 0, adults: 0, seniors: 0 },
    };
    state.citizens = cs;
  }
  if (!Array.isArray(cs.citizens)) cs.citizens = [];
  if (!cs.ageGroups) cs.ageGroups = { children: 0, adults: 0, seniors: 0 };
  if (!Number.isFinite(cs.nextId) || cs.nextId < 1) cs.nextId = 1;
  return cs;
}

/* ------------------------------------------------------------------ */
/* Building info                                                       */
/* ------------------------------------------------------------------ */

function buildingSignature(state: GameState): string {
  const bs = Array.isArray(state.buildings) ? state.buildings : [];
  let sig = `${bs.length}|${detailedCapOf(state)}|${state.revisions?.buildings ?? 0}|`;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    sig += `${b.id}:${b.templateId}:${b.status}:${b.level ?? 1}:${b.capacityOverride ?? ''}:${b.staffing ?? ''}:${b.name ?? ''}|`;
  }
  return sig;
}

function inferCategory(id: string, name: string): BuildingCategory {
  const s = `${id} ${name}`.toLowerCase();
  if (/airport|runway|terminal/.test(s) && /air/.test(s)) return 'transport';
  if (/bus_|bus |metro|rail|tram|station|depot|port|cargo|harbou?r|dock|transport/.test(s)) return 'transport';
  if (/hotel|resort|tourism|attraction|museum|monument|temple|landmark|expo|stadium|sports/.test(s)) return 'tourism';
  if (/school|college|university|academy|library|education|institute/.test(s)) return 'education';
  if (/hospital|clinic|health|dispensary|medical/.test(s)) return 'healthcare';
  if (/police|fire|security|safety/.test(s)) return 'safety';
  if (/park|garden|plaza|decor|fountain/.test(s)) return 'decorative';
  if (/power|water|sewage|waste|utility|solar|wind|plant/.test(s)) return 'utility';
  if (/factory|industry|industrial|mill|refinery|warehouse|works/.test(s)) return 'industrial';
  if (/shop|mall|market|office|tower|commercial|bank|cinema|restaurant/.test(s)) return 'commercial';
  if (/res_|house|apart|villa|home|residen|bungalow|flat/.test(s)) return 'residential';
  return 'special';
}

function inferTransitFacility(id: string, tpl?: BuildingTemplate): TransitFacilityKind | null {
  if (tpl?.transit) return tpl.transit;
  const s = id.toLowerCase();
  if (/airport|runway/.test(s)) return 'airport';
  if (/cargo_port|container/.test(s)) return 'cargo_port';
  if (/port|harbor|harbour|dock/.test(s)) return 'port';
  if (/metro_station/.test(s)) return 'metro_station';
  if (/train|railway|rail_station/.test(s)) return 'rail_station';
  if (/tram/.test(s)) return 'tram_stop';
  if (/bus_terminal|bus_term/.test(s)) return 'bus_terminal';
  if (/bus_depot/.test(s)) return 'bus_depot';
  if (/bus_stop/.test(s)) return 'bus_stop';
  return null;
}

function refreshBuildings(state: GameState, rt: CitizenRuntime, graph: RoadGraph | null): void {
  rt.buildings = [];
  rt.byId.clear();
  rt.resInfos = [];
  rt.jobInfos = [];
  rt.eduInfos = [];
  rt.healthInfos = [];
  rt.hotelInfos = [];
  rt.amenityInfos = [];
  rt.resAnchors = [];
  rt.jobAnchors = [];
  rt.indAnchors = [];
  rt.comAnchors = [];
  rt.safetyAnchors = [];
  rt.hotelAnchors = [];

  const bs = Array.isArray(state.buildings) ? state.buildings : [];
  const liveIds = new Set<string>();
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (!b || !b.id) continue;
    liveIds.add(b.id);
    if (b.status !== 'active') continue;
    const tpl = templateOf(b);
    const category: BuildingCategory = tpl?.category ?? inferCategory(b.templateId ?? b.id, b.name ?? '');
    const residential = category === 'residential';
    const floors = Math.max(1, finiteOr(b.floors, tpl?.floors ?? 1));
    const area = Math.max(1, finiteOr(b.width, tpl?.width ?? 10)) * Math.max(1, finiteOr(b.depth, tpl?.depth ?? 10));
    const transitFacility = inferTransitFacility(`${b.templateId} ${b.name ?? ''}`, tpl);
    const cat = category;
    let housing = 0;
    if (residential) {
      housing = Math.max(0, Math.round(
        typeof b.capacityOverride === 'number' && Number.isFinite(b.capacityOverride) && b.capacityOverride > 0
          ? b.capacityOverride
          : tpl?.housing ?? Math.max(4, floors * area * 0.018),
      ));
    }
    const jobs = Math.max(0, Math.round(finiteOr(tpl?.jobs, 0)));
    let eduCapacity = 0;
    let eduKind: BuildingInfo['eduKind'] = null;
    if (cat === 'education') {
      const svcCap = Array.isArray(tpl?.services)
        ? tpl!.services.filter((s) => s && s.kind === 'education').reduce((m, s) => Math.max(m, finiteOr(s.capacity, 0)), 0)
        : 0;
      eduCapacity = Math.max(0, Math.round(
        typeof b.capacityOverride === 'number' && Number.isFinite(b.capacityOverride) && b.capacityOverride > 0
          ? b.capacityOverride
          : svcCap > 0 ? svcCap : tpl?.jobs ?? Math.max(20, floors * area * 0.02),
      ));
      const s = `${b.templateId} ${b.name ?? ''}`.toLowerCase();
      eduKind = /university|college|institute/.test(s) ? (/university/.test(s) ? 'university' : 'college') : 'school';
    }
    let healthCapacity = 0;
    if (cat === 'healthcare') {
      const svcCap = Array.isArray(tpl?.services)
        ? tpl!.services.filter((s) => s && s.kind === 'health').reduce((m, s) => Math.max(m, finiteOr(s.capacity, 0)), 0)
        : 0;
      healthCapacity = Math.max(0, Math.round(
        typeof b.capacityOverride === 'number' && Number.isFinite(b.capacityOverride) && b.capacityOverride > 0
          ? b.capacityOverride
          : svcCap > 0 ? svcCap : tpl?.housing ?? Math.max(8, floors * area * 0.008),
      ));
    }
    const hotelRooms = Math.max(0, Math.round(
      cat === 'tourism' || /hotel|resort/.test(b.templateId + ' ' + (b.name ?? ''))
        ? finiteOr(tpl?.hotelRooms, 0)
        : 0,
    ));
    let attractiveness = 0;
    if (cat === 'tourism' || cat === 'sports' || cat === 'special') attractiveness = Math.max(0, finiteOr(tpl?.attractiveness, 0));
    if (attractiveness === 0 && hotelRooms > 0) attractiveness = 40;
    let sector: BuildingInfo['sector'] = null;
    if (cat === 'industrial') sector = 'industrial';
    else if (cat === 'commercial') sector = 'commercial';
    else if (cat === 'government') sector = 'office';
    else if (jobs > 0) sector = 'other';

    const x = finiteOr(b.x, 0);
    const z = finiteOr(b.z, 0);
    const radius = 0.5 * Math.hypot(finiteOr(b.width, 12), finiteOr(b.depth, 12));
    const info: BuildingInfo = {
      id: b.id,
      building: b,
      template: tpl,
      x, z, radius,
      category: cat,
      residential,
      housing,
      jobs,
      eduCapacity,
      eduKind,
      healthCapacity,
      hotelRooms,
      attractiveness,
      transitFacility,
      safety: cat === 'safety',
      powered: b.powered !== false,
      watered: b.watered !== false,
      roadConnected: b.roadConnected !== false,
      shopping: cat === 'commercial' || cat === 'tourism' || (cat === 'government' && jobs > 0),
      leisure: cat === 'tourism' || cat === 'sports' || cat === 'decorative' || cat === 'special',
      tourism: cat === 'tourism' || hotelRooms > 0 || attractiveness >= 50,
      sector,
    };
    rt.buildings.push(info);
    rt.byId.set(info.id, info);

    if (!rt.occFloat.has(info.id)) {
      const existing = Number.isFinite(b.occupancy) ? clamp(b.occupancy, 0, housing) : 0;
      rt.occFloat.set(info.id, existing);
    }
    if (!rt.jobFloat.has(info.id)) {
      const existing = Number.isFinite(b.jobsFilled) ? clamp(b.jobsFilled, 0, jobs * 1.5 + 1) : 0;
      rt.jobFloat.set(info.id, existing);
    }

    if (residential && housing > 0) {
      rt.resInfos.push(info);
      if (cat === 'residential') rt.amenityInfos.push(info);
    }
    if (jobs > 0) rt.jobInfos.push(info);
    if (cat === 'education') rt.eduInfos.push(info);
    if (cat === 'healthcare') rt.healthInfos.push(info);
    if (hotelRooms > 0 || (info.tourism && attractiveness > 0)) rt.hotelInfos.push(info);
    if (info.shopping || info.leisure) rt.amenityInfos.push(info);
    if (info.safety || cat === 'healthcare' || cat === 'transport') rt.safetyAnchors.push({ nodeId: -1, buildingId: info.id, weight: info.safety ? 5 : 1, category: cat });

    // Trip anchors (resolved to graph nodes below).
    if (residential && housing > 0) rt.resAnchors.push({ nodeId: -1, buildingId: info.id, weight: housing, category: cat });
    if (jobs > 0) {
      rt.jobAnchors.push({ nodeId: -1, buildingId: info.id, weight: jobs, category: cat });
      if (sector === 'industrial') rt.indAnchors.push({ nodeId: -1, buildingId: info.id, weight: jobs, category: cat });
      if (sector === 'commercial' || sector === 'office') rt.comAnchors.push({ nodeId: -1, buildingId: info.id, weight: jobs, category: cat });
    }
    if (hotelRooms > 0 || attractiveness > 0) {
      rt.hotelAnchors.push({ nodeId: -1, buildingId: info.id, weight: Math.max(1, hotelRooms * 1.5 + attractiveness * 0.5), category: cat });
    }
  }

  // Drop floats for removed buildings.
  for (const id of Array.from(rt.occFloat.keys())) if (!liveIds.has(id)) rt.occFloat.delete(id);
  for (const id of Array.from(rt.jobFloat.keys())) if (!liveIds.has(id)) rt.jobFloat.delete(id);

  // Map anchors to nearest graph nodes.
  if (graph && graph.nodes.length > 0) {
    const resolve = (list: TripAnchor[]): TripAnchor[] => {
      const out: TripAnchor[] = [];
      for (const a of list) {
        const info = rt.byId.get(a.buildingId);
        if (!info) continue;
        const nn = nearestNode(graph, info.x, info.z, 'car');
        if (!nn) continue;
        out.push({ ...a, nodeId: nn.node.id });
      }
      return out;
    };
    rt.resAnchors = resolve(rt.resAnchors);
    rt.jobAnchors = resolve(rt.jobAnchors);
    rt.indAnchors = resolve(rt.indAnchors);
    rt.comAnchors = resolve(rt.comAnchors);
    rt.safetyAnchors = resolve(rt.safetyAnchors);
    rt.hotelAnchors = resolve(rt.hotelAnchors);
  } else {
    rt.resAnchors = [];
    rt.jobAnchors = [];
    rt.indAnchors = [];
    rt.comAnchors = [];
    rt.safetyAnchors = [];
    rt.hotelAnchors = [];
  }
  rt.amenityInfos = Array.from(new Set(rt.amenityInfos));
  rt.hotelInfos = Array.from(new Set(rt.hotelInfos));
}

/* ------------------------------------------------------------------ */
/* Aggregate scoring helpers                                           */
/* ------------------------------------------------------------------ */

function serviceScores(state: GameState): { services: number; utilities: number } {
  let services = 0;
  const sv = state.services as any;
  if (sv && typeof sv === 'object') {
    const names = ['health', 'education', 'police', 'fire', 'waste'];
    let sum = 0;
    let n = 0;
    for (const k of names) {
      const m = sv[k];
      if (!m || typeof m !== 'object') continue;
      const cov = clamp(finiteOr(m.coverage, 0), 0, 1);
      const q = clamp(finiteOr(m.quality, 0) / 100, 0, 1);
      sum += 0.62 * cov + 0.38 * q;
      n++;
    }
    services = n > 0 ? (sum / n) * 100 : 0;
  }
  let utilities = 0;
  if (sv && sv.utilities && typeof sv.utilities === 'object') {
    const p = clamp(finiteOr(sv.utilities.power?.coverage, 0), 0, 1);
    const w = clamp(finiteOr(sv.utilities.water?.coverage, 0), 0, 1);
    const s = clamp(finiteOr(sv.utilities.sewage?.coverage, 0), 0, 1);
    utilities = ((p + w + s) / 3) * 100;
  }
  return { services, utilities };
}

function environmentScore(state: GameState): number {
  const env = state.environment as any;
  if (!env || typeof env !== 'object') return 65;
  const air = clamp(finiteOr(env.airQuality, 80), 0, 100);
  const poll = clamp(finiteOr(env.pollution, 10), 0, 100);
  const noise = clamp(finiteOr(env.noiseLevel, 25), 0,100);
  return clamp(air * 0.45 + (100 - poll) * 0.3 + (100 - noise) * 0.25, 0, 100);
}

function taxScore(state: GameState): number {
  const t = (state.municipal as any)?.taxes;
  if (!t || typeof t !== 'object') return 80;
  const excess =
    Math.max(0, finiteOr(t.residential, 9) - 9) * 2.2 +
    Math.max(0, finiteOr(t.income, 8) - 8) * 2.0 +
    Math.max(0, finiteOr(t.sales, 7) - 7) * 1.5 +
    Math.max(0, finiteOr(t.corporate, 12) - 12) * 1.2 +
    Math.max(0, finiteOr(t.vehicle, 6) - 6) * 1.0 +
    Math.max(0, finiteOr(t.water, 2) - 2) * 1.0 +
    Math.max(0, finiteOr(t.electricity, 3) - 3) * 1.0 +
    Math.max(0, finiteOr(t.luxury, 12) - 12) * 1.0;
  const lowRelief = Math.min(12, Math.max(0, 9 - finiteOr(t.residential, 9)) * 1.0 + Math.max(0, 8 - finiteOr(t.income, 8)) * 0.8);
  return clamp(80 - excess + lowRelief, 0, 100);
}

interface HappyInputs {
  population: number;
  laborForce: number;
  employed: number;
  averageIncome: number;
  services: number;
  utilities: number;
  env: number;
  congestion: number;
  community: number;
}

function computeHappiness(state: GameState, h: HappyInputs): number {
  if (h.population <= 0) return 0;
  const emp = h.laborForce > 0 ? clamp(h.employed / h.laborForce, 0, 1) * 100 : 55;
  const inc = h.averageIncome > 0 ? clamp(h.averageIncome / 55000, 0, 1) * 100 : 20;
  const tax = taxScore(state);
  const svc = clamp(h.services, 0, 100);
  const util = clamp(h.utilities, 0, 100);
  const env = clamp(h.env, 0, 100);
  const traffic = clamp(100 - clamp(h.congestion, 0, 1) * 55, 0, 100);
  const comm = clamp(h.community, 0, 100);
  const score = 0.22 * emp + 0.14 * inc + 0.10 * tax + 0.20 * svc + 0.10 * util + 0.10 * env + 0.07 * traffic + 0.07 * comm;
  return Math.round(clamp(score, 0, 100) * 10) / 10;
}

function averageWageFor(infos: BuildingInfo[], pop: number): number {
  // Weighted by education mix [school, college, university, none] × sector × level.
  let wJobs = 0;
  let wSum = 0;
  for (const info of infos) {
    if (info.jobs <= 0) continue;
    const filled = info.jobs;
    const mult = info.category === 'commercial' ? 1.03 : info.category === 'government' ? 1.08 : info.category === 'industrial' ? 0.94 : info.category === 'transport' ? 1.0 : 0.97;
    const lvl = 1 + 0.07 * Math.max(0, finiteOr(info.building.level, 1) - 1);
    wSum += filled * mult * lvl;
    wJobs += filled;
  }
  if (wJobs <= 0) return 0;
  const avgMult = wSum / wJobs;
  // Education attainment mix of the labour force.
  const shares = [0.14, 0.34, 0.38, 0.14];
  let wage = 0;
  for (let e = 0; e < 4; e++) wage += shares[e] * EDU_WAGE[e];
  void pop;
  return Math.round(wage * avgMult);
}

function largestRemainder(weights: number[], total: number): number[] {
  const n = weights.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0 || total <= 0) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.max(0, weights[i]);
  if (sum <= 0) return out;
  const frac: { i: number; f: number }[] = [];
  let assigned = 0;
  for (let i = 0; i < n; i++) {
    const q = (Math.max(0, weights[i]) / sum) * total;
    const fl = Math.floor(q);
    out[i] = fl;
    assigned += fl;
    frac.push({ i, f: q - fl });
  }
  frac.sort((a, b) => b.f - a.f || a.i - b.i);
  let k = 0;
  while (assigned < total && k < frac.length * 2) {
    out[frac[k % frac.length].i]++;
    assigned++;
    k++;
  }
  return out;
}

function ringSum(ring: number[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) s += ring[i];
  return s;
}

/* ------------------------------------------------------------------ */
/* Aggregate tick                                                      */
/* ------------------------------------------------------------------ */

function runAggregate(
  state: GameState,
  rt: CitizenRuntime,
  graph: RoadGraph | null,
  stepMin: number,
  sig: string,
  totalMinutes: number,
  rng: Rng,
): void {
  const cs = ensureCitizenState(state);
  const sigChanged = sig !== rt.buildingSig || rt.buildings.length === 0;
  if (sigChanged) {
    refreshBuildings(state, rt, graph);
    rt.buildingSig = sig;
  }
  const initial = !rt.initialized;
  const dtDays = initial ? 0 : clamp(stepMin / 1440, 0, 14);
  const density = clamp(finiteOr(state.settings?.simulationDensity, 0.75), 0.25, 1.5);

  // --- previous totals -------------------------------------------------
  let popPrev = 0;
  const housingTotal = { v: 0 };
  for (const info of rt.resInfos) {
    housingTotal.v += info.housing;
    if (!initial) popPrev += clamp(rt.occFloat.get(info.id) ?? 0, 0, info.housing);
  }
  let jobsBase = 0;
  let jobsCur = 0;
  for (const info of rt.jobInfos) {
    const staffing = clamp(finiteOr(info.building.staffing, 1), 0, 1.5);
    jobsBase += info.jobs * staffing;
    if (!initial) jobsCur += clamp(rt.jobFloat.get(info.id) ?? 0, 0, info.jobs * staffing);
  }
  const laborPrev = Math.round(popPrev * LABOR_PARTICIPATION);
  const employedPrev = Math.min(laborPrev, Math.round(jobsCur));
  const svc = serviceScores(state);
  // Fallback utility coverage from building powered/watered flags when utilities metrics are absent.
  if (svc.utilities <= 0 && rt.buildings.length > 0) {
    let pw = 0;
    for (const info of rt.buildings) if (info.powered && info.watered) pw++;
    svc.utilities = (pw / rt.buildings.length) * 100;
  }
  const env = environmentScore(state);
  const congestion = clamp(finiteOr(state.traffic?.congestionIndex, 0), 0, 1);
  const demandR = clamp(finiteOr((state.stats as any)?.demand?.residential, 60), 0, 100);
  // Community amenity ratio.
  let amCount = 0;
  for (const info of rt.buildings) if (info.shopping || info.leisure || info.eduCapacity > 0 || info.healthCapacity > 0) amCount++;
  const community = popPrev > 0 ? clamp((amCount / Math.max(1, popPrev / 1800)) * 100, 0, 100) : 0;
  const avgIncomePrev = employedPrev > 0 ? averageWageFor(rt.jobInfos, popPrev) : 0;
  const happyPrev = computeHappiness(state, {
    population: popPrev, laborForce: laborPrev, employed: employedPrev, averageIncome: avgIncomePrev,
    services: svc.services, utilities: svc.utilities, env, congestion, community,
  });

  // --- occupancy growth / initial fill ---------------------------------
  const t = (state.municipal as any)?.taxes;
  const taxRes = finiteOr(t?.residential, 9);
  const taxInc = finiteOr(t?.income, 8);
  const powerOk = svc.utilities >= 35;
  const unemploymentRate = laborPrev > 0 ? Math.max(0, (laborPrev - employedPrev) / laborPrev) : 0;
  const jobPull = laborPrev > 0 ? clamp(jobsBase / Math.max(1, laborPrev), 0, 2) : 0.6;
  // Rate per day (fraction of a building's capacity).
  let rate = 0.012 * (demandR / 60);
  rate += 0.02 * clamp(jobPull - 1, -1, 1);
  rate += 0.02 * ((happyPrev - 50) / 50);
  rate -= 0.10 * Math.max(0, unemploymentRate - 0.05);
  rate -= 0.004 * Math.max(0, taxRes - 9) + 0.003 * Math.max(0, taxInc - 8);
  rate += 0.006 * ((svc.services - 40) / 100);
  if (!powerOk) rate -= 0.012;
  rate *= 0.55 + 0.45 * density;
  rate = clamp(rate, -0.06, 0.06);

  if (initial) {
    for (const info of rt.resInfos) {
      const jitter = (hash01(info.id + ':occ') - 0.5) * 0.14;
      const util = (info.powered ? 1 : 0.55) * (info.watered ? 1 : 0.7) * (info.roadConnected ? 1 : 0.6);
      let fill = (0.5 + 0.28 * (demandR / 100) + 0.14 * Math.max(0, 1 - unemploymentRate) + 0.12 * clamp(jobPull * 0.5, 0, 1)) * util + jitter;
      fill = clamp(fill, 0.18, 0.97);
      const occ = info.housing * fill;
      rt.occFloat.set(info.id, clamp(occ, 0, info.housing));
    }
  } else if (dtDays > 0) {
    for (const info of rt.resInfos) {
      const cur = clamp(rt.occFloat.get(info.id) ?? 0, 0, info.housing);
      const util = (info.powered ? 1 : 0.5) * (info.watered ? 1 : 0.65) * (info.roadConnected ? 1 : 0.5);
      const localRate = rate * util;
      let next = cur + info.housing * localRate * dtDays;
      const floor = Math.min(info.housing, info.housing * 0.12);
      next = clamp(next, floor, info.housing);
      rt.occFloat.set(info.id, next);
    }
  }

  // --- jobs convergence ------------------------------------------------
  let popNow = 0;
  for (const info of rt.resInfos) popNow += clamp(rt.occFloat.get(info.id) ?? 0, 0, info.housing);
  const laborNow = Math.round(popNow * LABOR_PARTICIPATION);
  for (const info of rt.jobInfos) {
    const staffing = clamp(finiteOr(info.building.staffing, 1), 0, 1.5);
    const slots = info.jobs * staffing;
    const target = Math.min(slots, laborNow * (slots / Math.max(1e-6, jobsBase)));
    const cur = clamp(rt.jobFloat.get(info.id) ?? 0, 0, slots);
    let next: number;
    if (initial) next = target;
    else if (dtDays > 0) next = cur + (target - cur) * (1 - Math.exp(-dtDays / 0.35));
    else next = cur;
    rt.jobFloat.set(info.id, clamp(next, 0, slots));
    // Write back to the building (active buildings only; refresh skipped construction).
    const b = info.building;
    b.jobsFilled = roundTo(rt.jobFloat.get(info.id) ?? 0, 1);
  }
  // Write occupancy for residential buildings.
  for (const info of rt.resInfos) {
    const v = clamp(rt.occFloat.get(info.id) ?? 0, 0, info.housing);
    info.building.occupancy = roundTo(v, 2);
  }

  // --- aggregate totals -----------------------------------------------
  let pop = 0;
  let households = 0;
  for (const info of rt.resInfos) {
    const occ = clamp(rt.occFloat.get(info.id) ?? 0, 0, info.housing);
    pop += occ;
    const hhSize = 3.2 + hash01(info.id + ':hh') * 1.4;
    households += occ / hhSize;
  }
  pop = Math.max(0, pop);
  const population = pop >= 1 ? Math.round(pop) : Math.floor(pop + 0.5);
  const jobsFilledRaw = rt.jobInfos.reduce((s, i) => s + clamp(rt.jobFloat.get(i.id) ?? 0, 0, i.jobs * 1.5), 0);
  const laborForce = Math.round(pop * LABOR_PARTICIPATION);
  const employed = Math.min(laborForce, Math.round(jobsFilledRaw));
  const unemployed = Math.max(0, laborForce - employed);
  const workforce = laborForce;
  const averageIncome = employed > 0 ? averageWageFor(rt.jobInfos, pop) : 0;

  // Education capacity & students.
  let eduCapacity = 0;
  let collegeCap = 0;
  let schoolCap = 0;
  for (const info of rt.eduInfos) {
    eduCapacity += info.eduCapacity;
    if (info.eduKind === 'school') schoolCap += info.eduCapacity;
    else collegeCap += info.eduCapacity;
  }
  const schoolDemand = Math.round(pop * SCHOOL_AGE_SHARE * 0.72);
  const collegeDemand = Math.round(pop * 0.075);
  const schoolEnrolled = Math.min(schoolDemand, schoolCap > 0 ? schoolCap : (eduCapacity > 0 ? eduCapacity * 0.7 : 0));
  const collegeEnrolled = Math.min(collegeDemand, collegeCap > 0 ? collegeCap : (eduCapacity > 0 ? eduCapacity * 0.3 : 0));
  const students = Math.min(pop, Math.round(schoolEnrolled + collegeEnrolled));

  // Tourism.
  let hotelRooms = 0;
  let attractions = 0;
  let hotelAttr = 0;
  for (const info of rt.buildings) {
    hotelRooms += info.hotelRooms;
    if (info.attractiveness > 0) {
      attractions += info.attractiveness;
      hotelAttr += info.attractiveness * (info.hotelRooms > 0 ? 1 : 0.6);
    }
  }
  const season = 1 + 0.12 * Math.sin(((totalMinutes / 1440) % 365) * (Math.PI * 2 / 365));
  const avgAttr = attractions > 0 ? clamp(hotelAttr / Math.max(1, attractions) / 100, 0, 1) : 0.4;
  const serviceFactor = 0.7 + 0.3 * clamp(svc.services / 100, 0, 1);
  const hotelTourists = hotelRooms * 1.35 * season * (0.65 + 0.35 * avgAttr);
  const attrTourists = (attractions / 100) * (60 + pop / 90) * (0.4 + 0.6 * serviceFactor);
  const tourists = Math.max(0, Math.round(hotelTourists + attrTourists));

  // Age groups, happiness.
  const children = Math.round(population * CHILD_SHARE);
  const adults = Math.round(population * ADULT_SHARE);
  const seniors = Math.max(0, population - children - adults);
  const communityNow = pop > 0 ? clamp((amCount / Math.max(1, pop / 1800)) * 100, 0, 100) : 0;
  const happiness = computeHappiness(state, {
    population: pop, laborForce, employed, averageIncome, services: svc.services, utilities: svc.utilities,
    env, congestion, community: communityNow,
  });

  // Sector job breakdown (filled slots).
  const jobsBySector: SectorJobs = { industrial: 0, commercial: 0, office: 0, other: 0 };
  for (const info of rt.jobInfos) {
    const filled = clamp(rt.jobFloat.get(info.id) ?? 0, 0, info.jobs * 1.5);
    if (info.sector) jobsBySector[info.sector] += filled;
  }

  // Migration ring (30 days).
  const day = Math.floor(totalMinutes / 1440);
  if (initial) {
    rt.migRing.fill(0);
    rt.migPop = pop;
    rt.migDay = day;
  } else {
    while (rt.migDay < day) {
      rt.migDay++;
      rt.migRing[((rt.migDay % 30) + 30) % 30] = 0;
    }
    const slot = ((day % 30) + 30) % 30;
    rt.migRing[slot] += pop - rt.migPop;
    rt.migPop = pop;
  }
  const migrationNet = initial ? 0 : Math.round(ringSum(rt.migRing));

  // --- write aggregate state ------------------------------------------
  const agg: CitizenAggregate = {
    population,
    households: Math.max(0, Math.round(households)),
    workforce,
    laborForce,
    employed,
    unemployed,
    students,
    averageHappiness: happiness,
    averageIncome,
    tourists,
    ageGroups: { children, adults, seniors },
    jobsTotal: Math.round(jobsBase),
    jobsFilled: roundTo(jobsFilledRaw, 1),
    jobsBySector,
    eduCapacity,
    schoolDemand,
    hotelRooms,
    attractions,
    healthCapacity: rt.healthInfos.reduce((s, i) => s + i.healthCapacity, 0),
    eduAttainment: 0,
  };
  rt.agg = agg;
  rt.aggVersion++;
  rt.communityRatio = communityNow / 100;
  rt.utilCoverage = svc.utilities / 100;
  rt.serviceCoverage = svc.services / 100;
  rt.envScore = env;

  cs.population = population;
  cs.households = agg.households;
  cs.workforce = workforce;
  cs.employed = employed;
  cs.unemployed = unemployed;
  cs.students = students;
  cs.averageHappiness = population === 0 ? 0 : happiness;
  cs.averageIncome = averageIncome;
  cs.tourists = tourists;
  cs.ageGroups = { children, adults, seniors };
  cs.migrationNet = migrationNet;

  // --- detailed citizens ----------------------------------------------
  reconcileDetails(state, rt, cs, rng);

  rt.initialized = true;
}

/* ------------------------------------------------------------------ */
/* Detailed citizens                                                   */
/* ------------------------------------------------------------------ */

function pickWeightedInfo(rng: Rng, infos: BuildingInfo[], weightOf: (i: BuildingInfo) => number): BuildingInfo | null {
  if (infos.length === 0) return null;
  let sum = 0;
  const ws: number[] = new Array(infos.length);
  for (let i = 0; i < infos.length; i++) {
    const w = Math.max(0, weightOf(infos[i]));
    ws[i] = w;
    sum += w;
  }
  if (sum <= 0) return infos[rng.int(0, infos.length)];
  let r = rng.next() * sum;
  for (let i = 0; i < infos.length; i++) {
    r -= ws[i];
    if (r <= 0) return infos[i];
  }
  return infos[infos.length - 1];
}

function profileFor(rt: CitizenRuntime, id: string): DetailProfile {
  let p = rt.profiles.get(id);
  if (!p) {
    p = {
      off: hash01(id + ':off'),
      shop: hash01(id + ':shop'),
      lei: hash01(id + ':lei'),
      health: hash01(id + ':hea'),
    };
    rt.profiles.set(id, p);
  }
  return p;
}

function updateDailyNeeds(c: Citizen, day: number): void {
  const sickProb = c.tourist ? 0.012 : 0.03;
  c.sick = hash01(c.id + ':sick:' + day) < sickProb;
  c.needHealth = c.sick ? 0.85 + 0.15 * hash01(c.id + ':nh:' + day) : hash01(c.id + ':nh:' + day) * 0.55;
  c.needShopping = hash01(c.id + ':ns:' + day);
  c.needLeisure = hash01(c.id + ':nl:' + day);
}

function availableCommuteModes(rt: CitizenRuntime): { mode: CommuteMode; w: number }[] {
  const m = rt.transitModes;
  const out: { mode: CommuteMode; w: number }[] = [];
  out.push({ mode: 'walk', w: 0.08 });
  out.push({ mode: 'bike', w: 0.1 });
  if (m.has('bus')) out.push({ mode: 'bus', w: 0.17 });
  if (m.has('metro')) out.push({ mode: 'metro', w: 0.13 });
  if (m.has('train')) out.push({ mode: 'train', w: 0.06 });
  if (m.has('tram')) out.push({ mode: 'tram', w: 0.05 });
  if (m.has('taxi')) out.push({ mode: 'taxi', w: 0.03 });
  // car weight added by caller based on ownership.
  return out;
}

function chooseMode(rng: Rng, rt: CitizenRuntime, carOwned: boolean, income: number): CommuteMode {
  const opts = availableCommuteModes(rt);
  const transitW = opts.reduce((s, o) => s + (o.mode !== 'walk' && o.mode !== 'bike' ? o.w : 0), 0);
  let carW = carOwned ? 0.5 : 0.14;
  if (carOwned) carW += clamp(income / 120000, 0, 0.2);
  if (opts.length <= 2) {
    // no transit available: mostly walk/bike/car
    opts[0].w = carOwned ? 0.1 : 0.55;
    opts[1].w = carOwned ? 0.2 : 0.3;
  }
  opts.push({ mode: 'car', w: carW });
  if (transitW <= 0 && carOwned) opts[opts.length - 1].w = 0.7;
  let sum = 0;
  for (const o of opts) sum += o.w;
  let r = rng.next() * sum;
  for (const o of opts) {
    r -= o.w;
    if (r <= 0) return o.mode;
  }
  return carOwned ? 'car' : 'walk';
}

function sectorWageMult(cat: BuildingCategory | undefined): number {
  switch (cat) {
    case 'commercial': return 1.03;
    case 'government': return 1.08;
    case 'industrial': return 0.94;
    case 'transport': return 1.0;
    case 'healthcare': return 1.12;
    case 'education': return 1.02;
    case 'utility': return 1.0;
    case 'tourism': return 0.92;
    default: return 0.97;
  }
}

function createResident(
  state: GameState,
  rt: CitizenRuntime,
  cs: CitizenState,
  rng: Rng,
  home: BuildingInfo,
  householdId: string,
): Citizen {
  const id = `ctz_${cs.nextId++}`;
  const name = randomPersonName(rng);
  const u = rng.next();
  let age: number;
  if (u < CHILD_SHARE) age = 1 + rng.int(0, 17);
  else if (u < CHILD_SHARE + ADULT_SHARE) age = 18 + rng.int(0, 42);
  else age = 60 + rng.int(0, 27);

  let education: 0 | 1 | 2 | 3;
  let student = false;
  if (age < 18) {
    education = 0;
    student = true;
  } else if (age <= 22) {
    student = rng.chance(0.62);
    education = student ? 2 : (rng.chance(0.5) ? 1 : 2);
  } else {
    const e = rng.next();
    education = e < 0.1 ? 0 : e < 0.24 ? 1 : e < 0.62 ? 2 : 3;
    student = false;
  }

  // School building for students.
  let schoolBuildingId: string | null = null;
  if (student && rt.eduInfos.length > 0) {
    const wantKind: BuildingInfo['eduKind'] = age < 18 ? 'school' : (age >= 23 ? 'university' : 'college');
    const matching = rt.eduInfos.filter((i) => i.eduKind === wantKind);
    const list = matching.length > 0 ? matching : rt.eduInfos;
    const chosen = pickWeightedInfo(rng, list, (i) => i.eduCapacity + 1);
    if (chosen) schoolBuildingId = chosen.id;
  }

  // Employment.
  const agg = rt.agg;
  const empRate = agg.laborForce > 0 ? clamp(agg.employed / agg.laborForce, 0.04, 0.99) : 0;
  const eligible = age >= 18 && !student;
  let workBuildingId: string | null = null;
  let employed = false;
  let income = 0;
  if (eligible && rt.jobInfos.length > 0 && rng.chance(empRate)) {
    const work = pickWeightedInfo(rng, rt.jobInfos, (i) => i.jobs);
    if (work) {
      workBuildingId = work.id;
      employed = true;
      const lvl = 1 + 0.07 * Math.max(0, finiteOr(work.building.level, 1) - 1);
      const wage = EDU_WAGE[education] * sectorWageMult(work.category) * lvl * rng.range(0.82, 1.22);
      income = Math.max(0, Math.round(wage));
    }
  }
  const carOwned = rng.chance(clamp(0.28 + (income > 0 ? 0.28 : 0) + (education >= 2 ? 0.12 : 0), 0.2, 0.8));
  const commuteMode = chooseMode(rng, rt, carOwned, income);
  const savings = employed ? Math.round(income * rng.range(0.08, 0.7)) : Math.round(rng.range(0, 18000));

  const c: Citizen = {
    id,
    name,
    age,
    householdId,
    homeBuildingId: home.id,
    workBuildingId,
    schoolBuildingId,
    education,
    income,
    savings,
    happiness: agg.averageHappiness || 50,
    employed,
    student,
    commuteMode,
    carOwned,
    activity: 'home',
    needHealth: 0,
    needShopping: rng.next(),
    needLeisure: rng.next(),
    sick: false,
    tourist: false,
  };
  const day = Math.floor(finiteOr(state.time?.totalMinutes, 0) / 1440);
  updateDailyNeeds(c, day);
  profileFor(rt, id);
  return c;
}

function createTourist(state: GameState, rt: CitizenRuntime, cs: CitizenState, rng: Rng): Citizen {
  const id = `ctz_${cs.nextId++}`;
  const name = randomPersonName(rng, { tourist: true });
  const age = 20 + rng.int(0, 48);
  const hotel = pickWeightedInfo(rng, rt.hotelInfos, (i) => i.hotelRooms * 2 + i.attractiveness * 0.2 + 1);
  const income = Math.round(rng.range(60000, 220000));
  const c: Citizen = {
    id,
    name,
    age,
    householdId: `tour_${id}`,
    homeBuildingId: hotel ? hotel.id : null,
    workBuildingId: null,
    schoolBuildingId: null,
    education: rng.chance(0.6) ? 3 : 2,
    income,
    savings: Math.round(income * rng.range(0.5, 2.5)),
    happiness: 72,
    employed: false,
    student: false,
    commuteMode: rng.chance(0.5) ? 'taxi' : 'walk',
    carOwned: false,
    activity: 'tourist',
    needHealth: 0.1,
    needShopping: rng.next(),
    needLeisure: rng.next(),
    sick: false,
    tourist: true,
  };
  const day = Math.floor(finiteOr(state.time?.totalMinutes, 0) / 1440);
  updateDailyNeeds(c, day);
  profileFor(rt, id);
  return c;
}

function reconcileDetails(state: GameState, rt: CitizenRuntime, cs: CitizenState, rng: Rng): void {
  const cap = detailedCapOf(state);
  const pop = cs.population;
  const tourists = cs.tourists;
  const listed = Array.isArray(cs.citizens) ? cs.citizens : [];

  const activeHomes = rt.resInfos.filter((i) => i.housing > 0 && (rt.occFloat.get(i.id) ?? 0) > 0.25);
  const homeById = new Map<string, BuildingInfo>();
  for (const h of activeHomes) homeById.set(h.id, h);

  const keptRes: Citizen[] = [];
  const keptTour: Citizen[] = [];
  for (const c of listed) {
    if (!c || typeof c.id !== 'string') continue;
    if (c.tourist) {
      if (c.homeBuildingId && rt.byId.has(c.homeBuildingId)) keptTour.push(c);
      else if (rt.hotelInfos.length > 0 && tourists > 0) keptTour.push(c);
    } else if (c.homeBuildingId && homeById.has(c.homeBuildingId)) {
      keptRes.push(c);
    }
  }

  const targetRes = Math.min(cap, Math.max(0, Math.round(pop)));
  const maxTourSlots = Math.min(Math.floor(cap * 0.12), Math.max(0, Math.round(tourists)));
  const targetTour = Math.min(maxTourSlots, keptTour.length + Math.floor(cap * 0.12));

  if (keptRes.length > targetRes) keptRes.length = targetRes;
  if (keptTour.length > targetTour) keptTour.length = targetTour;

  // Residents per home: proportional to occupancy.
  const weights = activeHomes.map((h) => rt.occFloat.get(h.id) ?? 0);
  const alloc = largestRemainder(weights, targetRes);
  const curByHome = new Map<string, number>();
  for (const c of keptRes) curByHome.set(c.homeBuildingId as string, (curByHome.get(c.homeBuildingId as string) ?? 0) + 1);

  for (let hi = 0; hi < activeHomes.length; hi++) {
    const home = activeHomes[hi];
    const want = alloc[hi];
    let cur = curByHome.get(home.id) ?? 0;
    const hhSize = 3 + Math.floor(hash01(home.id + ':hhsz') * 2.999);
    while (cur < want && keptRes.length + keptTour.length < cap) {
      const householdId = `hh_${home.id}_${Math.floor(cur / hhSize)}`;
      keptRes.push(createResident(state, rt, cs, rng, home, householdId));
      cur++;
    }
  }

  // Tourists.
  // keptTour already ≤ targetTour; top up to the desired detail tourist count.
  const desiredTour = Math.min(cap - keptRes.length, Math.max(0, Math.min(maxTourSlots, tourists)));
  while (keptTour.length < desiredTour) {
    keptTour.push(createTourist(state, rt, cs, rng));
  }
  if (keptRes.length + keptTour.length > cap) {
    keptTour.length = Math.max(0, cap - keptRes.length);
  }

  const combined = keptRes.concat(keptTour);
  cs.citizens = combined;
  rt.detailResCount = keptRes.length;

  // Profiles housekeeping.
  if (rt.profiles.size > cap * 2 + 64) {
    const live = new Set<string>();
    for (const c of combined) live.add(c.id);
    for (const id of Array.from(rt.profiles.keys())) if (!live.has(id)) rt.profiles.delete(id);
  }
  // initialise needs for freshly created (already done) & day marker
  rt.detailDay = Math.floor(finiteOr(state.time?.totalMinutes, 0) / 1440);
}

/* ------------------------------------------------------------------ */
/* Per-tick schedules & pedestrians                                    */
/* ------------------------------------------------------------------ */

function activityFor(c: Citizen, prof: DetailProfile, h: number): CitizenActivity {
  const off = prof.off;
  if (c.sick && h >= 8.5 && h < 17.5 && !c.tourist) return 'healthcare';
  if (c.tourist) {
    if (h < 7.5 + off || h >= 22.5) return 'home';
    return prof.shop > 0.5 ? 'tourist' : 'visiting';
  }
  const works = c.employed && c.workBuildingId != null;
  const schoolAge = c.age < 18 || (c.student && c.age < 23 && !works);
  if (schoolAge) {
    const start = 8 + off * 0.6;
    const end = 14.5 + off * 0.4;
    if (h < 6.6 + off * 0.5 || h >= 22 + off * 0.5) return 'home';
    if (h >= start - 0.75 && h < start) return 'commuting';
    if (h >= start && h < end) return c.schoolBuildingId ? 'school' : 'home';
    if (h >= end && h < end + 0.85) return c.schoolBuildingId ? 'commuting' : 'home';
    if (h >= 15.4 && h < 17.3) return prof.shop > 0.55 ? 'shopping' : 'leisure';
    if (h >= 17.3 && h < 21.5) return prof.lei > 0.5 ? 'leisure' : 'home';
    return 'home';
  }
  if (works) {
    const start = 9 - off * 0.5;
    const end = 17.5 + off * 0.5;
    if (h < 6.4 || h >= 22.5 + off * 0.4) return 'home';
    if (h >= start - 0.9 && h < start) return 'commuting';
    if (h >= start && h < 12.5) return 'working';
    if (h >= 12.5 && h < 13.5) return prof.shop > 0.6 ? 'shopping' : 'leisure';
    if (h >= 13.5 && h < end) return 'working';
    if (h >= end && h < end + 0.9) return 'commuting';
    if (h >= end + 0.9 && h < 21.2 + off * 0.4) {
      if (prof.health > 0.88 && c.needHealth > 0.58) return 'healthcare';
      return prof.shop > 0.55 ? 'shopping' : 'leisure';
    }
    return 'home';
  }
  // Non-working adults / seniors.
  if (h < 7 + off * 0.5 || h >= 22 + off * 0.3) return 'home';
  if (c.age < 60 && !c.student && h >= 8.5 && h < 16) return 'unemployed';
  if (prof.health > 0.82 && c.needHealth > 0.55 && h >= 9 && h < 19) return 'healthcare';
  if (h >= 8.5 && h < 20.5) return prof.shop > 0.55 ? 'shopping' : 'leisure';
  return 'home';
}

function scheduleCounts(rt: CitizenRuntime): ScheduleCounts {
  const s: ScheduleCounts = {
    commutingCar: 0, commutingTransit: 0, walking: 0, working: 0, school: 0,
    shoppingLeisure: 0, touristsActive: 0, healthcare: 0,
  };
  const cs = rt.lastState?.citizens;
  if (!cs) return s;
  for (let i = 0; i < cs.citizens.length; i++) {
    const c = cs.citizens[i];
    switch (c.activity) {
      case 'commuting':
        if (c.commuteMode === 'car' || c.commuteMode === 'taxi') s.commutingCar++;
        else if (c.commuteMode === 'walk') s.walking++;
        else if (c.commuteMode === 'bike') s.walking++;
        else s.commutingTransit++;
        break;
      case 'working': s.working++; break;
      case 'school': s.school++; break;
      case 'shopping':
      case 'leisure': s.shoppingLeisure++; break;
      case 'tourist':
      case 'visiting': s.touristsActive++; break;
      case 'healthcare': s.healthcare++; break;
      default: break;
    }
  }
  return s;
}

function updateCitizenDynamics(state: GameState, rt: CitizenRuntime, totalMinutes: number): void {
  const cs = ensureCitizenState(state);
  const day = Math.floor(totalMinutes / 1440);
  const mod = ((totalMinutes % 1440) + 1440) % 1440;
  const h = mod / 60;
  if (rt.detailDay !== day) {
    rt.detailDay = day;
    for (const c of cs.citizens) updateDailyNeeds(c, day);
  }
  let resCount = 0;
  for (let i = 0; i < cs.citizens.length; i++) {
    const c = cs.citizens[i];
    if (!c.tourist) resCount++;
    const prof = profileFor(rt, c.id);
    c.activity = activityFor(c, prof, h);
  }
  rt.detailResCount = resCount;
  rt.schedule = scheduleCounts(rt);
  buildPeds(state, rt, totalMinutes);
}

/* ------------------------------------------------------------------ */
/* Pedestrians                                                         */
/* ------------------------------------------------------------------ */

function anchorForActivity(c: Citizen, rt: CitizenRuntime): BuildingInfo | null {
  switch (c.activity) {
    case 'working':
      return c.workBuildingId ? rt.byId.get(c.workBuildingId) ?? null : null;
    case 'school':
      return c.schoolBuildingId ? rt.byId.get(c.schoolBuildingId) ?? null : null;
    case 'tourist':
    case 'visiting':
      if (rt.hotelInfos.length > 0) {
        const idx = Math.floor(hash01(c.id + ':hub') * rt.hotelInfos.length) % rt.hotelInfos.length;
        return rt.hotelInfos[idx];
      }
      return c.homeBuildingId ? rt.byId.get(c.homeBuildingId) ?? null : null;
    case 'shopping':
    case 'leisure':
    case 'healthcare': {
      const list = c.activity === 'healthcare' && rt.healthInfos.length > 0 ? rt.healthInfos
        : rt.amenityInfos.length > 0 ? rt.amenityInfos
        : rt.jobInfos;
      if (list.length > 0) {
        const idx = Math.floor(hash01(c.id + ':hub') * list.length) % list.length;
        return list[idx];
      }
      return c.workBuildingId ? rt.byId.get(c.workBuildingId) ?? null : null;
    }
    case 'commuting': {
      const useWork = hash01(c.id + ':cm') > 0.5;
      if (useWork && c.workBuildingId) return rt.byId.get(c.workBuildingId) ?? null;
      if (c.schoolBuildingId) return rt.byId.get(c.schoolBuildingId) ?? null;
      return c.homeBuildingId ? rt.byId.get(c.homeBuildingId) ?? null : null;
    }
    case 'unemployed':
      return c.homeBuildingId ? rt.byId.get(c.homeBuildingId) ?? null : null;
    default:
      return null;
  }
}

function addPedAround(
  state: GameState,
  out: RenderPedestrian[],
  key: string,
  base: BuildingInfo | { x: number; z: number; radius: number },
  totalMinutes: number,
  colorKey: string,
): void {
  const h1 = hash01(key + ':a');
  const h2 = hash01(key + ':b');
  const speed = 0.018 + h2 * 0.03;
  const ang = h1 * Math.PI * 2 + totalMinutes * speed;
  const r = (base.radius || 6) + 3.5 + h2 * 9;
  const x = base.x + Math.cos(ang) * r;
  const z = base.z + Math.sin(ang) * r;
  const y = terrainHeight(state.terrain, x, z) + 0.06;
  const heading = ang + Math.PI / 2;
  out.push({ id: key, x, y, z, heading, color: colorFromKey(colorKey) });
}

/** A commuter on foot: moves along sidewalks / footways / footbridges / underpasses. */
function walkingPed(rt: CitizenRuntime, c: Citizen, totalMinutes: number, budget: { routes: number }): RenderPedestrian | null {
  const destId = c.workBuildingId ?? c.schoolBuildingId;
  const home = c.homeBuildingId ? rt.byId.get(c.homeBuildingId) : undefined;
  const dest = destId ? rt.byId.get(destId) : undefined;
  if (!rt.graph || !home || !dest) return null;
  const key = `${home.id}|${dest.id}`;
  let route = rt.walkRoutes.get(key);
  if (route === undefined) {
    if (budget.routes <= 0) return null; // bounded work per tick; routed on a later one
    budget.routes--;
    route = findWalkRoute(rt.graph, home, dest);
    rt.walkRoutes.set(key, route);
  }
  if (!route || route.length < 1) return null;
  // ~4.8 km/h, ping-pong between home and destination.
  const along = (totalMinutes * 80 + hash01(c.id + ':walk') * route.length * 2) % (route.length * 2);
  let left = along > route.length ? route.length * 2 - along : along;
  const pts = route.points;
  let i = 1;
  let seg = Math.hypot(pts[1].x - pts[0].x, pts[1].z - pts[0].z);
  while (i < pts.length - 1 && left > seg) {
    left -= seg;
    i++;
    seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  const a = pts[i - 1];
  const b = pts[i];
  const f = seg > 1e-6 ? clamp(left / seg, 0, 1) : 0;
  const sign = along > route.length ? -1 : 1;
  return {
    id: `ped_${c.id}`,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
    heading: Math.atan2(sign * (b.x - a.x), sign * (b.z - a.z)),
    color: colorFromKey(c.id),
    underground: b.tunnel,
  };
}

function buildPeds(state: GameState, rt: CitizenRuntime, totalMinutes: number): void {
  const cs = state.citizens;
  const out: RenderPedestrian[] = [];
  const density = clamp(finiteOr(state.settings?.simulationDensity, 0.75), 0.25, 1.5);
  const rawCap = Math.min(PED_RAW_CAP, Math.max(30, Math.round(210 * density)));
  const cits = cs?.citizens ?? [];

  const key = rt.graph ? `${rt.graph.version}|${rt.graph.roadList.filter((r) => r.blocked).map((r) => r.roadId)}` : '';
  if (key !== rt.walkKey) { rt.walkKey = key; rt.walkRoutes.clear(); }
  const budget = { routes: 6 };
  for (let i = 0; i < cits.length && out.length < rawCap; i++) {
    const c = cits[i];
    if (c.activity === 'home') continue;
    if (c.activity === 'commuting' && (c.commuteMode === 'walk' || c.commuteMode === 'bike')) {
      const walker = walkingPed(rt, c, totalMinutes, budget);
      if (walker) { out.push(walker); continue; }
    }
    const anchor = anchorForActivity(c, rt);
    if (!anchor) continue;
    // Skip sleep/waiting workers at home handled by activity; distribute pedestrians at activity hubs.
    addPedAround(state, out, `ped_${c.id}`, anchor, totalMinutes, c.id);
  }

  // Ambient pedestrians around amenities/residential when detailed agents are sparse.
  const ambTarget = Math.min(rawCap, Math.round(36 + 96 * clamp(rt.agg.population / 60000, 0, 1) * density));
  if (out.length < ambTarget) {
    const hubs: BuildingInfo[] = [];
    if (rt.amenityInfos.length > 0) hubs.push(...rt.amenityInfos);
    if (hubs.length === 0) hubs.push(...rt.resInfos);
    if (hubs.length > 0) {
      let k = 0;
      let guard = 0;
      // Round-robin over hubs, weighted by hub index hash for placement variety.
      while (out.length < ambTarget && guard++ < ambTarget * 3) {
        const hub = hubs[k % hubs.length];
        k++;
        if (!hub) break;
        addPedAround(state, out, `ped_amb_${hub.id}_${Math.floor(k / hubs.length)}`, hub, totalMinutes, `${hub.id}:${k % 7}`);
      }
    }
  }
  rt.peds = out;
}

/* ------------------------------------------------------------------ */
/* Tick entry                                                          */
/* ------------------------------------------------------------------ */

export interface CitizenTickDeps {
  graph: RoadGraph | null;
  rng: Rng;
}

export function citizensTick(state: GameState, rt: CitizenRuntime, deps: CitizenTickDeps): void {
  ensureCitizenState(state);
  rt.graph = deps.graph;
  const total = finiteOr(state.time?.totalMinutes, 0);
  const sig = buildingSignature(state);
  const sigChanged = sig !== rt.buildingSig || rt.buildings.length === 0 || !rt.initialized;
  const elapsed = rt.lastState === state && total >= rt.lastAggMinute ? clamp(total - rt.lastAggMinute, 0, 1440) : 0;
  const aggDue = sigChanged || total - rt.lastAggMinute >= AGG_INTERVAL_MIN || total < rt.lastAggMinute;
  if (aggDue) {
    const step = rt.initialized && total >= rt.lastAggMinute ? elapsed : 0;
    runAggregate(state, rt, deps.graph, step, sig, total, deps.rng);
    rt.lastAggMinute = total;
    rt.lastState = state;
  }
  updateCitizenDynamics(state, rt, total);
}

export function citizensRenderPeds(rt: CitizenRuntime, maxCount: number): RenderPedestrian[] {
  return thinEvenly(rt.peds, Math.min(PED_RENDER_CAP, Math.max(0, Math.round(maxCount))));
}

/** Aggregate trip anchors for traffic spawning (safe before first aggregate). */
export function citizenTrafficSource(rt: CitizenRuntime, transitUse: number): {
  agg: { population: number; jobsTotal: number; jobsBySector: SectorJobs };
  resAnchors: TripAnchor[];
  jobAnchors: TripAnchor[];
  indAnchors: TripAnchor[];
  comAnchors: TripAnchor[];
  safetyAnchors: TripAnchor[];
  hotelAnchors: TripAnchor[];
  commutingCars: number;
  residentDetailCount: number;
  transitUse: number;
} {
  return {
    agg: { population: rt.agg.population, jobsTotal: rt.agg.jobsTotal, jobsBySector: rt.agg.jobsBySector },
    resAnchors: rt.resAnchors,
    jobAnchors: rt.jobAnchors,
    indAnchors: rt.indAnchors,
    comAnchors: rt.comAnchors,
    safetyAnchors: rt.safetyAnchors,
    hotelAnchors: rt.hotelAnchors,
    commutingCars: rt.schedule.commutingCar,
    residentDetailCount: rt.detailResCount,
    transitUse,
  };
}
