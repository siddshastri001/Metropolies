/** Pure formatting helpers for the HUD. */
import type { RGB, SettlementTier } from '../core/types';
import { formatMoney, formatNumber } from '../core/geometry';

export const DASH = '—';

export const num = (n: number | null | undefined, digits = 0): string =>
  n === null || n === undefined || !Number.isFinite(n) ? DASH : formatNumber(n, digits);

export const money = (m: number | null | undefined): string =>
  m === null || m === undefined || !Number.isFinite(m) ? DASH : m === 0 ? '₹0' : formatMoney(m);

export const signedMoney = (m: number): string => (Number.isFinite(m) ? `${m > 0 ? '+' : ''}${m === 0 ? '₹0' : formatMoney(m)}` : DASH);

export const pct = (f: number | null | undefined, digits = 0): string =>
  f === null || f === undefined || !Number.isFinite(f) ? DASH : `${(f * 100).toFixed(digits)}%`;

export function settlementTier(population: number): SettlementTier {
  const steps: [number, SettlementTier][] = [
    [500, 'hamlet'], [2000, 'village'], [8000, 'town'], [20000, 'small_city'],
    [50000, 'city'], [100000, 'large_city'], [500000, 'metropolis'],
  ];
  for (const [limit, tier] of steps) if (population < limit) return tier;
  return 'mega_city';
}

export const titleCase = (s: string): string =>
  s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** totalMinutes counts from midnight of 2026-04-01. */
export function gameClock(totalMinutes: number): { date: string; time: string; day: number; hour: number } {
  const d = new Date(Date.UTC(2026, 3, 1) + Math.floor(totalMinutes) * 60000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    day: Math.floor(totalMinutes / 1440) + 1,
    hour: d.getUTCHours(),
  };
}

export const rgbCss = (c: RGB, a = 1): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export const rgbHex = (c: RGB): string =>
  '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

export function hexRgb(hex: string): RGB {
  const v = parseInt(hex.replace('#', ''), 16) || 0;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
