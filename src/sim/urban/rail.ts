/**
 * Rail corridors (Expansion 01): unscheduled freight trains on `freight` corridors.
 *
 * Passenger trains / metro / tram on `rail` | `metro` | `tram` corridors are the transit routes
 * themselves (transit.ts builds their loops over corridor edges when stops lie on them).
 * Freight trains here are proportional to industrial output, run on the rail graph at the
 * corridor speed limit (curvature limited), follow true 3D y (railway bridges / tunnels) and
 * flag `underground` in tunnels.
 */
import type { RenderVehicle, RGB } from '../../core/types';
import {
  MODE_FREIGHT,
  edgePointAt,
  effectiveSpeedAt,
  findPath,
  type EdgePoint,
  type RoadGraph,
} from './roadGraph';
import { Rng, finiteOr } from './rng';
import { thinEvenly } from './traffic';

export interface FreightTrain {
  id: string;
  path: number[];
  routeIdx: number;
  s: number;
  speed: number; // m/min
  len: number;
  width: number;
  height: number;
  color: RGB;
  x: number;
  y: number;
  z: number;
  heading: number;
  underground: boolean;
  ttlMinute: number;
}

export interface RailRuntime {
  trains: FreightTrain[];
  nextId: number;
  spawnCarry: number;
}

const FREIGHT_COLORS: RGB[] = [[132, 74, 44], [74, 98, 82], [120, 62, 54], [62, 78, 110]];

export function createRailRuntime(): RailRuntime {
  return { trains: [], nextId: 1, spawnCarry: 0 };
}

export function clearRailRuntime(rt: RailRuntime): void {
  rt.trains.length = 0;
  rt.spawnCarry = 0;
}

const scratch: EdgePoint = { x: 0, y: 0, z: 0, tx: 0, tz: 1, heading: 0 };

function placeTrain(graph: RoadGraph, t: FreightTrain): boolean {
  const e = graph.edges[t.path[t.routeIdx]];
  if (!e) return false;
  const midLane = (e.lanesDir - 1) / 2;
  edgePointAt(e, t.s, midLane, scratch);
  t.x = scratch.x;
  t.y = scratch.y;
  t.z = scratch.z;
  t.heading = scratch.heading;
  t.underground = e.structureKind === 'tunnel';
  return true;
}

export function railTick(
  graph: RoadGraph | null,
  rt: RailRuntime,
  rng: Rng,
  dtMin: number,
  totalMinutes: number,
  industrialJobs: number,
): void {
  const hasFreight = !!graph && graph.edges.some((e) => e.corridor === 'freight');
  if (!graph || !hasFreight) {
    rt.trains.length = 0;
    rt.spawnCarry = 0;
    return;
  }
  const freightNodes: number[] = [];
  for (const nd of graph.nodes) {
    if (nd.edgeIds.some((id) => graph.edges[id].corridor === 'freight')) freightNodes.push(nd.id);
  }

  // Move existing trains.
  let w = 0;
  for (let i = 0; i < rt.trains.length; i++) {
    const t = rt.trains[i];
    if (t.ttlMinute < totalMinutes) continue;
    let e = graph.edges[t.path[t.routeIdx]];
    if (!e || graph.roadList[e.roadIndex]?.blocked) continue;
    if (dtMin > 0) {
      const vMax = Math.max(60, effectiveSpeedAt(e, t.s) * 0.88 * (graph.roadList[e.roadIndex]?.speedFactor ?? 1));
      t.speed = Math.min(vMax, t.speed + 1500 * dtMin);
      let remaining = t.speed * dtMin;
      let guard = 0;
      let dead = false;
      while (remaining > 0 && guard++ < 12) {
        e = graph.edges[t.path[t.routeIdx]];
        if (!e) { dead = true; break; }
        const toEnd = e.length - t.s;
        if (remaining < toEnd) { t.s += remaining; remaining = 0; break; }
        remaining -= toEnd;
        if (t.routeIdx + 1 >= t.path.length) { dead = true; break; }
        t.routeIdx++;
        t.s = 0;
        e = graph.edges[t.path[t.routeIdx]];
        if (!e) { dead = true; break; }
        const vNext = Math.max(60, effectiveSpeedAt(e, 0) * 0.88);
        if (t.speed > vNext) t.speed = vNext;
      }
      if (dead) continue;
    }
    if (!placeTrain(graph, t)) continue;
    rt.trains[w++] = t;
  }
  rt.trains.length = w;

  if (dtMin <= 0) return;
  // Target freight trains proportional to industrial employment (bounded).
  const target = Math.ceil(Math.min(10, Math.max(0, finiteOr(industrialJobs, 0)) / 600));
  if (target <= 0 || freightNodes.length < 2) {
    rt.spawnCarry = 0;
    return;
  }
  rt.spawnCarry += dtMin * Math.max(0.4, target * 0.45);
  let guard = 0;
  while (rt.spawnCarry >= 1 && rt.trains.length < target && guard++ < 4) {
    rt.spawnCarry -= 1;
    let path: number[] | null = null;
    for (let attempt = 0; attempt < 4 && (!path || path.length === 0); attempt++) {
      const a = freightNodes[rng.int(0, freightNodes.length)];
      const b = freightNodes[rng.int(0, freightNodes.length)];
      if (a === b) continue;
      path = findPath(graph, a, b, 'freight');
    }
    if (!path || path.length === 0) break;
    const first = graph.edges[path[0]];
    if (!first) break;
    const t: FreightTrain = {
      id: `ftrain_${rt.nextId++}`,
      path,
      routeIdx: 0,
      s: 0,
      speed: 0,
      len: 42 + rng.int(0, 4) * 10,
      width: 3.0,
      height: 3.7,
      color: FREIGHT_COLORS[rng.int(0, FREIGHT_COLORS.length)],
      x: 0, y: 0, z: 0, heading: 0,
      underground: false,
      ttlMinute: totalMinutes + 90,
    };
    if (!placeTrain(graph, t)) break;
    rt.trains.push(t);
  }
  if (rt.spawnCarry > 8) rt.spawnCarry = 8;
}

export function renderFreightTrains(rt: RailRuntime, maxCount: number, lightsOn: boolean): RenderVehicle[] {
  const picked = thinEvenly(rt.trains, Math.max(0, maxCount));
  const out: RenderVehicle[] = new Array(picked.length);
  for (let i = 0; i < picked.length; i++) {
    const t = picked[i];
    out[i] = {
      id: t.id,
      kind: 'train',
      x: t.x,
      y: t.y,
      z: t.z,
      heading: t.heading,
      color: t.color,
      length: t.len,
      width: t.width,
      height: t.height,
      braking: false,
      nightLights: lightsOn,
      underground: t.underground,
    };
  }
  return out;
}
