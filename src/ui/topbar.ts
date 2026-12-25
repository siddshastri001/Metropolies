import { account } from '../cloud';
import type { CameraMode, TimeSpeed, WeatherKind } from '../core/types';
import { btn, h, segmented, setText, View } from './dom';
import { gameClock, money, num, signedMoney, titleCase, settlementTier } from './format';
import { icon, type IconName } from './icons';
import type { Ui } from './context';

export const CAMERA_MODES: { id: CameraMode; label: string }[] = [
  { id: 'aerial', label: 'Aerial' },
  { id: 'satellite', label: 'Satellite' },
  { id: 'street', label: 'Street' },
  { id: 'first_person', label: 'First person' },
  { id: 'third_person', label: 'Third person' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'road_inspection', label: 'Road inspect' },
];

const WEATHER_ICON: Record<WeatherKind, IconName> = {
  clear: 'sun', cloudy: 'cloud', rain: 'rain', storm: 'rain', fog: 'cloud', snow: 'cloud', heatwave: 'sun',
};

export function createTopbar(ui: Ui, onPerf: () => void): View {
  const v = new View('topbar');
  const { game, camera } = ui;

  // City identity
  const name = h('input', { class: 'city-name', 'aria-label': 'City name', maxlength: 40, spellcheck: 'false' });
  name.addEventListener('change', () => ui.report(game.setCityName(name.value.trim())));
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') name.blur();
  });
  const tier = h('small');
  v.bind(() => {
    const s = ui.state();
    if (document.activeElement !== name) name.value = s.cityName;
    name.style.width = `${Math.min(20, Math.max(9, name.value.length + 2))}ch`;
    setText(tier, `${titleCase(settlementTier(s.stats.population))} · ${num(s.stats.population)} residents`);
  });

  const funds = h('b');
  const surplus = h('small');
  v.bind(() => {
    const s = ui.state();
    const unlimited = s.mode === 'sandbox';
    setText(funds, unlimited ? 'Unlimited' : money(s.municipal.finance.funds));
    const d = s.stats.monthlySurplus;
    setText(surplus, `${signedMoney(d)} / month`);
    surplus.className = d > 0 ? 'good' : d < 0 ? 'bad' : '';
  });

  const approval = h('b');
  const happy = h('small');
  v.bind(() => {
    const s = ui.state().stats;
    setText(approval, `${num(s.approval)}%`);
    approval.className = s.approval >= 55 ? 'good' : s.approval >= 40 ? 'warn' : 'bad';
    setText(happy, s.population > 0 ? `Happiness ${num(s.averageHappiness)}` : 'Happiness —');
  });

  const demand = (['residential', 'commercial', 'industrial', 'office'] as const).map((key) => {
    const fill = h('i');
    const wrap = h('div', { class: `rci ${key}` }, h('div', 'rci-track', fill), h('span', null, key[0].toUpperCase()));
    v.bind(() => {
      const value = ui.state().stats.demand?.[key] ?? 0;
      fill.style.height = `${Math.max(0, Math.min(100, value))}%`;
      wrap.setAttribute('data-tip', `${titleCase(key)} demand: ${num(value)} / 100`);
    });
    return wrap;
  });

  const date = h('b');
  const dayLine = h('small');
  v.bind(() => {
    const c = gameClock(ui.state().time.totalMinutes);
    setText(date, `${c.time}`);
    setText(dayLine, `${c.date} · Day ${c.day}`);
  });

  const weatherIcon = h('span', 'weather-icon');
  const temp = h('b');
  const season = h('small');
  let shown = '';
  v.bind(() => {
    const s = ui.state();
    const w = s.weather;
    const hour = gameClock(s.time.totalMinutes).hour;
    const ic: IconName = w.kind === 'clear' && (hour < 6 || hour >= 19) ? 'moon' : WEATHER_ICON[w.kind] ?? 'sun';
    if (ic !== shown) {
      shown = ic;
      weatherIcon.replaceChildren(icon(ic, 22));
    }
    setText(temp, `${num(w.temperature)}°C`);
    setText(season, `${titleCase(w.kind)} · ${titleCase(w.season)}`);
  });

  const speeds: { value: TimeSpeed; label: string; tip: string; icon?: IconName }[] = [
    { value: 0, label: '', tip: 'Pause (Space)', icon: 'pause' },
    ...([1, 2, 3, 5, 10] as TimeSpeed[]).map((s, i) => ({ value: s, label: `${s}×`, tip: `Speed ${s}× (key ${i + 1})` })),
  ];
  const speed = segmented<TimeSpeed>(v, speeds, () => {
    const t = ui.state().time;
    return t.paused ? 0 : t.speed;
  }, (value) => {
    if (value === 0) ui.report(game.setPaused(true));
    else {
      ui.report(game.setSpeed(value));
      ui.report(game.setPaused(false));
    }
  }, 'seg speed');

  const fps = btn('', onPerf, { class: 'chip fps', tip: 'Performance dashboard' });
  const fpsText = h('span');
  fps.append(fpsText);
  v.bind(() => setText(fpsText, `${num(game.getPerformance().fps)} FPS`));

  const cam = h('select', { class: 'chip', 'aria-label': 'Camera mode' }, ...CAMERA_MODES.map((m) => h('option', { value: m.id }, m.label)));
  cam.addEventListener('change', () => {
    camera.setMode(cam.value as CameraMode);
    cam.blur();
  });
  v.bind(() => {
    if (document.activeElement !== cam) cam.value = camera.mode;
  });

  const user = btn('', () => ui.openModal('account'), { icon: 'user', tip: 'Sign in', kind: 'ghost', class: 'account-btn' });
  v.bind(() => {
    const tip = account.player ? `Account: ${account.player.displayName}` : 'Sign in';
    if (user.getAttribute('data-tip') === tip) return;
    user.setAttribute('data-tip', tip);
    user.setAttribute('aria-label', tip);
    user.classList.toggle('signed-in', !!account.player);
  });

  const block = (cls: string, label: string, ...children: (Node | string)[]) =>
    h('div', `tb-block ${cls}`, h('label', null, label), ...children);

  v.add(
    h('div', 'glass tb-group tb-city', h('div', 'brand-mark', icon('building', 22)), h('div', 'tb-block', name, tier)),
    h('div', 'glass tb-group',
      block('funds', 'Treasury', funds, surplus),
      block('approval', 'Approval', approval, happy),
      h('div', { class: 'tb-block demand' }, h('label', null, 'Demand'), h('div', 'rci-row', ...demand)),
    ),
    h('div', 'glass tb-group',
      h('div', 'tb-block clock', date, dayLine),
      h('div', 'tb-weather', weatherIcon, h('div', 'tb-block', temp, season)),
      speed,
    ),
    h('div', 'glass tb-group tb-actions',
      btn('', () => ui.report(game.undo()), { icon: 'undo', tip: 'Undo (Ctrl+Z)', kind: 'ghost' }),
      btn('', () => ui.report(game.redo()), { icon: 'redo', tip: 'Redo (Ctrl+Y)', kind: 'ghost' }),
      cam,
      fps,
      user,
      btn('', () => ui.openModal('saves'), { icon: 'menu', tip: 'Menu: save, load, new city, settings, help', kind: 'ghost' }),
    ),
  );
  return v;
}
