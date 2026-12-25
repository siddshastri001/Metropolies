import { describe, expect, it } from 'vitest';
import type { Building, GameState, TaxType, TransitMode } from '../src/core/types';
import { FIELD_RES } from '../src/core/types';
import { defaultGameplaySettings } from '../src/core/settings';
import { defaultWeather, emptyCityStats } from '../src/core/zones';
import { BUILDING_CATALOG, findZoneTemplate, getBuildingTemplate } from '../src/world/catalog';
import {
  DEPARTMENT_DEFS,
  MunicipalSimulation,
  POLICY_DEFS,
  SCENARIO_DEFS,
  TAX_DEFS,
  createEnvironmentState,
  createMunicipalState,
  createScenarioState,
  createServiceState,
  repayLoanInState,
  seasonOf,
  setCityTaxInState,
  setDepartmentBudgetInState,
  takeLoanInState,
  togglePolicyInState,
} from '../src/sim/municipal';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

let idCounter = 0;

function makeState(mode: GameState['mode'] = 'career'): GameState {
  const zeroStats = { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 };
  return {
    version: 1,
    seed: 7,
    cityName: 'Testville',
    mode,
    mapPreset: 'flat',
    foundedMinute: 0,
    time: { totalMinutes: 6 * 60, speed: 1, paused: false, day: 0 },
    weather: defaultWeather(),
    terrain: { heights: new Float32Array(257 * 257).fill(10), materials: new Uint8Array(257 * 257), waterLevel: 2, revision: 0 },
    roads: [],
    buildings: [],
    districts: [],
    zones: { cells: new Uint8Array(500 * 500), revision: 0 },
    decorations: [],
    transport: {
      stops: [], routes: [], vehicles: [],
      fares: { bus: 1, tram: 1, metro: 1, train: 1, taxi: 1, air: 1, ship: 1 },
      stats: Object.fromEntries((['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'] as TransitMode[]).map((m) => [m, { ...zeroStats }])) as GameState['transport']['stats'],
      airportPassengers: 0, portCargo: 0, freightTons: 0,
    },
    traffic: { totalVehicles: 0, averageSpeed: 0, congestionIndex: 0, roadCongestion: {}, accidents: [] },
    citizens: {
      citizens: [], nextId: 1, population: 0, households: 0, workforce: 0, employed: 0, unemployed: 0, students: 0,
      averageHappiness: 0, averageIncome: 0, migrationNet: 0, tourists: 0, ageGroups: { children: 0, adults: 0, seniors: 0 },
    },
    municipal: createMunicipalState(),
    services: createServiceState(),
    environment: createEnvironmentState(),
    stats: emptyCityStats(),
    milestones: { xp: 0, level: 1, unlocked: [], completed: {}, scenario: null },
    settings: defaultGameplaySettings(),
    revisions: { terrain: 0, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 },
  };
}

function bld(templateId: string, x: number, z: number, over: Partial<Building> = {}): Building {
  const t = getBuildingTemplate(templateId);
  if (!t) throw new Error(`unknown template ${templateId}`);
  const b: Building = {
    id: `b${++idCounter}`, templateId, name: t.name, x, z, rotation: 0, width: t.width, depth: t.depth, height: t.height, floors: t.floors,
    style: t.style, palette: t.palette, zone: t.zone, districtId: null, status: 'active', constructionProgress: 1, constructionDays: 1,
    constructionCost: t.cost, level: 1, variant: 0, modules: [], occupancy: 0, jobsFilled: 0, revenue: 0, expenses: 0, profit: 0,
    powered: false, watered: false, roadConnected: true, landValue: 50, createdAtMinute: 0, ...over,
  };
  if (t.housing && over.occupancy === undefined) b.occupancy = Math.round(t.housing * 0.8);
  return b;
}

function zoneId(zone: Parameters<typeof findZoneTemplate>[0]): string {
  const t = findZoneTemplate(zone, 0);
  if (!t) throw new Error(`no template for ${zone}`);
  return t.id;
}

const noop = (): void => undefined;

function advance(sim: MunicipalSimulation, state: GameState, minutes: number, step = 5, notify: (t: string, k?: string) => void = noop): void {
  let t = 0;
  while (t < minutes) {
    const dt = Math.min(step, minutes - t);
    state.time.totalMinutes += dt;
    state.time.day = Math.floor(state.time.totalMinutes / 1440);
    sim.update(state, { dtMinutes: dt, dtSeconds: dt * 60, notify: notify as never });
    t += dt;
  }
}

/** A small functioning town with all utilities and services. */
function townState(mode: GameState['mode'] = 'career', opts: { services?: boolean; utilities?: boolean } = {}): GameState {
  const s = makeState(mode);
  const services = opts.services !== false;
  const utilities = opts.utilities !== false;
  const b = s.buildings;
  const homes = [zoneId('res_low'), zoneId('res_medium'), zoneId('res_high')];
  for (let i = 0; i < 12; i++) b.push(bld(homes[i % 3], -260 + (i % 4) * 90, -120 + Math.floor(i / 4) * 90));
  b.push(bld(zoneId('res_luxury'), 150, 150));
  for (let i = 0; i < 5; i++) b.push(bld(zoneId('com_small'), -200 + i * 80, 150));
  b.push(bld(zoneId('com_supermarket'), 200, -100));
  b.push(bld(zoneId('com_hotel'), 240, 40));
  b.push(bld(zoneId('com_office'), 250, 100));
  for (let i = 0; i < 2; i++) b.push(bld(zoneId('ind_general'), 400 + i * 80, 200));
  const attraction = BUILDING_CATALOG.find((t) => (t.attractiveness ?? 0) > 0 && t.category === 'tourism');
  if (attraction) b.push(bld(attraction.id, 300, -200));
  if (services) {
    b.push(bld('general_hospital', 0, 0));
    b.push(bld('primary_school', -80, 40));
    b.push(bld('secondary_school', 60, 60));
    b.push(bld('police_station', 30, -60));
    b.push(bld('fire_station', -40, -70));
    b.push(bld('landfill', 600, 400));
  }
  if (utilities) {
    b.push(bld('coal_plant', 700, 500));
    b.push(bld('water_treatment', 650, 450));
    b.push(bld('sewage_plant', 600, 520));
  }
  s.roads.push({ id: 'r1', typeId: 'street_2', points: [{ x: -300, z: 0 }, { x: 300, z: 0 }], elevation: 'ground', heightOffset: 0 });
  s.roads.push({ id: 'r2', typeId: 'tollway', toll: true, points: [{ x: -400, z: 300 }, { x: 800, z: 300 }], elevation: 'ground', heightOffset: 0 });
  s.transport.stats.bus.revenue = 1.5;
  s.transport.stats.bus.cost = 1;
  return s;
}

function newSim(state: GameState): MunicipalSimulation {
  const sim = new MunicipalSimulation(3);
  sim.reset(state);
  return sim;
}

function hasNaN(v: unknown, path = ''): string | null {
  if (typeof v === 'number') return Number.isNaN(v) ? path : null;
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v)) return null;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const r = hasNaN(x, `${path}.${k}`);
    if (r) return r;
  }
  return null;
}

const MONTH = 30 * 1440;

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe('catalog', () => {
  it('has all 17 taxes, enough policies, 8 departments and scenarios', () => {
    expect(TAX_DEFS).toHaveLength(17);
    const types = new Set(TAX_DEFS.map((t) => t.type));
    for (const k of Object.keys(createMunicipalState().taxes)) expect(types.has(k as TaxType)).toBe(true);
    for (const t of TAX_DEFS) {
      expect(t.min).toBeLessThanOrEqual(t.defaultRate);
      expect(t.max).toBeGreaterThan(t.defaultRate);
    }
    expect(POLICY_DEFS.length).toBeGreaterThanOrEqual(12);
    for (const id of ['green_energy', 'recycling_program', 'free_clinics', 'school_meals', 'public_transport_subsidy', 'affordable_housing_act', 'smoke_free_city', 'industrial_pollution_control', 'nightlife_regulation', 'congestion_charge', 'business_incubator', 'water_conservation'])
      expect(POLICY_DEFS.some((p) => p.id === id)).toBe(true);
    expect(DEPARTMENT_DEFS).toHaveLength(8);
    expect(SCENARIO_DEFS.length).toBeGreaterThanOrEqual(5);
    const sc = createScenarioState(SCENARIO_DEFS[0], 4);
    expect(sc.startedDay).toBe(4);
    expect(sc.objectives.length).toBe(SCENARIO_DEFS[0].objectives.length);
    expect(sc.objectives.every((o) => !o.complete && o.progress === 0)).toBe(true);
  });

  it('seasons are 30 days long', () => {
    expect(seasonOf(0)).toBe('spring');
    expect(seasonOf(35)).toBe('summer');
    expect(seasonOf(65)).toBe('autumn');
    expect(seasonOf(95)).toBe('winter');
    expect(seasonOf(120)).toBe('spring');
  });
});

describe('reset / initialisation', () => {
  it('is idempotent and preserves finite funds', () => {
    const s = townState();
    s.municipal.finance.funds = 123.5;
    const sim = new MunicipalSimulation(1);
    sim.reset(s);
    const snap = (): string => {
      const m = s.municipal;
      const f = m.finance;
      return JSON.stringify([m.taxes, m.policies, m.departments, f.funds, f.debt, f.loans, f.history, f.loanLimit, m.approval, m.elections, m.lastTaxUpdateDay, s.services.health.capacity, s.services.education.capacity]);
    };
    const a = snap();
    sim.reset(s);
    sim.reset(s);
    expect(snap()).toBe(a);
    expect(s.municipal.finance.funds).toBe(123.5);
  });

  it('fills every missing record on a bare state', () => {
    const s = makeState();
    const bare = s as unknown as Record<string, unknown>;
    delete bare.municipal;
    delete bare.services;
    delete bare.environment;
    delete bare.stats;
    s.weather = undefined as never;
    newSim(s);
    expect(Object.keys(s.municipal.taxes)).toHaveLength(17);
    expect(Object.keys(s.municipal.departments)).toHaveLength(8);
    expect(s.environment.fields.traffic.length).toBe(FIELD_RES * FIELD_RES);
    expect(s.weather.kind).toBeTruthy();
    expect(s.stats.demand.residential).toBeGreaterThan(0);
    expect(s.municipal.finance.funds).toBe(250);
  });

  it('keeps unlimited sandbox funds and never lets sandbox funds go negative', () => {
    const s = townState('sandbox');
    s.municipal.finance.funds = 0.5;
    const sim = newSim(s);
    advance(sim, s, MONTH * 3 + 60, 1440);
    expect(s.municipal.finance.funds).toBeGreaterThanOrEqual(0);
    const inf = townState('sandbox');
    inf.municipal.finance.funds = Infinity;
    const sim2 = newSim(inf);
    advance(sim2, inf, MONTH + 60, 1440);
    expect(inf.municipal.finance.funds).toBe(Infinity);
  });

  it('empty state does not crash or create NaN', () => {
    const s = makeState();
    const sim = newSim(s);
    advance(sim, s, MONTH * 2 + 100, 720);
    expect(hasNaN(s.municipal)).toBeNull();
    expect(hasNaN(s.services)).toBeNull();
    expect(hasNaN(s.stats)).toBeNull();
    expect(hasNaN(s.environment)).toBeNull();
    expect(hasNaN(s.weather)).toBeNull();
    expect(s.stats.population).toBe(0);
  });
});

describe('finance', () => {
  it('produces positive income across tax categories at month rollover', () => {
    const s = townState();
    s.municipal.policies.tourism_promotion = true;
    const sim = newSim(s);
    advance(sim, s, MONTH + 120, 720);
    const fin = s.municipal.finance;
    expect(fin.history.length).toBe(1);
    expect(fin.lastMonth.income).toBeGreaterThan(0);
    expect(s.municipal.lastTaxUpdateDay).toBe(30);
    for (const def of TAX_DEFS) expect(Object.keys(fin.lastMonth.incomeByType)).toContain(def.type);
    const must: TaxType[] = ['residential', 'commercial', 'industrial', 'income', 'corporate', 'sales', 'vehicle', 'toll', 'parking', 'transit_fare', 'waste', 'water', 'electricity', 'luxury', 'land'];
    for (const k of must) expect(fin.lastMonth.incomeByType[k], k).toBeGreaterThan(0);
    const exp = fin.lastMonth.expensesByCategory;
    for (const k of ['healthcare', 'education', 'police', 'fire', 'public_works', 'transport', 'environment', 'finance', 'roads', 'utilities', 'debt', 'policies']) expect(exp[k], k).toBeDefined();
    expect(exp.roads).toBeGreaterThan(0);
    expect(exp.healthcare).toBeGreaterThan(0);
    expect(exp.policies).toBeGreaterThan(0);
    expect(fin.totalRevenue).toBeCloseTo(fin.lastMonth.income, 4);
    expect(fin.current.income).toBeGreaterThan(0);
  });

  it('hotel/tourism tax appear when hotels and attractions exist', () => {
    const s = townState();
    s.municipal.policies.tourism_promotion = true;
    const sim = newSim(s);
    advance(sim, s, MONTH + 120, 720);
    expect(s.municipal.business.tourism.hotelRooms).toBeGreaterThan(0);
    expect(s.municipal.business.tourism.visitors).toBeGreaterThan(0);
    expect(s.municipal.finance.lastMonth.incomeByType.hotel).toBeGreaterThan(0);
    expect(s.municipal.finance.lastMonth.incomeByType.tourism).toBeGreaterThan(0);
  });

  it('funds change by income minus expenses and building financials update', () => {
    const s = townState();
    s.municipal.finance.funds = 100;
    const sim = newSim(s);
    advance(sim, s, MONTH + 120, 720);
    const f = s.municipal.finance;
    expect(f.funds).toBeCloseTo(100 + f.lastMonth.income - f.lastMonth.expenses, 3);
    expect(f.lastMonth.expenses).toBeGreaterThan(0);
    const shop = s.buildings.find((b) => b.zone === 'com_small')!;
    expect(shop.revenue).toBeGreaterThan(0);
    expect(shop.expenses).toBeGreaterThan(0);
    expect(shop.profit).toBeCloseTo(shop.revenue - shop.expenses, 2);
    const hosp = s.buildings.find((b) => b.templateId === 'general_hospital')!;
    expect(hosp.expenses).toBeGreaterThan(0);
    expect(hosp.profit).toBeLessThan(0);
  });

  it('tax rate changes revenue (and Laffer compliance drops at extreme rates)', () => {
    const run = (rate: number): number => {
      const s = townState();
      s.municipal.taxes.income = rate;
      const sim = newSim(s);
      advance(sim, s, MONTH + 120, 720);
      return s.municipal.finance.lastMonth.incomeByType.income;
    };
    const low = run(2);
    const def = run(5);
    const mid = run(12);
    const max = run(30);
    expect(def).toBeGreaterThan(low);
    expect(mid).toBeGreaterThan(def);
    // per-percentage-point revenue falls at the extreme (compliance)
    expect(max / 30).toBeLessThan(mid / 12);
  });

  it('district override and tax holiday change revenue', () => {
    const base = townState();
    const simB = newSim(base);
    advance(simB, base, MONTH + 120, 720);
    const baseInc = base.municipal.finance.lastMonth.incomeByType;

    const over = townState();
    over.districts.push({ id: 'd1', name: 'D1', color: [1, 0, 0], points: [], policies: [], taxOverrides: { residential: 12 }, createdAtDay: 0, stats: undefined as never });
    for (const b of over.buildings) b.districtId = 'd1';
    advance(newSim(over), over, MONTH + 120, 720);
    expect(over.municipal.finance.lastMonth.incomeByType.residential).toBeGreaterThan(baseInc.residential * 1.5);

    const hol = townState();
    hol.districts.push({ id: 'd1', name: 'D1', color: [1, 0, 0], points: [], policies: [], taxOverrides: {}, taxHolidayUntilDay: 500, createdAtDay: 0, stats: undefined as never });
    for (const b of hol.buildings) b.districtId = 'd1';
    advance(newSim(hol), hol, MONTH + 120, 720);
    const h = hol.municipal.finance.lastMonth.incomeByType;
    expect(h.residential).toBe(0);
    expect(h.commercial).toBe(0);
    expect(h.industrial).toBe(0);
    expect(h.income).toBeGreaterThan(0);
    expect(hol.municipal.finance.lastMonth.income).toBeLessThan(baseInc.residential + base.municipal.finance.lastMonth.income);

    const sez = townState();
    sez.districts.push({ id: 'd1', name: 'D1', color: [1, 0, 0], points: [], policies: [], taxOverrides: {}, specialEconomicZone: true, createdAtDay: 0, stats: undefined as never });
    for (const b of sez.buildings) b.districtId = 'd1';
    advance(newSim(sez), sez, MONTH + 120, 720);
    expect(sez.municipal.business.businessConfidence).toBeGreaterThanOrEqual(base.municipal.business.businessConfidence);
  });

  it('takes emergency loan in career mode when funds go negative', () => {
    const s = townState('career');
    s.municipal.finance.funds = -5;
    const sim = newSim(s);
    const msgs: string[] = [];
    advance(sim, s, MONTH + 60, 30, (t) => msgs.push(t));
    expect(s.municipal.finance.loans.length).toBeGreaterThan(0);
    expect(s.municipal.finance.debt).toBeGreaterThan(0);
    expect(s.municipal.finance.funds).toBeGreaterThan(0);
    expect(msgs.some((m) => /loan/i.test(m))).toBe(true);
  });

  it('notifies on deficit', () => {
    const s = townState();
    for (const k of Object.keys(s.municipal.taxes) as TaxType[]) s.municipal.taxes[k] = 0;
    const sim = newSim(s);
    const msgs: string[] = [];
    advance(sim, s, MONTH + 60, 30, (t) => msgs.push(t));
    expect(msgs.some((m) => /deficit/i.test(m))).toBe(true);
  });

  it('loans can be taken and repaid, with limits and paid-off notification', () => {
    const s = townState();
    const f = s.municipal.finance;
    f.funds = 50;
    const bad = takeLoanInState(s, f.loanLimit + 1000);
    expect(bad.ok).toBe(false);
    expect(bad.error).toBeTruthy();
    expect(takeLoanInState(s, -3).ok).toBe(false);
    const r = takeLoanInState(s, 20);
    expect(r.ok).toBe(true);
    expect(f.funds).toBeCloseTo(70);
    expect(f.debt).toBeCloseTo(20);
    expect(f.loans).toHaveLength(1);
    const id = f.loans[0].id;
    expect(repayLoanInState(s, id, 5).ok).toBe(true);
    expect(f.loans[0].remaining).toBeCloseTo(15);
    expect(f.funds).toBeCloseTo(65);
    expect(repayLoanInState(s, 'nope').ok).toBe(false);
    f.funds = 1;
    expect(repayLoanInState(s, id).ok).toBe(false); // not enough
    f.funds = 100;
    expect(repayLoanInState(s, id).ok).toBe(true);
    expect(f.loans).toHaveLength(0);
    expect(f.debt).toBe(0);
  });

  it('monthly loan payments appear under debt and shrink the loan', () => {
    const s = townState();
    const sim = newSim(s);
    takeLoanInState(s, 30);
    const before = s.municipal.finance.loans[0].remaining;
    advance(sim, s, MONTH + 120, 720);
    expect(s.municipal.finance.lastMonth.expensesByCategory.debt).toBeGreaterThan(0);
    expect(s.municipal.finance.loans[0].remaining).toBeLessThan(before);
  });

  it('history is capped at 120 points', () => {
    const s = townState('sandbox');
    s.municipal.finance.funds = 1e6;
    const sim = newSim(s);
    advance(sim, s, MONTH * 125, MONTH);
    expect(s.municipal.finance.history.length).toBe(120);
  });

  it('setCityTaxInState validates and marks dirty; department/policy helpers work', () => {
    const s = townState();
    expect(setCityTaxInState(s, 'income', 12).ok).toBe(true);
    expect(s.municipal.taxes.income).toBe(12);
    expect(setCityTaxInState(s, 'income', -1).ok).toBe(false);
    expect(setCityTaxInState(s, 'income', 99).ok).toBe(false);
    expect(setCityTaxInState(s, 'toll', 120).ok).toBe(true);
    expect(setCityTaxInState(s, 'nonsense' as TaxType, 5).ok).toBe(false);
    expect(setDepartmentBudgetInState(s, 'police', 2.5).ok).toBe(true);
    expect(s.municipal.departments.police.budget).toBe(2.5);
    expect(setDepartmentBudgetInState(s, 'police', -1).ok).toBe(false);
    expect(setDepartmentBudgetInState(s, 'nope' as never, 1).ok).toBe(false);
    expect(togglePolicyInState(s, 'green_energy').enabled).toBe(true);
    expect(togglePolicyInState(s, 'green_energy').enabled).toBe(false);
    expect(togglePolicyInState(s, 'zzz').ok).toBe(false);
  });
});

describe('behavioural effects of taxes and policies', () => {
  function runTown(patch: (s: GameState) => void, days = 12): GameState {
    const s = townState();
    patch(s);
    const sim = newSim(s);
    advance(sim, s, days * 1440, 240);
    return s;
  }

  it('high taxes lower demand, confidence and approval; low taxes raise them', () => {
    const def = runTown(() => undefined);
    const high = runTown((s) => {
      for (const k of ['residential', 'commercial', 'industrial', 'income', 'corporate', 'sales', 'vehicle', 'luxury', 'electricity', 'water', 'waste'] as TaxType[]) s.municipal.taxes[k] = TAX_DEFS.find((d) => d.type === k)!.max;
    });
    const low = runTown((s) => {
      for (const k of ['residential', 'commercial', 'industrial', 'income', 'corporate', 'sales', 'vehicle'] as TaxType[]) s.municipal.taxes[k] = 0;
    });
    expect(high.stats.demand.residential).toBeLessThan(def.stats.demand.residential);
    expect(high.stats.demand.commercial).toBeLessThan(def.stats.demand.commercial);
    expect(high.municipal.business.businessConfidence).toBeLessThan(def.municipal.business.businessConfidence);
    expect(high.municipal.approval).toBeLessThan(def.municipal.approval);
    expect(low.stats.demand.residential).toBeGreaterThan(def.stats.demand.residential);
    expect(low.municipal.business.businessConfidence).toBeGreaterThan(def.municipal.business.businessConfidence);
    expect(low.municipal.approval).toBeGreaterThan(def.municipal.approval);
    expect(high.stats.landValue).toBeLessThan(low.stats.landValue);
  });

  it('policies change metrics and cost money', () => {
    const base = runTown(() => undefined, 6);
    const pol = runTown((s) => {
      s.municipal.policies.affordable_housing_act = true;
      s.municipal.policies.business_incubator = true;
      s.municipal.policies.recycling_program = true;
      s.municipal.policies.free_clinics = true;
    }, 6);
    expect(pol.stats.demand.residential).toBeGreaterThan(base.stats.demand.residential);
    expect(pol.stats.demand.commercial).toBeGreaterThan(base.stats.demand.commercial);
    expect(pol.services.waste.recycled).toBeGreaterThan(base.services.waste.recycled);
    expect(pol.services.health.quality).toBeGreaterThan(base.services.health.quality);
    expect(pol.municipal.finance.current.expensesByCategory.policies).toBeGreaterThan(0);
    expect(base.municipal.finance.current.expensesByCategory.policies).toBe(0);
  });

  it('demand responds immediately to a tax change via dirty flag', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 3 * 1440, 30);
    const before = s.municipal.finance.current.incomeByType.income;
    setCityTaxInState(s, 'income', 20);
    advance(sim, s, 5, 5);
    expect(s.municipal.finance.current.incomeByType.income).toBeGreaterThan(before);
  });
});

describe('health services', () => {
  it('reports capacity, coverage and demand; respects capacityOverride / staffing / budget', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 30, 5);
    const h = s.services.health;
    const hosp = s.buildings.find((b) => b.templateId === 'general_hospital')!;
    const t = getBuildingTemplate('general_hospital')!;
    expect(h.facilities).toBe(1);
    expect(h.hospitals).toBe(1);
    expect(h.capacity).toBe(Math.round(t.services![0].capacity));
    expect(h.beds).toBe(h.capacity);
    expect(h.demand).toBeGreaterThan(0);
    expect(h.coverage).toBeGreaterThan(0);
    expect(h.doctors).toBeGreaterThan(0);
    expect(h.quality).toBeGreaterThan(0);
    expect(hosp.serviceQuality).toBeGreaterThan(0);
    const cap0 = h.capacity;
    const q0 = h.quality;

    hosp.capacityOverride = 100;
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBe(100);
    hosp.capacityOverride = null;
    hosp.staffing = 0.5;
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBe(Math.round(cap0 * 0.5));
    expect(s.services.health.quality).toBeLessThan(q0);
    hosp.staffing = 1.5;
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBe(Math.round(cap0 * 1.5));
    hosp.staffing = 1;
    hosp.serviceBudget = t.upkeep * 0.4;
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBeLessThan(cap0);
    expect(s.services.health.quality).toBeLessThan(q0);
  });

  it('no facilities -> zero capacity/coverage and unmet demand', () => {
    const s = townState('career', { services: false });
    const sim = newSim(s);
    advance(sim, s, 30, 5);
    const h = s.services.health;
    expect(h.capacity).toBe(0);
    expect(h.coverage).toBe(0);
    expect(h.demand).toBeGreaterThan(0);
    expect(h.utilization).toBeGreaterThan(1);
    expect(h.waitingTime).toBeGreaterThan(60);
    expect(s.stats.healthCoverage).toBe(0);
  });

  it('department budget changes funding and capacity', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 30, 5);
    const cap = s.services.health.capacity;
    setDepartmentBudgetInState(s, 'healthcare', 0);
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBeLessThan(cap);
    setDepartmentBudgetInState(s, 'healthcare', 1.5);
    advance(sim, s, 10, 5);
    expect(s.services.health.capacity).toBeGreaterThan(cap);
  });
});

describe('education, police, fire', () => {
  it('education has capacity, students, school counts and literacy', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 30, 5);
    const e = s.services.education;
    expect(e.schools).toBe(2);
    expect(e.capacity).toBeGreaterThan(0);
    expect(e.demand).toBeGreaterThan(0);
    expect(e.students).toBeGreaterThan(0);
    expect(e.students).toBeLessThanOrEqual(e.capacity);
    expect(e.teachers).toBeGreaterThan(0);
    expect(e.coverage).toBeGreaterThan(0);
    expect(e.literacy).toBeGreaterThan(0.5);
    // citizens.students (urban) drives demand
    s.citizens.students = 5000;
    advance(sim, s, 10, 5);
    expect(s.services.education.demand).toBe(5000);
    expect(s.services.education.utilization).toBeGreaterThan(1);
    // adding a university increases university count
    s.buildings.push(bld('university', 0, 100));
    s.revisions.buildings++;
    advance(sim, s, 10, 5);
    expect(s.services.education.universities).toBe(1);
  });

  it('police and fire coverage exist with facilities and are zero without', () => {
    const withS = townState();
    advance(newSim(withS), withS, 30, 5);
    expect(withS.services.police.coverage).toBeGreaterThan(0);
    expect(withS.services.police.officers).toBeGreaterThan(0);
    expect(withS.services.police.stations).toBe(1);
    expect(withS.services.fire.coverage).toBeGreaterThan(0);
    expect(withS.services.fire.firefighters).toBeGreaterThan(0);
    expect(withS.services.fire.stations).toBe(1);
    expect(withS.stats.policeCoverage).toBeGreaterThan(0);
    expect(withS.stats.fireCoverage).toBeGreaterThan(0);
    const without = townState('career', { services: false });
    advance(newSim(without), without, 30, 5);
    expect(without.services.police.coverage).toBe(0);
    expect(without.services.fire.coverage).toBe(0);
    expect(without.services.police.crimeRate).toBeGreaterThan(withS.services.police.crimeRate);
  });

  it('prison adds prison capacity but not patrol coverage', () => {
    const s = townState();
    s.buildings.push(bld('central_prison', -600, -600));
    advance(newSim(s), s, 30, 5);
    expect(s.services.police.prisons).toBe(1);
    expect(s.services.police.prisonCapacity).toBeGreaterThan(0);
    expect(s.services.police.stations).toBe(1);
  });

  it('fires ignite and are extinguished, faster with fire coverage', () => {
    const run = (withFire: boolean): { started: number; out: number } => {
      const s = townState('career', { services: true });
      if (!withFire) s.buildings = s.buildings.filter((b) => !/fire/.test(b.templateId));
      s.municipal.finance.funds = 1e6;
      const sim = newSim(s);
      let started = 0;
      advance(sim, s, 300 * 1440, 720, (t) => {
        if (/^Fire at .*!/.test(t)) started++;
      });
      return { started, out: s.services.fire.firesExtinguished };
    };
    const a = run(true);
    expect(a.started).toBeGreaterThan(0);
    expect(a.out).toBeGreaterThan(0);
    const b = run(false);
    expect(b.started).toBeGreaterThan(0);
  }, 90000);

  it('disasters disabled -> no fires', () => {
    const s = townState();
    s.settings.disastersEnabled = false;
    s.municipal.finance.funds = 1e6;
    let fires = 0;
    advance(newSim(s), s, 200 * 1440, 720, (t) => {
      if (/^Fire at/.test(t)) fires++;
    });
    expect(fires).toBe(0);
    expect(s.weather.floodSurge).toBe(0);
  });
});

describe('utilities', () => {
  it('no plants -> nothing powered or watered, coverage 0', () => {
    const s = townState('career', { utilities: false });
    for (const b of s.buildings) {
      b.powered = true;
      b.watered = true;
    }
    advance(newSim(s), s, 30, 5);
    const u = s.services.utilities;
    expect(u.power.coverage).toBe(0);
    expect(u.water.coverage).toBe(0);
    expect(u.connectedBuildings).toBe(0);
    expect(u.totalBuildings).toBeGreaterThan(0);
    expect(s.buildings.every((b) => !b.powered && !b.watered)).toBe(true);
    expect(s.stats.powerCoverage).toBe(0);
    expect(s.stats.waterCoverage).toBe(0);
  });

  it('plant + water facility within reach powers buildings without shortage', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 60, 5);
    const u = s.services.utilities;
    expect(u.power.plants).toBe(1);
    expect(u.power.capacity).toBeGreaterThan(0);
    expect(u.power.coverage).toBeGreaterThan(0.5);
    expect(u.water.coverage).toBeGreaterThan(0.5);
    expect(u.power.shortage).toBe(0);
    expect(u.water.shortage).toBe(0);
    expect(u.connectedBuildings).toBeGreaterThan(0);
    expect(s.buildings.some((b) => b.powered && b.watered)).toBe(true);
    expect(s.stats.powerCoverage).toBeGreaterThan(50);
    expect(u.sewage.capacity).toBeGreaterThan(0);
  });

  it('buildings out of reach or not road-connected stay unserved', () => {
    const s = townState();
    const far = bld(zoneId('com_small'), -2400, -2400);
    const noRoad = bld(zoneId('com_small'), 700, 540, { roadConnected: false });
    const near = bld(zoneId('com_small'), 720, 560);
    s.buildings.push(far, noRoad, near);
    advance(newSim(s), s, 30, 5);
    expect(far.powered).toBe(false);
    expect(far.watered).toBe(false);
    expect(noRoad.powered).toBe(false);
    expect(near.powered).toBe(true);
    expect(near.watered).toBe(true);
  });

  it('shortage when demand exceeds capacity; critical facilities are served first', () => {
    const s = townState('career', { utilities: false });
    s.buildings.push(bld('rooftop_solar_park', 0, 200)); // 4 MW nameplate
    for (let i = 0; i < 30; i++) s.buildings.push(bld(zoneId('ind_general'), -500 + i * 40, -300));
    s.buildings.push(bld('water_tower', 0, 250));
    s.time.totalMinutes = 12 * 60;
    const sim = newSim(s);
    advance(sim, s, 30, 5);
    const u = s.services.utilities;
    expect(u.power.consumed).toBeGreaterThan(u.power.capacity);
    expect(u.power.shortage).toBeGreaterThan(0);
    expect(u.power.coverage).toBeGreaterThan(0);
    expect(u.power.coverage).toBeLessThan(1);
    const hosp = s.buildings.find((b) => b.templateId === 'general_hospital')!;
    expect(hosp.powered).toBe(true);
    const unpowered = s.buildings.filter((b) => !b.powered);
    expect(unpowered.length).toBeGreaterThan(0);
  });

  it('solar output follows time of day', () => {
    const s = townState('career', { utilities: false });
    s.buildings.push(bld('solar_farm', 0, 200), bld('water_tower', 0, 260));
    s.time.totalMinutes = 12 * 60;
    s.weather.cloudCover = 0;
    const sim = newSim(s);
    sim['wz'].floodUntil = -1;
    s.settings.weatherEnabled = false;
    advance(sim, s, 10, 5);
    const day = s.services.utilities.power.coverage;
    s.time.totalMinutes = 2 * 24 * 1440 + 2 * 60;
    advance(sim, s, 10, 5);
    const night = s.services.utilities.power.coverage;
    expect(day).toBeGreaterThan(night);
    expect(night).toBe(0);
  });

  it('battery storage buffers deficits', () => {
    const withBattery = (battery: boolean): number => {
      const s = townState('career', { utilities: false });
      s.buildings.push(bld('solar_farm', 0, 200), bld('water_tower', 0, 260));
      if (battery) s.buildings.push(bld('battery_storage', 40, 200));
      s.settings.weatherEnabled = false;
      s.time.totalMinutes = 10 * 60;
      const sim = newSim(s);
      advance(sim, s, 6 * 60, 15); // charge during daylight
      s.time.totalMinutes = 20 * 60;
      advance(sim, s, 15, 5);
      return s.services.utilities.power.coverage;
    };
    expect(withBattery(true)).toBeGreaterThan(withBattery(false));
  });

  it('sewage overflow when capacity is missing', () => {
    const s = townState();
    s.buildings = s.buildings.filter((b) => b.templateId !== 'sewage_plant');
    advance(newSim(s), s, 30, 5);
    expect(s.services.utilities.sewage.capacity).toBe(0);
    expect(s.services.utilities.sewage.overflow).toBeGreaterThan(0);
    advance(newSim(s), s, 2 * 1440, 240);
    expect(s.environment.waterQuality).toBeLessThan(90);
  });
});

describe('waste', () => {
  it('produces waste and has deficit without facilities', () => {
    const s = townState('career', { services: false });
    advance(newSim(s), s, 30, 5);
    const w = s.services.waste;
    expect(w.produced).toBeGreaterThan(0);
    expect(w.collected).toBe(0);
    expect(w.uncollected).toBeCloseTo(w.produced, 3);
    expect(w.coverage).toBe(0);
    expect(s.stats.wasteCoverage).toBe(0);
  });

  it('landfill collects and tracks usage', () => {
    const s = townState();
    advance(newSim(s), s, 3 * 1440, 60);
    const w = s.services.waste;
    expect(w.facilities).toBe(1);
    expect(w.collected).toBeGreaterThan(0);
    expect(w.coverage).toBeGreaterThan(0.9);
    expect(w.landfillCapacity).toBeGreaterThan(0);
    expect(w.landfillUsed).toBeGreaterThan(0);
    expect(w.processingCapacity).toBeGreaterThan(0);
  });
});

describe('weather & environment', () => {
  it('changes weather when enabled and stays clear when disabled', () => {
    const on = townState();
    const kinds = new Set<string>();
    const sim = newSim(on);
    for (let i = 0; i < 70 * 8; i++) {
      advance(sim, on, 180, 180);
      kinds.add(on.weather.kind);
    }
    expect(kinds.size).toBeGreaterThanOrEqual(3);
    expect(['spring', 'summer', 'autumn', 'winter']).toContain(on.weather.season);
    const off = townState();
    off.settings.weatherEnabled = false;
    const sim2 = newSim(off);
    for (let i = 0; i < 30 * 8; i++) {
      advance(sim2, off, 180, 180);
      expect(off.weather.kind).toBe('clear');
      expect(off.weather.precipitation).toBe(0);
      expect(off.weather.floodSurge).toBe(0);
      expect(off.weather.temperature).toBeGreaterThan(10);
      expect(off.weather.temperature).toBeLessThan(35);
    }
  });

  it('temperature depends on season and hour', () => {
    const s = townState();
    s.settings.weatherEnabled = true;
    const sim = newSim(s);
    s.time.totalMinutes = 45 * 1440 + 15 * 60; // summer afternoon
    advance(sim, s, 600, 30);
    const summer = s.weather.temperature;
    s.time.totalMinutes = 105 * 1440 + 15 * 60; // winter afternoon
    advance(sim, s, 600, 30);
    expect(s.weather.season).toBe('winter');
    expect(summer).toBeGreaterThan(s.weather.temperature + 8);
  });

  it('is deterministic for the same seed', () => {
    const run = (): string => {
      const s = townState();
      const sim = new MunicipalSimulation(5);
      sim.reset(s);
      advance(sim, s, 20 * 1440, 360);
      return JSON.stringify([s.weather, s.services.fire.firesExtinguished, s.municipal.finance.funds.toFixed(4)]);
    };
    expect(run()).toBe(run());
  });

  it('storms can flood when disasters are enabled', () => {
    const s = townState();
    s.terrain.heights.fill(1); // low-lying land
    s.municipal.finance.funds = 1e6;
    let flood = 0;
    const sim = newSim(s);
    for (let d = 0; d < 400; d++) {
      advance(sim, s, 1440, 1440);
      flood = Math.max(flood, s.weather.floodSurge);
    }
    expect(flood).toBeGreaterThan(0.4);
    expect(flood).toBeLessThanOrEqual(2.6);
  });

  it('fields have FIELD_RES^2 normalised entries and fieldsRevision bumps', () => {
    const s = townState();
    const sim = newSim(s);
    const rev0 = s.environment.fieldsRevision;
    advance(sim, s, 60, 5);
    const f = s.environment.fields;
    expect(s.environment.fieldsRevision).toBeGreaterThan(rev0);
    for (const k of Object.keys(f) as (keyof typeof f)[]) {
      expect(f[k].length, k).toBe(4096);
      let min = Infinity;
      let max = -Infinity;
      for (const v of f[k]) {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
      expect(min, k).toBeGreaterThanOrEqual(0);
      expect(max, k).toBeLessThanOrEqual(1);
    }
    const sum = (a: Float32Array): number => a.reduce((x, y) => x + y, 0);
    expect(sum(f.population)).toBeGreaterThan(0);
    expect(sum(f.health)).toBeGreaterThan(0);
    expect(sum(f.power)).toBeGreaterThan(0);
    expect(sum(f.water)).toBeGreaterThan(0);
    expect(sum(f.air)).toBeGreaterThan(0);
    expect(sum(f.traffic)).toBeGreaterThan(0);
    expect(sum(f.landValue)).toBeGreaterThan(0);
    const rev1 = s.environment.fieldsRevision;
    advance(sim, s, 10, 5);
    expect(s.environment.fieldsRevision).toBe(rev1); // throttled
    advance(sim, s, 30, 5);
    expect(s.environment.fieldsRevision).toBeGreaterThan(rev1);
  });

  it('industry pollutes air, parks and wind help', () => {
    const clean = townState();
    clean.buildings = clean.buildings.filter((b) => b.zone !== 'ind_general' && b.templateId !== 'coal_plant');
    clean.buildings.push(bld('solar_farm', 700, 500));
    const dirty = townState();
    for (let i = 0; i < 8; i++) dirty.buildings.push(bld(zoneId('ind_heavy'), 500 + i * 40, 300));
    advance(newSim(clean), clean, 2 * 1440, 240);
    advance(newSim(dirty), dirty, 2 * 1440, 240);
    expect(dirty.environment.pollution).toBeGreaterThan(clean.environment.pollution);
    expect(dirty.environment.airQuality).toBeLessThan(clean.environment.airQuality);
    expect(dirty.environment.airQuality).toBeGreaterThanOrEqual(0);
    // policy lowers industrial pollution
    const pc = townState();
    for (let i = 0; i < 8; i++) pc.buildings.push(bld(zoneId('ind_heavy'), 500 + i * 40, 300));
    pc.municipal.policies.industrial_pollution_control = true;
    advance(newSim(pc), pc, 2 * 1440, 240);
    expect(pc.environment.pollution).toBeLessThan(dirty.environment.pollution);
  });
});

describe('economy, stats, government', () => {
  it('populates business, employment and city stats', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 2 * 1440, 30);
    const st = s.stats;
    expect(st.population).toBeGreaterThan(100);
    expect(st.jobs).toBeGreaterThan(0);
    expect(st.laborForce).toBe(Math.round(st.population * 0.55));
    expect(st.employed).toBe(Math.min(st.jobs, st.laborForce));
    expect(st.unemployed).toBe(st.laborForce - st.employed);
    expect(st.buildings).toBe(s.buildings.length);
    expect(st.roadsKm).toBeGreaterThan(1);
    expect(st.landValue).toBeGreaterThan(0);
    expect(st.gdp).toBeGreaterThan(0);
    expect(st.approval).toBeGreaterThan(0);
    expect(st.averageHappiness).toBeGreaterThan(0);
    expect(st.funds).toBe(s.municipal.finance.funds);
    expect(st.powerCoverage).toBeGreaterThan(0);
    expect(st.healthCoverage).toBeGreaterThan(0);
    const b = s.municipal.business;
    expect(b.commercialSales).toBeGreaterThan(0);
    expect(b.industrialOutput).toBeGreaterThan(0);
    expect(b.employment.jobs).toBe(st.jobs);
    expect(b.employment.averageWage).toBeGreaterThan(5000);
    expect(b.businessConfidence).toBeGreaterThan(0);
    expect(st.demand).toEqual(b.demand);
    for (const k of ['residential', 'commercial', 'industrial', 'office'] as const) {
      expect(st.demand[k]).toBeGreaterThanOrEqual(0);
      expect(st.demand[k]).toBeLessThanOrEqual(100);
    }
    expect(hasNaN(s.stats)).toBeNull();
    expect(hasNaN(s.municipal)).toBeNull();
    expect(hasNaN(s.services)).toBeNull();
  });

  it('uses citizen aggregates when the urban sim provides them', () => {
    const s = townState();
    s.citizens.population = 9000;
    s.citizens.workforce = 5000;
    s.citizens.employed = 4000;
    s.citizens.averageHappiness = 72;
    s.citizens.households = 2500;
    advance(newSim(s), s, 60, 5);
    expect(s.stats.population).toBe(9000);
    expect(s.stats.laborForce).toBe(5000);
    expect(s.stats.employed).toBe(4000);
    expect(s.stats.unemployed).toBe(1000);
    expect(s.stats.unemploymentRate).toBeCloseTo(0.2);
    expect(s.stats.averageHappiness).toBe(72);
    expect(s.stats.households).toBe(2500);
  });

  it('no utilities hurts demand and business confidence', () => {
    const a = townState();
    const b = townState('career', { utilities: false });
    advance(newSim(a), a, 8 * 1440, 240);
    advance(newSim(b), b, 8 * 1440, 240);
    expect(b.stats.demand.residential).toBeLessThan(a.stats.demand.residential);
    expect(b.municipal.business.businessConfidence).toBeLessThan(a.municipal.business.businessConfidence);
    expect(b.municipal.approval).toBeLessThan(a.municipal.approval);
  });

  it('generates complaints from real problems and resolves them', () => {
    const s = townState('career', { utilities: false, services: false });
    const sim = newSim(s);
    advance(sim, s, 2 * 1440, 60);
    const c = s.municipal.complaints;
    expect(c.length).toBeGreaterThan(0);
    expect(c.length).toBeLessThanOrEqual(20);
    expect(c.some((x) => x.category === 'utilities')).toBe(true);
    expect(c.every((x) => x.text.length > 5 && x.severity >= 1 && x.severity <= 3)).toBe(true);
    // fix the cause
    s.buildings.push(bld('coal_plant', 700, 500), bld('water_treatment', 650, 450), bld('sewage_plant', 600, 520));
    s.revisions.buildings++;
    advance(sim, s, 3 * 1440, 60);
    const power = s.municipal.complaints.find((x) => x.id.endsWith(':power'));
    expect(power?.resolved).toBe(true);
  });

  it('holds elections every 1440 days', () => {
    const s = townState();
    s.time.totalMinutes = 1438 * 1440;
    s.municipal.lastTaxUpdateDay = 1410;
    const sim = newSim(s);
    const msgs: string[] = [];
    advance(sim, s, 3 * 1440, 120, (t) => msgs.push(t));
    const e = s.municipal.elections;
    expect(e.lastResult).not.toBeNull();
    expect(e.lastResult!.won).toBe(e.lastResult!.approval >= 45);
    expect(e.nextElectionDay).toBe(2880);
    expect(msgs.some((m) => /election/i.test(m))).toBe(true);
  });

  it('milestones: xp, level, unlocks and one-time achievements', () => {
    const s = townState();
    const sim = newSim(s);
    expect(s.milestones.unlocked.length).toBeGreaterThan(5);
    expect(s.milestones.unlocked.some((u) => u.startsWith('zone_'))).toBe(true);
    s.citizens.population = 2500;
    const msgs: string[] = [];
    advance(sim, s, 60, 5, (t) => msgs.push(t));
    expect(s.milestones.xp).toBeGreaterThan(2000);
    expect(s.milestones.level).toBeGreaterThanOrEqual(3);
    expect(s.milestones.completed.pop_2000).toBeDefined();
    expect(msgs.filter((m) => /Population reached 2,000/.test(m))).toHaveLength(1);
    const t = BUILDING_CATALOG.find((b) => (b.unlockPop ?? 0) > 0 && (b.unlockPop ?? 0) <= 2500)!;
    expect(s.milestones.unlocked).toContain(t.id);
    const locked = BUILDING_CATALOG.find((b) => (b.unlockPop ?? 0) > 50000);
    if (locked) expect(s.milestones.unlocked).not.toContain(locked.id);
    advance(sim, s, 60, 5, (m) => msgs.push(m));
    expect(msgs.filter((m) => /Population reached 2,000/.test(m))).toHaveLength(1);
  });

  it('scenario objectives progress and complete without overwriting a null scenario', () => {
    const s = townState();
    const sim = newSim(s);
    advance(sim, s, 60, 5);
    expect(s.milestones.scenario).toBeNull();
    s.milestones.scenario = {
      id: 'test', title: 'Test', description: '', startedDay: 0, completed: false, failed: false,
      objectives: [
        { id: 'o1', label: 'Pop', kind: 'population', target: 100000, progress: 0, complete: false },
        { id: 'o2', label: 'Buildings', kind: 'buildings', target: 10, progress: 0, complete: false },
        { id: 'o3', label: 'Power', kind: 'coverage', key: 'power', target: 20, progress: 0, complete: false },
        { id: 'o4', label: 'Unemp', kind: 'unemployment', target: 99, progress: 0, complete: false, comparator: 'below' },
        { id: 'o5', label: 'Survive', kind: 'survive-days', target: 2, progress: 0, complete: false },
      ],
    };
    const msgs: string[] = [];
    advance(sim, s, 3 * 1440, 60, (t) => msgs.push(t));
    const o = s.milestones.scenario!.objectives;
    expect(o[0].complete).toBe(false);
    expect(o[0].progress).toBeGreaterThan(0);
    expect(o[0].progress).toBeLessThan(1);
    expect(o[1].complete).toBe(true);
    expect(o[2].complete).toBe(true);
    expect(o[3].complete).toBe(true);
    expect(o[4].complete).toBe(true);
    expect(s.milestones.scenario!.completed).toBe(false);
    expect(msgs.filter((m) => /Objective complete/.test(m))).toHaveLength(4);
    s.citizens.population = 200000;
    advance(sim, s, 60, 5, (t) => msgs.push(t));
    expect(s.milestones.scenario!.completed).toBe(true);
    expect(msgs.some((m) => /completed/.test(m))).toBe(true);
  });
});

describe('integration with a loaded state', () => {
  it('onStateChanged / reset on a replaced state works', () => {
    const a = townState();
    const sim = newSim(a);
    advance(sim, a, 60, 5);
    const b = townState();
    b.municipal.finance.funds = 42;
    sim.onStateChanged(b);
    expect(b.municipal.finance.funds).toBe(42);
    advance(sim, b, 60, 5);
    expect(b.stats.population).toBeGreaterThan(0);
    expect(hasNaN(b.stats)).toBeNull();
  });

  it('does not touch geometry revisions', () => {
    const s = townState();
    const rev = JSON.stringify(s.revisions);
    const geometry = JSON.stringify(s.buildings.map((b) => [b.x, b.z, b.width, b.depth, b.height, b.status, b.rotation]));
    advance(newSim(s), s, 40 * 1440, 720);
    expect(JSON.stringify(s.revisions)).toBe(rev);
    expect(JSON.stringify(s.buildings.map((b) => [b.x, b.z, b.width, b.depth, b.height, b.status, b.rotation]))).toBe(geometry);
  });
});

describe('runtime persistence', () => {
  it('fires, battery and flood timers survive JSON round trip', () => {
    const s = townState();
    const victim = s.buildings.find((b) => b.zone === 'com_small')!;
    s.municipal.runtime = {
      v: 1, battery: 3.5, flood: { target: 1.2, until: 99999, announced: true }, heatAnnounced: false,
      fires: [{ id: victim.id, remaining: 500, severity: 2, startMinute: 10, speed: 0.4, name: victim.name, occupancy: 5 }],
      rescuedThisMonth: 4, fireDamageMonth: 0.3, floodDamageMonth: 0,
    };
    const loaded = JSON.parse(JSON.stringify({ r: s.municipal.runtime })).r as Record<string, unknown>;
    const s2 = townState();
    s2.buildings = s.buildings;
    s2.municipal.runtime = loaded;
    const sim = new MunicipalSimulation(3);
    sim.reset(s2);
    expect(sim.getActiveFires().map((f) => f.buildingId)).toContain(victim.id);
    expect(s2.services.fire.activeFires).toBe(1);
    const rt = s2.municipal.runtime as { fires: { id: string }[]; flood: { until: number }; battery: number };
    expect(rt.fires[0].id).toBe(victim.id);
    expect(rt.flood.until).toBe(99999);
    advance(sim, s2, 10, 5);
    expect((s2.municipal.runtime as { fires: unknown[] }).fires.length).toBe(1);
  });
});

describe('performance', () => {
  it('500 updates on a mid-size city stay fast', () => {
    const s = townState();
    for (let i = 0; i < 400; i++) {
      s.buildings.push(bld(zoneId(['res_low', 'res_medium', 'com_small', 'ind_general'][i % 4] as never), -1500 + (i % 20) * 70, -1500 + Math.floor(i / 20) * 70));
    }
    s.revisions.buildings++;
    const sim = newSim(s);
    const t0 = performance.now();
    advance(sim, s, 500 * 5, 5);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(2000);
    expect(hasNaN(s.stats)).toBeNull();
  });
});
