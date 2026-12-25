/**
 * Private development between construction updates and organic zone growth.
 *
 * - `updateConstruction` advances buildings that are still being built; they become
 *   'active' once `constructionProgress` reaches 1.
 * - `runZoneGrowth` occasionally develops an empty zoned cell when there is demand and
 *   a road nearby. Every placement goes through the regular world placement checks
 *   (road access, slopes, overlaps, unlocks), so growth can never create invalid cities.
 */
import type { GameState, ZoneType } from '../core/types';
import { CELL_SIZE, GRID_CELLS, HALF_WORLD } from '../core/types';
import { zoneFromCode } from '../core/zones';
import { canPlaceBuilding, placeBuildingInState } from '../world/buildings';
import { getBuildingTemplate, templatesForZone } from '../world/catalog';

export const GROWTH_INTERVAL_MINUTES = 240; // one growth opportunity per 4 simulated hours
const GROWTH_ATTEMPTS_PER_TICK = 18;
const GROWTH_BUILDING_SOFT_CAP = 1800;
const MIN_DEMAND = 18;

export interface GrowthRng {
  next: () => number;
}

/** Advance buildings that are under construction. Returns the number that finished this tick. */
export function updateConstruction(
  state: GameState,
  _dtMinutes: number,
  _ctx: { notify: (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => void },
): number {
  const totalMinutes = state.time.totalMinutes;
  let finished = 0;
  for (const b of state.buildings) {
    if (b.status !== 'construction') continue;
    const days = Math.max(1, b.constructionDays ?? 1);
    // Progress is derived from elapsed simulated time; no extra persisted field is needed.
    const startedAt = b.createdAtMinute ?? 0;
    const elapsedDays = (totalMinutes - startedAt) / 1440;
    const progress = Math.min(1, Math.max(0, elapsedDays / days));
    b.constructionProgress = Math.round(progress * 1000) / 1000;
    if (progress >= 1) {
      b.status = 'active';
      b.constructionProgress = 1;
      finished++;
      state.revisions.buildings++;
    }
  }
  if (finished > 0) state.stats.buildings = state.buildings.length;
  return finished;
}

function clampDemand(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
}

function demandForZone(state: GameState, zone: ZoneType): number {
  const d = state.municipal?.business?.demand;
  if (!d) return 50;
  if (zone.startsWith('res_')) return clampDemand(d.residential);
  if (zone.startsWith('ind_')) return clampDemand(d.industrial);
  if (zone === 'com_office' || zone === 'com_business' || zone === 'com_financial') {
    return clampDemand(Math.max(d.office, d.commercial));
  }
  if (zone.startsWith('com_')) return clampDemand(d.commercial);
  return 0; // special zones never auto-grow
}

/** Pick a template for the zone that is currently unlocked by population. */
function pickGrowthTemplate(state: GameState, zone: ZoneType, rng: GrowthRng): string | null {
  const list = templatesForZone(zone);
  if (!list.length) return null;
  const pop = Math.max(state.stats?.population ?? 0, state.citizens?.population ?? 0);
  const eligible = list.filter((t, index) => index === 0 || (t.unlockPop ?? 0) <= pop);
  if (!eligible.length) return null;
  // Weight towards earlier (smaller, more common) templates while allowing the occasional landmark.
  const r = rng.next();
  const skew = r * r * 0.7 + r * 0.3;
  const index = Math.min(eligible.length - 1, Math.floor(skew * eligible.length));
  return eligible[index]?.id ?? null;
}

/**
 * Attempt to develop zoned cells. Returns the number of new buildings placed.
 * Deterministic for a given state/rng sequence.
 */
export function runZoneGrowth(state: GameState, rng: GrowthRng, attempts = GROWTH_ATTEMPTS_PER_TICK): number {
  if (!state.settings?.autoGrowZones) return 0;
  if (state.buildings.length >= GROWTH_BUILDING_SOFT_CAP) return 0;
  const cells = state.zones?.cells;
  if (!cells || cells.length !== GRID_CELLS * GRID_CELLS) return 0;

  let placed = 0;
  const seen = new Set<number>();
  for (let i = 0; i < attempts; i++) {
    const cx = Math.floor(rng.next() * GRID_CELLS);
    const cz = Math.floor(rng.next() * GRID_CELLS);
    const ci = cz * GRID_CELLS + cx;
    if (seen.has(ci)) continue;
    seen.add(ci);
    const code = cells[ci];
    if (!code) continue;
    const zone = zoneFromCode(code);
    if (!zone) continue;
    if (demandForZone(state, zone) < MIN_DEMAND) continue;
    const wx = -HALF_WORLD + (cx + 0.35 + rng.next() * 0.3) * CELL_SIZE;
    const wz = -HALF_WORLD + (cz + 0.35 + rng.next() * 0.3) * CELL_SIZE;
    const templateId = pickGrowthTemplate(state, zone, rng);
    if (!templateId) continue;
    if (tryGrowAt(state, templateId, wx, wz, rng)) placed++;
  }
  if (placed > 0) state.revisions.buildings++;
  return placed;
}

function tryGrowAt(state: GameState, templateId: string, x: number, z: number, rng: GrowthRng): boolean {
  const tpl = getBuildingTemplate(templateId);
  if (!tpl) return false;
  let rotation = Math.floor(rng.next() * 4) * (Math.PI / 2);
  const check = canPlaceBuilding(state, tpl, x, z, rotation);
  if (!check.valid) {
    if (check.snappedRotation === undefined) return false;
    const snapped = check.snappedRotation;
    if (!canPlaceBuilding(state, tpl, x, z, snapped).valid) return false;
    rotation = snapped;
  } else if (check.snappedRotation !== undefined && rng.next() < 0.65) {
    rotation = check.snappedRotation;
  }
  const res = placeBuildingInState(state, templateId, x, z, rotation, { rotation });
  return res.ok;
}
