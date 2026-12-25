/** Game menu modal: graphics, gameplay, saves, new city and help. */
import {
  applyGraphicsPreset, FPS_LIMITS, GRAPHICS_PRESET_LABELS, GRAPHICS_PRESETS, RESOLUTION_OPTIONS, saveGraphicsSettings,
  type AntiAliasingMode, type FullscreenMode, type GraphicsPreset, type GraphicsSettings,
} from '../core/settings';
import type { GameMode, MapPreset } from '../core/types';
import { SCENARIO_DEFS } from '../sim/municipal/catalog';
import { deleteSaveSlot, listSaveSlots } from '../world/save';
import { TERRAIN_PRESETS } from '../world/terrain';
import { createAccountPanel } from './account';
import { btn, confirmBtn, h, section, select, slider, toggle, View } from './dom';
import { money, num, titleCase } from './format';
import type { ModalTab, Ui } from './context';

const MODE_LABELS: Record<GameMode, string> = {
  career: 'Career (starter town)', scratch: 'From Scratch (empty land, ₹1 billion)', sandbox: 'Sandbox', creative: 'Creative',
  challenge: 'Challenge', scenario: 'Scenario',
};

export const MODAL_TABS: [ModalTab, string][] = [
  ['account', 'Account'], ['saves', 'Save & load'], ['newgame', 'New city'], ['graphics', 'Graphics'], ['gameplay', 'Gameplay'], ['help', 'Controls'],
];

export const SHORTCUTS: [string, string][] = [
  ['W A S D / arrows', 'Pan or walk'], ['Q / E', 'Rotate camera'], ['Wheel', 'Zoom'], ['Right or middle drag', 'Orbit / look'],
  ['Left click / drag', 'Use the active tool'], ['Space', 'Pause or resume'], ['1 – 5', 'Speed 1×, 2×, 3×, 5×, 10×'], ['0', 'Pause'],
  ['R / Shift+R', 'Rotate placement'], ['[ / ]', 'Brush size or scale'], ['Enter / double-click', 'Finish road, district or route'],
  ['Backspace / right-click', 'Remove last point'], ['Esc', 'Cancel, then exit tool, then deselect'], ['Delete', 'Remove selection'],
  ['F', 'Focus selection'], ['M', 'Multi-select: drag a box, Shift+click toggles'], ['Ctrl/⌘ + D', 'Duplicate the multi-selection'],
  ['Drag a handle', 'Reshape an engineered road before or after building'], ['Shift / Alt + click', 'Road shape tool: add or remove a point'], ['G', 'Cycle data overlays'], ['U', 'Underground view'], ['H or ?', 'This help'],
  ['Ctrl/⌘ + Z / Y', 'Undo / redo'], ['Ctrl/⌘ + S', 'Save city'],
];

const QUALITY = (names: string[]): [string, string][] => names.map((n, i) => [String(i), n]);
const L3 = QUALITY(['Low', 'Medium', 'High']);

export function setGraphics(ui: Ui, patch: Partial<GraphicsSettings>): void {
  ui.report(ui.game.applyGraphicsSettings(patch));
  saveGraphicsSettings(ui.game.getGraphicsSettings());
}

export function choosePreset(ui: Ui, preset: Exclude<GraphicsPreset, 'custom'>): void {
  const c = ui.game.getGraphicsSettings();
  setGraphics(ui, {
    ...applyGraphicsPreset(preset),
    fullscreenMode: c.fullscreenMode, resolutionWidth: c.resolutionWidth, resolutionHeight: c.resolutionHeight,
    fieldOfView: c.fieldOfView, masterVolume: c.masterVolume, musicVolume: c.musicVolume, sfxVolume: c.sfxVolume,
  });
}

function graphics(ui: Ui, v: View): void {
  const g = () => ui.game.getGraphicsSettings();
  // Any manual quality edit turns the preset into "custom".
  const set = (patch: Partial<GraphicsSettings>) => {
    setGraphics(ui, { ...patch, preset: 'custom' });
    v.sync();
  };
  type NumKey = { [K in keyof GraphicsSettings]: GraphicsSettings[K] extends number ? K : never }[keyof GraphicsSettings];
  type BoolKey = { [K in keyof GraphicsSettings]: GraphicsSettings[K] extends boolean ? K : never }[keyof GraphicsSettings];
  const level = (key: NumKey, label: string, options: [string, string][]) =>
    select(v, { label, options, get: () => String(g()[key]), set: (x) => set({ [key]: Number(x) }) });
  const range = (key: NumKey, label: string, min: number, max: number, step: number, fmt: (x: number) => string) =>
    slider(v, { label, min, max, step, fmt, get: () => g()[key], set: (x) => set({ [key]: x }) });
  const flag = (key: BoolKey, label: string, tip?: string) => toggle(v, { label, tip, get: () => g()[key], set: (x) => set({ [key]: x }) });
  const percent = (x: number) => `${Math.round(x * 100)}%`;
  const metres = (x: number) => `${num(x)} m`;
  const volume = (key: NumKey, label: string) =>
    slider(v, { label, min: 0, max: 1, step: 0.05, fmt: percent, live: true, get: () => g()[key], set: (x) => setGraphics(ui, { [key]: x }) });

  v.add(
    section('Preset', select(v, {
      label: 'Quality preset',
      options: [...GRAPHICS_PRESETS, 'custom' as const].map((p) => [p, GRAPHICS_PRESET_LABELS[p]]),
      get: () => g().preset,
      set: (p) => {
        if (p !== 'custom') choosePreset(ui, p as Exclude<GraphicsPreset, 'custom'>);
        v.sync();
      },
    })),
    section('Display',
      select(v, {
        label: 'Window mode', options: [['windowed', 'Windowed'], ['borderless', 'Borderless (browser fullscreen)'], ['fullscreen', 'Fullscreen']],
        get: () => g().fullscreenMode,
        set: (mode) => {
          setGraphics(ui, { fullscreenMode: mode as FullscreenMode });
          const fail = () => ui.toast('This browser blocked the fullscreen change', 'warning');
          if (mode === 'windowed') {
            if (document.fullscreenElement) document.exitFullscreen().catch(fail);
          } else if (!document.fullscreenElement) {
            if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(fail);
            else fail();
          }
        },
      }),
      select(v, {
        label: 'Resolution', options: RESOLUTION_OPTIONS.map((r) => [`${r.width}x${r.height}`, r.label]),
        get: () => `${g().resolutionWidth}x${g().resolutionHeight}`,
        set: (x) => {
          const [resolutionWidth, resolutionHeight] = x.split('x').map(Number);
          set({ resolutionWidth, resolutionHeight });
        },
      }),
      range('resolutionScale', 'Resolution scale', 0.5, 1, 0.05, percent),
      flag('dynamicResolution', 'Dynamic resolution', 'Lowers render resolution when frames get slow'),
      select(v, { label: 'FPS limit', options: FPS_LIMITS.map((f) => [String(f.value), f.label]), get: () => String(g().fpsLimit), set: (x) => set({ fpsLimit: Number(x) }) }),
      flag('vsync', 'VSync', 'Browsers always sync to the display; use the FPS limit to cap further'),
      range('fieldOfView', 'Field of view', 35, 75, 1, (x) => `${x}°`),
    ),
    section('Quality',
      level('renderQuality', 'Render quality', L3),
      level('textureQuality', 'Textures', QUALITY(['Low', 'Medium', 'High', 'Ultra'])),
      level('shadowQuality', 'Shadows', QUALITY(['Off', 'Low', 'Medium', 'High'])),
      level('lightingQuality', 'Lighting', L3),
      level('reflectionQuality', 'Reflections', L3),
      select(v, { label: 'Anti-aliasing', options: [['off', 'Off'], ['fxaa', 'FXAA'], ['msaa2x', 'MSAA 2×'], ['msaa4x', 'MSAA 4×']], get: () => g().antiAliasing, set: (x) => set({ antiAliasing: x as AntiAliasingMode }) }),
      flag('ambientOcclusion', 'Ambient occlusion'),
      flag('postProcessing', 'Post-processing'),
      flag('volumetricEffects', 'Volumetric effects'),
      flag('motionBlur', 'Motion blur'),
      flag('depthOfField', 'Depth of field'),
    ),
    section('World detail',
      level('waterQuality', 'Water', L3),
      level('vegetationQuality', 'Vegetation', L3),
      range('grassDensity', 'Grass density', 0, 1, 0.05, percent),
      range('treeDensity', 'Tree density', 0, 1, 0.05, percent),
      level('buildingDetail', 'Building detail', L3),
      level('vehicleDetail', 'Vehicle detail', L3),
      level('pedestrianDetail', 'Pedestrian detail', L3),
      range('trafficVisualDensity', 'Visible traffic', 0, 1, 0.05, percent),
      range('viewDistance', 'View distance', 800, 6000, 100, metres),
      range('drawDistance', 'Object draw distance', 200, 2000, 20, metres),
      range('lodDistance', 'Level-of-detail distance', 0.5, 1.5, 0.05, (x) => `${x.toFixed(2)}×`),
    ),
    section('Audio', volume('masterVolume', 'Master volume'), volume('musicVolume', 'Music'), volume('sfxVolume', 'Effects')),
  );
}

function gameplay(ui: Ui, v: View): void {
  const s = () => ui.state().settings;
  type Flag = 'constructionSimulation' | 'sandboxInstantBuild' | 'disastersEnabled' | 'dayNightCycle' | 'weatherEnabled' | 'autoSave' | 'autoGrowZones';
  const flag = (key: Flag, label: string) => toggle(v, { label, get: () => s()[key], set: (x) => ui.report(ui.game.updateGameplaySettings({ [key]: x })) });
  v.add(
    section('Simulation',
      flag('constructionSimulation', 'Construction takes time'),
      flag('sandboxInstantBuild', 'Instant construction'),
      flag('autoGrowZones', 'Zones grow automatically'),
      flag('disastersEnabled', 'Disasters'),
      flag('dayNightCycle', 'Day and night cycle'),
      flag('weatherEnabled', 'Changing weather'),
      flag('autoSave', 'Autosave'),
      slider(v, { label: 'Agent density', min: 0.25, max: 1, step: 0.05, get: () => s().simulationDensity, set: (x) => ui.report(ui.game.updateGameplaySettings({ simulationDensity: x })), fmt: (x) => `${Math.round(x * 100)}%` }),
      slider(v, { label: 'Detailed citizens cap', min: 100, max: 2000, step: 50, get: () => s().detailedAgentsCap, set: (x) => ui.report(ui.game.updateGameplaySettings({ detailedAgentsCap: x })), fmt: (x) => num(x) }),
    ),
    section('World', confirmBtn('Clear all construction', () => {
      if (ui.edit('Clear city', () => ui.game.clearAll())) ui.tools.reset();
    }, { kind: 'danger' })),
  );
}

function saves(ui: Ui, v: View): void {
  const slotName = h('input', { type: 'text', value: 'city-1', maxlength: 32, 'aria-label': 'Save slot name' });
  const list = h('div', 'list');
  const refresh = () => {
    let slots: ReturnType<typeof listSaveSlots> = [];
    try {
      slots = listSaveSlots();
    } catch (err) {
      console.warn('[ui] could not list saves', err);
    }
    list.replaceChildren(...slots.map((s) => h('div', 'list-item',
      h('div', 'grow', h('strong', null, `${s.cityName} — ${s.slot}`),
        h('small', null, `${new Date(s.savedAt).toLocaleString()} · ${num(s.population)} residents · ${money(s.funds)} · ${titleCase(s.mode)} · ${num(s.bytes / 1024)} KB`)),
      confirmBtn('Load', () => {
        if (ui.report(ui.game.loadGame(s.slot))) ui.openModal(null);
      }),
      btn('Export', () => download(ui, s.slot)),
      confirmBtn('Delete', () => {
        if (!deleteSaveSlot(s.slot)) ui.toast('Could not delete that save', 'error');
        refresh();
      }, { kind: 'danger' }),
    )));
    if (!slots.length) list.append(h('p', 'muted', 'No saved cities yet.'));
  };
  const save = () => {
    if (ui.report(ui.game.saveGame(slotName.value.trim() || 'city-1'))) refresh();
  };
  const importText = h('textarea', { rows: 3, placeholder: 'Paste exported save data here…', 'aria-label': 'Save data to import' });
  const doImport = (json: string) => {
    if (!json.trim()) return ui.toast('Paste or choose a save file first', 'warning');
    if (ui.report(ui.game.importSave(json))) ui.openModal(null);
  };
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a save file' });
  file.addEventListener('change', () => {
    file.files?.[0]?.text().then(doImport, () => ui.toast('Could not read that file', 'error'));
    file.value = '';
  });
  v.add(
    section('Save current city', h('div', 'row', slotName, btn('Save', save, { kind: 'primary', icon: 'save' }), btn('Export to file', () => download(ui)))),
    section('Saved cities', list),
    section('Import', file, importText, btn('Import pasted data', () => doImport(importText.value))),
  );
  refresh();
}

function download(ui: Ui, slot?: string): void {
  try {
    const json = ui.game.exportSave(slot);
    if (!json) return ui.toast('Nothing to export', 'warning');
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = h('a', { href: url, download: `metropolis-${(slot ?? ui.state().cityName).replace(/[^\w-]+/g, '-')}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    ui.toast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

function newGame(ui: Ui, v: View): void {
  let preset: MapPreset = ui.state().mapPreset;
  let mode: GameMode = 'career';
  let scenarioId = SCENARIO_DEFS[0]?.id ?? '';
  const name = h('input', { type: 'text', value: 'New Metropolis', maxlength: 40, 'aria-label': 'City name' });
  const seed = h('input', { type: 'number', placeholder: 'Random', 'aria-label': 'Map seed' });
  const about = h('p', 'muted');
  const needsScenario = () => mode === 'scenario' || mode === 'challenge';
  const scenario = select(v, { label: 'Scenario', options: SCENARIO_DEFS.map((s) => [s.id, s.title]), get: () => scenarioId, set: (x) => {
    scenarioId = x;
    v.sync();
  } });
  const map = select(v, { label: 'Map', options: TERRAIN_PRESETS.map((t) => [t.id, t.name]), get: () => preset, set: (x) => {
    preset = x as MapPreset;
    v.sync();
  } });
  v.add(
    h('label', 'field', h('span', null, 'City name'), name),
    select(v, { label: 'Mode', options: (['career', 'scratch', 'sandbox', 'creative', 'challenge', 'scenario'] as GameMode[]).map((m) => [m, MODE_LABELS[m]]), get: () => mode, set: (x) => {
      mode = x as GameMode;
      v.sync();
    } }),
    scenario, map,
    h('label', 'field', h('span', null, 'Seed'), seed),
    about,
    confirmBtn('Found new city', () => {
      const ok = ui.report(ui.game.newGame({
        cityName: name.value.trim() || 'New Metropolis', mode, mapPreset: preset,
        seed: seed.value === '' ? undefined : Number(seed.value),
        scenarioId: needsScenario() ? scenarioId : undefined,
      }));
      if (ok) ui.openModal(null);
    }, { kind: 'primary' }),
    h('p', 'muted', 'Unsaved progress in the current city is replaced.'),
  );
  v.bind(() => {
    const def = SCENARIO_DEFS.find((s) => s.id === scenarioId);
    scenario.hidden = !needsScenario();
    // Scenarios fix their own map.
    map.hidden = needsScenario();
    about.textContent = needsScenario() ? def?.description ?? '' : mode === 'scratch' ? 'Career rules on an empty map: no roads, no buildings, no utilities and ₹1 billion in the treasury. Budget carefully, build roads first, then power, water, zones and services.' : TERRAIN_PRESETS.find((t) => t.id === preset)?.description ?? '';
  });
}

export function helpContent(): HTMLElement {
  return h('dl', 'shortcuts', ...SHORTCUTS.flatMap(([k, d]) => [h('dt', null, h('kbd', null, k)), h('dd', null, d)]));
}

export function buildModal(ui: Ui, tab: ModalTab): View {
  const v = new View('modal-body');
  if (tab === 'graphics') graphics(ui, v);
  else if (tab === 'gameplay') gameplay(ui, v);
  else if (tab === 'saves') saves(ui, v);
  else if (tab === 'account') v.add(createAccountPanel(ui, { onLoaded: () => ui.openModal(null) }).el);
  else if (tab === 'newgame') newGame(ui, v);
  else v.add(helpContent());
  return v;
}
