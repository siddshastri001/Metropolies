import { beforeEach, describe, expect, it } from 'vitest';
import { Game } from '../src/game/Game';
import type { CommandResult, Selection, Vec3 } from '../src/core/types';
import { AlignTool } from '../src/tools/align';
import { InterchangeTool } from '../src/tools/interchange';
import { MultiTool } from '../src/tools/multi';
import { PointsTool } from '../src/tools/points';
import { TowerTool } from '../src/tools/tower';
import type { ToolHost } from '../src/tools/ToolController';
import { insertionIndex, paramsFor, sideOffset } from '../src/tools/shapes';
import { depthForLevel } from '../src/tools/specs';
import { inWorld, raycastHeight, snapAngle, snapGrid } from '../src/tools/geo';
import { gameClock, hexRgb, rgbHex, settlementTier } from '../src/ui/format';

describe('tool geometry', () => {
  it('finds where a ray meets flat ground', () => {
    const hit = raycastHeight({ x: 0, y: 100, z: 0 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 }, () => 0);
    expect(hit?.x).toBeCloseTo(100, 1);
    expect(hit?.y).toBe(0);
  });

  it('returns null for a ray into the sky', () => {
    expect(raycastHeight({ x: 0, y: 100, z: 0 }, { x: 0, y: 1, z: 0 }, () => 0)).toBeNull();
  });

  it('snaps to grid and angle', () => {
    expect(snapGrid({ x: 12, z: -13 }, 5)).toEqual({ x: 10, z: -15 });
    const p = snapAngle({ x: 0, z: 0 }, { x: 100, z: 4 }, 15);
    expect(p.z).toBeCloseTo(0);
    expect(p.x).toBeCloseTo(Math.hypot(100, 4));
    expect(inWorld({ x: 2600, z: 0 })).toBe(false);
  });
});

describe('HUD formatting', () => {
  it('names settlement tiers', () => {
    expect(settlementTier(0)).toBe('hamlet');
    expect(settlementTier(8000)).toBe('small_city');
    expect(settlementTier(900000)).toBe('mega_city');
  });

  it('formats the game calendar from the founding date', () => {
    const c = gameClock(1440 + 6 * 60);
    expect(c.time).toBe('06:00');
    expect(c.day).toBe(2);
    expect(c.date).toContain('2026');
  });

  it('round-trips colours', () => {
    expect(hexRgb(rgbHex([255, 128, 0]))).toEqual([255, 128, 0]);
  });
});

/* ------------------------------------------------------------------ */
/* Engineering tools against the real Game                              */
/* ------------------------------------------------------------------ */

function installStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() { return store.size; },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
}

let game: Game;
let selection: Selection;
let toasts: string[];
let host: ToolHost;

const at = (x: number, z: number): Vec3 => ({ x, y: 0, z });
const mouse = (mods: Partial<PointerEvent> = {}) => ({ shiftKey: false, altKey: false, ...mods }) as PointerEvent;
const roads = () => game.getState().roads.length;

function setup(): void {
  installStorage();
  game = new Game({} as HTMLCanvasElement, { cityName: 'Toolville', mode: 'sandbox', mapPreset: 'flat', seed: 7 });
  selection = {};
  toasts = [];
  host = {
    game,
    camera: {} as ToolHost['camera'],
    report: (r: CommandResult) => (r.ok ? true : (toasts.push(r.error), false)),
    toast: (text) => void toasts.push(text),
    edit(_label, fn) {
      game.beginUndoGroup(_label);
      const r = fn();
      game.endUndoGroup();
      this.report(r);
      return r;
    },
    select: (s) => void (selection = s),
    getSelection: () => selection,
    changed: () => {},
  };
}

/** Start of an empty strip well away from the starter town. */
const Z = 1500;

describe('shape parameters', () => {
  it('derives bend, circle and level depth from clicks', () => {
    const o = { sweepDeg: 180, turns: 2, endRadius: 10 };
    const p = paramsFor('curve', [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 50, z: 20 }], o);
    expect(p?.bend).toBeCloseTo(sideOffset({ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 50, z: 20 }));
    expect(paramsFor('circle', [{ x: 0, z: 0 }, { x: 30, z: 0 }], o)).toMatchObject({ radius: 30, sweep: Math.PI });
    expect(paramsFor('straight', [{ x: 0, z: 0 }], o)).toBeNull();
    expect(insertionIndex([{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }], { x: 101, z: 50 })).toBe(2);
    expect(depthForLevel(3)).toBe(26);
  });
});

describe('alignment tool', () => {
  beforeEach(setup);

  it('stages after the last click, builds on finish and undoes', () => {
    const tool = new AlignTool(host);
    const before = roads();
    tool.click(at(-200, Z));
    expect(tool.staged).toBeNull();
    tool.click(at(100, Z));
    expect(tool.staged?.points).toHaveLength(2);
    expect(tool.report).toMatchObject({ valid: true });
    expect(tool.report!.cost).toBeGreaterThan(0);
    expect(roads()).toBe(before);
    tool.finish();
    expect(roads()).toBe(before + 1);
    expect(selection.roadId).toBeTruthy();
    game.undo();
    expect(roads()).toBe(before);
  });

  it('drags a staged handle, steps back and cancels', () => {
    const tool = new AlignTool(host);
    tool.click(at(-200, Z));
    tool.click(at(100, Z));
    expect(tool.down(at(100, Z))).toBe(true);
    tool.move(at(100, Z + 60));
    tool.up();
    expect(tool.staged!.points[1]).toEqual({ x: 100, z: Z + 60 });
    expect(tool.back()).toBe(true);
    expect(tool.staged).toBeNull();
    expect(tool.clicks).toHaveLength(1);
    expect(tool.cancel()).toBe(true);
    expect(tool.cancel()).toBe(false);
  });

  it('writes bridge, tunnel and vertical-curve fields into the road', () => {
    const tool = new AlignTool(host);
    tool.setKind('tunnel');
    tool.tunnel.level = 2;
    tool.tunnel.depth = depthForLevel(2);
    tool.click(at(-600, Z));
    tool.click(at(600, Z));
    tool.setElevationAt(1, 2);
    const spec = tool.spec(tool.staged!);
    expect(spec).toMatchObject({ elevation: 'tunnel', level: -2, heightOffset: 16, elevations: [0, 2] });
    expect(tool.build()).toBe(true);
    expect(game.getState().roads.at(-1)?.structure?.kind).toBe('tunnel');
    tool.setKind('bridge');
    tool.click(at(-200, Z + 200));
    tool.click(at(100, Z + 200));
    expect(tool.spec(tool.staged!)).toMatchObject({ elevation: 'bridge', structure: { kind: 'bridge' } });
  });

  it('refuses to build an invalid alignment', () => {
    const tool = new AlignTool(host);
    const before = roads();
    tool.click(at(0, Z));
    tool.click(at(4, Z));
    expect(tool.build()).toBe(false);
    expect(roads()).toBe(before);
  });
});

describe('road point editing', () => {
  beforeEach(setup);

  it('moves, inserts and removes control points', () => {
    const res = game.addRoad({ typeId: 'street_2', points: [{ x: -200, z: Z }, { x: 100, z: Z }] });
    expect(res.ok).toBe(true);
    selection = { roadId: res.ok ? res.id : undefined };
    const tool = new PointsTool(host);
    expect(tool.down(at(100, Z), mouse())).toBe(true);
    tool.move(at(100, Z + 50));
    tool.up();
    expect(tool.road()!.points[1].z).toBe(Z + 50);
    expect(tool.insertPoint(-50, Z + 40)).toBe(true);
    expect(tool.road()!.points).toHaveLength(3);
    expect(tool.removePoint(1)).toBe(true);
    expect(tool.removePoint(1)).toBe(false);
  });
});

describe('multi-select', () => {
  beforeEach(setup);

  it('box selects, moves and deletes roads in one undo step', () => {
    const before = roads();
    game.addRoad({ typeId: 'street_2', points: [{ x: -200, z: Z }, { x: 100, z: Z }] });
    game.addRoad({ typeId: 'street_2', points: [{ x: -200, z: Z + 80 }, { x: 100, z: Z + 80 }] });
    const tool = new MultiTool(host);
    tool.down(at(-250, Z - 40), mouse());
    tool.move(at(150, Z + 120));
    tool.up();
    expect(tool.roads.size).toBe(2);
    tool.nudge(0, 10);
    expect(game.getState().roads.at(-1)!.points[0].z).toBe(Z + 90);
    tool.click(at(0, Z + 10), mouse({ shiftKey: true }));
    expect(tool.roads.size).toBe(1);
    tool.click(at(0, Z + 10), mouse({ shiftKey: true }));
    tool.remove();
    expect(roads()).toBe(before);
    game.undo();
    expect(roads()).toBe(before + 2);
  });
});

/* The world generators behind these two are being built in parallel, so assert that
   the tools agree with whatever the Game reports rather than a particular outcome. */
describe('interchange and tower tools', () => {
  beforeEach(setup);

  it('previews through Game and only builds what Game accepts', () => {
    const tool = new InterchangeTool(host);
    tool.click(at(1200, 1200));
    expect(tool.pinned).toBe(true);
    const expected = game.previewInterchange(tool.spec);
    expect(tool.result?.ok).toBe(expected.ok);
    const before = roads();
    const built = tool.build();
    expect(built).toBe(expected.ok);
    if (!expected.ok) {
      expect(roads()).toBe(before);
      expect(toasts.at(-1)).toBe(expected.error);
    } else expect(roads()).toBeGreaterThan(before);
    tool.cancel();
    expect(tool.preview()).toEqual([]);
  });

  it('applies category presets and reports metrics', () => {
    const tool = new TowerTool(host);
    tool.spec.name = 'Spire';
    tool.preset('hotel', 'indian');
    expect(tool.spec).toMatchObject({ category: 'hotel', style: 'indian', name: 'Spire' });
    expect(tool.metrics().cost).toBeGreaterThan(0);
    tool.move(at(900, 900));
    expect(tool.check?.ok).toBe(game.previewSkyscraper(tool.spec, 900, 900, 0).ok);
    expect(tool.edit('nope')).toBe(false);
  });
});

describe('tools against the World backends', () => {
  beforeEach(setup);

  it('builds a full circle as a closed road', () => {
    const tool = new AlignTool(host);
    tool.setShape('circle');
    tool.options.sweepDeg = 360;
    tool.click(at(0, Z));
    tool.click(at(120, Z));
    expect(tool.spec(tool.staged!).closed).toBe(true);
    expect(tool.build()).toBe(true);
    expect(game.getState().roads.at(-1)?.closed).toBe(true);
  });

  it('takes the corridor from the road type and reports the rail slope limit', () => {
    const tool = new AlignTool(host);
    tool.setKind('bridge');
    tool.setType('rail_double');
    expect(tool.corridor).toBe('rail');
    tool.click(at(-60, Z));
    tool.click(at(60, Z));
    expect(tool.report?.valid).toBe(false);
    expect(tool.report?.error).toMatch(/gradient/i);
    tool.setCorridor('metro');
    expect(tool.typeId.startsWith('metro_')).toBe(true);
  });

  it('builds an interchange and removes it again', () => {
    const tool = new InterchangeTool(host);
    const before = roads();
    // The map has water, so take the first dry site.
    const steps = Array.from({ length: 17 }, (_, i) => -2000 + i * 250);
    const sites = steps.flatMap((x) => steps.map((z) => at(x, z)));
    const site = sites.find((p) => game.previewInterchange({ ...tool.spec, x: p.x, z: p.z }).ok);
    expect(site).toBeDefined();
    tool.click(site!);
    expect(tool.build()).toBe(true);
    expect(roads()).toBeGreaterThan(before);
    const id = game.getState().infra!.interchanges.at(-1)!.id;
    expect(game.removeInterchange(id).ok).toBe(true);
    expect(roads()).toBe(before);
  });
});
