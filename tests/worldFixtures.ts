/** Shared fixtures for world tests. */
import { GRID_CELLS, type GameState, type MapPreset, type NewRoadSpec, type TerrainState } from '../src/core/types';
import { defaultGameplaySettings } from '../src/core/settings';
import { defaultTime, defaultWeather, emptyCityStats } from '../src/core/zones';
import { createTerrain } from '../src/world/terrain';

const cache = new Map<MapPreset, TerrainState>();
function cachedTerrain(preset: MapPreset): TerrainState {
  let t = cache.get(preset);
  if (!t) cache.set(preset, (t = createTerrain(preset, 42)));
  return structuredClone(t);
}

export function makeState(mode: GameState['mode'] = 'sandbox', preset: MapPreset = 'flat'): GameState {
  return {
    version: 1,
    seed: 42,
    cityName: 'Testpur',
    mode,
    mapPreset: preset,
    foundedMinute: 0,
    time: defaultTime(),
    weather: defaultWeather(),
    terrain: cachedTerrain(preset),
    roads: [],
    buildings: [],
    districts: [],
    zones: { cells: new Uint8Array(GRID_CELLS * GRID_CELLS), revision: 0 },
    decorations: [],
    transport: { stops: [], routes: [] } as unknown as GameState['transport'],
    traffic: { roadCongestion: {} } as unknown as GameState['traffic'],
    citizens: { citizens: [], population: 0, averageHappiness: 70 } as unknown as GameState['citizens'],
    municipal: { taxes: { residential: 10, commercial: 12, industrial: 12 }, finance: { funds: 250 } } as unknown as GameState['municipal'],
    services: {} as GameState['services'],
    environment: { fields: { air: new Float32Array([0.5, 0.25]) } } as unknown as GameState['environment'],
    stats: emptyCityStats(),
    milestones: { xp: 0, level: 1, unlocked: [], completed: {} },
    settings: defaultGameplaySettings(),
    revisions: { terrain: 0, roads: 0, buildings: 0, zones: 0, districts: 0, decorations: 0, transport: 0, environment: 0 },
  };
}

export function addRoad(state: GameState, spec: NewRoadSpec) {
  const road = {
    ...spec,
    id: `road_${state.roads.length + 1}`,
    elevation: spec.elevation ?? ('ground' as const),
    heightOffset: spec.heightOffset ?? 0,
  };
  state.roads.push(road);
  return road;
}

