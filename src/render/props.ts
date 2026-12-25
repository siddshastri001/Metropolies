/** Instanced meshes: vegetation, street furniture, decorations, vehicles and people. Forward is +Z, scale 1 = metres. */
import type { DecorationKind, RGB, VehicleKind } from '../core/types';
import type { PropKind } from './instances';
import { MAT, MeshBuilder, WIN } from './MeshBuilder';

type Make = (m: MeshBuilder, lod: 0 | 1) => void;
const W: RGB = [234, 235, 232], D: RGB = [52, 55, 60], S: RGB = [146, 152, 158], ST: RGB = [186, 180, 168];

const trunk = (m: MeshBuilder, h: number, r: number, c: RGB, lod: number): void => { m.color(c).mat(MAT.Bark).cylinder(0, -0.4, 0, r, r * 0.62, h + 0.4, lod ? 4 : 7, false); };
const leaf = (m: MeshBuilder, c: RGB): MeshBuilder => m.color(c).mat(MAT.Foliage);

const PROPS: Record<PropKind, Make> = {
  oak(m, lod) {
    trunk(m, 4.4, 0.42, [96, 76, 58], lod);
    const c: RGB = [82, 108, 54];
    if (lod) { leaf(m, c).blob(0, 7.4, 0, 4.3, 3.7, 4.3, 7, 5, 0.34, 1, 0.42); return; }
    for (const [x, y, z] of [[1.9, 5.2, 0.6], [-1.6, 5.5, -1], [0.2, 5.3, 1.8]]) m.color([96, 76, 58]).mat(MAT.Bark).beam(0, 3.2, 0, x, y, z, 0.24);
    leaf(m, c).blob(0, 8.4, 0, 3.4, 2.9, 3.4, 11, 7, 0.24, 1, 0.5);
    for (let i = 0; i < 5; i++) { const a = i * 1.2566 + 0.3; leaf(m, [78 + i * 5, 104 + i * 5, 52]).blob(Math.cos(a) * 2.5, 6.5 + (i % 2) * 0.9, Math.sin(a) * 2.5, 2.35, 1.95, 2.35, 9, 6, 0.28, i + 2, 0.42); }
  },
  neem(m, lod) {
    trunk(m, 5, 0.34, [110, 88, 66], lod);
    const c: RGB = [94, 118, 60];
    if (lod) { leaf(m, c).blob(0, 7.6, 0, 4.7, 2.9, 4.7, 7, 5, 0.36, 3, 0.42); return; }
    for (let i = 0; i < 4; i++) { const a = i * 1.57; m.color([110, 88, 66]).mat(MAT.Bark).beam(0, 3.4, 0, Math.cos(a) * 2.2, 6, Math.sin(a) * 2.2, 0.2); }
    leaf(m, c).blob(0, 8.5, 0, 3, 1.9, 3, 10, 6, 0.26, 3, 0.55);
    for (let i = 0; i < 6; i++) { const a = i * 1.047; leaf(m, [88 + (i % 3) * 8, 114 + (i % 3) * 7, 56]).blob(Math.cos(a) * 3.1, 7 + (i % 2) * 0.6, Math.sin(a) * 3.1, 2.1, 1.5, 2.1, 9, 5, 0.3, i + 9, 0.45); }
  },
  pine(m, lod) {
    trunk(m, 3, 0.28, [88, 66, 50], lod);
    const n = lod ? 3 : 6;
    for (let i = 0; i < n; i++) { const t = i / n; m.color([52 + i * 5, 92 + i * 5, 50], 0.6 + t * 0.4).mat(MAT.Foliage).cylinder(0, 1.8 + t * 8.6, 0, 3.1 * (1 - t * 0.86), 0.12, lod ? 4.6 : 3.1, lod ? 6 : 10, false); }
  },
  palm(m, lod) {
    m.color([142, 120, 92]).mat(MAT.Bark);
    if (lod) m.cylinder(0, -0.3, 0, 0.26, 0.18, 8.6, 4, false); else for (let i = 0; i < 6; i++) m.cylinder(Math.sin(i * 0.3) * 0.16, -0.3 + i * 1.45, 0, 0.3 - i * 0.015, 0.23 - i * 0.012, 1.55, 7, false);
    const n = lod ? 6 : 13, y = 8.2;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.28319, c = Math.cos(a), s = Math.sin(a), L = 3.7, up = i % 2 ? 1.2 : 0.55, seg = lod ? 2 : 4;
      m.color([96, 126, 62]).mat(MAT.Foliage);
      for (let q = 0; q < seg; q++) {
        const f = (t: number): [number, number, number] => [t * L, y + up * Math.sin(t * 2.4) - t * t * 2.1, 0.55 * Math.sin(Math.min(1, t * 1.15 + 0.12) * 3.1)];
        const [r0, y0, w0] = f(q / seg), [r1, y1, w1] = f((q + 1) / seg);
        for (const e of [1, -1]) { // folded frond, both faces
          m.quad(c * r0, y0, s * r0, c * r1, y1, s * r1, c * r1 - s * w1 * e, y1 - w1 * 0.4, s * r1 + c * w1 * e, c * r0 - s * w0 * e, y0 - w0 * 0.4, s * r0 + c * w0 * e, 0, 1, 0);
          if (!lod) m.quad(c * r0, y0 - 0.03, s * r0, c * r1, y1 - 0.03, s * r1, c * r1 - s * w1 * e, y1 - w1 * 0.4 - 0.03, s * r1 + c * w1 * e, c * r0 - s * w0 * e, y0 - w0 * 0.4 - 0.03, s * r0 + c * w0 * e, 0, -1, 0);
        }
      }
    }
  },
  bush(m, lod) { leaf(m, [84, 110, 58]).blob(0, 0.55, 0, 0.95, 0.8, 0.95, lod ? 6 : 9, lod ? 4 : 6, 0.3, 4, 0.45); if (!lod) leaf(m, [92, 118, 62]).blob(0.6, 0.42, 0.3, 0.62, 0.55, 0.62, 8, 5, 0.3, 5, 0.45); },
  flowerbed(m) { m.color([150, 104, 78]).mat(MAT.Paint).box(0, 0, 0, 3.2, 0.32, 1.7); m.color([88, 136, 58]).mat(MAT.Flower).blob(0, 0.34, 0, 1.5, 0.38, 0.76, 12, 5, 0.12, 2, 0.7); },
  terrace(m) { m.color([184, 158, 126]).mat(MAT.Paint); for (let i = 0; i < 3; i++) { m.color([184, 158, 126]).mat(MAT.Paint).box(0, 0, -i * 1.3, 7, 0.6 + i * 0.6, 2.6 - i * 0.2); m.color([90, 140, 60]).mat(MAT.Flower).box(0, 0.6 + i * 0.6, -i * 1.3 + 0.6, 6.7, 0.25, 0.9); } leaf(m, [84, 130, 54]).blob(-2.4, 2.6, -2.7, 0.9, 1, 0.9, 8, 5, 0.3, 1).blob(2.2, 2.6, -2.7, 1, 1.1, 1, 8, 5, 0.3, 2); },
  fountain(m) {
    m.color(ST).mat(MAT.Paint).lathe(0, 0, 0, [[3.4, 0], [3.5, 0.55], [3.2, 0.62], [3, 0.35]], 28);
    m.color([110, 200, 215]).mat(MAT.Pool).disc(0, 0.46, 0, 3.05, 28).disc(0, 1.72, 0, 1.25, 20);
    m.color(ST).mat(MAT.Paint).lathe(0, 0.3, 0, [[0.5, 0], [0.28, 0.5], [0.34, 1], [1.4, 1.45], [1.3, 1.48]], 20).lathe(0, 1.6, 0, [[0.2, 0], [0.14, 0.6], [0.5, 0.95], [0.1, 0.98]], 12);
    m.color([222, 240, 248]).mat(MAT.Paint).cylinder(0, 2.4, 0, 0.09, 0.03, 1.5, 6);
    for (let i = 0; i < 10; i++) { const a = i * 0.6283, c = Math.cos(a), t = Math.sin(a); let r0 = 0.05, y0 = 3.5; for (const [r, y] of [[0.45, 3.75], [0.85, 3.2], [1.1, 2.1]]) { m.beam(c * r0, y0, t * r0, c * r, y, t * r, 0.05); r0 = r; y0 = y; } }
  },
  statue(m) { m.color(ST).mat(MAT.Paint).box(0, 0, 0, 2.2, 0.4, 2.2).box(0, 0.4, 0, 1.5, 1.9, 1.5).box(0, 2.3, 0, 1.8, 0.2, 1.8); m.color([112, 96, 66]).mat(MAT.Metal).cylinder(0, 2.5, 0, 0.46, 0.3, 1.5, 10).cylinder(0, 3.9, 0, 0.36, 0.42, 0.8, 10).blob(0, 5, 0, 0.27, 0.33, 0.27, 10, 7, 0, 1, 1).beam(0.3, 4.6, 0, 0.95, 5.3, 0.3, 0.17).beam(-0.35, 4.6, 0, -0.5, 3.8, 0.2, 0.17); },
  monument(m) { m.color(ST).mat(MAT.Paint); for (let i = 0; i < 4; i++) m.box(0, i * 0.35, 0, 7 - i * 1.1, 0.35, 7 - i * 1.1); m.color([206, 186, 154]).box(0, 1.4, 0, 2.6, 2.4, 2.6); m.color([216, 196, 164]).mat(MAT.Paint).cylinder(0, 3.8, 0, 0.95 * 1.2, 0.62, 12, 4, true); m.color([222, 182, 84]).mat(MAT.Metal).lathe(0, 15.8, 0, [[0.6, 0], [0.7, 0.4], [0.2, 1], [0, 2]], 10); m.color([255, 206, 130]).mat(MAT.Lamp).box(2.3, 1.4, 2.3, 0.3, 0.3, 0.3).box(-2.3, 1.4, 2.3, 0.3, 0.3, 0.3); },
  bench(m) { m.color([146, 98, 60]).mat(MAT.Wood).box(0, 0.42, 0, 1.8, 0.07, 0.5); m.quad(-0.9, 0.55, -0.25, 0.9, 0.55, -0.25, 0.9, 0.98, -0.34, -0.9, 0.98, -0.34, 0, 0.2, 0.97, 1.8, 0.4); m.quad(-0.9, 0.55, -0.29, 0.9, 0.55, -0.29, 0.9, 0.98, -0.38, -0.9, 0.98, -0.38, 0, 0, -1, 1.8, 0.4); m.color(D).mat(MAT.Paint).box(-0.7, 0, 0, 0.08, 0.44, 0.46).box(0.7, 0, 0, 0.08, 0.44, 0.46); },
  lamp(m, lod) { m.color([96, 102, 108]).mat(MAT.Paint).cylinder(0, 0, 0, 0.13, 0.075, 8.1, lod ? 4 : 7, false); if (!lod) m.cylinder(0, 0, 0, 0.22, 0.18, 0.7, 7); m.beam(0, 8, 0, 0, 8.45, 1.9, 0.1); m.box(0, 8.32, 2.35, 0.34, 0.14, 1); m.color([255, 230, 180]).mat(MAT.Lamp).box(0, 8.22, 2.4, 0.26, 0.1, 0.78, false, true); },
  lamp2(m, lod) { m.color([96, 102, 108]).mat(MAT.Paint).cylinder(0, 0, 0, 0.15, 0.085, 8.3, lod ? 4 : 7, false); for (const s of [-1, 1]) { m.color([96, 102, 108]).mat(MAT.Paint).beam(0, 8.1, 0, 0, 8.45, s * 1.9, 0.1).box(0, 8.32, s * 2.35, 0.34, 0.14, 1); m.color([255, 230, 180]).mat(MAT.Lamp).box(0, 8.22, s * 2.4, 0.26, 0.1, 0.78, false, true); } },
  shelter(m) { m.color([120, 84, 60]).mat(MAT.Wood); for (const a of [-1, 1]) for (const b of [-1, 1]) m.box(a * 1.8, 0, b * 1.4, 0.16, 2.6, 0.16); m.color([170, 92, 62]).mat(MAT.RoofTile); const f = 2.5, g = 2.1; m.quad(-f, 2.5, g, f, 2.5, g, 0.8, 3.7, 0, -0.8, 3.7, 0, 0, 0.87, 0.5, 5, 2.4); m.quad(-f, 2.5, -g, f, 2.5, -g, 0.8, 3.7, 0, -0.8, 3.7, 0, 0, 0.87, -0.5, 5, 2.4); for (const s of [-1, 1]) m.face(s * f, 2.5, -g, s * f, 2.5, g, s * 0.8, 3.7, 0, s, 1, 0, 4, 2); m.color([146, 98, 60]).mat(MAT.Wood).box(0, 0.45, -0.9, 3, 0.08, 0.5); },
  bollard(m) { m.color(D).mat(MAT.Paint).cylinder(0, 0, 0, 0.13, 0.11, 0.9, 8); m.color([240, 236, 220]).cylinder(0, 0.62, 0, 0.128, 0.126, 0.12, 8, false); },
  path(m) { m.color([190, 178, 158]).mat(MAT.Paving).box(0, -0.4, 0, 4, 0.47, 4); },
  playground(m) {
    m.color([206, 164, 108]).mat(MAT.RoofFlat).disc(0, 0.06, 0, 4.8, 20); m.color([226, 66, 52]).mat(MAT.Paint); for (const a of [-1, 1]) for (const b of [-1, 1]) m.box(-1.6 + a * 0.7, 0, b * 0.7, 0.13, 3.1, 0.13); m.color([250, 200, 50]).box(-1.6, 1.5, 0, 1.6, 0.12, 1.6); m.color([50, 130, 210]).cylinder(-1.6, 3.1, 0, 1.35, 0.05, 1, 4); m.color([250, 200, 50]).beam(-0.8, 1.55, 0, 1.8, 0.2, 0, 0.8, 0.12);
    m.color([60, 160, 100]); for (const s of [-1, 1]) m.beam(s * 1.5, 0, 2.1, s * 1.5, 2.5, 2.9, 0.12).beam(s * 1.5, 0, 3.7, s * 1.5, 2.5, 2.9, 0.12); m.beam(-1.5, 2.5, 2.9, 1.5, 2.5, 2.9, 0.12); for (const s of [-0.6, 0.6]) { m.color(D).box(s, 0.55, 2.9, 0.5, 0.06, 0.26).beam(s - 0.2, 0.6, 2.9, s - 0.2, 2.5, 2.9, 0.03).beam(s + 0.2, 0.6, 2.9, s + 0.2, 2.5, 2.9, 0.03); } m.color([240, 130, 40]).beam(-1.5, 0.35, -2.7, 1.6, 0.95, -2.7, 0.3, 0.1).box(0, 0, -2.7, 0.3, 0.6, 0.3);
  },
  sign(m) { m.color(S).mat(MAT.Paint).box(-0.8, 0, 0, 0.1, 2.6, 0.1).box(0.8, 0, 0, 0.1, 2.6, 0.1); m.color([34, 104, 150]).box(0, 1.35, 0, 2, 1.2, 0.08); m.color(W).box(0, 2.1, 0.05, 1.5, 0.16, 0.02).box(-0.2, 1.75, 0.05, 1.1, 0.12, 0.02); },
  barrier(m) { for (let i = 0; i < 5; i++) m.color(i % 2 ? [222, 60, 40] : W).mat(MAT.Paint).box(-1.6 + i * 0.8, 0.12, 0, 0.8, 0.72, 0.22); m.color(D).box(-1.5, 0, 0, 0.25, 0.12, 0.6).box(1.5, 0, 0, 0.25, 0.12, 0.6); },
  signal(m, lod) {
    m.color([70, 74, 78]).mat(MAT.Paint).cylinder(0, 0, 0, 0.12, 0.09, 5.8, lod ? 4 : 7, false).beam(0, 5.7, 0, -3.6, 5.9, 0, 0.11);
    for (const [x, y] of [[-3.5, 5.1], [0.05, 3]]) { m.color([32, 34, 36]).mat(MAT.Paint).box(x, y, 0.1, 0.42, 1.25, 0.3); for (let i = 0; i < 3; i++) { m.mat(24, i).color(W).cylinder(x, y + 0.98 - i * 0.38, 0.26, 0.001, 0.001, 0.001, 3, false); m.box(x, y + 0.86 - i * 0.38, 0.26, 0.25, 0.25, 0.06); } }
  },
  rotor(m) { m.color(W).mat(MAT.Paint).lathe(0, 0, 0, [[0.01, -0.7], [0.8, -0.5], [0.9, 0.3], [0.01, 0.8]], 10); for (let i = 0; i < 3; i++) { const a = i * 2.0944, c = Math.cos(a), s = Math.sin(a), P = (l: number, o: number): [number, number] => [c * l - s * o, s * l + c * o]; const seg: [number, number, number][] = [[1, 0.5, 0.45], [6, 1.6, 0.35], [17, 0.85, 0.2], [29, 0.2, 0.08]]; for (let q = 0; q < 3; q++) { const [l0, w0, t0] = seg[q], [l1, w1, t1] = seg[q + 1]; const [ax, ay] = P(l0, -0.35), [bx, by] = P(l1, -0.3), [cx, cy] = P(l1, w1), [dx, dy] = P(l0, w0); m.quad(ax, ay, t0, bx, by, t1, cx, cy, t1 * 0.3, dx, dy, t0 * 0.3, 0, 0, 1); m.quad(ax, ay, -t0, bx, by, -t1, cx, cy, -t1 * 0.3, dx, dy, -t0 * 0.3, 0, 0, -1); m.quad(ax, ay, -t0, bx, by, -t1, bx, by, t1, ax, ay, t0, s, -c, 0); } } },
  stop(m) { m.color([48, 54, 62]).mat(MAT.Paint).box(-1.9, 0, -0.6, 0.1, 2.6, 0.1).box(1.9, 0, -0.6, 0.1, 2.6, 0.1); m.color([225, 230, 232]).box(0, 2.6, 0, 4.3, 0.13, 1.7, true, true); m.color([150, 190, 200]).mat(MAT.Glass).box(0, 0.4, -0.62, 3.7, 2, 0.05); m.color([146, 98, 60]).mat(MAT.Wood).box(0, 0.45, -0.3, 2.6, 0.07, 0.4); m.color([255, 255, 255]).mat(MAT.Body).box(2.6, 0, 0, 0.1, 3.1, 0.1).box(2.6, 2.5, 0, 0.12, 0.75, 0.75); },
  parkedcar(m, lod) { VEHICLES.car(m, lod); },
};

/* ------------------------------ vehicles ------------------------------ */

const wheels = (m: MeshBuilder, w: number, zs: number[], r: number, lod: number): void => {
  for (const s of [-1, 1]) for (const z of zs) {
    m.color([24, 24, 26]).mat(MAT.Paint);
    if (lod) m.box(s * (w / 2 - 0.12), 0, z, 0.26, r * 2, r * 1.8, false);
    else { const n = 10; for (let i = 0; i < n; i++) { const a = (i / n) * 6.28319, b = ((i + 1) / n) * 6.28319, x = s * (w / 2 + 0.01), xi = s * (w / 2 - 0.24); m.quad(x, r + Math.sin(a) * r, z + Math.cos(a) * r, x, r + Math.sin(b) * r, z + Math.cos(b) * r, xi, r + Math.sin(b) * r, z + Math.cos(b) * r, xi, r + Math.sin(a) * r, z + Math.cos(a) * r, 0, Math.sin((a + b) / 2), Math.cos((a + b) / 2)); m.face(x, r, z, x, r + Math.sin(a) * r, z + Math.cos(a) * r, x, r + Math.sin(b) * r, z + Math.cos(b) * r, s, 0, 0); } m.color([170, 174, 178]).box(s * (w / 2 + 0.005), r * 0.55, z, 0.04, r * 0.9, r * 0.9); }
  }
};
const lights = (m: MeshBuilder, w: number, L: number, y: number): void => { for (const s of [-1, 1]) { m.color(W).mat(MAT.HeadLight).box(s * w * 0.36, y, L / 2 - 0.02, w * 0.2, 0.17, 0.08); m.color([180, 20, 20]).mat(MAT.TailLight).box(s * w * 0.37, y + 0.06, -L / 2 + 0.02, w * 0.18, 0.18, 0.08); } };
const paint = (m: MeshBuilder, k = 255): MeshBuilder => m.color([k, k, k]).mat(MAT.Body);
/** Car-like body from a side profile: lower shell plus tapered glasshouse. */
function carBody(m: MeshBuilder, lod: number, w: number, L: number, belt: number, roof: number, hood: number, boot: number): void {
  const prof: [number, number][] = [[L / 2, 0.42], [L / 2 - 0.05, belt * 0.78], [L / 2 - 0.35, belt * 0.9], [hood, belt], [boot, belt], [-L / 2 + 0.15, belt * 0.97], [-L / 2, belt * 0.7], [-L / 2, 0.38]];
  paint(m); const hw = w / 2;
  for (let i = 0; i < prof.length - 1; i++) { const [z0, y0] = prof[i], [z1, y1] = prof[i + 1], dz = z1 - z0, dy = y1 - y0, l = Math.hypot(dz, dy) || 1; m.quad(-hw, y0, z0, hw, y0, z0, hw, y1, z1, -hw, y1, z1, 0, -dz / l, dy / l); }
  for (const s of [-1, 1]) { for (let i = 0; i < prof.length - 1; i++) { const a = prof[i], b = prof[i + 1]; m.quad(s * hw, 0.3, a[0], s * hw, 0.3, b[0], s * hw, b[1], b[0], s * hw, a[1], a[0], s, 0.05, 0); } }
  const c0 = hood, c1 = hood - (roof - belt) * 1.25, c2 = boot + (roof - belt) * 0.75, c3 = boot, t = hw * 0.8, bt = hw * 0.97;
  m.color([70, 86, 98]).mat(MAT.Glass); const sl = Math.hypot(c0 - c1, roof - belt), sr = Math.hypot(c2 - c3, roof - belt);
  m.quad(-bt, belt, c0, bt, belt, c0, t, roof, c1, -t, roof, c1, 0, (c0 - c1) / sl, (roof - belt) / sl); m.quad(-bt, belt, c3, bt, belt, c3, t, roof, c2, -t, roof, c2, 0, (c2 - c3) / sr, -(roof - belt) / sr); for (const s of [-1, 1]) m.quad(s * bt, belt, c0, s * bt, belt, c3, s * t, roof, c2, s * t, roof, c1, s * 0.95, 0.3, 0);
  paint(m).quad(-t, roof, c1, t, roof, c1, t, roof, c2, -t, roof, c2, 0, 1, 0);
  if (!lod) { for (const s of [-1, 1]) { const mid = (c1 + c2) / 2; m.quad(s * (t + 0.02), roof, mid + 0.06, s * (t + 0.02), roof, mid - 0.06, s * (bt + 0.01), belt, mid - 0.06, s * (bt + 0.01), belt, mid + 0.06, s, 0.2, 0); m.color(D).mat(MAT.Paint).box(s * (hw + 0.1), belt, c0 - 0.35, 0.18, 0.14, 0.1); paint(m); } m.color([30, 32, 34]).mat(MAT.Paint).box(0, 0.45, L / 2 - 0.01, w * 0.42, 0.2, 0.06).box(0, 0.28, 0, w * 0.94, 0.12, L * 0.94, false); }
}
const boxy = (m: MeshBuilder, lod: number, w: number, L: number, h: number, glassY: number, glassH: number, doors: boolean): void => {
  paint(m).box(0, 0.36, 0, w, h - 0.36, L); m.color([58, 74, 86]).mat(MAT.Glass).box(0, glassY, 0, w + 0.03, glassH, L * 0.92, false).box(0, glassY - 0.15, L / 2 - 0.03, w * 0.9, glassH + 0.35, 0.1, false); paint(m, 235).box(0, h, 0, w * 0.92, 0.1, L * 0.96);
  if (!lod) { paint(m, 215); const n = Math.max(3, Math.round(L / 1.7)); for (let i = 1; i < n; i++) m.box(0, glassY, -L * 0.46 + (i * L * 0.92) / n, w + 0.05, glassH, 0.12, false); m.color([190, 194, 198]).mat(MAT.Paint).box(0, h + 0.08, -L * 0.2, w * 0.6, 0.24, 2.2).box(0, h + 0.08, L * 0.2, w * 0.6, 0.24, 1.8); if (doors) m.color([40, 48, 54]).mat(MAT.Glass).box(w / 2 + 0.02, 0.45, L * 0.36, 0.03, h - 0.9, 1.1, false).box(w / 2 + 0.02, 0.45, -L * 0.05, 0.03, h - 0.9, 1.3, false); }
};

/** Nominal [width, height, length] used to normalise instance scale. */
export const VEHICLE_SIZE: Record<VehicleKind, [number, number, number]> = {
  car: [1.8, 1.48, 4.3], taxi: [1.8, 1.7, 4.3], bus: [2.55, 3.2, 11.5], tram: [2.6, 3.5, 24], metro: [2.9, 3.7, 40], train: [3, 3.9, 60], truck: [2.5, 3.5, 9], van: [2, 2.2, 5.2], motorcycle: [0.75, 1.6, 2.1], bike: [0.6, 1.7, 1.75], emergency: [2.1, 2.5, 5.8],
};
const rider = (m: MeshBuilder, seat: number, c: RGB): void => { paint(m).box(0, seat, -0.18, 0.4, 0.62, 0.28); m.color([60, 66, 84]).mat(MAT.Paint).beam(-0.14, seat + 0.05, -0.1, -0.16, seat - 0.38, 0.28, 0.14).beam(0.14, seat + 0.05, -0.1, 0.16, seat - 0.38, 0.28, 0.14); m.color(c).blob(0, seat + 0.78, -0.14, 0.15, 0.17, 0.16, 7, 5, 0, 1, 1); };
const cars = (m: MeshBuilder, lod: number, L: number, w: number, h: number, n: number): void => { const u = L / n; for (let i = 0; i < n; i++) { const z = -L / 2 + u * (i + 0.5); paint(m).box(0, 0.5, z, w, h - 0.7, u - 0.5); m.color([58, 74, 86]).mat(MAT.Glass).box(0, 1.65, z, w + 0.04, 0.95, u - 1.3, false); m.color([204, 208, 212]).mat(MAT.Paint).box(0, h - 0.2, z, w * 0.88, 0.2, u - 0.8); if (!lod) { m.color([46, 50, 56]).mat(MAT.Paint).box(0, 0.05, z - u * 0.3, w * 0.8, 0.5, 2.2, false).box(0, 0.05, z + u * 0.3, w * 0.8, 0.5, 2.2, false); paint(m, 200); for (let q = -1; q <= 1; q++) m.box(0, 0.7, z + q * u * 0.25, w + 0.06, 2, 0.1, false); } if (i < n - 1) m.color([44, 46, 50]).mat(MAT.Paint).box(0, 0.7, z + u / 2, w * 0.8, h - 1.2, 0.6); } m.color([58, 74, 86]).mat(MAT.Glass).box(0, 1.6, L / 2 - 0.24, w * 0.86, 1.2, 0.08, false).box(0, 1.6, -L / 2 + 0.24, w * 0.86, 1.2, 0.08, false); lights(m, w, L - 0.4, 0.95); };

const VEHICLES: Record<VehicleKind, Make> = {
  car(m, lod) { carBody(m, lod, 1.8, 4.3, 0.92, 1.46, 0.85, -1.55); wheels(m, 1.8, [1.32, -1.3], 0.32, lod); lights(m, 1.8, 4.3, 0.6); },
  taxi(m, lod) { carBody(m, lod, 1.8, 4.3, 0.92, 1.48, 0.85, -1.55); wheels(m, 1.8, [1.32, -1.3], 0.32, lod); lights(m, 1.8, 4.3, 0.6); m.color([30, 30, 32]).mat(MAT.Paint).box(0, 1.47, -0.3, 1.46, 0.03, 1.7); m.color([255, 214, 80]).mat(MAT.Sign).box(0, 1.5, -0.1, 0.62, 0.2, 0.24); },
  van(m, lod) { carBody(m, lod, 2, 5.2, 1.1, 2.15, 1.75, -2.5); wheels(m, 2, [1.6, -1.6], 0.36, lod); lights(m, 2, 5.2, 0.72); paint(m).box(0, 1.05, -1.25, 1.98, 1.1, 2.6); },
  bus(m, lod) { boxy(m, lod, 2.55, 11.5, 3.05, 1.35, 1.05, true); wheels(m, 2.55, [3.7, -3.2], 0.5, lod); lights(m, 2.55, 11.5, 0.75); m.color([255, 170, 50]).mat(MAT.Sign).box(0, 2.62, 5.76, 1.5, 0.28, 0.04); },
  truck(m, lod) { paint(m).box(0, 0.75, 3.2, 2.35, 1.75, 2.2); m.color([58, 74, 86]).mat(MAT.Glass).box(0, 1.55, 4.27, 2.1, 0.8, 0.08, false).box(0, 1.6, 3.5, 2.38, 0.65, 1, false); m.color([222, 224, 222]).mat(MAT.Metal).box(0, 1, -1.25, 2.5, 2.45, 6.4); m.color(D).mat(MAT.Paint).box(0, 0.5, 0, 1.2, 0.5, 8.6); wheels(m, 2.4, [3.1, -1.9, -3.1], 0.5, lod); lights(m, 2.35, 8.7, 0.85); },
  motorcycle(m, lod) { m.color(D).mat(MAT.Paint).box(0, 0.42, 0, 0.26, 0.34, 1); paint(m).box(0, 0.7, 0.2, 0.3, 0.24, 0.6); m.color([24, 24, 26]).mat(MAT.Paint).box(0, 0, 0.72, 0.13, 0.62, 0.62).box(0, 0, -0.72, 0.13, 0.62, 0.62).beam(-0.32, 1.02, 0.55, 0.32, 1.02, 0.55, 0.06); m.color(W).mat(MAT.HeadLight).box(0, 0.82, 0.68, 0.18, 0.18, 0.1); m.color([180, 20, 20]).mat(MAT.TailLight).box(0, 0.7, -0.92, 0.16, 0.1, 0.06); rider(m, 0.82, [190, 40, 36]); void lod; },
  bike(m, lod) { for (const z of [0.52, -0.52]) for (let i = 0, n = lod ? 5 : 10; i < n; i++) { const a = (i / n) * 6.283, b = ((i + 1) / n) * 6.283, r = 0.34; m.color([28, 28, 30]).mat(MAT.Paint).beam(0, r + Math.sin(a) * r, z + Math.cos(a) * r, 0, r + Math.sin(b) * r, z + Math.cos(b) * r, 0.045); } m.color([60, 130, 170]).beam(0, 0.34, -0.52, 0, 0.8, -0.2, 0.045).beam(0, 0.8, -0.2, 0, 0.84, 0.36, 0.045).beam(0, 0.34, 0.52, 0, 1, 0.34, 0.045).beam(-0.25, 1, 0.34, 0.25, 1, 0.34, 0.04); rider(m, 0.86, [196, 146, 110]); },
  emergency(m, lod) { m.color([246, 246, 244]).mat(MAT.Paint).box(0, 0.4, -0.7, 2.1, 1.95, 4.2).box(0, 0.4, 2.05, 2, 0.8, 1.5); m.color([58, 74, 86]).mat(MAT.Glass); m.quad(-0.96, 1.2, 2.5, 0.96, 1.2, 2.5, 0.88, 2.1, 1.42, -0.88, 2.1, 1.42, 0, 0.77, 0.64); for (const s of [-1, 1]) m.face(s * 0.98, 1.2, 2.5, s * 0.98, 1.2, 1.4, s * 0.92, 2.1, 1.42, s, 0, 0); paint(m).box(0, 1.05, -0.7, 2.13, 0.42, 4.22, false).box(0, 0.72, 2.05, 2.03, 0.2, 1.52, false); m.mat(MAT.Siren).color(W); m.quad(-0.8, 2.36, 1.2, 0, 2.36, 1.2, 0, 2.62, 1.2, -0.8, 2.62, 1.2, 0, 0, 1, 0.2, 1); m.quad(0, 2.36, 1.2, 0.8, 2.36, 1.2, 0.8, 2.62, 1.2, 0, 2.62, 1.2, 0, 0, 1, 1, 1, 0.9); m.quad(-0.8, 2.62, 1.2, 0, 2.62, 1.2, 0, 2.62, 0.9, -0.8, 2.62, 0.9, 0, 1, 0, 0.2, 1); m.quad(0, 2.62, 1.2, 0.8, 2.62, 1.2, 0.8, 2.62, 0.9, 0, 2.62, 0.9, 0, 1, 0, 1, 1, 0.9); wheels(m, 2.1, [1.95, -1.7], 0.38, lod); lights(m, 2, 5.6, 0.72); },
  tram(m, lod) { cars(m, lod, 24, 2.6, 3.5, 3); }, metro(m, lod) { cars(m, lod, 40, 2.9, 3.7, 2); }, train(m, lod) { cars(m, lod, 60, 3, 3.9, 3); },
};

function person(m: MeshBuilder, lod: number): void {
  m.color([56, 62, 82]).mat(MAT.Paint).box(-0.1, 0, 0, 0.15, 0.86, 0.18, false).box(0.1, 0, 0, 0.15, 0.86, 0.18, false);
  paint(m); if (lod) m.box(0, 0.84, 0, 0.42, 0.62, 0.24); else { m.cylinder(0, 0.82, 0, 0.17, 0.23, 0.6, 8, true, 0.12, 0.14); m.box(-0.28, 0.86, 0, 0.1, 0.56, 0.12).box(0.28, 0.86, 0, 0.1, 0.56, 0.12); }
  m.color([176, 124, 92]).mat(MAT.Paint); if (lod) m.box(0, 1.48, 0, 0.2, 0.24, 0.2); else { m.blob(0, 1.6, 0.01, 0.115, 0.14, 0.125, 8, 6, 0, 1, 1); m.color([38, 30, 26]).blob(0, 1.655, -0.025, 0.125, 0.115, 0.13, 8, 5, 0, 1, 1); }
}

export function buildPropMesh(kind: PropKind, lod: 0 | 1): MeshBuilder { const m = new MeshBuilder(512).reset(); PROPS[kind](m, lod); return m; }
export function buildVehicleMesh(kind: VehicleKind, lod: 0 | 1): MeshBuilder { const m = new MeshBuilder(512).reset(); (VEHICLES[kind] ?? VEHICLES.car)(m, lod); return m; }
export function buildPersonMesh(lod: 0 | 1): MeshBuilder { const m = new MeshBuilder(256).reset(); person(m, lod); return m; }
export const PROP_KINDS = Object.keys(PROPS) as PropKind[];
export const VEHICLE_KINDS = Object.keys(VEHICLES) as VehicleKind[];

export const DECORATION_PROP: Record<DecorationKind, PropKind> = {
  tree_oak: 'oak', tree_palm: 'palm', tree_pine: 'pine', tree_neem: 'neem', bush: 'bush', flowerbed: 'flowerbed', fountain: 'fountain', statue: 'statue', monument: 'monument',
  bench: 'bench', streetlight: 'lamp', shelter: 'shelter', bollard: 'bollard', path: 'path', playground: 'playground', sign: 'sign', barrier: 'barrier', terrace_garden: 'terrace',
};
export const IS_TREE = new Set<PropKind>(['oak', 'palm', 'pine', 'neem', 'bush']);
void WIN;
