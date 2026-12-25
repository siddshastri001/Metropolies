import type { NewInterchangeSpec } from '../core/infra';
import type { ToolPreview, Vec2, Vec3 } from '../core/types';
import { dist2D } from '../core/geometry';
import { planInterchange } from '../world/interchanges';
import type { Tool, ToolHost } from './ToolController';

export class InterchangeTool implements Tool {
  spec: NewInterchangeSpec = {
    type: 'cloverleaf', x: 0, z: 0, rotation: 0, mainRoadTypeId: 'highway_4', crossRoadTypeId: 'highway_4',
    radius: 320, rampLanes: 1, rampSpeedLimit: 40, levelHeight: 7, baseElevation: 0, customRamps: [],
  };
  /** True once a location has been clicked; until then the ghost follows the cursor. */
  pinned = false;
  result: { ok: boolean; error?: string; cost: number; roads: number; warnings: string[] } | null = null;
  private cursor: Vec2 | null = null;
  private rampFrom: Vec2 | null = null;
  private ghost: ToolPreview[] = [];
  private key = '';
  private dirtyAt = 0;

  constructor(private host: ToolHost) {}

  private located(): NewInterchangeSpec | null {
    const at = this.pinned ? this.spec : this.cursor;
    return at ? { ...this.spec, x: at.x, z: at.z } : null;
  }

  /** Re-plan when anything changed. Planning is costly, so it is rate limited unless forced. */
  evaluate(force = false): void {
    const spec = this.located();
    if (!spec) {
      this.result = null;
      this.ghost = [];
      this.key = '';
      return;
    }
    const state = this.host.game.getState();
    const key = JSON.stringify([spec, state.revisions.roads, state.revisions.terrain, Math.round(state.municipal.finance.funds)]);
    if (key === this.key || (!force && performance.now() - this.dirtyAt < 150)) return;
    this.key = key;
    this.dirtyAt = performance.now();
    try {
      const r = this.host.game.previewInterchange(spec);
      const free = state.mode === 'sandbox' || state.mode === 'creative';
      if (r.ok && !free && r.cost > state.municipal.finance.funds) {
        r.ok = false;
        r.error = 'Not enough funds';
      }
      this.result = r;
      this.ghost = planInterchange(state, spec).roads.map((road) => ({
        kind: 'road' as const, points: road.points, closed: road.closed, roadTypeId: road.typeId,
        elevation: road.elevation, heightOffset: road.heightOffset, valid: r.ok,
      }));
    } catch (err) {
      this.result = { ok: false, error: err instanceof Error ? err.message : String(err), cost: 0, roads: 0, warnings: [] };
      this.ghost = [];
    }
  }

  move(hit: Vec3 | null): void {
    this.cursor = hit ? { x: hit.x, z: hit.z } : null;
    this.evaluate();
  }

  tick(): void {
    this.evaluate();
  }

  click(hit: Vec3): void {
    if (!this.pinned || this.spec.type !== 'custom') {
      this.spec.x = hit.x;
      this.spec.z = hit.z;
      this.pinned = true;
    } else if (!this.rampFrom) this.rampFrom = { x: hit.x, z: hit.z };
    else if (dist2D(this.rampFrom.x, this.rampFrom.z, hit.x, hit.z) > 8) {
      (this.spec.customRamps ??= []).push({ from: this.rampFrom, to: { x: hit.x, z: hit.z }, lanes: this.spec.rampLanes });
      this.rampFrom = null;
    }
    this.evaluate(true);
    this.host.changed();
  }

  rotate(dir: 1 | -1): void {
    this.spec.rotation = (this.spec.rotation + (dir * Math.PI) / 12 + Math.PI * 2) % (Math.PI * 2);
    this.evaluate(true);
    this.host.changed();
  }

  finish(): void {
    this.build();
  }

  build(): boolean {
    if (!this.pinned) {
      this.host.toast('Click the map to choose a location first', 'info');
      return false;
    }
    this.evaluate(true);
    if (this.result && !this.result.ok) {
      this.host.toast(this.result.error ?? 'Cannot build this interchange', 'error');
      return false;
    }
    const res = this.host.edit('Build interchange', () => this.host.game.createInterchange(structuredClone(this.spec)));
    if (res.ok) {
      this.host.toast('Interchange built', 'success');
      this.cancel();
    }
    return res.ok;
  }

  back(): boolean {
    if (this.rampFrom) this.rampFrom = null;
    else if (this.spec.type === 'custom' && this.spec.customRamps?.length) this.spec.customRamps.pop();
    else if (this.pinned) this.pinned = false;
    else return false;
    this.evaluate(true);
    this.host.changed();
    return true;
  }

  cancel(): boolean {
    const had = this.pinned;
    this.pinned = false;
    this.rampFrom = null;
    this.spec.customRamps = [];
    this.key = '';
    this.result = null;
    this.ghost = [];
    if (had) this.host.changed();
    return had;
  }

  preview(): ToolPreview[] {
    const s = this.located();
    if (!s) return [];
    const color: [number, number, number] = this.result?.ok === false ? [255, 90, 90] : [90, 210, 255];
    const axis = (a: number): ToolPreview => ({
      kind: 'line', dashed: true, color,
      points: [{ x: s.x - Math.cos(a) * s.radius, z: s.z - Math.sin(a) * s.radius }, { x: s.x + Math.cos(a) * s.radius, z: s.z + Math.sin(a) * s.radius }],
    });
    const ramps: ToolPreview[] = s.type === 'custom' ? (s.customRamps ?? []).map((r) => ({ kind: 'line', points: [r.from, r.to], color: [255, 196, 80] })) : [];
    return [
      { kind: 'circle', x: s.x, z: s.z, radius: s.radius, innerRadius: s.radius - 4, color },
      axis(s.rotation), axis(s.rotation + Math.PI / 2), ...ramps, ...this.ghost,
      ...(this.rampFrom ? [{ kind: 'circle' as const, x: this.rampFrom.x, z: this.rampFrom.z, radius: 6, color }] : []),
    ];
  }

  hint(): string {
    if (!this.pinned) return 'Click to position the interchange. R rotates the main axis.';
    return this.spec.type === 'custom' ? 'Click ramp start and end pairs, then press Enter or Build.' : 'Adjust options, click to reposition, then press Enter or Build.';
  }
}
