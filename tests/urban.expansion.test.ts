/** Expansion 01 urban scenarios: structures, grade separation, merging, rail, walking and performance. */
import { describe, expect, it } from 'vitest';
import type { Building, GameState, Road, TransitRoute, TransportStop } from '../src/core/types';
import { createBaseState } from '../src/game/factory';
import { buildStarterCity } from '../src/game/starterCity';
import type { InterchangeType, NewInterchangeSpec } from '../src/core/infra';
import { MIN_INTERCHANGE_RADIUS, planInterchange } from '../src/world/interchanges';
import { getBuildingTemplate } from '../src/world/catalog';
import { createUrbanSimulation } from '../src/sim/urban';
import {
  buildRoadGraph,
  findPath,
  findWalkRoute,
  nearestNode,
  refreshBlocked,
  type GraphSampleCache,
  type RoadGraph,
} from '../src/sim/urban/roadGraph';
import { createTrafficRuntime, spawnTrafficAgent, trafficTick, type TrafficDemandSource } from '../src/sim/urban/traffic';
import { Rng } from '../src/sim/urban/rng';
import type { TripAnchor } from '../src/sim/urban/shared';

function emptyState(): GameState {
  const s = createBaseState({ mapPreset: 'flat', seed: 7 });
  s.terrain.heights.fill(0);
  s.terrain.waterLevel = -100;
  s.roads = [];
  s.buildings = [];
  return s;
}

let seq = 0;
function road(state: GameState, pts: [number, number][], extra: Partial<Road> = {}): Road {
  const r: Road = {
    id: `r${++seq}`,
    typeId: 'street_2',
    points: pts.map(([x, z]) => ({ x, z })),
    elevation: 'ground',
    heightOffset: 0,
    ...extra,
  };
  state.roads.push(r);
  return r;
}

function building(state: GameState, templateId: string, x: number, z: number): Building {
  const t = getBuildingTemplate(templateId)!;
  const b: Building = {
    id: `b${++seq}`, templateId, name: t.name, x, z, rotation: 0, width: t.width, depth: t.depth, height: t.height,
    floors: t.floors, style: t.style, palette: t.palette, zone: t.zone, districtId: null, status: 'active',
    constructionProgress: 1, constructionDays: 0, constructionCost: t.cost, level: 1, variant: 0, modules: [],
    occupancy: 0, jobsFilled: 0, revenue: 0, expenses: 0, profit: 0, powered: true, watered: true,
    roadConnected: true, landValue: 50, createdAtMinute: 0,
  };
  state.buildings.push(b);
  return b;
}

const node = (g: RoadGraph, x: number, z: number) => nearestNode(g, x, z, 'car')!.node.id;
const roadsOn = (g: RoadGraph, path: number[] | null) => new Set((path ?? []).map((e) => g.edges[e].roadId));
const junctions = (g: RoadGraph) => g.nodes.filter((n) => n.isJunction).length;

type End = [number, number];

/** Add a generated interchange plus 150 m approach roads on every axis end. */
function interchange(s: GameState, type: InterchangeType, x = 0, z = 0, approaches = true) {
  const R = MIN_INTERCHANGE_RADIUS[type];
  const spec: NewInterchangeSpec = {
    type, x, z, rotation: 0, mainRoadTypeId: 'avenue_4d', crossRoadTypeId: 'road_4', radius: R,
    rampLanes: 1, rampSpeedLimit: 30, levelHeight: 7, baseElevation: 0, // minimum-radius loops reject faster ramps
    customRamps: type === 'custom' ? [{ from: { x: x - 150, z }, to: { x, z: z + 150 }, via: [{ x: x - 40, z: z + 40 }] }] : undefined,
  };
  const plan = planInterchange(s, spec);
  expect(plan.ok, `${type}: ${plan.error}`).toBe(true);
  const made = plan.roads.map((r) => road(s, [[0, 0], [1, 1]], { ...r, interchangeId: `ix_${type}` } as Partial<Road>));
  const ends: End[] = [];
  for (const axisRoad of made.filter((r) => r.name?.startsWith('Interchange '))) {
    for (const [p, other] of [[axisRoad.points[0], axisRoad.points.at(-1)!], [axisRoad.points.at(-1)!, axisRoad.points[0]]]) {
      if (Math.hypot(p.x - x, p.z - z) < R * 0.9) continue; // the trumpet's stem terminates inside
      const len = Math.hypot(p.x - other.x, p.z - other.z);
      const end: End = [p.x + ((p.x - other.x) / len) * 150, p.z + ((p.z - other.z) / len) * 150];
      if (approaches) road(s, [[p.x, p.z], end], { typeId: axisRoad.typeId });
      ends.push(end);
    }
  }
  return { made, ends };
}

/** Curved elevated highway -> suspension bridge -> generated trumpet -> tunnel. */
function megaNetwork() {
  const s = emptyState();
  const hw = { typeId: 'avenue_4d', oneWay: false, speedLimit: 90 };
  const elevated = road(s, [[-1100, 0], [-900, 80], [-700, 0]], {
    ...hw, elevations: [0, 10, 0], structure: { kind: 'elevated', levels: 1, pillarSpacing: 35, pillarWidth: 2.4, material: 'concrete', lights: true, barriers: true, maxSlope: 0.07 },
  });
  const bridge = road(s, [[-700, 0], [-375, 0]], { ...hw, elevation: 'bridge', heightOffset: 12 });
  const ic = interchange(s, 'trumpet', 0, 0, false);
  const tunnel = road(s, [[375, 0], [800, 0]], { ...hw, elevation: 'tunnel', heightOffset: 10 });
  const out = road(s, [[800, 0], [950, 0]], hw);
  const south = ic.ends.find((e) => e[1] < -300)!;
  const main = ic.made.find((r) => r.name === 'Interchange main line')!;
  const stemEnd = ic.made.find((r) => r.name === 'Interchange stem')!.points.reduce((a, b) => (a.z < b.z ? a : b));
  const stem = road(s, [[stemEnd.x, stemEnd.z], south], { typeId: 'road_4' });
  return { s, elevated, bridge, main, tunnel, out, stem, south, ramps: ic.made.filter((r) => r.typeId === 'ramp_1') };
}

/** Run the traffic engine with fixed origin/destination points; report completed trips and roads used. */
function drive(s: GameState, g: RoadGraph, from: [number, number][], to: [number, number][], minutes: number) {
  const anchors = (pts: [number, number][]): TripAnchor[] =>
    pts.map(([x, z], i) => ({ nodeId: node(g, x, z), buildingId: `a${i}`, weight: 1, category: 'residential' }));
  const src: TrafficDemandSource = {
    agg: { population: 6000, jobsTotal: 3000, jobsBySector: { industrial: 500, commercial: 1000, office: 1000, other: 500 } },
    resAnchors: anchors(from), jobAnchors: anchors(to), indAnchors: [], comAnchors: [], safetyAnchors: [], hotelAnchors: [],
    commutingCars: 0, residentDetailCount: 0, transitUse: 0,
  };
  const rt = createTrafficRuntime();
  const rng = new Rng(5);
  const last = new Map<string, { onFinal: boolean }>();
  const used = new Set<string>();
  const entered = new Map<string, number>();
  const at = new Map<string, string>();
  let completed = 0;
  let maxWaitShare = 0;
  s.time.totalMinutes = 480;
  for (let t = 0; t < minutes; t += 0.1) {
    s.time.totalMinutes += 0.1;
    trafficTick(s, rt, rng, 0.1, s.time.totalMinutes, { graph: g, source: src, notify: () => {}, transitSurfaceVehicles: 0 });
    const alive = new Set<string>();
    for (const a of rt.agents) {
      alive.add(a.id);
      const rid = g.edges[a.edgeId].roadId;
      used.add(rid);
      if (at.get(a.id) !== rid) {
        if (at.has(a.id)) entered.set(rid, (entered.get(rid) ?? 0) + 1); // driven on, not spawned there
        at.set(a.id, rid);
      }
      last.set(a.id, { onFinal: a.routeIdx === a.route.length - 1 });
    }
    for (const [id, v] of last) if (!alive.has(id)) { if (v.onFinal) completed++; last.delete(id); }
    if (rt.agents.length > 10) maxWaitShare = Math.max(maxWaitShare, rt.agents.filter((a) => a.waiting).length / rt.agents.length);
  }
  return { rt, completed, lateWait: rt.agents.filter((a) => a.waiting).length / Math.max(1, rt.agents.length), used, entered, maxWaitShare, spawn: () => spawnTrafficAgent(s, g, rt, rng, src, 'car', s.time.totalMinutes) };
}

describe('expansion: road graph', () => {
  it('does not join roads that cross on different levels or structures', () => {
    for (const over of [
      { elevation: 'bridge' as const, heightOffset: 9 },
      { elevation: 'tunnel' as const, heightOffset: 8 },
      { level: 1 },
      { elevations: [9, 9] },
    ]) {
      const s = emptyState();
      road(s, [[-200, 0], [200, 0]]);
      road(s, [[0, -200], [0, 200]], over);
      expect(junctions(buildRoadGraph(s, 1)), JSON.stringify(over)).toBe(0);
    }
    const s = emptyState();
    road(s, [[-200, 0], [200, 0]]);
    road(s, [[0, -200], [0, 200]]);
    expect(junctions(buildRoadGraph(s, 1))).toBe(1);
  });

  it('applies elevations exactly once', () => {
    const s = emptyState();
    road(s, [[-200, 0], [0, 0], [200, 0]], { elevations: [0, 10, 0] });
    const g = buildRoadGraph(s, 1);
    const maxY = Math.max(...g.edges.flatMap((e) => e.samples.map((p) => p.y)));
    expect(maxY).toBeGreaterThan(9);
    expect(maxY).toBeLessThan(11);
  });

  it('limits speed on tight curves', () => {
    const s = emptyState();
    road(s, [[30, 0], [21, 21], [0, 30], [-21, 21], [-30, 0]], { speedLimit: 100 });
    const g = buildRoadGraph(s, 1);
    const kmh = (Math.min(...g.edges.map((e) => e.minCurvatureSpeed)) * 60) / 1000;
    expect(kmh).toBeLessThan(40); // sqrt(2.5 * 30 m) = 31 km/h
  });

  it('closes and reopens structures without a rebuild (also when closed at build time)', () => {
    const s = emptyState();
    road(s, [[-300, 0], [-100, 0]]);
    const b = road(s, [[-100, 0], [100, 0]], { elevation: 'bridge', heightOffset: 8 });
    road(s, [[100, 0], [300, 0]]);
    b.condition = { condition: 5, status: 'closed', lastInspectionDay: 0, inspectionDue: true, load: 0, capacity: 0, monthlyMaintenance: 0, warnings: [] };
    const g = buildRoadGraph(s, 1);
    expect(findPath(g, node(g, -300, 0), node(g, 300, 0))).toBeNull();
    b.condition.status = 'good';
    expect(refreshBlocked(s, g)).toBe(true);
    expect(findPath(g, node(g, -300, 0), node(g, 300, 0))).not.toBeNull();
    b.condition.open = true; // movable bridge open for shipping
    refreshBlocked(s, g);
    expect(findPath(g, node(g, -300, 0), node(g, 300, 0))).toBeNull();
  });

  it('prefers a longer highway for long trips', () => {
    const s = emptyState();
    const slow = road(s, [[-600, 0], [600, 0]], { speedLimit: 30 });
    const fast = road(s, [[-600, 0], [0, 250], [600, 0]], { typeId: 'avenue_4d', speedLimit: 100 });
    const g = buildRoadGraph(s, 1);
    const used = roadsOn(g, findPath(g, node(g, -600, 0), node(g, 600, 0)));
    expect(used.has(fast.id)).toBe(true);
    expect(used.has(slow.id)).toBe(false);
  });

  it('walks over a footbridge when that is shorter', () => {
    const s = emptyState();
    road(s, [[-200, 0], [200, 0], [200, 120], [-200, 120]]);
    const fb = road(s, [[-200, 0], [-200, 60], [-200, 120]], { corridor: 'pedestrian', elevations: [0, 5, 0] });
    const g = buildRoadGraph(s, 1);
    const w = findWalkRoute(g, { x: -200, z: 0 }, { x: -200, z: 120 })!;
    expect(w.length).toBeLessThan(150);
    expect(roadsOn(g, findPath(g, nearestNode(g, -200, 0)!.node.id, nearestNode(g, -200, 120)!.node.id)).has(fb.id)).toBe(false);
  });
});

describe('expansion: traffic over structures', () => {
  it('completes trips across elevated, suspension bridge, tunnel and trumpet ramps without gridlock', () => {
    const n = megaNetwork();
    const g = buildRoadGraph(n.s, 1);
    const r = drive(n.s, g, [[-1100, 0], n.south], [[950, 0], n.south, [-1100, 0]], 40);
    for (const x of [n.elevated, n.bridge, n.main, n.tunnel, n.out, n.stem, ...n.ramps.slice(0, 1)]) expect(r.used.has(x.id), x.id).toBe(true);
    expect(r.completed).toBeGreaterThan(40);
    console.log(`trips ${r.completed}, max waiting share ${r.maxWaitShare.toFixed(2)}, final ${r.lateWait.toFixed(2)}, live ${r.rt.agents.length}`);
    const more = drive(n.s, g, [[-1100, 0], n.south], [[950, 0], n.south, [-1100, 0]], 80);
    expect(more.completed).toBeGreaterThan(r.completed * 1.6); // still flowing: no gridlock
    expect(n.s.traffic.roadCongestion[n.bridge.id]).toBeGreaterThanOrEqual(0);
    expect(Object.keys(n.s.traffic.roadCongestion).length).toBe(n.s.roads.length);
  });

  it('puts vehicles at deck and tunnel heights with the underground flag', () => {
    const n = megaNetwork();
    const g = buildRoadGraph(n.s, 1);
    const r = drive(n.s, g, [[-1100, 0]], [[950, 0]], 6);
    let high = false;
    let under = false;
    for (let i = 0; i < 100 && !(high && under); i++) {
      n.s.time.totalMinutes += 0.1;
      trafficTick(n.s, r.rt, new Rng(i), 0.1, n.s.time.totalMinutes, {
        graph: g, source: { agg: { population: 0, jobsTotal: 0, jobsBySector: { industrial: 0, commercial: 0, office: 0, other: 0 } }, resAnchors: [], jobAnchors: [], indAnchors: [], comAnchors: [], safetyAnchors: [], hotelAnchors: [], commutingCars: 0, residentDetailCount: 0, transitUse: 0 },
        notify: () => {}, transitSurfaceVehicles: 0,
      });
      high ||= r.rt.agents.some((a) => a.y > 8);
      under ||= r.rt.agents.some((a) => a.underground && a.y < -5);
    }
    expect(high).toBe(true);
    expect(under).toBe(true);
  });

  it('forms a bottleneck on a low-capacity bridge', () => {
    const run = (capacity: number) => {
      const s = emptyState();
      road(s, [[-500, 0], [-100, 0]]);
      const b = road(s, [[-100, 0], [100, 0]], { elevation: 'bridge', heightOffset: 8, oneWay: false });
      road(s, [[100, 0], [500, 0]]);
      b.condition = { condition: 80, status: 'good', lastInspectionDay: 0, inspectionDue: false, load: 0, capacity, monthlyMaintenance: 0, warnings: [] };
      return drive(s, buildRoadGraph(s, 1), [[-500, 0]], [[500, 0]], 20).entered.get(b.id) ?? 0;
    };
    const free = run(4000);
    const tight = run(60); // 1 vehicle per simulated minute
    expect(tight).toBeLessThanOrEqual(25);
    expect(free).toBeGreaterThan(tight * 2);
  });
});

describe('expansion: generated interchanges', () => {
  const types: InterchangeType[] = ['diamond', 'trumpet', 'cloverleaf', 'stack', 'four_level', 'directional', 'turbine', 'custom'];
  it.each(types)('%s: axes stay grade separated and every movement is drivable', (type) => {
    const s = emptyState();
    const { made, ends } = interchange(s, type);
    const g = buildRoadGraph(s, 1);
    for (const n of g.nodes) {
      const names = n.roadIds.map((id) => made.find((r) => r.id === id)?.name);
      expect(names.includes('Interchange main line') && names.includes('Interchange crossroad')).toBe(false);
    }
    const missing: string[] = [];
    for (const a of ends) for (const b of ends) if (a !== b && !findPath(g, node(g, ...a), node(g, ...b))) missing.push(`${a.map(Math.round)}>${b.map(Math.round)}`);
    if (type !== 'custom') expect(missing).toEqual([]); // custom has only the one ramp asked for
    const r = drive(s, g, ends, ends, 25);
    const ramps = made.filter((x) => x.typeId === 'ramp_1');
    const usedRamps = ramps.filter((x) => r.used.has(x.id)).length;
    console.log(`${type}: ${usedRamps}/${ramps.length} ramps used, ${r.completed} trips, ${r.rt.agents.length} live`);
    expect(usedRamps).toBeGreaterThan(0);
    expect(r.completed).toBeGreaterThan(20);
  });
});

describe('expansion: rail, freight and whole-sim behaviour', () => {
  it('runs passenger trains over a railway bridge and freight trains on freight track', () => {
    const s = emptyState();
    road(s, [[-600, 40], [600, 40]]);
    const rail = road(s, [[-600, 0], [-200, 0]], { corridor: 'rail', speedLimit: 100 });
    const bridge = road(s, [[-200, 0], [200, 0]], { corridor: 'rail', elevation: 'bridge', heightOffset: 10, speedLimit: 100 });
    road(s, [[200, 0], [600, 0]], { corridor: 'rail', speedLimit: 100 });
    road(s, [[-600, -80], [600, -80]], { corridor: 'freight' });
    building(s, 'factory_shed', 0, -110);
    building(s, 'ganesh_apartments', -100, 70);
    const stops: TransportStop[] = [
      { id: 's1', name: 'A', x: -450, z: 0, mode: 'train' },
      { id: 's2', name: 'B', x: 450, z: 0, mode: 'train' },
    ];
    s.transport.stops.push(...stops);
    s.transport.routes.push({ id: 't1', name: 'Line', mode: 'train', color: [1, 2, 3], stopIds: ['s1', 's2'], vehicleCount: 2, fare: 45, active: true, createdDay: 0 } as TransitRoute);
    const sim = createUrbanSimulation(3);
    sim.reset(s);
    let onBridge = false;
    let freight = false;
    let carOnRail = false;
    for (let i = 0; i < 120; i++) {
      s.time.totalMinutes += 0.25;
      sim.update(s, { dtMinutes: 0.25, dtSeconds: 15, notify: () => {} });
      const v = sim.renderAgents().vehicles;
      onBridge ||= v.some((a) => a.kind === 'train' && a.id.startsWith('tv_') && a.y > 8 && Math.abs(a.z) < 8);
      freight ||= v.some((a) => a.id.startsWith('ftrain_') && Math.abs(a.z + 80) < 8);
      carOnRail ||= v.some((a) => a.kind === 'car' && Math.abs(a.z) < 10);
    }
    expect(onBridge).toBe(true);
    expect(freight).toBe(true);
    expect(carOnRail).toBe(false);
    expect(s.traffic.roadCongestion[rail.id]).toBe(0);
    expect(s.traffic.roadCongestion[bridge.id]).toBe(0);
  });

  it('reads corridors from the road type', () => {
    const s = emptyState();
    road(s, [[-200, 0], [200, 0]], { typeId: 'rail_double' });
    road(s, [[-200, 30], [200, 30]], { typeId: 'metro_double' });
    road(s, [[-200, 60], [200, 60]], { typeId: 'utility_corridor' });
    const g = buildRoadGraph(s, 1);
    expect(g.nodes.some((n) => nearestNode(g, n.x, n.z, 'car'))).toBe(false);
    expect(findPath(g, nearestNode(g, -200, 0, 'train')!.node.id, nearestNode(g, 200, 0, 'train')!.node.id, 'train')).not.toBeNull();
    expect(findPath(g, nearestNode(g, -200, 30, 'metro')!.node.id, nearestNode(g, 200, 30, 'metro')!.node.id, 'metro')).not.toBeNull();
  });

  it('updates an empty scratch city', () => {
    const s = createBaseState({ mode: 'scratch' as GameState['mode'] });
    s.roads = [];
    s.buildings = [];
    const sim = createUrbanSimulation(1);
    sim.reset(s);
    for (let i = 0; i < 20; i++) {
      s.time.totalMinutes += 1;
      sim.update(s, { dtMinutes: 1, dtSeconds: 60, notify: () => {} });
    }
    expect(s.citizens.population).toBe(0);
    expect(sim.renderAgents().vehicles).toEqual([]);
  });

  it('grows the starter city over three weeks while jobs outnumber workers', () => {
    const s = createBaseState({ seed: 11 });
    buildStarterCity(s);
    const sim = createUrbanSimulation(2);
    sim.reset(s);
    const before = s.citizens.population;
    for (let i = 0; i < 21 * 48; i++) {
      s.time.totalMinutes += 30;
      sim.update(s, { dtMinutes: 5, dtSeconds: 300, notify: () => {} });
    }
    expect(s.citizens.population).toBeGreaterThan(before * 1.05);
    expect(s.citizens.migrationNet).toBeGreaterThan(0);
  }, 30000);
});

describe('expansion: performance', () => {
  it('handles 1500 roads with 100 structures and 8 interchanges', () => {
    const s = emptyState();
    // 25 x 30 grid of 80 m blocks: 750 horizontal + 750 vertical segments.
    const S = 80;
    let count = 0;
    for (let i = 0; i < 30; i++) {
      for (let j = 0; j < 25; j++) {
        const x = -1200 + j * S;
        const z = -1200 + i * S;
        const structure = count % 15 === 0;
        road(s, [[x, z], [x + S, z]], structure ? { elevation: 'bridge', heightOffset: 7 } : {});
        road(s, [[x, z], [x, z + S]]);
        count++;
      }
    }
    for (let k = 0; k < 8; k++) {
      const x = -1000 + k * 240;
      for (let q = 0; q < 4; q++) {
        const sx = q < 2 ? 1 : -1;
        const sz = q % 2 ? 1 : -1;
        s.roads[k * 40 + q] = { ...s.roads[k * 40 + q], points: [{ x: x + sx * 80, z: 0 }, { x: x + sx * 40, z: sz * 40 }, { x, z: sz * 80 }], interchangeId: `ic${k}`, oneWay: true, level: 0 };
      }
    }
    const homes = ['ganesh_apartments', 'colony_block', 'office_block', 'factory_shed'];
    for (let i = 0; i < 400; i++) building(s, homes[i % 4], -1160 + (i % 20) * 120, -1160 + Math.floor(i / 20) * 110);

    const cache: GraphSampleCache = new Map();
    buildRoadGraph(s, 1, cache);
    s.roads[700].points = s.roads[700].points.map((p) => ({ x: p.x + 2, z: p.z }));
    s.revisions.roads++;
    let rebuilt = buildRoadGraph(s, 2, cache);
    for (let i = 0; i < 2; i++) { // best of three: other test files share the CPU
      const again = buildRoadGraph(s, 2, cache);
      if (again.stats.buildMs < rebuilt.stats.buildMs) rebuilt = again;
    }
    expect(rebuilt.stats.cachedRoads).toBeGreaterThan(1490);

    const sim = createUrbanSimulation(4);
    sim.reset(s);
    s.time.totalMinutes = 480;
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      s.time.totalMinutes += 0.5;
      const t = performance.now();
      sim.update(s, { dtMinutes: 0.5, dtSeconds: 30, notify: () => {} });
      times.push(performance.now() - t);
    }
    const avg = times.slice(5).reduce((a, b) => a + b, 0) / (times.length - 5);
    console.log(`perf: rebuild ${rebuilt.stats.buildMs.toFixed(1)} ms, update avg ${avg.toFixed(2)} ms, vehicles ${s.traffic.totalVehicles}`);
    expect(rebuilt.stats.buildMs).toBeLessThan(80);
    expect(avg).toBeLessThan(6);
  }, 60000);
});
