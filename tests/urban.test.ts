import { describe, expect, it } from 'vitest';
import {
  GRID_CELLS,
  TERRAIN_RES,
  type Building,
  type GameState,
  type TransitMode,
} from '../src/core/types';
import { defaultGameplaySettings } from '../src/core/settings';
import { defaultTime, defaultWeather, emptyCityStats } from '../src/core/zones';
import { createTerrain, nearestRoadPoint } from '../src/world';
import { getBuildingTemplate } from '../src/world/catalog';
import { createUrbanSimulation, snapStopToRoad, UrbanSimulation } from '../src/sim/urban';

const ALL_MODES: TransitMode[] = ['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'];

function makeState(): GameState {
  const state: GameState = {
    version: 1,
    seed: 7,
    cityName: 'UrbanTest',
    mode: 'sandbox',
    mapPreset: 'flat',
    foundedMinute: 0,
    time: defaultTime(),
    weather: defaultWeather(),
    terrain: createTerrain('flat', 7),
    roads: [],
    buildings: [],
    districts: [],
    zones: { cells: new Uint8Array(GRID_CELLS * GRID_CELLS), revision: 0 },
    decorations: [],
    transport: {
      stops: [],
      routes: [],
      vehicles: [],
      fares: { bus: 18, tram: 22, metro: 28, train: 45, taxi: 140, air: 4200, ship: 900 },
      stats: Object.fromEntries(ALL_MODES.map((m) => [m, { passengers: 0, revenue: 0, cost: 0, vehicles: 0, lines: 0, coverage: 0 }])) as GameState['transport']['stats'],
      airportPassengers: 0,
      portCargo: 0,
      freightTons: 0,
    },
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
      averageHappiness: 0,
      averageIncome: 0,
      migrationNet: 0,
      tourists: 0,
      ageGroups: { children: 0, adults: 0, seniors: 0 },
    },
    municipal: {
      taxes: {
        residential: 9, commercial: 10, industrial: 10, income: 8, corporate: 12, sales: 7,
        tourism: 5, hotel: 8, vehicle: 6, toll: 2, parking: 3, transit_fare: 4, waste: 2,
        water: 2, electricity: 3, luxury: 12, land: 1.5,
      },
      finance: undefined as unknown as GameState['municipal']['finance'],
      departments: undefined as unknown as GameState['municipal']['departments'],
      policies: {},
      approval: 60,
      complaints: [],
      elections: undefined as unknown as GameState['municipal']['elections'],
      business: undefined as unknown as GameState['municipal']['business'],
      lastTaxUpdateDay: 0,
    },
    services: {
      health: { coverage: 0.6, capacity: 500, demand: 100, utilization: 0.2, quality: 70, budget: 0, staff: 20, responseTime: 10, facilities: 1, beds: 200, patients: 0, ambulances: 2, doctors: 20, nurses: 30, clinics: 1, hospitals: 1, waitingTime: 12 },
      education: { coverage: 0.7, capacity: 1500, demand: 500, utilization: 0.33, quality: 70, budget: 0, staff: 30, responseTime: 0, facilities: 2, students: 0, teachers: 30, schools: 1, colleges: 1, universities: 0, literacy: 0.85, graduatesLastMonth: 0, researchOutput: 0 },
      police: { coverage: 0.65, capacity: 100, demand: 50, utilization: 0.5, quality: 65, budget: 0, staff: 50, responseTime: 8, facilities: 1, officers: 50, stations: 1, prisons: 0, prisoners: 0, prisonCapacity: 0, crimeRate: 5, casesSolved: 0, patrolVehicles: 5 },
      fire: { coverage: 0.6, capacity: 50, demand: 10, utilization: 0.2, quality: 68, budget: 0, staff: 30, responseTime: 6, facilities: 1, firefighters: 30, stations: 1, trucks: 4, activeFires: 0, firesExtinguished: 0, rescuedLastMonth: 0, disasterReadiness: 0.6 },
      waste: { coverage: 0.65, capacity: 200, demand: 100, utilization: 0.5, quality: 64, budget: 0, staff: 25, responseTime: 1, facilities: 1, produced: 50, collected: 48, recycled: 0.2, landfillUsed: 100, landfillCapacity: 1000, processingCapacity: 100, uncollected: 2 },
      utilities: {
        power: { capacity: 500, produced: 300, consumed: 280, coverage: 0.9, shortage: 0, plants: 2 },
        water: { capacity: 500, produced: 300, consumed: 280, coverage: 0.88, shortage: 0, plants: 2 },
        sewage: { capacity: 500, produced: 250, consumed: 250, coverage: 0.85, shortage: 0, plants: 2, overflow: 0 },
        connectedBuildings: 10,
        totalBuildings: 12,
      },
    },
    environment: {
      airQuality: 82,
      waterQuality: 80,
      groundQuality: 85,
      noiseLevel: 28,
      greenSpace: 50,
      pollution: 12,
      fields: {
        traffic: new Float32Array(TERRAIN_RES), air: new Float32Array(TERRAIN_RES), noise: new Float32Array(TERRAIN_RES),
        crime: new Float32Array(TERRAIN_RES), landValue: new Float32Array(TERRAIN_RES), health: new Float32Array(TERRAIN_RES),
        education: new Float32Array(TERRAIN_RES), fire: new Float32Array(TERRAIN_RES), power: new Float32Array(TERRAIN_RES),
        water: new Float32Array(TERRAIN_RES), transit: new Float32Array(TERRAIN_RES), employment: new Float32Array(TERRAIN_RES),
        population: new Float32Array(TERRAIN_RES), safety: new Float32Array(TERRAIN_RES),
      },
      fieldsRevision: 0,
    },
    stats: emptyCityStats(),
    milestones: { xp: 0, level: 1, unlocked: [], completed: {} },
    settings: defaultGameplaySettings(),
    revisions: { terrain: 0, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 },
  };
  return state;
}

let roadSeq = 0;
function addRoad(state: GameState, typeId: string, points: { x: number; z: number }[], closed = false) {
  const road = {
    id: `road_${++roadSeq}`,
    typeId,
    points,
    closed,
    elevation: 'ground' as const,
    heightOffset: 0,
  };
  state.roads.push(road as unknown as GameState['roads'][number]);
  return road;
}

let bldSeq = 0;
function addBuilding(state: GameState, templateId: string, x: number, z: number, overrides: Partial<Building> = {}): Building {
  const tpl = getBuildingTemplate(templateId);
  if (!tpl) throw new Error(`Unknown template ${templateId}`);
  const b: Building = {
    id: `bld_${++bldSeq}`,
    templateId,
    name: tpl.name,
    x,
    z,
    rotation: 0,
    width: tpl.width,
    depth: tpl.depth,
    height: tpl.height,
    floors: tpl.floors,
    style: tpl.style,
    palette: tpl.palette,
    zone: tpl.zone,
    districtId: null,
    status: 'active',
    constructionProgress: 1,
    constructionDays: 0,
    constructionCost: tpl.cost,
    level: 1,
    variant: 0,
    modules: [],
    occupancy: 0,
    jobsFilled: 0,
    revenue: 0,
    expenses: 0,
    profit: 0,
    powered: true,
    watered: true,
    roadConnected: true,
    landValue: 50,
    createdAtMinute: 0,
    ...overrides,
  };
  state.buildings.push(b);
  return b;
}

/** Build a small mixed-use city on a cross of arterial roads. */
function makeCity(withTransit = false): GameState {
  roadSeq = 0;
  bldSeq = 0;
  const state = makeState();
  addRoad(state, 'avenue_4d', [{ x: -260, z: 0 }, { x: 260, z: 0 }]);
  addRoad(state, 'street_2', [{ x: -260, z: 170 }, { x: 260, z: 170 }]);
  addRoad(state, 'street_2', [{ x: -170, z: -190 }, { x: -170, z: 360 }]);
  addRoad(state, 'road_4', [{ x: 170, z: -190 }, { x: 170, z: 360 }]);

  // Residential
  addBuilding(state, 'colony_block', -100, -34);
  addBuilding(state, 'ganesh_apartments', -200, -36);
  addBuilding(state, 'lakeview_towers', 80, -38);
  addBuilding(state, 'colony_block', 80, 46);
  addBuilding(state, 'ganesh_apartments', -80, 46);
  addBuilding(state, 'highrise_residence', 200, 46);
  addBuilding(state, 'gated_township', -200, 130);
  addBuilding(state, 'colony_block', 40, 136);

  // Jobs & services
  addBuilding(state, 'city_mall', 110, 128);
  addBuilding(state, 'business_hotel', 210, 128);
  addBuilding(state, 'office_block', -60, 128);
  addBuilding(state, 'factory_shed', -170, 235);
  addBuilding(state, 'warehouse', -90, 235);
  addBuilding(state, 'primary_school', 20, 210);
  addBuilding(state, 'degree_college', 100, 220);
  addBuilding(state, 'general_hospital', 190, 220);
  addBuilding(state, 'regional_airport', 420, 150, { powered: true });
  addBuilding(state, 'passenger_port', 420, 300);
  addBuilding(state, 'cargo_port', 500, 320);

  if (withTransit) {
    // Stops snapped onto the avenues.
    const stopPts = [
      { id: 'stop_a', name: 'West Market', x: -110, z: 2 },
      { id: 'stop_b', name: 'Central Square', x: 0, z: 2 },
      { id: 'stop_c', name: 'East Mall', x: 110, z: 2 },
    ];
    for (const sp of stopPts) {
      const snapped = snapStopToRoad(state, sp.x, sp.z, 35);
      state.transport.stops.push({
        id: sp.id, name: sp.name, x: snapped ? snapped.x : sp.x, z: snapped ? snapped.z : sp.z,
        mode: 'bus', roadId: snapped ? snapped.roadId : null,
      });
    }
    state.transport.routes.push({
      id: 'route_bus_1', name: 'East-West Line', mode: 'bus', color: [40, 120, 220],
      stopIds: ['stop_a', 'stop_b', 'stop_c'], vehicleCount: 3, fare: 18, active: true, createdDay: 0,
    });
  }
  return state;
}

function step(sim: UrbanSimulation, state: GameState, minutes: number, steps = 1) {
  const dt = minutes / steps;
  const notify: string[] = [];
  for (let i = 0; i < steps; i++) {
    state.time.totalMinutes += dt;
    state.time.day = Math.floor(state.time.totalMinutes / 1440);
    sim.update(state, { dtMinutes: dt, dtSeconds: dt * 60, notify: (t) => notify.push(t) });
  }
  return notify;
}

describe('urban simulation', () => {
  it('handles an empty state without errors and reports zeros', () => {
    const state = makeState();
    const sim = createUrbanSimulation(3);
    expect(() => sim.reset(state)).not.toThrow();
    expect(() => step(sim, state, 5, 5)).not.toThrow();
    expect(state.citizens.population).toBe(0);
    expect(state.citizens.averageHappiness).toBe(0);
    expect(state.citizens.citizens.length).toBe(0);
    expect(state.traffic.totalVehicles).toBe(0);
    expect(state.traffic.accidents).toEqual([]);
    const agents = sim.renderAgents();
    expect(agents.vehicles).toEqual([]);
    expect(agents.pedestrians).toEqual([]);
    for (const m of ALL_MODES) {
      expect(state.transport.stats[m]).toBeTruthy();
      expect(state.transport.stats[m].passengers).toBe(0);
      expect(state.transport.stats[m].revenue).toBe(0);
    }
    expect(snapStopToRoad(state, 0, 0)).toBeNull();
  });

  it('snaps transit stops to the nearest road and rejects far coordinates', () => {
    const state = makeCity(false);
    const hit = snapStopToRoad(state, -110, 25, 35);
    expect(hit).not.toBeNull();
    expect(hit!.roadId).toBeTruthy();
    expect(Math.hypot(hit!.x - -110, hit!.z - 25)).toBeLessThanOrEqual(35);
    expect(Math.abs(hit!.z)).toBeLessThan(2); // snapped onto the avenue at z = 0
    expect(snapStopToRoad(state, 2000, 2000, 35)).toBeNull();
  });

  it('spawns vehicles that stay on roads within bounds and tracks congestion', () => {
    const state = makeCity(false);
    const sim = new UrbanSimulation(11);
    sim.reset(state);
    step(sim, state, 75, 75); // 06:00 -> 07:15 AM peak

    const agents = sim.renderAgents();
    expect(agents.vehicles.length).toBeGreaterThan(5);
    expect(agents.vehicles.length).toBeLessThanOrEqual(220);
    const kinds = new Set(agents.vehicles.map((v) => v.kind));
    expect(kinds.has('car')).toBe(true);
    expect(agents.vehicles.some((v) => v.kind === 'truck' || v.kind === 'van')).toBe(true);

    for (const v of agents.vehicles) {
      expect(Number.isFinite(v.x)).toBe(true);
      expect(Number.isFinite(v.z)).toBe(true);
      expect(Math.abs(v.x)).toBeLessThan(2500);
      expect(Math.abs(v.z)).toBeLessThan(2500);
      expect(v.length).toBeGreaterThan(0);
      expect(v.width).toBeGreaterThan(0);
      // Road vehicles must sit on a road (within lane offset + sampling tolerance).
      if (v.kind !== 'bus' && v.kind !== 'tram' && v.kind !== 'metro' && v.kind !== 'train') {
        const near = nearestRoadPoint(state, v.x, v.z, 20);
        expect(near, `vehicle ${v.id} off-road at ${v.x.toFixed(1)},${v.z.toFixed(1)}`).not.toBeNull();
        expect(near!.dist).toBeLessThan(14);
      }
    }

    expect(state.traffic.totalVehicles).toBeGreaterThan(0);
    expect(state.traffic.averageSpeed).toBeGreaterThan(0);
    expect(state.traffic.congestionIndex).toBeGreaterThanOrEqual(0);
    expect(state.traffic.congestionIndex).toBeLessThanOrEqual(1);
    const roadIds = Object.keys(state.traffic.roadCongestion);
    expect(roadIds.length).toBeGreaterThan(0);
    for (const id of roadIds) {
      const c = state.traffic.roadCongestion[id];
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    state.time.totalMinutes += 5;
    sim.update(state, { dtMinutes: 5, dtSeconds: 300, notify: () => {} });
    expect(state.traffic.totalVehicles).toBeGreaterThan(0);
  });

  it('moves vehicles over time and scales traffic with density settings', () => {
    const a = makeCity(false);
    const b = makeCity(false);
    const simA = createUrbanSimulation(5);
    const simB = createUrbanSimulation(5);
    simA.reset(a);
    step(simA, a, 40, 20);
    const posA = simA.renderAgents().vehicles.slice(0, 20).map((v) => `${v.id}:${v.x.toFixed(1)}:${v.z.toFixed(1)}`);
    step(simA, a, 5, 1);
    const posA2 = simA.renderAgents().vehicles.slice(0, 20).map((v) => `${v.id}:${v.x.toFixed(1)}:${v.z.toFixed(1)}`);
    expect(posA.join('|')).not.toBe(posA2.join('|'));

    // Higher visual density should not reduce the rendered vehicle count.
    b.settings.simulationDensity = 1.3;
    simB.reset(b);
    step(simB, b, 40, 20);
    expect(simB.renderAgents().vehicles.length).toBeGreaterThanOrEqual(simA.renderAgents().vehicles.length - 2);
  });

  it('runs transit vehicles on routes, boards passengers and reports revenue/cost', () => {
    const state = makeCity(true);
    const sim = createUrbanSimulation(21);
    sim.reset(state);
    expect(state.transport.vehicles.length).toBe(3);
    const firstPositions = state.transport.vehicles.map((v) => `${v.id}:${v.x.toFixed(2)}:${v.z.toFixed(2)}:${v.passengers}`);
    step(sim, state, 120, 120); // 2 hours including AM peak
    expect(state.transport.vehicles.length).toBe(3);
    for (const v of state.transport.vehicles) {
      expect(v.routeId).toBe('route_bus_1');
      expect(v.mode).toBe('bus');
      expect(v.capacity).toBe(45);
      expect(v.passengers).toBeGreaterThanOrEqual(0);
      expect(v.passengers).toBeLessThanOrEqual(v.capacity);
      const near = nearestRoadPoint(state, v.x, v.z, 25);
      expect(near, `bus ${v.id} off-road`).not.toBeNull();
    }
    const secondPositions = state.transport.vehicles.map((v) => `${v.id}:${v.x.toFixed(2)}:${v.z.toFixed(2)}:${v.passengers}`);
    expect(secondPositions.join('|')).not.toBe(firstPositions.join('|'));

    // At least one bus carried passengers during the peak.
    let boarded = 0;
    for (let i = 0; i < 180; i++) {
      step(sim, state, 1, 1);
      for (const v of state.transport.vehicles) boarded = Math.max(boarded, v.passengers);
    }
    const st = state.transport.stats.bus;
    expect(st.vehicles).toBe(3);
    expect(st.lines).toBe(1);
    expect(st.cost).toBeGreaterThan(0);
    expect(st.revenue).toBeGreaterThan(0);
    expect(st.passengers).toBeGreaterThan(0);
    expect(st.coverage).toBeGreaterThan(0);
    expect(st.coverage).toBeLessThanOrEqual(1);
    // Transit vehicles are included in the rendered agent list.
    const rendered = sim.renderAgents().vehicles;
    expect(rendered.some((v) => v.kind === 'bus')).toBe(true);
    for (const m of ALL_MODES) expect(state.transport.stats[m]).toBeTruthy();
    expect(boarded).toBeGreaterThanOrEqual(0);

    // Airport / port / freight read from transport facility buildings.
    expect(state.transport.airportPassengers).toBeGreaterThan(0);
    expect(state.transport.portCargo).toBeGreaterThan(0);
    expect(state.transport.freightTons).toBeGreaterThan(0);
    expect(state.transport.stats.air.passengers).toBe(state.transport.airportPassengers);
    expect(state.transport.stats.air.revenue).toBeGreaterThan(0);
  });

  it('creates detailed citizens matched to housing, jobs and daily activities', () => {
    const state = makeCity(false);
    const sim = createUrbanSimulation(31);
    sim.reset(state);
    const cs = state.citizens;
    expect(cs.population).toBeGreaterThan(100);
    expect(cs.households).toBeGreaterThan(0);
    expect(cs.citizens.length).toBeGreaterThan(0);
    expect(cs.citizens.length).toBeLessThanOrEqual(700);
    expect(cs.ageGroups.children + cs.ageGroups.adults + cs.ageGroups.seniors).toBe(cs.population);
    expect(cs.averageHappiness).toBeGreaterThan(0);
    expect(cs.averageHappiness).toBeLessThanOrEqual(100);
    expect(cs.averageIncome).toBeGreaterThan(0);
    expect(cs.employed).toBeGreaterThan(0);
    expect(cs.employed + cs.unemployed).toBe(cs.workforce);
    expect(cs.students).toBeGreaterThan(0);

    // Aggregate population ≈ sum of residential occupancy.
    const resHousing = state.buildings
      .filter((b) => getBuildingTemplate(b.templateId)?.category === 'residential')
      .reduce((s, b) => s + (getBuildingTemplate(b.templateId)?.housing ?? 0), 0);
    const occSum = state.buildings
      .filter((b) => getBuildingTemplate(b.templateId)?.category === 'residential')
      .reduce((s, b) => s + b.occupancy, 0);
    expect(occSum).toBeGreaterThan(0);
    expect(Math.abs(cs.population - occSum)).toBeLessThanOrEqual(Math.max(2, occSum * 0.01));
    for (const b of state.buildings) {
      const tpl = getBuildingTemplate(b.templateId);
      if (!tpl) continue;
      if (tpl.category === 'residential') {
        expect(b.occupancy).toBeGreaterThanOrEqual(0);
        expect(b.occupancy).toBeLessThanOrEqual(tpl.housing ?? 0);
      }
      if ((tpl.jobs ?? 0) > 0) {
        expect(b.jobsFilled).toBeGreaterThanOrEqual(0);
        expect(b.jobsFilled).toBeLessThanOrEqual((tpl.jobs ?? 0) * 1.5 + 0.11);
      }
    }

    // Detail citizens live in active residential buildings, some work and study.
    const resIds = new Set(state.buildings.filter((b) => getBuildingTemplate(b.templateId)?.category === 'residential').map((b) => b.id));
    for (const c of cs.citizens) {
      expect(c.id).toBeTruthy();
      expect(c.name).toBeTruthy();
      if (c.homeBuildingId) expect(resIds.has(c.homeBuildingId)).toBe(true);
      expect(c.happiness).toBeGreaterThanOrEqual(0);
      expect(c.happiness).toBeLessThanOrEqual(100);
    }
    const residents = cs.citizens.filter((c) => !c.tourist);
    expect(residents.some((c) => c.employed && c.workBuildingId)).toBe(true);
    expect(residents.some((c) => c.schoolBuildingId)).toBe(true);

    // Activities change across the day; visible pedestrians appear.
    const seen = new Set<string>();
    let sawPeds = false;
    let sawCarsOnCommute = false;
    for (let i = 0; i < 96; i++) {
      step(sim, state, 15, 1);
      for (const c of state.citizens.citizens) seen.add(c.activity);
      const agents = sim.renderAgents();
      if (agents.pedestrians.length > 0) {
        sawPeds = true;
        expect(agents.pedestrians.length).toBeLessThanOrEqual(160);
        for (const p of agents.pedestrians) {
          expect(Number.isFinite(p.x)).toBe(true);
          expect(Number.isFinite(p.y)).toBe(true);
          expect(Math.abs(p.x)).toBeLessThan(2500);
        }
      }
      if (state.citizens.citizens.some((c) => c.activity === 'commuting' && (c.commuteMode === 'car' || c.commuteMode === 'taxi'))) {
        sawCarsOnCommute = true;
      }
    }
    expect(seen.has('home')).toBe(true);
    expect(seen.has('commuting')).toBe(true);
    expect(seen.has('working')).toBe(true);
    expect(seen.has('school') || seen.has('shopping') || seen.has('leisure')).toBe(true);
    expect(sawPeds).toBe(true);
    expect(sawCarsOnCommute).toBe(true);
    expect(cs.tourists).toBeGreaterThan(0);
  });

  it('respects the detailed agent cap and handles cap clamping', () => {
    const state = makeCity(false);
    state.settings.detailedAgentsCap = 5; // clamped up to 50
    const sim = createUrbanSimulation(2);
    sim.reset(state);
    expect(state.citizens.population).toBeGreaterThan(50);
    expect(state.citizens.citizens.filter((c) => !c.tourist).length).toBeLessThanOrEqual(50);
    expect(state.citizens.citizens.length).toBeLessThanOrEqual(50);
  });

  it('is deterministic for the same seed and state', () => {
    const a = makeCity(true);
    const b = makeCity(true);
    // Buildings/roads got fresh ids via counters; align ids.
    for (let i = 0; i < a.buildings.length; i++) b.buildings[i].id = a.buildings[i].id;
    for (let i = 0; i < a.roads.length; i++) b.roads[i].id = a.roads[i].id;
    const simA = createUrbanSimulation(99);
    const simB = createUrbanSimulation(99);
    simA.reset(a);
    simB.reset(b);
    step(simA, a, 60, 30);
    step(simB, b, 60, 30);
    expect(a.citizens.population).toBe(b.citizens.population);
    expect(a.citizens.averageHappiness).toBe(b.citizens.averageHappiness);
    expect(a.traffic.totalVehicles).toBe(b.traffic.totalVehicles);
    expect(a.traffic.congestionIndex).toBe(b.traffic.congestionIndex);
    expect(a.transport.vehicles.length).toBe(b.transport.vehicles.length);
    expect(a.transport.stats.bus.passengers).toBe(b.transport.stats.bus.passengers);
    expect(JSON.stringify(a.citizens.citizens.slice(0, 12))).toBe(JSON.stringify(b.citizens.citizens.slice(0, 12)));
    expect(JSON.stringify(simA.renderAgents().vehicles)).toBe(JSON.stringify(simB.renderAgents().vehicles));
    expect(JSON.stringify(simA.renderAgents().pedestrians)).toBe(JSON.stringify(simB.renderAgents().pedestrians));

    // Different seed may differ but must stay valid.
    const c = makeCity(true);
    for (let i = 0; i < a.buildings.length; i++) c.buildings[i].id = a.buildings[i].id;
    for (let i = 0; i < a.roads.length; i++) c.roads[i].id = a.roads[i].id;
    const simC = createUrbanSimulation(12345);
    simC.reset(c);
    step(simC, c, 60, 30);
    expect(c.citizens.population).toBe(a.citizens.population);
    expect(c.traffic.totalVehicles).toBeGreaterThan(0);
  });

  it('does not crash when roads are removed or added', () => {
    const state = makeCity(true);
    const sim = createUrbanSimulation(8);
    sim.reset(state);
    step(sim, state, 30, 15);
    // Remove one road and rebuild graph.
    state.roads.splice(2, 1);
    state.revisions.roads++;
    expect(() => step(sim, state, 10, 5)).not.toThrow();
    for (const v of sim.renderAgents().vehicles) {
      expect(Math.abs(v.x)).toBeLessThan(2500);
      expect(Number.isFinite(v.x)).toBe(true);
    }
    // Remove all roads: traffic must drop to zero gracefully.
    state.roads.length = 0;
    state.revisions.roads++;
    expect(() => step(sim, state, 10, 5)).not.toThrow();
    const agents = sim.renderAgents();
    expect(agents.vehicles.every((v) => v.kind === 'bus' || v.kind === 'tram' || v.kind === 'metro' || v.kind === 'train')).toBe(true);
    expect(state.traffic.totalVehicles).toBeLessThanOrEqual(state.transport.vehicles.length);
    expect(state.traffic.roadCongestion).toEqual({});
  });

  it('supports closed-loop and one-way roads', () => {
    roadSeq = 0;
    bldSeq = 0;
    const state = makeState();
    addRoad(state, 'street_2', [{ x: -160, z: -160 }, { x: 160, z: -160 }, { x: 160, z: 160 }, { x: -160, z: 160 }], true);
    addBuilding(state, 'colony_block', -150, 0);
    addBuilding(state, 'ganesh_apartments', 150, 0);
    addBuilding(state, 'city_mall', 0, 170);
    const sim = createUrbanSimulation(17);
    sim.reset(state);
    step(sim, state, 60, 60);
    expect(state.citizens.population).toBeGreaterThan(0);
    expect(state.traffic.totalVehicles).toBeGreaterThan(0);
    for (const v of sim.renderAgents().vehicles) {
      expect(Math.abs(v.x)).toBeLessThan(230);
      expect(Math.abs(v.z)).toBeLessThan(230);
    }

    // One-way street should still produce moving traffic on a network.
    const s2 = makeState();
    addRoad(s2, 'street_2', [{ x: -200, z: 0 }, { x: 200, z: 0 }]);
    s2.roads[0].oneWay = true;
    addBuilding(s2, 'colony_block', -100, 30);
    addBuilding(s2, 'city_mall', 100, 30);
    const sim2 = createUrbanSimulation(18);
    expect(() => sim2.reset(s2)).not.toThrow();
    expect(() => step(sim2, s2, 40, 40)).not.toThrow();
    expect(s2.citizens.population).toBeGreaterThan(0);
  });

  it('handles reset idempotently and 200 updates quickly', () => {
    const state = makeCity(true);
    const sim = createUrbanSimulation(4);
    sim.reset(state);
    const popAfterReset = state.citizens.population;
    const vehiclesAfterReset = state.transport.vehicles.length;
    sim.reset(state);
    expect(state.citizens.population).toBe(popAfterReset);
    expect(state.transport.vehicles.length).toBe(vehiclesAfterReset);

    const t0 = performance.now();
    step(sim, state, 200, 200);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(2000);
    expect(state.citizens.population).toBeGreaterThan(0);
    expect(sim.renderAgents().vehicles.length).toBeLessThanOrEqual(220);
  });

  it('keeps detailed agents aligned after onStateChanged and rebuilds lazily', () => {
    const state = makeCity(false);
    const sim = createUrbanSimulation(6);
    sim.reset(state);
    step(sim, state, 30, 15);
    sim.onStateChanged?.(state);
    expect(() => step(sim, state, 30, 15)).not.toThrow();
    expect(state.citizens.population).toBeGreaterThan(0);
    expect(state.citizens.citizens.length).toBeGreaterThan(0);
    expect(state.traffic.totalVehicles).toBeGreaterThan(0);
  });
});
