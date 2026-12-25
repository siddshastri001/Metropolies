# METROPOLIS — Architecture & Module Contracts (v1.0, build round 1)

This document is the shared contract for all modules. It is read-only for build agents. If a contract needs to change, write it on `docs/coordination/BOARD.md` and the lead will modify core.

## 1. Product and technology

- **Game**: METROPOLIS — stylized-realistic 3D city builder/simulator. Custom game architecture, custom WebGL2 renderer, deterministic-ish simulation, DOM/CSS HUD, procedural Web Audio.
- **Forbidden**: Unity, Unreal, Godot, any pre-existing game engine, Three.js/Babylon/Phaser/PixiJS. No fake buttons: every control must call real logic.
- **Runtime stack**: TypeScript (strict) + Vite 7 + raw WebGL2 + Canvas 2D (minimap) + DOM/CSS + Web Audio. Tests: Vitest. E2E: Playwright + system Chrome.
- **Target hardware**: must run at 30–60 FPS on integrated laptops using presets (Very Low → Ultra). Renderer must degrade gracefully (no shadows/post when disabled, fall back to simpler materials).
- **World**: 5 km × 5 km (`WORLD_SIZE=5000`), 500×500 planning cells (10 m), terrain grid 257×257, water plane, free-form spline roads, explicit buildings, decorations. Coordinates: X east, Z south, Y up. World spans [-2500, 2500] on X/Z. 1 unit = 1 metre.
- **Money**: displayed in ₹ (INR). All persisted finance values are in **₹ millions**. Starting career funds ≈ ₹250M; sandbox unlimited.
- **Time**: `state.time.totalMinutes`; 1 real second at 1× = 1 simulated minute. Day = 1440 min; month = 30 days. Day 0 starts 06:00 on 2026-04-01. Rendering continues while paused.
- **Coordinates for terrain grid**: sample `(ix, iz)` at `x = -2500 + ix/(res-1)*5000`, `z = -2500 + iz/(res-1)*5000`, row-major `iz*res+ix`.

## 2. Runtime flow (implemented by lead in `src/game/Game.ts`, `src/main.ts`)

```
main.ts
  ├─ create Game(canvas, uiRoot)          // state, subsystems, commands
  ├─ renderer = await createRenderer(canvas)
  ├─ camera = createCamera(canvas, w, h)
  ├─ ui = createUI({ root, canvas, game, camera, events })
  ├─ audio = new AudioEngine(events)
  └─ start loop
rAF loop:
  dtReal = clamp(now - last, 0, 0.1)
  fpsLimiter: skip frame if min interval for settings.fpsLimit not elapsed (0 = unlimited)
  game.tick(dtReal)      // advance clock, run UrbanSimulation then MunicipalSimulation in substeps, growth, autosave
  camera.update(dtReal)  // WASD/right-drag/wheel handled inside camera; UI calls camera methods for buttons
  perf = game.getPerformance()
  renderStats = renderer.render({
     camera: camera.getState(), time, weather,
     vehicles, pedestrians,            // from game.getRenderAgents()
     preview: ui.getPreview(), overlay: ui.getOverlay(), selection: ui.getSelection(),
     hover, undergroundView: ui.getUndergroundView(),
  })
  ui.update(dtReal)
```

- `camera` attaches its own listeners to the canvas for wheel, right/middle drag, WASD/QE, and keyboard. UI handles **left-button/pointer** interaction for tools and must switch camera left-drag on only for non-drawing tools. In `first_person` / `third_person`, clicking the canvas requests pointer lock inside the camera; UI tools must ignore left-button actions while `camera.isPointerLocked()` is true.
- UI owns active tool, overlay, selection, minimap, panels, previews. It calls `game.<commands>` for all mutations. It must never mutate `GameState` directly.
- `game.newGame/loadGame/importSave` replaces the state object and calls `renderer.setState(state)`, `camera.focusOn(...)`, `urban.reset(state)`, `municipal.reset(state)`, `audio` reacts, then emits `'state-loaded'`.

## 3. Core files (frozen, read-only)

- `src/core/types.ts` — every persisted entity and render/UI/tool type.
- `src/core/contracts.ts` — `GameCommands`, `GameApi`, `RendererApi`, `CameraHandle`, `UiDependencies`, `UiHandle`, `UrbanSimulationApi`, `MunicipalSimulationApi`, `AudioApi`.
- `src/core/geometry.ts` — spline sampling, `sampleRoadPath` (3D centreline incl. bridge/tunnel profile), `sampleRoadAtParam`, polygon & distance helpers, `formatMoney`, `formatNumber`, `angleDelta`, `rotateY`, `footprintAABB`, `pointInRotatedRect`, `hashString`, `cellCenter`, `worldToCell`, `clampWorld`.
- `src/core/zones.ts` — `ZONE_DEFS` (33 zones), `ZONE_INDEX`, `zoneCode`, `zoneFromCode`, `zoneDef`, `emptyCityStats`, `emptyDistrictStats`, `defaultWeather`, `defaultTime`.
- `src/core/settings.ts` — `GraphicsSettings`, `DEFAULT_GRAPHICS_SETTINGS`, `applyGraphicsPreset`, `GRAPHICS_PRESETS`, `FPS_LIMITS`, `RESOLUTION_OPTIONS`, `loadGraphicsSettings`, `saveGraphicsSettings`, `defaultGameplaySettings`, `elevationColor`.
- `src/core/events.ts` — `EventBus` with typed `notify` / `state-loaded` / `game-saved` events.

## 4. World module (`src/world/**` — owned by World agent)

Must not import from `render`, `sim`, `ui`, `audio`, `game`. May import `core/*`. Every function that mutates state must bump the right `state.revisions.*` counter.

### `src/world/terrain.ts`
```ts
export interface TerrainPresetDef { id: MapPreset; name: string; description: string; defaultWaterLevel: number }
export const TERRAIN_PRESETS: TerrainPresetDef[];
export function createTerrain(preset?: MapPreset, seed?: number, waterLevel?: number): TerrainState;
// heights + materials allocated, waterLevel set, revision 0. Must be deterministic for the same seed.
export function sampleHeight(terrain: TerrainState, x: number, z: number): number; // bilinear, clamped edges
export function terrainAt(terrain: TerrainState): (x: number, z: number) => number; // bound sampler (fast)
export function sampleMaterial(terrain: TerrainState, x: number, z: number): TerrainMaterial;
export function sampleTerrainNormal(terrain: TerrainState, x: number, z: number): Vec3;
export function slopeAt(terrain: TerrainState, x: number, z: number): number; // |gradient| (rise/run)
export function applyTerrainBrush(terrain: TerrainState, op: TerrainBrushOp): number; // returns number of samples affected; bumps revision
export function setTerrainHeight(terrain: TerrainState, x: number, z: number, height: number): void; // numeric elevation tool
export function terrainStats(terrain: TerrainState): { min: number; max: number; mean: number; waterFraction: number };
```
Presets required: `flat`, `rolling`, `mountain`, `valley` (river valley), `coastal` (sea + beach), `lakes`, `archipelago`, `river_delta`, `forest`. Each map must keep a reasonably flat buildable central area near (0,0) (starter town goes there) and cover meaningful water/relief. Brush: raise/lower/flatten/smooth/noise/paint; paint writes material; all use `op.radius`, `op.strength` (scaled per call; lead/UI call it repeatedly for drags), `op.falloff`; flatten uses `targetHeight`; smooth averages neighbours. Keep heights in [-40, 320].

### `src/world/roads.ts`
```ts
export const ROAD_TYPES: RoadTypeDef[];
export function getRoadType(id: string): RoadTypeDef; // fallback to first type
export function resolveRoadSpec(road: Pick<Road,'typeId'|'laneCount'|...>): RoadTypeDef; // type defaults + per-road overrides
export function defaultHeightOffset(elevation: RoadElevation): number; // ground 0, bridge 9, tunnel 9
export function defaultElevation(elevation: RoadElevation): RoadElevation;
export function validateRoadSpec(spec: NewRoadSpec, state: GameState, options?: { ignoreRoadId?: string }): { valid: boolean; error?: string; length: number; cost: number };
export function estimateRoadCost(spec: NewRoadSpec, terrain?: TerrainState): number;
export function roadMaintenance(road: Road): number; // ₹ millions per month
export function nearestRoadPoint(state: GameState, x: number, z: number, maxDist?: number): { roadId: string; x: number; z: number; t: number; dist: number; sample: RoadSample } | null;
export function findRoadAt(state: GameState, x: number, z: number, tolerance?: number): Road | null; // uses resolved half-width + tolerance
export function roadGeometry(road: Road, terrain: TerrainState, spacing?: number): RoadSample[]; // wraps sampleRoadPath(road, terrainAt(terrain), spacing)
export const ROAD_MATERIAL_LABELS: Record<RoadSurface, string>;
```
`ROAD_TYPES` must include at least: 2-lane residential street, narrow residential, 3-lane, 4-lane, 4-lane divided, 6-lane, 8-lane, 10/12/16/20-lane mega boulevards, 2/4/6/8/10-lane highways, one-way, bus-only, bicycle road, pedestrian street, service road, industrial freight road, toll expressway. Give each a stable id used by UI/renderer/traffic (e.g. `street_2`, `street_narrow`, `street_3`, `road_4`, `avenue_4d`, `road_6`, `road_8`, `boulevard_10`, `boulevard_12`, `mega_16`, `mega_20`, `highway_2`, `highway_4`, `highway_6`, `highway_8`, `highway_10`, `oneway_2`, `bus_only`, `bike_road`, `pedestrian_street`, `service_road`, `freight_road`, `tollway`, `expressway_4`). Bridge/tunnel allowed for all except pedestrian. Keep `costPerMeter` around ₹3k–₹28k (state currency is millions, so a 100 m street ≈ ₹0.4M).
Validation rules: within world bounds, length ≥ 8 m, no self-intersecting/degenerate (<1 m) points, road cost affordable unless sandbox/creative; reject duplicate exact endpoints except allowed intersections. Invalid geometry must be clearly reportable to the UI (`error`).

### `src/world/catalog.ts`
```ts
export const BUILDING_CATALOG: BuildingTemplate[];
export function getBuildingTemplate(id: string): BuildingTemplate | undefined;
export function templatesForCategory(category: BuildingCategory): BuildingTemplate[];
export function findZoneTemplate(zone: ZoneType, variant?: number): BuildingTemplate | null; // for auto-growth
export interface DecorationDef { kind: DecorationKind; name: string; category: 'vegetation'|'water'|'art'|'furniture'|'paths'|'play'|'garden'; cost: number; radius: number; brushPlaceable: boolean }
export const DECORATION_CATALOG: DecorationDef[];
export function getDecorationDef(kind: DecorationKind): DecorationDef;
```
Catalog goals (≥ 110 templates, unique stable ids):
- Residential (Indian + international): low/medium/high/luxury/affordable/suburban/highrise/mixed templates across `indian`, `european`, `american`, `east_asian`, `contemporary`, `futuristic` styles. Include Indian colonies, chawls, apartments, gated townships.
- Commercial: shops, restaurants, supermarkets, malls, hotels, offices, business towers, financial towers, cinemas/entertainment.
- Industrial: general/heavy/manufacturing/warehouse/logistics/agri/hi-tech/research (with pollution/noise/jobs).
- Healthcare: clinic, general hospital, multi-speciality, children's, maternity, cancer, cardiac, mental health, rehab, trauma/emergency, research hospital, medical college — varying `services:[{kind:'health', capacity, radius}]`, beds capacity in each `description`, cost/upkeep, jobs. Player can override capacity/staff/budget via building fields.
- Education: nursery, kindergarten, primary, secondary, high school, vocational, technical institute, college, engineering, medical, university, research university, public library, research lab — `services:[{kind:'education', capacity, radius}]`.
- Safety: small/standard/large police stations, traffic police, highway patrol, cybercrime, forensic lab, prison, court, emergency control centre; small/large fire stations, fire HQ, airport fire dept, industrial fire station, rescue centre, disaster management centre, flood control facility. `services` kinds `police`/`fire`.
- Utilities: coal/gas/nuclear/solar/wind/hydro plants + battery storage, substations; water treatment plant, pumping station, water tower, sewage treatment plant, drainage/stormwater station. Use `powerOutput`, `waterOutput`, `waterUse`, `sewageCapacity`, `powerUse`, pollution.
- Transport: bus stop, bus terminal, bus depot, railway station, freight station, metro station, tram stop, taxi stand, regional/international airport, cargo port, passenger port, parking. `transit` field.
- Government/tourism/sports: city hall, council house, tax office, police court, museum, monument, convention centre, stadium (cricket/football), arena, tennis complex, swimming complex, gym, theme park, zoo, aquarium, cinema, theatre, hotels/resorts, parks/playgrounds.
- Special: airport, port, observatory, botanical garden, etc.
Each template needs sensible `width/depth/height/floors/style/palette/cost/upkeep`, unlockPop, housing/jobs. Palette = 3 hex colours. Costs in ₹ millions: small house 0.3–1.2M, hospital 18–90M, university 45–120M, airport 180–450M, mega projects higher. `unlockPop` progression 0..60000. Indian region templates should carry `region:'indian'`, `style:'indian'`/`contemporary` and Indian names (e.g. "Ganesh Apartments", "Shri Ram Market", "District Hospital", "Chai & Snacks Corner"). No duplicate ids. `variant` picks by array index, and all 33 `ZoneType`s need at least one matching template with `zone` set (zone templates are used by auto-growth; optional but strongly desired).

### `src/world/buildings.ts`
```ts
export function buildingTemplateOf(b: Building): BuildingTemplate; // catalog or safe fallback
export function buildingFootprintCorners(b: Pick<Building,'x'|'z'|'width'|'depth'|'rotation'>): Vec2[];
export function canPlaceBuilding(state: GameState, template: BuildingTemplate, x: number, z: number, rotation: number, opts?: { ignoreId?: string; requireRoad?: boolean }): { valid: boolean; error?: string; snappedRotation?: number; cost: number };
   // checks: world bounds, terrain slope (<= ~22° or 0.4), not in water, within 70 m of a road (requires roadConnected), no overlap with existing buildings (OBB/SAT or AABB), not overlapping road corridor, unlockPop vs population (unless sandbox/creative).
export function isAdjacentToRoad(state: GameState, x: number, z: number, width: number, depth: number, rotation: number, maxDist?: number): { connected: boolean; roadId: string | null };
export function placeBuildingInState(state: GameState, templateId: string, x: number, z: number, rotation: number, opts?: NewBuildingOptions & { bypassChecks?: boolean }): { ok: true; building: Building } | { ok: false; error: string };
   // deduces district via districts.findDistrictAt, applies instant/construction status from state.settings, bumps revisions.buildings, updates stats if cheap. Does NOT charge money — Game handles funds before/after (it may pass constructionCost=0 when funds already charged).
export function findBuildingAt(state: GameState, x: number, z: number): Building | null;
export function recomputeBuildingRoadConnection(state: GameState, b: Building): void; // optional helper
export function upgradeBuildingInState(state: GameState, id: string, opts?: { free?: boolean }): { ok: true; cost: number; building: Building } | { ok: false; error: string };
```
Model footprint: local width along local X, depth along local Z, rotated by `rotation` around Y (see `rotateY` in core/geometry; be consistent with its sign convention).

### `src/world/districts.ts`
```ts
export function createDistrictInState(state: GameState, name: string, color: RGB, points: Vec2[]): { ok: true; district: District } | { ok: false; error: string };
   // validate >=3 points, area >= 10,000 m² ideally (>= 4 cells) or fallback 1000, polygon within world, no district overlap (or allow? default reject overlap). Name defaults handled.
export function findDistrictAt(state: GameState, x: number, z: number): District | null;
export function updateDistrictInState(state: GameState, id: string, patch: Partial<Pick<District,'name'|'color'|'policies'|'specialEconomicZone'|'taxHolidayUntilDay'|'incentives'>>): boolean;
export function removeDistrictInState(state: GameState, id: string): boolean;
export function assignBuildingsToDistrict(state: GameState): void; // re-evaluate b.districtId for all buildings
export function recomputeDistrictStats(state: GameState): void; // fill each district.stats from buildings/citizens/services; bumps revisions.districts? (not needed unless UI caches; keep stable)
```

### `src/world/save.ts`
```ts
export interface SerializedSave { format: 'metropolis-save'; version: number; savedAt: number; checksum: string; state: unknown }
export function serializeState(state: GameState): string; // JSON string; Float32Array/Uint8Array encoded compactly (base64 or number arrays); deterministic key order not required
export function deserializeState(json: string): GameState; // validates format/version/checksum/fields, migrates if needed, throws Error with clear message on corruption; rehydrates typed arrays
export function saveToLocalStorage(state: GameState, slot?: string): { ok: true; slot: string; bytes: number } | { ok: false; error: string };
export function loadFromLocalStorage(slot?: string): { ok: true; state: GameState } | { ok: false; error: string };
export function listSaveSlots(): { slot: string; savedAt: number; cityName: string; population: number; funds: number; mode: string; bytes: number }[];
export function deleteSaveSlot(slot: string): boolean;
export function backupCurrentSave(slot: string): void; // rotate .bak copy on save
export function exportState(state: GameState): string; // same as serialize plus download helper optional
export function importState(json: string): GameState; // throws on invalid
export const AUTOSAVE_SLOT = 'autosave';
```
Base64 helpers for typed arrays must be browser+Node compatible (no Buffer dependency). Saves must round-trip with identical numeric arrays and preserve all data. Guard localStorage quota.

## 5. Renderer module (`src/render/**` — owned by Renderer agent)

Exports from `src/render/index.ts`:
```ts
export async function createRenderer(canvas: HTMLCanvasElement): Promise<RendererApi>;
export { OrbitCamera, createCamera } from './OrbitCamera'; // createCamera(canvas, cssW, cssH): CameraHandle
```
`RendererApi` and `CameraHandle` are in `core/contracts.ts`. `OrbitCamera` should be exported from `src/render/OrbitCamera.ts` and implement `CameraHandle`; it attaches listeners in `attach(canvas)` (called by lead). It also needs `setGraphicsSettings?(settings)` so FOV/draw distance can update; expose `setFieldOfView(fovDeg)` or read from UI calling `camera.setFieldOfView`; `Game.applyGraphicsSettings` will call optional methods.

Renderer visual requirements (stylized realism, performance-scalable):
- WebGL2 context with antialias per setting, depth, stencil optional; clear error overlay if WebGL2 unavailable. Handle context loss gracefully.
- Procedural sky gradient with sun/moon position by time of day, stars, night lighting, fog matched to view distance/weather (rain streaks if weather precipitation, snow tint, cloud layer optional). Sun direction drives diffuse lighting and shadow map.
- Terrain: chunked/streamed mesh built from `TerrainState` (257×257). Vertex colors/materials from `TerrainMaterial`: grass variation, sand, rock by slope, soil, forest floor, concrete, snow; water plane at `terrain.waterLevel + weather.floodSurge` with animated waves, fresnel sky reflection, depth tint, shoreline foam approximation. Rebuild only when `state.revisions.terrain` or `setState`.
- Roads: build ribbon meshes for each road using `sampleRoadPath(road, terrainAt(state.terrain), spacing)` + `resolveRoadSpec` from `world/roads`. Include: road surface (asphalt with subtle procedural texture/noise), lane markings (dashed centre, solid edges, yellow median, zebra crosswalk near ends/intersections), sidewalks with kerbs, median strips, bike lanes tinted, bus lane tint, parking tick marks, streetlights at intervals (emissive lamps + pools of light at night), roadside trees when `trees`, tunnel portals, bridge railings and piers (for bridge elevation), toll booths optional. Draw with proper width per lane count; high lane counts must look correct. Use LOD/simplification by distance/quality (segment spacing increases in low presets).
- Buildings: procedural, architecture-aware meshes from `Building` + `BuildingTemplate`/catalog (import from `world/catalog` or embed lookup via `getBuildingTemplate`). Believable proportions from width/depth/height/floors; styles: modern glass towers with curtain-wall window grids, Indian buildings with chhatris/jali balconies/arched windows/domes/verandas, European classical cornices/pitched roofs, American brick/stepped towers, East Asian tiered roofs, futuristic curved modular stacks, industrial sheds/chimneys/tanks, hospitals with red cross/helipad, schools with playground colour, utility plants with cooling towers/solar panels/wind turbines (solar farm rows/wind turbines can be distinguished by template id/tags), stadium ovals, airport terminal/control tower/runway if `transit==='airport'`, port cranes if `port`. Window emission at night based on time-of-day and whether `b.powered`; variety from `b.variant` (hash) and palette/customColor. Construction status: unfinished frame with scaffolding/progress height. Destroyed/disabled dim. Details scale with `buildingDetail`.
- Decorations: instanced meshes for each `DecorationKind` (trees: layered cones/spheres with trunk; palms with fronds; neem broad canopy; bushes; flowerbeds; fountain with water; statue; monument; bench; streetlight; shelter; bollards; paths; playground; sign; barrier; terrace garden). Honour rotation/scale and treeDensity/grassDensity; scatter procedural grass tufts and wild trees on non-urban terrain seeded from world seed (density by preset, avoid roads/buildings/water, cull to view distance). Zone cells: subtle ground tint in overlay mode only; maybe low-opacity zone markers in zoning overlay; normal view should stay clean.
- Dynamic agents: instanced or batched vehicles from `frame.vehicles` (cars, taxis, buses, trucks, emergency with lights, bikes) and pedestrians from `frame.pedestrians` (simple capsule/block figures). Headlights/taillights at night or braking. Cap counts by `trafficVisualDensity` (deterministically skip extras). Vehicles must sit on roads using provided y/heading.
- Previews/selection: render `frame.preview` (road ribbon preview using sampleSpline/sampleRoadPath; circle discs/rings; polygons; boxes/ghosts; lines/dashed routes; model ghosts) with translucent colors (green/red validity), always on top-ish (depth test optional, slight y offset). Selection: highlight selected building/road with emissive outline/tint; district selection draw boundary lines if feasible.
- Overlays: when `overlay !== 'none'`, tint buildings/terrain using `state.environment.fields` (64×64, already normalized 0..1; sample bilinearly) and traffic/road congestion for `traffic`; elevation uses `elevationColor`; healthcare etc. use `fields.health`; power/water fields; `accessibility` use distance proxy from fields or compute; districts colored outlines optional. Overlay should be legible but not destroy the scene: blend tint on terrain + building emissive/alpha. Hide normal emissive window glow when overlay active if needed.
- Weather: rain (streaks/particles) when `precip >= 0.15`; snow tint; fog density from weather; darker storm lighting. Motion blur/DOF optional (can be no-op if disabled; when enabled implement subtle post effect if budget allows).
- Post: FXAA / MSAA per settings; simple tonemap/exposure, vignette, optional bloom-like additive glow for night emissives (can use additive sprites for street lamps/windows). Shadow map (1 directional cascade or single map, 1024–4096 by shadowQuality) — disable at 0. Dynamic resolution: if `dynamicResolution` and average frame > 22ms for a while, lower internal render scale down to 0.6× of `resolutionScale`; raise when < 13ms; renderer must not fight FPS limit.
- Resize/quality: handle resize, DPR cap 2; keep render calls low (aim < 250 draw calls at High). Cache static geometry; rebuild only on revision changes or `setState`. Shader compile failures must be logged clearly and skip that feature rather than freeze.
- Camera: `OrbitCamera` supports modes: aerial (free orbit + WASD pan + Q/E rotate + wheel zoom, target clamped to world), satellite (top-down, north-up, wheel zoom, WASD pan, right-drag rotates? keep top-down), street (clamped low orbit target on terrain at ~12–25 m height, right-drag look, WASD pan, wheel dolly), first_person (pointer-lock mouse look + WASD walk at eye height 1.7 m on terrain, Shift run, Space/C up/down in aerial not here), third_person (follows a walking avatar-like position at 4 m behind/2.2 m up, WASD moves, pointer-lock look), cinematic (slow auto-orbit around target, wheel zoom, any WASD cancels to aerial? keep slow orbit), road_inspection (low altitude 8–15 m looking along orbit, clamped). Transitions smooth. `focusOn(x,z,y?)` moves target. `screenRay` unprojects using current view/proj. Controls must not interfere with UI: camera listens on canvas for wheel/contextmenu/pointerdown only with button 1 or 2, mousemove/up on window, keys on window but ignores when event target is input/textarea/select or contentEditable. Right-drag must call preventDefault/contextmenu. Emit no DOM events required; UI reads `camera.mode`.
- Renderer initialization: compile shaders, create buffers, set defaults. If WebGL2 context creation fails, set `ready=false` and draw a friendly DOM overlay inside canvas parent.

## 6. Urban simulation (`src/sim/urban/**` — owned by Urban sim agent)

Exports from `src/sim/urban/index.ts`:
```ts
export class UrbanSimulation implements UrbanSimulationApi {
  constructor(seed?: number);
  reset(state: GameState): void;
  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: (text: string, kind?: NotificationKind) => void }): void;
  renderAgents(): { vehicles: RenderVehicle[]; pedestrians: RenderPedestrian[] };
  onStateChanged?(state: GameState): void;
}
```
No imports from `sim/municipal`, `ui`, `render`, `game`, `audio`. May import `world/roads` (for `nearestRoadPoint`, etc.) and core. Owns `state.traffic`, `state.transport`, `state.citizens`. Do **not** bump geometry revisions. Must be deterministic for a given seed when replayed (use internal seeded RNG; reset RNG in reset()). Performance: update called for every substep (dtMinutes can be 0.016–1). Keep per-update work bounded: rebuild road network cache only when `state.revisions.roads` changes; heavy aggregate updates can run every N simulated minutes or on day roll; detailed agents capped by `state.settings.detailedAgentsCap` (dynamic, default 700) and `simulationDensity`.

Requirements:
1. **Road graph & traffic**: build graph from `state.roads` (sample paths via `sampleRoadPath`, 3 m spacing; nodes/endpoints + geometric intersections where roads cross at similar elevation within ~8 m in XZ and ~3 m in Y). Vehicles spawned from active buildings with road connection and from traffic demand (cars per population, trucks from industrial/commercial, taxis, bikes). Each vehicle follows lanes on the correct side (right-hand traffic — India), selects routes via graph A*/Dijkstra toward destinations across the city; traffic lights at multi-road intersections (phase-based, with per-road queues), speed limits, congestion-based speed reduction (more vehicles on same road/sample => slower), car-following spacing, turning at intersections, acceleration/braking. Provide roadId → congestion values 0..1 in `state.traffic.roadCongestion`, averages, accidents occasionally at high congestion (spawn `TrafficAccident` and slow traffic near it until expired). Emergency vehicles respond from fire/police/health facilities when fires/crimes happen (can just spawn occasional emergency trips with siren). Detail agent count should stay manageable (e.g. max 180–400 active road vehicles, more at higher density). Distant/aggregate traffic also affects `averageSpeed`/`congestionIndex`. Traffic must react to road capacity and lane configuration. If the road network is empty, everything should degrade gracefully to zeros. `renderAgents()` returns at most ~220 vehicles (respect `trafficVisualDensity`) + pedestrians and is cheap (called each frame; build from current agents, do not rebuild geometry).
2. **Public transport**: `state.transport.stops` are snapped points on roads (`addTransitStop` calls command; Game validates coordinates via world helper or Urban helper export `snapStopToRoad(state,x,z): {x,z,roadId}|null` — export this). Routes: bus, tram, metro, train, taxi (lines sequence of stops). On `update`, build route paths along road graph between consecutive stops (for metro/train, may use straight/rail-like smoothed path snapped to road path if available); spawn/retire `TransitVehicle`s to match `route.vehicleCount`, move them along route loops with dwell at stops, capacity per mode (bus 45, tram 110, metro 320, train 480, taxi 4), board waiting passengers up to capacity, drop at stops. Passengers are actual commuter trips from citizens/aggregate demand: decide mode based on stop coverage near home/work, route directness, fare, and car ownership; track ridership per mode; monthly revenue (fare × passengers) and cost (vehicles × mode cost) accumulate into `state.transport.stats[mode]`; compute coverage field proxy. Taxi routes act as shared taxi stands. Airport/port/cargo facilities: buildings with `transit==='airport'|'port'|'cargo_port'` generate `airportPassengers`, `portCargo`, and `freightTons` based on attractiveness/connectivity/population/tourism; airport requires at least one airport building; values count toward stats. Update `TransportState.vehicles`.
3. **Citizens**: maintain detailed `state.citizens.citizens` up to cap (`settings.detailedAgentsCap`), derived from active residential capacity (`housing`); aggregate population fields for all housing. Each detailed citizen gets stable id, Indian + international names, age, householdId, homeBuildingId, education, income (based on job/building level/education), carOwned, commuteMode, activity. Daily schedule by hour: sleep at home, commute morning (~7–9), work/school (~9–17), shopping/leisure/healthcare visits, return (~17–20); unemployed search; students attend education facilities with capacity; sick citizens visit healthcare; tourists stay in hotels/visit attractions. Commuting/errands should produce visible pedestrian and vehicle agents (detail traffic) and consume transit capacity; in aggregate, always update counts: population (sum occupied housing in active buildings), households, workforce, employed/unemployed (match jobs), students, averageHappiness (based on employment, taxes, services coverage, utilities, pollution/noise, commute), averageIncome, migrationNet (move-ins when jobs/housing/demand strong and happiness high; move-outs when unemployed/high taxes/no services), tourists (hotels/tourism attractions + attractiveness), ageGroups. Implement building occupancy gradually (move-ins over days) or directly based on demand set by municipal; coordinate via fields: use `state.stats.demand` (updated by municipal) to decide move-in rate; jobs from active buildings; `state.municipal.finance`/`taxes` read-only. Update building.occupancy/jobsFilled as part of this. If municipal sim not run yet, still work from buildings alone.
4. Cross-module: read `state.stats.demand`, `state.municipal.taxes`, `state.services`, `state.weather` if present; never require them to be non-zero. Provide deterministic behavior on an empty state in < 5 ms per update. Keep heavy work (network rebuild, growth, full aggregate) on thresholds/min intervals (e.g. full aggregate every 10 sim minutes; network rebuild when road revision changes or every 5 sim minutes).
5. Notifications: use `ctx.notify` sparingly (major events like first bus route, accident, new migration wave) — not every tick.

## 7. Municipal simulation (`src/sim/municipal/**` — owned by Municipal sim agent)

Exports from `src/sim/municipal/index.ts`:
```ts
export class MunicipalSimulation implements MunicipalSimulationApi {
  constructor(seed?: number);
  reset(state: GameState): void;
  update(state: GameState, ctx: { dtMinutes: number; dtSeconds: number; notify: (text: string, kind?: NotificationKind) => void }): void;
  onStateChanged?(state: GameState): void;
}
```
Exports from `src/sim/municipal/catalog.ts` (UI imports these for labels):
```ts
export interface TaxDef { type: TaxType; label: string; short: string; description: string; defaultRate: number; min: number; max: number; category: 'property'|'business'|'consumption'|'utility' }
export const TAX_DEFS: TaxDef[]; // all 17 TaxType keys, defaults
export interface PolicyDef { id: string; label: string; description: string; monthlyCost: number; category: 'tax'|'housing'|'environment'|'transport'|'health'|'education'|'safety'; effects: string }
export const POLICY_DEFS: PolicyDef[];
export interface DepartmentDef { id: DepartmentId; name: string; head: string; baseBudget: number; description: string }
export const DEPARTMENT_DEFS: DepartmentDef[];
export interface ScenarioDef { id: string; title: string; description: string; mode: GameMode; startingFunds?: number; mapPreset: MapPreset; objectives: { id:string; label:string; kind: ChallengeObjectiveKind; target:number; key?:string; comparator?:'above'|'below' }[] }
export const SCENARIO_DEFS: ScenarioDef[];
export function createScenarioState(def: ScenarioDef, day: number): ScenarioState;
```
No imports from `sim/urban`, `ui`, `render`, `game`, `audio`. May import `world/*` (catalog, buildings, districts helpers) for facilities/costs. Owns `state.municipal`, `state.services`, `state.environment`, `state.weather`, `state.stats`, `state.milestones.xp/level/unlocked`, and `state.milestones.scenario` progress. Do **not** bump geometry revisions. Must be deterministic per seed/reset.

Requirements:
1. **Municipal initialization (`reset`)** should be idempotent: only fill missing/default parts (do not overwrite a loaded state). `Game.newGame` will create the full state via lead's factory and call reset; reset should ensure all records exist (taxes, finance, departments, services, environment fields, weather, stats) and seed defaults. Provide exported `createMunicipalState()`, `createServiceState()`, `createEnvironmentState()` helpers for the lead's factory if convenient (preferred names, also re-export from `index.ts`).
2. **Taxes & budget** (monthly rollover at day multiple of 30; also track current month):
   - `state.municipal.taxes` has all 17 rates in percent. Per-district overrides in `district.taxOverrides` (missing = city rate), `district.taxHolidayUntilDay` (no property/business tax while active), `specialEconomicZone` (e.g. -25% corporate/industrial + boosts growth), `incentives` e.g. `'housing_subsidy'`, `'green_industry'`.
   - Compute monthly revenue from real base values derived from buildings/citizens: residential property tax on housing value/rent, commercial/industrial property on business output, income tax on wages of employed residents, corporate on business profits, sales on commercial sales, tourism/hotel on visitors & hotel rooms, vehicle on car-owning households, toll on toll roads/highway traffic, parking on commercial/parking, transit_fare = share of transport fare revenue (coordinate via `state.transport.stats`), waste/water/electricity as utility charges tied to consumption, luxury property on luxury housing, land development tax on new construction. Every tax should contribute and be sensitive to rate changes (e.g. Laffer-ish: very high rates reduce compliance/business activity/land value and happiness/migration signals). Expose `taxBase` breakdown in finance period `incomeByType` with keys matching tax type names.
   - Expenses: service operating costs from buildings upkeep + department budgets (healthcare, education, police, fire, public works, transport, environment, finance) + loan repayments + policy costs + road maintenance (sum `roadMaintenance` from world/roads or approximate) + utility operating costs. `expensesByCategory` keys should include departments and `'roads'`, `'utilities'`, `'debt'`, `'policies'`.
   - `state.municipal.finance.funds` increases/decreases monthly (also update at month-end with `lastMonth`/`current` and push `history` point; keep last 120 points). If funds < 0, automatically take emergency loan or add debt up to limit; bankruptcy warnings via notify. `takeLoan`/`repayLoan` are implemented in Game by calling exported helper functions from your module if you provide: `takeLoanInState(state, amount): {ok, error?}`, `repayLoanInState(state, loanId, amount?)`, plus `setDepartmentBudgetInState(state, dept, amount)`, `togglePolicyInState(state, policyId)`. Export these.
   - Sandbox/creative modes: funds never go negative (keep ≥ 0 by implicit subsidy) and costs don't block; still show real accounting.
   - Update `state.stats.funds`, `debt`, `monthlySurplus`.
3. **Services**:
   - Health: facilities with `services.kind === 'health'` (capacity = beds/patients; radius coverage) — configured per-building via `capacityOverride`, `staffing`, `serviceBudget`; compute capacity, doctors/nurses/ambulances (from template tags/jobs/capacity heuristic), patients from population health need (age, pollution, sickness), waiting time, coverage (population within facility radius via road/euclidean distance; can compute by building coverage sampling), quality from staffing/budget. Update `state.services.health`.
   - Education: facilities with `services.kind === 'education'`; capacity students; demand from age groups (children/young adults); enrolment by capacity & coverage; teachers from jobs; schools/colleges/universities counts by template tags/category/level (`tags` includes 'school'|'college'|'university' if provided; fall back to template id/name); literacy/graduates; researchOutput; update `education` metrics. `state.citizens.students` may be set by urban sim; don't overwrite it except metrics use its demand.
   - Police: facilities `services.kind === 'police'`, capacity officers/patrol; crime rate depends on population, unemployment, low happiness, low coverage, and police staffing/budget; coverage; cases solved; prisons capacity from tags; update `police`.
   - Fire: facilities `services.kind === 'fire'`; coverage, response time, readiness; occasional building fires (weighted by building age/industrial/pollution/low fire coverage), persisted? Active fires can live in your module keyed by building id; count in `fire.activeFires`; extinguish over time based on capacity, notify player; effect on building status? Avoid changing geometry status permanently; can set `b.status='disabled'` while burning and restore; fire coverage protects. Disasters if `settings.disastersEnabled`: rare floods during storms (raise `weather.floodSurge` and damage? keep to stats/notify) and heatwaves.
   - Waste: produced from population/commercial/industrial, collected capacity from waste facilities (`wasteCapacity`/services kind waste), recycling fraction, landfill capacity/usage, processing; uncollected reduces happiness/environment; update `waste`.
   - Utilities: power plants (`powerOutput`), solar/wind/hydro (output varies with weather/time: solar daytime & clear, wind with windSpeed, hydro with water), battery storage; demand from buildings/population/industry scaled by time of day/weather (heating/cooling). Water facilities (`waterOutput`), demand; sewage (`sewageCapacity`). Connection: a building is served for power/water if network capacity is sufficient globally AND it lies within reach of at least one utility facility (distance ≤ 1400 m through air or simply nearest facility reach; for sewage service radius wider). Use a weighted allocation when short: buildings nearest/priority; set `b.powered`/`b.watered` booleans and update coverage in `utilities`. Expose `computeBuildingUtility(state, b)` if useful. No facilities → coverage 0 and buildings unpowered/unwatered. Utility charges revenue as above.
4. **Economy & business**: aggregate GDP, business confidence, inflation, exports/imports, production, commercial sales, industrial output, tourism (visitors from hotels/attractions/attractiveness/policies/weather, occupancy, revenue), employment summary (jobs from buildings, labor force from citizens, unemployment), demand indices (residential/commercial/industrial/office 0..100) driven by jobs, unemployment, income, taxes, happiness, existing supply (housing units, commercial/industrial floorspace/jobs), land value. Land value derived from services coverage, pollution/noise, traffic, taxes, parks/attractions; update `state.stats.demand` and other CityStats. Businesses' `revenue/expenses/profit` on commercial/industrial buildings should be updated monthly so UI building panels show real numbers.
5. **Government & approval**: departments budgets/priority/satisfaction; policies with real effects (at least: lower taxes/higher services raise approval; pollution, traffic, unemployment, uncollected waste, high taxes lower approval; policies give targeted modifiers and monthly costs). Complaints generated periodically from real low metrics (category/text/severity) capped ~20; resolved when cause improves. Approval = weighted satisfaction of services, taxes, economy, environment + policy effects; elections every 4 years (1440 days, or shorter for scenario? use 1440) recording result in `elections`. `state.stats.approval`.
6. **Weather & environment fields**: weather state changes every ~2–5 sim hours based on season (day/30-day year seasons), temperature by season/hour, wind, cloud, precipitation; storm/flood surge; heatwave in summer; use `settings.weatherEnabled` (if false keep clear/mild). Environment: air pollution from industry/power/traffic/waste, water pollution from sewage overflow/industry, noise from roads/airports/industry/traffic, green space from parks/forest/terrain material, overall indices 0..100. Recompute the 64×64 `environment.fields` at a throttled rate (e.g. every 15 sim minutes or when revisions change): normalized 0..1 influence maps for overlays: traffic (from `state.traffic.roadCongestion` and road density), air (pollution bad -> high), noise, crime, landValue, health, education, fire, power, water, transit (stop/route coverage), employment, population, safety. Bump `fieldsRevision`.
7. **CityStats & milestones**: keep `state.stats` refreshed each update (throttled); XP/level from population/services; unlock list by population thresholds (e.g. 0, 500, 2000, 8000, 20000, 50000, 100000) and `BuildingTemplate.unlockPop` availability; scenario objectives progress from stats; completed objectives trigger notify. Respect `sandbox | creative` (extra starting funds handled by Game). Use `ctx.notify` sparingly and meaningfully (monthly budget summary only when deficit, first hospital, fires, election, achievement).

## 8. UI/Tools module (`src/ui/**`, `src/tools/**`, `src/styles.css`, `index.html` — owned by UI agent)

Exports from `src/ui/index.ts`:
```ts
export function createUI(deps: UiDependencies): UiHandle;
```
`deps.game` implements `GameApi`; `deps.camera` implements `CameraHandle`; `deps.events` is `EventBus`. `#ui-root` overlays the canvas. You own `index.html` (must keep `<canvas id="viewport">`, `#ui-root`, `#boot-screen` with `#boot-bar`/`#boot-status`, and `<script type="module" src="/src/main.ts">`; put fonts via Google Fonts link or system fonts; no external JS libs). `src/styles.css` imported from `src/ui/index.ts` or main (prefer from `src/ui/index.ts` via `import '../styles.css'`).

Visual direction: premium modern city-builder HUD — deep glass/navy panels (`#0b1220`/`rgba(12,20,34,.82)`), warm amber/teal accents, crisp typography (Inter/Manrope via Google Fonts with system fallback; tabular numbers), subtle borders/blur/shadows, small animated pops; must remain readable over bright 3D scene. No images required — use inline SVG icons (build icons via simple SVG paths or emoji-free glyphs) and CSS. Layout:
- **Top bar**: city name (editable), settlement tier + population, treasury funds and monthly surplus (green/red), approval/happiness, RCI demand mini-bars, date/time + day, weather/season + temperature, speed controls (pause/1×/2×/3×/5×/10× active highlight), performance FPS chip (click opens dashboard), camera mode chip, menu (save/load/new game/settings/help).
- **Left vertical toolbar**: icon buttons with labels/tooltips for: Select/Inspect, Terrain, Roads, Zoning, Districts, Buildings (Construction), Services, Utilities, Transport, Decorations, Economy & Taxes, Government, Data Overlays, Settings. Active state highlight. Opens a **left flyout panel** (collapsible) with tools/palettes; keep canvas usable.
- **Contextual tool options bar** (bottom or top under bar): options for active tool (brush size/strength/falloff/material/elevation; road type, curve/elevation mode, bridge/tunnel, snapping, rotation; building rotation; district color/name; route mode).
- **Right inspector panel** (when something selected): city overview or building/road/district/route inspector with real editable fields wired to commands (building: name, capacityOverride, staffing slider, serviceBudget, level, customColor, modules toggles solar/garden/parking/rooftop, upgrade/duplicate/remove, stats; road: resolved type, lane count/one-way/speed/elevation/height, upgrade-road-type select, remove; district: name, color, per-tax overrides for all 17 taxes, policy toggles, stats, remove; transit route: vehicle count, fare, color, active, remove; stop: remove).
- **Management dashboards** (opened from toolbar, right-side or large modal panels): Economy & Taxes (citywide 17 tax sliders with revenue estimates, budget summary, income/expense breakdown, history sparkline via canvas/SVG, loans take/repay), Government (approval, departments budgets sliders, policies toggles with costs/effects, complaints, elections), Services dashboards (health/education/police/fire/waste metrics, facility counts, coverage bars; clicking a facility type selects a palette), Utilities (power/water/sewage capacity/demand/coverage bars, build palette), Transport (mode tabs bus/tram/metro/train/taxi/air/sea, routes list, ridership/revenue stats, create-route tool, stops), Statistics (population, employment, GDP, tourism, traffic, environment, buildings, roads; sparkline or bars from history), Data Overlays (grid of overlay modes).
- **Minimap** (bottom-left): Canvas 2D rendering terrain (from heights at 64×64 or 128×128, water, elevation shade), roads (sampled polylines by type), building dots (by zone/category color), districts outlines, transit routes; viewport frustum/camera marker; click/drag to focus camera (`camera.focusOn`). Toggle zoom? size ~220×220. Overlay mode colors minimap accordingly. Keep update ≤ 5 Hz unless camera moved.
- **Performance dashboard** (modal/popover): FPS, frame time, sim ms, render ms, CPU/GPU/RAM/VRAM if present (show "N/A" otherwise), simulated citizens/vehicles, sim speed, draw calls, triangles, instances; sparkline of FPS over last 60 samples (canvas). Also graphics quality quick preset select.
- **Settings modal**: Graphics presets (Very Low → Ultra, Custom auto-selected on manual change), every graphics control from `GraphicsSettings` with proper input types (selects/sliders/toggles): resolution, fullscreen mode (apply via Fullscreen API if available; windowed/borderless/fullscreen), resolution scale, texture, shadow, lighting, reflection, AA, AO, post-processing, water, vegetation, grass/tree density, building/vehicle/pedestrian detail, traffic density, view distance, LOD, draw distance, volumetric, motion blur, DOF, render quality, FOV, dynamic resolution, VSync, FPS limit (FPS_LIMITS), volumes. Gameplay settings (construction sim, instant construction, disasters, day/night, weather, autosave, auto-grow, simulation density, detailed agent cap). Save slots UI (save/load/delete/export/import via textarea/file). Keyboard shortcuts list (WASD/arrows pan, Q/E rotate, wheel zoom, 1-5 speed? use Space pause, R rotate, X delete, Ctrl+Z/Y undo/redo, Ctrl+S save, Esc cancel tool/close, G overlay cycle, F focus, H help). Show controls in help panel.
- **Notifications/toasts** (top-center or bottom-right stack, auto-dismiss, colored by kind) subscribed to `events.on('notify')`; error results from commands also toast. First-run hint/brief onboarding overlay (dismissable) explaining controls; do not block the scene permanently.
- **Tool controller (`src/tools/ToolController.ts`)**: translate pointer events on canvas into real placements/edits using commands; uses `camera.screenRay` + terrain height sampling (`sampleHeight` from `world/terrain`) for ground hit. Must ignore pointer events when `event.target !== canvas` or pointer started on UI; canvas receives pointer events only when clicking 3D view. On pointer move, update previews continuously. Tools:
  - `select`: click picks building/road/district/stop/route (use `findBuildingAt`, `findRoadAt`, `findDistrictAt` from world); drag left = camera orbit when enabled (`camera.setLeftDragEnabled(true)` only for select/camera tools; false for drawing tools). Show inspector; Esc clears.
  - `terrain`: raise/lower/flatten/smooth/noise/paint modes; continuous brush on left drag (throttle ~30 ms via rAF/pointermove); circle preview with radius; material picker; numeric elevation "Set height" button for a selected point? Provide elevation readout under cursor + a "Set elevation" action button applying to brush/flatten target. Undo group starts on pointerdown, ends on pointerup. Bump revisions handled by Game.
  - `road`: choose road type from flyout (searchable/grouped by category, lane count, cost/m shown). Modes: Straight (2 clicks), Curve (click start, click end, then move to bend midpoint / click) and Freeform spline (click start, move to add bend points, double-click or Enter to finish; right-click / Esc removes last point; Backspace too). Elevation mode ground/bridge/tunnel + height offset. Live preview via `sampleSpline`/Terrain; validation from `game.addRoad` only on commit, preview validity by local check (not enough funds/world bounds can be approximated). Show length & estimated cost in options bar. Snapping: to existing road endpoints within 12 m (world helper `nearestRoadPoint`), grid snap 5 m toggle, snapping angle 15° toggle. `updateRoad` not needed for drawing; allow redo via undo. After commit stay in tool for chaining.
  - `zoning`: choose zone from ZONE_DEFS grouped by category with colors; brush radius; drag paints via `game.paintZone(x,z,radius,zone)` throttled and undo-grouped; eraser option (`null`); circle preview colored by zone; overlay auto-switch to none or keep (zones are visible in zoning mode; renderer draws preview only — for persistent zone visualization, UI can draw a 2D overlay? Better: renderer shows colored ground quads for zone cells when overlay === 'zoning'? Not in OverlayMode. We can keep overlay none; simplest: while zoning tool active, UI sets preview polygon? Too many cells. Add persistent city zone visibility via overlay? Renderer can always show zoned cells as subtle tinted ground quads when `zones.revision` changes — include in renderer work: draw zoned cells as faint ground-colored overlays near built areas; plus stronger when overlay none. We'll tell renderer agent to draw subtle zone tint for all zoned cells. Good; no OverlayMode change needed.)
  - `district`: draw polygon by clicks (preview polygon); double-click/Enter closes; then prompt inline in options bar for name; color auto from palette or chosen; call `game.createDistrict(name,color,points)`. Esc cancels; Backspace removes last point. Also district select via select tool.
  - `buildings`: palette from BUILDING_CATALOG grouped by category/residential etc with search, filter by region (Indian/International) and style, lock/unlock display by population (if locked, show requirement; still allow click if sandbox). Ghost preview `{kind:'box'...}` using template dims + validity from `canPlaceBuilding` (import from world/buildings). Click places via `game.placeBuilding(template.id,x,z,rotation)`; R rotates 45° (Shift+R -45° or 90° steps; use 15° with Shift? Keep R = 45°); Alt duplicate last; tool stays active. Also quick buttons "Move" and "Upgrade" for selected building: move mode picks once and calls `game.moveBuilding`; upgrade calls `game.upgradeBuilding`.
  - `transport`: route creation: choose mode (bus/tram/metro/train/taxi), click on road to add stop (snap via world `nearestRoadPoint`, then `game.addTransitStop` immediately or stage? creating stop then route). Flow: "New route" tool: each click adds stop via `game.addTransitStop(x,z,mode)` and appends returned id to draft; marker previews; double-click/Enter finishes and calls `game.createTransitRoute(mode, stopIds, name)`, Esc cancels (leave created stops or remove them via `removeTransitStop`; clean up draft stops on cancel). Vehicle count option auto = max(1, round(routeLength/450)). Also "Stop" tool for single stops, select stops/routes for inspector. Use `state.transport` for lists.
  - `decorations`: palette from DECORATION_CATALOG grouped; single placement (click, R rotate, [ ] scale) and brush mode (circle, density, randomized placement via `game.addDecorations` batch on drag). Preview model/circle.
  - `service`/`utility` palettes: reuse buildings placement tool with category-filtered catalog (healthcare, education, safety, utility, transport facilities, government, tourism, sports) — selecting palette item switches building tool ghost; no separate code path.
  - `camera tools`: buttons for camera modes (Aerial, Satellite, Street, First-person, Third-person, Cinematic, Road inspection) call `camera.setMode`; show active mode.
  - Keyboard: R rotate, Esc cancel/clear, Space pause, 1–5 speed presets? (1=1x,2=2x,3=3x,4=5x,5=10x, 0 or Space toggles pause), Ctrl+Z/Y undo/redo, Ctrl+S save, Delete removes selection (building/road/decoration depending), G cycles overlays, F focuses selected, U toggles underground view (hides ground/buildings above 0? actual handling in UI/renderer: pass `undergroundView` to renderer; renderer renders road/elevated hidden/semi-transparent so tunnels visible), B toggles budget/performance? Do not trigger shortcuts while typing in inputs.
  - **Undo groups**: call `game.beginUndoGroup(label)` before a gesture/placement and `game.endUndoGroup()` after; for clicks call begin+command+end. Do not leave groups open.
  - **Blocking**: while a modal is open or pointer lock is active, ignore canvas tool clicks. Use a translucent UI layer; never register window pointer listeners that steal canvas events beyond your needs.
- **State reading**: read live state from `game.getState()`; UI update loop refreshes topbar/inspector values at 4–10 Hz, toasts immediate. Persist UI-local prefs (panel collapsed, performance panel open, tutorial dismissed) in localStorage. On `state-loaded`, close inspector dialogs and re-render palettes, selection cleared. UI must be fully functional with keyboard and mouse, robust to empty state (no NaN, no crash when no roads/buildings/routes).
- **No fake controls**: every button/toggle/slider calls a real command or changes a real tool option. If something is purely informational, style it as text, not a button.

## 9. Lead integration (`src/game/**`, `src/main.ts`, `src/audio/**`)

- State factory + starter city (`src/game/newGame.ts`), Game class implementing `GameApi`, undo/redo, growth, progression/scenarios, saves, autosave, FPS limiting, perf sampling, audio engine, E2E.
- Lead will wire all modules and resolve issues after agents finish.

## 10. Definition of done for round 1

- `npx tsc --noEmit` passes for the whole repo (lead fixes cross-module gaps).
- `npm test` passes all agent tests.
- `npm run build` succeeds.
- Browser smoke test (Playwright): app loads, WebGL canvas renders a non-empty city scene, no console errors, speed controls change time, road/zone/building tools work, settings apply, save/load round-trips.
- Every owned file is meaningful code; no TODO-only placeholders for major features described above. If something is partially implemented, say so explicitly in the Handoff section (truthful status).
