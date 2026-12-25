/**
 * Economy: tax pressure, employment, GDP, business confidence, tourism, demand indices, land value.
 */
import type { GameState, TaxType } from '../../core/types';
import type { CityScan } from './scan';
import { TAX_DEF_BY_TYPE, TAX_DEFS } from './catalog';
import { approach, clamp, clamp01, num } from './util';

/** Normalised pressure of a tax rate: 0 at default, +1 at max, down to −0.5 at zero. */
export function taxPressure(type: TaxType, rate: number): number {
  const def = TAX_DEF_BY_TYPE[type];
  const r = num(rate, def.defaultRate);
  if (r >= def.defaultRate) return (r - def.defaultRate) / Math.max(1e-6, def.max - def.defaultRate);
  return ((r - def.defaultRate) / Math.max(1e-6, def.defaultRate)) * 0.5;
}

/** Laffer-style compliance: unaffected up to ~45% of the max rate, collapsing toward 35% at the max. */
export function taxCompliance(type: TaxType, rate: number): number {
  const max = TAX_DEF_BY_TYPE[type].max;
  const x = clamp01(num(rate) / Math.max(1e-6, max));
  return 1 - 0.65 * Math.pow(clamp01((x - 0.45) / 0.55), 1.5);
}

export interface TaxPressure {
  business: number;
  resident: number;
  tourism: number;
  /** Average city rates in percent for key taxes. */
  avgBusinessRate: number;
}

const BUSINESS: TaxType[] = ['commercial', 'industrial', 'corporate', 'sales', 'electricity'];
const RESIDENT: TaxType[] = ['residential', 'income', 'vehicle', 'water', 'waste', 'luxury'];

export function computeTaxPressure(state: GameState, scan: CityScan): TaxPressure {
  const t = state.municipal.taxes;
  let b = 0;
  for (const k of BUSINESS) b += taxPressure(k, t[k]);
  b /= BUSINESS.length;
  let r = 0;
  const weights: Partial<Record<TaxType, number>> = { income: 2, residential: 2, luxury: 0.5 };
  let wsum = 0;
  for (const k of RESIDENT) {
    const w = weights[k] ?? 1;
    r += taxPressure(k, t[k]) * w;
    wsum += w;
  }
  r /= wsum;
  // Districts with holidays / SEZ / incentives pull the city-wide pressure down proportionally to their share of buildings.
  let relief = 0;
  const n = Math.max(1, scan.active.length);
  for (const i of scan.active) {
    if (i.holiday) relief += 0.35;
    if (i.sez) relief += 0.2;
    if (i.incentives.length) relief += 0.1;
  }
  relief /= n;
  const tour = (taxPressure('tourism', t.tourism) + taxPressure('hotel', t.hotel)) / 2;
  return {
    business: b - relief,
    resident: r - relief * 0.6,
    tourism: tour,
    avgBusinessRate: (num(t.commercial) + num(t.industrial) + num(t.corporate)) / 3,
  };
}

export interface EconomyContext {
  dtMinutes: number;
  pressure: TaxPressure;
  /** 0..1 */
  utilityCoverage: number;
  healthQualityNorm: number; // 0..1
  congestion: number; // 0..1
  pollution: number; // 0..100
  happiness: number; // 0..100
  heatwave: boolean;
  raining: boolean;
}

export const BASE_WAGE = 22000; // ₹ per month

export function averageWage(state: GameState, literacy: number, avgLandValue: number): number {
  const ci = num(state.citizens?.averageIncome);
  if (ci > 3000) return clamp(ci, 8000, 250000);
  const infl = 1 + Math.max(0, num(state.municipal.business.inflation, 4) - 4) * 0.01;
  return Math.round(BASE_WAGE * (1 + 0.25 * (literacy - 0.6)) * (1 + avgLandValue / 500) * infl);
}

/** Productivity multiplier applied to commercial/industrial building output. */
export function activityFactor(
  kind: 'commercial' | 'industrial',
  ctx: EconomyContext,
  conf: number,
  powered: boolean,
  sez: boolean,
  holiday: boolean,
): number {
  let f = 0.55 + 0.6 * (conf / 100);
  f *= 1 - clamp(ctx.pressure.business, -0.5, 1) * 0.25 * (kind === 'commercial' ? 1 : 0.9);
  if (!powered) f *= 0.25;
  if (sez) f *= 1.1;
  if (holiday) f *= 1.05;
  f *= 1 - 0.12 * ctx.congestion * (kind === 'commercial' ? 0.7 : 1);
  return clamp(f, 0.05, 1.6);
}

export interface EconomyOutputs {
  /** Share of commercial capacity actually sold (0..1). */
  saleScale: number;
  confidence: number;
}

/** Gross monthly revenue potential (₹M) of a commercial / industrial building before demand limits. */
export function buildingOutput(i: { cat: string; filled: number; b: { powered: boolean; landValue: number }; sez: boolean; holiday: boolean }, ctx: EconomyContext, conf: number): number {
  if (i.cat === 'commercial') {
    const a = activityFactor('commercial', ctx, conf, i.b.powered, i.sez, i.holiday);
    return i.filled * 0.08 * a * (0.7 + 0.3 * (num(i.b.landValue, 50) / 50));
  }
  if (i.cat === 'industrial') {
    const a = activityFactor('industrial', ctx, conf, i.b.powered, i.sez, i.holiday);
    return i.filled * 0.12 * a;
  }
  return 0;
}

export function computeEconomy(state: GameState, scan: CityScan, ctx: EconomyContext): EconomyOutputs {
  const m = state.municipal;
  const biz = m.business;
  const mods = scan.mods;
  const dt = ctx.dtMinutes;
  const day = scan.day;

  /* ---- Employment ---- */
  const emp = biz.employment;
  const literacy = state.services.education.literacy;
  const lv = averageLandValue(scan);
  emp.jobs = Math.round(scan.slotsTotal);
  emp.laborForce = Math.round(scan.laborForce);
  emp.employed = Math.round(scan.employed);
  emp.unemployed = Math.round(scan.unemployed);
  emp.unemploymentRate = scan.laborForce > 0 ? clamp01(scan.unemployed / scan.laborForce) : 0;
  emp.averageWage = averageWage(state, literacy, lv);

  /* ---- Business confidence ---- */
  let conf = 62;
  conf -= clamp(ctx.pressure.business, -0.5, 1) * 28;
  conf += mods.businessConfidence;
  conf -= (1 - ctx.utilityCoverage) * 25 * (scan.active.length > 0 ? 1 : 0);
  conf += (ctx.healthQualityNorm - 0.5) * 6;
  conf -= ctx.congestion * 12;
  conf -= Math.max(0, ctx.pollution - 40) * 0.1;
  conf += (ctx.happiness - 60) * 0.1;
  conf += Math.min(8, scan.active.filter((i) => i.sez).length * 0.3);
  conf = clamp(conf, 5, 100);
  biz.businessConfidence = approach(num(biz.businessConfidence, 60), conf, dt, 3 * 1440);
  const confidence = biz.businessConfidence;

  /* ---- Output ---- */
  const wage = emp.averageWage;
  const wageM = wage / 1e6;
  let comCap = 0;
  let indOut = 0;
  for (const i of scan.active) {
    if (i.cat === 'commercial') comCap += buildingOutput(i, ctx, confidence);
    else if (i.cat === 'industrial') indOut += buildingOutput(i, ctx, confidence);
  }
  const spend = scan.employed * wageM * 0.6 + (scan.pop - scan.employed) * wageM * 0.2;
  const tourism = computeTourism(state, scan, ctx);
  const touristSpend = tourism.revenue;
  const sales = Math.min(comCap, spend * 1.2 + touristSpend + comCap * 0.15);
  biz.commercialSales = round2(sales);
  biz.industrialOutput = round2(indOut);
  biz.exports = round2(indOut * 0.35 + sales * 0.05);
  biz.imports = round2(spend * 0.2 + indOut * 0.12);
  const publicSpend = Math.max(0, m.finance.lastMonth.expenses);
  biz.gdp = round2(sales + indOut + publicSpend * 0.5 + biz.exports - biz.imports);
  const cap = scan.slotsTotal > 0 ? scan.slotsTotal * 0.1 : 0;
  biz.production = clamp(cap > 0 ? ((sales + indOut) / cap) * 100 : 0, 0, 150);
  const targetInfl = clamp(3.5 + (biz.demand.commercial - 50) * 0.04 + (biz.demand.residential - 50) * 0.02 - emp.unemploymentRate * 15 + clamp(ctx.pressure.business, -1, 1) * 1.2, 0.5, 14);
  biz.inflation = Math.round(approach(num(biz.inflation, 4), targetInfl, dt, 20 * 1440) * 100) / 100;

  /* ---- Demand ---- */
  const resTax = clamp(ctx.pressure.resident, -0.5, 1);
  const bizTax = clamp(ctx.pressure.business, -0.5, 1);
  const vacancy = scan.housingCapacity > 0 ? clamp01(1 - scan.popFromBuildings / scan.housingCapacity) : 1;
  const jobGap = clamp(scan.laborForce > 0 ? (scan.slotsTotal - scan.laborForce) / Math.max(50, scan.laborForce) : scan.slotsTotal > 0 ? 1 : 0, -1, 1);
  const services = clamp01(0.5 * ctx.utilityCoverage + 0.25 * state.services.health.coverage + 0.25 * state.services.police.coverage);
  const basics = 0.35 + 0.65 * ctx.utilityCoverage;
  let resD = 42 + jobGap * 20 + (ctx.happiness - 60) * 0.4 + (services - 0.5) * 20 - resTax * 55 + mods.resDemand + (lv - 40) * 0.15;
  resD += scan.housingCapacity > 0 ? clamp((0.92 - (1 - vacancy)) * 20, -12, 12) : 8;
  resD -= ctx.congestion * 10;
  resD -= Math.max(0, ctx.pollution - 50) * 0.3;
  if (m.approval < 40) resD -= (40 - m.approval) * 0.6;
  resD *= basics;
  const comSupply = scan.pop > 0 ? (scan.commercialSlots + 1) / (scan.pop * 0.08) : 1;
  let comD = 36 + (1 - Math.min(1.5, comSupply)) * 35 + (confidence - 60) * 0.5 - bizTax * 45 + mods.comDemand + (tourism.visitors > 0 ? 4 : 0) + (scan.pop > 0 ? 6 : 0);
  comD *= 0.4 + 0.6 * basics;
  const indSupply = scan.pop > 0 ? (scan.industrialSlots + 1) / (scan.pop * 0.07) : 1;
  let indD = 30 + (1 - Math.min(1.5, indSupply)) * 30 + emp.unemploymentRate * 120 + (confidence - 60) * 0.4 - bizTax * 40 + mods.indDemand - Math.max(0, ctx.pollution - 60) * 0.3;
  indD *= 0.4 + 0.6 * basics;
  const offSupply = scan.pop > 0 ? (scan.officeSlots + 1) / (scan.pop * 0.03) : 1;
  let offD = 20 + (1 - Math.min(1.5, offSupply)) * 25 + (literacy - 0.6) * 40 + (confidence - 60) * 0.4 - bizTax * 35 + mods.officeDemand + (lv - 40) * 0.2;
  offD *= 0.4 + 0.6 * basics;
  const sezBoost = scan.active.some((i) => i.sez) ? 4 : 0;
  const nd = {
    residential: clamp(resD + (scan.active.some((i) => i.incentives.includes('housing_subsidy')) ? 3 : 0), 0, 100),
    commercial: clamp(comD + sezBoost, 0, 100),
    industrial: clamp(indD + sezBoost + (scan.active.some((i) => i.incentives.includes('green_industry')) ? 3 : 0), 0, 100),
    office: clamp(offD + sezBoost, 0, 100),
  };
  const dd = biz.demand;
  const half = 1.5 * 1440 / 10; // fast enough to see taxes bite, slow enough to avoid flicker
  dd.residential = round1(approach(num(dd.residential, 60), nd.residential, dt, half));
  dd.commercial = round1(approach(num(dd.commercial, 30), nd.commercial, dt, half));
  dd.industrial = round1(approach(num(dd.industrial, 25), nd.industrial, dt, half));
  dd.office = round1(approach(num(dd.office, 15), nd.office, dt, half));
  void day;
  return { saleScale: comCap > 0 ? clamp01(sales / comCap) : 0, confidence };
}

export interface TourismResult {
  visitors: number;
  revenue: number;
}

export function computeTourism(state: GameState, scan: CityScan, ctx: EconomyContext): TourismResult {
  const t = state.municipal.business.tourism;
  const mods = scan.mods;
  let appeal = 0;
  let rooms = 0;
  let attractions = 0;
  for (const i of scan.active) {
    const a = num(i.t.attractiveness);
    if (a > 0) {
      appeal += a * (0.6 + 0.4 * (num(i.b.serviceQuality, 60) / 100));
      attractions++;
    } else if (i.cat === 'tourism' || i.cat === 'sports') {
      appeal += 3;
      attractions++;
    }
    rooms += i.hotelRooms;
  }
  appeal += rooms * 0.15;
  const weather = ctx.heatwave ? 0.85 : ctx.raining ? 0.8 : 1;
  const env = 1 - 0.3 * clamp01(ctx.pollution / 100);
  const taxEff = 1 - 0.3 * clamp(ctx.pressure.tourism, -0.5, 1);
  const safety = 0.8 + 0.2 * clamp01(state.services.police.coverage + 0.3);
  const infra = 0.5 + 0.5 * ctx.utilityCoverage;
  const visitors = Math.round(appeal * 12 * weather * env * taxEff * safety * infra * mods.tourismMul);
  const roomNights = rooms * 30;
  const occupancy = rooms > 0 ? clamp01((visitors * 2.5) / roomNights) : 0;
  const revenue = round2(visitors * 0.006);
  t.visitors = visitors;
  t.hotelRooms = Math.round(rooms);
  t.occupancy = occupancy;
  t.attractions = attractions;
  t.revenue = revenue;
  return { visitors, revenue };
}

export function averageLandValue(scan: CityScan): number {
  let s = 0;
  let n = 0;
  for (const i of scan.active) {
    if (i.cat === 'decorative') continue;
    s += num(i.b.landValue, 40);
    n++;
  }
  return n > 0 ? s / n : 0;
}

/** Per-building land value 0..100 from services, utilities, environment and taxes. */
export function updateLandValues(
  state: GameState,
  scan: CityScan,
  ctx: EconomyContext,
  airField: Float32Array | undefined,
  noiseField: Float32Array | undefined,
  fieldIndexOf: (x: number, z: number) => number,
  floodedIds: Set<string>,
  firePenalty: Map<string, number>,
): void {
  const m = scan.mods;
  const taxPenalty = clamp(ctx.pressure.resident, -0.5, 1) * 10;
  for (const i of scan.active) {
    const b = i.b;
    const idx = fieldIndexOf(i.x, i.z);
    const air = airField ? airField[idx] : 0;
    const noise = noiseField ? noiseField[idx] : 0;
    let v = 28;
    v += 12 * (b.powered ? 1 : 0) + 8 * (b.watered ? 1 : 0);
    v += 9 * i.cov.health + 8 * i.cov.education + 7 * i.cov.police + 6 * i.cov.fire + 8 * i.cov.park;
    v += Math.min(10, num(i.t.attractiveness) * 0.2);
    v -= 14 * air + 8 * noise;
    v -= taxPenalty;
    v += m.landValue;
    v += (b.roadConnected === false ? -8 : 2);
    if (i.cat === 'industrial') v -= 6;
    if (i.luxury) v += 10;
    if (floodedIds.has(b.id)) v -= 25;
    v -= firePenalty.get(b.id) ?? 0;
    v += (state.stats.averageHappiness - 60) * 0.1;
    if (scan.towers.length) {
      let up = 0;
      for (const t of scan.towers) {
        const d = Math.hypot(t.x - i.x, t.z - i.z);
        if (d < 600) up += Math.min(6, (t.h / 60) * t.occ * 3) * (1 - d / 600);
      }
      v += Math.min(14, up);
    }
    b.landValue = round1(clamp(v, 0, 100));
  }
}

export const round1 = (v: number): number => Math.round(v * 10) / 10;
export const round2 = (v: number): number => Math.round(v * 100) / 100;

export { TAX_DEFS };
