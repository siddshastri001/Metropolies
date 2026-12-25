/** Inspector sections for engineered roads and skyscrapers. */
import type { RoadInspection } from '../core/infra';
import type { Building, Road } from '../core/types';
import { btn, confirmBtn, h, meter, numberField, section, select, stat, textLine, toggle, View } from './dom';
import { money, num, pct, titleCase } from './format';
import type { Ui } from './context';

export const isStructure = (r: Road): boolean => !!(r.structure || r.interchangeId || r.elevation !== 'ground');

/** Properties and engineering tools appended to the road inspector. */
export function roadExtras(ui: Ui, v: View, id: string): void {
  const get = () => ui.state().roads.find((r) => r.id === id);
  const first = get()!;
  const patch = (p: Parameters<typeof ui.game.updateRoad>[1]) => ui.edit('Edit road', () => ui.game.updateRoad(id, p));
  const number = (label: string, key: 'laneWidth' | 'medianWidth' | 'sidewalkWidth', min: number, max: number) =>
    numberField(v, { label, min, max, step: 0.5, placeholder: 'Type default', get: () => get()?.[key] ?? null, set: (x) => patch({ [key]: x ?? undefined }) });
  const flag = (label: string, key: 'hasBikeLane' | 'hasParking' | 'signals' | 'signs') =>
    toggle(v, { label, get: () => !!get()?.[key], set: (x) => patch({ [key]: x }) });
  let offset = 24;
  v.add(
    section('Cross-section',
      number('Lane width (m)', 'laneWidth', 2, 6),
      number('Median (m)', 'medianWidth', 0, 20),
      number('Sidewalk (m)', 'sidewalkWidth', 0, 12),
      select(v, { label: 'Markings', options: ['standard', 'none', 'dashed', 'double_yellow', 'bus_lane'].map((m) => [m, titleCase(m)]), get: () => get()?.markings ?? 'standard', set: (m) => patch({ markings: m as 'standard' }) }),
      flag('Bike lanes', 'hasBikeLane'),
      flag('Parking lanes', 'hasParking'),
      flag('Traffic signals', 'signals'),
      flag('Road signs', 'signs'),
    ),
    section('Shape & copies',
      btn('Edit points & vertical curve', () => {
        ui.tools.setTool('points');
        ui.tools.select({ roadId: id });
      }, { icon: 'road' }),
      numberField(v, { label: 'Parallel offset (m)', min: -200, max: 200, get: () => offset, set: (x) => (offset = x ?? 24) }),
      btn('Duplicate alongside', () => ui.edit('Duplicate road', () => ui.game.duplicateRoad(id, offset))),
    ),
  );
  if (isStructure(first)) v.add(structureSection(ui, v, first));
}

function structureSection(ui: Ui, v: View, road: Road): HTMLElement {
  const get = () => ui.state().roads.find((r) => r.id === road.id) ?? road;
  const c = () => get().condition;
  let report: RoadInspection | null = null;
  const s = road.structure;
  const kind = s?.kind ?? (road.elevation === 'tunnel' ? 'tunnel' : road.elevation === 'bridge' ? 'bridge' : 'surface');
  const summary = !s ? '' : s.kind === 'bridge'
    ? `${titleCase(s.type)} · ${s.deckCount} deck${s.deckCount > 1 ? 's' : ''} · ${titleCase(s.material)} · piers every ${s.pierSpacing} m`
    : s.kind === 'tunnel'
      ? `${titleCase(s.type)} · level −${s.level} (${s.depth} m) · ${s.width}×${s.height} m · ${titleCase(s.ventilation)} ventilation`
      : `${s.levels} level${s.levels > 1 ? 's' : ''} · ${titleCase(s.material)} · pillars every ${s.pillarSpacing} m`;

  const out = section(`Structure — ${titleCase(kind)}`,
    summary ? h('p', 'muted', summary) : null,
    meter(v, 'Condition', () => (c() ? c()!.condition / 100 : null), 'var(--good)', () => `${num(c()!.condition)}% · ${titleCase(c()!.status)}`),
    meter(v, 'Load', () => c()?.load ?? null, 'var(--amber)', () => pct(c()!.load)),
    h('div', 'stat-grid',
      stat(v, 'Capacity (veh/h)', () => (c() ? num(c()!.capacity) : '—')),
      stat(v, 'Maintenance / month', () => (c() ? money(c()!.monthlyMaintenance) : '—')),
      stat(v, 'Last inspection', () => (c() ? `Day ${num(c()!.lastInspectionDay + 1)}${c()!.inspectionDue ? ' · due' : ''}` : '—')),
    ),
  );
  if (kind === 'tunnel') {
    for (const [label, key] of [['Ventilation', 'ventilationOk'], ['Lighting', 'lightingOk'], ['Drainage', 'drainageOk']] as const) {
      out.append(meter(v, label, () => c()?.[key] ?? null));
    }
  }
  out.append(
    textLine(v, () => c()?.warnings.join(' · ') ?? '', 'warn'),
    textLine(v, () => (report ? `Inspected: ${num(report.lengthM)} m, ${num(report.ageDays)} days old, repair ${money(report.repairCost)}` : c() ? '' : 'Inspect to record a condition report.'), 'readout'),
    h('div', 'actions',
      btn('Inspect', () => {
        report = ui.game.inspectRoad(road.id);
        if (!report) ui.toast('No inspection report is available for this structure', 'warning');
        v.sync();
      }),
      btn('Repair', () => ui.edit('Repair structure', () => ui.game.repairRoad(road.id)) && ui.toast('Repairs completed', 'success'), { kind: 'primary' }),
    ),
  );
  if (road.interchangeId) {
    out.append(confirmBtn('Remove whole interchange', () => {
      if (ui.edit('Remove interchange', () => ui.game.removeInterchange(road.interchangeId!))) ui.tools.select({});
    }, { kind: 'danger' }));
  }
  return out;
}

export function towerSection(ui: Ui, v: View, id: string): void {
  const get = (): Building | undefined => ui.state().buildings.find((b) => b.id === id);
  const first = get();
  if (!first?.skyscraper) return;
  const sky = () => get()?.skyState;
  const met = () => get()?.skyMetrics;
  v.add(section(`Skyscraper — ${titleCase(first.skyscraper.category)}`,
    meter(v, 'Occupancy', () => sky()?.occupancyRate ?? null),
    meter(v, 'Elevator load', () => sky()?.elevatorLoad ?? null, 'var(--amber)'),
    meter(v, 'Fire safety', () => sky()?.fireSafety ?? null, 'var(--good)'),
    meter(v, 'Maintenance', () => sky()?.maintenance ?? null, 'var(--good)'),
    meter(v, 'Accessibility', () => sky()?.accessibility ?? null),
    meter(v, 'Parking use', () => sky()?.parkingUse ?? null, 'var(--amber)'),
    h('div', 'stat-grid',
      stat(v, 'Property value', () => money(sky()?.propertyValue)),
      stat(v, 'Tax / month', () => money(sky()?.taxPerMonth)),
      stat(v, 'Height', () => (met() ? `${num(met()!.height)} m` : '—')),
      stat(v, 'Parking spaces', () => num(met()?.parkingSpaces)),
    ),
    textLine(v, () => sky()?.warnings.join(' · ') ?? '', 'warn'),
    btn('Edit design', () => {
      ui.tools.setTool('tower');
      ui.tools.tower.edit(id);
    }, { kind: 'primary' }),
  ));
}
