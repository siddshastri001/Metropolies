/**
 * Skyscraper design, metrics and placement validation (Expansion 01). OWNER: World agent.
 * Money in ₹ millions; power MW; water m³/day.
 */
import {
  SKYSCRAPER_CATEGORIES,
  type FootprintShape,
  type SkyscraperCategory,
  type SkyscraperMetrics,
  type SkyscraperSpec,
  type SkyscraperStyle,
} from '../core/infra';
import { dist2D } from '../core/geometry';
import type { Building, GameState } from '../core/types';
import { canPlaceBuilding, createBuildingRecord, isAdjacentToRoad } from './buildings';
import { getBuildingTemplate } from './catalog';
import { nearestRoadPoint, resolveRoadSpec } from './roads';
import { skyTemplate, skyTemplateId } from './skyscraperTemplate';

export const SKYSCRAPER_STYLES: SkyscraperStyle[] = ['indian', 'european', 'american', 'east_asian', 'contemporary', 'traditional', 'futuristic'];
export const MAX_SLENDERNESS = 12;

export function defaultSkyscraperSpec(category: SkyscraperCategory = 'commercial', style: SkyscraperStyle = 'contemporary'): SkyscraperSpec {
  const spec: SkyscraperSpec = {
    category, style, floors: 30, floorHeight: 3.6, basementFloors: 2, width: 40, depth: 40, footprint: 'rectangle', taper: 0, twist: 0,
    podiumFloors: 3, facade: 'glass_curtain', glassTint: [120, 170, 200], windowDensity: 0.7, roof: 'flat', balconies: false, entrances: 2,
    colour: [190, 200, 210], accent: [60, 80, 110], exteriorLighting: 'warm', signs: false, extras: [], elevators: 0, stairs: 0, parkingFloors: 2,
  };
  const set = (patch: Partial<SkyscraperSpec>): void => void Object.assign(spec, patch);
  switch (category) {
    case 'residential': set({ floors: 28, floorHeight: 3.1, width: 32, depth: 28, balconies: true, facade: 'concrete_grid', podiumFloors: 2 }); break;
    case 'luxury_residential': set({ floors: 45, floorHeight: 3.5, width: 34, depth: 34, balconies: true, taper: 0.15, extras: ['pool', 'rooftop_garden'], roof: 'garden' }); break;
    case 'commercial': set({ signs: true }); break;
    case 'corporate_office': set({ floors: 40, width: 45, depth: 40, extras: ['plaza'] }); break;
    case 'financial': set({ floors: 55, width: 48, depth: 48, taper: 0.2, facade: 'glass_stripes', roof: 'crown', extras: ['helipad'] }); break;
    case 'hotel': set({ floors: 35, floorHeight: 3.3, width: 42, depth: 30, extras: ['pool', 'rooftop_restaurant'], signs: true }); break;
    case 'mixed_use': set({ floors: 50, width: 48, depth: 44, podiumFloors: 6, mix: { residential: 0.4, office: 0.35, retail: 0.15, hotel: 0.1 } }); break;
    case 'observation_tower': set({ floors: 60, floorHeight: 4, width: 26, depth: 26, footprint: 'circle', taper: 0.4, podiumFloors: 2, roof: 'spire', extras: ['observation_deck', 'rooftop_restaurant'], parkingFloors: 1 }); break;
    case 'futuristic': set({ floors: 70, width: 50, depth: 50, footprint: 'twisted', twist: 90, taper: 0.3, facade: 'double_skin', roof: 'lattice', exteriorLighting: 'rgb', extras: ['wind_turbines'] }); break;
    case 'supertall': set({ floors: 90, width: 60, depth: 60, taper: 0.4, roof: 'spire', extras: ['observation_deck', 'mechanical', 'plaza'], parkingFloors: 5, basementFloors: 5 }); break;
    case 'megatall': set({ floors: 170, width: 80, depth: 80, footprint: 'triangle', taper: 0.65, roof: 'spire', extras: ['observation_deck', 'mechanical', 'sky_bridge', 'plaza'], parkingFloors: 8, basementFloors: 6, podiumFloors: 6 }); break;
    case 'landmark': set({ floors: 65, width: 44, depth: 44, footprint: 'hexagon', taper: 0.35, roof: 'crown', exteriorLighting: 'facade_show', extras: ['observation_deck', 'fountain', 'trees'] }); break;
  }
  switch (style) {
    case 'indian': set({ facade: 'stone_cladding', colour: [214, 170, 120], accent: [150, 70, 50], roof: spec.roof === 'flat' ? 'dome' : spec.roof }); break;
    case 'european': set({ facade: 'stone_cladding', colour: [222, 210, 186], accent: [90, 74, 96], roof: spec.roof === 'flat' ? 'pyramid' : spec.roof }); break;
    case 'american': set({ facade: 'brick', colour: [170, 96, 72], accent: [232, 215, 193], roof: spec.roof === 'flat' ? 'stepped' : spec.roof }); break;
    case 'east_asian': set({ colour: [216, 203, 182], accent: [166, 58, 43], facade: 'glass_stripes', roof: spec.roof === 'flat' ? 'pyramid' : spec.roof }); break;
    case 'traditional': set({ facade: 'concrete_grid', colour: [201, 189, 163], accent: [111, 106, 92], windowDensity: 0.5 }); break;
    case 'futuristic': set({ facade: 'metal_panels', colour: [200, 214, 230], accent: [53, 208, 192], exteriorLighting: 'cool' }); break;
    case 'contemporary': break;
  }
  return spec;
}

export interface SkyscraperPreset {
  id: string;
  name: string;
  category: SkyscraperCategory;
  style: SkyscraperStyle;
  spec: SkyscraperSpec;
}

const title = (s: string): string => s.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** 12 categories × 7 styles. */
export const SKYSCRAPER_PRESETS: SkyscraperPreset[] = SKYSCRAPER_CATEGORIES.flatMap((category) =>
  SKYSCRAPER_STYLES.map((style) => ({
    id: `${category}-${style}`,
    name: `${title(style)} ${title(category)}`,
    category,
    style,
    spec: defaultSkyscraperSpec(category, style),
  })),
);

const SHAPE_AREA: Record<FootprintShape, number> = { rectangle: 1, square: 1, l_shape: 0.7, u_shape: 0.75, circle: 0.785, triangle: 0.5, hexagon: 0.75, cross: 0.6, twisted: 0.9 };
const EXTRA_COST: Record<string, number> = {
  rooftop_garden: 1.5, pool: 3, helipad: 2.5, solar: 3, observation_deck: 8, rooftop_restaurant: 4, mechanical: 2, parking: 6,
  plaza: 3, fountain: 1, trees: 0.5, sky_bridge: 12, wind_turbines: 7,
};

function useMix(spec: SkyscraperSpec): { residential: number; office: number; retail: number; hotel: number } {
  const only = (r: number, o: number, s: number, h: number) => ({ residential: r, office: o, retail: s, hotel: h });
  switch (spec.category) {
    case 'residential':
    case 'luxury_residential': return only(1, 0, 0, 0);
    case 'commercial': return only(0, 0.65, 0.35, 0);
    case 'corporate_office':
    case 'financial': return only(0, 1, 0, 0);
    case 'hotel': return only(0, 0, 0, 1);
    case 'observation_tower': return only(0, 0.05, 0.25, 0);
    default: return spec.mix ?? only(0.4, 0.35, 0.15, 0.1);
  }
}

export function skyscraperMetrics(spec: SkyscraperSpec): SkyscraperMetrics {
  const floors = Math.max(1, Math.round(spec.floors));
  const height = floors * spec.floorHeight;
  const plate = spec.width * spec.depth;
  const podium = Math.min(floors, Math.max(0, spec.podiumFloors));
  const taper = Math.min(1, Math.max(0, spec.taper));
  // Mean plate area of a linearly tapering shaft.
  const gross = plate * podium + plate * (floors - podium) * SHAPE_AREA[spec.footprint] * (1 - taper + (taper * taper) / 3);
  const net = gross * 0.75;
  const mix = useMix(spec);
  const luxury = spec.category === 'luxury_residential';

  const housing = Math.round((net * mix.residential) / (luxury ? 70 : 35));
  const officeJobs = Math.round((net * mix.office) / (spec.category === 'financial' ? 14 : 18));
  const retailJobs = Math.round((net * mix.retail) / 35);
  const hotelRooms = Math.round((net * mix.hotel) / 55);
  const jobs = officeJobs + retailJobs + Math.round(hotelRooms * 0.8);
  const occupants = housing + jobs + Math.round(hotelRooms * 1.5);

  // Up-peak: 12% of occupants in five minutes, 60 trips per car; extra cars for height and service.
  const elevatorsNeeded = floors <= 3 ? 0 : Math.max(2, Math.ceil((occupants * 0.12) / 60) + Math.ceil(floors / 30) + Math.ceil(floors / 40));
  const elevators = spec.elevators > 0 ? spec.elevators : elevatorsNeeded;
  const stairsNeeded = floors <= 3 ? 1 : Math.max(2, Math.ceil(occupants / floors / 150) + (height > 300 ? 2 : height > 150 ? 1 : 0));

  const powerMW = (gross * (mix.residential * 30 + mix.office * 60 + mix.retail * 80 + mix.hotel * 55 + 8)) / 1e6 + elevators * 0.02;
  const waterM3PerDay = housing * 0.135 + jobs * 0.045 + hotelRooms * 0.35 + (spec.extras.includes('pool') ? 20 : 0);
  const parkingLevels = spec.parkingFloors + (spec.extras.includes('parking') ? 1 : 0);
  const parkingSpaces = Math.floor((parkingLevels * plate) / 30);
  const parkingDemand = Math.round(housing / 4 + jobs / 10 + hotelRooms / 5);

  const facade = spec.facade === 'double_skin' ? 1.15 : spec.facade === 'stone_cladding' ? 1.1 : spec.facade === 'glass_curtain' || spec.facade === 'glass_stripes' ? 1.05 : 1;
  const extras = spec.extras.reduce((sum, e) => sum + (EXTRA_COST[e] ?? 0), 0);
  const cost =
    gross * 0.002 * (1 + height / 400) ** 2 * facade * (luxury ? 1.35 : 1) * (1 + Math.abs(spec.twist) / 600) +
    (spec.basementFloors + spec.parkingFloors) * plate * 0.0008 + elevators * 0.6 + extras;
  const upkeepPerMonth = cost * 0.003 + elevators * 0.01;

  return {
    height,
    grossArea: Math.round(gross),
    housing,
    jobs,
    hotelRooms,
    retailJobs,
    elevatorsNeeded,
    elevatorCapacityPerHour: elevators * 720,
    stairsNeeded,
    powerMW,
    waterM3PerDay,
    sewageM3PerDay: waterM3PerDay * 0.85,
    parkingSpaces,
    parkingDemand,
    cost: Math.round(cost * 100) / 100,
    upkeepPerMonth: Math.round(upkeepPerMonth * 1000) / 1000,
    requires: {
      roadLanes: height > 300 ? 6 : height > 150 ? 4 : 2,
      powerMW,
      fireStationWithinM: height > 150 ? 1500 : 2000,
      minPopulation: floors >= 150 ? 60000 : height >= 300 ? 40000 : floors > 60 ? 20000 : floors > 30 ? 8000 : floors > 15 ? 2000 : 500,
      demand: Math.min(90, Math.round(gross / 4000)),
    },
  };
}

/** Problems with the design itself, independent of location. */
export function skyscraperSpecError(spec: SkyscraperSpec): string | null {
  const nums = [spec.floors, spec.floorHeight, spec.basementFloors, spec.width, spec.depth, spec.taper, spec.twist, spec.podiumFloors, spec.parkingFloors];
  if (!nums.every(Number.isFinite)) return 'The design has invalid numbers.';
  if (!SKYSCRAPER_CATEGORIES.includes(spec.category)) return 'Unknown tower category.';
  if (spec.floors < 4 || spec.floors > 220) return 'A tower needs 4–220 floors.';
  if (spec.floorHeight < 2.5 || spec.floorHeight > 6) return 'Floor height must be 2.5–6 m.';
  if (spec.width < 12 || spec.depth < 12 || spec.width > 200 || spec.depth > 200) return 'Footprint sides must be 12–200 m.';
  if (spec.basementFloors < 0 || spec.basementFloors > 10 || spec.parkingFloors < 0 || spec.parkingFloors > 20) return 'Too many basement or parking floors.';
  if (spec.taper < 0 || spec.taper > 1) return 'Taper must be between 0 and 1.';
  if (spec.podiumFloors < 0 || spec.podiumFloors > spec.floors) return 'Podium cannot exceed the tower.';
  const slender = (spec.floors * spec.floorHeight) / Math.min(spec.width, spec.depth);
  if (slender > MAX_SLENDERNESS) return `Too slender to stand: widen the base to at least ${Math.ceil((spec.floors * spec.floorHeight) / MAX_SLENDERNESS)} m.`;
  if (spec.mix && Object.values(spec.mix).reduce((a, b) => a + b, 0) > 1.001) return 'Use mix adds up to more than 100%.';
  const m = skyscraperMetrics(spec);
  if (spec.elevators > 0 && spec.elevators < Math.ceil(m.elevatorsNeeded * 0.6)) return `At least ${Math.ceil(m.elevatorsNeeded * 0.6)} elevators are needed.`;
  if (spec.stairs > 0 && spec.stairs < m.stairsNeeded) return `Fire code requires ${m.stairsNeeded} stairwells.`;
  return null;
}

/** Returns an error string when the tower cannot stand here (footprint overlap, water, slope, no road, locked). */
export function validateSkyscraperPlacement(
  state: GameState,
  spec: SkyscraperSpec,
  x: number,
  z: number,
  rotation: number,
  opts: { ignoreId?: string; ignoreUnlock?: boolean } = {},
): { ok: boolean; error?: string; warnings: string[] } {
  const warnings: string[] = [];
  const bad = skyscraperSpecError(spec);
  if (bad) return { ok: false, error: bad, warnings };
  const m = skyscraperMetrics(spec);
  const template = { ...skyTemplate(skyTemplateId(spec, m), spec)!, unlockPop: m.requires.minPopulation };
  const check = canPlaceBuilding(state, template, x, z, rotation, opts);
  if (!check.valid) return { ok: false, error: check.error, warnings };

  const access = isAdjacentToRoad(state, x, z, spec.width, spec.depth, rotation);
  const road = state.roads.find((r) => r.id === access.roadId);
  if (road && resolveRoadSpec(road).laneCount < m.requires.roadLanes) {
    warnings.push(`A ${m.requires.roadLanes}-lane road is recommended for this tower.`);
  }
  const power = state.services?.utilities?.power;
  if (power && power.capacity - power.consumed < m.powerMW) warnings.push(`Not enough spare power (needs ${m.powerMW.toFixed(1)} MW).`);
  const water = state.services?.utilities?.water;
  if (water && water.capacity - water.consumed < m.waterM3PerDay) warnings.push(`Not enough spare water (needs ${Math.round(m.waterM3PerDay)} m³/day).`);
  const fireNear = state.buildings.some((b) => {
    const covers = getBuildingTemplate(b.templateId)?.services?.some((s) => s.kind === 'fire');
    return covers && dist2D(b.x, b.z, x, z) <= m.requires.fireStationWithinM;
  });
  if (!fireNear) warnings.push(`No fire station within ${m.requires.fireStationWithinM} m.`);
  if (m.parkingSpaces < m.parkingDemand * 0.6) warnings.push(`Parking is short: ${m.parkingSpaces} spaces for a demand of ${m.parkingDemand}.`);
  return { ok: true, warnings };
}

export interface SkyscraperPlaceResult { ok: boolean; error?: string; building?: Building; cost: number }

const modulesOf = (spec: SkyscraperSpec): string[] => {
  const modules = new Set(spec.extras);
  if (modules.has('rooftop_garden')) modules.add('garden');
  if (spec.parkingFloors > 0) modules.add('parking');
  return [...modules];
};

const copySpec = (spec: SkyscraperSpec): SkyscraperSpec => structuredClone(spec);

/** Creates the Building record. Does not charge money or bump revisions (Game does that). */
export function placeSkyscraperInState(state: GameState, spec: SkyscraperSpec, x: number, z: number, rotation: number, opts: { instant?: boolean } = {}): SkyscraperPlaceResult {
  const valid = validateSkyscraperPlacement(state, spec, x, z, rotation);
  if (!valid.ok) return { ok: false, error: valid.error, cost: 0 };
  const m = skyscraperMetrics(spec);
  const id = skyTemplateId(spec, m);
  const days = Math.max(5, Math.min(180, Math.round(m.grossArea / 2500)));
  const building = createBuildingRecord(state, { ...skyTemplate(id, spec)!, constructionDays: days }, x, z, rotation, {
    instant: opts.instant,
    customColor: null,
    modules: modulesOf(spec),
  });
  if (spec.name?.trim()) building.name = spec.name.trim().slice(0, 40);
  building.skyscraper = copySpec(spec);
  building.skyMetrics = m;
  state.buildings.push(building);
  return { ok: true, building, cost: m.cost };
}

/** Applies a design change to an existing tower. `costDelta` is the extra construction cost (never negative). */
export function updateSkyscraperInState(state: GameState, buildingId: string, patch: Partial<SkyscraperSpec>): { ok: boolean; error?: string; costDelta: number } {
  const b = state.buildings.find((e) => e.id === buildingId);
  if (!b?.skyscraper) return { ok: false, error: 'Skyscraper not found.', costDelta: 0 };
  const spec = copySpec({ ...b.skyscraper, ...patch });
  const bad = skyscraperSpecError(spec);
  if (bad) return { ok: false, error: bad, costDelta: 0 };
  const m = skyscraperMetrics(spec);
  const before = b.skyMetrics ?? skyscraperMetrics(b.skyscraper);
  const grows = spec.width > b.width || spec.depth > b.depth;
  if (grows) {
    // Only a larger footprint can newly collide; unlock rules are not re-applied to existing towers.
    const check = validateSkyscraperPlacement(state, spec, b.x, b.z, b.rotation, { ignoreId: b.id, ignoreUnlock: true });
    if (!check.ok) return { ok: false, error: check.error, costDelta: 0 };
  } else if (m.requires.minPopulation > before.requires.minPopulation && state.mode !== 'sandbox' && state.mode !== 'creative') {
    const population = Math.max(state.citizens?.population ?? 0, state.stats?.population ?? 0);
    if (population < m.requires.minPopulation) return { ok: false, error: `Unlocks at a population of ${m.requires.minPopulation.toLocaleString('en-IN')}.`, costDelta: 0 };
  }
  const template = skyTemplate(skyTemplateId(spec, m), spec)!;
  b.templateId = template.id;
  b.width = template.width;
  b.depth = template.depth;
  b.height = template.height;
  b.floors = template.floors;
  b.style = template.style;
  b.palette = [...template.palette];
  if (spec.name?.trim()) b.name = spec.name.trim().slice(0, 40);
  b.modules = modulesOf(spec);
  b.skyscraper = spec;
  b.skyMetrics = m;
  const costDelta = Math.max(0, Math.round((m.cost - before.cost) * 100) / 100);
  b.constructionCost += costDelta;
  return { ok: true, costDelta };
}

