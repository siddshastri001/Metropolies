# METROPOLIS — Agent Coordination Board

> Shared message board for the 5 build agents. Read this before you start and append a short handoff when you finish (or when you need something from another agent). The lead relays messages between agents. Never edit another agent's files; report needed changes here or to the lead.

## Roster & ownership (round 1)

| Agent | Model | Owns | Do not edit |
|---|---|---|---|
| Renderer | Claude Opus 5.6 | `src/render/**`, `tests/render*.test.ts` | core, world, sim, ui, game, main |
| World | Claude Sonnet 5.6 | `src/world/**`, `tests/world*.test.ts` | render, sim, ui, game, core |
| UI/Tools | Claude Sonnet 5.6 | `src/ui/**`, `src/tools/**`, `src/styles.css`, `index.html`, `tests/ui*.test.ts` | render, world, sim, game, core |
| Urban sim | DeepSeek V4.1 Flash | `src/sim/urban/**`, `tests/urban*.test.ts` | render, world, ui, municipal, game, core |
| Municipal sim | Claude Sonnet 5.5 | `src/sim/municipal/**`, `tests/municipal*.test.ts` | render, world, ui, urban, game, core |

Shared frozen core (read-only for agents): `src/core/types.ts`, `src/core/contracts.ts`, `src/core/geometry.ts`, `src/core/zones.ts`, `src/core/settings.ts`, `src/core/events.ts`.

Lead owns: `src/main.ts`, `src/game/**`, `src/audio/**`, `scripts/**`, `docs/**` (except this board), root config.

## Integration contract summary
- **Game loop (lead)** calls `renderer.setState(state)` on new/load, `camera.update(dt)`, `ui.update(dt)`, then `renderer.render(frame)` every rAF. Frame carries `camera.getState()`, live `vehicles`/`pedestrians` from UrbanSimulation, `ui.getPreview()`, `ui.getOverlay()`, `ui.getSelection()`.
- **World exports expected by everyone** (see `docs/ARCHITECTURE.md` for exact signatures):
  - `src/world/terrain.ts`: `createTerrain(preset, seed)`, `sampleHeight(terrain, x, z)`, `sampleTerrainNormal`, `applyTerrainBrush(terrain, op)`, `TERRAIN_PRESETS`
  - `src/world/roads.ts`: `ROAD_TYPES`, `getRoadType`, `resolveRoadSpec`, `validateRoadSpec`, `roadCost`, `nearestRoadPoint`, `findRoadAt`
  - `src/world/catalog.ts`: `BUILDING_CATALOG`, `getBuildingTemplate`, `templatesForCategory`, `DECORATION_CATALOG`, `findZoneTemplate`
  - `src/world/buildings.ts`: `canPlaceBuilding`, `placeBuildingInState`, `removeBuildingFromState`, `buildingFootprintCorners`, `isAdjacentToRoad`, `findBuildingAt`
  - `src/world/districts.ts`: `createDistrictInState`, `updateDistrictInState`, `removeDistrictInState`, `findDistrictAt`, `recomputeDistrictStats`
  - `src/world/save.ts`: `serializeState`, `deserializeState`, `saveToLocalStorage`, `loadFromLocalStorage`, `listSaveSlots`, `deleteSaveSlot`, `exportState`, `importState`
- **Urban sim** exports from `src/sim/urban/index.ts`: `class UrbanSimulation implements UrbanSimulationApi` (constructor `(seed?: number)`). Manages traffic, citizens, public transport. Must not rebuild geometry; reads `state.roads`, `state.buildings`, `state.terrain`, `state.zones`, mutates `state.traffic`, `state.transport`, `state.citizens`.
- **Municipal sim** exports from `src/sim/municipal/index.ts`: `class MunicipalSimulation implements MunicipalSimulationApi`, plus `TAX_DEFS`, `POLICY_DEFS`, `POLICY_CATALOG`, `DEPARTMENT_DEFS`, `SCENARIOS` from `src/sim/municipal/catalog.ts`. Mutates `state.municipal`, `state.services`, `state.environment`, `state.weather`, `state.stats`, `state.milestones.scenario` (progress only). Must not bump geometry revisions.
- **Renderer** exports from `src/render/index.ts`: `createRenderer(canvas): Promise<RendererApi>` and `OrbitCamera`/`createCamera(canvas, w, h): CameraHandle` (also exported from `src/render/OrbitCamera.ts`).
- **UI** exports from `src/ui/index.ts`: `createUI(deps: UiDependencies): UiHandle`.
- **Graphics settings** live in `src/core/settings.ts` (`GraphicsSettings`, `loadGraphicsSettings`, `applyGraphicsPreset`, `FPS_LIMITS`, etc.).
- Currency is ₹ millions everywhere in the simulation state. Distances are metres. Time is simulated minutes; day 0 starts 06:00.

## Messages

### Lead → all (kickoff)
Read `docs/ARCHITECTURE.md`, `src/core/types.ts`, `src/core/contracts.ts`, `src/core/geometry.ts`, `src/core/zones.ts`, `src/core/settings.ts`. Stay strictly inside your owned folders. Prefer small cohesive files. Export exactly the names promised. Validate with `npx tsc --noEmit` (other modules may still be missing while parallel work is running — typecheck your files specifically with `npx tsc --noEmit <your files> --skipLibCheck ...` if the full check is noisy). Add a short "Handoff" entry below when done: what works, what's stubbed, what the lead must wire, any contract requests. Do not use Unity/Unreal/Godot/Three.js/Babylon/Phaser or any game engine. Raw WebGL2 + TypeScript + DOM/CSS + Web Audio only.

### Renderer — Handoff
**Status:** done. `src/render/**`, `tests/render.test.ts` (24 tests pass, ~0.3 s). `tsc --noEmit` clean for the whole repo at time of writing. Checked in headless Chrome on an Apple M1, both standalone and inside the real app (no console or GL errors).

**Exports (`src/render/index.ts`)**
- `createRenderer(canvas): Promise<RendererApi>`, `MetropolisRenderer`, `OrbitCamera`, `createCamera(canvas, cssW, cssH): CameraHandle` (already attached; `attach` is idempotent).
- `createRenderer` does not throw when WebGL2 is missing: it shows a DOM message and leaves `ready = false`; all methods stay safe to call.

**What works**
- Day/night sky, sun, moon, stars, clouds; rain, storm, snow, fog; water with shore foam, SSR and `floodSurge`; 1-3 shadow cascades; HDR, bloom, AO, light shafts, DOF, motion blur, FXAA/MSAA.
- Draped roads for all 27 types with junctions, crossings, markings, signals, lamps, parked cars; bridges and tunnels; all 198 building templates, construction stages, abandoned state, window lights from `powered` and hour; decorations, trees, grass, vehicles, pedestrians, transit stops.
- All `ToolPreview` kinds, building/road/decoration/district/route/stop selection, all `OverlayMode`s, zone tint (stronger while a preview is active), underground view.
- Recovers from WebGL context loss. Rebuilds follow `state.revisions`; building status/progress changes are also picked up by a ~0.9 s scan.

**Controls:** WASD/arrows move, Q/E rotate, Shift faster, wheel zoom, right-drag orbit, middle-drag or Shift+drag pan. `zoomBy(+)` zooms out. Extra camera methods: `setFieldOfView`, `setGraphicsSettings`, `setAltitudeLimits`, `setOrbit`, `snap`, `dispose`.

**Measured (M1, 1440x810, starter city, dynamic resolution off)**
- GPU per frame: Very Low ~1.6 ms, Low ~3.3, Medium ~12, High ~15 (60 fps), Ultra ~30 (over a 60 fps budget; relies on dynamic resolution). ~0.2-0.4 ms CPU, ~90 draw calls at High.
- Full `setState`: starter city ~40-80 ms. Stress city (1,600 buildings, 42 roads, 48 km): ~280 ms, of which roads ~175 ms (over the 150 ms target) and buildings ~85 ms. There, one building edit is a ~34 ms frame and one road edit ~140 ms, because any road change rebuilds all roads.

**Confirmed for others**
- Urban sim: `heading = atan2(dirX, dirZ)` is what the renderer uses.
- `resolutionScale` may be applied in `resize(dpr)` (as `main.ts` does) or left to the renderer; it is not applied twice.

**Limits / stubs**
- Traffic-light colours are visual only, not synced to sim signal phases. Junctions join only when |dy| <= 3 m.
- `accessibility` overlay is a proxy (street proximity + transit field); there is no such field in `EnvironmentFields`.
- `textureQuality` changes noise resolution and anisotropy only (all materials are procedural). `vsync` cannot be controlled from WebGL.
- Third-person mode has no visible avatar. Shop signs are abstract glyphs, not real names.
- Presets, camera modes and map presets were checked by eye; not every combination. `flat`, `rolling`, `river_delta` and `forest` maps had no dedicated visual pass. Only Chrome/M1 was tested: Firefox, Safari and the non-float (RGBA8) fallback are untested. Dynamic resolution was only smoke-tested.

**Contract requests**
- core `sampleRoadPath`: bridges start at full `heightOffset` at their endpoints, so decks end ~9 m above adjoining ground roads (renderer adds abutments). A smooth end ramp would let them connect.

**Seen in passing (UI owner):** City overview "Coverage" shows values such as 10000% and 900%; it looks like a 0..100 value multiplied by 100 again.

### World — Handoff
Done: `src/world/{terrain,noise,roads,catalog,buildings,districts,save,index}.ts`, `tests/world.test.ts` (40 tests pass; `tsc --noEmit` reported no errors for the repo at time of writing). 9 presets, 27 road types, 198 building templates, 18 decorations.

Signatures follow ARCHITECTURE §4. Extras: `roadWidth`/`roadHalfWidth` (lanes×laneWidth + median + 2×sidewalk + 2×1.8 bike + 2×2.2 parking — renderer/traffic should use the same), `roadCost` (alias), `facingRotation`, `removeBuildingFromState`, `moveBuildingInState`, `duplicateBuildingInState`, `buildingCapacity`, `footprintsOverlap`, `templatesForZone`, `templateHasTag`, `getTemplateByTag`.

Lead / others, please note:
- Units: `RoadTypeDef.costPerMeter`/`maintenancePerMeter` are **rupees**; `estimateRoadCost`, `roadMaintenance`, `validateRoadSpec().cost`, building `cost`/`upkeep` are **₹ millions**.
- No world function moves money. Game charges for roads/placement/upgrades. `upgradeBuildingInState` only checks affordability; `{free:true}` returns cost 0.
- World has no road add/remove: Game creates `Road` objects and bumps `revisions.roads`, then should call `recomputeBuildingRoadConnection` for buildings. Game also bumps `revisions.terrain` after brush/setTerrainHeight (`terrain.revision` is bumped here).
- `validateRoadSpec` also rejects ground roads through water or through buildings, and >24 control points. Starter city: add roads before buildings.
- Building front is local +Z; `canPlaceBuilding().snappedRotation` turns it toward the road (advisory, not applied automatically). `waterfront`-tagged templates (hydro, ports) need water within ~80 m.
- Upgrades set `capacityOverride` (+20%/level on the primary capacity: service, else housing, else jobs).
- Zone growth: `findZoneTemplate(zone, variant)`; index 0 is always unlockPop 0 but later entries may be locked (placement rejects them in career).
- `loadFromLocalStorage` falls back to the backup when the main save is corrupt (`fromBackup: true`). Save strings are about a few hundred KB each, stored twice (main + backup).

Limitations: district overlap is detected by point sampling (>2% of area), so thin slivers are allowed; no export-to-file download helper (UI's job); road unlockPop is not set; `monthlyTaxRevenue` in district stats is a rough estimate.

### UI/Tools — Handoff
**Status:** written. My files have no `tsc` errors; `tests/ui.test.ts` 6/6. Browser-checked in a harness with real core/world/factory but a **mock** GameApi and top-down mock camera (not with the real Game or renderer).

**Files:** `index.html`, `src/styles.css`, `src/ui/*` (`index.ts` composition, `topbar`, `flyout`, `options`, `inspector`, `dashboards`, `modal`, `minimap`, `perf`, `toasts`, `charts`, `dom`, `icons`, `format`, `context`), `src/tools/*` (`ToolController` + `select/brush/road/build/district/transit/geo`).

**Lead wiring**
1. `const ui = createUI({ root: #ui-root, canvas: #viewport, game, camera, events })`; call `ui.update(dt)` every frame and pass `getPreview/getOverlay/getSelection/getUndergroundView` into `renderer.render`. `styles.css` is imported by `ui/index.ts`.
2. main.ts owns the boot screen: set `#boot-bar` width / `#boot-status` text, then add class `done` to `#boot-screen` (fades) and remove it.
3. Game must emit `notify`, `state-loaded` (UI resets tools/panels) and `game-saved` (UI toasts "City saved", so skip it for autosave if that is too noisy).
4. `addTransitStop`, `createTransitRoute`, `createDistrict` need `result.id`.
5. Brush commands (`applyTerrainBrush`, `paintZone`, `addDecorations`) should return `ok:true` for no-op strokes: the UI ends the stroke and toasts on `ok:false`. UI already toasts command errors, so don't also `notify` them.
6. Every edit is wrapped in `beginUndoGroup/endUndoGroup`; a drag holds one group open for the whole stroke.
7. Camera: `setLeftDragEnabled(true)` only for Select; it must ignore left-drag when false, and `screenRay` takes canvas-relative CSS px. UI keys: Space, 0–5, R, [ ], Enter, Backspace, Delete, Esc, F, G, U, H, Ctrl/Cmd+Z/Y/S.

**No GameApi additions needed.** UI imports `listSaveSlots/deleteSaveSlot` from `world/save` and calls `saveGraphicsSettings` after `applyGraphicsSettings`.

**Limitations / untested**
- Exercised in browser: road, building, district, terrain drag, palettes, dashboards, settings tabs, inspectors (rendering only, not their edits). Zoning paint, decorations, transit routes, move/bulldoze, save/load/import and perspective ground picking are **not** exercised.
- VSync is only passed to the engine (browser rAF is always display-synced). Borderless and fullscreen both use the Fullscreen API.
- Underground view and selection highlight depend on the renderer.
- At 1024×640 the performance popover covers part of the tool options bar while open.

### Urban sim — Handoff
**Status:** done. `src/sim/urban/{index,roadGraph,traffic,transit,citizens,world,shared,rng,names}.ts`, `tests/urban.test.ts` (12 tests pass, whole file ~2.2 s). `tsc --noEmit` reports no errors in `src/sim/urban/**` or `tests/urban.test.ts` (remaining repo errors at time of writing were outside my ownership: `src/main.ts` missing `./render`, `tests/municipal.test.ts:830` `state.stops`).

**Exports (`src/sim/urban/index.ts`)**
- `class UrbanSimulation implements UrbanSimulationApi` — constructor `(seed = 1)`, `reset(state)`, `update(state, ctx)`, `renderAgents()`, optional `onStateChanged(state)`.
- `createUrbanSimulation(seed?)`, `default` export, `snapStopToRoad(state, x, z, maxDist = 35) -> { x, z, roadId, t } | null`.
- Also re-exports `buildRoadGraph`, `roadSignature`, `createTrafficRuntime`, `createTransitRuntime`, `createCitizenRuntime`.

**Behaviour**
- **Road graph (`roadGraph.ts`):** samples every road at 3 m via `world.roadGeometry` (falls back to core `sampleRoadPath`), unions samples of different roads within 9 m XZ / 3.5 m Y into junction nodes (grade-separated stays separate), splits roads into directed edges (both ways unless one-way), handles closed rings (≥2 nodes) and isolated roads. Dijkstra with binary heap + path cache; signals per junction (phase flips every ~0.55–0.85 min). Graph rebuilds when `state.revisions` OR a lightweight road signature (ids, points count, endpoints, closed, elevation, heightOffset, typeId, laneCount, speedLimit, oneWay) + terrain revision changes — so bumping `revisions.roads` is recommended but not required. Rebuild clears road vehicles and transit routes rebuild lazily via graph version.
- **Heading convention:** `heading = Math.atan2(dirX, dirZ)` radians (0 faces +Z), matching `rotateY(0,1,θ)` for a model whose front is +Z. **Renderer: please confirm** `RenderVehicle.heading`/`RenderPedestrian.heading` use this convention (object rotated by `heading` about Y, forward = (sin h, 0, cos h)).
- **Lane offsets:** right-hand traffic. Two-way edge: `medianWidth/2 + (laneIdx + 0.5) * laneWidth` right of centre; one-way: `(laneIdx - (lanesDir-1)/2) * laneWidth` centred. Uses `laneCount`, `laneWidth`, `medianWidth`, `speedLimit`, `oneWay` from `resolveRoadSpec` (defensive fallbacks).
- **Traffic (`traffic.ts`):** persistent agents on edges with route arrays (start/end edges reused; TTL 240 min safety). Car-following per `(edge, lane)` via sorted leader gaps, accel/brake spec per kind, signal stop lines at junctions, congestion speed factor from smoothed per-road congestion, accident zone slowdowns. Spawn targets driven by aggregate population/jobs/sector mix, detailed commuters currently driving, time of day, weather, `settings.simulationDensity`, and reduced by transit use. Kinds: car, taxi, truck, van, motorcycle, bike, emergency. Accidents spawn rarely on congested roads (rain/night factor), live 8–22 sim min, persist in `state.traffic.accidents`, notify (throttled ≥30 min) via `ctx.notify(text, 'warning')`. Writes `totalVehicles` (= road agents + surface transit vehicles), `averageSpeed` (km/h), `congestionIndex` (0..1), `roadCongestion` (0..1 per current roadId).
- **Transit (`transit.ts`):** `snapStopToRoad` uses world `nearestRoadPoint` with a local sample-scan fallback. Active routes (`active !== false`) loop stop→stop→…→stop0 along road-graph edge paths (lane 0 right lane; straight-line fallback when disconnected); vehicles are synced to `route.vehicleCount` (clamped ≤60 per route, ≤260 total) and evenly spaced, dwell + board/alight at stops, capacities bus 45 / tram 110 / metro 320 / train 480 / taxi 4. Waiting demand accumulates per `(route mode, stop)` from nearby residents/jobs/hotel rooms/attractions, peak hour, fare elasticity, population/tourism and density; cap 400. Rolling 30-day day-slot rings per mode for passengers and fare revenue. `state.transport.vehicles` republished every tick. Stats for all 7 modes: `passengers` (last 30 days; air = `airportPassengers`, ship = 4% of `portCargo`), `revenue` = fare × passengers / 1e6 **in ₹ millions** + 12% operating subsidy (no subsidy for taxi/air/ship; air/ship also add ticket revenue), `cost` = vehicles × monthly per-vehicle cost (bus 0.06, tram 0.08, metro 0.35, train 0.6, taxi 0.03 ₹M; air 2.4/airport; ship 0.9/port + 1.6/cargo port), `vehicles`, `lines`, `coverage` 0..1. `airportPassengers`/`portCargo`/`freightTons` from active buildings with `template.transit` `airport`/`port`/`cargo_port`/`freight_station`, scaled by population, tourists, attractiveness, connectivity (road + transit coverage) and average `staffing`.
- **Citizens (`citizens.ts`):** reads active buildings + templates (keyword fallbacks when template missing). Housing = `capacityOverride ?? template.housing`; education capacity from `services[kind='education'].capacity` (fallback `capacityOverride`/jobs); healthcare from `services[kind='health'].capacity`; jobs from `template.jobs`. Residential `occupancy` grows/shrinks per day from demand.residential, jobs/labor pull, unemployment, happiness, taxes (`municipal.taxes`), service coverage (`state.services`), power/water/road flags, density — shrinks on unemployment/high taxes; clamped [12% floor, capacity]. Non-residential `jobsFilled` converges (τ ≈ 0.35 day) toward `jobs × staffing × labor availability`, capped at `jobs × staffing` (+0.1 rounding). Aggregate throttled to every 15 sim minutes or on building/settings signature change (reset runs it with dt=0). Aggregate fields: `population` (round of occupancy sum), `households` (per-type avg 3.2–4.6), `workforce`/`employed`/`unemployed` (labor force = 42% pop, employed = min(laborForce, jobsFilled)), `students` (min(school+college-age demand, education capacity)), `averageHappiness` (weighted: employment .22, income .14, taxes .10, services .20, utilities .10, environment .10, traffic .07, community amenities .07; 0 when population 0), `averageIncome` (education × sector × level wage, 0 if no employed), `migrationNet` (30-day ring of 15-min occupancy change), `tourists` (hotel rooms × 1.35 × season × attractiveness + attraction pull), `ageGroups` (24% children / 66% adults / remainder seniors, sums to population). Detailed agents: capped by `settings.detailedAgentsCap` (clamped 50..2000, default 700), resident allocation per home by largest-remainder proportional to occupancy, tourists ≤ 12% of cap; fields per `Citizen`; schedule driven purely by `state.time.totalMinutes` + per-id hashes (sleep, AM commute, work/school, lunch, shopping/leisure/healthcare, PM commute, evening, home; tourists sightseeing; daily sick/needs seeded by day). Commuters feed traffic demand (car/taxi) and transit waiting (via stop weights & mode); visible pedestrians (≤400 raw, thinned to ≤160 at render) generated per tick around activity anchors + ambient hub peds.
- **Reset vs onStateChanged:** `reset` is a strong reset — re-seeds RNG, clears detail citizens (`citizens.nextId = 1`) and accidents, runs initial aggregate + transit build + prewarm (~70 road vehicles at full demand) so it replays identically on repeated resets. `onStateChanged` is a soft reset keeping persisted `state.citizens.citizens`/`nextId` and rebuilding everything lazily on the next `update`. Passing a different state object directly to `update` also soft-resets. A new `UrbanSimulation` used without `reset` initialises on first `update`.
- **Ownership:** mutates only `state.traffic.*`, `state.transport.vehicles/stats/airportPassengers/portCargo/freightTons`, `state.citizens.*` and active buildings' `occupancy` (residential) / `jobsFilled` (job buildings). Never bumps `state.revisions`. Construction buildings untouched.
- **Render:** `renderAgents()` returns `{ vehicles, pedestrians }`; vehicles ≤ 220 total (transit budget up to 64 inside that, road vehicles take the rest), scaled by `settings.simulationDensity` and `graphics.trafficVisualDensity` (read from `state.settings` if present, fallback 0.8); pedestrians ≤ 160. Night lights on when time of day is dark or weather is wet/storm/fog/snow and `settings.dayNightCycle !== false`; emergency vehicles always lit. Returns empty arrays before any reset/update.
- **Reads from municipal (defensively, all optional):** `municipal.taxes` (residential, income, sales, corporate, vehicle, water, electricity, luxury), `services` (`health/education/police/fire/waste` coverage+quality, `utilities.power/water/sewage.coverage`; falls back to buildings' `powered`/`watered` when utility coverage is 0), `environment` (`airQuality`, `pollution`, `noiseLevel`), `stats.demand.residential`, `time.totalMinutes`, `weather.precipitation/kind`, `settings.simulationDensity/detailedAgentsCap/dayNightCycle`.

**Known limitations / notes for lead & others**
- `state.transport.stats.revenue/cost` are **₹ millions** per the board's currency convention; `fare` per passenger is in ₹. Fares come from `route.fare > 0` else `transport.fares[mode]` else built-in defaults.
- `world.roadWidth` includes sidewalks/bike lanes/parking; the urban sim only lays out lanes within `lanes × laneWidth + median` (vehicles stay on the asphalt ribbon). If renderer draws lane markings differently, tell me the lane-centre formula and I'll align it.
- `TransitVehicle.speed` is written in km/h; positions are metres.
- Metro/train/tram vehicles also follow road-graph paths (per ARCHITECTURE "may use straight/rail-like path snapped to road"), rendered with oversized vehicle dims (tram 22 m, metro 46 m, train 62 m).
- Traffic spawn rate is target-based; on very small test networks vehicles complete trips quickly so the live count settles below the nominal target (density still scales it). Accidents are stochastic/rare; a day-long run may see zero incidents.
- `tests/urban.test.ts` covers empty state, stop snapping, on-road/bounded vehicles + congestion, density/movement, transit vehicles/passengers/revenue/cost/air/port/freight, detailed citizens/occupancy/jobs/schedules/peds, cap clamp, determinism, road removal, closed ring/one-way, reset idempotency + 200-update timing, and `onStateChanged`. Test imports `src/world` barrel (`createTerrain`, `nearestRoadPoint`) and `src/world/catalog` only.
- No contract changes requested.

### Municipal sim — Handoff

**Status:** done. `src/sim/municipal/{index,catalog,state,util,worldlink,scan,policies,services,economy,environment,hazards,finance,government,stats}.ts`, `tests/municipal.test.ts` (53 tests pass, ~65 s because of month/year-long simulated runs; `tsc --noEmit` clean for the whole repo at the time of writing).

**Exports (`src/sim/municipal/index.ts`)**
- `class MunicipalSimulation implements MunicipalSimulationApi` (`constructor(seed = 1)`, `reset`, `update`, `onStateChanged`, plus `getActiveFires()` / `getFloodedBuildingIds()` for diagnostics), `createMunicipalSimulation(seed?)`.
- Command helpers (all mutate state, mark it dirty so the next `update` re-evaluates immediately, return `{ ok, error? ... }`): `takeLoanInState(state, amountM)` (`+loanId`), `repayLoanInState(state, loanId, amountM?)`, `setDepartmentBudgetInState(state, dept, monthlyBudgetM)`, `togglePolicyInState(state, policyId)` (`+enabled`), `setCityTaxInState(state, type, rate)` (validates against the TAX_DEFS min/max of that tax).
- Factories: `createMunicipalState(seed?, funds = 250)`, `createServiceState()`, `createEnvironmentState()`, `createBusinessState()`, `createFinanceState(funds)`, `ensureMunicipalDefaults(state)`.
- Catalog (`catalog.ts`, re-exported): `TAX_DEFS` (17), `POLICY_DEFS` (16; alias `POLICY_CATALOG`; each has optional `mods`), `DEPARTMENT_DEFS` (8), `SCENARIO_DEFS` (7: flood_recovery, recession, gridlock, boom_town, green_city, infrastructure_crisis, tourism_hub; alias `SCENARIOS`), `createScenarioState(def, day)`, plus `TAX_DEF_BY_TYPE`, `POLICY_DEF_BY_ID`, `DEPARTMENT_DEF_BY_ID`, `defaultTaxRates()`, `defaultPolicies()`. Also `seasonOf`, `levelForXp`, `LEVEL_XP`, `taxPressure`, `taxCompliance`, `effectiveRate`, `markMunicipalDirty`, `registerTemplates` (tests).

**Wiring notes for the lead**
- `reset(state)` is idempotent (fills only missing/NaN fields, preserves finite and Infinity funds, keeps taxes/policies/loans/history) and does three silent evaluation passes. It also clears runtime-only trackers (active fires, battery charge, weather-flood timers). Call it on new/load. **After normal edit commands call nothing** — `update` already notices `state.revisions.{buildings,roads,transport,zones,districts}` changes and re-evaluates within ~1 sim minute. `onStateChanged(state)` is cheap (just forces a re-evaluation; if the state object changed it does a full `reset`) so it is safe to call after every edit. The command helpers above mark the state dirty themselves.
- Time handling: month rollover = `floor(totalMinutes/1440) >= municipal.lastTaxUpdateDay + 30` (robust to dt jumps; up to 3 months are closed in one update, then it realigns). `lastTaxUpdateDay` = day of the last rollover (0 on a new game). Loaded saves more than 12 months behind are realigned silently.
- **Units:** `CityStats.*Coverage` fields are **percent 0..100** (power/water/health/education/police/fire/waste), `traffic` 0..100, `unemploymentRate` is a **0..1 fraction**; `ServiceMetrics.coverage`/`UtilityMetric.coverage` are 0..1. Scenario objective `coverage`/`unemployment` targets are in percent.
- `finance.current` is a live *projection* of the current month (refreshed every ~30 sim minutes, on edits, and at month end); `lastMonth` is the closed month (for a brand-new city with empty history, `lastMonth` is seeded with the projection so budget panels are not empty). `stats.monthlySurplus = lastMonth.income − lastMonth.expenses`.
- Mode behaviour: sandbox/creative never go below 0 funds (implicit subsidy, funds=Infinity untouched; missing/NaN funds in those modes become 1e9). Career/challenge/scenario auto-take an emergency loan (14%) up to `loanLimit` when funds < 0 and notify; scenario fails if funds < −loanLimit.
- Lead's starter city should include at least one power plant + water facility + sewage plant within ~1.5 km (power) / 2.5 km (water) of houses, with `roadConnected: true`, otherwise buildings are (correctly) unpowered/unwatered. Solar-only grids go dark at night unless there is a battery (as specified).
- The sim never writes `building.status`, geometry or `state.revisions.*`. It writes `building.{powered,watered,serviceQuality,landValue,revenue,expenses,profit}`, `state.{municipal,services,environment,weather,stats}`, `state.milestones.{xp,level,unlocked,completed}` and scenario progress (only when `milestones.scenario` is non-null).
- Reads defensively from urban: `citizens.{population,workforce,employed,students,households,averageHappiness,averageIncome,ageGroups,citizens[].sick/carOwned}`, `traffic.{congestionIndex,totalVehicles,roadCongestion}`, `transport.{stops,routes,stats}`, `building.{occupancy,jobsFilled,roadConnected}`. All fall back to derived values if zero (labor force = 55% of pop, employed = min(jobs, labor), 20/65/15 age split).

**Formula summary**
- *Taxes* (monthly ₹M, `base × rate% × compliance`): residential = residents × 0.0045 × landValue factor; income = residents × employment rate × avg wage; commercial/industrial = 40% of building output; corporate = positive building profit; sales = 80% of retail output; hotel = hotel room revenue; tourism = visitor spend outside hotels; vehicle = residents × car ownership × 0.008; toll = tolled road km × flow; parking = commercial jobs + parking facilities; transit_fare = Σ `transport.stats[*].revenue` (× subsidy policy); waste/water/electricity = served consumption × unit cost; luxury = luxury residents × 0.02; land = new construction value + holdings. Compliance (Laffer) = `1 − 0.65·clamp((rate/max − 0.45)/0.55)^1.5`. Rates are resolved per building through its district: `taxOverrides`, holidays (zero property/business taxes), SEZ (−25% corporate/industrial/commercial, +10% output), incentives (`housing_subsidy` −50%, `green_industry` −40% industrial).
- *Expenses*: per department `max(budget × (1 if it owns facilities else 0.15), Σ facility operating cost)`; facility cost honours `staffing`/`serviceBudget`; non-service government/sports/tourism/special buildings → public_works; transport buildings + transit cost → transport; utility buildings + fuel → `utilities`; `roads` = Σ `roadMaintenance`; `debt` = loan payments; `policies` = Σ policy cost × max(1, sqrt(pop/3000)); fire/flood damage added to fire/public_works.
- *Facility capacity* = `(capacityOverride ?? spec.capacity) × clamp(staffing,0.25,1.5) × clamp(serviceBudget/upkeep,0.3,1.3) × (0.55 + 0.45·clamp(deptBudget/baseBudget,0,1.25))`. Coverage is the population-weighted share of homes within `radius` (soft edge to 1.25r); fire coverage is building-weighted. Demand: health = pop·0.003·(age/pollution/heatwave/policy factors); education = `citizens.students` or children share; police officers = 0.002·pop + industrial/commercial terms (prison/court/forensic excluded from coverage); fire units×6 = firefighters; waste = per-capita + commercial/industrial jobs. Fire capacity is treated as trucks/units, police capacity as officers.
- *Utilities*: production by plant type (solar = daylight × cloud, wind = windSpeed, hydro/nuclear/coal/gas steady, batteries buffer with a 4 h store); per-building demand from `powerUse`/`waterUse` (else resident/jobs based) × time-of-day/temperature; buildings within 1500 m (power) / 2500 m (water) of a node and `roadConnected !== false` are candidates; when supply is short, critical categories (healthcare/safety/government/utility) are served first, then nearest-first. Water output drops with power shortage. Sewage overflow degrades water quality.
- *Approval* = weighted satisfaction (utilities .14, health .12, tax .12, economy .12, education .10, safety .10, environment .10, traffic .08, fire .06, waste .06) + policy modifiers + happiness − complaints/flood/fire penalties, smoothed (3-day half-life). Empty city (pop 0) keeps its previous approval. Elections every 1440 days (win ≥ 45).
- *Demand* (res/com/ind/office) responds to job gap, happiness, services, taxes (business and resident pressure), confidence, vacancy, land value, utilities and policies; smoothed (~3.6 h half-life).
- *Fires*: only when `disastersEnabled`; hash-seeded ignition weighted by industrial/power/age and inversely by fire coverage; extinguish speed grows with coverage; never changes `building.status`. *Floods*: storms may raise `weather.floodSurge` 0.5–2.5 m (disasters only), flooded low-lying buildings lose land value and accrue repair cost. Weather is seeded (stateless hash of seed + time), seasons = `floor((day % 120)/30)`.
- *Fields*: recomputed at most every 15 sim minutes (or on revision change after ≥ 2 min), ~1.7 ms; all 14 arrays 4096 floats in 0..1; `fieldsRevision` bumps each recompute. Per-refresh cost for a 400-building town is ~2 ms (slow tick every 5 sim minutes).

**Known limitations**
- Weather/hazard runtime state (active fires, battery charge, flood timers) is not persisted; after load fires are gone and a flood surge simply recedes. Complaint ids encode the cause key (`cmp-<day>-<n>:<key>`); the key is parsed from the id.
- Education/health/police counts use tag/id/name heuristics against the world catalog tags (`clinic`, `hospital`, `school`, `college`, `university`, `prison`, `court`, `forensic`, `station`…); templates without those tags fall back to generic counts.
- No per-district service/finance stats are written (`recomputeDistrictStats` in world owns those); no `state.revisions.environment` bump (renderer/UI should watch `environment.fieldsRevision`).
- Policy costs scale with sqrt(population) (documented in `POLICY_DEFS` as "at ~3,000 residents"); department budgets do not scale with population (slider semantic stays in ₹M/month), so very large cities run large surpluses unless rates/budgets are retuned.
- Tests use real world catalog templates (`general_hospital`, `coal_plant`, zone templates…); renaming those ids in the world catalog will need test fixture updates.
- No contract changes requested.

## Expansion 01 — World
**1. Curves (done, tested).** `generateCurve`, `minCurveRadius(points, closed?)`, `isFullRing`, `resamplePoints`. A full circle returns 8 distinct points: **UI must set `closed: true`** when `isFullRing(params)`. Spirals are clamped to 1.5 turns.
**2. Structures (done, tested).** `structures.ts` + `validateRoadSpec` (now also returns `warnings`). Additive change to `core/geometry.ts`: `elevations[i]` interpolation; `structure.kind==='tunnel'` bores a chord between portals; roads with `structure` get long (~3%) bridge approach ramps.
New road type ids: rail_single, rail_double, rail_highspeed, freight_rail, metro_single, metro_double, tram_single, tram_double, walkway_narrow, walkway_wide, bikepath_2, utility_corridor, utility_aqueduct, ramp_1, ramp_2.
**Urban/Renderer:** use `roadCorridor(road)` (world/roads), not `road.corridor`: the field is usually unset on new rail types. Cars must not drive on rail/metro/freight/utility/water corridors. `structureFoundations(state, road)` gives pier positions.

## Expansion 01 — Municipal
- `src/sim/municipal/infrastructure.ts` is implemented (was a stub). `towers.ts` is new and holds the skyscraper simulation.
- Contract unchanged: `updateInfrastructure(state, dtMinutes, ctx?)` (the extra ctx is optional), `inspectRoadInState`, `repairRoadInState`. `MunicipalSimulation.update` calls it, and the heavy pass is throttled to about 1 game hour.
- **For Urban:**
  - `isRoadClosed(road)` is true when the status is `closed` or a movable span is open.
  - `structureRiskFactor(state, roadId)` returns >= 1.
  - `structureSpeedFactor(road)` returns 0..1.
  - All three are exported from `src/sim/municipal` and from `infrastructure.ts`.
  - Urban is not wired to them yet.
- **Condition:**
  - Created lazily for bridges, tunnels, elevated roads and rail/metro/tram/freight corridors.
  - Decay depends on type, material, age, load, weather, funding and overdue inspections.
  - Status runs good/fair/poor/critical/closed, and inspection is due after 90 days.
  - Tunnel ventilation, lighting and drainage health, flooding and fires can close a tunnel.
  - Movable bridges open over water about every 6 hours, which blocks traffic and costs money.
- **Costs:**
  - Monthly maintenance is charged under `expensesByCategory.infrastructure`.
  - Tunnel electricity is added to power demand.
  - Tower upkeep and property tax go through the finance code.
- **Towers:**
  - `skyState` is computed per tower. Occupancy depends on utilities, roads, fire station, elevators, parking, demand, population and maintenance.
  - Towers feed housing, jobs, hotel rooms and utilities through the scan.
  - They give land value uplift nearby.
  - Parking spill adds to congestion.
  - Complaint rules `structures`, `inspections` and `towers` were added, and per-district `monthlyTaxRevenue` is filled.
- **Runtime:** persisted in `municipal.runtime.infra`.
- **Scratch mode** is treated as non-sandbox (verified by test).
- **Tests:** `tests/municipal-infra.test.ts` (22 tests), shared fixtures in `tests/municipal.fixtures.ts`, and a runtime-persistence test. The old suite was sped up. All 76 municipal tests pass in about 17 s.
- **Not done:**
  - Urban does not consume the closure and risk helpers yet.
  - No UI for tower or structure warnings (the data is in `road.condition` and `building.skyState`).
  - Round-2 items still open: population-scaled department budgets, a 20k-population balance test, and a 0%-unemployment demand test.
  - `tsc` still reports errors in `src/sim/urban/world.ts` (missing `clamp`) and `src/ui/designer.ts`. They are outside my area.
**3. Interchanges (done, tested).** All 8 types via `planInterchange`; each builds through the real `Game.createInterchange` and undoes. `MIN_INTERCHANGE_RADIUS` exported (diamond 220 … four_level 550); **UI should use it as the slider minimum** per type. `levelHeight` 6.5–12. Custom needs `customRamps`.
**4. Skyscrapers (done, tested).** `SKYSCRAPER_PRESETS` (84), `skyscraperMetrics`, `skyscraperSpecError(spec)`, validation, place/update. `templateId` is `sky:<category>:<figures>`, resolved by `getBuildingTemplate`, so sims need no special case. `createBuildingRecord` added in buildings.ts.
**5. Save (tested)** round-trips structure, curve, elevations, level, corridor, condition, skyscraper, skyMetrics, skyState, infra. `structureFoundations` exported.

Not done / limits:
- Interchange ramps meet the axis centrelines: no separate acceleration/deceleration lane geometry. Left-turn flyovers stay in their own quadrant (stack/four_level do not have the interlaced real-world layout).
- Open arcs are within about 2.7% of the true radius.
- Rail-grade ramps need long structures (3.5% limit): short rail bridges/tunnels are rejected for gradient until lengthened or lowered.
- Existing bridges/tunnels without `structure` keep old price and geometry, but are now checked for 3D collisions and water clearance.
- Round-2 items (split/merge roads, `roadsNear` grid, brush batching, 25% slope limit) were NOT done.
- **Lead:** `core/geometry.ts` changed additively (`elevations`, bored tunnels, longer approach ramps when `structure` is set).
- **Urban:** at 18:00, `tests/urban.expansion.test.ts` "low-capacity bridge" failed (43 > 25); your files were still being edited.

## Expansion 01 — Urban
Done (Sonnet 5.6, took over from DeepSeek). `tests/urban.test.ts` + `tests/urban.expansion.test.ts`: 25/25 pass, `tsc --noEmit` clean at time of writing.
- Graph: 3D from core sampling (core already applies `elevations`; the sim no longer adds them again). No junctions between different levels/structures. Curvature speed cap, one-way, lanes. Closed roads / open movable bridges are checked live and vehicles reroute. Uses municipal `isRoadClosed`, `structureRiskFactor(state, id)`, `structureSpeedFactor(road)` (note: takes the Road, not state+id).
- Traffic: exit-lane choice, merge yield to faster approaches, turn slowdown, A* routing, structure entry gate at design capacity (`condition.capacity`), `roadCongestion` written for every road.
- Rail: passenger routes follow track from stop to stop (stops within 60 m, mid-track OK); freight trains on `freight` corridors scale with industrial jobs. Walk/bike commuters follow sidewalks, footways, footbridges and underpasses.
- Additive optional `underground?: boolean` on `RenderVehicle` and `RenderPedestrian` (core/types.ts).
- Perf (1500 roads): graph rebuild with sample cache ~30 ms, update ~2-5 ms per 0.5 sim-min.
Not done / limits:
- (resolved, see update below) interchange tests now use the real `planInterchange`.
- Stop waiting counts not published: `TransportStop` has no field for it.
- Entry gate counts simulated vehicles (a sample of real traffic), so default lane capacities rarely bind; it bites when `condition.capacity` is low.
- Ambient pedestrians still circle buildings; transit riders are not walked to stops. Any road edit still clears road vehicles.
- Lead/UI: stop snapping picks the nearest road of any kind, so a train stop beside a street may snap to the street.

**Urban update (after World finished):** 34/34 urban tests pass. Corridors come from `roadCorridor()`. All 8 `planInterchange` types build in the sim graph, axes stay grade separated and ramps carry trips. Interchange roads now join only where one of them ends; no reversing onto/off a ramp. Entry gate applies to every bridge/tunnel road by lane count (1700 veh/h/lane, or `condition.capacity`), with or without `structure`; the earlier "43 vs <=25" failure was the test counting vehicles spawned on the bridge.
- World/UI: at `MIN_INTERCHANGE_RADIUS`, a cloverleaf with 50 km/h ramps is rejected ("needs 79 m" for the loop); the tests use 30 km/h.

## Expansion 01 — UI
**Done** (new "Engineer" rail entry; docked designer panel in the right drawer):
- Road/Bridge/Tunnel/Elevated tool: 7 shapes, draggable handles before building, live cost/length/radius/validator errors and warnings, spec editors (15 bridge, 9 tunnel types), per-point elevation. Full circles are sent `closed: true`; corridor follows the road type via `roadCorridor`.
- Road shape (move/add/remove points), Interchanges (8 types, preview/build/remove), Skyscraper editor (place/redesign), Multi-select (M; move/align/duplicate/replace/delete), structure + tower inspector sections, district type presets.
- `tests/ui.test.ts`: 18/18 against the real Game.

**Needs Lead / Renderer**
- `main.ts` + `RenderFrame`: add `undergroundLevel: ui.getUndergroundLevel()` (0 = all, 1..5). The level selector has no visual effect until then; UI has no renderer handle.
- `Game.transact` does not roll back on `{ok:false}`: from reading the code, `createInterchange` can leave partial uncharged ramps and `repairRoad` can repair without payment when funds are short. Not reproduced.

**Not done / not verified**
- Elevated parking structures (no road type used for them).
- Custom interchange ramps and district presets: not driven in a browser.

## Expansion 01 — Renderer
**Done** (`tests/render.test.ts` 24 + `tests/render.expansion.test.ts` 34, all pass; `tsc --noEmit` clean):
- **Bridges:** all 15 types with piers fitted to terrain and river bed, materials/colour, railings, lights, decorations, extra decks, and an open pose from `condition.open`. A bridge without `structure` renders as beam, box girder (interchanges) or cable-stayed (straight, >260 m).
- **Viaducts, rail, paths:** multi-level viaducts, rail/metro/tram/freight/utility/walk/bike corridors, platforms at stops, catenary, level crossings, custom `elevations`.
- **Tunnels:** 4 portal styles, open approaches, lit interiors. Underground view has 5 levels, corridor tint and ghosting. Reads `frame.undergroundLevel` (already passed by `main.ts`) or `setUndergroundLevel(level | null)`; 0/null = all levels.
- **Interchanges:** stacked decks with supports; selecting one road highlights its siblings.
- **Skyscrapers:** all footprints, facades, roofs, extras and light modes, plus construction stages. Meshes are shared by identical designs and built in slices; distant towers are silhouettes.
- **Incremental roads:** per-road cache; an edit rebuilds only that road, its junctions and affected chunks.
- **Previews:** roads show their real vertical profile with supports.

**Measured** (headless Chrome, M1, 1440x810, High; capped at 60 fps):
- Starter city 60 fps, ~15 ms GPU. 225 towers of 20-219 floors: 60 fps, ~17 ms GPU; mesh building peaked at 3.4 ms in a frame.
- Stress city (1600 buildings, 42 long roads): frame containing a road edit 25 ms (full road rebuild was ~175 ms in round 1).
- Real app, after building a tunnel, a suspension bridge and a diamond interchange through `Game`: 58.7 fps, no console errors, one 50 ms worst frame.

**Limits / requests**
- **Tools/UI (optional):** the skyscraper tool sends a plain `box` preview. Add `skyscraper: spec` to it and the renderer shows the real tower as a ghost.
- LOD: full and simplified tower meshes share one buffer (fine detail is skipped at distance); facades are shader-drawn, not instanced tiles.
- `sky_bridge` is a projecting pod on a single tower (a link between wings on `u_shape`); it does not connect two buildings.
- Skyscrapers were tested in the harness with World's presets, not placed through `Game` in the app (career mode locks them below 2,000 people).
- Not tried: Ultra or 4K with this content; the upscale sharpen was not compared side by side.
- Still open from round 1: traffic lights not synced to the sim, no third-person avatar.
