/**
 * Building and decoration catalogue.
 * cost / upkeep are ₹ millions (upkeep per month). Dimensions are metres.
 * `zone` marks auto-growth templates; within a zone, list order is the `variant` order and
 * the first entry is always available from population 0.
 */
import type {
  ArchitecturalStyle,
  BuildingCategory,
  BuildingRegion,
  BuildingTemplate,
  DecorationKind,
  FacilityServiceKind,
  ServiceSpec,
  ZoneType,
} from '../core/types';
import { skyTemplate } from './skyscraperTemplate';

const PALETTES = {
  brick: ['#b5563b', '#e8d7c1', '#7a2f23'],
  terracotta: ['#d9825b', '#f3e3c3', '#8c3b2a'],
  saffron: ['#e8a33d', '#fff1d6', '#a3432b'],
  jaipur: ['#d97b72', '#f8e1d4', '#9c4a46'],
  haveli: ['#d9b36c', '#f5ead0', '#7d5a2f'],
  indigo: ['#5d7fb9', '#eef2f8', '#2f4a7a'],
  mint: ['#8fbfa3', '#f1f6ee', '#3f7560'],
  cream: ['#e9ddc4', '#fbf6ea', '#9b7b55'],
  white: ['#e8ecef', '#ffffff', '#5a7d99'],
  glass: ['#5f8fb4', '#cfe4f2', '#1f3a52'],
  teal: ['#3f8f94', '#d5eeee', '#1e4c52'],
  bronze: ['#8d6e4f', '#e6d3b3', '#3e2f22'],
  concrete: ['#a9adb0', '#d6d8da', '#5d6368'],
  steel: ['#7f8c96', '#c3cdd4', '#c2622d'],
  rust: ['#a06844', '#cfb89c', '#54372a'],
  stone: ['#c9bda3', '#eee6d3', '#6f6a5c'],
  red: ['#c0392b', '#f4f4f4', '#7b241c'],
  police: ['#3b5b8c', '#e8edf5', '#1d2f4f'],
  green: ['#6a9f58', '#d8ead0', '#3c6134'],
  solar: ['#23395d', '#4a6fa5', '#c9ced6'],
  future: ['#b8c7d9', '#f2f7ff', '#35d0c0'],
  eastasia: ['#d8cbb6', '#a63a2b', '#2f3b37'],
  europe: ['#e2cfa8', '#f7efe0', '#5b4a63'],
  night: ['#4b3f72', '#f0c808', '#d1495b'],
} satisfies Record<string, string[]>;

type PaletteKey = keyof typeof PALETTES;

type Options = Omit<Partial<BuildingTemplate>, 'palette' | 'tags'> & { pal?: PaletteKey; tags?: string };

function t(
  id: string,
  name: string,
  category: BuildingCategory,
  width: number,
  depth: number,
  floors: number,
  style: ArchitecturalStyle,
  cost: number,
  options: Options = {},
): BuildingTemplate {
  const { pal, tags, ...rest } = options;
  const region: BuildingRegion =
    style === 'indian' ? 'indian'
    : style === 'european' || style === 'american' || style === 'east_asian' || style === 'south_asian' || style === 'traditional' || style === 'futuristic' ? style
    : style === 'contemporary' ? 'contemporary'
    : 'international';
  const upgradable = category === 'residential' || category === 'commercial';
  return {
    id,
    name,
    category,
    width,
    depth,
    floors,
    height: Math.round((floors * 3.3 + 1.2) * 10) / 10,
    style,
    region,
    cost,
    upkeep: Math.round(cost * 0.006 * 1000) / 1000,
    palette: [...PALETTES[pal ?? (style === 'indian' ? 'terracotta' : 'concrete')]],
    constructionDays: Math.max(1, Math.min(60, Math.round(1 + Math.sqrt(cost) * 2))),
    upgradable,
    maxLevel: upgradable ? 5 : 1,
    powerUse: Math.round(width * depth * floors * 0.00004 * 1000) / 1000,
    waterUse: Math.round(width * depth * floors * 0.006 * 10) / 10,
    tags: tags ? tags.split(' ') : [],
    ...rest,
  };
}

const svc = (kind: FacilityServiceKind, capacity: number, radius: number, quality = 70): ServiceSpec[] => [{ kind, capacity, radius, quality }];

/* ---------------------------- residential --------------------------- */

const home = (
  id: string, name: string, zone: ZoneType, w: number, d: number, floors: number,
  style: ArchitecturalStyle, cost: number, housing: number, pal: PaletteKey, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'residential', w, d, floors, style, cost, {
    zone, housing, pal, upkeep: Math.round(cost * 0.002 * 1000) / 1000, noise: 5, tags: 'housing', ...extra,
  });

const RESIDENTIAL: BuildingTemplate[] = [
  home('village_house', 'Gaon Courtyard House', 'res_low', 10, 10, 1, 'indian', 0.3, 5, 'terracotta'),
  home('indian_bungalow', 'Shanti Bungalow', 'res_low', 12, 14, 2, 'indian', 0.9, 6, 'cream'),
  home('american_cottage', 'Maple Cottage', 'res_low', 10, 12, 2, 'american', 0.8, 4, 'brick'),
  home('japanese_machiya', 'Machiya Townhouse', 'res_low', 8, 14, 2, 'east_asian', 0.7, 5, 'eastasia', { unlockPop: 200 }),
  home('colony_block', 'Nehru Colony Flats', 'res_medium', 18, 14, 4, 'indian', 2.4, 40, 'saffron'),
  home('brick_walkup', 'Brick Walk-up', 'res_medium', 16, 16, 5, 'american', 3, 36, 'brick', { unlockPop: 500 }),
  home('euro_townhouses', 'Canal Townhouses', 'res_medium', 24, 12, 3, 'european', 2.6, 28, 'europe', { unlockPop: 500 }),
  home('ganesh_apartments', 'Ganesh Apartments', 'res_high', 22, 18, 8, 'indian', 6.5, 120, 'haveli'),
  home('lakeview_towers', 'Lakeview Apartments', 'res_high', 24, 20, 12, 'contemporary', 11, 200, 'white', { unlockPop: 3000 }),
  home('danchi_block', 'Danchi Apartment Slab', 'res_high', 36, 14, 10, 'east_asian', 9, 180, 'concrete', { unlockPop: 3000 }),
  home('rajwada_haveli', 'Rajwada Haveli Residence', 'res_luxury', 22, 22, 3, 'indian', 5.5, 12, 'jaipur'),
  home('garden_villa', 'Gulmohar Garden Villa', 'res_luxury', 20, 20, 2, 'contemporary', 4.2, 8, 'white', { unlockPop: 1000 }),
  home('euro_manor', 'Belgravia Manor', 'res_luxury', 24, 18, 3, 'european', 6, 14, 'europe', { unlockPop: 2500 }),
  home('sky_villas', 'Sky Garden Villas', 'res_luxury', 22, 22, 14, 'futuristic', 24, 90, 'future', { unlockPop: 20000 }),
  home('mumbai_chawl', 'Laxmi Chawl', 'res_affordable', 30, 12, 3, 'indian', 1.4, 60, 'indigo'),
  home('pm_awas_block', 'Awas Yojana Block', 'res_affordable', 20, 14, 5, 'contemporary', 2.6, 70, 'mint', { region: 'indian' }),
  home('social_housing', 'Cooperative Housing', 'res_affordable', 28, 16, 6, 'modern', 4, 96, 'stone', { unlockPop: 1000 }),
  home('suburban_ranch', 'Suburban Ranch House', 'res_suburban', 16, 12, 1, 'american', 0.6, 4, 'cream'),
  home('indian_duplex', 'Green Park Duplex', 'res_suburban', 14, 14, 2, 'indian', 1.2, 8, 'mint'),
  home('semi_detached', 'Semi-detached Pair', 'res_suburban', 18, 11, 2, 'european', 1.1, 9, 'brick'),
  home('gated_township', 'Sunrise Gated Township', 'res_highrise', 44, 36, 14, 'contemporary', 28, 480, 'cream', { region: 'indian', modular: true }),
  home('highrise_residence', 'Skyline Residency', 'res_highrise', 24, 24, 24, 'highrise', 30, 360, 'glass', { unlockPop: 5000 }),
  home('hk_tower', 'Pencil Point Tower', 'res_highrise', 18, 18, 32, 'east_asian', 34, 380, 'eastasia', { unlockPop: 12000 }),
  home('arcology_pod', 'Modular Sky Habitat', 'res_highrise', 36, 36, 30, 'futuristic', 68, 800, 'future', { unlockPop: 35000, modular: true }),
  home('bazaar_shophouse', 'Bazaar Shop-house', 'res_mixed', 12, 14, 3, 'indian', 1.6, 14, 'saffron', { jobs: 6 }),
  home('mixed_block', 'Corner Mixed-use Block', 'res_mixed', 22, 18, 6, 'contemporary', 6, 70, 'brick', { jobs: 24, unlockPop: 800 }),
  home('parisian_block', 'Boulevard Mansard Block', 'res_mixed', 26, 20, 6, 'european', 8, 80, 'europe', { jobs: 30, unlockPop: 4000 }),
  home('student_hostel', 'Vidya Student Hostel', 'spec_university', 30, 14, 4, 'indian', 3.2, 120, 'haveli', { jobs: 6, tags: 'housing hostel' }),
];

/* ---------------------------- commercial ---------------------------- */

const com = (
  id: string, name: string, zone: ZoneType | undefined, w: number, d: number, floors: number,
  style: ArchitecturalStyle, cost: number, jobs: number, pal: PaletteKey, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'commercial', w, d, floors, style, cost, { zone, jobs, pal, noise: 20, ...extra });

const COMMERCIAL: BuildingTemplate[] = [
  com('chai_corner', 'Chai & Snacks Corner', 'com_small', 8, 8, 1, 'indian', 0.2, 3, 'saffron'),
  com('kirana_store', 'Gupta Kirana Store', 'com_small', 10, 10, 2, 'indian', 0.45, 4, 'mint'),
  com('shri_ram_market', 'Shri Ram Market', 'com_small', 28, 18, 2, 'indian', 2.8, 45, 'jaipur', { tags: 'market' }),
  com('high_street_shops', 'High Street Shops', 'com_small', 24, 12, 2, 'european', 1.9, 22, 'europe', { unlockPop: 500 }),
  com('dhaba', 'Highway Dhaba', 'com_restaurant', 18, 14, 1, 'indian', 0.8, 12, 'terracotta', { attractiveness: 8 }),
  com('thali_house', 'Annapurna Thali House', 'com_restaurant', 14, 14, 2, 'indian', 1.4, 18, 'haveli', { attractiveness: 10 }),
  com('american_diner', 'Route Diner', 'com_restaurant', 18, 10, 1, 'american', 0.9, 14, 'red'),
  com('ramen_house', 'Lantern Noodle House', 'com_restaurant', 10, 12, 2, 'east_asian', 1, 10, 'eastasia', { unlockPop: 500 }),
  com('fresh_bazaar', 'Fresh Bazaar Supermarket', 'com_supermarket', 36, 28, 1, 'contemporary', 4.5, 50, 'green'),
  com('hyper_mart', 'Metro Hypermarket', 'com_supermarket', 60, 44, 2, 'modern', 13, 140, 'white', { unlockPop: 4000 }),
  com('city_mall', 'City Centre Mall', 'com_mall', 60, 46, 4, 'contemporary', 26, 420, 'teal', { attractiveness: 20 }),
  com('grand_galleria', 'Grand Galleria', 'com_mall', 90, 70, 5, 'futuristic', 60, 900, 'future', { unlockPop: 15000, attractiveness: 35 }),
  com('lodge', 'Yatri Niwas Lodge', 'com_hotel', 16, 14, 3, 'indian', 2, 14, 'cream', { hotelRooms: 24, tags: 'hotel' }),
  com('business_hotel', 'Residency Business Hotel', 'com_hotel', 26, 22, 10, 'contemporary', 16, 90, 'bronze', { hotelRooms: 140, unlockPop: 2000, attractiveness: 15, tags: 'hotel' }),
  com('grand_hotel', 'Imperial Palace Hotel', 'com_hotel', 52, 36, 7, 'indian', 38, 260, 'jaipur', { hotelRooms: 220, unlockPop: 8000, attractiveness: 45, tags: 'hotel attraction' }),
  com('office_small', 'Professional Chambers', 'com_office', 18, 14, 3, 'contemporary', 2.5, 45, 'stone', { tags: 'office' }),
  com('office_block', 'Trade Centre Offices', 'com_office', 28, 24, 8, 'modern', 11, 260, 'glass', { unlockPop: 1500, tags: 'office' }),
  com('art_deco_offices', 'Marine Deco Building', 'com_office', 26, 20, 6, 'art_deco', 8, 150, 'cream', { unlockPop: 2500, tags: 'office' }),
  com('business_centre', 'Commerce House', 'com_business', 24, 20, 6, 'contemporary', 7, 150, 'teal', { tags: 'office' }),
  com('business_tower', 'Corporate Tower', 'com_business', 30, 30, 22, 'highrise', 42, 900, 'glass', { unlockPop: 8000, tags: 'office tower' }),
  com('chicago_stepped', 'Stepped Brick Tower', 'com_business', 32, 30, 18, 'american', 34, 700, 'brick', { unlockPop: 10000, tags: 'office tower' }),
  com('finance_house', 'Seth & Sons Finance House', 'com_financial', 24, 22, 7, 'art_deco', 9, 160, 'bronze', { tags: 'office bank' }),
  com('financial_tower', 'Exchange Financial Tower', 'com_financial', 34, 34, 36, 'futuristic', 90, 1600, 'future', { unlockPop: 20000, tags: 'office tower bank' }),
  com('stock_exchange', 'National Stock Exchange', 'com_financial', 42, 36, 16, 'modern', 55, 900, 'white', { unlockPop: 30000, tags: 'office bank' }),
  com('single_screen', 'Raj Talkies', 'com_entertainment', 22, 30, 3, 'art_deco', 3.5, 18, 'night', { region: 'indian', attractiveness: 18, noise: 35, tags: 'cinema' }),
  com('multiplex', 'Star Multiplex', 'com_entertainment', 44, 34, 4, 'contemporary', 12, 80, 'night', { unlockPop: 3000, attractiveness: 25, noise: 35, tags: 'cinema' }),
  com('night_market', 'Night Market Arcade', 'com_entertainment', 30, 20, 2, 'east_asian', 3, 60, 'eastasia', { unlockPop: 2000, attractiveness: 22, noise: 45, tags: 'market' }),
  com('tourist_emporium', 'Handloom & Crafts Emporium', 'spec_tourism', 20, 16, 2, 'indian', 1.8, 24, 'haveli', { attractiveness: 18 }),
  com('promenade_cafe', 'Waterfront Promenade Café', 'spec_waterfront', 20, 12, 2, 'european', 1.6, 18, 'indigo', { attractiveness: 22 }),
  com('sports_store', 'Champion Sports Arcade', 'spec_sports', 22, 16, 2, 'contemporary', 1.8, 20, 'green'),
  com('airport_cargo_office', 'Aero Logistics Office', 'spec_airport', 28, 20, 4, 'modern', 4, 80, 'steel', { tags: 'office' }),
  com('tech_campus', 'Infotech Campus Block', 'spec_techpark', 40, 30, 6, 'futuristic', 14, 420, 'future', { tags: 'office tech' }),
];

/* ---------------------------- industrial ---------------------------- */

const ind = (
  id: string, name: string, zone: ZoneType, w: number, d: number, floors: number,
  cost: number, jobs: number, pollution: number, noise: number, pal: PaletteKey, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'industrial', w, d, floors, 'industrial', cost, {
    zone, jobs, pollution, noise, pal, height: floors * 5 + 2, powerUse: Math.round(w * d * 0.0004 * 100) / 100, ...extra,
  });

const INDUSTRIAL: BuildingTemplate[] = [
  ind('small_workshop', 'Vishwakarma Workshop', 'ind_general', 16, 14, 1, 0.9, 20, 25, 45, 'rust', { region: 'indian' }),
  ind('factory_shed', 'General Factory Shed', 'ind_general', 34, 26, 2, 4, 90, 40, 55, 'steel'),
  ind('steel_mill', 'Bharat Steel Rolling Mill', 'ind_heavy', 60, 42, 3, 22, 260, 85, 80, 'rust', { region: 'indian' }),
  ind('chemical_works', 'Chemical Works', 'ind_heavy', 50, 40, 3, 26, 180, 90, 60, 'concrete', { unlockPop: 3000 }),
  ind('textile_mill', 'Swadeshi Textile Mill', 'ind_manufacturing', 44, 30, 3, 9, 240, 45, 55, 'brick', { region: 'indian' }),
  ind('auto_plant', 'Automobile Assembly Plant', 'ind_manufacturing', 80, 56, 2, 36, 600, 50, 60, 'white', { unlockPop: 8000 }),
  ind('warehouse', 'Godown Warehouse', 'ind_warehouse', 36, 24, 1, 2.8, 25, 8, 30, 'steel'),
  ind('cold_storage', 'Cold Storage Depot', 'ind_warehouse', 30, 26, 2, 4.5, 30, 10, 30, 'white', { unlockPop: 800 }),
  ind('logistics_hub', 'Logistics Hub', 'ind_logistics', 60, 40, 2, 10, 120, 20, 55, 'concrete'),
  ind('container_yard', 'Inland Container Depot', 'ind_logistics', 80, 50, 1, 14, 150, 28, 65, 'rust', { unlockPop: 5000 }),
  ind('rice_mill', 'Annadata Rice Mill', 'ind_agri', 24, 20, 2, 1.8, 35, 22, 40, 'cream', { region: 'indian' }),
  ind('dairy_coop', 'Dairy Cooperative Plant', 'ind_agri', 32, 24, 2, 4, 70, 15, 30, 'white'),
  ind('grain_silos', 'Grain Silos', 'ind_agri', 30, 18, 4, 3.5, 20, 12, 30, 'stone'),
  ind('electronics_fab', 'Electronics Fabrication Unit', 'ind_hitech', 46, 34, 3, 24, 320, 10, 25, 'future', { unlockPop: 0 }),
  ind('pharma_plant', 'Pharma Formulations Plant', 'ind_hitech', 42, 32, 3, 20, 240, 18, 20, 'white', { unlockPop: 4000 }),
  ind('research_park_lab', 'Applied Research Block', 'ind_research', 34, 26, 4, 14, 160, 5, 10, 'glass', { tags: 'research', services: svc('research', 40, 800) }),
  ind('innovation_centre', 'Innovation Centre', 'ind_research', 38, 30, 5, 22, 220, 4, 10, 'future', { unlockPop: 10000, tags: 'research', services: svc('research', 80, 1200) }),
];

/* ---------------------------- healthcare ---------------------------- */

const health = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  beds: number, radius: number, jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'healthcare', w, d, floors, 'contemporary', cost, {
    jobs, unlockPop, pal: 'white', services: svc('health', beds, radius), tags, noise: 10,
    upkeep: Math.round(cost * 0.012 * 1000) / 1000,
    description: `${beds} patient capacity, ${radius} m service radius.`, ...extra,
  });

const HEALTHCARE: BuildingTemplate[] = [
  health('primary_health_centre', 'Primary Health Centre', 16, 14, 1, 1.5, 20, 600, 12, 0, 'clinic', { region: 'indian', style: 'indian', pal: 'cream' }),
  health('clinic', 'Family Clinic', 14, 12, 2, 2.5, 30, 700, 16, 0, 'clinic'),
  health('general_hospital', 'District Hospital', 56, 40, 5, 28, 250, 1500, 320, 1500, 'hospital emergency', { region: 'indian' }),
  health('multi_speciality', 'Multi-speciality Hospital', 62, 46, 9, 55, 500, 2000, 700, 10000, 'hospital emergency'),
  health('childrens_hospital', "Children's Hospital", 44, 34, 5, 30, 180, 1800, 260, 8000, 'hospital paediatric', { pal: 'mint' }),
  health('maternity_hospital', 'Matru Seva Maternity Hospital', 34, 28, 4, 18, 100, 1400, 140, 3000, 'hospital maternity', { region: 'indian' }),
  health('cancer_institute', 'Cancer Institute', 54, 40, 7, 62, 220, 2400, 380, 20000, 'hospital cancer'),
  health('cardiac_centre', 'Heart Care Centre', 40, 32, 7, 42, 160, 2200, 280, 15000, 'hospital cardiac'),
  health('mental_health', 'Mind Wellness Institute', 46, 34, 3, 19, 140, 1800, 150, 6000, 'hospital mental_health', { pal: 'mint' }),
  health('rehab_centre', 'Rehabilitation Centre', 36, 28, 3, 18, 90, 1500, 110, 5000, 'hospital rehab'),
  health('trauma_centre', 'Trauma & Emergency Centre', 38, 30, 4, 34, 120, 2400, 240, 7000, 'hospital emergency trauma helipad', { pal: 'red' }),
  health('research_hospital', 'Research Hospital', 68, 50, 9, 88, 600, 2600, 950, 40000, 'hospital research emergency', { pal: 'glass' }),
  health('teaching_hospital', 'Medical College Hospital', 72, 54, 7, 72, 700, 2500, 900, 30000, 'hospital medical_college teaching emergency', { pal: 'stone' }),
];

/* ---------------------------- education ----------------------------- */

const edu = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  seats: number, radius: number, jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'education', w, d, floors, 'indian', cost, {
    jobs, unlockPop, pal: 'saffron', services: svc('education', seats, radius), tags, noise: 15,
    upkeep: Math.round(cost * 0.01 * 1000) / 1000,
    description: `${seats} places, ${radius} m catchment.`, ...extra,
  });

const EDUCATION: BuildingTemplate[] = [
  edu('nursery', 'Anganwadi Nursery', 12, 10, 1, 0.6, 40, 400, 6, 0, 'nursery school'),
  edu('kindergarten', 'Little Steps Kindergarten', 18, 14, 1, 1.2, 90, 500, 10, 0, 'kindergarten school', { style: 'contemporary', pal: 'mint' }),
  edu('primary_school', 'Sarvodaya Primary School', 34, 22, 2, 3.5, 420, 700, 28, 0, 'primary school'),
  edu('secondary_school', 'Vidya Mandir Secondary School', 46, 30, 3, 8, 800, 1000, 55, 800, 'secondary school'),
  edu('high_school', 'Senior Secondary School', 54, 36, 3, 12, 1100, 1300, 80, 2000, 'secondary high_school school', { pal: 'brick', style: 'contemporary' }),
  edu('vocational_school', 'Industrial Training Institute', 40, 28, 3, 9, 500, 1500, 45, 3000, 'vocational college'),
  edu('technical_institute', 'Polytechnic Institute', 48, 34, 4, 18, 900, 2000, 90, 6000, 'technical college', { pal: 'indigo' }),
  edu('degree_college', 'City Degree College', 54, 38, 4, 24, 1500, 2200, 120, 5000, 'college', { pal: 'jaipur' }),
  edu('engineering_college', 'Engineering College', 64, 44, 5, 40, 2000, 2500, 190, 10000, 'college engineering'),
  edu('medical_school', 'Medical Sciences College', 56, 44, 5, 48, 900, 2500, 220, 15000, 'college medical', { pal: 'white' }),
  edu('university', 'State University Campus', 96, 72, 5, 75, 6000, 3500, 600, 20000, 'university', { style: 'european', pal: 'stone' }),
  edu('research_university', 'Institute of Science & Research', 110, 80, 6, 115, 5000, 4000, 800, 45000, 'university research', { style: 'futuristic', pal: 'future' }),
  edu('public_library', 'Public Library', 28, 22, 3, 6, 200, 1200, 18, 500, 'library', { style: 'european', pal: 'europe' }),
  edu('research_lab', 'National Research Laboratory', 46, 34, 4, 32, 150, 2500, 140, 12000, 'research laboratory', { style: 'modern', pal: 'glass' }),
];

/* ------------------------------ safety ------------------------------ */

const police = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  cap: number, radius: number, jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'safety', w, d, floors, 'contemporary', cost, {
    jobs, unlockPop, pal: 'police', services: svc('police', cap, radius), tags: `police ${tags}`.trim(),
    upkeep: Math.round(cost * 0.014 * 1000) / 1000, ...extra,
  });

const fire = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  cap: number, radius: number, jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'safety', w, d, floors, 'contemporary', cost, {
    jobs, unlockPop, pal: 'red', services: svc('fire', cap, radius), tags: `fire ${tags}`.trim(), noise: 30,
    upkeep: Math.round(cost * 0.014 * 1000) / 1000, ...extra,
  });

const SAFETY: BuildingTemplate[] = [
  police('police_chowki', 'Police Chowki', 10, 10, 1, 0.8, 8, 500, 10, 0, 'station small', { style: 'indian' }),
  police('police_station', 'City Police Station', 30, 24, 3, 6, 40, 1100, 60, 500, 'station'),
  police('police_hq', 'District Police Headquarters', 52, 38, 6, 22, 160, 2200, 260, 8000, 'station headquarters'),
  police('traffic_police', 'Traffic Police Post', 16, 14, 2, 2, 20, 900, 24, 1000, 'traffic'),
  police('highway_patrol', 'Highway Patrol Base', 26, 20, 2, 4, 25, 2000, 34, 3000, 'highway patrol'),
  police('cybercrime_unit', 'Cybercrime Cell', 24, 20, 5, 9, 30, 2500, 70, 12000, 'cybercrime', { pal: 'glass' }),
  police('forensic_lab', 'Forensic Science Laboratory', 34, 26, 4, 14, 25, 2800, 80, 15000, 'forensics', { pal: 'white' }),
  police('central_prison', 'Central Jail', 90, 80, 3, 30, 600, 1200, 220, 10000, 'prison', { pal: 'stone', noise: 15 }),
  police('district_court', 'District Court', 48, 36, 4, 18, 30, 2500, 140, 5000, 'court', { style: 'european', pal: 'europe' }),
  police('emergency_control', 'Emergency Control Centre', 30, 28, 4, 16, 50, 3000, 90, 12000, 'emergency_control disaster', { pal: 'glass' }),
  fire('fire_post', 'Fire Post', 16, 16, 2, 2, 2, 800, 14, 0, 'station small'),
  fire('fire_station', 'Fire Station', 34, 26, 2, 7, 6, 1400, 48, 1000, 'station'),
  fire('fire_station_large', 'Central Fire Station', 46, 34, 3, 14, 12, 2000, 100, 8000, 'station large'),
  fire('fire_hq', 'Fire Services Headquarters', 56, 42, 5, 26, 20, 2600, 190, 20000, 'station headquarters'),
  fire('airport_fire', 'Airport Rescue & Fire Unit', 40, 28, 2, 12, 8, 1500, 50, 25000, 'station airport_fire'),
  fire('industrial_fire', 'Industrial Fire Station', 38, 28, 2, 10, 8, 1400, 55, 4000, 'station industrial_fire'),
  fire('rescue_centre', 'Search & Rescue Centre', 36, 30, 3, 11, 6, 2500, 60, 6000, 'rescue'),
  fire('disaster_centre', 'Disaster Management Centre', 46, 36, 4, 20, 10, 3000, 110, 15000, 'disaster', { pal: 'saffron' }),
  fire('flood_control', 'Flood Control Facility', 40, 24, 2, 13, 4, 2500, 30, 5000, 'flood disaster drainage', { pal: 'indigo', sewageCapacity: 8000 }),
];

/* ----------------------------- utilities ---------------------------- */

const util = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  jobs: number, unlockPop: number, tags: string, extra: Options,
): BuildingTemplate =>
  t(id, name, 'utility', w, d, floors, 'industrial', cost, {
    jobs, unlockPop, pal: 'steel', tags, upkeep: Math.round(cost * 0.008 * 1000) / 1000, powerUse: 0, waterUse: 0, ...extra,
  });

const UTILITIES: BuildingTemplate[] = [
  util('coal_plant', 'Coal Thermal Power Station', 90, 70, 6, 60, 260, 0, 'power coal', { powerOutput: 120, pollution: 90, noise: 60, waterUse: 3000, height: 34, pal: 'rust' }),
  util('gas_plant', 'Gas Power Plant', 60, 46, 4, 42, 110, 1000, 'power gas', { powerOutput: 70, pollution: 45, noise: 50, waterUse: 900, height: 22 }),
  util('nuclear_plant', 'Nuclear Power Station', 130, 100, 8, 280, 600, 40000, 'power nuclear', { powerOutput: 500, pollution: 8, noise: 30, waterUse: 8000, height: 48, pal: 'white' }),
  util('solar_farm', 'Solar Farm', 100, 70, 1, 22, 16, 0, 'power solar renewable', { powerOutput: 18, height: 3, pal: 'solar' }),
  util('rooftop_solar_park', 'Community Solar Yard', 36, 28, 1, 5, 4, 0, 'power solar renewable', { powerOutput: 4, height: 3, pal: 'solar' }),
  util('wind_farm', 'Wind Turbine Cluster', 80, 40, 1, 24, 10, 2000, 'power wind renewable', { powerOutput: 24, noise: 35, height: 70, pal: 'white' }),
  util('hydro_plant', 'Hydroelectric Station', 60, 36, 4, 75, 80, 8000, 'power hydro renewable waterfront', { powerOutput: 90, noise: 40, height: 18, pal: 'concrete' }),
  util('battery_storage', 'Grid Battery Storage', 30, 24, 1, 18, 6, 6000, 'power battery storage', { powerOutput: 20, height: 5, pal: 'future' }),
  util('substation', 'Electrical Substation', 20, 18, 1, 2.5, 4, 0, 'power substation', { powerOutput: 0, height: 8, noise: 15 }),
  util('water_pump', 'Water Pumping Station', 16, 14, 1, 3, 8, 0, 'water pumping', { waterOutput: 4000, powerUse: 0.4, noise: 20, pal: 'indigo' }),
  util('water_tower', 'Water Tower', 14, 14, 1, 2, 2, 0, 'water tower', { waterOutput: 1500, height: 28, pal: 'indigo' }),
  util('water_treatment', 'Water Treatment Plant', 70, 54, 2, 24, 60, 2000, 'water treatment', { waterOutput: 25000, powerUse: 2.2, noise: 20, pal: 'teal' }),
  util('sewage_plant', 'Sewage Treatment Plant', 66, 50, 2, 20, 45, 0, 'sewage treatment', { sewageCapacity: 20000, powerUse: 1.8, pollution: 30, noise: 30, pal: 'green' }),
  util('compact_sewage', 'Compact Sewage Unit', 26, 22, 1, 4, 10, 0, 'sewage treatment', { sewageCapacity: 4000, powerUse: 0.4, pollution: 18, pal: 'green' }),
  util('drainage_station', 'Stormwater Drainage Station', 24, 20, 1, 6, 8, 1000, 'sewage drainage stormwater', { sewageCapacity: 8000, powerUse: 0.6, noise: 20 }),
  util('landfill', 'Sanitary Landfill', 90, 70, 1, 6, 30, 0, 'waste landfill', { wasteCapacity: 120, pollution: 55, noise: 25, height: 6, pal: 'rust', services: svc('waste', 120, 3000, 45) }),
  util('recycling_centre', 'Material Recovery & Recycling Centre', 44, 34, 2, 9, 70, 1500, 'waste recycling', { wasteCapacity: 80, powerUse: 0.8, pollution: 18, noise: 35, pal: 'green', services: svc('waste', 80, 2500, 75) }),
  util('waste_to_energy', 'Waste-to-Energy Plant', 60, 46, 4, 46, 90, 12000, 'waste power incinerator', { wasteCapacity: 250, powerOutput: 15, pollution: 45, noise: 40, height: 26, services: svc('waste', 250, 4000, 80) }),
];

/* ----------------------------- transport ---------------------------- */

const trans = (
  id: string, name: string, w: number, d: number, floors: number, cost: number,
  jobs: number, unlockPop: number, transit: BuildingTemplate['transit'], extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'transport', w, d, floors, 'modern', cost, {
    jobs, unlockPop, transit, pal: 'teal', noise: 30, tags: 'transport',
    upkeep: Math.round(cost * 0.007 * 1000) / 1000, ...extra,
  });

const TRANSPORT: BuildingTemplate[] = [
  trans('bus_stop_shelter', 'Bus Stop', 8, 3, 1, 0.08, 0, 0, 'bus_stop', { noise: 5 }),
  trans('bus_terminal', 'Inter-city Bus Terminal', 60, 40, 2, 9, 60, 1500, 'bus_terminal'),
  trans('bus_depot', 'Bus Depot', 52, 38, 1, 5, 80, 800, 'bus_depot'),
  trans('railway_station', 'Junction Railway Station', 80, 30, 3, 26, 140, 5000, 'rail_station', { style: 'indian', pal: 'brick' }),
  trans('freight_station', 'Goods Yard & Freight Station', 90, 36, 1, 18, 110, 6000, 'freight_station', { noise: 60, pal: 'rust' }),
  trans('metro_station', 'Metro Station', 36, 16, 2, 20, 40, 15000, 'metro_station', { style: 'futuristic', pal: 'future' }),
  trans('metro_depot', 'Metro Car Depot', 80, 46, 1, 30, 120, 15000, 'metro_depot', { pal: 'concrete' }),
  trans('tram_stop', 'Tram Stop', 14, 4, 1, 0.3, 0, 3000, 'tram_stop', { noise: 8 }),
  trans('tram_depot', 'Tram Depot', 48, 34, 1, 9, 60, 3000, 'tram_depot', { pal: 'concrete' }),
  trans('taxi_stand', 'Taxi & Auto Stand', 16, 8, 1, 0.2, 2, 0, 'taxi_stand', { style: 'indian', pal: 'saffron' }),
  trans('taxi_depot', 'Taxi Fleet Depot', 30, 24, 1, 2.5, 40, 1000, 'taxi_depot'),
  trans('regional_airport', 'Regional Airport', 360, 160, 3, 185, 600, 15000, 'airport', { noise: 80, pollution: 35, height: 24, pal: 'white', tags: 'transport airport' }),
  trans('international_airport', 'International Airport', 620, 280, 4, 450, 2500, 50000, 'airport', { noise: 95, pollution: 55, height: 40, pal: 'glass', tags: 'transport airport international' }),
  trans('cargo_port', 'Cargo Port', 150, 70, 2, 90, 500, 12000, 'cargo_port', { noise: 65, pollution: 35, height: 30, pal: 'rust', tags: 'transport port waterfront' }),
  trans('passenger_port', 'Passenger Cruise Terminal', 90, 40, 3, 45, 180, 10000, 'port', { noise: 35, pal: 'white', tags: 'transport port waterfront', attractiveness: 25 }),
  trans('parking_lot', 'Surface Parking', 30, 24, 1, 0.5, 2, 0, undefined, { height: 1, noise: 15, pal: 'concrete', tags: 'transport parking' }),
  trans('parking_tower', 'Multi-level Parking', 34, 28, 6, 7, 8, 3000, undefined, { pal: 'concrete', tags: 'transport parking' }),
];

/* ---------------------------- government ---------------------------- */

const gov = (
  id: string, name: string, w: number, d: number, floors: number, style: ArchitecturalStyle, cost: number,
  jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'government', w, d, floors, style, cost, {
    jobs, unlockPop, tags, pal: 'stone', services: svc('government', jobs * 10, 1500),
    upkeep: Math.round(cost * 0.009 * 1000) / 1000, ...extra,
  });

const GOVERNMENT: BuildingTemplate[] = [
  gov('gram_panchayat', 'Gram Panchayat Office', 16, 12, 2, 'indian', 0.9, 14, 0, 'government', { zone: 'spec_government', pal: 'haveli' }),
  gov('ward_office', 'Ward Office', 24, 18, 4, 'contemporary', 3.5, 70, 1000, 'government office', { zone: 'spec_government' }),
  gov('post_office', 'Head Post Office', 24, 18, 2, 'indian', 2.2, 40, 500, 'government post', { pal: 'red' }),
  gov('city_hall', 'City Hall', 48, 34, 4, 'european', 20, 220, 2000, 'government city_hall'),
  gov('council_house', 'Municipal Council House', 56, 44, 4, 'indian', 28, 200, 8000, 'government council', { pal: 'jaipur', attractiveness: 30 }),
  gov('tax_office', 'Revenue & Tax Office', 30, 24, 5, 'contemporary', 8, 140, 3000, 'government tax'),
  gov('police_court', 'Magistrate Police Court', 36, 28, 3, 'european', 10, 80, 6000, 'government court'),
  gov('secretariat', 'State Secretariat', 80, 50, 8, 'indian', 58, 900, 30000, 'government secretariat', { pal: 'haveli' }),
];

/* ------------------------- tourism & culture ------------------------ */

const tour = (
  id: string, name: string, w: number, d: number, floors: number, style: ArchitecturalStyle, cost: number,
  jobs: number, unlockPop: number, attractiveness: number, pal: PaletteKey, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'tourism', w, d, floors, style, cost, {
    jobs, unlockPop, attractiveness, pal, tags: `attraction ${tags}`.trim(),
    services: svc('tourism', attractiveness * 30, 1500), upkeep: Math.round(cost * 0.007 * 1000) / 1000, ...extra,
  });

const TOURISM: BuildingTemplate[] = [
  tour('art_gallery', 'Kala Art Gallery', 26, 20, 2, 'contemporary', 4, 16, 0, 25, 'white', 'gallery', { zone: 'spec_culture', region: 'indian' }),
  tour('temple_complex', 'Ancient Temple Complex', 40, 48, 3, 'indian', 9, 30, 500, 55, 'saffron', 'temple heritage', { height: 30, zone: 'spec_culture' }),
  tour('city_museum', 'City Museum', 48, 34, 3, 'indian', 16, 80, 3000, 55, 'jaipur', 'museum'),
  tour('national_monument', 'Freedom Gate Monument', 30, 16, 1, 'indian', 12, 10, 2000, 60, 'stone', 'monument', { height: 42 }),
  tour('clock_tower', 'Heritage Clock Tower', 10, 10, 8, 'european', 3, 3, 500, 30, 'brick', 'monument heritage', { height: 36 }),
  tour('pagoda', 'Peace Pagoda', 28, 28, 5, 'east_asian', 10, 14, 6000, 50, 'eastasia', 'pagoda heritage', { height: 34 }),
  tour('convention_centre', 'Convention Centre', 90, 60, 3, 'futuristic', 48, 220, 20000, 50, 'future', 'convention', { height: 24 }),
  tour('theatre', 'Natya Performing Arts Theatre', 40, 34, 3, 'art_deco', 14, 60, 4000, 40, 'night', 'theatre', { region: 'indian' }),
  tour('cinema_palace', 'Regal Cinema Palace', 34, 40, 3, 'art_deco', 8, 36, 2000, 28, 'night', 'cinema'),
  tour('theme_park', 'Wonder World Theme Park', 160, 120, 1, 'futuristic', 85, 500, 25000, 90, 'night', 'theme_park', { height: 30, noise: 55 }),
  tour('zoo', 'Zoological Park', 180, 140, 1, 'traditional', 46, 180, 12000, 75, 'green', 'zoo park', { height: 8 }),
  tour('aquarium', 'Oceanarium', 56, 42, 2, 'futuristic', 36, 120, 18000, 65, 'teal', 'aquarium'),
  tour('heritage_resort', 'Heritage Palace Resort', 80, 60, 3, 'indian', 42, 220, 10000, 70, 'haveli', 'hotel resort', { hotelRooms: 180, zone: 'spec_tourism' }),
  tour('beach_resort', 'Lagoon Beach Resort', 70, 40, 4, 'contemporary', 32, 180, 8000, 60, 'mint', 'hotel resort', { hotelRooms: 210, zone: 'spec_waterfront' }),
  tour('observatory', 'Jantar Observatory', 34, 34, 2, 'indian', 15, 24, 9000, 45, 'terracotta', 'observatory research'),
  tour('botanical_garden', 'Botanical Garden & Glasshouse', 120, 90, 1, 'european', 14, 40, 5000, 55, 'green', 'garden park', { height: 14 }),
];

/* ------------------------------ sports ------------------------------ */

const sport = (
  id: string, name: string, w: number, d: number, height: number, cost: number,
  cap: number, jobs: number, unlockPop: number, tags: string, extra: Options = {},
): BuildingTemplate =>
  t(id, name, 'sports', w, d, 1, 'contemporary', cost, {
    jobs, unlockPop, height, tags, pal: 'green', attractiveness: Math.min(80, Math.round(cap / 500) + 10),
    services: svc('sports', cap, Math.min(3000, 600 + cap / 20)), upkeep: Math.round(cost * 0.007 * 1000) / 1000, ...extra,
  });

const SPORTS: BuildingTemplate[] = [
  sport('cricket_stadium', 'Cricket Stadium', 180, 170, 28, 120, 45000, 300, 30000, 'stadium cricket attraction', { region: 'indian', noise: 60, pal: 'white' }),
  sport('football_stadium', 'Football Stadium', 150, 120, 26, 90, 35000, 240, 25000, 'stadium football attraction', { noise: 60, pal: 'steel' }),
  sport('indoor_arena', 'Indoor Arena', 80, 64, 22, 38, 12000, 120, 15000, 'arena stadium', { pal: 'future', noise: 35 }),
  sport('tennis_complex', 'Tennis Complex', 70, 50, 8, 11, 2000, 30, 5000, 'tennis'),
  sport('swimming_complex', 'Aquatics Centre', 60, 40, 12, 15, 1500, 40, 6000, 'swimming', { pal: 'teal', waterUse: 400 }),
  sport('gymnasium', 'Vyayam Shala Gym', 18, 14, 8, 1.4, 120, 10, 0, 'gym', { zone: 'spec_sports', region: 'indian', pal: 'saffron' }),
  sport('sports_ground', 'Neighbourhood Playground', 40, 30, 2, 0.6, 200, 2, 0, 'playground park'),
];

/* ------------------------- parks (decorative) ----------------------- */

const park = (
  id: string, name: string, w: number, d: number, cost: number, cap: number, unlockPop: number,
  attractiveness: number, style: ArchitecturalStyle = 'traditional', tags = '',
): BuildingTemplate =>
  t(id, name, 'decorative', w, d, 1, style, cost, {
    unlockPop, attractiveness, height: 4, pal: 'green', tags: `park ${tags}`.trim(), powerUse: 0,
    services: svc('park', cap, Math.min(900, 200 + w * 3)), upkeep: Math.round(cost * 0.01 * 1000) / 1000,
  });

const PARKS: BuildingTemplate[] = [
  park('pocket_park', 'Pocket Park', 16, 16, 0.15, 60, 0, 6),
  park('neighbourhood_park', 'Neighbourhood Park', 40, 30, 0.8, 250, 0, 14),
  park('city_park', 'Central City Park', 110, 80, 6, 2000, 3000, 45),
  park('mughal_garden', 'Charbagh Garden', 70, 70, 5, 900, 5000, 50, 'indian', 'garden attraction'),
  park('zen_garden', 'Zen Stone Garden', 30, 30, 1.6, 150, 1500, 22, 'east_asian', 'garden'),
  park('riverfront_plaza', 'Riverfront Plaza', 80, 24, 3, 600, 2000, 30, 'contemporary', 'plaza'),
];

/* ------------------------------ special ----------------------------- */

const SPECIAL: BuildingTemplate[] = [
  t('space_research_centre', 'Space Research Centre', 'special', 90, 70, 5, 'futuristic', 140, {
    jobs: 700, unlockPop: 50000, pal: 'white', tags: 'research megaproject', services: svc('research', 300, 4000, 90),
  }),
  t('landmark_spire', 'Ashoka Sky Spire', 'special', 40, 40, 70, 'futuristic', 240, {
    jobs: 600, unlockPop: 60000, pal: 'future', height: 280, attractiveness: 100, tags: 'attraction megaproject tower',
    services: svc('tourism', 5000, 3000, 90),
  }),
  t('world_expo_grounds', 'World Expo Grounds', 'special', 200, 140, 2, 'futuristic', 160, {
    jobs: 450, unlockPop: 45000, pal: 'night', attractiveness: 85, tags: 'attraction megaproject',
    services: svc('tourism', 8000, 3000, 85),
  }),
];

export const BUILDING_CATALOG: BuildingTemplate[] = [
  ...RESIDENTIAL,
  ...COMMERCIAL,
  ...INDUSTRIAL,
  ...HEALTHCARE,
  ...EDUCATION,
  ...SAFETY,
  ...UTILITIES,
  ...TRANSPORT,
  ...GOVERNMENT,
  ...TOURISM,
  ...SPORTS,
  ...PARKS,
  ...SPECIAL,
];

const BY_ID = new Map(BUILDING_CATALOG.map((b) => [b.id, b]));

const BY_ZONE = new Map<ZoneType, BuildingTemplate[]>();
for (const b of BUILDING_CATALOG) {
  if (!b.zone) continue;
  const list = BY_ZONE.get(b.zone);
  if (list) list.push(b);
  else BY_ZONE.set(b.zone, [b]);
}

export function getBuildingTemplate(id: string): BuildingTemplate | undefined {
  return BY_ID.get(id) ?? skyTemplate(id);
}

export function templatesForCategory(category: BuildingCategory): BuildingTemplate[] {
  return BUILDING_CATALOG.filter((b) => b.category === category);
}

export function templatesForZone(zone: ZoneType): BuildingTemplate[] {
  return BY_ZONE.get(zone) ?? [];
}

/** Template for auto-growth; `variant` indexes (wrapping) into the zone's list. */
export function findZoneTemplate(zone: ZoneType, variant = 0): BuildingTemplate | null {
  const list = BY_ZONE.get(zone);
  if (!list?.length) return null;
  return list[Math.abs(Math.trunc(variant)) % list.length];
}

export function templateHasTag(template: BuildingTemplate, tag: string): boolean {
  return !!template.tags?.includes(tag);
}

export function getTemplateByTag(tag: string): BuildingTemplate | undefined {
  return BUILDING_CATALOG.find((b) => templateHasTag(b, tag));
}

/* ---------------------------- decorations --------------------------- */

export interface DecorationDef {
  kind: DecorationKind;
  name: string;
  category: 'vegetation' | 'water' | 'art' | 'furniture' | 'paths' | 'play' | 'garden';
  cost: number;
  radius: number;
  brushPlaceable: boolean;
}

const dec = (kind: DecorationKind, name: string, category: DecorationDef['category'], cost: number, radius: number, brushPlaceable: boolean): DecorationDef =>
  ({ kind, name, category, cost, radius, brushPlaceable });

export const DECORATION_CATALOG: DecorationDef[] = [
  dec('tree_oak', 'Banyan / Oak Tree', 'vegetation', 0.004, 4, true),
  dec('tree_palm', 'Palm Tree', 'vegetation', 0.005, 3, true),
  dec('tree_pine', 'Pine Tree', 'vegetation', 0.004, 3, true),
  dec('tree_neem', 'Neem Tree', 'vegetation', 0.004, 4, true),
  dec('bush', 'Bush', 'vegetation', 0.001, 1.2, true),
  dec('flowerbed', 'Flower Bed', 'garden', 0.003, 2, true),
  dec('terrace_garden', 'Terrace Garden', 'garden', 0.05, 4, false),
  dec('fountain', 'Fountain', 'water', 0.25, 4, false),
  dec('statue', 'Statue', 'art', 0.2, 2, false),
  dec('monument', 'Monument', 'art', 1.2, 5, false),
  dec('bench', 'Park Bench', 'furniture', 0.002, 1.2, true),
  dec('streetlight', 'Street Light', 'furniture', 0.012, 0.8, false),
  dec('shelter', 'Shade Shelter', 'furniture', 0.06, 2.5, false),
  dec('bollard', 'Bollard', 'furniture', 0.001, 0.4, false),
  dec('sign', 'Sign Board', 'furniture', 0.003, 0.8, false),
  dec('barrier', 'Barrier', 'furniture', 0.004, 2, false),
  dec('path', 'Paved Path', 'paths', 0.006, 2, true),
  dec('playground', 'Play Equipment', 'play', 0.15, 5, false),
];

const DECOR_BY_KIND = new Map(DECORATION_CATALOG.map((d) => [d.kind, d]));

export function getDecorationDef(kind: DecorationKind): DecorationDef {
  return DECOR_BY_KIND.get(kind) ?? DECORATION_CATALOG[0];
}
