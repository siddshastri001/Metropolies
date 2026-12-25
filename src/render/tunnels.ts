/** Tunnel interiors, open approaches and portals (Expansion 01). */
import { clamp, lerp } from '../core/geometry';
import type { StructureMaterial } from '../core/infra';
import type { RGB } from '../core/types';
import { MAT } from './MeshBuilder';
import { CORRIDOR_ID, RAIL_CORRIDORS } from './roadGeo';
import { pointAt, type RoadGeo } from './roadNetwork';
import { MATERIAL_RGB, PATTERN, Rig, structStations, type StructCtx } from './structures';

export interface TunnelCtx extends StructCtx {
  /** Interior geometry of this tunnel's level (drawn separately so the underground view can filter it). */
  inside: StructCtx['mesh'];
  /** Open the terrain above the road between two stations. */
  cut(s0: number, s1: number, half: number): void;
}

/** Stations at which the tunnel is roofed over: null when the whole road runs in an open cutting. */
export function coveredRange(g: RoadGeo): [number, number] | null {
  const need = (g.tunnel?.height ?? 5.4) + 0.7, st = structStations(g, 3).filter((s) => { const f = (s / g.length) * (g.gap!.length - 1), i = Math.min(g.gap!.length - 2, Math.floor(f)); return -(g.gap![i] + (g.gap![i + 1] - g.gap![i]) * (f - i)) > need; });
  return st.length > 1 && st[st.length - 1] - st[0] > 6 ? [st[0], st[st.length - 1]] : null;
}
export const tunnelLevelIndex = (g: RoadGeo): number => clamp((g.tunnel?.level ?? 1) - 1, 0, 4);

/** Inner lining cross-section from the left footing over the crown to the right footing. */
export function liningProfile(W: number, H: number, round: boolean): [number, number][] {
  if (!round) return [[-W, 0], [-W, H - 0.5], [-W + 0.6, H], [W - 0.6, H], [W, H - 0.5], [W, 0]];
  const out: [number, number][] = [[-W, 0]], spring = H * 0.45, n = 8;
  for (let i = 0; i <= n; i++) { const a = Math.PI * (1 - i / n); out.push([Math.cos(a) * W, spring + Math.sin(a) * (H - spring)]); }
  out.push([W, 0]);
  return out;
}

export function buildTunnel(g: RoadGeo, c: TunnelCtx): void {
  const t = g.tunnel!, H = t.height, out = new Rig(g, c), W = out.W, L = g.length, cov = coveredRange(g);
  const r = new Rig(g, { ...c, mesh: c.inside }), corridor = CORRIDOR_ID[g.corridor], rail = RAIL_CORRIDORS.has(g.corridor), round = t.type === 'railway' || t.type === 'metro' || t.type === 'freight' || t.portalStyle === 'arched';
  const base: RGB = t.colour ?? MATERIAL_RGB[t.wallMaterial], ok = g.road.condition?.lightingOk ?? 1, glow = Math.round({ none: 26, basic: 96, led: 150, led_adaptive: 170 }[t.lighting] * (0.35 + 0.65 * ok));
  const lit = (mat: StructureMaterial | null, col: RGB, k = 1): Rig => { r.paint([Math.min(255, col[0] * k), Math.min(255, col[1] * k), Math.min(255, col[2] * k)], MAT.Interior, mat ? PATTERN[mat] : 15); return r; };

  // open approaches: retained cutting with coping and railing
  const open: [number, number][] = cov ? [[0, cov[0]], [cov[1], L]] : [[0, L]];
  for (const [a, b] of open) if (b - a > 0.5) {
    const st = structStations(g, 4, a, b), stone: StructureMaterial = t.portalStyle === 'stone' ? 'stone' : t.wallMaterial === 'timber' || t.wallMaterial === 'steel' ? 'concrete' : t.wallMaterial;
    out.skin(stone, stone === t.wallMaterial ? t.colour : undefined);
    for (let i = 0; i < st.length - 1; i++) for (const e of [-1, 1]) {
      const p = out.pt(st[i], e * W, 0), q = out.pt(st[i + 1], e * W, 0), hp = Math.max(p[1] + 0.3, c.h(p[0], p[2]) + 0.35), hq = Math.max(q[1] + 0.3, c.h(q[0], q[2]) + 0.35), n = pointAt(g, st[i], { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }), m = out.m((st[i] + st[i + 1]) / 2), o = 0.45, len = st[i + 1] - st[i];
      const po: [number, number, number] = [p[0] + n.nx * e * o, 0, p[2] + n.nz * e * o], qo: [number, number, number] = [q[0] + n.nx * e * o, 0, q[2] + n.nz * e * o];
      m.quad(p[0], p[1] - 0.4, p[2], q[0], q[1] - 0.4, q[2], q[0], hq, q[2], p[0], hp, p[2], -n.nx * e, 0, -n.nz * e, len, 2);
      m.quad(p[0], hp, p[2], q[0], hq, q[2], qo[0], hq, qo[2], po[0], hp, po[2], 0, 1, 0, len, o);
      m.quad(po[0], hp - 1.6, po[2], qo[0], hq - 1.6, qo[2], qo[0], hq, qo[2], po[0], hp, po[2], n.nx * e, 0, n.nz * e, len, 1.6);
    }
    out.paint([96, 104, 112], MAT.Metal);
    out.detail(1, () => { for (let i = 0; i < st.length - 1; i++) for (const e of [-1, 1]) { const p = out.pt(st[i], e * (W + 0.22), 0), q = out.pt(st[i + 1], e * (W + 0.22), 0), yp = Math.max(p[1] + 0.3, c.h(p[0], p[2]) + 0.35), yq = Math.max(q[1] + 0.3, c.h(q[0], q[2]) + 0.35); if (yp - p[1] < 1.2) continue; out.bar([p[0], yp + 1, p[2]], [q[0], yq + 1, q[2]], 0.07); out.bar([p[0], yp, p[2]], [p[0], yp + 1, p[2]], 0.07); } });
    c.cut(a - (a <= 0 ? 0.5 : 0), b + (b >= L ? 0.5 : 0), W);
  }
  if (!cov) return;

  const [c0, c1] = cov, st = structStations(g, 5, c0, c1), prof = liningProfile(W, H, round), n = prof.length;
  // lining: tiled dado below, structural finish above
  for (let i = 0; i < st.length - 1; i++) {
    const a = pointAt(g, st[i], { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }), b = pointAt(g, st[i + 1], { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }), len = st[i + 1] - st[i];
    for (let k = 0; k < n - 1; k++) {
      const A = prof[k], B = prof[k + 1], dl = B[0] - A[0], du = B[1] - A[1], l = Math.hypot(dl, du); if (l < 1e-3) continue;
      const nl = du / l, nu = -dl / l, wall = k === 0 || k === n - 2, parts: [number, number, boolean][] = wall ? (k === 0 ? [[0, Math.min(1, 2.2 / l), true], [Math.min(1, 2.2 / l), 1, false]] : [[0, 1 - Math.min(1, 2.2 / l), false], [1 - Math.min(1, 2.2 / l), 1, true]]) : [[0, 1, false]];
      for (const [f, e, dado] of parts) {
        if (e - f < 1e-3) continue;
        const P: [number, number] = [lerp(A[0], B[0], f), lerp(A[1], B[1], f)], Q: [number, number] = [lerp(A[0], B[0], e), lerp(A[1], B[1], e)];
        lit(dado && !rail ? null : t.wallMaterial, dado && !rail ? [214, 220, 222] : base, wall ? 1 : 0.8);
        const m = r.m((st[i] + st[i + 1]) / 2).mat(MAT.Interior, dado && !rail ? 15 : PATTERN[t.wallMaterial], glow, corridor);
        m.quad(a.x + a.nx * P[0], a.y + P[1], a.z + a.nz * P[0], b.x + b.nx * P[0], b.y + P[1], b.z + b.nz * P[0], b.x + b.nx * Q[0], b.y + Q[1], b.z + b.nz * Q[0], a.x + a.nx * Q[0], a.y + Q[1], a.z + a.nz * Q[0], a.nx * nl, nu, a.nz * nl, len, l * (e - f));
      }
    }
  }
  const every = (gap: number, fn: (s: number, i: number) => void, pad = 4): void => { const len = c1 - c0 - pad * 2; if (gap <= 0 || len < 1) return; const k = Math.max(1, Math.round(len / gap)); for (let i = 0; i < k; i++) fn(c0 + pad + ((i + 0.5) * len) / k, i); };
  if (t.lighting !== 'none') {
    const warm: RGB = t.lighting === 'basic' ? [255, 196, 120] : [232, 242, 255], rows = W > 5 ? [-0.5, 0.5] : [0];
    every({ basic: 14, led: 9, led_adaptive: 7 }[t.lighting], (s, i) => { if (ok < 0.5 && i % 3) return; for (const k of rows) r.paint(warm, MAT.InteriorLight, 1).box(s, k * W, H - 0.3 - (round ? Math.abs(k) * (H * 0.13) : 0), 0.35, 0.12, 2.4); });
    // threshold luminaires make portals readable from outside
    if (t.lighting === 'led_adaptive') for (const s of [c0 + 2, c0 + 5, c1 - 2, c1 - 5]) r.paint([255, 255, 255], MAT.InteriorLight, 2).box(s, 0, H - 0.3, W * 1.1, 0.12, 0.5);
  }
  const fan = (s: number, lat: number): void => { const y = H - 1.05, R = 0.55, oct = (q: number): [number, number][] => Array.from({ length: 8 }, (_, k) => [lat + Math.cos((k * Math.PI) / 4) * q, y + Math.sin((k * Math.PI) / 4) * q]); r.paint([150, 158, 166], MAT.Interior, 1).sweep([s - 1.7, s, s + 1.7], () => oct(R), false, true); r.paint([40, 44, 48], MAT.Interior, 1).box(s, lat, y + R, 0.2, 0.5, 0.2); };
  if (t.ventilation === 'jet_fans') every(90, (s) => { for (const e of W > 5 ? [-1, 1] : [0]) fan(s, e * W * 0.36); });
  else if (t.ventilation === 'mechanical' || t.ventilation === 'longitudinal') {
    lit('steel', [140, 148, 154]); r.sweep(structStations(g, 10, c0 + 1, c1 - 1), () => [[-W * 0.22, H - 0.75], [W * 0.22, H - 0.75], [W * 0.22, H - 0.02], [-W * 0.22, H - 0.02]]);
    every(18, (s) => { r.paint([46, 50, 54], MAT.Interior, 1).box(s, 0, H - 0.8, W * 0.34, 0.06, 1.8); }); if (t.ventilation === 'longitudinal') every(140, (s) => fan(s, W * 0.55));
  } else if (t.ventilation === 'natural') every(150, (s) => { const p = out.pt(s, 0, H), top = out.bed(s) + 2.2; out.skin('concrete').box(s, 0, out.bed(s) - 0.5, 3, 2.7, 3, true); out.paint([60, 66, 70], MAT.Metal).box(s, 0, top + 0.02, 2.5, 0.1, 2.5, true); lit('concrete', [110, 110, 108]).box(s, 0, p[1], 2, top - p[1] - 2, 2, true); });
  every(t.emergencyExitSpacing, (s, i) => { const e = i & 1 ? -1 : 1; r.paint([42, 128, 76], MAT.Interior, 15).box(s, e * (W - 0.05), 0.15, 0.14, 2.2, 1.5); r.paint([60, 240, 130], MAT.InteriorLight, 1).box(s, e * (W - 0.12), 2.55, 0.16, 0.45, 1.3); }, 8);
  if (t.safetyEquipment) every(60, (s, i) => { const e = i & 1 ? 1 : -1; r.paint([206, 44, 36], MAT.Interior, 15).box(s, e * (W - 0.12), 0.9, 0.24, 1, 0.8); r.paint([255, 150, 60], MAT.InteriorLight, 1).box(s, e * (W - 0.12), 2.1, 0.2, 0.22, 0.6); }, 6);
  if (t.drainage) { r.paint([36, 40, 42], MAT.Interior, 1); for (const e of [-1, 1]) r.rail(structStations(g, 10, c0, c1), e * (W - 0.2), g.sw > 0.3 ? 0.165 : 0.035, 0.26, 0.02, true); }
  if (t.type === 'utility' || t.type === 'service' || g.corridor === 'utility') { const ps = structStations(g, 8, c0, c1), cols: RGB[] = [[60, 120, 190], [190, 150, 50], [150, 156, 160]]; cols.forEach((col, i) => { r.paint(col, MAT.Interior, 1); const y = 0.7 + i * 0.75; r.sweep(ps, () => Array.from({ length: 6 }, (_, k) => [-W + 0.55 + Math.cos((k * Math.PI) / 3) * 0.26, y + Math.sin((k * Math.PI) / 3) * 0.26] as [number, number])); }); }
  // overhead conductor for electric lines
  if (rail && g.corridor !== 'freight') { const k = g.spec.laneCount, lw = g.spec.laneWidth; r.paint([70, 74, 80], MAT.Interior, 1); for (let i = 0; i < k; i++) r.rail(structStations(g, 10, c0, c1), (i - (k - 1) / 2) * lw, Math.min(H - 0.5, 4.9), 0.1, 0.12); }

  if (c0 > 1.5) portal(out, c0, 1, W, H, round); if (c1 < L - 1.5) portal(out, c1, -1, W, H, round);
}

/** Headwall and facade around a tunnel mouth. `dir` points into the tunnel. */
function portal(r: Rig, s: number, dir: 1 | -1, W: number, H: number, round: boolean): void {
  const g = r.g, t = g.tunnel!, style = t.portalStyle, p = pointAt(g, s, { x: 0, y: 0, z: 0, nx: 0, nz: 0, tx: 0, tz: 0 }), cover = Math.max(r.bed(s, W), r.bed(s, -W), r.bed(s)) - p.y;
  const top = Math.max(H + 1.5, cover + 0.9), mat: StructureMaterial = style === 'stone' ? 'stone' : style === 'modern' ? 'composite' : t.wallMaterial === 'steel' ? 'concrete' : t.wallMaterial;
  r.skin(mat, style === 'stone' ? undefined : t.colour);
  const m = r.m(s).origin(p.x, p.y, p.z, Math.atan2(p.tx * dir, p.tz * dir)), wing = 2.6, face = -0.9; // local -Z faces arriving traffic
  // headwall with an opening following the lining
  const arched = style === 'arched' || round, prof = liningProfile(W, H, arched), o = W + wing;
  m.box(-W - wing / 2, -1, 0, wing, top + 1, 1.8, true, false).box(W + wing / 2, -1, 0, wing, top + 1, 1.8, true, false);
  for (let k = 0; k < prof.length - 1; k++) {
    const [a0, y0] = prof[k], [a1, y1] = prof[k + 1]; if (Math.abs(a1 - a0) < 1e-3) continue;
    m.quad(a0, y0, face, a1, y1, face, a1, top, face, a0, top, face, 0, 0, -1, Math.abs(a1 - a0), top - Math.min(y0, y1));
    m.quad(a0, y0, face, a1, y1, face, a1, y1, 0.9, a0, y0, 0.9, 0, -1, 0, Math.abs(a1 - a0), 1.8);
  }
  m.quad(-W, top, face, W, top, face, W, top, 0.9, -W, top, 0.9, 0, 1, 0, W * 2, 1.8);
  if (style === 'stone' || style === 'arched') {
    r.skin(style === 'stone' ? 'stone' : mat, undefined, 1.12); r.m(s).origin(p.x, p.y, p.z, Math.atan2(p.tx * dir, p.tz * dir));
    m.box(0, top, 0, o * 2 + 0.8, 0.5, 2.4, true, true);
    for (const e of [-1, 1]) m.box(e * (o - 0.5), -1, face - 0.15, 1.1, top + 1.9, 0.6).box(e * (o - 0.5), top + 0.5, 0, 1.4, 0.7, 1.4);
    const ring = liningProfile(W + 0.5, H + 0.5, true), N = ring.length;
    if (arched) for (let k = 1; k < N - 2; k++) m.beam(ring[k][0], ring[k][1], face - 0.1, ring[k + 1][0], ring[k + 1][1], face - 0.1, 0.5, 0.9);
    m.box(0, H - 0.1, face - 0.25, 1, 1.4, 0.6, true, true);
  } else if (style === 'modern') {
    // cantilevered canopy with light-filtering fins
    r.paint([226, 230, 232], MAT.Metal); r.m(s).origin(p.x, p.y, p.z, Math.atan2(p.tx * dir, p.tz * dir));
    m.quad(-o, top, 0.9, o, top, 0.9, o * 0.92, top + 1.6, -9, -o * 0.92, top + 1.6, -9, 0, 1, -0.1, o * 2, 9); m.quad(-o, top - 0.3, 0.9, o, top - 0.3, 0.9, o * 0.92, top + 1.3, -9, -o * 0.92, top + 1.3, -9, 0, -1, 0.1, o * 2, 9); m.quad(-o * 0.92, top + 1.3, -9, o * 0.92, top + 1.3, -9, o * 0.92, top + 1.6, -9, -o * 0.92, top + 1.6, -9, 0, 0, -1, o * 2, 0.3);
    for (let k = 1; k <= 4; k++) for (const e of [-1, 1]) m.beam(e * (o - 0.3), -0.5, -k * 2, e * o * 0.95, top + 0.2 * k, -k * 2, 0.25, 0.7);
    m.color([150, 215, 255]).mat(MAT.InteriorLight, 1).box(0, H + 0.15, face - 0.06, W * 1.8, 0.14, 0.08);
  } else m.box(0, top, 0, o * 2 + 0.5, 0.35, 2.2, true, true);
  // clearance board and signal heads
  m.color([24, 92, 62]).mat(MAT.Sign).box(0, H + 0.35, face - 0.12, Math.min(7, W), 0.75, 0.12);
  for (const e of [-1, 1]) m.color([250, 170, 40]).mat(MAT.Sign).box(e * (W + 0.7), 2.6, face - 0.12, 0.35, 0.35, 0.12);
}
