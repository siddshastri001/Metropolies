/** Box / shift-click selection of roads and buildings with bulk actions. */
import type { CommandResult, GameState, ToolPreview, Vec2, Vec3 } from '../core/types';
import { footprintAABB, sampleSpline } from '../core/geometry';
import { findBuildingAt } from '../world/buildings';
import { findRoadAt } from '../world/roads';
import type { Tool, ToolHost } from './ToolController';

export function itemsInBox(state: GameState, a: Vec2, b: Vec2): { roads: string[]; buildings: string[] } {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minZ = Math.min(a.z, b.z);
  const maxZ = Math.max(a.z, b.z);
  const inside = (p: Vec2) => p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ;
  return {
    roads: state.roads.filter((r) => sampleSpline(r.points, !!r.closed, 10).some(inside)).map((r) => r.id),
    buildings: state.buildings.filter(inside).map((x) => x.id),
  };
}

export class MultiTool implements Tool {
  roads = new Set<string>();
  buildings = new Set<string>();
  private start: Vec3 | null = null;
  private end: Vec3 | null = null;

  constructor(private host: ToolHost) {}

  get count(): number {
    return this.roads.size + this.buildings.size;
  }

  ids(): { roads: string[]; buildings: string[] } {
    this.prune();
    return { roads: [...this.roads], buildings: [...this.buildings] };
  }

  /** Forget ids that no longer exist (undo, demolition). */
  prune(): void {
    const s = this.host.game.getState();
    for (const id of this.roads) if (!s.roads.some((r) => r.id === id)) this.roads.delete(id);
    for (const id of this.buildings) if (!s.buildings.some((b) => b.id === id)) this.buildings.delete(id);
  }

  down(hit: Vec3, e: PointerEvent): boolean {
    if (e.shiftKey) return false;
    this.start = this.end = hit;
    return true;
  }

  move(hit: Vec3 | null): void {
    if (this.start && hit) this.end = hit;
  }

  up(): void {
    const a = this.start;
    const b = this.end;
    this.start = this.end = null;
    if (!a || !b) return;
    if (Math.hypot(a.x - b.x, a.z - b.z) < 4) this.pick(a, false);
    else {
      const found = itemsInBox(this.host.game.getState(), a, b);
      this.roads = new Set(found.roads);
      this.buildings = new Set(found.buildings);
    }
    this.host.changed();
  }

  click(hit: Vec3, e: PointerEvent): void {
    this.pick(hit, e.shiftKey);
    this.host.changed();
  }

  pick(hit: Vec3 | Vec2, toggle: boolean): void {
    const state = this.host.game.getState();
    const b = findBuildingAt(state, hit.x, hit.z);
    const r = b ? null : findRoadAt(state, hit.x, hit.z, 3);
    if (!toggle) this.clear();
    const [set, id] = b ? [this.buildings, b.id] : r ? [this.roads, r.id] : [null, ''];
    if (set && !(toggle && set.delete(id))) set.add(id);
  }

  clear(): void {
    this.roads.clear();
    this.buildings.clear();
  }

  cancel(): boolean {
    const had = this.count > 0 || !!this.start;
    this.clear();
    this.start = this.end = null;
    if (had) this.host.changed();
    return had;
  }

  /* ---------- bulk actions ---------- */

  private summarise(verb: string, results: CommandResult[]): void {
    const failed = results.filter((r) => !r.ok);
    const done = results.length - failed.length;
    if (done) this.host.toast(`${verb} ${done} item${done === 1 ? '' : 's'}`, 'success');
    if (failed.length) this.host.toast(`${failed.length} skipped: ${(failed[0] as { error: string }).error}`, 'warning');
  }

  /** Run many commands as a single undo step. */
  private grouped(label: string, verb: string, jobs: (() => CommandResult)[]): void {
    if (!jobs.length) return this.host.toast('Nothing selected', 'info');
    this.host.game.beginUndoGroup(label);
    const results: CommandResult[] = [];
    try {
      for (const job of jobs) results.push(job());
    } finally {
      this.host.game.endUndoGroup();
    }
    this.summarise(verb, results);
    this.prune();
    this.host.changed();
  }

  // removeMany / moveMany open their own undo group.
  remove(): void {
    if (!this.count) return;
    if (this.host.report(this.host.game.removeMany(this.ids()))) this.clear();
    this.host.changed();
  }

  nudge(dx: number, dz: number): void {
    if (!this.count) return;
    this.host.report(this.host.game.moveMany(this.ids(), dx, dz));
    this.host.changed();
  }

  private moveJobs(target: (p: Vec2) => Vec2): (() => CommandResult)[] {
    const game = this.host.game;
    const state = game.getState();
    const { roads, buildings } = this.ids();
    return [
      ...roads.map((id) => () => {
        const road = game.getState().roads.find((r) => r.id === id)!;
        return game.updateRoad(id, { points: road.points.map(target), curve: undefined });
      }),
      ...buildings.map((id) => () => {
        const b = state.buildings.find((x) => x.id === id)!;
        const p = target(b);
        return game.moveBuilding(id, p.x, p.z);
      }),
    ];
  }

  snapToGrid(step: number): void {
    this.grouped('Snap to grid', 'Snapped', this.moveJobs((p) => ({ x: Math.round(p.x / step) * step, z: Math.round(p.z / step) * step })));
  }

  /** Put all selected buildings and road points on one line at their mean x or z. */
  alignAxis(axis: 'x' | 'z'): void {
    const s = this.host.game.getState();
    const { roads, buildings } = this.ids();
    const values = [
      ...s.buildings.filter((b) => buildings.includes(b.id)).map((b) => b[axis]),
      ...s.roads.filter((r) => roads.includes(r.id)).flatMap((r) => r.points.map((p) => p[axis])),
    ];
    if (!values.length) return this.host.toast('Nothing selected', 'info');
    if (roads.length) return this.host.toast('Line-up works on buildings only; it would collapse roads', 'warning');
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    this.grouped('Align', 'Aligned', this.moveJobs((p) => ({ x: axis === 'x' ? mean : p.x, z: axis === 'z' ? mean : p.z })));
  }

  duplicate(offset: number): void {
    const game = this.host.game;
    const { roads, buildings } = this.ids();
    this.grouped('Duplicate selection', 'Duplicated', [
      ...roads.map((id) => () => game.duplicateRoad(id, offset)),
      ...buildings.map((id) => () => game.duplicateBuilding(id)),
    ]);
  }

  replaceRoads(typeId: string): void {
    const game = this.host.game;
    this.grouped('Replace roads', 'Replaced', this.ids().roads.map((id) => () =>
      game.replaceRoad(id, { typeId, corridor: undefined, laneCount: undefined, speedLimit: undefined, oneWay: undefined, surface: undefined })));
  }

  upgradeBuildings(): void {
    this.grouped('Upgrade buildings', 'Upgraded', this.ids().buildings.map((id) => () => this.host.game.upgradeBuilding(id)));
  }

  preview(): ToolPreview[] {
    const s = this.host.game.getState();
    const out: ToolPreview[] = [];
    for (const r of s.roads) {
      if (this.roads.has(r.id)) out.push({ kind: 'line', points: sampleSpline(r.points, !!r.closed, 10), color: [255, 196, 80] });
    }
    for (const b of s.buildings) {
      if (!this.buildings.has(b.id)) continue;
      const q = footprintAABB(b.x, b.z, b.width, b.depth, b.rotation);
      out.push({ kind: 'polygon', closed: true, color: [255, 196, 80], points: [{ x: q.minX, z: q.minZ }, { x: q.maxX, z: q.minZ }, { x: q.maxX, z: q.maxZ }, { x: q.minX, z: q.maxZ }] });
    }
    if (this.start && this.end) {
      const a = this.start;
      const b = this.end;
      out.push({ kind: 'polygon', closed: true, color: [90, 210, 255], points: [{ x: a.x, z: a.z }, { x: b.x, z: a.z }, { x: b.x, z: b.z }, { x: a.x, z: b.z }] });
    }
    return out;
  }

  hint(): string {
    return 'Drag a box to select. Shift+click adds or removes. Delete demolishes; Ctrl/⌘+D duplicates.';
  }
}
