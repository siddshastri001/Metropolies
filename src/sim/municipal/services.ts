/**
 * Public services: facilities (health, education, police, fire, waste) and utilities
 * (power, water, sewage) including per-building connection logic.
 */
import type { DepartmentId, FacilityServiceKind, GameState } from '../../core/types';
import type { BInfo, CityScan, Facility } from './scan';
import { ageFractions, facilityText } from './scan';
import { approach, clamp, clamp01, num } from './util';
import { DEPARTMENT_DEF_BY_ID } from './catalog';

/* ------------------------------------------------------------------ */
/* Facilities                                                          */
/* ------------------------------------------------------------------ */

const KIND_DEPT: Partial<Record<FacilityServiceKind, DepartmentId>> = {
  health: 'healthcare',
  education: 'education',
  police: 'police',
  fire: 'fire',
  waste: 'environment',
  park: 'environment',
};

/** Department funding multiplier on capacity/quality: 0.55 at zero budget, 1.0 at base budget, 1.11 at 125%+. */
export function departmentFundMul(state: GameState, dept: DepartmentId): number {
  const d = state.municipal.departments[dept];
  const base = DEPARTMENT_DEF_BY_ID[dept]?.baseBudget ?? 1;
  const f = base > 0 ? clamp(num(d?.budget, base) / base, 0, 1.25) : 1;
  return 0.55 + 0.45 * f;
}

export function staffingFactor(b: { staffing?: number | null }): number {
  return clamp(num(b.staffing, 1), 0.25, 1.5);
}

export function budgetFactor(b: { serviceBudget?: number | null }, upkeep: number): number {
  if (b.serviceBudget === null || b.serviceBudget === undefined || !Number.isFinite(b.serviceBudget)) return 1;
  return clamp(b.serviceBudget / Math.max(0.01, upkeep), 0.3, 1.3);
}

/** Monthly operating cost of a building (₹M) honouring staffing / service budget. */
export function operatingCost(info: BInfo): number {
  const b = info.b;
  if (b.serviceBudget !== null && b.serviceBudget !== undefined && Number.isFinite(b.serviceBudget)) return Math.max(0, b.serviceBudget);
  return Math.max(0, num(info.t.upkeep)) * (info.t.services?.length ? 0.4 + 0.6 * staffingFactor(b) : 1);
}

export function buildFacilities(state: GameState, scan: CityScan): void {
  for (const k of Object.keys(scan.facilities) as FacilityServiceKind[]) scan.facilities[k].length = 0;
  const mods = scan.mods;
  const fundMul: Partial<Record<DepartmentId, number>> = {};
  for (const info of scan.active) {
    const t = info.t;
    const b = info.b;
    const specs = t.services ?? [];
    const text = facilityText(t);
    let first = true;
    let hasWasteSpec = false;
    for (const spec of specs) {
      if (spec.kind === 'waste') hasWasteSpec = true;
      const dept = KIND_DEPT[spec.kind];
      let fm = 1;
      if (dept) fm = fundMul[dept] ?? (fundMul[dept] = departmentFundMul(state, dept));
      const staffF = staffingFactor(b);
      const budgetF = budgetFactor(b, num(t.upkeep));
      let baseCap = first && b.capacityOverride !== null && b.capacityOverride !== undefined ? num(b.capacityOverride) : num(spec.capacity);
      if (spec.kind === 'waste' && num(t.wasteCapacity) > 0 && !(first && b.capacityOverride)) baseCap = num(t.wasteCapacity);
      first = false;
      let quality = num(spec.quality, 60) * (0.7 + 0.3 * Math.min(1.2, staffF)) * (0.75 + 0.25 * Math.min(1.2, budgetF)) * (0.85 + 0.15 * fm);
      if (b.powered === false) quality *= 0.92;
      if (spec.kind === 'health') quality += mods.healthQuality;
      if (spec.kind === 'education') quality += mods.educationQuality;
      quality = clamp(quality, 0, 100);
      scan.facilities[spec.kind].push({
        info,
        kind: spec.kind,
        text,
        x: b.x,
        z: b.z,
        radius: Math.max(50, num(spec.radius, 600)),
        baseCap,
        cap: Math.max(0, baseCap * staffF * budgetF * fm),
        quality,
        staffFactor: staffF,
        budgetFactor: budgetF,
      });
    }
    if (!hasWasteSpec && num(t.wasteCapacity) > 0) {
      const fm = fundMul.environment ?? (fundMul.environment = departmentFundMul(state, 'environment'));
      const staffF = staffingFactor(b);
      const budgetF = budgetFactor(b, num(t.upkeep));
      const baseCap = b.capacityOverride !== null && b.capacityOverride !== undefined ? num(b.capacityOverride) : num(t.wasteCapacity);
      scan.facilities.waste.push({
        info, kind: 'waste', text, x: b.x, z: b.z, radius: 3000, baseCap,
        cap: Math.max(0, baseCap * staffF * budgetF * fm), quality: clamp(60 * (0.7 + 0.3 * staffF), 0, 100), staffFactor: staffF, budgetFactor: budgetF,
      });
    }
  }
}

/** Soft coverage (1 inside radius, fading to 0 at 1.25 × radius) of a point by a facility list. */
export function coverageAt(list: Facility[], x: number, z: number, minCap = 0): number {
  let best = 0;
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (f.cap <= minCap) continue;
    const dx = f.x - x;
    const dz = f.z - z;
    const r = f.radius;
    const lim = r * 1.25;
    const d2 = dx * dx + dz * dz;
    if (d2 > lim * lim) continue;
    if (d2 <= r * r) return 1;
    const c = (lim - Math.sqrt(d2)) / (lim - r);
    if (c > best) best = c;
  }
  return best;
}

interface CoverageResult {
  coverage: number;
}

/** Fills per-building coverage flags and returns population-weighted coverage for each kind. */
export function computeCoverage(scan: CityScan, supportFilter?: Partial<Record<FacilityServiceKind, (f: Facility) => boolean>>): Record<'health' | 'education' | 'police' | 'fire' | 'park', CoverageResult> {
  const kinds = ['health', 'education', 'police', 'fire', 'park'] as const;
  const lists = {} as Record<(typeof kinds)[number], Facility[]>;
  for (const k of kinds) {
    const fl = scan.facilities[k];
    const filter = supportFilter?.[k];
    lists[k] = filter ? fl.filter(filter) : fl;
  }
  const sumW = { health: 0, education: 0, police: 0, fire: 0, park: 0 };
  const cov = { health: 0, education: 0, police: 0, fire: 0, park: 0 };
  for (const info of scan.active) {
    const resW = info.popWeight;
    const fireW = info.cat === 'decorative' ? 0 : 1;
    for (const k of kinds) {
      const c = coverageAt(lists[k], info.x, info.z);
      info.cov[k] = c;
      const w = k === 'fire' ? fireW : resW;
      sumW[k] += w;
      cov[k] += c * w;
    }
  }
  const out = {} as Record<(typeof kinds)[number], CoverageResult>;
  for (const k of kinds) out[k] = { coverage: sumW[k] > 0 ? clamp01(cov[k] / sumW[k]) : 0 };
  return out;
}

/* ------------------------------------------------------------------ */
/* Service metrics                                                     */
/* ------------------------------------------------------------------ */

function sum<T>(list: T[], f: (x: T) => number): number {
  let s = 0;
  for (const x of list) s += f(x);
  return s;
}

function weightedQuality(list: Facility[]): number {
  let w = 0;
  let q = 0;
  for (const f of list) {
    const wt = Math.max(0.01, f.cap);
    w += wt;
    q += f.quality * wt;
  }
  return w > 0 ? q / w : 0;
}

function overloadPenalty(util: number): number {
  return util > 1 ? Math.min(35, (util - 1) * 30) : 0;
}

function jobsOf(f: Facility): number {
  return num(f.info.t.jobs, Math.max(2, f.baseCap * 0.2)) * f.staffFactor;
}

export interface ServiceContext {
  dtMinutes: number;
  pollution: number; // 0..100
  heatwave: boolean;
  congestion: number; // 0..1
}

export function computeServices(state: GameState, scan: CityScan, sc: ServiceContext): void {
  const s = state.services;
  const dep = state.municipal.departments;
  const mods = scan.mods;
  const cov = computeCoverage(scan, {
    police: (f) => !/prison|jail|court|forensic/.test(f.text),
  });
  const pop = scan.pop;
  const age = ageFractions(state);
  const cz = state.citizens;

  /* ---- Health ---- */
  {
    const list = scan.facilities.health;
    const h = s.health;
    const cap = sum(list, (f) => f.cap);
    let sickFrac = 0;
    if (cz && cz.citizens && cz.citizens.length >= 20) {
      let sick = 0;
      for (const c of cz.citizens) if (c.sick) sick++;
      sickFrac = sick / cz.citizens.length;
    }
    const demand =
      pop * (0.003 * (1 + 2 * (age.seniors - 0.15)) + sickFrac * 0.05) * (1 + sc.pollution / 250) * (sc.heatwave ? 1.15 : 1) * mods.healthDemandMul;
    const clinics = list.filter((f) => /clinic|dispensary|health ?cent|phc/.test(f.text)).length;
    const util = cap > 0 ? demand / cap : demand > 0 ? 2 : 0;
    const staff = sum(list, jobsOf);
    h.facilities = list.length;
    h.clinics = clinics;
    h.hospitals = list.length - clinics;
    h.capacity = Math.round(cap);
    h.beds = Math.round(cap);
    h.demand = Math.round(demand * 10) / 10;
    h.utilization = util;
    h.patients = Math.round(Math.min(demand, cap));
    h.staff = Math.round(staff);
    h.doctors = Math.round(staff * 0.25);
    h.nurses = Math.round(staff * 0.5);
    h.ambulances = sum(list, (f) => (/clinic|dispensary/.test(f.text) ? 0 : Math.max(1, Math.ceil(f.cap / 60))));
    h.coverage = cov.health.coverage;
    h.waitingTime = cap > 0 ? Math.min(480, 5 + 120 * Math.max(0, util - 0.6)) : demand > 0 ? 480 : 0;
    h.responseTime = cap > 0 ? 6 + 14 * (1 - h.coverage) + 6 * Math.min(2, util) : demand > 0 ? 60 : 0;
    h.quality = list.length ? clamp(weightedQuality(list) - overloadPenalty(util), 0, 100) : 0;
    h.budget = num(dep.healthcare?.budget);
  }

  /* ---- Education ---- */
  {
    const list = scan.facilities.education;
    const e = s.education;
    const cap = sum(list, (f) => f.cap);
    const studentsDemand = cz && num(cz.students) > 0 ? num(cz.students) : pop * (age.children * 0.9 + 0.06);
    const util = cap > 0 ? studentsDemand / cap : studentsDemand > 0 ? 2 : 0;
    e.facilities = list.length;
    e.capacity = Math.round(cap);
    e.demand = Math.round(studentsDemand);
    e.utilization = util;
    e.students = Math.round(Math.min(studentsDemand, cap));
    e.universities = list.filter((f) => /universit/.test(f.text)).length;
    e.colleges = list.filter((f) => !/universit/.test(f.text) && /college|institute|polytechnic|vocational|engineering/.test(f.text)).length;
    e.schools = list.filter((f) => !/universit|college|institute|polytechnic|library|lab\b/.test(f.text) && /school|kindergarten|nursery|academy|primary|secondary|education/.test(f.text)).length;
    if (e.schools + e.colleges + e.universities === 0 && list.length > 0) e.schools = list.length;
    const staff = sum(list, jobsOf);
    e.staff = Math.round(staff);
    e.teachers = Math.round(staff * 0.75);
    e.coverage = cov.education.coverage;
    e.responseTime = 0;
    e.quality = list.length ? clamp(weightedQuality(list) - overloadPenalty(util), 0, 100) : 0;
    e.budget = num(dep.education?.budget);
    const effective = cov.education.coverage * (studentsDemand > 0 ? Math.min(1, cap / studentsDemand) : 1);
    const target = clamp01(0.5 + 0.45 * effective * (0.6 + 0.4 * e.quality / 100) + mods.literacyBoost);
    e.literacy = approach(num(e.literacy, 0.6), target, sc.dtMinutes, 60 * 1440);
    e.graduatesLastMonth = Math.round(e.students * 0.08 * (0.5 + e.quality / 200));
    e.researchOutput = Math.round(sum(list.filter((f) => /universit|research|lab/.test(f.text)), (f) => f.cap * f.quality / 100) * 0.1 * 10) / 10;
  }

  /* ---- Police ---- */
  {
    const all = scan.facilities.police;
    const stations = all.filter((f) => !/prison|jail|court|forensic/.test(f.text));
    const prisons = all.filter((f) => /prison|jail/.test(f.text));
    const support = all.filter((f) => /court|forensic|cyber/.test(f.text));
    const p = s.police;
    const officers = sum(stations, (f) => f.cap);
    const demand = pop * 0.002 + scan.industrialBuildings * 0.5 + scan.commercialBuildings * 0.2;
    const util = officers > 0 ? demand / officers : demand > 0 ? 2 : 0;
    const effective = cov.police.coverage * (demand > 0 ? Math.min(1.3, officers / demand) : 1);
    const unemployPct = scan.laborForce > 0 ? (scan.unemployed / scan.laborForce) * 100 : 0;
    const happiness = num(cz?.averageHappiness) > 0 ? num(cz?.averageHappiness) : num(state.stats.averageHappiness, 70);
    const crimeBase = 6 + unemployPct * 0.8 + Math.max(0, 75 - happiness) * 0.15 + Math.min(6, pop / 8000);
    const crimeRate = pop > 0 ? clamp(crimeBase * (1 - 0.6 * Math.min(1, effective)) * mods.crimeMul, 0.5, 90) : 0;
    const clearance = clamp(0.15 + 0.55 * Math.min(1, effective) + Math.min(0.2, support.length * 0.05), 0, 0.85);
    p.facilities = all.length;
    p.stations = stations.length;
    p.prisons = prisons.length;
    p.officers = Math.round(officers);
    p.patrolVehicles = Math.round(officers / 4);
    p.capacity = Math.round(officers);
    p.demand = Math.round(demand * 10) / 10;
    p.utilization = util;
    p.staff = Math.round(officers + sum(prisons, jobsOf));
    p.coverage = cov.police.coverage;
    p.crimeRate = Math.round(crimeRate * 100) / 100;
    p.casesSolved = Math.round(((crimeRate * pop) / 1000) * clearance);
    p.prisonCapacity = Math.round(sum(prisons, (f) => f.cap));
    p.prisoners = p.prisonCapacity > 0 ? Math.min(p.prisonCapacity, Math.round((pop / 1000) * crimeRate * 0.12 * clearance)) : 0;
    p.responseTime = officers > 0 ? 4 + 12 * (1 - p.coverage) + 4 * Math.min(2, util) : demand > 0 ? 45 : 0;
    p.quality = stations.length ? clamp(weightedQuality(stations) - overloadPenalty(util), 0, 100) : 0;
    p.budget = num(dep.police?.budget);
  }

  /* ---- Fire ---- */
  {
    const list = scan.facilities.fire;
    const f = s.fire;
    const ff = sum(list, (x) => x.cap * 6); // capacity = fire units/trucks
    const buildingsCount = scan.active.length;
    const demand = buildingsCount * 0.35 + pop * 0.0008 + scan.industrialBuildings * 2;
    const util = ff > 0 ? demand / ff : demand > 0 ? 2 : 0;
    const disasterBonus = Math.min(0.3, list.filter((x) => /disaster|flood|rescue|control/.test(x.text)).length * 0.1);
    f.facilities = list.length;
    f.stations = list.length;
    f.firefighters = Math.round(ff);
    f.trucks = Math.max(list.length, Math.ceil(ff / 6));
    f.capacity = Math.round(ff);
    f.demand = Math.round(demand * 10) / 10;
    f.utilization = util;
    f.staff = Math.round(ff);
    f.coverage = cov.fire.coverage;
    f.disasterReadiness = clamp01(cov.fire.coverage * (demand > 0 ? Math.min(1, ff / demand) : 1) + disasterBonus * (list.length ? 1 : 0));
    f.responseTime = ff > 0 ? 3 + 10 * (1 - f.coverage) + 4 * Math.min(2, util) : demand > 0 ? 30 : 0;
    f.quality = list.length ? clamp(weightedQuality(list) - overloadPenalty(util), 0, 100) : 0;
    f.budget = num(dep.fire?.budget);
  }

  /* ---- Waste ---- */
  {
    const list = scan.facilities.waste;
    const w = s.waste;
    let comSlots = 0;
    let indSlots = 0;
    for (const i of scan.active) {
      if (i.cat === 'commercial') comSlots += i.slots;
      else if (i.cat === 'industrial') indSlots += i.slots;
    }
    const produced = pop * 0.0006 + comSlots * 0.0007 + indSlots * 0.003;
    let cap = sum(list, (f) => f.cap);
    const landfillCap = list.length ? 40000 + sum(list.filter((f) => /landfill/.test(f.text)), (f) => f.cap * 400) : 0;
    if (landfillCap > 0 && num(w.landfillUsed) >= landfillCap) cap *= 0.3;
    const collected = Math.min(produced, cap);
    const recycled = clamp(0.1 + mods.recycling + 0.05 * list.filter((f) => /recycl/.test(f.text)).length, 0, 0.7);
    w.facilities = list.length;
    w.produced = Math.round(produced * 1000) / 1000;
    w.collected = Math.round(collected * 1000) / 1000;
    w.processingCapacity = Math.round(cap * 100) / 100;
    w.capacity = w.processingCapacity;
    w.demand = w.produced;
    w.utilization = cap > 0 ? produced / cap : produced > 0 ? 2 : 0;
    w.recycled = recycled;
    w.uncollected = Math.round((produced - collected) * 1000) / 1000;
    w.landfillCapacity = landfillCap;
    w.landfillUsed = Math.max(0, num(w.landfillUsed) + (collected * (1 - recycled) * 0.6 * sc.dtMinutes) / 1440);
    w.coverage = produced > 0 ? clamp01(collected / produced) : cap > 0 ? 1 : 0;
    w.staff = Math.round(sum(list, jobsOf));
    w.quality = list.length ? clamp(weightedQuality(list) - overloadPenalty(w.utilization), 0, 100) : 0;
    w.responseTime = list.length ? 1 + 3 * Math.min(2, w.utilization) : 0;
    w.budget = num(dep.environment?.budget);
  }

  // Per-building service quality (facility buildings only), with system overload penalty.
  const utilByKind: Partial<Record<FacilityServiceKind, number>> = {
    health: s.health.utilization,
    education: s.education.utilization,
    police: s.police.utilization,
    fire: s.fire.utilization,
    waste: s.waste.utilization,
  };
  for (const k of Object.keys(scan.facilities) as FacilityServiceKind[]) {
    for (const f of scan.facilities[k]) {
      const q = clamp(f.quality - overloadPenalty(utilByKind[k] ?? 0), 0, 100);
      f.info.b.serviceQuality = q;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

export const POWER_REACH = 1500;
export const WATER_REACH = 2500;

export interface UtilityNode {
  x: number;
  z: number;
}

export interface UtilityNetwork {
  powerNodes: UtilityNode[];
  waterNodes: UtilityNode[];
  powerSupplyRatio: number;
  waterSupplyRatio: number;
  battery: number; // MWh stored
}

export interface UtilityContext {
  dtMinutes: number;
  minuteOfDay: number;
  temperature: number;
  cloudCover: number;
  precipitation: number;
  windSpeed: number;
  battery: number;
  /** Extra always-on demand (tunnel systems), MW. */
  extraPowerMW?: number;
}

type PowerKind = 'solar' | 'wind' | 'hydro' | 'nuclear' | 'coal' | 'gas' | 'battery' | 'substation' | 'other';

export function powerKindOf(text: string): PowerKind {
  if (/battery|storage/.test(text)) return 'battery';
  if (/solar|photovolt/.test(text)) return 'solar';
  if (/wind/.test(text)) return 'wind';
  if (/hydro|dam\b/.test(text)) return 'hydro';
  if (/nuclear/.test(text)) return 'nuclear';
  if (/coal|thermal/.test(text)) return 'coal';
  if (/\bgas\b|gas_|_gas/.test(text)) return 'gas';
  if (/substation|transformer/.test(text)) return 'substation';
  return 'other';
}

function daylight(minuteOfDay: number): number {
  const h = minuteOfDay / 60;
  return h <= 6 || h >= 18 ? 0 : Math.sin((Math.PI * (h - 6)) / 12);
}

function powerDemandOf(info: BInfo, tod: number, tempMul: number): number {
  const t = info.t;
  if (!info.active) return 0;
  const pu = num(t.powerUse);
  let d: number;
  if (pu > 0) d = pu;
  else if (info.housing > 0) d = Math.max(info.pop, info.housing * 0.25) * 0.0006 * tod;
  else if (info.cat === 'commercial') d = info.slots * 0.0015;
  else if (info.cat === 'industrial') d = info.slots * 0.006 * (num(t.pollution) > 50 ? 2 : 1);
  else if (info.cat === 'decorative') d = 0.002;
  else d = 0.02 + info.slots * 0.001;
  if (info.b.modules?.includes('solar')) d *= 0.9;
  return d * tempMul;
}

function waterDemandOf(info: BInfo, heat: number): number {
  const t = info.t;
  if (!info.active) return 0;
  const wu = num(t.waterUse);
  if (wu > 0) return wu * heat;
  if (info.housing > 0) return Math.max(info.pop, info.housing * 0.25) * 0.15 * heat;
  if (info.cat === 'commercial') return info.slots * 0.04 * heat;
  if (info.cat === 'industrial') return info.slots * 0.15 * (num(t.pollution) > 50 ? 2 : 1) * heat;
  if (info.cat === 'decorative') return 0.02;
  return 0.5 + info.slots * 0.03;
}

const CRITICAL = new Set(['healthcare', 'safety', 'government', 'utility']);

function allocate(
  infos: { info: BInfo; demand: number; dist: number }[],
  supply: number,
  mark: (info: BInfo, served: boolean) => void,
): number {
  infos.sort((a, b) => {
    const pa = CRITICAL.has(a.info.cat) ? 0 : 1;
    const pb = CRITICAL.has(b.info.cat) ? 0 : 1;
    return pa - pb || a.dist - b.dist;
  });
  let used = 0;
  for (const it of infos) {
    if (used + it.demand <= supply + 1e-9) {
      used += it.demand;
      mark(it.info, true);
    } else {
      mark(it.info, false);
    }
  }
  return used;
}

export function computeUtilities(state: GameState, scan: CityScan, uc: UtilityContext): UtilityNetwork {
  const u = state.services.utilities;
  const mods = scan.mods;
  const tod = uc.minuteOfDay / 60;
  const todFactor = tod >= 18 && tod < 23 ? 1.25 : tod < 5 ? 0.7 : tod >= 5 && tod < 8 ? 1.05 : 1.0;
  const tempMul = (1 + 0.02 * Math.max(0, uc.temperature - 28) + 0.008 * Math.max(0, 12 - uc.temperature)) * mods.powerDemandMul;
  const heatW = (1 + 0.01 * Math.max(0, uc.temperature - 30)) * mods.waterDemandMul;
  const sun = daylight(uc.minuteOfDay);

  const powerNodes: UtilityNode[] = [];
  const waterNodes: UtilityNode[] = [];
  let nameplate = 0;
  let production = 0;
  let batteryRate = 0;
  let plants = 0;
  let waterNameplate = 0;
  let waterSupply = 0;
  let waterPlants = 0;
  let sewageCap = 0;
  let sewagePlants = 0;

  for (const info of scan.active) {
    const t = info.t;
    const b = info.b;
    const pOut = num(t.powerOutput);
    const text = facilityText(t);
    const staffF = Math.min(1, 0.4 + 0.6 * staffingFactor(b));
    if (pOut > 0 || /substation|transformer|battery/.test(text)) {
      powerNodes.push({ x: b.x, z: b.z });
      const kind = powerKindOf(text);
      if (kind === 'battery') {
        batteryRate += pOut;
      } else if (pOut > 0) {
        nameplate += pOut;
        plants++;
        let f = 1;
        if (kind === 'solar') f = sun * (1 - 0.75 * clamp01(uc.cloudCover)) * (1 - 0.3 * clamp01(uc.precipitation));
        else if (kind === 'wind') f = clamp(0.15 + uc.windSpeed / 32, 0.1, 1);
        else if (kind === 'hydro') f = clamp(0.75 + 0.25 * uc.precipitation + 0.1 * uc.cloudCover, 0.6, 1);
        production += pOut * f * staffF;
      }
    }
    if (b.modules?.includes('solar') && !(pOut > 0)) {
      nameplate += 0.4;
      production += 0.4 * sun * (1 - 0.75 * clamp01(uc.cloudCover));
    }
    const wOut = num(t.waterOutput);
    if (wOut > 0 || /pump/.test(text)) {
      waterNodes.push({ x: b.x, z: b.z });
      if (wOut > 0) {
        waterNameplate += wOut;
        waterPlants++;
        waterSupply += wOut * staffF;
      }
    }
    const sCap = num(t.sewageCapacity);
    if (sCap > 0) {
      sewageCap += sCap * staffF;
      sewagePlants++;
    }
  }

  // Per-building demand and reach.
  const reach2P = POWER_REACH * POWER_REACH;
  const reach2W = WATER_REACH * WATER_REACH;
  const pCand: { info: BInfo; demand: number; dist: number }[] = [];
  const wCand: { info: BInfo; demand: number; dist: number }[] = [];
  let totalPowerDemand = 0;
  let reachPowerDemand = 0;
  let totalWaterDemand = 0;
  let reachWaterDemand = 0;
  const reachableP = new Set<BInfo>();

  for (const info of scan.infos) {
    const b = info.b;
    if (!info.active) {
      b.powered = false;
      b.watered = false;
      continue;
    }
    const roadOk = b.roadConnected !== false;
    const pd = powerDemandOf(info, todFactor, tempMul);
    const wd = waterDemandOf(info, heatW);
    totalPowerDemand += pd;
    totalWaterDemand += wd;
    let dP = Infinity;
    for (let i = 0; i < powerNodes.length; i++) {
      const n = powerNodes[i];
      const dx = n.x - info.x;
      const dz = n.z - info.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < dP) dP = d2;
    }
    let dW = Infinity;
    for (let i = 0; i < waterNodes.length; i++) {
      const n = waterNodes[i];
      const dx = n.x - info.x;
      const dz = n.z - info.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < dW) dW = d2;
    }
    if (roadOk && dP <= reach2P) {
      pCand.push({ info, demand: pd, dist: dP });
      reachPowerDemand += pd;
      reachableP.add(info);
    } else b.powered = false;
    if (roadOk && dW <= reach2W) {
      wCand.push({ info, demand: wd, dist: dW });
      reachWaterDemand += wd;
    } else b.watered = false;
  }

  const extra = Math.max(0, num(uc.extraPowerMW)) * (powerNodes.length > 0 ? 1 : 0);
  totalPowerDemand += extra;
  reachPowerDemand += extra;

  // Battery storage: buffers surplus / covers deficits.
  const storageCap = batteryRate * 4;
  let battery = clamp(uc.battery, 0, storageCap);
  const dtH = Math.max(0, uc.dtMinutes) / 60;
  let supplyP = production;
  if (batteryRate > 0) {
    const net = production - reachPowerDemand;
    if (net >= 0) {
      const charge = Math.min(net, batteryRate) * dtH * 0.9;
      battery = Math.min(storageCap, battery + charge);
    } else {
      const want = Math.min(-net, batteryRate);
      const avail = dtH > 0 ? battery / dtH : battery > 0 ? batteryRate : 0;
      const give = Math.min(want, avail);
      battery = Math.max(0, battery - give * dtH);
      supplyP += give;
    }
  }
  nameplate += batteryRate;

  // Pumps need electricity: reduce water output when power is short.
  const powerRatio = reachPowerDemand > 0 ? Math.min(1, supplyP / reachPowerDemand) : supplyP > 0 ? 1 : 0;
  const waterSupplyEff = waterSupply * (0.5 + 0.5 * powerRatio);

  const servedP = allocate(pCand, Math.max(0, supplyP - extra), (info, ok) => { info.b.powered = ok; });
  const servedW = allocate(wCand, waterSupplyEff, (info, ok) => { info.b.watered = ok; });

  // Utility buildings supply themselves when they produce anything.
  for (const info of scan.active) {
    const t = info.t;
    if (num(t.powerOutput) > 0 && production > 0) info.b.powered = true;
    if (num(t.waterOutput) > 0 && waterSupplyEff > 0) info.b.watered = true;
  }

  let poweredCount = 0;
  let wateredCount = 0;
  let connected = 0;
  for (const info of scan.active) {
    if (info.b.powered) poweredCount++;
    if (info.b.watered) wateredCount++;
    if (info.b.powered && info.b.watered) connected++;
  }
  const total = scan.active.length;

  const power = u.power;
  power.capacity = Math.round(nameplate * 100) / 100;
  power.produced = Math.round(Math.min(supplyP, reachPowerDemand) * 100) / 100;
  power.consumed = Math.round(totalPowerDemand * 100) / 100;
  power.shortage = Math.round(Math.max(0, reachPowerDemand - supplyP) * 100) / 100;
  power.coverage = total > 0 ? poweredCount / total : 0;
  power.plants = plants;

  const water = u.water;
  water.capacity = Math.round(waterNameplate);
  water.produced = Math.round(Math.min(waterSupplyEff, reachWaterDemand));
  water.consumed = Math.round(totalWaterDemand);
  water.shortage = Math.round(Math.max(0, reachWaterDemand - waterSupplyEff));
  water.coverage = total > 0 ? wateredCount / total : 0;
  water.plants = waterPlants;

  const sewage = u.sewage;
  const sewageProduced = servedW * 0.8;
  sewage.capacity = Math.round(sewageCap);
  sewage.consumed = Math.round(sewageProduced);
  sewage.produced = Math.round(Math.min(sewageProduced, sewageCap));
  sewage.overflow = Math.round(Math.max(0, sewageProduced - sewageCap));
  sewage.shortage = sewage.overflow;
  sewage.coverage = sewageProduced > 0 ? clamp01(sewageCap / sewageProduced) : sewageCap > 0 ? 1 : 0;
  sewage.plants = sewagePlants;

  u.connectedBuildings = connected;
  u.totalBuildings = total;

  return {
    powerNodes,
    waterNodes,
    powerSupplyRatio: powerRatio,
    waterSupplyRatio: reachWaterDemand > 0 ? Math.min(1, waterSupplyEff / reachWaterDemand) : waterSupplyEff > 0 ? 1 : 0,
    battery,
  };
}
