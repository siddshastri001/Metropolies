# METROPOLIS — Development Status (First Prototype)

Custom engine: TypeScript + raw WebGL2 + DOM/CSS HUD + Web Audio. No Unity/Unreal/Godot/Three.js.

## Run it
```bash
cd metropolis
npm install
npm run dev      # http://127.0.0.1:5173
```

## What works (verified in real Chrome via `npm run e2e`, Apple M1, ~60 FPS)
- 5 km x 5 km world, sculptable terrain (9 presets), water, day/night, weather (rain/fog/etc.), shadows/bloom/AO.
- Starter city "Indraprastha": roads, ~67 buildings, 4 districts, utilities, bus loop, ~107 decorations.
- Tools via the real HUD: Inspect, Terrain brushes, Roads (27 types, curves, bridges/tunnels), Zoning (33 zones),
  Districts, Build (198 templates), Services, Utilities, Transit routes/stops, Decorate, 16 data overlays, undo/redo.
- Simulation: traffic + pedestrians, transit, citizens, taxes (17), budgets, loans, policies (16), services,
  power/water/sewage/waste, weather, fires/floods, approval/elections, scenarios (7), zone growth, construction.
- Save/load/export/import (checksummed, localStorage), autosave, graphics presets Very Low..Ultra + custom, FPS limits,
  performance panel, procedural audio.
- Modes: career, sandbox, creative, challenge, scenario.

## Verification (last full runs before shutdown)
- `tsc --noEmit`: clean (re-checked after agents were stopped).
- Vitest: 153 tests passed in round 1 (world 40, render 24, ui 6, urban 12, municipal 53, game 18).
- E2E: 26/28 in the earlier run (policy switch click timeout, blob download abort); both fixed in the final run below.
- After stopping round 2: `npm run build` succeeded, all 153 Vitest tests passed, and E2E passed 28/28 checks with no console or page errors. The two failures listed above were fixed by the UI agent before it was stopped.

## Incomplete / known limits
- Round 2 (perf and polish by all five agents) was stopped partway. Its changes may be partial; only `tsc` was re-verified.
- Ultra preset ~30 ms GPU/frame on M1 (needs dynamic resolution to hit 60).
- Any road edit rebuilds all road meshes (~140 ms hitch in big cities).
- Traffic lights do not follow simulation signals; no third-person avatar.
- Municipal tests take ~65 s; fires/battery/flood timers are not saved.
- Department budgets don't scale with population (big cities run large surpluses).
- Starter city has 1,399 jobs for 333 residents; migration tuning is untested.
- Only Chrome tested. No Firefox/Safari, no mobile/touch.
- Not a full "everything in the brief": much of the very large spec (e.g. deep logistics, airports/ports gameplay,
  multiplayer-scale citizen detail) is minimal or statistical.
- No git commits made.


---

# Update: From Scratch mode + Expansion 01

## New game mode: From Scratch
Settings -> New city -> Mode -> "From Scratch": empty land, no roads/buildings/utilities, **₹1 billion** treasury, career rules
(real costs, construction time, population unlocks). Verified: 5 unit tests + browser E2E (starts empty, funds = 1000, first road is charged).

## Graphics
Blur fix: internal-resolution cap default raised from 1600x900 to native (3840x2160), dynamic resolution floor 0.6 -> 0.8,
settings key bumped to v2 so old capped settings are discarded. Not yet compared with before/after screenshots.

## Expansion 01 (advanced construction), contract in `src/core/infra.ts`, plan in `docs/EXPANSION_01.md`
Bridges, tunnels, elevated roads, rail/metro/tram corridors and interchanges are `Road` records (so traffic, save, undo, cost,
rendering all apply); skyscrapers are `Building` records with a design spec.

Implemented and verified (276 unit tests, 32/32 browser E2E checks, screenshots reviewed):
- Curves: straight, arc, S-curve, circle, spiral, spline, per-point elevations (vertical curves); radius/speed validation.
- 15 bridge types, 9 tunnel types, elevated viaducts with rules (span, water, slope, 3D clearance, underground levels), costs, maintenance.
- 8 interchange types (cloverleaf, stack, four-level, trumpet, diamond, directional, turbine, custom) generate real ramp roads.
- Renderer: meshes for all bridge types, viaducts, rail, tunnel portals and interiors, underground level view, skyscraper generator (up to 220 floors) with LOD.
- Simulation: traffic on curved/elevated/bridge/tunnel/ramp roads, trains on rail corridors, per-structure load, condition decay, inspections, repairs,
  closures, tunnel ventilation/lighting/drainage, movable-bridge openings, skyscraper occupancy/elevators/fire safety/utilities/parking/taxes.
- UI: "Engineer" rail button: road shapes with draggable points, bridge, tunnel, elevated, interchange and skyscraper tools, structure inspector (inspect/repair), multi-select.
- Performance (headless Chrome, M1, High): 60 fps starter city; 225 towers ~60 fps; ~50-55 fps with 8 structures + 4 interchanges + rain.

Known gaps:
- Skyscraper ghost preview in the tool is still a plain box; real-tower ghost needs `skyscraper: spec` in the tool preview.
- Skyscrapers need population >= their unlock in Career/Scratch (2,000+ for tall towers); Sandbox/Creative bypass this.
- Interchange ramps have no separate accel/decel lanes; stack/four-level left turns don't interlace like real ones.
- Rail slope limit 3.5% rejects short rail bridges/tunnels; interchanges on hilly terrain fail with "deck would cut into the terrain" unless raised.
- Elevated parking structures not built. Custom interchange ramps, district presets, multi-select edits only unit-tested, not driven in a browser.
- Traffic lights still don't follow simulation signals; no third-person avatar; Ultra preset slow; Ultra/4K not tested with new content.
- Sky bridges don't link separate buildings. Tower LODs share one mesh.
- Department budgets don't scale with population; round-2 world items (road split/merge, lookup grid, brush batching) not done.
- Only Chrome tested. Nothing committed to git.
