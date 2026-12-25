/**
 * City scan: one pass over buildings that classifies them and totals the quantities
 * every other module needs (population, jobs, housing, facilities by kind, ...).
 */
import type {
  Building,
  BuildingCategory,
  BuildingTemplate,
  District,
  FacilityServiceKind,
  GameState,
} from '../../core/types';
import { dayOf, num } from './util';
import { templateOf } from './worldlink';
import { skyTemplate } from './towers';
import { mergePolicyMods } from './policies';
import type { PolicyMods } from './catalog';

export interface BInfo {
  index: number;
  b: Building;
  t: BuildingTemplate;
  cat: BuildingCategory;
  active: boolean;
  x: number;
  z: number;
  housing: number;
  pop: number;
  /** Weight used when computing resident coverage. */
  popWeight: number;
  slots: number;
  filled: number;
  district: District | null;
  holiday: boolean;
  sez: boolean;
  incentives: string[];
  luxury: boolean;
  hotelRooms: number;
  isOffice: boolean;
  /** Coverage flags 0..1 computed by services. */
  cov: { health: number; education: number; police: number; fire: number; park: number };
}

export interface Facility {
  info: BInfo;
  kind: FacilityServiceKind;
  /** lowercase search text of template id / name / tags. */
  text: string;
  x: number;
  z: number;
  radius: number;
  baseCap: number;
  /** Effective capacity after override × staffing × budget × department funding. */
  cap: number;
  quality: number;
  staffFactor: number;
  budgetFactor: number;
}

export interface CityScan {
  infos: BInfo[];
  active: BInfo[];
  day: number;
  /** Population actually used by the simulation. */
  pop: number;
  popFromBuildings: number;
  housingCapacity: number;
  slotsTotal: number;
  commercialSlots: number;
  industrialSlots: number;
  officeSlots: number;
  laborForce: number;
  employed: number;
  unemployed: number;
  fillRatio: number;
  residentialBuildings: number;
  commercialBuildings: number;
  industrialBuildings: number;
  luxuryPop: number;
  newConstructionValue: number;
  attractions: number;
  parkArea: number;
  towers: { x: number; z: number; h: number; occ: number }[];
  mods: Required<PolicyMods>;
  facilities: Record<FacilityServiceKind, Facility[]>;
}

export const FACILITY_KINDS: FacilityServiceKind[] = ['health', 'education', 'police', 'fire', 'waste', 'park', 'tourism', 'sports', 'government', 'transport', 'research'];

export function facilityText(t: BuildingTemplate): string {
  return `${t.id} ${t.name} ${(t.tags ?? []).join(' ')}`.toLowerCase();
}

export function emptyFacilityMap(): Record<FacilityServiceKind, Facility[]> {
  const out = {} as Record<FacilityServiceKind, Facility[]>;
  for (const k of FACILITY_KINDS) out[k] = [];
  return out;
}

export function scanCity(state: GameState): CityScan {
  const day = dayOf(state);
  const districtMap = new Map<string, District>();
  for (const d of state.districts ?? []) districtMap.set(d.id, d);
  const infos: BInfo[] = [];
  const active: BInfo[] = [];
  let popB = 0;
  let housingCap = 0;
  let slotsTotal = 0;
  let comSlots = 0;
  let indSlots = 0;
  let offSlots = 0;
  let resB = 0;
  let comB = 0;
  let indB = 0;
  let luxuryPop = 0;
  let newConstructionValue = 0;
  let attractions = 0;
  let parkArea = 0;
  const towers: CityScan['towers'] = [];
  const monthStartMinute = (state.time?.totalMinutes ?? 0) - 30 * 1440;

  const buildings = state.buildings ?? [];
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const t = b.skyscraper ? skyTemplate(b, templateOf(b)) : templateOf(b);
    const isActive = b.status === 'active';
    const lvl = Math.max(1, num(b.level, 1));
    const residential = t.category === 'residential' || (t.housing ?? 0) > 0;
    const housing = residential ? (t.housing ?? 0) * (1 + 0.15 * (lvl - 1)) : 0;
    let occ = Math.max(0, num(b.occupancy));
    if (b.skyscraper && occ === 0 && housing > 0) occ = Math.round(housing * Math.min(1, Math.max(0, num(b.skyState?.occupancyRate, 0.5))) * 0.8);
    const pop = isActive && residential ? occ : 0;
    const slots = isActive && !residential || (isActive && residential && (t.jobs ?? 0) > 0) ? Math.round((t.jobs ?? 0) * (1 + 0.1 * (lvl - 1))) : 0;
    const d = b.districtId ? districtMap.get(b.districtId) ?? null : null;
    const holiday = !!d && num(d.taxHolidayUntilDay, -1) > day;
    const text = facilityText(t);
    const isOffice = /office|business|financial|techpark|tech park/.test(text) || b.zone === 'com_office' || b.zone === 'com_business' || b.zone === 'com_financial';
    const info: BInfo = {
      index: i,
      b,
      t,
      cat: t.category,
      active: isActive,
      x: b.x,
      z: b.z,
      housing,
      pop,
      popWeight: isActive && residential ? Math.max(pop, housing * 0.05) : 0,
      slots,
      filled: 0,
      district: d,
      holiday,
      sez: !!d?.specialEconomicZone,
      incentives: d?.incentives ?? [],
      luxury: b.zone === 'res_luxury' || /luxury/.test(text),
      hotelRooms: isActive ? num(t.hotelRooms) : 0,
      isOffice,
      cov: { health: 0, education: 0, police: 0, fire: 0, park: 0 },
    };
    infos.push(info);
    if (isActive) {
      active.push(info);
      popB += pop;
      housingCap += housing;
      slotsTotal += slots;
      if (residential) {
        resB++;
        if (info.luxury) luxuryPop += pop;
      }
      if (t.category === 'commercial') {
        comB++;
        comSlots += slots;
        if (isOffice) offSlots += slots;
      } else if (t.category === 'industrial') {
        indB++;
        indSlots += slots;
      }
      if (b.skyscraper) towers.push({ x: b.x, z: b.z, h: b.height, occ: num(b.skyState?.occupancyRate, 0.5) });
      if (num(t.attractiveness) > 0 || t.category === 'tourism' || t.category === 'sports') attractions++;
      if (t.services?.some((s) => s.kind === 'park') || /park|garden|playground/.test(text)) parkArea += b.width * b.depth * 1.5;
    }
    if (b.createdAtMinute >= monthStartMinute && b.status !== 'abandoned') newConstructionValue += num(b.constructionCost, num(t.cost));
  }

  // Population / labour force (use urban's numbers when present).
  const cz = state.citizens;
  const pop = cz && num(cz.population) > 0 ? num(cz.population) : popB;
  const laborForce = cz && num(cz.workforce) > 0 ? num(cz.workforce) : Math.round(pop * 0.55);
  const employed =
    cz && num(cz.workforce) > 0
      ? Math.min(num(cz.employed), laborForce)
      : Math.min(slotsTotal, laborForce);
  const fillRatio = slotsTotal > 0 ? Math.min(1, employed / slotsTotal) : 0;
  let rawFilled = 0;
  for (const i of active) rawFilled += num(i.b.jobsFilled);
  for (const i of active) {
    i.filled = rawFilled > 0 ? Math.min(i.slots, Math.max(0, num(i.b.jobsFilled))) : i.slots * fillRatio;
  }

  return {
    infos,
    active,
    day,
    pop,
    popFromBuildings: popB,
    housingCapacity: housingCap,
    slotsTotal,
    commercialSlots: comSlots,
    industrialSlots: indSlots,
    officeSlots: offSlots,
    laborForce,
    employed,
    unemployed: Math.max(0, laborForce - employed),
    fillRatio,
    residentialBuildings: resB,
    commercialBuildings: comB,
    industrialBuildings: indB,
    luxuryPop,
    newConstructionValue,
    attractions,
    parkArea,
    towers,
    mods: mergePolicyMods(state.municipal?.policies),
    facilities: emptyFacilityMap(),
  };
}

/** Age group fractions (urban may not have filled them yet -> derive 20/65/15). */
export function ageFractions(state: GameState): { children: number; adults: number; seniors: number } {
  const g = state.citizens?.ageGroups;
  const sum = g ? num(g.children) + num(g.adults) + num(g.seniors) : 0;
  if (!g || sum <= 0) return { children: 0.2, adults: 0.65, seniors: 0.15 };
  return { children: num(g.children) / sum, adults: num(g.adults) / sum, seniors: num(g.seniors) / sum };
}
