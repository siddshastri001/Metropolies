/** Road ribbons, kerbs, junction surfaces, bridges, tunnels and street furniture. */
import { HALF_WORLD, WORLD_SIZE, type RGB, type Road, type RoadSurface } from '../core/types';
import { clamp } from '../core/geometry';
import { hash2 } from './math';
import { MAT, MeshBuilder } from './MeshBuilder';
import { PropPool, type LightSource } from './instances';
import { buildTrackside, GAUGE, trackOffsets, type StationStop } from './rails';
import { CORRIDOR_ID, gapAt, RAIL_CORRIDORS, RoadIndex, surfaceY, TUNNEL_LEVELS } from './roadGeo';
import { buildBridge, buildElevated, edgeWidth, leafOf, runs, structStations, type StructCtx } from './structures';
import { buildTunnel, tunnelLevelIndex } from './tunnels';
import {
  buildJunctions, buildRoadGeo, pointAt,
  type Arm, type HeightAt, type Junction, type RoadGeo, type RoadPoint3, type RoadSection,
} from './roadNetwork';

export const ROAD_STRIDE = 40;
export const CHUNKS = 8;
const CHUNK = WORLD_SIZE / CHUNKS;
export const chunkIndex = (x: number, z: number): number =>
  clamp(Math.floor((z + HALF_WORLD) / CHUNK), 0, CHUNKS - 1) * CHUNKS + clamp(Math.floor((x + HALF_WORLD) / CHUNK), 0, CHUNKS - 1);

/** Ribbon surface kinds (shader vKind). */
export const RK = { Asphalt: 0, Walk: 1, Kerb: 2, Green: 3, Concrete: 4, Tunnel: 5, Rail: 6, Channel: 7 } as const;
export const TAGF = { Dashed: 1, DoubleYellow: 2, Hazard: 16, Forward: 32, Deck: 64, Interior: 128 } as const;

const SURFACE: Record<RoadSurface, number> = { asphalt: 0, concrete: 1, cobblestone: 2, brick: 3, gravel: 4 };
/** Shader surface codes beyond the catalogue ones. */
export const SURF = { Tile: 5, Ballast: 6, SlabTrack: 7, Timber: 8, Steel: 9, TramStreet: 10 } as const;
export function surfaceCode(g: RoadGeo): number {
  if (RAIL_CORRIDORS.has(g.corridor)) return g.corridor === 'tram' ? SURF.TramStreet : g.tunnel ? (g.tunnel.floorMaterial === 'ballast' ? SURF.Ballast : SURF.SlabTrack) : g.corridor === 'metro' ? SURF.SlabTrack : SURF.Ballast;
  if (g.tunnel) return g.tunnel.floorMaterial === 'tile' ? SURF.Tile : g.tunnel.floorMaterial === 'concrete' ? 1 : g.tunnel.floorMaterial === 'ballast' ? SURF.Ballast : SURFACE[g.spec.surface] ?? 0;
  if (g.bridge?.type === 'pedestrian') { if (g.bridge.material === 'timber') return SURF.Timber; if (g.bridge.material === 'steel' || g.bridge.material === 'composite') return SURF.Steel; }
  return SURFACE[g.spec.surface] ?? 0;
}

export class RibbonBuilder {
  private buf = new ArrayBuffer(ROAD_STRIDE * 128);
  private f = new Float32Array(this.buf);
  private i8 = new Int8Array(this.buf);
  private u8 = new Uint8Array(this.buf);
  private idx = new Uint32Array(384);
  vertexCount = 0; indexCount = 0;
  minX = Infinity; minY = Infinity; minZ = Infinity; maxX = -Infinity; maxY = -Infinity; maxZ = -Infinity;
  /** Current constant attributes. */
  kind = 0; a: [number, number, number, number] = [0, 0, 0, 0]; b: [number, number, number, number] = [0, 0, 0, 0]; hw = 0;

  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, lat: number, s: number, jd: number): number {
    if ((this.vertexCount + 1) * ROAD_STRIDE > this.buf.byteLength) {
      const n = new ArrayBuffer(this.buf.byteLength * 2);
      new Uint8Array(n).set(this.u8);
      this.buf = n; this.f = new Float32Array(n); this.i8 = new Int8Array(n); this.u8 = new Uint8Array(n);
    }
    const i = this.vertexCount++, f = i * 10, k = i * 40;
    this.f[f] = x; this.f[f + 1] = y; this.f[f + 2] = z;
    this.i8[k + 12] = nx * 127; this.i8[k + 13] = ny * 127; this.i8[k + 14] = nz * 127; this.i8[k + 15] = this.kind;
    this.f[f + 4] = lat; this.f[f + 5] = s; this.f[f + 6] = jd; this.f[f + 7] = this.hw;
    this.u8.set(this.a, k + 32); this.u8.set(this.b, k + 36);
    if (x < this.minX) this.minX = x; if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y; if (y > this.maxY) this.maxY = y;
    if (z < this.minZ) this.minZ = z; if (z > this.maxZ) this.maxZ = z;
    return i;
  }
  tri(a: number, b: number, c: number): void {
    if (this.indexCount + 3 > this.idx.length) { const n = new Uint32Array(this.idx.length * 2); n.set(this.idx); this.idx = n; }
    this.idx[this.indexCount++] = a; this.idx[this.indexCount++] = b; this.idx[this.indexCount++] = c;
  }
  append(o: RibbonBuilder): void {
    if (!o.vertexCount) return;
    const need = (this.vertexCount + o.vertexCount) * ROAD_STRIDE, base = this.vertexCount;
    if (need > this.buf.byteLength) { const n = new ArrayBuffer(Math.max(need, this.buf.byteLength * 2)); new Uint8Array(n).set(this.u8); this.buf = n; this.f = new Float32Array(n); this.i8 = new Int8Array(n); this.u8 = new Uint8Array(n); }
    this.u8.set(o.vertexBytes(), base * ROAD_STRIDE); this.vertexCount += o.vertexCount;
    if (this.indexCount + o.indexCount > this.idx.length) { const n = new Uint32Array(Math.max(this.indexCount + o.indexCount, this.idx.length * 2)); n.set(this.idx); this.idx = n; }
    for (let i = 0; i < o.indexCount; i++) this.idx[this.indexCount++] = o.idx[i] + base;
    this.minX = Math.min(this.minX, o.minX); this.minY = Math.min(this.minY, o.minY); this.minZ = Math.min(this.minZ, o.minZ);
    this.maxX = Math.max(this.maxX, o.maxX); this.maxY = Math.max(this.maxY, o.maxY); this.maxZ = Math.max(this.maxZ, o.maxZ);
  }
  vertexBytes(): Uint8Array { return this.u8.subarray(0, this.vertexCount * ROAD_STRIDE); }
  indices(): Uint32Array { return this.idx.subarray(0, this.indexCount); }
  position(i: number): [number, number, number] { return [this.f[i * 10], this.f[i * 10 + 1], this.f[i * 10 + 2]]; }
}

/** Triangles for the top-down ground map: x, z, then vec4 shader payload. */
export class GroundBatch {
  f = new Float32Array(6 * 64);
  count = 0;
  v(x: number, z: number, a: number, b: number, c: number, d: number): void {
    if ((this.count + 1) * 6 > this.f.length) { const n = new Float32Array(this.f.length * 2); n.set(this.f); this.f = n; }
    this.f.set([x, z, a, b, c, d], this.count++ * 6);
  }
  append(o: GroundBatch): void {
    const need = (this.count + o.count) * 6;
    if (need > this.f.length) { const n = new Float32Array(Math.max(need, this.f.length * 2)); n.set(this.f); this.f = n; }
    this.f.set(o.data(), this.count * 6); this.count += o.count;
  }
  data(): Float32Array { return this.f.subarray(0, this.count * 6); }
}

export interface RoadMeshOptions {
  /** Longitudinal spacing in metres. */
  spacing: number;
  /** 0..2 richness of street furniture. */
  detail: number;
  treeDensity: number;
  waterLevel: number;
  /** Transit stops; rail corridors get platforms beside theirs. */
  stations?: StationStop[];
}

/** Geometry contributed by one road or junction, or merged for the whole map. */
export interface RoadPieces {
  /** Per 8x8 world chunk. */
  ribbons: (RibbonBuilder | undefined)[];
  structures: (MeshBuilder | undefined)[];
  /** Per underground level (0 = level 1), drawn separately so the underground view can filter them. */
  tunnels: (RibbonBuilder | undefined)[];
  interiors: (MeshBuilder | undefined)[];
  props: PropPool;
  lights: LightSource[];
  field: GroundBatch;
  cuts: GroundBatch;
  lampPools: GroundBatch;
}
export interface RoadBuildResult extends RoadPieces { geos: RoadGeo[]; junctions: Junction[] }

const pieces = (): RoadPieces => ({ ribbons: [], structures: [], tunnels: [], interiors: [], props: new PropPool(), lights: [], field: new GroundBatch(), cuts: new GroundBatch(), lampPools: new GroundBatch() });
const KERB = 0.16;
const P = (): RoadPoint3 => ({ x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 });

export interface RoadUpdate { result: RoadBuildResult; dirtyChunks: Set<number>; dirtyLevels: Set<number>; rebuilt: number; reused: number }
interface GeoEntry { sig: string; ground: number; geo: RoadGeo | null; box: [number, number, number, number] }

/**
 * Incremental road mesher. Every road and junction owns a cached fragment keyed by its own geometry plus whatever its neighbours
 * change about it, so editing one road only rebuilds that road, the junctions it touches and the chunks they lie in.
 */
export class RoadCache {
  private geos = new Map<string, GeoEntry>();
  private frags = new Map<string, RoadPieces>();
  private slots = new Map<string, number>();
  private free: number[] = [];
  private nextSlot = 0; private uid = 1;
  private optKey = ''; private terrain: unknown = null;

  slotOf(id: string): number | undefined { return this.slots.get(id); }

  /** `terrainKey` must change whenever the heightfield does. */
  update(roads: Road[], h: HeightAt, opt: RoadMeshOptions, terrainKey: unknown = 0): RoadUpdate {
    const key = JSON.stringify([opt.spacing, opt.detail, opt.treeDensity, opt.waterLevel]);
    if (key !== this.optKey) { this.optKey = key; this.frags.clear(); }
    const moved = terrainKey !== this.terrain; this.terrain = terrainKey;
    // 1. resolved geometry
    const alive = new Set<string>(), geos: RoadGeo[] = [];
    for (const r of roads) {
      if (alive.has(r.id)) continue;
      alive.add(r.id);
      const sig = roadSignature(r); let e = this.geos.get(r.id);
      if (!e || e.sig !== sig || (moved && e.ground !== groundHash(e.geo, h))) {
        let slot = this.slots.get(r.id); if (slot === undefined) { slot = this.free.pop() ?? this.nextSlot++; this.slots.set(r.id, slot); }
        const geo = buildRoadGeo(r, slot, h, 4, this.uid++), box: GeoEntry['box'] = [Infinity, Infinity, -Infinity, -Infinity];
        if (geo) { const w = geo.hw + geo.sw + 6; for (const p of geo.samples) { box[0] = Math.min(box[0], p.x - w); box[1] = Math.min(box[1], p.z - w); box[2] = Math.max(box[2], p.x + w); box[3] = Math.max(box[3], p.z + w); } }
        e = { sig, geo, box, ground: groundHash(geo, h) }; this.geos.set(r.id, e);
      } else if (e.geo) e.geo.road = r;
      if (e.geo) geos.push(e.geo);
    }
    for (const id of [...this.geos.keys()]) if (!alive.has(id)) { this.geos.delete(id); const s = this.slots.get(id); if (s !== undefined) { this.slots.delete(id); this.free.push(s); } }
    const junctions = buildJunctions(geos), stops = opt.stations ?? [];
    // 2. fragments
    const next = new Map<string, RoadPieces>(), dirtyChunks = new Set<number>(), dirtyLevels = new Set<number>();
    let index: RoadIndex | null = null, rebuilt = 0, reused = 0;
    const touch = (f: RoadPieces): void => { for (const l of [f.ribbons, f.structures]) l.forEach((b, i) => { if (b) dirtyChunks.add(i); }); for (const l of [f.tunnels, f.interiors]) l.forEach((b, i) => { if (b) dirtyLevels.add(i); }); };
    const fragment = (k: string, make: (out: RoadPieces) => void): void => {
      let f = this.frags.get(k);
      if (f) reused++; else { f = pieces(); make(f); rebuilt++; touch(f); }
      next.set(k, f);
    };
    for (const g of geos) {
      let k = `r${g.uid}`;
      for (const s of g.sections) k += `|${s.s0.toFixed(2)},${s.s1.toFixed(2)},${armKey(s.n0, s.a0)},${armKey(s.n1, s.a1)}`;
      for (const q of g.crossings) k += `x${q.s.toFixed(1)},${q.half.toFixed(1)}`;
      if (g.mode === 'deck') { const e = this.geos.get(g.road.id)!.box; for (const o of geos) if (o !== g && o.mode !== 'tunnel') { const b = this.geos.get(o.road.id)!.box; if (b[0] < e[2] && b[2] > e[0] && b[1] < e[3] && b[3] > e[1]) k += `u${o.uid}`; } }
      if (RAIL_CORRIDORS.has(g.corridor)) for (const q of stops) { const b = this.geos.get(g.road.id)!.box; if (q.x > b[0] - 30 && q.x < b[2] + 30 && q.z > b[1] - 30 && q.z < b[3] + 30) k += `p${q.x.toFixed(0)},${q.z.toFixed(0)}${q.mode}`; }
      fragment(k, (out) => new RoadEmitter(g, h, opt, out, (index ??= new RoadIndex(geos))).emit());
    }
    for (const j of junctions) {
      let k = `j${j.x.toFixed(1)},${j.z.toFixed(1)},${j.y.toFixed(1)}`;
      for (const a of j.arms) k += `|${a.geo.uid},${a.dir},${a.s.toFixed(1)},${armKey(null, a)}`;
      fragment(k, (out) => emitJunction(j, h, opt, out));
    }
    for (const [k, f] of this.frags) if (!next.has(k)) touch(f);
    this.frags = next;
    // 3. merge: chunk meshes only where something changed, flat lists always
    const result: RoadBuildResult = { ...pieces(), geos, junctions };
    for (const f of next.values()) {
      f.ribbons.forEach((b, i) => { if (b && dirtyChunks.has(i)) (result.ribbons[i] ??= new RibbonBuilder()).append(b); });
      f.structures.forEach((b, i) => { if (b && dirtyChunks.has(i)) (result.structures[i] ??= new MeshBuilder(1024)).append(b); });
      f.tunnels.forEach((b, i) => { if (b && dirtyLevels.has(i)) (result.tunnels[i] ??= new RibbonBuilder()).append(b); });
      f.interiors.forEach((b, i) => { if (b && dirtyLevels.has(i)) (result.interiors[i] ??= new MeshBuilder(1024)).append(b); });
      result.props.append(f.props); for (const l of f.lights) result.lights.push(l);
      result.field.append(f.field); result.cuts.append(f.cuts); result.lampPools.append(f.lampPools);
    }
    return { result, dirtyChunks, dirtyLevels, rebuilt, reused };
  }
}

const armKey = (n: Junction | null, a: Arm | null): string => (a ? `${n ? `${n.arms.length > 2 ? 1 : 0}${n.crosswalk ? 1 : 0}` : ''}${a.cut.toFixed(2)}/${a.s.toFixed(2)}/${a.inner[0].toFixed(2)}/${a.inner[1].toFixed(2)}/${a.outer[0].toFixed(2)}/${a.outer[1].toFixed(2)}` : '-');
/** Everything about a road record that affects its mesh. Bookkeeping and slowly drifting condition values are left out. */
export function roadSignature(r: Road): string {
  const { id: _i, name: _n, builtAtDay: _b, condition: c, curve: _c, speedLimit: _s, ...rest } = r;
  void _i; void _n; void _b; void _c; void _s;
  return JSON.stringify(rest) + (c?.open ? 'O' : '') + ((c?.lightingOk ?? 1) < 0.5 ? 'D' : '');
}
function groundHash(g: RoadGeo | null, h: HeightAt): number {
  if (!g) return 0;
  let v = 17; const w = g.hw + g.sw + 2;
  for (const p of g.samples) for (const o of [-w, 0, w]) v = Math.imul(v ^ Math.round(h(p.x + p.nx * o, p.z + p.nz * o) * 50), 16777619) >>> 0;
  return v;
}

/** One-shot build of the whole network. */
export function buildRoads(roads: Road[], heightAt: HeightAt, opt: RoadMeshOptions): RoadBuildResult { return new RoadCache().update(roads, heightAt, opt).result; }

const ribbonFor = (res: RoadPieces, x: number, z: number): RibbonBuilder => (res.ribbons[chunkIndex(x, z)] ??= new RibbonBuilder());
const structFor = (res: RoadPieces, x: number, z: number): MeshBuilder => (res.structures[chunkIndex(x, z)] ??= new MeshBuilder(128));

function terrainNormal(h: HeightAt, x: number, z: number, out: { x: number; y: number; z: number }): void {
  const dx = h(x + 6, z) - h(x - 6, z), dz = h(x, z + 6) - h(x, z - 6);
  const l = Math.hypot(dx, 12, dz);
  out.x = -dx / l; out.y = 12 / l; out.z = -dz / l;
}

export function setRoadAttributes(b: RibbonBuilder, g: RoadGeo, crosswalk: boolean, forward: boolean, extra = 0): void {
  const s = g.spec;
  const mk = g.road.markings, plain = mk === 'none' || g.corridor !== 'road' && g.corridor !== 'bicycle' || g.tags.has('pedestrian') || s.surface === 'gravel' || s.surface === 'cobblestone' || g.tags.has('service');
  b.hw = g.hw;
  b.a = [
    s.laneCount, Math.round(s.laneWidth * 20),
    (s.oneWay ? 1 : 0) | (g.tags.has('bus_lane') || mk === 'bus_lane' ? 2 : 0) | (s.hasBikeLane ? 4 : 0) | (s.hasParking ? 8 : 0) | (crosswalk && !plain ? 16 : 0)
      | (s.category === 'highway' ? 32 : 0) | (plain ? 64 : 0) | (g.tags.has('bike') ? 128 : 0),
    Math.round(s.medianWidth * 10),
  ];
  b.b = [surfaceCode(g) | (CORRIDOR_ID[g.corridor] << 4), g.index & 255, (g.index >> 8) & 255, (forward ? TAGF.Forward : 0) | extra | (mk === 'dashed' ? TAGF.Dashed : mk === 'double_yellow' ? TAGF.DoubleYellow : 0)];
}

class RoadEmitter {
  private p = P();
  private n = { x: 0, y: 1, z: 0 };
  private ground: boolean;
  private tunnel: boolean;

  private rail: boolean;

  constructor(private g: RoadGeo, private h: HeightAt, private opt: RoadMeshOptions, private res: RoadPieces, private index: RoadIndex) {
    this.tunnel = g.mode === 'tunnel';
    this.ground = g.mode === 'ground';
    this.rail = RAIL_CORRIDORS.has(g.corridor);
  }

  private y(x: number, z: number, p: RoadPoint3): number { return surfaceY(this.g, this.h, p, x, z) + (this.rail && this.ground ? 0.05 : 0); }
  private ribbon(x: number, z: number): RibbonBuilder { return this.tunnel ? (this.res.tunnels[tunnelLevelIndex(this.g)] ??= new RibbonBuilder()) : ribbonFor(this.res, x, z); }

  emit(): void {
    const g = this.g, leaf = leafOf(g);
    for (const whole of g.sections) {
      // an opened movable span carries its own roadway, so the ribbon stops at its joints
      const parts: RoadSection[] = leaf?.open && whole.s0 < leaf.s1 && whole.s1 > leaf.s0
        ? [{ ...whole, s1: Math.max(whole.s0, leaf.s0), n1: null, a1: null }, { ...whole, s0: Math.min(whole.s1, leaf.s1), n0: null, a0: null }] : [whole];
      for (const sec of parts) {
        if (sec.s1 - sec.s0 > 0.05) {
          if (g.corridor === 'water') this.channel(sec); else this.carriageway(sec);
          if (g.corridor === 'road') this.median(sec);
          this.furniture(sec);
        }
        if (g.corridor !== 'water') this.sides(sec);
      }
    }
    const c = this.context();
    if (this.rail) this.tracks();
    if (g.bridge) buildBridge(g, c); else if (g.elevated) buildElevated(g, c);
    if (this.tunnel) buildTunnel(g, { ...c, inside: () => this.interior(), cut: (a, b, w) => this.cut(a, b, w) });
    buildTrackside(g, this.tunnel ? { ...c, mesh: () => this.interior() } : c, this.opt.stations ?? [], g.crossings);
    this.groundField();
  }

  /** Inside the covered part of a tunnel: artificial light only. */
  private roofed(s: number): boolean { return this.tunnel && gapAt(this.g, s) < -(this.g.tunnel!.height + 0.7); }
  private interior(): MeshBuilder { return (this.res.interiors[tunnelLevelIndex(this.g)] ??= new MeshBuilder(1024)); }
  private context(): StructCtx {
    const { res, g } = this;
    return {
      h: this.h, water: this.opt.waterLevel, detail: this.opt.detail, mesh: (x, z) => structFor(res, x, z),
      light: (x, y, z, size, color, strength) => { res.lights.push({ x, y, z, size, color, strength }); },
      prop: (kind, x, y, z, rot, scale, color) => { res.props.add(kind, x, y, z, rot, scale, color); },
      blocked: (x, z, top, r) => this.index.blocked(g, x, z, top, r),
    };
  }

  private cut(s0: number, s1: number, w: number): void {
    const n = Math.max(1, Math.ceil((s1 - s0) / 3)), g = this.g;
    for (let i = 0; i < n; i++) strip(this.res.cuts, pointAt(g, s0 + ((s1 - s0) * i) / n, P()), pointAt(g, s0 + ((s1 - s0) * (i + 1)) / n, P()), w + 8, w, 0);
  }

  /** Two steel rails per track, continuous through turnouts. */
  private tracks(): void {
    const g = this.g, st = this.stations(0, g.length, false), far = (): number => 400, ex = this.extra(), flush = g.corridor === 'tram', top = flush ? 0.025 : 0.2, lo = flush ? 0 : 0.03;
    for (const o of trackOffsets(g)) for (const e of [-GAUGE / 2, GAUGE / 2]) {
      const l = o + e;
      this.sweep(st, 1, RK.Rail, (c) => l + (c ? 0.045 : -0.045), () => top, null, far, ex);
      if (!flush && this.opt.detail > 0) { this.sweep(st, 1, RK.Rail, () => l + 0.045, (c) => (c ? lo : top), () => [1, 0.1], far, ex); this.sweep(st, 1, RK.Rail, () => l - 0.045, (c) => (c ? top : lo), () => [-1, 0.1], far, ex); }
    }
  }

  private channel(sec: RoadSection): void {
    const hw = this.g.hw, far = (): number => 400;
    this.sweep(this.stations(sec.s0, sec.s1, false), 2, RK.Channel, (c) => -hw + hw * c, () => 0.55, null, far, this.extra());
  }

  private stations(s0: number, s1: number, mid: boolean): number[] {
    const len = s1 - s0;
    const n = Math.max(1, Math.ceil(len / this.opt.spacing));
    const out: number[] = [];
    for (let i = 0; i <= n; i++) out.push(s0 + (len * i) / n);
    if (mid) { const m = (s0 + s1) / 2; if (!out.some((v) => Math.abs(v - m) < 0.01)) { out.push(m); out.sort((a, b) => a - b); } }
    return out;
  }

  /**
   * Generic swept strip. `lat` gives lateral offset at column c (0..cols) and station fraction; `lift` its height above the road.
   */
  private sweep(
    stations: number[], cols: number, kind: number,
    lat: (c: number, s: number) => number, lift: (c: number) => number,
    normal: ((c: number) => [number, number]) | null, // [outward lateral, up]; null = follow surface
    jd: (s: number) => number, extra: number, crosswalk = false, split = Infinity, drop?: (x: number, z: number, y: number) => number,
  ): void {
    const p = this.p, nn = this.n;
    let prevBase = -1, prevB: RibbonBuilder | null = null, prevFwd = false, prevDark = false;
    const row = (b: RibbonBuilder, s: number): number => {
      pointAt(this.g, s, p);
      const base = b.vertexCount;
      for (let c = 0; c <= cols; c++) {
        const l = lat(c, s);
        const x = p.x + p.nx * l, z = p.z + p.nz * l;
        let y = this.y(x, z, p) + lift(c);
        if (drop && c === cols) y = drop(x, z, y);
        if (normal) { const [o, u] = normal(c); b.v(x, y, z, p.nx * o, u, p.nz * o, l, s, jd(s)); }
        else {
          if (this.ground) terrainNormal(this.h, x, z, nn); else { nn.x = 0; nn.y = 1; nn.z = 0; }
          b.v(x, y, z, nn.x, nn.y, nn.z, l, s, jd(s));
        }
      }
      return base;
    };
    for (let i = 0; i < stations.length - 1; i++) {
      const s = stations[i], e = stations[i + 1], m = (s + e) / 2;
      pointAt(this.g, m, p);
      const b = this.ribbon(p.x, p.z);
      const fwd = m > split;
      b.kind = kind;
      const dark = this.roofed(m);
      setRoadAttributes(b, this.g, crosswalk, fwd, extra | (dark ? TAGF.Interior : 0));
      let base = prevBase;
      if (b !== prevB || fwd !== prevFwd || dark !== prevDark || base < 0) base = row(b, s);
      const next = row(b, e);
      for (let c = 0; c < cols; c++) { b.tri(base + c, next + c, base + c + 1); b.tri(base + c + 1, next + c, next + c + 1); }
      prevBase = next; prevB = b; prevFwd = fwd; prevDark = dark;
    }
  }

  private jd(sec: RoadSection): (s: number) => number {
    const a = sec.n0 && sec.n0.arms.length > 2, b = sec.n1 && sec.n1.arms.length > 2;
    return (s) => Math.min(a ? s - sec.s0 : 400, b ? sec.s1 - s : 400);
  }

  private extra(): number { return this.ground ? 0 : TAGF.Deck; }

  private carriageway(sec: RoadSection): void {
    const g = this.g, hw = g.hw;
    const a = !!sec.n0 && sec.n0.arms.length > 2, b = !!sec.n1 && sec.n1.arms.length > 2;
    const cols = this.ground || g.mode === 'deck' ? clamp(Math.ceil((hw * 2) / 6), 2, 14) : 2;
    const cross = (a && !!sec.n0?.crosswalk) || (b && !!sec.n1?.crosswalk);
    const split = a && b ? (sec.s0 + sec.s1) / 2 : b ? -Infinity : Infinity;
    this.sweep(this.stations(sec.s0, sec.s1, a && b), cols, RK.Asphalt, (c) => -hw + (2 * hw * c) / cols, () => 0, null, this.jd(sec),
      this.extra(), cross && sec.s1 - sec.s0 > 14, split);
  }

  /** Sidewalks (or shoulders) with kerb faces and outer skirts, mitred at junction corners. */
  private sides(sec: RoadSection): void {
    const g = this.g, hw = g.hw, sw = g.sw;
    const len = sec.s1 - sec.s0;
    const walk = sw > 0.3 ? sw : 0.9;
    const top = sw > 0.3 ? KERB : 0.03;
    for (const side of [-1, 1] as const) {
      // inner / outer distances from each node; for arms pointing backwards left and right swap
      const pick = (arm: Arm | null, set: 'inner' | 'outer'): number => {
        if (!arm) return 0;
        const right = side === arm.dir ? 1 : 0;
        return sw > 0.3 ? arm[set][right] : arm.inner[right];
      };
      let i0 = (sec.a0?.s ?? 0) + pick(sec.a0, 'inner'), o0 = (sec.a0?.s ?? 0) + pick(sec.a0, 'outer');
      const end = sec.a1 ? sec.s1 + sec.a1.cut : sec.s1;
      let i1 = end - pick(sec.a1, 'inner'), o1 = end - pick(sec.a1, 'outer');
      if (!sec.a0) { i0 = o0 = sec.s0; }
      if (!sec.a1) { i1 = o1 = sec.s1; }
      if (i1 <= i0) continue;
      if (o1 < o0) o0 = o1 = (o0 + o1) / 2;
      const n = Math.max(1, Math.ceil(Math.max(len, i1 - i0) / this.opt.spacing));
      const st: number[] = [];
      for (let k = 0; k <= n; k++) st.push(k / n);
      this.sidePanels(st, side, hw, walk, top, (f, o) => (o ? o0 + (o1 - o0) * f : i0 + (i1 - i0) * f));
    }
  }

  private sidePanels(st: number[], side: 1 | -1, hw: number, w: number, top: number, at: (f: number, outer: boolean) => number): void {
    const p = this.p, nn = this.n, h = this.h;
    const kindTop = this.g.sw > 0.3 ? RK.Walk : this.g.spec.surface === 'gravel' && this.ground && !this.rail ? RK.Green : RK.Concrete;
    const pos = (f: number, outer: boolean, lift: number): [number, number, number] => {
      const s = at(f, outer);
      pointAt(this.g, s, p);
      const l = side * (outer ? hw + w : hw);
      const x = p.x + p.nx * l, z = p.z + p.nz * l;
      return [x, this.y(x, z, p) + lift, z];
    };
    for (let i = 0; i < st.length - 1; i++) {
      const extra = this.extra() | (this.roofed((at(st[i], false) + at(st[i + 1], false)) / 2) ? TAGF.Interior : 0);
      const A = pos(st[i], false, top), B = pos(st[i], true, top), C = pos(st[i + 1], false, top), D = pos(st[i + 1], true, top);
      const nx = p.nx * side, nz = p.nz * side;
      const b = this.ribbon((A[0] + D[0]) / 2, (A[2] + D[2]) / 2);
      const s0 = at(st[i], false), s1 = at(st[i + 1], false);
      const quad = (kind: number, q: [number, number, number][], n: [number, number, number] | null, flip: boolean, haz = 0): void => {
        b.kind = kind;
        setRoadAttributes(b, this.g, false, false, extra | haz);
        const base = b.vertexCount;
        q.forEach((v, k) => {
          let N = n;
          if (!N) { if (this.ground) { terrainNormal(h, v[0], v[2], nn); N = [nn.x, nn.y, nn.z]; } else N = [0, 1, 0]; }
          b.v(v[0], v[1], v[2], N[0], N[1], N[2], side * (k & 1 ? hw + w : hw), k < 2 ? s0 : s1, 400);
        });
        if (flip) { b.tri(base, base + 2, base + 1); b.tri(base + 1, base + 2, base + 3); } else { b.tri(base, base + 1, base + 2); b.tri(base + 1, base + 3, base + 2); }
      };
      // orientation: along-road x lateral; +side strips need opposite winding to -side strips
      quad(kindTop, [A, B, C, D], null, side > 0);
      if (top > 0.05 || !this.ground) quad(RK.Kerb, [A, [A[0], A[1] - top - 0.06, A[2]], C, [C[0], C[1] - top - 0.06, C[2]]], [-nx, 0, -nz], side < 0);
      if (this.ground) quad(RK.Kerb, [B, [B[0], B[1] - 1.6, B[2]], D, [D[0], D[1] - 1.6, D[2]]], [nx, 0, nz], side > 0);
    }
  }

  private median(sec: RoadSection): void {
    const g = this.g, m = g.spec.medianWidth;
    if (m < 1.2 || g.tags.has('pedestrian')) return;
    const pad = (n: Junction | null): number => (n && n.arms.length > 2 ? (n.crosswalk ? 5.2 : 1.5) : 0);
    const s0 = sec.s0 + pad(sec.n0), s1 = sec.s1 - pad(sec.n1);
    if (s1 - s0 < 5) return;
    const w = m / 2 - 0.45, st = this.stations(s0, s1, false);
    const far = (): number => 400;
    const ex = this.extra();
    const tram = g.tags.has('tram'), hwy = g.spec.category === 'highway' || !this.ground;
    this.sweep(st, 1, tram || hwy ? RK.Concrete : RK.Green, (c) => (c ? w : -w), () => 0.2, null, far, ex);
    this.sweep(st, 1, RK.Kerb, () => w, (c) => (c ? 0 : 0.2), () => [1, 0.1], far, ex);
    this.sweep(st, 1, RK.Kerb, () => -w, (c) => (c ? 0.2 : 0), () => [-1, 0.1], far, ex);
    if (tram) {
      for (const o of [-w * 0.8, -w * 0.25, w * 0.25, w * 0.8]) this.sweep(st, 1, RK.Kerb, (c) => o + (c ? 0.06 : -0.06), () => 0.23, null, far, ex);
    } else if (hwy) this.wall(st, 0, 0.16, 0.2, 0.95);
  }

  /** Low continuous wall (barrier, parapet) centred at a lateral offset. */
  private wall(st: number[], lat: number, half: number, y0: number, y1: number, kind: number = RK.Concrete): void {
    const far = (): number => 400, ex = this.extra();
    this.sweep(st, 1, kind, () => lat + half, (c) => (c ? y0 : y1), () => [1, 0.15], far, ex);
    this.sweep(st, 1, kind, () => lat - half, (c) => (c ? y1 : y0), () => [-1, 0.15], far, ex);
    this.sweep(st, 1, kind, (c) => lat + (c ? half : -half), () => y1, null, far, ex);
  }

  private furniture(sec: RoadSection): void {
    const g = this.g, { res, opt } = this, s = g.spec, len = sec.s1 - sec.s0;
    const hwy = s.category === 'highway';
    const st = this.stations(sec.s0, sec.s1, false);
    if (this.ground && g.tags.has('barrier') && len > 8) for (const side of [-1, 1]) this.wall(st, side * (g.hw + 0.55), 0.07, 0.45, 0.8);
    if (this.tunnel) return;
    const p = P();
    const pad0 = sec.n0 && sec.n0.arms.length > 2 ? 9 : 3, pad1 = sec.n1 && sec.n1.arms.length > 2 ? 9 : 3;

    // street lights
    const lit = !g.noLamps && (g.corridor === 'road' || g.corridor === 'pedestrian' || g.corridor === 'bicycle') && g.bridge?.type !== 'pedestrian' && g.road.streetlights !== false && s.surface !== 'gravel' && !g.tags.has('service');
    const wide = s.laneCount >= 4;
    if (lit && len > 16) {
      const gap = hwy ? 44 : s.laneCount <= 2 ? 30 : 36;
      const n = Math.max(1, Math.round((len - pad0 - pad1) / gap));
      for (let i = 0; i <= n; i++) {
        const at = sec.s0 + pad0 + ((len - pad0 - pad1) * i) / n;
        pointAt(g, at, p);
        const sides = s.medianWidth >= 2.4 && wide ? [0] : wide ? [-1, 1] : [i & 1 ? 1 : -1];
        for (const side of sides) {
          const l = side * (g.hw + 0.55);
          const x = p.x + p.nx * l, z = p.z + p.nz * l;
          const y = this.y(x, z, p) + 0.1;
          const rot = side === 0 ? Math.atan2(p.nx, p.nz) : Math.atan2(-p.nx * side, -p.nz * side); // arm (+Z) reaches over the road
          const k = s.laneCount <= 2 ? 0.82 : 1;
          res.props.add(side === 0 ? 'lamp2' : 'lamp', x, y, z, rot, k);
          for (const r of side === 0 ? [-1, 1] : [1]) {
            const lx = x + Math.sin(rot) * 2.4 * r * k, lz = z + Math.cos(rot) * 2.4 * r * k;
            res.lights.push({ x: lx, y: y + 8.1 * k, z: lz, size: 1.5, color: [255, 196, 120], strength: 0.9 });
            pool(res.lampPools, lx + Math.sin(rot) * r * 1.5, lz + Math.cos(rot) * r * 1.5, side === 0 ? 22 : 17, 0.4);
          }
        }
      }
    }
    // avenue trees
    if (g.tags.has('trees') && opt.treeDensity > 0 && this.ground) {
      const gap = 13 / clamp(opt.treeDensity, 0.3, 1);
      const n = Math.floor((len - pad0 - pad1) / gap);
      const median = s.medianWidth >= 2.5 && !g.tags.has('tram');
      for (let i = 0; i < n; i++) {
        for (const side of median ? [-1, 0, 1] : [-1, 1]) {
          const r = hash2(i + side * 7, g.index, 31);
          if (r < 0.12) continue;
          pointAt(g, sec.s0 + pad0 + 5 + (i + (side === 0 ? 0.5 : 0) + (r - 0.5) * 0.25) * gap, p);
          const l = side * (g.hw + Math.max(0.9, g.sw - 0.5));
          const x = p.x + p.nx * l, z = p.z + p.nz * l;
          const t = 0.86 + r * 0.28;
          const palm = side === 0 && g.index % 3 === 0;
          res.props.add(palm ? 'palm' : g.index % 2 ? 'neem' : 'oak', x, this.y(x, z, p) + 0.05, z, r * 6.28, palm ? 0.75 : 0.42 + r * 0.2, [235 * t, 250 * t, 225 * t]);
        }
        if (median && opt.detail > 0) {
          pointAt(g, sec.s0 + pad0 + 9 + (i + 0.1) * gap, p);
          res.props.add('bush', p.x, this.y(p.x, p.z, p) + 0.2, p.z, i, 0.8, [225, 245, 215]);
        }
      }
    }
    // parked cars along parking lanes
    if (s.hasParking && this.ground && opt.detail > 0) {
      const n = Math.floor((len - 24) / 6);
      for (let i = 0; i < n; i++) for (const side of [-1, 1]) {
        const r = hash2(i, g.index * 2 + side, 77);
        if (r > 0.34) continue;
        pointAt(g, sec.s0 + 15 + i * 6, p);
        const l = side * (g.hw - 1.12);
        const x = p.x + p.nx * l, z = p.z + p.nz * l;
        const c = CAR_COLORS[Math.floor(r * 29.4) % CAR_COLORS.length];
        res.props.add('parkedcar', x, this.y(x, z, p), z, Math.atan2(p.tx * side, p.tz * side), 1, c, 1, 40);
      }
    }
    // benches on generous sidewalks
    if (g.sw >= 2.4 && opt.detail > 1 && g.mode !== 'tunnel') {
      for (let q = 26; q < len - 20; q += 58) {
        const side = Math.floor(q) % 2 ? 1 : -1;
        pointAt(g, sec.s0 + q, p);
        const l = side * (g.hw + g.sw - 0.6), x = p.x + p.nx * l, z = p.z + p.nz * l;
        res.props.add('bench', x, this.y(x, z, p) + KERB, z, Math.atan2(-p.nx * side, -p.nz * side));
      }
    }
    if (hwy && len > 260 && opt.detail > 0 && g.road.signs !== false && g.corridor === 'road') for (let q = 130; q < len - 100; q += 620) this.gantry(sec.s0 + q);
    if (g.tags.has('toll') && len > 60) this.toll((sec.s0 + sec.s1) / 2);
  }

  private frame(s: number): { b: MeshBuilder; p: RoadPoint3 } {
    const p = pointAt(this.g, s, P());
    const b = structFor(this.res, p.x, p.z);
    b.ids(0, this.g.index * 97);
    b.origin(p.x, this.y(p.x, p.z, p), p.z, Math.atan2(p.tx, p.tz)); // local +Z along the road, +X to the left
    return { b, p };
  }

  private gantry(s: number): void {
    const { b } = this.frame(s), w = this.g.hw + 1;
    b.color([150, 156, 162]).mat(MAT.Metal);
    b.box(-w, -0.5, 0, 0.45, 8.3, 0.45).box(w, -0.5, 0, 0.45, 8.3, 0.45).box(0, 7.1, 0, w * 2, 0.35, 0.35).box(0, 7.9, 0, w * 2, 0.35, 0.35);
    b.color([28, 104, 70]).mat(MAT.Sign);
    for (const x of [-w * 0.48, w * 0.48]) b.box(x, 6.1, -0.35, Math.min(7.5, w * 0.8), 2.7, 0.14);
    b.color([235, 240, 238]).mat(MAT.Paint);
    for (const x of [-w * 0.48, w * 0.48]) { b.box(x, 7.7, -0.44, Math.min(5, w * 0.5), 0.35, 0.05); b.box(x, 6.9, -0.44, Math.min(3.6, w * 0.38), 0.3, 0.05); }
  }

  private toll(s: number): void {
    const { b } = this.frame(s), w = this.g.hw + 2, lw = this.g.spec.laneWidth;
    b.color([232, 236, 240]).mat(MAT.Paint).box(0, 5.6, 0, w * 2, 0.7, 14);
    b.color([24, 90, 150]).mat(MAT.Sign).box(0, 5.75, 7.05, w * 2, 0.45, 0.1).box(0, 5.75, -7.05, w * 2, 0.45, 0.1);
    for (let x = -w + 1; x <= w - 0.5; x += lw * 2) {
      b.color([170, 174, 178]).mat(MAT.Paint).box(x, 0, 5, 0.4, 5.6, 0.4).box(x, 0, -5, 0.4, 5.6, 0.4);
      b.color([225, 226, 222]).box(x, 0, 0, 1.3, 1.1, 3.2);
      b.color([120, 160, 180]).mat(MAT.Glass).box(x, 1.1, 0, 1.25, 1.3, 3);
      b.color([225, 226, 222]).mat(MAT.Paint).box(x, 2.4, 0, 1.6, 0.2, 3.6);
    }
  }

  /** Marks the ground map where this road replaces the terrain: everywhere at grade, and where decks touch down or cut into slopes. */
  private groundField(): void {
    if (this.tunnel) return;
    const g = this.g, w = edgeWidth(g), all = structStations(g, 6);
    for (const run of this.ground ? [all] : runs(structStations(g, 3), (s) => gapAt(g, s) < 0.9)) {
      let a = pointAt(g, run[0], P());
      for (let i = 1; i < run.length; i++) { const b = pointAt(g, run[i], P()); strip(this.res.field, a, b, w + 8.5, w, 0); a = b; }
    }
  }
}

export const CAR_COLORS: RGB[] = [
  [236, 238, 240], [198, 202, 206], [120, 126, 132], [44, 47, 52], [168, 36, 34], [34, 74, 138], [226, 224, 214], [92, 34, 32], [208, 160, 60], [54, 92, 82],
];

function strip(b: GroundBatch, p: RoadPoint3, q: RoadPoint3, reach: number, half: number, bias: number): void {
  const v = (e: RoadPoint3, side: number): void => b.v(e.x + e.nx * reach * side, e.z + e.nz * reach * side, reach * side, half, bias, 0);
  v(p, -1); v(q, -1); v(p, 1);
  v(p, 1); v(q, -1); v(q, 1);
}

/** Radial light pool (or cone) as a quad with unit-square payload. */
export function pool(b: GroundBatch, x: number, z: number, r: number, strength: number): void {
  const c: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  for (const [u, v] of c) b.v(x + u * r, z + v * r, u, v, strength, 0);
}

function emitJunction(j: Junction, h: HeightAt, opt: RoadMeshOptions, res: RoadPieces): void {
  const p = P();
  const under = j.arms.filter((a) => a.geo.mode === 'tunnel'), tunnel = under.length === j.arms.length && j.y < h(j.x, j.z) - 2.5;
  const ground = !tunnel && Math.abs(j.y - 0.15 - h(j.x, j.z)) < 0.6;
  const b = tunnel ? (res.tunnels[tunnelLevelIndex(under[0].geo)] ??= new RibbonBuilder()) : ribbonFor(res, j.x, j.z);
  const main = j.arms.reduce((a, c) => (c.geo.hw > a.geo.hw ? c : a)).geo;
  const rim: [number, number, number][] = [];
  const at = (a: Arm, dist: number, side: number): [number, number, number] => {
    pointAt(a.geo, a.s + a.dir * dist, p);
    const l = side * a.dir * a.geo.hw; // side +1 = right when leaving the node
    const x = p.x + p.nx * l, z = p.z + p.nz * l;
    return [x, ground ? h(x, z) + 0.15 : surfaceY(a.geo, h, p, x, z), z];
  };
  const single = j.arms.length === 1;
  const straight = j.arms.length === 2 && j.arms[0].cut < 0.6 && j.arms[1].cut < 0.6;
  const fieldDisc = (r: number): void => {
    for (let i = 0; i < 16; i++) {
      const a0 = (i / 16) * Math.PI * 2, a1 = ((i + 1) / 16) * Math.PI * 2, R = r + 8.5;
      res.field.v(j.x, j.z, 0, r, 0, 0);
      res.field.v(j.x + Math.cos(a0) * R, j.z + Math.sin(a0) * R, R, r, 0, 0);
      res.field.v(j.x + Math.cos(a1) * R, j.z + Math.sin(a1) * R, R, r, 0, 0);
    }
  };
  if (single) {
    const a = j.arms[0], g = a.geo;
    if (!ground || g.mode !== 'ground' || g.corridor === 'water' || g.corridor === 'utility' || RAIL_CORRIDORS.has(g.corridor)) return;
    // cul-de-sac: half disc of asphalt with a wrapped kerb and sidewalk
    const seg = 12, w = g.sw > 0.3 ? g.sw : 0.9, lift = g.sw > 0.3 ? KERB : 0.03;
    const base = Math.atan2(a.uz, a.ux) + Math.PI / 2;
    const ring = (r: number, up: number): [number, number, number][] => {
      const o: [number, number, number][] = [];
      for (let i = 0; i <= seg; i++) {
        const t = base + (i / seg) * Math.PI, x = j.x + Math.cos(t) * r, z = j.z + Math.sin(t) * r;
        o.push([x, h(x, z) + 0.15 + up, z]);
      }
      return o;
    };
    surface(b, g, RK.Asphalt, [[j.x, h(j.x, j.z) + 0.15, j.z]], ring(g.hw, 0), h, ground);
    surface(b, g, g.sw > 0.3 ? RK.Walk : RK.Kerb, ring(g.hw, lift), ring(g.hw + w, lift), h, ground);
    if (lift > 0.1) surface(b, g, RK.Kerb, ring(g.hw, -0.05), ring(g.hw, lift), h, false, -1, j);
    surface(b, g, RK.Kerb, ring(g.hw + w, lift), ring(g.hw + w, -1.5), h, false, 1, j);
    fieldDisc(g.hw + w);
    return;
  }
  if (!straight || j.arms.length > 2) {
    const n = j.arms.length;
    for (let i = 0; i < n; i++) {
      const a = j.arms[i], c = j.arms[(i + 1) % n];
      rim.push(at(a, a.cut, -1));
      for (let k = 1; k < 4; k++) { const l = at(a, a.cut, -1), r = at(a, a.cut, 1); const x = l[0] + ((r[0] - l[0]) * k) / 4, z = l[2] + ((r[2] - l[2]) * k) / 4; rim.push([x, ground ? h(x, z) + 0.15 : l[1], z]); }
      rim.push(at(a, a.cut, 1));
      const corner = at(a, a.inner[1], 1);
      if (a.inner[1] < a.cut - 0.05 || c.inner[0] < c.cut - 0.05) rim.push(corner);
    }
    // two draped rings follow uneven ground better than a flat fan
    const cy = ground ? h(j.x, j.z) + 0.15 : j.y;
    const mid = rim.map(([x, y, z]): [number, number, number] => { const mx = (x + j.x) / 2, mz = (z + j.z) / 2; return [mx, ground ? h(mx, mz) + 0.15 : (y + cy) / 2, mz]; });
    rim.push(rim[0]); mid.push(mid[0]);
    surface(b, main, RK.Asphalt, [[j.x, cy, j.z]], mid, h, ground);
    surface(b, main, RK.Asphalt, mid, rim, h, ground);
  }
  if (ground && j.arms.length !== 2 && j.arms.some((a) => a.geo.mode !== 'ground')) fieldDisc(main.hw + main.sw - 0.2);
  if (ground && j.arms.length === 2) fieldDisc(Math.max(...j.arms.map((a) => a.geo.hw + a.geo.sw)) - 0.2);
  // traffic signals
  const lanes = Math.max(...j.arms.map((a) => a.geo.spec.laneCount));
  const forced = j.arms.some((a) => a.geo.road.signals === true), off = j.arms.some((a) => a.geo.road.signals === false);
  if (j.arms.length >= 3 && (lanes >= 3 || forced) && !off && opt.detail > 0 && j.crosswalk && !tunnel && main.corridor === 'road') {
    j.arms.forEach((a) => {
      if (a.geo.tags.has('pedestrian') || a.geo.tags.has('service')) return;
      const reach = a.cut + 5.6;
      if (reach > a.geo.length * 0.6) return;
      pointAt(a.geo, a.s + a.dir * reach, p);
      const l = -a.dir * (a.geo.hw + 0.5); // right-hand kerb of traffic approaching the node
      const x = p.x + p.nx * l, z = p.z + p.nz * l;
      const axis = Math.abs(Math.cos(a.angle - j.arms[0].angle)) > 0.7 ? 0 : 1;
      res.props.add('signal', x, ground ? h(x, z) + 0.25 : p.y + 0.1, z, Math.atan2(p.tx * a.dir, p.tz * a.dir), clamp(0.8 + a.geo.spec.laneCount * 0.03, 0.8, 1.2), [axis * 255, 255, 255], undefined, 255);
    });
  }
}

/** Triangulate between two matching rings (or fan from a single point). */
function surface(
  b: RibbonBuilder, g: RoadGeo, kind: number, inner: [number, number, number][], outer: [number, number, number][], h: HeightAt, drape: boolean,
  wall = 0, centre?: { x: number; z: number },
): void {
  b.kind = kind;
  setRoadAttributes(b, g, false, false, (g.mode === 'ground' ? 0 : TAGF.Deck) | (g.mode === 'tunnel' && !drape ? TAGF.Interior : 0));
  const n = { x: 0, y: 1, z: 0 };
  const put = (q: [number, number, number]): number => {
    if (wall && centre) { const dx = q[0] - centre.x, dz = q[2] - centre.z, l = Math.hypot(dx, dz) || 1; n.x = (dx / l) * wall; n.y = 0; n.z = (dz / l) * wall; }
    else if (drape) terrainNormal(h, q[0], q[2], n);
    return b.v(q[0], q[1], q[2], n.x, n.y, n.z, 0, 0, -1);
  };
  const tri = (i: number, j: number, k: number): void => {
    const A = b.position(i), B = b.position(j), C = b.position(k);
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * n.x + (wall ? 0 : cy) + cz * n.z >= 0) b.tri(i, j, k); else b.tri(i, k, j);
  };
  const o = outer.map(put), oi = inner.length === 1 ? [put(inner[0])] : inner.map(put);
  for (let i = 0; i < o.length - 1; i++) {
    if (wall) put(outer[i]), b.vertexCount--; // refresh facing normal for this segment
    if (oi.length === 1) tri(oi[0], o[i], o[i + 1]);
    else { tri(oi[i], o[i], o[i + 1]); tri(oi[i], o[i + 1], oi[i + 1]); }
  }
}
