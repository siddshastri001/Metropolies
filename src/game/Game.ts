import { EventBus } from '../core/events';
import type { AudioApi, CameraHandle, GameApi, RendererApi } from '../core/contracts';
import {
  GRAPHICS_PRESETS,
  applyGraphicsPreset,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
} from '../core/settings';
import {
  CELL_SIZE,
  GRID_CELLS,
  HALF_WORLD,
  MINUTES_PER_SECOND,
  SAVE_VERSION,
  type Building,
  type CommandResult,
  type DecorationKind,
  type DepartmentId,
  type District,
  type GameMode,
  type GameState,
  type NewGameOptions,
  type NewRoadSpec,
  type PerformanceSnapshot,
  type RenderStats,
  type RGB,
  type Road,
  type RouteMode,
  type TaxType,
  type TerrainBrushOp,
  type TimeSpeed,
  type TransitMode,
  type TransitRoute,
  type Vec2,
  type ZoneType,
} from '../core/types';
import { ZONE_DEFS, zoneCode, zoneDef, zoneFromCode } from '../core/zones';
import { clamp, dist2D } from '../core/geometry';
import {
  estimateRoadCost,
  getRoadType,
  nearestRoadPoint,
  validateRoadSpec,
  findRoadAt,
} from '../world/roads';
import {
  BUILDING_CATALOG,
  DECORATION_CATALOG,
  POLICY_DEFS,
  departmentExists,
  findZoneTemplate,
  getBuildingTemplate,
  getDecorationDef,
  snapToRoad,
} from './integrations';
import {
  canPlaceBuilding,
  duplicateBuildingInState,
  findBuildingAt,
  moveBuildingInState,
  recomputeBuildingRoadConnection,
  placeBuildingInState,
  removeBuildingFromState,
  upgradeBuildingInState,
} from '../world/buildings';
import {
  assignBuildingsToDistrict,
  createDistrictInState,
  recomputeDistrictStats,
  removeDistrictInState,
  updateDistrictInState,
} from '../world/districts';
import {
  AUTOSAVE_SLOT,
  deleteSaveSlot,
  exportState,
  importState,
  listSaveSlots,
  loadFromLocalStorage,
  saveToLocalStorage,
  serializeState,
} from '../world/save';
import { createTerrain, sampleHeight } from '../world/terrain';
import { UrbanSimulation } from '../sim/urban';
import { MunicipalSimulation } from '../sim/municipal';
import { createBaseState, ensureStateDefaults, startingFundsForMode, DEFAULT_CITY_NAME } from './factory';
import { buildStarterCity, prepareEmptyLand } from './starterCity';
import { planInterchange } from '../world/interchanges';
import { placeSkyscraperInState, skyscraperMetrics, updateSkyscraperInState, validateSkyscraperPlacement } from '../world/skyscrapers';
import { inspectRoadInState, repairRoadInState } from '../sim/municipal/infrastructure';
import type { InfraState, Interchange, NewInterchangeSpec, RoadInspection, SkyscraperMetrics, SkyscraperSpec } from '../core/infra';
import { GROWTH_INTERVAL_MINUTES, updateConstruction, runZoneGrowth } from './growth';

/** Expansion 01 optional road fields copied from specs onto roads. */
const INFRA_ROAD_KEYS = ['corridor', 'curve', 'elevations', 'minRadius', 'structure', 'interchangeId', 'level', 'markings', 'signals', 'signs', 'parkingLanes'] as const;

const CONSTRUCTION_FUNDS_MODES: GameMode[] = ['sandbox', 'creative'];

function err(error: string): CommandResult {
  return { ok: false, error };
}

function isUnrestricted(state: GameState): boolean {
  return state.mode === 'sandbox' || state.mode === 'creative';
}

function rounded(n: number, digits = 3): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

export class Game implements GameApi {
  readonly events = new EventBus();
  private state: GameState;
  private urban: UrbanSimulation;
  private municipal: MunicipalSimulation;
  private renderer: RendererApi | null = null;
  private camera: CameraHandle | null = null;
  private audio: AudioApi | null = null;
  private graphics: GraphicsSettings;
  private undoStack: { state: GameState; label: string }[] = [];
  private redoStack: { state: GameState; label: string }[] = [];
  private group: { state: GameState; label: string } | null = null;
  private elapsed = 0;
  private autoSaveElapsed = 0;
  private lastAutoSaveNote = '';
  private frameTimes: number[] = [];
  private fpsSamples: number[] = [];
  private smoothFrameMs = 16.7;
  private smoothSimMs = 0;
  private smoothRenderMs = 0;
  private lastRenderStats: RenderStats = { fps: 0, frameTimeMs: 16.7, drawCalls: 0, triangles: 0, instances: 0 };
  private growthClock = 0;
  private growthRng = 0x51f15e;
  private scenarioChecked = false;

  constructor(canvas: HTMLCanvasElement, options?: NewGameOptions) {
    void canvas;
    this.graphics = loadGraphicsSettings();
    const initialOptions: NewGameOptions = {
      cityName: 'Indraprastha',
      mode: 'career',
      mapPreset: 'valley',
      seed: 20260401,
      ...(options ?? {}),
    };
    this.state = createBaseState(initialOptions);
    if (this.state.mode === 'scratch') prepareEmptyLand(this.state);
    else buildStarterCity(this.state);
    this.urban = new UrbanSimulation(this.state.seed);
    this.municipal = new MunicipalSimulation(this.state.seed);
    this.resetSimulations();
    this.emitStateLoaded('new');
  }

  /* ------------------------------------------------------------------ */
  /* Wiring helpers used by main.ts                                      */
  /* ------------------------------------------------------------------ */

  attachRenderer(renderer: RendererApi): void {
    this.renderer = renderer;
    renderer.applyGraphicsSettings(this.graphics);
    renderer.setState(this.state);
  }

  attachCamera(camera: CameraHandle): void {
    this.camera = camera;
    this.focusHome();
  }

  attachAudio(audio: AudioApi): void {
    this.audio = audio;
    audio.setVolumes(this.graphics.masterVolume, this.graphics.musicVolume, this.graphics.sfxVolume);
  }

  getGraphicsSettings = (): GraphicsSettings => ({ ...this.graphics });

  getState = (): GameState => this.state;

  getElapsedSeconds(): number {
    return this.elapsed;
  }

  getRenderAgents(): { vehicles: ReturnType<UrbanSimulation['renderAgents']>['vehicles']; pedestrians: ReturnType<UrbanSimulation['renderAgents']>['pedestrians'] } {
    return this.urban.renderAgents();
  }

  recordRender(ms: number, stats: RenderStats): void {
    this.smoothRenderMs = this.smoothRenderMs * 0.85 + ms * 0.15;
    this.lastRenderStats = stats;
  }

  private resetSimulations(): void {
    try {
      this.urban.reset(this.state);
      this.municipal.reset(this.state);
    } catch (e) {
      console.error('[METROPOLIS] simulation reset failed', e);
      this.notify(`Simulation warning: ${e instanceof Error ? e.message : String(e)}`, 'warning');
    }
  }

  private emitStateLoaded(reason: 'new' | 'load' | 'import'): void {
    this.events.emit('state-loaded', { reason });
  }

  private focusHome(): void {
    if (!this.camera) return;
    const y = sampleHeight(this.state.terrain, 0, 0);
    this.camera.focusOn(0, 0, y);
  }

  private notify(text: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info'): void {
    this.events.emit('notify', { text, kind });
  }

  private makeContext() {
    return { notify: (text: string, kind?: 'info' | 'success' | 'warning' | 'error') => this.notify(text, kind) };
  }

  /* ------------------------------------------------------------------ */
  /* Frame update                                                        */
  /* ------------------------------------------------------------------ */

  tick(dtReal: number): void {
    const dt = clamp(Number.isFinite(dtReal) ? dtReal : 0, 0, 0.1);
    this.elapsed += dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 120) this.frameTimes.shift();
    this.smoothFrameMs = this.smoothFrameMs * 0.9 + dt * 1000 * 0.1;
    const fpsNow = dt > 0 ? 1 / dt : 0;
    this.fpsSamples.push(fpsNow);
    if (this.fpsSamples.length > 60) this.fpsSamples.shift();

    const state = this.state;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const speed = state.time.paused ? 0 : state.time.speed;
    let totalStep = dt * MINUTES_PER_SECOND * speed;
    let stepped = 0;
    const ctx = this.makeContext();
    if (totalStep > 0) {
      const notify = ctx.notify;
      let remaining = totalStep;
      while (remaining > 1e-7 && stepped < 20) {
        const step = Math.min(remaining, 0.5);
        state.time.totalMinutes += step;
        state.time.day = Math.floor(state.time.totalMinutes / 1440);
        const subCtx = { dtMinutes: step, dtSeconds: step * 60, notify };
        try {
          this.urban.update(state, subCtx);
          this.municipal.update(state, subCtx);
        } catch (e) {
          console.error('[METROPOLIS] simulation step failed', e);
          this.notify(`Simulation error: ${e instanceof Error ? e.message : String(e)}`, 'error');
          // Avoid a crash loop: advance to pause so the player can recover/save.
          state.time.paused = true;
          break;
        }
        remaining -= step;
        stepped++;
      }
      if (totalStep > 0) {
        updateConstruction(this.state, totalStep, ctx);
        this.growthClock += totalStep;
        if (state.settings.autoGrowZones && this.growthClock >= GROWTH_INTERVAL_MINUTES) {
          this.growthClock = 0;
          try {
            const changed = runZoneGrowth(this.state, this.growthSeed());
            if (changed > 0) state.revisions.buildings++;
          } catch (e) {
            console.error('[METROPOLIS] zone growth failed', e);
          }
        }
      }
    }
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.smoothSimMs = this.smoothSimMs * 0.85 + (t1 - t0) * 0.15;

    // Auto-save, measured in real seconds.
    if (this.state.settings.autoSave && !this.state.time.paused) {
      this.autoSaveElapsed += dt;
      if (this.autoSaveElapsed >= 120) {
        this.autoSaveElapsed = 0;
        const res = saveToLocalStorage(this.state, AUTOSAVE_SLOT);
        if (res.ok) {
          this.events.emit('autosave-done', { slot: AUTOSAVE_SLOT, bytes: res.bytes });
        } else if (this.lastAutoSaveNote !== res.error) {
          this.lastAutoSaveNote = res.error;
          this.notify(`Auto-save failed: ${res.error}`, 'warning');
        }
      }
    }
  }

  private growthSeed(): { next: () => number } {
    return {
      next: () => {
        // xorshift32, deterministic sequence across calls in this session.
        this.growthRng ^= this.growthRng << 13;
        this.growthRng ^= this.growthRng >>> 17;
        this.growthRng ^= this.growthRng << 5;
        this.growthRng >>>= 0;
        return this.growthRng / 0x100000000;
      },
    };
  }

  getPerformance = (): PerformanceSnapshot => {
    const frames = this.frameTimes;
    const sum = frames.reduce((a, b) => a + b, 0);
    const avgDt = frames.length ? sum / frames.length : 0.0167;
    const fps = avgDt > 0 ? Math.min(999, 1 / avgDt) : 0;
    let ramMB: number | null = null;
    try {
      const mem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
      if (mem?.usedJSHeapSize) ramMB = Math.round((mem.usedJSHeapSize / 1048576) * 10) / 10;
    } catch {
      /* not available */
    }
    return {
      fps: Math.round(fps * 10) / 10,
      frameTimeMs: Math.round(avgDt * 10000) / 10,
      simStepMs: Math.round(this.smoothSimMs * 100) / 100,
      renderMs: Math.round(this.smoothRenderMs * 100) / 100,
      cpuLoad: null,
      gpuLoad: null,
      ramMB,
      vramMB: null,
      citizensSimulated: this.state.citizens.citizens.length,
      vehiclesSimulated: this.state.traffic.totalVehicles,
      simulationSpeed: this.state.time.paused ? 0 : this.state.time.speed,
      render: { ...this.lastRenderStats, fps: Math.round(fps * 10) / 10, frameTimeMs: Math.round(avgDt * 10000) / 10 },
    };
  };

  /* ------------------------------------------------------------------ */
  /* Undo / redo                                                         */
  /* ------------------------------------------------------------------ */

  beginUndoGroup(label: string): void {
    if (this.group) return;
    this.group = { state: structuredClone(this.state), label };
  }

  endUndoGroup(): void {
    if (!this.group) return;
    const snapshot = this.group;
    this.group = null;
    // Only record if something actually changed (cheap reference checks on mutable roots + counts).
    if (statesLookDifferent(snapshot.state, this.state)) {
      this.undoStack.push(snapshot);
      if (this.undoStack.length > 40) this.undoStack.shift();
      this.redoStack = [];
    }
  }

  private transact(label: string, fn: () => CommandResult): CommandResult {
    const snapshot = this.group ? null : structuredClone(this.state);
    let res: CommandResult;
    try {
      res = fn();
    } catch (e) {
      console.error(`[METROPOLIS] "${label}" failed`, e);
      return err(e instanceof Error ? e.message : String(e));
    }
    if (res.ok && snapshot && !this.group) {
      this.undoStack.push({ state: snapshot, label });
      if (this.undoStack.length > 40) this.undoStack.shift();
      this.redoStack = [];
    }
    return res;
  }

  private restoreSnapshot(snapshot: GameState): void {
    this.state = structuredClone(snapshot);
    this.urban.reset(this.state);
    this.municipal.reset(this.state);
    this.renderer?.setState(this.state);
    this.growthRng = (this.state.seed ^ 0x51f15e) >>> 0 || 0x51f15e;
    this.emitStateLoaded('load');
  }

  undo(): CommandResult {
    if (this.group) this.endUndoGroup();
    const entry = this.undoStack.pop();
    if (!entry) return err('Nothing to undo.');
    this.redoStack.push({ state: structuredClone(this.state), label: entry.label });
    this.restoreSnapshot(entry.state);
    this.notify(`Undid: ${entry.label}`, 'info');
    return { ok: true, message: `Undid ${entry.label}` };
  }

  redo(): CommandResult {
    const entry = this.redoStack.pop();
    if (!entry) return err('Nothing to redo.');
    this.undoStack.push({ state: structuredClone(this.state), label: entry.label });
    this.restoreSnapshot(entry.state);
    this.notify(`Redid: ${entry.label}`, 'info');
    return { ok: true, message: `Redid ${entry.label}` };
  }

  /* ------------------------------------------------------------------ */
  /* Clock & city identity                                               */
  /* ------------------------------------------------------------------ */

  setSpeed(speed: TimeSpeed): CommandResult {
    if (![0, 1, 2, 3, 5, 10].includes(speed)) return err('Unsupported simulation speed.');
    this.state.time.speed = speed;
    if (speed > 0) this.state.time.paused = false;
    return { ok: true };
  }

  setPaused(paused: boolean): CommandResult {
    this.state.time.paused = !!paused;
    return { ok: true };
  }

  togglePause(): void {
    this.state.time.paused = !this.state.time.paused;
  }

  setCityName(name: string): CommandResult {
    const clean = name.trim().slice(0, 36);
    if (!clean) return err('City name cannot be empty.');
    this.state.cityName = clean;
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Terrain                                                             */
  /* ------------------------------------------------------------------ */

  applyTerrainBrush(op: TerrainBrushOp): CommandResult {
    if (!op || !Number.isFinite(op.x) || !Number.isFinite(op.z)) return err('Invalid brush position.');
    if (!Number.isFinite(op.radius) || op.radius <= 0) return err('Invalid brush radius.');
    if (!Number.isFinite(op.strength) || op.strength <= 0) return err('Invalid brush strength.');
    const opClamped: TerrainBrushOp = {
      ...op,
      radius: clamp(op.radius, 2, 220),
      strength: clamp(op.strength, 0.005, 1),
      falloff: clamp(op.falloff, 0, 1),
    };
    return this.transact('Sculpt terrain', () => {
      const res = applyBrush(this.state, opClamped);
      if (res <= 0) return { ok: true };
      this.state.revisions.terrain++;
      return { ok: true, data: { samples: res } };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Roads                                                               */
  /* ------------------------------------------------------------------ */

  private makeRoad(spec: NewRoadSpec): Road {
    const type = getRoadType(spec.typeId);
    const road: Road = {
      id: nextRoadId(this.state),
      typeId: type.id,
      points: spec.points.map((p) => ({ x: p.x, z: p.z })),
      closed: spec.closed,
      elevation: spec.elevation ?? 'ground',
      heightOffset: spec.heightOffset ?? (spec.elevation === 'bridge' || spec.elevation === 'tunnel' ? 9 : 0),
      name: spec.name?.trim() || `${type.name}`,
      laneCount: spec.laneCount,
      laneWidth: spec.laneWidth,
      medianWidth: spec.medianWidth,
      sidewalkWidth: spec.sidewalkWidth,
      hasBikeLane: spec.hasBikeLane,
      hasParking: spec.hasParking,
      oneWay: spec.oneWay,
      speedLimit: spec.speedLimit,
      streetlights: spec.streetlights,
      trees: spec.trees,
      barrier: spec.barrier,
      toll: spec.toll,
      surface: spec.surface,
      builtAtDay: this.state.time.day,
    };
    for (const key of INFRA_ROAD_KEYS) {
      const v = (spec as unknown as Record<string, unknown>)[key];
      if (v !== undefined) (road as unknown as Record<string, unknown>)[key] = structuredClone(v);
    }
    return road;
  }

  addRoad(spec: NewRoadSpec): CommandResult {
    return this.transact('Build road', () => {
      const validation = validateRoadSpec(spec, this.state);
      if (!validation.valid) return err(validation.error ?? 'Cannot build this road.');
      const road = this.makeRoad(spec);
      const cost = rounded(validation.cost);
      if (!isUnrestricted(this.state)) this.charge(cost);
      this.state.roads.push(road);
      this.afterRoadChange();
      return { ok: true, id: road.id, cost };
    });
  }

  updateRoad(id: string, patch: Partial<NewRoadSpec>): CommandResult {
    const road = this.state.roads.find((r) => r.id === id);
    if (!road) return err('Road not found.');
    return this.transact('Edit road', () => {
      const geometryFields: (keyof NewRoadSpec)[] = ['typeId', 'points', 'elevation', 'heightOffset', 'closed', 'laneCount', 'laneWidth', 'medianWidth', 'sidewalkWidth', 'structure', 'elevations', 'curve', 'corridor'];
      const geometryChanged = geometryFields.some((k) => k in patch && patch[k] !== undefined);
      const merged: NewRoadSpec = {
        typeId: patch.typeId ?? road.typeId,
        points: patch.points ?? road.points,
        elevation: patch.elevation ?? road.elevation,
        heightOffset: patch.heightOffset ?? road.heightOffset,
        closed: patch.closed ?? road.closed,
        name: patch.name ?? road.name,
        laneCount: 'laneCount' in patch ? patch.laneCount : road.laneCount,
        laneWidth: 'laneWidth' in patch ? patch.laneWidth : road.laneWidth,
        medianWidth: 'medianWidth' in patch ? patch.medianWidth : road.medianWidth,
        sidewalkWidth: 'sidewalkWidth' in patch ? patch.sidewalkWidth : road.sidewalkWidth,
        hasBikeLane: 'hasBikeLane' in patch ? patch.hasBikeLane : road.hasBikeLane,
        hasParking: 'hasParking' in patch ? patch.hasParking : road.hasParking,
        oneWay: 'oneWay' in patch ? patch.oneWay : road.oneWay,
        speedLimit: 'speedLimit' in patch ? patch.speedLimit : road.speedLimit,
        streetlights: 'streetlights' in patch ? patch.streetlights : road.streetlights,
        trees: 'trees' in patch ? patch.trees : road.trees,
        barrier: 'barrier' in patch ? patch.barrier : road.barrier,
        toll: 'toll' in patch ? patch.toll : road.toll,
        surface: 'surface' in patch ? patch.surface : road.surface,
      };
      for (const key of INFRA_ROAD_KEYS) {
        (merged as unknown as Record<string, unknown>)[key] = key in patch ? (patch as Record<string, unknown>)[key] : (road as unknown as Record<string, unknown>)[key];
      }
      if (merged.laneCount !== undefined && (!Number.isFinite(merged.laneCount) || merged.laneCount < 1 || merged.laneCount > 24)) return err('Lane count must be between 1 and 24.');
      if (merged.laneWidth !== undefined && (!Number.isFinite(merged.laneWidth) || merged.laneWidth < 2 || merged.laneWidth > 6)) return err('Lane width must be between 2 and 6 m.');
      if (merged.medianWidth !== undefined && (!Number.isFinite(merged.medianWidth) || merged.medianWidth < 0 || merged.medianWidth > 20)) return err('Median width must be between 0 and 20 m.');
      if (merged.sidewalkWidth !== undefined && (!Number.isFinite(merged.sidewalkWidth) || merged.sidewalkWidth < 0 || merged.sidewalkWidth > 12)) return err('Sidewalk width must be between 0 and 12 m.');
      if (merged.speedLimit !== undefined && (!Number.isFinite(merged.speedLimit) || merged.speedLimit < 5 || merged.speedLimit > 160)) return err('Speed limit must be between 5 and 160 km/h.');
      if (merged.heightOffset !== undefined && (!Number.isFinite(merged.heightOffset) || merged.heightOffset < 0 || merged.heightOffset > 60)) return err('Elevation offset must be between 0 and 60 m.');

      const oldCost = estimateRoadCost(road as unknown as NewRoadSpec, this.state.terrain);
      let newCost = oldCost;
      if (geometryChanged) {
        const val = validateRoadSpec(merged, this.state, { ignoreRoadId: id });
        if (!val.valid) return err(val.error ?? 'Invalid road change.');
        newCost = val.cost;
      }
      const delta = Math.max(0, rounded(newCost - oldCost));
      if (!isUnrestricted(this.state)) this.charge(delta);

      road.typeId = merged.typeId;
      if (patch.points) road.points = patch.points.map((p) => ({ x: p.x, z: p.z }));
      road.elevation = merged.elevation ?? 'ground';
      road.heightOffset = merged.heightOffset ?? 0;
      road.closed = merged.closed;
      road.name = merged.name;
      for (const key of ['laneCount', 'laneWidth', 'medianWidth', 'sidewalkWidth', 'hasBikeLane', 'hasParking', 'oneWay', 'speedLimit', 'streetlights', 'trees', 'barrier', 'toll', 'surface'] as const) {
        if (key in patch) (road as unknown as Record<string, unknown>)[key] = (patch as Record<string, unknown>)[key];
      }
      for (const key of INFRA_ROAD_KEYS) {
        if (key in patch) (road as unknown as Record<string, unknown>)[key] = patch[key as keyof NewRoadSpec] === undefined ? undefined : structuredClone((patch as Record<string, unknown>)[key]);
      }
      this.afterRoadChange();
      return { ok: true, id: road.id, cost: delta };
    });
  }

  removeRoad(id: string): CommandResult {
    const road = this.state.roads.find((r) => r.id === id);
    if (!road) return err('Road not found.');
    return this.transact('Demolish road', () => {
      const refund = rounded(estimateRoadCost(road as unknown as NewRoadSpec, this.state.terrain) * 0.15);
      this.state.roads = this.state.roads.filter((r) => r.id !== id);
      // Remove stops that lived on this road and clean up routes.
      const removedStopIds = new Set(this.state.transport.stops.filter((s) => s.roadId === id).map((s) => s.id));
      this.state.transport.stops = this.state.transport.stops.filter((s) => s.roadId !== id);
      this.state.transport.routes = this.state.transport.routes
        .map((r) => ({ ...r, stopIds: r.stopIds.filter((sid) => !removedStopIds.has(sid)) }))
        .filter((r) => r.stopIds.length >= 2);
      const liveRouteIds = new Set(this.state.transport.routes.map((r) => r.id));
      this.state.transport.vehicles = this.state.transport.vehicles.filter((v) => liveRouteIds.has(v.routeId));
      this.state.revisions.transport++;
      if (!isUnrestricted(this.state)) this.refund(refund);
      this.afterRoadChange();
      return { ok: true, cost: -refund };
    });
  }

  private afterRoadChange(): void {
    this.state.revisions.roads++;
    for (const b of this.state.buildings) recomputeBuildingRoadConnection(this.state, b);
    assignBuildingsToDistrict(this.state);
    this.municipal.onStateChanged?.(this.state);
  }

  /* ------------------------------------------------------------------ */
  /* Expansion 01: interchanges, structures, skyscrapers, multi-edit      */
  /* ------------------------------------------------------------------ */

  private infra(): InfraState {
    if (!this.state.infra) this.state.infra = { interchanges: [], nextInterchangeId: 1 };
    return this.state.infra;
  }

  previewInterchange(spec: NewInterchangeSpec): { ok: boolean; error?: string; cost: number; roads: number; warnings: string[] } {
    const plan = planInterchange(this.state, spec);
    return { ok: plan.ok, error: plan.error, cost: plan.cost, roads: plan.roads.length, warnings: plan.warnings };
  }

  createInterchange(spec: NewInterchangeSpec): CommandResult {
    const plan = planInterchange(this.state, spec);
    if (!plan.ok) return err(plan.error ?? 'Cannot build this interchange.');
    if (!isUnrestricted(this.state) && plan.cost > this.state.municipal.finance.funds + 1e-9) {
      return err(`Not enough funds: this interchange costs ₹${plan.cost.toFixed(1)}M.`);
    }
    return this.transact('Build interchange', () => {
      const infra = this.infra();
      const id = `ix_${infra.nextInterchangeId}`;
      const created: Road[] = [];
      for (const rs of plan.roads) {
        const withId: NewRoadSpec = { ...rs, interchangeId: id };
        const val = validateRoadSpec(withId, this.state, { interchangeId: id });
        if (!val.valid) {
          // Roll back the ramps already added so a failed build leaves nothing behind.
          const done = new Set(created.map((r) => r.id));
          this.state.roads = this.state.roads.filter((r) => !done.has(r.id));
          return err(`Interchange blocked: ${val.error ?? 'a ramp is invalid'}`);
        }
        const road = this.makeRoad(withId);
        this.state.roads.push(road);
        created.push(road);
      }
      const cost = rounded(plan.cost);
      if (!isUnrestricted(this.state)) this.charge(cost);
      const ix: Interchange = {
        id, type: spec.type, x: spec.x, z: spec.z, rotation: spec.rotation, radius: spec.radius,
        levels: Math.max(1, new Set(created.map((r) => r.level ?? 0)).size), name: spec.name?.trim() || `${spec.type.replace(/_/g, ' ')} interchange`,
        roadIds: created.map((r) => r.id), builtAtDay: this.state.time.day, cost,
      };
      infra.interchanges.push(ix);
      infra.nextInterchangeId++;
      this.afterRoadChange();
      return { ok: true, id, cost };
    });
  }

  removeInterchange(id: string): CommandResult {
    const infra = this.state.infra;
    const ix = infra?.interchanges.find((i) => i.id === id);
    if (!infra || !ix) return err('Interchange not found.');
    return this.transact('Remove interchange', () => {
      const ids = new Set(ix.roadIds);
      this.state.roads = this.state.roads.filter((r) => !ids.has(r.id));
      infra.interchanges = infra.interchanges.filter((i) => i.id !== id);
      if (!isUnrestricted(this.state)) this.refund(ix.cost * 0.25);
      this.afterRoadChange();
      return { ok: true, id };
    });
  }

  moveRoadPoint(roadId: string, index: number, x: number, z: number): CommandResult {
    const road = this.state.roads.find((r) => r.id === roadId);
    if (!road) return err('Road not found.');
    if (!Number.isInteger(index) || index < 0 || index >= road.points.length) return err('Control point not found.');
    if (!Number.isFinite(x) || !Number.isFinite(z)) return err('Invalid position.');
    const points = road.points.map((p, i) => (i === index ? { x, z } : { x: p.x, z: p.z }));
    return this.updateRoad(roadId, { points, curve: undefined });
  }

  duplicateRoad(roadId: string, offset: number): CommandResult {
    const road = this.state.roads.find((r) => r.id === roadId);
    if (!road) return err('Road not found.');
    if (!Number.isFinite(offset) || Math.abs(offset) < 1 || Math.abs(offset) > 200) return err('Offset must be between 1 and 200 m.');
    const pts = road.points;
    const shifted = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      return { x: p.x + (-dz / l) * offset, z: p.z + (dx / l) * offset };
    });
    const spec: NewRoadSpec = {
      ...(structuredClone(road) as unknown as NewRoadSpec), points: shifted, name: `${road.name ?? 'Road'} (parallel)`,
      interchangeId: undefined, level: road.level,
    };
    return this.addRoad(spec);
  }

  replaceRoad(roadId: string, patch: Partial<NewRoadSpec>): CommandResult {
    return this.updateRoad(roadId, patch);
  }

  inspectRoad(roadId: string): RoadInspection | null {
    return inspectRoadInState(this.state, roadId);
  }

  repairRoad(roadId: string): CommandResult {
    const road = this.state.roads.find((r) => r.id === roadId);
    if (!road) return err('Road not found.');
    // Price the repair first: repairRoadInState mutates the structure, so never call it unless we can pay.
    const quote = inspectRoadInState(structuredClone(this.state), roadId);
    if (!isUnrestricted(this.state) && quote && quote.repairCost > this.state.municipal.finance.funds + 1e-9) {
      return err(`Not enough funds: repair costs ₹${quote.repairCost.toFixed(2)}M.`);
    }
    return this.transact('Repair structure', () => {
      const res = repairRoadInState(this.state, roadId);
      if (!res.ok) return err(res.error ?? 'Nothing to repair.');
      if (!isUnrestricted(this.state)) {
        if (res.cost > this.state.municipal.finance.funds + 1e-9) return err(`Not enough funds: repair costs ₹${res.cost.toFixed(2)}M.`);
        this.charge(res.cost);
      }
      this.state.revisions.roads++;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id: roadId, cost: rounded(res.cost) };
    });
  }

  previewSkyscraper(spec: SkyscraperSpec, x: number, z: number, rotation: number): { ok: boolean; error?: string; cost: number; metrics: SkyscraperMetrics; warnings: string[] } {
    const metrics = skyscraperMetrics(spec);
    const v = validateSkyscraperPlacement(this.state, spec, x, z, rotation);
    return { ok: v.ok, error: v.error, cost: metrics.cost, metrics, warnings: v.warnings };
  }

  placeSkyscraper(spec: SkyscraperSpec, x: number, z: number, rotation: number): CommandResult {
    const v = validateSkyscraperPlacement(this.state, spec, x, z, rotation);
    if (!v.ok) return err(v.error ?? 'Cannot build a tower here.');
    const metrics = skyscraperMetrics(spec);
    if (!isUnrestricted(this.state) && metrics.cost > this.state.municipal.finance.funds + 1e-9) {
      return err(`Not enough funds: this tower costs ₹${metrics.cost.toFixed(1)}M.`);
    }
    return this.transact('Build skyscraper', () => {
      const instant = !!this.state.settings.sandboxInstantBuild && isUnrestricted(this.state);
      const res = placeSkyscraperInState(this.state, spec, x, z, rotation, { instant });
      if (!res.ok || !res.building) return err(res.error ?? 'Cannot build a tower here.');
      const cost = rounded(res.cost || metrics.cost);
      if (!isUnrestricted(this.state)) this.charge(cost);
      this.state.revisions.buildings++;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id: res.building.id, cost };
    });
  }

  updateSkyscraper(buildingId: string, patch: Partial<SkyscraperSpec>): CommandResult {
    const b = this.state.buildings.find((x) => x.id === buildingId);
    if (!b || !b.skyscraper) return err('Skyscraper not found.');
    return this.transact('Edit skyscraper', () => {
      const res = updateSkyscraperInState(this.state, buildingId, patch);
      if (!res.ok) return err(res.error ?? 'Cannot apply this design change.');
      if (!isUnrestricted(this.state)) {
        if (res.costDelta > this.state.municipal.finance.funds + 1e-9) return err(`Not enough funds: this change costs ₹${res.costDelta.toFixed(1)}M.`);
        this.charge(res.costDelta);
      }
      this.state.revisions.buildings++;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id: buildingId, cost: rounded(res.costDelta) };
    });
  }

  removeMany(ids: { roads?: string[]; buildings?: string[] }): CommandResult {
    const roads = ids.roads ?? [];
    const buildings = ids.buildings ?? [];
    if (!roads.length && !buildings.length) return err('Nothing selected.');
    this.beginUndoGroup('Delete selection');
    let removed = 0;
    for (const id of roads) if (this.removeRoad(id).ok) removed++;
    for (const id of buildings) if (this.removeBuilding(id).ok) removed++;
    this.endUndoGroup();
    return removed ? { ok: true, message: `Removed ${removed} item(s).` } : err('Nothing could be removed.');
  }

  moveMany(ids: { roads?: string[]; buildings?: string[] }, dx: number, dz: number): CommandResult {
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return err('Invalid offset.');
    this.beginUndoGroup('Move selection');
    let moved = 0;
    let firstError = '';
    for (const id of ids.roads ?? []) {
      const r = this.state.roads.find((x) => x.id === id);
      if (!r) continue;
      const res = this.updateRoad(id, { points: r.points.map((p) => ({ x: p.x + dx, z: p.z + dz })) });
      if (res.ok) moved++;
      else firstError ||= res.error ?? '';
    }
    for (const id of ids.buildings ?? []) {
      const b = this.state.buildings.find((x) => x.id === id);
      if (!b) continue;
      const res = this.moveBuilding(id, b.x + dx, b.z + dz);
      if (res.ok) moved++;
      else firstError ||= res.error ?? '';
    }
    this.endUndoGroup();
    return moved ? { ok: true, message: `Moved ${moved} item(s).` } : err(firstError || 'Nothing could be moved.');
  }

  /* ------------------------------------------------------------------ */
  /* Buildings                                                           */
  /* ------------------------------------------------------------------ */

  placeBuilding(
    templateId: string,
    x: number,
    z: number,
    rotation: number,
    opts?: { instant?: boolean; customColor?: string | null; districtId?: string | null; variant?: number },
  ): CommandResult {
    const tpl = getBuildingTemplate(templateId);
    if (!tpl) return err('Unknown building type.');
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(rotation)) return err('Invalid building position.');
    return this.transact(`Build ${tpl.name}`, () => {
      const check = canPlaceBuilding(this.state, tpl, x, z, rotation);
      if (!check.valid) return err(check.error ?? 'Cannot build here.');
      const unrestricted = isUnrestricted(this.state);
      const cost = rounded(tpl.cost);
      if (!unrestricted && this.state.municipal.finance.funds < cost) {
        return err(`Not enough funds — ${tpl.name} costs ₹${cost.toFixed(2)}M.`);
      }
      const instant =
        opts?.instant === true ||
        !this.state.settings.constructionSimulation ||
        (unrestricted && this.state.settings.sandboxInstantBuild);
      if (!unrestricted) this.charge(cost);
      const res = placeBuildingInState(this.state, templateId, x, z, rotation, {
        rotation,
        instant,
        customColor: opts?.customColor ?? null,
        districtId: opts?.districtId,
        variant: opts?.variant,
      });
      if (!res.ok) {
        if (!unrestricted) this.refund(cost);
        return err(res.error);
      }
      recomputeDistrictStats(this.state);
      return { ok: true, id: res.building.id, cost };
    });
  }

  removeBuilding(id: string): CommandResult {
    const b = this.state.buildings.find((x) => x.id === id);
    if (!b) return err('Building not found.');
    return this.transact(`Demolish ${b.name}`, () => {
      const refund = rounded(Math.max(0, b.constructionCost) * 0.25);
      removeBuildingFromState(this.state, id);
      if (!isUnrestricted(this.state)) this.refund(refund);
      recomputeDistrictStats(this.state);
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, cost: -refund };
    });
  }

  updateBuilding(id: string, patch: Partial<Building>): CommandResult {
    const b = this.state.buildings.find((x) => x.id === id);
    if (!b) return err('Building not found.');
    return this.transact('Edit building', () => {
      if (typeof patch.name === 'string') {
        const n = patch.name.trim().slice(0, 48);
        if (n) b.name = n;
      }
      if ('customColor' in patch) {
        const c = patch.customColor;
        if (c === null || c === undefined || c === '') b.customColor = null;
        else if (/^#[0-9a-fA-F]{6}$/.test(c)) b.customColor = c;
        else return err('Colour must be a hex value like #aabbcc.');
      }
      if (Array.isArray(patch.modules)) {
        const allowed = new Set(['solar', 'garden', 'parking', 'rooftop', 'green_roof', 'playground', 'pool', 'helipad', 'signage', 'terrace']);
        b.modules = [...new Set(patch.modules.filter((m) => typeof m === 'string' && allowed.has(m)))];
      }
      if ('capacityOverride' in patch) {
        const v = patch.capacityOverride;
        if (v === null || v === undefined) b.capacityOverride = null;
        else if (!Number.isFinite(v) || v < 0 || v > 1_000_000) return err('Capacity override must be between 0 and 1,000,000.');
        else b.capacityOverride = Math.round(v);
      }
      if ('staffing' in patch) {
        const v = patch.staffing;
        if (v === null || v === undefined) b.staffing = null;
        else if (!Number.isFinite(v)) return err('Staffing must be a number.');
        else b.staffing = clamp(v, 0.25, 1.5);
      }
      if ('serviceBudget' in patch) {
        const v = patch.serviceBudget;
        if (v === null || v === undefined) b.serviceBudget = null;
        else if (!Number.isFinite(v) || v < 0 || v > 10_000) return err('Monthly budget must be between ₹0M and ₹10,000M.');
        else b.serviceBudget = Math.round(v * 100) / 100;
      }
      this.state.revisions.buildings++;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id: b.id };
    });
  }

  upgradeBuilding(id: string): CommandResult {
    const b = this.state.buildings.find((x) => x.id === id);
    if (!b) return err('Building not found.');
    return this.transact(`Upgrade ${b.name}`, () => {
      const res = upgradeBuildingInState(this.state, id);
      if (!res.ok) return err(res.error);
      if (!isUnrestricted(this.state)) this.charge(res.cost);
      recomputeDistrictStats(this.state);
      return { ok: true, id, cost: rounded(res.cost) };
    });
  }

  duplicateBuilding(id: string): CommandResult {
    const b = this.state.buildings.find((x) => x.id === id);
    if (!b) return err('Building not found.');
    const tpl = getBuildingTemplate(b.templateId);
    if (!tpl) return err('Unknown building type.');
    return this.transact(`Duplicate ${b.name}`, () => {
      const unrestricted = isUnrestricted(this.state);
      const cost = rounded(tpl.cost);
      if (!unrestricted && this.state.municipal.finance.funds < cost) return err(`Not enough funds — a copy costs ₹${cost.toFixed(2)}M.`);
      if (!unrestricted) this.charge(cost);
      const instant = !this.state.settings.constructionSimulation || (unrestricted && this.state.settings.sandboxInstantBuild);
      const res = duplicateBuildingInState(this.state, id, { instant });
      if (!res.ok) {
        if (!unrestricted) this.refund(cost);
        return err(res.error);
      }
      recomputeDistrictStats(this.state);
      return { ok: true, id: res.building.id, cost };
    });
  }

  moveBuilding(id: string, x: number, z: number, rotation?: number): CommandResult {
    const b = this.state.buildings.find((e) => e.id === id);
    if (!b) return err('Building not found.');
    if (!Number.isFinite(x) || !Number.isFinite(z)) return err('Invalid building position.');
    return this.transact(`Move ${b.name}`, () => {
      const res = moveBuildingInState(this.state, id, x, z, rotation);
      if (!res.ok) return err(res.error);
      recomputeDistrictStats(this.state);
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Zoning                                                              */
  /* ------------------------------------------------------------------ */

  paintZone(x: number, z: number, radius: number, zone: ZoneType | null): CommandResult {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius)) return err('Invalid zone brush.');
    if (zone !== null && !ZONE_DEFS.some((d) => d.id === zone)) return err('Unknown zone type.');
    const code = zoneCode(zone);
    const r = clamp(radius, 1, 180);
    return this.transact('Paint zone', () => {
      const cells = this.state.zones.cells;
      const cx0 = Math.max(0, Math.floor((x - r + HALF_WORLD) / CELL_SIZE));
      const cx1 = Math.min(GRID_CELLS - 1, Math.floor((x + r + HALF_WORLD) / CELL_SIZE));
      const cz0 = Math.max(0, Math.floor((z - r + HALF_WORLD) / CELL_SIZE));
      const cz1 = Math.min(GRID_CELLS - 1, Math.floor((z + r + HALF_WORLD) / CELL_SIZE));
      let changed = 0;
      for (let cz = cz0; cz <= cz1; cz++) {
        const wz = -HALF_WORLD + (cz + 0.5) * CELL_SIZE;
        for (let cx = cx0; cx <= cx1; cx++) {
          const wx = -HALF_WORLD + (cx + 0.5) * CELL_SIZE;
          if (Math.hypot(wx - x, wz - z) > r) continue;
          const i = cz * GRID_CELLS + cx;
          if (cells[i] !== code) {
            cells[i] = code;
            changed++;
          }
        }
      }
      if (changed > 0) {
        this.state.zones.revision++;
        this.state.revisions.zones++;
        this.municipal.onStateChanged?.(this.state);
      }
      return { ok: true, data: { changed } };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Districts, taxes, policies, government                              */
  /* ------------------------------------------------------------------ */

  createDistrict(name: string, color: RGB, points: Vec2[]): CommandResult {
    return this.transact('Create district', () => {
      const res = createDistrictInState(this.state, name, color, points);
      if (!res.ok) return err(res.error);
      return { ok: true, id: res.district.id };
    });
  }

  updateDistrict(
    id: string,
    patch: Partial<Pick<District, 'name' | 'color' | 'policies' | 'specialEconomicZone' | 'taxHolidayUntilDay' | 'incentives'>>,
  ): CommandResult {
    const d = this.state.districts.find((x) => x.id === id);
    if (!d) return err('District not found.');
    return this.transact('Edit district', () => {
      if (patch.name !== undefined && !patch.name.trim()) return err('District name cannot be empty.');
      if (patch.color && (patch.color.length !== 3 || patch.color.some((c) => !Number.isFinite(c) || c < 0 || c > 255))) return err('Invalid district colour.');
      if (patch.policies) {
        const known = new Set(POLICY_DEFS.map((p) => p.id));
        const unknown = patch.policies.find((p) => !known.has(p));
        if (unknown) return err(`Unknown policy "${unknown}".`);
      }
      const ok = updateDistrictInState(this.state, id, patch);
      if (!ok) return err('District not found.');
      assignBuildingsToDistrict(this.state);
      recomputeDistrictStats(this.state);
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id };
    });
  }

  removeDistrict(id: string): CommandResult {
    const d = this.state.districts.find((x) => x.id === id);
    if (!d) return err('District not found.');
    return this.transact(`Remove ${d.name}`, () => {
      if (!removeDistrictInState(this.state, id)) return err('District not found.');
      recomputeDistrictStats(this.state);
      this.municipal.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  setCityTax(type: TaxType, rate: number): CommandResult {
    if (!(type in this.state.municipal.taxes)) return err('Unknown tax type.');
    if (!Number.isFinite(rate) || rate < 0 || rate > 40) return err('Tax rate must be between 0% and 40%.');
    return this.transact('Change city tax', () => {
      this.state.municipal.taxes[type] = Math.round(rate * 10) / 10;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  setDistrictTax(districtId: string, type: TaxType, rate: number | null): CommandResult {
    const d = this.state.districts.find((x) => x.id === districtId);
    if (!d) return err('District not found.');
    if (!(type in this.state.municipal.taxes)) return err('Unknown tax type.');
    if (rate !== null && (!Number.isFinite(rate) || rate < 0 || rate > 40)) return err('Tax rate must be between 0% and 40%.');
    return this.transact('Change district tax', () => {
      if (rate === null) delete d.taxOverrides[type];
      else d.taxOverrides[type] = Math.round(rate * 10) / 10;
      this.state.revisions.districts++;
      recomputeDistrictStats(this.state);
      this.municipal.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  setDistrictPolicy(districtId: string, policyId: string, enabled: boolean): CommandResult {
    const d = this.state.districts.find((x) => x.id === districtId);
    if (!d) return err('District not found.');
    if (!POLICY_DEFS.some((p) => p.id === policyId)) return err('Unknown policy.');
    return this.transact('District policy', () => {
      const set = new Set(d.policies);
      if (enabled) set.add(policyId);
      else set.delete(policyId);
      d.policies = [...set];
      this.state.revisions.districts++;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  togglePolicy(policyId: string): CommandResult {
    if (!POLICY_DEFS.some((p) => p.id === policyId)) return err('Unknown policy.');
    return this.transact('Toggle policy', () => {
      const policies = this.state.municipal.policies;
      policies[policyId] = !policies[policyId];
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, data: { active: policies[policyId] } };
    });
  }

  setDepartmentBudget(dept: DepartmentId, monthlyBudgetMillions: number): CommandResult {
    const d = this.state.municipal.departments[dept];
    if (!d) return err('Unknown department.');
    if (!Number.isFinite(monthlyBudgetMillions) || monthlyBudgetMillions < 0 || monthlyBudgetMillions > 10_000) return err('Budget must be between ₹0M and ₹10,000M per month.');
    return this.transact(`Set ${d.name} budget`, () => {
      d.budget = Math.round(monthlyBudgetMillions * 100) / 100;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  takeLoan(amountMillions: number): CommandResult {
    if (!Number.isFinite(amountMillions) || amountMillions < 1) return err('Minimum loan is ₹1M.');
    const amount = Math.round(amountMillions * 100) / 100;
    const fin = this.state.municipal.finance;
    if (fin.debt + amount > fin.loanLimit) {
      return err(`Loan limit exceeded — available headroom is ₹${Math.max(0, fin.loanLimit - fin.debt).toFixed(1)}M.`);
    }
    return this.transact('Take loan', () => {
      const annualInterestRate = 0.0825;
      const termMonths = 120;
      const r = annualInterestRate / 12;
      const monthlyPayment = Math.round(((amount * r) / (1 - Math.pow(1 + r, -termMonths))) * 1000) / 1000;
      const loan = {
        id: `loan_${Date.now().toString(36)}_${fin.loans.length + 1}`,
        principal: amount,
        remaining: amount,
        annualInterestRate,
        termMonths,
        monthlyPayment,
        takenDay: this.state.time.day,
      };
      fin.loans.push(loan);
      fin.funds = rounded(fin.funds + amount);
      fin.debt = rounded(fin.debt + amount);
      fin.creditRating = Math.max(300, fin.creditRating - Math.ceil(amount / 250));
      this.state.stats.funds = fin.funds;
      this.state.stats.debt = fin.debt;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, id: loan.id, cost: -amount, message: `Borrowed ₹${amount.toFixed(1)}M at ${(annualInterestRate * 100).toFixed(2)}%` };
    });
  }

  repayLoan(loanId: string, amountMillions?: number): CommandResult {
    const fin = this.state.municipal.finance;
    const loan = fin.loans.find((l) => l.id === loanId);
    if (!loan) return err('Loan not found.');
    const amount = amountMillions === undefined ? loan.remaining : Math.round(amountMillions * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) return err('Repayment must be positive.');
    const pay = Math.min(amount, loan.remaining);
    if (pay > fin.funds + 1e-9) return err(`Not enough funds — repayment is ₹${pay.toFixed(2)}M.`);
    return this.transact('Repay loan', () => {
      fin.funds = rounded(fin.funds - pay);
      loan.remaining = rounded(loan.remaining - pay);
      fin.debt = Math.max(0, rounded(fin.debt - pay));
      if (loan.remaining <= 0.005) fin.loans = fin.loans.filter((l) => l.id !== loanId);
      this.state.stats.funds = fin.funds;
      this.state.stats.debt = fin.debt;
      this.municipal.onStateChanged?.(this.state);
      return { ok: true, cost: pay };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Public transport                                                    */
  /* ------------------------------------------------------------------ */

  addTransitStop(x: number, z: number, mode: TransitMode, name?: string): CommandResult {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return err('Invalid stop position.');
    return this.transact('Add transit stop', () => {
      const snap = snapToRoadNear(this.state, x, z);
      if (!snap) return err('Transit stops must be placed on a road.');
      const exists = this.state.transport.stops.find((s) => s.mode === mode && s.roadId === snap.roadId && dist2D(s.x, s.z, snap.x, snap.z) < 6);
      if (exists) return { ok: true, id: exists.id, message: 'Existing stop reused.' };
      const id = `stop_${nextNumber(this.state.transport.stops.map((s) => s.id), 'stop_')}`;
      const label = name?.trim() || `${modeLabel(mode)} Stop ${this.state.transport.stops.filter((s) => s.mode === mode).length + 1}`;
      this.state.transport.stops.push({ id, name: label, x: snap.x, z: snap.z, mode, roadId: snap.roadId });
      this.state.revisions.transport++;
      return { ok: true, id };
    });
  }

  createTransitRoute(mode: RouteMode, stopIds: string[], name?: string, color?: RGB, vehicleCount?: number): CommandResult {
    if (!['bus', 'tram', 'metro', 'train', 'taxi'].includes(mode)) return err('Unsupported route mode.');
    if (!Array.isArray(stopIds) || stopIds.length < 2) return err('A transit route needs at least two stops.');
    const unique = [...new Set(stopIds)];
    if (unique.length < 2) return err('A transit route needs at least two different stops.');
    const stops = unique.map((id) => this.state.transport.stops.find((s) => s.id === id));
    if (stops.some((s) => !s)) return err('One or more stops no longer exist.');
    return this.transact('Create transit route', () => {
      const id = `route_${nextNumber(this.state.transport.routes.map((r) => r.id), 'route_')}`;
      const colorValue: RGB = color ?? MODE_COLORS[mode];
      const count = clamp(Math.round(vehicleCount ?? Math.max(1, Math.round(routeLength(this.state, unique) / 480))), 1, 40);
      const route: TransitRoute = {
        id,
        name: name?.trim() || `${modeLabel(mode)} Line ${this.state.transport.routes.filter((r) => r.mode === mode).length + 1}`,
        mode,
        color: [colorValue[0], colorValue[1], colorValue[2]],
        stopIds: unique,
        vehicleCount: count,
        fare: Math.max(0, this.state.transport.fares[mode] ?? 20),
        active: true,
        createdDay: this.state.time.day,
      };
      this.state.transport.routes.push(route);
      this.state.revisions.transport++;
      this.urban.onStateChanged?.(this.state);
      return { ok: true, id };
    });
  }

  updateTransitRoute(id: string, patch: Partial<Pick<TransitRoute, 'name' | 'color' | 'vehicleCount' | 'fare' | 'active'>>): CommandResult {
    const route = this.state.transport.routes.find((r) => r.id === id);
    if (!route) return err('Route not found.');
    return this.transact('Edit transit route', () => {
      if (patch.name !== undefined) {
        const n = patch.name.trim().slice(0, 40);
        if (n) route.name = n;
      }
      if (patch.color) route.color = [patch.color[0], patch.color[1], patch.color[2]];
      if (patch.vehicleCount !== undefined) {
        if (!Number.isFinite(patch.vehicleCount) || patch.vehicleCount < 1 || patch.vehicleCount > 60) return err('Vehicles must be between 1 and 60.');
        route.vehicleCount = Math.round(patch.vehicleCount);
      }
      if (patch.fare !== undefined) {
        if (!Number.isFinite(patch.fare) || patch.fare < 0 || patch.fare > 5000) return err('Fare must be between ₹0 and ₹5,000.');
        route.fare = Math.round(patch.fare * 10) / 10;
      }
      if (patch.active !== undefined) route.active = !!patch.active;
      this.state.revisions.transport++;
      this.urban.onStateChanged?.(this.state);
      return { ok: true, id };
    });
  }

  removeTransitRoute(id: string): CommandResult {
    const route = this.state.transport.routes.find((r) => r.id === id);
    if (!route) return err('Route not found.');
    return this.transact(`Remove ${route.name}`, () => {
      this.state.transport.routes = this.state.transport.routes.filter((r) => r.id !== id);
      this.state.transport.vehicles = this.state.transport.vehicles.filter((v) => v.routeId !== id);
      this.state.revisions.transport++;
      this.urban.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  removeTransitStop(id: string): CommandResult {
    const stop = this.state.transport.stops.find((s) => s.id === id);
    if (!stop) return err('Stop not found.');
    return this.transact(`Remove ${stop.name}`, () => {
      this.state.transport.stops = this.state.transport.stops.filter((s) => s.id !== id);
      this.state.transport.routes = this.state.transport.routes
        .map((r) => ({ ...r, stopIds: r.stopIds.filter((sid) => sid !== id) }))
        .filter((r) => r.stopIds.length >= 2);
      const live = new Set(this.state.transport.routes.map((r) => r.id));
      this.state.transport.vehicles = this.state.transport.vehicles.filter((v) => live.has(v.routeId));
      this.state.revisions.transport++;
      this.urban.onStateChanged?.(this.state);
      return { ok: true };
    });
  }

  setFare(mode: TransitMode, fare: number): CommandResult {
    if (!Number.isFinite(fare) || fare < 0 || fare > 100000) return err('Fare must be between ₹0 and ₹1,00,000.');
    return this.transact('Change fare', () => {
      this.state.transport.fares[mode] = Math.round(fare * 10) / 10;
      for (const r of this.state.transport.routes) {
        if (r.mode === mode && r.mode !== 'taxi') r.fare = this.state.transport.fares[mode];
      }
      this.state.revisions.transport++;
      return { ok: true };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Decorations                                                         */
  /* ------------------------------------------------------------------ */

  addDecoration(kind: DecorationKind, x: number, z: number, rotation = 0, scale = 1): CommandResult {
    return this.transact('Place decoration', () => {
      const def = getDecorationDef(kind);
      if (!def) return err('Unknown decoration.');
      const check = this.validateDecoration(kind, x, z, scale);
      if (!check.ok) return check;
      const cost = rounded(def.cost * clamp(scale, 0.5, 2.5));
      if (!isUnrestricted(this.state) && this.state.municipal.finance.funds < cost) return err('Not enough funds for this decoration.');
      if (!isUnrestricted(this.state) && cost > 0) this.charge(cost);
      const id = `dec_${nextNumber(this.state.decorations.map((d) => d.id), 'dec_')}`;
      this.state.decorations.push({ id, kind, x, z, rotation: Number.isFinite(rotation) ? rotation : 0, scale: clamp(scale, 0.5, 2.5) });
      this.state.revisions.decorations++;
      return { ok: true, id, cost };
    });
  }

  addDecorations(items: { kind: DecorationKind; x: number; z: number; rotation?: number; scale?: number }[]): CommandResult {
    if (!Array.isArray(items) || !items.length) return { ok: true, cost: 0 };
    return this.transact('Scatter decorations', () => {
      const accepted: { kind: DecorationKind; x: number; z: number; rotation: number; scale: number; cost: number }[] = [];
      let total = 0;
      for (const item of items.slice(0, 400)) {
        const def = getDecorationDef(item.kind);
        if (!def) continue;
        const scale = clamp(item.scale ?? 1, 0.5, 2.5);
        if (!this.validateDecoration(item.kind, item.x, item.z, scale).ok) continue;
        const cost = rounded(def.cost * scale);
        accepted.push({ kind: item.kind, x: item.x, z: item.z, rotation: item.rotation ?? 0, scale, cost });
        total += cost;
      }
      if (!accepted.length) return { ok: true, cost: 0, data: { placed: 0 } };
      const unrestricted = isUnrestricted(this.state);
      if (!unrestricted) {
        const affordable = this.state.municipal.finance.funds;
        if (total > affordable) {
          let running = 0;
          let n = 0;
          for (; n < accepted.length; n++) {
            running += accepted[n].cost;
            if (running > affordable) break;
          }
          accepted.length = Math.min(accepted.length, n);
          total = rounded(running);
        }
        if (!accepted.length) return err('Not enough funds for these decorations.');
        this.charge(rounded(total));
      }
      for (const a of accepted) {
        const id = `dec_${nextNumber(this.state.decorations.map((d) => d.id), 'dec_')}`;
        this.state.decorations.push({ id, kind: a.kind, x: a.x, z: a.z, rotation: a.rotation, scale: a.scale });
      }
      this.state.revisions.decorations++;
      return { ok: true, cost: rounded(total), data: { placed: accepted.length } };
    });
  }

  removeDecoration(id: string): CommandResult {
    const d = this.state.decorations.find((x) => x.id === id);
    if (!d) return err('Decoration not found.');
    return this.transact('Remove decoration', () => {
      this.state.decorations = this.state.decorations.filter((x) => x.id !== id);
      const def = getDecorationDef(d.kind);
      const refund = rounded((def?.cost ?? 0) * 0.4 * d.scale);
      if (!isUnrestricted(this.state) && refund > 0) this.refund(refund);
      this.state.revisions.decorations++;
      return { ok: true, cost: -refund };
    });
  }

  private validateDecoration(kind: DecorationKind, x: number, z: number, scale: number): CommandResult {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return err('Invalid position.');
    if (Math.abs(x) > HALF_WORLD - 2 || Math.abs(z) > HALF_WORLD - 2) return err('Outside the city boundary.');
    if (!Number.isFinite(scale) || scale < 0.5 || scale > 2.5) return err('Scale must be between 0.5 and 2.5.');
    const h = sampleHeight(this.state.terrain, x, z);
    if (h < this.state.terrain.waterLevel - 0.2 && kind !== 'path') return err('Cannot place decorations in water.');
    const road = findRoadAt(this.state, x, z, 0);
    if (road && kind !== 'streetlight' && kind !== 'sign' && kind !== 'bench') return err('That spot is on a road.');
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Persistence & settings                                              */
  /* ------------------------------------------------------------------ */

  saveGame(slot = 'manual'): CommandResult {
    const target = slot || 'manual';
    const res = saveToLocalStorage(this.state, target);
    if (!res.ok) return err(res.error);
    if (target !== AUTOSAVE_SLOT) {
      this.events.emit('game-saved', { slot: target });
    }
    return { ok: true, message: `Saved to ${target}`, data: { slot: target, bytes: res.bytes } };
  }

  loadGame(slot = AUTOSAVE_SLOT): CommandResult {
    const res = loadFromLocalStorage(slot);
    if (!res.ok) return err(res.error);
    let loaded: GameState;
    try {
      loaded = ensureStateDefaults(res.state);
    } catch (e) {
      return err(`Could not read save: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.adoptState(loaded, 'load');
    this.notify(
      res.fromBackup ? `Loaded "${loaded.cityName}" from backup (the main save was damaged).` : `Loaded "${loaded.cityName}".`,
      res.fromBackup ? 'warning' : 'success',
    );
    return { ok: true };
  }

  newGame(options: NewGameOptions = {}): CommandResult {
    try {
      const opts: NewGameOptions = {
        cityName: options.cityName?.trim() || DEFAULT_CITY_NAME,
        mode: options.mode ?? 'career',
        mapPreset: options.mapPreset,
        seed: options.seed ?? ((Date.now() ^ 0x4d4554) >>> 0 || 1),
        scenarioId: options.scenarioId,
      };
      const fresh = createBaseState(opts);
      if (fresh.mode === 'scratch') prepareEmptyLand(fresh);
      else buildStarterCity(fresh);
      this.adoptState(fresh, 'new');
      this.notify(
        fresh.mode === 'scratch'
          ? `${fresh.cityName} is an empty plain with ₹${fresh.municipal.finance.funds.toFixed(0)}M (₹1 billion). Build every road, plant and home yourself.`
          : `Welcome to ${fresh.cityName}! You are the new Mayor.`,
        'success',
      );
      return { ok: true };
    } catch (e) {
      console.error('[METROPOLIS] New game failed', e);
      return err(`Could not found the city: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  exportSave(slot?: string): string {
    void slot;
    return exportState(this.state);
  }

  importSave(json: string): CommandResult {
    if (typeof json !== 'string' || json.length < 20) return err('That does not look like a METROPOLIS save.');
    try {
      const loaded = ensureStateDefaults(importState(json));
      this.adoptState(loaded, 'import');
      this.notify(`Imported "${loaded.cityName}".`, 'success');
      return { ok: true };
    } catch (e) {
      return err(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private adoptState(state: GameState, reason: 'new' | 'load' | 'import'): void {
    this.state = state;
    this.undoStack = [];
    this.redoStack = [];
    this.group = null;
    this.autoSaveElapsed = 0;
    this.growthClock = 0;
    this.growthRng = ((state.seed ?? 1) ^ 0x51f15e) >>> 0 || 0x51f15e;
    this.resetSimulations();
    this.renderer?.setState(this.state);
    this.focusHome();
    this.emitStateLoaded(reason);
  }

  applyGraphicsSettings(patch: Partial<GraphicsSettings>): CommandResult {
    if (!patch || typeof patch !== 'object') return err('Invalid graphics settings.');
    let next: GraphicsSettings = { ...this.graphics };
    const hasPreset = patch.preset !== undefined && patch.preset !== 'custom';
    if (hasPreset && GRAPHICS_PRESETS.includes(patch.preset as (typeof GRAPHICS_PRESETS)[number])) {
      next = applyGraphicsPreset(patch.preset as (typeof GRAPHICS_PRESETS)[number]);
      // Re-apply default volume prefs from previous settings so a preset doesn't reset audio unexpectedly.
      next.masterVolume = this.graphics.masterVolume;
      next.musicVolume = this.graphics.musicVolume;
      next.sfxVolume = this.graphics.sfxVolume;
    }
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'preset' || value === undefined) continue;
      (next as unknown as Record<string, unknown>)[key] = value;
    }
    if (!hasPreset) {
      const onlyPreset = patch.preset === 'custom' && Object.keys(patch).length === 1;
      if (!onlyPreset) next.preset = 'custom';
    }
    next = sanitizeGraphics(next);
    const settingsChanged = JSON.stringify(next) !== JSON.stringify(this.graphics);
    this.graphics = next;
    saveGraphicsSettings(next);
    if (settingsChanged) {
      this.renderer?.applyGraphicsSettings(next);
      this.audio?.setVolumes(next.masterVolume, next.musicVolume, next.sfxVolume);
      this.events.emit('graphics-changed', { settings: next });
    }
    return { ok: true };
  }

  updateGameplaySettings(patch: Partial<GameState['settings']>): CommandResult {
    if (!patch || typeof patch !== 'object') return err('Invalid settings.');
    const s = this.state.settings;
    for (const key of ['constructionSimulation', 'sandboxInstantBuild', 'disastersEnabled', 'dayNightCycle', 'weatherEnabled', 'autoSave', 'autoGrowZones'] as const) {
      if (patch[key] !== undefined) s[key] = !!patch[key];
    }
    if (patch.simulationDensity !== undefined && Number.isFinite(patch.simulationDensity)) s.simulationDensity = clamp(patch.simulationDensity, 0.1, 1);
    if (patch.detailedAgentsCap !== undefined && Number.isFinite(patch.detailedAgentsCap)) s.detailedAgentsCap = clamp(Math.round(patch.detailedAgentsCap), 50, 2500);
    this.urban.onStateChanged?.(this.state);
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Clear city                                                          */
  /* ------------------------------------------------------------------ */

  clearAll(): CommandResult {
    return this.transact('Clear city', () => {
      const s = this.state;
      s.roads = [];
      s.buildings = [];
      s.districts = [];
      s.decorations = [];
      s.zones.cells.fill(0);
      s.zones.revision++;
      s.transport.stops = [];
      s.transport.routes = [];
      s.transport.vehicles = [];
      s.revisions.roads++;
      s.revisions.buildings++;
      s.revisions.zones++;
      s.revisions.districts++;
      s.revisions.decorations++;
      s.revisions.transport++;
      s.roads;
      this.resetSimulations();
      return { ok: true };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Finance helpers                                                     */
  /* ------------------------------------------------------------------ */

  private charge(amount: number): void {
    const amountR = rounded(Math.max(0, amount));
    if (amountR <= 0) return;
    const fin = this.state.municipal.finance;
    fin.funds = rounded(fin.funds - amountR);
    fin.totalExpenses = rounded(fin.totalExpenses + amountR);
    fin.current.expenses = rounded(fin.current.expenses + amountR);
    fin.current.expensesByCategory.capital = rounded((fin.current.expensesByCategory.capital ?? 0) + amountR);
    fin.current.surplus = rounded(fin.current.income - fin.current.expenses);
    this.state.stats.funds = fin.funds;
  }

  private refund(amount: number): void {
    const amountR = rounded(Math.max(0, amount));
    if (amountR <= 0) return;
    const fin = this.state.municipal.finance;
    fin.funds = rounded(fin.funds + amountR);
    fin.current.income = rounded(fin.current.income + amountR);
    fin.current.incomeByType.refunds = rounded((fin.current.incomeByType.refunds ?? 0) + amountR);
    fin.current.surplus = rounded(fin.current.income - fin.current.expenses);
    this.state.stats.funds = fin.funds;
  }
}

/* -------------------------------------------------------------------- */
/* Internal utilities                                                     */
/* -------------------------------------------------------------------- */

const MODE_COLORS: Record<RouteMode, RGB> = {
  bus: [232, 168, 64],
  tram: [92, 188, 132],
  metro: [92, 150, 232],
  train: [176, 116, 224],
  taxi: [240, 204, 84],
};

function modeLabel(mode: string): string {
  return mode.charAt(0).toUpperCase() + mode.slice(1);
}

function nextRoadId(state: GameState): string {
  return `road_${nextNumber(state.roads.map((r) => r.id), 'road_')}`;
}

function nextNumber(ids: string[], prefix: string): number {
  let max = 0;
  for (const id of ids) {
    if (id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length));
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
  }
  return max + 1;
}

function routeLength(state: GameState, stopIds: string[]): number {
  let n = 0;
  for (const id of stopIds) {
    const s = state.transport.stops.find((x) => x.id === id);
    if (s?.roadId) {
      const road = state.roads.find((r) => r.id === s.roadId);
      if (road) n += dist2D(s.x, s.z, road.points[0].x, road.points[0].z) * 0.02;
    }
  }
  return Math.max(600, n * 100);
}

function snapToRoadNear(state: GameState, x: number, z: number): { x: number; z: number; roadId: string } | null {
  const hit = nearestRoadPoint(state, x, z, 45);
  if (!hit) return null;
  return { x: hit.x, z: hit.z, roadId: hit.roadId };
}

function applyBrush(state: GameState, op: TerrainBrushOp): number {
  // Local import indirection keeps Game independent from world-internal revision bookkeeping.
  return applyTerrainBrushWorld(state.terrain, op);
}

import { applyTerrainBrush as applyTerrainBrushWorld } from '../world/terrain';

function statesLookDifferent(a: GameState, b: GameState): boolean {
  return (
    a.time.totalMinutes !== b.time.totalMinutes ||
    a.roads.length !== b.roads.length ||
    a.buildings.length !== b.buildings.length ||
    a.districts.length !== b.districts.length ||
    a.decorations.length !== b.decorations.length ||
    a.transport.stops.length !== b.transport.stops.length ||
    a.transport.routes.length !== b.transport.routes.length ||
    a.terrain.revision !== b.terrain.revision ||
    a.zones.revision !== b.zones.revision ||
    a.revisions.roads !== b.revisions.roads ||
    a.revisions.buildings !== b.revisions.buildings ||
    a.revisions.decorations !== b.revisions.decorations ||
    a.revisions.zones !== b.revisions.zones ||
    a.revisions.districts !== b.revisions.districts ||
    a.revisions.transport !== b.revisions.transport ||
    a.revisions.terrain !== b.revisions.terrain ||
    a.cityName !== b.cityName ||
    a.municipal.finance.funds !== b.municipal.finance.funds ||
    JSON.stringify(a.municipal.taxes) !== JSON.stringify(b.municipal.taxes) ||
    JSON.stringify(a.municipal.policies) !== JSON.stringify(b.municipal.policies) ||
    a.stats.population !== b.stats.population ||
    stateFingerprintExtras(a) !== stateFingerprintExtras(b)
  );
}

/** Catches in-place edits (e.g. inspector updates to a building or district) that don't change counts. */
function stateFingerprintExtras(s: GameState): string {
  let h = 0;
  const mix = (n: number) => {
    h = (Math.imul(h, 31) + Math.round(n * 1000)) | 0;
  };
  for (const b of s.buildings) {
    mix(b.x);
    mix(b.z);
    mix(b.height);
    mix(b.capacityOverride ?? -1);
    mix(b.staffing ?? 1);
    mix(b.serviceBudget ?? -1);
    for (const c of b.name) mix(c.charCodeAt(0));
    for (const c of b.customColor ?? '') mix(c.charCodeAt(0));
    for (const m of b.modules) for (const c of m) mix(c.charCodeAt(0));
  }
  for (const r of s.roads) {
    mix(r.points.length);
    mix((r.speedLimit ?? 0) + (r.laneCount ?? 0) * 13 + (r.oneWay ? 7 : 0));
    for (const c of r.name ?? '') mix(c.charCodeAt(0));
  }
  for (const d of s.districts) {
    for (const c of d.name) mix(c.charCodeAt(0));
    mix((d.taxOverrides.commercial ?? -1) + (d.taxOverrides.residential ?? -1) * 3 + d.policies.length * 17);
    for (const c of d.color) mix(c);
  }
  for (const t of s.transport.routes) {
    mix(t.vehicleCount + t.fare * 3 + (t.active ? 7 : 0));
    for (const c of t.name) mix(c.charCodeAt(0));
    for (const c of t.stopIds.join(',')) mix(c.charCodeAt(0));
  }
  for (const dep of Object.values(s.municipal.departments)) mix(dep.budget);
  for (const l of s.municipal.finance.loans) mix(l.remaining + l.id.length);
  return String(h);
}

function sanitizeGraphics(next: GraphicsSettings): GraphicsSettings {
  const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
  next.resolutionScale = clampNum(next.resolutionScale, 0.4, 1, 1);
  next.resolutionWidth = Math.round(clampNum(next.resolutionWidth, 640, 7680, 3840));
  next.resolutionHeight = Math.round(clampNum(next.resolutionHeight, 360, 4320, 2160));
  next.fpsLimit = [0, 20, 30, 40, 45, 60, 75, 90, 120].includes(next.fpsLimit) ? next.fpsLimit : 60;
  next.vsync = !!next.vsync;
  next.dynamicResolution = !!next.dynamicResolution;
  next.textureQuality = Math.round(clampNum(next.textureQuality, 0, 3, 2));
  next.shadowQuality = Math.round(clampNum(next.shadowQuality, 0, 3, 2));
  next.lightingQuality = Math.round(clampNum(next.lightingQuality, 0, 2, 2));
  next.reflectionQuality = Math.round(clampNum(next.reflectionQuality, 0, 2, 1));
  next.waterQuality = Math.round(clampNum(next.waterQuality, 0, 2, 2));
  next.vegetationQuality = Math.round(clampNum(next.vegetationQuality, 0, 2, 2));
  next.grassDensity = clampNum(next.grassDensity, 0, 1, 0.65);
  next.treeDensity = clampNum(next.treeDensity, 0, 1, 0.8);
  next.buildingDetail = Math.round(clampNum(next.buildingDetail, 0, 2, 2));
  next.vehicleDetail = Math.round(clampNum(next.vehicleDetail, 0, 2, 2));
  next.pedestrianDetail = Math.round(clampNum(next.pedestrianDetail, 0, 2, 1));
  next.trafficVisualDensity = clampNum(next.trafficVisualDensity, 0, 1, 0.8);
  next.viewDistance = clampNum(next.viewDistance, 600, 6000, 3200);
  next.lodDistance = clampNum(next.lodDistance, 0.4, 1.6, 1);
  next.drawDistance = clampNum(next.drawDistance, 200, 3000, 1400);
  next.renderQuality = Math.round(clampNum(next.renderQuality, 0, 2, 2));
  next.fieldOfView = clampNum(next.fieldOfView, 30, 85, 48);
  next.masterVolume = clampNum(next.masterVolume, 0, 1, 0.7);
  next.musicVolume = clampNum(next.musicVolume, 0, 1, 0.45);
  next.sfxVolume = clampNum(next.sfxVolume, 0, 1, 0.7);
  next.ambientOcclusion = !!next.ambientOcclusion;
  next.postProcessing = !!next.postProcessing;
  next.volumetricEffects = !!next.volumetricEffects;
  next.motionBlur = !!next.motionBlur;
  next.depthOfField = !!next.depthOfField;
  if (!['off', 'fxaa', 'msaa2x', 'msaa4x'].includes(next.antiAliasing)) next.antiAliasing = 'fxaa';
  if (!['windowed', 'borderless', 'fullscreen'].includes(next.fullscreenMode)) next.fullscreenMode = 'windowed';
  if (!['very_low', 'low', 'medium', 'high', 'ultra', 'custom'].includes(next.preset)) next.preset = 'custom';
  return next;
}

export { CONSTRUCTION_FUNDS_MODES, isUnrestricted, startingFundsForMode, createTerrain, listSaveSlots, deleteSaveSlot, serializeState };
