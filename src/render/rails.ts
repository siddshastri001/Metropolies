/** Track-side equipment: catenary, platforms, level crossings, pipelines and open channels (Expansion 01). */
import { clamp } from '../core/geometry';
import type { RGB } from '../core/types';
import { MAT } from './MeshBuilder';
import { RAIL_CORRIDORS } from './roadGeo';
import { pointAt, type RoadGeo } from './roadNetwork';
import { MATERIAL_RGB, Rig, structStations, type StructCtx } from './structures';

export interface StationStop { x: number; z: number; mode: string }
export const GAUGE = 1.435;
/** Centre offsets of every track on a rail corridor. */
export const trackOffsets = (g: RoadGeo): number[] => { const n = g.spec.laneCount; return Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * g.spec.laneWidth); };

const SERVES: Record<string, string[]> = { rail: ['train'], freight: ['train', 'freight'], metro: ['metro'], tram: ['tram'] };
/** Stations along a rail corridor that have a platform, nearest stop first come first served. */
export function platformStations(g: RoadGeo, stops: StationStop[]): number[] {
  const out: number[] = [], modes = SERVES[g.corridor]; if (!modes) return out;
  for (const q of stops) {
    if (!modes.includes(q.mode)) continue;
    let best = 30, at = -1; for (const p of g.samples) { const d = Math.hypot(p.x - q.x, p.z - q.z); if (d < best) { best = d; at = p.s; } }
    if (at >= 0 && !out.some((s) => Math.abs(s - at) < 60)) out.push(at);
  }
  return out;
}

function platform(r: Rig, at: number, inside: boolean): void {
  const g = r.g, tram = g.corridor === 'tram', L = Math.min(tram ? 34 : 92, g.length * 0.6), s0 = clamp(at - L / 2, 2, Math.max(2, g.length - L - 2)), h = tram ? 0.32 : 1.02, w = tram ? 2.6 : 4.2, st = structStations(g, 6, s0, Math.min(g.length - 1, s0 + L)), mat = inside ? MAT.Interior : MAT.Slab, end = st[st.length - 1];
  for (const e of inside ? [] : [-1, 1]) {
    const lat = e * (g.hw + w / 2 + 0.05);
    r.skin('concrete').sweep(st, () => [[lat - w / 2, -2.4], [lat + w / 2, -2.4], [lat + w / 2, h], [lat - w / 2, h]], false, true);
    r.paint([236, 200, 60], mat).rail(st, e * (g.hw + 0.5), h, 0.3, 0.03, true);
    r.paint([222, 226, 228], MAT.Metal).sweep(structStations(g, 6, s0 + L * 0.12, end - L * 0.12), () => [[lat - w * 0.55, h + 3.5], [lat + w * 0.55, h + 3.5], [lat + w * 0.55, h + 3.72], [lat - w * 0.55, h + 3.72]], false, true);
    r.paint([90, 98, 108], MAT.Metal); for (let s = s0 + L * 0.16; s < end - L * 0.12; s += 9) { r.box(s, lat, h, 0.24, 3.5, 0.24); const p = r.pt(s, lat, h + 3.3); r.c.light(p[0], p[1], p[2], 1.1, [235, 240, 255], 0.6); const q = r.pt(s + 3, lat + e * w * 0.3, h); r.c.prop('bench', q[0], q[1], q[2], Math.atan2(-pointAt(g, s, { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }).nx * e, -pointAt(g, s, { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }).nz * e), 1); }
    r.paint(g.corridor === 'metro' ? [200, 50, 60] : g.corridor === 'tram' ? [36, 140, 110] : [30, 80, 150], MAT.Sign).box((s0 + end) / 2, lat, h + 2.5, 0.12, 0.55, 5);
  }
  if (inside) {
    // underground stations replace the lining walls visually with lit platform edges either side of the tracks
    for (const e of [-1, 1]) { r.paint([206, 204, 196], MAT.Interior, 15).sweep(st, () => [[e * r.W - 0.35, 0], [e * r.W + 0.35, 0], [e * r.W + 0.35, h], [e * r.W - 0.35, h]], false, true); r.paint([250, 246, 230], MAT.InteriorLight, 1).rail(st, e * (r.W - 0.2), 3, 0.12, 0.5); r.paint([200, 50, 60], MAT.InteriorLight, 1).box((s0 + end) / 2, e * (r.W - 0.2), 2.1, 0.14, 0.6, 5); }
  }
}

export interface Crossing { s: number; half: number }

export function buildTrackside(g: RoadGeo, c: StructCtx, stops: StationStop[], crossings: Crossing[]): void {
  const r = new Rig(g, c), L = g.length, tunnel = g.mode === 'tunnel', far = Array.from(structStations(g, 45));
  if (RAIL_CORRIDORS.has(g.corridor)) {
    for (const s of platformStations(g, stops)) platform(r, s, tunnel);
    if (tunnel) return;
    if (g.corridor === 'metro') { r.paint([214, 176, 60], MAT.Metal); for (const o of trackOffsets(g)) r.rail(structStations(g, 7), o + 1.25, 0.12, 0.12, 0.2, true); }
    if (g.corridor === 'rail' || g.corridor === 'tram') {
      // masts, cantilever arms and a sagging pair of wires per track
      const hy = g.corridor === 'tram' ? 5.4 : 5.9, clash = (s: number): boolean => crossings.some((q) => Math.abs(q.s - s) < q.half + 2), off = trackOffsets(g), lat = g.hw + 0.35;
      r.paint([124, 132, 138], MAT.Metal);
      for (const s0 of far) { const s = clamp(clash(s0) ? s0 + 14 : s0, 1, L - 1); r.box(s, lat, -1, 0.3, hy + 2.4, 0.3); if (off.length > 1) r.box(s, -lat, -1, 0.3, hy + 2.4, 0.3); r.link(s, lat, hy + 0.9, s, off.length > 1 ? -lat : off[0] - 0.6, hy + 0.9, 0.16); }
      r.detail(1, () => { r.paint([40, 42, 46], MAT.Metal); for (const o of off) for (let i = 0; i < far.length - 1; i++) for (let k = 0; k < 4; k++) { const a = far[i] + ((far[i + 1] - far[i]) * k) / 4, b = far[i] + ((far[i + 1] - far[i]) * (k + 1)) / 4, sag = (f: number): number => hy + 0.8 - 0.55 * 4 * f * (1 - f); r.link(a, o, hy - 0.35, b, o, hy - 0.35, 0.075); r.link(a, o, sag(k / 4), b, o, sag((k + 1) / 4), 0.075); } });
    }
    for (const q of crossings) {
      // level crossing: panelled deck, half barriers and flashing heads
      r.paint([88, 90, 92], MAT.Slab, 0); const st = structStations(g, 4, clamp(q.s - q.half, 0, L), clamp(q.s + q.half, 0, L)); if (st[st.length - 1] - st[0] < 1) continue;
      r.sweep(st, () => [[g.hw + 1.2, 0.11], [-g.hw - 1.2, 0.11]], true);
      for (const [s, e] of [[st[0] - 0.8, 1], [st[st.length - 1] + 0.8, -1]] as const) { const o = e * (g.hw + 2.4); r.paint([210, 214, 216], MAT.Metal).box(s, o, -0.5, 0.2, 3.6, 0.2); r.paint([224, 60, 50]).link(s, o, 1.2, s - e * 0.2, o, 6.2, 0.14); r.paint([250, 40, 30], MAT.Beacon).box(s, o, 2.5, 0.28, 0.28, 0.4); }
    }
    return;
  }
  if (g.corridor === 'utility' && !tunnel) {
    const cols: RGB[] = [[70, 124, 176], [176, 150, 70], [168, 172, 176]], st = structStations(g, 7);
    cols.forEach((col, i) => { const o = (i - 1) * Math.min(1.3, g.hw * 0.6); r.paint(col, MAT.Metal).sweep(st, () => Array.from({ length: 8 }, (_, k) => [o + Math.cos((k * Math.PI) / 4) * 0.36, 1.1 + Math.sin((k * Math.PI) / 4) * 0.36] as [number, number])); });
    r.skin('concrete'); for (let s = 4; s < L; s += 9) r.box(s, 0, -0.6, Math.min(4, g.hw * 2), 1.35, 0.5);
  }
  if (g.corridor === 'water') {
    const mat = g.bridge?.material ?? 'concrete', col = g.bridge?.colour ?? MATERIAL_RGB[mat]; r.skin(mat, col, 1.04);
    for (const e of [-1, 1]) r.rail(structStations(g, 6), e * (g.hw + 0.3), -0.3, 0.6, 1.5);
  }
}
