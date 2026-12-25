/** Fires and flood effects. Never mutates building status or geometry; tracked internally. */
import type { GameState } from '../../core/types';
import type { CityScan } from './scan';
import { clamp, clamp01, hash01, num } from './util';
import { terrainHeightAt } from './environment';
import { powerKindOf } from './services';
import { facilityText } from './scan';

type Notify = (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;

export interface FireRecord {
  remaining: number; // burn minutes left at speed 1
  severity: number; // 1..3
  startMinute: number;
  speed: number;
  name: string;
  occupancy: number;
}

export class HazardTracker {
  fires = new Map<string, FireRecord>();
  rescuedThisMonth = 0;
  fireDamageMonth = 0;
  floodDamageMonth = 0;
  floodedIds = new Set<string>();
  floodNotified = false;
  tick = 0;
  /** Burning building id -> land value penalty. */
  firePenalty = new Map<string, number>();

  exportRuntime(): Record<string, unknown> {
    return {
      fires: [...this.fires.entries()].map(([id, r]) => ({ id, ...r })),
      rescuedThisMonth: this.rescuedThisMonth,
      fireDamageMonth: this.fireDamageMonth,
      floodDamageMonth: this.floodDamageMonth,
    };
  }

  importRuntime(rt: Record<string, unknown> | undefined): void {
    this.reset();
    if (!rt) return;
    const fires = Array.isArray(rt.fires) ? (rt.fires as Record<string, unknown>[]) : [];
    for (const f of fires) {
      if (typeof f.id !== 'string') continue;
      this.fires.set(f.id, {
        remaining: num(f.remaining), severity: num(f.severity, 1), startMinute: num(f.startMinute), speed: num(f.speed, 1),
        name: typeof f.name === 'string' ? f.name : 'building', occupancy: num(f.occupancy),
      });
    }
    this.rescuedThisMonth = num(rt.rescuedThisMonth);
    this.fireDamageMonth = num(rt.fireDamageMonth);
    this.floodDamageMonth = num(rt.floodDamageMonth);
  }

  reset(): void {
    this.fires.clear();
    this.rescuedThisMonth = 0;
    this.fireDamageMonth = 0;
    this.floodDamageMonth = 0;
    this.floodedIds.clear();
    this.floodNotified = false;
    this.firePenalty.clear();
    this.tick = 0;
  }
}

/** Per-slow-tick: possibly ignite fires. Called with the freshly built scan. */
export function igniteFires(state: GameState, scan: CityScan, hz: HazardTracker, seed: number, dtMinutes: number, notify: Notify): void {
  hz.tick++;
  if (state.settings.disastersEnabled === false || scan.pop <= 0) return;
  const now = state.time.totalMinutes;
  let total = 0;
  const weights: { w: number; i: number }[] = [];
  for (let k = 0; k < scan.active.length; k++) {
    const i = scan.active[k];
    if (i.cat === 'decorative' || i.cat === 'transport' && !i.pop) continue;
    if (hz.fires.has(i.b.id)) continue;
    let w = 1;
    if (i.cat === 'industrial') w *= 4;
    else if (num(i.t.powerOutput) > 0) {
      const kind = powerKindOf(facilityText(i.t));
      if (kind === 'coal' || kind === 'gas' || kind === 'nuclear') w *= 2;
    }
    const ageYears = Math.max(0, (now - num(i.b.createdAtMinute)) / (365 * 1440));
    w *= 1 + Math.min(1, ageYears * 0.3);
    w *= 1 - 0.7 * i.cov.fire;
    total += w;
    weights.push({ w, i: k });
  }
  if (total <= 0) return;
  const p = total * 0.0006 * scan.mods.fireRiskMul * (dtMinutes / 1440);
  if (hash01(seed, hz.tick, 21) >= p) return;
  let r = hash01(seed, hz.tick, 22) * total;
  let chosen = weights[weights.length - 1];
  for (const wi of weights) {
    r -= wi.w;
    if (r <= 0) {
      chosen = wi;
      break;
    }
  }
  const info = scan.active[chosen.i];
  const severity = 1 + 2 * hash01(seed, hz.tick, 23);
  const eff = fireEffectiveness(state, info.cov.fire);
  hz.fires.set(info.b.id, {
    remaining: (90 + 150 * hash01(seed, hz.tick, 24)) * severity / 1.5,
    severity,
    startMinute: now,
    speed: 0.3 + 2.2 * eff,
    name: info.b.name,
    occupancy: info.b.occupancy,
  });
  notify(`Fire at ${info.b.name}!${state.services.fire.stations === 0 ? ' The city has no fire station!' : ''}`, 'warning');
}

export function fireEffectiveness(state: GameState, coverage: number): number {
  const f = state.services.fire;
  if (f.capacity <= 0) return 0;
  return clamp01(coverage * clamp(1 / Math.max(0.5, f.utilization), 0, 1.2));
}

/** Per-update: burn down / extinguish active fires. */
export function advanceFires(state: GameState, scan: CityScan | null, hz: HazardTracker, dtMinutes: number, notify: Notify): void {
  const f = state.services.fire;
  if (hz.fires.size > 0) {
    let infoById: Map<string, number> | null = null;
    for (const [id, rec] of hz.fires) {
      if (scan) {
        // refresh speed from the current coverage
        infoById = infoById ?? new Map(scan.active.map((i) => [i.b.id, i.cov.fire]));
        const cov = infoById.get(id);
        if (cov !== undefined) rec.speed = 0.3 + 2.2 * fireEffectiveness(state, cov);
      }
      rec.remaining -= dtMinutes * rec.speed;
      if (rec.remaining <= 0) {
        hz.fires.delete(id);
        hz.firePenalty.delete(id);
        f.firesExtinguished++;
        const eff = (rec.speed - 0.3) / 2.2;
        const saved = Math.round(rec.occupancy * 0.2 * (0.3 + eff));
        hz.rescuedThisMonth += saved;
        const cost = rec.severity * 0.15 * (1.3 - 0.5 * eff);
        hz.fireDamageMonth += cost;
        notify(`Fire at ${rec.name} extinguished${saved > 0 ? `; ${saved} people rescued` : ''}.`, 'success');
      } else hz.firePenalty.set(id, 12 * rec.severity / 3);
    }
  }
  f.activeFires = hz.fires.size;
}

/** Per-slow-tick: determine flooded buildings during a surge and accumulate damage. */
export function updateFloods(state: GameState, scan: CityScan, hz: HazardTracker, dtMinutes: number, notify: Notify): number {
  const surge = num(state.weather.floodSurge);
  if (surge < 0.2) {
    hz.floodedIds.clear();
    hz.floodNotified = false;
    return 0;
  }
  const level = num(state.terrain?.waterLevel, 2) + surge;
  hz.floodedIds.clear();
  for (const i of scan.active) {
    if (i.cat === 'decorative') continue;
    if (terrainHeightAt(state, i.x, i.z) < level + 0.5) hz.floodedIds.add(i.b.id);
  }
  const n = hz.floodedIds.size;
  hz.floodDamageMonth += n * 0.01 * (dtMinutes / 60);
  if (n > 0 && !hz.floodNotified) {
    hz.floodNotified = true;
    notify(`Flooding: ${n} building${n === 1 ? '' : 's'} under water.`, 'error');
  }
  return n;
}
