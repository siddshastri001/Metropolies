import type { InfraCommands } from './infra';
import type { EventBus } from './events';
import type { GraphicsSettings } from './settings';
import type {
  Building,
  CameraMode,
  CameraState,
  CommandResult,
  DecorationKind,
  DepartmentId,
  District,
  GameState,
  NewGameOptions,
  NewRoadSpec,
  OverlayMode,
  PerformanceSnapshot,
  RenderFrame,
  RenderStats,
  RGB,
  RouteMode,
  Selection,
  TaxType,
  TerrainBrushOp,
  TimeSpeed,
  ToolPreview,
  TransitMode,
  TransitRoute,
  TransportStop,
  Vec2,
  Vec3,
  ZoneType,
} from './types';

/* ------------------------------------------------------------------ */
/* Commands exposed to the UI / tools                                  */
/* ------------------------------------------------------------------ */

export interface GameCommands {
  // Clock & meta
  setSpeed(speed: TimeSpeed): CommandResult;
  setPaused(paused: boolean): CommandResult;
  togglePause(): void;
  setCityName(name: string): CommandResult;

  // Undo grouping (Game snapshots state at group boundaries)
  beginUndoGroup(label: string): void;
  endUndoGroup(): void;
  undo(): CommandResult;
  redo(): CommandResult;

  // Terrain
  applyTerrainBrush(op: TerrainBrushOp): CommandResult;

  // Roads
  addRoad(spec: NewRoadSpec): CommandResult;
  updateRoad(id: string, patch: Partial<NewRoadSpec>): CommandResult;
  removeRoad(id: string): CommandResult;

  // Buildings
  placeBuilding(templateId: string, x: number, z: number, rotation: number, opts?: { instant?: boolean; customColor?: string | null; districtId?: string | null; variant?: number }): CommandResult;
  removeBuilding(id: string): CommandResult;
  updateBuilding(id: string, patch: Partial<Building>): CommandResult;
  upgradeBuilding(id: string): CommandResult;
  duplicateBuilding(id: string): CommandResult;
  moveBuilding(id: string, x: number, z: number, rotation?: number): CommandResult;

  // Zoning
  paintZone(x: number, z: number, radius: number, zone: ZoneType | null): CommandResult;

  // Districts, taxes, policies, government
  createDistrict(name: string, color: RGB, points: Vec2[]): CommandResult;
  updateDistrict(id: string, patch: Partial<Pick<District, 'name' | 'color' | 'policies' | 'specialEconomicZone' | 'taxHolidayUntilDay' | 'incentives'>>): CommandResult;
  removeDistrict(id: string): CommandResult;
  setCityTax(type: TaxType, rate: number): CommandResult;
  setDistrictTax(districtId: string, type: TaxType, rate: number | null): CommandResult;
  setDistrictPolicy(districtId: string, policyId: string, enabled: boolean): CommandResult;
  togglePolicy(policyId: string): CommandResult;
  setDepartmentBudget(dept: DepartmentId, monthlyBudgetMillions: number): CommandResult;
  takeLoan(amountMillions: number): CommandResult;
  repayLoan(loanId: string, amountMillions?: number): CommandResult;

  // Public transport
  addTransitStop(x: number, z: number, mode: TransitMode, name?: string): CommandResult;
  createTransitRoute(mode: RouteMode, stopIds: string[], name?: string, color?: RGB, vehicleCount?: number): CommandResult;
  updateTransitRoute(id: string, patch: Partial<Pick<TransitRoute, 'name' | 'color' | 'vehicleCount' | 'fare' | 'active'>>): CommandResult;
  removeTransitRoute(id: string): CommandResult;
  removeTransitStop(id: string): CommandResult;
  setFare(mode: TransitMode, fare: number): CommandResult;

  // Decorations
  addDecoration(kind: DecorationKind, x: number, z: number, rotation?: number, scale?: number): CommandResult;
  addDecorations(items: { kind: DecorationKind; x: number; z: number; rotation?: number; scale?: number }[]): CommandResult;
  removeDecoration(id: string): CommandResult;

  // Persistence & settings
  saveGame(slot?: string): CommandResult;
  loadGame(slot?: string): CommandResult;
  newGame(options?: NewGameOptions): CommandResult;
  exportSave(slot?: string): string;
  importSave(json: string): CommandResult;
  applyGraphicsSettings(patch: Partial<GraphicsSettings>): CommandResult;
  updateGameplaySettings(patch: Partial<GameState['settings']>): CommandResult;

  // Extra world helpers used by UI tools
  clearAll(): CommandResult;
}

export interface GameApi extends GameCommands, InfraCommands {
  getState(): GameState;
  getPerformance(): PerformanceSnapshot;
  getGraphicsSettings(): GraphicsSettings;
  /** Real-time seconds since app start, useful for UI transitions. */
  getElapsedSeconds(): number;
}

/* ------------------------------------------------------------------ */
/* Renderer contract (implemented by src/render, exported from index)   */
/* ------------------------------------------------------------------ */

export interface RendererApi {
  readonly canvas: HTMLCanvasElement;
  readonly ready: boolean;
  /** Replace the state reference (new game/load). Forces a full GPU rebuild. */
  setState(state: GameState): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  applyGraphicsSettings(settings: GraphicsSettings): void;
  render(frame: RenderFrame): RenderStats;
  getStats(): RenderStats;
  /** CSS pixel coordinates relative to canvas top-left -> world ground point (ray/terrain intersection). */
  screenToTerrain(sx: number, sy: number): { x: number; z: number; y: number } | null;
  worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
  dispose(): void;
}

/* ------------------------------------------------------------------ */
/* Camera contract (implemented by src/render/OrbitCamera.ts)           */
/* ------------------------------------------------------------------ */

export interface CameraHandle {
  readonly mode: CameraMode;
  attach(canvas: HTMLCanvasElement): void;
  setViewport(width: number, height: number): void;
  setMode(mode: CameraMode): void;
  getState(): CameraState;
  update(dtSeconds: number): void;
  focusOn(x: number, z: number, y?: number): void;
  /** Ray from a CSS-pixel pointer position (relative to the canvas). */
  screenRay(sx: number, sy: number): { origin: Vec3; dir: Vec3 };
  /** Project world point to CSS pixels relative to the canvas. */
  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
  /** When true, left-drag orbits the camera (camera/select tools); ignored in pointer-locked walk modes. */
  setLeftDragEnabled(enabled: boolean): void;
  isPointerLocked(): boolean;
  rotate(dx: number, dy: number): void;
  panBy(dx: number, dy: number): void;
  zoomBy(delta: number): void;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/* UI contract (implemented by src/ui, exported from src/ui/index.ts)   */
/* ------------------------------------------------------------------ */

export interface UiDependencies {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  game: GameApi;
  camera: CameraHandle;
  events: EventBus;
}

export interface UiHandle {
  /** Called every animation frame (UI should throttle heavy DOM updates internally). */
  update(dtSeconds: number): void;
  getPreview(): ToolPreview[];
  getOverlay(): OverlayMode;
  getSelection(): Selection;
  getUndergroundView(): boolean;
  /** Expansion 01: which underground level (1..5) is shown; 0 = all. */
  getUndergroundLevel(): number;
  dispose(): void;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/* Module system contracts                                             */
/* ------------------------------------------------------------------ */

export interface UrbanSimulationApi {
  reset(state: GameState): void;
  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: (text: string, kind?: import('./types').NotificationKind) => void }): void;
  renderAgents(): { vehicles: import('./types').RenderVehicle[]; pedestrians: import('./types').RenderPedestrian[] };
  onStateChanged?(state: GameState): void;
}

export interface MunicipalSimulationApi {
  reset(state: GameState): void;
  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: (text: string, kind?: import('./types').NotificationKind) => void }): void;
  onStateChanged?(state: GameState): void;
}

export interface AudioApi {
  init(): Promise<void>;
  update(state: GameState, camera: CameraState, dtSeconds: number): void;
  setVolumes(master: number, music: number, sfx: number): void;
  playAlert(kind: 'click' | 'build' | 'error' | 'notify' | 'achievement'): void;
  dispose(): void;
}

export type { RenderFrame };
