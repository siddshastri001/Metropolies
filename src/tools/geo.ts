/** Pure geometry helpers for the tools (no DOM access, unit-testable). */
import type { Vec2, Vec3 } from '../core/types';
import { HALF_WORLD } from '../core/types';

/** March a ray against a height function and bisect the first crossing. */
export function raycastHeight(
  origin: Vec3,
  dir: Vec3,
  height: (x: number, z: number) => number,
  maxDist = 16000,
): Vec3 | null {
  let prev = 0;
  let t = 0;
  for (let i = 0; i < 1200 && t <= maxDist; i++) {
    const x = origin.x + dir.x * t;
    const y = origin.y + dir.y * t;
    const z = origin.z + dir.z * t;
    const gap = y - height(x, z);
    if (gap <= 0) {
      let lo = prev;
      let hi = t;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        const g = origin.y + dir.y * mid - height(origin.x + dir.x * mid, origin.z + dir.z * mid);
        if (g > 0) lo = mid;
        else hi = mid;
      }
      const hx = origin.x + dir.x * hi;
      const hz = origin.z + dir.z * hi;
      if (Math.abs(hx) > HALF_WORLD || Math.abs(hz) > HALF_WORLD) return null;
      return { x: hx, y: height(hx, hz), z: hz };
    }
    prev = t;
    t += Math.max(1, Math.min(80, gap * 0.4));
  }
  return null;
}

export function snapGrid(p: Vec2, step: number): Vec2 {
  return { x: Math.round(p.x / step) * step, z: Math.round(p.z / step) * step };
}

/** Snap the direction from `from` to `to` to multiples of `stepDeg`, keeping the length. */
export function snapAngle(from: Vec2, to: Vec2, stepDeg: number): Vec2 {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dz);
  const step = (stepDeg * Math.PI) / 180;
  const a = Math.round(Math.atan2(dz, dx) / step) * step;
  return { x: from.x + Math.cos(a) * len, z: from.z + Math.sin(a) * len };
}

export function inWorld(p: Vec2): boolean {
  return Math.abs(p.x) < HALF_WORLD && Math.abs(p.z) < HALF_WORLD;
}
