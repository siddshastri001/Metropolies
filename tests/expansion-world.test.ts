import { describe, expect, it } from 'vitest';
import { sampleRoadPath, sampleSpline } from '../src/core/geometry';
import { BRIDGE_TYPES, INTERCHANGE_TYPES, TUNNEL_TYPES, type BridgeSpec, type BridgeType, type InterchangeType, type NewInterchangeSpec, type TunnelSpec } from '../src/core/infra';
import { placeBuildingInState, upgradeBuildingInState } from '../src/world/buildings';
import { getBuildingTemplate } from '../src/world/catalog';
import { deserializeState, serializeState } from '../src/world/save';
import {
  SKYSCRAPER_PRESETS, defaultSkyscraperSpec, placeSkyscraperInState, skyscraperMetrics, skyscraperSpecError, updateSkyscraperInState, validateSkyscraperPlacement,
} from '../src/world/skyscrapers';
import { MIN_INTERCHANGE_RADIUS, planInterchange } from '../src/world/interchanges';
import type { GameState, NewRoadSpec, RoadPoint, TerrainState } from '../src/core/types';
import { generateCurve, isFullRing, minCurveRadius } from '../src/world/curves';
import { estimateRoadCost, validateRoadSpec } from '../src/world/roads';
import { analyzeStructure, defaultStructureSpec, levelDepth, structureFoundations } from '../src/world/structures';
import { applyTerrainBrush } from '../src/world/terrain';
import { addRoad, makeState } from './worldFixtures';

const flood = (t: TerrainState, x: number, z: number, radius: number, height: number): TerrainState => {
  applyTerrainBrush(t, { x, z, radius, strength: 1, falloff: 0, mode: 'flatten', targetHeight: height });
  return t;
};

const radii = (pts: RoadPoint[], cx: number, cz: number, closed = false) =>
  sampleSpline(pts, closed, 3).map((p) => Math.hypot(p.x - cx, p.z - cz));

describe('curves', () => {
  it('reproduces rings and arcs within 2.7% using at most 8 points', () => {
    for (const sweep of [Math.PI / 2, Math.PI, 1.6 * Math.PI, Math.PI * 2]) {
      const params = { kind: 'circle' as const, centre: { x: 10, z: -20 }, radius: 120, sweep };
      const pts = generateCurve(params);
      expect(pts.length).toBeLessThanOrEqual(8);
      for (const r of radii(pts, 10, -20, isFullRing(params))) expect(Math.abs(r - 120)).toBeLessThan(3.2);
      expect(minCurveRadius(pts, isFullRing(params))).toBeGreaterThan(90);
      expect(minCurveRadius(pts, isFullRing(params))).toBeLessThan(135);
    }
  });

  it('builds bends, S-curves, spirals and resampled splines', () => {
    const start = { x: 0, z: 0 };
    const end = { x: 200, z: 0 };
    expect(generateCurve({ kind: 'straight', start, end })).toHaveLength(2);
    const bend = generateCurve({ kind: 'curve', start, end, bend: 40 });
    expect(Math.max(...sampleSpline(bend, false, 2).map((p) => p.z))).toBeCloseTo(40, 0);
    expect(bend[0]).toEqual(start);
    expect(bend[bend.length - 1]).toEqual(end);
    expect(Math.min(...generateCurve({ kind: 'curve', start, end, bend: -40 }).map((p) => p.z))).toBeCloseTo(-40, 0);
    const s = generateCurve({ kind: 's_curve', start, end, bend: 30 });
    expect(Math.max(...s.map((p) => p.z))).toBeGreaterThan(25);
    expect(Math.min(...s.map((p) => p.z))).toBeLessThan(-25);
    const spiral = generateCurve({ kind: 'spiral', centre: start, radius: 200, endRadius: 80, turns: 1 });
    expect(Math.hypot(spiral[0].x, spiral[0].z)).toBeCloseTo(200);
    expect(Math.hypot(spiral.at(-1)!.x, spiral.at(-1)!.z)).toBeCloseTo(80);
    const many = Array.from({ length: 30 }, (_, i) => ({ x: i * 20, z: Math.sin(i / 5) * 30 }));
    const fit = generateCurve({ kind: 'free', controlPoints: many });
    expect(fit).toHaveLength(8);
    for (const pts of [bend, s, spiral, fit]) {
      expect(pts.length).toBeLessThanOrEqual(8);
      expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z))).toBe(true);
    }
    expect(minCurveRadius([start, end])).toBe(Infinity);
    expect(generateCurve({ kind: 'curve', start, end: start, bend: 5 })).toHaveLength(2);
  });
});

describe('structures', () => {
  it('has defaults for every bridge and tunnel type', () => {
    for (const t of BRIDGE_TYPES) expect(defaultStructureSpec('road', 'bridge', t)).toMatchObject({ kind: 'bridge', type: t });
    for (const t of TUNNEL_TYPES) expect(defaultStructureSpec('road', 'tunnel', t)).toMatchObject({ kind: 'tunnel', type: t });
    expect(defaultStructureSpec('road', 'ground')).toBeUndefined();
  });

  const river = () => {
    const state = makeState();
    for (let z = -400; z <= 400; z += 60) state.terrain = flood(state.terrain, 0, z, 90, -8);
    return state;
  };
  const crossingSpec = (type: BridgeType, patch: Partial<BridgeSpec> = {}): NewRoadSpec => ({
    typeId: 'road_4', elevation: 'bridge', heightOffset: 9, points: [{ x: -200, z: 0 }, { x: 200, z: 0 }],
    structure: { ...(defaultStructureSpec('road', 'bridge', type) as BridgeSpec), ...patch },
  });

  it('enforces span, water and corridor rules and prices structures', () => {
    const state = river();
    const beam = validateRoadSpec(crossingSpec('beam'), state);
    expect(beam.error).toBeUndefined();
    expect(beam.cost).toBeGreaterThan(validateRoadSpec({ ...crossingSpec('beam'), structure: undefined }, state).cost);
    expect(beam.cost).toBeCloseTo(estimateRoadCost(crossingSpec('beam'), state.terrain), 6);
    expect(validateRoadSpec(crossingSpec('beam', { pierSpacing: 120 }), state).error).toMatch(/at most 60/);
    expect(validateRoadSpec(crossingSpec('suspension'), state).valid).toBe(true);
    expect(validateRoadSpec(crossingSpec('bascule'), state).valid).toBe(true);
    expect(validateRoadSpec(crossingSpec('pedestrian'), state).error).toMatch(/Footbridges/);
    expect(validateRoadSpec(crossingSpec('aqueduct'), state).error).toMatch(/water channel/);
    expect(validateRoadSpec(crossingSpec('bascule'), makeState()).error).toMatch(/navigable water/);
    const info = analyzeStructure(state, crossingSpec('cable_stayed'));
    expect(info.capacity).toBeGreaterThan(0);
    expect(info.monthlyMaintenance).toBeGreaterThan(0);
    const road = { ...crossingSpec('beam'), id: 'road_1', elevation: 'bridge' as const, heightOffset: 9 };
    const piers = structureFoundations(state, road);
    expect(piers.length).toBeGreaterThan(5);
    expect(Math.max(...piers.map((p) => p.waterDepth))).toBeGreaterThan(5);
  });

  it('interpolates elevations and limits gradients', () => {
    const state = makeState();
    const ramp: NewRoadSpec = { typeId: 'road_4', elevation: 'bridge', heightOffset: 0, points: [{ x: 0, z: 0 }, { x: 200, z: 0 }, { x: 400, z: 0 }], elevations: [0, 9, 0] };
    const path = sampleRoadPath(ramp, () => 0, 2);
    expect(path[0].y).toBeCloseTo(0.15);
    expect(path[Math.floor(path.length / 2)].y).toBeCloseTo(9.15, 1);
    expect(Math.max(...path.map((p) => p.y))).toBeLessThanOrEqual(9.16);
    expect(validateRoadSpec(ramp, state).error).toBeUndefined();
    expect(validateRoadSpec({ ...ramp, points: [{ x: 0, z: 0 }, { x: 30, z: 0 }, { x: 60, z: 0 }] }, state).error).toMatch(/Gradient/);
    expect(validateRoadSpec({ ...ramp, elevations: [0, 9] }, state).error).toMatch(/one value/);
  });

  it('checks 3D clearance between structures, rail curves and tunnels', () => {
    const state = makeState();
    addRoad(state, { typeId: 'road_4', elevation: 'bridge', heightOffset: 9, points: [{ x: -200, z: 0 }, { x: 200, z: 0 }] });
    const across = (extra: Partial<NewRoadSpec>): NewRoadSpec => ({ typeId: 'road_4', points: [{ x: 0, z: -200 }, { x: 0, z: 200 }], ...extra });
    expect(validateRoadSpec(across({}), state).valid).toBe(true);
    expect(validateRoadSpec(across({ elevation: 'bridge', heightOffset: 9 }), state).error).toMatch(/clearance/);
    expect(validateRoadSpec(across({ elevation: 'bridge', heightOffset: 18 }), state).valid).toBe(true);
    const tunnel = (level: number, points = across({}).points): NewRoadSpec => {
      const t = { ...(defaultStructureSpec('road', 'tunnel') as TunnelSpec), level, depth: levelDepth(level) };
      return { typeId: 'road_4', elevation: 'tunnel', heightOffset: t.depth, points: points.map((p) => ({ x: p.x, z: p.z * 3 })), structure: t };
    };
    expect(validateRoadSpec(tunnel(2), state).error).toBeUndefined();
    addRoad(state, tunnel(2));
    const cross = [{ x: -200, z: 30 }, { x: 200, z: 30 }];
    const east = (level: number): NewRoadSpec => ({ ...tunnel(level), points: cross.map((p) => ({ x: p.x * 5, z: p.z })) });
    expect(validateRoadSpec(east(2), state).error).toMatch(/clearance/);
    expect(validateRoadSpec(east(4), state).error).toBeUndefined();
    const sharp = [{ x: 500, z: 500 }, { x: 560, z: 500 }, { x: 560, z: 560 }];
    expect(validateRoadSpec({ typeId: 'rail_double', points: sharp }, state).error).toMatch(/radius/);
    expect(validateRoadSpec({ typeId: 'rail_double', points: [sharp[0], { x: 900, z: 500 }] }, state).valid).toBe(true);
  });

  it('bores tunnels through hills instead of climbing over them', () => {
    const t = defaultStructureSpec('road', 'tunnel')!;
    const hill = (x: number) => Math.max(0, 80 - Math.abs(x) * 0.4);
    const path = sampleRoadPath({ points: [{ x: -400, z: 0 }, { x: 400, z: 0 }], elevation: 'tunnel', heightOffset: 9, structure: t }, hill, 5);
    expect(Math.max(...path.map((p) => p.y))).toBeLessThan(1);
  });
});

describe('interchanges', () => {
  const spec = (type: InterchangeType, patch: Partial<NewInterchangeSpec> = {}): NewInterchangeSpec => ({
    type, x: 0, z: 0, rotation: 0.3, mainRoadTypeId: 'highway_4', crossRoadTypeId: 'road_4', radius: 600,
    rampLanes: 1, rampSpeedLimit: 40, levelHeight: 7, baseElevation: 0, ...patch,
  });

  it.each(INTERCHANGE_TYPES)('%s: valid roads whose ramps join the axes in 3D', (type) => {
    const state = makeState('career');
    const extra: Partial<NewInterchangeSpec> =
      type === 'custom' ? { customRamps: [{ from: { x: -300, z: -95 }, to: { x: -90, z: 300 }, via: [{ x: -150, z: -60 }], level: 0 }] } : {};
    const plan = planInterchange(state, spec(type, type === 'custom' ? { rotation: 0, ...extra } : extra));
    expect(plan.error).toBeUndefined();
    expect(plan.cost).toBeGreaterThan(0);
    const flat = () => 0;
    const paths = plan.roads.map((r) => sampleRoadPath(r, flat, 1));
    const axes = paths.filter((_, i) => plan.roads[i].name!.startsWith('Interchange '));
    expect(axes).toHaveLength(2);
    const ramps = paths.filter((_, i) => /ramp|flyover/i.test(plan.roads[i].name!));
    expect(ramps.length).toBeGreaterThanOrEqual({ custom: 1, diamond: 4, trumpet: 4 }[type as 'custom'] ?? 8);
    if (type !== 'custom') {
      for (const path of ramps) {
        for (const end of [path[0], path[path.length - 1]]) {
          const gap = Math.min(...axes.flat().map((q) => Math.hypot(q.x - end.x, q.z - end.z, q.y - end.y)));
          expect(gap).toBeLessThan(2);
        }
      }
    }
    // Built exactly like Game.createInterchange does.
    for (const road of plan.roads) {
      expect(validateRoadSpec({ ...road, interchangeId: 'ix_1' }, state, { interchangeId: 'ix_1' }).error).toBeUndefined();
      addRoad(state, { ...road, interchangeId: 'ix_1' });
    }
    expect(state.roads.every((r) => r.level !== undefined)).toBe(true);
  });

  it.each(INTERCHANGE_TYPES.filter((t) => t !== 'custom'))('%s also builds at its minimum radius and at levelHeight 9', (type) => {
    expect(planInterchange(makeState(), spec(type, { radius: MIN_INTERCHANGE_RADIUS[type] })).error).toBeUndefined();
    expect(planInterchange(makeState(), spec(type, { levelHeight: 9, radius: 800, baseElevation: 3 })).error).toBeUndefined();
  });

  it('works at default sizes, connects to existing roads and reports problems', () => {
    const state = makeState();
    addRoad(state, { typeId: 'highway_4', points: [{ x: 820, z: 0 }, { x: 1200, z: 0 }] });
    const plan = planInterchange(state, spec('cloverleaf', { rotation: 0 }));
    expect(plan.roads.filter((r) => r.name === 'Connector')).toHaveLength(1);
    expect(planInterchange(state, spec('stack', { radius: 100 })).error).toMatch(/radius/);
    expect(planInterchange(state, spec('diamond', { x: 2400 })).error).toMatch(/boundary/);
    expect(planInterchange(state, spec('custom')).error).toMatch(/custom/);
    placeBuildingInState(state, 'clinic', 0, 300, 0, { bypassChecks: true });
    expect(planInterchange(state, spec('diamond', { rotation: 0 })).error).toBeDefined();
  });
});

describe('skyscrapers', () => {
  const town = (mode: GameState['mode'] = 'sandbox') => {
    const state = makeState(mode);
    addRoad(state, { typeId: 'road_6', points: [{ x: -400, z: 0 }, { x: 400, z: 0 }] });
    return state;
  };

  it('has 84 buildable presets including supertall and megatall', () => {
    expect(SKYSCRAPER_PRESETS).toHaveLength(84);
    for (const preset of SKYSCRAPER_PRESETS) expect(skyscraperSpecError(preset.spec), preset.id).toBeNull();
    expect(skyscraperMetrics(defaultSkyscraperSpec('supertall')).height).toBeGreaterThanOrEqual(300);
    expect(skyscraperMetrics(defaultSkyscraperSpec('megatall')).height).toBeGreaterThanOrEqual(600);
  });

  it('derives metrics from use and size', () => {
    const home = skyscraperMetrics(defaultSkyscraperSpec('residential'));
    const hotel = skyscraperMetrics(defaultSkyscraperSpec('hotel'));
    const office = defaultSkyscraperSpec('corporate_office');
    expect(home.housing).toBeGreaterThan(100);
    expect(home.jobs).toBe(0);
    expect(hotel.hotelRooms).toBeGreaterThan(100);
    const tall = skyscraperMetrics({ ...office, floors: 60 });
    expect(tall.cost).toBeGreaterThan(skyscraperMetrics(office).cost * 1.5);
    expect(tall.elevatorsNeeded).toBeGreaterThan(skyscraperMetrics(office).elevatorsNeeded);
    expect(tall.powerMW).toBeGreaterThan(0);
  });

  it('places, resolves templates, edits and rejects bad sites', () => {
    const state = town();
    const spec = defaultSkyscraperSpec('mixed_use', 'indian');
    const metrics = skyscraperMetrics(spec);
    const res = placeSkyscraperInState(state, spec, 0, 50, 0);
    expect(res.error).toBeUndefined();
    expect(state.revisions.buildings).toBe(0);
    const b = res.building!;
    expect(b).toMatchObject({ status: 'construction', roadConnected: true, floors: spec.floors });
    expect(getBuildingTemplate(b.templateId)).toMatchObject({ housing: metrics.housing, jobs: metrics.jobs, cost: metrics.cost, height: metrics.height });
    expect(getBuildingTemplate('sky:hotel')!.hotelRooms).toBeGreaterThan(0);
    expect(upgradeBuildingInState(state, b.id).ok).toBe(false);
    const up = updateSkyscraperInState(state, b.id, { floors: spec.floors + 10 });
    expect(up.ok && up.costDelta).toBeGreaterThan(0);
    expect(getBuildingTemplate(b.templateId)!.floors).toBe(spec.floors + 10);
    expect(updateSkyscraperInState(state, b.id, { width: 12 }).error).toMatch(/slender/);
    expect(validateSkyscraperPlacement(state, spec, 0, 50, 0).error).toMatch(/Overlaps/);
    expect(validateSkyscraperPlacement(state, spec, 0, 0, 0).error).toMatch(/road/);
    expect(validateSkyscraperPlacement(state, spec, 0, 600, 0).error).toMatch(/road/);
    expect(validateSkyscraperPlacement(town('career'), spec, 0, 50, 0).error).toMatch(/population/);
    const warned = validateSkyscraperPlacement(town(), defaultSkyscraperSpec('supertall'), 0, 60, 0);
    expect(warned.warnings.join(' ')).toMatch(/fire station/);
  });

  it('survives save and load with all expansion fields', () => {
    const state = town();
    placeSkyscraperInState(state, defaultSkyscraperSpec('financial'), 0, 55, 0);
    state.buildings[0].skyState = { elevatorLoad: 0.5, fireSafety: 0.9, maintenance: 1, accessibility: 0.8, occupancyRate: 0.7, parkingUse: 0.4, propertyValue: 120, taxPerMonth: 0.5, warnings: ['x'] };
    addRoad(state, {
      typeId: 'road_4', elevation: 'bridge', heightOffset: 9, points: [{ x: -200, z: 300 }, { x: 200, z: 300 }], elevations: [0, 2], level: 1,
      corridor: 'road', structure: defaultStructureSpec('road', 'bridge', 'arch'), curve: { kind: 'straight', start: { x: -200, z: 300 }, end: { x: 200, z: 300 } },
    });
    state.roads[1].condition = { condition: 80, status: 'fair', lastInspectionDay: 3, inspectionDue: false, load: 0.4, capacity: 4800, monthlyMaintenance: 0.1, warnings: [] };
    state.infra = { interchanges: [{ id: 'ix_1', type: 'diamond', x: 0, z: 0, rotation: 0, radius: 300, levels: 2, name: 'n', roadIds: ['road_2'], builtAtDay: 1, cost: 5 }], nextInterchangeId: 2 };
    const back = deserializeState(serializeState(state));
    expect(back.roads).toEqual(state.roads);
    expect(back.buildings).toEqual(state.buildings);
    expect(back.infra).toEqual(state.infra);
    expect(getBuildingTemplate(back.buildings[0].templateId)!.jobs).toBeGreaterThan(0);
  });
});
