/**
 * Skyscraper simulation (Expansion 01): per-tower `skyState` (occupancy, elevator load, fire safety,
 * parking, accessibility, property value, taxes, warnings) plus the derived template used by the scan
 * so towers feed housing / jobs / hotel / utilities aggregates through the existing code paths.
 */
import type { SkyscraperCategory, SkyscraperMetrics, SkyscraperRuntime } from '../../core/infra';
import type { Building, BuildingCategory, BuildingTemplate, GameState } from '../../core/types';
import { distanceToPolyline } from '../../core/geometry';
import { skyscraperMetrics } from '../../world/skyscrapers';
import { approach, clamp, clamp01, num } from './util';
import { safeSpec, templateOf } from './worldlink';

const RESIDENTIAL_CATS: SkyscraperCategory[] = ['residential', 'luxury_residential'];

export function skyBuildingCategory(c: SkyscraperCategory): BuildingCategory {
  if (RESIDENTIAL_CATS.includes(c)) return 'residential';
  if (c === 'observation_tower' || c === 'landmark') return 'tourism';
  return 'commercial';
}

export function metricsOf(b: Building): SkyscraperMetrics | null {
  if (b.skyMetrics) return b.skyMetrics;
  if (b.skyscraper) {
    try {
      return skyscraperMetrics(b.skyscraper);
    } catch {
      return null;
    }
  }
  return null;
}

/** Template derived from tower metrics and current occupancy; used by scan/finance/utilities. */
export function skyTemplate(b: Building, base: BuildingTemplate): BuildingTemplate {
  const m = metricsOf(b);
  const spec = b.skyscraper;
  if (!m || !spec) return base;
  const occ = clamp01(num(b.skyState?.occupancyRate, 0.5));
  const cat = skyBuildingCategory(spec.category);
  const mix = spec.mix;
  const resShare = RESIDENTIAL_CATS.includes(spec.category) ? 1 : spec.category === 'mixed_use' ? num(mix?.residential, 0.4) : 0;
  const tags = [...(base.tags ?? []), 'skyscraper', spec.category];
  if (spec.category === 'corporate_office' || spec.category === 'financial') tags.push('office');
  if (spec.category === 'luxury_residential') tags.push('luxury');
  const workJobs = (m.jobs + m.retailJobs) * (RESIDENTIAL_CATS.includes(spec.category) ? 0.05 : 1);
  return {
    ...base,
    id: base.id,
    name: b.name,
    category: cat,
    housing: Math.round(m.housing * resShare),
    jobs: Math.max(0, Math.round(workJobs * Math.max(0.1, occ))),
    hotelRooms: Math.round(m.hotelRooms * occ),
    powerUse: Math.round(m.powerMW * (0.3 + 0.7 * occ) * 1000) / 1000,
    waterUse: Math.round(m.waterM3PerDay * (0.3 + 0.7 * occ)),
    upkeep: m.upkeepPerMonth,
    cost: m.cost,
    attractiveness: spec.category === 'observation_tower' || spec.category === 'landmark' || spec.category === 'hotel' ? Math.min(90, 25 + spec.floors * 0.4) * Math.max(0.2, occ) : base.attractiveness,
    pollution: 0,
    noise: 8,
    tags,
    services: undefined,
    powerOutput: undefined,
    waterOutput: undefined,
  };
}

function categoryDemand(state: GameState, c: SkyscraperCategory): number {
  const d = state.stats.demand;
  switch (c) {
    case 'residential':
    case 'luxury_residential': return d.residential;
    case 'corporate_office':
    case 'financial': return d.office;
    case 'mixed_use': return (d.residential + d.commercial) / 2;
    case 'futuristic':
    case 'supertall':
    case 'megatall': return (d.office + d.commercial + d.residential) / 3;
    default: return d.commercial;
  }
}

const parkingSpillByState = new WeakMap<object, number>();
/** Vehicles that could not park inside towers (spill into street traffic). */
export function parkingSpill(state: GameState): number {
  return parkingSpillByState.get(state) ?? 0;
}

export interface TowerContext {
  dtMinutes: number;
  fireStations: { x: number; z: number }[];
  fundMul: number;
}

export function emptySkyState(): SkyscraperRuntime {
  return { elevatorLoad: 0, fireSafety: 0, maintenance: 0.9, accessibility: 0, occupancyRate: 0, parkingUse: 0, propertyValue: 0, taxPerMonth: 0, warnings: [] };
}

export function updateTowers(state: GameState, tc: TowerContext): void {
  const pop = num(state.stats.population);
  let spill = 0;
  const stops = state.transport?.stops ?? [];
  const roads = state.roads ?? [];
  for (const b of state.buildings) {
    if (!b.skyscraper) continue;
    const spec = b.skyscraper;
    const m = metricsOf(b);
    if (!m) continue;
    const prev = b.skyState ?? emptySkyState();
    if (b.status !== 'active') {
      b.skyState = { ...prev, occupancyRate: 0, elevatorLoad: 0, propertyValue: 0, taxPerMonth: 0, warnings: b.status === 'construction' ? ['Under construction'] : ['Not operating'] };
      continue;
    }
    const req = m.requires;
    const warnings: string[] = [];

    // Roads: widest nearby road lane count.
    let lanes = 0;
    for (const r of roads) {
      if (r.elevation === 'tunnel' || (r.corridor && r.corridor !== 'road')) continue;
      const d = distanceToPolyline(b.x, b.z, r.points);
      if (d > 90) continue;
      const rl = r.laneCount ?? safeSpec(r)?.laneCount ?? 2;
      if (rl > lanes) lanes = rl;
    }
    const roadF = req.roadLanes > 0 ? clamp01(lanes / req.roadLanes) : 1;
    if (lanes < req.roadLanes) warnings.push(lanes === 0 ? 'No road access.' : `Needs a road with ${req.roadLanes}+ lanes (nearby road has ${lanes}).`);

    // Transit.
    let transit = false;
    for (const s of stops) {
      if (Math.hypot(s.x - b.x, s.z - b.z) < 450) {
        transit = true;
        break;
      }
    }
    const accessibility = clamp01(0.6 * roadF + 0.2 * (transit ? 1 : 0) + 0.2 * Math.min(1, spec.entrances / 2));

    // Utilities.
    const powerF = b.powered ? 1 : 0.2;
    const waterF = b.watered ? 1 : 0.4;
    if (!b.powered) warnings.push('No electricity — tower is nearly empty.');
    if (!b.watered) warnings.push('No water supply.');
    const sew = state.services.utilities.sewage;
    const sewF = sew.overflow > 0 ? 0.9 : 1;
    if (sew.overflow > 0) warnings.push('Sewage network overloaded.');

    // Fire.
    let nearest = Infinity;
    for (const f of tc.fireStations) nearest = Math.min(nearest, Math.hypot(f.x - b.x, f.z - b.z));
    const R = Math.max(300, req.fireStationWithinM);
    const fireCov = nearest <= R ? 1 : clamp01(1 - (nearest - R) / R);
    if (nearest > R) warnings.push(nearest === Infinity ? 'No fire station in the city.' : `Fire station is ${Math.round(nearest)} m away (needs ${Math.round(R)} m).`);
    const stairsF = spec.stairs > 0 || m.stairsNeeded === 0 ? clamp01(Math.max(spec.stairs, 0) / Math.max(1, m.stairsNeeded)) : 0.6;
    if (stairsF < 1) warnings.push('Insufficient fire stairs / emergency exits.');

    // Maintenance.
    const maintTarget = 0.5 + 0.5 * clamp01((tc.fundMul - 0.55) / 0.56);
    const maintenance = approach(prev.maintenance || 0.9, maintTarget, tc.dtMinutes, 20 * 1440);
    if (maintenance < 0.6) warnings.push('Building maintenance is neglected.');
    const fireSafety = clamp01(0.4 * stairsF + 0.4 * fireCov + 0.2 * maintenance);
    if (fireSafety < 0.5) warnings.push('Poor fire safety.');

    // Elevators.
    const elevators = spec.elevators > 0 ? spec.elevators : m.elevatorsNeeded;
    const occPrev = clamp01(prev.occupancyRate || 0.5);
    const elevLoad = clamp((m.elevatorsNeeded / Math.max(0.5, elevators)) * (0.5 + 0.5 * occPrev) * 0.85, 0, 2.5);
    const elevF = elevLoad > 1 ? Math.max(0.5, 1 - (elevLoad - 1) * 0.5) : 1;
    if (elevLoad > 1) warnings.push(`Elevators overloaded (${Math.round(elevLoad * 100)}% of capacity).`);

    // Requirements: population & demand.
    const popF = req.minPopulation > 0 && pop < req.minPopulation ? 0.4 + 0.4 * clamp01(pop / req.minPopulation) : 1;
    if (req.minPopulation > 0 && pop < req.minPopulation) warnings.push(`City population ${Math.round(pop)} is below the ${req.minPopulation} this tower needs.`);
    const demand = categoryDemand(state, spec.category);
    if (req.demand > 0 && demand < req.demand) warnings.push(`Market demand (${Math.round(demand)}) is below ${req.demand}.`);
    if (num(state.services.utilities.power.shortage) > 0 && b.powered) warnings.push('City-wide power shortage.');

    // Parking.
    const supply = m.parkingSpaces;
    const parkDemand = m.parkingDemand * Math.max(0.2, occPrev);
    const parkingUse = supply > 0 ? parkDemand / supply : parkDemand > 0 ? 2 : 0;
    const parkF = parkDemand > 0 ? 0.75 + 0.25 * Math.min(1, supply / parkDemand) : 1;
    if (parkingUse > 1) {
      warnings.push(`Parking short by ${Math.round(parkDemand - supply)} spaces — cars spill onto streets.`);
      spill += parkDemand - supply;
    }

    const attract = (0.25 + 0.75 * clamp01(demand / 100)) *
      (0.4 + 0.6 * roadF) * powerF * waterF * sewF * (0.6 + 0.4 * fireSafety) * elevF * popF * (0.7 + 0.3 * accessibility) * (0.6 + 0.4 * maintenance) * parkF;
    const target = clamp01(attract);
    const occupancyRate = approach(prev.occupancyRate, target, tc.dtMinutes, 1.5 * 1440);
    if (occupancyRate < 0.35) warnings.push('Tower is mostly empty.');

    const landF = 0.7 + num(b.landValue, 50) / 150;
    const propertyValue = m.cost * (0.8 + 0.6 * occupancyRate) * landF * (0.5 + 0.5 * maintenance);
    const taxRate = state.municipal.taxes[RESIDENTIAL_CATS.includes(spec.category) ? 'residential' : 'commercial'];
    b.skyState = {
      elevatorLoad: Math.round(elevLoad * 1000) / 1000,
      fireSafety: Math.round(fireSafety * 1000) / 1000,
      maintenance: Math.round(maintenance * 1000) / 1000,
      accessibility: Math.round(accessibility * 1000) / 1000,
      occupancyRate: Math.round(occupancyRate * 10000) / 10000,
      parkingUse: Math.round(parkingUse * 1000) / 1000,
      propertyValue: Math.round(propertyValue * 100) / 100,
      taxPerMonth: Math.round(((propertyValue / 12) * taxRate) / 100 * 10000) / 10000,
      warnings,
    };
  }
  parkingSpillByState.set(state, spill);
}

/** Fire stations (active) for tower safety checks. */
export function fireStationsOf(state: GameState): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (const b of state.buildings) {
    if (b.status !== 'active') continue;
    const t = templateOf(b);
    if (t.services?.some((s) => s.kind === 'fire')) out.push({ x: b.x, z: b.z });
  }
  return out;
}

export function towerSummary(state: GameState): { towers: number; troubled: number; empty: number } {
  let towers = 0;
  let troubled = 0;
  let empty = 0;
  for (const b of state.buildings) {
    if (!b.skyscraper || b.status !== 'active') continue;
    towers++;
    const s = b.skyState;
    if (s && s.warnings.length >= 2) troubled++;
    if (s && s.occupancyRate < 0.35) empty++;
  }
  return { towers, troubled, empty };
}
