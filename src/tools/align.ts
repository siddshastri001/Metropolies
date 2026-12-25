/** Alignment designer shared by the advanced road, bridge, tunnel and elevated tools. */
import type { BridgeSpec, Corridor, CurveKind, ElevatedSpec, StructureSpec, TunnelSpec } from '../core/infra';
import type { NewRoadSpec, RoadElevation, RoadPoint, ToolPreview, Vec2, Vec3 } from '../core/types';
import { dist2D, splineLength } from '../core/geometry';
import { minCurveRadius } from '../world/curves';
import { estimateRoadCost, getRoadType, nearestRoadPoint, roadCorridor, ROAD_TYPES, validateRoadSpec } from '../world/roads';
import { analyzeStructure } from '../world/structures';
import { buildAlignment, fitElevations, isFreeShape, shapeDef, type Alignment, type ShapeOptions } from './shapes';
import { bridgeSpec, elevatedSpec, tunnelSpec } from './specs';
import type { Tool, ToolHost } from './ToolController';

export type AlignKind = 'road' | 'elevated' | 'bridge' | 'tunnel';

export interface AlignReport {
  valid: boolean;
  error?: string;
  warnings: string[];
  cost: number;
  length: number;
  radius: number;
  maintenance: number;
  capacity: number;
}

/** Road property overrides edited in the designer (undefined = road type default). */
export type RoadProps = Partial<Pick<NewRoadSpec, 'name' | 'laneCount' | 'laneWidth' | 'medianWidth' | 'sidewalkWidth' | 'speedLimit' |
  'oneWay' | 'hasBikeLane' | 'hasParking' | 'markings' | 'surface' | 'streetlights' | 'signals' | 'trees' | 'barrier' | 'signs' | 'toll' | 'minRadius'>>;

export class AlignTool implements Tool {
  kind: AlignKind = 'road';
  shape: CurveKind = 'straight';
  options: ShapeOptions = { sweepDeg: 360, turns: 1, endRadius: 20 };
  corridor: Corridor = 'road';
  typeId = 'street_2';
  props: RoadProps = {};
  /** Deck height for bridges and elevated roads. */
  height = 9;
  bridge: BridgeSpec = bridgeSpec('beam', 'road');
  tunnel: TunnelSpec = tunnelSpec('road', 'road');
  elevated: ElevatedSpec = elevatedSpec();

  clicks: Vec2[] = [];
  /** Completed shape waiting for Build; its control points can be dragged. */
  staged: Alignment | null = null;
  elevations: number[] = [];
  report: AlignReport | null = null;
  private cursor: Vec2 | null = null;
  private dragging = -1;
  private key = '';

  constructor(private host: ToolHost) {}

  setKind(kind: AlignKind): void {
    this.kind = kind;
    this.invalidate();
  }

  setShape(shape: CurveKind): void {
    this.cancel();
    this.shape = shape;
    this.host.changed();
  }

  setCorridor(corridor: Corridor): void {
    this.corridor = corridor;
    // Water has no road type of its own; the aqueduct is the channel type.
    const match = corridor === 'road' ? getRoadType('street_2')
      : ROAD_TYPES.find((t) => roadCorridor({ typeId: t.id }) === corridor);
    if (match) this.typeId = match.id;
    this.bridge = bridgeSpec(this.bridge.type, corridor);
    this.elevated = elevatedSpec();
    this.invalidate();
  }

  /** The corridor follows the chosen road type. */
  setType(typeId: string): void {
    this.typeId = typeId;
    this.corridor = roadCorridor({ typeId });
    this.invalidate();
  }

  get structure(): StructureSpec | undefined {
    return this.kind === 'bridge' ? this.bridge : this.kind === 'tunnel' ? this.tunnel : this.kind === 'elevated' ? this.elevated : undefined;
  }

  get elevation(): RoadElevation {
    return this.kind === 'road' ? 'ground' : this.kind === 'tunnel' ? 'tunnel' : 'bridge';
  }

  private invalidate(): void {
    this.key = '';
    this.evaluate();
    this.host.changed();
  }

  /** Alignment for the current draft, including the point under the cursor. */
  current(): Alignment | null {
    if (this.staged) return this.staged;
    const pts = [...this.clicks];
    const c = this.cursor;
    const last = pts[pts.length - 1];
    if (c && pts.length && dist2D(last.x, last.z, c.x, c.z) > 1) pts.push(c);
    return buildAlignment(this.shape, pts, this.options);
  }

  spec(a: Alignment): NewRoadSpec {
    const spec: NewRoadSpec = {
      typeId: this.typeId,
      points: a.points,
      closed: a.closed || undefined,
      curve: a.params,
      // Only recorded when it differs from what the road type already implies.
      corridor: this.corridor === roadCorridor({ typeId: this.typeId }) ? undefined : this.corridor,
      elevation: this.elevation,
      heightOffset: this.kind === 'road' ? 0 : this.kind === 'tunnel' ? this.tunnel.depth : this.height,
    };
    for (const [k, v] of Object.entries(this.props)) {
      if (v !== undefined && v !== '') (spec as unknown as Record<string, unknown>)[k] = v;
    }
    if (this.elevations.some((e) => e !== 0)) spec.elevations = fitElevations(this.elevations, a.points.length);
    const s = this.structure;
    if (s) spec.structure = structuredClone(s);
    if (s?.kind === 'bridge') {
      spec.streetlights = s.lights;
      spec.barrier = s.barriers;
      spec.hasBikeLane = s.bikeLanes;
      if (!s.sidewalks) spec.sidewalkWidth = 0;
      spec.level = 1;
    } else if (s?.kind === 'elevated') {
      spec.streetlights = s.lights;
      spec.barrier = s.barriers;
      spec.level = 1;
    } else if (s?.kind === 'tunnel') {
      if (s.lanes > 0) spec.laneCount = s.lanes;
      spec.level = -s.level;
    }
    return spec;
  }

  evaluate(): void {
    const a = this.current();
    const state = this.host.game.getState();
    const spec = a && a.points.length >= 2 ? this.spec(a) : null;
    const key = JSON.stringify([a?.error, spec, state.revisions.roads, state.revisions.terrain, Math.round(state.municipal.finance.funds)]);
    if (key === this.key) return;
    this.key = key;
    if (!a) {
      this.report = null;
      return;
    }
    if (!spec) {
      this.report = { valid: false, error: a.error, warnings: [], cost: 0, length: 0, radius: Infinity, maintenance: 0, capacity: 0 };
      return;
    }
    const report: AlignReport = {
      valid: true, warnings: [], cost: 0, length: splineLength(spec.points, !!spec.closed),
      radius: minCurveRadius(spec.points, !!spec.closed), maintenance: 0, capacity: 0,
    };
    try {
      report.cost = estimateRoadCost(spec, state.terrain);
      const v = validateRoadSpec(spec, state);
      report.valid = v.valid;
      report.error = v.error;
      report.cost = v.cost || report.cost;
      report.warnings.push(...((v as { warnings?: string[] }).warnings ?? []));
      if (spec.structure) {
        const s = analyzeStructure(state, spec);
        report.warnings.push(...s.warnings);
        report.maintenance = s.monthlyMaintenance;
        report.capacity = s.capacity;
        if (s.errors.length) {
          report.valid = false;
          report.error ??= s.errors[0];
        }
      }
    } catch (err) {
      report.valid = false;
      report.error = err instanceof Error ? err.message : String(err);
    }
    report.warnings = [...new Set(report.warnings)];
    if (spec.minRadius && report.radius < spec.minRadius) {
      report.warnings.push(`Tightest radius ${Math.round(report.radius)} m is below your ${spec.minRadius} m minimum`);
    }
    const free = state.mode === 'sandbox' || state.mode === 'creative';
    if (report.valid && !free && report.cost > state.municipal.finance.funds) {
      report.valid = false;
      report.error = 'Not enough funds';
    }
    this.report = report;
  }

  private snap(hit: Vec3): Vec2 {
    const near = nearestRoadPoint(this.host.game.getState(), hit.x, hit.z, 10);
    return near ? { x: near.x, z: near.z } : { x: hit.x, z: hit.z };
  }

  private handleAt(p: Vec3): number {
    return this.staged ? this.staged.points.findIndex((q) => dist2D(q.x, q.z, p.x, p.z) < 8) : -1;
  }

  down(hit: Vec3): boolean {
    this.dragging = this.handleAt(hit);
    return this.dragging >= 0;
  }

  move(hit: Vec3 | null): void {
    if (this.dragging >= 0 && this.staged && hit) {
      const points: RoadPoint[] = this.staged.points.map((p, i) => (i === this.dragging ? { x: hit.x, z: hit.z } : p));
      // A hand-edited shape is no longer the generated one.
      this.staged = { points, closed: this.staged.closed, params: { kind: 'spline', controlPoints: points } };
    } else this.cursor = hit ? this.snap(hit) : null;
    this.evaluate();
  }

  up(): void {
    this.dragging = -1;
    this.host.changed();
  }

  click(hit: Vec3): void {
    if (this.staged) return;
    const p = this.snap(hit);
    const last = this.clicks[this.clicks.length - 1];
    if (last && dist2D(last.x, last.z, p.x, p.z) < 3) return;
    this.clicks.push(p);
    this.cursor = null;
    if (this.clicks.length >= shapeDef(this.shape).clicks) this.stage();
    else this.host.changed();
  }

  private stage(): void {
    const a = buildAlignment(this.shape, this.clicks, this.options);
    if (!a || a.points.length < 2) {
      this.host.toast(a?.error ?? 'Add another point first', 'warning');
      this.clicks.pop();
    } else {
      this.staged = a;
      this.elevations = fitElevations(this.elevations, a.points.length);
    }
    this.invalidate();
  }

  /** Re-run the generator after a shape option (sweep, turns, end radius) changes. */
  regenerate(): void {
    if (this.staged && this.staged.params.kind === this.shape) {
      const a = buildAlignment(this.shape, this.clicks, this.options);
      if (a && a.points.length >= 2) this.staged = a;
    }
    this.invalidate();
  }

  /** Enter / double-click: complete a free shape, then build. */
  finish(): void {
    if (!this.staged) {
      if (isFreeShape(this.shape) && this.clicks.length >= 2) this.stage();
      return;
    }
    this.build();
  }

  build(): boolean {
    if (!this.staged) return false;
    this.key = '';
    this.evaluate();
    if (this.report && !this.report.valid) {
      this.host.toast(this.report.error ?? 'This alignment cannot be built', 'error');
      return false;
    }
    const spec = this.spec(this.staged);
    const label = this.kind === 'road' ? 'Build road' : `Build ${this.kind}`;
    const res = this.host.edit(label, () => this.host.game.addRoad(spec));
    if (res.ok) {
      this.cancel();
      if (res.id) this.host.select({ roadId: res.id });
    }
    return res.ok;
  }

  back(): boolean {
    if (this.staged) {
      this.staged = null;
      this.clicks.pop();
    } else if (!this.clicks.pop()) return false;
    this.invalidate();
    return true;
  }

  cancel(): boolean {
    const had = this.clicks.length > 0 || !!this.staged;
    this.clicks = [];
    this.staged = null;
    this.elevations = [];
    this.report = null;
    this.dragging = -1;
    this.key = '';
    if (had) this.host.changed();
    return had;
  }

  setElevationAt(i: number, value: number): void {
    this.elevations[i] = value;
    this.invalidate();
  }

  preview(): ToolPreview[] {
    this.evaluate();
    const out: ToolPreview[] = [];
    const a = this.current();
    if (a && a.points.length >= 2) {
      out.push({
        kind: 'road', points: a.points, closed: a.closed, roadTypeId: this.typeId, elevation: this.elevation,
        heightOffset: this.kind === 'tunnel' ? this.tunnel.depth : this.kind === 'road' ? 0 : this.height,
        valid: this.report?.valid ?? true,
      });
    }
    const handles = this.staged ? this.staged.points : this.clicks;
    for (const p of handles) out.push({ kind: 'circle', x: p.x, z: p.z, radius: this.staged ? 5 : 3, color: [255, 196, 80] });
    if (this.cursor && !this.staged) {
      const t = getRoadType(this.typeId);
      out.push({ kind: 'circle', x: this.cursor.x, z: this.cursor.z, radius: Math.max(3, (t.laneCount * t.laneWidth) / 2), color: [90, 210, 255] });
    }
    return out;
  }

  hint(): string {
    if (this.staged) return 'Drag the handles to adjust, then press Enter or Build.';
    return shapeDef(this.shape).hint;
  }
}
