/** State factories and idempotent default-filling for municipal-owned state. */
import { FIELD_RES } from '../../core/types';
import type {
  BusinessState,
  DepartmentId,
  EducationServiceState,
  EnvironmentFields,
  EnvironmentState,
  FinancePeriod,
  FinanceState,
  FireServiceState,
  GameState,
  HealthServiceState,
  MunicipalState,
  PoliceServiceState,
  ServiceMetrics,
  ServiceState,
  UtilityMetric,
  UtilityState,
  WasteServiceState,
} from '../../core/types';
import { defaultWeather, emptyCityStats } from '../../core/zones';
import { DEPARTMENT_DEFS, defaultPolicies, defaultTaxRates } from './catalog';
import { isSandboxLike } from './util';

export const FIELD_CELLS = FIELD_RES * FIELD_RES;
export const FIELD_KEYS: (keyof EnvironmentFields)[] = [
  'traffic', 'air', 'noise', 'crime', 'landValue', 'health', 'education', 'fire', 'power', 'water', 'transit', 'employment', 'population', 'safety',
];

export function emptyPeriod(): FinancePeriod {
  return { income: 0, expenses: 0, surplus: 0, incomeByType: {}, expensesByCategory: {} };
}

export function createBusinessState(): BusinessState {
  return {
    gdp: 0,
    businessConfidence: 60,
    inflation: 4,
    exports: 0,
    imports: 0,
    production: 60,
    commercialSales: 0,
    industrialOutput: 0,
    tourism: { visitors: 0, hotelRooms: 0, occupancy: 0, revenue: 0, attractions: 0 },
    employment: { jobs: 0, laborForce: 0, employed: 0, unemployed: 0, unemploymentRate: 0, averageWage: 22000 },
    demand: { residential: 60, commercial: 30, industrial: 25, office: 15 },
  };
}

export function createFinanceState(funds = 250): FinanceState {
  return {
    funds,
    debt: 0,
    loanLimit: 60,
    creditRating: 650,
    current: emptyPeriod(),
    lastMonth: emptyPeriod(),
    history: [],
    loans: [],
    totalRevenue: 0,
    totalExpenses: 0,
  };
}

export function createMunicipalState(_seed = 1, funds = 250): MunicipalState {
  const departments = {} as MunicipalState['departments'];
  for (const d of DEPARTMENT_DEFS) {
    departments[d.id] = { name: d.name, budget: d.baseBudget, head: d.head, satisfaction: 65, priority: 0.5 };
  }
  return {
    taxes: defaultTaxRates(),
    finance: createFinanceState(funds),
    departments,
    policies: defaultPolicies(),
    approval: 60,
    complaints: [],
    elections: { nextElectionDay: 1440, lastResult: null },
    business: createBusinessState(),
    lastTaxUpdateDay: 0,
  };
}

function metrics(): ServiceMetrics {
  return { coverage: 0, capacity: 0, demand: 0, utilization: 0, quality: 50, budget: 0, staff: 0, responseTime: 0, facilities: 0 };
}

function utility(): UtilityMetric {
  return { capacity: 0, produced: 0, consumed: 0, coverage: 0, shortage: 0, plants: 0 };
}

export function createServiceState(): ServiceState {
  const health: HealthServiceState = { ...metrics(), beds: 0, patients: 0, ambulances: 0, doctors: 0, nurses: 0, clinics: 0, hospitals: 0, waitingTime: 0 };
  const education: EducationServiceState = { ...metrics(), students: 0, teachers: 0, schools: 0, colleges: 0, universities: 0, literacy: 0.6, graduatesLastMonth: 0, researchOutput: 0 };
  const police: PoliceServiceState = { ...metrics(), officers: 0, stations: 0, prisons: 0, prisoners: 0, prisonCapacity: 0, crimeRate: 8, casesSolved: 0, patrolVehicles: 0 };
  const fire: FireServiceState = { ...metrics(), firefighters: 0, stations: 0, trucks: 0, activeFires: 0, firesExtinguished: 0, rescuedLastMonth: 0, disasterReadiness: 0 };
  const waste: WasteServiceState = { ...metrics(), produced: 0, collected: 0, recycled: 0.1, landfillUsed: 0, landfillCapacity: 0, processingCapacity: 0, uncollected: 0 };
  const utilities: UtilityState = {
    power: utility(),
    water: utility(),
    sewage: { ...utility(), overflow: 0 },
    connectedBuildings: 0,
    totalBuildings: 0,
  };
  return { health, education, police, fire, waste, utilities };
}

export function createEnvironmentFields(): EnvironmentFields {
  const f = {} as EnvironmentFields;
  for (const k of FIELD_KEYS) f[k] = new Float32Array(FIELD_CELLS);
  return f;
}

export function createEnvironmentState(): EnvironmentState {
  return {
    airQuality: 85,
    waterQuality: 90,
    groundQuality: 90,
    noiseLevel: 15,
    greenSpace: 50,
    pollution: 10,
    fields: createEnvironmentFields(),
    fieldsRevision: 0,
  };
}

/** Recursively fill only missing / non-finite values from defaults (never overwrites valid data). */
export function fillMissing<T>(target: unknown, defaults: T): T {
  if (target === null || typeof target !== 'object' || Array.isArray(target)) return defaults;
  const t = target as Record<string, unknown>;
  const d = defaults as Record<string, unknown>;
  for (const key of Object.keys(d)) {
    const dv = d[key];
    const tv = t[key];
    if (tv === undefined || tv === null || (typeof tv === 'number' && Number.isNaN(tv) && typeof dv === 'number')) {
      t[key] = dv;
    } else if (dv !== null && typeof dv === 'object' && !Array.isArray(dv) && !ArrayBuffer.isView(dv)) {
      if (typeof tv !== 'object' || Array.isArray(tv)) t[key] = dv;
      else fillMissing(tv, dv);
    }
  }
  return target as T;
}

const DEPT_IDS = DEPARTMENT_DEFS.map((d) => d.id) as DepartmentId[];

/** Idempotent: ensures every municipal-owned record exists with sane values. */
export function ensureMunicipalDefaults(state: GameState): void {
  const sandbox = isSandboxLike(state);
  const defaultFunds = sandbox ? 1_000_000_000 : 250;
  const fresh = createMunicipalState(state.seed ?? 1, defaultFunds);
  if (!state.municipal || typeof state.municipal !== 'object') state.municipal = fresh;
  else fillMissing(state.municipal, fresh);
  const m = state.municipal;
  // Funds: keep Infinity / any finite value; repair NaN/null only.
  if (typeof m.finance.funds !== 'number' || Number.isNaN(m.finance.funds)) m.finance.funds = defaultFunds;
  for (const id of DEPT_IDS) {
    if (!m.departments[id]) m.departments[id] = fresh.departments[id];
  }
  if (!Array.isArray(m.complaints)) m.complaints = [];
  if (!Array.isArray(m.finance.history)) m.finance.history = [];
  if (!Array.isArray(m.finance.loans)) m.finance.loans = [];
  for (const p of Object.keys(fresh.policies)) if (typeof m.policies[p] !== 'boolean') m.policies[p] = false;

  state.services = state.services ? fillMissing(state.services, createServiceState()) : createServiceState();
  state.environment = state.environment ? fillMissing(state.environment, createEnvironmentState()) : createEnvironmentState();
  const f = state.environment.fields as unknown as Record<string, Float32Array | undefined>;
  for (const k of FIELD_KEYS) {
    const cur = f[k];
    if (!(cur instanceof Float32Array) || cur.length !== FIELD_CELLS) {
      const next = new Float32Array(FIELD_CELLS);
      if (cur && (cur as ArrayLike<number>).length === FIELD_CELLS) next.set(cur as ArrayLike<number>);
      f[k] = next;
    }
  }
  state.weather = state.weather ? fillMissing(state.weather, defaultWeather()) : defaultWeather();
  state.stats = state.stats ? fillMissing(state.stats, emptyCityStats()) : emptyCityStats();
  if (!state.milestones) state.milestones = { xp: 0, level: 1, unlocked: [], completed: {}, scenario: null };
  if (!Array.isArray(state.milestones.unlocked)) state.milestones.unlocked = [];
  if (typeof state.milestones.xp !== 'number') state.milestones.xp = 0;
  if (typeof state.milestones.level !== 'number' || state.milestones.level < 1) state.milestones.level = 1;
  if (!state.milestones.completed) state.milestones.completed = {};
  if (!state.settings) {
    state.settings = {
      constructionSimulation: true, sandboxInstantBuild: false, disastersEnabled: true, dayNightCycle: true,
      weatherEnabled: true, autoSave: true, simulationDensity: 0.75, detailedAgentsCap: 700, autoGrowZones: true,
    };
  }
}
