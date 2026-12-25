/** Contextual option bar for the active tool. */
import type { RoadElevation, TerrainMaterial } from '../core/types';
import { TERRAIN_MATERIAL_NAMES } from '../core/types';
import { zoneDef } from '../core/zones';
import { DECORATION_CATALOG } from '../world/catalog';
import { getRoadType } from '../world/roads';
import { sampleHeight } from '../world/terrain';
import { DISTRICT_COLORS } from '../tools/district';
import { btn, h, numberField, segmented, select, setText, slider, textLine, toggle, View } from './dom';
import { money, num, rgbCss, titleCase } from './format';
import type { Ui } from './context';

/** Skyline presets: they name and colour the district being drawn. */
const DISTRICT_PRESETS = ['Central Business District', 'Financial District', 'Corporate District', 'High-rise Residential', 'Luxury Quarter', 'Mixed-use District', 'Waterfront District'];

/** Rebuild key: the bar is reconstructed only when its control set changes. */
export function optionsKey(ui: Ui): string {
  const t = ui.tools;
  return [t.active, t.brush.terrain.mode, t.brush.decor.brush, t.brush.decor.kind, t.road.typeId, t.road.elevation,
    t.district.naming, t.transit.kind, t.transit.mode, t.build.templateId, t.build.movingId,
    t.align.kind, t.align.shape, !!t.align.staged, t.interchange.pinned, t.tower.editingId].join('|');
}

export function buildOptions(ui: Ui): View | null {
  const t = ui.tools;
  if (t.active === 'select') return null;
  const v = new View('options glass');
  const row = h('div', 'options-row');
  const add = (...n: HTMLElement[]) => row.append(...n);
  let title = titleCase(t.active);

  if (t.active === 'terrain') {
    const o = t.brush.terrain;
    title = o.mode === 'set' ? 'Set elevation' : `${titleCase(o.mode)} terrain`;
    add(slider(v, { label: 'Size', min: 10, max: 300, step: 1, get: () => o.radius, set: (x) => (o.radius = x), fmt: (x) => `${x} m`, live: true }));
    if (o.mode !== 'set') {
      add(
        slider(v, { label: 'Strength', min: 0.05, max: 1, step: 0.05, get: () => o.strength, set: (x) => (o.strength = x), fmt: (x) => `${Math.round(x * 100)}%`, live: true }),
        slider(v, { label: 'Softness', min: 0, max: 1, step: 0.05, get: () => o.falloff, set: (x) => (o.falloff = x), fmt: (x) => `${Math.round(x * 100)}%`, live: true }),
      );
    }
    if (o.mode === 'paint') {
      add(select(v, {
        label: 'Material',
        options: Object.entries(TERRAIN_MATERIAL_NAMES),
        get: () => String(o.material),
        set: (x) => (o.material = Number(x) as TerrainMaterial),
      }));
    }
    if (o.mode === 'set' || o.mode === 'flatten') {
      add(numberField(v, { label: 'Target height (m)', min: -40, max: 320, get: () => o.target, set: (x) => (o.target = o.mode === 'set' ? x ?? 0 : x), placeholder: 'At cursor' }));
    }
    add(textLine(v, () => {
      const c = t.cursor;
      return c ? `Cursor ${num(sampleHeight(ui.state().terrain, c.x, c.z), 1)} m` : 'Cursor —';
    }, 'readout'));
  } else if (t.active === 'zone') {
    const o = t.brush.zone;
    add(textLine(v, () => zoneDef(o.type)?.label ?? 'Eraser', 'readout'));
    add(slider(v, { label: 'Brush size', min: 8, max: 150, step: 1, get: () => o.radius, set: (x) => (o.radius = x), fmt: (x) => `${x} m`, live: true }));
  } else if (t.active === 'decor') {
    const o = t.brush.decor;
    const def = DECORATION_CATALOG.find((d) => d.kind === o.kind);
    title = def?.name ?? 'Decoration';
    if (def?.brushPlaceable) {
      add(toggle(v, { label: 'Scatter brush', get: () => o.brush, set: (x) => {
        o.brush = x;
        t.changed();
      } }));
    }
    if (o.brush) {
      add(
        slider(v, { label: 'Brush size', min: 8, max: 120, step: 1, get: () => o.radius, set: (x) => (o.radius = x), fmt: (x) => `${x} m`, live: true }),
        slider(v, { label: 'Density', min: 0.1, max: 1, step: 0.1, get: () => o.density, set: (x) => (o.density = x), fmt: (x) => `${Math.round(x * 100)}%`, live: true }),
      );
    } else add(btn('Rotate (R)', () => t.rotate(1)));
    add(slider(v, { label: 'Scale', min: 0.5, max: 2.5, step: 0.1, get: () => o.scale, set: (x) => (o.scale = x), fmt: (x) => `${x.toFixed(1)}×`, live: true }));
  } else if (t.active === 'road') {
    const r = t.road;
    const type = getRoadType(r.typeId);
    title = type.name;
    add(segmented(v, [
      { value: 'straight' as const, label: 'Straight' }, { value: 'curve' as const, label: 'Curve' }, { value: 'free' as const, label: 'Freeform' },
    ], () => r.mode, (m) => {
      r.cancel();
      r.mode = m;
      t.changed();
    }));
    add(segmented<RoadElevation>(v, [
      { value: 'ground', label: 'Ground' }, { value: 'bridge', label: 'Bridge' }, { value: 'tunnel', label: 'Tunnel' },
    ], () => r.elevation, (e) => {
      if (e !== 'ground' && !type.canElevate) return ui.toast(`${type.name} cannot be elevated`, 'warning');
      r.setElevation(e);
    }));
    if (r.elevation !== 'ground') {
      add(slider(v, { label: r.elevation === 'bridge' ? 'Height' : 'Depth', min: 4, max: 40, step: 1, get: () => r.heightOffset, set: (x) => (r.heightOffset = x), fmt: (x) => `${x} m`, live: true }));
    }
    add(
      toggle(v, { label: 'Snap to roads', get: () => r.snapRoads, set: (x) => (r.snapRoads = x) }),
      toggle(v, { label: '5 m grid', get: () => r.snapGrid, set: (x) => (r.snapGrid = x) }),
      toggle(v, { label: '15° angles', get: () => r.snapAngle, set: (x) => (r.snapAngle = x) }),
      toggle(v, { label: 'Chain', get: () => r.chain, set: (x) => (r.chain = x) }),
      toggle(v, { label: 'One-way', get: () => r.oneWay ?? type.oneWay, set: (x) => (r.oneWay = x) }),
      toggle(v, { label: 'Streetlights', get: () => r.streetlights ?? type.sidewalkWidth > 0, set: (x) => (r.streetlights = x) }),
      toggle(v, { label: 'Trees', get: () => r.trees ?? !!type.tags?.includes('trees'), set: (x) => (r.trees = x) }),
    );
    if (r.mode === 'free') add(btn('Build road (Enter)', () => r.finish(), { kind: 'primary' }));
    const info = textLine(v, () => {
      const i = r.info;
      if (!i) return 'Length — · Cost —';
      return `${num(i.length)} m · ${money(i.cost)}${i.valid ? '' : ` · ${i.error ?? 'Invalid'}`}`;
    }, 'readout');
    v.bind(() => info.classList.toggle('bad', !!r.info && !r.info.valid));
    add(info);
  } else if (t.active === 'align') {
    const a = t.align;
    title = { road: 'Advanced road', elevated: 'Elevated', bridge: 'Bridge', tunnel: 'Tunnel' }[a.kind];
    const info = textLine(v, () => {
      const r = a.report;
      if (!r) return 'Length — · Cost —';
      return `${num(r.length)} m · ${money(r.cost)}${r.error ? ` · ${r.error}` : r.warnings[0] ? ` · ${r.warnings[0]}` : ''}`;
    }, 'readout');
    v.bind(() => {
      info.classList.toggle('bad', !!a.report && !a.report.valid);
      info.classList.toggle('warn', !!a.report?.valid && a.report.warnings.length > 0);
    });
    add(info);
    if (a.staged) add(btn('Build (Enter)', () => a.build(), { kind: 'primary' }), btn('Step back', () => a.back()), btn('Cancel', () => a.cancel()));
  } else if (t.active === 'interchange') {
    const x = t.interchange;
    title = 'Interchange';
    add(textLine(v, () => (x.result ? `${money(x.result.cost)} · ${x.result.roads} roads${x.result.error ? ` · ${x.result.error}` : ''}` : 'Move over the map to preview'), 'readout'));
    if (x.pinned) add(btn('Build (Enter)', () => x.build(), { kind: 'primary' }), btn('Cancel', () => x.cancel()));
  } else if (t.active === 'tower') {
    title = 'Skyscraper';
    const s = t.tower;
    add(textLine(v, () => `${s.spec.floors} floors · ${money(s.metrics().cost)}${s.check?.error ? ` · ${s.check.error}` : ''}`, 'readout'));
    if (s.editingId) add(btn('Apply changes', () => s.apply(), { kind: 'primary' }));
  } else if (t.active === 'points') {
    title = 'Road shape';
  } else if (t.active === 'multi') {
    title = 'Multi-select';
    add(textLine(v, () => `${t.multi.count} selected`, 'readout'));
  } else if (t.active === 'district') {
    const d = t.district;
    title = 'District outline';
    if (d.naming) {
      const name = h('input', { type: 'text', value: d.name, maxlength: 40, 'aria-label': 'District name' });
      name.addEventListener('input', () => (d.name = name.value));
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') d.create();
        if (e.key === 'Escape') d.cancel();
      });
      const swatches = DISTRICT_COLORS.map((c) => {
        const b = btn('', () => {
          d.color = c;
          v.sync();
        }, { class: 'color-dot', aria: `Colour ${c.join(' ')}` });
        b.style.background = rgbCss(c);
        v.bind(() => b.classList.toggle('active', d.color === c));
        return b;
      });
      const preset = h('select', { 'aria-label': 'District type preset' }, h('option', { value: '' }, 'Type…'),
        ...DISTRICT_PRESETS.map((p) => h('option', { value: p }, p)));
      preset.addEventListener('change', () => {
        if (!preset.value) return;
        d.name = name.value = preset.value;
        d.color = DISTRICT_COLORS[(preset.selectedIndex - 1) % DISTRICT_COLORS.length];
        v.sync();
      });
      add(name, preset, h('div', 'swatches', ...swatches), btn('Create district', () => d.create(), { kind: 'primary' }), btn('Cancel', () => d.cancel()));
      queueMicrotask(() => {
        name.focus();
        name.select();
      });
    } else {
      add(textLine(v, () => `${d.points.length} point${d.points.length === 1 ? '' : 's'}`, 'readout'),
        btn('Undo point', () => d.back()), btn('Close outline (Enter)', () => d.finish(), { kind: 'primary' }));
    }
  } else if (t.active === 'build') {
    const b = t.build;
    title = b.movingId ? 'Move building' : b.template()?.name ?? 'Construction';
    add(
      btn('Rotate (R)', () => t.rotate(1)),
      toggle(v, { label: 'Align to road', get: () => b.alignToRoad, set: (x) => (b.alignToRoad = x) }),
    );
    const info = textLine(v, () => {
      const s = b.status;
      if (!s) return b.templateId ? 'Hover the map to preview' : 'Nothing selected';
      return `${b.movingId ? '' : `${money(s.cost)} · `}${s.valid ? 'Ready to place' : s.error ?? 'Cannot place here'}`;
    }, 'readout');
    v.bind(() => {
      info.classList.toggle('bad', !!b.status && !b.status.valid);
      info.classList.toggle('good', !!b.status?.valid);
    });
    add(info);
  } else if (t.active === 'transit') {
    const tr = t.transit;
    title = `${titleCase(tr.mode)} ${tr.kind}`;
    add(segmented(v, [{ value: 'route' as const, label: 'Route' }, { value: 'stop' as const, label: 'Single stop' }], () => tr.kind, (k) => {
      tr.cancel();
      tr.kind = k;
      t.changed();
    }));
    if (tr.kind === 'route') {
      add(textLine(v, () => `${tr.draft.length} stop${tr.draft.length === 1 ? '' : 's'} · ${num(tr.draftLength())} m`, 'readout'),
        btn('Undo stop', () => tr.back()), btn('Open line (Enter)', () => tr.finish(), { kind: 'primary' }), btn('Discard', () => tr.cancel()));
    }
  }

  const hint = h('p', 'hint');
  v.bind(() => setText(hint, t.hint()));
  v.add(h('div', 'options-head', h('strong', null, title), hint, btn('', () => t.setTool('select'), { icon: 'close', tip: 'Exit tool (Esc)', kind: 'ghost' })));
  if (row.childElementCount) v.add(row);
  return v;
}
