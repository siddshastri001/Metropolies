/**
 * Narrow bridge between the lead-owned Game and the world / municipal catalogues.
 * Keeps Game.ts from depending on the exact module layout of agent-owned folders.
 */
import type { GameState } from '../core/types';
import { nearestRoadPoint } from '../world/roads';
import {
  BUILDING_CATALOG,
  DECORATION_CATALOG,
  findZoneTemplate,
  getBuildingTemplate,
  getDecorationDef,
  templatesForZone,
} from '../world/catalog';
import { DEPARTMENT_DEF_BY_ID, POLICY_DEFS } from '../sim/municipal/catalog';

export {
  BUILDING_CATALOG,
  DECORATION_CATALOG,
  findZoneTemplate,
  getBuildingTemplate,
  getDecorationDef,
  templatesForZone,
  POLICY_DEFS,
};

export function departmentExists(id: string): boolean {
  return !!DEPARTMENT_DEF_BY_ID[id as keyof typeof DEPARTMENT_DEF_BY_ID];
}

/** Snap a click to the nearest road centreline within `tolerance` metres. */
export function snapToRoad(
  state: GameState,
  x: number,
  z: number,
  tolerance = 45,
): { x: number; z: number; roadId: string; dist: number } | null {
  const hit = nearestRoadPoint(state, x, z, tolerance);
  if (!hit) return null;
  return { x: hit.x, z: hit.z, roadId: hit.roadId, dist: hit.dist };
}
