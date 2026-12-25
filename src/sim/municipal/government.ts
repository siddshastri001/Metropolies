/**
 * Government: approval, department satisfaction, complaints, elections, milestones and scenarios.
 */
import type { ChallengeObjective, Complaint, DepartmentId, GameState, ServiceMetrics } from '../../core/types';
import { ZONE_DEFS } from '../../core/zones';
import type { CityScan } from './scan';
import type { TaxPressure } from './economy';
import { approach, clamp, clamp01, hash01, num } from './util';
import { allRoadTypes, allTemplates } from './worldlink';
import { summarizeInfrastructure } from './infrastructure';

type Notify = (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;

/* ------------------------------------------------------------------ */
/* Approval & satisfaction                                             */
/* ------------------------------------------------------------------ */

export interface GovContext {
  dtMinutes: number;
  pressure: TaxPressure;
  congestion: number; // 0..1
  floodedFraction: number; // 0..1 of buildings
  burning: number;
  infraPenalty?: number;
}

export interface Satisfaction {
  health: number;
  education: number;
  safety: number;
  fire: number;
  waste: number;
  utilities: number;
  tax: number;
  economy: number;
  environment: number;
  traffic: number;
}

function serviceSat(m: ServiceMetrics): number {
  const eff = m.demand > 0 ? Math.min(1, m.capacity / m.demand) : 1;
  return 100 * clamp01(0.6 * m.coverage * eff + (m.coverage > 0 ? 0.4 * (m.quality / 100) : 0));
}

export function computeSatisfaction(state: GameState, scan: CityScan, gc: GovContext): Satisfaction {
  const s = state.services;
  const env = state.environment;
  const unemp = scan.laborForce > 0 ? scan.unemployed / scan.laborForce : 0;
  const conf = state.municipal.business.businessConfidence;
  return {
    health: serviceSat(s.health),
    education: serviceSat(s.education),
    safety: clamp(100 - s.police.crimeRate * 1.4, 0, 100) * (0.45 + 0.55 * s.police.coverage),
    fire: serviceSat(s.fire),
    waste: 100 * s.waste.coverage * (0.6 + 0.4 * (s.waste.quality / 100)),
    utilities: 100 * (0.55 * s.utilities.power.coverage + 0.45 * s.utilities.water.coverage) * (s.utilities.sewage.overflow > 0 ? 0.9 : 1),
    tax: clamp(65 - gc.pressure.resident * 60, 0, 100),
    economy: clamp(100 - unemp * 100 * 4 + (conf - 60) * 0.3, 0, 100),
    environment: clamp(0.4 * env.airQuality + 0.25 * env.waterQuality + 0.15 * (100 - env.noiseLevel) + 0.2 * env.greenSpace, 0, 100),
    traffic: clamp(100 - gc.congestion * 110, 0, 100),
  };
}

const APPROVAL_WEIGHTS: Record<keyof Satisfaction, number> = {
  health: 0.12, education: 0.1, safety: 0.1, fire: 0.06, waste: 0.06, utilities: 0.14, tax: 0.12, economy: 0.12, environment: 0.1, traffic: 0.08,
};

export function computeApproval(state: GameState, scan: CityScan, gc: GovContext): Satisfaction {
  const m = state.municipal;
  const sat = computeSatisfaction(state, scan, gc);
  if (scan.pop <= 0) return sat;
  let target = 0;
  for (const k of Object.keys(APPROVAL_WEIGHTS) as (keyof Satisfaction)[]) target += sat[k] * APPROVAL_WEIGHTS[k];
  const unresolved = m.complaints.filter((c) => !c.resolved).length;
  target += scan.mods.approval;
  target += (num(state.stats.averageHappiness, 70) - 60) * 0.1;
  target -= unresolved * 0.15;
  target -= gc.floodedFraction * 10;
  target -= Math.min(3, gc.burning * 0.5);
  target -= Math.min(4, gc.infraPenalty ?? 0);
  target = clamp(target, 0, 100);
  m.approval = Math.round(approach(num(m.approval, 60), target, gc.dtMinutes, 3 * 1440) * 10) / 10;

  // Department satisfaction.
  const D = m.departments;
  const setSat = (id: DepartmentId, v: number): void => {
    const d = D[id];
    if (d) d.satisfaction = Math.round(approach(num(d.satisfaction, 65), clamp(v, 0, 100), gc.dtMinutes, 2 * 1440) * 10) / 10;
  };
  setSat('healthcare', sat.health);
  setSat('education', sat.education);
  setSat('police', 0.5 * sat.safety + 0.5 * serviceSatPolice(state));
  setSat('fire', sat.fire);
  setSat('public_works', 0.5 * sat.utilities + 0.3 * sat.waste + 0.2 * sat.traffic);
  setSat('transport', sat.traffic);
  setSat('environment', 0.5 * sat.environment + 0.5 * sat.waste);
  setSat('finance', sat.tax);
  return sat;
}

function serviceSatPolice(state: GameState): number {
  return serviceSat(state.services.police);
}

/** Estimated happiness when the urban sim hasn't produced one. */
export function derivedHappiness(state: GameState, sat: Satisfaction): number {
  const m = state.municipal;
  const svcAvg = (sat.health + sat.education + sat.safety + sat.fire + sat.utilities) / 5;
  return Math.round(clamp(0.35 * m.approval + 0.25 * sat.environment + 0.2 * svcAvg + 0.2 * sat.economy + (m.policies.free_clinics ? 1 : 0) + (m.policies.school_meals ? 1 : 0), 0, 100));
}

/* ------------------------------------------------------------------ */
/* Complaints                                                          */
/* ------------------------------------------------------------------ */

interface ComplaintRule {
  key: string;
  category: Complaint['category'];
  /** Returns severity 0..3. `lim` = 1 for creation, 0.9 for clearing (hysteresis). */
  eval: (lim: number) => number;
  text: () => string;
}

function sev(bad: boolean, worse: boolean): number {
  return worse ? 3 : bad ? 2 : 0;
}

function buildRules(state: GameState, scan: CityScan, pressure: TaxPressure, congestion: number): ComplaintRule[] {
  const s = state.services;
  const env = state.environment;
  const pop = scan.pop;
  const unemp = scan.laborForce > 0 ? scan.unemployed / scan.laborForce : 0;
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  const infra = summarizeInfrastructure(state);
  return [
    { key: 'power', category: 'utilities', eval: (l) => (scan.active.length > 0 ? sev(s.utilities.power.coverage < 0.85 * l, s.utilities.power.coverage < 0.5 * l) : 0), text: () => `Power cuts: only ${pct(s.utilities.power.coverage)} of buildings have electricity.` },
    { key: 'water', category: 'utilities', eval: (l) => (scan.active.length > 0 ? sev(s.utilities.water.coverage < 0.85 * l, s.utilities.water.coverage < 0.5 * l) : 0), text: () => `Water supply failing: ${pct(s.utilities.water.coverage)} of buildings have running water.` },
    { key: 'sewage', category: 'environment', eval: (l) => (s.utilities.sewage.overflow > 0.5 / l ? 2 : 0), text: () => 'Sewage is overflowing into streets and the river — build treatment capacity.' },
    { key: 'health', category: 'health', eval: (l) => (pop > 200 ? sev(s.health.utilization > 1.1 * l || s.health.coverage < 0.5 / l, s.health.utilization > 2 || s.health.capacity === 0) : 0), text: () => (s.health.capacity === 0 ? 'The city has no clinic or hospital.' : `Hospitals are overcrowded; waiting time is ${Math.round(s.health.waitingTime)} minutes.`) },
    { key: 'education', category: 'education', eval: (l) => (pop > 200 ? sev(s.education.utilization > 1.15 * l || s.education.coverage < 0.5 / l, s.education.utilization > 2 || s.education.capacity === 0) : 0), text: () => (s.education.capacity === 0 ? 'There are no schools — children have nowhere to study.' : 'Schools are overcrowded and many children are out of class.') },
    { key: 'crime', category: 'safety', eval: (l) => (pop > 300 ? sev(s.police.crimeRate > 22 * l || s.police.coverage < 0.4 / l, s.police.crimeRate > 40) : 0), text: () => `Crime is rising (${s.police.crimeRate.toFixed(0)} per 1,000 residents).` },
    { key: 'fire', category: 'safety', eval: (l) => (pop > 300 ? sev(s.fire.coverage < 0.5 / l, s.fire.stations === 0) : 0), text: () => (s.fire.stations === 0 ? 'The city has no fire station.' : 'Large parts of the city lie outside fire-station range.') },
    { key: 'traffic', category: 'traffic', eval: (l) => sev(congestion > 0.5 * l, congestion > 0.75), text: () => `Traffic jams are paralysing the roads (${Math.round(congestion * 100)}% congested).` },
    { key: 'pollution', category: 'environment', eval: (l) => sev(env.pollution > 45 * l, env.pollution > 70), text: () => `Air pollution is hazardous (air quality ${Math.round(env.airQuality)}).` },
    { key: 'waste', category: 'environment', eval: (l) => (s.waste.produced > 0 ? sev(s.waste.coverage < 0.8 / l, s.waste.coverage < 0.4) : 0), text: () => 'Garbage is piling up uncollected on the streets.' },
    { key: 'noise', category: 'environment', eval: (l) => sev(env.noiseLevel > 60 * l, env.noiseLevel > 80), text: () => 'Residents complain about constant noise near roads and factories.' },
    { key: 'taxes', category: 'taxes', eval: (l) => sev(pressure.resident > 0.35 * l, pressure.resident > 0.7), text: () => 'Households say taxes are far too high.' },
    { key: 'structures', category: 'traffic', eval: () => sev(infra.critical + infra.closed > 0 || infra.poor >= 3, infra.closed > 0), text: () => `${infra.closed} closed and ${infra.critical} critically damaged bridges/tunnels/viaducts — repair them.` },
    { key: 'inspections', category: 'other', eval: () => (infra.overdue >= 3 ? 1 : 0), text: () => `${infra.overdue} structures are overdue for inspection.` },
    { key: 'towers', category: 'other', eval: () => (infra.troubledTowers > 0 ? 2 : 0), text: () => `${infra.troubledTowers} skyscraper(s) report elevator, fire-safety, parking or utility problems.` },
    { key: 'jobs', category: 'other', eval: (l) => (pop > 300 ? sev(unemp > 0.12 * l, unemp > 0.25) : 0), text: () => `Unemployment is ${(unemp * 100).toFixed(0)}% — people want jobs.` },
  ];
}

export function updateComplaints(state: GameState, scan: CityScan, pressure: TaxPressure, congestion: number, seed: number, day: number): void {
  const list = state.municipal.complaints;
  const rules = buildRules(state, scan, pressure, congestion);
  const byKey = new Map(rules.map((r) => [r.key, r]));
  // Resolve.
  for (const c of list) {
    if (c.resolved) continue;
    const key = c.id.split(':')[1];
    const rule = key ? byKey.get(key) : undefined;
    if (!rule || rule.eval(0.9) === 0) c.resolved = true;
  }
  // Create.
  const open = new Set(list.filter((c) => !c.resolved).map((c) => c.id.split(':')[1]));
  for (const rule of rules) {
    if (open.has(rule.key)) continue;
    const s = rule.eval(1);
    if (s <= 0) continue;
    if (list.length >= 20) {
      const idx = list.findIndex((c) => c.resolved);
      if (idx < 0) break;
      list.splice(idx, 1);
    }
    list.push({
      id: `cmp-${day}-${Math.floor(hash01(seed, day, list.length, rule.key.length) * 1e6)}:${rule.key}`,
      day,
      category: rule.category,
      text: rule.text(),
      severity: s,
      resolved: false,
    });
  }
  // Drop oldest resolved if the list got long.
  while (list.length > 20) {
    const idx = list.findIndex((c) => c.resolved);
    list.splice(idx >= 0 ? idx : 0, 1);
  }
}

/* ------------------------------------------------------------------ */
/* Elections                                                           */
/* ------------------------------------------------------------------ */

export function updateElections(state: GameState, day: number, notify: Notify): void {
  const e = state.municipal.elections;
  if (!Number.isFinite(e.nextElectionDay) || e.nextElectionDay <= 0) e.nextElectionDay = 1440;
  let guard = 0;
  while (day >= e.nextElectionDay && guard++ < 5) {
    const approval = state.municipal.approval;
    const won = approval >= 45;
    e.lastResult = { day, approval, won };
    e.nextElectionDay += 1440;
    if (won) notify(`Election day: you were re-elected with ${approval.toFixed(0)}% approval.`, 'success');
    else notify(`Election day: only ${approval.toFixed(0)}% approval — the opposition won the vote. Citizens demand change.`, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Milestones                                                          */
/* ------------------------------------------------------------------ */

export const LEVEL_XP = [0, 500, 2000, 8000, 20000, 50000, 100000];

export function levelForXp(xp: number): number {
  let lvl = 1;
  for (let i = 0; i < LEVEL_XP.length; i++) if (xp >= LEVEL_XP[i]) lvl = i + 1;
  return lvl;
}

export interface MilestoneRuntime {
  ready: boolean;
}

const ACHIEVEMENTS: { id: string; text: string; test: (state: GameState, scan: CityScan) => boolean }[] = [
  { id: 'pop_500', text: 'Population reached 500', test: (s, sc) => sc.pop >= 500 },
  { id: 'pop_2000', text: 'Population reached 2,000', test: (s, sc) => sc.pop >= 2000 },
  { id: 'pop_8000', text: 'Population reached 8,000', test: (s, sc) => sc.pop >= 8000 },
  { id: 'pop_20000', text: 'Population reached 20,000', test: (s, sc) => sc.pop >= 20000 },
  { id: 'pop_50000', text: 'Population reached 50,000', test: (s, sc) => sc.pop >= 50000 },
  { id: 'pop_100000', text: 'Population reached 100,000', test: (s, sc) => sc.pop >= 100000 },
  { id: 'first_hospital', text: 'First hospital opened — healthcare begins!', test: (s) => s.services.health.facilities > 0 },
  { id: 'first_school', text: 'First school opened — education begins!', test: (s) => s.services.education.facilities > 0 },
  { id: 'first_police', text: 'First police station is operational', test: (s) => s.services.police.stations > 0 },
  { id: 'first_fire_station', text: 'First fire station is operational', test: (s) => s.services.fire.stations > 0 },
  { id: 'power_online', text: 'Power grid is online', test: (s) => s.services.utilities.power.plants > 0 && s.services.utilities.power.coverage > 0.5 },
  { id: 'full_utilities', text: 'Full power and water coverage achieved', test: (s) => s.services.utilities.power.coverage > 0.95 && s.services.utilities.water.coverage > 0.95 },
];

const BASE_SERVICE_UNLOCKS = ['service_health', 'service_education', 'service_police', 'service_fire', 'service_waste', 'service_utilities', 'service_transport'];

export function updateMilestones(state: GameState, scan: CityScan, day: number, notify: Notify, rt: MilestoneRuntime): void {
  const ms = state.milestones;
  const pop = scan.pop;
  const svc = state.services;
  const facilityCount =
    svc.health.facilities + svc.education.facilities + svc.police.facilities + svc.fire.facilities + svc.waste.facilities + svc.utilities.power.plants + svc.utilities.water.plants;
  const doneObjectives = ms.scenario ? ms.scenario.objectives.filter((o) => o.complete).length : 0;
  ms.xp = Math.round(pop + facilityCount * 20 + scan.active.length * 2 + doneObjectives * 500 + Object.keys(ms.completed).length * 25);
  const level = levelForXp(ms.xp);
  if (level > ms.level) {
    if (rt.ready) notify(`City level ${level} reached!`, 'success');
    ms.level = level;
  } else if (level < ms.level && !rt.ready) ms.level = level;

  // Unlocks.
  const have = new Set(ms.unlocked);
  const add: string[] = [];
  const want: string[] = [];
  for (const z of ZONE_DEFS) want.push(`zone_${z.id}`);
  want.push(...BASE_SERVICE_UNLOCKS);
  let newBuildings = 0;
  for (const t of allTemplates()) if (num(t.unlockPop) <= pop) want.push(t.id);
  for (const r of allRoadTypes()) if (num(r.unlockPop) <= pop) want.push(r.id);
  for (const id of want) {
    if (!have.has(id)) {
      have.add(id);
      add.push(id);
      if (!id.startsWith('zone_') && !id.startsWith('service_')) newBuildings++;
    }
  }
  if (add.length) {
    ms.unlocked.push(...add);
    if (rt.ready && newBuildings > 0) notify(`Population ${Math.round(pop).toLocaleString('en-IN')}: ${newBuildings} new buildings and roads unlocked.`, 'info');
  }

  // Achievements.
  for (const a of ACHIEVEMENTS) {
    if (ms.completed[a.id]) continue;
    if (a.test(state, scan)) {
      ms.completed[a.id] = { day };
      if (rt.ready && !a.id.startsWith('pop_') ) notify(a.text, 'success');
      else if (rt.ready) notify(a.text, 'success');
    }
  }
  rt.ready = true;
}

/* ------------------------------------------------------------------ */
/* Scenario objectives                                                 */
/* ------------------------------------------------------------------ */

export function objectiveValue(state: GameState, o: ChallengeObjective, startedDay: number, day: number): number {
  const st = state.stats;
  switch (o.kind) {
    case 'population': return st.population;
    case 'happiness': return st.averageHappiness;
    case 'approval': return st.approval;
    case 'funds': return state.municipal.finance.funds;
    case 'traffic': return st.traffic;
    case 'tourism': return st.tourism;
    case 'buildings': return st.buildings;
    case 'unemployment': return st.unemploymentRate * 100;
    case 'survive-days': return day - startedDay;
    case 'coverage': {
      switch (o.key) {
        case 'health': return st.healthCoverage;
        case 'education': return st.educationCoverage;
        case 'police': return st.policeCoverage;
        case 'fire': return st.fireCoverage;
        case 'waste': return st.wasteCoverage;
        case 'power': return st.powerCoverage;
        case 'water': return st.waterCoverage;
        default:
          return Math.min(st.healthCoverage, st.educationCoverage, st.policeCoverage, st.fireCoverage);
      }
    }
  }
}

export function updateScenario(state: GameState, day: number, notify: Notify): void {
  const sc = state.milestones.scenario;
  if (!sc || sc.completed) return;
  let all = sc.objectives.length > 0;
  for (const o of sc.objectives) {
    const v = objectiveValue(state, o, sc.startedDay, day);
    const below = (o.comparator ?? (o.kind === 'traffic' || o.kind === 'unemployment' ? 'below' : 'above')) === 'below';
    let ok: boolean;
    let progress: number;
    if (below) {
      ok = v <= o.target;
      progress = ok ? 1 : clamp01(o.target / Math.max(1e-6, v));
    } else {
      ok = v >= o.target;
      progress = o.target <= 0 ? 1 : clamp01(v / o.target);
    }
    if (!Number.isFinite(progress)) progress = 0;
    if (!o.complete) {
      o.progress = Math.round(progress * 1000) / 1000;
      if (ok) {
        o.complete = true;
        o.progress = 1;
        notify(`Objective complete: ${o.label}`, 'success');
      }
    }
    if (!o.complete) all = false;
  }
  if (all && !sc.completed) {
    sc.completed = true;
    notify(`Scenario "${sc.title}" completed — congratulations, Mayor!`, 'success');
  }
  const fin = state.municipal.finance;
  if (!sc.failed && state.mode !== 'sandbox' && state.mode !== 'creative' && Number.isFinite(fin.funds) && fin.funds < -fin.loanLimit) {
    sc.failed = true;
    notify(`Scenario "${sc.title}" failed: the city is bankrupt.`, 'error');
  }
}
