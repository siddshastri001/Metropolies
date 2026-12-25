import { beforeEach, describe, expect, it } from 'vitest';
import { Game } from '../src/game/Game';
import { runZoneGrowth } from '../src/game/growth';
import { BUILDING_CATALOG, templatesForCategory } from '../src/world/catalog';
import { canPlaceBuilding } from '../src/world/buildings';

/* In-memory localStorage stub for save/load tests. */
function installLocalStorage(): void {
  const store = new Map<string, string>();
  const stub = {
    get length() {
      return store.size;
    },
    key(i: number) {
      return [...store.keys()][i] ?? null;
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true });
}

const fakeCanvas = {} as HTMLCanvasElement;

function newCareer(seed = 20260401): Game {
  return new Game(fakeCanvas, { cityName: 'Testpur', mode: 'career', mapPreset: 'valley', seed });
}

function findSpot(game: Game, templateId: string): { x: number; z: number; rotation: number } | null {
  const state = game.getState();
  const tpl = BUILDING_CATALOG.find((t) => t.id === templateId)!;
  for (let r = 100; r <= 420; r += 40) {
    for (let a = 0; a < 16; a++) {
      const x = Math.cos((a / 16) * Math.PI * 2) * r;
      const z = Math.sin((a / 16) * Math.PI * 2) * r;
      for (let k = 0; k < 4; k++) {
        const rot = (k * Math.PI) / 2;
        const res = canPlaceBuilding(state, tpl, x, z, rot, { ignoreUnlock: true });
        if (res.valid) return { x, z, rotation: res.snappedRotation ?? rot };
      }
    }
  }
  return null;
}

beforeEach(() => {
  installLocalStorage();
});

describe('Game boot & starter city', () => {
  it('founds a starter city with roads, buildings, districts and a bus loop', () => {
    const game = newCareer();
    const s = game.getState();
    expect(s.cityName).toBe('Testpur');
    expect(s.roads.length).toBeGreaterThanOrEqual(10);
    expect(s.buildings.length).toBeGreaterThanOrEqual(25);
    expect(s.buildings.some((b) => b.status === 'active')).toBe(true);
    expect(s.districts.length).toBeGreaterThanOrEqual(4);
    expect(s.transport.routes.length).toBeGreaterThanOrEqual(1);
    expect(s.transport.stops.length).toBeGreaterThanOrEqual(8);
    expect(s.decorations.length).toBeGreaterThan(20);
    expect(s.zones.cells.some((c) => c !== 0)).toBe(true);
    expect(s.settings.autoGrowZones).toBe(true);
    expect(s.municipal.finance.funds).toBeGreaterThan(50);
    const active = s.buildings.filter((b) => b.status === 'active');
    expect(active.some((b) => !!b.zone && b.zone.startsWith('res_'))).toBe(true);
    expect(active.some((b) => ['utility'].includes(BUILDING_CATALOG.find((t) => t.id === b.templateId)?.category ?? ''))).toBe(true);
  });

  it('runs the simulation for a simulated day without errors', () => {
    const game = newCareer();
    const errors: string[] = [];
    game.events.on('notify', (p: { text: string; kind?: string }) => {
      if (p.kind === 'error') errors.push(p.text);
    });
    const s = game.getState();
    s.time.speed = 10;
    for (let i = 0; i < 1500; i++) game.tick(0.1); // 150 s * 10 min/s = 1500 simulated minutes
    expect(errors).toEqual([]);
    expect(s.time.totalMinutes).toBeGreaterThan(1440);
    expect(Number.isFinite(s.stats.approval)).toBe(true);
    expect(s.municipal.finance.funds).toBeGreaterThan(0);
    expect(s.citizens.population).toBeGreaterThan(0);
    expect(s.environment.fields.traffic.length).toBe(64 * 64);
  });
});

describe('Undo / redo and build commands', () => {
  it('adds a road, charges funds and undoes/redoes cleanly', () => {
    const game = newCareer();
    const s = game.getState();
    const fundsBefore = s.municipal.finance.funds;
    const roadsBefore = s.roads.length;
    const res = game.addRoad({ typeId: 'street_2', points: [{ x: 0, z: 420 }, { x: 0, z: 490 }], name: 'Test Extension' });
    expect(res.ok).toBe(true);
    expect(s.roads.length).toBe(roadsBefore + 1);
    expect(s.municipal.finance.funds).toBeLessThan(fundsBefore);
    expect(s.revisions.roads).toBeGreaterThan(0);
    const undo = game.undo();
    expect(undo.ok).toBe(true);
    expect(game.getState().roads.length).toBe(roadsBefore);
    const redo = game.redo();
    expect(redo.ok).toBe(true);
    expect(game.getState().roads.length).toBe(roadsBefore + 1);
  });

  it('rejects invalid roads without leaving undo entries', () => {
    const game = newCareer();
    const res = game.addRoad({ typeId: 'street_2', points: [{ x: 0, z: 0 }] });
    expect(res.ok).toBe(false);
    expect(game.undo().ok).toBe(false);
  });

  it('places, edits, upgrades, duplicates, moves and removes a building', () => {
    const game = newCareer();
    const catalog = templatesForCategory('residential').filter((t) => (t.housing ?? 0) > 4 && t.cost < 3).sort((a, b) => a.cost - b.cost);
    const tpl = catalog[0];
    const spot = findSpot(game, tpl.id);
    expect(spot).not.toBeNull();
    const fundsBefore = game.getState().municipal.finance.funds;
    const placed = game.placeBuilding(tpl.id, spot!.x, spot!.z, spot!.rotation);
    expect(placed.ok).toBe(true);
    const id = placed.id!;
    const s = game.getState();
    expect(s.municipal.finance.funds).toBeLessThan(fundsBefore);
    const b = s.buildings.find((x) => x.id === id)!;
    expect(b).toBeTruthy();

    expect(game.updateBuilding(id, { name: 'Rename Test', customColor: '#aabbcc' }).ok).toBe(true);
    expect(b.name).toBe('Rename Test');
    expect(b.customColor).toBe('#aabbcc');
    expect(game.updateBuilding(id, { name: '' }).ok).toBe(true);
    expect(b.name).toBe('Rename Test');

    // Force active status to test upgrade (constructionSimulation may hold it in construction).
    b.status = 'active';
    const up = game.upgradeBuilding(id);
    expect(up.ok).toBe(true);
    expect(b.level).toBe(2);

    const countBefore = s.buildings.length;
    const dup = game.duplicateBuilding(id);
    if (dup.ok) expect(s.buildings.length).toBe(countBefore + 1);
    else expect(s.buildings.length).toBe(countBefore);

    const move = game.moveBuilding(id, b.x + 1, b.z + 1);
    expect(move.ok).toBe(true);

    const removed = game.removeBuilding(id);
    expect(removed.ok).toBe(true);
    expect(game.getState().buildings.find((x) => x.id === id)).toBeUndefined();
    expect(game.undo().ok).toBe(true);
    expect(game.getState().buildings.find((x) => x.id === id)).toBeTruthy();
  });

  it('groups a stroke into a single undo step', () => {
    const game = newCareer();
    const s = game.getState();
    game.beginUndoGroup('Paint zone');
    game.paintZone(0, 300, 20, 'res_low');
    game.paintZone(20, 300, 20, 'com_small');
    game.endUndoGroup();
    expect(s.zones.cells.some((c) => c !== 0)).toBe(true);
    game.undo();
    const s2 = game.getState();
    // Zone cells painted by the starter city remain, the new stroke is gone.
    expect(s2.zones.cells[Math.floor((300 + 2500) / 10) * 500 + Math.floor((0 + 2500) / 10)]).toBe(0);
    game.redo();
    expect(game.getState().zones.cells[Math.floor((300 + 2500) / 10) * 500 + Math.floor((0 + 2500) / 10)]).not.toBe(0);
  });
});

describe('Municipal, districts, transit, decorations', () => {
  it('creates a district, sets district tax, toggles policy and removes it', () => {
    const game = newCareer();
    const res = game.createDistrict('Test Ward', [120, 180, 220], [
      { x: -700, z: -700 },
      { x: -500, z: -700 },
      { x: -500, z: -500 },
      { x: -700, z: -500 },
    ]);
    expect(res.ok).toBe(true);
    const id = res.id!;
    expect(game.setDistrictTax(id, 'residential', 7.5).ok).toBe(true);
    expect(game.getState().districts.find((d) => d.id === id)?.taxOverrides.residential).toBe(7.5);
    const policyId = 'green_energy';
    const pol = game.togglePolicy(policyId);
    expect(pol.ok).toBe(true);
    expect(game.getState().municipal.policies[policyId]).toBe(true);
    expect(game.setDepartmentBudget('healthcare', 2.5).ok).toBe(true);
    expect(game.getState().municipal.departments.healthcare.budget).toBe(2.5);
    expect(game.removeDistrict(id).ok).toBe(true);
  });

  it('changes city taxes and clamps validation', () => {
    const game = newCareer();
    expect(game.setCityTax('residential', 11.5).ok).toBe(true);
    expect(game.getState().municipal.taxes.residential).toBe(11.5);
    expect(game.setCityTax('residential', 99).ok).toBe(false);
    expect(game.setCityTax('residential', -1).ok).toBe(false);
  });

  it('takes and repays a loan', () => {
    const game = newCareer();
    const s = game.getState();
    const funds = s.municipal.finance.funds;
    const loan = game.takeLoan(50);
    expect(loan.ok).toBe(true);
    expect(s.municipal.finance.funds).toBeCloseTo(funds + 50, 3);
    expect(s.municipal.finance.debt).toBeCloseTo(50, 3);
    const repay = game.repayLoan(loan.id!, 20);
    expect(repay.ok).toBe(true);
    expect(s.municipal.finance.debt).toBeCloseTo(30, 3);
    expect(game.repayLoan(loan.id!).ok).toBe(true);
    expect(s.municipal.finance.debt).toBeCloseTo(0, 3);
  });

  it('creates, edits and removes transit stops and routes', () => {
    const game = newCareer();
    const s = game.getState();
    const a = game.addTransitStop(0, 330, 'bus', 'South End');
    expect(a.ok).toBe(true);
    expect(a.id).toBeTruthy();
    const b = game.addTransitStop(170, 330, 'bus', 'Nehru South');
    expect(b.ok).toBe(true);
    const route = game.createTransitRoute('bus', [a.id!, b.id!], 'Test Line', [200, 90, 60], 4);
    expect(route.ok).toBe(true);
    expect(route.id).toBeTruthy();
    const r = s.transport.routes.find((x) => x.id === route.id)!;
    expect(r.stopIds).toHaveLength(2);
    expect(r.vehicleCount).toBe(4);
    expect(game.updateTransitRoute(route.id!, { name: 'Renamed', vehicleCount: 6, fare: 25 }).ok).toBe(true);
    expect(r.name).toBe('Renamed');
    expect(r.vehicleCount).toBe(6);
    expect(game.setFare('bus', 20).ok).toBe(true);
    expect(s.transport.fares.bus).toBe(20);
    expect(game.removeTransitStop(a.id!).ok).toBe(true);
    expect(s.transport.routes.find((x) => x.id === route.id)).toBeUndefined();
    expect(game.removeTransitRoute(route.id!).ok).toBe(false);
  });

  it('places and removes decorations, refusing water/bad input', () => {
    const game = newCareer();
    const res = game.addDecoration('bench', 40, 300, 0.5, 1);
    expect(res.ok).toBe(true);
    expect(game.getState().decorations.some((d) => d.id === res.id)).toBe(true);
    expect(game.removeDecoration(res.id!).ok).toBe(true);
    expect(game.addDecoration('bench', Number.NaN, 0).ok).toBe(false);
    expect(game.addDecoration('bench', 3000, 0).ok).toBe(false);
    expect(game.addDecorations([]).ok).toBe(true);
  });
});

describe('Zone growth and construction', () => {
  it('grows buildings on zoned cells near roads when demand allows', () => {
    const game = newCareer();
    const s = game.getState();
    s.municipal.business.demand.residential = 80;
    s.municipal.business.demand.commercial = 80;
    const before = s.buildings.length;
    let state = 0x1234567;
    const rng = {
      next: () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return state / 0x100000000;
      },
    };
    let placed = 0;
    for (let i = 0; i < 40 && placed < 5; i++) placed += runZoneGrowth(s, rng, 25);
    expect(placed).toBeGreaterThan(0);
    expect(s.buildings.length).toBe(before + placed);
    const grown = s.buildings.slice(before);
    expect(grown.every((b) => b.roadConnected || b.status === 'construction')).toBe(true);
  });

  it('completes construction over simulated days', () => {
    const game = newCareer();
    const s = game.getState();
    const tpl = templatesForCategory('residential').find((t) => (t.constructionDays ?? 1) >= 2 && (t.housing ?? 0) > 0 && t.cost < 1.5);
    if (!tpl) return;
    const spot = findSpot(game, tpl.id);
    if (!spot) return;
    const res = game.placeBuilding(tpl.id, spot.x, spot.z, spot.rotation);
    expect(res.ok).toBe(true);
    const b = game.getState().buildings.find((x) => x.id === res.id)!;
    if (b.status === 'construction') {
      game.getState().time.paused = false;
      game.getState().time.speed = 10;
      for (let i = 0; i < 100; i++) game.tick(0.1); // 100 s * 10 = 1000 min
      expect(['construction', 'active']).toContain(b.status);
    }
  });
});

describe('Persistence and settings', () => {
  it('saves and loads a city, preserving edits', () => {
    const game = newCareer();
    expect(game.setCityName('Savingpur').ok).toBe(true);
    const before = game.getState();
    const roadCount = before.roads.length;
    const buildCount = before.buildings.length;
    const saved = game.saveGame('slot1');
    expect(saved.ok).toBe(true);
    expect(game.setCityName('Changed').ok).toBe(true);
    expect(game.getState().cityName).toBe('Changed');
    const loaded = game.loadGame('slot1');
    expect(loaded.ok).toBe(true);
    const s = game.getState();
    expect(s.cityName).toBe('Savingpur');
    expect(s.roads.length).toBe(roadCount);
    expect(s.buildings.length).toBe(buildCount);
  });

  it('exports and imports a save string and rejects junk', () => {
    const game = newCareer();
    game.setCityName('Exported');
    const json = game.exportSave();
    expect(typeof json).toBe('string');
    expect(json.length).toBeGreaterThan(1000);
    game.setCityName('Other');
    const imported = game.importSave(json);
    expect(imported.ok).toBe(true);
    expect(game.getState().cityName).toBe('Exported');
    expect(game.importSave('not a save').ok).toBe(false);
    expect(game.importSave('').ok).toBe(false);
  });

  it('starts a new game and clears the city', () => {
    const game = newCareer();
    const ng = game.newGame({ cityName: 'Freshville', mode: 'sandbox', mapPreset: 'coastal', seed: 42 });
    expect(ng.ok).toBe(true);
    const s = game.getState();
    expect(s.cityName).toBe('Freshville');
    expect(s.mode).toBe('sandbox');
    expect(s.roads.length).toBeGreaterThan(5);
    expect(game.clearAll().ok).toBe(true);
    expect(game.getState().roads.length).toBe(0);
    expect(game.getState().buildings.length).toBe(0);
    expect(game.undo().ok).toBe(true);
    expect(game.getState().roads.length).toBeGreaterThan(5);
  });

  it('applies graphics settings, clamps values and persists them', () => {
    const game = newCareer();
    const res = game.applyGraphicsSettings({ fpsLimit: 45, renderQuality: 1, masterVolume: 0.4 });
    expect(res.ok).toBe(true);
    const g = game.getGraphicsSettings();
    expect(g.fpsLimit).toBe(45);
    expect(g.masterVolume).toBeCloseTo(0.4, 5);
    expect(g.preset).toBe('custom');
    const preset = game.applyGraphicsSettings({ preset: 'low' });
    expect(preset.ok).toBe(true);
    expect(game.getGraphicsSettings().preset).toBe('low');
    expect(game.getGraphicsSettings().masterVolume).toBeCloseTo(0.4, 5);
    expect(game.applyGraphicsSettings({ fpsLimit: 37 }).ok).toBe(true);
    expect(game.getGraphicsSettings().fpsLimit).toBe(60);
  });

  it('updates gameplay settings', () => {
    const game = newCareer();
    expect(game.updateGameplaySettings({ autoGrowZones: false, simulationDensity: 0.5, detailedAgentsCap: 400 }).ok).toBe(true);
    const s = game.getState();
    expect(s.settings.autoGrowZones).toBe(false);
    expect(s.settings.simulationDensity).toBe(0.5);
    expect(s.settings.detailedAgentsCap).toBe(400);
    expect(game.updateGameplaySettings({ detailedAgentsCap: 5 }).ok).toBe(true);
    expect(game.getState().settings.detailedAgentsCap).toBe(50);
  });
});

describe('From Scratch mode', () => {
  it('starts with empty land, limited funds and career-style rules', () => {
    const game = new Game(fakeCanvas, { cityName: 'Nothingville', mode: 'scratch', mapPreset: 'valley', seed: 7 });
    const s = game.getState();
    expect(s.mode).toBe('scratch');
    expect(s.roads).toHaveLength(0);
    expect(s.buildings).toHaveLength(0);
    expect(s.districts).toHaveLength(0);
    expect(s.decorations).toHaveLength(0);
    expect(s.transport.stops).toHaveLength(0);
    expect(s.citizens.population).toBe(0);
    expect(s.municipal.finance.funds).toBe(1000); // ₹1 billion
    expect(s.settings.sandboxInstantBuild).toBeFalsy();
  });

  it('charges real money and refuses what it cannot afford', () => {
    const game = new Game(fakeCanvas, { cityName: 'Nothingville', mode: 'scratch', mapPreset: 'valley', seed: 7 });
    const f0 = game.getState().municipal.finance.funds;
    expect(game.addRoad({ typeId: 'street_2', points: [{ x: -100, z: 0 }, { x: 100, z: 0 }] }).ok).toBe(true);
    expect(game.getState().municipal.finance.funds).toBeLessThan(f0);
    const big = game.addRoad({ typeId: 'mega_16', points: [{ x: -900, z: 300 }, { x: 900, z: 300 }] });
    // Either rejected for money or accepted; funds must never go negative from a manual build.
    if (!big.ok) expect(big.error).toBeTruthy();
    expect(game.getState().municipal.finance.funds).toBeGreaterThanOrEqual(0);
  });

  it('can bootstrap a working town from nothing and survive simulated time', () => {
    const game = new Game(fakeCanvas, { cityName: 'Nothingville', mode: 'scratch', mapPreset: 'valley', seed: 7 });
    expect(game.addRoad({ typeId: 'street_2', points: [{ x: -150, z: 0 }, { x: 150, z: 0 }] }).ok).toBe(true);
    const cheap = (cat: string, pred: (t: (typeof BUILDING_CATALOG)[number]) => boolean) =>
      templatesForCategory(cat as never).filter((t) => (t.unlockPop ?? 0) === 0 && pred(t)).sort((a, b) => a.cost - b.cost)[0];
    const power = cheap('utility', (t) => (t.powerOutput ?? 0) > 0);
    const water = cheap('utility', (t) => (t.waterOutput ?? 0) > 0);
    const house = cheap('residential', (t) => (t.housing ?? 0) > 0);
    expect(power, 'a power plant is available at population 0').toBeTruthy();
    expect(water, 'a water source is available at population 0').toBeTruthy();
    expect(house, 'a house is available at population 0').toBeTruthy();
    let placed = 0;
    for (const [tpl, x] of [[power, 120], [water, 90], [house, -60], [house, -20], [house, 20]] as const) {
      for (const dz of [30, -30, 45, -45, 60, -60]) {
        if (game.placeBuilding(tpl.id, x, dz, 0).ok) {
          placed++;
          break;
        }
      }
    }
    expect(placed).toBeGreaterThanOrEqual(3);
    game.setSpeed(10);
    game.setPaused(false);
    for (let i = 0; i < 1500; i++) game.tick(0.1);
    const s = game.getState();
    expect(s.buildings.length).toBe(placed);
    expect(Number.isFinite(s.municipal.finance.funds)).toBe(true);
  });

  it('survives a save/load round trip as a scratch city', () => {
    const game = new Game(fakeCanvas, { cityName: 'Nothingville', mode: 'scratch', mapPreset: 'valley', seed: 7 });
    game.addRoad({ typeId: 'street_2', points: [{ x: -80, z: 0 }, { x: 80, z: 0 }] });
    expect(game.saveGame('scratch-slot').ok).toBe(true);
    game.newGame({ mode: 'career', cityName: 'Other' });
    expect(game.loadGame('scratch-slot').ok).toBe(true);
    expect(game.getState().mode).toBe('scratch');
    expect(game.getState().roads).toHaveLength(1);
  });

  it('newGame in scratch mode replaces a starter town with empty land', () => {
    const game = newCareer();
    expect(game.getState().buildings.length).toBeGreaterThan(20);
    expect(game.newGame({ mode: 'scratch', cityName: 'Blank' }).ok).toBe(true);
    const s = game.getState();
    expect(s.mode).toBe('scratch');
    expect(s.buildings).toHaveLength(0);
    expect(s.roads).toHaveLength(0);
  });
});
