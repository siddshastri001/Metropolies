import type { RGB, ToolPreview, Vec2, Vec3 } from '../core/types';
import { dist2D } from '../core/geometry';
import type { Tool, ToolHost } from './ToolController';

export const DISTRICT_COLORS: RGB[] = [
  [255, 184, 77], [72, 201, 224], [168, 130, 255], [112, 214, 138], [255, 122, 134], [96, 156, 255], [232, 140, 208], [196, 210, 90],
];

export class DistrictTool implements Tool {
  points: Vec2[] = [];
  /** True once the outline is closed and the player is naming it. */
  naming = false;
  name = '';
  color: RGB = DISTRICT_COLORS[0];
  private cursor: Vec2 | null = null;

  constructor(private host: ToolHost) {}

  move(hit: Vec3 | null): void {
    this.cursor = hit ? { x: hit.x, z: hit.z } : null;
  }

  click(hit: Vec3): void {
    if (this.naming) return;
    const first = this.points[0];
    const last = this.points[this.points.length - 1];
    if (this.points.length >= 3 && dist2D(first.x, first.z, hit.x, hit.z) < 15) {
      this.finish();
      return;
    }
    if (last && dist2D(last.x, last.z, hit.x, hit.z) < 3) return;
    this.points.push({ x: hit.x, z: hit.z });
    this.host.changed();
  }

  finish(): void {
    if (this.naming || this.points.length < 3) return;
    const n = this.host.game.getState().districts.length;
    this.naming = true;
    this.name = `District ${n + 1}`;
    this.color = DISTRICT_COLORS[n % DISTRICT_COLORS.length];
    this.host.changed();
  }

  create(): void {
    if (!this.naming) return;
    const res = this.host.edit('Create district', () =>
      this.host.game.createDistrict(this.name.trim() || 'New district', this.color, this.points));
    if (res.ok) {
      this.points = [];
      this.naming = false;
      this.host.toast('District created', 'success');
      if (res.id) this.host.select({ districtId: res.id });
    }
    this.host.changed();
  }

  back(): boolean {
    if (this.naming) this.naming = false;
    else if (!this.points.length) return false;
    else this.points.pop();
    this.host.changed();
    return true;
  }

  cancel(): boolean {
    const had = this.points.length > 0;
    this.points = [];
    this.naming = false;
    if (had) this.host.changed();
    return had;
  }

  preview(): ToolPreview[] {
    const out: ToolPreview[] = this.host.game.getState().districts.map((d) => ({ kind: 'polygon' as const, points: d.points, color: d.color, closed: true }));
    const pts = [...this.points];
    if (!this.naming && this.cursor) pts.push(this.cursor);
    if (pts.length >= 2) out.push({ kind: 'polygon', points: pts, color: this.color, closed: this.naming || pts.length > 2, valid: true });
    for (const p of this.points) out.push({ kind: 'circle', x: p.x, z: p.z, radius: 5, color: this.color });
    return out;
  }

  hint(): string {
    if (this.naming) return 'Name the district and pick a colour, then press Create.';
    return 'Click to outline a district. Click the first point, double-click or press Enter to close.';
  }
}
