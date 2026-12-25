import { sampleHeight, terrainAt } from '../world/terrain';
import { ROAD_TYPES, nearestRoadPoint, estimateRoadCost } from '../world/roads';
import { BUILDING_CATALOG, templatesForCategory } from '../world/catalog';
import { placeBuildingInState } from '../world/buildings';
import { assignBuildingsToDistrict, createDistrictInState, recomputeDistrictStats } from '../world/districts';
import { TERRAIN_RES, type GameState, type RoadTypeDef, type Vec2 } from '../core/types';
import { sampleRoadPath, sampleSpline } from '../core/geometry';
import { zoneCode } from '../core/zones';

function chooseRoad(pred: (r: RoadTypeDef) => boolean): RoadTypeDef {
  const found = ROAD_TYPES.find(pred);
  if (found) return found;
  return ROAD_TYPES[0];
}

/** Gently flatten a circular starter pad near the world origin so the starter town is buildable. */
function flattenStarterPad(state: GameState, radius = 520): void {
  const t = state.terrain;
  const res = TERRAIN_RES;
  const padHeight = Math.max(sampleHeight(t, 0, 0), t.waterLevel + 4.5);
  const half = 2500;
  for (let iz = 0; iz < res; iz++) {
    const z = -half + (iz / (res - 1)) * 5000;
    for (let ix = 0; ix < res; ix++) {
      const x = -half + (ix / (res - 1)) * 5000;
      const d = Math.hypot(x, z);
      if (d >= radius) continue;
      const k = 1 - Math.min(1, Math.max(0, (d - radius * 0.62) / (radius * 0.38)));
      const w = k * k * (3 - 2 * k);
      const i = iz * res + ix;
      t.heights[i] = t.heights[i] * (1 - w) + padHeight * w;
      if (t.heights[i] > t.waterLevel + 0.6) t.materials[i] = 0; // grass
    }
  }
  t.revision++;
  state.revisions.terrain++;
}

/**
 * From-Scratch mode: nothing is built. We only gently level a modest pad of land at the map centre
 * (above the waterline) so the player has somewhere sensible to start.
 */
export function prepareEmptyLand(state: GameState): void {
  flattenStarterPad(state, 380);
}

function addRoad(state: GameState, type: RoadTypeDef, points: Vec2[], name?: string, extra?: Partial<{ elevation: 'ground' | 'bridge' | 'tunnel'; heightOffset: number; hasParking: boolean; trees: boolean; streetlights: boolean }>): void {
  const n = state.roads.length + 1;
  const road = {
    id: `road_${n}`,
    typeId: type.id,
    points: points.map((p) => ({ x: p.x, z: p.z })),
    elevation: extra?.elevation ?? ('ground' as const),
    heightOffset: extra?.heightOffset ?? (extra?.elevation === 'bridge' ? 8 : extra?.elevation === 'tunnel' ? 8 : 0),
    name: name ?? `${type.name} ${n}`,
    streetlights: true,
    trees: extra?.trees ?? type.category === 'residential',
    builtAtDay: 0,
    ...('hasParking' in (extra ?? {}) ? { hasParking: extra?.hasParking } : {}),
  };
  state.roads.push(road);
}

function pickTemplates(category: string, filter: (t: (typeof BUILDING_CATALOG)[number]) => boolean, maxPop: number) {
  let list = templatesForCategory(category as never).filter(filter);
  let unlocked = list.filter((t) => (t.unlockPop ?? 0) <= maxPop);
  if (!unlocked.length) unlocked = list.slice().sort((a, b) => (a.unlockPop ?? 0) - (b.unlockPop ?? 0)).slice(0, 2);
  return unlocked;
}

function lower(t: { name: string; id: string; tags?: string[] }): string {
  return `${t.name} ${t.id} ${(t.tags ?? []).join(' ')}`.toLowerCase();
}

function serviceKind(t: (typeof BUILDING_CATALOG)[number], kind: string): boolean {
  return !!t.services?.some((s) => s.kind === kind);
}

function place(state: GameState, templateId: string, x: number, z: number, rotation: number, opts: { module?: boolean } = {}): boolean {
  const res = placeBuildingInState(state, templateId, x, z, rotation, { instant: true, rotation, bypassChecks: true } as never);
  if (!res.ok) return false;
  const b = res.building;
  const tpl = BUILDING_CATALOG.find((t) => t.id === templateId);
  if (tpl?.housing) b.occupancy = Math.round(tpl.housing * 0.84);
  if (tpl?.jobs) b.jobsFilled = Math.round(tpl.jobs * 0.8);
  return true;
}

function tryRow(state: GameState, templates: (typeof BUILDING_CATALOG)[number][], x0: number, x1: number, z: number, rotation = 0, gap = 7, maxCount = 99): number {
  if (!templates.length) return 0;
  let cursor = x0;
  let count = 0;
  let i = 0;
  let guard = 0;
  while (cursor < x1 - 8 && count < maxCount && guard++ < 80) {
    const tpl = templates[i % templates.length];
    const w = rotation % Math.PI === 0 ? tpl.width : tpl.depth;
    const d = rotation % Math.PI === 0 ? tpl.depth : tpl.width;
    if (cursor + w > x1) {
      i++;
      if (i > templates.length * 2) break;
      if (cursor > x1 - 10) break;
    }
    const cx = cursor + w / 2;
    p: for (let attempt = 0; attempt < 4; attempt++) {
      const cz = z + (attempt === 0 ? 0 : attempt % 2 === 0 ? d + 5 : -d - 5);
      if (place(state, tpl.id, cx, cz, rotation)) {
        cursor += w + gap;
        count++;
        i++;
        break p;
      }
      if (attempt === 3) {
        cursor += 5;
        i++;
      }
    }
  }
  return count;
}

function fillZoneRect(state: GameState, x0: number, x1: number, z0: number, z1: number, zone: Parameters<typeof zoneCode>[0]): void {
  const code = zoneCode(zone);
  if (!code) return;
  const half = 2500;
  const cx0 = Math.max(0, Math.floor((x0 + half) / 10));
  const cx1 = Math.min(499, Math.floor((x1 + half) / 10));
  const cz0 = Math.max(0, Math.floor((z0 + half) / 10));
  const cz1 = Math.min(499, Math.floor((z1 + half) / 10));
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) state.zones.cells[cz * 500 + cx] = code;
  }
}

function addStop(state: GameState, name: string, x: number, z: number): string | null {
  const near = nearestRoadPoint(state, x, z, 45);
  if (!near) return null;
  const id = `stop_${state.transport.stops.length + 1}`;
  state.transport.stops.push({ id, name, x: near.x, z: near.z, mode: 'bus', roadId: near.roadId });
  return id;
}

/**
 * Builds a small, functioning starter town (roads, buildings, zoning, districts,
 * parks, bus loop) so the first playable is immediately alive. Deterministic.
 */
export function buildStarterCity(state: GameState): void {
  flattenStarterPad(state);

  const mainAve = chooseRoad((r) => r.laneCount === 6 && r.medianWidth > 0) ?? chooseRoad((r) => r.laneCount === 6);
  const crossAve = chooseRoad((r) => r.laneCount === 4 && r.category === 'medium' && r.medianWidth >= 0) ?? chooseRoad((r) => r.laneCount === 4);
  const street = chooseRoad((r) => r.laneCount === 2 && r.category === 'residential');
  const narrow = chooseRoad((r) => r.laneCount === 2 && r.category === 'residential' && r.id !== street.id) ?? street;
  const highway = chooseRoad((r) => r.category === 'highway' && r.laneCount === 4) ?? chooseRoad((r) => r.laneCount === 4);

  // --- Road network: boulevard grid + curved approach + highway spur -------------------------------
  addRoad(state, mainAve, [{ x: 0, z: -390 }, { x: 0, z: 0 }, { x: 0, z: 390 }], 'Rajpath Avenue');
  addRoad(state, crossAve, [{ x: -450, z: -70 }, { x: 0, z: -70 }, { x: 450, z: -70 }], 'Janpath');
  addRoad(state, crossAve, [{ x: -450, z: 70 }, { x: 0, z: 70 }, { x: 450, z: 70 }], 'M.G. Marg');
  addRoad(state, street, [{ x: -450, z: -210 }, { x: 450, z: -210 }], 'Lodhi Road');
  addRoad(state, street, [{ x: -450, z: 210 }, { x: 450, z: 210 }], 'Lajpat Road');
  for (const x of [-340, 170, 340]) {
    addRoad(state, x === 170 ? crossAve : street, [{ x, z: -390 }, { x, z: 0 }, { x, z: 390 }], x === 170 ? 'Nehru Road' : x === 340 ? 'Outer Ring Road' : 'Patel Road');
  }
  addRoad(state, street, [{ x: -170, z: -390 }, { x: -170, z: 0 }, { x: -170, z: 390 }], 'Gandhi Road');
  // Curved residential loop on the west edge for visual variety.
  addRoad(state, street, [{ x: -450, z: -70 }, { x: -560, z: -20 }, { x: -600, z: 110 }, { x: -450, z: 210 }], 'Ridge Loop', { trees: true });
  // S-curved highway spur joining the top-west grid corner.
  addRoad(state, highway, [{ x: -1750, z: -1050 }, { x: -1180, z: -840 }, { x: -760, z: -720 }, { x: -450, z: -480 }, { x: -340, z: -390 }], 'NH-48 Spur', { trees: false });

  // --- Zoning fill (blocks between roads) ---------------------------------------------------------
  fillZoneRect(state, -335, -178, -205, -78, 'res_medium');
  fillZoneRect(state, -165, -12, -205, -78, 'res_affordable');
  fillZoneRect(state, 12, 160, -205, -78, 'com_small');
  fillZoneRect(state, 180, 332, -205, -78, 'spec_government');
  fillZoneRect(state, -335, -178, -58, 58, 'res_high');
  fillZoneRect(state, -162, -12, -58, 58, 'res_mixed');
  fillZoneRect(state, 12, 160, -58, 58, 'com_business');
  fillZoneRect(state, 180, 332, -58, 58, 'spec_university');
  fillZoneRect(state, -335, -178, 82, 205, 'res_suburban');
  fillZoneRect(state, -165, -12, 82, 205, 'res_low');
  fillZoneRect(state, 12, 160, 82, 205, 'com_hotel');
  fillZoneRect(state, 180, 332, 82, 205, 'ind_general');
  state.zones.revision++;
  state.revisions.zones++;

  // --- Building catalogue selections --------------------------------------------------------------
  const maxPop = 6500;
  const resLow = pickTemplates('residential', (t) => (t.housing ?? 0) >= 1 && (t.housing ?? 0) <= 14 && t.width <= 26 && t.depth <= 24, maxPop);
  const resLowIntl = pickTemplates('residential', (t) => (t.housing ?? 0) >= 1 && (t.housing ?? 0) <= 14 && t.width <= 30 && t.depth <= 26 && !lower(t).includes('indian'), maxPop);
  const resMed = pickTemplates('residential', (t) => (t.housing ?? 0) > 14 && (t.housing ?? 0) <= 110 && t.floors <= 12, maxPop);
  const resHigh = pickTemplates('residential', (t) => (t.housing ?? 0) > 110 && t.width <= 44 && t.depth <= 40, maxPop);
  const resAff = pickTemplates('residential', (t) => lower(t).includes('affordable') || lower(t).includes('housing') || lower(t).includes('colony') || lower(t).includes('chawl'), maxPop);
  const resSub = pickTemplates('residential', (t) => lower(t).includes('suburban') || lower(t).includes('villa') || lower(t).includes('bungalow') || lower(t).includes('townhouse') || ((t.housing ?? 0) <= 10 && t.depth <= 22), maxPop);
  const shops = pickTemplates('commercial', (t) => (t.jobs ?? 0) <= 30 && t.style !== 'futuristic' && t.width <= 38, maxPop);
  const eateries = pickTemplates('commercial', (t) => lower(t).includes('restaurant') || lower(t).includes('cafe') || lower(t).includes('chai') || lower(t).includes('dhaba') || lower(t).includes('food') || lower(t).includes('bakery'), maxPop);
  const offices = pickTemplates('commercial', (t) => (t.jobs ?? 0) > 35 && t.floors >= 5 && t.width <= 46 && t.depth <= 40, maxPop);
  const hotel = pickTemplates('commercial', (t) => !!t.hotelRooms || lower(t).includes('hotel') || lower(t).includes('resort'), maxPop)[0];
  const mall = pickTemplates('commercial', (t) => t.width <= 48 && t.depth <= 42 && (t.jobs ?? 0) > 20, maxPop).slice(0, 3);
  const industrial = pickTemplates('industrial', (t) => t.width <= 55 && t.depth <= 45 && (t.pollution ?? 0) <= 70, maxPop);
  const warehouse = pickTemplates('industrial', (t) => lower(t).includes('warehouse') || lower(t).includes('logistic') || lower(t).includes('godown') || lower(t).includes('depot'), maxPop);
  const clinics = pickTemplates('healthcare', (t) => serviceKind(t, 'health') && t.width <= 42, maxPop).slice().sort((a, b) => a.cost - b.cost);
  const schools = pickTemplates('education', (t) => t.width <= 48 && t.depth <= 42, maxPop).slice().sort((a, b) => a.cost - b.cost);
  const police = pickTemplates('safety', (t) => serviceKind(t, 'police') && !lower(t).includes('prison') && !lower(t).includes('court'), maxPop).slice().sort((a, b) => a.cost - b.cost);
  const fire = pickTemplates('safety', (t) => serviceKind(t, 'fire') && !lower(t).includes('disaster') && t.width <= 44, maxPop).slice().sort((a, b) => a.cost - b.cost);
  const gov = pickTemplates('government', (t) => t.width <= 46 && t.depth <= 42, maxPop).slice().sort((a, b) => a.cost - b.cost);
  const parkT = pickTemplates('tourism', (t) => lower(t).includes('park') || lower(t).includes('garden') || (t.attractiveness ?? 0) > 0, maxPop).slice().sort((a, b) => a.cost - b.cost);
  const allTemplates = BUILDING_CATALOG.filter((t) => (t.unlockPop ?? 0) <= maxPop);

  // --- Residential blocks ------------------------------------------------------------------------
  if (resMed.length) tryRow(state, resMed.slice(0, 4), -328, -190, -186, 0, 8, 4);
  if (resAff.length) tryRow(state, resAff.slice(0, 4), -162, -22, -186, 0, 8, 3);
  if (resMed.length) tryRow(state, resMed.slice(1, 5), -328, -190, -92, 0, 8, 3);
  if (resLow.length) tryRow(state, resLow.slice(0, 5), -162, -22, -92, 0, 6, 4);
  if (resHigh.length) tryRow(state, resHigh.slice(0, 4), -326, -190, -46, 0, 9, 3);
  if (resAff.length) tryRow(state, resAff.slice(0, 3), -162, -22, -46, 0, 8, 2);
  if (resSub.length) tryRow(state, resSub.slice(0, 6), -328, -188, 92, 0, 6, 3);
  if (resLow.length) tryRow(state, resLowIntl.length ? resLowIntl.slice(0, 6) : resLow.slice(0, 6), -328, -188, 190, 0, 6, 3);
  if (resLow.length) tryRow(state, resLow.slice(0, 5), -162, -22, 94, 0, 6, 4);
  if (resMed.length) tryRow(state, resMed.slice(0, 3), -162, -24, 186, 0, 8, 3);

  // --- Commercial along Janpath and the CBD ------------------------------------------------------
  if (shops.length) tryRow(state, shops.slice(0, 6), 22, 160, -186, 0, 6, 4);
  if (eateries.length) tryRow(state, eateries.slice(0, 5), 22, 160, -94, 0, 6, 4);
  if (offices.length) tryRow(state, offices.slice(0, 5), 24, 160, -46, 0, 10, 2);
  if (mall.length) tryRow(state, mall, 24, 158, 42, 0, 12, 1);
  if (hotel) place(state, hotel.id, 78, 88, 0);
  if (shops.length) tryRow(state, shops.slice(0, 4), 24, 112, 156, 0, 8, 2);
  if (offices.length) {
    // Towers facing Rajpath Avenue, rotated to face the boulevard.
    let z = -160;
    for (let i = 0; i < Math.min(3, offices.length); i++) {
      const t = offices[(i + 1) % offices.length];
      place(state, t.id, 35 + i * 4, z + (t.depth / 2), Math.PI / 2);
      z += t.depth + 12;
    }
  }

  // --- Civic / education / health cluster in north-east -------------------------------------------
  let cx = 190;
  if (schools[0] && place(state, schools[0].id, 215, -150, 0)) cx = 270;
  if (schools[1] && place(state, schools[1].id, 200, -82, 0)) cx = 280;
  if (clinics[0] && place(state, clinics[0].id, 228, -190 - 0, 0)) cx = 300;
  if (police[0]) place(state, police[0].id, 194, -120, 0);
  if (fire[0]) {
    const fz = -88;
    place(state, fire[0].id, 286, fz - 20, 0);
  }
  if (clinics[0]) {
    // A small clinic near the central neighbourhood too.
    place(state, clinics[0].id, 140, -132, 0);
  }
  if (gov[0]) place(state, gov[0].id, 250, -38, 0);
  if (gov[1] ?? gov[0]) place(state, (gov[1] ?? gov[0]).id, 120, 26, 0);
  if (schools[2] ?? schools[0]) place(state, (schools[2] ?? schools[0]).id, 245, 22, 0);
  if (parkT[0]) place(state, parkT[0].id, -86, -118, 0);
  if (parkT[1] ?? parkT[0]) place(state, (parkT[1] ?? parkT[0]).id, 292, 28, 0);

  // --- Industrial estate in south-east -----------------------------------------------------------
  if (warehouse.length) tryRow(state, warehouse.slice(0, 4), 186, 334, 94, 0, 9, 2);
  if (industrial.length) tryRow(state, industrial.slice(0, 4), 186, 334, 192, 0, 12, 2);

  // --- Utilities outside the grid, beside the outer ring road -------------------------------------
  const powerTemplates = templatesForCategory('utility').filter((t) => (t.powerOutput ?? 0) > 0).sort((a, b) => a.cost - b.cost);
  const waterTemplates = templatesForCategory('utility').filter((t) => (t.waterOutput ?? 0) > 0).sort((a, b) => a.cost - b.cost);
  const sewageTemplates = templatesForCategory('utility').filter((t) => (t.sewageCapacity ?? 0) > 0).sort((a, b) => a.cost - b.cost);
  const greenPower = powerTemplates.find((t) => lower(t).includes('solar') || lower(t).includes('wind') || lower(t).includes('hydro'));
  const firmPower = powerTemplates.find((t) => !lower(t).includes('solar') && !lower(t).includes('wind') && !lower(t).includes('hydro') && !lower(t).includes('battery'));
  const wasteTemplates = templatesForCategory('utility').filter((t) => (t.wasteCapacity ?? 0) > 0 && (t.services?.some((sv) => sv.kind === 'waste') ?? false)).sort((a, b) => a.cost - b.cost);
  if (greenPower) place(state, greenPower.id, 250, 292, 0);
  // Firm capacity keeps the lights on at night and in cloudy weather; the solar yard is supplementary.
  if (firmPower) place(state, firmPower.id, 392, 300, 0);
  if (waterTemplates[0]) place(state, waterTemplates[0].id, 392, 250, 0);
  if (sewageTemplates[0]) place(state, sewageTemplates[0].id, 395, 350, 0);
  if (wasteTemplates[0]) place(state, wasteTemplates[0].id, 392, 372, 0);

  // --- Decorative greenery & street furniture -----------------------------------------------------
  const treeHeights = (x: number, z: number) => sampleHeight(state.terrain, x, z);
  const addDec = (kind: Parameters<typeof state.decorations.push>[0]['kind'], x: number, z: number, rot = 0, scale = 1) => {
    state.decorations.push({ id: `dec_${state.decorations.length + 1}`, kind, x, z, rotation: rot, scale });
  };
  // Central park (block between Gandhi Rd and Rajpath Ave, Janpath and M.G. Marg).
  addDec('fountain', -88, 0, 0, 1.15);
  addDec('statue', -62, -22, 0.4, 1.1);
  addDec('flowerbed', -104, 18, 0.3, 1);
  addDec('flowerbed', -104, -18, 1.2, 1);
  addDec('playground', -136, 40, 0.2, 1);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    addDec('tree_neem', -88 + Math.cos(a) * 34, Math.sin(a) * 26, i * 0.7, 0.9 + (i % 3) * 0.12);
  }
  for (const [bx, bz, rot] of [[-110, -8, 0], [-66, 8, Math.PI], [-110, 8, 0], [-66, -8, Math.PI], [-88, -26, Math.PI / 2], [-88, 26, -Math.PI / 2]] as const) addDec('bench', bx, bz, rot, 1);
  addDec('path', -88, -38, 0, 1);

  // Street trees and lamps along the main avenue & Janpath (on the sidewalks).
  for (let z = -360; z <= 360; z += 46) {
    if (Math.abs(z) < 26 || Math.abs(Math.abs(z) - 70) < 26 || Math.abs(Math.abs(z) - 210) < 20) continue;
    addDec('tree_neem', -15, z, z * 0.013, 0.9 + ((Math.abs(z) / 46) % 3) * 0.1);
    addDec('tree_neem', 15, z + 12, z * 0.017, 0.9 + ((Math.abs(z) / 46) % 2) * 0.14);
    addDec('streetlight', -11, z + 20, 0, 1);
    addDec('streetlight', 11, z + 20, Math.PI, 1);
  }
  for (let x = -430; x <= 430; x += 58) {
    if (Math.abs(x) < 24 || Math.abs(Math.abs(x) - 170) < 20 || Math.abs(Math.abs(x) - 340) < 20) continue;
    addDec('tree_oak', x, -84, x * 0.02, 0.85 + ((x / 58) % 3) * 0.12);
    addDec('tree_palm', x + 16, 84, -x * 0.03, 0.9 + ((x / 58) % 2) * 0.14);
    addDec('bench', x + 8, 82, Math.PI, 1);
  }
  state.decorations.push;
  state.revisions.decorations++;

  // --- Districts ---------------------------------------------------------------------------------
  const mkDistrict = (name: string, color: [number, number, number], points: Vec2[], taxOverrides: Record<string, number>) => {
    const r = createDistrictInState(state, name, color, points);
    if (r.ok) {
      Object.assign(r.district.taxOverrides, taxOverrides);
      return r.district;
    }
    return null;
  };
  const civil = mkDistrict('Civil Lines', [112, 190, 126], [{ x: -360, z: -225 }, { x: -172, z: -225 }, { x: -172, z: 225 }, { x: -360, z: 225 }], { residential: 8.5 });
  const cbd = mkDistrict('Central Business District', [92, 152, 232], [{ x: 8, z: -225 }, { x: 168, z: -225 }, { x: 168, z: 60 }, { x: 8, z: 60 }], { commercial: 11.5, income: 9, sales: 8 });
  const edu = mkDistrict('Vidya Nagar', [104, 176, 208], [{ x: 172, z: -225 }, { x: 350, z: -225 }, { x: 350, z: 62 }, { x: 172, z: 62 }], { residential: 8 });
  const ind = mkDistrict('Industrial Estate', [218, 160, 100], [{ x: 172, z: 70 }, { x: 355, z: 70 }, { x: 355, z: 225 }, { x: 172, z: 225 }], { industrial: 9.5, corporate: 11, land: 1 });
  void civil; void cbd; void edu; void ind;

  assignBuildingsToDistrict(state);
  recomputeDistrictStats(state);

  // --- Public transport: a real bus loop around the two avenues -----------------------------------
  const stopCoords: [string, number, number][] = [
    ['Patel Chowk', -300, -70], ['Gandhi Marg', -170, -70], ['Rajpath Central', 0, -70], ['Nehru Place', 170, -70],
    ['Outer Ring East', 330, -70], ['Ring Corner', 340, 0], ['M.G. Marg East', 310, 70], ['Nehru Marg South', 170, 70],
    ['Rajpath South', 0, 70], ['Gandhi Marg South', -170, 70], ['Patel Nagar', -310, 70], ['Ring Corner West', -340, 0],
  ];
  const stopIds: string[] = [];
  for (const [name, x, z] of stopCoords) {
    const id = addStop(state, name, x, z);
    if (id) stopIds.push(id);
  }
  if (stopIds.length >= 4) {
    state.transport.routes.push({
      id: 'route_1',
      name: 'City Loop 1',
      mode: 'bus',
      color: [232, 168, 64],
      stopIds,
      vehicleCount: 5,
      fare: 18,
      active: true,
      createdDay: 0,
    });
  }

  // Moderate construction/progression counters so the starter looks lived-in.
  state.revisions.roads++;
  state.revisions.buildings++;
  state.revisions.transport++;
  // Suppress unused imports lint noise (these helpers are used only by tooling).
  void terrainAt;
  void estimateRoadCost;
  void sampleRoadPath;
  void sampleSpline;
  void allTemplates;
}
