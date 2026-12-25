/** Edit the control points of an existing road: drag, insert (Shift+click) and remove (Alt+click). */
import type { RoadPoint, ToolPreview, Vec3 } from '../core/types';
import { dist2D } from '../core/geometry';
import { findRoadAt } from '../world/roads';
import { fitElevations, insertionIndex } from './shapes';
import type { Tool, ToolHost } from './ToolController';

export class PointsTool implements Tool {
  private drag: { index: number; points: RoadPoint[]; moved: boolean } | null = null;

  constructor(private host: ToolHost) {}

  road() {
    const id = this.host.getSelection().roadId;
    return id ? this.host.game.getState().roads.find((r) => r.id === id) : undefined;
  }

  private handleAt(p: Vec3): number {
    return this.road()?.points.findIndex((q) => dist2D(q.x, q.z, p.x, p.z) < 9) ?? -1;
  }

  down(hit: Vec3, e: PointerEvent): boolean {
    const index = this.handleAt(hit);
    if (index < 0 || e.altKey || e.shiftKey) return false;
    this.drag = { index, points: this.road()!.points.map((p) => ({ ...p })), moved: false };
    return true;
  }

  move(hit: Vec3 | null): void {
    const d = this.drag;
    if (!d || !hit) return;
    const from = d.points[d.index];
    if (dist2D(from.x, from.z, hit.x, hit.z) > 0.5) d.moved = true;
    d.points[d.index] = { x: hit.x, z: hit.z };
  }

  up(): void {
    const d = this.drag;
    const road = this.road();
    this.drag = null;
    if (!d || !road || !d.moved) return;
    const p = d.points[d.index];
    this.host.edit('Move road point', () => this.host.game.moveRoadPoint(road.id, d.index, p.x, p.z));
    this.host.changed();
  }

  click(hit: Vec3, e: PointerEvent): void {
    const road = this.road();
    if (road && e.altKey) {
      const i = this.handleAt(hit);
      if (i >= 0) this.removePoint(i);
      return;
    }
    if (road && e.shiftKey) {
      this.insertPoint(hit.x, hit.z);
      return;
    }
    const picked = findRoadAt(this.host.game.getState(), hit.x, hit.z, 3);
    this.host.select(picked ? { roadId: picked.id } : {});
  }

  insertPoint(x: number, z: number): boolean {
    const road = this.road();
    if (!road) return false;
    const i = insertionIndex(road.points, { x, z });
    const points = road.points.map((p) => ({ ...p }));
    points.splice(i, 0, { x, z });
    const patch: Parameters<typeof this.host.game.updateRoad>[1] = { points, curve: undefined };
    if (road.elevations) {
      const elevations = fitElevations(road.elevations, road.points.length);
      elevations.splice(i, 0, (elevations[i - 1] + elevations[i]) / 2);
      patch.elevations = elevations;
    }
    const res = this.host.edit('Add road point', () => this.host.game.updateRoad(road.id, patch));
    this.host.changed();
    return res.ok;
  }

  removePoint(index: number): boolean {
    const road = this.road();
    if (!road) return false;
    if (road.points.length <= 2) {
      this.host.toast('A road needs at least two points', 'warning');
      return false;
    }
    const patch: Parameters<typeof this.host.game.updateRoad>[1] = { points: road.points.filter((_, i) => i !== index), curve: undefined };
    if (road.elevations) patch.elevations = road.elevations.filter((_, i) => i !== index);
    const res = this.host.edit('Remove road point', () => this.host.game.updateRoad(road.id, patch));
    this.host.changed();
    return res.ok;
  }

  setElevation(index: number, value: number): void {
    const road = this.road();
    if (!road) return;
    const elevations = fitElevations(road.elevations ?? [], road.points.length);
    elevations[index] = value;
    this.host.edit('Edit vertical curve', () => this.host.game.updateRoad(road.id, { elevations }));
  }

  cancel(): boolean {
    if (!this.drag) return false;
    this.drag = null;
    return true;
  }

  preview(): ToolPreview[] {
    const road = this.road();
    if (!road) return [];
    const points = this.drag?.points ?? road.points;
    const out: ToolPreview[] = points.map((p, i) => ({ kind: 'circle' as const, x: p.x, z: p.z, radius: 6, color: this.drag?.index === i ? [90, 230, 150] : [255, 196, 80] }));
    if (this.drag) {
      out.push({ kind: 'road', points, closed: road.closed, roadTypeId: road.typeId, elevation: road.elevation, heightOffset: road.heightOffset, valid: true });
    }
    return out;
  }

  hint(): string {
    return this.road() ? 'Drag a handle. Shift+click adds a point; Alt+click removes one.' : 'Click a road to edit its shape.';
  }
}
