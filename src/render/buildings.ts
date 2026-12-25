/** Architecture generators. Local +Z is the street front; y = 0 is the finished ground level. */
import type { Building, BuildingTemplate, RGB } from '../core/types';
import { clamp } from '../core/geometry';
import { mixRgb, scaleRgb } from './math';
import { MAT, WIN, type MeshBuilder } from './MeshBuilder';
import { CONCRETE, DARK, Kit, PAVE, STEEL, TILE_RED, WHITE, type BuildingSinks } from './buildingKit';

export interface BuildInput {
  building: Building;
  template: BuildingTemplate | undefined;
  baseY: number;
  /** How far the foundation must reach below baseY. */
  foundation: number;
  detail: number;
  seed: number;
}

export type LitUse = 'home' | 'work' | 'always' | 'leisure' | 'industry';

export function litUse(t: BuildingTemplate | undefined, b: Building): LitUse {
  const c = t?.category;
  if (c === 'residential' || b.zone?.startsWith('res_')) return 'home';
  if (c === 'healthcare' || c === 'safety' || c === 'transport') return 'always';
  if (c === 'industrial' || c === 'utility') return 'industry';
  if (c === 'tourism' || c === 'sports' || t?.hotelRooms || /cinema|mall|market|restaurant/.test(`${b.zone ?? ''} ${t?.tags?.join(' ') ?? ''}`)) return 'leisure';
  return 'work';
}

type Gen = (k: Kit) => void;

/** Choose a generator from template id, tags, category and proportions. */
export function archetype(t: BuildingTemplate | undefined, b: Building): string {
  const tags = new Set(t?.tags ?? []);
  const id = b.templateId, has = (...x: string[]): boolean => x.some((v) => tags.has(v));
  const name = `${id} ${b.name ?? ''}`.toLowerCase();
  switch (t?.transit) {
    case 'airport': return 'airport';
    case 'port': case 'cargo_port': return 'port';
    case 'rail_station': case 'metro_station': case 'freight_station': return 'railway';
    case 'bus_terminal': return 'busTerminal';
    case 'bus_depot': case 'metro_depot': case 'tram_depot': case 'taxi_depot': return 'depot';
    case 'bus_stop': case 'tram_stop': case 'taxi_stand': return 'shelter';
  }
  if (has('parking')) return b.floors > 1 ? 'parkingDeck' : 'parkingLot';
  if (has('solar')) return 'solar';
  if (has('wind')) return 'wind';
  if (has('hydro')) return 'hydro';
  if (has('nuclear')) return 'nuclear';
  if (has('coal', 'gas', 'incinerator')) return 'thermal';
  if (has('battery', 'substation')) return 'substation';
  if (t?.category === 'utility' && has('tower')) return 'waterTower';
  if (has('landfill')) return 'landfill';
  if (has('sewage', 'treatment', 'pumping')) return 'waterPlant';
  if (has('arena')) return 'arena';
  if (has('stadium')) return 'stadium';
  if (has('tennis')) return 'courts';
  if (has('swimming')) return 'aquatics';
  if (has('theme_park')) return 'themePark';
  if (has('zoo')) return 'zoo';
  if (/expo/.test(name)) return 'expo';
  if (has('megaproject') && has('tower')) return 'spire';
  if (has('megaproject')) return 'spaceCentre';
  if (has('garden', 'park', 'plaza', 'playground')) return 'park';
  if (has('temple')) return 'temple';
  if (has('pagoda')) return 'pagoda';
  if (/clock_tower/.test(id)) return 'clockTower';
  if (has('monument')) return 'monument';
  if (has('observatory')) return 'observatory';
  if (has('convention', 'aquarium')) return 'convention';
  if (has('prison')) return 'prison';
  if (has('hospital')) return 'hospital';
  if (has('university')) return 'university';
  if (has('school', 'college')) return 'school';
  if (has('fire', 'rescue')) return 'fireStation';
  if (has('court', 'city_hall', 'council', 'secretariat', 'museum', 'library')) return 'civic';
  if (has('cinema', 'theatre')) return 'cinema';
  if (has('resort') || id === 'grand_hotel' || id === 'rajwada_haveli') return 'palace';
  if (t?.category === 'industrial' && !has('research', 'office')) {
    if (/silo/.test(name)) return 'silos';
    if (/container/.test(name)) return 'containerYard';
    if (/warehouse|logistic|storage|cold/.test(name)) return 'warehouse';
    return 'factory';
  }
  if (/mall|galleria|hyper|supermarket|bazaar_super|fresh/.test(name)) return 'bigBox';
  if (id === 'arcology_pod') return 'arcology';
  if (id === 'gated_township') return 'township';
  if (b.floors >= 13) return 'tower';
  if (b.floors >= 4) return 'midrise';
  if ((t?.category ?? 'residential') === 'residential' && b.floors <= 3) return b.width >= 24 && !/manor/.test(name) ? 'rowhouse' : 'house';
  return 'shop';
}

const roofFor = (k: Kit): RGB => (k.b.style === 'east_asian' ? [62, 72, 78] : k.b.style === 'european' ? [92, 88, 100] : k.b.style === 'american' ? [96, 84, 76] : k.pick<RGB>([TILE_RED, [142, 82, 58], [120, 74, 60]]));

/* ================================================================== */
/* Homes and shops                                                     */
/* ================================================================== */

const house: Gen = (k) => {
  const { b, w, d, floors, c1, c2, c3 } = k, st = b.style, fh = Math.min(3.4, k.fh);
  const big = w * d > 330;
  const bw = w * (big ? 0.62 : 0.74), bd = d * (big ? 0.5 : 0.62), z = -d * 0.08, H = floors * fh;
  const win = st === 'american' && k.chance(0.4) ? WIN.Brick : WIN.Punched;
  k.pathway(-w * 0.18, d * 0.36, 1.6, d * 0.28);
  if (st === 'indian' || st === 'south_asian') {
    // flat-roofed plastered house: balcony, parapet with jali, stair head and water tanks
    k.walls(0, z, bw, bd, 0, floors, fh, k.chance(0.5) ? WIN.Punched : WIN.Arched, c1, 3);
    k.flatRoof(0, z, bw, bd, H, c2, 0.95);
    k.bands(0, z, bw, bd, 0, floors, fh, c3);
    k.slab(-bw * 0.2, z + bd / 2 + 1, bw * 0.5, 2, 2.75, 0.2, c2);
    k.column(-bw * 0.42, z + bd / 2 + 1.8, 0, 2.75, 0.16, c2, 6);
    k.column(bw * 0.02, z + bd / 2 + 1.8, 0, 2.75, 0.16, c2, 6);
    if (floors > 1) k.fine(1, () => k.m.color(c2).mat(MAT.Facade, WIN.Jali, 10, 10).box(-bw * 0.2, 2.95, z + bd / 2 + 1.9, bw * 0.5, 0.85, 0.1));
    if (floors === 1 && b.templateId === 'village_house') k.gable(0, z, bw, bd, H + 0.3, 1.6, true, TILE_RED, c1, 0.7);
    else k.rooftop(0, z, bw, bd, H, true);
    k.fine(1, () => k.fence(w, d, 1.35, mixRgb(c1, WHITE, 0.4), Math.min(3.4, w * 0.3)));
  } else if (st === 'contemporary' || st === 'modern' || st === 'futuristic') {
    k.walls(-bw * 0.1, z, bw * 0.8, bd, 0, 1, fh, WIN.Curtain, [120, 140, 150], 2.4);
    k.slab(-bw * 0.1, z, bw * 0.86, bd + 1.2, fh, 0.3, WHITE);
    if (floors > 1) { k.walls(bw * 0.08, z - bd * 0.05, bw * 0.84, bd * 0.86, fh + 0.3, floors - 1, fh, WIN.Ribbon, c1, 3.4); k.flatRoof(bw * 0.08, z - bd * 0.05, bw * 0.84, bd * 0.86, H + 0.3, WHITE, 0.45); }
    k.walls(bw * 0.38, z + bd * 0.1, bw * 0.24, bd * 0.9, 0, 1, H + 1.1, WIN.None, c3, 3);
    k.roof(bw * 0.38, z + bd * 0.1, bw * 0.24, bd * 0.9, H + 1.1);
    if (big) { k.m.color([120, 210, 220]).mat(MAT.Pool).plate(w * 0.18, 0.12, d * 0.3, w * 0.36, d * 0.17); k.paint(WHITE).box(w * 0.18, 0.02, d * 0.3, w * 0.36 + 1, 0.09, d * 0.17 + 1); }
    k.fine(1, () => k.fence(w, d, 1.2, scaleRgb(WHITE, 0.9), 4));
  } else {
    const roof = roofFor(k), rise = Math.min(bd, bw) * (st === 'east_asian' ? 0.26 : 0.36), alongX = bw >= bd;
    k.walls(0, z, bw, bd, 0, floors, fh, win, c1, 2.9);
    if (st === 'east_asian') { k.hip(0, z, bw, bd, H, rise, roof, 1.2, bw * 0.28); if (floors > 1) k.hip(0, z, bw + 0.4, bd + 0.4, fh - 0.1, 0.7, roof, 1.1, bw * 0.46); }
    else if (k.chance(0.3)) k.hip(0, z, bw, bd, H, rise, roof, 0.6);
    else k.gable(0, z, bw, bd, H, rise, alongX, roof, c1, 0.6);
    if (st !== 'east_asian') {
      // projecting gabled wing and porch
      const ww = bw * 0.4, wx = bw * 0.27;
      k.walls(wx, z + bd * 0.55, ww, bd * 0.32, 0, floors, fh, win, c1, 2.6);
      k.gable(wx, z + bd * 0.5, ww, bd * 0.44, H - 0.05, ww * 0.38, false, roof, c1, 0.45);
      k.fine(1, () => {
        k.slab(-bw * 0.2, z + bd / 2 + 1, bw * 0.46, 2, 2.6, 0.16, WHITE);
        for (const x of [-bw * 0.41, -bw * 0.02]) k.paint(WHITE).box(x, 0, z + bd / 2 + 1.8, 0.18, 2.6, 0.18);
        k.paint([140, 78, 58]).box(-bw * 0.3, H, z - bd * 0.12, 0.8, rise + 1, 0.8);
        k.m.color(c3).mat(MAT.Wood).box(-bw * 0.2, 0, z + bd / 2 + 0.06, 1.1, 2.2, 0.1);
      });
    }
    if (w >= 15) { const gx = w * 0.36; k.pathway(gx, d * 0.32, 3, d * 0.36, 0.11, [150, 148, 144]); k.prop('parkedcar', gx, d * 0.3, 1, 0, k.pick<RGB>([[190, 30, 30], [230, 232, 236], [40, 60, 110]]), 0.12, 40); }
    k.fine(1, () => k.fence(w, d, 0.8, st === 'east_asian' ? [120, 96, 74] : WHITE, 3, false));
  }
  k.tree(-w * 0.4, d * 0.4, 0.42);
  if (k.chance(0.7)) k.tree(w * 0.41, -d * 0.4, 0.5);
  for (let i = 0; i < 3; i++) k.prop('bush', k.range(-0.44, 0.44) * w, d * 0.45, 0.55, i);
};

const rowhouse: Gen = (k) => {
  const { w, d, floors, c1, c2, c3 } = k, fh = k.fh * 0.96, n = Math.max(3, Math.round(w / 6.5)), uw = (w * 0.96) / n, bd = d * 0.72, z = -d * 0.08;
  if (k.b.style === 'indian') {
    // chawl: long block with open access galleries
    const H = floors * fh;
    k.walls(0, z - 0.8, w * 0.94, bd - 1.6, 0, floors, fh, WIN.Punched, c1, 2.6);
    for (let f = 0; f < floors; f++) { k.slab(0, z + bd / 2 - 0.7, w * 0.94, 1.9, f * fh + fh - 0.2, 0.2, c2); if (f) k.m.color(c3).mat(MAT.Facade, WIN.Jali, 10, 8).box(0, f * fh, z + bd / 2 + 0.2, w * 0.94, 0.9, 0.08); }
    for (let i = 0; i <= n * 2; i++) k.paint(c2).box(-w * 0.46 + (i * w * 0.92) / (n * 2), 0, z + bd / 2 + 0.1, 0.22, H, 0.22);
    k.gable(0, z, w * 0.94, bd, H, 2.3, true, TILE_RED, c1, 0.8);
  } else {
    const cols: RGB[] = [c1, c2, mixRgb(c1, [170, 96, 74], 0.6), mixRgb(c2, [120, 140, 150], 0.5), mixRgb(c1, [214, 180, 120], 0.6)];
    for (let i = 0; i < n; i++) {
      const x = -w * 0.48 + uw * (i + 0.5), h = fh * (1 + k.range(-0.03, 0.05)), c = cols[(i + Math.floor(k.rng() * 2)) % cols.length], H = floors * h;
      k.walls(x, z, uw - 0.05, bd, 0, floors, h, k.chance(0.4) ? WIN.Brick : WIN.Punched, c, uw / 2);
      k.gable(x, z, uw - 0.05, bd, H, uw * 0.55, false, roofFor(k), c, 0.12);
      k.fine(1, () => { k.cornice(x, z, uw - 0.5, bd - 0.4, H, WHITE); k.m.color(k.pick<RGB>([[40, 80, 60], [120, 32, 32], [30, 50, 90]])).mat(MAT.Wood).box(x - uw * 0.25, 0, z + bd / 2 + 0.05, 1, 2.2, 0.1); });
    }
  }
  for (let i = 0; i < n; i += 2) k.tree(-w * 0.45 + uw * i, d * 0.42, 0.36);
};

const shop: Gen = (k) => {
  const { w, d, floors, c1, c2, c3, b } = k, H = Math.min(k.h, floors * 3.9), gh = floors === 1 ? H : 3.9, bw = w * 0.92, bd = d * 0.76, z = -d * 0.1;
  const upper = Math.max(0, floors - 1), fh = upper ? (H - gh) / upper : 0, front = z + bd / 2;
  const indian = b.style === 'indian' || b.style === 'south_asian', east = b.style === 'east_asian';
  const glassy = b.style === 'modern' || b.style === 'contemporary' || b.style === 'futuristic';
  k.shopfront(0, z, bw, bd, 0, gh, c1);
  if (upper) k.walls(0, z, bw, bd, gh, upper, fh, glassy ? (k.has('office', 'research') ? WIN.Curtain : WIN.Ribbon) : indian ? WIN.Arched : WIN.Punched, glassy ? mixRgb(c1, [90, 120, 140], 0.4) : c1, 3);
  if (east) { k.hip(0, z, bw, bd, H, 2.2, roofFor(k), 1.3, bw * 0.25); k.hip(0, z, bw + 0.4, bd + 0.4, gh - 0.2, 0.8, roofFor(k), 1.1, bw * 0.46); for (let i = 0; i < 4; i++) k.m.color([255, 90, 50]).mat(MAT.Sign).blob(-bw * 0.38 + i * bw * 0.25, gh - 1.1, front + 1, 0.32, 0.4, 0.32, 8, 5, 0, 1, 1); }
  else if (b.style === 'european') k.mansard(0, z, bw, bd, H, 2.4, roofFor(k));
  else { k.flatRoof(0, z, bw, bd, H, c2, indian ? 1.1 : 0.8); k.rooftop(0, z, bw, bd, H, indian); }
  if (indian) { for (const s of [-1, 1]) k.chhatri(s * (bw / 2 - 1), front - 1, H + 0.4, 1.5, c2); if (upper) k.bands(0, z, bw, bd, gh, upper, fh, c3); k.slab(0, front + 0.9, bw, 1.8, gh - 0.3, 0.22, c2); }
  const sc: RGB = k.has('police') ? [30, 74, 170] : k.has('clinic') ? [214, 40, 44] : k.pick<RGB>([[232, 70, 40], [240, 170, 30], [30, 130, 190], [38, 150, 90], [190, 40, 110]]);
  k.sign(0, gh - (indian ? 1.35 : 0.95), front + 0.18, bw * 0.72, 0.85, sc);
  if (!east && !indian) k.fine(1, () => { const n = Math.max(1, Math.round(bw / 6)); for (let i = 0; i < n; i++) k.awning(-bw / 2 + (bw * (i + 0.5)) / n, front, gh - 1.05, (bw / n) * 0.8, 1.6, i % 2 ? sc : c3); });
  if (k.has('clinic')) cross(k, 0, H + 0.2, front - 0.3, 2.2);
  if (k.has('police')) { k.paint([32, 62, 128]).box(0, H * 0.62, z, bw + 0.12, 0.7, bd + 0.12); k.flag(w * 0.42, d * 0.42, 0, 8); }
  if (/dhaba|restaurant|diner|cafe|ramen/.test(`${b.templateId} ${b.zone ?? ''}`)) k.fine(1, () => { for (let i = 0; i < 4; i++) { const x = -bw * 0.36 + i * bw * 0.24, zz = d * 0.4; k.m.color([150, 104, 66]).mat(MAT.Wood).cylinder(x, 0.7, zz, 0.55, 0.55, 0.07, 10); k.m.color(i & 1 ? sc : WHITE).mat(MAT.Paint).cylinder(x, 2.1, zz, 1.4, 0.05, 0.55, 8, false); k.paint(DARK).cylinder(x, 0, zz, 0.05, 0.05, 2.5, 5); } });
  k.glow(0, front + 4, Math.min(16, bw * 0.7), 0.5);
};

/* ================================================================== */
/* Apartments, offices, towers                                         */
/* ================================================================== */

const midrise: Gen = (k) => {
  const { w, d, floors, c1, c2, c3, b, h } = k, st = b.style, fh = h / floors;
  const res = litUse(k.t, b) === 'home', com = /^com_|res_mixed/.test(b.zone ?? '') || (k.t?.jobs ?? 0) > 0;
  const bw = w * 0.86, bd = d * (res ? 0.66 : 0.8), z = -d * 0.06, gh = com ? 4.2 : 0, uf = com ? floors - 1 : floors, ufh = com ? (h - gh) / uf : fh;
  if (com) { k.shopfront(0, z, bw, bd, 0, gh, scaleRgb(c1, 0.9)); k.slab(0, z, bw + 0.8, bd + 0.8, gh - 0.25, 0.3, c2); k.glow(0, z + bd / 2 + 4, 14, 0.4); }
  const office = !res && (st === 'modern' || st === 'futuristic' || st === 'contemporary' || st === 'highrise');
  const win = office ? k.pick([WIN.Curtain, WIN.Ribbon, WIN.Fins]) : st === 'american' ? WIN.Brick : st === 'art_deco' ? WIN.Fins : st === 'indian' && !res ? WIN.Arched : res ? (k.chance(0.5) ? WIN.Balcony : WIN.Punched) : WIN.Punched;
  const wall = office ? mixRgb(c1, [96, 126, 146], 0.35) : c1;
  if (st === 'futuristic') {
    // softly rounded stack with shifting plates
    for (let f = 0; f < uf; f++) { const s = 1 - 0.1 * Math.sin((f / uf) * 3.1 + k.rng() * 0.2); k.drum(0, z, (bw / 2) * s, (bw / 2) * s, gh + f * ufh, 1, ufh, WIN.Curtain, wall, 2.4, 28, (bd / 2) * s, (bd / 2) * s); k.paint(WHITE).cylinder(0, gh + (f + 1) * ufh - 0.35, z, bw / 2 * s + 0.6, bw / 2 * s + 0.6, 0.4, 28, true, bd / 2 * s + 0.6, bd / 2 * s + 0.6); }
    k.paint([92, 132, 84]).disc(0, h + 0.1, z, bw * 0.36, 24, bd * 0.36);
    k.tree(0, z, 0.4); return;
  }
  const lShape = res && w > 19 && k.chance(0.45);
  k.walls(0, z, bw, bd, gh, uf, ufh, win, wall, office ? 2.6 : 3.1);
  if (lShape) { k.walls(-bw * 0.3, z + bd * 0.62, bw * 0.4, bd * 0.4, gh, uf, ufh, win, c2, 3.1); k.flatRoof(-bw * 0.3, z + bd * 0.62, bw * 0.4, bd * 0.4, h, c1, 1); }
  if (st === 'european') { k.cornice(0, z, bw, bd, h, WHITE); k.mansard(0, z, bw, bd, h, 3.2, roofFor(k)); k.fine(1, () => k.bands(0, z, bw, bd, gh, uf, ufh, WHITE, 2)); }
  else { k.flatRoof(0, z, bw, bd, h, c2, 1.05); k.rooftop(0, z, bw, bd, h, st === 'indian' || k.t?.region === 'indian'); }
  if (res) {
    // colour-blocked stair core and balcony stacks
    k.walls(bw * 0.12, z + (bd / 2) * 0.96, 2.6, 1.6, 0, 1, h + 2.6, WIN.None, c3, 3);
    k.roof(bw * 0.12, z + (bd / 2) * 0.96, 2.6, 1.6, h + 2.6);
    k.fine(2, () => k.balconies(0, z, bw, bd, gh, uf, ufh, c2, st === 'indian' ? 'jali' : st === 'contemporary' ? 'glass' : 'solid', Math.max(2, Math.round(bw / 7)), lShape ? [-1] : [-1, 1]));
    k.bands(0, z, bw, bd, gh, uf, ufh, c2, st === 'indian' ? 1 : 2, 0.12, 0.25);
    if (st === 'east_asian') k.sign(-bw * 0.36, h - 4, z + bd / 2 + 0.1, 3, 2.4, [230, 236, 240], 0.1);
  } else if (st === 'art_deco') {
    k.walls(0, z + bd * 0.06, bw * 0.34, bd * 0.96, h, 1, fh * 1.2, WIN.Fins, c2, 2); k.walls(0, z + bd * 0.06, bw * 0.2, bd * 0.7, h + fh * 1.2, 1, fh, WIN.None, c1, 2);
    k.paint(c3).cylinder(0, h + fh * 2.2, z, 0.3, 0.05, 6, 6); for (const s of [-1, 1]) k.drum(s * bw * 0.5, z + bd * 0.5 - 1.6, 1.8, 1.8, gh, uf, ufh, WIN.Ribbon, c2, 2.4, 14); k.bands(0, z, bw, bd, gh, uf, ufh, c2, 1, 0.25, 0.3);
  } else if (office) { k.slab(0, z, bw + 0.5, bd + 0.5, h - 0.2, 0.5, WHITE); k.sign(0, h - 1.9, z + bd / 2 + 0.15, bw * 0.42, 1.3, c3); }
  else if (st === 'indian') { k.bands(0, z, bw, bd, gh, uf, ufh, c3); for (const s of [-1, 1]) k.chhatri(s * (bw / 2 - 1.4), z + bd / 2 - 1.4, h + 0.4, 2, c2); k.sign(0, h - 1.7, z + bd / 2 + 0.15, bw * 0.4, 1, c3); }
  if (res) { k.parkingBays(w * 0.2, d * 0.4, w * 0.5, 5.4, 0.7); for (let i = 0; i < 3; i++) k.tree(-w * 0.44 + i * 4, d * 0.42, 0.42); k.tree(w * 0.45, -d * 0.44, 0.5); }
  else { k.tree(-w * 0.42, d * 0.44, 0.4); k.tree(w * 0.42, d * 0.44, 0.4); }
};

const tower: Gen = (k) => {
  const { w, d, c1, c2, c3, b, h } = k, floors = k.floors, fh = h / floors, st = b.style, res = litUse(k.t, b) === 'home';
  const s = Math.min(w, d), pf = clamp(Math.round(floors * 0.12), 2, 4), ph = pf * fh, glassC = mixRgb(c1, k.pick<RGB>([[84, 124, 150], [70, 108, 128], [104, 128, 140], [66, 92, 122]]), 0.55);
  // podium
  k.shopfront(0, 0, w * 0.92, d * 0.92, 0, fh * 1.15, mixRgb(c2, CONCRETE, 0.3));
  k.walls(0, 0, w * 0.92, d * 0.92, fh * 1.15, pf - 1, fh, WIN.Ribbon, c2, 3); 
  const pt = fh * 1.15 + (pf - 1) * fh;
  k.flatRoof(0, 0, w * 0.92, d * 0.92, pt, c2, 1); k.glow(0, d * 0.5 + 3, w * 0.6, 0.5);
  k.fine(1, () => { for (const q of [-1, 1]) k.tree(q * w * 0.38, d * 0.36, 0.28); });
  const tf = Math.max(4, Math.round((h - pt) / fh)), th = (h - pt) / tf;
  let kind = Math.floor(k.rng() * 5);
  if (st === 'american') kind = 5; else if (st === 'east_asian') kind = 6; else if (st === 'futuristic') kind = 3; else if (res && kind === 3) kind = 0;
  if (kind === 5) {
    // stepped masonry skyscraper with a lit crown
    let y = pt, tw = w * 0.8, td = d * 0.8; const steps = [0.42, 0.28, 0.18, 0.12];
    steps.forEach((q, i) => { const f = Math.max(1, Math.round(tf * q)); k.walls(0, 0, tw, td, y, f, th, i ? WIN.Fins : WIN.Brick, i % 2 ? c2 : c1, 2.6); y += f * th; k.flatRoof(0, 0, tw, td, y, c2, 1.2); k.fine(1, () => { for (const a of [-1, 1]) for (const e of [-1, 1]) k.paint(c2).box(a * tw * 0.47, y, e * td * 0.47, 1.1, 2.6, 1.1); }); tw *= 0.76; td *= 0.76; });
    k.m.color([255, 214, 140]).mat(MAT.Sign).box(0, y, 0, tw * 0.7, 3, td * 0.7); k.m.color(c3).mat(MAT.Metal); k.frustum(0, 0, tw * 0.8, td * 0.8, 0.5, 0.5, y + 3, s * 0.4); mast(k, 0, 0, y + 3 + s * 0.4, 14);
    return;
  }
  if (kind === 6) {
    // slender cruciform residential tower
    const a = s * 0.74, q = s * 0.36; k.walls(0, 0, a, q, pt, tf, th, WIN.Balcony, c1, 2.6); k.walls(0, 0, q, a, pt, tf, th, WIN.Punched, c2, 2.6); k.roof(0, 0, a, q, h); k.roof(0, 0, q, a, h + 0.01);
    k.fine(2, () => { for (let f = 0; f < tf; f++) for (const e of [-1, 1]) k.paint(c2).box(e * a * 0.36, pt + f * th, q / 2 + 0.5, a * 0.2, 1, 1); }); k.paint(c3).box(0, h, 0, q * 0.8, 5, q * 0.8); mast(k, 0, 0, h + 5, 7); return;
  }
  if (kind === 3) {
    // twisting / tapering glass form with ribs
    const n = 10, r = s * 0.4; for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n, R = (t: number): number => r * (1 - 0.34 * t * t + 0.05 * Math.sin(t * 9)); k.drum(0, 0, R(t0), R(t1), pt + (h - pt) * t0, tf / n, th, WIN.Curtain, glassC, 2.6, 28); k.fine(1, () => k.paint(WHITE).cylinder(0, pt + (h - pt) * t1 - 0.5, 0, R(t1) + 0.5, R(t1) + 0.5, 0.5, 28)); }
    k.roof(0, 0, r * 0.7, r * 0.7, h); k.paint(WHITE).lathe(0, h, 0, [[r * 0.66, 0], [r * 0.45, s * 0.18], [r * 0.16, s * 0.34], [0.2, s * 0.6]], 20); k.m.color([255, 60, 40]).mat(MAT.Beacon).box(0, h + s * 0.6, 0, 0.6, 0.8, 0.6); return;
  }
  const tw = w * 0.68, td = d * 0.68, win = res ? WIN.Balcony : k.pick([WIN.Curtain, WIN.Fins, WIN.Curtain]), wall = res ? c1 : glassC;
  if (kind === 1) {
    // chamfered plan with a set-back crown
    const c = s * 0.13, a = tw / 2, e = td / 2, plan = (m: number): [number, number][] => [[-a * m + c, -e * m], [a * m - c, -e * m], [a * m, -e * m + c], [a * m, e * m - c], [a * m - c, e * m], [-a * m + c, e * m], [-a * m, e * m - c], [-a * m, -e * m + c]];
    const f1 = Math.round(tf * 0.82), y1 = pt + f1 * th; k.outline(plan(1), pt, f1, th, win, wall, 2.7); k.m.color([130, 128, 124]).mat(MAT.RoofFlat).fan(plan(1), y1); k.outline(plan(0.82), y1, tf - f1, th, win, wall, 2.7); k.m.color([130, 128, 124]).mat(MAT.RoofFlat).fan(plan(0.82), h); k.paint(c2).box(0, h, 0, tw * 0.4, 4, td * 0.4);
  } else if (kind === 2) {
    // twin slabs around a glazed core
    for (const q of [-1, 1]) { const hh = q > 0 ? tf : Math.round(tf * 0.88); k.walls(q * tw * 0.29, 0, tw * 0.38, td, pt, hh, th, win, q > 0 ? wall : mixRgb(wall, c2, 0.35), 2.7); k.flatRoof(q * tw * 0.29, 0, tw * 0.38, td, pt + hh * th, WHITE, 1.6); }
    k.walls(0, 0, tw * 0.24, td * 0.8, pt, tf, th, WIN.Curtain, c3, 2.4); k.roof(0, 0, tw * 0.24, td * 0.8, h);
  } else if (kind === 4) {
    // sheared top
    k.walls(0, 0, tw, td, pt, tf, th, win, wall, 2.7); const m = k.m.color(glassC).mat(MAT.Glass), r = Math.min(16, h * 0.12);
    m.quad(-tw / 2, h, td / 2, tw / 2, h, td / 2, tw / 2, h + r, -td / 2, -tw / 2, h + r, -td / 2, 0, td / Math.hypot(td, r), r / Math.hypot(td, r), tw / 2, td / 2); m.quad(-tw / 2, h, -td / 2, tw / 2, h, -td / 2, tw / 2, h + r, -td / 2, -tw / 2, h + r, -td / 2, 0, 0, -1, tw / 2, r / 2);
    for (const q of [-1, 1]) m.face((q * tw) / 2, h, td / 2, (q * tw) / 2, h, -td / 2, (q * tw) / 2, h + r, -td / 2, q, 0, 0);
  } else {
    k.walls(0, 0, tw, td, pt, tf, th, win, wall, 2.7); k.flatRoof(0, 0, tw, td, h, c2, 2.2); k.paint(c2).box(0, h, 0, tw * 0.45, 4.5, td * 0.45); if (!res && h > 70) k.helipad(tw * 0.02, 0, h + 4.5, Math.min(7, tw * 0.3));
  }
  k.fine(1, () => { // vertical corner fins and mechanical floors
    if (kind !== 1) for (const a of [-1, 1]) for (const e of [-1, 1]) k.paint(res ? c2 : WHITE).box((a * tw) / 2, pt, (e * td) / 2, 0.7, h - pt + 1.5, 0.7);
    for (const q of [0.33, 0.66]) k.slab(0, 0, tw * (kind === 1 ? 0.86 : 1) + 0.3, td + 0.3, pt + Math.round(tf * q) * th - 0.9, 1.1, scaleRgb(c2, 0.85));
  });
  if (res) k.fine(2, () => { for (let f = 1; f < tf; f++) for (const e of [-1, 1]) k.paint(c2).box(0, pt + f * th - 0.1, e * (td / 2 + 0.6), tw * 0.5, 0.95, 1.2, true, true); });
  if (h > 60) mast(k, tw * 0.1, 0, h + 4, 9 + h * 0.05);
};
function mast(k: Kit, x: number, z: number, y: number, h: number): void { k.paint([206, 208, 212]).cylinder(x, y, z, 0.35, 0.08, h, 6); k.m.color([255, 40, 30]).mat(MAT.Beacon).box(x, y + h, z, 0.5, 0.7, 0.5); }

const township: Gen = (k) => {
  const { w, d, c1, c2, c3, h, floors } = k, fh = h / floors;
  for (const [i, [x, z]] of ([[-0.3, -0.26], [0.3, -0.26], [-0.3, 0.2], [0.3, 0.2]] as const).entries()) {
    const f = floors - (i % 3), bw = w * 0.27, bd = d * 0.3, hh = f * fh; k.walls(x * w, z * d, bw, bd, 0, f, fh, WIN.Balcony, i % 2 ? c1 : c2, 2.8); k.flatRoof(x * w, z * d, bw, bd, hh, c2, 1.2); k.rooftop(x * w, z * d, bw, bd, hh, true); k.walls(x * w, z * d + bd / 2, 2.4, 1.4, 0, 1, hh + 3, WIN.None, c3); k.roof(x * w, z * d + bd / 2, 2.4, 1.4, hh + 3); k.fine(2, () => k.balconies(x * w, z * d, bw, bd, 0, f, fh, WHITE, 'glass', 2));
  }
  k.m.color([90, 140, 60]).mat(MAT.Lawn).plate(0, 0.11, 0, w * 0.22, d * 0.8); k.m.color([110, 200, 215]).mat(MAT.Pool).plate(0, 0.16, -d * 0.12, w * 0.12, d * 0.2);
  for (let i = 0; i < 5; i++) k.tree((i % 2 ? 1 : -1) * w * 0.08, d * (0.05 + i * 0.08), 0.4); k.fine(1, () => k.fence(w, d, 1.8, c2, 7)); k.slab(0, d / 2 - 0.4, 9, 1.4, 5, 0.6, c3); for (const s of [-1, 1]) k.paint(c2).box(s * 4, 0, d / 2 - 0.4, 0.9, 5, 0.9);
};

const arcology: Gen = (k) => {
  const { w, d, h, c1, c2, c3 } = k, n = 9, u = Math.min(w, d) * 0.36, fh = h / n; k.walls(0, 0, u * 0.62, u * 0.62, 0, k.floors, h / k.floors, WIN.Fins, c2, 2.4); k.roof(0, 0, u * 0.62, u * 0.62, h);
  for (let i = 0; i < n; i++) for (let q = 0; q < 2; q++) { const a = ((i + q * 2) % 4) * (Math.PI / 2), x = Math.cos(a) * u * 0.62, z = Math.sin(a) * u * 0.62, y = i * fh + 1.5; k.walls(x, z, u, u, y, 2, (fh * 0.86) / 2, WIN.Ribbon, i % 3 ? c1 : c2, 2.6); k.slab(x, z, u + 0.6, u + 0.6, y - 0.4, 0.4, WHITE); k.slab(x, z, u + 0.6, u + 0.6, y + fh * 0.86, 0.35, WHITE); k.m.color([86, 140, 62]).mat(MAT.Lawn).plate(x, y + fh * 0.86 + 0.4, z, u * 0.86, u * 0.86); k.fine(1, () => k.m.color([74, 124, 52]).mat(MAT.Foliage).blob(x * 1.2, y + fh * 0.86 + 1.4, z * 1.2, 1.7, 1.4, 1.7, 8, 5, 0.3, i)); }
  k.paint(c3).cylinder(0, h, 0, 1, 0.2, 12, 8);
};

const spire: Gen = (k) => {
  const { w, h, c1, c2, c3 } = k, r = w * 0.44, n = 14, g = mixRgb(c1, [86, 128, 156], 0.5); const R = (t: number): number => r * (0.16 + 0.84 * Math.pow(1 - t, 1.55)) * (1 + 0.05 * Math.sin(t * 22)); const H = h * 0.86;
  for (let i = 0; i < n; i++) { k.drum(0, 0, R(i / n), R((i + 1) / n), (H * i) / n, k.floors / n, H / k.floors, WIN.Curtain, g, 2.8, 26); k.m.color(i % 2 ? c3 : [240, 226, 190]).mat(MAT.Sign).cylinder(0, (H * (i + 1)) / n - 0.7, 0, R((i + 1) / n) + 0.35, R((i + 1) / n) + 0.35, 0.5, 26); }
  for (let i = 0; i < 5; i++) { const a = (i / 5) * 6.283; let px = Math.cos(a) * r * 1.12, pz = Math.sin(a) * r * 1.12, py = 0; for (let q = 1; q <= 12; q++) { const t = q / 12, aa = a + t * 2.2, x = Math.cos(aa) * (R(t) + 0.9), z = Math.sin(aa) * (R(t) + 0.9); k.paint(c2).beam(px, py, pz, x, H * t, z, 1.5); px = x; py = H * t; pz = z; } }
  k.paint([222, 186, 90]).lathe(0, H, 0, [[r * 0.18, 0], [r * 0.3, 3], [r * 0.24, 7], [0.8, 12], [0.4, h - H]], 16); k.m.color([255, 40, 30]).mat(MAT.Beacon).box(0, h, 0, 0.8, 1.2, 0.8); k.glow(0, 0, 40, 0.7);
};

/* ================================================================== */
/* Retail, culture, civic                                              */
/* ================================================================== */

const bigBox: Gen = (k) => {
  const { w, d, floors, c1, c2, c3 } = k, H = Math.max(7, k.h), bd = d * 0.68, z = -d * 0.14, bw = w * 0.95, mall = floors >= 3, f = z + bd / 2;
  k.walls(0, z, bw, bd, 0, mall ? floors : 1, H / (mall ? floors : 1), mall ? WIN.Ribbon : WIN.Corrugated, c1, 4); k.flatRoof(0, z, bw, bd, H, c2, 1.3);
  k.shopfront(0, f, bw * 0.56, 3, 0, Math.min(5.5, H * 0.6), c2); k.slab(0, f + 1, bw * 0.62, 6, Math.min(5.5, H * 0.6), 0.6, c3);
  if (mall) { k.drum(0, f - 1, w * 0.13, w * 0.13, 0, floors + 1, H / floors, WIN.Curtain, [120, 160, 180], 2.6, 26); k.m.color([150, 190, 205]).mat(MAT.Glass).dome(0, H * (1 + 1 / floors), f - 1, w * 0.13, w * 0.06, 24, 4); k.vault(0, z - bd * 0.1, bw * 0.6, bd * 0.16, H + 0.2, bd * 0.06, true, [150, 190, 205], MAT.Glass); k.sign(-bw * 0.3, H - 3.4, f + 0.2, bw * 0.24, 2, c3); k.sign(bw * 0.32, H - 3.4, f + 0.2, bw * 0.16, 2, [232, 70, 90]); }
  else k.sign(0, H - 2.3, f + 0.2, bw * 0.42, 1.7, c3);
  k.fine(1, () => { for (let i = 0; i < 8; i++) k.paint([198, 200, 200]).box(k.range(-0.42, 0.42) * bw, H, z + k.range(-0.4, 0.15) * bd, 3.4, 1.7, 2.2); }); k.parkingBays(0, d * 0.35, w * 0.92, d * 0.25, 0.7); for (let i = 0; i < 6; i++) k.tree(-w * 0.46 + (i * w * 0.92) / 5, d * 0.48, 0.38); k.glow(0, f + 6, w * 0.4, 0.6);
};

const palace: Gen = (k) => {
  const { w, d, floors, c1, c2, c3 } = k, fh = Math.min(5, k.h / floors), H = floors * fh, bw = w * 0.88, z = -d * 0.12, bd = d * 0.4, beach = k.b.style === 'contemporary';
  if (beach) { // terraced lagoon resort
    for (let i = 0; i < floors; i++) { const q = 1 - i * 0.16; k.walls(0, z - i * 1.6, bw * q, bd, i * fh, 1, fh, WIN.Balcony, i % 2 ? c2 : c1, 3); k.slab(0, z - i * 1.6, bw * q + 1.4, bd + 1.8, (i + 1) * fh - 0.2, 0.3, WHITE); } k.hip(0, z - floors * 1.6, bw * 0.4, bd * 0.8, H, 4, [150, 118, 78], 1.2);
  } else {
    k.walls(0, z, bw, bd, 0, floors, fh, WIN.Arched, c1, 3.6); k.flatRoof(0, z, bw, bd, H, c2, 1.2); k.bands(0, z, bw, bd, 0, floors, fh, c2, 1, 0.4, 0.35);
    for (const s of [-1, 1]) { k.walls(s * (bw / 2 - w * 0.09), z + bd * 0.62, w * 0.18, bd * 0.6, 0, floors, fh, WIN.Arched, c1, 3.2); k.flatRoof(s * (bw / 2 - w * 0.09), z + bd * 0.62, w * 0.18, bd * 0.6, H, c2, 1.2); for (const e of [0.36, 0.88]) k.chhatri(s * (bw / 2 - 1.6), z + bd * e, H + 0.5, Math.max(2, w * 0.05), c2); k.drum(s * bw * 0.5, z - bd * 0.4, w * 0.05, w * 0.05, 0, floors + 1, fh, WIN.Arched, c2, 2.6, 16); k.paint(c3).onion(s * bw * 0.5, (floors + 1) * fh, z - bd * 0.4, w * 0.05); }
    k.walls(0, z + bd * 0.5, w * 0.2, 5, 0, 1, H + 2, WIN.None, c2); k.slab(0, z + bd * 0.5, w * 0.22, 6, H + 2, 0.6, c1); k.m.color([70, 52, 40]).mat(MAT.Wood).box(0, 0, z + bd * 0.5 + 2.56, w * 0.09, H * 0.7, 0.1); k.paint(mixRgb(c2, WHITE, 0.4)).onion(0, H + 2.6, z + bd * 0.4, w * 0.075); for (const s of [-1, 1]) k.chhatri(s * w * 0.085, z + bd * 0.5, H + 2.6, 2, c2);
  }
  if (w > 30) { k.m.color([110, 200, 215]).mat(MAT.Pool).plate(0, 0.14, d * 0.32, w * 0.36, d * 0.12); k.paint(WHITE).box(0, 0.02, d * 0.32, w * 0.36 + 1.4, 0.1, d * 0.12 + 1.4); for (const s of [-1, 1]) for (let i = 0; i < 4; i++) k.prop('palm', s * w * (0.24 + i * 0.06), d * 0.4, 0.75, i); k.fine(1, () => { for (let i = 0; i < 8; i++) k.paint(i % 2 ? WHITE : [240, 180, 80]).box(-w * 0.16 + i * w * 0.045, 0.1, d * 0.41, 0.7, 0.35, 1.8); }); } else { k.tree(-w * 0.4, d * 0.4, 0.5); k.tree(w * 0.4, d * 0.4, 0.5); }
  k.glow(0, d * 0.25, w * 0.4, 0.5);
};

const civic: Gen = (k) => {
  const { w, d, floors, c1, c2, c3, h } = k, fh = h / floors, bw = w * 0.86, bd = d * 0.58, z = -d * 0.1, f = z + bd / 2, indian = k.b.style === 'indian';
  const pl = 1.2; k.slab(0, z, bw + 4, bd + 4, 0, pl, scaleRgb(c2, 0.92)); k.m.origin(k.b.x, k.baseY + pl, k.b.z, k.b.rotation);
  k.walls(0, z, bw, bd, 0, floors, fh, indian ? WIN.Arched : WIN.Punched, c1, 3.6); k.flatRoof(0, z, bw, bd, h, c2, 1.3); k.cornice(0, z, bw, bd, h, c2);
  if (!indian) k.fine(1, () => { for (let x = -bw / 2 + 1.8; x < bw / 2; x += 3.6) if (Math.abs(x) > w * 0.2) k.paint(c2).box(x, 0, f + 0.12, 0.55, h - 0.5, 0.3); });
  for (const s of [-1, 1]) { k.walls(s * (bw / 2 - w * 0.08), z, w * 0.18, bd + 3, 0, floors, fh, indian ? WIN.Arched : WIN.Punched, c1, 3.2); k.flatRoof(s * (bw / 2 - w * 0.08), z, w * 0.18, bd + 3, h, c2, 1.5); if (indian) k.chhatri(s * (bw / 2 - w * 0.08), z + bd / 2, h + 1, w * 0.06, c2); }
  k.portico(0, f, w * 0.34, 0, h * 0.78, 5, 6, c2, !indian);
  const dr = Math.min(w * 0.13, bd * 0.32);
  if (k.has('city_hall', 'council', 'secretariat', 'court', 'museum')) { k.drum(0, z, dr, dr, h, 1, dr * 0.75, WIN.Arched, c2, 2.4, 22); if (indian) { k.paint(mixRgb(c3, c2, 0.5)).onion(0, h + dr * 0.75, z, dr * 0.95, 20); for (const s of [-1, 1]) for (const e of [-1, 1]) k.chhatri(s * dr * 1.7, z + e * dr * 0.9, h + 0.6, dr * 0.42, c2); } else { k.paint([96, 142, 128]).dome(0, h + dr * 0.75, z, dr, dr * 1.05, 22, 6); k.paint([222, 190, 104]).cylinder(0, h + dr * 1.78, z, dr * 0.14, 0.1, dr * 0.6, 8); } }
  else k.hip(0, z, bw * 0.96, bd * 0.96, h + 0.4, 3, [104, 98, 96], 0.2);
  k.m.origin(k.b.x, k.baseY, k.b.z, k.b.rotation);
  k.pathway(0, d * 0.36, w * 0.14, d * 0.26); for (const s of [-1, 1]) { k.m.color([90, 140, 60]).mat(MAT.Lawn).plate(s * w * 0.28, 0.1, d * 0.38, w * 0.36, d * 0.18); k.tree(s * w * 0.42, d * 0.4, 0.55); k.tree(s * w * 0.2, d * 0.42, 0.4, 'palm'); } k.flag(w * 0.1, d * 0.44, 0, 12); k.glow(0, f + 6, w * 0.35, 0.4);
};

const cinema: Gen = (k) => {
  const { w, d, c1, c2, c3 } = k, H = k.h * 1.05, bw = w * 0.92, bd = d * 0.82, z = -d * 0.06, f = z + bd / 2; k.shopfront(0, z, bw, bd, 0, 4.4, c1); k.walls(0, z, bw, bd, 4.4, 1, H - 4.4, WIN.None, c1); k.flatRoof(0, z, bw, bd, H, c2, 1.1); k.vault(0, z - bd * 0.12, bw * 0.8, bd * 0.6, H, 3.4, false, scaleRgb(c3, 0.8));
  for (let i = -2; i <= 2; i++) k.paint(i % 2 ? c2 : c3).box(i * bw * 0.1, 4.4, f + 0.4, bw * 0.05, H - 2.4 - Math.abs(i) * 1.4, 0.9); k.slab(0, f + 1.8, bw * 0.8, 3.6, 4.1, 0.9, WHITE); k.m.color([255, 206, 110]).mat(MAT.Sign).box(0, 4.3, f + 3.65, bw * 0.78, 0.5, 0.12); k.sign(0, H - 1.6, f + 1, bw * 0.4, 1.9, [230, 40, 90]); for (const s of [-1, 1]) k.m.color(s > 0 ? [60, 110, 200] : [220, 130, 40]).mat(MAT.Sign).box(s * bw * 0.36, 5.4, f + 0.12, bw * 0.17, Math.min(5, H * 0.4), 0.14); k.glow(0, f + 5, w * 0.5, 0.9); k.tree(-w * 0.44, d * 0.46, 0.35); k.tree(w * 0.44, d * 0.46, 0.35);
};

const convention: Gen = (k) => {
  const { w, d, c1, c2, c3, h } = k, bw = w * 0.84, bd = d * 0.66, z = -d * 0.08; k.walls(0, z, bw, bd, 0, 2, h * 0.3, WIN.Curtain, mixRgb(c1, [90, 130, 150], 0.5), 3);
  // sweeping shell roof
  const n = 5; for (let i = 0; i < n; i++) { const x = -bw / 2 + (bw * (i + 0.5)) / n; k.vault(x, z, (bw / n) * 1.02, bd * 1.14, h * 0.6, h * (0.18 + 0.2 * Math.sin((Math.PI * (i + 0.5)) / n)), false, i % 2 ? WHITE : c1, MAT.Paint, 10); } k.slab(0, z, bw + 2, bd + 5, h * 0.58, 0.6, WHITE);
  if (k.has('aquarium')) { k.m.color([90, 190, 220]).mat(MAT.Glass).dome(bw * 0.28, 0, d * 0.28, d * 0.15, d * 0.15, 22, 6); k.m.color([80, 180, 210]).mat(MAT.Pool).plate(-w * 0.22, 0.14, d * 0.36, w * 0.36, d * 0.16); } else for (let i = -3; i <= 3; i++) k.flag(i * w * 0.08, d * 0.42, 0, 11); k.sign(0, h * 0.44, z + bd / 2 + 2.7, bw * 0.3, 2, c3); for (let i = 0; i < 6; i++) k.tree(-w * 0.44 + (i * w * 0.88) / 5, d * 0.47, 0.45); k.parkingBays(-w * 0.2, d * 0.4 - 4, w * 0.3, 16, 0.6); k.glow(0, d * 0.3, w * 0.4, 0.5); void c2;
};

function cross(k: Kit, x: number, y: number, z: number, s: number): void { k.m.color([226, 34, 40]).mat(MAT.Sign).box(x, y, z, s * 0.32, s, 0.3).box(x, y + s * 0.34, z, s, s * 0.32, 0.3); }

const hospital: Gen = (k) => {
  const { w, d, floors, c1, c3, h } = k, fh = h / floors, wall = mixRgb(c1, WHITE, 0.5), mw = w * 0.86, md = d * 0.34, z = -d * 0.22;
  k.walls(0, z, mw, md, 0, floors, fh, WIN.Ribbon, wall, 3); k.flatRoof(0, z, mw, md, h, WHITE, 1.2); const lf = Math.max(2, Math.ceil(floors * 0.55)), wd = d * 0.42;
  for (const s of [-1, 1]) { k.walls(s * mw * 0.36, z + md / 2 + wd / 2, w * 0.22, wd, 0, lf, fh, WIN.Punched, wall, 3); k.flatRoof(s * mw * 0.36, z + md / 2 + wd / 2, w * 0.22, wd, lf * fh, WHITE, 1); k.paint(c3).box(s * mw * 0.36, lf * fh - 0.9, z + md / 2 + wd / 2, w * 0.22 + 0.2, 0.5, wd + 0.2); }
  k.walls(0, z + md * 0.52, w * 0.13, 4, 0, 1, h + 5, WIN.None, c3); k.roof(0, z + md * 0.52, w * 0.13, 4, h + 5); cross(k, 0, h + 0.6, z + md * 0.52 + 2.15, Math.min(4, w * 0.09)); k.bands(0, z, mw, md, 0, floors, fh, WHITE, 1, 0.25, 0.25);
  k.shopfront(0, z + md / 2 + 3, w * 0.36, 6, 0, 4.2, WHITE); k.slab(0, z + md / 2 + 8, w * 0.3, 9, 4.2, 0.5, WHITE); for (const s of [-1, 1]) k.paint(CONCRETE).box(s * w * 0.13, 0, z + md / 2 + 11.5, 0.5, 4.2, 0.5); k.sign(0, 4.7, z + md / 2 + 12.4, w * 0.2, 0.9, [214, 40, 44]);
  if (w > 36) k.helipad(-mw * 0.32, z, h + 1.4, Math.min(8, md * 0.42)); k.rooftop(mw * 0.26, z, mw * 0.3, md * 0.8, h, false); k.pathway(0, d * 0.32, w * 0.3, d * 0.34, 0.1, [120, 120, 122]);
  for (let i = 0; i < 3; i++) k.prop('parkedcar', -w * 0.08 + i * 3.4, d * 0.3, 1.18, 0, [250, 250, 250], 0.12, 40); for (const s of [-1, 1]) for (let i = 0; i < 3; i++) k.tree(s * w * 0.45, d * (0.44 - i * 0.12), 0.45); k.glow(0, z + md / 2 + 12, 18, 0.8);
};

const school: Gen = (k) => {
  const { w, d, floors, c1, c2, c3, h } = k, fh = Math.min(3.9, h / floors), H = floors * fh, indian = k.b.style === 'indian', small = w < 24, bd = small ? d * 0.6 : d * 0.3, z = -d / 2 + bd / 2 + d * 0.05, bw = w * 0.9;
  k.walls(0, z, bw, bd, 0, floors, fh, indian ? WIN.Arched : WIN.Ribbon, c1, 3.2); 
  if (small) { k.hip(0, z, bw, bd, H, 2.4, k.pick<RGB>([TILE_RED, [60, 110, 160]]), 0.8); } else {
    k.flatRoof(0, z, bw, bd, H, c2, 1); const wd = d * 0.38; for (const s of [-1, 1]) { k.walls(s * (bw / 2 - w * 0.08), z + bd / 2 + wd / 2, w * 0.16, wd, 0, floors, fh, WIN.Punched, c2, 3.2); k.flatRoof(s * (bw / 2 - w * 0.08), z + bd / 2 + wd / 2, w * 0.16, wd, H, c1, 1); }
    // veranda galleries
    for (let f = 1; f <= floors; f++) k.slab(0, z + bd / 2 + 1.1, bw * 0.66, 2.2, f * fh - 0.2, 0.22, c2); k.fine(1, () => { for (let i = 0; i <= 8; i++) k.paint(c2).box(-bw * 0.33 + (i * bw * 0.66) / 8, 0, z + bd / 2 + 2, 0.28, H, 0.28); });
    k.walls(0, z + bd / 2, w * 0.11, 3.6, 0, 1, H + 6, WIN.None, c3); k.paint(WHITE).cylinder(0, H + 3.4, z + bd / 2 + 1.75, 1.3, 1.3, 0.1, 4, false); k.m.color([250, 246, 226]).mat(MAT.Sign).box(0, H + 2.4, z + bd / 2 + 1.85, 2.2, 2.2, 0.1); if (indian) k.paint(c2).onion(0, H + 6, z + bd / 2, w * 0.05, 12); else k.hip(0, z + bd / 2, w * 0.11, 3.6, H + 6, 2.4, TILE_RED, 0.3);
  }
  // playground
  const py = d * 0.27, pw = small ? w * 0.8 : w * 0.5, pd = d * (small ? 0.24 : 0.3); k.m.color([176, 98, 62]).mat(MAT.Turf).plate(0, 0.1, py, pw, pd); k.paint(WHITE); const y = 0.13; k.m.plate(0, y, py - pd * 0.46, pw * 0.94, 0.14).plate(0, y, py + pd * 0.46, pw * 0.94, 0.14).plate(-pw * 0.47, y, py, 0.14, pd * 0.92).plate(pw * 0.47, y, py, 0.14, pd * 0.92).plate(0, y, py, 0.14, pd * 0.92);
  if (!small) for (const s of [-1, 1]) { k.paint(DARK).box(s * pw * 0.48, 0, py, 0.15, 3.4, 0.15); k.paint(WHITE).box(s * pw * 0.46, 2.8, py, 0.08, 1.1, 1.8); } else k.prop('playground', w * 0.2, py, 0.55); k.flag(-w * 0.4, d * 0.42, 0, 8); for (const s of [-1, 1]) { k.tree(s * w * 0.44, d * 0.43, 0.5); k.tree(s * w * 0.36, d * 0.46, 0.4); } k.fine(1, () => k.fence(w, d, 1.5, c2, 5));
};

const university: Gen = (k) => {
  const { w, d, floors, c1, c2, c3, h } = k, fh = h / floors, fut = k.b.style === 'futuristic', win = fut ? WIN.Curtain : WIN.Arched, wall = fut ? mixRgb(c1, [100, 130, 150], 0.4) : c1;
  const wing = (x: number, z: number, a: number, b: number, f: number): void => { k.walls(x, z, a, b, 0, f, fh, win, wall, 3.4); if (fut) k.flatRoof(x, z, a, b, f * fh, WHITE, 0.8); else { k.cornice(x, z, a, b, f * fh, c2); k.hip(x, z, a, b, f * fh, Math.min(a, b) * 0.24, [104, 82, 74], 0.5); } };
  wing(0, -d * 0.34, w * 0.84, d * 0.17, floors); for (const s of [-1, 1]) { wing(s * w * 0.35, -d * 0.06, w * 0.14, d * 0.4, floors - 1); wing(s * w * 0.3, d * 0.3, w * 0.24, d * 0.15, Math.max(2, floors - 2)); }
  k.m.color([92, 146, 62]).mat(MAT.Lawn).plate(0, 0.12, 0, w * 0.5, d * 0.42); k.pathway(0, 0, 4, d * 0.9, 0.16); k.pathway(0, 0, w * 0.5, 3.4, 0.17); k.prop('fountain', 0, 0, 1.3);
  if (fut) { k.m.color([140, 190, 210]).mat(MAT.Glass).dome(0, 0, -d * 0.2, w * 0.1, w * 0.09, 22, 6); k.dish(w * 0.3, -d * 0.34, floors * fh, 5); } else { k.portico(0, -d * 0.255, w * 0.24, 0, h * 0.72, 5, 8, c2); k.drum(0, -d * 0.34, w * 0.06, w * 0.06, h, 1, 7, WIN.Arched, c2, 2.2, 20); k.paint([92, 138, 126]).dome(0, h + 7, -d * 0.34, w * 0.063, w * 0.07, 20, 6); k.paint([220, 190, 110]).cylinder(0, h + 7 + w * 0.068, -d * 0.34, 0.4, 0.05, 4, 6); }
  for (let i = 0; i < 14; i++) { const s = i % 2 ? 1 : -1; k.tree(s * w * (0.12 + 0.1 * k.rng()), d * (-0.17 + 0.36 * k.rng()), 0.55); } k.parkingBays(0, d * 0.43, w * 0.3, 6, 0.6); k.flag(6, d * 0.4, 0, 12); void c3;
};

const fireStation: Gen = (k) => {
  const { w, d, c1, c2, c3 } = k, H = Math.max(6, k.h), bw = w * 0.92, bd = d * 0.6, z = -d * 0.16, f = z + bd / 2, bays = clamp(Math.floor((bw * 0.62) / 5), 2, 7), gw = bw * 0.62, gx = bw * 0.19;
  k.walls(gx, z, gw, bd, 0, 1, 5.6, WIN.None, c1); if (H > 6.2) k.walls(gx, z, gw, bd, 5.6, Math.max(1, k.floors - 1), (H - 5.6) / Math.max(1, k.floors - 1), WIN.Ribbon, c2, 3); k.flatRoof(gx, z, gw, bd, H, c2, 1);
  k.walls(-gw / 2, z, bw - gw, bd, 0, k.floors, H / k.floors, WIN.Punched, c2, 3); k.flatRoof(-gw / 2, z, bw - gw, bd, H, c1, 1);
  for (let i = 0; i < bays; i++) { const x = gx - gw / 2 + (gw * (i + 0.5)) / bays; k.m.color(k.has('disaster') ? [70, 90, 130] : [206, 52, 40]).mat(MAT.Facade, WIN.Garage, 40, 40).box(x, 0, f + 0.05, (gw / bays) * 0.8, 4.4, 0.14); k.paint(WHITE).box(x, 4.4, f + 0.08, (gw / bays) * 0.86, 0.25, 0.2); }
  k.sign(gx, 4.75, f + 0.15, gw * 0.5, 0.75, [255, 214, 60]); const tx = -bw / 2 + 2.6; k.walls(tx, z - bd * 0.3, 4.2, 4.2, H, 3, 3.4, WIN.Punched, c1, 2); k.hip(tx, z - bd * 0.3, 4.2, 4.2, H + 10.2, 1.8, c3, 0.5); k.pathway(gx, d * 0.32, gw, d * 0.32, 0.11, [134, 134, 132]);
  for (let i = 0; i < Math.min(3, bays); i++) { const x = gx - gw * 0.3 + i * 6, zz = d * 0.3; fireTruck(k, x, zz); } if (w > 40) k.helipad(-w * 0.3, d * 0.3, 0.05, Math.min(8, d * 0.18)); k.flag(-w * 0.44, d * 0.42, 0, 9); k.glow(gx, f + 5, 14, 0.7);
};
function fireTruck(k: Kit, x: number, z: number): void { k.paint([200, 30, 26]).box(x, 0.7, z - 0.6, 2.5, 2.3, 6).box(x, 0.7, z + 3.3, 2.5, 2.4, 1.8); k.m.color([110, 140, 160]).mat(MAT.Glass).box(x, 1.9, z + 4.1, 2.3, 0.9, 0.35); k.paint([214, 216, 218]).box(x, 3, z - 0.6, 0.8, 0.3, 6.6).box(x, 1.4, z - 0.6, 2.56, 0.25, 5.9); k.fine(1, () => { for (const s of [-1, 1]) for (const q of [-2.4, 2.8]) k.paint([26, 26, 28]).box(x + s * 1.1, 0, z + q, 0.4, 1.05, 1.05); }); }

const prison: Gen = (k) => {
  const { w, d, c1, c2, h } = k, fh = h / k.floors; k.paint(scaleRgb(c1, 0.92)); for (const s of [-1, 1]) k.m.box(0, 0, s * d * 0.48, w * 0.96, 6.5, 0.8).box(s * w * 0.48, 0, 0, 0.8, 6.5, d * 0.96);
  for (const a of [-1, 1]) for (const b of [-1, 1]) { k.paint(c1).cylinder(a * w * 0.48, 0, b * d * 0.48, 2, 1.7, 10, 10); k.m.color([120, 150, 160]).mat(MAT.Glass).cylinder(a * w * 0.48, 10, b * d * 0.48, 2.4, 2.4, 2.2, 10); k.paint(c2).cylinder(a * w * 0.48, 12.2, b * d * 0.48, 3, 0.2, 1.6, 10); k.light(a * w * 0.48, 11, b * d * 0.48, 2, [255, 240, 200], 1); k.glow(a * w * 0.4, b * d * 0.4, 22, 0.6); }
  for (let i = 0; i < 4; i++) { const a = (i / 4) * 6.283 + 0.785, x = Math.cos(a) * w * 0.2, z = Math.sin(a) * d * 0.2, along = i % 2; void along; k.walls(x, z, w * 0.2, d * 0.2, 0, k.floors, fh, WIN.Punched, c1, 2.2); k.flatRoof(x, z, w * 0.2, d * 0.2, h, c2, 0.8); } k.drum(0, 0, w * 0.09, w * 0.09, 0, k.floors + 1, fh, WIN.Ribbon, c2, 2.6, 16); k.paint(DARK).cylinder(0, h + fh, 0, w * 0.1, 0.3, 3, 16); k.walls(0, d * 0.44, w * 0.2, d * 0.09, 0, 2, 4, WIN.Punched, c2, 3); k.flatRoof(0, d * 0.44, w * 0.2, d * 0.09, 8, c1, 0.8);
};

/* ================================================================== */
/* Heritage and landmarks                                              */
/* ================================================================== */

const temple: Gen = (k) => {
  const { w, d, c1, c2, c3, h } = k, stone = mixRgb(c2, [214, 178, 132], 0.6); k.slab(0, 0, w * 0.92, d * 0.92, 0, 0.9, scaleRgb(stone, 0.9)); k.slab(0, -d * 0.06, w * 0.62, d * 0.72, 0.9, 1, stone);
  const sh = (x: number, z: number, r: number, H: number, y: number): void => { // curvilinear shikhara
    const n = 9; k.paint(stone).box(x, y, z, r * 2, H * 0.22, r * 2); const R = (t: number): number => r * (1 - 0.78 * Math.pow(t, 1.7)); for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n; k.paint(i % 2 ? scaleRgb(stone, 0.93) : stone); k.frustum(x, z, R(t0) * 2, R(t0) * 2, R(t1) * 1.96, R(t1) * 1.96, y + H * (0.22 + 0.66 * t0), H * 0.66 / n); k.fine(1, () => k.frustum(x, z, R(t0) * 2.25, R(t0) * 0.9, R(t1) * 2.2, R(t1) * 0.86, y + H * (0.22 + 0.66 * t0), H * 0.62 / n)); }
    k.paint(c1).cylinder(x, y + H * 0.88, z, r * 0.42, r * 0.42, H * 0.045, 14); k.paint([226, 178, 62]).onion(x, y + H * 0.92, z, r * 0.2, 10); };
  sh(0, -d * 0.24, w * 0.15, h * 0.95, 1.9); for (const s of [-1, 1]) { sh(s * w * 0.24, -d * 0.24, w * 0.07, h * 0.5, 1.9); sh(s * w * 0.36, d * 0.3, w * 0.05, h * 0.34, 0.9); }
  k.slab(0, d * 0.05, w * 0.4, d * 0.3, 6.4, 0.7, stone); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (i === 0 || i === 3 || j === 0 || j === 3) k.column(-w * 0.17 + (i * w * 0.34) / 3, d * (-0.08 + j * 0.085), 1.9, 4.5, 0.42, stone); for (let i = 0; i < 4; i++) { const q = 1 - i * 0.24; k.slab(0, d * 0.05, w * 0.38 * q, d * 0.28 * q, 7.1 + i, 1, i % 2 ? c1 : stone); } k.paint([226, 178, 62]).onion(0, 11.1, d * 0.05, 1, 10);
  for (let i = 0; i < 6; i++) k.slab(0, d * 0.3 + i * 0.5, w * 0.22, 1, 0.9 + 0.8 - i * 0.16, 0.18, stone); k.walls(0, d * 0.44, w * 0.2, 2.6, 0, 1, 6.4, WIN.None, c1); for (let i = 0; i < 4; i++) k.slab(0, d * 0.44, w * (0.22 - i * 0.04), 3 - i * 0.4, 6.4 + i * 1.3, 1.3, i % 2 ? c3 : c1); k.m.color([60, 40, 30]).mat(MAT.Wood).box(0, 0, d * 0.44 + 1.32, w * 0.08, 4.6, 0.1); k.paint([240, 130, 30]).box(0.6, h + 2.4, -d * 0.24, 1.5, 0.9, 0.05); k.tree(-w * 0.4, d * 0.4, 0.6, 'neem'); k.tree(w * 0.4, d * 0.4, 0.6, 'neem'); k.glow(0, d * 0.3, 20, 0.6);
};

const pagoda: Gen = (k) => {
  const { w, h, c1, c2 } = k, n = k.floors, roof: RGB = [58, 76, 74]; k.slab(0, 0, w * 0.8, w * 0.8, 0, 1.4, CONCRETE); let s = w * 0.46; const fh = (h * 0.78) / n; for (let i = 0; i < n; i++) { const y = 1.4 + i * fh; k.walls(0, 0, s, s, y, 1, fh, WIN.Jali, i % 2 ? c1 : c2, s / 3); for (const a of [-1, 1]) for (const b of [-1, 1]) k.paint([150, 44, 34]).box(a * s * 0.5, y, b * s * 0.5, 0.45, fh, 0.45); k.hip(0, 0, s, s, y + fh - 0.3, fh * 0.42, roof, w * 0.09, s * 0.3); k.fine(1, () => { for (const a of [-1, 1]) for (const b of [-1, 1]) k.paint([214, 170, 70]).beam(a * (s / 2 + w * 0.08), y + fh - 0.3, b * (s / 2 + w * 0.08), a * (s / 2 + w * 0.105), y + fh + 0.7, b * (s / 2 + w * 0.105), 0.22); }); s *= 0.84; }
  const t = 1.4 + n * fh; k.hip(0, 0, s, s, t, 2.4, roof, 0.6, 0); k.paint([222, 178, 74]).lathe(0, t + 2, 0, [[0.5, 0], [0.7, 0.6], [0.25, 1], [0.55, 1.7], [0.2, 2.2], [0.42, 2.9], [0.14, 3.4], [0.05, h - t]], 10); for (const a of [-1, 1]) for (const b of [-1, 1]) k.tree(a * w * 0.42, b * w * 0.42, 0.5, 'pine'); k.glow(0, 0, 16, 0.5);
};

const clockTower: Gen = (k) => {
  const { w, h, c1, c2, c3 } = k, s = w * 0.44; k.slab(0, 0, w * 0.8, w * 0.8, 0, 0.8, c2); k.walls(0, 0, s * 1.15, s * 1.15, 0.8, 1, h * 0.2, WIN.Arched, c2, s); k.walls(0, 0, s, s, 0.8 + h * 0.2, 4, h * 0.11, WIN.Brick, c1, s / 2); const y = 0.8 + h * 0.64; k.slab(0, 0, s * 1.35, s * 1.35, y, 0.6, c2); k.walls(0, 0, s * 1.12, s * 1.12, y + 0.6, 1, h * 0.14, WIN.None, c2); for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) { const r = s * 0.42; k.m.color([252, 246, 222]).mat(MAT.Sign).box(dx * s * 0.57, y + 0.6 + h * 0.07 - r * 0.8, dz * s * 0.57, dx ? 0.08 : r * 1.6, r * 1.6, dz ? 0.08 : r * 1.6); k.paint(DARK).box(dx * s * 0.59, y + 0.6 + h * 0.07, dz * s * 0.59, dx ? 0.1 : 0.14, r * 0.7, dz ? 0.1 : 0.14).box(dx * s * 0.59 + (dz ? r * 0.25 : 0), y + 0.54 + h * 0.07, dz * s * 0.59 + (dx ? r * 0.25 : 0), dx ? 0.1 : r * 0.5, 0.14, dz ? 0.1 : r * 0.5); } k.slab(0, 0, s * 1.4, s * 1.4, y + 0.6 + h * 0.14, 0.5, c2); k.hip(0, 0, s * 1.2, s * 1.2, y + 1.1 + h * 0.14, h * 0.16, c3, 0.2, 0); k.glow(0, 0, 14, 0.7);
};

const monument: Gen = (k) => {
  const { w, d, h, c1, c2 } = k, s = c1, g = w * 0.3; for (let i = 0; i < 3; i++) k.slab(0, 0, w * (1 - i * 0.06), d * (1 - i * 0.08), i * 0.3, 0.3, scaleRgb(c2, 0.95)); for (const q of [-1, 1]) { k.paint(s).box(q * (g / 2 + w * 0.14), 0.9, 0, w * 0.28, h * 0.68, d * 0.62); k.slab(q * (g / 2 + w * 0.14), 0, w * 0.31, d * 0.68, h * 0.32, 0.7, c2); k.fine(1, () => { k.paint(scaleRgb(s, 0.86)).box(q * (g / 2 + w * 0.14), 3, d * 0.31, w * 0.15, h * 0.24, 0.35).box(q * (g / 2 + w * 0.14), 3, -d * 0.31, w * 0.15, h * 0.24, 0.35); }); }
  // arch soffit from voussoir blocks
  const ay = h * 0.42, n = 10; for (let i = 0; i < n; i++) { const a = Math.PI * ((i + 0.5) / n), x = Math.cos(a) * (g / 2 + 0.7), y = ay + Math.sin(a) * (g / 2 + 0.7); k.paint(c2).box(x, y - 0.9, 0, 1.9, 1.8, d * 0.63, true, true); } k.paint(s).box(0, ay + g / 2 + 0.8, 0, g + 0.4, Math.max(1, h * 0.68 + 0.9 - ay - g / 2 - 0.8), d * 0.6, true, true); k.slab(0, 0, w * 0.92, d * 0.74, h * 0.7, 1, c2); k.slab(0, 0, w * 0.82, d * 0.62, h * 0.72, h * 0.12, s); k.slab(0, 0, w * 0.88, d * 0.7, h * 0.84, 0.9, c2); k.slab(0, 0, w * 0.6, d * 0.45, h * 0.86, h * 0.07, s); k.paint(c2).dome(0, h * 0.93, 0, d * 0.2, h * 0.06, 18, 4); k.m.color([255, 170, 60]).mat(MAT.Lamp).box(0, 0.9, 0, 0.7, 0.8, 0.7); k.glow(0, 0, 26, 0.9);
};

const observatory: Gen = (k) => {
  const { w, d, c1, c2 } = k, r = Math.min(w, d) * 0.22; k.walls(0, -d * 0.1, w * 0.7, d * 0.4, 0, 2, 4, WIN.Arched, c1, 3.2); k.flatRoof(0, -d * 0.1, w * 0.7, d * 0.4, 8, c2, 0.9); k.drum(0, -d * 0.1, r, r, 8, 1, 4, WIN.Punched, c2, 2.4, 22); k.paint([224, 228, 232]).dome(0, 12, -d * 0.1, r * 1.03, r, 24, 7); k.paint(DARK).box(0, 12.3, -d * 0.1 + r * 0.55, r * 0.34, r * 0.88, r * 0.75); k.paint(c1); for (const s of [-1, 1]) k.m.beam(s * w * 0.3, 0, d * 0.4, s * w * 0.3, 7, d * 0.18, 1.6, 1.2); k.gable(0, d * 0.32, 3, d * 0.2, 0, 6, true, c1, c1, 0, MAT.Paint); k.tree(-w * 0.44, d * 0.44, 0.45); k.tree(w * 0.44, d * 0.44, 0.45);
};

/* ================================================================== */
/* Sports and leisure                                                  */
/* ================================================================== */

const stadium: Gen = (k) => {
  const { w, d, h, c1, c2, c3 } = k, cricket = k.has('cricket'), A = w * 0.48, B = d * 0.48, a = w * 0.31, b = d * (cricket ? 0.33 : 0.29), seg = 44, m = k.m;
  // pitch
  m.color([80, 160, 60]).mat(MAT.Turf).disc(0, 0.14, 0, a, 40, b); if (cricket) { m.color([200, 176, 128]).plate(0, 0.18, 0, 3.2, 21); m.color([96, 178, 76]).disc(0, 0.16, 0, a * 0.42, 30, a * 0.42); k.ring(0, 0.2, 0, a * 0.94, b * 0.94, 0.5, WHITE); } else { m.color([84, 168, 64]).mat(MAT.Turf).plate(0, 0.17, 0, a * 1.62, b * 1.4); lines(k, 0, 0, a * 1.5, b * 1.26, 0.2); k.ring(0, 0.21, 0, 9, 9, 0.22, WHITE); }
  // raked bowl in two tiers
  const tier = (r0: number, r1: number, y0: number, y1: number, c: RGB, alt: RGB): void => { const n = seg; for (let i = 0; i < n; i++) { const t0 = (i / n) * 6.28319, t1 = ((i + 1) / n) * 6.28319, p = (t: number, r: number): [number, number] => [Math.cos(t) * (a + (A - a) * r), Math.sin(t) * (b + (B - b) * r)]; const [x0, z0] = p(t0, r0), [x1, z1] = p(t1, r0), [x2, z2] = p(t1, r1), [x3, z3] = p(t0, r1), mx = -Math.cos((t0 + t1) / 2), mz = -Math.sin((t0 + t1) / 2); m.color(i % 4 === 3 ? alt : c).mat(MAT.Turf).quad(x0, y0, z0, x1, y0, z1, x2, y1, z2, x3, y1, z3, mx * 0.5, 0.86, mz * 0.5, 4, 8); m.color(c2).mat(MAT.Paint).quad(x0, y0 - 1.8, z0, x1, y0 - 1.8, z1, x1, y0, z1, x0, y0, z0, mx, 0, mz); } };
  tier(0.06, 0.5, 1.8, h * 0.34, mixRgb(c3, [40, 90, 170], 0.6), WHITE); tier(0.5, 0.96, h * 0.46, h * 0.86, [214, 112, 40], WHITE);
  // outer facade with ribs
  k.drum(0, 0, A * 0.97, A, 0, 4, (h * 0.86) / 4, WIN.Fins, c1, 5, seg, B * 0.97, B); for (let i = 0; i < 28; i++) { const t = (i / 28) * 6.28319; k.paint(WHITE).beam(Math.cos(t) * A * 1.0, 0, Math.sin(t) * B * 1.0, Math.cos(t) * A * 1.03, h, Math.sin(t) * B * 1.03, 0.9, 1.4); }
  // roof ring
  for (let i = 0; i < seg; i++) { const t0 = (i / seg) * 6.28319, t1 = ((i + 1) / seg) * 6.28319, q = (t: number, r: number, y: number): [number, number, number] => [Math.cos(t) * A * r, y, Math.sin(t) * B * r]; m.color(i % 2 ? WHITE : [222, 226, 230]).mat(MAT.Paint); m.quad(...q(t0, 1.04, h), ...q(t1, 1.04, h), ...q(t1, 0.78, h * 1.08), ...q(t0, 0.78, h * 1.08), 0, 1, 0, 6, 12); m.quad(...q(t0, 1.04, h - 0.5), ...q(t1, 1.04, h - 0.5), ...q(t1, 0.78, h * 1.08 - 0.5), ...q(t0, 0.78, h * 1.08 - 0.5), 0, -1, 0); m.quad(...q(t0, 1.04, h - 0.5), ...q(t1, 1.04, h - 0.5), ...q(t1, 1.04, h), ...q(t0, 1.04, h), Math.cos(t0), 0, Math.sin(t0)); }
  for (const s of [-1, 1]) for (const e of [-1, 1]) floodlight(k, s * w * 0.42, e * d * 0.42, h * 1.7); k.glow(0, 0, Math.max(w, d) * 0.4, 0.9);
};
function floodlight(k: Kit, x: number, z: number, h: number): void { k.paint(STEEL).cylinder(x, 0, z, 0.7, 0.4, h, 8); k.m.color([255, 252, 240]).mat(MAT.Lamp).box(x, h - 1, z, Math.abs(x) > 1 ? 5 : 4, 3.4, 1); k.light(x, h, z, 7, [235, 240, 255], 1.2); }
function lines(k: Kit, x: number, z: number, w: number, d: number, y: number): void { k.paint(WHITE); k.m.plate(x, y, z - d / 2, w, 0.16).plate(x, y, z + d / 2, w, 0.16).plate(x - w / 2, y, z, 0.16, d).plate(x + w / 2, y, z, 0.16, d).plate(x, y, z, 0.16, d); for (const s of [-1, 1]) { k.m.plate(x + s * w * 0.35, y, z, 0.14, d * 0.56).plate(x + s * w * 0.425, y, z - d * 0.28, w * 0.15, 0.14).plate(x + s * w * 0.425, y, z + d * 0.28, w * 0.15, 0.14); } }

const arena: Gen = (k) => { const { w, d, h, c1, c2, c3 } = k; k.drum(0, 0, w * 0.4, w * 0.45, 0, 4, (h * 0.66) / 4, WIN.Curtain, mixRgb(c1, [90, 120, 150], 0.5), 3.4, 36, d * 0.4, d * 0.45); k.paint(WHITE).cylinder(0, h * 0.66, 0, w * 0.47, w * 0.47, 1.2, 36, true, d * 0.47, d * 0.47); const p = 5; for (let i = 0; i < p; i++) { const t0 = i / p, t1 = (i + 1) / p, r = (t: number): number => Math.cos(t * 1.4); k.paint(i % 2 ? c2 : WHITE).cylinder(0, h * 0.7 + h * 0.3 * Math.sin(t0 * 1.57), 0, w * 0.44 * r(t0), w * 0.44 * r(t1), h * 0.3 * (Math.sin(t1 * 1.57) - Math.sin(t0 * 1.57)), 36, i === p - 1, d * 0.44 * r(t0), d * 0.44 * r(t1)); } k.sign(0, h * 0.4, d * 0.45, w * 0.24, 3, c3); for (let i = 0; i < 6; i++) k.tree(-w * 0.44 + i * w * 0.176, d * 0.47, 0.4); k.glow(0, d * 0.45, 26, 0.8); };

const courts: Gen = (k) => { const { w, d, c1 } = k, nx = Math.max(1, Math.floor((w * 0.94) / 18)), nz = Math.max(1, Math.floor((d * 0.7) / 34)); for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) { const x = (i - (nx - 1) / 2) * 18, z = -d * 0.12 + (j - (nz - 1) / 2) * 34, s = Math.min(1, (d * 0.7) / 34); k.m.color([176, 88, 58]).mat(MAT.Turf).plate(x, 0.12, z, 16.5, 32 * s); k.m.color([44, 96, 150]).mat(MAT.Paint).plate(x, 0.15, z, 11, 23.8 * s); lines(k, x, z, 11, 23.8 * s, 0.18); k.paint([230, 230, 226]).box(x, 0.1, z, 12.5, 1, 0.06); } k.walls(0, d * 0.38, w * 0.5, d * 0.14, 0, 2, 3.6, WIN.Curtain, c1, 3); k.flatRoof(0, d * 0.38, w * 0.5, d * 0.14, 7.2, WHITE, 0.7); for (const s of [-1, 1]) floodlight(k, s * w * 0.47, -d * 0.1, 15); k.fine(1, () => k.fence(w, d, 3, [60, 92, 78], 6, false)); };

const aquatics: Gen = (k) => { const { w, d, h, c1, c2 } = k; k.walls(-w * 0.2, -d * 0.1, w * 0.52, d * 0.66, 0, 2, h * 0.3, WIN.Curtain, mixRgb(c1, [90, 140, 160], 0.4), 3); k.vault(-w * 0.2, -d * 0.1, w * 0.54, d * 0.7, h * 0.6, h * 0.4, true, c2, MAT.Paint, 12); k.paint(WHITE).box(w * 0.28, 0.02, -d * 0.05, w * 0.34 + 1.6, 0.1, d * 0.62 + 1.6); k.m.color([110, 205, 220]).mat(MAT.Pool).plate(w * 0.28, 0.15, -d * 0.05, w * 0.34, d * 0.62); k.fine(1, () => { for (let i = 1; i < 7; i++) k.m.color(i % 2 ? [220, 50, 50] : [250, 250, 250]).mat(MAT.Paint).box(w * 0.11 + (i * w * 0.34) / 7, 0.14, -d * 0.05, 0.16, 0.06, d * 0.62); for (let i = 0; i < 7; i++) k.paint([60, 120, 190]).box(w * 0.135 + (i * w * 0.34) / 7, 0.1, d * 0.28, 0.9, 0.7, 0.9); }); k.sign(-w * 0.2, h * 0.42, d * 0.235, w * 0.22, 1.4, [40, 150, 190]); for (let i = 0; i < 5; i++) k.prop('palm', w * (0.08 + i * 0.09), d * 0.42, 0.6, i); };

const park: Gen = (k) => {
  const { w, d } = k, m = k.m, area = w * d, charbagh = k.id === 'mughal_garden', zen = k.id === 'zen_garden', plaza = k.has('plaza'), glass = k.id === 'botanical_garden', play = k.has('playground');
  if (charbagh) { k.pathway(0, 0, w * 0.96, d * 0.09, 0.12, [206, 178, 146]); k.pathway(0, 0, w * 0.09, d * 0.96, 0.12, [206, 178, 146]); m.color([110, 190, 205]).mat(MAT.Pool).plate(0, 0.18, 0, w * 0.9, d * 0.03).plate(0, 0.19, 0, w * 0.03, d * 0.9); k.slab(0, 0, w * 0.2, d * 0.2, 0, 0.9, [214, 190, 160]); k.chhatri(0, 0, 0.9, w * 0.09, [230, 214, 190]); for (const a of [-1, 1]) for (const b of [-1, 1]) { for (let i = 0; i < 4; i++) k.prop('flowerbed', a * w * (0.12 + i * 0.09), b * d * 0.12, 1.3); for (let i = 0; i < 6; i++) k.tree(a * w * (0.1 + i * 0.07), b * d * 0.44, 0.42, 'pine'); k.prop('fountain', a * w * 0.27, b * d * 0.27, 1); k.tree(a * w * 0.38, b * d * 0.34, 0.6, 'neem'); } k.fine(1, () => k.fence(w, d, 1.6, [200, 140, 110], 6)); return; }
  if (zen) { m.color([206, 200, 186]).mat(MAT.Turf).plate(-w * 0.1, 0.12, 0, w * 0.66, d * 0.7); for (let i = 0; i < 7; i++) k.paint([112, 112, 108]).blob(k.range(-0.36, 0.14) * w, 0.2, k.range(-0.28, 0.28) * d, 1.3, 0.9, 1.1, 8, 5, 0.4, i, 0.7); m.color([90, 150, 150]).mat(MAT.Pool).disc(w * 0.33, 0.14, -d * 0.2, w * 0.13, 20, d * 0.17); k.walls(w * 0.3, d * 0.25, w * 0.24, d * 0.2, 0.4, 1, 3, WIN.Jali, [196, 176, 142], 2); k.hip(w * 0.3, d * 0.25, w * 0.24, d * 0.2, 3.4, 1.8, [62, 72, 74], 1.2, 2); for (let i = 0; i < 6; i++) k.tree(k.range(-0.46, 0.46) * w, (i % 2 ? 1 : -1) * d * 0.43, 0.42, 'pine'); return; }
  if (plaza) { for (let i = 0; i < 6; i++) k.tree(-w * 0.42 + i * w * 0.168, -d * 0.3, 0.45, 'palm'); k.prop('fountain', 0, 0, 1.6); for (let i = 0; i < 8; i++) k.prop('bench', -w * 0.4 + i * w * 0.115, d * 0.2, 1, Math.PI); for (let i = 0; i < 4; i++) { k.prop('lamp2', -w * 0.36 + i * w * 0.24, d * 0.36, 0.6); k.glow(-w * 0.36 + i * w * 0.24, d * 0.36, 11, 0.6); } return; }
  // meandering paths, pond, groves
  const p = Math.min(3.2, w * 0.1); k.pathway(0, d * 0.02, w * 0.94, p); k.pathway(w * 0.06, 0, p, d * 0.94, 0.11);
  if (area > 1000) { k.ring(0, 0.12, 0, w * 0.33, d * 0.33, p, [198, 186, 164]); }
  if (area > 4000) { m.color([80, 150, 160]).mat(MAT.Pool).disc(-w * 0.24, 0.15, -d * 0.24, w * 0.13, 26, d * 0.14); k.ring(-w * 0.24, 0.13, -d * 0.24, w * 0.136, d * 0.147, 1, [150, 142, 126]); k.prop('fountain', w * 0.06, d * 0.02, 1.7); k.prop('statue', w * 0.3, d * 0.3, 1.2); }
  if (glass) { const gx = w * 0.24, gz = -d * 0.22; k.vault(gx, gz, w * 0.36, d * 0.2, 2.6, 9, true, [178, 214, 214], MAT.Glass, 12); m.color([178, 214, 214]).mat(MAT.Glass).box(gx, 0, gz, w * 0.36, 2.6, d * 0.2, false).dome(gx, 5, gz, d * 0.13, d * 0.12, 22, 7); for (let i = 0; i < 9; i++) k.prop('flowerbed', -w * 0.4 + (i % 3) * 6, d * (0.2 + Math.floor(i / 3) * 0.08), 1.6); }
  if (play || area > 1000) k.prop('playground', w * 0.26, d * 0.24, play ? 1.2 : 0.9); if (play) { m.color([176, 98, 62]).mat(MAT.Turf).plate(-w * 0.2, 0.13, -d * 0.2, 15, 9); lines(k, -w * 0.2, -d * 0.2, 14, 8, 0.17); }
  const n = clamp(Math.round(area / 75), 4, 90); for (let i = 0; i < n; i++) { const x = k.range(-0.47, 0.47) * w, z = k.range(-0.47, 0.47) * d; if (Math.abs(z - d * 0.02) < p + 1 || Math.abs(x - w * 0.06) < p + 1) continue; if (area > 4000 && Math.hypot((x + w * 0.24) / (w * 0.16), (z + d * 0.24) / (d * 0.18)) < 1) continue; if (glass && x > 0 && z < -d * 0.06) continue; k.tree(x, z, k.range(0.5, 0.9)); }
  for (let i = 0; i < Math.min(10, n / 3); i++) { k.prop('bench', k.range(-0.42, 0.42) * w, d * 0.02 + p * 0.75, 1, Math.PI); k.prop('bush', k.range(-0.46, 0.46) * w, k.range(-0.46, 0.46) * d, 0.9); k.prop('flowerbed', k.range(-0.4, 0.4) * w, d * 0.02 - p * 0.95, 0.7); } for (let i = 0; i < Math.max(2, w / 24); i++) { const x = -w * 0.42 + i * 22; if (x > w / 2) break; k.prop('lamp2', x, d * 0.02 - p * 0.8, 0.5); k.light(x, 4.4, d * 0.02 - p * 0.8, 1.2, [255, 206, 140], 0.6); k.glow(x, d * 0.02, 11, 0.55); }
};

const themePark: Gen = (k) => {
  const { w, d, c1, c3 } = k, m = k.m, R = Math.min(w, d) * 0.17, wx = -w * 0.24, wz = -d * 0.18; const cols: RGB[] = [[230, 60, 70], [250, 190, 50], [60, 160, 220], [90, 200, 120], [200, 90, 200]];
  // big wheel
  for (const s of [-1, 1]) { k.paint(WHITE).beam(wx - R * 0.5, 0, wz + s * 2.4, wx, R * 1.12, wz + s * 1.4, 0.8).beam(wx + R * 0.5, 0, wz + s * 2.4, wx, R * 1.12, wz + s * 1.4, 0.8); } const n = 20; for (let i = 0; i < n; i++) { const a = (i / n) * 6.28319, b = ((i + 1) / n) * 6.28319, y = R * 1.12; for (const s of [-1, 1]) m.color([240, 210, 120]).mat(MAT.Sign).beam(wx + Math.cos(a) * R, y + Math.sin(a) * R, wz + s, wx + Math.cos(b) * R, y + Math.sin(b) * R, wz + s, 0.35); k.paint(WHITE).beam(wx, y, wz, wx + Math.cos(a) * R, y + Math.sin(a) * R, wz, 0.16); k.paint(cols[i % 5]).box(wx + Math.cos(a) * R, y + Math.sin(a) * R - 2.2, wz, 1.9, 2, 1.9, true, true); }
  // coaster
  let px = 0, py = 0, pz = 0; for (let i = 0; i <= 70; i++) { const t = (i / 70) * 6.28319, x = w * 0.2 + Math.cos(t) * w * 0.24, z = -d * 0.12 + Math.sin(t) * d * 0.28, y = 9 + 8 * Math.sin(t * 3) + 5 * Math.cos(t * 2); if (i) { k.paint(cols[0]).beam(px, py, pz, x, y, z, 0.9, 0.3); if (i % 3 === 0) k.paint(WHITE).cylinder(x, 0, z, 0.25, 0.25, y, 6, false); } px = x; py = y; pz = z; }
  // castle, tents, gate
  const cx = 0, cz = d * 0.12; k.walls(cx, cz, 18, 14, 0, 3, 4, WIN.Arched, mixRgb(c1, [240, 220, 240], 0.7), 3); k.parapet(cx, cz, 18, 14, 12, 1.2, WHITE); for (const a of [-1, 1]) for (const b of [-1, 1]) { k.drum(cx + a * 9, cz + b * 7, 2.6, 2.6, 0, 5, 3.6, WIN.Arched, WHITE, 2.4, 12); k.paint(cols[2]).cylinder(cx + a * 9, 18, cz + b * 7, 3.2, 0.05, 7, 12); } k.drum(cx, cz, 3.4, 3.4, 12, 3, 4, WIN.Arched, WHITE, 2.4, 14); k.paint(cols[4]).cylinder(cx, 24, cz, 4.2, 0.05, 11, 14);
  for (let i = 0; i < 9; i++) { const x = k.range(-0.44, 0.44) * w, z = d * k.range(0.26, 0.4); k.paint(cols[i % 5]).cylinder(x, 3, z, 5, 0.2, 3.2, 10); k.paint(WHITE).cylinder(x, 0, z, 4.4, 4.4, 3, 10, false); } k.sign(0, 7, d * 0.47, w * 0.2, 3, c3, 0.8); for (const s of [-1, 1]) k.paint(cols[1]).box(s * w * 0.11, 0, d * 0.47, 2, 11, 2); m.color([90, 190, 210]).mat(MAT.Pool).disc(-w * 0.3, 0.14, d * 0.2, w * 0.1, 26, d * 0.1); for (let i = 0; i < 40; i++) k.tree(k.range(-0.48, 0.48) * w, (k.chance(0.5) ? 1 : -1) * d * k.range(0.42, 0.48), 0.5); for (let i = 0; i < 8; i++) k.glow(k.range(-0.4, 0.4) * w, k.range(-0.3, 0.4) * d, 26, 0.9);
};

const zoo: Gen = (k) => { const { w, d, c2 } = k, m = k.m; k.pathway(0, 0, w * 0.94, 5); k.pathway(0, 0, 5, d * 0.94, 0.11); k.ring(0, 0.12, 0, w * 0.34, d * 0.34, 5, [200, 186, 160]); for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.283 + 0.4, x = Math.cos(a) * w * 0.4, z = Math.sin(a) * d * 0.4, r = Math.min(w, d) * 0.08; m.color(i % 3 ? [150, 170, 90] : [206, 180, 128]).mat(i % 3 ? MAT.Lawn : MAT.RoofFlat).disc(x, 0.16, z, r, 20); k.ring(x, 0.1, z, r, r, 0.4, [124, 100, 76], 1.4); if (i % 2) m.color([90, 170, 180]).mat(MAT.Pool).disc(x + r * 0.3, 0.2, z, r * 0.4, 16); for (let q = 0; q < 3; q++) k.paint([140, 134, 126]).blob(x - r * 0.4 + q * 2, 0.8, z + q, 2.4, 2, 2.2, 8, 5, 0.4, q + i, 0.6); k.tree(x, z - r * 0.5, 0.6); } m.color([176, 210, 206]).mat(MAT.Glass).dome(-w * 0.16, 0, -d * 0.15, d * 0.1, d * 0.09, 22, 7); k.walls(0, d * 0.45, 26, 7, 0, 1, 5, WIN.Shop, c2, 4); k.hip(0, d * 0.45, 26, 7, 5, 3, [150, 120, 80], 1.4); for (let i = 0; i < 80; i++) k.tree(k.range(-0.48, 0.48) * w, k.range(-0.47, 0.42) * d, k.range(0.5, 0.95)); };

const expo: Gen = (k) => { const { w, d, c3 } = k; const cs: RGB[] = [[230, 70, 90], [60, 150, 210], [250, 190, 60], [90, 190, 140], [150, 100, 210], [240, 130, 60]]; k.pathway(0, 0, w * 0.95, 14, 0.1); for (let i = 0; i < 6; i++) { const x = (i % 3 - 1) * w * 0.31, z = i < 3 ? -d * 0.28 : d * 0.28, r = d * 0.15; if (i % 3 === 0) { k.drum(x, z, r, r * 0.8, 0, 3, 4.6, WIN.Curtain, mixRgb(cs[i], [120, 150, 170], 0.5), 3, 28); k.paint(WHITE).cylinder(x, 13.8, z, r * 1.15, r * 1.15, 1, 28); } else if (i % 3 === 1) { k.walls(x, z, r * 2.2, r * 1.6, 0, 2, 5, WIN.Curtain, cs[i], 3.4); k.vault(x, z, r * 2.3, r * 1.8, 10, 6, true, WHITE, MAT.Paint, 10); } else { k.m.color(mixRgb(cs[i], WHITE, 0.4)).mat(MAT.Glass).dome(x, 0, z, r, r * 0.9, 24, 8); } k.sign(x, 5, z + r * 1.12, r, 1.6, cs[i]); k.glow(x, z, 26, 0.8); } k.paint(WHITE).lathe(0, 0, 0, [[7, 0], [2.6, 10], [1.6, 30], [4.6, 36], [5, 39], [1, 42], [0.2, 58]], 20); k.sign(0, 3, d * 0.47, 30, 2.6, c3); for (let i = 0; i < 24; i++) k.tree(-w * 0.46 + i * w * 0.04, (i % 2 ? 1 : -1) * 10, 0.45, 'palm'); };
const spaceCentre: Gen = (k) => { const { w, d, c1, c3 } = k; k.walls(-w * 0.18, -d * 0.2, w * 0.5, d * 0.36, 0, k.floors, k.fh, WIN.Ribbon, c1, 3.2); k.flatRoof(-w * 0.18, -d * 0.2, w * 0.5, d * 0.36, k.h, WHITE, 1); k.walls(w * 0.28, -d * 0.22, w * 0.24, d * 0.3, 0, 1, 34, WIN.None, WHITE); k.roof(w * 0.28, -d * 0.22, w * 0.24, d * 0.3, 34); k.paint([40, 80, 160]).box(w * 0.28, 22, -d * 0.22 + d * 0.152, w * 0.12, 6, 0.2); k.dish(-w * 0.32, -d * 0.2, k.h, 8); k.dish(-w * 0.08, -d * 0.22, k.h, 5); const x = w * 0.24, z = d * 0.24; k.slab(x, z, 18, 18, 0, 1.2, CONCRETE); k.paint(WHITE).lathe(x, 1.2, z, [[2.4, 0], [2.2, 3], [2.2, 26], [2.6, 29], [2.4, 34], [1.2, 39], [0, 43]], 18); k.paint([230, 110, 40]).cylinder(x, 14, z, 2.25, 2.25, 2, 18, false); for (const s of [-1, 1]) { k.paint(WHITE).lathe(x + s * 3.3, 1.2, z, [[1.1, 0], [1.1, 17], [0, 21]], 12); } for (const a of [0, 1, 2, 3]) k.paint([206, 70, 50]).box(x - 8 + (a % 2) * 2, 1.2, z - 2 + Math.floor(a / 2) * 3, 0.4, 42, 0.4); for (let y = 6; y < 42; y += 6) k.paint([206, 70, 50]).box(x - 6, y, z - 0.5, 5, 0.4, 3); k.sign(-w * 0.18, k.h - 3, -d * 0.02 + 0.1, w * 0.2, 2, c3); for (let i = 0; i < 8; i++) k.tree(-w * 0.45 + i * 5, d * 0.4, 0.5); k.parkingBays(-w * 0.22, d * 0.22, w * 0.4, 16, 0.7); };

/* ================================================================== */
/* Industry and utilities                                              */
/* ================================================================== */

const factory: Gen = (k) => {
  const { w, d, c1, c2, c3 } = k, H = Math.max(7, k.h * 0.72), bw = w * 0.68, bd = d * 0.62, x = -w * 0.12, z = -d * 0.12, m = k.m, heavy = /ind_heavy/.test(k.b.zone ?? '') || k.has('heavy'), saw = k.chance(0.6) || k.b.palette[0] === '#b5563b';
  k.walls(x, z, bw, bd, 0, 1, H, k.b.zone === 'ind_hitech' ? WIN.Ribbon : k.b.palette[0] === '#b5563b' ? WIN.Brick : WIN.Corrugated, c1, 4);
  if (saw) { const n = Math.max(2, Math.round(bw / 9)), uw = bw / n, r = 3.2; for (let i = 0; i < n; i++) { const x0 = x - bw / 2 + i * uw; const l = Math.hypot(uw, r); m.color(c2).mat(MAT.Metal).quad(x0, H, z + bd / 2, x0, H, z - bd / 2, x0 + uw, H + r, z - bd / 2, x0 + uw, H + r, z + bd / 2, -r / l, uw / l, 0, bd, l); m.color([140, 170, 180]).mat(MAT.Glass).quad(x0 + uw, H, z - bd / 2, x0 + uw, H, z + bd / 2, x0 + uw, H + r, z + bd / 2, x0 + uw, H + r, z - bd / 2, 1, 0, 0, bd / 2, r / 2); m.color(c1).mat(MAT.Paint); for (const s of [-1, 1]) m.face(x0, H, z + (s * bd) / 2, x0 + uw, H, z + (s * bd) / 2, x0 + uw, H + r, z + (s * bd) / 2, 0, 0, s); } } else { k.gable(x, z, bw, bd, H, bd * 0.12, true, c2, c1, 0.4, MAT.Metal); k.fine(1, () => { for (let i = 0; i < 4; i++) k.paint(STEEL).cylinder(x - bw * 0.36 + i * bw * 0.24, H + bd * 0.11, z, 0.9, 0.9, 1.3, 8); }); }
  k.walls(x - bw * 0.2, z + bd / 2 + d * 0.08, bw * 0.46, d * 0.16, 0, 2, 3.6, WIN.Ribbon, c2, 3); k.flatRoof(x - bw * 0.2, z + bd / 2 + d * 0.08, bw * 0.46, d * 0.16, 7.2, WHITE, 0.7); for (let i = 0; i < 3; i++) m.color(c3).mat(MAT.Facade, WIN.Garage, 40, 40).box(x + bw * (0.14 + i * 0.13), 0, z + bd / 2 + 0.05, bw * 0.1, 4, 0.12);
  const cx = w * 0.36, n = heavy ? 3 : (k.t?.pollution ?? 30) > 22 ? 1 : 0; for (let i = 0; i < n; i++) { const hh = heavy ? 34 - i * 5 : 20, zz = -d * 0.34 + i * d * 0.16; k.chimney(cx, zz, 0, hh, heavy ? 1.9 : 1.2); k.smoke(cx, hh, zz, heavy ? 2.6 : 1.5, heavy ? [150, 146, 142] : [206, 206, 206], heavy ? 0.42 : 0.28); }
  if (w > 26) for (let i = 0; i < (heavy ? 3 : 2); i++) k.tank(w * 0.36, d * (0.08 + i * 0.15), 0, Math.min(w * 0.06, 4), 7 + i, i % 2 ? c2 : WHITE); k.fine(1, () => { k.paint([190, 150, 60]).beam(cx, 5.4, -d * 0.3, cx, 5.4, d * 0.2, 0.5).beam(cx, 5.4, 0, x + bw / 2, 5.4, 0, 0.5); for (let i = 0; i < 5; i++) k.paint(STEEL).box(cx, 0, -d * 0.28 + i * d * 0.11, 0.25, 5.2, 0.25); k.containerStack(0, d * 0.42, Math.max(1, Math.floor(w / 26)), 1, 2); });
  k.sign(x, H - 1.6, z + bd / 2 + 0.12, bw * 0.26, 1.1, c3);
};

const warehouse: Gen = (k) => { const { w, d, c1, c2, c3 } = k, H = Math.max(7, k.h * 0.8), bd = d * 0.66, bw = w * 0.92, z = -d * 0.14, n = Math.max(1, Math.round(bw / 24)), uw = bw / n; k.walls(0, z, bw, bd, 0, 1, H, WIN.Corrugated, c1, 4); for (let i = 0; i < n; i++) k.gable(-bw / 2 + uw * (i + 0.5), z, uw, bd, H, uw * 0.13, false, c2, c1, 0.15, MAT.Metal); const docks = Math.max(2, Math.floor(bw / 6)); for (let i = 0; i < docks; i++) { const x = -bw / 2 + (bw * (i + 0.5)) / docks; k.m.color(i % 3 ? [196, 198, 198] : c3).mat(MAT.Facade, WIN.Garage, 40, 40).box(x, 1, z + bd / 2 + 0.06, 3.4, 3.6, 0.14); k.fine(1, () => { k.paint(DARK).box(x, 0, z + bd / 2 + 0.5, 3.6, 1, 0.9); if (k.chance(0.45)) k.m.color(k.pick<RGB>([WHITE, [60, 100, 160], [190, 70, 50]])).mat(MAT.Metal).box(x, 1.1, z + bd / 2 + 6.6, 2.5, 2.8, 11.5); }); } k.paint(c3).box(0, H - 1.4, z, bw + 0.12, 0.7, bd + 0.12); k.sign(-bw * 0.3, H - 3.2, z + bd / 2 + 0.15, bw * 0.24, 1.3, c3); };
const containerYard: Gen = (k) => { const { w, d } = k; k.containerStack(-w * 0.06, -d * 0.08, Math.floor((w * 0.78) / 12.6), Math.floor((d * 0.5) / 2.75), 4); gantryCrane(k, w * 0.12, -d * 0.08, d * 0.56, 17); k.walls(w * 0.38, d * 0.36, w * 0.16, d * 0.14, 0, 2, 3.4, WIN.Ribbon, k.c2, 3); k.flatRoof(w * 0.38, d * 0.36, w * 0.16, d * 0.14, 6.8, WHITE, 0.6); for (const s of [-1, 1]) floodlight(k, s * w * 0.47, d * 0.44, 18); k.glow(0, 0, 40, 0.7); };
function gantryCrane(k: Kit, x: number, z: number, span: number, h: number): void { k.paint([226, 150, 40]); for (const s of [-1, 1]) { k.m.beam(x - 4, 0, z + (s * span) / 2, x - 1, h, z + (s * span) / 2, 0.8).beam(x + 4, 0, z + (s * span) / 2, x + 1, h, z + (s * span) / 2, 0.8).box(x, 0, z + (s * span) / 2, 10, 1, 1.2); } k.m.box(x - 1.4, h, z, 1, 1.6, span + 6, true, true).box(x + 1.4, h, z, 1, 1.6, span + 6, true, true); k.paint(WHITE).box(x, h - 2.4, z + span * 0.2, 3, 2.4, 2.4, true, true); k.paint(DARK).box(x, h - 8, z + span * 0.2, 0.15, 6, 0.15); }
const silos: Gen = (k) => { const { w, d, c1, c2, h } = k, r = Math.min(w / 8.6, d * 0.24); for (let i = 0; i < 4; i++) { const x = -w * 0.36 + i * r * 2.08; k.m.color(i % 2 ? c1 : WHITE).mat(MAT.Metal).cylinder(x, 0, -d * 0.12, r, r, h * 0.7, 18, false); k.paint(STEEL).cylinder(x, h * 0.7, -d * 0.12, r, 0.6, r * 0.6, 18); } k.walls(w * 0.36, -d * 0.12, w * 0.18, d * 0.4, 0, 4, h / 4, WIN.Corrugated, c2, 3); k.roof(w * 0.36, -d * 0.12, w * 0.18, d * 0.4, h); k.paint(c2).beam(-w * 0.4, h * 0.7 + r * 0.7, -d * 0.12, w * 0.3, h * 0.94, -d * 0.12, 1.3); k.fine(1, () => { for (let i = 0; i < 4; i++) k.paint(STEEL).box(-w * 0.36 + i * r * 2.08 + r, 0, -d * 0.12 + r * 0.7, 0.3, h * 0.72, 0.5); }); };

const thermal: Gen = (k) => {
  const { w, d, c1, c2, c3, h } = k, coal = k.has('coal'), s = w / 90; k.walls(-w * 0.1, -d * 0.1, w * 0.34, d * 0.26, 0, 3, h / 3, WIN.Corrugated, c1, 4); k.flatRoof(-w * 0.1, -d * 0.1, w * 0.34, d * 0.26, h, c2, 1); k.walls(-w * 0.1, d * 0.12, w * 0.4, d * 0.18, 0, 2, h * 0.24, WIN.Ribbon, c2, 3.4); k.gable(-w * 0.1, d * 0.12, w * 0.4, d * 0.18, h * 0.48, 2, true, STEEL, c2, 0.3, MAT.Metal); k.paint(c3).box(-w * 0.1, h * 0.7, -d * 0.1, w * 0.34 + 0.2, 1.6, d * 0.26 + 0.2);
  const n = coal ? 2 : 3; for (let i = 0; i < n; i++) { const x = coal ? -w * 0.18 + i * w * 0.18 : -w * 0.2 + i * w * 0.12, hh = coal ? h * 2.1 : h * 1.7; k.chimney(x, -d * 0.34, 0, hh, coal ? 2.8 : 1.7); k.smoke(x, hh, -d * 0.34, coal ? 3.6 : 2, coal ? [168, 164, 160] : [224, 224, 224], coal ? 0.45 : 0.25); k.paint(STEEL).box(x, h * 0.35, -d * 0.27, 3, 3, d * 0.12, true, true); }
  if (coal) { for (const q of [-1, 1]) k.coolingTower(w * 0.32, q * d * 0.22 - d * 0.06, 13.5 * s, 38 * s); for (let i = 0; i < 3; i++) k.paint([36, 35, 36]).cylinder(-w * 0.38, 0, -d * 0.18 + i * d * 0.17, 7 * s, 0.3, 5.5 * s, 14); k.paint([178, 130, 50]).beam(-w * 0.38, 4, 0, -w * 0.22, h * 0.9, -d * 0.1, 1.6); } else for (let i = 0; i < 4; i++) k.tank(w * 0.28 + (i % 2) * 11 * s, -d * 0.2 + Math.floor(i / 2) * 13 * s, 0, 4.8 * s, 9 * s, i % 2 ? c2 : WHITE); yard(k, w * 0.1, d * 0.38, w * 0.5, d * 0.12); k.fine(1, () => k.fence(w, d, 2.2, [130, 134, 136], 8, false)); k.glow(0, d * 0.2, 40, 0.7);
};
function yard(k: Kit, x: number, z: number, w: number, d: number): void { const n = Math.max(2, Math.floor(w / 6)); for (let i = 0; i < n; i++) { const xx = x - w / 2 + (w * (i + 0.5)) / n; k.paint([128, 138, 132]).box(xx, 0.3, z, 2.6, 2.8, 2.2); k.paint([140, 74, 52]); for (const q of [-0.8, 0, 0.8]) k.m.cylinder(xx + q, 3.1, z, 0.16, 0.1, 1.3, 6); } k.paint(STEEL); for (const s of [-1, 1]) k.m.box(x + (s * w) / 2, 0, z + d * 0.3, 0.35, 8, 0.35); k.m.box(x, 7.6, z + d * 0.3, w, 0.4, 0.4); }
const substation: Gen = (k) => { const { w, d, c1, c3 } = k; if (k.has('battery')) { const nx = Math.floor((w * 0.86) / 4), nz = Math.max(1, Math.floor((d * 0.7) / 7.5)); for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) { const x = (i - (nx - 1) / 2) * 4, z = -d * 0.05 + (j - (nz - 1) / 2) * 7.5; k.paint(WHITE).box(x, 0.3, z, 2.6, 2.7, 6); k.m.color(c3).mat(MAT.Sign).box(x, 2.3, z + 3.03, 1.6, 0.18, 0.06); k.paint([96, 104, 110]).box(x, 3, z, 1.6, 0.35, 4.6); } } else { yard(k, 0, -d * 0.12, w * 0.8, d * 0.3); yard(k, 0, d * 0.16, w * 0.8, d * 0.3); k.walls(w * 0.3, d * 0.36, w * 0.26, d * 0.16, 0, 1, 3.4, WIN.Punched, c1, 3); k.flatRoof(w * 0.3, d * 0.36, w * 0.26, d * 0.16, 3.4, WHITE, 0.4); } k.fence(w, d, 2, [130, 134, 136], 4, false); };
const nuclear: Gen = (k) => { const { w, d, c2 } = k; for (const s of [-1, 1]) { const x = s * w * 0.13, r = d * 0.12; k.paint([206, 204, 198]).cylinder(x, 0, -d * 0.12, r, r, 26, 26, false); k.paint([214, 212, 206]).dome(x, 26, -d * 0.12, r, r * 0.85, 26, 6); k.paint([60, 110, 170]).cylinder(x, 20, -d * 0.12, r + 0.12, r + 0.12, 1.4, 26, false); k.coolingTower(s * w * 0.36, -d * 0.2, d * 0.15, 56); k.walls(x, d * 0.14, w * 0.2, d * 0.18, 0, 3, 5, WIN.Ribbon, c2, 3.4); k.flatRoof(x, d * 0.14, w * 0.2, d * 0.18, 15, WHITE, 1); } k.chimney(0, -d * 0.12, 0, 52, 1.5); k.walls(0, d * 0.36, w * 0.24, d * 0.1, 0, 4, 3.6, WIN.Curtain, [120, 150, 170], 3); k.flatRoof(0, d * 0.36, w * 0.24, d * 0.1, 14.4, WHITE, 0.8); yard(k, -w * 0.32, d * 0.36, w * 0.2, d * 0.1); k.fence(w, d, 3, [150, 152, 152], 10, false); k.parkingBays(w * 0.32, d * 0.36, w * 0.22, 16, 0.6); k.glow(0, d * 0.2, 60, 0.7); };
const solar: Gen = (k) => { const { w, d } = k; for (let z = -d * 0.44; z < d * 0.4; z += 5.2) for (const s of [-1, 1]) { k.panelRow(s * w * 0.24, z, 0.8, w * 0.43, 3.6); k.fine(1, () => { k.paint(STEEL); for (let i = 0; i < 4; i++) k.m.box(s * w * 0.24 + (i - 1.5) * w * 0.11, 0, z, 0.16, 1.5, 0.16); }); } k.pathway(0, 0, w * 0.045, d * 0.95, 0.1, [170, 160, 140]); k.paint(WHITE).box(w * 0.02, 0, d * 0.44, 5, 2.8, 2.6); k.fine(1, () => k.fence(w, d, 1.8, [140, 144, 146], 5, false)); };
const wind: Gen = (k) => { const { w, h } = k, n = Math.max(2, Math.round(w / 30)); for (let i = 0; i < n; i++) { const x = -w * 0.36 + (i * w * 0.72) / Math.max(1, n - 1), z = (i % 2 ? 1 : -1) * k.d * 0.18, H = h * 0.95; k.paint(WHITE).cylinder(x, 0, z, 1.9, 1, H, 16, false); k.m.box(x, H - 0.4, z - 0.6, 2.2, 2.3, 6, true, true); k.paint(CONCRETE).cylinder(x, 0, z, 4, 3.6, 0.6, 16); k.prop('rotor', x, z + 2.9, H / 66, 0, [255, 255, 255], H + 0.7); k.m.color([255, 40, 30]).mat(MAT.Beacon).box(x, H + 1.9, z - 2, 0.4, 0.5, 0.4); } k.walls(0, k.d * 0.38, 6, 4, 0, 1, 3, WIN.Punched, k.c2, 3); k.flatRoof(0, k.d * 0.38, 6, 4, 3, WHITE, 0.3); };
const hydro: Gen = (k) => { const { w, d, h, c1, c2 } = k; k.paint(CONCRETE); k.frustum(0, -d * 0.2, w * 0.98, d * 0.5, w * 0.98, d * 0.16, 0, h); k.m.color([150, 148, 142]).mat(MAT.Paving).plate(0, h + 0.02, -d * 0.2, w * 0.98, d * 0.16); k.parapet(0, -d * 0.2, w * 0.98, d * 0.17, h, 1, WHITE); for (let i = 0; i < 6; i++) { const x = -w * 0.4 + i * w * 0.16; k.paint(scaleRgb(CONCRETE, 0.9)).beam(x, 0, d * 0.1, x, h * 0.95, -d * 0.12, 1.4, 2); k.m.color([200, 226, 236]).mat(MAT.Pool).beam(x + w * 0.08, 0.3, d * 0.12, x + w * 0.08, h * 0.8, -d * 0.1, w * 0.07, 0.4); } k.m.color([70, 140, 160]).mat(MAT.Pool).plate(0, 0.2, d * 0.36, w * 0.94, d * 0.24); k.walls(w * 0.3, d * 0.16, w * 0.32, d * 0.24, 0, 2, 4.4, WIN.Ribbon, c1, 3); k.flatRoof(w * 0.3, d * 0.16, w * 0.32, d * 0.24, 8.8, c2, 0.8); yard(k, -w * 0.3, d * 0.2, w * 0.3, 4); };
const waterTower: Gen = (k) => { const { w, h, c1, c2 } = k, r = w * 0.4, y = h * 0.62; for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.283; k.paint(c2).beam(Math.cos(a) * r * 0.9, 0, Math.sin(a) * r * 0.9, Math.cos(a) * r * 0.78, y, Math.sin(a) * r * 0.78, 0.55); } k.paint(c2).cylinder(0, 0, 0, 1.3, 1.3, y, 12, false); for (const q of [0.33, 0.66]) k.paint(c2).cylinder(0, y * q, 0, r * 0.88, r * 0.88, 0.4, 16, false); k.paint(c1).lathe(0, y, 0, [[r * 0.35, -2], [r, 1.6], [r * 1.02, h * 0.24], [r * 0.9, h * 0.29], [r * 0.4, h * 0.35], [0.1, h * 0.38]], 22); k.paint(WHITE).cylinder(0, y + h * 0.1, 0, r * 1.03, r * 1.03, 1.2, 22, false); k.fine(1, () => k.fence(w, k.d, 1.6, c2, 3, false)); };
const waterPlant: Gen = (k) => { const { w, d, c1, c2, c3 } = k, big = w > 40, sew = k.has('sewage'), wc: RGB = sew ? [104, 112, 84] : [90, 168, 186]; if (!big) { k.walls(-w * 0.12, -d * 0.1, w * 0.56, d * 0.5, 0, 1, 5, WIN.Arched, c1, 3); k.gable(-w * 0.12, -d * 0.1, w * 0.56, d * 0.5, 5, 2.4, true, c3, c1, 0.5, MAT.Metal); const r = Math.min(w * 0.15, d * 0.2); k.paint(CONCRETE).cylinder(w * 0.32, 0, d * 0.12, r, r, 1.8, 20, false); k.m.color(wc).mat(MAT.Pool).disc(w * 0.32, 1.5, d * 0.12, r * 0.96, 20); k.paint([50, 110, 170]); for (let i = 0; i < 3; i++) k.m.beam(-w * 0.3 + i * 2, 0.8, d * 0.2, -w * 0.3 + i * 2, 0.8, d * 0.42, 0.8); return; }
  const r = d * 0.15; for (let i = 0; i < 4; i++) { const x = -w * 0.32 + (i % 2) * r * 2.4, z = -d * 0.24 + Math.floor(i / 2) * r * 2.4; k.paint(CONCRETE).cylinder(x, 0, z, r, r, 2, 26, false); k.ring(x, 2, z, r, r, 0.6, CONCRETE); k.m.color(wc).mat(MAT.Pool).disc(x, 1.7, z, r * 0.97, 26); k.paint(c2).box(x, 2.1, z, r * 2, 0.3, 0.7).cylinder(x, 0, z, 0.8, 0.8, 2.9, 10); } for (let i = 0; i < 4; i++) { const x = w * 0.16 + i * w * 0.08; k.paint(CONCRETE).box(x, 0, -d * 0.18, w * 0.075, 1.6, d * 0.42, false); k.m.color(wc).mat(MAT.Pool).plate(x, 1.35, -d * 0.18, w * 0.064, d * 0.41); k.paint(CONCRETE).box(x + w * 0.037, 1.3, -d * 0.18, 0.4, 0.4, d * 0.42); }
  k.walls(w * 0.22, d * 0.26, w * 0.4, d * 0.18, 0, 2, 3.8, WIN.Ribbon, c1, 3); k.flatRoof(w * 0.22, d * 0.26, w * 0.4, d * 0.18, 7.6, WHITE, 0.8); if (sew) for (const s of [0, 1]) { k.paint(c2).cylinder(-w * 0.3 + s * 13, 0, d * 0.36, 4.6, 4.6, 6, 18, false); k.paint(c3).dome(-w * 0.3 + s * 13, 6, d * 0.36, 4.6, 3, 18, 4); } for (let i = 0; i < 6; i++) k.tree(-w * 0.46 + i * w * 0.18, d * 0.47, 0.45); };
const landfill: Gen = (k) => { const { w, d } = k; for (let i = 0; i < 6; i++) k.m.color(k.pick<RGB>([[128, 112, 88], [112, 104, 84], [140, 120, 92], [96, 110, 70]])).mat(MAT.RoofFlat).blob(k.range(-0.28, 0.28) * w, 0, k.range(-0.3, 0.2) * d, w * 0.15, 6 + k.rng() * 3, d * 0.16, 16, 8, 0.3, i, 0.7); k.fine(1, () => { for (let i = 0; i < 160; i++) k.paint(k.pick<RGB>([[220, 220, 214], [60, 110, 170], [190, 60, 50], [50, 50, 52], [220, 180, 60]])).box(k.range(-0.4, 0.4) * w, k.range(0.2, 4), k.range(-0.4, 0.3) * d, k.range(0.4, 1.4), 0.5, 0.8); }); k.walls(w * 0.36, d * 0.4, 12, 7, 0, 1, 4, WIN.Punched, k.c2, 3); k.flatRoof(w * 0.36, d * 0.4, 12, 7, 4, WHITE, 0.4); k.fence(w, d, 2.4, [140, 140, 130], 8, false); k.paint([236, 180, 40]).box(-w * 0.1, 1, d * 0.36, 3, 2.4, 5).box(-w * 0.1, 3.4, d * 0.34, 2, 1.6, 2); };

/* ================================================================== */
/* Transport                                                           */
/* ================================================================== */

function airliner(k: Kit, x: number, z: number, s: number, dir: 1 | -1, c: RGB): void {
  const m = k.m, L = 36 * s, r = 2 * s, y = 3.2 * s; k.paint(WHITE); const n = 10, P: [number, number][] = [[0.02, -0.5], [0.55, -0.47], [0.9, -0.42], [1, -0.32], [1, 0.22], [0.8, 0.36], [0.4, 0.47], [0.06, 0.5]];
  for (let j = 0; j < P.length - 1; j++) for (let i = 0; i < n; i++) { const a = (i / n) * 6.28319, b = ((i + 1) / n) * 6.28319, q = (p: [number, number], t: number): [number, number, number] => [x + Math.cos(t) * r * p[0], y + Math.sin(t) * r * p[0] + (p[1] > 0.25 ? (p[1] - 0.25) * 4 * s : 0), z - dir * p[1] * L]; const mid = (a + b) / 2; if (Math.sin(mid) < -0.3) m.color(c); else m.color(WHITE); m.quad(...q(P[j], a), ...q(P[j], b), ...q(P[j + 1], b), ...q(P[j + 1], a), Math.cos(mid), Math.sin(mid), 0); }
  m.color([214, 218, 222]); for (const q of [-1, 1]) { m.quad(x + q * r * 0.8, y - r * 0.4, z + dir * L * 0.12, x + q * r * 0.8, y - r * 0.4, z - dir * L * 0.06, x + q * L * 0.48, y + 0.6 * s, z - dir * L * 0.2, x + q * L * 0.48, y + 0.6 * s, z - dir * L * 0.15, 0, 1, 0); m.quad(x + q * r * 0.8, y - r * 0.5, z + dir * L * 0.12, x + q * r * 0.8, y - r * 0.5, z - dir * L * 0.06, x + q * L * 0.48, y + 0.5 * s, z - dir * L * 0.2, x + q * L * 0.48, y + 0.5 * s, z - dir * L * 0.15, 0, -1, 0); m.quad(x, y + r * 0.6, z - dir * L * 0.4, x, y + r * 0.6, z - dir * L * 0.48, x + q * L * 0.18, y + r, z - dir * L * 0.52, x + q * L * 0.18, y + r, z - dir * L * 0.48, 0, 1, 0); k.paint(c).box(x + q * L * 0.17, y - r * 1.15, z + dir * L * 0.03, 1.7 * s, 1.7 * s, 4 * s, true, true); m.color(c).quad(x, y + r * 0.6, z - dir * L * 0.36, x, y + r * 0.6, z - dir * L * 0.49, x, y + r * 3.4, z - dir * L * 0.53, x, y + r * 3.4, z - dir * L * 0.46, q, 0, 0); m.color([214, 218, 222]); } k.paint(DARK).box(x, 0.1, z + dir * L * 0.36, 0.5 * s, y - r, 0.9 * s); for (const q of [-1, 1]) k.m.box(x + q * 1.9 * s, 0.1, z - dir * L * 0.02, 0.6 * s, y - r * 0.8, 1.4 * s);
}
const airport: Gen = (k) => {
  const { w, d, c1, c3, h } = k, m = k.m, intl = w > 450, rw = intl ? 46 : 34, L = w * 0.97, rows = intl ? [-d * 0.42, -d * 0.2] : [-d * 0.36];
  m.color([92, 146, 62]).mat(MAT.Lawn).plate(0, 0.08, -d * 0.2, w * 0.99, d * 0.58); for (const z of rows) { m.color([64, 64, 68]).mat(MAT.Asphalt, 2, Math.min(255, Math.round(L / 4)), rw).plate(0, 0.16, z, L, rw); k.fine(0, () => { for (let i = 0; i <= 24; i++) for (const s of [-1, 1]) k.m.color([255, 244, 210]).mat(MAT.Lamp).box(-L / 2 + (i * L) / 24, 0.16, z + s * (rw / 2 + 1), 0.5, 0.4, 0.5); }); }
  const last = rows[rows.length - 1], tw = last + rw * 0.5 + d * 0.09; const tx = (x: number, z: number, a: number, b: number): void => { m.color([84, 84, 88]).mat(MAT.Asphalt).plate(x, 0.13, z, a, b); }; tx(0, tw, L * 0.92, 18); m.color([226, 180, 50]).mat(MAT.Paint).plate(0, 0.17, tw, L * 0.92, 0.5); for (const q of [-0.42, -0.14, 0.14, 0.42]) tx(q * L, (tw + rows[0]) / 2, 18, tw - rows[0]);
  const az = (tw + d * 0.3) / 2; m.color([196, 194, 188]).mat(MAT.Paving).plate(0, 0.15, az, w * 0.9, d * 0.3 - tw + 6);
  // terminal: long glazed hall under a wave roof, piers and control tower
  const tz = d * 0.34, tl = w * 0.56, td = d * 0.13, th = Math.min(h * 0.6, 20); k.walls(0, tz, tl, td, 0, 3, th / 3, WIN.Curtain, mixRgb(c1, [90, 130, 160], 0.5), 4); const n = Math.round(tl / 30); for (let i = 0; i < n; i++) k.vault(-tl / 2 + (tl * (i + 0.5)) / n, tz, (tl / n) * 1.01, td * 1.3, th, 4.5, false, WHITE, MAT.Paint, 10); const gates = intl ? 5 : 3; const pc: RGB[] = [[200, 40, 50], [40, 80, 170], [240, 140, 40], [60, 150, 110], [110, 60, 150]];
  for (let i = 0; i < gates; i++) { const x = -tl * 0.42 + (i * tl * 0.84) / (gates - 1), pl = Math.min(26, d * 0.1); k.walls(x, tz - td / 2 - pl / 2, 7, pl, 3, 1, 4, WIN.Ribbon, WHITE, 3); k.slab(x, tz - td / 2 - pl / 2, 8, pl, 7, 0.6, WHITE); k.paint(STEEL).box(x, 0, tz - td / 2 - pl + 2, 2, 3, 2); airliner(k, x + 24, tz - td / 2 - pl * 0.9, intl ? 1.15 : 0.9, 1, pc[i % 5]); } airliner(k, L * 0.2, last, intl ? 1.25 : 0.9, 1, pc[1]);
  const cx = tl / 2 + w * 0.08, ch = Math.max(38, h * 1.3); k.paint(WHITE).cylinder(cx, 0, tz, 4, 3, ch, 16, false); m.color([110, 150, 170]).mat(MAT.Glass).cylinder(cx, ch, tz, 5, 7, 4.6, 16, false); k.paint(WHITE).cylinder(cx, ch + 4.6, tz, 7.4, 6, 1, 16); k.paint(WHITE).cylinder(cx, ch - 1, tz, 3.4, 5.2, 1, 16); mast(k, cx, tz, ch + 5.6, 8); for (const s of [0, 1]) { const hx = -tl / 2 - w * (0.06 + s * 0.09); k.walls(hx, tz, w * 0.075, td, 0, 1, 9, WIN.Corrugated, STEEL, 4); k.vault(hx, tz, w * 0.076, td, 9, 6, false, c3); m.color([190, 196, 200]).mat(MAT.Facade, WIN.Garage, 90, 60).box(hx, 0, tz - td / 2 - 0.1, w * 0.06, 9, 0.2); } k.parkingBays(0, d * 0.455, w * 0.5, Math.min(32, d * 0.075), 0.7); k.sign(0, th * 0.72, tz + td / 2 + 0.3, 46, 3, c3); for (let i = 0; i < 12; i++) { const x = -tl / 2 + (i * tl) / 11; k.tree(x, d * 0.42, 0.45, 'palm'); k.glow(x, az, 34, 0.75); }
};

const port: Gen = (k) => {
  const { w, d, c1, c2, c3 } = k, cargo = k.t?.transit === 'cargo_port'; if (cargo) { const zq = d * 0.4; for (let i = 0; i < 3; i++) { const x = -w * 0.32 + i * w * 0.3, z = zq - 8, H = 27; k.paint(i % 2 ? [40, 96, 160] : [206, 62, 40]); for (const a of [-1, 1]) for (const b of [-1, 1]) k.m.box(x + a * 7, 0, z + b * 6, 1.1, H, 1.1); k.m.box(x, H, z, 15.4, 1.6, 1.4).box(x, H * 0.5, z - 6, 14, 1, 1).box(x, H * 0.5, z + 6, 14, 1, 1); for (const a of [-1.6, 1.6]) k.m.box(x + a, H + 1.4, z + 8, 0.9, 1.5, 52, true, true); k.m.beam(x, H + 2, z - 4, x, H + 14, z, 1).beam(x, H + 14, z, x, H + 3, z + 30, 0.35).beam(x, H + 14, z, x, H + 3, z - 16, 0.35); k.paint(WHITE).box(x, H - 1.4, z + 16, 3, 2.6, 3, true, true); } k.containerStack(-w * 0.04, -d * 0.12, Math.floor((w * 0.8) / 12.6), Math.floor((d * 0.44) / 2.75), 5); k.walls(w * 0.42, d * 0.14, w * 0.1, d * 0.2, 0, 3, 3.4, WIN.Ribbon, c1, 3); k.flatRoof(w * 0.42, d * 0.14, w * 0.1, d * 0.2, 10.2, WHITE, 0.6); k.paint([206, 186, 60]).box(0, 0.02, d * 0.485, w * 0.98, 0.35, 0.8); for (const s of [-1, 1]) floodlight(k, s * w * 0.46, -d * 0.42, 24); k.glow(0, 0, 60, 0.8); return; }
  k.walls(0, -d * 0.1, w * 0.8, d * 0.4, 0, 2, 5, WIN.Curtain, mixRgb(c1, [90, 140, 165], 0.5), 3.4); const n = 6; for (let i = 0; i < n; i++) k.vault(-w * 0.4 + (w * 0.8 * (i + 0.5)) / n, -d * 0.1, (w * 0.8) / n, d * 0.46, 10, 4 + (i % 2) * 2, false, WHITE, MAT.Paint, 10); k.sign(0, 6.6, d * 0.11, w * 0.3, 1.8, c3); k.walls(w * 0.4, -d * 0.1, 6, 6, 0, 5, 4.4, WIN.Curtain, c2, 3); k.paint(c3).cylinder(w * 0.4, 22, -d * 0.1, 5, 0.3, 4, 14); for (let i = 0; i < 6; i++) k.tree(-w * 0.42 + i * w * 0.16, d * 0.3, 0.55, 'palm'); for (let i = 0; i < 12; i++) k.paint(DARK).cylinder(-w * 0.46 + i * w * 0.083, 0.06, d * 0.47, 0.35, 0.45, 0.8, 8); k.glow(0, d * 0.25, 34, 0.8);
};

const railway: Gen = (k) => {
  const { w, d, c1, c2, c3, h } = k, m = k.m, freight = k.t?.transit === 'freight_station', metro = k.t?.transit === 'metro_station'; const track = (z: number, y = 0.12): void => { m.color([120, 112, 100]).mat(MAT.Track).quad(-w / 2, y, z + 1.6, w / 2, y, z + 1.6, w / 2, y, z - 1.6, -w / 2, y, z - 1.6, 0, 1, 0, w, 1); }; const train = (z: number, c: RGB, n: number, y = 0.3): void => { for (let i = 0; i < n; i++) { const x = -((n - 1) * 10.4) + i * 20.8; k.paint(c).box(x, y + 0.7, z, 20, 2.9, 2.9); m.color([70, 90, 104]).mat(MAT.Glass).box(x, y + 2, z, 18.4, 0.9, 2.96); k.paint([200, 204, 206]).box(x, y + 3.6, z, 19.4, 0.3, 2.5); } };
  if (metro) { for (const s of [-1, 1]) { k.paint(CONCRETE).box(s * w * 0.3, 0, 0, 1.6, 6, d * 0.5); } k.slab(0, 0, w * 0.98, d * 0.9, 6, 0.8, CONCRETE); track(-d * 0.14, 6.9); track(d * 0.14, 6.9); k.vault(0, 0, w * 0.96, d * 0.94, 7.4, 6.4, true, c1, MAT.Glass, 14); train(d * 0.14, WHITE, 1, 6.9); k.sign(0, 4.6, d * 0.46, w * 0.3, 1.2, [220, 40, 50]); k.walls(-w * 0.3, d * 0.32, 7, 4, 0, 1, 6, WIN.Shop, c2, 3); k.glow(0, 0, 20, 0.9); return; }
  const n = freight ? 4 : 3, bz = freight ? -d * 0.3 : -d * 0.36; for (let i = 0; i < n; i++) { const z = bz + i * 6.6; track(z); if (!freight && i < n - 1) { k.slab(0, z + 3.3, w * 0.94, 3.2, 0, 1, [190, 184, 172]); k.fine(1, () => { for (let q = 0; q < 7; q++) k.paint(c3).box(-w * 0.4 + q * w * 0.133, 1, z + 3.3, 0.25, 3.4, 0.25); }); k.slab(0, z + 3.3, w * 0.86, 3.8, 4.4, 0.25, c3); } } train(bz, [40, 80, 150], Math.min(3, Math.floor(w / 22)));
  if (freight) { k.containerStack(0, d * 0.18, Math.floor((w * 0.8) / 12.6), 3, 3); gantryCrane(k, -w * 0.1, 0, d * 0.7, 13); k.walls(w * 0.38, d * 0.36, w * 0.18, d * 0.18, 0, 1, 7, WIN.Corrugated, c1, 4); k.gable(w * 0.38, d * 0.36, w * 0.18, d * 0.18, 7, 2, true, c2, c1, 0.4, MAT.Metal); train(bz + 6.6, [120, 64, 44], 2); return; }
  const z = d * 0.2, bd = d * 0.36; k.walls(0, z, w * 0.82, bd, 0, 2, h * 0.42, WIN.Arched, c1, 3.6); k.flatRoof(0, z, w * 0.82, bd, h * 0.84, c2, 1); k.bands(0, z, w * 0.82, bd, 0, 2, h * 0.42, c2, 1, 0.3, 0.4); k.walls(0, z + 1, w * 0.17, bd + 2, 0, 1, h * 1.2, WIN.None, c1); k.m.color([252, 246, 222]).mat(MAT.Sign).box(0, h * 0.88, z + bd / 2 + 2.05, 3, 3, 0.12); k.hip(0, z + 1, w * 0.17, bd + 2, h * 1.2, 4, TILE_RED, 0.5, 1); for (const s of [-1, 1]) { k.walls(s * w * 0.37, z, w * 0.08, bd + 1.4, 0, 3, h * 0.36, WIN.Arched, c2, 2.8); k.paint(c3).onion(s * w * 0.37, h * 1.08, z, w * 0.04, 14); } k.slab(0, z + bd / 2 + 2.4, w * 0.4, 4.4, 4.4, 0.4, c2); k.sign(0, 4.8, z + bd / 2 + 4.5, w * 0.2, 1.1, [240, 190, 50]); k.glow(0, z + bd / 2 + 5, 24, 0.9); for (const s of [-1, 1]) k.tree(s * w * 0.46, d * 0.42, 0.5, 'neem');
};
const bus = (k: Kit, x: number, z: number, c: RGB, along = false): void => { const a = along ? 11 : 2.5, b = along ? 2.5 : 11; k.paint(c).box(x, 0.45, z, a, 2.6, b); k.m.color([70, 90, 104]).mat(MAT.Glass).box(x, 1.6, z, a + 0.05, 0.9, b * 0.94); k.paint(WHITE).box(x, 3.05, z, a * 0.9, 0.12, b * 0.94); };
const busTerminal: Gen = (k) => { const { w, d, c1, c2, c3 } = k; k.walls(0, -d * 0.34, w * 0.84, d * 0.2, 0, 2, 3.9, WIN.Curtain, mixRgb(c1, [100, 130, 150], 0.4), 3.2); k.flatRoof(0, -d * 0.34, w * 0.84, d * 0.2, 7.8, WHITE, 0.8); const n = Math.floor((w * 0.86) / 6.4); for (let i = 0; i < n; i++) { const x = (i - (n - 1) / 2) * 6.4; if (i % 2 === 0) { k.paint(WHITE).cylinder(x + 3.2, 0, -d * 0.06, 0.25, 0.25, 5.4, 8, false); k.paint(WHITE).cylinder(x + 3.2, 0, d * 0.14, 0.25, 0.25, 5.4, 8, false); } if (k.chance(0.66)) bus(k, x, d * 0.04, k.pick<RGB>([[206, 52, 44], [40, 120, 80], [240, 170, 40], [50, 90, 160]])); } for (let i = 0; i < Math.ceil(n / 2); i++) k.vault((i - (Math.ceil(n / 2) - 1) / 2) * 12.8, d * 0.04, 12.6, d * 0.34, 5.4, 1.8, false, i % 2 ? c1 : WHITE, MAT.Paint, 8); k.sign(0, 5.4, -d * 0.24 + 0.2, w * 0.24, 1.4, c3); k.pathway(0, d * 0.42, w * 0.9, 3); for (let i = 0; i < 6; i++) k.tree(-w * 0.42 + i * w * 0.168, d * 0.45, 0.4); k.glow(0, 0, w * 0.45, 0.8); void c2; };
const depot: Gen = (k) => { const { w, d, c1, c2, c3 } = k, H = 7, bd = d * 0.46, z = -d * 0.22, n = Math.max(2, Math.round((w * 0.9) / 12)); k.walls(0, z, w * 0.9, bd, 0, 1, H, WIN.Corrugated, c1, 4); for (let i = 0; i < n; i++) { const x = -w * 0.45 + (w * 0.9 * (i + 0.5)) / n; k.vault(x, z, (w * 0.9) / n, bd, H, 2.6, false, i % 2 ? c2 : WHITE); k.m.color(DARK).mat(MAT.Facade, WIN.Garage, 40, 40).box(x, 0, z + bd / 2 + 0.06, ((w * 0.9) / n) * 0.72, 5, 0.12); } const taxi = k.t?.transit === 'taxi_depot', rail = k.t?.transit === 'metro_depot' || k.t?.transit === 'tram_depot'; if (taxi) k.parkingBays(0, d * 0.3, w * 0.9, 16, 0.8); else for (let i = 0; i < n; i++) { const x = -w * 0.45 + (w * 0.9 * (i + 0.5)) / n; if (rail) { k.m.color([120, 112, 100]).mat(MAT.Track).quad(x - 1.6, 0.12, z + bd / 2, x - 1.6, 0.12, d * 0.48, x + 1.6, 0.12, d * 0.48, x + 1.6, 0.12, z + bd / 2, 0, 1, 0, d * 0.4, 1); if (k.chance(0.6)) { k.paint(i % 2 ? WHITE : c3).box(x, 0.6, d * 0.24, 2.8, 3, d * 0.34); k.m.color([70, 90, 104]).mat(MAT.Glass).box(x, 2, d * 0.24, 2.86, 0.9, d * 0.32); } } else if (k.chance(0.75)) bus(k, x, d * 0.28, k.pick<RGB>([[206, 52, 44], [40, 120, 80], [240, 170, 40]])); } k.sign(0, H - 1.5, z + bd / 2 + 0.2, w * 0.24, 1.2, c3); k.glow(0, d * 0.2, 26, 0.6); };
const shelter: Gen = (k) => { const { w, d, c1, c3 } = k; const L = w * 0.86; k.slab(0, -d * 0.1, L + 0.6, Math.min(3, d * 0.8), 2.7, 0.16, c1); for (const s of [-1, 0, 1]) k.paint(DARK).box(s * L * 0.47, 0, -d * 0.3, 0.12, 2.7, 0.12); k.m.color([150, 190, 200]).mat(MAT.Glass).box(0, 0.4, -d * 0.34, L, 2, 0.06); k.m.color([160, 110, 70]).mat(MAT.Wood).box(0, 0.45, -d * 0.2, L * 0.7, 0.08, 0.45); k.m.color([250, 246, 230]).mat(MAT.Sign).box(L * 0.42, 0.5, -d * 0.1, 0.12, 1.7, 1.1); k.sign(0, 2.86, -d * 0.1 + Math.min(1.5, d * 0.4), L * 0.4, 0.45, c3, 0.1); if (k.t?.transit === 'taxi_stand') for (let i = 0; i < 4; i++) k.prop('parkedcar', -w * 0.36 + i * w * 0.24, d * 0.24, 0.95, 0, [246, 196, 40], 0.1, 40); k.glow(0, 1, 8, 0.7); };
const parkingLot: Gen = (k) => { k.parkingBays(0, 0, k.w * 0.94, k.d * 0.94, 0.62); for (const s of [-1, 1]) { k.prop('lamp2', s * k.w * 0.28, 0, 0.8); k.light(s * k.w * 0.28, 6.6, 0, 1.4, [255, 220, 170], 0.8); k.glow(s * k.w * 0.28, 0, 17, 0.6); k.tree(s * k.w * 0.46, k.d * 0.46, 0.4); } };
const parkingDeck: Gen = (k) => { const { w, d, floors, c1, c2, c3, h } = k, fh = h / floors, bw = w * 0.92, bd = d * 0.9; for (let f = 0; f <= floors; f++) { k.slab(0, 0, bw, bd, f * fh, 0.35, CONCRETE); if (f) k.parapet(0, 0, bw, bd, f * fh + 0.35, 1, f % 2 ? c1 : c2, 0.2); if (f < floors) k.m.color([34, 35, 38]).mat(MAT.Paint).box(0, f * fh, 0, bw * 0.9, fh, bd * 0.86, false); } for (let i = 0; i <= 6; i++) for (const s of [-1, 1]) k.paint(CONCRETE).box(-bw * 0.49 + (i * bw * 0.98) / 6, 0, s * bd * 0.485, 0.6, h, 0.6); k.walls(-bw * 0.4, bd * 0.42, 5, 5, 0, floors + 1, fh, WIN.Curtain, c3, 2.4); k.roof(-bw * 0.4, bd * 0.42, 5, 5, h + fh); k.fine(1, () => { for (let i = 0; i < 10; i++) k.prop('parkedcar', -bw * 0.38 + (i % 5) * bw * 0.19, i < 5 ? -bd * 0.32 : bd * 0.1, 1, 0, k.pick<RGB>([WHITE, [60, 64, 70], [170, 40, 40], [40, 80, 140]]), h + 0.4, 40); }); k.sign(bw * 0.2, h * 0.6, bd / 2 + 0.2, 4, 4, [40, 100, 200]); };

const GEN: Record<string, Gen> = {
  house, rowhouse, shop, midrise, tower, township, arcology, spire, bigBox, palace, civic, cinema, convention, hospital, school, university, fireStation, prison,
  temple, pagoda, clockTower, monument, observatory, stadium, arena, courts, aquatics, park, themePark, zoo, expo, spaceCentre, factory, warehouse, containerYard, silos,
  thermal, substation, nuclear, solar, wind, hydro, waterTower, waterPlant, landfill, airport, port, railway, busTerminal, depot, shelter, parkingLot, parkingDeck,
};

/* ================================================================== */
/* Construction                                                        */
/* ================================================================== */

const construction: Gen = (k) => {
  const { w, d, h, floors } = k, p = clamp(k.b.constructionProgress || 0, 0, 1), fh = Math.max(2.6, h / floors), bw = w * 0.84, bd = d * 0.8, built = Math.max(0, Math.min(floors, Math.floor(p * 1.15 * floors))), nx = clamp(Math.round(bw / 6) + 1, 2, 12), nz = clamp(Math.round(bd / 6) + 1, 2, 12), top = built * fh;
  k.m.color([124, 92, 62]).mat(MAT.RoofFlat).plate(0, 0.08, 0, bw + 1.5, bd + 1.5); k.slab(0, 0, bw, bd, 0.05, 0.3, CONCRETE); const tall = Math.min(built + 1, floors);
  for (let f = 1; f <= built; f++) k.slab(0, 0, bw, bd, f * fh - 0.3, 0.3, CONCRETE); for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) if (i === 0 || j === 0 || i === nx - 1 || j === nz - 1) k.paint(scaleRgb(CONCRETE, 0.92)).box(-bw * 0.48 + (i * bw * 0.96) / (nx - 1), 0, -bd * 0.48 + (j * bd * 0.96) / (nz - 1), 0.55, tall * fh - 0.4, 0.55); if (p > 0.45) { const cl = Math.max(1, Math.floor((p - 0.4) * 1.5 * floors)); k.walls(0, 0, bw + 0.1, bd + 0.1, 0.35, Math.min(cl, built), fh, WIN.Punched, mixRgb(k.c1, CONCRETE, 0.45), 3.2); }
  // scaffold with green safety mesh
  k.fine(1, () => { const H = Math.min(h, top + fh); for (const s of [-1, 1]) for (let x = -bw / 2 - 1.2; x <= bw / 2 + 1.3; x += 3) k.paint([186, 150, 70]).box(x, 0, s * (bd / 2 + 1.3), 0.12, H, 0.12); for (let y = 2; y < H; y += 2.2) for (const s of [-1, 1]) { k.m.color([166, 126, 76]).mat(MAT.Wood).box(0, y, s * (bd / 2 + 0.95), bw + 2.6, 0.1, 0.9); } if (H > 4) k.paint([64, 134, 92]).box(bw / 2 + 0.8, H * 0.35, 0, 0.06, H * 0.65, bd * 0.96); k.fence(w, d, 2.1, [58, 112, 158], 5); for (let i = 0; i < 4; i++) k.paint(k.pick<RGB>([[176, 96, 66], [190, 180, 160], [120, 120, 122]])).box(-w * 0.36 + i * 3, 0.1, d * 0.45, 2.2, 1, 1.4); });
  if (h > 12 || w > 34) { const cx = bw / 2 + 0.6, cz = -bd / 2 - 0.6, H = Math.max(top + 12, h * 0.6 + 10), y: RGB = [240, 178, 40], j = Math.max(18, w * 0.7); k.paint(y); for (const a of [-0.7, 0.7]) for (const b of [-0.7, 0.7]) k.m.box(cx + a, 0, cz + b, 0.22, H, 0.22); k.fine(1, () => { for (let q = 0; q < H - 2; q += 2.4) k.paint(y).beam(cx - 0.7, q, cz + 0.7, cx + 0.7, q + 2.4, cz + 0.7, 0.12).beam(cx - 0.7, q + 2.4, cz - 0.7, cx + 0.7, q, cz - 0.7, 0.12); }); k.paint(y).box(cx - j * 0.5 + 5, H, cz, j + 10, 0.9, 0.9, true, true).beam(cx, H + 6, cz, cx - j * 0.85, H + 0.9, cz, 0.12).beam(cx, H + 6, cz, cx + 8, H + 0.9, cz, 0.12).box(cx, H, cz, 0.8, 6.2, 0.8); k.paint(CONCRETE).box(cx + 8.4, H - 2, cz, 2.4, 2.4, 1.6, true, true); k.m.color([130, 170, 190]).mat(MAT.Glass).box(cx - 1.2, H - 2, cz + 1, 1.6, 2, 1.6); k.paint(DARK).box(cx - j * 0.6, top + 3, cz, 0.08, H - top - 3, 0.08); k.m.color([255, 40, 30]).mat(MAT.Beacon).box(cx, H + 6.2, cz, 0.5, 0.6, 0.5); }
};

/* ================================================================== */

const LAWN = new Set(['house', 'park', 'zoo', 'courts', 'themePark', 'township', 'university', 'school', 'wind', 'solar', 'waterPlant', 'waterTower', 'airport']);
const YARD = new Set(['factory', 'warehouse', 'containerYard', 'thermal', 'depot', 'busTerminal', 'port', 'silos', 'landfill', 'parkingLot']);

/** Append one building to the mesh builder. Returns the archetype used. */
export function buildBuilding(m: MeshBuilder, input: BuildInput, out: BuildingSinks, slot: number): string {
  const { building: b, template: t } = input;
  const k = new Kit(m, b, t, input.baseY, input.detail, out, input.seed);
  const kind = archetype(t, b);
  m.origin(b.x, input.baseY, b.z, b.rotation).ids(slot, input.seed & 0xffff);
  m.detail = false;
  if (b.status === 'construction') {
    k.lot(input.foundation, 'dirt', [150, 126, 98]);
    construction(k);
  } else {
    k.lot(input.foundation, k.id === 'riverfront_plaza' ? 'pave' : LAWN.has(kind) ? 'lawn' : YARD.has(kind) ? 'asphalt' : 'pave', kind === 'house' && b.style === 'indian' ? [182, 160, 134] : PAVE);
    (GEN[kind] ?? shop)(k);
    modules(k);
  }
  m.detail = false;
  m.origin(0, 0, 0, 0).ids(0, 0);
  return kind;
}

function modules(k: Kit): void {
  const mods = k.b.modules ?? [], y = k.h + 0.4, w = k.w * 0.5, d = k.d * 0.4;
  if (mods.includes('solar')) k.solarRoof(0, -k.d * 0.06, w, d, y);
  if (mods.includes('rooftop') || mods.includes('garden')) {
    if (mods.includes('garden')) { for (let i = 0; i < 5; i++) k.prop('flowerbed', -k.w * 0.4 + i * k.w * 0.2, k.d * 0.46, 0.7); k.tree(-k.w * 0.46, k.d * 0.46, 0.45); k.tree(k.w * 0.46, k.d * 0.46, 0.45); }
    if (mods.includes('rooftop')) { k.m.color([90, 140, 60]).mat(MAT.Lawn).box(0, y - 0.2, -k.d * 0.06, w, 0.4, d); k.fine(1, () => { for (let i = 0; i < 6; i++) k.m.color([78, 128, 56]).mat(MAT.Foliage).blob(k.range(-0.5, 0.5) * w, y + 0.9, -k.d * 0.06 + k.range(-0.5, 0.5) * d, 1, 0.9, 1, 8, 5, 0.3, i); }); }
  }
  if (mods.includes('parking')) k.parkingBays(0, k.d * 0.46, k.w * 0.8, 5.2, 0.7);
}
