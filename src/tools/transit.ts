import type { RGB, RouteMode, ToolPreview, Vec2, Vec3 } from '../core/types';
import { dist2D, splineLength } from '../core/geometry';
import { nearestRoadPoint } from '../world/roads';
import { routePoints } from './select';
import type { Tool, ToolHost } from './ToolController';

export const MODE_COLORS: Record<RouteMode, RGB> = {
  bus: [255, 184, 77], tram: [112, 214, 138], metro: [168, 130, 255], train: [255, 122, 134], taxi: [250, 220, 70],
};
const NEEDS_ROAD: RouteMode[] = ['bus', 'tram', 'taxi'];

export class TransitTool implements Tool {
  mode: RouteMode = 'bus';
  kind: 'route' | 'stop' = 'route';
  draft: string[] = [];
  /** Stops created by this draft, removed again if it is abandoned. */
  private created = new Set<string>();
  private cursor: { x: number; z: number; ok: boolean } | null = null;

  constructor(private host: ToolHost) {}

  private snap(x: number, z: number): { x: number; z: number; ok: boolean } {
    const near = nearestRoadPoint(this.host.game.getState(), x, z, 30);
    if (near) return { x: near.x, z: near.z, ok: true };
    return { x, z, ok: !NEEDS_ROAD.includes(this.mode) };
  }

  setMode(mode: RouteMode): void {
    if (mode !== this.mode) this.cancel();
    this.mode = mode;
    this.host.changed();
  }

  move(hit: Vec3 | null): void {
    this.cursor = hit ? this.snap(hit.x, hit.z) : null;
  }

  click(hit: Vec3): void {
    const game = this.host.game;
    const p = this.snap(hit.x, hit.z);
    const existing = game.getState().transport.stops.find((s) => s.mode === this.mode && dist2D(s.x, s.z, p.x, p.z) < 14);
    let id = existing?.id;
    if (!id) {
      if (!p.ok) {
        this.host.toast(`${this.mode} stops must be placed on a road`, 'warning');
        return;
      }
      const res = this.host.edit('Add stop', () => game.addTransitStop(p.x, p.z, this.mode));
      if (!res.ok || !res.id) return;
      id = res.id;
      if (this.kind === 'route') this.created.add(id);
    }
    if (this.kind === 'route') {
      if (this.draft[this.draft.length - 1] !== id) this.draft.push(id);
    } else if (existing) {
      this.host.select({ stopId: id });
    }
    this.host.changed();
  }

  private points(): Vec2[] {
    return routePoints(this.host.game.getState(), {
      id: '', name: '', mode: this.mode, color: [0, 0, 0], stopIds: this.draft, vehicleCount: 0, fare: 0, active: true, createdDay: 0,
    });
  }

  draftLength(): number {
    const pts = this.points();
    return pts.length > 1 ? splineLength(pts) : 0;
  }

  finish(): void {
    if (this.kind !== 'route' || !this.draft.length) return;
    if (new Set(this.draft).size < 2) {
      this.host.toast('A route needs at least two stops', 'warning');
      return;
    }
    const state = this.host.game.getState();
    const n = state.transport.routes.filter((r) => r.mode === this.mode).length + 1;
    const name = `${this.mode[0].toUpperCase()}${this.mode.slice(1)} line ${n}`;
    const vehicles = Math.max(1, Math.round(this.draftLength() / 450));
    const res = this.host.edit('Create route', () =>
      this.host.game.createTransitRoute(this.mode, [...this.draft], name, MODE_COLORS[this.mode], vehicles));
    if (!res.ok) return;
    this.forget();
    this.host.toast(`${name} is now in service`, 'success');
    if (res.id) this.host.select({ routeId: res.id });
    this.host.changed();
  }

  /** Drop draft bookkeeping without touching the city. */
  forget(): void {
    this.draft = [];
    this.created.clear();
  }

  private removeStop(id: string): void {
    if (!this.created.delete(id)) return;
    if (this.host.game.getState().transport.stops.some((s) => s.id === id)) {
      this.host.edit('Remove draft stop', () => this.host.game.removeTransitStop(id));
    }
  }

  back(): boolean {
    const id = this.draft.pop();
    if (!id) return false;
    if (!this.draft.includes(id)) this.removeStop(id);
    this.host.changed();
    return true;
  }

  cancel(): boolean {
    const had = this.draft.length > 0;
    for (const id of [...this.created]) this.removeStop(id);
    this.forget();
    if (had) this.host.changed();
    return had;
  }

  preview(): ToolPreview[] {
    const state = this.host.game.getState();
    const out: ToolPreview[] = [];
    for (const r of state.transport.routes) {
      if (r.mode === this.mode) out.push({ kind: 'line', points: routePoints(state, r), color: r.color });
    }
    for (const s of state.transport.stops) {
      if (s.mode === this.mode) out.push({ kind: 'circle', x: s.x, z: s.z, radius: 5, color: MODE_COLORS[this.mode] });
    }
    const pts = this.points();
    if (this.cursor && this.kind === 'route' && pts.length) pts.push(this.cursor);
    if (pts.length > 1) out.push({ kind: 'line', points: pts, color: MODE_COLORS[this.mode], dashed: true });
    if (this.cursor) out.push({ kind: 'circle', x: this.cursor.x, z: this.cursor.z, radius: 8, color: this.cursor.ok ? MODE_COLORS[this.mode] : [255, 90, 90] });
    return out;
  }

  hint(): string {
    return this.kind === 'route'
      ? 'Click to add stops in order. Double-click or Enter opens the line. Esc discards the draft.'
      : 'Click a road to place a stop. Click an existing stop to inspect it.';
  }
}
