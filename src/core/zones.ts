import type { ZoneDef, ZoneType, DistrictStats, CityStats, WeatherState, TimeState } from './types';

/** All zoning categories, in palette order. Colours are [r,g,b] 0..255. */
export const ZONE_DEFS: ZoneDef[] = [
  // Residential — greens / warm yellows
  { id: 'res_low', label: 'Low-density housing', category: 'residential', color: [126, 200, 128], density: 1 },
  { id: 'res_medium', label: 'Medium-density housing', category: 'residential', color: [86, 178, 110], density: 2 },
  { id: 'res_high', label: 'High-density apartments', category: 'residential', color: [50, 150, 110], density: 3 },
  { id: 'res_luxury', label: 'Luxury housing', category: 'residential', color: [214, 188, 92], density: 2 },
  { id: 'res_affordable', label: 'Affordable housing', category: 'residential', color: [153, 201, 104], density: 2 },
  { id: 'res_suburban', label: 'Suburban housing', category: 'residential', color: [170, 214, 126], density: 1 },
  { id: 'res_highrise', label: 'High-rise residential', category: 'residential', color: [34, 124, 104], density: 3 },
  { id: 'res_mixed', label: 'Mixed-use residential', category: 'residential', color: [188, 190, 96], density: 2 },
  // Commercial — blues / cyans
  { id: 'com_small', label: 'Small shops', category: 'commercial', color: [104, 164, 232], density: 1 },
  { id: 'com_restaurant', label: 'Restaurants', category: 'commercial', color: [232, 152, 104], density: 1 },
  { id: 'com_supermarket', label: 'Supermarkets', category: 'commercial', color: [78, 142, 220], density: 1 },
  { id: 'com_mall', label: 'Shopping malls', category: 'commercial', color: [70, 110, 210], density: 2 },
  { id: 'com_hotel', label: 'Hotels', category: 'commercial', color: [122, 144, 238], density: 2 },
  { id: 'com_office', label: 'Offices', category: 'commercial', color: [82, 162, 200], density: 2 },
  { id: 'com_business', label: 'Business district', category: 'commercial', color: [54, 112, 188], density: 3 },
  { id: 'com_financial', label: 'Financial district', category: 'commercial', color: [40, 84, 160], density: 3 },
  { id: 'com_entertainment', label: 'Entertainment district', category: 'commercial', color: [168, 110, 224], density: 2 },
  // Industrial — oranges / earth tones / violet for high-tech
  { id: 'ind_general', label: 'General industry', category: 'industrial', color: [222, 164, 92], density: 2 },
  { id: 'ind_heavy', label: 'Heavy industry', category: 'industrial', color: [198, 122, 72], density: 3 },
  { id: 'ind_manufacturing', label: 'Manufacturing', category: 'industrial', color: [210, 148, 76], density: 2 },
  { id: 'ind_warehouse', label: 'Warehouses', category: 'industrial', color: [196, 170, 108], density: 1 },
  { id: 'ind_logistics', label: 'Logistics centres', category: 'industrial', color: [166, 144, 96], density: 1 },
  { id: 'ind_agri', label: 'Agricultural industry', category: 'industrial', color: [174, 196, 100], density: 1 },
  { id: 'ind_hitech', label: 'High-tech industry', category: 'industrial', color: [142, 132, 220], density: 2 },
  { id: 'ind_research', label: 'Research industry', category: 'industrial', color: [112, 108, 208], density: 2 },
  // Special — teal / pink / magenta
  { id: 'spec_government', label: 'Government district', category: 'special', color: [112, 146, 168], density: 2 },
  { id: 'spec_tourism', label: 'Tourism district', category: 'special', color: [240, 128, 160], density: 2 },
  { id: 'spec_university', label: 'University district', category: 'special', color: [108, 168, 208], density: 2 },
  { id: 'spec_techpark', label: 'Technology park', category: 'special', color: [96, 186, 188], density: 2 },
  { id: 'spec_sports', label: 'Sports district', category: 'special', color: [108, 190, 136], density: 2 },
  { id: 'spec_airport', label: 'Airport district', category: 'special', color: [156, 168, 196], density: 1 },
  { id: 'spec_waterfront', label: 'Waterfront district', category: 'special', color: [88, 172, 212], density: 2 },
  { id: 'spec_culture', label: 'Cultural district', category: 'special', color: [192, 136, 204], density: 1 },
];

/** code stored in the zone grid = ZONE_INDEX[zone] + 1 (0 means unzoned). */
export const ZONE_INDEX: Record<ZoneType, number> = ZONE_DEFS.reduce(
  (acc, def, i) => {
    acc[def.id] = i;
    return acc;
  },
  {} as Record<ZoneType, number>,
);

export const ZONE_BY_INDEX: ZoneDef[] = ZONE_DEFS;

/** code (1..N) -> ZoneType. */
export const ZONE_CODE_TO_TYPE: (ZoneType | null)[] = [null, ...ZONE_DEFS.map((z) => z.id)];

export function zoneCode(zone: ZoneType | null | undefined): number {
  if (!zone) return 0;
  const idx = ZONE_INDEX[zone];
  return idx === undefined ? 0 : idx + 1;
}

export function zoneFromCode(code: number): ZoneType | null {
  return ZONE_CODE_TO_TYPE[code] ?? null;
}

export function zoneDef(zone: ZoneType | null | undefined): ZoneDef | null {
  if (!zone) return null;
  return ZONE_DEFS[ZONE_INDEX[zone]] ?? null;
}

export function emptyDistrictStats(): DistrictStats {
  return {
    population: 0,
    jobs: 0,
    employed: 0,
    businesses: 0,
    buildings: 0,
    averageLandValue: 0,
    averageHappiness: 0,
    monthlyTaxRevenue: 0,
    coverage: { health: 0, education: 0, police: 0, fire: 0 },
  };
}

export function emptyCityStats(): CityStats {
  return {
    population: 0,
    households: 0,
    jobs: 0,
    employed: 0,
    unemployed: 0,
    laborForce: 0,
    unemploymentRate: 0,
    averageHappiness: 70,
    approval: 60,
    landValue: 0,
    airQuality: 80,
    traffic: 0,
    powerCoverage: 0,
    waterCoverage: 0,
    healthCoverage: 0,
    educationCoverage: 0,
    policeCoverage: 0,
    fireCoverage: 0,
    wasteCoverage: 0,
    demand: { residential: 60, commercial: 30, industrial: 25, office: 15 },
    buildings: 0,
    roadsKm: 0,
    tourism: 0,
    gdp: 0,
    funds: 0,
    debt: 0,
    monthlySurplus: 0,
  };
}

export function defaultWeather(): WeatherState {
  return {
    kind: 'clear',
    intensity: 0.15,
    temperature: 27,
    windX: 0.6,
    windZ: 0.3,
    windSpeed: 9,
    cloudCover: 0.15,
    precipitation: 0,
    season: 'spring',
    floodSurge: 0,
    untilMinute: 6 * 60,
  };
}

export function defaultTime(): TimeState {
  // 2026-04-01 06:00 — minutes are counted from midnight of day 0.
  return { totalMinutes: 6 * 60, speed: 1, paused: false, day: 0 };
}
