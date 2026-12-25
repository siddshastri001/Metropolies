/**
 * METROPOLIS — application entry point.
 * Boots the renderer, game (world + simulations), camera, HUD, audio and the frame loop.
 */
import type { RenderFrame, RendererApi } from './core/contracts';
import type { CameraState, RenderStats } from './core/types';
import { Game } from './game/Game';
import { MetropolisAudio } from './audio/AudioEngine';
import { createCamera, createRenderer } from './render';
import { createUI } from './ui';
import { sampleHeight } from './world/terrain';

const $ = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

function setBoot(pct: number, text: string): void {
  const bar = $('boot-bar');
  const status = $('boot-status');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  if (status) status.textContent = text;
}

function hideBoot(): void {
  const boot = $('boot-screen');
  if (!boot) return;
  boot.classList.add('done');
  window.setTimeout(() => boot.remove(), 650);
}

function showFatal(message: string): void {
  const boot = $('boot-screen');
  const status = $('boot-status');
  if (status) {
    status.textContent = message;
    status.style.color = '#ff8f8f';
  }
  if (boot) {
    boot.classList.remove('done');
    const bar = $('boot-bar');
    if (bar) bar.style.background = '#ff6b6b';
  }
}

async function main(): Promise<void> {
  const canvas = $<HTMLCanvasElement>('viewport');
  const uiRoot = $<HTMLElement>('ui-root');
  if (!canvas || !uiRoot) {
    showFatal('The page is missing its viewport elements.');
    return;
  }

  setBoot(10, 'Surveying the valley…');
  await nextFrame();

  const game = new Game(canvas, { cityName: 'Indraprastha', mode: 'career', mapPreset: 'valley' });
  const audio = new MetropolisAudio();
  game.attachAudio(audio);

  let renderer: RendererApi;
  try {
    setBoot(30, 'Compiling shaders and raising the terrain…');
    await nextFrame();
    renderer = await createRenderer(canvas);
    if (!renderer.ready) {
      showFatal('WebGL2 could not be initialised. Enable hardware acceleration or try a recent desktop browser.');
      return;
    }
  } catch (err) {
    console.error('[METROPOLIS] Renderer failed to start', err);
    showFatal(
      `WebGL2 could not start: ${err instanceof Error ? err.message : String(err)}. ` +
        'Try a recent desktop Chrome, Edge, Firefox or Safari with hardware acceleration enabled.',
    );
    return;
  }

  setBoot(65, 'Wiring camera and HUD…');
  await nextFrame();

  const cssSize = () => {
    const w = Math.max(320, canvas.clientWidth || window.innerWidth);
    const h = Math.max(240, canvas.clientHeight || window.innerHeight);
    return { w, h };
  };

  const camera = createCamera(canvas, cssSize().w, cssSize().h);
  game.attachRenderer(renderer);
  game.attachCamera(camera);

  const ui = createUI({ root: uiRoot, canvas, game, camera, events: game.events });

  let renderStats: RenderStats = { fps: 0, frameTimeMs: 16.7, drawCalls: 0, triangles: 0, instances: 0 };
  let cameraState: CameraState = camera.getState();

  /* ---------------------------- resize ---------------------------- */
  const applySize = () => {
    const { w, h } = cssSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Resolution scale and pixel limits are applied inside the renderer's render targets.
    renderer.resize(w, h, dpr);
    camera.setViewport(w, h);
  };
  applySize();
  window.addEventListener('resize', applySize);
  game.events.on('graphics-changed', () => applySize());
  window.addEventListener('orientationchange', () => window.setTimeout(applySize, 80));

  /* ---------------------------- hover ----------------------------- */
  let hover: { x: number; z: number; y?: number } | null = null;
  let pointerX = 0;
  let pointerY = 0;
  let pointerInside = false;
  let lastHoverAt = 0;
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    pointerX = e.clientX - rect.left;
    pointerY = e.clientY - rect.top;
    pointerInside = true;
  });
  canvas.addEventListener('pointerleave', () => {
    pointerInside = false;
    hover = null;
  });

  const refreshHover = (nowMs: number) => {
    if (!pointerInside || nowMs - lastHoverAt < 40) return;
    lastHoverAt = nowMs;
    const state = game.getState();
    const hit = renderer.screenToTerrain(pointerX, pointerY);
    if (hit && Math.abs(hit.x) < 2500 && Math.abs(hit.z) < 2500) {
      hover = { x: hit.x, z: hit.z, y: sampleHeight(state.terrain, hit.x, hit.z) };
    } else {
      hover = null;
    }
  };

  /* ---------------------------- audio ----------------------------- */
  let audioBooted = false;
  const wakeAudio = () => {
    if (audioBooted) return;
    audioBooted = true;
    void audio
      .init()
      .then(() => {
        const g = game.getGraphicsSettings();
        audio.setVolumes(g.masterVolume, g.musicVolume, g.sfxVolume);
      })
      .catch(() => undefined);
  };
  window.addEventListener('pointerdown', wakeAudio, { passive: true });
  window.addEventListener('keydown', wakeAudio);
  // Clean, subtle feedback on key UI interactions (skips while typing).
  window.addEventListener('pointerup', (e) => {
    if (!audio.ready) return;
    const el = (e.target as HTMLElement | null)?.closest?.('button, [role="button"], input[type="checkbox"], select');
    if (el) audio.playAlert('click');
  });

  /* ---------------------------- frame loop ------------------------ */
  let last = performance.now();
  let frameCount = 0;
  let bootHidden = false;
  let accumulated = 0;

  const stepFrame = (now: number) => {
    requestAnimationFrame(stepFrame);
    const rawDt = (now - last) / 1000;
    last = now;
    if (!Number.isFinite(rawDt) || rawDt <= 0) return;
    const dt = Math.min(rawDt, 0.1);

    // FPS cap (0 = uncapped). We skip whole frames to respect the requested limit.
    const gfx = game.getGraphicsSettings();
    if (gfx.fpsLimit > 0) {
      accumulated += rawDt * 1000;
      const interval = 1000 / gfx.fpsLimit;
      if (accumulated < interval - 1.5) return;
      accumulated = Math.min(accumulated - interval, interval);
    }

    const state = game.getState();

    // 1. Simulation / clock
    game.tick(dt);
    // 2. Camera input smoothing & damping
    camera.update(dt);
    // 3. HUD refresh
    ui.update(dt);
    // 4. Render
    cameraState = camera.getState();
    refreshHover(now);
    const agents = game.getRenderAgents();
    const frame: RenderFrame = {
      camera: cameraState,
      time: state.time,
      weather: state.weather,
      vehicles: agents.vehicles,
      pedestrians: agents.pedestrians,
      preview: ui.getPreview(),
      overlay: ui.getOverlay(),
      selection: ui.getSelection(),
      hover,
      undergroundView: ui.getUndergroundView(),
      undergroundLevel: ui.getUndergroundLevel() || null,
    };
    const r0 = performance.now();
    try {
      renderStats = renderer.render(frame);
    } catch (err) {
      console.error('[METROPOLIS] Render error', err);
    }
    const r1 = performance.now();
    game.recordRender(r1 - r0, renderStats);
    // 5. Audio reacts to city state
    audio.update(state, cameraState, dt);

    frameCount++;
    if (!bootHidden && frameCount >= 2) {
      bootHidden = true;
      setBoot(100, 'Welcome, Mayor.');
      hideBoot();
    }
  };

  // Expose a tiny debug surface for QA automation and support (non-essential to gameplay).
  (window as unknown as { __METROPOLIS__?: unknown }).__METROPOLIS__ = {
    game,
    renderer,
    camera,
    ui,
    audio,
    getRenderStats: () => renderStats,
  };

  setBoot(90, 'Opening the city gates…');
  await nextFrame();
  requestAnimationFrame((now) => {
    last = now;
    stepFrame(now);
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

main().catch((err) => {
  console.error('[METROPOLIS] Fatal boot error', err);
  showFatal(`Something went wrong while starting: ${err instanceof Error ? err.message : String(err)}`);
});

// Avoid an unhandled rejection from any stray promise killing silent audio/boot logic.
window.addEventListener('unhandledrejection', (e) => {
  console.warn('[METROPOLIS] Unhandled promise rejection', e.reason);
});
