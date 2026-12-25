/** Management dashboards shown in the right drawer. */
import type { BuildingCategory, RouteMode, TransitMode } from '../core/types';
import { DEPARTMENT_DEFS, POLICY_DEFS, TAX_DEFS } from '../sim/municipal/catalog';
import { btn, confirmBtn, h, meter, numberField, section, segmented, slider, stat, textLine, toggle, View } from './dom';
import { lineChart } from './charts';
import { money, num, pct, rgbCss, signedMoney, titleCase } from './format';
import { setPaletteCategory } from './flyout';
import type { DashboardId, Ui } from './context';

export const DASHBOARD_TITLES: Record<DashboardId, string> = {
  economy: 'Economy & taxes', government: 'Government', services: 'City services',
  utilities: 'Utilities', transport: 'Transport', stats: 'Statistics',
};

let transportTab: TransitMode = 'bus';

/** Rows that are rebuilt only when their key changes, then kept in sync. */
function liveList(v: View, key: () => string, render: (sub: View) => void): HTMLElement {
  const host = h('div');
  let last: string | null = null;
  let sub: View | null = null;
  v.bind(() => {
    const k = key();
    if (k !== last) {
      last = k;
      sub = new View('list');
      render(sub);
      host.replaceChildren(sub.el);
    } else sub?.sync();
  });
  return host;
}

export function buildDashboard(ui: Ui, id: DashboardId): View {
  const v = new View();
  const g = ui.game;
  const state = () => ui.state();
  const palette = (flyout: 'services' | 'utilities', category: BuildingCategory, label: string) => btn(label, () => {
    setPaletteCategory(category);
    ui.openDashboard(null);
    ui.openFlyout(flyout);
  }, { icon: 'plus' });

  if (id === 'economy') {
    const fin = () => state().municipal.finance;
    const period = () => (Object.keys(fin().lastMonth.incomeByType).length ? fin().lastMonth : fin().current);
    const breakdown = (title: string, get: () => Record<string, number>) => section(title, liveList(v,
      () => Object.keys(get()).sort().join(),
      (sub) => {
        const keys = Object.keys(get()).sort((a, b) => get()[b] - get()[a]);
        for (const k of keys) sub.add(stat(sub, titleCase(k), () => money(get()[k] ?? 0)));
        if (!keys.length) sub.add(h('p', 'muted', 'Nothing recorded yet.'));
      }));
    v.add(
      h('div', 'stat-grid',
        stat(v, 'Funds', () => (state().mode === 'sandbox' ? 'Unlimited' : money(fin().funds))),
        stat(v, 'Monthly surplus', () => signedMoney(state().stats.monthlySurplus), () => (state().stats.monthlySurplus < 0 ? 'bad' : 'good')),
        stat(v, 'Income (month)', () => money(period().income)),
        stat(v, 'Expenses (month)', () => money(period().expenses)),
        stat(v, 'Debt', () => money(fin().debt)),
        stat(v, 'Credit rating', () => num(fin().creditRating)),
      ),
      lineChart(v, [
        { label: 'Income', color: '#4ade80', values: () => fin().history.map((p) => p.income) },
        { label: 'Expenses', color: '#fb7185', values: () => fin().history.map((p) => p.expenses) },
      ]),
      lineChart(v, [{ label: 'Treasury', color: '#ffbe55', values: () => fin().history.map((p) => p.funds) }]),
      section('City tax rates', h('p', 'muted', 'The figure beside each rate is what it raised in the latest recorded month.'),
        ...TAX_DEFS.map((tax) => {
          const row = slider(v, {
            label: tax.label, min: tax.min, max: tax.max, step: 0.5, tip: tax.description,
            get: () => state().municipal.taxes[tax.type],
            set: (rate) => ui.edit('Set tax', () => g.setCityTax(tax.type, rate)),
            fmt: (x) => `${x}%`,
          });
          row.append(textLine(v, () => {
            const raised = period().incomeByType[tax.type];
            return raised === undefined ? 'Raised —' : `Raised ${money(raised)}`;
          }, 'sub'));
          return row;
        })),
      breakdown('Income breakdown', () => period().incomeByType),
      breakdown('Spending breakdown', () => period().expensesByCategory),
      section('Loans',
        stat(v, 'Borrowing limit', () => money(fin().loanLimit)),
        h('div', 'row', ...[25, 100, 250].map((amount) =>
          confirmBtn(`Borrow ${money(amount)}`, () => ui.edit('Take loan', () => g.takeLoan(amount))))),
        liveList(v, () => fin().loans.map((l) => l.id).join(), (sub) => {
          for (const loan of fin().loans) {
            const cur = () => fin().loans.find((l) => l.id === loan.id) ?? loan;
            sub.add(h('div', 'list-item',
              textLine(sub, () => `${money(cur().remaining)} left · ${pct(cur().annualInterestRate, 1)} · ${money(cur().monthlyPayment)}/mo`, ''),
              confirmBtn('Repay', () => ui.edit('Repay loan', () => g.repayLoan(loan.id)))));
          }
          if (!fin().loans.length) sub.add(h('p', 'muted', 'No outstanding loans.'));
        })),
    );
  } else if (id === 'government') {
    const m = () => state().municipal;
    v.add(
      meter(v, 'Public approval', () => m().approval / 100, 'var(--amber)'),
      h('div', 'stat-grid',
        stat(v, 'Next election', () => `Day ${num(m().elections.nextElectionDay + 1)}`),
        stat(v, 'Days away', () => num(Math.max(0, m().elections.nextElectionDay - state().time.day))),
        stat(v, 'Last election', () => {
          const r = m().elections.lastResult;
          return r ? `${r.won ? 'Won' : 'Lost'} at ${num(r.approval)}%` : '—';
        }),
      ),
      section('Department budgets (₹M per month)', ...DEPARTMENT_DEFS.map((d) => {
        const dep = () => m().departments[d.id];
        const row = slider(v, {
          label: d.name, min: 0, max: Math.max(1, +(d.baseBudget * 3).toFixed(1)), step: Math.max(0.05, +(d.baseBudget / 40).toFixed(2)), tip: d.description,
          get: () => dep()?.budget ?? d.baseBudget,
          set: (x) => ui.edit('Department budget', () => g.setDepartmentBudget(d.id, x)),
          fmt: (x) => money(x),
        });
        row.append(textLine(v, () => `${dep()?.head ?? d.head} · satisfaction ${num(dep()?.satisfaction)}`, 'sub'));
        return row;
      })),
      section('Citywide policies', ...POLICY_DEFS.map((p) => {
        const row = toggle(v, {
          label: p.label,
          get: () => !!m().policies[p.id],
          set: () => ui.edit('Toggle policy', () => g.togglePolicy(p.id)),
        });
        return h('div', 'policy', row, h('p', 'sub', `${p.description} ${p.effects} · base cost ${money(p.monthlyCost)}/mo, grows with population`));
      })),
      section('Citizen complaints', liveList(v, () => m().complaints.filter((c) => !c.resolved).map((c) => c.id).join(), (sub) => {
        const open = m().complaints.filter((c) => !c.resolved);
        for (const c of open.slice(-20).reverse()) {
          sub.add(h('div', `list-item severity-${c.severity}`, h('span', 'badge', titleCase(c.category)), h('p', null, c.text), h('small', null, `Day ${c.day + 1}`)));
        }
        if (!open.length) sub.add(h('p', 'muted', 'No open complaints.'));
      })),
    );
  } else if (id === 'services') {
    const sv = () => state().services;
    const service = (title: string, key: 'health' | 'education' | 'police' | 'fire' | 'waste', category: BuildingCategory, extra: [string, () => string][]) => {
      const m = () => sv()[key];
      return section(title,
        meter(v, 'Coverage', () => (state().stats.population ? m().coverage : null)),
        meter(v, 'Utilisation', () => (m().capacity > 0 ? m().utilization : null), 'var(--amber)', () => pct(m().utilization)),
        h('div', 'stat-grid',
          stat(v, 'Facilities', () => num(m().facilities)),
          stat(v, 'Capacity', () => num(m().capacity)),
          stat(v, 'Demand', () => num(m().demand)),
          stat(v, 'Quality', () => (m().facilities ? num(m().quality) : '—')),
          stat(v, 'Staff', () => num(m().staff)),
          stat(v, 'Spend / month', () => money(m().budget)),
          ...extra.map(([label, get]) => stat(v, label, get)),
        ),
        palette('services', category, `Build ${title.toLowerCase()}`));
    };
    v.add(
      service('Healthcare', 'health', 'healthcare', [['Beds', () => num(sv().health.beds)], ['Patients', () => num(sv().health.patients)], ['Doctors', () => num(sv().health.doctors)], ['Wait', () => (sv().health.facilities ? `${num(sv().health.waitingTime)} min` : '—')]]),
      service('Education', 'education', 'education', [['Students', () => num(sv().education.students)], ['Teachers', () => num(sv().education.teachers)], ['Literacy', () => pct(sv().education.literacy)], ['Research', () => num(sv().education.researchOutput)]]),
      service('Police', 'police', 'safety', [['Officers', () => num(sv().police.officers)], ['Crime /1k', () => num(sv().police.crimeRate, 1)], ['Solved', () => num(sv().police.casesSolved)], ['Prisoners', () => `${num(sv().police.prisoners)} / ${num(sv().police.prisonCapacity)}`]]),
      service('Fire & rescue', 'fire', 'safety', [['Firefighters', () => num(sv().fire.firefighters)], ['Active fires', () => num(sv().fire.activeFires)], ['Put out', () => num(sv().fire.firesExtinguished)], ['Readiness', () => pct(sv().fire.disasterReadiness)]]),
      service('Waste', 'waste', 'utility', [['Produced t/day', () => num(sv().waste.produced, 1)], ['Collected', () => num(sv().waste.collected, 1)], ['Recycled', () => pct(sv().waste.recycled)], ['Landfill', () => (sv().waste.landfillCapacity ? pct(sv().waste.landfillUsed / sv().waste.landfillCapacity) : '—')]]),
    );
  } else if (id === 'utilities') {
    const u = () => state().services.utilities;
    for (const [key, title, unit] of [['power', 'Electricity', 'MW'], ['water', 'Water supply', 'm³/day'], ['sewage', 'Sewage', 'm³/day']] as const) {
      const m = () => u()[key];
      v.add(section(title,
        meter(v, 'Buildings served', () => (u().totalBuildings ? m().coverage : null)),
        meter(v, 'Load', () => (m().capacity > 0 ? m().consumed / m().capacity : null), 'var(--amber)'),
        h('div', 'stat-grid',
          stat(v, `Capacity ${unit}`, () => num(m().capacity, 1)),
          stat(v, 'Demand', () => num(m().consumed, 1)),
          stat(v, 'Shortage', () => num(m().shortage, 1), () => (m().shortage > 0 ? 'bad' : '')),
          stat(v, 'Plants', () => num(m().plants)),
          ...(key === 'sewage' ? [stat(v, 'Overflow', () => num(u().sewage.overflow, 1))] : []),
        )));
    }
    v.add(palette('utilities', 'utility', 'Build utility plants'));
  } else if (id === 'transport') {
    const t = () => state().transport;
    const modes: TransitMode[] = ['bus', 'tram', 'metro', 'train', 'taxi', 'air', 'ship'];
    v.add(segmented(v, modes.map((m) => ({ value: m, label: m === 'ship' ? 'Sea' : titleCase(m) })), () => transportTab, (m) => (transportTab = m), 'seg wrap'));
    const s = () => t().stats[transportTab];
    const isRoute = () => !['air', 'ship'].includes(transportTab);
    v.add(
      h('div', 'stat-grid',
        stat(v, 'Passengers / month', () => num(s()?.passengers)),
        stat(v, 'Revenue', () => money(s()?.revenue)),
        stat(v, 'Operating cost', () => money(s()?.cost)),
        stat(v, 'Vehicles', () => num(s()?.vehicles)),
        stat(v, 'Lines', () => num(s()?.lines)),
        stat(v, 'Coverage', () => pct(s()?.coverage)),
        stat(v, 'Airport passengers', () => num(t().airportPassengers)),
        stat(v, 'Port cargo (t)', () => num(t().portCargo)),
        stat(v, 'Freight (t)', () => num(t().freightTons)),
      ),
      numberField(v, { label: 'Standard fare (₹)', min: 0, max: 5000, get: () => t().fares[transportTab] ?? 0,
        set: (x) => x !== null && ui.edit('Set fare', () => g.setFare(transportTab, x)) }),
      liveList(v, () => `${transportTab}|${t().routes.map((r) => r.id + r.name).join()}|${t().stops.length}`, (sub) => {
        if (!isRoute()) {
          sub.add(h('p', 'muted', 'Air and sea traffic is generated by airports and ports you build.'), palette('utilities', 'transport', 'Build airport or port'));
          return;
        }
        const mode = transportTab as RouteMode;
        sub.add(btn(`Draw new ${mode} route`, () => {
          ui.openDashboard(null);
          ui.tools.setTool('transit');
          ui.tools.transit.kind = 'route';
          ui.tools.transit.setMode(mode);
        }, { kind: 'primary', icon: 'plus' }));
        const routes = t().routes.filter((r) => r.mode === mode);
        for (const r of routes) {
          const dot = h('i', 'swatch');
          dot.style.background = rgbCss(r.color);
          sub.add(h('div', 'list-item', dot, h('div', 'grow', h('strong', null, r.name), h('small', null, `${r.stopIds.length} stops`)),
            btn('Edit', () => {
              ui.openDashboard(null);
              ui.tools.setTool('select');
              ui.tools.select({ routeId: r.id });
            })));
        }
        if (!routes.length) sub.add(h('p', 'muted', `No ${mode} routes yet.`));
        sub.add(stat(sub, `${titleCase(mode)} stops`, () => num(t().stops.filter((x) => x.mode === mode).length)));
      }),
    );
  } else {
    const st = () => state().stats;
    const c = () => state().citizens;
    const biz = () => state().municipal.business;
    const env = () => state().environment;
    const hist = () => state().municipal.finance.history;
    v.add(
      section('Population', h('div', 'stat-grid',
        stat(v, 'Residents', () => num(st().population)), stat(v, 'Households', () => num(st().households)),
        stat(v, 'Children', () => num(c().ageGroups.children)), stat(v, 'Adults', () => num(c().ageGroups.adults)),
        stat(v, 'Seniors', () => num(c().ageGroups.seniors)), stat(v, 'Students', () => num(c().students)),
        stat(v, 'Net migration', () => num(c().migrationNet)), stat(v, 'Avg income', () => (c().averageIncome ? `₹${num(c().averageIncome)}` : '—')),
      ), lineChart(v, [{ label: 'Population', color: '#4fd8eb', values: () => hist().map((p) => p.population) }])),
      section('Employment & business', h('div', 'stat-grid',
        stat(v, 'Jobs', () => num(st().jobs)), stat(v, 'Labour force', () => num(st().laborForce)),
        stat(v, 'Employed', () => num(st().employed)), stat(v, 'Unemployed', () => num(st().unemployed)),
        stat(v, 'GDP / month', () => money(biz().gdp)), stat(v, 'Confidence', () => num(biz().businessConfidence)),
        stat(v, 'Inflation', () => `${num(biz().inflation, 1)}%`), stat(v, 'Exports', () => money(biz().exports)),
        stat(v, 'Imports', () => money(biz().imports)), stat(v, 'Sales', () => money(biz().commercialSales)),
      )),
      section('Tourism', h('div', 'stat-grid',
        stat(v, 'Visitors', () => num(biz().tourism.visitors)), stat(v, 'Hotel rooms', () => num(biz().tourism.hotelRooms)),
        stat(v, 'Occupancy', () => (biz().tourism.hotelRooms ? pct(biz().tourism.occupancy) : '—')), stat(v, 'Revenue', () => money(biz().tourism.revenue)),
      )),
      section('Traffic', h('div', 'stat-grid',
        stat(v, 'Vehicles', () => num(state().traffic.totalVehicles)), stat(v, 'Avg speed', () => (state().traffic.totalVehicles ? `${num(state().traffic.averageSpeed)} km/h` : '—')),
        stat(v, 'Congestion', () => pct(state().traffic.congestionIndex)), stat(v, 'Accidents', () => num(state().traffic.accidents.length)),
      )),
      section('Environment',
        meter(v, 'Air quality', () => env().airQuality / 100),
        meter(v, 'Water quality', () => env().waterQuality / 100),
        meter(v, 'Ground quality', () => env().groundQuality / 100),
        meter(v, 'Green space', () => env().greenSpace / 100, '#4ade80'),
        meter(v, 'Noise', () => env().noiseLevel / 100, 'var(--amber)'),
        meter(v, 'Pollution', () => env().pollution / 100, '#fb7185'),
      ),
      section('Infrastructure', h('div', 'stat-grid',
        stat(v, 'Buildings', () => num(state().buildings.length)), stat(v, 'Roads', () => num(state().roads.length)),
        stat(v, 'Road length', () => `${num(st().roadsKm, 1)} km`), stat(v, 'Districts', () => num(state().districts.length)),
        stat(v, 'Level', () => num(state().milestones.level)), stat(v, 'XP', () => num(state().milestones.xp)),
      ), lineChart(v, [{ label: 'Approval', color: '#ffbe55', values: () => hist().map((p) => p.approval) }])),
    );
  }
  return v;
}
