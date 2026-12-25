/** Resolved per-road geometry and engineering spec (Expansion 01). Everything the mesh builders need, derived once per road edit. */
import { clamp, sampleRoadPath, smoothstep } from '../core/geometry';
import type { BridgeSpec, Corridor, ElevatedSpec, TunnelSpec } from '../core/infra';
import type { Road, RoadTypeDef } from '../core/types';
import { BIKE_LANE_WIDTH, PARKING_WIDTH, resolveRoadSpec, roadCorridor } from '../world/roads';
import type { HeightAt, RoadGeo, RoadPoint3 } from './roadNetwork';

export const CORRIDOR_ID: Record<Corridor, number> = { road: 0, rail: 1, metro: 2, tram: 3, pedestrian: 4, bicycle: 5, utility: 6, freight: 7, water: 8 };
export const RAIL_CORRIDORS = new Set<Corridor>(['rail', 'metro', 'tram', 'freight']);
export const TUNNEL_LEVELS = 5;

const num = (v: unknown, fallback: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? clamp(v, lo, hi) : fallback);

/** Fill gaps in a (possibly partial) bridge spec with sane engineering values. */
/** Pylons and stays only suit a plain straight crossing, never ramps or custom profiles. */
const isStraight = (r: Road, length: number): boolean => { const a = r.points[0], b = r.points[r.points.length - 1]; return !r.elevations && !r.level && Math.hypot(b.x - a.x, b.z - a.z) > length * 0.985; };
function bridgeSpec(road: Road, corridor: Corridor, length: number, hw: number): BridgeSpec {
  const s = road.structure?.kind === 'bridge' ? road.structure : null, type = s?.type ?? (corridor === 'pedestrian' || corridor === 'bicycle' ? 'pedestrian' : RAIL_CORRIDORS.has(corridor) ? 'railway' : corridor === 'water' ? 'aqueduct' : road.interchangeId ? 'box_girder' : length > 260 && isStraight(road, length) ? 'cable_stayed' : 'beam');
  return {
    kind: 'bridge', type, deckCount: Math.round(num(s?.deckCount, 1, 1, 4)), deckSpacing: num(s?.deckSpacing, 6.5, 4.5, 15),
    pierSpacing: num(s?.pierSpacing, type === 'aqueduct' ? 14 : type === 'pedestrian' ? 18 : 32, 8, 1500), pierWidth: num(s?.pierWidth, Math.max(1.4, hw * 0.24), 0.4, 14), pierDepth: num(s?.pierDepth, 2, 0.4, 14),
    towerHeight: num(s?.towerHeight, 0, 6, 320), material: s?.material ?? 'concrete', railing: s?.railing ?? 'concrete', barriers: s?.barriers ?? false, lights: s?.lights ?? true,
    sidewalks: s?.sidewalks ?? true, bikeLanes: s?.bikeLanes ?? false, tracks: Math.round(num(s?.tracks, 0, 0, 8)), clearance: num(s?.clearance, 8, 1, 90), colour: s?.colour, decorations: s?.decorations ?? [],
  };
}
function tunnelSpec(road: Road, c: Corridor): TunnelSpec {
  const s = road.structure?.kind === 'tunnel' ? road.structure : null, depth = num(s?.depth, Math.max(4, Math.abs(road.heightOffset || 6)), 3, 80);
  const type = s?.type ?? (c === 'rail' ? 'railway' : c === 'metro' || c === 'tram' || c === 'pedestrian' || c === 'freight' || c === 'utility' ? c : 'road');
  return {
    kind: 'tunnel', type, level: Math.round(num(s?.level, road.level && road.level < 0 ? -road.level : Math.round((depth - 6) / 10) + 1, 1, TUNNEL_LEVELS)), depth, width: num(s?.width, 0, 2, 60), height: num(s?.height, 5.4, 2.4, 14),
    lanes: s?.lanes ?? 0, tracks: s?.tracks ?? 0, ventilation: s?.ventilation ?? 'jet_fans', lighting: s?.lighting ?? 'led', drainage: s?.drainage ?? true, emergencyExitSpacing: s ? num(s.emergencyExitSpacing, 0, 15, 2000) : 150,
    safetyEquipment: s?.safetyEquipment ?? true, wallMaterial: s?.wallMaterial ?? 'concrete', floorMaterial: s?.floorMaterial ?? (RAIL_CORRIDORS.has(c) ? 'ballast' : 'asphalt'), portalStyle: s?.portalStyle ?? 'plain', colour: s?.colour,
  };
}

export function buildRoadGeo(road: Road, index: number, heightAt: HeightAt, spacing: number, uid = index): RoadGeo | null {
  const samples = sampleRoadPath(road, heightAt, spacing);
  if (samples.length < 2 || !(samples[0].length > 0.5) || samples.some((p) => !Number.isFinite(p.x + p.y + p.z))) return null;
  const st = road.structure, corridor: Corridor = roadCorridor(road), length = samples[0].length;
  const tunnelled = road.elevation === 'tunnel' || (st?.kind === 'tunnel' && road.elevation !== 'bridge');
  const raised = !tunnelled && (road.elevation === 'bridge' || st?.kind === 'bridge' || st?.kind === 'elevated' || !!road.elevations?.some((e) => Math.abs(e) > 0.4));
  const spec: RoadTypeDef = { ...resolveRoadSpec(road) }, tags = new Set(spec.tags ?? []);
  if (road.parkingLanes !== undefined) spec.hasParking = road.parkingLanes;
  if (corridor !== 'road') { spec.hasParking = spec.hasBikeLane = false; tags.delete('trees'); tags.delete('bus_lane'); tags.delete('toll'); }
  if (corridor === 'pedestrian') tags.add('pedestrian');
  if (corridor === 'bicycle') tags.add('bike');
  if (RAIL_CORRIDORS.has(corridor) || corridor === 'water' || corridor === 'utility') spec.sidewalkWidth = 0;
  if (raised && st?.kind === 'bridge') { if (!st.sidewalks) spec.sidewalkWidth = 0; else if (corridor === 'road' && spec.sidewalkWidth < 1.2) spec.sidewalkWidth = 1.5; if (st.bikeLanes && corridor === 'road') spec.hasBikeLane = true; }
  const hw = (spec.laneCount * spec.laneWidth + spec.medianWidth) / 2 + (spec.hasBikeLane ? BIKE_LANE_WIDTH : 0) + (spec.hasParking ? PARKING_WIDTH : 0);
  if (RAIL_CORRIDORS.has(corridor)) {
    // re-divide the carriageway into railway tracks at a realistic spacing
    const want = (st?.kind === 'bridge' || st?.kind === 'tunnel' ? st.tracks : 0) || spec.laneCount, n = clamp(Math.round(want), 1, Math.max(1, Math.floor((hw * 2) / 3.4)));
    spec.laneCount = n; spec.laneWidth = (hw * 2) / n; spec.medianWidth = 0; spec.surface = 'gravel';
  }
  const g: RoadGeo = {
    road, index, uid, spec, samples, length, hw, sw: spec.sidewalkWidth, tags, sections: [], corridor, mode: tunnelled ? 'tunnel' : raised ? 'deck' : 'ground',
    bridge: null, elevated: null, tunnel: null, gap: null, crossings: [],
  };
  if (g.mode === 'tunnel') g.tunnel = tunnelSpec(road, corridor);
  else if (g.mode === 'deck') {
    if (st?.kind === 'elevated' || (st?.kind !== 'bridge' && road.elevation !== 'bridge')) {
      const s = st?.kind === 'elevated' ? st : null;
      g.elevated = { kind: 'elevated', levels: Math.round(num(s?.levels, 1, 1, 4)), pillarSpacing: num(s?.pillarSpacing, 30, 8, 120), pillarWidth: num(s?.pillarWidth, 1.8, 0.4, 10), material: s?.material ?? 'concrete', lights: s?.lights ?? true, barriers: s?.barriers ?? true, maxSlope: s?.maxSlope ?? 0.06, colour: s?.colour };
    } else g.bridge = bridgeSpec(road, corridor, length, hw);
    if (!(g.bridge?.lights ?? g.elevated?.lights ?? true)) g.noLamps = true;
  }
  if (g.mode !== 'ground') { g.gap = new Float32Array(samples.length); samples.forEach((p, i) => { g.gap![i] = p.y - 0.15 - heightAt(p.x, p.z); }); }
  return g;
}

/** Signed clearance of the centreline above (+) or below (-) the terrain. */
export function gapAt(g: RoadGeo, s: number): number {
  if (!g.gap) return 0;
  const n = g.gap.length - 1, f = clamp((s / g.length) * n, 0, n), i = Math.min(n - 1, Math.floor(f));
  return g.gap[i] + (g.gap[i + 1] - g.gap[i]) * (f - i);
}

/**
 * Height of the road surface at a point beside centreline point `p`. Ground roads drape on the terrain; decks and tunnels
 * are level across, easing into the draped shape where they come down to grade so they meet ground roads without a step.
 */
export function surfaceY(g: RoadGeo, h: HeightAt, p: RoadPoint3, x: number, z: number): number {
  const drape = h(x, z) + 0.15;
  if (g.mode === 'ground') return drape;
  const w = smoothstep(0.3, 1.6, Math.abs(p.y - 0.15 - h(p.x, p.z)));
  return w >= 1 ? p.y : drape + (p.y - drape) * w;
}

/** Road centrelines hashed for "what passes underneath here" queries. */
export class RoadIndex {
  private cells = new Map<number, { g: RoadGeo; x: number; y: number; z: number }[]>();
  constructor(geos: RoadGeo[]) {
    for (const g of geos) {
      if (g.mode === 'tunnel') continue;
      for (const p of g.samples) { const k = this.key(Math.floor(p.x / 32), Math.floor(p.z / 32)); const l = this.cells.get(k); if (l) l.push({ g, x: p.x, y: p.y, z: p.z }); else this.cells.set(k, [{ g, x: p.x, y: p.y, z: p.z }]); }
    }
  }
  private key(x: number, z: number): number { return (x + 512) * 2048 + z + 512; }
  /** Does another carriageway below `top` lie within `r` metres of the point? */
  blocked(self: RoadGeo, x: number, z: number, top: number, r: number): boolean {
    const C = 32, cx = Math.floor(x / C), cz = Math.floor(z / C);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of this.cells.get(this.key(cx + i, cz + j)) ?? []) {
      if (p.g === self || p.y > top) continue;
      const reach = p.g.hw + p.g.sw + r, dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < reach * reach) return true;
    }
    return false;
  }
}
export type { BridgeSpec, ElevatedSpec, TunnelSpec };
