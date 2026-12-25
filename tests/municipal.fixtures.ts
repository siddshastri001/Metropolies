/** Shared lightweight fixtures for municipal tests (not a test file). */
import type { BridgeSpec, SkyscraperMetrics, TunnelSpec } from '../src/core/infra';
import type { Building, GameState, Road, TransitMode } from '../src/core/types';
import { defaultGameplaySettings } from '../src/core/settings';
import { defaultWeather, emptyCityStats } from '../src/core/zones';
import { findZoneTemplate, getBuildingTemplate } from '../src/world/catalog';
import { MunicipalSimulation, createEnvironmentState, createMunicipalState, createServiceState } from '../src/sim/municipal';
import { defaultSkyscraperSpec } from '../src/world/skyscrapers';

let idCounter = 0;

export function makeState(mode: GameState['mode'] = 'career'): GameState {
  const z = { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 };
  return {
    version: 1, seed: 7, cityName: 'Testville', mode, mapPreset: 'flat', foundedMinute: 0,
    time: { totalMinutes: 6 * 60, speed: 1, paused: false, day: 0 },
    weather: defaultWeather(),
    terrain: { heights: new Float32Array(257 * 257).fill(10), materials: new Uint8Array(257 * 257), waterLevel: 2, revision: 0 },
    roads: [], buildings: [], districts: [], zones: { cells: new Uint8Array(500 * 500), revision: 0 }, decorations: [],
    transport: {
      stops: [], routes: [], vehicles: [], fares: { bus: 1, tram: 1, metro: 1, train: 1, taxi: 1, air: 1, ship: 1 },
      stats: Object.fromEntries((['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'] as TransitMode[]).map((m) => [m, { ...z }])) as GameState['transport']['stats'],
      airportPassengers: 0, portCargo: 0, freightTons: 0,
    },
    traffic: { totalVehicles: 0, averageSpeed: 0, congestionIndex: 0, roadCongestion: {}, accidents: [] },
    citizens: { citizens: [], nextId: 1, population: 0, households: 0, workforce: 0, employed: 0, unemployed: 0, students: 0, averageHappiness: 0, averageIncome: 0, migrationNet: 0, tourists: 0, ageGroups: { children: 0, adults: 0, seniors: 0 } },
    municipal: createMunicipalState(), services: createServiceState(), environment: createEnvironmentState(), stats: emptyCityStats(),
    milestones: { xp: 0, level: 1, unlocked: [], completed: {}, scenario: null }, settings: defaultGameplaySettings(),
    revisions: { terrain: 0, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 },
  };
}

export function bld(templateId: string, x: number, z: number, over: Partial<Building> = {}): Building {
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

export const zoneId = (zone: Parameters<typeof findZoneTemplate>[0]): string => {
  const t = findZoneTemplate(zone, 0);
  if (!t) throw new Error(`no template for ${zone}`);
  return t.id;
};

export function advance(sim: MunicipalSimulation, state: GameState, minutes: number, step = 60, notify: (t: string, k?: string) => void = () => undefined): void {
  let t = 0;
  while (t < minutes) {
    const dt = Math.min(step, minutes - t);
    state.time.totalMinutes += dt;
    state.time.day = Math.floor(state.time.totalMinutes / 1440);
    sim.update(state, { dtMinutes: dt, dtSeconds: dt * 60, notify: notify as never });
    t += dt;
  }
}

export function newSim(state: GameState, seed = 3): MunicipalSimulation {
  const sim = new MunicipalSimulation(seed);
  sim.reset(state);
  return sim;
}

export function hasNaN(v: unknown, path = ''): string | null {
  if (typeof v === 'number') return Number.isNaN(v) ? path : null;
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v)) return null;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const r = hasNaN(x, `${path}.${k}`);
    if (r) return r;
  }
  return null;
}

/** Small functioning grid: coal plant, water, sewage, fire station and homes/shops. */
export function utilitiesAndServices(state: GameState, cx = 0, cz = 0): void {
  state.buildings.push(
    bld('coal_plant', cx + 700, cz + 500), bld('water_treatment', cx + 650, cz + 450), bld('sewage_plant', cx + 600, cz + 520),
    bld('fire_station', cx + 60, cz - 70), bld('police_station', cx + 30, cz - 60), bld('general_hospital', cx, cz), bld('landfill', cx + 600, cz + 400),
  );
}

export function smallTown(mode: GameState['mode'] = 'career'): GameState {
  const s = makeState(mode);
  const homes = [zoneId('res_low'), zoneId('res_medium'), zoneId('res_high')];
  for (let i = 0; i < 8; i++) s.buildings.push(bld(homes[i % 3], -200 + (i % 4) * 90, -100 + Math.floor(i / 4) * 90));
  for (let i = 0; i < 4; i++) s.buildings.push(bld(zoneId('com_small'), -150 + i * 80, 150));
  s.buildings.push(bld(zoneId('ind_general'), 400, 200));
  utilitiesAndServices(s);
  s.roads.push({ id: 'main', typeId: 'road_4', points: [{ x: -300, z: 0 }, { x: 300, z: 0 }], elevation: 'ground', heightOffset: 0 });
  return s;
}

export function bridgeSpec(over: Partial<BridgeSpec> = {}): BridgeSpec {
  return {
    kind: 'bridge', type: 'beam', deckCount: 1, deckSpacing: 6, pierSpacing: 40, pierWidth: 3, pierDepth: 3, towerHeight: 0, material: 'concrete',
    railing: 'steel', barriers: true, lights: true, sidewalks: true, bikeLanes: false, tracks: 0, clearance: 8, decorations: [], ...over,
  };
}

export function tunnelSpec(over: Partial<TunnelSpec> = {}): TunnelSpec {
  return {
    kind: 'tunnel', type: 'road', level: 1, depth: 10, width: 11, height: 5.5, lanes: 2, tracks: 0, ventilation: 'jet_fans', lighting: 'led',
    drainage: true, emergencyExitSpacing: 250, safetyEquipment: true, wallMaterial: 'concrete', floorMaterial: 'asphalt', portalStyle: 'plain', ...over,
  };
}

export function structureRoad(id: string, over: Partial<Road> = {}): Road {
  return {
    id, typeId: 'street_2', points: [{ x: -600, z: -600 }, { x: -200, z: -600 }], elevation: 'bridge', heightOffset: 9,
    structure: bridgeSpec(), builtAtDay: 0, name: `Structure ${id}`, ...over,
  };
}

export function towerBuilding(x: number, z: number, over: Partial<Building> = {}, metrics: Partial<SkyscraperMetrics> = {}, specOver: Partial<ReturnType<typeof defaultSkyscraperSpec>> = {}): Building {
  const spec = { ...defaultSkyscraperSpec('corporate_office', 'contemporary'), floors: 40, elevators: 0, stairs: 3, ...specOver };
  const m: SkyscraperMetrics = {
    height: 150, grossArea: 60000, housing: 0, jobs: 1500, hotelRooms: 0, retailJobs: 100, elevatorsNeeded: 8, elevatorCapacityPerHour: 2000, stairsNeeded: 3,
    powerMW: 4, waterM3PerDay: 600, sewageM3PerDay: 500, parkingSpaces: 200, parkingDemand: 180, cost: 400, upkeepPerMonth: 1.2,
    requires: { roadLanes: 4, powerMW: 4, fireStationWithinM: 1500, minPopulation: 0, demand: 0 }, ...metrics,
  };
  return {
    id: `sky${++idCounter}`, templateId: 'sky:corporate_office', name: 'Test Tower', x, z, rotation: 0, width: 40, depth: 40, height: 150, floors: 40,
    style: 'contemporary', palette: ['#aaa', '#bbb', '#ccc'], districtId: null, status: 'active', constructionProgress: 1, constructionDays: 1,
    constructionCost: 400, level: 1, variant: 0, modules: [], occupancy: 0, jobsFilled: 0, revenue: 0, expenses: 0, profit: 0, powered: false,
    watered: false, roadConnected: true, landValue: 60, createdAtMinute: 0, skyscraper: spec, skyMetrics: m, ...over,
  };
}
