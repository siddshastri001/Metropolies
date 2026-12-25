/** Small shared helpers for the municipal simulation (pure, deterministic). */
import type { GameState } from '../../core/types';

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Exponential approach with a half life in minutes. */
export function approach(current: number, target: number, dtMinutes: number, halfLifeMinutes: number): number {
  if (!Number.isFinite(current)) return target;
  if (dtMinutes <= 0) return current;
  const k = 1 - Math.pow(0.5, dtMinutes / Math.max(1, halfLifeMinutes));
  return current + (target - current) * k;
}

/** Stateless deterministic hash -> [0,1). */
export function hash01(seed: number, a: number, b = 0, c = 0): number {
  let h = (seed ^ 0x9e3779b9) | 0;
  h = Math.imul(h ^ (a | 0), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ (b | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16) ^ (c | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  return ((h >>> 0) % 1_000_003) / 1_000_003;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth saturating curve: 0 at 0, ->1 as x grows. */
export const saturate = (x: number, ref: number): number => 1 - Math.exp(-Math.max(0, x) / Math.max(1e-9, ref));

export const isSandboxLike = (state: Pick<GameState, 'mode'>): boolean => state.mode === 'sandbox' || state.mode === 'creative';

/** Day index from simulated minutes (robust to a stale `time.day`). */
export function dayOf(state: GameState): number {
  const m = state.time?.totalMinutes;
  if (typeof m === 'number' && Number.isFinite(m)) return Math.floor(m / 1440);
  return num(state.time?.day, 0);
}

/** Registry of states that must be re-evaluated immediately (set by command helpers). */
const dirtyStates = new WeakSet<object>();
export function markMunicipalDirty(state: object): void {
  dirtyStates.add(state);
}
export function consumeMunicipalDirty(state: object): boolean {
  const had = dirtyStates.has(state);
  if (had) dirtyStates.delete(state);
  return had;
}

export function fmtM(v: number): string {
  return Math.abs(v) >= 100 ? `₹${v.toFixed(0)}M` : `₹${v.toFixed(1)}M`;
}
