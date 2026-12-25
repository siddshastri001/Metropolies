import type { BuildingTemplate, ToolPreview, Vec3 } from '../core/types';
import { canPlaceBuilding } from '../world/buildings';
import { getBuildingTemplate } from '../world/catalog';
import type { Tool, ToolHost } from './ToolController';

export class BuildTool implements Tool {
  templateId: string | null = null;
  /** Set while relocating an existing building. */
  movingId: string | null = null;
  rotation = 0;
  alignToRoad = true;
  status: { valid: boolean; error?: string; cost: number; rotation: number } | null = null;
  private hit: Vec3 | null = null;
  private checkedAt = 0;

  constructor(private host: ToolHost) {}

  choose(templateId: string): void {
    this.templateId = templateId;
    this.movingId = null;
    this.status = null;
    this.host.changed();
  }

  startMove(buildingId: string): void {
    const b = this.host.game.getState().buildings.find((x) => x.id === buildingId);
    if (!b) return;
    this.movingId = b.id;
    this.templateId = b.templateId;
    this.rotation = b.rotation;
    this.alignToRoad = false;
    this.status = null;
    this.host.changed();
  }

  template(): BuildingTemplate | undefined {
    return this.templateId ? getBuildingTemplate(this.templateId) : undefined;
  }

  private check(): void {
    const t = this.template();
    const h = this.hit;
    this.checkedAt = performance.now();
    if (!t || !h) {
      this.status = null;
      return;
    }
    const state = this.host.game.getState();
    let r = canPlaceBuilding(state, t, h.x, h.z, this.rotation, this.movingId ? { ignoreId: this.movingId } : undefined);
    let rotation = this.rotation;
    if (this.alignToRoad && r.snappedRotation !== undefined && r.snappedRotation !== rotation) {
      rotation = r.snappedRotation;
      r = canPlaceBuilding(state, t, h.x, h.z, rotation, this.movingId ? { ignoreId: this.movingId } : undefined);
    }
    let { valid, error } = r;
    const free = state.mode === 'sandbox' || state.mode === 'creative';
    if (valid && !free && !this.movingId && r.cost > state.municipal.finance.funds) {
      valid = false;
      error = 'Not enough funds';
    }
    this.status = { valid, error, cost: r.cost, rotation };
  }

  move(hit: Vec3 | null): void {
    this.hit = hit;
    this.check();
  }

  tick(now: number): void {
    if (this.hit && now - this.checkedAt > 500) this.check();
  }

  click(hit: Vec3): void {
    this.hit = hit;
    this.check();
    const t = this.template();
    if (!t) {
      this.host.toast('Pick a building from the palette first', 'info');
      return;
    }
    const rotation = this.status?.rotation ?? this.rotation;
    const game = this.host.game;
    if (this.movingId) {
      const id = this.movingId;
      const res = this.host.edit('Move building', () => game.moveBuilding(id, hit.x, hit.z, rotation));
      if (res.ok) {
        this.movingId = null;
        this.templateId = null;
        this.host.select({ buildingId: id });
      }
    } else {
      this.host.edit(`Place ${t.name}`, () => game.placeBuilding(t.id, hit.x, hit.z, rotation));
    }
    this.check();
    this.host.changed();
  }

  rotate(dir: 1 | -1): void {
    this.rotation = ((this.status?.rotation ?? this.rotation) + (dir * Math.PI) / 4) % (Math.PI * 2);
    this.alignToRoad = false;
    this.check();
    this.host.changed();
  }

  cancel(): boolean {
    const had = !!this.templateId;
    this.templateId = null;
    this.movingId = null;
    this.status = null;
    if (had) this.host.changed();
    return had;
  }

  preview(): ToolPreview[] {
    const t = this.template();
    const h = this.hit;
    if (!t || !h) return [];
    const rotation = this.status?.rotation ?? this.rotation;
    const valid = this.status?.valid ?? false;
    const out: ToolPreview[] = [
      { kind: 'model', x: h.x, z: h.z, templateId: t.id, rotation, valid },
      { kind: 'box', x: h.x, z: h.z, width: t.width, depth: t.depth, height: t.height, rotation, style: t.style, valid, color: valid ? [90, 230, 150] : [255, 90, 90] },
    ];
    const radius = Math.max(0, ...(t.services ?? []).map((s) => s.radius));
    if (radius > 0) out.push({ kind: 'circle', x: h.x, z: h.z, radius, innerRadius: Math.max(0, radius - 4), color: [90, 210, 255] });
    return out;
  }

  hint(): string {
    if (this.movingId) return 'Click the new location. R rotates, Esc cancels the move.';
    return this.templateId ? 'Click to place. R rotates (Shift+R reverses). Esc clears.' : 'Choose a building from the palette.';
  }
}
