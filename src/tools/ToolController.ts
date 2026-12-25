/**
 * Turns pointer/keyboard gestures on the 3D canvas into GameApi commands and
 * produces the ToolPreview list the renderer draws. Never mutates GameState.
 */
import type { CameraHandle, GameApi } from '../core/contracts';
import type {
  CommandResult,
  Selection,
  ToolPreview,
  Vec3,
} from '../core/types';
import { sampleHeight } from '../world/terrain';
import { raycastHeight } from './geo';
import { AlignTool } from './align';
import { BrushTool } from './brush';
import { InterchangeTool } from './interchange';
import { MultiTool } from './multi';
import { PointsTool } from './points';
import { TowerTool } from './tower';
import { BuildTool } from './build';
import { DistrictTool } from './district';
import { RoadTool } from './road';
import { SelectTool } from './select';
import { TransitTool } from './transit';

export type ToolId = 'select' | 'bulldoze' | 'terrain' | 'zone' | 'decor' | 'road' | 'district' | 'build' | 'transit'
  | 'align' | 'points' | 'interchange' | 'tower' | 'multi';

/** Tools whose settings live in the docked designer panel. */
export const DESIGNER_TOOLS: ToolId[] = ['align', 'points', 'interchange', 'tower', 'multi'];

export interface Tool {
  /** Start a drag. Return false to let the gesture count as a click instead. */
  down?(hit: Vec3, e: PointerEvent): boolean | void;
  move?(hit: Vec3 | null): void;
  up?(): void;
  click?(hit: Vec3, e: PointerEvent): void;
  finish?(): void;
  /** Remove the last draft step. Returns false if there was nothing to remove. */
  back?(): boolean;
  /** Abandon the draft. Returns false if there was nothing to abandon. */
  cancel?(): boolean;
  rotate?(dir: 1 | -1): void;
  resize?(dir: 1 | -1): void;
  tick?(now: number): void;
  preview(): ToolPreview[];
  hint(): string;
}

export interface ToolHost {
  game: GameApi;
  camera: CameraHandle;
  /** Show a command failure to the player; returns true when ok. */
  report(result: CommandResult): boolean;
  toast(text: string, kind?: 'info' | 'success' | 'warning' | 'error'): void;
  /** Run one command inside its own undo group. */
  edit(label: string, fn: () => CommandResult): CommandResult;
  select(sel: Selection): void;
  getSelection(): Selection;
  /** Signal that tool options or draft state changed so the HUD can refresh. */
  changed(): void;
}

export class ToolController implements ToolHost {
  readonly select_: SelectTool;
  readonly bulldoze: SelectTool;
  readonly brush: BrushTool;
  readonly road: RoadTool;
  readonly district: DistrictTool;
  readonly build: BuildTool;
  readonly transit: TransitTool;
  readonly align: AlignTool;
  readonly points: PointsTool;
  readonly interchange: InterchangeTool;
  readonly tower: TowerTool;
  readonly multi: MultiTool;

  active: ToolId = 'select';
  /** Bumped on every option/draft change; the HUD keys its rebuilds on it. */
  version = 0;
  cursor: Vec3 | null = null;
  private selection: Selection = {};
  private listeners: (() => void)[] = [];
  private cleanups: (() => void)[] = [];
  private downAt: { x: number; y: number; button: number; id: number } | null = null;
  private gesture = false;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly game: GameApi,
    readonly camera: CameraHandle,
    private io: { toast: ToolHost['toast']; isBlocked: () => boolean },
  ) {
    this.select_ = new SelectTool(this, false);
    this.bulldoze = new SelectTool(this, true);
    this.brush = new BrushTool(this);
    this.road = new RoadTool(this);
    this.district = new DistrictTool(this);
    this.build = new BuildTool(this);
    this.transit = new TransitTool(this);
    this.align = new AlignTool(this);
    this.points = new PointsTool(this);
    this.interchange = new InterchangeTool(this);
    this.tower = new TowerTool(this);
    this.multi = new MultiTool(this);
    this.attach();
    camera.setLeftDragEnabled(true);
  }

  private tool(id: ToolId = this.active): Tool {
    switch (id) {
      case 'select': return this.select_;
      case 'bulldoze': return this.bulldoze;
      case 'road': return this.road;
      case 'district': return this.district;
      case 'build': return this.build;
      case 'transit': return this.transit;
      case 'align': return this.align;
      case 'points': return this.points;
      case 'interchange': return this.interchange;
      case 'tower': return this.tower;
      case 'multi': return this.multi;
      default: return this.brush;
    }
  }

  setTool(id: ToolId): void {
    if (id !== this.active) {
      this.endGesture();
      this.tool().cancel?.();
      this.active = id;
    }
    if (id === 'terrain' || id === 'zone' || id === 'decor') this.brush.kind = id;
    this.camera.setLeftDragEnabled(id === 'select');
    this.canvas.style.cursor = id === 'select' ? '' : 'crosshair';
    this.changed();
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  report(result: CommandResult): boolean {
    if (result && !result.ok) {
      this.io.toast(result.error, 'error');
      return false;
    }
    return true;
  }

  toast(text: string, kind?: 'info' | 'success' | 'warning' | 'error'): void {
    this.io.toast(text, kind);
  }

  edit(label: string, fn: () => CommandResult): CommandResult {
    this.game.beginUndoGroup(label);
    let result: CommandResult;
    try {
      result = fn();
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      this.game.endUndoGroup();
    }
    this.report(result);
    return result;
  }

  select(sel: Selection): void {
    this.selection = sel;
    this.changed();
  }

  getSelection(): Selection {
    return this.selection;
  }

  clearSelection(): boolean {
    if (!Object.values(this.selection).some(Boolean)) return false;
    this.select({});
    return true;
  }

  /** Drop every draft and selection (used when a new state is loaded). */
  reset(): void {
    this.gesture = false;
    for (const t of [this.road, this.district, this.build, this.brush, this.align, this.points, this.interchange, this.tower, this.multi]) t.cancel();
    this.transit.forget();
    this.cursor = null;
    this.selection = {};
    this.setTool('select');
  }

  /** Delete whatever is selected. */
  deleteSelection(): void {
    if (this.active === 'multi') return this.multi.remove();
    const s = this.selection;
    const g = this.game;
    let res: CommandResult | null = null;
    if (s.buildingId) res = this.edit('Demolish building', () => g.removeBuilding(s.buildingId!));
    else if (s.roadId) res = this.edit('Remove road', () => g.removeRoad(s.roadId!));
    else if (s.decorationId) res = this.edit('Remove decoration', () => g.removeDecoration(s.decorationId!));
    else if (s.routeId) res = this.edit('Remove route', () => g.removeTransitRoute(s.routeId!));
    else if (s.stopId) res = this.edit('Remove stop', () => g.removeTransitStop(s.stopId!));
    if (res?.ok) this.select({});
  }

  hint(): string {
    return this.tool().hint();
  }

  finish(): void {
    this.tool().finish?.();
  }

  /** Escape handling: draft, then tool, then selection. */
  escape(): boolean {
    if (this.tool().cancel?.()) return true;
    if (this.active !== 'select') {
      this.setTool('select');
      return true;
    }
    return this.clearSelection();
  }

  back(): boolean {
    return this.tool().back?.() ?? false;
  }

  rotate(dir: 1 | -1): void {
    this.tool().rotate?.(dir);
  }

  resize(dir: 1 | -1): void {
    this.tool().resize?.(dir);
  }

  update(): void {
    if (this.io.isBlocked()) {
      this.endGesture();
      return;
    }
    this.tool().tick?.(performance.now());
  }

  getPreview(): ToolPreview[] {
    try {
      return this.tool().preview();
    } catch (err) {
      console.warn('[tools] preview failed', err);
      return [];
    }
  }

  groundAt(clientX: number, clientY: number): Vec3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const ray = this.camera.screenRay(clientX - rect.left, clientY - rect.top);
    const terrain = this.game.getState().terrain;
    return raycastHeight(ray.origin, ray.dir, (x, z) => sampleHeight(terrain, x, z));
  }

  private endGesture(): void {
    if (!this.gesture) return;
    this.gesture = false;
    this.tool().up?.();
  }

  private attach(): void {
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
    ) => {
      target.addEventListener(type, fn as EventListener);
      this.cleanups.push(() => target.removeEventListener(type, fn as EventListener));
    };

    on(this.canvas, 'pointerdown', (e) => {
      // Take focus away from HUD inputs so keyboard shortcuts work again.
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (this.io.isBlocked() || e.target !== this.canvas) return;
      this.downAt = { x: e.clientX, y: e.clientY, button: e.button, id: e.pointerId };
      if (e.button !== 0) return;
      const hit = this.groundAt(e.clientX, e.clientY);
      this.cursor = hit;
      const tool = this.tool();
      if (hit && tool.down) {
        this.canvas.setPointerCapture?.(e.pointerId);
        this.gesture = tool.down(hit, e) !== false;
      }
    });

    on(this.canvas, 'pointermove', (e) => {
      if (this.io.isBlocked()) return;
      // Skip ray casting while the camera is being dragged.
      if (e.buttons & 6) return;
      this.cursor = this.groundAt(e.clientX, e.clientY);
      this.tool().move?.(this.cursor);
    });

    on(window, 'pointerup', (e) => {
      const d = this.downAt;
      if (!d || d.id !== e.pointerId || d.button !== e.button) return;
      this.downAt = null;
      const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
      if (e.button === 2) {
        if (moved < 5 && !this.io.isBlocked()) this.back();
        return;
      }
      if (e.button !== 0) return;
      if (this.gesture) {
        this.endGesture();
        return;
      }
      if (moved < 7 && e.target === this.canvas && !this.io.isBlocked()) {
        const hit = this.groundAt(e.clientX, e.clientY);
        if (hit) this.tool().click?.(hit, e);
      }
    });

    on(window, 'pointercancel', () => {
      this.downAt = null;
      this.endGesture();
    });
    on(window, 'blur', () => this.endGesture());
    on(this.canvas, 'pointerleave', () => {
      if (this.gesture) return;
      this.cursor = null;
      this.tool().move?.(null);
    });
    on(this.canvas, 'dblclick', (e) => {
      if (e.button === 0 && !this.io.isBlocked()) this.finish();
    });
    on(this.canvas, 'contextmenu', (e) => e.preventDefault());
  }

  dispose(): void {
    this.endGesture();
    this.tool().cancel?.();
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    this.listeners = [];
    this.canvas.style.cursor = '';
  }
}
