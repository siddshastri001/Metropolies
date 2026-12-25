import type { RoadInfraFields, RoadRuntimeFields, SkyscraperSpec, SkyscraperMetrics, SkyscraperRuntime, InfraState } from './infra';
/**
 * METROPOLIS — shared domain types (single source of truth for persisted data).
 *
 * This file is part of the frozen core contract. Feature modules may import from it
 * but must not edit it; request contract changes through the lead.
 *
 * Coordinate system: X = east, Z = south (screen down on the minimap), Y = up (metres).
 * The world spans [-2500, +2500] on both X and Z (5 km x 5 km = 25 km²).
 */

/* ------------------------------------------------------------------ */
/* World constants                                                     */
/* ------------------------------------------------------------------ */

export const WORLD_SIZE = 5000;
export const HALF_WORLD = WORLD_SIZE / 2;
export const GRID_CELLS = 500; // 500 x 500 planning cells
export const CELL_SIZE = WORLD_SIZE / GRID_CELLS; // 10 m
export const TERRAIN_RES = 257; // height/material samples per side
export const FIELD_RES = 64; // coarse data-overlay fields per side
export const WATER_LEVEL_DEFAULT = 2;
export const SAVE_VERSION = 1;
export const MINUTES_PER_DAY = 1440;
export const DAYS_PER_MONTH = 30;
/** At 1x speed one real second advances one simulated minute. */
export const MINUTES_PER_SECOND = 1;

/* ------------------------------------------------------------------ */
/* Basic math                                                          */
/* ------------------------------------------------------------------ */

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type RGB = [number, number, number];

/* ------------------------------------------------------------------ */
/* Game modes, time, weather                                           */
/* ------------------------------------------------------------------ */

/** 'scratch' = career rules on an empty map with a small treasury: everything is built from nothing. */
export type GameMode = 'sandbox' | 'career' | 'challenge' | 'creative' | 'scenario' | 'scratch';

export type MapPreset =
  | 'flat'
  | 'rolling'
  | 'mountain'
  | 'valley'
  | 'coastal'
  | 'lakes'
  | 'archipelago'
  | 'river_delta'
  | 'forest';

export type TimeSpeed = 0 | 1 | 2 | 3 | 5 | 10;

export interface TimeState {
  /** Absolute simulated minutes since the city epoch (2026-04-01 06:00 local). */
  totalMinutes: number;
  /** Requested speed multiplier. 0 or paused means time is stopped while editing continues. */
  speed: TimeSpeed;
  paused: boolean;
  /** Day index since city founding (0-based, derived from totalMinutes). */
  day: number;
}

export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'storm' | 'fog' | 'snow' | 'heatwave';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface WeatherState {
  kind: WeatherKind;
  intensity: number; // 0..1
  temperature: number; // °C
  windX: number;
  windZ: number;
  windSpeed: number; // km/h
  cloudCover: number; // 0..1
  precipitation: number; // 0..1
  season: Season;
  /** Extra water height above terrain waterLevel caused by storms (metres). */
  floodSurge: number;
  /** Simulated minute at which the current weather spell ends. */
  untilMinute: number;
}

/* ------------------------------------------------------------------ */
/* Terrain                                                             */
/* ------------------------------------------------------------------ */

export const enum TerrainMaterial {
  Grass = 0,
  Sand = 1,
  Rock = 2,
  Soil = 3,
  Forest = 4,
  Concrete = 5,
  Snow = 6,
}

export const TERRAIN_MATERIAL_NAMES: Record<TerrainMaterial, string> = {
  [TerrainMaterial.Grass]: 'Grass',
  [TerrainMaterial.Sand]: 'Sand',
  [TerrainMaterial.Rock]: 'Rock',
  [TerrainMaterial.Soil]: 'Soil',
  [TerrainMaterial.Forest]: 'Forest floor',
  [TerrainMaterial.Concrete]: 'Concrete',
  [TerrainMaterial.Snow]: 'Snow',
};

export interface TerrainState {
  /** TERRAIN_RES x TERRAIN_RES elevation samples in metres, row-major (iz * res + ix). */
  heights: Float32Array;
  /** TERRAIN_RES x TERRAIN_RES material ids (TerrainMaterial). */
  materials: Uint8Array;
  /** Global water surface elevation in metres. */
  waterLevel: number;
  /** Bumped whenever heights/materials/waterLevel are edited. */
  revision: number;
}

export type TerrainBrushMode =
  | 'raise'
  | 'lower'
  | 'flatten'
  | 'smooth'
  | 'noise'
  | 'paint';

export interface TerrainBrushOp {
  x: number;
  z: number;
  /** Radius in metres. */
  radius: number;
  /** 0..1 strength per application. */
  strength: number;
  /** 0..1 falloff exponent / softness (1 = very soft edge). */
  falloff: number;
  mode: TerrainBrushMode;
  material?: TerrainMaterial;
  /** Target absolute height for flatten mode (metres). */
  targetHeight?: number;
}

/* ------------------------------------------------------------------ */
/* Roads                                                               */
/* ------------------------------------------------------------------ */

export type RoadCategory = 'residential' | 'medium' | 'large' | 'highway' | 'special';
export type RoadElevation = 'ground' | 'bridge' | 'tunnel';
export type RoadSurface = 'asphalt' | 'concrete' | 'cobblestone' | 'brick' | 'gravel';

export interface RoadTypeDef {
  id: string;
  name: string;
  category: RoadCategory;
  description?: string;
  laneCount: number;
  laneWidth: number; // metres per lane
  medianWidth: number; // metres (0 = none)
  sidewalkWidth: number; // metres each side (0 = none)
  hasBikeLane: boolean;
  hasParking: boolean;
  oneWay: boolean;
  speedLimit: number; // km/h
  costPerMeter: number;
  maintenancePerMeter: number; // per month
  canElevate: boolean;
  surface: RoadSurface;
  unlockPop?: number;
  sidewalkColor?: RGB;
  /** Extra features: 'bus_lane' | 'tram' | 'barrier' | 'trees' | 'pedestrian' | 'service' */
  tags?: string[];
}

export interface RoadPoint {
  x: number;
  z: number;
}

export interface Road extends RoadInfraFields, RoadRuntimeFields {
  id: string;
  typeId: string;
  /** 2..8 control points. 2 points = straight; 3+ = smooth Catmull-Rom spline. */
  points: RoadPoint[];
  closed?: boolean;
  elevation: RoadElevation;
  /** Bridge deck height above ground, or tunnel depth below ground (metres). */
  heightOffset: number;
  name?: string;
  // Optional per-road overrides of the road type:
  laneCount?: number;
  laneWidth?: number;
  medianWidth?: number;
  sidewalkWidth?: number;
  hasBikeLane?: boolean;
  hasParking?: boolean;
  oneWay?: boolean;
  speedLimit?: number;
  streetlights?: boolean;
  trees?: boolean;
  barrier?: boolean;
  toll?: boolean;
  surface?: RoadSurface;
  builtAtDay?: number;
}

export interface NewRoadSpec extends RoadInfraFields {
  typeId: string;
  points: RoadPoint[];
  elevation?: RoadElevation;
  heightOffset?: number;
  closed?: boolean;
  name?: string;
  laneCount?: number;
  laneWidth?: number;
  medianWidth?: number;
  sidewalkWidth?: number;
  hasBikeLane?: boolean;
  hasParking?: boolean;
  oneWay?: boolean;
  speedLimit?: number;
  streetlights?: boolean;
  trees?: boolean;
  barrier?: boolean;
  toll?: boolean;
  surface?: RoadSurface;
}

/* ------------------------------------------------------------------ */
/* Buildings                                                           */
/* ------------------------------------------------------------------ */

export type BuildingCategory =
  | 'residential'
  | 'commercial'
  | 'industrial'
  | 'healthcare'
  | 'education'
  | 'safety'
  | 'government'
  | 'utility'
  | 'transport'
  | 'tourism'
  | 'sports'
  | 'decorative'
  | 'special';

export type ArchitecturalStyle =
  | 'modern'
  | 'indian'
  | 'european'
  | 'american'
  | 'east_asian'
  | 'south_asian'
  | 'traditional'
  | 'contemporary'
  | 'futuristic'
  | 'industrial'
  | 'art_deco'
  | 'townhouse'
  | 'highrise';

export type BuildingRegion =
  | 'indian'
  | 'international'
  | 'european'
  | 'american'
  | 'east_asian'
  | 'south_asian'
  | 'traditional'
  | 'contemporary'
  | 'futuristic';

export type FacilityServiceKind =
  | 'health'
  | 'education'
  | 'police'
  | 'fire'
  | 'waste'
  | 'park'
  | 'tourism'
  | 'sports'
  | 'government'
  | 'transport'
  | 'research';

export type TransitFacilityKind =
  | 'bus_stop'
  | 'bus_terminal'
  | 'bus_depot'
  | 'rail_station'
  | 'freight_station'
  | 'metro_station'
  | 'metro_depot'
  | 'tram_stop'
  | 'tram_depot'
  | 'taxi_stand'
  | 'taxi_depot'
  | 'airport'
  | 'port'
  | 'cargo_port';

export interface ServiceSpec {
  kind: FacilityServiceKind;
  /** Capacity in service-specific units (beds, students, patrol units, trucks...). */
  capacity: number;
  /** Service coverage radius in metres. */
  radius: number;
  /** Baseline quality 0..100. */
  quality?: number;
}

export interface BuildingTemplate {
  id: string;
  name: string;
  category: BuildingCategory;
  /** Zone this template can grow in (auto-zoning); optional for player-placed facilities. */
  zone?: ZoneType;
  description?: string;
  width: number; // metres (X extent at rotation 0)
  depth: number; // metres (Z extent at rotation 0)
  height: number; // metres
  floors: number;
  style: ArchitecturalStyle;
  /** Hex colours: [primary facade, secondary, accent/roof]. */
  palette: string[];
  region?: BuildingRegion;
  cost: number;
  upkeep: number; // per month
  unlockPop?: number;
  housing?: number; // resident capacity
  jobs?: number; // job slots
  services?: ServiceSpec[];
  powerOutput?: number; // MW
  powerUse?: number; // MW when active
  waterOutput?: number; // m³/day
  waterUse?: number; // m³/day
  sewageCapacity?: number; // m³/day
  wasteCapacity?: number; // tonnes/day processed
  pollution?: number; // 0..100 at source
  noise?: number; // 0..100 at source
  attractiveness?: number; // tourism / leisure appeal
  hotelRooms?: number;
  transit?: TransitFacilityKind;
  modular?: boolean;
  upgradable?: boolean;
  maxLevel?: number;
  constructionDays?: number;
  tags?: string[];
}

export type BuildingStatus = 'construction' | 'active' | 'abandoned' | 'disabled';

export interface Building {
  id: string;
  templateId: string;
  name: string;
  x: number;
  z: number;
  /** Rotation around Y in radians. */
  rotation: number;
  width: number;
  depth: number;
  height: number;
  floors: number;
  style: ArchitecturalStyle;
  palette: string[];
  zone?: ZoneType;
  districtId?: string | null;
  status: BuildingStatus;
  constructionProgress: number; // 0..1
  constructionDays: number; // planned duration
  constructionCost: number;
  level: number;
  variant: number;
  customColor?: string | null;
  modules: string[]; // e.g. 'solar', 'garden', 'parking', 'rooftop'
  // Simulation / customization fields:
  occupancy: number; // residents, students, patients, prisoners depending on use
  jobsFilled: number;
  capacityOverride?: number | null;
  staffing?: number | null; // 0..1.5 desired staffing level
  serviceBudget?: number | null; // monthly operational budget override
  serviceQuality?: number; // derived 0..100
  revenue: number; // last month
  expenses: number; // last month
  profit: number; // last month
  powered: boolean;
  watered: boolean;
  roadConnected: boolean;
  landValue: number; // 0..100 derived
  createdAtMinute: number;
  lastUpgradeMinute?: number;
  /** Expansion 01: custom skyscraper design (geometry, cost and simulation derive from it). */
  skyscraper?: SkyscraperSpec;
  skyMetrics?: SkyscraperMetrics;
  /** Runtime tower simulation state, written by the municipal sim. */
  skyState?: SkyscraperRuntime;
}

export interface NewBuildingOptions {
  rotation?: number;
  districtId?: string | null;
  instant?: boolean;
  customColor?: string | null;
  variant?: number;
  modules?: string[];
}

/* ------------------------------------------------------------------ */
/* Zoning & districts                                                  */
/* ------------------------------------------------------------------ */

export interface ZoneDef {
  id: ZoneType;
  label: string;
  category: 'residential' | 'commercial' | 'industrial' | 'special';
  color: RGB;
  density: 1 | 2 | 3;
}

export type ZoneType =
  // Residential
  | 'res_low'
  | 'res_medium'
  | 'res_high'
  | 'res_luxury'
  | 'res_affordable'
  | 'res_suburban'
  | 'res_highrise'
  | 'res_mixed'
  // Commercial
  | 'com_small'
  | 'com_restaurant'
  | 'com_supermarket'
  | 'com_mall'
  | 'com_hotel'
  | 'com_office'
  | 'com_business'
  | 'com_financial'
  | 'com_entertainment'
  // Industrial
  | 'ind_general'
  | 'ind_heavy'
  | 'ind_manufacturing'
  | 'ind_warehouse'
  | 'ind_logistics'
  | 'ind_agri'
  | 'ind_hitech'
  | 'ind_research'
  // Special
  | 'spec_government'
  | 'spec_tourism'
  | 'spec_university'
  | 'spec_techpark'
  | 'spec_sports'
  | 'spec_airport'
  | 'spec_waterfront'
  | 'spec_culture';

export interface ZoneGridState {
  /** GRID_CELLS x GRID_CELLS codes. 0 = none, otherwise ZONE_INDEX[zoneId] + 1. See core/zones.ts. */
  cells: Uint8Array;
  revision: number;
}

export interface TaxRates {
  residential: number;
  commercial: number;
  industrial: number;
  income: number;
  corporate: number;
  sales: number;
  tourism: number;
  hotel: number;
  vehicle: number;
  toll: number;
  parking: number;
  transit_fare: number;
  waste: number;
  water: number;
  electricity: number;
  luxury: number;
  land: number;
}

export type TaxType = keyof TaxRates;

export interface DistrictStats {
  population: number;
  jobs: number;
  employed: number;
  businesses: number;
  buildings: number;
  averageLandValue: number;
  averageHappiness: number;
  monthlyTaxRevenue: number;
  coverage: {
    health: number;
    education: number;
    police: number;
    fire: number;
  };
}

export interface District {
  id: string;
  name: string;
  color: RGB;
  points: Vec2[]; // world-space polygon (>= 3 points)
  policies: string[];
  /** Partial overrides of city-wide TaxRates. Missing keys inherit the city rate. */
  taxOverrides: Partial<TaxRates>;
  specialEconomicZone?: boolean;
  taxHolidayUntilDay?: number;
  /** Extra incentive flags, e.g. 'housing_subsidy', 'green_industry'. */
  incentives?: string[];
  createdAtDay: number;
  stats: DistrictStats;
}

/* ------------------------------------------------------------------ */
/* Decorations                                                         */
/* ------------------------------------------------------------------ */

export type DecorationKind =
  | 'tree_oak'
  | 'tree_palm'
  | 'tree_pine'
  | 'tree_neem'
  | 'bush'
  | 'flowerbed'
  | 'fountain'
  | 'statue'
  | 'monument'
  | 'bench'
  | 'streetlight'
  | 'shelter'
  | 'bollard'
  | 'path'
  | 'playground'
  | 'sign'
  | 'barrier'
  | 'terrace_garden';

export interface Decoration {
  id: string;
  kind: DecorationKind;
  x: number;
  z: number;
  rotation: number;
  scale: number;
}

/* ------------------------------------------------------------------ */
/* Public transport                                                    */
/* ------------------------------------------------------------------ */

export type TransitMode = 'bus' | 'tram' | 'metro' | 'train' | 'taxi' | 'air' | 'ship';
export type RouteMode = 'bus' | 'tram' | 'metro' | 'train' | 'taxi';

export interface TransportStop {
  id: string;
  name: string;
  x: number;
  z: number;
  mode: TransitMode;
  roadId?: string | null;
}

export interface TransitRoute {
  id: string;
  name: string;
  mode: RouteMode;
  color: RGB;
  stopIds: string[];
  vehicleCount: number;
  fare: number;
  active: boolean;
  createdDay: number;
}

export interface TransitVehicle {
  id: string;
  routeId: string;
  mode: RouteMode;
  x: number;
  y: number;
  z: number;
  heading: number;
  passengers: number;
  capacity: number;
  speed: number;
}

export interface TransitModeStats {
  passengers: number; // last month
  revenue: number; // last month
  cost: number; // last month
  vehicles: number;
  lines: number;
  coverage: number; // 0..1
}

export interface TransportState {
  stops: TransportStop[];
  routes: TransitRoute[];
  /** Live vehicles, rebuilt by the transport simulation. */
  vehicles: TransitVehicle[];
  fares: Record<TransitMode, number>;
  stats: Record<TransitMode, TransitModeStats>;
  airportPassengers: number; // last month
  portCargo: number; // tonnes last month
  freightTons: number; // road/rail freight last month
}

/* ------------------------------------------------------------------ */
/* Traffic                                                             */
/* ------------------------------------------------------------------ */

export type VehicleKind =
  | 'car'
  | 'taxi'
  | 'bus'
  | 'tram'
  | 'metro'
  | 'train'
  | 'truck'
  | 'van'
  | 'motorcycle'
  | 'bike'
  | 'emergency';

export interface TrafficAccident {
  id: string;
  x: number;
  z: number;
  roadId: string;
  untilMinute: number;
}

export interface TrafficState {
  totalVehicles: number;
  averageSpeed: number; // km/h
  congestionIndex: number; // 0..1
  /** roadId -> 0..1 congestion value. */
  roadCongestion: Record<string, number>;
  accidents: TrafficAccident[];
}

/* ------------------------------------------------------------------ */
/* Citizens                                                            */
/* ------------------------------------------------------------------ */

export type CommuteMode = 'car' | 'bus' | 'tram' | 'metro' | 'train' | 'taxi' | 'bike' | 'walk';
export type CitizenActivity =
  | 'home'
  | 'commuting'
  | 'working'
  | 'school'
  | 'shopping'
  | 'leisure'
  | 'healthcare'
  | 'unemployed'
  | 'visiting'
  | 'tourist';

export interface Citizen {
  id: string;
  name: string;
  age: number;
  householdId: string;
  homeBuildingId: string | null;
  workBuildingId: string | null;
  schoolBuildingId: string | null;
  education: 0 | 1 | 2 | 3; // none, school, college, university
  income: number; // monthly
  savings: number;
  happiness: number; // 0..100
  employed: boolean;
  student: boolean;
  commuteMode: CommuteMode;
  carOwned: boolean;
  activity: CitizenActivity;
  needHealth: number; // 0..1 urgency
  needShopping: number; // 0..1
  needLeisure: number; // 0..1
  sick: boolean;
  tourist: boolean;
}

export interface CitizenState {
  /** Detailed individual agents (LOD 0/LOD 1). Capped for performance. */
  citizens: Citizen[];
  nextId: number;
  population: number;
  households: number;
  workforce: number;
  employed: number;
  unemployed: number;
  students: number;
  averageHappiness: number; // 0..100
  averageIncome: number;
  migrationNet: number; // last month
  tourists: number;
  ageGroups: {
    children: number;
    adults: number;
    seniors: number;
  };
}

/* ------------------------------------------------------------------ */
/* Municipal finance, taxes, government                                */
/* ------------------------------------------------------------------ */

export type DepartmentId =
  | 'finance'
  | 'public_works'
  | 'transport'
  | 'healthcare'
  | 'education'
  | 'police'
  | 'fire'
  | 'environment';

export interface DepartmentState {
  name: string;
  /** Monthly budget in ₹ (millions). */
  budget: number;
  head: string;
  /** 0..100 public satisfaction with this department. */
  satisfaction: number;
  /** 0..1 spending priority weight. */
  priority: number;
}

export interface FinancePeriod {
  income: number;
  expenses: number;
  surplus: number;
  incomeByType: Record<string, number>;
  expensesByCategory: Record<string, number>;
}

export interface FinanceHistoryPoint {
  day: number;
  funds: number;
  income: number;
  expenses: number;
  population: number;
  approval: number;
}

export interface Loan {
  id: string;
  principal: number;
  remaining: number;
  annualInterestRate: number; // e.g. 0.09
  termMonths: number;
  monthlyPayment: number;
  takenDay: number;
}

export interface FinanceState {
  funds: number; // ₹ millions
  debt: number; // ₹ millions
  loanLimit: number;
  creditRating: number; // 300..900
  current: FinancePeriod; // current month so far
  lastMonth: FinancePeriod;
  history: FinanceHistoryPoint[];
  loans: Loan[];
  totalRevenue: number;
  totalExpenses: number;
}

export interface Complaint {
  id: string;
  day: number;
  category: 'health' | 'education' | 'safety' | 'traffic' | 'utilities' | 'environment' | 'taxes' | 'other';
  text: string;
  severity: number; // 1..3
  resolved: boolean;
}

export interface ElectionState {
  nextElectionDay: number;
  lastResult: { day: number; approval: number; won: boolean } | null;
}

export interface BusinessState {
  gdp: number; // ₹ millions per month
  businessConfidence: number; // 0..100
  inflation: number; // percent
  exports: number; // ₹ millions
  imports: number; // ₹ millions
  production: number; // index 0..150
  commercialSales: number; // ₹ millions
  industrialOutput: number; // ₹ millions
  tourism: {
    visitors: number;
    hotelRooms: number;
    occupancy: number; // 0..1
    revenue: number; // ₹ millions last month
    attractions: number;
  };
  employment: {
    jobs: number;
    laborForce: number;
    employed: number;
    unemployed: number;
    unemploymentRate: number; // 0..1
    averageWage: number; // ₹ per month
  };
  demand: {
    residential: number; // 0..100
    commercial: number;
    industrial: number;
    office: number;
  };
}

export interface MunicipalState {
  taxes: TaxRates;
  finance: FinanceState;
  departments: Record<DepartmentId, DepartmentState>;
  policies: Record<string, boolean>;
  approval: number; // 0..100
  complaints: Complaint[];
  elections: ElectionState;
  business: BusinessState;
  lastTaxUpdateDay: number;
  /** Municipal sim runtime blob (active fires, battery, flood timers). Plain JSON, owned by sim/municipal. */
  runtime?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Services, utilities, environment                                    */
/* ------------------------------------------------------------------ */

export interface ServiceMetrics {
  coverage: number; // 0..1
  capacity: number;
  demand: number;
  utilization: number; // 0..1+ (demand / capacity)
  quality: number; // 0..100
  budget: number; // monthly spend ₹ millions
  staff: number;
  responseTime: number; // minutes (or days where noted)
  facilities: number;
}

export interface HealthServiceState extends ServiceMetrics {
  beds: number;
  patients: number;
  ambulances: number;
  doctors: number;
  nurses: number;
  clinics: number;
  hospitals: number;
  waitingTime: number; // minutes
}

export interface EducationServiceState extends ServiceMetrics {
  students: number;
  teachers: number;
  schools: number;
  colleges: number;
  universities: number;
  literacy: number; // 0..1
  graduatesLastMonth: number;
  researchOutput: number;
}

export interface PoliceServiceState extends ServiceMetrics {
  officers: number;
  stations: number;
  prisons: number;
  prisoners: number;
  prisonCapacity: number;
  crimeRate: number; // per 1000 residents per month
  casesSolved: number;
  patrolVehicles: number;
}

export interface FireServiceState extends ServiceMetrics {
  firefighters: number;
  stations: number;
  trucks: number;
  activeFires: number;
  firesExtinguished: number;
  rescuedLastMonth: number;
  disasterReadiness: number; // 0..1
}

export interface WasteServiceState extends ServiceMetrics {
  produced: number; // tonnes/day
  collected: number;
  recycled: number; // fraction 0..1
  landfillUsed: number;
  landfillCapacity: number;
  processingCapacity: number;
  uncollected: number;
}

export interface UtilityMetric {
  capacity: number; // max production/throughput
  produced: number; // actual
  consumed: number; // demand
  coverage: number; // 0..1 of buildings connected & served
  shortage: number; // unmet demand
  plants: number;
}

export interface UtilityState {
  power: UtilityMetric;
  water: UtilityMetric;
  sewage: UtilityMetric & { overflow: number };
  connectedBuildings: number;
  totalBuildings: number;
}

export interface ServiceState {
  health: HealthServiceState;
  education: EducationServiceState;
  police: PoliceServiceState;
  fire: FireServiceState;
  waste: WasteServiceState;
  utilities: UtilityState;
}

export interface EnvironmentFields {
  traffic: Float32Array;
  air: Float32Array;
  noise: Float32Array;
  crime: Float32Array;
  landValue: Float32Array;
  health: Float32Array;
  education: Float32Array;
  fire: Float32Array;
  power: Float32Array;
  water: Float32Array;
  transit: Float32Array;
  employment: Float32Array;
  population: Float32Array;
  safety: Float32Array;
}

export interface EnvironmentState {
  /** Aggregate indices, 0..100 (higher = better for quality indices). */
  airQuality: number;
  waterQuality: number;
  groundQuality: number;
  noiseLevel: number; // 0..100 (higher = noisier)
  greenSpace: number; // 0..100
  pollution: number; // 0..100 (higher = worse)
  fields: EnvironmentFields;
  fieldsRevision: number;
}

/* ------------------------------------------------------------------ */
/* City aggregates and milestones                                      */
/* ------------------------------------------------------------------ */

export interface CityDemand {
  residential: number; // 0..100
  commercial: number;
  industrial: number;
  office: number;
}

export interface CityStats {
  population: number;
  households: number;
  jobs: number;
  employed: number;
  unemployed: number;
  laborForce: number;
  unemploymentRate: number;
  averageHappiness: number;
  approval: number;
  landValue: number;
  airQuality: number;
  traffic: number; // 0..100 (higher = worse congestion)
  powerCoverage: number;
  waterCoverage: number;
  healthCoverage: number;
  educationCoverage: number;
  policeCoverage: number;
  fireCoverage: number;
  wasteCoverage: number;
  demand: CityDemand;
  buildings: number;
  roadsKm: number;
  tourism: number;
  gdp: number;
  funds: number;
  debt: number;
  monthlySurplus: number;
}

export type ChallengeObjectiveKind =
  | 'population'
  | 'happiness'
  | 'approval'
  | 'funds'
  | 'coverage'
  | 'traffic'
  | 'tourism'
  | 'buildings'
  | 'unemployment'
  | 'survive-days';

export interface ChallengeObjective {
  id: string;
  label: string;
  kind: ChallengeObjectiveKind;
  target: number;
  /** Optional sub-key, e.g. coverage kind ('health') or comparator 'below'. */
  key?: string;
  comparator?: 'above' | 'below';
  progress: number;
  complete: boolean;
}

export interface ScenarioState {
  id: string;
  title: string;
  description: string;
  objectives: ChallengeObjective[];
  startedDay: number;
  completed: boolean;
  failed: boolean;
}

export interface MilestonesState {
  xp: number;
  level: number;
  unlocked: string[];
  completed: Record<string, { day: number }>;
  scenario?: ScenarioState | null;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export interface GameplaySettings {
  constructionSimulation: boolean;
  sandboxInstantBuild: boolean;
  disastersEnabled: boolean;
  dayNightCycle: boolean;
  weatherEnabled: boolean;
  autoSave: boolean;
  /** 0.25..1 multiplier for detailed visual agents (vehicles/pedestrians). */
  simulationDensity: number;
  /** Maximum detailed citizen agents. */
  detailedAgentsCap: number;
  autoGrowZones: boolean;
}

/* ------------------------------------------------------------------ */
/* Revisions                                                           */
/* ------------------------------------------------------------------ */

export interface Revisions {
  terrain: number;
  roads: number;
  buildings: number;
  zones: number;
  districts: number;
  decorations: number;
  transport: number;
  environment: number;
}

/* ------------------------------------------------------------------ */
/* Root game state                                                     */
/* ------------------------------------------------------------------ */

export interface GameState {
  /** Expansion 01: interchanges and other infrastructure records (optional for old saves). */
  infra?: InfraState;
  version: number;
  seed: number;
  cityName: string;
  mode: GameMode;
  mapPreset: MapPreset;
  foundedMinute: number; // real-time Date.now() when the city was founded
  time: TimeState;
  weather: WeatherState;
  terrain: TerrainState;
  roads: Road[];
  buildings: Building[];
  districts: District[];
  zones: ZoneGridState;
  decorations: Decoration[];
  transport: TransportState;
  traffic: TrafficState;
  citizens: CitizenState;
  municipal: MunicipalState;
  services: ServiceState;
  environment: EnvironmentState;
  stats: CityStats;
  milestones: MilestonesState;
  settings: GameplaySettings;
  revisions: Revisions;
}

/* ------------------------------------------------------------------ */
/* Rendering / tool / UI contracts                                     */
/* ------------------------------------------------------------------ */

export type CameraMode =
  | 'aerial'
  | 'satellite'
  | 'street'
  | 'first_person'
  | 'third_person'
  | 'cinematic'
  | 'road_inspection';

export interface CameraState {
  mode: CameraMode;
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number; // vertical FOV in radians
  near: number;
  far: number;
}

export interface RenderVehicle {
  id: string;
  kind: VehicleKind;
  x: number;
  y: number;
  z: number;
  heading: number; // radians, rotation about Y
  color: RGB;
  length: number;
  width: number;
  height: number;
  braking?: boolean;
  nightLights?: boolean;
  /** Expansion 01 (additive, optional): true while inside a tunnel / underground structure. */
  underground?: boolean;
}

export interface RenderPedestrian {
  id: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  color: RGB;
  /** Expansion 01 (additive, optional): true while on an underground pedestrian way. */
  underground?: boolean;
}

export type OverlayMode =
  | 'none'
  | 'traffic'
  | 'crime'
  | 'pollution'
  | 'noise'
  | 'land_value'
  | 'healthcare'
  | 'education'
  | 'electricity'
  | 'water'
  | 'transport'
  | 'employment'
  | 'population'
  | 'elevation'
  | 'accessibility'
  | 'safety';

export interface Selection {
  buildingId?: string | null;
  roadId?: string | null;
  districtId?: string | null;
  decorationId?: string | null;
  stopId?: string | null;
  routeId?: string | null;
}

export type ToolPreview =
  | {
      kind: 'road';
      points: Vec2[];
      roadTypeId: string;
      elevation?: RoadElevation;
      heightOffset?: number;
      closed?: boolean;
      valid: boolean;
      color?: RGB;
    }
  | {
      kind: 'circle';
      x: number;
      z: number;
      radius: number;
      color: RGB;
      y?: number;
      innerRadius?: number;
    }
  | {
      kind: 'polygon';
      points: Vec2[];
      color: RGB;
      closed: boolean;
      valid?: boolean;
    }
  | {
      kind: 'box';
      x: number;
      z: number;
      width: number;
      depth: number;
      height: number;
      rotation: number;
      color: RGB;
      valid: boolean;
      style?: ArchitecturalStyle;
    }
  | {
      kind: 'line';
      points: Vec2[];
      color: RGB;
      dashed?: boolean;
    }
  | {
      kind: 'model';
      x: number;
      z: number;
      rotation: number;
      templateId?: string;
      decorationKind?: DecorationKind;
      scale?: number;
      valid: boolean;
    };

export interface RenderFrame {
  camera: CameraState;
  time: TimeState;
  weather: WeatherState;
  vehicles: RenderVehicle[];
  pedestrians: RenderPedestrian[];
  preview: ToolPreview[];
  overlay: OverlayMode;
  selection: Selection | null;
  hover: { x: number; z: number; y?: number } | null;
  undergroundView: boolean;
  /** Expansion 01: show only this underground level (1..5) solid; null, undefined or 0 shows all levels. */
  undergroundLevel?: number | null;
}

export interface RenderStats {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  instances: number;
  gpuMs?: number;
}

export interface PerformanceSnapshot {
  fps: number;
  frameTimeMs: number; // smoothed
  simStepMs: number;
  renderMs: number;
  cpuLoad: number | null; // percent where available
  gpuLoad: number | null;
  ramMB: number | null;
  vramMB: number | null;
  citizensSimulated: number;
  vehiclesSimulated: number;
  simulationSpeed: number;
  render: RenderStats;
}

export interface SimContext {
  /** Simulated minutes advanced this substep. */
  dtMinutes: number;
  /** Real-world seconds represented by this substep (dtMinutes * 60). */
  dtSeconds: number;
  notify: (text: string, kind?: NotificationKind) => void;
}

export type NotificationKind = 'info' | 'success' | 'warning' | 'error';

export interface NewGameOptions {
  cityName?: string;
  mapPreset?: MapPreset;
  mode?: GameMode;
  seed?: number;
  scenarioId?: string;
}

export type CommandResult =
  | { ok: true; id?: string; cost?: number; message?: string; data?: unknown }
  | { ok: false; error: string; id?: undefined; cost?: undefined; data?: undefined };

export type SettlementTier =
  | 'hamlet'
  | 'village'
  | 'town'
  | 'small_city'
  | 'city'
  | 'large_city'
  | 'metropolis'
  | 'mega_city';
