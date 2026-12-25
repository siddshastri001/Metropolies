/**
 * Structure specs for the designers. Defaults come from `defaultStructureSpec`;
 * the blank records below only keep the editors usable if it returns nothing.
 */
import type { BridgeSpec, BridgeType, Corridor, ElevatedSpec, TunnelSpec, TunnelType } from '../core/infra';
import { defaultElevatedSpec, defaultStructureSpec } from '../world/structures';

/** Underground level n sits at about 6 + 10·(n−1) metres (EXPANSION_01). */
export const depthForLevel = (level: number): number => 6 + 10 * (level - 1);

export function bridgeSpec(type: BridgeType, corridor: Corridor): BridgeSpec {
  const s = defaultStructureSpec(corridor, 'bridge', type);
  if (s?.kind === 'bridge') return structuredClone(s);
  const rail = corridor === 'rail' || corridor === 'metro' || corridor === 'tram';
  return {
    kind: 'bridge', type, deckCount: type === 'multi_level' ? 2 : 1, deckSpacing: 7, pierSpacing: 40, pierWidth: 3, pierDepth: 3,
    towerHeight: 0, material: 'concrete', railing: 'steel', barriers: !rail, lights: true, sidewalks: corridor === 'road' || corridor === 'pedestrian',
    bikeLanes: corridor === 'bicycle', tracks: rail ? 2 : 0, clearance: 8, decorations: [],
  };
}

export function tunnelSpec(type: TunnelType, corridor: Corridor, level = 1): TunnelSpec {
  const s = defaultStructureSpec(corridor, 'tunnel', type);
  const rail = type === 'railway' || type === 'metro' || type === 'tram' || type === 'freight';
  const base: TunnelSpec = s?.kind === 'tunnel' ? structuredClone(s) : {
    kind: 'tunnel', type, level, depth: depthForLevel(level), width: 10, height: 6, lanes: rail ? 0 : 2, tracks: rail ? 2 : 0,
    ventilation: 'mechanical', lighting: 'led', drainage: true, emergencyExitSpacing: 250, safetyEquipment: true,
    wallMaterial: 'concrete', floorMaterial: rail ? 'ballast' : 'asphalt', portalStyle: 'plain',
  };
  return { ...base, level, depth: depthForLevel(level) };
}

export function elevatedSpec(): ElevatedSpec {
  return structuredClone(defaultElevatedSpec());
}
