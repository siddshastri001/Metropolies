/** Shared services handed to every HUD section. */
import type { CameraHandle, GameApi, UiDependencies } from '../core/contracts';
import type { CommandResult, GameState, NotificationKind, OverlayMode } from '../core/types';
import type { ToolController } from '../tools/ToolController';

export type DashboardId = 'economy' | 'government' | 'services' | 'utilities' | 'transport' | 'stats';
export type FlyoutId = 'select' | 'terrain' | 'road' | 'zone' | 'district' | 'build' | 'services' | 'utilities' | 'transit' | 'decor' | 'overlays' | 'engineering';
export type ModalTab = 'graphics' | 'gameplay' | 'saves' | 'help' | 'newgame' | 'account';

export interface Ui {
  deps: UiDependencies;
  game: GameApi;
  camera: CameraHandle;
  tools: ToolController;
  state(): GameState;
  overlay: OverlayMode;
  underground: boolean;
  setOverlay(mode: OverlayMode): void;
  setUnderground(on: boolean): void;
  /** 0 = every level, 1..5 = one underground level. */
  undergroundLevel: number;
  setUndergroundLevel(level: number): void;
  toast(text: string, kind?: NotificationKind): void;
  /** Run one command in an undo group and toast any failure. */
  edit(label: string, fn: () => CommandResult): boolean;
  /** Toast a failed result. */
  report(result: CommandResult): boolean;
  openDashboard(id: DashboardId | null): void;
  openFlyout(id: FlyoutId | null): void;
  openModal(tab: ModalTab | null): void;
}

export const OVERLAYS: { id: OverlayMode; label: string; low: string; high: string; goodHigh: boolean }[] = [
  { id: 'none', label: 'None', low: '', high: '', goodHigh: true },
  { id: 'traffic', label: 'Traffic', low: 'Free flow', high: 'Jammed', goodHigh: false },
  { id: 'crime', label: 'Crime', low: 'Calm', high: 'High crime', goodHigh: false },
  { id: 'pollution', label: 'Pollution', low: 'Clean', high: 'Polluted', goodHigh: false },
  { id: 'noise', label: 'Noise', low: 'Quiet', high: 'Loud', goodHigh: false },
  { id: 'land_value', label: 'Land value', low: 'Low', high: 'Prime', goodHigh: true },
  { id: 'healthcare', label: 'Healthcare', low: 'Unserved', high: 'Covered', goodHigh: true },
  { id: 'education', label: 'Education', low: 'Unserved', high: 'Covered', goodHigh: true },
  { id: 'electricity', label: 'Electricity', low: 'No power', high: 'Powered', goodHigh: true },
  { id: 'water', label: 'Water', low: 'Dry', high: 'Supplied', goodHigh: true },
  { id: 'transport', label: 'Transit', low: 'None', high: 'Well linked', goodHigh: true },
  { id: 'employment', label: 'Employment', low: 'Few jobs', high: 'Job hub', goodHigh: true },
  { id: 'population', label: 'Population', low: 'Sparse', high: 'Dense', goodHigh: true },
  { id: 'elevation', label: 'Elevation', low: 'Low', high: 'High', goodHigh: true },
  { id: 'accessibility', label: 'Access', low: 'Remote', high: 'Reachable', goodHigh: true },
  { id: 'safety', label: 'Safety', low: 'At risk', high: 'Safe', goodHigh: true },
];
