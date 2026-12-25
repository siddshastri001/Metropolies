/** Docked design panels for the engineering tools. */
import {
  BRIDGE_TYPES, CORRIDOR_LABELS, INTERCHANGE_TYPES, SKYSCRAPER_CATEGORIES, TUNNEL_TYPES,
  type Corridor, type FacadeKind, type FootprintShape, type InterchangeType, type RoofKind, type SkyscraperCategory,
  type SkyscraperSpec, type SkyscraperStyle, type StructureMaterial,
} from '../core/infra';
import type { RGB, RoadSurface } from '../core/types';
import { dist2D } from '../core/geometry';
import { getRoadType, ROAD_MATERIAL_LABELS, ROAD_TYPES, roadCorridor, roadWidth } from '../world/roads';
import type { AlignKind, AlignTool } from '../tools/align';
import { MAX_SPIRAL_TURNS, SHAPES } from '../tools/shapes';
import { MIN_INTERCHANGE_RADIUS } from '../world/interchanges';
import { skyscraperSpecError } from '../world/skyscrapers';
import { bridgeSpec, depthForLevel, tunnelSpec } from '../tools/specs';
import { btn, colorField, confirmBtn, h, numberField, section, segmented, select, slider, stat, textField, textLine, toggle, View } from './dom';
import { hexRgb, money, num, pct, rgbHex, titleCase } from './format';
import type { Panel } from './inspector';
import type { Ui } from './context';

type Opt = [string, string];
const opts = (ids: readonly string[]): Opt[] => ids.map((id) => [id, titleCase(id)]);
const MATERIALS = opts(['concrete', 'steel', 'stone', 'timber', 'composite', 'brick']);
const DECOR = ['planters', 'banners', 'statues', 'flags', 'viewpoint'];
const EXTRAS = ['rooftop_garden', 'pool', 'helipad', 'solar', 'observation_deck', 'rooftop_restaurant', 'mechanical', 'parking', 'plaza', 'fountain', 'trees', 'sky_bridge', 'wind_turbines'];

export const LEVEL_OPTIONS: Opt[] = [['0', 'All levels'], ...[1, 2, 3, 4, 5].map((n): Opt => [String(n), `Level −${n} (${depthForLevel(n)} m)`])];

export function levelSelect(v: View, ui: Ui): HTMLElement {
  return select(v, { label: 'Underground level shown', options: LEVEL_OPTIONS, get: () => String(ui.undergroundLevel), set: (x) => ui.setUndergroundLevel(Number(x)) });
}

/** Numeric slider bound to a key of a plain object. */
function range<T>(v: View, target: () => T, key: keyof T, label: string, min: number, max: number, step: number, unit: string, after: () => void): HTMLElement {
  return slider(v, {
    label, min, max, step, live: true,
    get: () => Number(target()[key]),
    set: (x) => {
      (target() as Record<keyof T, unknown>)[key] = x;
      after();
    },
    fmt: (x) => `${x}${unit}`,
  });
}

function check<T>(v: View, target: () => T, key: keyof T, label: string, after: () => void): HTMLElement {
  return toggle(v, { label, get: () => !!target()[key], set: (x) => {
    (target() as Record<keyof T, unknown>)[key] = x;
    after();
  } });
}

function choose<T>(v: View, target: () => T, key: keyof T, label: string, options: Opt[], after: () => void): HTMLElement {
  return select(v, { label, options, get: () => String(target()[key]), set: (x) => {
    (target() as Record<keyof T, unknown>)[key] = x;
    after();
  } });
}

function colour<T>(v: View, target: () => T, key: keyof T, label: string, fallback: RGB, after: () => void): HTMLElement {
  return colorField(v, { label, get: () => rgbHex((target()[key] as RGB | undefined) ?? fallback), set: (hex) => {
    (target() as Record<keyof T, unknown>)[key] = hexRgb(hex);
    after();
  } });
}

function listToggle(v: View, list: () => string[], id: string, after: () => void): HTMLElement {
  return toggle(v, { label: titleCase(id), get: () => list().includes(id), set: (on) => {
    const l = list();
    if (on) l.push(id);
    else l.splice(l.indexOf(id), 1);
    after();
  } });
}

/* ---------- alignment (road / bridge / tunnel / elevated) ---------- */

const KIND_TITLE: Record<AlignKind, string> = { road: 'Advanced road', elevated: 'Elevated structure', bridge: 'Bridge designer', tunnel: 'Tunnel designer' };

function alignView(ui: Ui): View {
  const v = new View();
  const a: AlignTool = ui.tools.align;
  const changed = () => {
    a.evaluate();
    ui.tools.changed();
  };
  const type = () => getRoadType(a.typeId);
  const prop = <K extends keyof typeof a.props>(key: K, value: (typeof a.props)[K]) => {
    a.props[key] = value;
    a.evaluate();
  };
  const num_ = (label: string, key: 'laneCount' | 'laneWidth' | 'medianWidth' | 'sidewalkWidth' | 'speedLimit' | 'minRadius', min: number, max: number, step: number, placeholder: string) =>
    numberField(v, { label, min, max, step, placeholder, get: () => a.props[key] ?? null, set: (x) => prop(key, x ?? undefined) });
  const flag = (label: string, key: 'oneWay' | 'hasBikeLane' | 'hasParking' | 'streetlights' | 'signals' | 'trees' | 'barrier' | 'signs' | 'toll', fallback: () => boolean) =>
    toggle(v, { label, get: () => a.props[key] ?? fallback(), set: (x) => prop(key, x) });

  v.add(segmented(v, SHAPES.map((s) => ({ value: s.id, label: s.label })), () => a.shape, (s) => a.setShape(s), 'seg wrap'));
  if (a.shape === 'circle') v.add(range(v, () => a.options, 'sweepDeg', 'Arc sweep', 30, 360, 15, '°', () => a.regenerate()));
  if (a.shape === 'spiral') {
    v.add(range(v, () => a.options, 'turns', 'Turns', 0.25, MAX_SPIRAL_TURNS, 0.25, '', () => a.regenerate()),
      range(v, () => a.options, 'endRadius', 'End radius', 5, 300, 5, ' m', () => a.regenerate()));
  }

  v.add(
    h('div', 'stat-grid',
      stat(v, 'Estimated cost', () => (a.report ? money(a.report.cost) : '—')),
      stat(v, 'Length', () => (a.report ? `${num(a.report.length)} m` : '—')),
      stat(v, 'Tightest radius', () => (!a.report ? '—' : Number.isFinite(a.report.radius) ? `${num(a.report.radius)} m` : 'Straight')),
      ...(a.kind === 'road' ? [] : [stat(v, 'Upkeep / month', () => (a.report ? money(a.report.maintenance) : '—'))]),
    ),
    textLine(v, () => [a.report?.error, ...(a.report?.warnings ?? [])].filter(Boolean).join(' · '), 'warn'),
  );

  const corridors = Object.entries(CORRIDOR_LABELS) as Opt[];
  v.add(section('Route',
    select(v, { label: 'Corridor', options: corridors, get: () => a.corridor, set: (c) => a.setCorridor(c as Corridor) }),
    select(v, { label: 'Road type', options: ROAD_TYPES.map((r) => [r.id, r.name]), get: () => a.typeId, set: (id) => {
      a.setType(id);
      ui.tools.changed();
    } }),
  ));

  const b = () => a.bridge;
  const t = () => a.tunnel;
  const e = () => a.elevated;
  if (a.kind === 'bridge') {
    v.add(section('Bridge',
      h('div', 'card-grid', ...BRIDGE_TYPES.map((id) => {
        const el = btn(titleCase(id), () => {
          a.bridge = bridgeSpec(id, a.corridor);
          changed();
        });
        v.bind(() => el.classList.toggle('active', a.bridge.type === id));
        return el;
      })),
      range(v, () => a, 'height', 'Deck height', 4, 60, 1, ' m', changed),
      range(v, b, 'deckCount', 'Decks', 1, 4, 1, '', changed),
      range(v, b, 'deckSpacing', 'Deck spacing', 4, 15, 1, ' m', changed),
      range(v, b, 'pierSpacing', 'Pier spacing', 10, 400, 5, ' m', changed),
      range(v, b, 'pierWidth', 'Pier width', 1, 15, 0.5, ' m', changed),
      range(v, b, 'pierDepth', 'Pier depth', 1, 15, 0.5, ' m', changed),
      range(v, b, 'towerHeight', 'Tower height (0 = auto)', 0, 200, 5, ' m', changed),
      range(v, b, 'clearance', 'Clearance', 3, 60, 1, ' m', changed),
      range(v, b, 'tracks', 'Rail tracks', 0, 6, 1, '', changed),
      choose(v, b, 'material', 'Material', MATERIALS, changed),
      choose(v, b, 'railing', 'Railing', opts(['none', 'steel', 'concrete', 'glass', 'ornate', 'cable']), changed),
      colour(v, b, 'colour', 'Colour', [150, 160, 170], changed),
      check(v, b, 'barriers', 'Barriers', changed),
      check(v, b, 'lights', 'Lights', changed),
      check(v, b, 'sidewalks', 'Sidewalks', changed),
      check(v, b, 'bikeLanes', 'Bike lanes', changed),
      ...DECOR.map((id) => listToggle(v, () => a.bridge.decorations, id, changed)),
    ));
  } else if (a.kind === 'tunnel') {
    v.add(section('Tunnel',
      select(v, { label: 'Tunnel type', options: opts(TUNNEL_TYPES), get: () => a.tunnel.type, set: (id) => {
        a.tunnel = tunnelSpec(id as typeof a.tunnel.type, a.corridor, a.tunnel.level);
        ui.tools.changed();
      } }),
      segmented(v, [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `−${n}`, tip: `Level −${n}: ${depthForLevel(n)} m deep` })), () => a.tunnel.level, (n) => {
        a.tunnel.level = n;
        a.tunnel.depth = depthForLevel(n);
        ui.setUndergroundLevel(n);
        changed();
      }),
      range(v, t, 'depth', 'Depth', 4, 60, 1, ' m', changed),
      range(v, t, 'width', 'Width', 3, 40, 1, ' m', changed),
      range(v, t, 'height', 'Height', 3, 12, 0.5, ' m', changed),
      range(v, t, 'lanes', 'Road lanes', 0, 8, 1, '', changed),
      range(v, t, 'tracks', 'Rail tracks', 0, 6, 1, '', changed),
      choose(v, t, 'ventilation', 'Ventilation', opts(['none', 'natural', 'mechanical', 'jet_fans', 'longitudinal']), changed),
      choose(v, t, 'lighting', 'Lighting', opts(['none', 'basic', 'led', 'led_adaptive']), changed),
      range(v, t, 'emergencyExitSpacing', 'Exit spacing (0 = none)', 0, 1000, 50, ' m', changed),
      check(v, t, 'drainage', 'Drainage', changed),
      check(v, t, 'safetyEquipment', 'Safety equipment', changed),
      choose(v, t, 'wallMaterial', 'Walls', MATERIALS, changed),
      choose(v, t, 'floorMaterial', 'Floor', opts(['asphalt', 'concrete', 'tile', 'ballast']), changed),
      choose(v, t, 'portalStyle', 'Portal', opts(['plain', 'arched', 'modern', 'stone']), changed),
      colour(v, t, 'colour', 'Colour', [120, 125, 135], changed),
    ), section('Underground view',
      toggle(v, { label: 'Show underground', get: () => ui.underground, set: (on) => ui.setUnderground(on) }),
      levelSelect(v, ui),
    ));
  } else if (a.kind === 'elevated') {
    v.add(section('Elevated structure',
      range(v, () => a, 'height', 'Deck height', 4, 60, 1, ' m', changed),
      range(v, e, 'levels', 'Levels', 1, 4, 1, '', changed),
      range(v, e, 'pillarSpacing', 'Pillar spacing', 10, 80, 5, ' m', changed),
      range(v, e, 'pillarWidth', 'Pillar width', 1, 8, 0.5, ' m', changed),
      slider(v, { label: 'Maximum slope', min: 0.02, max: 0.12, step: 0.01, live: true, get: () => a.elevated.maxSlope, set: (x) => {
        a.elevated.maxSlope = x;
        changed();
      }, fmt: (x) => pct(x) }),
      choose(v, e, 'material', 'Material', MATERIALS, changed),
      colour(v, e, 'colour', 'Colour', [150, 155, 165], changed),
      check(v, e, 'lights', 'Lights', changed),
      check(v, e, 'barriers', 'Barriers', changed),
    ));
  }

  v.add(section('Cross-section & furniture',
    textField(v, { label: 'Name', get: () => a.props.name ?? '', set: (x) => prop('name', x || undefined) }),
    textLine(v, () => `Total width ${num(roadWidth({ typeId: a.typeId, ...a.props }), 1)} m`),
    num_('Lanes', 'laneCount', 1, 20, 1, String(type().laneCount)),
    num_('Lane width (m)', 'laneWidth', 2, 6, 0.1, String(type().laneWidth)),
    num_('Speed limit (km/h)', 'speedLimit', 10, 160, 5, String(type().speedLimit)),
    num_('Sidewalk (m)', 'sidewalkWidth', 0, 12, 0.5, String(type().sidewalkWidth)),
    num_('Median (m)', 'medianWidth', 0, 20, 0.5, String(type().medianWidth)),
    num_('Minimum radius (m)', 'minRadius', 0, 2000, 10, 'Any'),
    select(v, { label: 'Surface', options: Object.entries(ROAD_MATERIAL_LABELS), get: () => a.props.surface ?? type().surface, set: (x) => prop('surface', x as RoadSurface) }),
    select(v, { label: 'Markings', options: opts(['standard', 'none', 'dashed', 'double_yellow', 'bus_lane']), get: () => a.props.markings ?? 'standard', set: (x) => prop('markings', x as 'standard') }),
    flag('One-way', 'oneWay', () => type().oneWay),
    flag('Bike lanes', 'hasBikeLane', () => type().hasBikeLane),
    flag('Parking lanes', 'hasParking', () => type().hasParking),
    flag('Streetlights', 'streetlights', () => type().sidewalkWidth > 0),
    flag('Traffic signals', 'signals', () => false),
    flag('Trees', 'trees', () => !!type().tags?.includes('trees')),
    flag('Barriers', 'barrier', () => !!type().tags?.includes('barrier')),
    flag('Road signs', 'signs', () => false),
    flag('Toll', 'toll', () => false),
  ));

  if (a.staged) {
    v.add(section('Vertical curve (offset per point, m)',
      ...a.staged.points.map((_, i) => numberField(v, {
        label: `Point ${i + 1}`, min: -30, max: 30, placeholder: '0',
        get: () => a.elevations[i] || null, set: (x) => a.setElevationAt(i, x ?? 0),
      }))));
  }
  return v;
}

/* ---------- existing road points ---------- */

function pointsView(ui: Ui): View {
  const v = new View();
  const p = ui.tools.points;
  const road = p.road();
  if (!road) return v.add(h('p', 'muted', 'Click a road on the map to edit its shape.'));
  const length = () => p.road()?.points.length ?? 0;
  v.add(
    h('p', 'muted', 'Drag handles on the map. Shift+click adds a point, Alt+click removes one.'),
    ...road.points.map((_, i) => h('div', 'row',
      numberField(v, { label: `Point ${i + 1} height offset (m)`, min: -30, max: 30, placeholder: '0',
        get: () => p.road()?.elevations?.[i] || null, set: (x) => p.setElevation(i, x ?? 0) }),
      btn('Remove', () => p.removePoint(i), { kind: 'danger' }))),
    btn('Add point in the longest section', () => {
      const pts = p.road()?.points ?? [];
      let best = 1;
      for (let i = 2; i < pts.length; i++) {
        if (dist2D(pts[i].x, pts[i].z, pts[i - 1].x, pts[i - 1].z) > dist2D(pts[best].x, pts[best].z, pts[best - 1].x, pts[best - 1].z)) best = i;
      }
      if (length() > 1) p.insertPoint((pts[best].x + pts[best - 1].x) / 2, (pts[best].z + pts[best - 1].z) / 2);
    }, { icon: 'plus' }),
    btn('Road properties', () => ui.tools.setTool('select'), { kind: 'primary' }),
  );
  return v;
}

/* ---------- interchange ---------- */

function interchangeView(ui: Ui): View {
  const v = new View();
  const x = ui.tools.interchange;
  const changed = () => {
    x.evaluate(true);
    ui.tools.changed();
  };
  const s = () => x.spec;
  // Interchanges join carriageways only.
  const roadOpts: Opt[] = ROAD_TYPES.filter((r) => roadCorridor({ typeId: r.id }) === 'road').map((r) => [r.id, r.name]);
  const minRadius = () => MIN_INTERCHANGE_RADIUS[x.spec.type];
  v.add(
    h('div', 'card-grid', ...INTERCHANGE_TYPES.map((id) => {
      const el = btn(titleCase(id), () => {
        x.spec.type = id as InterchangeType;
        x.spec.radius = Math.max(x.spec.radius, minRadius());
        changed();
      });
      v.bind(() => el.classList.toggle('active', x.spec.type === id));
      return el;
    })),
    h('div', 'stat-grid',
      stat(v, 'Estimated cost', () => (x.result ? money(x.result.cost) : '—')),
      stat(v, 'Roads & ramps', () => (x.result ? num(x.result.roads) : '—')),
    ),
    textLine(v, () => [x.result?.error, ...(x.result?.warnings ?? [])].filter(Boolean).join(' · '), 'warn'),
    slider(v, { label: 'Rotation', min: 0, max: 345, step: 15, live: true, fmt: (d) => `${d}°`,
      get: () => Math.round((x.spec.rotation * 180) / Math.PI / 15) * 15 % 360, set: (d) => {
        x.spec.rotation = (d * Math.PI) / 180;
        changed();
      } }),
    (() => {
      const row = range(v, s, 'radius', 'Radius', MIN_INTERCHANGE_RADIUS[x.spec.type], 900, 10, ' m', changed);
      const input = row.querySelector('input')!;
      v.bind(() => (input.min = String(minRadius())));
      return row;
    })(),
    choose(v, s, 'mainRoadTypeId', 'Main road', roadOpts, changed),
    choose(v, s, 'crossRoadTypeId', 'Cross road', roadOpts, changed),
    range(v, s, 'rampLanes', 'Ramp lanes', 1, 4, 1, '', changed),
    range(v, s, 'rampSpeedLimit', 'Ramp speed', 20, 100, 5, ' km/h', changed),
    textLine(v, () => (x.spec.type === 'custom' ? `Click the centre, then click a start and an end point for each ramp. Ramps: ${x.spec.customRamps?.length ?? 0}` : ''), 'readout'),
    range(v, s, 'levelHeight', 'Level height', 6.5, 12, 0.5, ' m', changed),
    range(v, s, 'baseElevation', 'Base elevation', 0, 20, 1, ' m', changed),
    textField(v, { label: 'Name', get: () => x.spec.name ?? '', set: (name) => (x.spec.name = name || undefined) }),
    btn('Build interchange (Enter)', () => x.build(), { kind: 'primary' }),
  );
  const list = () => ui.state().infra?.interchanges ?? [];
  if (list().length) {
    v.add(section('Built interchanges', ...list().map((ix) => h('div', 'list-item',
      h('div', 'grow', h('strong', null, titleCase(ix.name)), h('small', null, `${titleCase(ix.type)} · ${money(ix.cost)}`)),
      btn('Focus', () => ui.camera.focusOn(ix.x, ix.z)),
      confirmBtn('Remove', () => ui.edit('Remove interchange', () => ui.game.removeInterchange(ix.id)), { kind: 'danger' })))));
  }
  return v;
}

/* ---------- skyscraper ---------- */

function towerView(ui: Ui): View {
  const v = new View();
  const tool = ui.tools.tower;
  const s = () => tool.spec;
  const changed = () => tool.refresh();
  const m = () => tool.metrics();
  const rebuild = () => {
    changed();
    ui.tools.changed();
  };
  v.add(
    textField(v, { label: 'Tower name', get: () => s().name ?? '', set: (name) => (s().name = name || undefined) }),
    select(v, { label: 'Category', options: opts(SKYSCRAPER_CATEGORIES), get: () => s().category, set: (c) => tool.preset(c as SkyscraperCategory, s().style) }),
    select(v, { label: 'Style', options: opts(['indian', 'european', 'american', 'east_asian', 'contemporary', 'traditional', 'futuristic']), get: () => s().style, set: (c) => tool.preset(s().category, c as SkyscraperStyle) }),
    h('div', 'stat-grid',
      stat(v, 'Cost', () => money(m().cost)),
      stat(v, 'Upkeep / month', () => money(m().upkeepPerMonth)),
      stat(v, 'Height', () => `${num(m().height)} m`),
      stat(v, 'Floor area', () => `${num(m().grossArea)} m²`),
      stat(v, 'Residents', () => num(m().housing)),
      stat(v, 'Jobs', () => num(m().jobs + m().retailJobs)),
      stat(v, 'Hotel rooms', () => num(m().hotelRooms)),
      stat(v, 'Elevators needed', () => num(m().elevatorsNeeded)),
      stat(v, 'Stairs needed', () => num(m().stairsNeeded)),
      stat(v, 'Power', () => `${num(m().powerMW, 1)} MW`),
      stat(v, 'Water', () => `${num(m().waterM3PerDay)} m³/d`),
      stat(v, 'Parking', () => `${num(m().parkingSpaces)} / ${num(m().parkingDemand)}`),
    ),
    textLine(v, () => {
      const r = m().requires;
      return `Needs ${r.roadLanes}-lane road, ${num(r.powerMW, 1)} MW, fire station within ${num(r.fireStationWithinM)} m${r.minPopulation ? `, ${num(r.minPopulation)} residents` : ''}`;
    }),
    textLine(v, () => [...new Set([skyscraperSpecError(s()), tool.check?.error, ...(tool.check?.warnings ?? [])])].filter(Boolean).join(' · '), 'warn'),
  );
  if (tool.editingId) v.add(h('div', 'actions', btn('Apply changes', () => tool.apply(), { kind: 'primary' }), btn('Discard', () => tool.cancel())));
  v.add(
    section('Massing',
      range(v, s, 'floors', 'Floors', 1, 220, 1, '', changed),
      range(v, s, 'floorHeight', 'Floor height', 2.8, 6, 0.1, ' m', changed),
      range(v, s, 'basementFloors', 'Basements', 0, 8, 1, '', changed),
      range(v, s, 'podiumFloors', 'Podium floors', 0, 10, 1, '', changed),
      range(v, s, 'width', 'Width', 12, 120, 2, ' m', changed),
      range(v, s, 'depth', 'Depth', 12, 120, 2, ' m', changed),
      choose(v, s, 'footprint', 'Footprint', opts(['rectangle', 'square', 'l_shape', 'u_shape', 'circle', 'triangle', 'hexagon', 'cross', 'twisted'] satisfies FootprintShape[]), changed),
      range(v, s, 'taper', 'Taper', 0, 1, 0.05, '', changed),
      range(v, s, 'twist', 'Twist', 0, 360, 5, '°', changed),
    ),
    section('Facade & crown',
      choose(v, s, 'facade', 'Facade', opts(['glass_curtain', 'glass_stripes', 'concrete_grid', 'stone_cladding', 'brick', 'metal_panels', 'double_skin', 'terraced'] satisfies FacadeKind[]), changed),
      choose(v, s, 'roof', 'Roof', opts(['flat', 'crown', 'spire', 'pyramid', 'dome', 'slanted', 'stepped', 'helipad', 'garden', 'lattice'] satisfies RoofKind[]), changed),
      colour(v, s, 'glassTint', 'Glass tint', [120, 170, 200], changed),
      colour(v, s, 'colour', 'Main colour', [190, 200, 210], changed),
      colour(v, s, 'accent', 'Accent colour', [60, 80, 110], changed),
      range(v, s, 'windowDensity', 'Window density', 0.2, 1, 0.05, '', changed),
      choose(v, s, 'exteriorLighting', 'Exterior lighting', opts(['none', 'warm', 'cool', 'rgb', 'facade_show']), changed),
      check(v, s, 'balconies', 'Balconies', changed),
      check(v, s, 'signs', 'Signs', changed),
    ),
    section('Access & services',
      range(v, s, 'entrances', 'Entrances', 1, 8, 1, '', changed),
      range(v, s, 'elevators', 'Elevators (0 = auto)', 0, 80, 1, '', changed),
      range(v, s, 'stairs', 'Stairs (0 = auto)', 0, 12, 1, '', changed),
      range(v, s, 'parkingFloors', 'Parking floors', 0, 12, 1, '', changed),
    ),
  );
  if (s().category === 'mixed_use') {
    const mix = (): NonNullable<SkyscraperSpec['mix']> => (tool.spec.mix ??= { residential: 0.4, office: 0.4, retail: 0.2, hotel: 0 });
    v.add(section('Use mix', ...(['residential', 'office', 'retail', 'hotel'] as const).map((k) => slider(v, {
      label: titleCase(k), min: 0, max: 1, step: 0.05, live: true, fmt: (x) => pct(x),
      get: () => mix()[k],
      set: (x) => {
        // The shares may not exceed 100 %.
        const others = Object.entries(mix()).reduce((sum, [key, value]) => (key === k ? sum : sum + value), 0);
        mix()[k] = Math.min(x, Math.max(0, +(1 - others).toFixed(2)));
        changed();
      },
    }))));
  }
  v.add(
    section('Extras', ...EXTRAS.map((id) => listToggle(v, () => tool.spec.extras, id, rebuild))),
    section('Skyline', h('p', 'muted', 'Group towers into a CBD or other district with its own taxes and policies.'),
      btn('Draw a district', () => ui.tools.setTool('district'), { icon: 'district' })),
  );
  return v;
}

/* ---------- multi-select ---------- */

let gridStep = 10;
let offset = 24;
let replaceType = 'road_4';

function multiView(ui: Ui): View {
  const v = new View();
  const m = ui.tools.multi;
  const nudge = (label: string, dx: number, dz: number) => btn(label, () => m.nudge(dx * gridStep, dz * gridStep));
  v.add(
    textLine(v, () => `${m.buildings.size} buildings · ${m.roads.size} roads selected`, 'readout'),
    select(v, { label: 'Step / grid', options: [['1', '1 m'], ['5', '5 m'], ['10', '10 m'], ['25', '25 m']], get: () => String(gridStep), set: (x) => (gridStep = Number(x)) }),
    section('Move', h('div', 'row', nudge('West', -1, 0), nudge('East', 1, 0), nudge('North', 0, -1), nudge('South', 0, 1))),
    section('Align', h('div', 'row', btn('Snap to grid', () => m.snapToGrid(gridStep)), btn('Line up east–west', () => m.alignAxis('z')), btn('Line up north–south', () => m.alignAxis('x')))),
    section('Duplicate',
      numberField(v, { label: 'Parallel road offset (m)', min: -200, max: 200, get: () => offset, set: (x) => (offset = x ?? 24) }),
      btn('Duplicate selection', () => m.duplicate(offset))),
    section('Replace & upgrade',
      select(v, { label: 'New road type', options: ROAD_TYPES.map((r) => [r.id, r.name]), get: () => replaceType, set: (x) => (replaceType = x) }),
      h('div', 'row', btn('Replace roads', () => m.replaceRoads(replaceType)), btn('Upgrade buildings', () => m.upgradeBuildings()))),
    confirmBtn('Delete selection', () => m.remove(), { kind: 'danger' }),
  );
  return v;
}

export function designerPanel(ui: Ui): Panel {
  const t = ui.tools;
  if (t.active === 'points') {
    const r = t.points.road();
    return { key: `points:${r?.id}:${r?.points.length}`, title: 'Road shape', build: () => pointsView(ui) };
  }
  if (t.active === 'interchange') {
    return { key: `ix:${ui.state().infra?.interchanges.length ?? 0}`, title: 'Interchange designer', build: () => interchangeView(ui) };
  }
  if (t.active === 'tower') {
    return { key: `tower:${t.tower.editingId}:${t.tower.spec.category}`, title: t.tower.editingId ? 'Redesign tower' : 'Skyscraper editor', build: () => towerView(ui) };
  }
  if (t.active === 'multi') return { key: 'multi', title: 'Multi-select', build: () => multiView(ui) };
  const a = t.align;
  return { key: `align:${a.kind}:${a.shape}:${a.staged?.points.length ?? 0}`, title: KIND_TITLE[a.kind], build: () => alignView(ui) };
}
