# EXPANSION 01 — Advanced Construction, Architecture & Infrastructure

Shared plan for all agents. READ `src/core/infra.ts` FIRST: it is the frozen contract (types + `InfraCommands`).
Append your notes to `docs/coordination/BOARD.md` under "Expansion 01 — <your role>".

## Rule of integration
Bridges, tunnels, elevated roads/rail/metro/tram, curved roads and interchanges are all **`Road` records** with the
optional fields from `infra.ts` (`corridor`, `curve`, `elevations`, `structure`, `level`, `interchangeId`, `condition`).
That keeps traffic, save/load, undo, costs, rendering, minimap and collision working. Skyscrapers are **`Building` records**
with `skyscraper`, `skyMetrics`, `skyState`. Interchanges are recorded in `state.infra.interchanges`.
Old saves must still load (all new fields optional). Never remove or simplify existing features.

## Lead already did (do not redo)
- `src/core/infra.ts` contract; `Road`/`NewRoadSpec`/`Building`/`GameState` additive fields; `GameApi extends InfraCommands`.
- `Game.ts`: `addRoad`/`updateRoad` copy all infra fields; `createInterchange`, `removeInterchange`, `previewInterchange`,
  `moveRoadPoint`, `duplicateRoad`, `replaceRoad`, `inspectRoad`, `repairRoad`, `placeSkyscraper`, `updateSkyscraper`,
  `previewSkyscraper`, `removeMany`, `moveMany` (thin delegations; they call the STUB modules below).
- Stub modules (signatures are the contract; replace the bodies, keep exported names/signatures unless you tell Lead via BOARD):
  - `src/world/curves.ts` — `generateCurve`, `minCurveRadius`                      (World agent)
  - `src/world/structures.ts` — `defaultStructureSpec`, `analyzeStructure`           (World agent)
  - `src/world/interchanges.ts` — `planInterchange`                                 (World agent)
  - `src/world/skyscrapers.ts` — `defaultSkyscraperSpec`, `skyscraperMetrics`, `validateSkyscraperPlacement`, `placeSkyscraperInState`, `updateSkyscraperInState` (World agent)
  - `src/sim/municipal/infrastructure.ts` — `updateInfrastructure`, `inspectRoadInState`, `repairRoadInState` (Municipal agent; must be called from `MunicipalSimulation.update`)
- `validateRoadSpec(spec, state, { ignoreRoadId, interchangeId })` accepts `interchangeId`: roads of the same interchange may cross each other when their `level` differs (World agent implements).

## Unified 3D coordinate system
Surface height = terrain height. A road's vertical position: `elevation` (`ground|bridge|tunnel`) + `heightOffset` (deck height above
ground / tunnel depth below) + optional per-control-point `elevations[i]` added on top (vertical curves, ramps).
`level` (0 ground, 1..4 stacked, −1..−5 underground) is used for collision/clearance checks between structures.
Underground levels: level −n is at depth ≈ 6 + 10·(n−1) m. Collision checks compare 3D clearance (vertical gap ≥ 6 m for roads, ≥ 8 m
for rail, ≥ 4 m for pedestrian/utility) not just 2D crossing.

## Ownership (do not edit outside your area; request changes on BOARD)
| Agent | Owns | Expansion tasks |
|---|---|---|
| World (Sonnet) | `src/world/**`, `tests/world*.test.ts`, `tests/expansion-world.test.ts` | curves (straight, arc, S, circle, spiral, spline, free, vertical curves, min radius), structure validation/cost/maintenance defaults (15 bridge types, 9 tunnel types, elevated), underground levels and 3D collision, interchange generator for 8 types (real ramp/loop roads with lanes, levels, merge lanes), skyscraper catalogue/metrics/placement (12 categories, 7 styles, requirements for roads/utilities/services/demand), `validateRoadSpec` integration, save round-trip |
| Renderer (Opus) | `src/render/**`, `tests/render*.test.ts` | procedural meshes for all 15 bridge types (suspension cables/towers, cable-stayed, arch, truss, cantilever, box girder, movable/bascule/drawbridge incl. open state, aqueduct, railway, pedestrian, multi-level), piers adapting to terrain/water depth, rails/catenary/tracks, tunnel portals + interiors (lights, vents, walls, floor, exits), underground-level view with level filter, elevated viaducts, interchange level shading, skyscraper generator from `SkyscraperSpec` (footprints, taper, twist, facades, windows, roofs, balconies, signs, extras, night lighting), LOD + instancing for towers, per-structure frustum culling, `ToolPreview` kinds for new tools |
| UI/tools (Sonnet) | `src/ui/**`, `src/tools/**`, `src/styles.css`, `tests/ui*.test.ts` | Curve road tool with draggable control points + shape picker (straight/curve/S/circle/spiral/spline), radius/elevation/lane/width/speed/sidewalk/bike/parking/median/marking/surface/lights/signals/trees/barrier panel, Bridge tool (15 types + all spec fields), Tunnel tool (9 types + level selector + ventilation/lighting/drainage/exits), Elevated tool, Interchange tool (8 types + options + live preview via `previewInterchange`), Skyscraper editor (all `SkyscraperSpec` fields, presets by category/style, live metrics/cost/requirements), structure inspector (condition, load, maintenance, inspect/repair buttons), multi-select box + align/move/delete/duplicate/replace/upgrade, underground view level control, cost estimation + collision messages in options bar |
| Urban (DeepSeek) | `src/sim/urban/**`, `tests/urban*.test.ts` | traffic and pedestrians use curved/elevated/bridge/tunnel/interchange roads (graph builds from sampled splines incl. `level`), lane connections/merging/exits, speed limits by road + curvature, ramps, grade-separated crossings (no junction between different `level`s), trains/metro/tram vehicles run on `corridor` rail/metro/tram roads incl. railway bridges and tunnels, pedestrians use pedestrian bridges/tunnels/walkways, movable bridges open and block traffic, publish per-road load (`traffic.roadCongestion`) so municipal can compute structure load |
| Municipal (Sonnet 5.5) | `src/sim/municipal/**`, `tests/municipal*.test.ts` | `infrastructure.ts`: construction/maintenance cost model, condition decay (age, load, weather, flood), inspections & `inspectionDue`, repair, closures when critical, tunnel ventilation/lighting/drainage ops + costs/failures, movable-bridge operation costs, skyscraper simulation (`skyState`: occupancy, elevator load, stairs/fire safety/emergency exits, power/water/sewage use, parking demand, accessibility, property value, taxes, operating cost) wired into existing utilities/services/finance/demand |
| Lead | `src/game/**`, `src/main.ts`, `src/core/*`, `scripts/e2e.mjs`, `docs/` | commands, save/load, e2e, status |

## Required engineering practice
- Work in small modules; each module gets its own unit tests BEFORE integration.
- `npx tsc --noEmit` must stay clean; `npx vitest run tests/<yours>` must pass; keep tests fast (<20 s per file).
- Performance: no per-frame allocations in hot loops; cache meshes by (road id + geometry hash); instancing and LOD for repeated parts.
- Everything must be real and wired: no decorative models, no dead buttons. If something can't be finished, say so on BOARD.
- Cost units: road `costPerMeter` in rupees, building/structure costs in ₹ millions.
