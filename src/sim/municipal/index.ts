/**
 * METROPOLIS — municipal simulation (finance, services, utilities, economy, environment,
 * government, weather, city statistics, milestones).
 */
import type { GameState, NotificationKind } from '../../core/types';
import type { MunicipalSimulationApi } from '../../core/contracts';
import { FIELD_RES } from '../../core/types';
import { scanCity } from './scan';
import type { CityScan } from './scan';
import { buildFacilities, computeServices, computeUtilities } from './services';
import type { UtilityNetwork } from './services';
import { computeEconomy, computeTaxPressure, updateLandValues } from './economy';
import type { EconomyContext, EconomyOutputs } from './economy';
import { buildRoadCache, computeEnvironmentIndices, computeFields, fieldIndexOf, newHazards, updateWeather } from './environment';
import type { HazardState, RoadCache } from './environment';
import { closeMonth, computeMonthly, periodFromReport } from './finance';
import type { MonthlyExtras } from './finance';
import { computeApproval, derivedHappiness, updateComplaints, updateElections, updateMilestones, updateScenario } from './government';
import { HazardTracker, advanceFires, igniteFires, updateFloods } from './hazards';
import { refreshStats } from './stats';
import { summarizeInfrastructure, tunnelPowerMW, updateInfrastructure } from './infrastructure';
import { parkingSpill } from './towers';
import { ensureMunicipalDefaults } from './state';
import { consumeMunicipalDirty, dayOf, num } from './util';

export * from './catalog';
export {
  createMunicipalState,
  createServiceState,
  createEnvironmentState,
  createBusinessState,
  createFinanceState,
  ensureMunicipalDefaults,
  FIELD_KEYS,
} from './state';
export {
  takeLoanInState,
  repayLoanInState,
  setDepartmentBudgetInState,
  togglePolicyInState,
  setCityTaxInState,
  effectiveRate,
  policyCostScale,
} from './finance';
export { taxPressure, taxCompliance } from './economy';
export { markMunicipalDirty } from './util';
export { registerTemplates, clearRegisteredTemplates } from './worldlink';
export { LEVEL_XP, levelForXp } from './government';
export { seasonOf } from './environment';
export {
  updateInfrastructure, inspectRoadInState, repairRoadInState, isRoadClosed, structureRiskFactor, structureSpeedFactor,
  summarizeInfrastructure, infrastructureMonthlyCost, tunnelPowerMW, refreshInfrastructure,
} from './infrastructure';

type Notify = (text: string, kind?: NotificationKind) => void;

const SLOW_TICK_MINUTES = 5;
const FIELD_TICK_MINUTES = 15;
const ESTIMATE_TICK_MINUTES = 30;

export class MunicipalSimulation implements MunicipalSimulationApi {
  private readonly baseSeed: number;
  private seed: number;
  private state: GameState | null = null;
  private readonly hz = new HazardTracker();
  private wz: HazardState = newHazards();
  private roads: RoadCache | null = null;
  private net: UtilityNetwork | null = null;
  private lastScan: CityScan | null = null;
  private sinceSlow = Infinity;
  private sinceFields = Infinity;
  private sinceEstimate = Infinity;
  private fieldsKey = '';
  private battery = 0;
  private lastDay = -1;
  private readonly milestoneRt = { ready: false };
  private readonly closeRt = { autoLoanCounter: 0 };
  private lastEco: EconomyOutputs = { saleScale: 0, confidence: 60 };
  private lastEcoCtx: EconomyContext | null = null;
  private silent = false;

  constructor(seed = 1) {
    this.baseSeed = seed | 0;
    this.seed = this.baseSeed;
  }

  /** Idempotent: fills missing defaults and does an initial silent evaluation. */
  reset(state: GameState): void {
    this.state = state;
    this.seed = (Math.imul(this.baseSeed, 31) + ((state.seed ?? 0) | 0)) | 0;
    ensureMunicipalDefaults(state);
    const rt = state.municipal.runtime;
    this.hz.importRuntime(rt);
    this.wz = newHazards();
    this.battery = 0;
    if (rt) {
      this.battery = Math.max(0, num(rt.battery));
      const f = (rt.flood ?? {}) as Record<string, unknown>;
      this.wz.floodTarget = num(f.target);
      this.wz.floodUntil = num(f.until, -1);
      this.wz.floodAnnounced = !!f.announced;
      this.wz.heatAnnounced = !!rt.heatAnnounced;
    }
    this.roads = null;
    this.net = null;
    this.lastScan = null;
    this.lastDay = -1;
    this.fieldsKey = '';
    this.sinceSlow = Infinity;
    this.sinceFields = Infinity;
    this.sinceEstimate = Infinity;
    this.milestoneRt.ready = false;
    this.closeRt.autoLoanCounter = 0;
    state.municipal.lastTaxUpdateDay = num(state.municipal.lastTaxUpdateDay, 0);
    // Avoid back-filling months that elapsed before the load: align to the current month.
    const day = dayOf(state);
    if (day - state.municipal.lastTaxUpdateDay >= 30 * 12) state.municipal.lastTaxUpdateDay = Math.floor(day / 30) * 30;
    if (state.milestones.scenario) state.milestones.scenario.startedDay = num(state.milestones.scenario.startedDay, 0);
    this.silent = true;
    updateInfrastructure(state, 0, { notify: () => undefined, seed: this.seed });
    // Silent passes so derived flags (powered/watered -> quality, land value) settle.
    for (let i = 0; i < 3; i++) this.refresh(state, () => undefined, 0, false);
    this.silent = false;
    this.milestoneRt.ready = true;
    this.saveRuntime(state);
  }

  /** Persist runtime-only trackers as plain JSON under `state.municipal.runtime`. */
  private saveRuntime(state: GameState): void {
    state.municipal.runtime = {
      ...(state.municipal.runtime ?? {}),
      v: 1,
      battery: this.battery,
      flood: { target: this.wz.floodTarget, until: this.wz.floodUntil, announced: this.wz.floodAnnounced },
      heatAnnounced: this.wz.heatAnnounced,
      ...this.hz.exportRuntime(),
    };
  }

  onStateChanged(state: GameState): void {
    if (this.state !== state) {
      this.reset(state);
      return;
    }
    this.sinceSlow = Infinity;
    this.sinceFields = Infinity;
    this.sinceEstimate = Infinity;
  }

  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: Notify }): void {
    if (this.state !== state) this.reset(state);
    const dt = Math.max(0, num(ctx.dtMinutes, 0));
    const notify = ctx.notify;
    if (!Number.isFinite(state.time?.totalMinutes)) return;
    this.sinceSlow += dt;
    this.sinceFields += dt;
    this.sinceEstimate += dt;

    updateWeather(state, dt, this.seed, this.wz, notify);
    advanceFires(state, this.lastScan, this.hz, dt, notify);
    updateInfrastructure(state, dt, { notify, seed: this.seed });

    const dirty = consumeMunicipalDirty(state);
    const rev = state.revisions;
    const key = rev ? `${rev.buildings}|${rev.roads}|${rev.transport}|${rev.zones}|${rev.districts}` : '';
    const keyChanged = key !== this.fieldsKey;
    const day = dayOf(state);
    const monthDue = day >= num(state.municipal.lastTaxUpdateDay, 0) + 30;
    if (this.sinceSlow >= SLOW_TICK_MINUTES || dirty || monthDue || (keyChanged && this.sinceSlow >= 1)) {
      const elapsed = Number.isFinite(this.sinceSlow) ? this.sinceSlow : 0;
      this.refresh(state, notify, elapsed, dirty);
    }
    this.saveRuntime(state);
  }

  /* ---------------------------------------------------------------- */

  private refresh(state: GameState, notify: Notify, dtMinutes: number, forceEstimate: boolean): void {
    const dt = Math.max(0, dtMinutes);
    this.sinceSlow = 0;
    const day = dayOf(state);
    const minuteOfDay = ((state.time.totalMinutes % 1440) + 1440) % 1440;
    const rev = state.revisions;
    const key = rev ? `${rev.buildings}|${rev.roads}|${rev.transport}|${rev.zones}|${rev.districts}` : '';

    this.roads = buildRoadCache(state, this.roads);
    const scan = scanCity(state);
    this.lastScan = scan;
    buildFacilities(state, scan);

    const w = state.weather;
    const congestion = clamp01Local(num(state.traffic?.congestionIndex) + Math.min(0.15, parkingSpill(state) / 4000));
    computeServices(state, scan, {
      dtMinutes: dt,
      pollution: state.environment.pollution,
      heatwave: w.kind === 'heatwave',
      congestion,
    });
    this.net = computeUtilities(state, scan, {
      dtMinutes: dt,
      minuteOfDay,
      temperature: w.temperature,
      cloudCover: w.cloudCover,
      precipitation: w.precipitation,
      windSpeed: w.windSpeed,
      battery: this.battery,
      extraPowerMW: tunnelPowerMW(state),
    });
    this.battery = this.net.battery;

    const flooded = updateFloods(state, scan, this.hz, dt, notify);
    igniteFires(state, scan, this.hz, this.seed, dt, notify);
    advanceFires(state, scan, this.hz, 0, notify);

    computeEnvironmentIndices(state, scan, {
      dtMinutes: dt,
      trafficIndex: congestion * scan.mods.trafficMul,
      vehicles: num(state.traffic?.totalVehicles),
      roadsKm: this.roads.km,
    });

    const pressure = computeTaxPressure(state, scan);
    const util = (state.services.utilities.power.coverage + state.services.utilities.water.coverage) / 2;
    const happiness = num(state.citizens?.averageHappiness) > 0 ? state.citizens.averageHappiness : num(state.stats.averageHappiness, 70);
    const ec: EconomyContext = {
      dtMinutes: dt,
      pressure,
      utilityCoverage: scan.active.length > 0 ? util : 0,
      healthQualityNorm: state.services.health.quality / 100,
      congestion: congestion * scan.mods.trafficMul,
      pollution: state.environment.pollution,
      happiness,
      heatwave: w.kind === 'heatwave',
      raining: w.precipitation > 0.3,
    };
    this.lastEcoCtx = ec;
    this.lastEco = computeEconomy(state, scan, ec);

    updateLandValues(
      state,
      scan,
      ec,
      state.environment.fields.air,
      state.environment.fields.noise,
      fieldIndexOf,
      this.hz.floodedIds,
      this.hz.firePenalty,
    );

    const sat = computeApproval(state, scan, {
      dtMinutes: dt,
      pressure,
      congestion: ec.congestion,
      floodedFraction: scan.active.length > 0 ? flooded / scan.active.length : 0,
      burning: this.hz.fires.size,
      infraPenalty: ((s) => s.closed * 1.5 + s.critical * 0.75)(summarizeInfrastructure(state)),
    });
    const hasCitizenHappiness = num(state.citizens?.averageHappiness) > 0;
    const happy = hasCitizenHappiness ? state.citizens.averageHappiness : scan.pop > 0 ? derivedHappiness(state, sat) : num(state.stats.averageHappiness, 70);

    refreshStats(state, scan, this.roads.km, happy);

    // Fields (throttled).
    if (this.sinceFields >= FIELD_TICK_MINUTES || key !== this.fieldsKey) {
      computeFields(state, scan, { roads: this.roads, net: this.net });
      this.sinceFields = 0;
      this.fieldsKey = key;
    }

    // Daily tasks.
    if (day !== this.lastDay) {
      updateComplaints(state, scan, pressure, ec.congestion, this.seed, day);
      updateElections(state, day, this.silent ? () => undefined : notify);
      this.lastDay = day;
    }

    // Month rollover(s).
    let closed = false;
    let guard = 0;
    const extras = (): MonthlyExtras => ({
      fireCost: this.hz.fireDamageMonth,
      floodCost: this.hz.floodDamageMonth,
      burning: new Set(this.hz.fires.keys()),
    });
    while (!this.silent && day >= num(state.municipal.lastTaxUpdateDay, 0) + 30 && guard++ < 3) {
      const report = computeMonthly(state, scan, ec, this.lastEco, this.roads, extras());
      closeMonth(state, report, day, notify, this.closeRt);
      state.services.fire.rescuedLastMonth = this.hz.rescuedThisMonth;
      this.hz.rescuedThisMonth = 0;
      this.hz.fireDamageMonth = 0;
      this.hz.floodDamageMonth = 0;
      closed = true;
    }
    if (!this.silent && day >= num(state.municipal.lastTaxUpdateDay, 0) + 30) {
      // Jumped across more than three months: realign.
      state.municipal.lastTaxUpdateDay = Math.floor(day / 30) * 30;
    }

    // Live estimate of the current month (also seeds lastMonth for brand-new cities).
    if (closed || forceEstimate || this.sinceEstimate >= ESTIMATE_TICK_MINUTES) {
      const est = computeMonthly(state, scan, ec, this.lastEco, this.roads, extras());
      const fin = state.municipal.finance;
      fin.current = periodFromReport(est);
      const lm = fin.lastMonth;
      if (fin.history.length === 0 && lm.income === 0 && lm.expenses === 0) {
        fin.lastMonth = periodFromReport(est);
      }
      this.sinceEstimate = 0;
      const surplus = fin.lastMonth.income - fin.lastMonth.expenses;
      state.stats.monthlySurplus = Math.round(surplus * 100) / 100;
    }
    state.stats.funds = state.municipal.finance.funds;
    state.stats.debt = state.municipal.finance.debt;

    // Milestones & scenario (after stats so objectives see fresh numbers).
    updateMilestones(state, scan, day, this.silent ? () => undefined : notify, this.milestoneRt);
    updateScenario(state, day, this.silent ? () => undefined : notify);
  }

  /** Active fires (building id -> remaining burn minutes), for UI/diagnostics. */
  getActiveFires(): { buildingId: string; severity: number; remaining: number }[] {
    return [...this.hz.fires.entries()].map(([buildingId, r]) => ({ buildingId, severity: r.severity, remaining: r.remaining }));
  }

  /** Buildings currently under flood water. */
  getFloodedBuildingIds(): string[] {
    return [...this.hz.floodedIds];
  }
}

function clamp01Local(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function createMunicipalSimulation(seed = 1): MunicipalSimulation {
  return new MunicipalSimulation(seed);
}

export const FIELD_RESOLUTION = FIELD_RES;
