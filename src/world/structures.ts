/**
 * Bridge / tunnel / elevated engineering rules (Expansion 01). OWNER: World agent.
 * Money in ₹ millions. Extra cost and structural maintenance apply only to roads that carry `structure`,
 * so legacy bridges and tunnels keep their old price.
 */
import type { BridgeSpec, BridgeType, Corridor, ElevatedSpec, StructureSpec, TunnelSpec, TunnelType } from '../core/infra';
import { distanceToSegment, sampleRoadPath, type RoadLike, type RoadSample } from '../core/geometry';
import type { Building, GameState, NewRoadSpec, Road, RoadElevation, TerrainState } from '../core/types';
import { minCurveRadius } from './curves';
import { resolveRoadSpec, roadCorridor, roadHalfWidth, segmentRectDistance } from './roads';
import { sampleHeight, terrainAt } from './terrain';

export interface StructureAnalysis {
  errors: string[];
  warnings: string[];
  /** Extra construction cost on top of the base road cost (₹ millions). */
  extraCost: number;
  monthlyMaintenance: number;
  /** Design capacity (vehicles/h or trains/h). */
  capacity: number;
  /** Clearances: highest water/ground level under the deck, and span lengths. */
  lengthM: number;
  maxSpanM: number;
}

interface BridgeRule {
  label: string;
  maxSpan: number;
  /** Deepest water a pier / tower foundation can stand in (m). */
  maxWater: number;
  defaultSpan: number;
  /** Extra cost per metre (₹M) and monthly upkeep per metre (₹). */
  extraPerM: number;
  upkeepPerM: number;
}

const rule = (label: string, maxSpan: number, maxWater: number, defaultSpan: number, extraPerM: number, upkeepPerM: number): BridgeRule =>
  ({ label, maxSpan, maxWater, defaultSpan, extraPerM, upkeepPerM });

export const BRIDGE_RULES: Record<BridgeType, BridgeRule> = {
  beam: rule('Beam bridge', 60, 20, 30, 0.002, 150),
  box_girder: rule('Box girder bridge', 200, 35, 70, 0.006, 200),
  truss: rule('Truss bridge', 150, 30, 80, 0.007, 350),
  arch: rule('Arch bridge', 300, 30, 90, 0.01, 280),
  cantilever: rule('Cantilever bridge', 550, 45, 180, 0.016, 380),
  cable_stayed: rule('Cable-stayed bridge', 1100, 60, 250, 0.028, 550),
  suspension: rule('Suspension bridge', 2500, 80, 600, 0.04, 700),
  movable: rule('Movable bridge', 100, 15, 50, 0.02, 900),
  bascule: rule('Bascule bridge', 80, 15, 40, 0.018, 850),
  drawbridge: rule('Drawbridge', 40, 10, 25, 0.012, 800),
  pedestrian: rule('Footbridge', 100, 15, 25, 0.001, 80),
  railway: rule('Railway bridge', 120, 35, 40, 0.01, 400),
  highway: rule('Highway bridge', 100, 30, 40, 0.008, 300),
  multi_level: rule('Multi-level bridge', 150, 35, 50, 0.022, 500),
  aqueduct: rule('Aqueduct', 50, 20, 25, 0.009, 250),
};

const MOVABLE: ReadonlySet<BridgeType> = new Set<BridgeType>(['movable', 'bascule', 'drawbridge']);

export const MAX_SLOPE: Record<Corridor, number> = {
  road: 0.09, rail: 0.035, metro: 0.045, tram: 0.07, pedestrian: 0.125, bicycle: 0.1, utility: 0.3, freight: 0.025, water: 0.02,
};
/** Required vertical gap between crossing structures (m). */
const CLEARANCE: Record<Corridor, number> = { road: 6, rail: 8, metro: 8, tram: 6, pedestrian: 4, bicycle: 4, utility: 4, freight: 8, water: 4 };
const TRACKED: ReadonlySet<Corridor> = new Set<Corridor>(['rail', 'metro', 'tram', 'freight']);

export const levelDepth = (level: number): number => 6 + 10 * (Math.min(5, Math.max(1, Math.round(level))) - 1);

export function defaultElevatedSpec(): ElevatedSpec {
  return { kind: 'elevated', levels: 1, pillarSpacing: 35, pillarWidth: 2.4, material: 'concrete', lights: true, barriers: true, maxSlope: 0.07 };
}

export function defaultStructureSpec(corridor: Corridor, elevation: RoadElevation, type?: BridgeType | TunnelType): StructureSpec | undefined {
  if (elevation === 'bridge') {
    const byCorridor: Partial<Record<Corridor, BridgeType>> = {
      rail: 'railway', metro: 'railway', freight: 'railway', tram: 'box_girder', pedestrian: 'pedestrian', bicycle: 'pedestrian', water: 'aqueduct',
    };
    const t = type && type in BRIDGE_RULES ? (type as BridgeType) : (byCorridor[corridor] ?? 'beam');
    const small = t === 'pedestrian';
    const spec: BridgeSpec = {
      kind: 'bridge', type: t, deckCount: t === 'multi_level' ? 2 : 1, deckSpacing: 8, pierSpacing: BRIDGE_RULES[t].defaultSpan,
      pierWidth: small ? 1 : 3, pierDepth: small ? 1 : 3, towerHeight: 0,
      material: t === 'truss' || t === 'suspension' || t === 'cable_stayed' || MOVABLE.has(t) ? 'steel' : t === 'aqueduct' ? 'stone' : 'concrete',
      railing: 'steel', barriers: !small, lights: t !== 'aqueduct', sidewalks: !TRACKED.has(corridor), bikeLanes: false,
      tracks: TRACKED.has(corridor) ? 2 : 0, clearance: MOVABLE.has(t) ? 12 : 5, decorations: [],
    };
    return spec;
  }
  if (elevation === 'tunnel') {
    const byCorridor: Partial<Record<Corridor, TunnelType>> = {
      rail: 'railway', metro: 'metro', tram: 'tram', pedestrian: 'pedestrian', bicycle: 'pedestrian', freight: 'freight', utility: 'utility', water: 'utility',
    };
    const t = (type && !(type in BRIDGE_RULES && type !== 'highway' && type !== 'railway' && type !== 'pedestrian') ? (type as TunnelType) : byCorridor[corridor]) ?? 'road';
    const small = t === 'pedestrian' || t === 'utility' || t === 'service';
    const spec: TunnelSpec = {
      kind: 'tunnel', type: t, level: t === 'metro' ? 2 : 1, depth: levelDepth(t === 'metro' ? 2 : 1), width: small ? 5 : 12, height: small ? 3.5 : 6,
      lanes: TRACKED.has(corridor) ? 0 : 2, tracks: TRACKED.has(corridor) ? 2 : 0, ventilation: small ? 'natural' : 'mechanical', lighting: 'led',
      drainage: true, emergencyExitSpacing: t === 'utility' ? 0 : 300, safetyEquipment: true, wallMaterial: 'concrete',
      floorMaterial: TRACKED.has(corridor) ? 'ballast' : small ? 'concrete' : 'asphalt', portalStyle: 'arched',
    };
    return spec;
  }
  return undefined;
}

/* ------------------------------ pricing ----------------------------- */

const VENT_COST = { none: 0, natural: 0.0003, mechanical: 0.0025, jet_fans: 0.004, longitudinal: 0.0035 };
const LIGHT_COST = { none: 0, basic: 0.0004, led: 0.0008, led_adaptive: 0.0012 };

/** Pure pricing of the `structure` block, shared by estimates and validation. */
export function structureExtraCost(spec: Pick<NewRoadSpec, 'structure' | 'points' | 'elevation' | 'heightOffset'>, length: number, terrain?: TerrainState): number {
  const s = spec.structure;
  if (!s || length <= 0) return 0;
  const height = spec.heightOffset ?? 9;
  if (s.kind === 'bridge') {
    const r = BRIDGE_RULES[s.type];
    if (!r) return 0;
    let cost = length * r.extraPerM * (1 + 0.7 * (Math.max(1, s.deckCount) - 1));
    const spacing = Math.max(10, s.pierSpacing);
    const piers = Math.max(0, Math.ceil(length / spacing) - 1);
    let water = 0;
    if (terrain && spec.points.length >= 2) {
      const a = spec.points[0];
      const b = spec.points[spec.points.length - 1];
      water = Math.max(0, terrain.waterLevel - sampleHeight(terrain, (a.x + b.x) / 2, (a.z + b.z) / 2));
    }
    cost += piers * (height + water * 2) * (s.pierWidth * s.pierDepth) * 0.002;
    if (s.type === 'suspension' || s.type === 'cable_stayed') cost += 2 * (s.towerHeight || Math.min(spacing, length) / (s.type === 'suspension' ? 9 : 5)) * 0.15;
    return cost;
  }
  if (s.kind === 'tunnel') {
    const section = (s.width * s.height) / 72;
    const depthFactor = 1 + Math.max(0, s.depth - 6) / 40;
    let perM = 0.008 * section * depthFactor + VENT_COST[s.ventilation] + LIGHT_COST[s.lighting];
    if (s.drainage) perM += 0.0008;
    if (s.safetyEquipment) perM += 0.0006;
    const exits = s.emergencyExitSpacing > 0 ? Math.floor(length / s.emergencyExitSpacing) : 0;
    return length * perM + exits * 0.4;
  }
  return length * 0.0015 * s.levels + Math.ceil(length / Math.max(10, s.pillarSpacing)) * height * s.pillarWidth * 0.002;
}

/** Monthly upkeep (₹M) of the structure itself. */
export function structureMaintenance(road: Pick<Road, 'structure'>, length: number): number {
  const s = road.structure;
  if (!s) return 0;
  let perM: number;
  if (s.kind === 'bridge') perM = (BRIDGE_RULES[s.type]?.upkeepPerM ?? 200) * Math.max(1, s.deckCount);
  else if (s.kind === 'tunnel') {
    perM = 250 + VENT_COST[s.ventilation] * 1e5 + LIGHT_COST[s.lighting] * 1e5 + (s.drainage ? 60 : 0) + (s.safetyEquipment ? 50 : 0);
  } else perM = 100 * s.levels;
  return (perM * length) / 1e6;
}

/* ----------------------------- geometry ----------------------------- */

type Spec = NewRoadSpec | Road;

const profile = (state: GameState, r: Spec, spacing: number): RoadSample[] =>
  sampleRoadPath(r as RoadLike, terrainAt(state.terrain), spacing);

const atSurface = (terrain: TerrainState, p: RoadSample): boolean => Math.abs(p.y - 0.15 - sampleHeight(terrain, p.x, p.z)) < 1.5;

function crossing(a: RoadSample, b: RoadSample, c: RoadSample, d: RoadSample): { u: number; v: number } | null {
  const rx = b.x - a.x;
  const rz = b.z - a.z;
  const sx = d.x - c.x;
  const sz = d.z - c.z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const u = ((c.x - a.x) * sz - (c.z - a.z) * sx) / den;
  const v = ((c.x - a.x) * rz - (c.z - a.z) * rx) / den;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
}

const boundsOf = (pts: { x: number; z: number }[]) => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ };
};

const asphaltHalf = (r: Spec): number => {
  const s = resolveRoadSpec(r);
  return (s.laneCount * s.laneWidth + s.medianWidth) / 2;
};

/** First 3D conflict with an existing road, or null. */
function roadConflict(state: GameState, spec: NewRoadSpec, samples: RoadSample[], opts: { ignoreRoadId?: string; interchangeId?: string }): string | null {
  const box = boundsOf(samples);
  const corridor = roadCorridor(spec);
  const simple = (spec.elevation ?? 'ground') === 'ground' && !spec.elevations;
  const length = samples[samples.length - 1].s;
  const interchange = opts.interchangeId ?? spec.interchangeId;
  for (const other of state.roads) {
    if (other.id === opts.ignoreRoadId) continue;
    // Ordinary streets meeting ordinary streets are junctions, never conflicts.
    if (simple && other.elevation === 'ground' && !other.elevations) continue;
    const xs = other.points.map((p) => p.x);
    const zs = other.points.map((p) => p.z);
    const pad = 150;
    if (Math.min(...xs) - pad > box.maxX || Math.max(...xs) + pad < box.minX || Math.min(...zs) - pad > box.maxZ || Math.max(...zs) + pad < box.minZ) continue;
    const theirs = profile(state, other, 6);
    if (theirs.length < 2) continue;
    const otherLength = theirs[theirs.length - 1].s;
    const same = !!interchange && other.interchangeId === interchange;
    const need = Math.max(CLEARANCE[corridor], CLEARANCE[roadCorridor(other)]);
    // Connections (ramp tapers, portals meeting a street) are allowed close to either road's end.
    const margin = same ? 60 : 12;
    const nearEnd = (a: number, b: number): boolean => a < margin || a > length - margin || b < margin || b > otherLength - margin;
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      for (let j = 0; j < theirs.length - 1; j++) {
        const c = theirs[j];
        const d = theirs[j + 1];
        if (Math.min(a.x, b.x) > Math.max(c.x, d.x) || Math.max(a.x, b.x) < Math.min(c.x, d.x)) continue;
        if (Math.min(a.z, b.z) > Math.max(c.z, d.z) || Math.max(a.z, b.z) < Math.min(c.z, d.z)) continue;
        const hit = crossing(a, b, c, d);
        if (!hit) continue;
        const gap = Math.abs(a.y + (b.y - a.y) * hit.u - (c.y + (d.y - c.y) * hit.v));
        if (gap >= need) continue;
        const atA = a.s + (b.s - a.s) * hit.u;
        const atB = c.s + (d.s - c.s) * hit.v;
        if (gap < 2.5 && (nearEnd(atA, atB) || (atSurface(state.terrain, a) && atSurface(state.terrain, c)))) continue;
        if (same && nearEnd(atA, atB)) continue;
        return `Collides with ${other.name ?? 'a road'}: only ${gap.toFixed(1)} m vertical clearance (needs ${need} m).`;
      }
    }
    if (same) continue;
    // Stacked alignments running on top of each other.
    const reach = (asphaltHalf(spec) + asphaltHalf(other)) * 0.6;
    let run = 0;
    for (const p of samples) {
      if (p.s < 30 || p.s > length - 30) continue;
      let overlapping = false;
      for (let j = 0; j < theirs.length - 1 && !overlapping; j++) {
        const c = theirs[j];
        const d = theirs[j + 1];
        if (c.s < 30 || d.s > otherLength - 30) continue;
        const near = distanceToSegment(p.x, p.z, c.x, c.z, d.x, d.z);
        overlapping = near.dist < reach && Math.abs(p.y - (c.y + (d.y - c.y) * near.t)) < need;
      }
      run = overlapping ? run + 1 : 0;
      if (run > 8) return `Overlaps ${other.name ?? 'a road'} without enough vertical clearance.`;
    }
  }
  return null;
}

const basementDepth = (b: Building): number => (b.skyscraper ? b.skyscraper.basementFloors * 3.5 : b.floors > 8 ? 7 : 3);

function buildingConflict(state: GameState, spec: NewRoadSpec, samples: RoadSample[]): string | null {
  const tunnel = spec.elevation === 'tunnel';
  if (!tunnel && spec.elevation !== 'bridge' && !spec.elevations) return null; // ground footprint is checked by roads.ts
  const half = roadHalfWidth(spec);
  const box = boundsOf(samples);
  const roof = spec.structure?.kind === 'tunnel' ? spec.structure.height : 6;
  for (const b of state.buildings) {
    const reach = Math.hypot(b.width, b.depth) / 2 + half;
    if (b.x + reach < box.minX || b.x - reach > box.maxX || b.z + reach < box.minZ || b.z - reach > box.maxZ) continue;
    const base = sampleHeight(state.terrain, b.x, b.z);
    for (let i = 0; i < samples.length - 1; i++) {
      const p = samples[i];
      const q = samples[i + 1];
      if (distanceToSegment(b.x, b.z, p.x, p.z, q.x, q.z).dist > reach) continue;
      if (segmentRectDistance(p.x, p.z, q.x, q.z, b.x, b.z, b.width, b.depth, b.rotation) >= half - 0.1) continue;
      const y = (p.y + q.y) / 2;
      if (tunnel) {
        if (y + roof > base - basementDepth(b) - 1) return `Tunnel would hit the basement of ${b.name} — go deeper.`;
      } else if (y - 2 < base + b.height) return `Deck would collide with ${b.name}.`;
    }
  }
  return null;
}

/* ----------------------------- analysis ----------------------------- */

/** Validate + price a structure against terrain, water, other roads/structures and underground levels. */
export function analyzeStructure(state: GameState, spec: NewRoadSpec, opts: { ignoreRoadId?: string; interchangeId?: string } = {}): StructureAnalysis {
  const out: StructureAnalysis = { errors: [], warnings: [], extraCost: 0, monthlyMaintenance: 0, capacity: 0, lengthM: 0, maxSpanM: 0 };
  const samples = profile(state, spec, 5);
  if (samples.length < 2) return out;
  const length = samples[samples.length - 1].s;
  const corridor = roadCorridor(spec);
  const elevation = spec.elevation ?? 'ground';
  const road = resolveRoadSpec(spec);
  const s = spec.structure;
  const water = state.terrain.waterLevel;
  const ground = samples.map((p) => sampleHeight(state.terrain, p.x, p.z));
  const error = (m: string): void => void out.errors.push(m);

  out.lengthM = length;
  out.extraCost = structureExtraCost(spec, length, state.terrain);
  out.monthlyMaintenance = structureMaintenance(spec, length);
  const tracks = s?.kind === 'bridge' || s?.kind === 'tunnel' ? s.tracks || road.laneCount : road.laneCount;
  out.capacity =
    corridor === 'rail' || corridor === 'freight' ? tracks * 24
    : corridor === 'metro' ? tracks * 30
    : corridor === 'tram' ? tracks * 40
    : corridor === 'pedestrian' ? Math.round(road.laneCount * road.laneWidth * 3000)
    : corridor === 'utility' || corridor === 'water' ? 0
    : road.laneCount * (road.speedLimit >= 80 ? 2000 : 1200) * (corridor === 'bicycle' ? 2 : 1);

  if (s?.kind === 'bridge' && elevation !== 'bridge') error('A bridge design needs bridge elevation.');
  if (s?.kind === 'tunnel' && elevation !== 'tunnel') error('A tunnel design needs tunnel elevation.');

  const wet = ground.some((h) => h < water);
  if (elevation === 'bridge') {
    if (samples.some((p, i) => p.y < ground[i] - 2)) error('Deck would cut into the terrain — raise the structure.');
    if (samples.some((p, i) => ground[i] < water && p.y < water + 0.5)) error('Bridge deck would be under water — raise it or end it on land.');
  }

  if (s?.kind === 'bridge') {
    const r = BRIDGE_RULES[s.type];
    if (!r) error('Unknown bridge type.');
    else {
      const span = Math.min(length, Math.max(1, s.pierSpacing));
      out.maxSpanM = span;
      if (span > r.maxSpan) error(`${r.label} spans at most ${r.maxSpan} m between supports.`);
      if (span < 10) error('Supports must be at least 10 m apart.');
      if ((s.type === 'suspension' && length < 200) || (s.type === 'cable_stayed' && length < 100)) {
        out.warnings.push(`${r.label}s are uneconomical for short crossings.`);
      }
      for (let at = span; at < length - 1; at += span) {
        const p = samples[Math.min(samples.length - 1, Math.round((at / length) * (samples.length - 1)))];
        const depth = water - sampleHeight(state.terrain, p.x, p.z);
        if (depth > r.maxWater) {
          error(`Water is ${depth.toFixed(0)} m deep at a pier; ${r.label.toLowerCase()} foundations reach ${r.maxWater} m. Use a longer span or another type.`);
          break;
        }
      }
      if (s.type === 'pedestrian' && corridor !== 'pedestrian' && corridor !== 'bicycle') error('Footbridges only carry pedestrians and cycles.');
      if (s.type === 'aqueduct' && corridor !== 'water') error('Aqueducts carry a water channel.');
      if (corridor === 'water' && s.type !== 'aqueduct') error('Water channels need an aqueduct.');
      if (s.type === 'railway' && !TRACKED.has(corridor)) error('Railway bridges carry tracks only.');
      if (s.type === 'highway' && TRACKED.has(corridor)) error('Use a railway bridge for tracks.');
      if (s.type === 'multi_level' && s.deckCount < 2) error('A multi-level bridge needs at least two decks.');
      if (s.deckCount < 1 || s.deckCount > 4) error('Deck count must be 1–4.');
      if (s.tracks > 6) error('A deck carries at most 6 tracks.');
      const laneLimit = s.type === 'pedestrian' ? 4 : MOVABLE.has(s.type) ? 6 : s.type === 'suspension' || s.type === 'cable_stayed' || s.type === 'multi_level' ? 16 : 10;
      if (road.laneCount > laneLimit) error(`${r.label} carries at most ${laneLimit} lanes.`);
      if (MOVABLE.has(s.type) && (!wet || s.clearance <= 0)) error(`${r.label} needs navigable water and a positive clearance.`);
      const under = samples.filter((_, i) => ground[i] < water).map((p) => p.y - water);
      if (!MOVABLE.has(s.type) && under.length && Math.max(...under) < s.clearance) {
        out.warnings.push(`Only ${Math.max(...under).toFixed(1)} m above water; ships need ${s.clearance} m.`);
      }
    }
  }

  if (s?.kind === 'tunnel') {
    if (s.level < 1 || s.level > 5) error('Underground level must be 1–5.');
    if (s.emergencyExitSpacing === 0 && length > 500 && s.type !== 'utility') error('Tunnels over 500 m need emergency exits.');
    if (s.ventilation === 'none' && length > 200) error('Tunnels over 200 m need ventilation.');
    if (s.lanes > 8 || s.tracks > 6) error('Too many lanes or tracks for one bore.');
    if (!s.drainage && wet) out.warnings.push('A tunnel under water without drainage will flood.');
    if (s.lighting === 'none' && s.type !== 'utility') out.warnings.push('Unlit tunnel.');
  }

  // Gradient, over ~20 m windows. Legacy bridges/tunnels without a design or elevations are exempt.
  if (s || spec.elevations || (corridor !== 'road' && elevation === 'ground')) {
    let limit = s?.kind === 'elevated' ? Math.min(s.maxSlope, MAX_SLOPE[corridor]) : MAX_SLOPE[corridor];
    if (spec.interchangeId) limit = 0.11;
    let worst = 0;
    for (let i = 4; i < samples.length; i++) {
      const run = samples[i].s - samples[i - 4].s;
      if (run > 1) worst = Math.max(worst, Math.abs(samples[i].y - samples[i - 4].y) / run);
    }
    if (worst > limit + 0.005) error(`Gradient ${(worst * 100).toFixed(1)}% exceeds the ${(limit * 100).toFixed(1)}% limit — lengthen the approach.`);
  }

  if (s || spec.elevations || corridor !== 'road') {
    const e = corridor === 'road' || corridor === 'bicycle' ? 0.25 : 0.15;
    const needed = corridor === 'pedestrian' || corridor === 'utility' ? 0 : road.speedLimit ** 2 / (127 * e);
    const radius = minCurveRadius(spec.points, spec.closed);
    if (radius < needed * 0.6) error(`Curve radius ${radius.toFixed(0)} m is too tight for ${road.speedLimit} km/h (needs ${needed.toFixed(0)} m).`);
    else if (radius < needed) out.warnings.push(`Trains/vehicles must slow down: radius ${radius.toFixed(0)} m, ${needed.toFixed(0)} m recommended.`);
  }

  const conflict = roadConflict(state, spec, samples, opts) ?? buildingConflict(state, spec, samples);
  if (conflict) error(conflict);
  return out;
}

export interface Foundation {
  x: number;
  z: number;
  /** Distance along the road. */
  s: number;
  deckY: number;
  groundY: number;
  /** Water above the ground at this support (0 on land). */
  waterDepth: number;
  /** Pier height from ground to deck (m). */
  height: number;
}

/** Support positions of a bridge / elevated road, adapted to terrain and water (for renderer). */
export function structureFoundations(state: GameState, road: Road): Foundation[] {
  if (road.elevation !== 'bridge') return [];
  const samples = profile(state, road, 2);
  if (samples.length < 2) return [];
  const length = samples[samples.length - 1].s;
  const s = road.structure;
  const spacing = Math.max(10, s?.kind === 'bridge' ? s.pierSpacing : s?.kind === 'elevated' ? s.pillarSpacing : 30);
  const count = Math.max(1, Math.ceil(length / spacing));
  const out: Foundation[] = [];
  for (let k = 1; k < count; k++) {
    const p = samples[Math.round((k / count) * (samples.length - 1))];
    const groundY = sampleHeight(state.terrain, p.x, p.z);
    if (p.y - groundY < 1) continue;
    out.push({ x: p.x, z: p.z, s: p.s, deckY: p.y, groundY, waterDepth: Math.max(0, state.terrain.waterLevel - groundY), height: p.y - groundY });
  }
  return out;
}
