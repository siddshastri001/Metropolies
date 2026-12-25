/** Tiny DOM helpers and data-bound widgets. */
import { icon, type IconName } from './icons';

export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> | string | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (typeof attrs === 'string') el.className = attrs;
  else if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'class') el.className = String(v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export interface ButtonOpts {
  icon?: IconName;
  kind?: 'primary' | 'danger' | 'ghost';
  tip?: string;
  class?: string;
  aria?: string;
}

export function btn(label: string, onClick: () => void, o: ButtonOpts = {}): HTMLButtonElement {
  return h('button', {
    type: 'button',
    class: ['btn', o.kind, o.class].filter(Boolean).join(' '),
    'data-tip': o.tip,
    'aria-label': o.aria ?? (label || o.tip),
    onclick: (e: MouseEvent) => {
      onClick();
      // Mouse clicks drop focus so Space/Enter stay available as game shortcuts.
      if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
    },
  }, o.icon ? icon(o.icon, 16) : null, label ? h('span', null, label) : null);
}

/** A button that needs a second click before acting. */
export function confirmBtn(label: string, onConfirm: () => void, o: ButtonOpts = {}): HTMLButtonElement {
  let armed = 0;
  const b = btn(label, () => {
    const span = b.querySelector('span')!;
    if (armed) {
      clearTimeout(armed);
      armed = 0;
      span.textContent = label;
      b.classList.remove('armed');
      onConfirm();
      return;
    }
    span.textContent = 'Click to confirm';
    b.classList.add('armed');
    armed = window.setTimeout(() => {
      armed = 0;
      span.textContent = label;
      b.classList.remove('armed');
    }, 3000);
  }, o);
  return b;
}

/** A DOM subtree plus the closures that keep it in step with game state. */
export class View {
  readonly el: HTMLElement;
  private updaters: (() => void)[] = [];

  constructor(cls = 'view') {
    this.el = h('div', cls);
  }

  bind(fn: () => void): void {
    this.updaters.push(fn);
    fn();
  }

  sync(): void {
    for (const fn of this.updaters) fn();
  }

  add(...nodes: Child[]): this {
    for (const n of nodes) if (n) this.el.append(n);
    return this;
  }
}

const busy = (el: Element) => document.activeElement === el;

export function section(title: string, ...children: Child[]): HTMLElement {
  return h('section', 'section', h('h3', null, title), ...children);
}

export function stat(v: View, label: string, get: () => string, tone?: () => string): HTMLElement {
  const value = h('b');
  v.bind(() => {
    setText(value, get());
    if (tone) value.className = tone();
  });
  return h('div', 'stat', h('span', null, label), value);
}

export function textLine(v: View, get: () => string, cls = 'muted'): HTMLElement {
  const el = h('p', cls);
  v.bind(() => setText(el, get()));
  return el;
}

/** Fraction bar; a null value renders as an empty bar with a dash. */
export function meter(v: View, label: string, get: () => number | null, color = 'var(--cyan)', text?: () => string): HTMLElement {
  const fill = h('i');
  const out = h('b');
  fill.style.background = color;
  v.bind(() => {
    const f = get();
    const ok = f !== null && Number.isFinite(f);
    fill.style.width = `${ok ? Math.max(0, Math.min(1, f as number)) * 100 : 0}%`;
    setText(out, !ok ? '—' : text ? text() : `${Math.round((f as number) * 100)}%`);
  });
  return h('div', 'meter', h('span', null, label), out, h('div', 'track', fill));
}

export function slider(v: View, o: {
  label: string; min: number; max: number; step: number;
  get: () => number; set: (value: number) => void; fmt?: (value: number) => string; live?: boolean; tip?: string;
}): HTMLElement {
  const fmt = o.fmt ?? ((x: number) => String(x));
  const out = h('output');
  const input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, 'aria-label': o.label });
  let dragging = false;
  const paint = () => {
    const f = (Number(input.value) - o.min) / (o.max - o.min || 1);
    input.style.setProperty('--fill', `${f * 100}%`);
    setText(out, fmt(Number(input.value)));
  };
  input.addEventListener('pointerdown', () => (dragging = true));
  input.addEventListener('pointerup', () => (dragging = false));
  input.addEventListener('pointercancel', () => (dragging = false));
  input.addEventListener('input', () => {
    paint();
    if (o.live) o.set(Number(input.value));
  });
  input.addEventListener('change', () => {
    dragging = false;
    if (!o.live) o.set(Number(input.value));
  });
  v.bind(() => {
    if (dragging) return;
    input.value = String(o.get());
    paint();
  });
  return h('label', { class: 'field slider', 'data-tip': o.tip }, h('span', null, o.label), out, input);
}

export function toggle(v: View, o: { label: string; get: () => boolean; set: (on: boolean) => void; tip?: string }): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': o.label });
  input.addEventListener('change', () => {
    o.set(input.checked);
    input.checked = o.get();
  });
  v.bind(() => (input.checked = o.get()));
  return h('label', { class: 'field toggle', 'data-tip': o.tip }, h('span', null, o.label), input);
}

export function select(v: View, o: {
  label: string; options: [string, string][]; get: () => string; set: (value: string) => void;
}): HTMLElement {
  const input = h('select', { 'aria-label': o.label }, ...o.options.map(([value, text]) => h('option', { value }, text)));
  input.addEventListener('change', () => {
    o.set(input.value);
    input.blur();
  });
  v.bind(() => {
    if (!busy(input)) input.value = o.get();
  });
  return h('label', 'field', h('span', null, o.label), input);
}

export function textField(v: View, o: { label: string; get: () => string; set: (value: string) => void; maxLength?: number }): HTMLElement {
  const input = h('input', { type: 'text', maxlength: o.maxLength ?? 48, 'aria-label': o.label, spellcheck: 'false' });
  input.addEventListener('change', () => o.set(input.value.trim()));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  v.bind(() => {
    if (!busy(input)) input.value = o.get();
  });
  return h('label', 'field', h('span', null, o.label), input);
}

/** Numeric input; when emptied, `set(null)` restores the automatic value. */
export function numberField(v: View, o: {
  label: string; get: () => number | null; set: (value: number | null) => void; min?: number; max?: number; step?: number; placeholder?: string;
}): HTMLElement {
  const input = h('input', { type: 'number', min: o.min, max: o.max, step: o.step ?? 1, placeholder: o.placeholder ?? 'Auto', 'aria-label': o.label });
  input.addEventListener('change', () => {
    if (input.value === '') return o.set(null);
    const n = Number(input.value);
    if (Number.isFinite(n)) o.set(Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, n)));
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  v.bind(() => {
    if (busy(input)) return;
    const value = o.get();
    input.value = value === null ? '' : String(value);
  });
  return h('label', 'field', h('span', null, o.label), input);
}

export function colorField(v: View, o: { label: string; get: () => string; set: (hex: string) => void }): HTMLElement {
  const input = h('input', { type: 'color', 'aria-label': o.label });
  input.addEventListener('change', () => o.set(input.value));
  v.bind(() => {
    if (!busy(input)) input.value = o.get();
  });
  return h('label', 'field', h('span', null, o.label), input);
}

/** Segmented choice buttons. */
export function segmented<T extends string | number>(
  v: View,
  options: { value: T; label: string; tip?: string; icon?: IconName }[],
  get: () => T | null,
  set: (value: T) => void,
  cls = 'seg',
): HTMLElement {
  const buttons = options.map((o) => btn(o.label, () => {
    set(o.value);
    v.sync();
  }, { tip: o.tip, icon: o.icon, aria: o.label || o.tip }));
  v.bind(() => {
    const cur = get();
    buttons.forEach((b, i) => {
      const on = options[i].value === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  });
  return h('div', { class: cls, role: 'group' }, ...buttons);
}

/** Lightweight tooltip for any element carrying data-tip. */
export function installTooltips(root: HTMLElement): () => void {
  const tip = h('div', { class: 'tooltip', role: 'tooltip' });
  root.append(tip);
  let target: Element | null = null;
  const hide = () => {
    target = null;
    tip.classList.remove('show');
  };
  const show = (e: Event) => {
    const el = (e.target as Element).closest?.('[data-tip]') ?? null;
    if (el === target) return;
    if (!el) return hide();
    target = el;
    tip.textContent = el.getAttribute('data-tip');
    tip.classList.add('show');
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2;
    let y = r.bottom + 8;
    if (r.left < 80) {
      x = r.right + 10;
      y = r.top + r.height / 2 - th / 2;
    } else if (y + th > innerHeight - 4) y = r.top - th - 8;
    tip.style.left = `${Math.max(6, Math.min(innerWidth - w - 6, x))}px`;
    tip.style.top = `${Math.max(6, y)}px`;
  };
  root.addEventListener('pointerover', show);
  root.addEventListener('focusin', show);
  root.addEventListener('focusout', hide);
  root.addEventListener('pointerdown', hide);
  root.addEventListener('pointerleave', hide);
  return () => {
    for (const [type, fn] of [['pointerover', show], ['focusin', show], ['focusout', hide], ['pointerdown', hide], ['pointerleave', hide]] as const) {
      root.removeEventListener(type, fn);
    }
    tip.remove();
  };
}
