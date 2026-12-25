/** Drag-to-paint tools: terrain sculpting, zoning and decoration placement. */
import type { DecorationKind, RGB, TerrainBrushMode, TerrainMaterial, ToolPreview, Vec3, ZoneType } from '../core/types';
import { dist2D } from '../core/geometry';
import { zoneDef } from '../core/zones';
import { DECORATION_CATALOG } from '../world/catalog';
import { sampleHeight } from '../world/terrain';
import type { Tool, ToolHost } from './ToolController';

export type TerrainMode = TerrainBrushMode | 'set';

/** The brush fires ~30 times a second; scale each application to a controllable rate. */
const PER_TICK: Record<TerrainBrushMode, number> = { raise: 0.2, lower: 0.2, noise: 0.25, flatten: 0.5, smooth: 0.6, paint: 1 };

export class BrushTool implements Tool {
  kind: 'terrain' | 'zone' | 'decor' = 'terrain';

  terrain = {
    mode: 'raise' as TerrainMode,
    radius: 60,
    strength: 0.4,
    falloff: 0.7,
    material: 0 as TerrainMaterial,
    /** Fixed target height for flatten / set; null = sample where the drag starts. */
    target: null as number | null,
  };
  zone = { type: 'res_low' as ZoneType | null, radius: 30 };
  decor = { kind: 'tree_neem' as DecorationKind, rotation: 0, scale: 1, brush: false, radius: 30, density: 0.4 };

  private hit: Vec3 | null = null;
  private painting = false;
  private last = 0;
  private dragTarget = 0;

  constructor(private host: ToolHost) {}

  down(hit: Vec3): void {
    this.hit = hit;
    if (this.kind === 'decor' && !this.decor.brush) {
      this.host.edit('Place decoration', () =>
        this.host.game.addDecoration(this.decor.kind, hit.x, hit.z, this.decor.rotation, this.decor.scale));
      return;
    }
    this.painting = true;
    this.dragTarget = this.terrain.target ?? hit.y;
    this.host.game.beginUndoGroup(this.kind === 'terrain' ? 'Sculpt terrain' : this.kind === 'zone' ? 'Paint zone' : 'Scatter decorations');
    this.last = 0;
    this.apply(performance.now());
  }

  move(hit: Vec3 | null): void {
    this.hit = hit;
    if (this.painting && hit) this.apply(performance.now());
  }

  tick(now: number): void {
    if (this.painting && this.hit) this.apply(now);
  }

  up(): void {
    if (!this.painting) return;
    this.painting = false;
    this.host.game.endUndoGroup();
  }

  cancel(): boolean {
    const was = this.painting;
    this.up();
    return was;
  }

  private apply(now: number): void {
    const hit = this.hit;
    if (!hit) return;
    const interval = this.kind === 'decor' ? 160 : 33;
    if (now - this.last < interval) return;
    this.last = now;
    const game = this.host.game;
    let ok = true;
    if (this.kind === 'terrain') {
      const t = this.terrain;
      const set = t.mode === 'set';
      ok = this.host.report(game.applyTerrainBrush({
        x: hit.x,
        z: hit.z,
        radius: t.radius,
        strength: set ? 1 : t.strength * PER_TICK[t.mode as TerrainBrushMode],
        falloff: set ? 0.15 : t.falloff,
        mode: set ? 'flatten' : (t.mode as TerrainBrushMode),
        material: t.material,
        targetHeight: this.dragTarget,
      }));
    } else if (this.kind === 'zone') {
      ok = this.host.report(game.paintZone(hit.x, hit.z, this.zone.radius, this.zone.type));
    } else {
      ok = this.scatter(hit);
    }
    // Stop on failure so a broke treasury does not flood the player with errors.
    if (!ok) this.up();
  }

  private scatter(hit: Vec3): boolean {
    const d = this.decor;
    const def = DECORATION_CATALOG.find((x) => x.kind === d.kind);
    const spacing = Math.max(2, (def?.radius ?? 2) * 2);
    const near = this.host.game.getState().decorations.filter((o) => dist2D(o.x, o.z, hit.x, hit.z) < d.radius + spacing);
    const items: { kind: DecorationKind; x: number; z: number; rotation: number; scale: number }[] = [];
    const want = Math.max(1, Math.round((d.radius / spacing) * d.density * 2));
    for (let i = 0; i < want * 4 && items.length < want; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * d.radius;
      const x = hit.x + Math.cos(a) * r;
      const z = hit.z + Math.sin(a) * r;
      if ([...near, ...items].some((o) => dist2D(o.x, o.z, x, z) < spacing)) continue;
      if (sampleHeight(this.host.game.getState().terrain, x, z) < this.host.game.getState().terrain.waterLevel) continue;
      items.push({ kind: d.kind, x, z, rotation: Math.random() * Math.PI * 2, scale: d.scale * (0.85 + Math.random() * 0.3) });
    }
    return items.length ? this.host.report(this.host.game.addDecorations(items)) : true;
  }

  rotate(dir: 1 | -1): void {
    if (this.kind !== 'decor') return;
    this.decor.rotation = (this.decor.rotation + (dir * Math.PI) / 8) % (Math.PI * 2);
    this.host.changed();
  }

  resize(dir: 1 | -1): void {
    const step = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v * (dir > 0 ? 1.2 : 1 / 1.2))));
    if (this.kind === 'terrain') this.terrain.radius = step(this.terrain.radius, 10, 300);
    else if (this.kind === 'zone') this.zone.radius = step(this.zone.radius, 8, 150);
    else if (this.decor.brush) this.decor.radius = step(this.decor.radius, 8, 120);
    else this.decor.scale = Math.min(2.5, Math.max(0.5, +(this.decor.scale + dir * 0.1).toFixed(2)));
    this.host.changed();
  }

  preview(): ToolPreview[] {
    const h = this.hit;
    if (!h) return [];
    if (this.kind === 'terrain') {
      const t = this.terrain;
      const color: RGB = t.mode === 'lower' ? [255, 130, 90] : t.mode === 'raise' ? [120, 230, 150] : [90, 210, 255];
      return [{ kind: 'circle', x: h.x, z: h.z, y: h.y, radius: t.radius, innerRadius: t.radius * (1 - t.falloff), color }];
    }
    if (this.kind === 'zone') {
      return [{ kind: 'circle', x: h.x, z: h.z, y: h.y, radius: this.zone.radius, color: zoneDef(this.zone.type)?.color ?? [255, 90, 90] }];
    }
    const d = this.decor;
    if (d.brush) return [{ kind: 'circle', x: h.x, z: h.z, y: h.y, radius: d.radius, color: [130, 220, 140] }];
    return [{ kind: 'model', x: h.x, z: h.z, decorationKind: d.kind, rotation: d.rotation, scale: d.scale, valid: true }];
  }

  hint(): string {
    if (this.kind === 'terrain') return 'Drag to sculpt. [ and ] change brush size. Right-drag to look around.';
    if (this.kind === 'zone') return 'Drag to paint zones; choose Erase to clear. [ and ] change brush size.';
    return this.decor.brush ? 'Drag to scatter. [ and ] change brush size.' : 'Click to place. R rotates, [ and ] scale.';
  }
}
