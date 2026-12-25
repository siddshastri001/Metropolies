import { beforeEach, describe, expect, it } from 'vitest';
import {
  TERRAIN_RES,
  TerrainMaterial,
  type DecorationKind,
  type GameState,
  type NewRoadSpec,
} from '../src/core/types';
import { ZONE_DEFS } from '../src/core/zones';
import * as W from '../src/world';
import { addRoad, makeState } from './worldFixtures';

const mainStreet: NewRoadSpec = { typeId: 'street_2', points: [{ x: -300, z: 0 }, { x: 300, z: 0 }] };

describe('terrain', () => {
  it.each(W.TERRAIN_PRESETS.map((p) => p.id))('%s: deterministic with a dry, flat starter area', (preset) => {
    for (const seed of [1, 9999]) {
      const t = W.createTerrain(preset, seed);
      for (let x = -300; x <= 300; x += 50) {
        for (let z = -300; z <= 300; z += 50) {
          expect(W.sampleHeight(t, x, z)).toBeGreaterThan(t.waterLevel + 1);
          expect(W.slopeAt(t, x, z)).toBeLessThan(0.12);
        }
      }
      const s = W.terrainStats(t);
      expect(s.min).toBeGreaterThanOrEqual(-40);
      expect(s.max).toBeLessThanOrEqual(320);
      expect(s.waterFraction).toBeGreaterThan(0);
      expect(s.waterFraction).toBeLessThan(0.85);
    }
    expect(W.createTerrain(preset, 7).heights).toEqual(W.createTerrain(preset, 7).heights);
    expect(W.createTerrain(preset, 7).heights).not.toEqual(W.createTerrain(preset, 8).heights);
  });

  it('has preset-specific features', () => {
    expect(W.TERRAIN_PRESETS).toHaveLength(9);
    expect(W.terrainStats(W.createTerrain('mountain', 3)).max).toBeGreaterThan(170);
    expect(W.createTerrain('mountain', 3).materials).toContain(TerrainMaterial.Snow);
    expect(W.createTerrain('coastal', 3).materials).toContain(TerrainMaterial.Sand);
    expect(W.terrainStats(W.createTerrain('archipelago', 3)).waterFraction).toBeGreaterThan(0.4);
    expect(W.createTerrain('flat', 1, 5).waterLevel).toBe(5);
  });

  it('brushes change only the affected window and bump revision', () => {
    const t = W.createTerrain('flat', 1);
    const before = W.sampleHeight(t, 0, 0);
    const far = W.sampleHeight(t, 1000, 1000);
    const n = W.applyTerrainBrush(t, { x: 0, z: 0, radius: 100, strength: 1, falloff: 0.5, mode: 'raise' });
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThan(200);
    expect(t.revision).toBe(1);
    expect(W.sampleHeight(t, 0, 0)).toBeGreaterThan(before + 3);
    expect(W.sampleHeight(t, 1000, 1000)).toBe(far);
    W.applyTerrainBrush(t, { x: 0, z: 0, radius: 100, strength: 1, falloff: 0, mode: 'flatten', targetHeight: 20 });
    expect(W.sampleHeight(t, 0, 0)).toBeCloseTo(20, 3);
    for (const mode of ['lower', 'smooth', 'noise'] as const) {
      expect(W.applyTerrainBrush(t, { x: 0, z: 0, radius: 60, strength: 0.5, falloff: 0.5, mode })).toBeGreaterThan(0);
    }
    W.applyTerrainBrush(t, { x: 0, z: 0, radius: 60, strength: 1, falloff: 0, mode: 'paint', material: TerrainMaterial.Concrete });
    expect(W.sampleMaterial(t, 0, 0)).toBe(TerrainMaterial.Concrete);
    for (let i = 0; i < 200; i++) W.applyTerrainBrush(t, { x: 0, z: 0, radius: 40, strength: 1, falloff: 0, mode: 'raise' });
    expect(W.sampleHeight(t, 0, 0)).toBe(320);
  });

  it('sets numeric elevation exactly and returns unit normals', () => {
    const t = W.createTerrain('rolling', 5);
    W.setTerrainHeight(t, 123.4, -56.7, 33);
    expect(W.sampleHeight(t, 123.4, -56.7)).toBeCloseTo(33, 4);
    const n = W.sampleTerrainNormal(t, 700, 700);
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
    expect(W.terrainAt(t)(9999, 9999)).toBe(W.sampleHeight(t, 2500, 2500));
  });
});

describe('roads', () => {
  it('has a complete, unique type table', () => {
    const ids = W.ROAD_TYPES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(24);
    expect(ids).toEqual(expect.arrayContaining(['street_2', 'mega_20', 'highway_10', 'tollway', 'bus_only', 'bike_road', 'pedestrian_street', 'freight_road']));
    for (const r of W.ROAD_TYPES) {
      expect(r.costPerMeter).toBeGreaterThanOrEqual(3000);
      expect(r.costPerMeter).toBeLessThanOrEqual(28000);
    }
    expect(W.getRoadType('nope').id).toBe(ids[0]);
    expect(W.resolveRoadSpec({ typeId: 'street_2', laneCount: 4, oneWay: true })).toMatchObject({ laneCount: 4, oneWay: true });
  });

  it('validates specs with friendly errors', () => {
    const state = makeState('career');
    const ok = W.validateRoadSpec(mainStreet, state);
    expect(ok.valid).toBe(true);
    expect(ok.length).toBeCloseTo(600, 0);
    expect(ok.cost).toBeGreaterThan(2);
    expect(ok.cost).toBeLessThan(3);
    const bad = (spec: NewRoadSpec) => {
      const r = W.validateRoadSpec(spec, state);
      expect(r.valid).toBe(false);
      return r.error!;
    };
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 4, z: 0 }] })).toMatch(/too short/);
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 0, z: 0 }] })).toMatch(/on top/);
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 3000, z: 0 }] })).toMatch(/boundary/);
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 10, z: 1 }] })).toMatch(/sharp|itself/);
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 0 }, { x: 200, z: 0 }, { x: 200, z: 100 }, { x: 100, z: -100 }] })).toMatch(/itself/);
    expect(bad({ typeId: 'pedestrian_street', elevation: 'bridge', points: mainStreet.points })).toMatch(/bridge/);
    addRoad(state, mainStreet);
    expect(bad({ typeId: 'road_4', points: [...mainStreet.points].reverse() })).toMatch(/already/);
    expect(W.validateRoadSpec(mainStreet, state, { ignoreRoadId: 'road_1' }).valid).toBe(true);
    state.municipal.finance.funds = 0.01;
    expect(bad({ typeId: 'street_2', points: [{ x: 0, z: 100 }, { x: 300, z: 100 }] })).toMatch(/funds/);
    state.mode = 'creative';
    expect(W.validateRoadSpec({ typeId: 'street_2', points: [{ x: 0, z: 100 }, { x: 300, z: 100 }] }, state).valid).toBe(true);
  });

  it('requires bridges over water', () => {
    const state = makeState();
    W.applyTerrainBrush(state.terrain, { x: 0, z: 200, radius: 80, strength: 1, falloff: 0, mode: 'flatten', targetHeight: -10 });
    const spec: NewRoadSpec = { typeId: 'street_2', points: [{ x: -200, z: 200 }, { x: 200, z: 200 }] };
    expect(W.validateRoadSpec(spec, state).error).toMatch(/bridge/);
    const bridged = W.validateRoadSpec({ ...spec, elevation: 'bridge' }, state);
    expect(bridged.valid).toBe(true);
    expect(bridged.cost).toBeGreaterThan(W.estimateRoadCost(spec) * 2);
  });

  it('finds roads by position', () => {
    const state = makeState();
    addRoad(state, mainStreet);
    const near = W.nearestRoadPoint(state, 50, 20)!;
    expect(near).toMatchObject({ roadId: 'road_1' });
    expect(near.dist).toBeCloseTo(20, 3);
    expect(near.t).toBeCloseTo(350 / 600, 2);
    expect(near.sample.x).toBeCloseTo(50, 0);
    expect(W.nearestRoadPoint(state, 0, 500)).toBeNull();
    const half = W.roadHalfWidth(state.roads[0]);
    expect(W.findRoadAt(state, 0, half, 0.1)?.id).toBe('road_1');
    expect(W.findRoadAt(state, 0, half + 5, 0.1)).toBeNull();
    expect(W.roadMaintenance(state.roads[0])).toBeGreaterThan(0);
    expect(W.roadGeometry(state.roads[0], state.terrain).length).toBeGreaterThan(100);
  });
});

describe('catalog', () => {
  it('has at least 110 unique, well-formed templates', () => {
    const list = W.BUILDING_CATALOG;
    expect(list.length).toBeGreaterThanOrEqual(110);
    expect(new Set(list.map((t) => t.id)).size).toBe(list.length);
    for (const t of list) {
      expect(t.id).toMatch(/^[a-z0-9_-]+$/);
      expect(t.palette).toHaveLength(3);
      for (const v of [t.width, t.depth, t.height, t.floors, t.cost]) expect(v).toBeGreaterThan(0);
      expect(t.unlockPop ?? 0).toBeLessThanOrEqual(60000);
    }
  });

  it('covers all 33 zones, with a starter template in each', () => {
    expect(ZONE_DEFS).toHaveLength(33);
    for (const z of ZONE_DEFS) {
      const first = W.findZoneTemplate(z.id);
      expect(first, z.id).not.toBeNull();
      expect(first!.unlockPop ?? 0, z.id).toBe(0);
      expect(W.findZoneTemplate(z.id, 17)!.zone).toBe(z.id);
    }
  });

  it('covers required facility tags', () => {
    const tags = 'school college university prison court clinic hospital solar wind hydro nuclear coal gas battery water sewage park attraction hotel stadium waste police fire'.split(' ');
    for (const tag of tags) expect(W.getTemplateByTag(tag), tag).toBeDefined();
    const transit = new Set(W.BUILDING_CATALOG.map((t) => t.transit));
    for (const kind of ['bus_stop', 'bus_terminal', 'bus_depot', 'rail_station', 'freight_station', 'metro_station', 'tram_stop', 'taxi_stand', 'airport', 'port', 'cargo_port']) {
      expect(transit.has(kind as never), kind).toBe(true);
    }
    for (const c of ['residential', 'commercial', 'industrial', 'healthcare', 'education', 'safety', 'government', 'utility', 'transport', 'tourism', 'sports', 'decorative', 'special'] as const) {
      expect(W.templatesForCategory(c).length, c).toBeGreaterThan(0);
    }
  });

  it('defines all 18 decoration kinds', () => {
    const kinds: DecorationKind[] = ['tree_oak', 'tree_palm', 'tree_pine', 'tree_neem', 'bush', 'flowerbed', 'fountain', 'statue', 'monument', 'bench', 'streetlight', 'shelter', 'bollard', 'path', 'playground', 'sign', 'barrier', 'terrace_garden'];
    expect(W.DECORATION_CATALOG.map((d) => d.kind).sort()).toEqual([...kinds].sort());
    for (const k of kinds) expect(W.getDecorationDef(k).kind).toBe(k);
  });
});

describe('buildings', () => {
  let state: GameState;
  beforeEach(() => {
    state = makeState();
    addRoad(state, mainStreet);
  });

  it('places with all fields and sequential ids', () => {
    const r = W.placeBuildingInState(state, 'indian_bungalow', 0, 20, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.building).toMatchObject({ id: 'bld_1', status: 'construction', roadConnected: true, powered: false, watered: false, level: 1, occupancy: 0 });
    expect(state.revisions.buildings).toBe(1);
    const second = W.placeBuildingInState(state, 'indian_bungalow', 30, 20, 0, { instant: true, constructionCost: 0 });
    expect(second.ok && second.building).toMatchObject({ id: 'bld_2', status: 'active', constructionProgress: 1, constructionCost: 0 });
    expect(W.findBuildingAt(state, 1, 21)?.id).toBe('bld_1');
    expect(W.findBuildingAt(state, 100, 100)).toBeNull();
  });

  it('rejects overlaps, roads, water, slopes, bounds, remoteness and locks', () => {
    const tpl = W.getBuildingTemplate('indian_bungalow')!;
    const why = (x: number, z: number) => W.canPlaceBuilding(state, tpl, x, z, 0).error ?? 'valid';
    expect(why(0, 20)).toBe('valid');
    expect(why(0, 0)).toMatch(/road/);
    expect(why(0, 9)).toMatch(/road/);
    expect(why(0, 200)).toMatch(/within 70/);
    expect(why(2499, 0)).toMatch(/boundary/);
    W.placeBuildingInState(state, tpl.id, 0, 20, 0);
    expect(why(5, 22)).toMatch(/Overlaps/);
    expect(why(12.5, 20)).toBe('valid');
    W.applyTerrainBrush(state.terrain, { x: 150, z: 40, radius: 50, strength: 1, falloff: 0, mode: 'flatten', targetHeight: -10 });
    expect(why(150, 40)).toMatch(/water/);
    W.applyTerrainBrush(state.terrain, { x: -150, z: 40, radius: 30, strength: 1, falloff: 0, mode: 'flatten', targetHeight: 60 });
    expect(why(-175, 40)).toMatch(/steep/);
    state.mode = 'career';
    const airport = W.getBuildingTemplate('international_airport')!;
    expect(W.canPlaceBuilding(state, airport, 0, -200, 0).error).toMatch(/population/);
    expect(W.placeBuildingInState(state, 'nope', 0, 20, 0).ok).toBe(false);
  });

  it('handles rotated footprints and road-facing snap', () => {
    const corners = W.buildingFootprintCorners({ x: 0, z: 0, width: 10, depth: 4, rotation: Math.PI / 2 });
    expect(Math.max(...corners.map((c) => c.x))).toBeCloseTo(2);
    expect(Math.max(...corners.map((c) => c.z))).toBeCloseTo(5);
    const tpl = W.getBuildingTemplate('indian_bungalow')!;
    // Local +Z is the front: north of the road it keeps rotation 0, south of it flips.
    expect(Math.cos(W.canPlaceBuilding(state, tpl, 0, -20, 0).snappedRotation!)).toBeCloseTo(1);
    expect(Math.cos(W.canPlaceBuilding(state, tpl, 0, 20, 0).snappedRotation!)).toBeCloseTo(-1);
    expect(W.isAdjacentToRoad(state, 0, 40, 10, 10, 0.4)).toEqual({ connected: true, roadId: 'road_1' });
  });

  it('refuses roads through buildings', () => {
    W.placeBuildingInState(state, 'indian_bungalow', 0, 40, 0);
    const r = W.validateRoadSpec({ typeId: 'street_2', points: [{ x: -100, z: 40 }, { x: 100, z: 40 }] }, state);
    expect(r.error).toMatch(/run through/);
  });

  it('upgrades up to level 5, then moves, duplicates and removes', () => {
    const r = W.placeBuildingInState(state, 'colony_block', 0, 25, 0, { instant: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const b = r.building;
    const h = b.height;
    let last = 0;
    for (let level = 2; level <= 5; level++) {
      const u = W.upgradeBuildingInState(state, b.id);
      expect(u.ok).toBe(true);
      if (u.ok) {
        expect(u.cost).toBeGreaterThan(last);
        last = u.cost;
      }
    }
    expect(b.level).toBe(5);
    expect(b.height).toBeGreaterThan(h);
    expect(W.buildingCapacity(b).housing).toBe(72);
    expect(W.upgradeBuildingInState(state, b.id).ok).toBe(false);
    expect(W.moveBuildingInState(state, b.id, 100, 25).ok).toBe(true);
    const copy = W.duplicateBuildingInState(state, b.id);
    expect(copy.ok).toBe(true);
    expect(W.removeBuildingFromState(state, b.id)).toBe(true);
    expect(state.buildings).toHaveLength(1);
  });

  it('requires water for waterfront facilities', () => {
    const port = W.getBuildingTemplate('passenger_port')!;
    expect(W.canPlaceBuilding(state, port, 0, 60, 0).error).toMatch(/waterfront/);
    W.applyTerrainBrush(state.terrain, { x: 0, z: 170, radius: 60, strength: 1, falloff: 0, mode: 'flatten', targetHeight: -10 });
    expect(W.canPlaceBuilding(state, port, 0, 50, 0).valid).toBe(true);
  });
});

describe('districts', () => {
  const square = (x: number, z: number, s: number) => [{ x, z }, { x: x + s, z }, { x: x + s, z: z + s }, { x, z: z + s }];

  it('creates, validates, assigns, computes stats, updates and removes', () => {
    const state = makeState();
    addRoad(state, mainStreet);
    W.placeBuildingInState(state, 'colony_block', 0, 25, 0, { instant: true });
    W.placeBuildingInState(state, 'clinic', 40, 25, 0, { instant: true });
    state.buildings[0].occupancy = 30;
    const a = W.createDistrictInState(state, 'Old Town', [200, 100, 50], square(-100, -100, 200));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(state.buildings[0].districtId).toBe(a.district.id);
    expect(a.district.stats).toMatchObject({ buildings: 2, population: 30, coverage: { health: 1, fire: 0 } });
    expect(a.district.stats.monthlyTaxRevenue).toBeGreaterThan(0);
    expect(W.findDistrictAt(state, 0, 0)?.id).toBe(a.district.id);
    expect(W.findDistrictAt(state, 500, 500)).toBeNull();

    expect(W.createDistrictInState(state, 'X', [1, 2, 3], square(50, 50, 200))).toMatchObject({ ok: false });
    expect(W.createDistrictInState(state, 'X', [1, 2, 3], square(-500, -500, 1000))).toMatchObject({ ok: false });
    expect(W.createDistrictInState(state, 'X', [1, 2, 3], square(600, 600, 10))).toMatchObject({ ok: false });
    expect(W.createDistrictInState(state, 'X', [1, 2, 3], square(600, 600, 100).slice(0, 2))).toMatchObject({ ok: false });
    const bowtie = [{ x: 600, z: 600 }, { x: 800, z: 800 }, { x: 800, z: 600 }, { x: 600, z: 700 }];
    expect(W.createDistrictInState(state, 'X', [1, 2, 3], bowtie)).toMatchObject({ ok: false });
    // Sharing an edge is fine, and duplicate names are made unique.
    const b = W.createDistrictInState(state, 'Old Town', [1, 2, 3], square(100, -100, 200));
    expect(b.ok && b.district).toMatchObject({ id: 'dst_2', name: 'Old Town 2' });

    expect(W.updateDistrictInState(state, a.district.id, { name: 'Fort', specialEconomicZone: true })).toBe(true);
    expect(a.district.name).toBe('Fort');
    expect(W.removeDistrictInState(state, a.district.id)).toBe(true);
    expect(state.buildings[0].districtId).toBeNull();
    expect(W.updateDistrictInState(state, 'none', {})).toBe(false);
  });
});

describe('save', () => {
  const store = new Map<string, string>();
  let quota = Infinity;
  beforeEach(() => {
    store.clear();
    quota = Infinity;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (v.length > quota) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        store.set(k, v);
      },
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    };
  });

  function populated(): GameState {
    const state = makeState('career', 'coastal');
    addRoad(state, mainStreet);
    W.placeBuildingInState(state, 'colony_block', 0, 25, 0.3, { customColor: '#ff0000', modules: ['solar'] });
    W.createDistrictInState(state, 'Harbour', [1, 2, 3], [{ x: -50, z: -50 }, { x: 50, z: -50 }, { x: 0, z: 80 }]);
    state.zones.cells[1234] = 5;
    state.zones.cells.fill(7, 5000, 6000);
    (state as unknown as Record<string, unknown>).customField = { a: [1.5, -2], inf: Infinity, text: 'नमस्ते' };
    return state;
  }

  it('round-trips every field and typed array exactly', () => {
    const state = populated();
    const json = W.serializeState(state);
    const back = W.deserializeState(json);
    const { terrain, zones, ...rest } = back;
    const { terrain: t0, zones: z0, ...rest0 } = state;
    expect(rest).toEqual(rest0);
    expect([terrain.waterLevel, terrain.revision, zones.revision]).toEqual([t0.waterLevel, t0.revision, z0.revision]);
    expect(back.terrain.heights).toBeInstanceOf(Float32Array);
    expect(back.terrain.heights).toHaveLength(TERRAIN_RES ** 2);
    expect(Buffer.from(back.terrain.heights.buffer).equals(Buffer.from(state.terrain.heights.buffer))).toBe(true);
    expect(Buffer.from(back.zones.cells).equals(Buffer.from(state.zones.cells))).toBe(true);
    expect(Buffer.from(back.terrain.materials).equals(Buffer.from(state.terrain.materials))).toBe(true);
    expect(json.length).toBeLessThan(700_000);
    expect(W.importState(W.exportState(state)).buildings).toEqual(state.buildings);
  });

  it('rejects corruption with clear errors', () => {
    const json = W.serializeState(populated());
    expect(() => W.deserializeState('{oops')).toThrow(/JSON/);
    expect(() => W.deserializeState('{"a":1}')).toThrow(/Not a METROPOLIS/);
    expect(() => W.deserializeState(json.replace('Testpur', 'Hackpur'))).toThrow(/checksum/);
    expect(() => W.deserializeState(json.replace('"version":1', '"version":99'))).toThrow(/newer/);
    const broken = makeState();
    broken.zones.cells = new Uint8Array(3);
    expect(() => W.deserializeState(W.serializeState(broken))).toThrow(/zone grid/);
  });

  it('manages slots, backups, fallback and quota errors', () => {
    const state = populated();
    expect(W.saveToLocalStorage(state, 'one')).toMatchObject({ ok: true, slot: 'one' });
    state.cityName = 'Second';
    W.saveToLocalStorage(state, 'one');
    expect(W.saveToLocalStorage(state)).toMatchObject({ slot: W.AUTOSAVE_SLOT });
    expect(W.listSaveSlots().map((s) => s.slot).sort()).toEqual(['autosave', 'one']);
    expect(W.listSaveSlots().find((s) => s.slot === 'one')).toMatchObject({ cityName: 'Second', mode: 'career', funds: 250 });

    store.set('metropolis.save.one', 'garbage');
    const recovered = W.loadFromLocalStorage('one');
    expect(recovered.ok && [recovered.fromBackup, recovered.state.cityName]).toEqual([true, 'Testpur']);
    expect(W.loadFromLocalStorage('nothing')).toMatchObject({ ok: false });
    expect(W.deleteSaveSlot('one')).toBe(true);
    expect(W.deleteSaveSlot('one')).toBe(false);
    quota = 100;
    expect(W.saveToLocalStorage(state, 'big')).toMatchObject({ ok: false, error: expect.stringMatching(/full/) });
  });

  it('fails gracefully without localStorage', () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(W.saveToLocalStorage(makeState()).ok).toBe(false);
    expect(W.loadFromLocalStorage().ok).toBe(false);
    expect(W.listSaveSlots()).toEqual([]);
    expect(W.deleteSaveSlot('a')).toBe(false);
  });
});

describe('integration: starter town on every preset', () => {
  it.each(W.TERRAIN_PRESETS.map((p) => p.id))('builds a town on %s', (preset) => {
    const state = makeState('career', preset);
    for (const spec of [mainStreet, { typeId: 'street_2', points: [{ x: 0, z: -250 }, { x: 0, z: 250 }] }]) {
      expect(W.validateRoadSpec(spec, state)).toMatchObject({ valid: true });
      addRoad(state, spec);
    }
    const spots: [string, number, number][] = [
      ['indian_bungalow', -40, 22], ['kirana_store', 40, 22], ['primary_school', -80, -30], ['primary_health_centre', 60, -28],
    ];
    for (const [id, x, z] of spots) {
      expect(W.placeBuildingInState(state, id, x, z, 0)).toMatchObject({ ok: true });
    }
  });
});
