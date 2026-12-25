/**
 * EXPANSION 01 — shared contract for advanced construction & infrastructure.
 *
 * Design rule: bridges, tunnels, elevated structures, curved roads, rail/metro/tram corridors and
 * highway interchanges are ALL `Road` records (so traffic, save/load, undo, costs, rendering and
 * collision keep working). A road gains optional fields from this file:
 *   - `corridor`    what runs on it (road / rail / metro / tram / pedestrian / bicycle / utility / freight)
 *   - `curve`       how its control points were generated (spiral, circle, S, spline ...)
 *   - `elevations`  optional per-control-point deck/tunnel offsets (vertical curves, variable elevation)
 *   - `structure`   bridge / tunnel / elevated engineering spec
 *   - `condition`   runtime maintenance & inspection state (owned by municipal sim)
 *   - `interchangeId` / `level`   membership of a generated interchange and its stack level
 * Skyscrapers are `Building` records with an optional `skyscraper` spec and runtime `skyState`.
 *
 * Everything here is ADDITIVE and OPTIONAL. Old saves load unchanged.
 * Units: metres, degrees only where noted, money in ₹ millions (road per-metre costs stay in rupees).
 */
import type { RGB, RoadPoint, Vec2 } from './types';

/* ------------------------------------------------------------------ */
/* Corridors & curves                                                  */
/* ------------------------------------------------------------------ */

export type Corridor = 'road' | 'rail' | 'metro' | 'tram' | 'pedestrian' | 'bicycle' | 'utility' | 'freight' | 'water';

export const CORRIDOR_LABELS: Record<Corridor, string> = {
  road: 'Road', rail: 'Railway', metro: 'Metro', tram: 'Tramway', pedestrian: 'Pedestrian way',
  bicycle: 'Bicycle path', utility: 'Utility corridor', freight: 'Freight line', water: 'Aqueduct channel',
};

export type CurveKind = 'straight' | 'curve' | 's_curve' | 'circle' | 'spiral' | 'spline' | 'free';

/** Parameters used by `generateCurve` (src/world/curves.ts) and remembered on the road for editing. */
export interface CurveParams {
  kind: CurveKind;
  /** Start / end (straight, curve, s_curve). */
  start?: Vec2;
  end?: Vec2;
  /** Centre + radius (circle, spiral). */
  centre?: Vec2;
  radius?: number;
  /** Spiral end radius and number of turns. */
  endRadius?: number;
  turns?: number;
  /** Start angle (rad) and sweep (rad, signed) for circle arcs / spirals. */
  startAngle?: number;
  sweep?: number;
  /** Lateral bulge for 'curve' (metres, signed) and S-curve amplitude. */
  bend?: number;
  /** Free control points for spline / free. */
  controlPoints?: Vec2[];
}

/* ------------------------------------------------------------------ */
/* Structures: bridges, tunnels, elevated                              */
/* ------------------------------------------------------------------ */

export type BridgeType =
  | 'suspension' | 'cable_stayed' | 'arch' | 'beam' | 'truss' | 'cantilever' | 'box_girder'
  | 'movable' | 'bascule' | 'drawbridge' | 'pedestrian' | 'railway' | 'highway' | 'multi_level' | 'aqueduct';

export const BRIDGE_TYPES: BridgeType[] = [
  'suspension', 'cable_stayed', 'arch', 'beam', 'truss', 'cantilever', 'box_girder',
  'movable', 'bascule', 'drawbridge', 'pedestrian', 'railway', 'highway', 'multi_level', 'aqueduct',
];

export type TunnelType = 'road' | 'highway' | 'railway' | 'metro' | 'tram' | 'pedestrian' | 'freight' | 'utility' | 'service';
export const TUNNEL_TYPES: TunnelType[] = ['road', 'highway', 'railway', 'metro', 'tram', 'pedestrian', 'freight', 'utility', 'service'];

export type StructureMaterial = 'concrete' | 'steel' | 'stone' | 'timber' | 'composite' | 'brick';
export type RailingStyle = 'none' | 'steel' | 'concrete' | 'glass' | 'ornate' | 'cable';
export type VentilationKind = 'none' | 'natural' | 'mechanical' | 'jet_fans' | 'longitudinal';
export type LightingKind = 'none' | 'basic' | 'led' | 'led_adaptive';

export interface BridgeSpec {
  kind: 'bridge';
  type: BridgeType;
  /** 1..4 stacked decks (multi_level uses >= 2). */
  deckCount: number;
  /** Vertical spacing between decks (m). */
  deckSpacing: number;
  /** Distance between piers / towers along the span (m). */
  pierSpacing: number;
  pierWidth: number;
  pierDepth: number;
  /** Tower height above deck for suspension / cable-stayed (m, 0 = auto from span). */
  towerHeight: number;
  material: StructureMaterial;
  railing: RailingStyle;
  barriers: boolean;
  lights: boolean;
  sidewalks: boolean;
  bikeLanes: boolean;
  /** Railway tracks carried by the deck (0 for road bridges). */
  tracks: number;
  /** Navigable clearance under the deck (m); movable types lift/open to pass ships. */
  clearance: number;
  colour?: RGB;
  /** Free-form decoration ids: 'planters' | 'banners' | 'statues' | 'flags' | 'viewpoint'. */
  decorations: string[];
}

export interface TunnelSpec {
  kind: 'tunnel';
  type: TunnelType;
  /** Underground level: 1 = shallow (-6 m) ... 5 = deepest. Each level is 10 m lower. */
  level: number;
  /** Excavation depth below surface (m); derived from level but may be overridden. */
  depth: number;
  width: number;
  height: number;
  lanes: number;
  tracks: number;
  ventilation: VentilationKind;
  lighting: LightingKind;
  drainage: boolean;
  /** Spacing between emergency exits (m), 0 = none. */
  emergencyExitSpacing: number;
  safetyEquipment: boolean;
  wallMaterial: StructureMaterial;
  floorMaterial: 'asphalt' | 'concrete' | 'tile' | 'ballast';
  portalStyle: 'plain' | 'arched' | 'modern' | 'stone';
  colour?: RGB;
}

export interface ElevatedSpec {
  kind: 'elevated';
  /** Number of stacked elevated levels used by this road (grade-separated crossings). */
  levels: number;
  pillarSpacing: number;
  pillarWidth: number;
  material: StructureMaterial;
  lights: boolean;
  barriers: boolean;
  /** Max slope as a fraction (0.06 = 6 %). Validation uses it for ramps. */
  maxSlope: number;
  colour?: RGB;
}

export type StructureSpec = BridgeSpec | TunnelSpec | ElevatedSpec;

export type StructureStatus = 'good' | 'fair' | 'poor' | 'critical' | 'closed';

/** Runtime state; written ONLY by the municipal simulation + inspect/repair commands. */
export interface StructureCondition {
  /** 0..100 structural condition. Decays with age, load and weather; repaired by maintenance. */
  condition: number;
  status: StructureStatus;
  lastInspectionDay: number;
  inspectionDue: boolean;
  /** 0..1 current traffic load vs capacity (vehicles/h vs design capacity). */
  load: number;
  /** Design capacity in vehicles per hour (or trains per hour for rail corridors). */
  capacity: number;
  monthlyMaintenance: number; // ₹ millions per month
  /** Tunnel ops: 0..1 health of ventilation / lighting / drainage. */
  ventilationOk?: number;
  lightingOk?: number;
  drainageOk?: number;
  /** Movable bridges: currently open for navigation (blocks traffic). */
  open?: boolean;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Road additions                                                      */
/* ------------------------------------------------------------------ */

export interface RoadInfraFields {
  corridor?: Corridor;
  curve?: CurveParams;
  /** Per control point offset (m) relative to the road's base elevation; length === points.length. */
  elevations?: number[];
  /** Minimum horizontal curve radius the player asked to enforce (m); validator warns below it. */
  minRadius?: number;
  structure?: StructureSpec;
  /** Present on roads that belong to a generated interchange. */
  interchangeId?: string;
  /** Stack level inside an interchange / multi-level crossing (0 = ground). */
  level?: number;
  /** Pavement material / marking style overrides. */
  markings?: 'standard' | 'none' | 'dashed' | 'double_yellow' | 'bus_lane';
  signals?: boolean;
  signs?: boolean;
  parkingLanes?: boolean;
}

/** Runtime fields written by simulation. Kept separate so saves/undo see a single object. */
export interface RoadRuntimeFields {
  condition?: StructureCondition;
}

/* ------------------------------------------------------------------ */
/* Interchanges                                                        */
/* ------------------------------------------------------------------ */

export type InterchangeType =
  | 'cloverleaf' | 'stack' | 'four_level' | 'trumpet' | 'diamond' | 'directional' | 'turbine' | 'custom';
export const INTERCHANGE_TYPES: InterchangeType[] = ['cloverleaf', 'stack', 'four_level', 'trumpet', 'diamond', 'directional', 'turbine', 'custom'];

export interface NewInterchangeSpec {
  type: InterchangeType;
  x: number;
  z: number;
  /** Rotation of the main axis in radians. */
  rotation: number;
  /** Road type ids for the two crossing axes. */
  mainRoadTypeId: string;
  crossRoadTypeId: string;
  /** Overall footprint radius (m). */
  radius: number;
  rampLanes: number;
  rampSpeedLimit: number;
  /** Height of each stacked level above the one below (m). */
  levelHeight: number;
  /** Base elevation of the interchange's lowest level (m above ground). */
  baseElevation: number;
  /** For 'trumpet': which axis ends at the interchange; for 'custom': explicit ramp definitions. */
  customRamps?: { from: Vec2; to: Vec2; via?: Vec2[]; level?: number; lanes?: number }[];
  name?: string;
}

export interface Interchange {
  id: string;
  type: InterchangeType;
  x: number;
  z: number;
  rotation: number;
  radius: number;
  levels: number;
  name: string;
  /** All roads generated for this interchange. */
  roadIds: string[];
  builtAtDay: number;
  /** Summed construction cost at creation (₹ millions). */
  cost: number;
}

/* ------------------------------------------------------------------ */
/* Skyscrapers                                                         */
/* ------------------------------------------------------------------ */

export type SkyscraperCategory =
  | 'residential' | 'luxury_residential' | 'commercial' | 'corporate_office' | 'financial'
  | 'hotel' | 'mixed_use' | 'observation_tower' | 'futuristic' | 'supertall' | 'megatall' | 'landmark';

export const SKYSCRAPER_CATEGORIES: SkyscraperCategory[] = [
  'residential', 'luxury_residential', 'commercial', 'corporate_office', 'financial', 'hotel',
  'mixed_use', 'observation_tower', 'futuristic', 'supertall', 'megatall', 'landmark',
];

export type SkyscraperStyle = 'indian' | 'european' | 'american' | 'east_asian' | 'contemporary' | 'traditional' | 'futuristic';
export type FootprintShape = 'rectangle' | 'square' | 'l_shape' | 'u_shape' | 'circle' | 'triangle' | 'hexagon' | 'cross' | 'twisted';
export type FacadeKind = 'glass_curtain' | 'glass_stripes' | 'concrete_grid' | 'stone_cladding' | 'brick' | 'metal_panels' | 'double_skin' | 'terraced';
export type RoofKind = 'flat' | 'crown' | 'spire' | 'pyramid' | 'dome' | 'slanted' | 'stepped' | 'helipad' | 'garden' | 'lattice';

export interface SkyscraperSpec {
  category: SkyscraperCategory;
  style: SkyscraperStyle;
  /** Floors above ground (1..220) and floor height (m). */
  floors: number;
  floorHeight: number;
  basementFloors: number;
  /** Footprint at the base (m) and shape; `taper` 0..1 narrows the top (1 = needle). */
  width: number;
  depth: number;
  footprint: FootprintShape;
  taper: number;
  twist: number; // degrees top vs bottom
  podiumFloors: number;
  facade: FacadeKind;
  glassTint: RGB;
  windowDensity: number; // 0.2..1
  roof: RoofKind;
  balconies: boolean;
  entrances: number;
  colour: RGB;
  accent: RGB;
  exteriorLighting: 'none' | 'warm' | 'cool' | 'rgb' | 'facade_show';
  signs: boolean;
  /** Extra modules: 'rooftop_garden' | 'pool' | 'helipad' | 'solar' | 'observation_deck' | 'rooftop_restaurant' |
   *  'mechanical' | 'parking' | 'plaza' | 'fountain' | 'trees' | 'sky_bridge' | 'wind_turbines'. */
  extras: string[];
  /** Number of passenger elevators requested by the player (0 = auto-size). */
  elevators: number;
  stairs: number;
  parkingFloors: number;
  /** Use mix 0..1 for mixed-use towers (sums to <= 1). */
  mix?: { residential: number; office: number; retail: number; hotel: number };
  name?: string;
}

/** Computed by `skyscraperMetrics(spec)` in src/world/skyscrapers.ts and refreshed by the sim. */
export interface SkyscraperMetrics {
  height: number;
  grossArea: number;
  housing: number;
  jobs: number;
  hotelRooms: number;
  retailJobs: number;
  elevatorsNeeded: number;
  elevatorCapacityPerHour: number;
  stairsNeeded: number;
  powerMW: number;
  waterM3PerDay: number;
  sewageM3PerDay: number;
  parkingSpaces: number;
  parkingDemand: number;
  cost: number; // ₹ millions
  upkeepPerMonth: number; // ₹ millions
  /** Minimum surroundings the tower requires. */
  requires: { roadLanes: number; powerMW: number; fireStationWithinM: number; minPopulation: number; demand: number };
}

export interface SkyscraperRuntime {
  /** 0..1 each. */
  elevatorLoad: number;
  fireSafety: number;
  maintenance: number;
  accessibility: number;
  occupancyRate: number;
  parkingUse: number;
  propertyValue: number; // ₹ millions
  taxPerMonth: number; // ₹ millions
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Infrastructure state & commands                                     */
/* ------------------------------------------------------------------ */

export interface InfraState {
  interchanges: Interchange[];
  nextInterchangeId: number;
}

export interface RoadInspection {
  roadId: string;
  name: string;
  structure: 'bridge' | 'tunnel' | 'elevated' | 'surface';
  type: string;
  lengthM: number;
  ageDays: number;
  condition: StructureCondition | null;
  monthlyMaintenance: number;
  repairCost: number; // ₹ millions to restore to 100 %
}

/** Extra commands implemented by Game; GameApi extends this. All return CommandResult (ok/error/id/cost). */
export interface InfraCommands {
  /** Generate and build all roads/ramps of an interchange. One undo step. */
  createInterchange(spec: NewInterchangeSpec): import('./types').CommandResult;
  removeInterchange(id: string): import('./types').CommandResult;
  /** Dry run: validate + cost an interchange without building. */
  previewInterchange(spec: NewInterchangeSpec): { ok: boolean; error?: string; cost: number; roads: number; warnings: string[] };
  /** Move one control point of a road (drag editing) and revalidate. */
  moveRoadPoint(roadId: string, index: number, x: number, z: number): import('./types').CommandResult;
  /** Duplicate a road offset sideways by `offset` metres (parallel carriageway). */
  duplicateRoad(roadId: string, offset: number): import('./types').CommandResult;
  /** Replace a road's type / structure keeping its alignment. Charges the cost difference. */
  replaceRoad(roadId: string, patch: Partial<import('./types').NewRoadSpec>): import('./types').CommandResult;
  /** Structural inspection (marks inspected, reveals condition) and repair (charges cost, restores condition). */
  inspectRoad(roadId: string): RoadInspection | null;
  repairRoad(roadId: string): import('./types').CommandResult;
  /** Skyscraper placement & editing. Spec drives geometry, simulation and cost. */
  placeSkyscraper(spec: SkyscraperSpec, x: number, z: number, rotation: number): import('./types').CommandResult;
  updateSkyscraper(buildingId: string, patch: Partial<SkyscraperSpec>): import('./types').CommandResult;
  previewSkyscraper(spec: SkyscraperSpec, x: number, z: number, rotation: number): { ok: boolean; error?: string; cost: number; metrics: SkyscraperMetrics; warnings: string[] };
  /** Multi-select helpers: apply to many roads/buildings in one undo step. */
  removeMany(ids: { roads?: string[]; buildings?: string[] }): import('./types').CommandResult;
  moveMany(ids: { roads?: string[]; buildings?: string[] }, dx: number, dz: number): import('./types').CommandResult;
}

export type { RoadPoint };
