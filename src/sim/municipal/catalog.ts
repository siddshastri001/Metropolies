/**
 * Static definitions for the municipal simulation: taxes, policies, departments, scenarios.
 * UI imports these for labels; the simulation uses the same tables for real effects.
 */
import type {
  ChallengeObjectiveKind,
  DepartmentId,
  GameMode,
  MapPreset,
  ScenarioState,
  TaxType,
} from '../../core/types';

/* ------------------------------------------------------------------ */
/* Taxes                                                               */
/* ------------------------------------------------------------------ */

export interface TaxDef {
  type: TaxType;
  label: string;
  short: string;
  description: string;
  defaultRate: number;
  min: number;
  max: number;
  category: 'property' | 'business' | 'consumption' | 'utility';
}

export const TAX_DEFS: TaxDef[] = [
  { type: 'residential', label: 'Residential Property Tax', short: 'Home', description: 'Annual levy on the assessed value of homes, collected monthly. Raises revenue from every household but weighs on housing demand.', defaultRate: 6, min: 0, max: 30, category: 'property' },
  { type: 'commercial', label: 'Commercial Property Tax', short: 'Shops', description: 'Levy on shops, offices and hotels based on business output. High rates push businesses out and reduce confidence.', defaultRate: 8, min: 0, max: 30, category: 'business' },
  { type: 'industrial', label: 'Industrial Property Tax', short: 'Industry', description: 'Levy on factories, warehouses and industrial parks based on output.', defaultRate: 8, min: 0, max: 30, category: 'business' },
  { type: 'income', label: 'Income Tax', short: 'Income', description: 'Share of wages of employed residents. The biggest single household tax; strongly affects approval and migration.', defaultRate: 5, min: 0, max: 30, category: 'consumption' },
  { type: 'corporate', label: 'Corporate Tax', short: 'Corporate', description: 'Share of business profits. Raises confidence problems and capital flight when too high.', defaultRate: 10, min: 0, max: 40, category: 'business' },
  { type: 'sales', label: 'Sales Tax', short: 'Sales', description: 'Tax on retail spending in local shops, malls and restaurants.', defaultRate: 5, min: 0, max: 25, category: 'consumption' },
  { type: 'tourism', label: 'Tourism Tax', short: 'Tourism', description: 'Levy on visitor spending at attractions and entertainment.', defaultRate: 4, min: 0, max: 20, category: 'consumption' },
  { type: 'hotel', label: 'Hotel Occupancy Tax', short: 'Hotel', description: 'Levy on hotel room revenue.', defaultRate: 8, min: 0, max: 28, category: 'consumption' },
  { type: 'vehicle', label: 'Vehicle Tax', short: 'Vehicle', description: 'Annual levy on privately owned cars and motorcycles.', defaultRate: 3, min: 0, max: 15, category: 'consumption' },
  { type: 'toll', label: 'Toll Charges', short: 'Toll', description: 'Toll level on tolled highways and expressways, as % of the reference toll.', defaultRate: 50, min: 0, max: 150, category: 'consumption' },
  { type: 'parking', label: 'Parking Fees', short: 'Parking', description: 'Municipal parking charge level, as % of the reference tariff.', defaultRate: 40, min: 0, max: 150, category: 'consumption' },
  { type: 'transit_fare', label: 'Transit Fare Share', short: 'Fares', description: 'Share of public-transport fare revenue retained by the city treasury.', defaultRate: 60, min: 0, max: 100, category: 'utility' },
  { type: 'waste', label: 'Waste Collection Fee', short: 'Waste', description: 'Cost-recovery level of the waste collection charge (% of service cost).', defaultRate: 50, min: 0, max: 150, category: 'utility' },
  { type: 'water', label: 'Water & Sewage Charge', short: 'Water', description: 'Cost-recovery level of water and sewage tariffs (% of service cost).', defaultRate: 60, min: 0, max: 150, category: 'utility' },
  { type: 'electricity', label: 'Electricity Surcharge', short: 'Power', description: 'Municipal surcharge on electricity consumption (% of reference tariff).', defaultRate: 60, min: 0, max: 150, category: 'utility' },
  { type: 'luxury', label: 'Luxury Property Tax', short: 'Luxury', description: 'Surcharge on luxury housing and high-value property.', defaultRate: 2, min: 0, max: 20, category: 'property' },
  { type: 'land', label: 'Land Development Tax', short: 'Land', description: 'Levy on new construction value and land holdings.', defaultRate: 1.5, min: 0, max: 15, category: 'property' },
];

export const TAX_DEF_BY_TYPE: Record<TaxType, TaxDef> = Object.fromEntries(TAX_DEFS.map((d) => [d.type, d])) as Record<TaxType, TaxDef>;

export function defaultTaxRates(): Record<TaxType, number> {
  const out = {} as Record<TaxType, number>;
  for (const d of TAX_DEFS) out[d.type] = d.defaultRate;
  return out;
}

/* ------------------------------------------------------------------ */
/* Policies                                                            */
/* ------------------------------------------------------------------ */

/** Numeric modifiers applied by the simulation when a policy is enabled. All optional. */
export interface PolicyMods {
  approval?: number; // flat approval points
  happiness?: number; // flat happiness points
  powerPollutionMul?: number;
  industrialPollutionMul?: number;
  trafficPollutionMul?: number;
  recycling?: number; // +fraction of waste recycled
  healthDemandMul?: number;
  healthQuality?: number; // +quality points
  educationQuality?: number;
  literacyBoost?: number; // +target literacy
  crimeMul?: number;
  fireRiskMul?: number;
  resDemand?: number; // +demand points
  comDemand?: number;
  indDemand?: number;
  officeDemand?: number;
  businessConfidence?: number;
  tourismMul?: number;
  trafficMul?: number;
  noiseMul?: number;
  landValue?: number;
  waterDemandMul?: number;
  powerDemandMul?: number;
  transitRevenueMul?: number;
  tollRevenueMul?: number;
  carTaxMul?: number;
}

export interface PolicyDef {
  id: string;
  label: string;
  description: string;
  monthlyCost: number; // ₹ millions per month at ~3,000 residents (scales with sqrt(pop))
  category: 'tax' | 'housing' | 'environment' | 'transport' | 'health' | 'education' | 'safety';
  effects: string;
  mods?: PolicyMods;
}

export const POLICY_DEFS: PolicyDef[] = [
  { id: 'green_energy', label: 'Green Energy Mandate', description: 'Subsidises renewable generation and efficiency retrofits.', monthlyCost: 0.45, category: 'environment', effects: '−30% power-plant pollution, +1 approval, −5% power demand.', mods: { powerPollutionMul: 0.7, approval: 1, powerDemandMul: 0.95 } },
  { id: 'recycling_program', label: 'Recycling Programme', description: 'Door-to-door segregation and recycling centres.', monthlyCost: 0.3, category: 'environment', effects: '+25% of waste recycled, smaller landfill growth, +1 approval.', mods: { recycling: 0.25, approval: 1 } },
  { id: 'free_clinics', label: 'Free Public Clinics', description: 'Free primary care at all public clinics.', monthlyCost: 0.6, category: 'health', effects: '+12 health quality, +10% health demand, +2 approval.', mods: { healthQuality: 12, healthDemandMul: 1.1, approval: 2 } },
  { id: 'school_meals', label: 'School Meals Scheme', description: 'Free midday meals in public schools.', monthlyCost: 0.4, category: 'education', effects: '+8 education quality, +6% literacy target, +1 happiness, +1.5 approval.', mods: { educationQuality: 8, literacyBoost: 0.06, happiness: 1, approval: 1.5 } },
  { id: 'public_transport_subsidy', label: 'Public Transport Subsidy', description: 'Subsidised fares to pull commuters out of cars.', monthlyCost: 0.5, category: 'transport', effects: '−8% traffic, −50% fare revenue, +1.5 approval.', mods: { trafficMul: 0.92, transitRevenueMul: 0.5, approval: 1.5 } },
  { id: 'affordable_housing_act', label: 'Affordable Housing Act', description: 'Density bonuses and rent control for low-income housing.', monthlyCost: 0.35, category: 'housing', effects: '+8 residential demand, −2 land value, +1 approval.', mods: { resDemand: 8, landValue: -2, approval: 1 } },
  { id: 'smoke_free_city', label: 'Smoke-Free City', description: 'Bans smoking in public places and enforces emission checks.', monthlyCost: 0.15, category: 'health', effects: '−7% health demand, −10% traffic pollution, +0.5 approval.', mods: { healthDemandMul: 0.93, trafficPollutionMul: 0.9, approval: 0.5 } },
  { id: 'industrial_pollution_control', label: 'Industrial Pollution Control', description: 'Mandatory scrubbers and effluent treatment.', monthlyCost: 0.55, category: 'environment', effects: '−35% industrial pollution, −5 industrial demand, −2 business confidence.', mods: { industrialPollutionMul: 0.65, indDemand: -5, businessConfidence: -2 } },
  { id: 'nightlife_regulation', label: 'Nightlife Regulation', description: 'Curfews and licensing for bars and clubs.', monthlyCost: 0.1, category: 'safety', effects: '−20% noise, −8% crime, −8% tourism.', mods: { noiseMul: 0.8, crimeMul: 0.92, tourismMul: 0.92, comDemand: -2 } },
  { id: 'congestion_charge', label: 'Congestion Charge', description: 'Charges vehicles entering the busiest districts.', monthlyCost: 0.25, category: 'transport', effects: '−20% traffic, +toll revenue, −1 approval.', mods: { trafficMul: 0.8, tollRevenueMul: 1.5, approval: -1 } },
  { id: 'business_incubator', label: 'Business Incubator Programme', description: 'Seed funding, shared offices and tax help for start-ups.', monthlyCost: 0.5, category: 'tax', effects: '+6 commercial demand, +4 office demand, +5 business confidence.', mods: { comDemand: 6, officeDemand: 4, businessConfidence: 5 } },
  { id: 'water_conservation', label: 'Water Conservation Drive', description: 'Rainwater harvesting and leak detection.', monthlyCost: 0.2, category: 'environment', effects: '−15% water demand, +0.5 approval.', mods: { waterDemandMul: 0.85, approval: 0.5 } },
  { id: 'tourism_promotion', label: 'Tourism Promotion Campaign', description: 'National and international marketing of the city.', monthlyCost: 0.4, category: 'tax', effects: '+30% tourism, +2 commercial demand.', mods: { tourismMul: 1.3, comDemand: 2 } },
  { id: 'neighborhood_watch', label: 'Neighbourhood Watch', description: 'Community policing and street lighting upgrades.', monthlyCost: 0.2, category: 'safety', effects: '−15% crime, +0.5 approval.', mods: { crimeMul: 0.85, approval: 0.5 } },
  { id: 'fire_safety_code', label: 'Fire Safety Code', description: 'Strict inspections and sprinkler mandates.', monthlyCost: 0.2, category: 'safety', effects: '−35% fire risk, −1 business confidence.', mods: { fireRiskMul: 0.65, businessConfidence: -1 } },
  { id: 'vehicle_tax_relief', label: 'Green Vehicle Incentive', description: 'Rebates for electric and shared vehicles.', monthlyCost: 0.3, category: 'tax', effects: '−20% vehicle-tax revenue, −10% traffic pollution, +1 approval.', mods: { carTaxMul: 0.8, trafficPollutionMul: 0.9, approval: 1 } },
];

export const POLICY_DEF_BY_ID: Record<string, PolicyDef> = Object.fromEntries(POLICY_DEFS.map((p) => [p.id, p]));
/** Alias requested by the board message. */
export const POLICY_CATALOG = POLICY_DEFS;

export function defaultPolicies(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const p of POLICY_DEFS) out[p.id] = false;
  return out;
}

/* ------------------------------------------------------------------ */
/* Departments                                                         */
/* ------------------------------------------------------------------ */

export interface DepartmentDef {
  id: DepartmentId;
  name: string;
  head: string;
  baseBudget: number; // ₹ millions / month
  description: string;
}

export const DEPARTMENT_DEFS: DepartmentDef[] = [
  { id: 'finance', name: 'Finance & Revenue Department', head: 'Meera Iyer', baseBudget: 0.15, description: 'Tax collection, audits, treasury and debt management.' },
  { id: 'public_works', name: 'Public Works Department', head: 'Rajesh Kulkarni', baseBudget: 0.35, description: 'Roads, civic buildings, drainage, parks and city maintenance.' },
  { id: 'transport', name: 'Transport Authority', head: 'Anita Deshmukh', baseBudget: 0.25, description: 'Public transit operations, traffic signals and parking.' },
  { id: 'healthcare', name: 'Health Department', head: 'Dr. Farhan Qureshi', baseBudget: 0.5, description: 'Hospitals, clinics, ambulances and public-health programmes.' },
  { id: 'education', name: 'Education Department', head: 'Prof. Lakshmi Narayan', baseBudget: 0.5, description: 'Schools, colleges, libraries and teacher training.' },
  { id: 'police', name: 'City Police Commissionerate', head: 'Commissioner Vikram Singh', baseBudget: 0.3, description: 'Patrols, investigations, courts support and prisons.' },
  { id: 'fire', name: 'Fire & Emergency Services', head: 'Chief Arjun Menon', baseBudget: 0.25, description: 'Fire fighting, rescue and disaster management.' },
  { id: 'environment', name: 'Environment & Sanitation Department', head: 'Sunita Rao', baseBudget: 0.2, description: 'Waste collection, recycling, air and water quality.' },
];

export const DEPARTMENT_DEF_BY_ID: Record<DepartmentId, DepartmentDef> = Object.fromEntries(DEPARTMENT_DEFS.map((d) => [d.id, d])) as Record<DepartmentId, DepartmentDef>;

/* ------------------------------------------------------------------ */
/* Scenarios                                                           */
/* ------------------------------------------------------------------ */

export interface ScenarioObjectiveDef {
  id: string;
  label: string;
  kind: ChallengeObjectiveKind;
  target: number;
  key?: string;
  comparator?: 'above' | 'below';
}

export interface ScenarioDef {
  id: string;
  title: string;
  description: string;
  mode: GameMode;
  startingFunds?: number;
  mapPreset: MapPreset;
  objectives: ScenarioObjectiveDef[];
}

export const SCENARIO_DEFS: ScenarioDef[] = [
  {
    id: 'flood_recovery',
    title: 'Flood Recovery',
    description: 'A river-delta city is hit by monsoon floods every season. Keep residents safe, powered and happy while rebuilding.',
    mode: 'scenario',
    startingFunds: 220,
    mapPreset: 'river_delta',
    objectives: [
      { id: 'fr_pop', label: 'Reach 4,000 residents', kind: 'population', target: 4000 },
      { id: 'fr_fire', label: 'Fire & rescue coverage above 70%', kind: 'coverage', key: 'fire', target: 70 },
      { id: 'fr_power', label: 'Power coverage above 90%', kind: 'coverage', key: 'power', target: 90 },
      { id: 'fr_days', label: 'Survive 360 days', kind: 'survive-days', target: 360 },
    ],
  },
  {
    id: 'recession',
    title: 'Economic Recession',
    description: 'Business confidence has collapsed and unemployment is climbing. Balance the budget and bring jobs back.',
    mode: 'challenge',
    startingFunds: 120,
    mapPreset: 'rolling',
    objectives: [
      { id: 'rc_unemp', label: 'Unemployment below 8%', kind: 'unemployment', target: 8, comparator: 'below' },
      { id: 'rc_funds', label: 'Treasury above ₹300M', kind: 'funds', target: 300 },
      { id: 'rc_appr', label: 'Approval above 60', kind: 'approval', target: 60 },
    ],
  },
  {
    id: 'gridlock',
    title: 'Gridlock',
    description: 'A booming town is choking on traffic. Fix congestion with roads, transit and policy.',
    mode: 'challenge',
    startingFunds: 300,
    mapPreset: 'flat',
    objectives: [
      { id: 'gl_traffic', label: 'Congestion below 35', kind: 'traffic', target: 35, comparator: 'below' },
      { id: 'gl_pop', label: 'Reach 12,000 residents', kind: 'population', target: 12000 },
      { id: 'gl_happy', label: 'Happiness above 65', kind: 'happiness', target: 65 },
    ],
  },
  {
    id: 'boom_town',
    title: 'Boom Town',
    description: 'A tech park has put your city on the map. Grow fast without letting services collapse.',
    mode: 'challenge',
    startingFunds: 400,
    mapPreset: 'valley',
    objectives: [
      { id: 'bt_pop', label: 'Reach 25,000 residents', kind: 'population', target: 25000 },
      { id: 'bt_build', label: 'Build 400 buildings', kind: 'buildings', target: 400 },
      { id: 'bt_health', label: 'Health coverage above 60%', kind: 'coverage', key: 'health', target: 60 },
      { id: 'bt_edu', label: 'Education coverage above 60%', kind: 'coverage', key: 'education', target: 60 },
    ],
  },
  {
    id: 'green_city',
    title: 'Green City',
    description: 'Build a clean, liveable city on a forested map with clean air, great parks and happy citizens.',
    mode: 'scenario',
    startingFunds: 260,
    mapPreset: 'forest',
    objectives: [
      { id: 'gc_pop', label: 'Reach 6,000 residents', kind: 'population', target: 6000 },
      { id: 'gc_happy', label: 'Happiness above 75', kind: 'happiness', target: 75 },
      { id: 'gc_air', label: 'Waste collection coverage above 90%', kind: 'coverage', key: 'waste', target: 90 },
      { id: 'gc_days', label: 'Survive 240 days', kind: 'survive-days', target: 240 },
    ],
  },
  {
    id: 'infrastructure_crisis',
    title: 'Infrastructure Crisis',
    description: 'Ageing power and water networks are failing. Restore full utility coverage and avoid blackouts.',
    mode: 'scenario',
    startingFunds: 180,
    mapPreset: 'coastal',
    objectives: [
      { id: 'ic_power', label: 'Power coverage above 95%', kind: 'coverage', key: 'power', target: 95 },
      { id: 'ic_water', label: 'Water coverage above 95%', kind: 'coverage', key: 'water', target: 95 },
      { id: 'ic_funds', label: 'Treasury above ₹150M', kind: 'funds', target: 150 },
    ],
  },
  {
    id: 'tourism_hub',
    title: 'Tourism Hub',
    description: 'Turn a coastal town into a world-class destination with hotels, attractions and safe streets.',
    mode: 'challenge',
    startingFunds: 280,
    mapPreset: 'coastal',
    objectives: [
      { id: 'th_tour', label: 'Reach 2,500 monthly visitors', kind: 'tourism', target: 2500 },
      { id: 'th_pop', label: 'Reach 8,000 residents', kind: 'population', target: 8000 },
      { id: 'th_appr', label: 'Approval above 65', kind: 'approval', target: 65 },
    ],
  },
];

export const SCENARIOS = SCENARIO_DEFS;

export function createScenarioState(def: ScenarioDef, day: number): ScenarioState {
  return {
    id: def.id,
    title: def.title,
    description: def.description,
    startedDay: day,
    completed: false,
    failed: false,
    objectives: def.objectives.map((o) => ({
      id: o.id,
      label: o.label,
      kind: o.kind,
      target: o.target,
      key: o.key,
      comparator: o.comparator,
      progress: 0,
      complete: false,
    })),
  };
}
