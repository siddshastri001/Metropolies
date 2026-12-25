import { describe, expect, it } from 'vitest';
import { HALF_WORLD, TERRAIN_RES, type Building, type DecorationKind, type Road } from '../src/core/types';
import { DEFAULT_GRAPHICS_SETTINGS } from '../src/core/settings';
import { BUILDING_CATALOG, DECORATION_CATALOG } from '../src/world/catalog';
import { ROAD_TYPES } from '../src/world/roads';
import { createTerrain, terrainAt } from '../src/world/terrain';
import { buildBuilding } from '../src/render/buildings';
import { emptySinks } from '../src/render/buildingKit';
import { Occupancy, overlayRamp, scatterTrees, terrainNormals, terrainSplat } from '../src/render/fields';
import { FlatBatch, triangulate } from '../src/render/flat';
import { InstanceList, PropPool } from '../src/render/instances';
import { computeLighting, sunElevation, windowLitFraction } from '../src/render/lighting';
import { aabbInFrustum, frustumPlanes, hexToRgb, invert, keepByDensity, lookAt, mat4, multiply, perspective, transformPoint } from '../src/render/math';
import { MeshBuilder } from '../src/render/MeshBuilder';
import { OrbitCamera } from '../src/render/OrbitCamera';
import { buildPersonMesh, buildPropMesh, buildVehicleMesh, DECORATION_PROP, PROP_KINDS, VEHICLE_KINDS, VEHICLE_SIZE } from '../src/render/props';
import { raycastHeight } from '../src/render/Renderer';
import { buildRoads } from '../src/render/roadMesh';
import { buildJunctions, buildRoadGeo, edgeMeet } from '../src/render/roadNetwork';
import { FRAME_BLOCK } from '../src/render/shaders';

const flat = (): number => 10;
const street = ROAD_TYPES.find((r) => r.laneCount === 2)!.id;
const avenue = ROAD_TYPES.find((r) => r.laneCount === 6)!.id;
const road = (id: string, pts: [number, number][], extra: Partial<Road> = {}): Road =>
  ({ id, typeId: street, points: pts.map(([x, z]) => ({ x, z })), elevation: 'ground', heightOffset: 0, ...extra }) as Road;

/** Every index in range, every position finite, bounds sane. */
function checkMesh(m: MeshBuilder, label: string, limit = 2000): void {
  const bytes = m.vertexBytes(), f = new Float32Array(bytes.slice().buffer), stride = bytes.length / m.vertexCount / 4;
  let bad = 0;
  for (let v = 0; v < m.vertexCount; v++) for (let k = 0; k < 3; k++) { const p = f[v * stride + k]; if (!Number.isFinite(p) || Math.abs(p) > limit) bad++; }
  expect(bad, `${label}: bad positions`).toBe(0);
  let oob = 0;
  for (const i of m.indices()) if (i >= m.vertexCount) oob++;
  expect(oob, `${label}: indices out of range`).toBe(0);
  expect(m.indices().length % 3, label).toBe(0);
}

describe('math', () => {
  const P = perspective(mat4(), 1, 1.6, 1, 1000), V = lookAt(mat4(), 10, 40, 60, 0, 0, 0, 0, 1, 0), VP = multiply(mat4(), P, V);
  it('inverts a view-projection', () => {
    const inv = mat4();
    expect(invert(inv, VP)).toBe(true);
    multiply(inv, inv.slice(), VP).forEach((v, i) => expect(v).toBeCloseTo(i % 5 === 0 ? 1 : 0, 2));
  });
  it('projects the look target to the centre', () => {
    const o = [0, 0, 0, 0];
    transformPoint(o, VP, 0, 0, 0);
    expect(o[0] / o[3]).toBeCloseTo(0, 5);
    expect(o[1] / o[3]).toBeCloseTo(0, 5);
  });
  it('culls boxes behind the camera and keeps visible ones', () => {
    const f = frustumPlanes(new Float32Array(24), VP);
    expect(aabbInFrustum(f, -5, -5, -5, 5, 5, 5)).toBe(true);
    expect(aabbInFrustum(f, 0, 100, 300, 10, 110, 310)).toBe(false);
  });
  it('survives a view direction parallel to up', () => {
    expect([...lookAt(mat4(), 0, 100, 0, 0, 0, 0, 0, 1, 0)].every(Number.isFinite)).toBe(true);
  });
  it('parses colours and applies density', () => {
    expect(hexToRgb('#ff8000')).toEqual([255, 128, 0]);
    expect(hexToRgb('nope', [1, 2, 3])).toEqual([1, 2, 3]);
    const kept = (d: number): number => Array.from({ length: 500 }, (_, i) => keepByDensity(i, d)).filter(Boolean).length;
    expect(kept(0)).toBe(0);
    expect(kept(1)).toBe(500);
    expect(kept(0.5)).toBeGreaterThan(180);
    expect(kept(0.5)).toBeLessThan(320);
  });
});

describe('instances', () => {
  it('clamps tints instead of wrapping them', () => {
    const l = new InstanceList(1);
    l.push(1, 2, 3, 0, 1, 1, 1, 290, -5, 100);
    l.push(4, 5, 6, 0, 1, 1, 1);
    expect([...l.u.slice(28, 32)]).toEqual([255, 0, 100, 255]);
    expect(l.f[8]).toBe(4);
  });
});

describe('lighting', () => {
  const clear = { cloudCover: 0.1, intensity: 0, kind: 'clear', precipitation: 0 } as const;
  it('has a day, a night and finite colours all round the clock', () => {
    for (let h = 0; h < 24; h += 0.25) {
      const L = computeLighting(h, clear);
      for (const v of [...L.lightDir, ...L.lightColor, ...L.zenith, ...L.horizon, ...L.ambientSky, L.exposure]) expect(Number.isFinite(v)).toBe(true);
      expect(L.lightDir[1]).toBeGreaterThan(0);
      expect(Math.hypot(...L.lightDir)).toBeCloseTo(1, 3);
    }
    expect(computeLighting(13, clear).day).toBeGreaterThan(0.95);
    expect(computeLighting(0, clear).night).toBeGreaterThan(0.95);
    expect(sunElevation(12)).toBeGreaterThan(0.8);
    expect(sunElevation(0)).toBeLessThan(0);
  });
  it('dims direct light in storms and lights homes in the evening', () => {
    const storm = computeLighting(13, { cloudCover: 1, intensity: 1, kind: 'storm', precipitation: 1 });
    expect(storm.lightColor[0]).toBeLessThan(computeLighting(13, clear).lightColor[0] * 0.5);
    expect(windowLitFraction('home', 21)).toBeGreaterThan(windowLitFraction('home', 3));
  });
});

describe('roads', () => {
  it('meets perpendicular kerbs at the crossing half width', () => {
    expect(edgeMeet(4, 7, Math.PI / 2)).toBeCloseTo(7, 5);
  });
  it('joins crossings but keeps grade-separated roads apart', () => {
    const geos = (b: Partial<Road>) => [road('a', [[-100, 0], [100, 0]]), road('b', [[0, -100], [0, 100]], b)].map((r, i) => buildRoadGeo(r, i, flat, 5)!);
    const cross = buildJunctions(geos({})).filter((j) => j.arms.length >= 3);
    expect(cross).toHaveLength(1);
    expect(cross[0].arms).toHaveLength(4);
    expect(Math.hypot(cross[0].x, cross[0].z)).toBeLessThan(1);
    expect(buildJunctions(geos({ elevation: 'bridge', heightOffset: 9 })).filter((j) => j.arms.length >= 3)).toHaveLength(0);
  });
  it('builds finite ribbons for every road type, curves, bridges, tunnels and degenerate input', () => {
    const roads: Road[] = ROAD_TYPES.map((t, i) => road(`t${i}`, [[-800, i * 60 - 900], [0, i * 60 - 880], [700, i * 60 - 900]], { typeId: t.id }));
    roads.push(road('x', [[0, -950], [0, 900]], { typeId: avenue }), road('br', [[900, -300], [900, 300]], { elevation: 'bridge', heightOffset: 9 }));
    roads.push(road('tn', [[1000, -300], [1000, 300]], { elevation: 'tunnel', heightOffset: -9 }), road('ring', [[1300, 0], [1400, 100], [1500, 0], [1400, -100]], { closed: true }), road('dot', [[5, 5], [5, 5]]));
    const r = buildRoads(roads, (x, z) => 10 + Math.sin(x / 90) * 4 + Math.cos(z / 70) * 3, { spacing: 7, detail: 2, treeDensity: 1, waterLevel: 0 });
    let verts = 0;
    for (const b of [...r.ribbons, ...r.tunnels]) {
      if (!b?.vertexCount) continue;
      verts += b.vertexCount;
      const f = new Float32Array(b.vertexBytes().slice().buffer);
      for (let v = 0; v < b.vertexCount; v++) if (![0, 1, 2, 4, 5].every((k) => Number.isFinite(f[v * 10 + k]))) throw new Error(`bad road vertex ${v}`);
    }
    expect(verts).toBeGreaterThan(5000);
    expect(r.tunnels.some((t) => t && t.vertexCount > 0)).toBe(true);
    expect(r.props.cells.size).toBeGreaterThan(2);
  });
});

describe('meshes', () => {
  const mk = (t: (typeof BUILDING_CATALOG)[number], extra: Partial<Building> = {}): Building =>
    ({ id: 'b', templateId: t.id, name: t.name, x: 0, z: 0, rotation: 0.4, width: t.width, depth: t.depth, height: t.height, floors: t.floors, style: t.style, palette: t.palette, zone: t.zone, status: 'active', constructionProgress: 1, level: 2, variant: 1, modules: [], powered: true, ...extra }) as unknown as Building;
  it('builds every catalogue building', () => {
    const m = new MeshBuilder(4096);
    for (const t of BUILDING_CATALOG) {
      m.reset();
      const sinks = emptySinks();
      sinks.props = new PropPool();
      buildBuilding(m, { building: mk(t), template: t, baseY: 10, foundation: 2, detail: 2, seed: 99 }, sinks, 1);
      let props = 0; // plazas and parks are mostly instanced trees and furniture
      for (const c of sinks.props.cells.values()) for (const l of c) props += l?.count ?? 0;
      expect(m.vertexCount, t.id).toBeGreaterThan(0);
      expect(m.vertexCount + props * 20, t.id).toBeGreaterThan(60);
      checkMesh(m, t.id);
    }
  });
  it('builds construction, abandoned and unknown-template buildings', () => {
    const m = new MeshBuilder(1024), t = BUILDING_CATALOG[3];
    for (const e of [{ status: 'construction', constructionProgress: 0 }, { status: 'construction', constructionProgress: 0.6 }, { status: 'abandoned' }] as Partial<Building>[]) {
      m.reset();
      buildBuilding(m, { building: mk(t, e), template: t, baseY: 0, foundation: 1, detail: 1, seed: 1 }, emptySinks(), 1);
      checkMesh(m, JSON.stringify(e));
    }
    m.reset();
    buildBuilding(m, { building: mk(t, { templateId: 'gone' }), template: undefined, baseY: 0, foundation: 1, detail: 0, seed: 1 }, emptySinks(), 1);
    checkMesh(m, 'unknown');
    expect(m.vertexCount).toBeGreaterThan(0);
  });
  it('builds every prop, vehicle and person at both LODs', () => {
    for (const lod of [0, 1] as const) {
      for (const k of PROP_KINDS) checkMesh(buildPropMesh(k, lod), `${k}${lod}`, 60);
      for (const k of VEHICLE_KINDS) {
        const m = buildVehicleMesh(k, lod);
        checkMesh(m, `${k}${lod}`, 60);
        expect(Math.abs(m.maxZ - m.minZ - VEHICLE_SIZE[k][2]), `${k} length`).toBeLessThan(VEHICLE_SIZE[k][2] * 0.25);
      }
      checkMesh(buildPersonMesh(lod), 'person', 3);
    }
  });
  it('maps every decoration kind to a mesh', () => {
    for (const d of DECORATION_CATALOG) expect(PROP_KINDS).toContain(DECORATION_PROP[d.kind as DecorationKind]);
  });
});

describe('fields', () => {
  const t = createTerrain('valley', 7);
  it('encodes terrain normals and material weights', () => {
    const n = terrainNormals(new Float32Array(TERRAIN_RES * TERRAIN_RES).fill(5));
    expect([n[0], n[1], n[2], n[3]]).toEqual([127, 127, 0, 255]);
    const [a, b] = terrainSplat(t.materials);
    for (let i = 0; i < t.materials.length; i += 97) expect([0, 1, 2, 3].reduce((s, k) => s + a[i * 4 + k] + b[i * 4 + k], 0)).toBe(255);
  });
  it('scatters deterministic trees that avoid roads and water', () => {
    const occ = new Occupancy(), h = terrainAt(t);
    occ.rect(0, 0, 1000, 1000, 0, 1);
    const p = scatterTrees(t, h, 7, 1, occ, 'valley'), q = scatterTrees(t, h, 7, 1, occ, 'valley');
    let n = 0, n2 = 0;
    for (const c of p.cells.values()) for (const l of c) if (l) for (let i = 0; i < l.count; i++) { n++; const x = l.f[i * 8], z = l.f[i * 8 + 2]; if (Math.abs(x) < 495 && Math.abs(z) < 495) throw new Error('tree on road'); if (l.f[i * 8 + 1] < t.waterLevel) throw new Error('tree in water'); }
    for (const c of q.cells.values()) for (const l of c) n2 += l?.count ?? 0;
    expect(n).toBeGreaterThan(500);
    expect(n2).toBe(n);
    expect(scatterTrees(t, h, 7, 0, occ, 'valley').cells.size).toBe(0);
  });
  it('gives overlays distinct ramps', () => {
    const a = overlayRamp('traffic');
    expect(a).toHaveLength(1024);
    expect([...a.slice(0, 3)]).not.toEqual([...a.slice(1020, 1023)]);
  });
});

describe('previews', () => {
  it('triangulates concave polygons without losing area, in either winding', () => {
    const L = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]].map(([x, z]) => ({ x, z }));
    for (const p of [L, [...L].reverse()]) expect(triangulate(p).reduce((s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / 2, 0)).toBeCloseTo(64, 4);
    expect(triangulate([{ x: 0, z: 0 }])).toEqual([]);
  });
  it('drapes lines on the ground', () => {
    const b = new FlatBatch((x) => x);
    b.line([{ x: 0, z: 0 }, { x: 40, z: 0 }], 2, [255, 0, 0, 1], 0.5);
    expect(b.count).toBeGreaterThan(0);
    for (let i = 0; i < b.count; i++) expect(b.f[i * 7 + 1]).toBeCloseTo(b.f[i * 7] + 0.5, 4);
  });
});

describe('camera', () => {
  it('round-trips screen rays through projection', () => {
    const c = new OrbitCamera(1280, 720);
    c.focusOn(100, -50, 12);
    for (let i = 0; i < 240; i++) c.update(1 / 60);
    for (const [sx, sy] of [[640, 360], [200, 500], [1100, 640]]) {
      const { origin: o, dir: d } = c.screenRay(sx, sy), p = c.project(o.x + d.x * 200, o.y + d.y * 200, o.z + d.z * 200);
      expect(p.x).toBeCloseTo(sx, 0);
      expect(p.y).toBeCloseTo(sy, 0);
    }
  });
  it('stays finite in every mode under extreme input', () => {
    const c = new OrbitCamera(800, 600);
    for (const m of ['aerial', 'satellite', 'street', 'first_person', 'third_person', 'cinematic', 'road_inspection'] as const) {
      c.setMode(m); c.rotate(5000, -5000); c.zoomBy(400); c.zoomBy(-900); c.panBy(1e5, -1e5);
      for (let i = 0; i < 40; i++) c.update(0.1);
      const s = c.getState();
      expect([s.position.x, s.position.y, s.position.z, s.target.x, s.target.y, s.target.z, s.fov].every(Number.isFinite), m).toBe(true);
      expect(Math.abs(s.target.x)).toBeLessThan(HALF_WORLD * 2);
    }
  });
  it('raycasts the heightfield', () => {
    const hit = raycastHeight(flat, 0, 110, 0, 0.6, -0.8, 0)!;
    expect(hit.x).toBeCloseTo(75, 1);
    expect(hit.y).toBe(10);
    expect(raycastHeight(flat, 0, 110, 0, 0, 0.5, 0.86)).toBeNull();
  });
});

describe('contracts', () => {
  it('keeps the frame uniform block at the size the renderer uploads', () => {
    const mats = [...FRAME_BLOCK.matchAll(/mat4 \w+(?:\[(\d+)\])?/g)].reduce((s, m) => s + Number(m[1] ?? 1), 0);
    const vecs = [...FRAME_BLOCK.matchAll(/vec4 ([^;]+);/g)].reduce((s, m) => s + m[1].split(',').length, 0);
    expect(mats * 16 + vecs * 4).toBe(148);
    expect(DEFAULT_GRAPHICS_SETTINGS.shadowQuality).toBeGreaterThan(0);
  });
});
