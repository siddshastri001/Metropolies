/**
 * Finance: tax revenue, expenses, month rollover, loans, and the command helpers used by Game.
 */
import type { DepartmentId, FinancePeriod, GameState, Loan, TaxType } from '../../core/types';
import type { BInfo, CityScan } from './scan';
import { facilityText } from './scan';
import { DEPARTMENT_DEFS, POLICY_DEF_BY_ID, TAX_DEF_BY_TYPE } from './catalog';
import { buildingOutput, taxCompliance } from './economy';
import type { EconomyContext, EconomyOutputs } from './economy';
import { operatingCost } from './services';
import type { RoadCache } from './environment';
import { clamp, clamp01, fmtM, isSandboxLike, markMunicipalDirty, num } from './util';
import { powerKindOf } from './services';
import { infrastructureMonthlyCost, resetMonthlyInfrastructure } from './infrastructure';

type Notify = (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;

/* ------------------------------------------------------------------ */
/* Rates                                                               */
/* ------------------------------------------------------------------ */

const HOLIDAY_TYPES = new Set<TaxType>(['residential', 'commercial', 'industrial', 'corporate', 'land', 'luxury']);

/** Effective rate (percent) for a tax in the context of a building's district. */
export function effectiveRate(state: GameState, type: TaxType, info?: Pick<BInfo, 'district' | 'holiday' | 'sez' | 'incentives'> | null): number {
  let r = info?.district?.taxOverrides?.[type];
  if (typeof r !== 'number' || !Number.isFinite(r)) r = num(state.municipal.taxes[type], TAX_DEF_BY_TYPE[type].defaultRate);
  if (info) {
    if (info.holiday && HOLIDAY_TYPES.has(type)) return 0;
    if (info.sez && (type === 'corporate' || type === 'industrial' || type === 'commercial')) r *= 0.75;
    if (info.incentives.includes('housing_subsidy') && (type === 'residential' || type === 'luxury' || type === 'land')) r *= 0.5;
    if (info.incentives.includes('green_industry') && type === 'industrial') r *= 0.6;
  }
  return r;
}

/* ------------------------------------------------------------------ */
/* Monthly computation                                                 */
/* ------------------------------------------------------------------ */

export interface BuildingResult {
  info: BInfo;
  revenue: number;
  expenses: number;
  profit: number;
}

export interface MonthlyExtras {
  fireCost: number;
  floodCost: number;
  burning: Set<string>;
}

export interface MonthlyReport {
  income: number;
  expenses: number;
  incomeByType: Record<string, number>;
  expensesByCategory: Record<string, number>;
  buildings: BuildingResult[];
  /** Tax revenue attributed to each district (₹M). */
  districtRevenue: Record<string, number>;
}

const DEPT_OF_KIND: Record<string, DepartmentId> = {
  health: 'healthcare', education: 'education', police: 'police', fire: 'fire', waste: 'environment', park: 'environment',
};

export function policyCostScale(pop: number): number {
  return Math.max(1, Math.sqrt(pop / 3000));
}

export function computeMonthly(
  state: GameState,
  scan: CityScan,
  ec: EconomyContext,
  eo: EconomyOutputs,
  roads: RoadCache,
  extras: MonthlyExtras,
): MonthlyReport {
  const m = state.municipal;
  const svc = state.services;
  const biz = m.business;
  const mods = scan.mods;
  const wage = biz.employment.averageWage;
  const wageM = wage / 1e6;
  const empRate = scan.pop > 0 ? clamp01(scan.employed / scan.pop) : 0;
  const distRev: Record<string, number> = {};
  const inc: Record<string, number> = {};
  for (const k of Object.keys(m.taxes) as TaxType[]) inc[k] = 0;
  const addTax = (type: TaxType, base: number, info?: BInfo | null): void => {
    if (base <= 0) return;
    const rate = effectiveRate(state, type, info ?? null);
    const amt = base * (rate / 100) * taxCompliance(type, rate);
    inc[type] += amt;
    if (info?.district) distRev[info.district.id] = (distRev[info.district.id] ?? 0) + amt;
  };

  const results: BuildingResult[] = [];
  let hotelRevenueTotal = 0;
  let comFilled = 0;
  let parkingFacilities = 0;
  const tourism = biz.tourism;
  const visitors = tourism.visitors;
  const totalRooms = Math.max(1, tourism.hotelRooms);
  const nights = Math.min(tourism.hotelRooms * 30, visitors * 2.5);
  const carRate = carOwnership(state);
  const vehiclesBase = 0.008;

  for (const i of scan.active) {
    const t = i.t;
    const b = i.b;
    const lv = clamp(num(b.landValue, 50), 0, 100) / 100;
    const burningFactor = extras.burning.has(b.id) ? 0.5 : 1;
    let revenue = 0;
    let expenses = 0;
    const sky = b.skyState;
    if (sky && sky.propertyValue > 0) {
      // Towers pay property tax on their assessed value (monthly = value / 12 × rate).
      const cat = i.cat === 'residential' ? 'residential' : 'commercial';
      addTax(cat, sky.propertyValue / 12, i);
      if (i.luxury) addTax('luxury', sky.propertyValue / 12 * 0.25, i);
    }
    if (i.housing > 0) {
      const pop = i.pop;
      if (pop > 0) {
        if (!sky) addTax('residential', pop * 0.0045 * (0.6 + 0.8 * lv), i);
        addTax('income', pop * empRate * wageM, i);
        if (i.luxury) addTax('luxury', pop * 0.02, i);
        inc.vehicle += pop * carRate * vehiclesBase * (0.7 + 0.6 * lv) * (effectiveRate(state, 'vehicle', i) / 100) * taxCompliance('vehicle', effectiveRate(state, 'vehicle', i)) * mods.carTaxMul;
      }
    }
    if (i.cat === 'commercial' || i.cat === 'industrial') {
      const gross = buildingOutput(i, ec, eo.confidence) * (i.cat === 'commercial' ? eo.saleScale : 1) * burningFactor;
      let hotelRev = 0;
      if (i.hotelRooms > 0) {
        const share = i.hotelRooms / totalRooms;
        hotelRev = nights * share * 0.0015 * mods.tourismMul;
        hotelRevenueTotal += hotelRev;
      }
      revenue = gross + hotelRev;
      const wages = i.filled * wageM;
      const cogs = gross * (i.cat === 'commercial' ? 0.4 : 0.45);
      const upkeep = num(t.upkeep) * 0.5;
      const pw = i.b.powered ? 0 : 0;
      const prop = gross * 0.4 * (effectiveRate(state, i.cat, i) / 100) * taxCompliance(i.cat, effectiveRate(state, i.cat, i));
      addTax(i.cat, gross * 0.4, i);
      expenses = wages + cogs + upkeep + prop + pw;
      const profit = revenue - expenses;
      if (profit > 0) addTax('corporate', profit, i);
      if (i.cat === 'commercial') {
        comFilled += i.filled;
        addTax('sales', gross * 0.8, i);
      }
    }
    if (/parking/.test(facilityText(t)) && i.cat !== 'residential') parkingFacilities++;
    if (revenue === 0 && i.housing === 0 && i.cat !== 'commercial' && i.cat !== 'industrial') expenses = operatingCost(i);
    if (sky && b.skyMetrics) {
      revenue += sky.propertyValue * 0.005 * sky.occupancyRate;
      expenses += b.skyMetrics.upkeepPerMonth * (0.6 + 0.4 * sky.maintenance) + sky.taxPerMonth;
    }
    results.push({ info: i, revenue, expenses, profit: revenue - expenses });
  }
  // Hotel / tourism taxes. Hotels are counted in-building above; tourism tax covers non-lodging spending.
  addTax('hotel', hotelRevenueTotal, null);
  addTax('tourism', Math.max(0, tourism.revenue - hotelRevenueTotal), null);

  // Tolls, parking, transit.
  let tolls = 0;
  for (const r of roads.tolled) {
    const c = state.traffic?.roadCongestion?.[r.id];
    const flow = 0.3 + (c !== undefined ? c : 0.2);
    tolls += r.km * 0.05 * flow * Math.min(1, scan.pop / 2000 + 0.2);
  }
  addTax('toll', tolls * mods.tollRevenueMul, null);
  addTax('parking', comFilled * 0.0018 + parkingFacilities * 0.06, null);
  let fares = 0;
  const ts = state.transport?.stats;
  if (ts) for (const k of Object.keys(ts) as (keyof typeof ts)[]) fares += num(ts[k]?.revenue);
  addTax('transit_fare', fares * mods.transitRevenueMul, null);
  let transitCost = 0;
  if (ts) for (const k of Object.keys(ts) as (keyof typeof ts)[]) transitCost += num(ts[k]?.cost);

  // Utility charges.
  addTax('electricity', num(svc.utilities.power.produced) * 0.576, null);
  addTax('water', num(svc.utilities.water.produced) * 30 * 0.00003 + num(svc.utilities.sewage.produced) * 30 * 0.00001, null);
  addTax('waste', num(svc.waste.collected) * 30 * 0.012, null);

  // Land development.
  let holdings = 0;
  for (const i of scan.active) if (i.cat !== 'decorative') holdings += i.b.width * i.b.depth * (0.2 + num(i.b.landValue, 50) / 100) * 0.0003;
  addTax('land', scan.newConstructionValue + holdings, null);

  let income = 0;
  for (const k of Object.keys(inc)) {
    inc[k] = Math.round(inc[k] * 10000) / 10000;
    income += inc[k];
  }

  /* ---------------- expenses ---------------- */
  const exp: Record<string, number> = {};
  for (const d of DEPARTMENT_DEFS) exp[d.id] = 0;
  const deptBuildings = new Map<DepartmentId, Map<string, number>>();
  for (const kind of Object.keys(DEPT_OF_KIND)) {
    const dept = DEPT_OF_KIND[kind];
    const list = scan.facilities[kind as keyof typeof scan.facilities];
    for (const f of list) {
      let mp = deptBuildings.get(dept);
      if (!mp) deptBuildings.set(dept, (mp = new Map()));
      mp.set(f.info.b.id, operatingCost(f.info));
    }
  }
  const serviceIds = new Set<string>();
  for (const mp of deptBuildings.values()) for (const id of mp.keys()) serviceIds.add(id);

  for (const d of DEPARTMENT_DEFS) {
    const ds = m.departments[d.id];
    const budget = num(ds?.budget, d.baseBudget);
    const mp = deptBuildings.get(d.id);
    let upkeep = 0;
    if (mp) for (const v of mp.values()) upkeep += v;
    const activity = d.id === 'finance' ? 1 : mp && mp.size > 0 ? 1 : 0.15;
    exp[d.id] = Math.max(budget * activity, upkeep);
    if (ds) ds.budget = budget;
  }
  let utilities = 0;
  let otherGov = 0;
  let transportBuildings = 0;
  for (const i of scan.active) {
    if (serviceIds.has(i.b.id)) continue;
    if (i.cat === 'utility') {
      utilities += operatingCost(i);
    } else if (i.cat === 'transport') {
      transportBuildings += operatingCost(i);
    } else if (i.cat === 'government' || i.cat === 'sports' || i.cat === 'tourism' || i.cat === 'special' || i.cat === 'decorative' || i.cat === 'safety' || i.cat === 'healthcare' || i.cat === 'education') {
      otherGov += operatingCost(i);
    }
  }
  // fuel for fossil / nuclear plants
  for (const i of scan.active) {
    const out = num(i.t.powerOutput);
    if (out <= 0) continue;
    const k = powerKindOf(facilityText(i.t));
    if (k === 'coal' || k === 'gas' || k === 'nuclear') utilities += out * 0.02;
  }
  exp.public_works += otherGov + extras.floodCost;
  exp.transport += transportBuildings + transitCost;
  exp.fire += extras.fireCost;
  exp.roads = roads.upkeep;
  exp.infrastructure = infrastructureMonthlyCost(state);
  exp.utilities = utilities;
  // Loan payments (cash basis, principal + interest).
  let debtPay = 0;
  for (const l of m.finance.loans) debtPay += Math.min(l.monthlyPayment, l.remaining + (l.remaining * l.annualInterestRate) / 12);
  exp.debt = debtPay;
  // Policies.
  let policyCost = 0;
  const scale = policyCostScale(scan.pop);
  for (const id of Object.keys(m.policies)) if (m.policies[id]) policyCost += (POLICY_DEF_BY_ID[id]?.monthlyCost ?? 0) * scale;
  exp.policies = policyCost;

  let expenses = 0;
  for (const k of Object.keys(exp)) {
    exp[k] = Math.round(exp[k] * 10000) / 10000;
    expenses += exp[k];
  }
  void hotelRevenueTotal;
  return { income, expenses, incomeByType: inc, expensesByCategory: exp, buildings: results, districtRevenue: distRev };
}

function carOwnership(state: GameState): number {
  const list = state.citizens?.citizens;
  if (list && list.length >= 20) {
    let c = 0;
    for (const x of list) if (x.carOwned) c++;
    return clamp(c / list.length, 0.02, 0.8);
  }
  return 0.14;
}

export function periodFromReport(r: MonthlyReport): FinancePeriod {
  return {
    income: r.income,
    expenses: r.expenses,
    surplus: r.income - r.expenses,
    incomeByType: { ...r.incomeByType },
    expensesByCategory: { ...r.expensesByCategory },
  };
}

/* ------------------------------------------------------------------ */
/* Month close                                                         */
/* ------------------------------------------------------------------ */

export interface CloseRuntime {
  autoLoanCounter: number;
}

export function closeMonth(state: GameState, report: MonthlyReport, day: number, notify: Notify, rt: CloseRuntime): void {
  const fin = state.municipal.finance;
  const sandbox = isSandboxLike(state);
  // Apply per-building monthly financials.
  for (const r of report.buildings) {
    r.info.b.revenue = Math.round(r.revenue * 1000) / 1000;
    r.info.b.expenses = Math.round(r.expenses * 1000) / 1000;
    r.info.b.profit = Math.round(r.profit * 1000) / 1000;
  }
  for (const d of state.districts ?? []) {
    if (d.stats) d.stats.monthlyTaxRevenue = Math.round((report.districtRevenue[d.id] ?? 0) * 1000) / 1000;
  }
  resetMonthlyInfrastructure(state);
  // Loans.
  const keep: Loan[] = [];
  let debtPaid = 0;
  for (const l of fin.loans) {
    const interest = (l.remaining * l.annualInterestRate) / 12;
    const pay = Math.min(l.monthlyPayment, l.remaining + interest);
    l.remaining = l.remaining + interest - pay;
    debtPaid += pay;
    if (l.remaining <= 0.001) notify(`Loan ${l.id} fully repaid — treasury relieved of ${fmtM(l.principal)} in debt.`, 'success');
    else keep.push(l);
  }
  fin.loans = keep;
  fin.debt = keep.reduce((s, l) => s + l.remaining, 0);
  report.expensesByCategory.debt = Math.round(debtPaid * 10000) / 10000;
  report.expenses = Object.values(report.expensesByCategory).reduce((a, b) => a + b, 0);

  const surplus = report.income - report.expenses;
  fin.funds += surplus;
  fin.totalRevenue += report.income;
  fin.totalExpenses += report.expenses;
  fin.lastMonth = periodFromReport(report);
  fin.lastMonth.expenses = report.expenses;
  fin.lastMonth.surplus = surplus;

  if (surplus < 0) notify(`Budget deficit last month: ${fmtM(surplus)}. Review taxes and department budgets.`, 'warning');

  if (Number.isFinite(fin.funds) && fin.funds < 0) {
    if (sandbox) {
      fin.funds = 0;
    } else {
      // Emergency loan up to the limit.
      const room = fin.loanLimit - fin.debt;
      if (room > 1) {
        const amount = Math.min(room, Math.ceil((-fin.funds + 10) / 5) * 5);
        const loan = makeLoan(state, amount, 0.14, 36, `loan-auto-${++rt.autoLoanCounter}`, day);
        fin.loans.push(loan);
        fin.funds += amount;
        fin.debt += amount;
        notify(`Treasury ran dry — emergency loan of ${fmtM(amount)} taken at 14%.`, 'warning');
      }
      if (fin.funds < 0) notify(`Bankruptcy risk: treasury at ${fmtM(fin.funds)} and no credit left. Raise taxes or cut spending now!`, 'error');
    }
  }

  fin.history.push({
    day,
    funds: Number.isFinite(fin.funds) ? fin.funds : 0,
    income: report.income,
    expenses: report.expenses,
    population: state.stats.population,
    approval: state.municipal.approval,
  });
  if (fin.history.length > 120) fin.history.splice(0, fin.history.length - 120);

  const annual = Math.max(1, report.income * 12);
  const rating = 700 + (state.municipal.approval - 50) * 2 - (fin.debt / annual) * 150 + (fin.funds >= 0 ? 20 : -60);
  fin.creditRating = Math.round(clamp(rating, 300, 900));
  fin.loanLimit = Math.round(clamp(40 + report.income * 18, 40, 5000) * (fin.creditRating / 700));
  state.municipal.lastTaxUpdateDay = Math.floor(day / 30) * 30;
}

/* ------------------------------------------------------------------ */
/* Loans & command helpers                                             */
/* ------------------------------------------------------------------ */

function monthlyPaymentFor(principal: number, annualRate: number, months: number): number {
  const r = annualRate / 12;
  if (r <= 0) return principal / months;
  return (principal * r) / (1 - Math.pow(1 + r, -months));
}

export function makeLoan(state: GameState, amount: number, rate: number, term: number, id: string, day: number): Loan {
  return {
    id,
    principal: amount,
    remaining: amount,
    annualInterestRate: rate,
    termMonths: term,
    monthlyPayment: Math.round(monthlyPaymentFor(amount, rate, term) * 10000) / 10000,
    takenDay: day,
  };
}

export function takeLoanInState(state: GameState, amountMillions: number): { ok: boolean; error?: string; loanId?: string } {
  const fin = state.municipal?.finance;
  if (!fin) return { ok: false, error: 'No finance data' };
  const amount = Math.round(amountMillions * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Loan amount must be positive' };
  if (fin.debt + amount > fin.loanLimit + 1e-9) {
    return { ok: false, error: `Loan exceeds your credit limit (${fmtM(Math.max(0, fin.loanLimit - fin.debt))} available)` };
  }
  const rate = clamp(0.06 + ((900 - fin.creditRating) / 900) * 0.12, 0.05, 0.2);
  const term = amount > 100 ? 120 : amount > 30 ? 60 : 36;
  const day = Math.floor((state.time?.totalMinutes ?? 0) / 1440);
  const id = `loan-${day}-${fin.loans.length + 1}-${Math.round(amount)}`;
  fin.loans.push(makeLoan(state, amount, rate, term, id, day));
  fin.debt += amount;
  fin.funds += amount;
  markMunicipalDirty(state);
  return { ok: true, loanId: id };
}

export function repayLoanInState(state: GameState, loanId: string, amountMillions?: number): { ok: boolean; error?: string; paid?: number } {
  const fin = state.municipal?.finance;
  if (!fin) return { ok: false, error: 'No finance data' };
  const loan = fin.loans.find((l) => l.id === loanId);
  if (!loan) return { ok: false, error: 'Loan not found' };
  let amount = amountMillions === undefined ? loan.remaining : Math.min(amountMillions, loan.remaining);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Repayment must be positive' };
  if (amount > fin.funds + 1e-9) {
    if (amountMillions === undefined) return { ok: false, error: `Not enough funds to repay in full (need ${fmtM(amount)})` };
    return { ok: false, error: 'Not enough funds' };
  }
  amount = Math.round(amount * 10000) / 10000;
  loan.remaining = Math.max(0, loan.remaining - amount);
  fin.funds -= amount;
  if (loan.remaining <= 0.001) fin.loans = fin.loans.filter((l) => l.id !== loanId);
  fin.debt = fin.loans.reduce((s, l) => s + l.remaining, 0);
  markMunicipalDirty(state);
  return { ok: true, paid: amount };
}

export function setDepartmentBudgetInState(state: GameState, dept: DepartmentId, monthlyBudget: number): { ok: boolean; error?: string } {
  const d = state.municipal?.departments?.[dept];
  if (!d) return { ok: false, error: 'Unknown department' };
  if (!Number.isFinite(monthlyBudget) || monthlyBudget < 0) return { ok: false, error: 'Budget must be zero or positive' };
  d.budget = Math.round(monthlyBudget * 1000) / 1000;
  markMunicipalDirty(state);
  return { ok: true };
}

export function togglePolicyInState(state: GameState, policyId: string): { ok: boolean; enabled?: boolean; error?: string } {
  if (!POLICY_DEF_BY_ID[policyId]) return { ok: false, error: 'Unknown policy' };
  const p = state.municipal.policies;
  p[policyId] = !p[policyId];
  markMunicipalDirty(state);
  return { ok: true, enabled: p[policyId] };
}

export function setCityTaxInState(state: GameState, type: TaxType, rate: number): { ok: boolean; error?: string; rate?: number } {
  const def = TAX_DEF_BY_TYPE[type];
  if (!def) return { ok: false, error: 'Unknown tax' };
  if (!Number.isFinite(rate)) return { ok: false, error: 'Rate must be a number' };
  if (rate < def.min || rate > def.max) return { ok: false, error: `${def.label} must be between ${def.min}% and ${def.max}%` };
  state.municipal.taxes[type] = Math.round(rate * 100) / 100;
  markMunicipalDirty(state);
  return { ok: true, rate: state.municipal.taxes[type] };
}
