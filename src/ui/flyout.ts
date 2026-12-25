/** Left tool rail flyouts: palettes and tool pickers. */
import type { BuildingCategory, BuildingTemplate, RoadCategory, ZoneDef } from '../core/types';
import { ZONE_DEFS } from '../core/zones';
import { BUILDING_CATALOG, DECORATION_CATALOG } from '../world/catalog';
import { ROAD_TYPES } from '../world/roads';
import { MODE_COLORS } from '../tools/transit';
import type { TerrainMode } from '../tools/brush';
import { btn, h, segmented, toggle, View } from './dom';
import { money, num, rgbCss, titleCase } from './format';
import { OVERLAYS, type FlyoutId, type Ui } from './context';
import { CAMERA_MODES } from './topbar';
import { levelSelect } from './designer';
import type { AlignKind } from '../tools/align';

export const SERVICE_CATEGORIES: BuildingCategory[] = ['healthcare', 'education', 'safety', 'government', 'tourism', 'sports'];
export const UTILITY_CATEGORIES: BuildingCategory[] = ['utility', 'transport'];

export const FLYOUT_TITLES: Record<FlyoutId, string> = {
  select: 'Inspect & camera', terrain: 'Terrain', road: 'Roads', zone: 'Zoning', district: 'Districts',
  build: 'Construction', services: 'City services', utilities: 'Utilities & transit hubs',
  transit: 'Public transport', decor: 'Decorations', overlays: 'Data overlays', engineering: 'Engineering',
};

/** Persisted palette filters. */
const filters = { query: '', category: 'residential' as string, region: 'all', style: 'all' };
export function setPaletteCategory(c: string): void {
  filters.category = c;
  filters.query = '';
}

function card(title: string, meta: string, active: boolean, onClick: () => void, swatch?: Node, tip?: string): HTMLButtonElement {
  const b = btn('', onClick, { class: 'card', aria: title, tip });
  if (swatch) b.append(swatch);
  b.append(h('div', 'card-text', h('strong', null, title), h('small', null, meta)));
  b.classList.toggle('active', active);
  return b;
}

const dot = (color: string) => {
  const d = h('i', 'swatch');
  d.style.background = color;
  return d;
};

function silhouette(t: BuildingTemplate): HTMLElement {
  const el = h('i', 'silhouette');
  const tower = h('b');
  tower.style.height = `${Math.min(100, 28 + Math.sqrt(t.floors) * 13)}%`;
  tower.style.width = `${Math.min(80, 30 + t.width)}%`;
  tower.style.backgroundColor = t.palette[0] ?? '#789';
  tower.style.borderTopColor = t.palette[2] ?? '#456';
  el.append(tower);
  return el;
}

function buildingList(ui: Ui, v: View, categories: BuildingCategory[]): void {
  if (!categories.includes(filters.category as BuildingCategory)) filters.category = categories[0];
  const list = h('div', 'card-list');
  const search = h('input', { type: 'search', placeholder: 'Search all buildings…', value: filters.query, 'aria-label': 'Search buildings' });
  const regionSel = h('select', { 'aria-label': 'Region' },
    h('option', { value: 'all' }, 'All regions'), h('option', { value: 'indian' }, 'Indian'), h('option', { value: 'international' }, 'International'));
  const styles = [...new Set(BUILDING_CATALOG.map((t) => t.style))].sort();
  const styleSel = h('select', { 'aria-label': 'Architectural style' },
    h('option', { value: 'all' }, 'All styles'), ...styles.map((s) => h('option', { value: s }, titleCase(s))));
  regionSel.value = filters.region;
  styleSel.value = filters.style;
  const tabs = h('div', 'tabs');
  let rendered = '';
  const render = (force = false) => {
    const state = ui.state();
    const pop = state.stats.population;
    const free = state.mode === 'sandbox' || state.mode === 'creative';
    const key = `${filters.query}|${filters.category}|${filters.region}|${filters.style}|${ui.tools.build.templateId}|${free ? 'free' : pop}`;
    if (!force && key === rendered) return;
    rendered = key;
    const q = filters.query.toLowerCase();
    const items = BUILDING_CATALOG.filter((t) => {
      if (q) {
        if (!categories.includes(t.category) || !`${t.name} ${t.tags?.join(' ') ?? ''}`.toLowerCase().includes(q)) return false;
      } else if (t.category !== filters.category) return false;
      const indian = t.region === 'indian' || t.style === 'indian';
      if (filters.region === 'indian' && !indian) return false;
      if (filters.region === 'international' && indian) return false;
      return filters.style === 'all' || t.style === filters.style;
    });
    list.replaceChildren(...items.map((t) => {
      const locked = !free && (t.unlockPop ?? 0) > pop;
      const b = card(
        t.name,
        locked ? `Unlocks at ${num(t.unlockPop)} residents` : `${money(t.cost)} · ${t.width}×${t.depth} m`,
        ui.tools.build.templateId === t.id,
        () => {
          if (locked) return ui.toast(`${t.name} unlocks at ${num(t.unlockPop)} residents`, 'info');
          ui.tools.setTool('build');
          ui.tools.build.choose(t.id);
          render(true);
        },
        silhouette(t),
        [t.description, t.housing ? `Homes ${t.housing}` : '', t.jobs ? `Jobs ${t.jobs}` : '', `Upkeep ${money(t.upkeep)}/mo`].filter(Boolean).join(' · '),
      );
      b.classList.toggle('locked', locked);
      return b;
    }));
    if (!items.length) list.append(h('p', 'muted', 'No buildings match these filters.'));
    [...tabs.children].forEach((c, i) => c.classList.toggle('active', !q && categories[i] === filters.category));
  };
  tabs.append(...categories.map((c) => btn(titleCase(c), () => {
    filters.category = c;
    filters.query = search.value = '';
    render();
  })));
  search.addEventListener('input', () => {
    filters.query = search.value;
    render();
  });
  regionSel.addEventListener('change', () => {
    filters.region = regionSel.value;
    render();
  });
  styleSel.addEventListener('change', () => {
    filters.style = styleSel.value;
    render();
  });
  v.add(search, h('div', 'row', regionSel, styleSel), categories.length > 1 ? tabs : null, list);
  v.bind(() => render());
}

export function buildFlyout(ui: Ui, id: FlyoutId): View {
  const v = new View('flyout-body');
  const { tools, camera } = ui;
  const pick = (cards: { el: HTMLButtonElement; on: () => boolean }[]) => {
    v.bind(() => cards.forEach((c) => c.el.classList.toggle('active', c.on())));
    return cards.map((c) => c.el);
  };

  if (id === 'select') {
    v.add(h('div', 'card-list', ...pick([
      { el: card('Select & inspect', 'Click anything in the city', false, () => tools.setTool('select')), on: () => tools.active === 'select' },
      { el: card('Bulldoze', 'Click to demolish (undoable)', false, () => tools.setTool('bulldoze')), on: () => tools.active === 'bulldoze' },
    ])));
    v.add(h('h4', null, 'Camera'), segmented(v, CAMERA_MODES.map((m) => ({ value: m.id, label: m.label })), () => camera.mode, (m) => camera.setMode(m), 'seg wrap'));
    v.add(toggle(v, { label: 'Underground view (U)', get: () => ui.underground, set: (on) => ui.setUnderground(on) }));
  } else if (id === 'terrain') {
    const modes: [TerrainMode, string, string][] = [
      ['raise', 'Raise', 'Build up hills'], ['lower', 'Lower', 'Dig valleys and lakes'], ['flatten', 'Flatten', 'Level to the start height'],
      ['smooth', 'Smooth', 'Soften slopes'], ['noise', 'Roughen', 'Add natural variation'], ['set', 'Set elevation', 'Level to an exact height'], ['paint', 'Paint', 'Change ground material'],
    ];
    v.add(h('div', 'card-grid', ...pick(modes.map(([mode, label, meta]) => ({
      el: card(label, meta, false, () => {
        tools.brush.terrain.mode = mode;
        if (mode === 'set' && tools.brush.terrain.target === null) tools.brush.terrain.target = 10;
        if (mode !== 'set') tools.brush.terrain.target = null;
        tools.setTool('terrain');
      }),
      on: () => tools.active === 'terrain' && tools.brush.terrain.mode === mode,
    })))));
  } else if (id === 'road') {
    const cats: RoadCategory[] = ['residential', 'medium', 'large', 'highway', 'special'];
    for (const cat of cats) {
      const types = ROAD_TYPES.filter((r) => r.category === cat);
      if (!types.length) continue;
      v.add(h('h4', null, titleCase(cat)), h('div', 'card-list', ...pick(types.map((r) => ({
        el: card(r.name, `${r.laneCount} lanes · ${r.speedLimit} km/h · ₹${num(r.costPerMeter < 1 ? r.costPerMeter * 1e6 : r.costPerMeter)}/m`, false, () => {
          tools.road.typeId = r.id;
          tools.setTool('road');
        }, h('i', 'lanes', ...Array.from({ length: Math.min(8, r.laneCount) }, () => h('b'))), r.description),
        on: () => tools.active === 'road' && tools.road.typeId === r.id,
      })))));
    }
  } else if (id === 'zone') {
    const zoneCard = (z: ZoneDef) => ({
      el: card(z.label, `${['Low', 'Medium', 'High'][z.density - 1]} density`, false, () => {
        tools.brush.zone.type = z.id;
        tools.setTool('zone');
      }, dot(rgbCss(z.color))),
      on: () => tools.active === 'zone' && tools.brush.zone.type === z.id,
    });
    v.add(h('div', 'card-list', ...pick([{
      el: card('Erase zoning', 'Clear painted zones', false, () => {
        tools.brush.zone.type = null;
        tools.setTool('zone');
      }, dot('repeating-linear-gradient(45deg,#f66 0 3px,#321 3px 6px)')),
      on: () => tools.active === 'zone' && tools.brush.zone.type === null,
    }])));
    for (const cat of ['residential', 'commercial', 'industrial', 'special'] as const) {
      v.add(h('h4', null, titleCase(cat)), h('div', 'card-grid', ...pick(ZONE_DEFS.filter((z) => z.category === cat).map(zoneCard))));
    }
  } else if (id === 'district') {
    v.add(btn('Draw new district', () => tools.setTool('district'), { kind: 'primary', icon: 'plus' }));
    const list = h('div', 'card-list');
    let key = '';
    v.bind(() => {
      const ds = ui.state().districts;
      const k = ds.map((d) => d.id + d.name + d.color.join()).join('|');
      if (k === key && list.childElementCount) return;
      key = k;
      list.replaceChildren(...ds.map((d) => card(d.name, `${num(d.stats?.population)} residents`, false, () => {
        tools.setTool('select');
        tools.select({ districtId: d.id });
        const n = d.points.length || 1;
        camera.focusOn(d.points.reduce((a, p) => a + p.x, 0) / n, d.points.reduce((a, p) => a + p.z, 0) / n);
      }, dot(rgbCss(d.color)))));
      if (!ds.length) list.append(h('p', 'muted', 'No districts yet. Districts can set their own taxes and policies.'));
    });
    v.add(h('h4', null, 'Your districts'), list);
  } else if (id === 'build' || id === 'services' || id === 'utilities') {
    const cats: BuildingCategory[] = id === 'services' ? SERVICE_CATEGORIES : id === 'utilities' ? UTILITY_CATEGORIES
      : (['residential', 'commercial', 'industrial', 'decorative', 'special'] as BuildingCategory[]).filter((c) => BUILDING_CATALOG.some((t) => t.category === c));
    buildingList(ui, v, cats.length ? cats : ['residential']);
  } else if (id === 'transit') {
    const modes = Object.keys(MODE_COLORS) as (keyof typeof MODE_COLORS)[];
    const start = (mode: keyof typeof MODE_COLORS, kind: 'route' | 'stop') => {
      tools.setTool('transit');
      tools.transit.kind = kind;
      tools.transit.setMode(mode);
      tools.changed();
    };
    v.add(h('h4', null, 'Draw a route'), h('div', 'card-grid', ...pick(modes.map((m) => ({
      el: card(`${titleCase(m)} route`, 'Click stops in order', false, () => start(m, 'route'), dot(rgbCss(MODE_COLORS[m]))),
      on: () => tools.active === 'transit' && tools.transit.kind === 'route' && tools.transit.mode === m,
    })))));
    v.add(h('h4', null, 'Place single stops'), h('div', 'seg wrap', ...modes.map((m) => btn(titleCase(m), () => start(m, 'stop')))));
    v.add(btn('Routes & ridership', () => ui.openDashboard('transport'), { icon: 'stats' }));
    v.add(btn('Stations, airports & ports', () => ui.openFlyout('utilities'), { icon: 'building' }));
  } else if (id === 'decor') {
    const groups = [...new Set(DECORATION_CATALOG.map((d) => d.category))];
    for (const g of groups) {
      v.add(h('h4', null, titleCase(g)), h('div', 'card-grid', ...pick(DECORATION_CATALOG.filter((d) => d.category === g).map((d) => ({
        el: card(d.name, money(d.cost), false, () => {
          tools.brush.decor.kind = d.kind;
          if (!d.brushPlaceable) tools.brush.decor.brush = false;
          tools.setTool('decor');
        }),
        on: () => tools.active === 'decor' && tools.brush.decor.kind === d.kind,
      })))));
    }
  } else if (id === 'engineering') {
    const align = (kind: AlignKind, label: string, meta: string) => ({
      el: card(label, meta, false, () => {
        tools.align.setKind(kind);
        tools.setTool('align');
      }),
      on: () => tools.active === 'align' && tools.align.kind === kind,
    });
    const other = (tool: 'interchange' | 'tower' | 'points' | 'multi', label: string, meta: string) => ({
      el: card(label, meta, false, () => tools.setTool(tool)),
      on: () => tools.active === tool,
    });
    v.add(h('h4', null, 'Design'), h('div', 'card-list', ...pick([
      align('road', 'Roads', 'Curves, S-bends, circles and spirals'),
      align('bridge', 'Bridges', '15 bridge types'),
      align('tunnel', 'Tunnels', '9 types on 5 underground levels'),
      align('elevated', 'Elevated', 'Viaducts for road, rail, tram and paths'),
      other('interchange', 'Interchanges', 'Cloverleaf, stack, turbine and more'),
      other('tower', 'Towers', 'Design and place skyscrapers'),
    ])));
    v.add(h('h4', null, 'Edit'), h('div', 'card-list', ...pick([
      other('points', 'Road shape', 'Drag, add and remove control points'),
      other('multi', 'Multi-select', 'Box select, align, move, delete'),
    ])));
    v.add(levelSelect(v, ui), toggle(v, { label: 'Underground view (U)', get: () => ui.underground, set: (on) => ui.setUnderground(on) }));
  } else if (id === 'overlays') {
    v.add(h('div', 'card-grid', ...pick(OVERLAYS.map((o) => ({
      el: card(o.label, o.id === 'none' ? 'Normal view' : `${o.low} → ${o.high}`, false, () => ui.setOverlay(o.id)),
      on: () => ui.overlay === o.id,
    })))));
    v.add(h('p', 'muted', 'Press G to cycle overlays.'));
  }
  return v;
}
