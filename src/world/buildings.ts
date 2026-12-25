/** Building placement, collision, upgrade and lookup. None of these functions move money. */
import { clamp, footprintAABB, hashString, pointInRotatedRect, rotateY } from '../core/geometry';
import {
  HALF_WORLD,
  type Building,
  type BuildingTemplate,
  type GameState,
  type NewBuildingOptions,
  type Vec2,
} from '../core/types';
import { getBuildingTemplate, templateHasTag } from './catalog';
import { findDistrictAt } from './districts';
import { facingRotation, roadHalfWidth, roadPathXZ, segmentRectDistance, nearestRoadPoint, roadCorridor } from './roads';
import { sampleHeight, slopeAt } from './terrain';

export const MAX_BUILD_SLOPE = 0.4;
export const ROAD_ACCESS_DISTANCE = 70;
export const MAX_BUILDING_LEVEL = 5;
/** Corridors a building cannot be entered from. */
const NO_ACCESS = new Set(['rail', 'metro', 'freight', 'utility', 'water']);

export function buildingTemplateOf(b: Building): BuildingTemplate {
  return (
    getBuildingTemplate(b.templateId) ?? {
      id: b.templateId,
      name: b.name,
      category: 'special',
      zone: b.zone,
      width: b.width,
      depth: b.depth,
      height: b.height,
      floors: b.floors,
      style: b.style,
      palette: b.palette,
      cost: b.constructionCost,
      upkeep: 0,
    }
  );
}

export function buildingFootprintCorners(b: Pick<Building, 'x' | 'z' | 'width' | 'depth' | 'rotation'>): Vec2[] {
  const hw = b.width / 2;
  const hd = b.depth / 2;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => {
    const r = rotateY(lx, lz, b.rotation);
    return { x: b.x + r.x, z: b.z + r.z };
  });
}

type Rect = Pick<Building, 'x' | 'z' | 'width' | 'depth' | 'rotation'>;

/** Separating-axis test for two rotated rectangles; touching edges do not count. */
export function footprintsOverlap(a: Rect, b: Rect): boolean {
  const reach = (Math.hypot(a.width, a.depth) + Math.hypot(b.width, b.depth)) / 2;
  if (Math.abs(a.x - b.x) > reach || Math.abs(a.z - b.z) > reach) return false;
  const ca = buildingFootprintCorners(a);
  const cb = buildingFootprintCorners(b);
  for (const rot of [a.rotation, b.rotation]) {
    for (const axis of [rotateY(1, 0, rot), rotateY(0, 1, rot)]) {
      const project = (pts: Vec2[]): [number, number] => {
        const v = pts.map((p) => p.x * axis.x + p.z * axis.z);
        return [Math.min(...v), Math.max(...v)];
      };
      const [a0, a1] = project(ca);
      const [b0, b1] = project(cb);
      if (a1 <= b0 + 0.05 || b1 <= a0 + 0.05) return false;
    }
  }
  return true;
}

/** Road access: gap between the footprint and the road corridor edge must be <= maxDist. */
export function isAdjacentToRoad(
  state: GameState,
  x: number,
  z: number,
  width: number,
  depth: number,
  rotation: number,
  maxDist = ROAD_ACCESS_DISTANCE,
): { connected: boolean; roadId: string | null } {
  const radius = Math.hypot(width, depth) / 2;
  let roadId: string | null = null;
  let best = maxDist;
  for (const r of state.roads) {
    if (r.elevation === 'tunnel' || NO_ACCESS.has(roadCorridor(r))) continue;
    const c = roadPathXZ(r);
    const half = roadHalfWidth(r);
    const reach = radius + half + best;
    if (x < c.minX - reach || x > c.maxX + reach || z < c.minZ - reach || z > c.maxZ + reach) continue;
    for (let i = 0; i < c.pts.length - 1; i++) {
      const gap = segmentRectDistance(c.pts[i].x, c.pts[i].z, c.pts[i + 1].x, c.pts[i + 1].z, x, z, width, depth, rotation) - half;
      if (gap <= best) {
        best = gap;
        roadId = r.id;
      }
    }
  }
  return { connected: roadId !== null, roadId };
}

function overlappingRoad(state: GameState, rect: Rect): boolean {
  const radius = Math.hypot(rect.width, rect.depth) / 2;
  for (const r of state.roads) {
    if (r.elevation === 'tunnel') continue;
    const c = roadPathXZ(r);
    const half = roadHalfWidth(r);
    const reach = radius + half;
    if (rect.x < c.minX - reach || rect.x > c.maxX + reach || rect.z < c.minZ - reach || rect.z > c.maxZ + reach) continue;
    for (let i = 0; i < c.pts.length - 1; i++) {
      const d = segmentRectDistance(c.pts[i].x, c.pts[i].z, c.pts[i + 1].x, c.pts[i + 1].z, rect.x, rect.z, rect.width, rect.depth, rect.rotation);
      if (d < half - 0.1) return true;
    }
  }
  return false;
}

/** Terrain problem under a footprint, or null if the ground is buildable. */
function groundError(state: GameState, rect: Rect): string | null {
  const nx = Math.max(2, Math.ceil(rect.width / 10));
  const nz = Math.max(2, Math.ceil(rect.depth / 10));
  let steep = false;
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      const o = rotateY((i / nx - 0.5) * rect.width, (j / nz - 0.5) * rect.depth, rect.rotation);
      const px = rect.x + o.x;
      const pz = rect.z + o.z;
      if (sampleHeight(state.terrain, px, pz) <= state.terrain.waterLevel + 0.2) return "Can't build in water.";
      if (slopeAt(state.terrain, px, pz) > MAX_BUILD_SLOPE) steep = true;
    }
  }
  return steep ? 'Ground is too steep — flatten the terrain first.' : null;
}

function hasWaterNearby(state: GameState, rect: Rect, distance = 80): boolean {
  for (const extra of [20, 50, distance]) {
    const w = rect.width + extra * 2;
    const d = rect.depth + extra * 2;
    for (let k = 0; k < 48; k++) {
      const side = k % 4;
      const f = Math.floor(k / 4) / 11 - 0.5;
      const o = rotateY(side < 2 ? f * w : (side === 2 ? -w : w) / 2, side < 2 ? (side === 0 ? -d : d) / 2 : f * d, rect.rotation);
      if (sampleHeight(state.terrain, rect.x + o.x, rect.z + o.z) < state.terrain.waterLevel) return true;
    }
  }
  return false;
}

const unrestricted = (state: GameState): boolean => state.mode === 'sandbox' || state.mode === 'creative';

export function canPlaceBuilding(
  state: GameState,
  template: BuildingTemplate,
  x: number,
  z: number,
  rotation: number,
  opts: { ignoreId?: string; requireRoad?: boolean; ignoreUnlock?: boolean } = {},
): { valid: boolean; error?: string; snappedRotation?: number; cost: number } {
  const cost = template.cost;
  let snappedRotation: number | undefined;
  const fail = (error: string) => ({ valid: false, error, cost, snappedRotation });
  if (![x, z, rotation].every(Number.isFinite)) return fail('Invalid position.');
  const rect: Rect = { x, z, rotation, width: template.width, depth: template.depth };
  const box = footprintAABB(x, z, rect.width, rect.depth, rotation);
  if (box.minX < -HALF_WORLD || box.maxX > HALF_WORLD || box.minZ < -HALF_WORLD || box.maxZ > HALF_WORLD) return fail('Outside the city boundary.');

  const near = nearestRoadPoint(state, x, z, Math.hypot(rect.width, rect.depth) / 2 + ROAD_ACCESS_DISTANCE + 40);
  if (near) snappedRotation = facingRotation(x, z, near.sample);

  if (!opts.ignoreUnlock && !unrestricted(state)) {
    const population = Math.max(state.citizens?.population ?? 0, state.stats?.population ?? 0);
    const needed = template.unlockPop ?? 0;
    if (population < needed) return fail(`Unlocks at a population of ${needed.toLocaleString('en-IN')}.`);
  }
  const ground = groundError(state, rect);
  if (ground) return fail(ground);
  if (templateHasTag(template, 'waterfront') && !hasWaterNearby(state, rect)) return fail('Must be built on a waterfront.');
  for (const b of state.buildings) {
    if (b.id !== opts.ignoreId && footprintsOverlap(rect, b)) return fail(`Overlaps ${b.name}.`);
  }
  if (overlappingRoad(state, rect)) return fail('Overlaps a road.');
  if ((opts.requireRoad ?? true) && !isAdjacentToRoad(state, x, z, rect.width, rect.depth, rotation).connected) {
    return fail(`Needs a road within ${ROAD_ACCESS_DISTANCE} m.`);
  }
  return { valid: true, cost, snappedRotation };
}

export function nextBuildingId(state: GameState): string {
  let max = 0;
  for (const b of state.buildings) {
    const m = /^bld_(\d+)$/.exec(b.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `bld_${max + 1}`;
}

export function findBuildingAt(state: GameState, x: number, z: number): Building | null {
  for (let i = state.buildings.length - 1; i >= 0; i--) {
    const b = state.buildings[i];
    if (pointInRotatedRect(x, z, b.x, b.z, b.width, b.depth, b.rotation)) return b;
  }
  return null;
}

export function recomputeBuildingRoadConnection(state: GameState, b: Building): void {
  b.roadConnected = isAdjacentToRoad(state, b.x, b.z, b.width, b.depth, b.rotation).connected;
}

function touched(state: GameState): void {
  state.revisions.buildings++;
  if (state.stats) state.stats.buildings = state.buildings.length;
}

/** Builds a fully populated Building (does not add it to the state or bump revisions). */
export function createBuildingRecord(
  state: GameState,
  template: BuildingTemplate,
  x: number,
  z: number,
  rot: number,
  opts: NewBuildingOptions & { constructionCost?: number } = {},
): Building {
  const templateId = template.id;
  const id = nextBuildingId(state);
  const days = template.constructionDays ?? 1;
  const instant =
    opts.instant === true ||
    days <= 0 ||
    !state.settings.constructionSimulation ||
    (unrestricted(state) && state.settings.sandboxInstantBuild);
  const building: Building = {
    id,
    templateId: template.id,
    name: template.name,
    x,
    z,
    rotation: rot,
    width: template.width,
    depth: template.depth,
    height: template.height,
    floors: template.floors,
    style: template.style,
    palette: [...template.palette],
    zone: template.zone,
    districtId: opts.districtId !== undefined ? opts.districtId : (findDistrictAt(state, x, z)?.id ?? null),
    status: instant ? 'active' : 'construction',
    constructionProgress: instant ? 1 : 0,
    constructionDays: days,
    constructionCost: opts.constructionCost ?? template.cost,
    level: 1,
    variant: opts.variant ?? hashString(`${state.seed}:${id}:${templateId}`) % 1000,
    customColor: opts.customColor ?? null,
    modules: [...(opts.modules ?? [])],
    occupancy: 0,
    jobsFilled: 0,
    capacityOverride: null,
    staffing: null,
    serviceBudget: null,
    revenue: 0,
    expenses: 0,
    profit: 0,
    powered: false,
    watered: false,
    roadConnected: false,
    landValue: clamp(state.stats?.landValue || 40, 0, 100),
    createdAtMinute: state.time.totalMinutes,
  };
  recomputeBuildingRoadConnection(state, building);
  return building;
}

export function placeBuildingInState(
  state: GameState,
  templateId: string,
  x: number,
  z: number,
  rotation: number,
  opts: NewBuildingOptions & { bypassChecks?: boolean; constructionCost?: number } = {},
): { ok: true; building: Building } | { ok: false; error: string } {
  const template = getBuildingTemplate(templateId);
  if (!template) return { ok: false, error: 'Unknown building type.' };
  const rot = Number.isFinite(rotation) ? rotation : (opts.rotation ?? 0);
  if (!opts.bypassChecks) {
    const check = canPlaceBuilding(state, template, x, z, rot);
    if (!check.valid) return { ok: false, error: check.error ?? 'Cannot build here.' };
  } else if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return { ok: false, error: 'Invalid position.' };
  }
  const building = createBuildingRecord(state, template, x, z, rot, opts);
  state.buildings.push(building);
  touched(state);
  return { ok: true, building };
}

export function removeBuildingFromState(state: GameState, id: string): boolean {
  const i = state.buildings.findIndex((b) => b.id === id);
  if (i < 0) return false;
  state.buildings.splice(i, 1);
  touched(state);
  return true;
}

export function moveBuildingInState(
  state: GameState,
  id: string,
  x: number,
  z: number,
  rotation?: number,
): { ok: true; building: Building } | { ok: false; error: string } {
  const b = state.buildings.find((e) => e.id === id);
  if (!b) return { ok: false, error: 'Building not found.' };
  const rot = rotation ?? b.rotation;
  const template = { ...buildingTemplateOf(b), width: b.width, depth: b.depth };
  const check = canPlaceBuilding(state, template, x, z, rot, { ignoreId: id, ignoreUnlock: true });
  if (!check.valid) return { ok: false, error: check.error ?? 'Cannot move there.' };
  b.x = x;
  b.z = z;
  b.rotation = rot;
  b.districtId = findDistrictAt(state, x, z)?.id ?? null;
  recomputeBuildingRoadConnection(state, b);
  touched(state);
  return { ok: true, building: b };
}

/** Places a copy of a building in the first free spot beside it. */
export function duplicateBuildingInState(
  state: GameState,
  id: string,
  opts: { instant?: boolean } = {},
): { ok: true; building: Building } | { ok: false; error: string } {
  const src = state.buildings.find((e) => e.id === id);
  if (!src) return { ok: false, error: 'Building not found.' };
  const template = getBuildingTemplate(src.templateId);
  if (!template) return { ok: false, error: 'Unknown building type.' };
  let error = 'No free space nearby.';
  for (const step of [1, 2, 3]) {
    for (const [ux, uz] of [[1, 0], [-1, 0], [0, -1], [0, 1]]) {
      const o = rotateY(ux * (template.width + 4) * step, uz * (template.depth + 4) * step, src.rotation);
      const check = canPlaceBuilding(state, template, src.x + o.x, src.z + o.z, src.rotation);
      if (check.valid) {
        const res = placeBuildingInState(state, template.id, src.x + o.x, src.z + o.z, src.rotation, {
          instant: opts.instant,
          customColor: src.customColor,
          modules: src.modules,
        });
        if (res.ok && src.skyscraper) {
          res.building.skyscraper = structuredClone(src.skyscraper);
          res.building.skyMetrics = structuredClone(src.skyMetrics);
        }
        return res;
      }
      if (check.error?.startsWith('Unlocks')) error = check.error;
    }
  }
  return { ok: false, error };
}

/** Effective capacities including level upgrades (+20% per level) and any player override. */
export function buildingCapacity(b: Building): { housing: number; jobs: number; service: number } {
  const t = buildingTemplateOf(b);
  const factor = 1 + 0.2 * (Math.max(1, b.level) - 1);
  const service = t.services?.[0]?.capacity ?? 0;
  const out = {
    housing: Math.round((t.housing ?? 0) * factor),
    jobs: Math.round((t.jobs ?? 0) * factor),
    service: Math.round(service * factor),
  };
  if (b.capacityOverride != null) {
    // The override replaces the building's primary capacity.
    if (service > 0) out.service = b.capacityOverride;
    else if (t.housing) out.housing = b.capacityOverride;
    else out.jobs = b.capacityOverride;
  }
  return out;
}

export function upgradeBuildingInState(
  state: GameState,
  id: string,
  opts: { free?: boolean } = {},
): { ok: true; cost: number; building: Building } | { ok: false; error: string } {
  const b = state.buildings.find((e) => e.id === id);
  if (!b) return { ok: false, error: 'Building not found.' };
  if (b.skyscraper) return { ok: false, error: 'Edit the skyscraper design instead of upgrading it.' };
  const t = buildingTemplateOf(b);
  if (!(t.upgradable || t.housing || t.category === 'commercial')) return { ok: false, error: `${b.name} can't be upgraded.` };
  if (b.status !== 'active') return { ok: false, error: 'Only completed, working buildings can be upgraded.' };
  const maxLevel = Math.min(MAX_BUILDING_LEVEL, t.maxLevel && t.maxLevel > 1 ? t.maxLevel : MAX_BUILDING_LEVEL);
  if (b.level >= maxLevel) return { ok: false, error: 'Already at the maximum level.' };
  const cost = opts.free ? 0 : Math.round(t.cost * (0.35 + 0.15 * b.level) * 1000) / 1000;
  if (!unrestricted(state) && cost > state.municipal.finance.funds) {
    return { ok: false, error: `Not enough funds — upgrade costs ₹${cost.toFixed(2)}M.` };
  }
  const added = Math.max(1, Math.round(t.floors * 0.15));
  const perFloor = b.height / Math.max(1, b.floors);
  const before = 1 + 0.2 * (b.level - 1);
  b.level++;
  const after = 1 + 0.2 * (b.level - 1);
  b.floors += added;
  b.height = Math.round((b.height + added * perFloor) * 10) / 10;
  // capacityOverride is the persisted capacity, so upgrades are visible to every consumer of it.
  const base = t.services?.[0]?.capacity || t.housing || t.jobs || 0;
  if (b.capacityOverride != null) b.capacityOverride = Math.round((b.capacityOverride * after) / before);
  else if (base) b.capacityOverride = Math.round(base * after);
  b.constructionCost += cost;
  b.lastUpgradeMinute = state.time.totalMinutes;
  touched(state);
  return { ok: true, cost, building: b };
}
