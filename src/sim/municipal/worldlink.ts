/**
 * Adapter between the municipal sim and `src/world/*` (real exports: `getBuildingTemplate`,
 * `BUILDING_CATALOG`, `roadMaintenance`, `resolveRoadSpec`, `ROAD_TYPES`). Falls back to small
 * local heuristics for unknown template ids. Tests may register extra templates via `registerTemplates`.
 */
import type { Building, BuildingTemplate, Road, RoadTypeDef } from '../../core/types';
import { splineLength } from '../../core/geometry';
import { BUILDING_CATALOG, getBuildingTemplate } from '../../world/catalog';
import { ROAD_TYPES, resolveRoadSpec, roadMaintenance } from '../../world/roads';

const catalogMod = { getBuildingTemplate, BUILDING_CATALOG };
const roadMod = { roadMaintenance, resolveRoadSpec, ROAD_TYPES };

const overrides = new Map<string, BuildingTemplate>();
const fallbackCache = new Map<string, BuildingTemplate>();

/** Register (or replace) templates, mostly for tests. They take priority over the world catalog. */
export function registerTemplates(list: BuildingTemplate[]): void {
  for (const t of list) overrides.set(t.id, t);
}
export function clearRegisteredTemplates(): void {
  overrides.clear();
}

/** All known templates (world catalog + registered), used for unlock lists. */
export function allTemplates(): BuildingTemplate[] {
  const out = new Map<string, BuildingTemplate>();
  for (const t of catalogMod.BUILDING_CATALOG) out.set(t.id, t);
  for (const t of overrides.values()) out.set(t.id, t);
  return [...out.values()];
}

export function allRoadTypes(): RoadTypeDef[] {
  return roadMod.ROAD_TYPES;
}

function fallbackTemplate(b: Building): BuildingTemplate {
  const cached = fallbackCache.get(b.templateId);
  if (cached) return cached;
  const zone = b.zone ?? '';
  const area = Math.max(20, b.width * b.depth);
  let category: BuildingTemplate['category'] = 'decorative';
  if (zone.startsWith('res_')) category = 'residential';
  else if (zone.startsWith('com_')) category = 'commercial';
  else if (zone.startsWith('ind_')) category = 'industrial';
  else if (/hospital|clinic/.test(b.templateId)) category = 'healthcare';
  else if (/school|college|univers/.test(b.templateId)) category = 'education';
  else if (/police|fire/.test(b.templateId)) category = 'safety';
  const t: BuildingTemplate = {
    id: b.templateId,
    name: b.name,
    category,
    width: b.width,
    depth: b.depth,
    height: b.height,
    floors: b.floors,
    style: b.style,
    palette: b.palette,
    cost: 1,
    upkeep: 0.01,
    housing: category === 'residential' ? Math.round((area * b.floors) / 45) : undefined,
    jobs: category === 'commercial' || category === 'industrial' ? Math.round((area * b.floors) / 30) : undefined,
  };
  fallbackCache.set(b.templateId, t);
  return t;
}

export function templateOf(b: Building): BuildingTemplate {
  return overrides.get(b.templateId) ?? catalogMod.getBuildingTemplate(b.templateId) ?? fallbackTemplate(b);
}

export function templateById(id: string): BuildingTemplate | undefined {
  return overrides.get(id) ?? catalogMod.getBuildingTemplate(id);
}

/** Road length in metres. */
export function roadLength(road: Road): number {
  try {
    return splineLength(road.points, !!road.closed);
  } catch {
    return 0;
  }
}

/** Monthly road maintenance in ₹ millions. */
export function roadUpkeep(road: Road): number {
  try {
    const v = roadMod.roadMaintenance(road);
    if (Number.isFinite(v)) return v;
  } catch {
    /* fall through to heuristic */
  }
  const len = roadLength(road);
  let lanes = road.laneCount ?? 2;
  let perMeter = 6; // ₹ per metre per month
  const spec = safeSpec(road);
  if (spec) {
    lanes = road.laneCount ?? spec.laneCount;
    perMeter = spec.maintenancePerMeter;
  }
  const elev = road.elevation === 'ground' ? 1 : 2.2;
  return (len * perMeter * (lanes / 2) * elev) / 1_000_000;
}

export function safeSpec(road: Road): RoadTypeDef | null {
  try {
    return roadMod.resolveRoadSpec(road);
  } catch {
    return null;
  }
}

export function roadIsTolled(road: Road): boolean {
  if (road.toll) return true;
  if (road.toll === false) return false;
  return /toll/.test(road.typeId);
}
