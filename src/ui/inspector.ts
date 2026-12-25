/** Right-hand inspector: city overview or the selected object. */
import type { Building, District, NewRoadSpec, Road, RoadElevation, RoadSurface, TransitRoute } from '../core/types';
import { splineLength } from '../core/geometry';
import { zoneDef } from '../core/zones';
import { buildingTemplateOf } from '../world/buildings';
import { getRoadType, resolveRoadSpec, ROAD_MATERIAL_LABELS, ROAD_TYPES, roadMaintenance, defaultHeightOffset } from '../world/roads';
import { POLICY_DEFS, TAX_DEFS } from '../sim/municipal/catalog';
import { btn, colorField, confirmBtn, h, meter, numberField, section, select, slider, stat, textField, toggle, View } from './dom';
import { hexRgb, money, num, pct, rgbHex, signedMoney, titleCase } from './format';
import type { Ui } from './context';
import { roadExtras, towerSection } from './structure';

export interface Panel {
  key: string;
  title: string;
  build: () => View;
}

const MODULES: [string, string][] = [['solar', 'Rooftop solar'], ['garden', 'Garden'], ['parking', 'Parking'], ['rooftop', 'Rooftop amenities']];
const INCENTIVES: [string, string][] = [['housing_subsidy', 'Housing subsidy'], ['green_industry', 'Green industry']];

export function inspectorPanel(ui: Ui): Panel {
  const s = ui.state();
  const sel = ui.tools.getSelection();
  const b = sel.buildingId ? s.buildings.find((x) => x.id === sel.buildingId) : undefined;
  if (b) return { key: `b:${b.id}`, title: 'Building', build: () => buildingView(ui, b.id) };
  const r = sel.roadId ? s.roads.find((x) => x.id === sel.roadId) : undefined;
  if (r) return { key: `r:${r.id}:${r.typeId}:${r.elevation}`, title: 'Road', build: () => roadView(ui, r.id) };
  const d = sel.districtId ? s.districts.find((x) => x.id === sel.districtId) : undefined;
  if (d) return { key: `d:${d.id}`, title: 'District', build: () => districtView(ui, d.id) };
  const route = sel.routeId ? s.transport.routes.find((x) => x.id === sel.routeId) : undefined;
  if (route) return { key: `t:${route.id}:${route.stopIds.length}`, title: 'Transit route', build: () => routeView(ui, route.id) };
  const stop = sel.stopId ? s.transport.stops.find((x) => x.id === sel.stopId) : undefined;
  if (stop) return { key: `s:${stop.id}`, title: 'Transit stop', build: () => stopView(ui, stop.id) };
  const deco = sel.decorationId ? s.decorations.find((x) => x.id === sel.decorationId) : undefined;
  if (deco) {
    return {
      key: `o:${deco.id}`, title: 'Decoration', build: () => new View().add(
        h('h2', null, titleCase(deco.kind)),
        h('p', 'muted', `Scale ${deco.scale.toFixed(1)}×`),
        btn('Remove (Delete)', () => ui.tools.deleteSelection(), { kind: 'danger' }),
      ),
    };
  }
  return { key: `city:${s.milestones.scenario?.id ?? ''}`, title: 'City overview', build: () => cityView(ui) };
}

function cityView(ui: Ui): View {
  const v = new View();
  const st = () => ui.state().stats;
  const has = () => st().population > 0;
  // CityStats stores coverage as percent (0..100); meters expect a 0..1 fraction.
  const cover = (label: string, get: () => number) => meter(v, label, () => (has() ? get() / 100 : null));
  v.add(
    h('div', 'stat-grid',
      stat(v, 'Population', () => num(st().population)),
      stat(v, 'Jobs', () => num(st().jobs)),
      stat(v, 'Unemployment', () => (st().laborForce > 0 ? pct(st().unemploymentRate, 1) : '—')),
      stat(v, 'Buildings', () => num(st().buildings)),
      stat(v, 'Road network', () => `${num(st().roadsKm, 1)} km`),
      stat(v, 'Monthly GDP', () => money(st().gdp)),
      stat(v, 'Land value', () => (st().landValue > 0 ? num(st().landValue) : '—')),
      stat(v, 'Air quality', () => num(st().airQuality)),
    ),
    section('Coverage',
      cover('Power', () => st().powerCoverage),
      cover('Water', () => st().waterCoverage),
      cover('Healthcare', () => st().healthCoverage),
      cover('Education', () => st().educationCoverage),
      cover('Police', () => st().policeCoverage),
      cover('Fire', () => st().fireCoverage),
      cover('Waste', () => st().wasteCoverage),
    ),
  );
  const sc = ui.state().milestones.scenario;
  if (sc) {
    const live = () => ui.state().milestones.scenario ?? sc;
    v.add(section(sc.title,
      h('p', 'muted', sc.description),
      ...sc.objectives.map((o, i) => meter(v, o.label, () => live().objectives[i]?.progress ?? 0, 'var(--amber)',
        () => (live().objectives[i]?.complete ? 'Done' : `${Math.round((live().objectives[i]?.progress ?? 0) * 100)}%`))),
    ));
  }
  v.add(h('div', 'row',
    btn('Statistics', () => ui.openDashboard('stats'), { icon: 'stats' }),
    btn('Budget', () => ui.openDashboard('economy'), { icon: 'economy' }),
  ));
  return v;
}

function buildingView(ui: Ui, id: string): View {
  const v = new View();
  const get = (): Building => ui.state().buildings.find((x) => x.id === id) ?? fallback;
  const fallback = ui.state().buildings.find((x) => x.id === id)!;
  const t = buildingTemplateOf(fallback);
  const g = ui.game;
  const patch = (p: Partial<Building>) => ui.edit('Edit building', () => g.updateBuilding(id, p));

  v.add(
    textField(v, { label: 'Name', get: () => get().name, set: (name) => name && patch({ name }) }),
    h('p', 'muted', [t.name, titleCase(t.category), titleCase(fallback.style), zoneDef(fallback.zone)?.label].filter(Boolean).join(' · ')),
    t.description ? h('p', 'muted', t.description) : null,
    h('div', 'badges', ...(['status', 'power', 'water', 'road'] as const).map((kind) => {
      const el = h('span', 'badge');
      v.bind(() => {
        const b = get();
        const [text, ok] = kind === 'status'
          ? [b.status === 'construction' ? `Building ${pct(b.constructionProgress)}` : titleCase(b.status), b.status === 'active']
          : kind === 'power' ? [b.powered ? 'Powered' : 'No power', b.powered]
          : kind === 'water' ? [b.watered ? 'Water' : 'No water', b.watered]
          : [b.roadConnected ? 'Road access' : 'No road', b.roadConnected];
        el.textContent = text as string;
        el.className = `badge ${ok ? 'good' : 'warn'}`;
      });
      return el;
    })),
    h('div', 'stat-grid',
      stat(v, t.housing ? 'Residents' : 'Occupancy', () => num(get().occupancy) + (t.housing ? ` / ${num(t.housing)}` : '')),
      stat(v, 'Jobs filled', () => `${num(get().jobsFilled)}${t.jobs ? ` / ${num(t.jobs)}` : ''}`),
      stat(v, 'Level', () => `${get().level}${t.maxLevel ? ` / ${t.maxLevel}` : ''}`),
      stat(v, 'Land value', () => num(get().landValue)),
      stat(v, 'Revenue', () => money(get().revenue)),
      stat(v, 'Expenses', () => money(get().expenses)),
      stat(v, 'Profit', () => signedMoney(get().profit), () => (get().profit < 0 ? 'bad' : '')),
      stat(v, 'Upkeep', () => `${money(t.upkeep)}/mo`),
    ),
  );
  const operations = section('Operations',
    numberField(v, { label: 'Capacity override', min: 0, get: () => get().capacityOverride ?? null, set: (x) => patch({ capacityOverride: x }) }),
    slider(v, { label: 'Staffing', min: 0, max: 1.5, step: 0.05, get: () => get().staffing ?? 1, set: (x) => patch({ staffing: x }), fmt: (x) => `${Math.round(x * 100)}%` }),
    numberField(v, { label: 'Monthly budget (₹M)', min: 0, step: 0.1, get: () => get().serviceBudget ?? null, set: (x) => patch({ serviceBudget: x }) }),
  );
  if (t.services?.length) {
    operations.append(h('p', 'muted', t.services.map((x) => `${titleCase(x.kind)}: capacity ${num(x.capacity)}, radius ${num(x.radius)} m`).join(' · ')));
    operations.append(stat(v, 'Service quality', () => num(get().serviceQuality)));
  }
  towerSection(ui, v, id);
  v.add(
    operations,
    section('Appearance & modules',
      h('div', 'row',
        colorField(v, { label: 'Facade colour', get: () => get().customColor ?? get().palette[0] ?? '#8899aa', set: (hex) => patch({ customColor: hex }) }),
        btn('Original colour', () => patch({ customColor: null })),
      ),
      ...MODULES.map(([key, label]) => toggle(v, {
        label,
        get: () => get().modules.includes(key),
        set: (on) => patch({ modules: on ? [...new Set([...get().modules, key])] : get().modules.filter((m) => m !== key) }),
      })),
    ),
    h('div', 'actions',
      btn('Upgrade', () => ui.edit('Upgrade building', () => g.upgradeBuilding(id)) && ui.toast('Building upgraded', 'success'), { kind: 'primary' }),
      btn('Duplicate', () => ui.edit('Duplicate building', () => g.duplicateBuilding(id))),
      btn('Move', () => {
        ui.tools.setTool('build');
        ui.tools.build.startMove(id);
      }),
      btn('Focus', () => ui.camera.focusOn(get().x, get().z), { icon: 'focus' }),
      confirmBtn('Demolish', () => ui.tools.deleteSelection(), { kind: 'danger' }),
    ),
  );
  return v;
}

function roadView(ui: Ui, id: string): View {
  const v = new View();
  const first = ui.state().roads.find((x) => x.id === id)!;
  const get = (): Road => ui.state().roads.find((x) => x.id === id) ?? first;
  const spec = () => resolveRoadSpec(get());
  const patch = (p: Partial<NewRoadSpec>) => ui.edit('Edit road', () => ui.game.updateRoad(id, p));
  v.add(
    textField(v, { label: 'Name', get: () => get().name ?? '', set: (name) => patch({ name }) }),
    h('p', 'muted', getRoadType(first.typeId).name),
    h('div', 'stat-grid',
      stat(v, 'Length', () => `${num(splineLength(get().points, get().closed))} m`),
      stat(v, 'Congestion', () => pct(ui.state().traffic.roadCongestion[id])),
      stat(v, 'Maintenance', () => `${money(roadMaintenance(get()))}/mo`),
      stat(v, 'Width', () => `${num(spec().laneCount * spec().laneWidth + spec().medianWidth + spec().sidewalkWidth * 2, 1)} m`),
    ),
    section('Configuration',
      select(v, { label: 'Upgrade / change type', options: ROAD_TYPES.map((r) => [r.id, r.name]), get: () => get().typeId,
        set: (typeId) => patch({ typeId, corridor: undefined, laneCount: undefined, oneWay: undefined, speedLimit: undefined, surface: undefined }) }),
      numberField(v, { label: 'Lanes', min: 1, max: 24, get: () => spec().laneCount, set: (x) => patch({ laneCount: x === null ? undefined : Math.round(x) }) }),
      numberField(v, { label: 'Speed limit (km/h)', min: 10, max: 140, step: 5, get: () => spec().speedLimit, set: (x) => patch({ speedLimit: x ?? undefined }) }),
      select(v, { label: 'Surface', options: Object.entries(ROAD_MATERIAL_LABELS), get: () => get().surface ?? spec().surface, set: (x) => patch({ surface: x as RoadSurface }) }),
      select(v, { label: 'Elevation', options: [['ground', 'Ground'], ['bridge', 'Bridge'], ['tunnel', 'Tunnel']], get: () => get().elevation,
        set: (x) => patch({ elevation: x as RoadElevation, heightOffset: defaultHeightOffset(x as RoadElevation) }) }),
      first.elevation !== 'ground'
        ? slider(v, { label: first.elevation === 'bridge' ? 'Height' : 'Depth', min: 4, max: 40, step: 1, get: () => get().heightOffset, set: (heightOffset) => patch({ heightOffset }), fmt: (x) => `${x} m` })
        : null,
      toggle(v, { label: 'One-way', get: () => spec().oneWay, set: (oneWay) => patch({ oneWay }) }),
      toggle(v, { label: 'Streetlights', get: () => get().streetlights ?? spec().sidewalkWidth > 0, set: (streetlights) => patch({ streetlights }) }),
      toggle(v, { label: 'Roadside trees', get: () => get().trees ?? !!spec().tags?.includes('trees'), set: (trees) => patch({ trees }) }),
      toggle(v, { label: 'Barriers', get: () => get().barrier ?? !!spec().tags?.includes('barrier'), set: (barrier) => patch({ barrier }) }),
      toggle(v, { label: 'Toll road', get: () => !!get().toll, set: (toll) => patch({ toll }) }),
    ),
    h('div', 'actions',
      btn('Focus', () => {
        const p = get().points[Math.floor(get().points.length / 2)];
        ui.camera.focusOn(p.x, p.z);
      }, { icon: 'focus' }),
      confirmBtn('Remove road', () => ui.tools.deleteSelection(), { kind: 'danger' }),
    ),
  );
  roadExtras(ui, v, id);
  return v;
}

function districtView(ui: Ui, id: string): View {
  const v = new View();
  const first = ui.state().districts.find((x) => x.id === id)!;
  const get = (): District => ui.state().districts.find((x) => x.id === id) ?? first;
  const g = ui.game;
  const patch = (p: Parameters<typeof g.updateDistrict>[1]) => ui.edit('Edit district', () => g.updateDistrict(id, p));
  const day = () => ui.state().time.day;
  v.add(
    textField(v, { label: 'Name', get: () => get().name, set: (name) => name && patch({ name }) }),
    colorField(v, { label: 'Colour', get: () => rgbHex(get().color), set: (hex) => patch({ color: hexRgb(hex) }) }),
    h('div', 'stat-grid',
      stat(v, 'Population', () => num(get().stats.population)),
      stat(v, 'Jobs', () => num(get().stats.jobs)),
      stat(v, 'Buildings', () => num(get().stats.buildings)),
      stat(v, 'Businesses', () => num(get().stats.businesses)),
      stat(v, 'Land value', () => num(get().stats.averageLandValue)),
      stat(v, 'Happiness', () => (get().stats.population ? num(get().stats.averageHappiness) : '—')),
      stat(v, 'Tax / month', () => money(get().stats.monthlyTaxRevenue)),
    ),
    section('Coverage', ...(['health', 'education', 'police', 'fire'] as const).map((k) =>
      meter(v, titleCase(k), () => (get().stats.buildings ? get().stats.coverage[k] : null)))),
    section('Incentives',
      toggle(v, { label: 'Special economic zone', get: () => !!get().specialEconomicZone, set: (on) => patch({ specialEconomicZone: on }) }),
      numberField(v, { label: 'Tax holiday (days from now)', min: 0, max: 3600, placeholder: 'None',
        get: () => ((get().taxHolidayUntilDay ?? 0) > day() ? get().taxHolidayUntilDay! - day() : null),
        set: (x) => patch({ taxHolidayUntilDay: x ? day() + Math.round(x) : 0 }) }),
      ...INCENTIVES.map(([key, label]) => toggle(v, {
        label,
        get: () => !!get().incentives?.includes(key),
        set: (on) => patch({ incentives: on ? [...(get().incentives ?? []), key] : (get().incentives ?? []).filter((x) => x !== key) }),
      })),
    ),
    section('District tax rates', h('p', 'muted', 'Switch on an override to replace the city rate here.'),
      ...TAX_DEFS.map((tax) => {
        const city = () => ui.state().municipal.taxes[tax.type];
        const override = () => get().taxOverrides[tax.type];
        const setRate = (rate: number | null) => ui.edit('District tax', () => g.setDistrictTax(id, tax.type, rate));
        const row = slider(v, { label: tax.label, min: tax.min, max: tax.max, step: 0.5, get: () => override() ?? city(), set: setRate, fmt: (x) => `${x}%`, tip: tax.description });
        v.bind(() => row.classList.toggle('inherited', override() === undefined));
        const check = toggle(v, { label: '', get: () => override() !== undefined, set: (on) => setRate(on ? city() : null), tip: `Override ${tax.label}` });
        check.querySelector('input')!.setAttribute('aria-label', `Override ${tax.label}`);
        return h('div', 'override-row', check, row);
      }),
    ),
    section('District policies', ...POLICY_DEFS.map((p) => toggle(v, {
      label: p.label,
      tip: `${p.description} ${p.effects}`,
      get: () => get().policies.includes(p.id),
      set: (on) => ui.edit('District policy', () => g.setDistrictPolicy(id, p.id, on)),
    }))),
    confirmBtn('Remove district', () => {
      if (ui.edit('Remove district', () => g.removeDistrict(id))) ui.tools.select({});
    }, { kind: 'danger' }),
  );
  return v;
}

function routeView(ui: Ui, id: string): View {
  const v = new View();
  const first = ui.state().transport.routes.find((x) => x.id === id)!;
  const get = (): TransitRoute => ui.state().transport.routes.find((x) => x.id === id) ?? first;
  const patch = (p: Parameters<typeof ui.game.updateTransitRoute>[1]) => ui.edit('Edit route', () => ui.game.updateTransitRoute(id, p));
  v.add(
    textField(v, { label: 'Route name', get: () => get().name, set: (name) => name && patch({ name }) }),
    h('p', 'muted', `${titleCase(first.mode)} · ${first.stopIds.length} stops`),
    colorField(v, { label: 'Line colour', get: () => rgbHex(get().color), set: (hex) => patch({ color: hexRgb(hex) }) }),
    slider(v, { label: 'Vehicles', min: 1, max: 30, step: 1, get: () => get().vehicleCount, set: (vehicleCount) => patch({ vehicleCount }) }),
    numberField(v, { label: 'Fare (₹)', min: 0, max: 1000, get: () => get().fare, set: (x) => x !== null && patch({ fare: x }) }),
    toggle(v, { label: 'In service', get: () => get().active, set: (active) => patch({ active }) }),
    h('div', 'stat-grid', stat(v, 'Riders aboard', () => num(ui.state().transport.vehicles.filter((x) => x.routeId === id).reduce((a, x) => a + x.passengers, 0)))),
    section('Stops', h('ol', 'stop-list', ...first.stopIds.map((sid) => {
      const stop = ui.state().transport.stops.find((x) => x.id === sid);
      return h('li', null, stop ? btn(stop.name, () => ui.camera.focusOn(stop.x, stop.z), { kind: 'ghost' }) : 'Removed stop');
    }))),
    confirmBtn('Remove route', () => ui.tools.deleteSelection(), { kind: 'danger' }),
  );
  return v;
}

function stopView(ui: Ui, id: string): View {
  const stop = ui.state().transport.stops.find((x) => x.id === id)!;
  const routes = ui.state().transport.routes.filter((r) => r.stopIds.includes(id));
  return new View().add(
    h('h2', null, stop.name),
    h('p', 'muted', `${titleCase(stop.mode)} stop`),
    section('Served by', ...(routes.length
      ? routes.map((r) => btn(r.name, () => ui.tools.select({ routeId: r.id })))
      : [h('p', 'muted', 'No routes use this stop yet.')])),
    h('div', 'actions',
      btn('Focus', () => ui.camera.focusOn(stop.x, stop.z), { icon: 'focus' }),
      confirmBtn('Remove stop', () => ui.tools.deleteSelection(), { kind: 'danger' }),
    ),
  );
}
