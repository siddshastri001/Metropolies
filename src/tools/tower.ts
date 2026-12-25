/** Skyscraper designer: place a new tower or edit an existing one. */
import type { SkyscraperCategory, SkyscraperMetrics, SkyscraperSpec, SkyscraperStyle } from '../core/infra';
import type { ToolPreview, Vec3 } from '../core/types';
import { defaultSkyscraperSpec, skyscraperMetrics } from '../world/skyscrapers';
import type { Tool, ToolHost } from './ToolController';

export class TowerTool implements Tool {
  spec: SkyscraperSpec = defaultSkyscraperSpec();
  rotation = 0;
  /** Set while redesigning an existing tower. */
  editingId: string | null = null;
  check: { ok: boolean; error?: string; cost: number; metrics: SkyscraperMetrics; warnings: string[] } | null = null;
  private hit: Vec3 | null = null;

  constructor(private host: ToolHost) {}

  preset(category: SkyscraperCategory, style: SkyscraperStyle): void {
    const name = this.spec.name;
    this.spec = { ...defaultSkyscraperSpec(category, style), name };
    this.refresh();
    this.host.changed();
  }

  edit(buildingId: string): boolean {
    const b = this.host.game.getState().buildings.find((x) => x.id === buildingId);
    if (!b?.skyscraper) return false;
    this.editingId = b.id;
    this.spec = structuredClone(b.skyscraper);
    this.rotation = b.rotation;
    this.refresh();
    this.host.changed();
    return true;
  }

  private building() {
    return this.editingId ? this.host.game.getState().buildings.find((x) => x.id === this.editingId) : undefined;
  }

  metrics(): SkyscraperMetrics {
    return this.check?.metrics ?? skyscraperMetrics(this.spec);
  }

  /** Placement check at the cursor (not meaningful while editing in place). */
  refresh(): void {
    const h = this.hit;
    if (this.editingId || !h) {
      this.check = null;
      return;
    }
    const r = this.host.game.previewSkyscraper(this.spec, h.x, h.z, this.rotation);
    const state = this.host.game.getState();
    const free = state.mode === 'sandbox' || state.mode === 'creative';
    if (r.ok && !free && r.cost > state.municipal.finance.funds) {
      r.ok = false;
      r.error = 'Not enough funds';
    }
    this.check = r;
  }

  move(hit: Vec3 | null): void {
    // Keep the last checked spot so the metrics stay visible while the panel is in use.
    if (!hit) return;
    this.hit = hit;
    this.refresh();
  }

  click(hit: Vec3): void {
    if (this.editingId) return;
    this.hit = hit;
    this.refresh();
    const res = this.host.edit('Build skyscraper', () => this.host.game.placeSkyscraper(structuredClone(this.spec), hit.x, hit.z, this.rotation));
    if (res.ok) this.host.toast(`${this.spec.name || 'Tower'} is under way`, 'success');
    this.refresh();
    this.host.changed();
  }

  /** Changed fields only, so Game charges for what actually differs. */
  patch(): Partial<SkyscraperSpec> {
    const current = this.building()?.skyscraper as unknown as Record<string, unknown> | undefined;
    const out: Record<string, unknown> = {};
    if (current) {
      for (const [k, v] of Object.entries(this.spec)) if (JSON.stringify(v) !== JSON.stringify(current[k])) out[k] = v;
    }
    return out as Partial<SkyscraperSpec>;
  }

  apply(): boolean {
    const id = this.editingId;
    const patch = this.patch();
    if (!id || !Object.keys(patch).length) {
      this.host.toast('No design changes to apply', 'info');
      return false;
    }
    const res = this.host.edit('Edit skyscraper', () => this.host.game.updateSkyscraper(id, structuredClone(patch)));
    if (res.ok) {
      this.host.toast('Tower redesigned', 'success');
      this.editingId = null;
      this.host.select({ buildingId: id });
    }
    this.host.changed();
    return res.ok;
  }

  finish(): void {
    if (this.editingId) this.apply();
  }

  rotate(dir: 1 | -1): void {
    if (this.editingId) return;
    this.rotation = (this.rotation + (dir * Math.PI) / 8) % (Math.PI * 2);
    this.refresh();
    this.host.changed();
  }

  cancel(): boolean {
    this.hit = null;
    this.check = null;
    if (!this.editingId) return false;
    this.editingId = null;
    this.host.changed();
    return true;
  }

  preview(): ToolPreview[] {
    const at = this.building() ?? this.hit;
    if (!at) return [];
    const valid = this.editingId ? true : this.check?.ok ?? false;
    const s = this.spec;
    return [{
      kind: 'box', x: at.x, z: at.z, width: s.width, depth: s.depth, height: s.floors * s.floorHeight,
      rotation: this.rotation, valid, color: valid ? [90, 230, 150] : [255, 90, 90],
    }];
  }

  hint(): string {
    return this.editingId ? 'Change the design, then Apply. Esc discards.' : 'Set up the tower in the panel, then click the map to build. R rotates.';
  }
}
