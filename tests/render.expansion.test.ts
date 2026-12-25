import { describe, expect, it } from 'vitest';
import type { Road } from '../src/core/types';
import type { BridgeSpec, BridgeType, ElevatedSpec, SkyscraperSpec, TunnelSpec } from '../src/core/infra';
import { MeshBuilder } from '../src/render/MeshBuilder';
import { buildRoads, RoadCache, type RoadBuildResult } from '../src/render/roadMesh';
import { buildTower, sanitizeSpec, towerHeight, towerKey } from '../src/render/skyscraper';
import { ROAD_TYPES } from '../src/world/roads';
import { defaultSkyscraperSpec, SKYSCRAPER_PRESETS } from '../src/world/skyscrapers';

const flat = (): number => 10;
const river = (x: number): number => (Math.abs(x) < 80 ? -6 : 10);
const street = ROAD_TYPES.find((r) => r.laneCount === 2)!.id;
const OPT = { spacing: 6, detail: 2, treeDensity: 0, waterLevel: 2 };
const road = (id: string, pts: [number, number][], extra: Partial<Road> = {}): Road =>
  ({ id, typeId: street, points: pts.map(([x, z]) => ({ x, z })), elevation: 'ground', heightOffset: 0, ...extra }) as Road;

function vertices(m: MeshBuilder): { n: number; minY: number; maxY: number; bad: number } {
  const b = m.vertexBytes(), f = new Float32Array(b.slice().buffer), st = m.vertexCount ? b.length / m.vertexCount / 4 : 1;
  let minY = Infinity, maxY = -Infinity, bad = 0;
  for (let v = 0; v < m.vertexCount; v++) { for (let k = 0; k < 3; k++) if (!Number.isFinite(f[v * st + k]) || Math.abs(f[v * st + k]) > 3000) bad++; minY = Math.min(minY, f[v * st + 1]); maxY = Math.max(maxY, f[v * st + 1]); }
  for (const i of m.indices()) if (i >= m.vertexCount) bad++;
  return { n: m.vertexCount, minY, maxY, bad };
}
function total(list: (MeshBuilder | undefined | null)[]): { n: number; minY: number; maxY: number; bad: number } {
  const r = { n: 0, minY: Infinity, maxY: -Infinity, bad: 0 };
  for (const m of list) if (m && m.vertexCount) { const q = vertices(m); r.n += q.n; r.bad += q.bad; r.minY = Math.min(r.minY, q.minY); r.maxY = Math.max(r.maxY, q.maxY); }
  return r;
}
const structures = (r: RoadBuildResult): ReturnType<typeof total> => total(r.structures as MeshBuilder[]);

const bridge = (type: BridgeType, o: Partial<BridgeSpec> = {}): BridgeSpec => ({ kind: 'bridge', type, deckCount: 1, deckSpacing: 7, pierSpacing: 60, pierWidth: 3, pierDepth: 2, towerHeight: 0, material: 'steel', railing: 'steel', barriers: true, lights: true, sidewalks: true, bikeLanes: false, tracks: 0, clearance: 12, decorations: [], ...o });
const span = (s: BridgeSpec, extra: Partial<Road> = {}): Road => road('b', [[-250, 0], [250, 0]], { elevation: 'bridge', heightOffset: 14, structure: s, ...extra });
const tunnel = (o: Partial<TunnelSpec> = {}): TunnelSpec => ({ kind: 'tunnel', type: 'road', level: 1, depth: 8, width: 10, height: 5.5, lanes: 2, tracks: 0, ventilation: 'jet_fans', lighting: 'led', drainage: true, emergencyExitSpacing: 80, safetyEquipment: true, wallMaterial: 'concrete', floorMaterial: 'asphalt', portalStyle: 'plain', ...o });

describe('bridges', () => {
  const types: BridgeType[] = ['suspension', 'cable_stayed', 'arch', 'beam', 'truss', 'cantilever', 'box_girder', 'movable', 'bascule', 'drawbridge', 'pedestrian', 'railway', 'highway', 'multi_level', 'aqueduct'];
  it.each(types)('%s builds a valid mesh with piers reaching the river bed', (t) => {
    const s = structures(buildRoads([span(bridge(t, { deckCount: t === 'multi_level' ? 3 : 1, tracks: t === 'railway' ? 2 : 0 }))], river, OPT));
    expect(s.n).toBeGreaterThan(200);
    expect(s.bad).toBe(0);
    expect(s.minY).toBeLessThan(9);
  });
  it('raises the pylons with towerHeight', () => {
    const top = (h: number): number => structures(buildRoads([span(bridge('suspension', { towerHeight: h, pierSpacing: 200 }))], river, OPT)).maxY;
    expect(top(120)).toBeGreaterThan(top(50) + 40);
  });
  it.each(['movable', 'bascule', 'drawbridge'] as BridgeType[])('%s changes pose when open', (t) => {
    const at = (open: boolean): string => JSON.stringify(structures(buildRoads([span(bridge(t), { condition: { open, condition: 90, status: 'good', warnings: [] } as unknown as Road['condition'] })], river, OPT)));
    expect(at(true)).not.toBe(at(false));
  });
  it('gives undecorated interchange ramps no pylons', () => {
    const r = buildRoads([road('i', [[-250, 0], [250, 0]], { elevation: 'bridge', heightOffset: 14, interchangeId: 'x' })], flat, OPT);
    expect(structures(r).maxY).toBeLessThan(45);
  });
});

describe('viaducts, rail and tunnels', () => {
  it('adds storeys to a multi-level viaduct', () => {
    const el = (levels: number): ElevatedSpec => ({ kind: 'elevated', levels, pillarSpacing: 28, pillarWidth: 2, material: 'concrete', lights: true, barriers: true, maxSlope: 0.06 }) as ElevatedSpec;
    const n = (l: number): number => structures(buildRoads([road('e', [[-200, 0], [200, 0]], { elevation: 'bridge', heightOffset: 9, structure: el(l) })], flat, OPT)).n;
    expect(n(2)).toBeGreaterThan(n(1));
  });
  it('builds every corridor road type', () => {
    for (const id of ['rail_single', 'rail_double', 'rail_highspeed', 'freight_rail', 'metro_double', 'tram_double', 'walkway_wide', 'bikepath_2', 'utility_corridor', 'utility_aqueduct', 'ramp_1']) {
      const r = buildRoads([road('r', [[-150, 0], [0, 20], [150, 0]], { typeId: id })], flat, OPT);
      expect(r.geos.length, id).toBe(1);
      expect(total(r.ribbons as unknown as MeshBuilder[]).n, id).toBeGreaterThan(0);
      expect(structures(r).bad, id).toBe(0);
    }
  });
  it.each(['plain', 'stone', 'modern', 'arched'] as const)('%s portal tunnel has an interior on its own level', (portalStyle) => {
    for (const level of [1, 3, 5]) {
      const r = buildRoads([road('t', [[-400, 0], [400, 0]], { elevation: 'tunnel', heightOffset: level * 9, structure: tunnel({ level, depth: level * 9, portalStyle }) })], flat, OPT);
      const inside = r.interiors[level - 1];
      expect(inside && inside.vertexCount).toBeGreaterThan(200);
      expect(total(r.interiors as MeshBuilder[]).bad).toBe(0);
      r.interiors.forEach((m, i) => { if (i !== level - 1) expect(m?.vertexCount ?? 0).toBe(0); });
    }
  });
  it('keeps custom elevations continuous', () => {
    const g = buildRoads([road('v', [[0, 0], [100, 0], [200, 0], [300, 0]], { elevations: [0, 8, 8, 0] } as Partial<Road>)], flat, OPT).geos[0], S = g.samples;
    for (let i = 1; i < S.length; i++) expect(Math.abs(S[i].y - S[i - 1].y)).toBeLessThan(1.5);
    expect(Math.abs(S[0].y - 10)).toBeLessThan(0.3);
    expect(Math.max(...S.map((s) => s.y))).toBeGreaterThan(17);
  });
});

describe('incremental roads', () => {
  const grid = (): Road[] => Array.from({ length: 16 }, (_, i) => road(`g${i}`, [[-2000 + (i % 4) * 1000, -2000 + (i >> 2) * 1000], [-1800 + (i % 4) * 1000, -2000 + (i >> 2) * 1000]]));
  it('rebuilds only the edited road and its chunks', () => {
    const c = new RoadCache(), roads = grid();
    // isolated roads: one fragment for the road and one for each dead end
    expect(c.update(roads, flat, OPT).rebuilt).toBe(16 * 3);
    const same = c.update(roads, flat, OPT);
    expect(same.rebuilt).toBe(0);
    expect([...same.dirtyChunks]).toHaveLength(0);
    roads[5] = { ...roads[5], points: [roads[5].points[0], { x: roads[5].points[1].x, z: roads[5].points[1].z + 30 }] };
    const u = c.update(roads, flat, OPT);
    expect(u.rebuilt).toBe(3);
    expect(u.reused).toBe(15 * 3);
    expect([...u.dirtyChunks].length).toBeLessThanOrEqual(4);
  });
  it('drops a deleted road', () => {
    const c = new RoadCache(), roads = grid();
    c.update(roads, flat, OPT);
    const u = c.update(roads.slice(1), flat, OPT);
    expect(u.result.geos).toHaveLength(15);
    expect([...u.dirtyChunks].length).toBeGreaterThan(0);
  });
});

describe('skyscrapers', () => {
  const O = { foundation: 1, progress: 1, seed: 1, detail: 2 };
  const build = (s: SkyscraperSpec, o = O): ReturnType<typeof vertices> => { const m = new MeshBuilder(4096); for (const step of buildTower(m, sanitizeSpec(s), o)) void step; return vertices(m); };
  const base = defaultSkyscraperSpec('commercial'), H = (s: SkyscraperSpec): number => s.floors * s.floorHeight;
  const check = (s: SkyscraperSpec, label: string): void => { const v = build(s); expect(v.bad, label).toBe(0); expect(v.maxY, label).toBeGreaterThan(H(s) - 1); expect(v.maxY, label).toBeLessThan(towerHeight(s) + 30); };
  it('builds every footprint, facade and roof', () => {
    for (const footprint of ['rectangle', 'square', 'l_shape', 'u_shape', 'circle', 'triangle', 'hexagon', 'cross', 'twisted'] as const) check({ ...base, footprint, twist: footprint === 'twisted' ? 90 : 0, balconies: true }, footprint);
    for (const facade of ['glass_curtain', 'glass_stripes', 'concrete_grid', 'stone_cladding', 'brick', 'metal_panels', 'double_skin', 'terraced'] as const) check({ ...base, facade }, facade);
    for (const roof of ['flat', 'crown', 'spire', 'pyramid', 'dome', 'slanted', 'stepped', 'helipad', 'garden', 'lattice'] as const) check({ ...base, roof }, roof);
  });
  it('builds every extra, light mode and preset', () => {
    for (const e of ['rooftop_garden', 'pool', 'helipad', 'solar', 'observation_deck', 'rooftop_restaurant', 'mechanical', 'parking', 'plaza', 'fountain', 'trees', 'sky_bridge', 'wind_turbines']) check({ ...base, extras: [e] }, e);
    for (const exteriorLighting of ['none', 'warm', 'cool', 'rgb', 'facade_show'] as const) check({ ...base, exteriorLighting }, exteriorLighting);
    for (const p of SKYSCRAPER_PRESETS) check(p.spec, p.name);
  });
  it('handles 220 floors and construction stages', () => {
    const tall: SkyscraperSpec = { ...defaultSkyscraperSpec('megatall'), floors: 220, twist: 120, balconies: true };
    check(tall, '220');
    const tops = [0.2, 0.5, 0.9].map((progress) => build(tall, { ...O, progress }).maxY);
    expect(tops[0]).toBeLessThan(tops[1]);
    expect(tops[1]).toBeLessThan(tops[2]);
  });
  it('yields often enough to slice across frames', () => {
    const tall = sanitizeSpec({ ...base, floors: 220, floorHeight: 3.4, balconies: true, footprint: 'twisted', twist: 120 }), m = new MeshBuilder(4096);
    for (const s of buildTower(m, tall, O)) void s; // warm up
    const slices: number[] = []; m.reset();
    for (const it = buildTower(m, tall, O); ;) { const t = performance.now(), d = it.next().done; slices.push(performance.now() - t); if (d) break; }
    expect(slices.length).toBeGreaterThan(30);
    expect(slices.sort((a, b) => a - b)[Math.floor(slices.length * 0.95)]).toBeLessThan(4);
  });
  it('shares meshes between identical designs only', () => {
    expect(towerKey(base, O)).toBe(towerKey({ ...base, name: 'Other' }, O));
    expect(towerKey(base, O)).not.toBe(towerKey({ ...base, floors: base.floors + 1 }, O));
  });
});
