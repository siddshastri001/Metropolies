/**
 * Synthetic BuildingTemplates for skyscrapers. The id carries the computed figures, so
 * `getBuildingTemplate` gives every consumer correct per-tower numbers, also after save/load:
 *   sky:<category>:<floors>:<floorHeight>:<w>:<d>:<housing>:<jobs>:<rooms>:<powerMW>:<water>:<cost>:<upkeep>
 * A bare `sky:<category>` resolves to a generic 30-floor tower.
 */
import type { SkyscraperCategory, SkyscraperMetrics, SkyscraperSpec } from '../core/infra';
import type { BuildingCategory, BuildingTemplate } from '../core/types';

export const SKY_PREFIX = 'sky:';

const hex = (c: [number, number, number]): string => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

function categoryOf(category: SkyscraperCategory, housing: number, jobs: number): BuildingCategory {
  if (category === 'residential' || category === 'luxury_residential') return 'residential';
  if (category === 'observation_tower' || category === 'landmark') return 'tourism';
  if (category === 'commercial' || category === 'corporate_office' || category === 'financial' || category === 'hotel') return 'commercial';
  return housing > jobs ? 'residential' : 'commercial';
}

export function skyTemplateId(spec: SkyscraperSpec, m: SkyscraperMetrics): string {
  const round = (v: number): number => Math.round(v * 1000) / 1000;
  return [
    `sky:${spec.category}`, spec.floors, spec.floorHeight, spec.width, spec.depth, m.housing, m.jobs, m.hotelRooms,
    round(m.powerMW), round(m.waterM3PerDay), round(m.cost), round(m.upkeepPerMonth),
  ].join(':');
}

const cache = new Map<string, BuildingTemplate>();

export function skyTemplate(id: string, spec?: SkyscraperSpec): BuildingTemplate | undefined {
  if (!id.startsWith(SKY_PREFIX)) return undefined;
  const hit = spec ? undefined : cache.get(id);
  if (hit) return hit;
  const parts = id.split(':');
  const category = parts[1] as SkyscraperCategory;
  if (!category) return undefined;
  const at = (i: number, fallback: number): number => {
    const v = Number(parts[i]);
    return parts[i] !== undefined && Number.isFinite(v) ? v : fallback;
  };
  const floors = at(2, 30);
  const floorHeight = at(3, 3.6);
  const housing = at(6, category.includes('residential') ? 300 : 0);
  const jobs = at(7, category.includes('residential') ? 10 : 600);
  const rooms = at(8, category === 'hotel' ? 300 : 0);
  const template: BuildingTemplate = {
    id,
    name: category.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') + ' Tower',
    category: categoryOf(category, housing, jobs),
    width: at(4, 40),
    depth: at(5, 40),
    height: Math.round(floors * floorHeight * 10) / 10,
    floors,
    style: spec?.style === 'indian' || spec?.style === 'american' || spec?.style === 'futuristic' ? spec.style : 'highrise',
    palette: spec ? [hex(spec.colour), hex(spec.glassTint), hex(spec.accent)] : ['#bec8d2', '#78aac8', '#3c506e'],
    powerUse: at(9, 2),
    waterUse: at(10, 200),
    cost: at(11, 100),
    upkeep: at(12, 0.4),
    housing: housing || undefined,
    jobs: jobs || undefined,
    hotelRooms: rooms || undefined,
    attractiveness: category === 'observation_tower' || category === 'landmark' ? 70 : category === 'megatall' || category === 'supertall' ? 50 : undefined,
    upgradable: false,
    maxLevel: 1,
    tags: ['skyscraper', category, ...(rooms ? ['hotel'] : []), ...(category === 'observation_tower' || category === 'landmark' ? ['attraction'] : [])],
  };
  cache.set(id, template);
  return template;
}
