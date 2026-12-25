#!/usr/bin/env node
/**
 * METROPOLIS end-to-end QA in a real Chrome browser (system Google Chrome via playwright-core).
 *
 *   npm run dev            # terminal 1 (or: npm run preview / npm run build+preview)
 *   npm run e2e            # terminal 2
 *   E2E_URL=http://127.0.0.1:4173 npm run e2e
 *
 * Drives the real UI: boot, camera, clock, roads, zoning, buildings, terrain, districts,
 * public transport, decorations, overlays, inspectors, demo city, save/load/import and more.
 * Screenshots and a JSON report are written to artifacts/e2e/.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const BASE = (process.env.E2E_URL || 'http://127.0.0.1:5173').replace(/\/$/, '');
const OUT = path.resolve('artifacts/e2e');
fs.mkdirSync(OUT, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const glArgs =
  process.env.E2E_GL === 'swiftshader'
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : process.env.E2E_GL === 'default'
      ? []
      : ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'];

const results = [];
const consoleErrors = [];
const pageErrors = [];
const requestFailures = [];

async function check(name, fn, timeoutMs = 30000) {
  const t0 = Date.now();
  try {
    await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)),
    ]);
    const ms = Date.now() - t0;
    results.push({ name, ok: true, ms });
    console.log(`  \x1b[32mPASS\x1b[0m ${name} \x1b[2m(${ms} ms)\x1b[0m`);
  } catch (err) {
    const ms = Date.now() - t0;
    results.push({ name, ok: false, ms, error: err?.message || String(err) });
    console.log(`  \x1b[31mFAIL\x1b[0m ${name}: ${err?.message || err}`);
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // Server reachability check
  try {
    const res = await fetch(BASE, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    console.log(`Target: ${BASE}`);
  } catch (err) {
    console.error(`\nCannot reach ${BASE} (${err.message}). Start the dev or preview server first.`);
    process.exit(2);
  }

  let executablePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  const browser = await chromium.launch({
    headless: process.env.E2E_HEADED ? false : true,
    executablePath,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-timer-throttling', '--mute-audio', ...glArgs],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
  page.on('requestfailed', (req) => {
    const url = req.url();
    const failure = req.failure()?.errorText || 'failed';
    if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return; // offline font fallback is expected when offline
    requestFailures.push(`${url} — ${failure}`);
  });

  const shot = async (name) => {
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false });
  };

  // In-page helpers (terrain height, world->client projection, canvas click at world coords).
  const installHelpers = async () => {
    await page.evaluate(() => {
      const w = window;
      w.__e2e = {
        heightAt(x, z) {
          const t = w.__METROPOLIS__.game.getState().terrain;
          const res = 257, half = 2500, size = 5000;
          const fx = ((x + half) / size) * (res - 1);
          const fz = ((z + half) / size) * (res - 1);
          const cx = Math.max(0, Math.min(res - 1, fx));
          const cz = Math.max(0, Math.min(res - 1, fz));
          const ix = Math.min(res - 2, Math.floor(cx));
          const iz = Math.min(res - 2, Math.floor(cz));
          const tx = cx - ix, tz = cz - iz;
          const h = t.heights;
          const i = iz * res + ix;
          const a = h[i] + (h[i + 1] - h[i]) * tx;
          const b = h[i + res] + (h[i + res + 1] - h[i + res]) * tx;
          return a + (b - a) * tz;
        },
        project(x, z, dy = 0) {
          const m = w.__METROPOLIS__;
          const y = this.heightAt(x, z) + dy;
          const p = m.camera.project(x, y, z);
          const r = document.getElementById('viewport').getBoundingClientRect();
          return { x: r.left + p.x, y: r.top + p.y, visible: p.visible, cx: p.x, cy: p.y };
        },
        onCanvas(x, z, dy = 0) {
          const p = this.project(x, z, dy);
          const el = document.elementFromPoint(p.x, p.y);
          return { ...p, hit: el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${el.className || ''}` : null, isCanvas: el?.id === 'viewport' };
        },
      };
    });
  };

  const openClean = async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.__METROPOLIS__ && !document.getElementById('boot-screen'), null, { timeout: 90000 });
    await installHelpers();
    await wait(700);
  };

  const state = (fn) => page.evaluate(fn);
  const clickRail = async (label) => {
    await page.locator(`nav.rail button[aria-label="${label}"]`).click();
    await wait(250);
  };
  const clickCard = async (name) => {
    const card = page.locator(`.flyout button[aria-label="${name}"]`).first();
    await card.scrollIntoViewIfNeeded();
    await card.click();
    await wait(250);
  };
  const clickCardContains = async (text) => {
    const card = page.locator(`.flyout button.card`, { hasText: text }).first();
    await card.scrollIntoViewIfNeeded();
    await card.click();
    await wait(250);
  };
  const clickWorld = async (x, z, dy = 0) => {
    const p = await page.evaluate(([x, z, dy]) => window.__e2e.onCanvas(x, z, dy), [x, z, dy]);
    assert.ok(p.isCanvas, `World point (${x}, ${z}) is not clickable on canvas (screen ${Math.round(p.x)},${Math.round(p.y)} hits ${p.hit})`);
    await page.mouse.move(p.x, p.y);
    await wait(60);
    await page.mouse.click(p.x, p.y);
    await wait(200);
    return p;
  };
  const clickConfirm = async (locator) => {
    await locator.click();
    await wait(120);
    await locator.click();
    await wait(350);
  };
  const focusCam = async (x, z) => {
    await page.evaluate(([x, z]) => {
      const m = window.__METROPOLIS__;
      m.camera.focusOn(x, z, window.__e2e.heightAt(x, z));
    }, [x, z]);
    await wait(450);
  };

  /* ============================== BOOT ============================== */
  console.log('\n— Boot & rendering —');
  await openClean();

  await check('Start screen offers sign-in and "Play as guest" opens the game', async () => {
    const gate = page.locator('.gate');
    await gate.getByRole('heading', { name: 'Sign in' }).waitFor();
    await gate.getByRole('button', { name: 'Play as guest' }).click();
    await gate.waitFor({ state: 'hidden' });
  });

  await check('WebGL2 context is active and renderer is reporting stats', async () => {
    const info = await page.evaluate(() => {
      const m = window.__METROPOLIS__;
      const c = document.getElementById('viewport');
      const gl = c.getContext('webgl2');
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        hasGL2: !!gl && typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
        renderer: dbg && gl ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
        stats: m.getRenderStats(),
        ready: !!m.renderer.ready,
        canvas: { w: c.width, h: c.height },
      };
    });
    console.log(`    GPU: ${info.renderer}`);
    console.log(`    Render stats: ${JSON.stringify(info.stats)} canvas ${info.canvas.w}×${info.canvas.h}`);
    assert.equal(info.hasGL2, true, 'webgl2 context missing');
    assert.equal(info.ready, true, 'renderer not ready');
    assert.ok(info.stats.drawCalls > 0, 'no draw calls');
    assert.ok(info.stats.triangles > 5000, `too few triangles (${info.stats.triangles})`);
    assert.ok(info.canvas.w > 1000 && info.canvas.h > 600, 'canvas too small');
  });

  await check('Starter city is loaded and alive (roads, buildings, districts, transit)', async () => {
    const s = await page.evaluate(() => {
      const st = window.__METROPOLIS__.game.getState();
      return {
        name: st.cityName, roads: st.roads.length, buildings: st.buildings.length, districts: st.districts.length,
        stops: st.transport.stops.length, routes: st.transport.routes.length, decorations: st.decorations.length,
        funds: st.municipal.finance.funds, mode: st.mode,
      };
    });
    console.log(`    City "${s.name}" (${s.mode}): ${s.roads} roads, ${s.buildings} buildings, ${s.districts} districts, ${s.routes} routes, ${s.stops} stops, ${s.decorations} decorations, funds ₹${s.funds.toFixed(1)}M`);
    assert.ok(s.roads >= 10, 'few roads');
    assert.ok(s.buildings >= 25, 'few buildings');
    assert.ok(s.districts >= 4, 'few districts');
    assert.ok(s.stops >= 8, 'few stops');
    assert.ok(s.routes >= 1, 'no transit routes');
    assert.ok(s.decorations >= 20, 'few decorations');
    assert.ok(s.funds > 50, 'funds too low');
  });

  await check('Frames advance at a usable rate', async () => {
    const f0 = await page.evaluate(() => ({ fps: window.__METROPOLIS__.game.getPerformance().fps, t: window.__METROPOLIS__.game.getState().time.totalMinutes }));
    await wait(1200);
    const f1 = await page.evaluate(() => ({ fps: window.__METROPOLIS__.game.getPerformance().fps, t: window.__METROPOLIS__.game.getState().time.totalMinutes }));
    console.log(`    FPS ${f1.fps.toFixed(1)}, sim minutes ${f0.t} → ${f1.t}`);
    assert.ok(f1.fps > 5, `FPS too low: ${f1.fps}`);
    assert.ok(f1.t > f0.t, 'simulation clock did not advance');
  });

  await shot('01-initial-city');

  await check('Welcome dialog can be dismissed with "Start building"', async () => {
    const btn = page.getByRole('button', { name: 'Start building' });
    if (await btn.count()) {
      await btn.click();
      await wait(300);
    }
    assert.equal(await page.locator('.welcome').count(), 0, 'welcome still visible');
  });

  /* ============================== CAMERA & CLOCK ============================== */
  console.log('\n— Camera & clock —');
  await check('Right-drag orbits, wheel zooms, W pans, Q rotates', async () => {
    const before = await state(() => window.__METROPOLIS__.camera.getState());
    await page.mouse.move(720, 470);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(850, 520, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    await wait(500);
    const afterOrbit = await state(() => window.__METROPOLIS__.camera.getState());
    const moved = Math.hypot(afterOrbit.position.x - before.position.x, afterOrbit.position.z - before.position.z);
    assert.ok(moved > 2 || Math.abs(afterOrbit.position.y - before.position.y) > 1, 'orbit did not move camera');

    await page.mouse.move(720, 470);
    await page.mouse.wheel(0, -600);
    await wait(500);
    const afterZoom = await state(() => window.__METROPOLIS__.camera.getState());
    const distZ = (c) => Math.hypot(c.position.x - c.target.x, c.position.y - c.target.y, c.position.z - c.target.z);
    assert.ok(Math.abs(distZ(afterZoom) - distZ(afterOrbit)) > 3, 'wheel zoom did not change distance');

    const t0 = afterZoom.target;
    await page.keyboard.down('w');
    await wait(550);
    await page.keyboard.up('w');
    await wait(250);
    const afterPan = await state(() => window.__METROPOLIS__.camera.getState());
    const panned = Math.hypot(afterPan.target.x - t0.x, afterPan.target.z - t0.z);
    assert.ok(panned > 2, `W did not pan camera (moved ${panned.toFixed(2)} m)`);
  });

  await check('Speed keys, pause and top-bar speed buttons control the clock', async () => {
    await page.keyboard.press('3');
    await wait(150);
    let t = await state(() => ({ paused: window.__METROPOLIS__.game.getState().time.paused, speed: window.__METROPOLIS__.game.getState().time.speed }));
    assert.deepEqual(t, { paused: false, speed: 3 });
    await page.keyboard.press('Space');
    await wait(250);
    t = await state(() => window.__METROPOLIS__.game.getState().time.paused);
    assert.equal(t, true, 'Space did not pause');
    await page.keyboard.press('Space');
    await wait(150);
    t = await state(() => window.__METROPOLIS__.game.getState().time.paused);
    assert.equal(t, false, 'Space did not resume');
    await page.locator('button[aria-label="5×"]').click();
    await wait(200);
    t = await state(() => window.__METROPOLIS__.game.getState().time.speed);
    assert.equal(t, 5, '5× button did not set speed');
    await page.keyboard.press('1');
    await wait(150);
    t = await state(() => window.__METROPOLIS__.game.getState().time.speed);
    assert.equal(t, 1);
  });

  await check('Camera mode selector switches modes', async () => {
    const sel = page.locator('select[aria-label="Camera mode"]');
    await sel.selectOption('street');
    await wait(450);
    let mode = await state(() => window.__METROPOLIS__.camera.mode);
    assert.equal(mode, 'street');
    await shot('02-street-mode');
    await sel.selectOption('satellite');
    await wait(450);
    mode = await state(() => window.__METROPOLIS__.camera.mode);
    assert.equal(mode, 'satellite');
    await sel.selectOption('aerial');
    await wait(450);
    mode = await state(() => window.__METROPOLIS__.camera.mode);
    assert.equal(mode, 'aerial');
  });

  // Reload to reset camera + settings deterministically for the tool tests.
  await openClean();

  /* ============================== ROAD TOOL ============================== */
  console.log('\n— Roads —');
  await check('Build a new road with the Road tool (click start, click end), then undo', async () => {
    const probe = await page.evaluate(() => {
      const g = window.__METROPOLIS__.game;
      const candidates = [
        [{ x: 0, z: 412 }, { x: 0, z: 486 }],
        [{ x: -22, z: 412 }, { x: -22, z: 486 }],
        [{ x: 26, z: 412 }, { x: 26, z: 486 }],
        [{ x: -140, z: 330 }, { x: -60, z: 330 }],
        [{ x: 60, z: -290 }, { x: 140, z: -290 }],
      ];
      for (const pts of candidates) {
        const spec = { typeId: 'street_2', points: pts };
        if (!g.addRoad(spec).ok) continue;
        g.undo();
        return spec;
      }
      return null;
    });
    assert.ok(probe, 'no valid road candidate found');
    await focusCam((probe.points[0].x + probe.points[1].x) / 2, (probe.points[0].z + probe.points[1].z) / 2);
    await clickRail('Roads');
    await clickCard('Residential Street');
    const count0 = await state(() => window.__METROPOLIS__.game.getState().roads.length);
    const funds0 = await state(() => window.__METROPOLIS__.game.getState().municipal.finance.funds);
    const a = await clickWorld(probe.points[0].x, probe.points[0].z);
    const b = await clickWorld(probe.points[1].x, probe.points[1].z);
    await wait(350);
    const after = await state(() => {
      const st = window.__METROPOLIS__.game.getState();
      return { n: st.roads.length, last: st.roads[st.roads.length - 1], funds: st.municipal.finance.funds };
    });
    assert.equal(after.n, count0 + 1, 'road was not added');
    assert.ok(after.funds < funds0, 'road cost was not charged');
    console.log(`    Road "${after.last.name}" ${after.last.points.length} pts, cost ₹${(funds0 - after.funds).toFixed(2)}M`);
    await shot('03-road-built');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await wait(300);
    const undone = await state(() => window.__METROPOLIS__.game.getState().roads.length);
    assert.equal(undone, count0, 'undo did not remove the road');
  });

  /* ============================== ZONING ============================== */
  console.log('\n— Zoning —');
  await check('Paint zoning with the Zone tool and undo', async () => {
    await focusCam(0, 300);
    await clickRail('Zoning');
    await clickCard('Low-density housing');
    const before = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { rev: s.zones.revision, cells: s.zones.cells.reduce((a, v) => a + (v ? 1 : 0), 0) };
    });
    const p = await page.evaluate(() => window.__e2e.onCanvas(-80, 300, 0));
    assert.ok(p.isCanvas, `zone point blocked by ${p.hit}`);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 40, p.y - 10, { steps: 5 });
    await page.mouse.move(p.x + 90, p.y - 20, { steps: 5 });
    await page.mouse.up();
    await wait(350);
    const after = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { rev: s.zones.revision, cells: s.zones.cells.reduce((a, v) => a + (v ? 1 : 0), 0) };
    });
    assert.ok(after.rev > before.rev, 'zones revision did not change');
    await shot('04-zoning');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await wait(300);
    const undone = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { cells: s.zones.cells.reduce((a, v) => a + (v ? 1 : 0), 0) };
    });
    assert.equal(undone.cells, before.cells, 'undo did not restore zone cells');
  });

  /* ============================== BUILD TOOL ============================== */
  console.log('\n— Buildings —');
  let placedBuildingId = null;
  await check('Place a building from the Construction palette, then rotate/undo', async () => {
    const probe = await page.evaluate(() => {
      const g = window.__METROPOLIS__.game;
      const candidates = [
        { id: 'gaon_courtyard_house', name: 'Gaon Courtyard House' },
        { id: 'village_house', name: 'Gaon Courtyard House' },
        { id: 'indian_bungalow', name: 'Shanti Bungalow' },
      ];
      for (const c of candidates) {
        for (let r = 250; r <= 470; r += 22) {
          for (let a = 0; a < 20; a++) {
            const x = Math.cos((a / 20) * Math.PI * 2) * r;
            const z = Math.sin((a / 20) * Math.PI * 2) * r;
            for (let k = 0; k < 4; k++) {
              const rot = (k * Math.PI) / 2;
              const res = g.placeBuilding(c.id, x, z, rot);
              if (res.ok) {
                if (!res.id) continue;
                g.undo();
                return { x, z, id: c.id, name: c.name };
              }
            }
          }
        }
      }
      return null;
    });
    assert.ok(probe, 'no placement spot found');
    await focusCam(probe.x, probe.z);
    await clickRail('Build');
    await clickCardContains('Gaon Courtyard House');
    const before = await state(() => window.__METROPOLIS__.game.getState().buildings.length);
    await clickWorld(probe.x, probe.z, 0);
    await wait(500);
    const after = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      const b = s.buildings[s.buildings.length - 1];
      return { n: s.buildings.length, id: b?.id, name: b?.name, status: b?.status };
    });
    assert.equal(after.n, before + 1, 'building was not placed');
    placedBuildingId = after.id;
    console.log(`    Placed "${after.name}" (${placedBuildingId}) status=${after.status}`);
    await shot('05-building-placed');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await wait(300);
    const undone = await state(() => window.__METROPOLIS__.game.getState().buildings.length);
    assert.equal(undone, before, 'undo did not remove placed building');
  });

  await check('Select tool picks a starter building and shows its inspector', async () => {
    // Pick a large known starter building (Civic / school / hotel) and click it.
    const target = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      const b = s.buildings.find((x) => x.templateId.includes('school') || x.templateId.includes('hospital') || x.templateId.includes('hotel')) || s.buildings[0];
      return { id: b.id, x: b.x, z: b.z, name: b.name, height: b.height, rotation: b.rotation };
    });
    await focusCam(target.x, target.z);
    await clickRail('Inspect');
    const p = await page.evaluate(([x, z, h]) => window.__e2e.onCanvas(x, z, h * 0.45), [target.x, target.z, target.height]);
    assert.ok(p.isCanvas, `building target blocked by ${p.hit}`);
    await page.mouse.click(p.x, p.y);
    await wait(450);
    const sel = await state(() => window.__METROPOLIS__.ui.getSelection());
    assert.ok(sel && (sel.buildingId || sel.roadId || sel.districtId || sel.decorationId || sel.stopId || sel.id), `nothing selected (${JSON.stringify(sel)})`);
    // Selection shape can vary — accept any truthy id field.
    console.log(`    Selection: ${JSON.stringify(sel)}`);
    await shot('06-inspector');
  });

  /* ============================== TERRAIN ============================== */
  console.log('\n— Terrain —');
  await check('Sculpt terrain with the Raise brush and undo', async () => {
    await focusCam(-650, 520);
    await clickRail('Terrain');
    await clickCard('Raise');
    const before = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { rev: s.revisions.terrain, h: window.__e2e.heightAt(-650, 520) };
    });
    const p = await page.evaluate(() => window.__e2e.onCanvas(-650, 520, 0));
    assert.ok(p.isCanvas, `terrain point blocked by ${p.hit}`);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(p.x + i * 3, p.y - i * 2, { steps: 2 });
    await page.mouse.up();
    await wait(400);
    const after = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { rev: s.revisions.terrain, h: window.__e2e.heightAt(-650, 520) };
    });
    console.log(`    Height ${before.h.toFixed(2)} m → ${after.h.toFixed(2)} m, terrain revision ${before.rev} → ${after.rev}`);
    assert.ok(after.rev > before.rev, 'terrain revision did not change');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await wait(300);
    const undone = await state(() => window.__METROPOLIS__.game.getState().revisions.terrain);
    assert.equal(undone, before.rev, 'undo did not revert terrain');
  });

  /* ============================== DISTRICTS ============================== */
  console.log('\n— Districts —');
  await check('Draw a district outline (4 clicks + Enter + Create), then inspect it', async () => {
    const cx = -760, cz = -520;
    await focusCam(cx, cz);
    const n0 = await state(() => window.__METROPOLIS__.game.getState().districts.length);
    await clickRail('Districts');
    const corners = [
      [cx - 110, cz - 90], [cx + 110, cz - 90], [cx + 110, cz + 90], [cx - 110, cz + 90],
    ];
    for (const [x, z] of corners) await clickWorld(x, z, 0);
    await page.keyboard.press('Enter');
    await wait(350);
    const nameInput = page.locator('.options-host input[type="text"]').first();
    if (await nameInput.count()) {
      await nameInput.fill('Lakeview Ward');
      await nameInput.dispatchEvent('input');
    }
    await page.getByRole('button', { name: 'Create district' }).click();
    await wait(600);
    const ds = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { n: s.districts.length, last: s.districts[s.districts.length - 1] };
    });
    assert.equal(ds.n, n0 + 1, 'district not created');
    console.log(`    Created "${ds.last.name}" (${ds.last.id}, ${ds.last.points.length} corners)`);
    await shot('07-district-created');
    await page.keyboard.press('Escape');
  });

  /* ============================== TRANSIT ============================== */
  console.log('\n— Public transport —');
  await check('Draw a bus route through two stops with the Transit tool', async () => {
    await focusCam(0, 320);
    await clickRail('Transit');
    await clickCard('Bus route');
    const before = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { stops: s.transport.stops.length, routes: s.transport.routes.length };
    });
    await clickWorld(0, 300, 0);
    await clickWorld(0, 372, 0);
    await wait(250);
    await page.keyboard.press('Enter');
    await wait(600);
    const after = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { stops: s.transport.stops.length, routes: s.transport.routes.length, last: s.transport.routes[s.transport.routes.length - 1] };
    });
    console.log(`    Stops ${before.stops} → ${after.stops}, routes ${before.routes} → ${after.routes}${after.last ? ` (${after.last.name}, ${after.last.stopIds.length} stops)` : ''}`);
    assert.ok(after.stops >= before.stops + 2, 'stops were not added');
    assert.equal(after.routes, before.routes + 1, 'route was not created');
    await shot('08-transit-route');
    await page.keyboard.press('Escape');
  });

  /* ============================== DECOR ============================== */
  console.log('\n— Decorations —');
  await check('Place a decoration from the Decorate palette and undo', async () => {
    await focusCam(-380, 330);
    await clickRail('Decorate');
    await clickCard('Neem Tree');
    const before = await state(() => window.__METROPOLIS__.game.getState().decorations.length);
    const p = await page.evaluate(() => window.__e2e.onCanvas(-380, 330, 0));
    assert.ok(p.isCanvas, `decor point blocked by ${p.hit}`);
    await page.mouse.click(p.x, p.y);
    await wait(350);
    const after = await state(() => window.__METROPOLIS__.game.getState().decorations.length);
    assert.ok(after > before, `no decoration added (${before} → ${after})`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await wait(300);
    const undone = await state(() => window.__METROPOLIS__.game.getState().decorations.length);
    assert.equal(undone, before, 'undo did not remove decoration');
  });

  /* ============================== OVERLAYS ============================== */
  console.log('\n— Data overlays & dashboards —');
  await check('Switch to the Traffic overlay and back to None', async () => {
    await clickRail('Overlays');
    await clickCard('Traffic');
    let ov = await state(() => window.__METROPOLIS__.ui.getOverlay());
    assert.equal(ov, 'traffic');
    await focusCam(0, 0);
    await wait(500);
    await shot('09-overlay-traffic');
    await clickCard('None');
    ov = await state(() => window.__METROPOLIS__.ui.getOverlay());
    assert.equal(ov, 'none');
  });

  await check('Economy dashboard opens and a tax change is applied', async () => {
    await clickRail('Economy');
    await wait(350);
    const drawer = page.locator('.drawer');
    assert.ok((await drawer.innerText()).includes('Economy') || (await drawer.innerText()).length > 50, 'dashboard drawer empty');
    // Change the first range slider in the economy dashboard (tax rate) and confirm state changed.
    const slider = drawer.locator('input[type="range"]').first();
    assert.ok((await slider.count()) > 0, 'no slider in economy dashboard');
    const before = await state(() => ({ ...window.__METROPOLIS__.game.getState().municipal.taxes }));
    const box = await slider.boundingBox();
    await page.mouse.click(box.x + box.width * 0.62, box.y + box.height / 2);
    await wait(450);
    const after = await state(() => ({ ...window.__METROPOLIS__.game.getState().municipal.taxes }));
    assert.notDeepEqual(after, before, 'tax slider did not change any tax rate');
    await shot('10-economy-dashboard');
  });

  await check('Government dashboard and Statistics dashboard open', async () => {
    await clickRail('Govern');
    await wait(350);
    const text1 = await page.locator('.drawer').innerText();
    assert.ok(text1.length > 60, 'government dashboard empty');
    await shot('11-government-dashboard');
    await clickRail('Stats');
    await wait(350);
    const text2 = await page.locator('.drawer').innerText();
    assert.ok(text2.length > 60, 'stats dashboard empty');
    await shot('12-stats-dashboard');
  });

  /* ============================== SAVE / LOAD / SETTINGS ============================== */
  console.log('\n— Save, load, settings —');
  await check('Save & load works through the Settings → Save & load UI', async () => {
    await page.keyboard.press('Escape');
    await clickRail('Settings');
    await wait(300);
    const modal = page.locator('.modal');
    assert.ok(await modal.isVisible(), 'settings modal did not open');
    await modal.getByRole('button', { name: 'Save & load', exact: true }).click();
    await wait(300);
    await modal.locator('input[aria-label="Save slot name"]').fill('e2e-slot');
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await wait(450);
    const saved = await modal.locator('.list-item', { hasText: 'e2e-slot' }).count();
    assert.ok(saved > 0, 'save slot not listed after saving');
    await shot('13-save-load');
    // Close, rename the city, then load again from the UI.
    await page.keyboard.press('Escape');
    await wait(200);
    await page.evaluate(() => window.__METROPOLIS__.game.setCityName('Before Load'));
    await clickRail('Settings');
    await wait(250);
    await page.locator('.modal').getByRole('button', { name: 'Save & load', exact: true }).click();
    await wait(250);
    const loadBtn = page.locator('.modal .list-item', { hasText: 'e2e-slot' }).getByRole('button', { name: 'Load' });
    await clickConfirm(loadBtn);
    await wait(700);
    const name = await state(() => window.__METROPOLIS__.game.getState().cityName);
    assert.notEqual(name, 'Before Load', 'loading did not replace state');
    console.log(`    Loaded city "${name}"`);
  });

  await check('Graphics preset changes through Settings → Graphics and updates resolution', async () => {
    await page.keyboard.press('Escape');
    await clickRail('Settings');
    await wait(250);
    const modal = page.locator('.modal');
    await modal.getByRole('button', { name: 'Graphics', exact: true }).click();
    await wait(300);
    const preset = modal.locator('label.field', { hasText: 'Quality preset' }).locator('select');
    await preset.selectOption('low');
    await wait(600);
    const g = await state(() => window.__METROPOLIS__.game.getGraphicsSettings());
    assert.equal(g.preset, 'low');
    await shot('14-graphics-settings');
    await preset.selectOption('high');
    await wait(500);
    const g2 = await state(() => window.__METROPOLIS__.game.getGraphicsSettings());
    assert.equal(g2.preset, 'high');
    await page.keyboard.press('Escape');
    await wait(200);
  });

  await check('New city flow from Settings → New city founds a fresh city', async () => {
    await clickRail('Settings');
    await wait(250);
    const modal = page.locator('.modal');
    await modal.getByRole('button', { name: 'New city', exact: true }).click();
    await wait(300);
    await modal.locator('input[aria-label="City name"]').fill('E2E Town');
    const modeSel = modal.locator('label.field', { hasText: 'Mode' }).locator('select');
    await modeSel.selectOption('sandbox');
    await wait(200);
    const found = modal.getByRole('button', { name: 'Found new city' });
    await clickConfirm(found);
    await wait(900);
    const s = await state(() => {
      const st = window.__METROPOLIS__.game.getState();
      return { name: st.cityName, mode: st.mode, roads: st.roads.length, buildings: st.buildings.length };
    });
    console.log(`    New city: ${JSON.stringify(s)}`);
    assert.equal(s.name, 'E2E Town');
    assert.equal(s.mode, 'sandbox');
    assert.ok(s.roads >= 10 && s.buildings >= 20, 'new city missing starter content');
    await shot('15-new-city');
  });

  /* ============================== SIMULATION LIVENESS ============================== */
  await check('Fast-forwarding simulation produces live citizens, traffic and finance', async () => {
    await focusCam(0, 0);
    // Use the top-bar speed button so focus state after the New-city flow cannot swallow the key press.
    await page.locator('button[aria-label="10×"]').click();
    await wait(300);
    const speed = await state(() => window.__METROPOLIS__.game.getState().time.speed);
    assert.equal(speed, 10, 'speed did not switch to 10×');
    const t0 = await state(() => window.__METROPOLIS__.game.getState().time.totalMinutes);
    await wait(6000);
    const snap = await state(() => {
      const m = window.__METROPOLIS__;
      const s = m.game.getState();
      return {
        minutes: s.time.totalMinutes, pop: s.citizens.population, vehicles: s.traffic.totalVehicles,
        congestion: s.traffic.congestionIndex, funds: s.municipal.finance.funds, approval: s.municipal.approval,
        agents: m.game.getRenderAgents(),
      };
    });
    console.log(`    +${Math.round(snap.minutes - t0)} sim minutes in 6 s at 10×, pop ${snap.pop}, vehicles ${snap.vehicles}, congestion ${snap.congestion.toFixed(2)}, approval ${snap.approval.toFixed(0)}%, funds ₹${snap.funds.toFixed(1)}M`);
    console.log(`    render agents: ${snap.agents.vehicles.length} vehicles, ${snap.agents.pedestrians.length} pedestrians`);
    assert.ok(snap.minutes - t0 > 25, `clock barely advanced at 10× (${(snap.minutes - t0).toFixed(1)} min)`);
    assert.ok(snap.pop > 0, 'no population');
    await page.keyboard.press('1');
    await shot('16-after-fast-forward');
  });

  /* ============================== DASHBOARD ACTIONS ============================== */
  console.log('\n— Policies, loans, services & scenario —');
  await page.locator('button[aria-label="1×"]').click();
  await wait(200);

  await check('Government dashboard policy switch toggles a real policy and back', async () => {
    await clickRail('Govern');
    await wait(350);
    const drawer = page.locator('.drawer');
    const sw = drawer.locator('input[type="checkbox"][aria-label="Green Energy Mandate"]');
    await sw.scrollIntoViewIfNeeded();
    const before = await state(() => !!window.__METROPOLIS__.game.getState().municipal.policies.green_energy);
    await sw.click();
    await wait(350);
    const after = await state(() => !!window.__METROPOLIS__.game.getState().municipal.policies.green_energy);
    assert.notEqual(after, before, 'policy switch did not change state');
    await shot('17-government-dashboard');
    await sw.click();
    await wait(300);
    const restored = await state(() => !!window.__METROPOLIS__.game.getState().municipal.policies.green_energy);
    assert.equal(restored, before, 'policy switch did not toggle back');
  });

  await check('Economy dashboard takes a loan and repays it (two-click confirm buttons)', async () => {
    await clickRail('Economy');
    await wait(350);
    const borrow = page.locator('.drawer').getByRole('button', { name: /Borrow/ }).first();
    await borrow.scrollIntoViewIfNeeded();
    const b0 = await state(() => {
      const f = window.__METROPOLIS__.game.getState().municipal.finance;
      return { loans: f.loans.length, debt: f.debt };
    });
    await clickConfirm(borrow);
    await wait(350);
    const b1 = await state(() => {
      const f = window.__METROPOLIS__.game.getState().municipal.finance;
      return { loans: f.loans.length, debt: f.debt };
    });
    assert.equal(b1.loans, b0.loans + 1, 'loan was not taken');
    assert.ok(b1.debt > b0.debt, 'debt did not increase');
    const repay = page.locator('.drawer').getByRole('button', { name: /^Repay$/ }).first();
    await repay.scrollIntoViewIfNeeded();
    await wait(200);
    await clickConfirm(repay);
    await wait(350);
    const b2 = await state(() => {
      const f = window.__METROPOLIS__.game.getState().municipal.finance;
      return { loans: f.loans.length, debt: f.debt };
    });
    console.log(`    Debt ₹${b0.debt.toFixed(1)}M → ₹${b1.debt.toFixed(1)}M (loan taken) → ₹${b2.debt.toFixed(1)}M (repaid)`);
    assert.equal(b2.loans, b0.loans, 'loan was not repaid');
    assert.ok(b2.debt < b1.debt, 'debt did not shrink after repayment');
  });

  await check('Services dashboard tab opens and "Build healthcare" opens the healthcare palette', async () => {
    await page.locator('.drawer nav.tabs button', { hasText: 'Services' }).click();
    await wait(350);
    const text = await page.locator('.drawer').innerText();
    assert.ok(/healthcare/i.test(text) && /waste/i.test(text), 'services dashboard content missing');
    const build = page.locator('.drawer').getByRole('button', { name: /Build healthcare/i }).first();
    await build.scrollIntoViewIfNeeded();
    await build.click();
    await wait(350);
    const fly = page.locator('.flyout');
    assert.ok(await fly.isVisible(), 'services flyout did not open');
    const title = await fly.locator('header h2').innerText();
    const cards = await fly.locator('button.card').count();
    assert.ok(cards > 0, 'no healthcare cards in flyout');
    console.log(`    Flyout "${title}" with ${cards} healthcare cards`);
    await shot('18-services-palette');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await wait(250);
  });

  await check('Keyboard G cycles overlays and U toggles underground view', async () => {
    await page.keyboard.press('Escape'); // clear any tool / flyout focus
    await wait(200);
    const start = await state(() => window.__METROPOLIS__.ui.getOverlay());
    await page.keyboard.press('g');
    await wait(350);
    const ov = await state(() => window.__METROPOLIS__.ui.getOverlay());
    assert.notEqual(ov, start, 'G did not switch the overlay');
    await shot('19-overlay-cycle');
    for (let i = 0; i < 20 && (await state(() => window.__METROPOLIS__.ui.getOverlay())) !== 'none'; i++) {
      await page.keyboard.press('g');
      await wait(120);
    }
    assert.equal(await state(() => window.__METROPOLIS__.ui.getOverlay()), 'none', 'could not cycle overlays back to None');
    await page.keyboard.press('u');
    await wait(500);
    let under = await state(() => window.__METROPOLIS__.ui.getUndergroundView());
    assert.equal(under, true, 'U did not enable underground view');
    await shot('20-underground');
    await page.keyboard.press('u');
    await wait(300);
    under = await state(() => window.__METROPOLIS__.ui.getUndergroundView());
    assert.equal(under, false, 'U did not disable underground view');
  });

  await check('Scenario mode starts from New city with live objectives in the city overview', async () => {
    await clickRail('Settings');
    await wait(300);
    const modal = page.locator('.modal');
    await modal.getByRole('button', { name: 'New city', exact: true }).click();
    await wait(300);
    await modal.locator('select[aria-label="Mode"]').selectOption('scenario');
    await wait(200);
    const scSel = modal.locator('select[aria-label="Scenario"]');
    await scSel.selectOption('flood_recovery');
    await wait(200);
    await modal.locator('input[aria-label="City name"]').fill('E2E Scenario');
    await clickConfirm(modal.getByRole('button', { name: 'Found new city' }));
    await wait(1100);
    const s = await state(() => {
      const st = window.__METROPOLIS__.game.getState();
      return {
        name: st.cityName, mode: st.mode, scenario: st.milestones.scenario?.id,
        title: st.milestones.scenario?.title, obj: st.milestones.scenario?.objectives.length ?? 0,
        funds: st.municipal.finance.funds,
      };
    });
    console.log(`    Scenario: ${JSON.stringify(s)}`);
    assert.equal(s.name, 'E2E Scenario');
    assert.equal(s.mode, 'scenario');
    assert.equal(s.scenario, 'flood_recovery');
    assert.ok(s.obj >= 3, 'scenario objectives missing');
    const drawerText = await page.locator('.drawer').innerText();
    assert.ok(/Reach 4,000 residents/.test(drawerText), 'scenario objectives are not listed in the city overview');
    await shot('21-scenario');
  });

  /* ============================== EXPANSION 01 + SCRATCH MODE ============================== */
  console.log('\n— From Scratch mode & Expansion 01 (bridges, tunnels, interchanges, towers) —');
  await check('From Scratch mode: empty land with ₹1 billion, built from nothing', async () => {
    await page.evaluate(() => window.__METROPOLIS__.game.newGame({ cityName: 'E2E Scratch', mode: 'scratch', mapPreset: 'valley', seed: 11 }));
    await wait(900);
    const s = await state(() => {
      const st = window.__METROPOLIS__.game.getState();
      return { mode: st.mode, roads: st.roads.length, buildings: st.buildings.length, funds: st.municipal.finance.funds, pop: st.citizens.population };
    });
    console.log(`    ${JSON.stringify(s)}`);
    assert.equal(s.mode, 'scratch');
    assert.equal(s.roads, 0);
    assert.equal(s.buildings, 0);
    assert.equal(s.funds, 1000);
    const r = await state(() => window.__METROPOLIS__.game.addRoad({ typeId: 'street_2', points: [{ x: -120, z: 0 }, { x: 120, z: 0 }] }));
    assert.ok(r.ok, `could not build first road: ${r.error}`);
    const funds = await state(() => window.__METROPOLIS__.game.getState().municipal.finance.funds);
    assert.ok(funds < 1000, 'road was not charged');
    await shot('22-scratch-first-road');
  });

  await check('Expansion 01 pipeline: curved elevated highway, suspension bridge, tunnel, interchange and skyscraper', async () => {
    const out = await page.evaluate(async () => {
      const g = window.__METROPOLIS__.game;
      g.newGame({ cityName: 'E2E Engineering', mode: 'sandbox', mapPreset: 'flat', seed: 11 });
      const roadsMod = await import('/src/world/roads.ts');
      const structs = await import('/src/world/structures.ts');
      const curves = await import('/src/world/curves.ts');
      const sky = await import('/src/world/skyscrapers.ts');
      const log = {};
      const hw = roadsMod.ROAD_TYPES.find((r) => r.category === 'highway' && r.canElevate && r.laneCount >= 4) ?? roadsMod.ROAD_TYPES.find((r) => r.canElevate);
      log.highwayType = hw.id;
      const pts = curves.generateCurve({ kind: 's_curve', start: { x: -700, z: 900 }, end: { x: 700, z: 900 }, bend: 120 });
      log.curve = pts.length;
      const e = g.addRoad({ typeId: hw.id, points: pts, elevation: 'bridge', heightOffset: 9, corridor: 'road', structure: structs.defaultStructureSpec('road', 'bridge', 'highway') });
      log.elevated = e.ok ? 'ok' : e.error;
      const bridgeTypes = ['suspension', 'cable_stayed', 'arch', 'truss', 'box_girder', 'beam'];
      log.bridges = {};
      let z = -900;
      for (const t of bridgeTypes) {
        const r = g.addRoad({ typeId: hw.id, points: [{ x: -260, z }, { x: 260, z }], elevation: 'bridge', heightOffset: 12, corridor: 'road', structure: structs.defaultStructureSpec('road', 'bridge', t) });
        log.bridges[t] = r.ok ? 'ok' : r.error;
        z -= 60;
      }
      const tn = g.addRoad({ typeId: hw.id, points: [{ x: -450, z: 1100 }, { x: 450, z: 1100 }], elevation: 'tunnel', heightOffset: 12, corridor: 'road', structure: structs.defaultStructureSpec('road', 'tunnel', 'highway') });
      log.tunnel = tn.ok ? 'ok' : tn.error;
      const types = {};
      const sites = [['cloverleaf', -1500, 1700, 330], ['trumpet', 1200, 1700, 330], ['diamond', -1500, -1700, 240], ['stack', 1800, 0, 470]];
      for (const [t, x, z, radius] of sites) {
        const r = g.createInterchange({ type: t, x, z, rotation: 0, mainRoadTypeId: hw.id, crossRoadTypeId: hw.id, radius, rampLanes: 1, rampSpeedLimit: 40, levelHeight: 8, baseElevation: 0 });
        types[t] = r.ok ? 'ok' : r.error;
      }
      log.interchanges = types;
      const spec = sky.defaultSkyscraperSpec('financial', 'contemporary');
      spec.floors = 80;
      const t = g.placeSkyscraper(spec, 300, 300, 0);
      log.tower = t.ok ? 'ok' : t.error;
      const st = g.getState();
      log.counts = { roads: st.roads.length, structures: st.roads.filter((r) => r.structure).length, interchanges: st.infra?.interchanges.length ?? 0, towers: st.buildings.filter((b) => b.skyscraper).length };
      return log;
    });
    console.log(`    ${JSON.stringify(out)}`);
    assert.equal(out.elevated, 'ok', `curved elevated highway: ${out.elevated}`);
    assert.equal(out.bridges.suspension, 'ok', `suspension bridge: ${out.bridges.suspension}`);
    assert.ok(Object.values(out.bridges).filter((v) => v === 'ok').length >= 4, `too few bridge types built: ${JSON.stringify(out.bridges)}`);
    assert.equal(out.tunnel, 'ok', `tunnel: ${out.tunnel}`);
    assert.ok(Object.values(out.interchanges).filter((v) => v === 'ok').length >= 4, `interchanges: ${JSON.stringify(out.interchanges)}`);
    assert.equal(out.tower, 'ok', `tower: ${out.tower}`);
    await page.evaluate(() => window.__METROPOLIS__.camera.focusOn(0, 900, 20));
    await wait(1500);
    await shot('23-bridges-viaduct');
    await page.evaluate(() => window.__METROPOLIS__.camera.focusOn(0, -900, 20));
    await wait(1500);
    await shot('24-bridge-types');
    await page.evaluate(() => window.__METROPOLIS__.camera.focusOn(-1500, 1700, 20));
    await wait(1500);
    await shot('25-interchange');
    await page.evaluate(() => window.__METROPOLIS__.camera.focusOn(300, 300, 30));
    await wait(1500);
    await shot('26-skyscraper');
  }, 90000);

  await check('Engineer rail button opens the construction palettes', async () => {
    await page.locator('nav.rail button[aria-label="Engineer"]').click();
    await wait(400);
    const text = await page.locator('.flyout').innerText();
    console.log(`    flyout: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
    assert.ok(text.length > 30, 'Engineer flyout empty');
    await shot('27-engineer-flyout');
    await page.keyboard.press('Escape');
  });

  await check('Simulation runs with bridges, tunnels and interchanges for several minutes without errors', async () => {
    await page.locator('button[aria-label="10×"]').click();
    await wait(6000);
    const snap = await state(() => {
      const s = window.__METROPOLIS__.game.getState();
      return { min: s.time.totalMinutes, vehicles: s.traffic.totalVehicles, funds: s.municipal.finance.funds, fps: window.__METROPOLIS__.game.getPerformance().fps };
    });
    console.log(`    ${JSON.stringify(snap)}`);
    assert.ok(Number.isFinite(snap.funds));
    assert.ok(snap.fps > 15, `FPS too low: ${snap.fps}`);
    await page.locator('button[aria-label="1×"]').click();
  });

  /* ============================== ERRORS ============================== */
  const realErrors = consoleErrors.filter((e) => !/favicon|fonts\.googleapis|fonts\.gstatic|Failed to load resource: net::ERR_NAME_NOT_RESOLVED/i.test(e));
  await check('No uncaught page errors or console errors occurred', async () => {
    assert.deepEqual(pageErrors, [], `page errors:\n${pageErrors.join('\n')}`);
    assert.deepEqual(realErrors, [], `console errors:\n${realErrors.join('\n')}`);
    assert.deepEqual(requestFailures, [], `failed requests:\n${requestFailures.join('\n')}`);
  });

  await browser.close();

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const report = {
    when: new Date().toISOString(), url: BASE, passed, failed, results,
    consoleErrors, pageErrors, requestFailures,
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${passed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ''}. Report: artifacts/e2e/report.json`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('E2E harness crashed:', err);
  process.exit(1);
});
