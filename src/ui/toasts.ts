import type { NotificationKind } from '../core/types';
import { btn, h } from './dom';

export function createToasts(): { el: HTMLElement; show(text: string, kind?: NotificationKind): void; clear(): void } {
  const el = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  const live = new Map<string, { node: HTMLElement; timer: number }>();
  const remove = (key: string) => {
    const t = live.get(key);
    if (!t) return;
    live.delete(key);
    clearTimeout(t.timer);
    t.node.classList.add('leaving');
    setTimeout(() => t.node.remove(), 220);
  };
  return {
    el,
    show(text, kind = 'info') {
      const key = `${kind}:${text}`;
      const ms = kind === 'error' || kind === 'warning' ? 6000 : 4200;
      const existing = live.get(key);
      if (existing) {
        clearTimeout(existing.timer);
        existing.timer = window.setTimeout(() => remove(key), ms);
        return;
      }
      const node = h('div', `toast glass ${kind}`, h('span', null, text), btn('', () => remove(key), { icon: 'close', kind: 'ghost', aria: 'Dismiss notification' }));
      el.append(node);
      live.set(key, { node, timer: window.setTimeout(() => remove(key), ms) });
      if (live.size > 4) remove(live.keys().next().value!);
    },
    clear() {
      for (const key of [...live.keys()]) remove(key);
    },
  };
}
