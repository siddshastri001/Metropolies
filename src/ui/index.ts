/** HUD composition root. */
import '../styles.css';
import { account } from '../cloud';
import type { UiDependencies, UiHandle } from '../core/contracts';
import type { CommandResult, OverlayMode, TimeSpeed } from '../core/types';
import { createAccountPanel } from './account';
import { DESIGNER_TOOLS, ToolController, type ToolId } from '../tools/ToolController';
import { designerPanel } from './designer';
import { OVERLAYS, type DashboardId, type FlyoutId, type ModalTab, type Ui } from './context';
import { buildDashboard, DASHBOARD_TITLES } from './dashboards';
import { btn, h, installTooltips, View } from './dom';
import { buildFlyout, FLYOUT_TITLES } from './flyout';
import type { IconName } from './icons';
import { inspectorPanel } from './inspector';
import { createMinimap } from './minimap';
import { buildModal, MODAL_TABS } from './modal';
import { buildOptions, optionsKey } from './options';
import { buildPerf } from './perf';
import { createToasts } from './toasts';
import { createTopbar } from './topbar';

const PREFS_KEY = 'metropolis.ui.v1';

interface Prefs {
  welcomed: boolean;
  /** Chose "Play as guest", so the sign-in screen stays away. */
  guest: boolean;
  inspectorOpen: boolean;
}

function loadPrefs(): Prefs {
  const base: Prefs = { welcomed: false, guest: false, inspectorOpen: window.innerWidth >= 1400 };
  try {
    return { ...base, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>) };
  } catch {
    return base;
  }
}

type RailEntry =
  | { icon: IconName; label: string; flyout: FlyoutId; tool?: ToolId }
  | { icon: IconName; label: string; dashboard: DashboardId }
  | { icon: IconName; label: string; modal: ModalTab };

const RAIL: (RailEntry | null)[] = [
  { icon: 'select', label: 'Inspect', flyout: 'select', tool: 'select' },
  { icon: 'terrain', label: 'Terrain', flyout: 'terrain', tool: 'terrain' },
  { icon: 'road', label: 'Roads', flyout: 'road', tool: 'road' },
  { icon: 'zone', label: 'Zoning', flyout: 'zone', tool: 'zone' },
  { icon: 'district', label: 'Districts', flyout: 'district' },
  { icon: 'building', label: 'Build', flyout: 'build', tool: 'build' },
  { icon: 'service', label: 'Services', flyout: 'services' },
  { icon: 'utility', label: 'Utilities', flyout: 'utilities' },
  { icon: 'transport', label: 'Transit', flyout: 'transit' },
  { icon: 'decor', label: 'Decorate', flyout: 'decor', tool: 'decor' },
  { icon: 'engineering', label: 'Engineer', flyout: 'engineering' },
  null,
  { icon: 'economy', label: 'Economy', dashboard: 'economy' },
  { icon: 'government', label: 'Govern', dashboard: 'government' },
  { icon: 'stats', label: 'Stats', dashboard: 'stats' },
  { icon: 'overlay', label: 'Overlays', flyout: 'overlays' },
  { icon: 'settings', label: 'Settings', modal: 'graphics' },
];

const DASHBOARD_TABS: Record<DashboardId, string> = {
  economy: 'Economy', government: 'Government', services: 'Services', utilities: 'Utilities', transport: 'Transport', stats: 'Statistics',
};
const DASHBOARD_LINKS = Object.keys(DASHBOARD_TABS) as DashboardId[];

export function createUI(deps: UiDependencies): UiHandle {
  const { root, canvas, game, camera, events } = deps;
  const prefs = loadPrefs();
  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* storage unavailable */
    }
  };

  const hud = h('div', 'hud');
  root.replaceChildren(hud);
  const toasts = createToasts();

  let flyoutId: FlyoutId | null = null;
  let flyoutView: View | null = null;
  let dashboardId: DashboardId | null = null;
  let dashboardView: View | null = null;
  let inspectorKey = '';
  let inspectorView: View | null = null;
  let optionsView: View | null = null;
  let optKey = '';
  let modalTab: ModalTab | null = null;
  let modalView: View | null = null;
  let modalReturnFocus: HTMLElement | null = null;
  let gateOpen = false;
  let perfView: View | null = null;
  const fpsSamples: number[] = [];
  let dirty = true;

  const tools = new ToolController(canvas, game, camera, {
    toast: (text, kind) => toasts.show(text, kind),
    isBlocked: () => modalTab !== null || gateOpen || camera.isPointerLocked(),
  });
  // The tunnel tool turns the underground view on, and off again when you leave it.
  let autoUnderground = false;
  tools.onChange(() => {
    dirty = true;
    const tunnelling = tools.active === 'align' && tools.align.kind === 'tunnel';
    if (tunnelling === autoUnderground) return;
    if (tunnelling && ui.underground) return;
    autoUnderground = tunnelling;
    ui.setUnderground(tunnelling);
  });

  const flyoutEl = h('aside', { class: 'flyout glass', 'aria-label': 'Tool palette' });
  const drawerEl = h('aside', { class: 'drawer glass' });
  const optionsEl = h('div', 'options-host');
  const modalEl = h('div', 'modal-backdrop');
  const gateEl = h('div', 'modal-backdrop gate');
  const perfEl = h('div', 'perf-host');
  const welcomeEl = h('div', 'welcome-host');
  let dismissWelcome = () => welcomeEl.replaceChildren();
  const legendEl = h('div', 'overlay-legend glass');
  flyoutEl.hidden = modalEl.hidden = gateEl.hidden = legendEl.hidden = true;

  const ui: Ui = {
    deps, game, camera, tools,
    overlay: 'none',
    underground: false,
    undergroundLevel: 0,
    setUndergroundLevel(level) {
      ui.undergroundLevel = level;
      if (level > 0) ui.underground = true;
      flyoutView?.sync();
    },
    state: () => game.getState(),
    setOverlay(mode: OverlayMode) {
      ui.overlay = mode;
      const def = OVERLAYS.find((o) => o.id === mode)!;
      legendEl.hidden = mode === 'none';
      legendEl.replaceChildren(
        h('strong', null, def.label), h('small', null, def.low),
        h('i', def.goodHigh ? (mode === 'elevation' ? 'ramp elevation' : 'ramp good') : 'ramp bad'),
        h('small', null, def.high), btn('', () => ui.setOverlay('none'), { icon: 'close', kind: 'ghost', aria: 'Turn overlay off' }),
      );
      flyoutView?.sync();
    },
    setUnderground(on) {
      ui.underground = on;
      flyoutView?.sync();
    },
    toast: (text, kind) => toasts.show(text, kind),
    report: (r: CommandResult) => tools.report(r),
    edit: (label, fn) => {
      const ok = tools.edit(label, fn).ok;
      dirty = true;
      return ok;
    },
    openDashboard(id) {
      if (id) dismissWelcome();
      dashboardId = id;
      dashboardView = null;
      if (id && window.innerWidth < 1200) ui.openFlyout(null);
      dirty = true;
      renderDrawer(true);
    },
    openFlyout(id) {
      if (id) dismissWelcome();
      flyoutId = id;
      flyoutEl.hidden = !id;
      flyoutView = null;
      flyoutEl.replaceChildren();
      if (id) {
        flyoutView = buildFlyout(ui, id);
        flyoutEl.append(
          h('header', null, h('h2', null, FLYOUT_TITLES[id]), btn('', () => ui.openFlyout(null), { icon: 'close', kind: 'ghost', aria: 'Close palette' })),
          flyoutView.el,
        );
      }
      syncRail();
    },
    openModal(tab) {
      if (tab) dismissWelcome();
      if (tab && !modalTab) modalReturnFocus = document.activeElement as HTMLElement | null;
      modalTab = tab;
      modalEl.hidden = !tab;
      modalEl.replaceChildren();
      modalView = null;
      if (!tab) {
        modalReturnFocus?.focus?.();
        return;
      }
      modalView = buildModal(ui, tab);
      const close = btn('', () => ui.openModal(null), { icon: 'close', kind: 'ghost', aria: 'Close menu' });
      modalEl.append(h('div', { class: 'modal glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Game menu', tabindex: '-1' },
        h('header', null,
          h('nav', 'tabs', ...MODAL_TABS.map(([id, label]) => {
            const b = btn(label, () => ui.openModal(id));
            b.classList.toggle('active', id === tab);
            return b;
          })),
          close),
        modalView.el));
      close.focus();
    },
  };

  modalEl.addEventListener('pointerdown', (e) => {
    if (e.target === modalEl) ui.openModal(null);
  });
  // Keep Tab focus inside the dialog.
  const trapFocus = (host: HTMLElement) => host.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = [...host.querySelectorAll<HTMLElement>('button, input, select, textarea')].filter((x) => x.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  trapFocus(modalEl);
  trapFocus(gateEl);

  /* ---------- tool rail ---------- */
  const railButtons: { entry: RailEntry; el: HTMLButtonElement }[] = [];
  const rail = h('nav', { class: 'rail glass', 'aria-label': 'Tools' }, ...RAIL.map((entry) => {
    if (!entry) return h('hr');
    const el = btn(entry.label, () => {
      if ('modal' in entry) return ui.openModal(entry.modal);
      if ('dashboard' in entry) return ui.openDashboard(dashboardId === entry.dashboard ? null : entry.dashboard);
      if (flyoutId === entry.flyout) return ui.openFlyout(null);
      if (entry.tool) tools.setTool(entry.tool);
      else if (entry.flyout === 'district' || entry.flyout === 'transit') tools.setTool(entry.flyout);
      ui.openFlyout(entry.flyout);
    }, { icon: entry.icon, tip: entry.label, class: 'rail-btn' });
    railButtons.push({ entry, el });
    return el;
  }));
  function syncRail(): void {
    for (const { entry, el } of railButtons) {
      const on = 'flyout' in entry ? flyoutId === entry.flyout : 'dashboard' in entry ? dashboardId === entry.dashboard : modalTab === entry.modal;
      el.classList.toggle('active', on);
      el.setAttribute('aria-pressed', String(on));
    }
  }

  /* ---------- right drawer: dashboard or inspector ---------- */
  function renderDrawer(force = false): void {
    if (dashboardId) {
      drawerEl.classList.add('wide');
      drawerEl.classList.remove('collapsed');
      if (!dashboardView || force) {
        const id = dashboardId;
        dashboardView = buildDashboard(ui, id);
        inspectorKey = '';
        drawerEl.replaceChildren(
          h('header', null, h('h2', null, DASHBOARD_TITLES[id]), btn('', () => ui.openDashboard(null), { icon: 'close', kind: 'ghost', aria: 'Close dashboard' })),
          h('nav', 'tabs', ...DASHBOARD_LINKS.map((d) => {
            const b = btn(DASHBOARD_TABS[d], () => ui.openDashboard(d));
            b.classList.toggle('active', d === id);
            return b;
          })),
          h('div', 'drawer-body', dashboardView.el),
        );
      } else dashboardView.sync();
      syncRail();
      return;
    }
    drawerEl.classList.remove('wide');
    const designing = DESIGNER_TOOLS.includes(tools.active);
    const panel = designing ? designerPanel(ui) : inspectorPanel(ui);
    const selected = !designing && !panel.key.startsWith('city:');
    const open = designing || selected || prefs.inspectorOpen;
    const key = `${panel.key}|${open}`;
    if (key === inspectorKey && !force) {
      inspectorView?.sync();
      return;
    }
    inspectorKey = key;
    inspectorView = open ? panel.build() : null;
    drawerEl.classList.toggle('collapsed', !open);
    drawerEl.replaceChildren(h('header', null,
      h('h2', null, panel.title),
      btn('', () => {
        if (designing) tools.setTool('select');
        else if (selected) tools.select({});
        else {
          prefs.inspectorOpen = !prefs.inspectorOpen;
          savePrefs();
        }
        renderDrawer(true);
      }, { icon: open ? 'close' : 'chevron', kind: 'ghost', aria: open ? 'Close panel' : 'Show city overview' }),
    ));
    if (inspectorView) drawerEl.append(h('div', 'drawer-body', inspectorView.el));
    syncRail();
  }

  /* ---------- options bar ---------- */
  function renderOptions(): void {
    const key = optionsKey(ui);
    if (key === optKey) {
      optionsView?.sync();
      return;
    }
    optKey = key;
    optionsView = buildOptions(ui);
    optionsEl.replaceChildren(...(optionsView ? [optionsView.el] : []));
  }

  function togglePerf(): void {
    if (perfView) {
      perfView = null;
      perfEl.replaceChildren();
      return;
    }
    perfView = buildPerf(ui, fpsSamples, togglePerf);
    perfEl.replaceChildren(perfView.el);
  }

  function showWelcome(): void {
    const dismiss = () => {
      prefs.welcomed = true;
      savePrefs();
      welcomeEl.replaceChildren();
    };
    dismissWelcome = dismiss;
    welcomeEl.replaceChildren(h('div', { class: 'welcome glass', role: 'dialog', 'aria-label': 'Welcome to Metropolis' },
      h('p', 'eyebrow', 'Welcome, Mayor'),
      h('h2', null, 'Shape your metropolis'),
      h('ul', null,
        h('li', null, h('kbd', null, 'W A S D'), ' move · ', h('kbd', null, 'Q E'), ' rotate · ', h('kbd', null, 'Wheel'), ' zoom'),
        h('li', null, h('kbd', null, 'Right-drag'), ' orbit the city from any tool'),
        h('li', null, 'Lay ', h('b', null, 'roads'), ', paint ', h('b', null, 'zones'), ', then add power, water and services'),
        h('li', null, h('kbd', null, 'Space'), ' pauses · ', h('kbd', null, 'H'), ' shows every shortcut'),
      ),
      h('div', 'row', btn('Start building', dismiss, { kind: 'primary' }), btn('All controls', () => {
        dismiss();
        ui.openModal('help');
      })),
    ));
  }

  /** Start screen: sign in, create an account or play as a guest. The clock waits behind it. */
  function showGate(): void {
    if (gateOpen) return;
    gateOpen = true;
    const wasPaused = game.getState().time.paused;
    game.setPaused(true);
    const close = () => {
      off();
      gateOpen = false;
      gateEl.hidden = true;
      gateEl.replaceChildren();
      game.setPaused(wasPaused);
    };
    const panel = createAccountPanel(ui, {
      onGuest: () => {
        prefs.guest = true;
        savePrefs();
        close();
      },
    });
    const off = account.onChange(() => {
      if (!account.player || account.needsNewPassword) return;
      close();
      toasts.show(`Welcome, ${account.player.displayName}. Your cloud saves are in the Account menu.`, 'success');
    });
    gateEl.replaceChildren(h('div', { class: 'modal glass gate-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sign in to Metropolis' },
      h('p', 'gate-logo', 'METROPOLIS'), h('div', 'modal-body', panel.el)));
    gateEl.hidden = false;
    gateEl.querySelector('input')?.focus();
  }
  void account.start().then(() => {
    if (account.needsNewPassword || (!account.player && !prefs.guest)) showGate();
  });

  const topbar = createTopbar(ui, togglePerf);
  const minimap = createMinimap(ui);
  hud.append(topbar.el, rail, flyoutEl, drawerEl, optionsEl, legendEl, minimap.el, perfEl, welcomeEl, toasts.el, modalEl, gateEl);
  const removeTooltips = installTooltips(hud);
  if (!prefs.welcomed) showWelcome();

  /* ---------- keyboard ---------- */
  const onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const typing = el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName)
      || (el.tagName === 'INPUT' && !['checkbox', 'range', 'color', 'file'].includes((el as HTMLInputElement).type));
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (gateOpen) {
      if (mod && key === 's') e.preventDefault();
      return;
    }
    if (mod && key === 's') {
      e.preventDefault();
      if (!e.repeat) ui.report(game.saveGame());
      return;
    }
    if (e.key === 'Escape') {
      if (typing) return el.blur();
      if (modalTab) ui.openModal(null);
      else if (welcomeEl.childElementCount) welcomeEl.replaceChildren();
      else if (!tools.escape()) {
        if (dashboardId) ui.openDashboard(null);
        else if (flyoutId) ui.openFlyout(null);
      }
      return;
    }
    if (typing || modalTab) return;
    if (mod) {
      if (key === 'd' && tools.active === 'multi') {
        e.preventDefault();
        tools.multi.duplicate(24);
      } else if (key === 'z' || key === 'y') {
        e.preventDefault();
        ui.report(key === 'y' || e.shiftKey ? game.redo() : game.undo());
        dirty = true;
      }
      return;
    }
    if (e.altKey || camera.isPointerLocked()) return;
    // Let focused controls keep their native activation keys.
    if ((key === ' ' || key === 'enter') && /^(BUTTON|INPUT)$/.test(el.tagName)) return;
    const speed = ({ '1': 1, '2': 2, '3': 3, '4': 5, '5': 10 } as Record<string, TimeSpeed>)[key];
    if (speed) {
      ui.report(game.setSpeed(speed));
      ui.report(game.setPaused(false));
    } else if (key === '0') ui.report(game.setPaused(true));
    else if (key === ' ') {
      e.preventDefault();
      if (!e.repeat) game.togglePause();
    } else if (key === 'r') tools.rotate(e.shiftKey ? -1 : 1);
    else if (key === '[') tools.resize(-1);
    else if (key === ']') tools.resize(1);
    else if (key === 'enter') tools.finish();
    else if (key === 'backspace') {
      e.preventDefault();
      tools.back();
    } else if (key === 'delete') tools.deleteSelection();
    else if (key === 'g') {
      const i = OVERLAYS.findIndex((o) => o.id === ui.overlay);
      ui.setOverlay(OVERLAYS[(i + (e.shiftKey ? OVERLAYS.length - 1 : 1)) % OVERLAYS.length].id);
    } else if (key === 'u') {
      ui.setUnderground(!ui.underground);
      toasts.show(ui.underground ? 'Underground view on' : 'Underground view off');
    } else if (key === 'f') focusSelection();
    else if (key === 'm') tools.setTool('multi');
    else if (key === '?') ui.openModal('help');
    else if (key === 'h') ui.openModal('help');
  };
  window.addEventListener('keydown', onKey);

  function focusSelection(): void {
    const s = game.getState();
    const sel = tools.getSelection();
    const b = s.buildings.find((x) => x.id === sel.buildingId);
    const road = s.roads.find((x) => x.id === sel.roadId);
    const district = s.districts.find((x) => x.id === sel.districtId);
    const route = s.transport.routes.find((x) => x.id === sel.routeId);
    const point = b
      ?? road?.points[Math.floor(road.points.length / 2)]
      ?? district?.points[0]
      ?? s.transport.stops.find((x) => x.id === (sel.stopId ?? route?.stopIds[0]))
      ?? s.decorations.find((x) => x.id === sel.decorationId);
    if (point) camera.focusOn(point.x, point.z);
  }

  /* ---------- external events ---------- */
  const onFullscreen = () => {
    if (!document.fullscreenElement && game.getGraphicsSettings().fullscreenMode !== 'windowed') {
      ui.report(game.applyGraphicsSettings({ fullscreenMode: 'windowed' }));
      modalView?.sync();
    }
  };
  document.addEventListener('fullscreenchange', onFullscreen);
  const unsubscribe = [
    events.on('notify', ({ text, kind }) => toasts.show(text, kind)),
    events.on('game-saved', ({ slot }) => toasts.show(`City saved to “${slot}”`, 'success')),
    events.on('state-loaded', () => {
      tools.reset();
      ui.setOverlay('none');
      ui.underground = false;
      ui.undergroundLevel = 0;
      optKey = '';
      inspectorKey = '';
      ui.openFlyout(null);
      ui.openDashboard(null);
      minimap.invalidate();
    }),
  ];

  let elapsed = 1;
  function refresh(): void {
    dirty = false;
    topbar.sync();
    renderDrawer();
    renderOptions();
    flyoutView?.sync();
    perfView?.sync();
    syncRail();
  }
  refresh();

  return {
    update(dtSeconds: number) {
      tools.update();
      minimap.update(dtSeconds);
      elapsed += dtSeconds;
      // Live data at 5 Hz; structural changes immediately.
      if (elapsed >= 0.2) {
        elapsed = 0;
        const fps = game.getPerformance().fps;
        if (Number.isFinite(fps)) {
          fpsSamples.push(fps);
          if (fpsSamples.length > 60) fpsSamples.shift();
        }
        refresh();
      } else if (dirty) {
        dirty = false;
        renderDrawer();
        renderOptions();
        flyoutView?.sync();
      } else if (optionsView && tools.active !== 'select') {
        // Keep cost/validity readouts responsive while the pointer moves.
        optionsView.sync();
      }
    },
    getPreview: () => (modalTab || gateOpen ? [] : tools.getPreview()),
    getOverlay: () => ui.overlay,
    getSelection: () => tools.getSelection(),
    getUndergroundView: () => ui.underground,
    getUndergroundLevel: () => ui.undergroundLevel,
    dispose() {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFullscreen);
      for (const off of unsubscribe) off();
      tools.dispose();
      removeTooltips();
      toasts.clear();
      root.replaceChildren();
    },
    debug: {
      tools,
      openDashboard: ui.openDashboard,
      openFlyout: ui.openFlyout,
      openModal: ui.openModal,
      setOverlay: ui.setOverlay,
    },
  };
}
