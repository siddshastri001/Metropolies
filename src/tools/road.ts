import type { NewRoadSpec, RoadElevation, ToolPreview, Vec2, Vec3 } from '../core/types';
import { dist2D, splineLength } from '../core/geometry';
import { defaultHeightOffset, estimateRoadCost, getRoadType, nearestRoadPoint, validateRoadSpec } from '../world/roads';
import { inWorld, snapAngle, snapGrid } from './geo';
import type { Tool, ToolHost } from './ToolController';

export type RoadDrawMode = 'straight' | 'curve' | 'free';

export class RoadTool implements Tool {
  typeId = 'street_2';
  mode: RoadDrawMode = 'straight';
  elevation: RoadElevation = 'ground';
  heightOffset = 0;
  snapRoads = true;
  snapGrid = false;
  snapAngle = false;
  chain = true;
  /** null = inherit the road type default. */
  oneWay: boolean | null = null;
  streetlights: boolean | null = null;
  trees: boolean | null = null;

  points: Vec2[] = [];
  private cursor: Vec2 | null = null;
  private snapped = false;
  /** Live readout for the options bar. */
  info: { length: number; cost: number; valid: boolean; error?: string } | null = null;
  private cachedKey = '';

  constructor(private host: ToolHost) {}

  setElevation(e: RoadElevation): void {
    this.elevation = e;
    this.heightOffset = defaultHeightOffset(e);
    this.host.changed();
  }

  private snap(hit: Vec3): Vec2 {
    let p: Vec2 = { x: hit.x, z: hit.z };
    this.snapped = false;
    const prev = this.points[this.points.length - 1];
    if (this.snapRoads) {
      const state = this.host.game.getState();
      let best: Vec2 | null = null;
      let bd = 12;
      for (const r of state.roads) {
        for (const q of [r.points[0], r.points[r.points.length - 1]]) {
          const d = q ? dist2D(q.x, q.z, p.x, p.z) : Infinity;
          if (d < bd) {
            bd = d;
            best = q;
          }
        }
      }
      if (!best) {
        const near = nearestRoadPoint(state, p.x, p.z, 10);
        if (near) best = near;
      }
      if (best) {
        this.snapped = true;
        return { x: best.x, z: best.z };
      }
    }
    if (this.snapAngle && prev) p = snapAngle(prev, p, 15);
    if (this.snapGrid) p = snapGrid(p, 5);
    return p;
  }

  private draftPoints(): Vec2[] {
    const pts = [...this.points];
    const c = this.cursor;
    if (!c) return pts;
    if (this.mode === 'curve' && pts.length === 2) return [pts[0], c, pts[1]];
    const last = pts[pts.length - 1];
    if (!last || dist2D(last.x, last.z, c.x, c.z) > 1) pts.push(c);
    return pts;
  }

  private spec(points: Vec2[]): NewRoadSpec {
    const spec: NewRoadSpec = {
      typeId: this.typeId,
      points: points.map((p) => ({ x: p.x, z: p.z })),
      elevation: this.elevation,
      heightOffset: this.heightOffset,
    };
    if (this.oneWay !== null) spec.oneWay = this.oneWay;
    if (this.streetlights !== null) spec.streetlights = this.streetlights;
    if (this.trees !== null) spec.trees = this.trees;
    return spec;
  }

  private evaluate(): void {
    const pts = this.draftPoints();
    const key = JSON.stringify([pts, this.typeId, this.elevation, this.heightOffset, this.host.game.getState().revisions.roads]);
    if (key === this.cachedKey) return;
    this.cachedKey = key;
    if (pts.length < 2) {
      this.info = null;
      return;
    }
    const state = this.host.game.getState();
    const spec = this.spec(pts);
    const length = splineLength(spec.points);
    let cost = 0;
    let valid = pts.every(inWorld) && length >= 8;
    let error = valid ? undefined : 'Road must be at least 8 m and inside the map';
    try {
      cost = estimateRoadCost(spec, state.terrain);
      const v = validateRoadSpec(spec, state);
      valid = v.valid;
      error = v.error;
      cost = v.cost || cost;
    } catch (err) {
      console.warn('[tools] road validation unavailable', err);
    }
    const free = state.mode === 'sandbox' || state.mode === 'creative';
    if (valid && !free && cost > state.municipal.finance.funds) {
      valid = false;
      error = 'Not enough funds';
    }
    this.info = { length, cost, valid, error };
  }

  move(hit: Vec3 | null): void {
    this.cursor = hit ? this.snap(hit) : null;
    this.evaluate();
  }

  click(hit: Vec3): void {
    const p = this.snap(hit);
    const last = this.points[this.points.length - 1];
    if (this.mode === 'curve' && this.points.length === 2) {
      this.commit([this.points[0], p, this.points[1]]);
      return;
    }
    // Ignore the duplicate click that precedes a double-click.
    if (last && dist2D(last.x, last.z, p.x, p.z) < 3) return;
    this.points.push(p);
    if (this.mode === 'straight' && this.points.length === 2) this.commit(this.points);
    else if (this.mode === 'free' && this.points.length >= 8) this.commit(this.points);
    else this.host.changed();
  }

  finish(): void {
    if (this.mode === 'free' && this.points.length >= 2) this.commit(this.points);
    else if (this.mode === 'curve' && this.points.length === 2) this.commit(this.points);
  }

  private commit(points: Vec2[]): void {
    const end = points[points.length - 1];
    const spec = this.spec(points);
    const res = this.host.edit('Build road', () => this.host.game.addRoad(spec));
    if (res.ok) this.points = this.chain ? [{ x: end.x, z: end.z }] : [];
    else if (this.mode !== 'free') this.points = [points[0]];
    this.cachedKey = '';
    this.info = null;
    this.host.changed();
  }

  back(): boolean {
    if (!this.points.length) return false;
    this.points.pop();
    this.cachedKey = '';
    this.evaluate();
    this.host.changed();
    return true;
  }

  cancel(): boolean {
    const had = this.points.length > 0;
    this.points = [];
    this.info = null;
    this.cachedKey = '';
    if (had) this.host.changed();
    return had;
  }

  preview(): ToolPreview[] {
    this.evaluate();
    const out: ToolPreview[] = [];
    const pts = this.draftPoints();
    if (pts.length >= 2) {
      out.push({
        kind: 'road',
        points: pts,
        roadTypeId: this.typeId,
        elevation: this.elevation,
        heightOffset: this.heightOffset,
        valid: this.info?.valid ?? true,
      });
    }
    for (const p of this.points) out.push({ kind: 'circle', x: p.x, z: p.z, radius: 3, color: [255, 196, 80] });
    if (this.cursor) {
      const half = Math.max(3, (getRoadType(this.typeId).laneCount * getRoadType(this.typeId).laneWidth) / 2);
      out.push({ kind: 'circle', x: this.cursor.x, z: this.cursor.z, radius: this.snapped ? half + 3 : half, color: this.snapped ? [255, 196, 80] : [90, 210, 255] });
    }
    return out;
  }

  hint(): string {
    if (this.mode === 'straight') return 'Click start, then end. Right-click or Backspace steps back.';
    if (this.mode === 'curve') return this.points.length === 2 ? 'Move to bend the curve, then click to build.' : 'Click start, then end, then set the bend.';
    return 'Click to add points. Double-click or Enter builds. Backspace removes a point.';
  }
}
