/**
 * Highway interchange generator (Expansion 01). OWNER: World agent.
 * Produces real one-way ramp roads, flyovers and loops around two crossing axes. Game builds them atomically.
 *
 * Local frame: u runs along the main axis, v along the cross axis (both rotated by `rotation`).
 * Traffic is right-hand. A ramp is described by its approach heading `d` and `r`, the direction to its right.
 * Ramps diverge from / merge onto the axis centreline; no separate deceleration lanes are generated.
 */
import type { InterchangeType, NewInterchangeSpec } from '../core/infra';
import { dist2D, rotateY } from '../core/geometry';
import { HALF_WORLD, type GameState, type NewRoadSpec, type Road, type Vec2 } from '../core/types';
import { getRoadType, roadCorridor, validateRoadSpec } from './roads';
import { sampleHeight, slopeAt } from './terrain';

export interface InterchangePlan {
  ok: boolean;
  error?: string;
  warnings: string[];
  /** Roads to create (each carries `interchangeId` placeholder 'PENDING' which Game replaces, and `level`). */
  roads: NewRoadSpec[];
  /** Total cost in ₹ millions. */
  cost: number;
}

export const MIN_INTERCHANGE_RADIUS: Record<InterchangeType, number> = {
  diamond: 220, trumpet: 300, cloverleaf: 280, stack: 450, four_level: 550, directional: 400, turbine: 500, custom: 150,
};

interface Pt {
  u: number;
  v: number;
}

const p = (u: number, v: number): Pt => ({ u, v });
const add = (a: Pt, b: Pt, k = 1): Pt => p(a.u + b.u * k, a.v + b.v * k);
const scale = (a: Pt, k: number): Pt => p(a.u * k, a.v * k);
const rightOf = (d: Pt): Pt => p(-d.v, d.u);

function bezier(a: Pt, c1: Pt, c2: Pt, b: Pt, n = 7): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    const m = 1 - t;
    const w = [m * m * m, 3 * m * m * t, 3 * m * t * t, t * t * t];
    return p(w[0] * a.u + w[1] * c1.u + w[2] * c2.u + w[3] * b.u, w[0] * a.v + w[1] * c1.v + w[2] * c2.v + w[3] * b.v);
  });
}

/** Straight axis with a height profile: `height` for |w| <= flat, ramping to 0 at +-half. */
interface Axis {
  heightAt: (w: number) => number;
  stations: number[];
}

function axis(height: number, half: number, flat: number, stations: number[], from = -half, to = half): Axis {
  const heightAt = (w: number): number => height * Math.min(1, Math.max(0, (half - Math.abs(w)) / (half - flat)));
  const inside = stations.filter((w) => w > from + 1 && w < to - 1);
  return { heightAt, stations: [from, ...inside, to].sort((a, b) => a - b) };
}

export function planInterchange(state: GameState, spec: NewInterchangeSpec): InterchangePlan {
  const warnings: string[] = [];
  const fail = (error: string): InterchangePlan => ({ ok: false, error, warnings, roads: [], cost: 0 });
  const type = spec.type;
  if (!(type in MIN_INTERCHANGE_RADIUS)) return fail('Unknown interchange type.');
  const { x, z, radius: R, levelHeight: H, baseElevation: base } = spec;
  if (![x, z, spec.rotation, R, H, base, spec.rampLanes, spec.rampSpeedLimit].every(Number.isFinite)) return fail('Invalid interchange settings.');
  if (R < MIN_INTERCHANGE_RADIUS[type]) return fail(`A ${type.replace(/_/g, ' ')} interchange needs a radius of at least ${MIN_INTERCHANGE_RADIUS[type]} m.`);
  if (H < 6.5 || H > 12) return fail('Level height must be between 6.5 and 12 m.');
  if (base < 0 || base > 20) return fail('Base elevation must be between 0 and 20 m.');
  if (spec.rampLanes < 1 || spec.rampLanes > 2) return fail('Ramps can have 1 or 2 lanes.');
  if (roadCorridor({ typeId: spec.mainRoadTypeId }) !== 'road' || roadCorridor({ typeId: spec.crossRoadTypeId }) !== 'road') {
    return fail('Interchanges connect road or highway types.');
  }
  const half = 1.25 * R;
  if (Math.abs(x) + half * 1.05 > HALF_WORLD || Math.abs(z) + half * 1.05 > HALF_WORLD) return fail('The interchange does not fit inside the city boundary.');

  const world = (q: Pt): Vec2 => {
    const o = rotateY(q.u, q.v, spec.rotation);
    return { x: x + o.x, z: z + o.z };
  };
  const roads: NewRoadSpec[] = [];
  const emit = (name: string, typeId: string, pts: Pt[] | Vec2[], heights: number[], level: number, extra: Partial<NewRoadSpec> = {}): void => {
    const points = pts.map((q) => ('u' in q ? world(q) : { x: q.x, z: q.z }));
    const elevated = heights.some((h) => h > 0.05);
    roads.push({
      typeId,
      points,
      elevation: elevated ? 'bridge' : 'ground',
      heightOffset: 0,
      elevations: elevated ? heights.map((h) => Math.round(h * 100) / 100) : undefined,
      level,
      interchangeId: 'PENDING',
      name,
      ...extra,
    });
  };
  const rampType = spec.rampLanes === 2 ? 'ramp_2' : 'ramp_1';
  const ramp = (name: string, pts: Pt[] | Vec2[], heights: number[], level: number): void =>
    emit(name, rampType, pts, heights, level, { speedLimit: spec.rampSpeedLimit, oneWay: true, corridor: 'road' });
  /** Climb from hA to level height, hold, and descend to hB over the middle of the ramp. */
  const climb = (n: number, hA: number, hB: number, level?: number): number[] =>
    Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1);
      if (level === undefined) return hA + (hB - hA) * t;
      const k = Math.min(1, Math.min(t, 1 - t) * 2.4);
      const end = t < 0.5 ? hA : hB;
      return end + (level - end) * k;
    });

  const aRight = 0.95 * R;
  const aLeft = 0.75 * R;
  const rho = Math.min(120, 0.18 * R);
  const flat = 0.3 * R;
  const stations = [-aRight, -aLeft, -flat, flat, aLeft, aRight];

  const main: Axis = axis(base, half, flat, base ? stations : []);
  let cross: Axis = axis(base + H, half, flat, stations);
  if (type === 'trumpet') cross = axis(base + H, 1.2 * R, 0.2 * R, [-0.85 * R, -0.5 * R, -0.2 * R], -1.2 * R, rho);
  if (type === 'diamond') cross = axis(base + H, half, 0.12 * R, [-0.45 * R, -0.12 * R, 0.12 * R, 0.45 * R]);

  const emitAxis = (name: string, typeId: string, a: Axis, along: (w: number) => Pt, level: number): void => {
    emit(name, typeId, a.stations.map(along), a.stations.map(a.heightAt), level);
  };
  emitAxis('Interchange main line', spec.mainRoadTypeId, main, (w) => p(w, 0), 0);
  emitAxis(type === 'trumpet' ? 'Interchange stem' : 'Interchange crossroad', spec.crossRoadTypeId, cross, (w) => p(0, w), 1);

  const east = p(1, 0);
  const west = p(-1, 0);
  const north = p(0, 1);
  const south = p(0, -1);
  const isMain = (d: Pt): boolean => d.v === 0;
  /** Height of the axis that carries direction `d` at distance `w` from the centre. */
  const h = (d: Pt, w: number): number => (isMain(d) ? main : cross).heightAt(w);

  const right = (d: Pt, from = aRight, to = aRight, bulge = 0.2): void => {
    const r = rightOf(d);
    const a = scale(d, -from);
    const b = scale(r, to);
    ramp('Right-turn ramp', bezier(a, add(a, d, from * bulge), add(b, r, -to * bulge), b), climb(7, h(d, from), h(r, to)), 0);
  };
  /** Direct left-turn flyover kept inside its own quadrant (k < 1). */
  const leftDirect = (d: Pt, level: number): void => {
    const r = rightOf(d);
    const a = scale(d, -aLeft);
    const b = scale(r, -aLeft);
    const pts = bezier(a, add(a, d, aLeft * 0.8), add(b, r, aLeft * 0.8), b);
    ramp('Left-turn flyover', pts, climb(7, h(d, aLeft), h(r, aLeft), base + H * level), level);
  };
  /** 270° right-hand loop beyond the crossing: from d·rho heading d to r·rho heading -r. */
  const loop = (d: Pt): void => {
    const r = rightOf(d);
    const centre = scale(add(d, r), rho);
    const pts = Array.from({ length: 8 }, (_, i) => {
      // Shorter end steps keep the spline tangent to both axes.
      const t = i === 0 ? 0 : i === 7 ? 1 : (0.75 + i - 1) / 6.5;
      const a = t * Math.PI * 1.5;
      // Start at centre - r*rho heading d, turning towards r.
      return add(add(centre, r, -Math.cos(a) * rho), d, Math.sin(a) * rho);
    });
    ramp('Loop ramp', pts, climb(8, h(d, rho), h(r, rho)), 1);
  };
  /** Turbine left: swings out to the right, then crosses its own carriageway into the turn. */
  const leftTurbine = (d: Pt, level: number): void => {
    const r = rightOf(d);
    const at = (along: number, side: number): Pt => add(scale(d, along * R), r, side * R);
    const pts = [at(-0.95, 0), at(-0.62, 0.06), at(-0.34, 0.04), at(-0.17, -0.07), at(-0.1, -0.24), at(-0.11, -0.5), at(0, -0.95)];
    ramp('Turbine ramp', pts, climb(7, h(d, aRight), h(r, aRight), base + H * level), level);
  };

  const all = [east, west, north, south];
  switch (type) {
    case 'cloverleaf':
      for (const d of all) {
        right(d);
        loop(d);
      }
      break;
    case 'stack':
      for (const d of all) {
        right(d);
        leftDirect(d, 2);
      }
      break;
    case 'four_level':
      for (const d of all) {
        right(d);
        leftDirect(d, isMain(d) ? 2 : 3);
      }
      break;
    case 'directional':
      for (const d of all) {
        right(d);
        if (isMain(d)) leftDirect(d, 2);
        else loop(d);
      }
      break;
    case 'turbine':
      for (const d of all) {
        right(d);
        leftTurbine(d, isMain(d) ? 2 : 3);
      }
      break;
    case 'diamond': {
      const b = 0.45 * R;
      for (const d of [east, west]) {
        const r = rightOf(d);
        const off = scale(d, -aRight);
        const terminal = scale(r, b);
        ramp('Exit ramp', bezier(off, add(off, d, aRight * 0.5), add(terminal, d, -aRight * 0.4), terminal), climb(7, h(d, aRight), cross.heightAt(b)), 0);
        const on = scale(d, aRight);
        ramp('Entry ramp', bezier(terminal, add(terminal, d, aRight * 0.4), add(on, d, -aRight * 0.5), on), climb(7, cross.heightAt(b), h(d, aRight)), 0);
      }
      break;
    }
    case 'trumpet': {
      // Stem arrives from the -v side. WB turns right into it; it turns right to WB.
      const inner = 0.5 * R;
      right(west, 0.6 * R, inner);
      right(north, inner, 0.6 * R);
      const a = p(-aRight, 0);
      const b = p(0, -0.85 * R);
      ramp('Semi-directional ramp', bezier(a, add(a, east, aRight * 0.6), add(b, north, 0.5 * R), b), climb(7, main.heightAt(aRight), cross.heightAt(0.85 * R)), 1);
      loop(north);
      break;
    }
    case 'custom': {
      if (!spec.customRamps?.length) return fail('A custom interchange needs at least one ramp definition.');
      const local = (q: Vec2): Pt => {
        const c = Math.cos(spec.rotation);
        const s = Math.sin(spec.rotation);
        return p((q.x - x) * c - (q.z - z) * s, (q.x - x) * s + (q.z - z) * c);
      };
      for (const c of spec.customRamps) {
        // Ends near an axis snap onto it (position and height); free ends stay on the ground.
        const snap = (q: Vec2): { at: Vec2; h: number } => {
          const l = local(q);
          if (Math.abs(l.v) < 40 && Math.abs(l.u) <= half) return { at: world(p(l.u, 0)), h: main.heightAt(l.u) };
          if (Math.abs(l.u) < 40 && Math.abs(l.v) <= half) return { at: world(p(0, l.v)), h: cross.heightAt(l.v) };
          return { at: q, h: 0 };
        };
        const from = snap(c.from);
        const to = snap(c.to);
        const via = (c.via ?? []).slice(0, 6);
        const level = Math.min(4, Math.max(0, Math.round(c.level ?? 0)));
        const pts = [from.at, ...via, to.at];
        const heights = climb(pts.length, from.h, to.h, via.length && level ? base + H * level : undefined);
        const lanes = c.lanes && c.lanes >= 2 ? 'ramp_2' : 'ramp_1';
        emit('Custom ramp', lanes, pts, heights, level, { speedLimit: spec.rampSpeedLimit, oneWay: true, corridor: 'road' });
      }
      break;
    }
  }

  addConnectors(state, spec, roads);

  // Validate on a scratch copy, building up exactly as Game will.
  const scratch: GameState = { ...state, mode: 'sandbox', roads: [...state.roads] };
  let cost = 0;
  for (let i = 0; i < roads.length; i++) {
    const road = roads[i];
    const res = validateRoadSpec(road, scratch, { interchangeId: 'PENDING' });
    if (!res.valid) return fail(`${road.name}: ${res.error}`);
    cost += res.cost;
    for (const w of res.warnings ?? []) if (!warnings.includes(w)) warnings.push(w);
    scratch.roads.push({ ...road, id: `pending_${i}`, elevation: road.elevation ?? 'ground', heightOffset: road.heightOffset ?? 0 } as Road);
  }

  let wet = false;
  let steep = false;
  for (let u = -half; u <= half; u += 50) {
    for (let v = -half; v <= half; v += 50) {
      const q = world(p(u, v));
      if (sampleHeight(state.terrain, q.x, q.z) < state.terrain.waterLevel) wet = true;
      if (slopeAt(state.terrain, q.x, q.z) > 0.15) steep = true;
    }
  }
  if (wet) warnings.push('Water inside the footprint: check the elevated sections.');
  if (steep) warnings.push('Steep ground inside the footprint: flatten it for smoother ramps.');
  if (getRoadType(spec.mainRoadTypeId).category !== 'highway') warnings.push('The main line is not a highway type.');
  return { ok: true, warnings, roads, cost };
}

/** Short ground links from the four axis ends to nearby existing road ends. */
function addConnectors(state: GameState, spec: NewInterchangeSpec, roads: NewRoadSpec[]): void {
  const axes = roads.filter((r) => r.name?.startsWith('Interchange '));
  for (const a of axes) {
    for (const end of [a.points[0], a.points[a.points.length - 1]]) {
      let best: Vec2 | null = null;
      let bestDist = 150;
      for (const other of state.roads) {
        if (other.elevation !== 'ground' || roadCorridor(other) !== 'road') continue;
        for (const q of [other.points[0], other.points[other.points.length - 1]]) {
          const d = dist2D(q.x, q.z, end.x, end.z);
          // Only ends outside the footprint qualify.
          if (d >= 8 && d < bestDist && dist2D(q.x, q.z, spec.x, spec.z) > spec.radius) {
            best = q;
            bestDist = d;
          }
        }
      }
      if (best) {
        roads.push({ typeId: a.typeId, points: [{ x: end.x, z: end.z }, { x: best.x, z: best.z }], elevation: 'ground', heightOffset: 0, level: 0, interchangeId: 'PENDING', name: 'Connector' });
      }
    }
  }
}
