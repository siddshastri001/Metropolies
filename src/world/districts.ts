/** District polygons: creation, lookup, editing and statistics. */
import { dist2D, pointInPolygon, polygonArea } from '../core/geometry';
import {
  HALF_WORLD,
  type Building,
  type District,
  type FacilityServiceKind,
  type GameState,
  type RGB,
  type Vec2,
} from '../core/types';
import { emptyDistrictStats } from '../core/zones';
import { getBuildingTemplate } from './catalog';

export const MIN_DISTRICT_AREA = 1000;

function crosses(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2): number => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function selfIntersects(pts: Vec2[]): boolean {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return true;
    }
  }
  return false;
}

/** Name of a district sharing a meaningful part (>2%) of the new polygon's area, or null. */
function overlapping(state: GameState, pts: Vec2[]): string | null {
  if (!state.districts.length) return null;
  const xs = pts.map((p) => p.x);
  const zs = pts.map((p) => p.z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  const w = Math.max(...xs) - minX;
  const h = Math.max(...zs) - minZ;
  const step = Math.max(2, Math.sqrt((w * h) / 4000));
  let inside = 0;
  const hits = new Map<District, number>();
  for (let x = minX + step / 2; x < minX + w; x += step) {
    for (let z = minZ + step / 2; z < minZ + h; z += step) {
      if (!pointInPolygon(x, z, pts)) continue;
      inside++;
      for (const d of state.districts) {
        if (pointInPolygon(x, z, d.points)) hits.set(d, (hits.get(d) ?? 0) + 1);
      }
    }
  }
  for (const [d, count] of hits) if (count > inside * 0.02) return d.name;
  // Catch a small existing district swallowed by a much larger new one.
  for (const d of state.districts) {
    if (d.points.every((p) => pointInPolygon(p.x, p.z, pts))) return d.name;
  }
  return null;
}

export function createDistrictInState(
  state: GameState,
  name: string,
  color: RGB,
  points: Vec2[],
): { ok: true; district: District } | { ok: false; error: string } {
  const pts: Vec2[] = [];
  for (const p of points ?? []) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) return { ok: false, error: 'District has invalid coordinates.' };
    const last = pts[pts.length - 1];
    if (!last || dist2D(last.x, last.z, p.x, p.z) > 0.5) pts.push({ x: p.x, z: p.z });
  }
  if (pts.length > 2 && dist2D(pts[0].x, pts[0].z, pts[pts.length - 1].x, pts[pts.length - 1].z) <= 0.5) pts.pop();
  if (pts.length < 3) return { ok: false, error: 'A district needs at least three corners.' };
  if (pts.some((p) => Math.abs(p.x) > HALF_WORLD || Math.abs(p.z) > HALF_WORLD)) return { ok: false, error: 'District leaves the city boundary.' };
  if (selfIntersects(pts)) return { ok: false, error: 'District outline crosses itself.' };
  if (polygonArea(pts) < MIN_DISTRICT_AREA) return { ok: false, error: `District is too small (minimum ${MIN_DISTRICT_AREA} m²).` };
  const other = overlapping(state, pts);
  if (other) return { ok: false, error: `Overlaps district "${other}".` };

  let max = 0;
  for (const d of state.districts) {
    const m = /^dst_(\d+)$/.exec(d.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const taken = new Set(state.districts.map((d) => d.name.toLowerCase()));
  const wanted = (name ?? '').trim().slice(0, 40);
  let unique = wanted || `District ${max + 1}`;
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${wanted || 'District'} ${n}`;

  const district: District = {
    id: `dst_${max + 1}`,
    name: unique,
    color: [color[0], color[1], color[2]],
    points: pts,
    policies: [],
    taxOverrides: {},
    specialEconomicZone: false,
    incentives: [],
    createdAtDay: state.time.day,
    stats: emptyDistrictStats(),
  };
  state.districts.push(district);
  assignBuildingsToDistrict(state);
  recomputeDistrictStats(state);
  state.revisions.districts++;
  return { ok: true, district };
}

export function findDistrictAt(state: GameState, x: number, z: number): District | null {
  for (let i = state.districts.length - 1; i >= 0; i--) {
    if (pointInPolygon(x, z, state.districts[i].points)) return state.districts[i];
  }
  return null;
}

export function updateDistrictInState(
  state: GameState,
  id: string,
  patch: Partial<Pick<District, 'name' | 'color' | 'policies' | 'specialEconomicZone' | 'taxHolidayUntilDay' | 'incentives'>>,
): boolean {
  const d = state.districts.find((e) => e.id === id);
  if (!d) return false;
  if (patch.name !== undefined && patch.name.trim()) d.name = patch.name.trim().slice(0, 40);
  if (patch.color) d.color = [patch.color[0], patch.color[1], patch.color[2]];
  if (patch.policies) d.policies = [...new Set(patch.policies)];
  if (patch.specialEconomicZone !== undefined) d.specialEconomicZone = patch.specialEconomicZone;
  if ('taxHolidayUntilDay' in patch) d.taxHolidayUntilDay = patch.taxHolidayUntilDay;
  if (patch.incentives) d.incentives = [...new Set(patch.incentives)];
  state.revisions.districts++;
  return true;
}

export function removeDistrictInState(state: GameState, id: string): boolean {
  const i = state.districts.findIndex((d) => d.id === id);
  if (i < 0) return false;
  state.districts.splice(i, 1);
  assignBuildingsToDistrict(state);
  state.revisions.districts++;
  return true;
}

export function assignBuildingsToDistrict(state: GameState): void {
  for (const b of state.buildings) b.districtId = findDistrictAt(state, b.x, b.z)?.id ?? null;
}

const COVERAGE_KINDS = ['health', 'education', 'police', 'fire'] as const;

export function recomputeDistrictStats(state: GameState): void {
  if (!state.districts.length) return;
  const facilities = new Map<FacilityServiceKind, { b: Building; radius: number }[]>();
  for (const b of state.buildings) {
    if (b.status !== 'active') continue;
    for (const s of getBuildingTemplate(b.templateId)?.services ?? []) {
      const list = facilities.get(s.kind) ?? [];
      list.push({ b, radius: s.radius });
      facilities.set(s.kind, list);
    }
  }
  const happiness = new Map<string, number>();
  for (const c of state.citizens?.citizens ?? []) {
    if (c.homeBuildingId) happiness.set(c.homeBuildingId, c.happiness);
  }
  const taxes = state.municipal?.taxes;

  for (const d of state.districts) {
    const stats = emptyDistrictStats();
    const members = state.buildings.filter((b) => b.districtId === d.id);
    const covered = { health: 0, education: 0, police: 0, fire: 0 };
    let happy = 0;
    let happyCount = 0;
    let land = 0;
    let tax = 0;
    const rate = (key: 'residential' | 'commercial' | 'industrial'): number => d.taxOverrides[key] ?? taxes?.[key] ?? 0;
    const holiday = (d.taxHolidayUntilDay ?? -1) > state.time.day;
    for (const b of members) {
      const t = getBuildingTemplate(b.templateId);
      stats.buildings++;
      land += b.landValue;
      stats.jobs += t?.jobs ?? 0;
      stats.employed += b.jobsFilled;
      const residential = !!t?.housing;
      if (residential) stats.population += b.occupancy;
      if (t && (t.category === 'commercial' || t.category === 'industrial')) {
        stats.businesses++;
        if (!holiday) tax += (Math.max(0, b.revenue) * rate(t.category)) / 100;
      }
      // Rough property-tax estimate: annual value ≈ construction cost, billed monthly.
      if (residential && !holiday) tax += (b.constructionCost * rate('residential')) / 100 / 12;
      const h = happiness.get(b.id);
      if (h !== undefined) {
        happy += h;
        happyCount++;
      }
      for (const kind of COVERAGE_KINDS) {
        if (facilities.get(kind)?.some((f) => dist2D(f.b.x, f.b.z, b.x, b.z) <= f.radius)) covered[kind]++;
      }
    }
    if (members.length) {
      stats.averageLandValue = land / members.length;
      for (const kind of COVERAGE_KINDS) stats.coverage[kind] = covered[kind] / members.length;
      stats.averageHappiness = happyCount ? happy / happyCount : (state.citizens?.averageHappiness ?? 0);
    }
    stats.monthlyTaxRevenue = tax;
    d.stats = stats;
  }
}
