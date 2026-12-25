import type { GameState, Selection, ToolPreview, TransitRoute, Vec2, Vec3 } from '../core/types';
import { dist2D, distanceToPolyline } from '../core/geometry';
import { findBuildingAt } from '../world/buildings';
import { findDistrictAt } from '../world/districts';
import { findRoadAt } from '../world/roads';
import type { Tool, ToolHost } from './ToolController';

export function routePoints(state: GameState, route: TransitRoute): Vec2[] {
  const pts: Vec2[] = [];
  for (const id of route.stopIds) {
    const s = state.transport.stops.find((x) => x.id === id);
    if (s) pts.push({ x: s.x, z: s.z });
  }
  return pts;
}

export function pickAt(state: GameState, x: number, z: number): Selection {
  const stop = state.transport.stops.find((s) => dist2D(s.x, s.z, x, z) < 7);
  if (stop) return { stopId: stop.id };
  const deco = state.decorations.find((d) => dist2D(d.x, d.z, x, z) < 3 * Math.max(0.6, d.scale));
  if (deco) return { decorationId: deco.id };
  const building = findBuildingAt(state, x, z);
  if (building) return { buildingId: building.id };
  const road = findRoadAt(state, x, z, 2);
  if (road) return { roadId: road.id };
  const route = state.transport.routes.find((r) => {
    const pts = routePoints(state, r);
    return pts.length > 1 && distanceToPolyline(x, z, pts) < 10;
  });
  if (route) return { routeId: route.id };
  const district = findDistrictAt(state, x, z);
  if (district) return { districtId: district.id };
  return {};
}

/** Select tool, doubling as the bulldozer. */
export class SelectTool implements Tool {
  constructor(private host: ToolHost, private demolish: boolean) {}

  click(hit: Vec3): void {
    const state = this.host.game.getState();
    const sel = pickAt(state, hit.x, hit.z);
    if (!this.demolish) {
      this.host.select(sel);
      return;
    }
    const g = this.host.game;
    if (sel.buildingId) this.host.edit('Demolish building', () => g.removeBuilding(sel.buildingId!));
    else if (sel.roadId) this.host.edit('Remove road', () => g.removeRoad(sel.roadId!));
    else if (sel.decorationId) this.host.edit('Remove decoration', () => g.removeDecoration(sel.decorationId!));
    else if (sel.stopId) this.host.edit('Remove stop', () => g.removeTransitStop(sel.stopId!));
    this.host.select({});
  }

  preview(): ToolPreview[] {
    if (this.demolish) return [];
    const state = this.host.game.getState();
    const sel = this.host.getSelection();
    const out: ToolPreview[] = [];
    if (sel.districtId) {
      const d = state.districts.find((x) => x.id === sel.districtId);
      if (d) out.push({ kind: 'polygon', points: d.points, color: d.color, closed: true });
    }
    if (sel.routeId) {
      const r = state.transport.routes.find((x) => x.id === sel.routeId);
      if (r) {
        const pts = routePoints(state, r);
        out.push({ kind: 'line', points: pts, color: r.color, dashed: true });
        for (const p of pts) out.push({ kind: 'circle', x: p.x, z: p.z, radius: 6, color: r.color });
      }
    }
    if (sel.stopId) {
      const s = state.transport.stops.find((x) => x.id === sel.stopId);
      if (s) out.push({ kind: 'circle', x: s.x, z: s.z, radius: 8, color: [255, 196, 80] });
    }
    if (sel.decorationId) {
      const d = state.decorations.find((x) => x.id === sel.decorationId);
      if (d) out.push({ kind: 'circle', x: d.x, z: d.z, radius: 3 * d.scale, color: [255, 196, 80] });
    }
    return out;
  }

  hint(): string {
    return this.demolish
      ? 'Click a building, road, decoration or stop to demolish it. Ctrl+Z undoes.'
      : 'Click to inspect. Drag to orbit, right-drag to look, wheel to zoom.';
  }
}
