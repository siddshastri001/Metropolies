import { describe, expect, it } from 'vitest';
import type { GameState } from '../src/core/types';
import { createScenarioState, SCENARIO_DEFS } from '../src/sim/municipal';
import {
  infrastructureMonthlyCost, inspectRoadInState, isRoadClosed, refreshInfrastructure, repairRoadInState, statusFor, structureRiskFactor,
  structureSpeedFactor, summarizeInfrastructure, tunnelPowerMW, updateInfrastructure,
} from '../src/sim/municipal/infrastructure';
import { advance, bridgeSpec, bld, hasNaN, makeState, newSim, smallTown, structureRoad, towerBuilding, tunnelSpec, utilitiesAndServices } from './municipal.fixtures';

const DAY = 1440;

/** Run only the infrastructure sim for `days`, stepping `stepDays`. */
function ageStructures(s: GameState, days: number, stepDays = 30): void {
  for (let d = 0; d < days; d += stepDays) {
    s.time.totalMinutes += stepDays * DAY;
    updateInfrastructure(s, stepDays * DAY, { seed: 5 });
  }
}

describe('structure condition', () => {
  it('is created lazily for structures only and decays with age', () => {
    const s = makeState();
    s.roads.push(structureRoad('b1'));
    s.roads.push({ id: 'flat', typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 100, z: 0 }], elevation: 'ground', heightOffset: 0 });
    updateInfrastructure(s, 0);
    expect(s.roads[0].condition).toBeDefined();
    expect(s.roads[0].condition!.condition).toBe(100);
    expect(s.roads[0].condition!.status).toBe('good');
    expect(s.roads[1].condition).toBeUndefined();
    ageStructures(s, 120);
    const c = s.roads[0].condition!;
    expect(c.condition).toBeLessThan(100);
    expect(c.condition).toBeGreaterThan(40);
    expect(c.capacity).toBeGreaterThan(1000);
    expect(c.monthlyMaintenance).toBeGreaterThan(0);
    expect(hasNaN(c)).toBeNull();
  });

  it('decays faster with traffic load, timber, storms and neglected funding', () => {
    const run = (mut: (s: GameState) => void): number => {
      const s = makeState();
      s.roads.push(structureRoad('b1'));
      mut(s);
      updateInfrastructure(s, 0);
      ageStructures(s, 120);
      return s.roads[0].condition!.condition;
    };
    const base = run(() => undefined);
    expect(run((s) => { s.traffic.roadCongestion.b1 = 0.95; })).toBeLessThan(base);
    expect(run((s) => { s.roads[0].structure = bridgeSpec({ material: 'timber' }); })).toBeLessThan(base);
    expect(run((s) => { s.roads[0].structure = bridgeSpec({ material: 'stone' }); })).toBeGreaterThan(base);
    expect(run((s) => { s.weather.kind = 'storm'; })).toBeLessThan(base);
    expect(run((s) => { s.municipal.departments.public_works.budget = 0; })).toBeLessThan(base);
    expect(run((s) => { s.roads[0].structure = bridgeSpec({ type: 'suspension' }); })).toBeGreaterThan(base);
  });

  it('status thresholds, closure on critical wear, and recovery on repair', () => {
    expect(statusFor(90)).toBe('good');
    expect(statusFor(60)).toBe('fair');
    expect(statusFor(40)).toBe('poor');
    expect(statusFor(20)).toBe('critical');
    expect(statusFor(5)).toBe('closed');
    const s = makeState();
    s.roads.push(structureRoad('b1', { structure: bridgeSpec({ material: 'timber', type: 'truss' }) }));
    s.traffic.roadCongestion.b1 = 0.9;
    const msgs: string[] = [];
    updateInfrastructure(s, 0, { notify: (t) => msgs.push(t) });
    for (let i = 0; i < 40 && !isRoadClosed(s.roads[0]); i++) {
      s.time.totalMinutes += 30 * DAY;
      updateInfrastructure(s, 30 * DAY, { notify: (t) => msgs.push(t) });
    }
    const c = s.roads[0].condition!;
    expect(c.status).toBe('closed');
    expect(isRoadClosed(s.roads[0])).toBe(true);
    expect(structureSpeedFactor(s.roads[0])).toBe(0);
    expect(c.warnings.some((w) => /CLOSED/.test(w))).toBe(true);
    expect(msgs.some((m) => /CLOSED|critical/i.test(m))).toBe(true);
    const insp = inspectRoadInState(s, 'b1')!;
    expect(insp.repairCost).toBeGreaterThan(0);
    const rep = repairRoadInState(s, 'b1');
    expect(rep.ok).toBe(true);
    expect(rep.cost).toBeGreaterThan(0);
    expect(s.roads[0].condition!.condition).toBe(100);
    expect(isRoadClosed(s.roads[0])).toBe(false);
    expect(repairRoadInState(s, 'b1').ok).toBe(false);
  });

  it('inspection becomes due after 90 days and inspecting clears it; risk grows with damage', () => {
    const s = makeState();
    s.roads.push(structureRoad('b1'));
    updateInfrastructure(s, 0);
    expect(s.roads[0].condition!.inspectionDue).toBe(false);
    expect(structureRiskFactor(s, 'b1')).toBeCloseTo(1, 1);
    ageStructures(s, 100, 10);
    expect(s.roads[0].condition!.inspectionDue).toBe(true);
    expect(s.roads[0].condition!.warnings.some((w) => /Inspection overdue/.test(w))).toBe(true);
    const risk = structureRiskFactor(s, 'b1');
    expect(risk).toBeGreaterThan(1.1);
    const r = inspectRoadInState(s, 'b1')!;
    expect(r.structure).toBe('bridge');
    expect(r.condition).not.toBeNull();
    expect(r.lengthM).toBeGreaterThan(300);
    expect(s.roads[0].condition!.inspectionDue).toBe(false);
    expect(s.roads[0].condition!.lastInspectionDay).toBe(Math.floor(s.time.totalMinutes / DAY));
    expect(inspectRoadInState(s, 'nope')).toBeNull();
    expect(inspectRoadInState(s, 'b1')!.repairCost).toBeGreaterThan(0);
  });

  it('plain surface roads cannot be repaired; rail corridors are structures', () => {
    const s = makeState();
    s.roads.push({ id: 'flat', typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 100, z: 0 }], elevation: 'ground', heightOffset: 0 });
    s.roads.push({ id: 'rail', typeId: 'street_2', corridor: 'rail', points: [{ x: 0, z: 100 }, { x: 800, z: 100 }], elevation: 'ground', heightOffset: 0 });
    updateInfrastructure(s, 0);
    expect(repairRoadInState(s, 'flat').ok).toBe(false);
    expect(inspectRoadInState(s, 'flat')!.structure).toBe('surface');
    expect(s.roads[1].condition).toBeDefined();
    expect(s.roads[1].condition!.monthlyMaintenance).toBeGreaterThan(0);
    expect(summarizeInfrastructure(s).structures).toBe(1);
  });

  it('movable bridges open over water, block traffic and cost operating money', () => {
    const s = makeState();
    s.terrain.heights.fill(-5); // everything is water
    s.roads.push(structureRoad('mv', { structure: bridgeSpec({ type: 'bascule' }) }));
    updateInfrastructure(s, 0);
    const maintenance = s.roads[0].condition!.monthlyMaintenance;
    expect(maintenance).toBeGreaterThan(0);
    let opens = 0;
    let closedWhileOpen = false;
    for (let m = 0; m < 24 * 60; m += 5) {
      s.time.totalMinutes += 5;
      updateInfrastructure(s, 5);
      if (s.roads[0].condition!.open) {
        opens++;
        closedWhileOpen = closedWhileOpen || isRoadClosed(s.roads[0]);
      }
    }
    expect(opens).toBeGreaterThan(0);
    expect(opens).toBeLessThan(24 * 60 / 5 / 2);
    expect(closedWhileOpen).toBe(true);
    expect(infrastructureMonthlyCost(s)).toBeGreaterThan(maintenance);
    // On dry land the span never opens.
    const d = makeState();
    d.roads.push(structureRoad('mv', { structure: bridgeSpec({ type: 'bascule' }) }));
    updateInfrastructure(d, 0);
    for (let m = 0; m < 12 * 60; m += 5) {
      d.time.totalMinutes += 5;
      updateInfrastructure(d, 5);
      expect(d.roads[0].condition!.open).toBeFalsy();
    }
  });

  it('suspension bridges cost far more to maintain than beam bridges', () => {
    const s = makeState();
    s.roads.push(structureRoad('a'), structureRoad('b', { structure: bridgeSpec({ type: 'suspension' }) }));
    updateInfrastructure(s, 0);
    expect(s.roads[1].condition!.monthlyMaintenance).toBeGreaterThan(s.roads[0].condition!.monthlyMaintenance * 2.5);
  });
});

describe('tunnels', () => {
  const longTunnel = (spec = tunnelSpec(), over: Partial<GameState['roads'][number]> = {}) =>
    structureRoad('t1', { elevation: 'tunnel', heightOffset: 12, points: [{ x: -1000, z: 0 }, { x: 0, z: 0 }], structure: spec, ...over });

  it('ventilation/lighting health follows the spec and power', () => {
    const good = smallTown();
    good.roads.push(longTunnel());
    const simG = newSim(good);
    advance(simG, good, 120, 60);
    const cg = good.roads.find((r) => r.id === 't1')!.condition!;
    expect(cg.ventilationOk).toBeGreaterThan(0.7);
    expect(cg.lightingOk).toBeGreaterThan(0.7);
    expect(cg.drainageOk).toBeGreaterThan(0.7);
    expect(cg.status).toBe('good');

    const bad = smallTown();
    bad.roads.push(longTunnel(tunnelSpec({ ventilation: 'none', lighting: 'none', drainage: false, safetyEquipment: false, emergencyExitSpacing: 0 })));
    advance(newSim(bad), bad, 120, 60);
    const cb = bad.roads.find((r) => r.id === 't1')!.condition!;
    expect(cb.ventilationOk!).toBeLessThanOrEqual(0.2);
    expect(cb.status).toBe('closed');
    expect(isRoadClosed(bad.roads.find((r) => r.id === 't1')!)).toBe(true);
    expect(cb.warnings.some((w) => /Ventilation/i.test(w))).toBe(true);
    expect(cb.warnings.some((w) => /emergency exits/i.test(w))).toBe(true);
    expect(structureRiskFactor(bad, 't1')).toBeGreaterThan(structureRiskFactor(good, 't1'));

    // No electricity: systems fail even with good equipment.
    const dark = makeState();
    dark.roads.push(longTunnel());
    advance(newSim(dark), dark, 120, 60);
    const cd = dark.roads[0].condition!;
    expect(cd.lightingOk!).toBeLessThan(0.3);
    expect(cd.warnings.some((w) => /electricity/i.test(w))).toBe(true);
  });

  it('short tunnels need no mechanical ventilation; shallow tunnels flood in surges', () => {
    const s = smallTown();
    s.roads.push(longTunnel(tunnelSpec({ ventilation: 'none', depth: 6 }), { points: [{ x: -200, z: 500 }, { x: -100, z: 500 }] }));
    s.terrain.heights.fill(1);
    advance(newSim(s), s, 60, 60);
    expect(s.roads.find((r) => r.id === 't1')!.condition!.ventilationOk).toBeGreaterThan(0.6);
    s.weather.floodSurge = 1.5;
    s.settings.weatherEnabled = true;
    s.weather.untilMinute = s.time.totalMinutes + 1e6;
    refreshInfrastructure(s, 0);
    const c = s.roads.find((r) => r.id === 't1')!.condition!;
    expect(c.warnings.some((w) => /flooded/i.test(w))).toBe(true);
    expect(c.status).toBe('closed');
  });

  it('draws electricity from the grid', () => {
    const s = smallTown();
    const base = tunnelPowerMW(s);
    s.roads.push(longTunnel());
    expect(base).toBe(0);
    expect(tunnelPowerMW(s)).toBeGreaterThan(0);
    const without = smallTown();
    const sw = newSim(without);
    advance(sw, without, 30, 30);
    const withT = smallTown();
    withT.roads.push(longTunnel(tunnelSpec({ ventilation: 'jet_fans' }), { points: [{ x: -2000, z: 0 }, { x: 2000, z: 0 }] }));
    advance(newSim(withT), withT, 30, 30);
    expect(withT.services.utilities.power.consumed).toBeGreaterThan(without.services.utilities.power.consumed);
  });
});

describe('finance integration', () => {
  it('charges infrastructure upkeep at month end under its own category', () => {
    const s = smallTown();
    s.roads.push(structureRoad('b1', { structure: bridgeSpec({ type: 'suspension' }) }));
    const sim = newSim(s);
    advance(sim, s, 30 * DAY + 120, 240);
    const exp = s.municipal.finance.lastMonth.expensesByCategory;
    expect(exp.infrastructure).toBeGreaterThan(0);
    expect(exp.infrastructure).toBeCloseTo(s.roads.find((r) => r.id === 'b1')!.condition!.monthlyMaintenance, 1);
  });

  it('neglect raises complaints about structures', () => {
    const s = smallTown();
    s.roads.push(structureRoad('b1', { structure: bridgeSpec({ material: 'timber', type: 'truss' }) }));
    s.traffic.roadCongestion.b1 = 0.9;
    const sim = newSim(s);
    advance(sim, s, 600 * DAY, 15 * DAY);
    expect(isRoadClosed(s.roads.find((r) => r.id === 'b1')!)).toBe(true);
    expect(s.municipal.complaints.some((c) => c.id.endsWith(':structures') && !c.resolved)).toBe(true);
    // repair resolves the cause
    repairRoadInState(s, 'b1');
    advance(sim, s, 3 * DAY, 1440);
    expect(s.municipal.complaints.find((c) => c.id.endsWith(':structures'))?.resolved).toBe(true);
  });

  it('infrastructure runtime survives structuredClone + reset (persistence)', () => {
    const s = smallTown();
    s.roads.push(structureRoad('t1', { elevation: 'tunnel', structure: tunnelSpec(), points: [{ x: -1000, z: 0 }, { x: 0, z: 0 }] }));
    const sim = newSim(s);
    advance(sim, s, 60, 30);
    const rt = (s.municipal.runtime as { infra: { ventFail: Record<string, number> } }).infra;
    rt.ventFail.t1 = s.time.totalMinutes + 5000;
    const copy = JSON.parse(JSON.stringify({ rt: s.municipal.runtime })) as { rt: Record<string, unknown> };
    expect((copy.rt.infra as { ventFail: Record<string, number> }).ventFail.t1).toBe(rt.ventFail.t1);
    const loaded = structuredClone(s);
    const sim2 = newSim(loaded);
    expect((loaded.municipal.runtime!.infra as { ventFail: Record<string, number> }).ventFail.t1).toBe(rt.ventFail.t1);
    advance(sim2, loaded, 30, 30);
    expect((loaded.municipal.runtime!.infra as { ventFail: Record<string, number> }).ventFail.t1).toBe(rt.ventFail.t1);
    expect(loaded.roads.find((r) => r.id === 't1')!.condition!.warnings.some((w) => /Ventilation/i.test(w)) || loaded.roads.find((r) => r.id === 't1')!.condition!.ventilationOk! < 0.5).toBe(true);
  });
});

describe('skyscrapers', () => {
  function cityWithTower(opts: { grid?: boolean; roadLanes?: number; elevators?: number; parking?: number; demand?: number } = {}): { s: GameState; tower: ReturnType<typeof towerBuilding> } {
    const s = makeState();
    s.stats.demand = { residential: 60, commercial: 60, industrial: 30, office: opts.demand ?? 70 };
    s.stats.population = 10000;
    if (opts.grid !== false) utilitiesAndServices(s, 0, 0);
    s.roads.push({ id: 'ave', typeId: 'road_4', laneCount: opts.roadLanes ?? 4, points: [{ x: -300, z: 120 }, { x: 300, z: 120 }], elevation: 'ground', heightOffset: 0 });
    const tower = towerBuilding(0, 150, {}, { parkingSpaces: opts.parking ?? 300 }, opts.elevators !== undefined ? { elevators: opts.elevators } : {});
    s.buildings.push(tower);
    return { s, tower };
  }

  it('fills up with utilities, road, fire station and demand', () => {
    const { s, tower } = cityWithTower();
    const sim = newSim(s);
    advance(sim, s, 14 * DAY, 720);
    const st = tower.skyState!;
    expect(st.occupancyRate).toBeGreaterThan(0.35);
    expect(tower.powered && tower.watered).toBe(true);
    expect(st.propertyValue).toBeGreaterThan(300);
    expect(st.taxPerMonth).toBeGreaterThan(0);
    expect(st.fireSafety).toBeGreaterThan(0.7);
    expect(st.accessibility).toBeGreaterThan(0.6);
    expect(tower.skyState!.warnings.filter((w) => /electric|water|road|fire/i.test(w))).toHaveLength(0);
    expect(s.stats.jobs).toBeGreaterThan(500);
  });

  it('is hurt without utilities, road access, fire station or elevators', () => {
    const good = cityWithTower();
    advance(newSim(good.s), good.s, 14 * DAY, 720);
    const noUtil = cityWithTower({ grid: false });
    advance(newSim(noUtil.s), noUtil.s, 14 * DAY, 720);
    expect(noUtil.tower.skyState!.occupancyRate).toBeLessThan(0.3);
    expect(noUtil.tower.skyState!.occupancyRate).toBeLessThan(good.tower.skyState!.occupancyRate / 2);
    expect(noUtil.tower.skyState!.warnings.some((w) => /electricity/i.test(w))).toBe(true);
    expect(noUtil.tower.skyState!.warnings.some((w) => /fire station/i.test(w))).toBe(true);

    const narrow = cityWithTower({ roadLanes: 2 });
    advance(newSim(narrow.s), narrow.s, 14 * DAY, 720);
    expect(narrow.tower.skyState!.occupancyRate).toBeLessThan(good.tower.skyState!.occupancyRate);
    expect(narrow.tower.skyState!.warnings.some((w) => /lanes/i.test(w))).toBe(true);

    const slow = cityWithTower({ elevators: 2 });
    advance(newSim(slow.s), slow.s, 14 * DAY, 720);
    expect(slow.tower.skyState!.elevatorLoad).toBeGreaterThan(1);
    expect(slow.tower.skyState!.occupancyRate).toBeLessThan(good.tower.skyState!.occupancyRate);
    expect(slow.tower.skyState!.warnings.some((w) => /Elevators overloaded/.test(w))).toBe(true);

    const picky = cityWithTower();
    picky.tower.skyMetrics!.requires.demand = 95;
    advance(newSim(picky.s), picky.s, 3 * DAY, 720);
    expect(picky.tower.skyState!.warnings.some((w) => /Market demand/.test(w))).toBe(true);
  });

  it('parking shortage warns, spills to traffic and the city min-population rule bites', () => {
    const tiny = cityWithTower({ parking: 20 });
    advance(newSim(tiny.s), tiny.s, 7 * DAY, 720);
    expect(tiny.tower.skyState!.parkingUse).toBeGreaterThan(1);
    expect(tiny.tower.skyState!.warnings.some((w) => /Parking short/.test(w))).toBe(true);
    const big = cityWithTower();
    big.tower.skyMetrics!.requires.minPopulation = 50000;
    advance(newSim(big.s), big.s, 7 * DAY, 720);
    expect(big.tower.skyState!.warnings.some((w) => /below the 50000/.test(w))).toBe(true);
  });

  it('pays property tax, lifts land value and counts toward housing/jobs/hotel stats', () => {
    const withT = cityWithTower();
    const without = cityWithTower();
    without.s.buildings = without.s.buildings.filter((b) => b !== without.tower);
    // neighbour to measure uplift
    for (const st of [withT.s, without.s]) st.buildings.push(bld('clinic', 60, 150));
    advance(newSim(withT.s), withT.s, 30 * DAY + 240, 720);
    advance(newSim(without.s), without.s, 30 * DAY + 240, 720);
    const a = withT.s.municipal.finance.lastMonth;
    const b = without.s.municipal.finance.lastMonth;
    expect(a.incomeByType.commercial).toBeGreaterThan(b.incomeByType.commercial + 0.5);
    const near = (st: GameState): number => st.buildings.find((x) => x.templateId === 'clinic')!.landValue;
    expect(near(withT.s)).toBeGreaterThan(near(without.s));
    expect(withT.tower.revenue).toBeGreaterThan(0);
    expect(withT.tower.expenses).toBeGreaterThan(0);

    const res = makeState();
    utilitiesAndServices(res);
    res.stats.demand = { residential: 80, commercial: 50, industrial: 30, office: 50 };
    res.roads.push({ id: 'ave', typeId: 'road_4', laneCount: 4, points: [{ x: -300, z: 120 }, { x: 300, z: 120 }], elevation: 'ground', heightOffset: 0 });
    const home = towerBuilding(0, 150, { templateId: 'sky:residential' }, { housing: 900, jobs: 30, retailJobs: 20 }, { category: 'residential', stairs: 3 });
    res.buildings.push(home);
    advance(newSim(res), res, 14 * DAY, 720);
    expect(res.stats.population).toBeGreaterThan(300);
    expect(res.stats.households).toBeGreaterThan(50);
  });
});

describe('edge cases', () => {
  it('an empty city (and a scratch-mode empty city) updates without errors or NaN', () => {
    for (const mode of ['career', 'scratch', 'sandbox'] as const) {
      const s = makeState(mode);
      s.municipal.finance.funds = mode === 'scratch' ? 1000 : 250;
      const sim = newSim(s);
      advance(sim, s, 70 * DAY, 2 * DAY);
      expect(hasNaN(s.municipal)).toBeNull();
      expect(hasNaN(s.services)).toBeNull();
      expect(hasNaN(s.stats)).toBeNull();
      expect(s.municipal.finance.funds).toBeGreaterThan(0);
      expect(s.municipal.finance.loans).toHaveLength(0);
    }
  });

  it('scratch mode follows career rules (emergency loans, no free money)', () => {
    const s = makeState('scratch');
    s.municipal.finance.funds = -10;
    s.buildings.push(bld('general_hospital', 0, 0));
    advance(newSim(s), s, 31 * DAY, 3 * DAY);
    expect(s.municipal.finance.loans.length).toBeGreaterThan(0);
  });

  it('all scenarios start cleanly and report objective progress on the first update', () => {
    for (const def of SCENARIO_DEFS) {
      const s = smallTown(def.mode === 'scenario' ? 'scenario' : 'challenge');
      s.milestones.scenario = createScenarioState(def, 0);
      const sim = newSim(s);
      advance(sim, s, 60, 60);
      const sc = s.milestones.scenario!;
      expect(sc.objectives.length).toBe(def.objectives.length);
      for (const o of sc.objectives) {
        expect(Number.isFinite(o.progress)).toBe(true);
        expect(o.progress).toBeGreaterThanOrEqual(0);
        expect(o.progress).toBeLessThanOrEqual(1);
      }
      expect(sc.objectives.some((o) => o.progress > 0)).toBe(true);
      expect(hasNaN(s.stats)).toBeNull();
    }
  });

  it('onStateChanged after a structuredClone load keeps data and keeps updating', () => {
    const s = smallTown();
    s.roads.push(structureRoad('b1'));
    const sim = newSim(s);
    advance(sim, s, 5 * DAY, DAY);
    const loaded = structuredClone(s);
    sim.onStateChanged(loaded);
    advance(sim, loaded, 2 * DAY, DAY);
    expect(loaded.roads.find((r) => r.id === 'b1')!.condition!.condition).toBeLessThanOrEqual(100);
    expect(loaded.stats.population).toBeGreaterThan(0);
    expect(hasNaN(loaded.municipal)).toBeNull();
  });

  it('1000+ structure roads update quickly', () => {
    const s = makeState();
    for (let i = 0; i < 1200; i++) s.roads.push(structureRoad(`r${i}`, { points: [{ x: -2000 + (i % 40) * 90, z: -2000 + Math.floor(i / 40) * 90 }, { x: -1950 + (i % 40) * 90, z: -2000 + Math.floor(i / 40) * 90 }] }));
    const t0 = performance.now();
    updateInfrastructure(s, 0);
    for (let i = 0; i < 20; i++) {
      s.time.totalMinutes += 60;
      updateInfrastructure(s, 60);
    }
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(s.roads[1199].condition).toBeDefined();
  });
});
