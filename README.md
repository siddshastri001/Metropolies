# METROPOLIS — City Builder & Realistic City Simulator

METROPOLIS is a custom 3D city-building and city-simulation game that runs in the browser.
It is an original codebase written in TypeScript with **raw WebGL2**, the DOM/CSS for the HUD
and **Web Audio** for sound — it does not use Unity, Unreal, Godot, Three.js, Babylon, Phaser or
any other pre-existing game engine. Only build/test tooling (Vite, TypeScript, Vitest,
playwright-core) is used as libraries.

The world is a 5 km × 5 km landscape (500 × 500 planning cells, 10 m each) with terrain you can
sculpt, spline roads, 33 zoning categories, a 198-building catalogue, districts with tax
overrides and policies, public transport, simulated citizens and traffic, a municipal economy
(taxes, budgets, loans, bonds-free finance), services, utilities, weather, hazards and growth.

## Quick start

```bash
npm install
npm run dev        # Vite dev server at http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173> in a WebGL2-capable browser (Chrome, Edge, Firefox or Safari).
If WebGL2 is unavailable the boot screen reports the reason instead of staying blank.

Production build:

```bash
npm run build      # tsc --noEmit && vite build -> dist/
npm run preview    # serves dist/ at http://127.0.0.1:4173
```

## Tests and QA

```bash
npm test           # all Vitest suites (core/world/render/urban/municipal/UI/game)
npm run typecheck  # tsc --noEmit
npm run e2e        # Playwright-driven QA in system Google Chrome against a running server
```

The E2E script drives the real HUD in a real browser (it needs `npm run dev` or `npm run preview`
running in another terminal). It writes screenshots and `report.json` to `artifacts/e2e/`.
Useful environment variables: `E2E_URL`, `CHROME_PATH`, `E2E_GL=swiftshader`, `E2E_HEADED=1`.

## Playing

A new game founds **Indraprastha**, a small starter town with a road grid, a highway spur,
neighbourhoods, services, power/water/sewage utilities, parks, four named districts and a
working bus loop. From there you lead its growth.

Common controls (the full list is in **Settings → Controls**, or press `H`):

| Input | Action |
| --- | --- |
| Right-drag / middle-drag | Orbit camera (any tool) |
| `W A S D` / arrows | Pan (or walk in street modes) |
| `Q` / `E` | Rotate camera |
| Mouse wheel | Zoom |
| Left click / drag | Use the active tool |
| `Space` | Pause / resume time |
| `1`–`5`, `0` | Speed 1×, 2×, 3×, 5×, 10× / pause |
| `R` / `Shift+R` | Rotate placement |
| `[` / `]` | Brush size or scale |
| `Enter` / double-click | Finish a road, district outline or transit route |
| `Backspace` / right-click | Remove last point |
| `Esc` | Cancel, exit the tool, then deselect |
| `Delete` | Demolish the selection |
| `G` | Cycle data overlays |
| `U` | Underground view |
| `F` | Re-focus the camera |
| `Ctrl/⌘+Z`, `Ctrl/⌘+Y` | Undo / redo |
| `Ctrl/⌘+S` | Quick save |

The left rail opens Inspect, Terrain, Roads, Zoning, Districts, Construction, Services,
Utilities, Transit, Decorate, data Overlays, Economy, Government, Statistics and Settings.
Every command is charged against the city treasury (except in Sandbox/Creative), is undoable
for edits, and is recorded in the save.

### Modes

- **Career** — construction takes time, budgets and approvals matter, unlocks follow population.
- **Sandbox** — unlimited funds, instant construction; all commands available.
- **Creative** — unlimited funds and instant build with all buildings available.
- **Challenge** / **Scenario** — preset conditions, objectives and starting funds from the
  scenario catalogue (progress is tracked by the municipal simulation).

## Architecture at a glance

```
index.html, src/main.ts          application boot, frame loop, boot screen
src/core/                        frozen contracts and shared domain types
  types.ts contracts.ts events.ts geometry.ts zones.ts settings.ts
src/game/                        game orchestration (lead)
  Game.ts                        GameApi implementation: commands, undo/redo, tick, autosave
  factory.ts                     new-game state construction, clock helpers
  starterCity.ts                 deterministic starter town builder
  growth.ts                      construction completion + organic zone growth
  integrations.ts                narrow bridge to world/municipal catalogues
src/world/                       world data & persistence
  terrain.ts roads.ts catalog.ts buildings.ts districts.ts save.ts noise.ts
src/render/                      custom WebGL2 renderer and orbit camera
src/tools/                       UI tool state machines (select/road/build/zone/terrain/district/transit/decor)
src/ui/                          DOM/CSS HUD: top bar, rail, palettes, options bar, inspector,
                                 dashboards, minimap, performance panel, modals, toasts
src/sim/urban/                   traffic, transit, citizens (state.traffic/.transport/.citizens)
src/sim/municipal/               taxes, finance, services, utilities, economy, environment,
                                 weather, hazards, government, stats, milestones (state.municipal/...)
src/audio/                       procedural Web Audio engine (music, ambience, UI effects)
tests/                           Vitest suites for each module and the integrated game
scripts/e2e.mjs                  Playwright system-Chrome end-to-end QA script
docs/ARCHITECTURE.md             original module contracts
docs/coordination/BOARD.md       multi-agent roster, ownership and handoffs
DEVELOPMENT_STATUS.md            live status: what works, what was verified, what is incomplete
```

Data flow each frame (`src/main.ts`):

1. `game.tick(dt)` advances the clock and runs urban → municipal simulation substeps, construction
   progress and periodic zone growth.
2. `camera.update(dt)` applies damped camera motion.
3. `ui.update(dt)` refreshes HUD panels (throttled).
4. `renderer.render(frame)` draws the scene with the UI's tool previews, overlay, selection,
   hover and underground flag.
5. `audio.update(state, camera, dt)` adapts ambience and generative music to the city.

All game state lives in one plain `GameState` object (`src/core/types.ts`). The renderer rebuilds
GPU geometry only when a `state.revisions.*` counter changes (or when the state reference is
replaced on load/new game). Simulations never bump geometry revisions.

## Simulation summary

- **Urban** (`src/sim/urban`): sampled road graph with junctions and signals; deterministic
  traffic agents on lanes with car-following, congestion, accidents and render thinning; public
  transport routes for bus/tram/metro/train/taxi/air/ship with stops, vehicle counts, fares,
  ridership, revenue and coverage; citizens with housing/jobs coupling, schedules, detailed
  walking agents, employment, income, happiness and migration.
- **Municipal** (`src/sim/municipal`): 17 tax types, district overrides, policies with real
  modifiers, departmental budgets, monthly finance periods, loans, services (health, education,
  police, fire, waste), utilities (power, water, sewage), economy and demand, land value,
  environment fields (traffic, pollution, noise, crime, land value, coverage), weather and
  seasons, hazards (fires, floods), approval, elections, statistics and milestone/XP progression.

## Save format

Saves are checksummed, versioned JSON envelopes stored in `localStorage` (main + backup copy per
slot, plus metadata), with export to a `.json` file and import from file or pasted text. A
damaged primary save falls back to its backup and reports that it did so. Autosave runs every
two real minutes while time is running and `AutoSave` is enabled.

## Known limits

See `DEVELOPMENT_STATUS.md` for the current, verified list of limitations and unfinished areas.
