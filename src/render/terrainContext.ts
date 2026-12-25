/** Shared height sampler so the camera can follow the ground of the active world without extra wiring. */
export type HeightFn = (x: number, z: number) => number;
interface Ground { height: HeightFn; water: () => number }
let active: Ground = { height: () => 0, water: () => -1e9 };
export function setActiveGround(g: Ground): void { active = g; }
export const groundHeight: HeightFn = (x, z) => active.height(x, z);
/** Ground or water surface, whichever is higher. */
export const surfaceHeight: HeightFn = (x, z) => Math.max(active.height(x, z), active.water());
