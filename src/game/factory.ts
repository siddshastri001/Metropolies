import {
  DAYS_PER_MONTH,
  FIELD_RES,
  SAVE_VERSION,
  TERRAIN_RES,
  WATER_LEVEL_DEFAULT,
  type CityStats,
  type DepartmentId,
  type DepartmentState,
  type EnvironmentFields,
  type EnvironmentState,
  type FinancePeriod,
  type FinanceState,
  type GameMode,
  type GameState,
  type MapPreset,
  type MilestonesState,
  type MunicipalState,
  type NewGameOptions,
  type ServiceState,
  type TaxRates,
  type TransportState,
  type TransitMode,
  type WeatherState,
} from '../core/types';
import { defaultGameplaySettings } from '../core/settings';
import { defaultTime, defaultWeather, emptyCityStats } from '../core/zones';
import { createTerrain } from '../world/terrain';
import { DEPARTMENT_DEFS, SCENARIO_DEFS, TAX_DEFS, createScenarioState } from '../sim/municipal/catalog';

export const DEFAULT_CITY_NAME = 'New Indiranagar';

export const DEFAULT_TAXES: TaxRates = {
  residential: 9,
  commercial: 10,
  industrial: 10,
  income: 8,
  corporate: 12,
  sales: 7,
  tourism: 5,
  hotel: 8,
  vehicle: 6,
  toll: 2,
  parking: 3,
  transit_fare: 4,
  waste: 2,
  water: 2,
  electricity: 3,
  luxury: 12,
  land: 1.5,
};

function emptyPeriod(): FinancePeriod {
  return { income: 0, expenses: 0, surplus: 0, incomeByType: {}, expensesByCategory: {} };
}

export function createFinance(startingFunds: number): FinanceState {
  return {
    funds: startingFunds,
    debt: 0,
    loanLimit: 1000,
    creditRating: 720,
    current: emptyPeriod(),
    lastMonth: emptyPeriod(),
    history: [],
    loans: [],
    totalRevenue: 0,
    totalExpenses: 0,
  };
}

export function createDepartments(): Record<DepartmentId, DepartmentState> {
  const out = {} as Record<DepartmentId, DepartmentState>;
  for (const def of DEPARTMENT_DEFS) {
    out[def.id] = {
      name: def.name,
      budget: def.baseBudget,
      head: def.head,
      satisfaction: 65,
      priority: 1,
    };
  }
  return out;
}

export function createTaxRates(): TaxRates {
  const out = { ...DEFAULT_TAXES };
  for (const def of TAX_DEFS) out[def.type] = def.defaultRate;
  return out;
}

export function createMunicipalState(mode: GameMode, startingFunds: number): MunicipalState {
  return {
    taxes: createTaxRates(),
    finance: createFinance(startingFunds),
    departments: createDepartments(),
    policies: {},
    approval: 62,
    complaints: [],
    elections: { nextElectionDay: 1440, lastResult: null },
    business: {
      gdp: 0,
      businessConfidence: 55,
      inflation: 2.2,
      exports: 0,
      imports: 0,
      production: 0,
      commercialSales: 0,
      industrialOutput: 0,
      tourism: { visitors: 0, hotelRooms: 0, occupancy: 0, revenue: 0, attractions: 0 },
      employment: { jobs: 0, laborForce: 0, employed: 0, unemployed: 0, unemploymentRate: 0, averageWage: 0 },
      demand: { residential: 60, commercial: 35, industrial: 30, office: 20 },
    },
    lastTaxUpdateDay: 0,
  };
}

function metric() {
  return { coverage: 0, capacity: 0, demand: 0, utilization: 0, quality: 60, budget: 0, staff: 0, responseTime: 0, facilities: 0 };
}

export function createServiceState(): ServiceState {
  return {
    health: { ...metric(), beds: 0, patients: 0, ambulances: 0, doctors: 0, nurses: 0, clinics: 0, hospitals: 0, waitingTime: 0 },
    education: { ...metric(), students: 0, teachers: 0, schools: 0, colleges: 0, universities: 0, literacy: 0.78, graduatesLastMonth: 0, researchOutput: 0 },
    police: { ...metric(), officers: 0, stations: 0, prisons: 0, prisoners: 0, prisonCapacity: 0, crimeRate: 0, casesSolved: 0, patrolVehicles: 0 },
    fire: { ...metric(), firefighters: 0, stations: 0, trucks: 0, activeFires: 0, firesExtinguished: 0, rescuedLastMonth: 0, disasterReadiness: 0.4 },
    waste: { ...metric(), produced: 0, collected: 0, recycled: 0, landfillUsed: 0, landfillCapacity: 0, processingCapacity: 0, uncollected: 0 },
    utilities: {
      power: { capacity: 0, produced: 0, consumed: 0, coverage: 0, shortage: 0, plants: 0 },
      water: { capacity: 0, produced: 0, consumed: 0, coverage: 0, shortage: 0, plants: 0 },
      sewage: { capacity: 0, produced: 0, consumed: 0, coverage: 0, shortage: 0, plants: 0, overflow: 0 },
      connectedBuildings: 0,
      totalBuildings: 0,
    },
  };
}

function createFields(): EnvironmentFields {
  const n = FIELD_RES * FIELD_RES;
  const f = () => new Float32Array(n);
  return {
    traffic: f(), air: f(), noise: f(), crime: f(), landValue: f(), health: f(), education: f(), fire: f(),
    power: f(), water: f(), transit: f(), employment: f(), population: f(), safety: f(),
  };
}

export function createEnvironmentState(): EnvironmentState {
  return {
    airQuality: 88,
    waterQuality: 84,
    groundQuality: 90,
    noiseLevel: 18,
    greenSpace: 55,
    pollution: 8,
    fields: createFields(),
    fieldsRevision: 0,
  };
}

export function createTransportState(): TransportState {
  const modes: TransitMode[] = ['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'];
  const fares = { bus: 18, tram: 22, metro: 28, train: 45, taxi: 140, air: 4200, ship: 900 };
  const stats = {} as TransportState['stats'];
  for (const m of modes) stats[m] = { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 };
  return { stops: [], routes: [], vehicles: [], fares, stats, airportPassengers: 0, portCargo: 0, freightTons: 0 };
}

/** Treasury (₹ millions) for the From-Scratch mode. */
export const SCRATCH_STARTING_FUNDS = 1000; // ₹1 billion

export function startingFundsForMode(mode: GameMode, scenarioId?: string): number {
  if (mode === 'sandbox' || mode === 'creative') return 9999;
  if (scenarioId) {
    const def = SCENARIO_DEFS.find((s) => s.id === scenarioId);
    if (def?.startingFunds !== undefined) return def.startingFunds;
  }
  if (mode === 'career') return 260;
  if (mode === 'scratch') return SCRATCH_STARTING_FUNDS;
  if (mode === 'challenge') return 190;
  return 220;
}

function defaultMapForMode(mode: GameMode, scenarioId?: string): MapPreset {
  if (scenarioId) {
    const def = SCENARIO_DEFS.find((s) => s.id === scenarioId);
    if (def) return def.mapPreset;
  }
  return mode === 'career' ? 'valley' : 'valley';
}

export function createBaseState(options: NewGameOptions = {}): GameState {
  const mode: GameMode = options.mode ?? 'career';
  const scenarioId = options.scenarioId;
  const scenarioDef = scenarioId ? SCENARIO_DEFS.find((s) => s.id === scenarioId) : undefined;
  const effectiveMode = scenarioDef?.mode ?? mode;
  const seed = options.seed ?? (Math.floor(Math.random() * 0x7fffffff) + 1);
  const mapPreset = options.mapPreset ?? defaultMapForMode(effectiveMode, scenarioId);
  const funds = startingFundsForMode(effectiveMode, scenarioId);
  const terrain = createTerrain(mapPreset, seed, WATER_LEVEL_DEFAULT);
  const gameplay = defaultGameplaySettings();
  if (effectiveMode === 'sandbox' || effectiveMode === 'creative') {
    gameplay.sandboxInstantBuild = true;
  }
  if (scenarioId === 'flood_recovery') {
    gameplay.disastersEnabled = true;
  }
  const time = defaultTime();
  const weather = defaultWeather();
  const scenario = scenarioDef ? createScenarioState(scenarioDef, 0) : null;
  const milestones: MilestonesState = { xp: 0, level: 1, unlocked: [], completed: {}, scenario };
  const state: GameState = {
    version: SAVE_VERSION,
    seed,
    cityName: options.cityName?.trim() || DEFAULT_CITY_NAME,
    mode: effectiveMode,
    mapPreset,
    foundedMinute: Date.now(),
    time,
    weather,
    terrain,
    roads: [],
    buildings: [],
    districts: [],
    zones: { cells: new Uint8Array(500 * 500), revision: 0 },
    decorations: [],
    transport: createTransportState(),
    traffic: { totalVehicles: 0, averageSpeed: 0, congestionIndex: 0, roadCongestion: {}, accidents: [] },
    citizens: {
      citizens: [],
      nextId: 1,
      population: 0,
      households: 0,
      workforce: 0,
      employed: 0,
      unemployed: 0,
      students: 0,
      averageHappiness: 70,
      averageIncome: 0,
      migrationNet: 0,
      tourists: 0,
      ageGroups: { children: 0, adults: 0, seniors: 0 },
    },
    municipal: createMunicipalState(effectiveMode, funds),
    services: createServiceState(),
    environment: createEnvironmentState(),
    stats: emptyCityStats(),
    milestones,
    settings: gameplay,
    revisions: { terrain: 1, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 },
  };
  state.stats.funds = funds;
  state.stats.approval = state.municipal.approval;
  return state;
}

/** Normalize an imported/loaded state so fields added by newer versions exist. */
export function ensureStateDefaults(state: GameState): GameState {
  if (!state.time) state.time = defaultTime();
  if (!state.weather) state.weather = defaultWeather();
  if (!state.zones) state.zones = { cells: new Uint8Array(500 * 500), revision: 0 };
  if (!state.transport) state.transport = createTransportState();
  if (!state.traffic) state.traffic = { totalVehicles: 0, averageSpeed: 0, congestionIndex: 0, roadCongestion: {}, accidents: [] };
  if (!state.citizens) {
    state.citizens = createBaseState({ seed: state.seed }).citizens;
  }
  if (!state.municipal) state.municipal = createMunicipalState(state.mode, state.mode === 'career' ? 250 : state.mode === 'scratch' ? SCRATCH_STARTING_FUNDS : 9999);
  if (!state.services) state.services = createServiceState();
  if (!state.environment) state.environment = createEnvironmentState();
  if (!state.stats) state.stats = emptyCityStats();
  if (!state.milestones) state.milestones = { xp: 0, level: 1, unlocked: [], completed: {}, scenario: null };
  if (!state.settings) state.settings = defaultGameplaySettings();
  if (!state.revisions) state.revisions = { terrain: 1, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 };
  if (!state.decorations) state.decorations = [];
  if (!state.districts) state.districts = [];
  if (!state.roads) state.roads = [];
  if (!state.buildings) state.buildings = [];
  if (!state.terrain.heights || state.terrain.heights.length !== TERRAIN_RES * TERRAIN_RES) {
    state.terrain = createTerrain(state.mapPreset ?? 'valley', state.seed ?? 1, WATER_LEVEL_DEFAULT);
  }
  if (!state.terrain.materials || state.terrain.materials.length !== TERRAIN_RES * TERRAIN_RES) {
    state.terrain.materials = new Uint8Array(TERRAIN_RES * TERRAIN_RES);
  }
  return state;
}

export const CITY_EPOCH = new Date(2026, 3, 1, 0, 0, 0); // 1 April 2026 00:00 local

export interface TimeParts {
  day: number;
  hour: number;
  minute: number;
  weekday: string;
  dateLabel: string;
  timeLabel: string;
  dayOfMonth: number;
  monthName: string;
  year: number;
  fractionOfDay: number;
}

const WEEKDAYS = ['Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function getTimeParts(time: { totalMinutes: number }): TimeParts {
  const total = Math.max(0, time.totalMinutes);
  const day = Math.floor(total / 1440);
  const minuteOfDay = Math.floor(total % 1440);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const date = new Date(CITY_EPOCH.getTime() + day * 86400000);
  return {
    day,
    hour,
    minute,
    weekday: WEEKDAYS[day % 7],
    dateLabel: `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`,
    timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    dayOfMonth: date.getDate(),
    monthName: MONTHS[date.getMonth()],
    year: date.getFullYear(),
    fractionOfDay: minuteOfDay / 1440,
  };
}

export function settlementTier(population: number): { key: string; label: string; next: number } {
  const tiers: [number, string][] = [
    [0, 'Hamlet'],
    [600, 'Village'],
    [2500, 'Town'],
    [8000, 'Small City'],
    [20000, 'City'],
    [45000, 'Large City'],
    [90000, 'Metropolis'],
    [180000, 'Mega City'],
  ];
  let label = tiers[0][1];
  let next = tiers[1][0];
  for (let i = 0; i < tiers.length; i++) {
    if (population >= tiers[i][0]) {
      label = tiers[i][1];
      next = tiers[i + 1]?.[0] ?? 0;
    }
  }
  return { key: label.toLowerCase().replace(/\s+/g, '_'), label, next };
}

export function monthLength(): number {
  return DAYS_PER_MONTH;
}
