import type { NotificationKind } from './types';

export interface GameEventMap {
  notify: { text: string; kind?: NotificationKind };
  'state-loaded': { reason: 'new' | 'load' | 'import' };
  'game-saved': { slot: string };
  'selection-changed': { buildingId?: string | null; roadId?: string | null };
  'camera-mode': { mode: string };
  [key: string]: unknown;
}

type Listener<T> = (payload: T) => void;

/** Tiny typed publish/subscribe bus used for loose coupling between modules. */
export class EventBus {
  private listeners = new Map<string, Set<Listener<unknown>>>();

  on<K extends keyof GameEventMap>(event: K, fn: Listener<GameEventMap[K]>): () => void;
  on(event: string, fn: Listener<unknown>): () => void;
  on(event: string, fn: Listener<unknown>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn);
    return () => set!.delete(fn);
  }

  off(event: string, fn: Listener<unknown>): void {
    this.listeners.get(event)?.delete(fn);
  }

  emit<K extends keyof GameEventMap>(event: K, payload: GameEventMap[K]): void;
  emit(event: string, payload?: unknown): void;
  emit(event: string, payload?: unknown): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[EventBus] listener for "${event}" failed`, err);
      }
    }
  }
}
