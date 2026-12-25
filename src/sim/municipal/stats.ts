/** CityStats refresh. Coverage values in CityStats are percentages (0..100). */
import type { GameState } from '../../core/types';
import type { CityScan } from './scan';
import { averageLandValue } from './economy';
import { clamp, num } from './util';

export function refreshStats(state: GameState, scan: CityScan, roadsKm: number, happiness: number): void {
  const st = state.stats;
  const m = state.municipal;
  const svc = state.services;
  const biz = m.business;
  st.population = Math.round(scan.pop);
  st.households = num(state.citizens?.households) > 0 ? Math.round(state.citizens.households) : Math.round(scan.pop / 3.6);
  st.jobs = Math.round(scan.slotsTotal);
  st.employed = Math.round(scan.employed);
  st.unemployed = Math.round(scan.unemployed);
  st.laborForce = Math.round(scan.laborForce);
  st.unemploymentRate = scan.laborForce > 0 ? scan.unemployed / scan.laborForce : 0;
  st.averageHappiness = Math.round(happiness * 10) / 10;
  st.approval = m.approval;
  st.landValue = Math.round(averageLandValue(scan) * 10) / 10;
  st.airQuality = state.environment.airQuality;
  const cong = num(state.traffic?.congestionIndex);
  st.traffic = Math.round(clamp(cong, 0, 1) * 1000) / 10;
  st.powerCoverage = Math.round(svc.utilities.power.coverage * 1000) / 10;
  st.waterCoverage = Math.round(svc.utilities.water.coverage * 1000) / 10;
  st.healthCoverage = Math.round(svc.health.coverage * 1000) / 10;
  st.educationCoverage = Math.round(svc.education.coverage * 1000) / 10;
  st.policeCoverage = Math.round(svc.police.coverage * 1000) / 10;
  st.fireCoverage = Math.round(svc.fire.coverage * 1000) / 10;
  st.wasteCoverage = Math.round(svc.waste.coverage * 1000) / 10;
  st.demand = { ...biz.demand };
  st.buildings = state.buildings?.length ?? 0;
  st.roadsKm = Math.round(roadsKm * 100) / 100;
  st.tourism = biz.tourism.visitors;
  st.gdp = biz.gdp;
  st.funds = m.finance.funds;
  st.debt = m.finance.debt;
  const lm = m.finance.lastMonth;
  st.monthlySurplus = Math.round((lm.income - lm.expenses) * 100) / 100;
}
