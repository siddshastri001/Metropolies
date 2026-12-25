/** Pure road analysis: resolved geometry, junction nodes and mitred kerb corners. */
import type { RoadSample } from '../core/geometry';
import type { BridgeSpec, Corridor, ElevatedSpec, TunnelSpec } from '../core/infra';
import type { Road, RoadTypeDef } from '../core/types';
export { buildRoadGeo } from './roadGeo';

export type HeightAt = (x: number, z: number) => number;

export interface RoadGeo {
  road: Road;
  /** Stable lookup slot (selection and congestion texture). */
  index: number;
  /** Changes whenever the road's own geometry changes; keys the mesh cache. */
  uid: number;
  spec: RoadTypeDef;
  samples: RoadSample[];
  length: number;
  /** Carriageway half width (lanes, median, bike and parking lanes). */
  hw: number;
  /** Sidewalk width (0 = shoulder only). */
  sw: number;
  tags: Set<string>;
  /** Sections of plain road between junction nodes. */
  sections: RoadSection[];
  corridor: Corridor;
  mode: 'ground' | 'deck' | 'tunnel';
  bridge: BridgeSpec | null;
  elevated: ElevatedSpec | null;
  tunnel: TunnelSpec | null;
  /** Clearance over terrain per sample (null for draped roads). */
  gap: Float32Array | null;
  noLamps?: boolean;
  /** Level crossings with roads (rail corridors only): station and half width of the crossed carriageway. */
  crossings: { s: number; half: number }[];
}

export interface RoadSection {
  s0: number; s1: number;
  n0: Junction | null; n1: Junction | null;
  a0: Arm | null; a1: Arm | null;
}

export interface Arm {
  geo: RoadGeo;
  /** Road parameter of the node centre (may lie slightly past the road end). */
  s: number;
  /** +1 when the arm leaves the node towards increasing s. */
  dir: 1 | -1;
  ux: number; uz: number;
  angle: number;
  /** Distance from the node at which the plain road section begins. */
  cut: number;
  /** Kerb / outer sidewalk corner distances, [left, right] as seen leaving the node. */
  inner: [number, number];
  outer: [number, number];
}

export interface Junction { x: number; z: number; y: number; arms: Arm[]; crosswalk: boolean }

export interface RoadPoint3 { x: number; y: number; z: number; nx: number; nz: number; tx: number; tz: number }

/** Evaluate the centreline at distance s, extrapolating linearly past the ends. */
export function pointAt(g: RoadGeo, s: number, out: RoadPoint3): RoadPoint3 {
  const a = g.samples, n = a.length - 1;
  const f = (s / g.length) * n;
  const i = f <= 0 ? 0 : f >= n ? n - 1 : Math.floor(f);
  const p = a[i], q = a[i + 1], t = f - i;
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  out.x = p.x + (q.x - p.x) * t;
  out.z = p.z + (q.z - p.z) * t;
  out.y = p.y + (q.y - p.y) * k;
  const tx = p.tx + (q.tx - p.tx) * k, tz = p.tz + (q.tz - p.tz) * k, l = Math.hypot(tx, tz) || 1;
  out.tx = tx / l; out.tz = tz / l;
  out.nx = -out.tz; out.nz = out.tx;
  return out;
}

interface Event { x: number; z: number; y: number; arms: { g: RoadGeo; s: number; dir: 1 | -1 }[]; reach: number }

const HASH = 48;
/** Only like corridors join; rails cross streets as level crossings instead of junctions. */
const family = (g: RoadGeo): number => (g.corridor === 'rail' || g.corridor === 'metro' || g.corridor === 'freight' ? 1 : g.corridor === 'tram' ? 2 : g.corridor === 'water' ? 3 : g.corridor === 'utility' ? 4 : 0);

/** Find crossings, T-junctions and shared endpoints, then split every road into sections. */
export function buildJunctions(geos: RoadGeo[]): Junction[] {
  const grid = new Map<number, number[]>();
  const segs: { g: RoadGeo; i: number }[] = [];
  const key = (x: number, z: number): number => (Math.floor(x / HASH) + 512) * 2048 + Math.floor(z / HASH) + 512;
  for (const g of geos) {
    g.crossings = [];
    for (let i = 0; i < g.samples.length - 1; i++) {
      const a = g.samples[i], b = g.samples[i + 1];
      const id = segs.push({ g, i }) - 1;
      const x0 = Math.floor((Math.min(a.x, b.x) - 0.1) / HASH), x1 = Math.floor((Math.max(a.x, b.x) + 0.1) / HASH);
      const z0 = Math.floor((Math.min(a.z, b.z) - 0.1) / HASH), z1 = Math.floor((Math.max(a.z, b.z) + 0.1) / HASH);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const k = key(cx * HASH, cz * HASH);
        const l = grid.get(k);
        if (l) l.push(id); else grid.set(k, [id]);
      }
    }
  }
  const events: Event[] = [];
  const throughArms = (g: RoadGeo, s: number): Event['arms'] => {
    const o: Event['arms'] = [];
    if (g.road.closed || s > 3) o.push({ g, s, dir: -1 });
    if (g.road.closed || s < g.length - 3) o.push({ g, s, dir: 1 });
    return o;
  };

  // 1. interior crossings
  const seen = new Set<number>();
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const A = segs[list[i]], B = segs[list[j]];
      if (A.g === B.g) continue;
      const lo = Math.min(list[i], list[j]), hi = Math.max(list[i], list[j]);
      const a = A.g.samples[A.i], b = A.g.samples[A.i + 1], c = B.g.samples[B.i], d = B.g.samples[B.i + 1];
      const rx = b.x - a.x, rz = b.z - a.z, qx = d.x - c.x, qz = d.z - c.z;
      const den = rx * qz - rz * qx;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((c.x - a.x) * qz - (c.z - a.z) * qx) / den;
      const u = ((c.x - a.x) * rz - (c.z - a.z) * rx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const pair = lo * 1e6 + hi;
      if (seen.has(pair)) continue;
      seen.add(pair);
      const ya = a.y + (b.y - a.y) * t, yb = c.y + (d.y - c.y) * u;
      if (Math.abs(ya - yb) > 3) continue;
      if (family(A.g) !== family(B.g)) {
        const sin = Math.max(0.3, Math.abs(den) / ((Math.hypot(rx, rz) * Math.hypot(qx, qz)) || 1));
        for (const [rail, at, o] of [[A.g, a.s + (b.s - a.s) * t, B.g], [B.g, c.s + (d.s - c.s) * u, A.g]] as const) if (family(rail) === 1 || family(rail) === 2) if (family(o) === 0) rail.crossings.push({ s: at, half: (o.hw + o.sw) / sin });
        continue;
      }
      events.push({
        x: a.x + rx * t, z: a.z + rz * t, y: (ya + yb) / 2, reach: Math.max(5, Math.min(A.g.hw, B.g.hw) * 0.9),
        arms: [...throughArms(A.g, a.s + (b.s - a.s) * t), ...throughArms(B.g, c.s + (d.s - c.s) * u)],
      });
    }
  }

  // 2. road ends: T-junctions into another road, or shared endpoints / dead ends
  for (const g of geos) {
    if (g.road.closed) continue;
    for (const end of [0, 1] as const) {
      const p = g.samples[end ? g.samples.length - 1 : 0];
      const s = end ? g.length : 0;
      const dir: 1 | -1 = end ? -1 : 1;
      const event: Event = { x: p.x, z: p.z, y: p.y, reach: 6, arms: [{ g, s, dir }] };
      const cx = Math.floor(p.x / HASH), cz = Math.floor(p.z / HASH);
      // nearest point of every other road first: only then can an end-to-end join be told from a T-junction
      const near = new Map<RoadGeo, { dist: number; s: number; x: number; z: number }>();
      for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
        for (const id of grid.get(key((cx + ix) * HASH, (cz + iz) * HASH)) ?? []) {
          const o = segs[id];
          if (o.g === g || family(o.g) !== family(g)) continue;
          const a = o.g.samples[o.i], b = o.g.samples[o.i + 1];
          const dx = b.x - a.x, dz = b.z - a.z;
          const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
          const x = a.x + dx * t, z = a.z + dz * t;
          const dist = Math.hypot(p.x - x, p.z - z);
          if (dist > o.g.hw + 1.5 || dist >= (near.get(o.g)?.dist ?? Infinity) || Math.abs(a.y + (b.y - a.y) * t - p.y) > 3) continue;
          near.set(o.g, { dist, s: a.s + (b.s - a.s) * t, x, z });
        }
      }
      let best = Infinity;
      for (const [o, q] of near) {
        const arms = throughArms(o, q.s);
        if (arms.length < 2 || q.dist >= best) continue; // endpoint-to-endpoint: handled by clustering
        best = q.dist;
        // Signed gap: positive when the end stops short of the other centreline.
        const gap = (q.x - p.x) * p.tx * -dir + (q.z - p.z) * p.tz * -dir;
        event.x = q.x; event.z = q.z;
        event.arms = [{ g, s: end ? s + gap : s - gap, dir }, ...arms];
      }
      events.push(event);
    }
  }

  // 3. cluster nearby events into nodes
  events.sort((a, b) => b.arms.length - a.arms.length);
  const nodes: Event[] = [];
  const nodeGrid = new Map<number, Event[]>();
  for (const e of events) {
    let host: Event | null = null;
    const cx = Math.floor(e.x / HASH), cz = Math.floor(e.z / HASH);
    for (let ix = -1; ix <= 1 && !host; ix++) for (let iz = -1; iz <= 1 && !host; iz++) {
      for (const n of nodeGrid.get(key((cx + ix) * HASH, (cz + iz) * HASH)) ?? []) {
        const d = Math.hypot(n.x - e.x, n.z - e.z);
        if (d < 5 || (d < Math.min(n.reach, e.reach) && n.arms.some((a) => e.arms.some((b) => a.g === b.g)))) {
          if (Math.abs(n.y - e.y) <= 3 && family(n.arms[0].g) === family(e.arms[0].g)) { host = n; break; }
        }
      }
    }
    if (host) {
      for (const a of e.arms) if (!host.arms.some((b) => b.g === a.g && b.dir === a.dir && Math.abs(b.s - a.s) < Math.max(12, host!.reach * 2))) host.arms.push(a);
      // a road that merely overshoots a T-junction keeps no stub arm
    } else {
      nodes.push(e);
      const k = key(e.x, e.z);
      const l = nodeGrid.get(k);
      if (l) l.push(e); else nodeGrid.set(k, [e]);
    }
  }

  const p: RoadPoint3 = { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 };
  const out: Junction[] = [];
  for (const n of nodes) {
    // drop arms with no usable length (overshoots shorter than the crossing road)
    const arms: Arm[] = [];
    for (const a of n.arms) {
      const room = a.g.road.closed ? 1e9 : a.dir > 0 ? a.g.length - a.s : a.s;
      let other = 0;
      for (const b of n.arms) if (b.g !== a.g) other = Math.max(other, b.g.hw);
      if (n.arms.length > 2 && room < other + 3) continue;
      pointAt(a.g, a.s + a.dir * Math.min(9, Math.max(2, room * 0.5)), p);
      const ux = p.tx * a.dir, uz = p.tz * a.dir;
      arms.push({ geo: a.g, s: a.s, dir: a.dir, ux, uz, angle: Math.atan2(uz, ux), cut: 0, inner: [0, 0], outer: [0, 0] });
    }
    if (!arms.length) continue;
    arms.sort((a, b) => a.angle - b.angle);
    solveCorners(arms);
    const j: Junction = {
      x: n.x, z: n.z, y: n.y, arms,
      crosswalk: arms.length >= 3 && arms.every((a) => a.geo.spec.category !== 'highway'),
    };
    out.push(j);
  }

  // 4. sections
  const marks = new Map<RoadGeo, { arm: Arm; node: Junction }[]>();
  for (const j of out) for (const a of j.arms) {
    const l = marks.get(a.geo);
    if (l) l.push({ arm: a, node: j }); else marks.set(a.geo, [{ arm: a, node: j }]);
  }
  for (const g of geos) {
    g.sections = [];
    const m = (marks.get(g) ?? []).sort((a, b) => a.arm.s - b.arm.s || a.arm.dir - b.arm.dir);
    const starts = m.filter((q) => q.arm.dir > 0), ends = m.filter((q) => q.arm.dir < 0);
    if (!m.length) { g.sections.push({ s0: 0, s1: g.length, n0: null, n1: null, a0: null, a1: null }); continue; }
    for (const st of starts) {
      let en = ends.find((e) => e.arm.s > st.arm.s + 0.5);
      let s1 = en ? en.arm.s - en.arm.cut : g.length;
      if (!en && g.road.closed && ends.length) { en = ends[0]; s1 = en.arm.s - en.arm.cut + g.length; }
      let s0 = st.arm.s + st.arm.cut;
      if (s1 < s0) { const mid = (s0 + s1) / 2; s0 = s1 = mid; }
      g.sections.push({ s0, s1, n0: st.node, n1: en?.node ?? null, a0: st.arm, a1: en?.arm ?? null });
    }
    if (!g.road.closed && ends.length && (!starts.length || ends[0].arm.s < starts[0].arm.s)) {
      g.sections.unshift({ s0: 0, s1: Math.max(0, ends[0].arm.s - ends[0].arm.cut), n0: null, n1: ends[0].node, a0: null, a1: ends[0].arm });
    }
  }
  return out;
}

const MAX_CUT = 46;
/** Distance along arm A at which its edge (offset ha) meets the edge (offset hb) of a neighbour at angle theta. */
export function edgeMeet(ha: number, hb: number, theta: number): number {
  const s = Math.sin(theta);
  if (Math.abs(s) < 0.12) return Math.cos(theta) < 0 ? 0 : MAX_CUT * 0.5; // straight continuation / near-parallel
  return Math.max(-ha * 1.6 - 2, Math.min(MAX_CUT, (hb + ha * Math.cos(theta)) / s));
}

function solveCorners(arms: Arm[]): void {
  const n = arms.length;
  if (n === 1) return;
  for (let i = 0; i < n; i++) {
    const a = arms[i], b = arms[(i + 1) % n];
    let th = b.angle - a.angle;
    if (th <= 0) th += Math.PI * 2;
    // increasing angle (x -> z) is the right-hand side of arm a and the left-hand side of arm b
    a.inner[1] = edgeMeet(a.geo.hw, b.geo.hw, th);
    b.inner[0] = edgeMeet(b.geo.hw, a.geo.hw, th);
    a.outer[1] = edgeMeet(a.geo.hw + a.geo.sw, b.geo.hw + b.geo.sw, th);
    b.outer[0] = edgeMeet(b.geo.hw + b.geo.sw, a.geo.hw + a.geo.sw, th);
  }
  for (const a of arms) a.cut = Math.max(0, a.inner[0], a.inner[1]);
}
