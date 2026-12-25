/** Canvas 2D minimap with cached terrain / structure layers. */
import type { EnvironmentFields, GameState, OverlayMode } from '../core/types';
import { FIELD_RES, HALF_WORLD, WORLD_SIZE } from '../core/types';
import { sampleSpline } from '../core/geometry';
import { elevationColor } from '../core/settings';
import { sampleHeight } from '../world/terrain';
import { getBuildingTemplate } from '../world/catalog';
import { btn, h } from './dom';
import { rgbCss } from './format';
import { OVERLAYS, type Ui } from './context';

const SIZE = 220;
const RES = 128;

const FIELD_FOR: Partial<Record<OverlayMode, keyof EnvironmentFields>> = {
  traffic: 'traffic', crime: 'crime', pollution: 'air', noise: 'noise', land_value: 'landValue', healthcare: 'health',
  education: 'education', electricity: 'power', water: 'water', transport: 'transit', employment: 'employment',
  population: 'population', safety: 'safety', accessibility: 'transit',
};

const CATEGORY_COLOR: Record<string, string> = {
  residential: '#86e29b', commercial: '#6fb7ff', industrial: '#f0b35f', healthcare: '#ff7b86', education: '#c9a2ff',
  safety: '#7f9cff', utility: '#f7e16b', transport: '#d0d8e6', government: '#e6e0c8',
};

function makeCanvas(size: number): HTMLCanvasElement {
  return h('canvas', { width: size, height: size });
}

export function createMinimap(ui: Ui): { el: HTMLElement; update(dt: number): void; invalidate(): void } {
  const canvas = h('canvas', { width: SIZE, height: SIZE, role: 'img', 'aria-label': 'Minimap. Click or drag to move the camera.' });
  const terrainLayer = makeCanvas(RES);
  const structureLayer = makeCanvas(SIZE * 2);
  const fieldLayer = makeCanvas(FIELD_RES);
  let zoom = 1;
  let terrainKey = '';
  let structureKey = '';
  let fieldKey = '';
  let cameraKey = '';
  let timer = 1;
  let view = { x: 0, z: 0 };
  let dragging = false;

  const drawTerrain = (s: GameState) => {
    const ctx = terrainLayer.getContext('2d')!;
    const img = ctx.createImageData(RES, RES);
    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) {
        const x = (i / (RES - 1)) * WORLD_SIZE - HALF_WORLD;
        const z = (j / (RES - 1)) * WORLD_SIZE - HALF_WORLD;
        const y = sampleHeight(s.terrain, x, z);
        const o = (j * RES + i) * 4;
        let c: number[];
        if (y < s.terrain.waterLevel) {
          const d = Math.min(1, (s.terrain.waterLevel - y) / 20);
          c = [34 - d * 16, 98 - d * 46, 140 - d * 50];
        } else {
          const shade = 1 + Math.max(-0.35, Math.min(0.35, (y - sampleHeight(s.terrain, x - 40, z - 40)) / 22));
          const k = Math.min(1, (y - s.terrain.waterLevel) / 140);
          c = [(52 + k * 90) * shade, (96 + k * 30) * shade, (66 + k * 40) * shade];
        }
        img.data.set([c[0], c[1], c[2], 255], o);
      }
    }
    ctx.putImageData(img, 0, 0);
  };

  const drawStructures = (s: GameState) => {
    const ctx = structureLayer.getContext('2d')!;
    const size = structureLayer.width;
    const k = size / WORLD_SIZE;
    const map = (v: number) => (v + HALF_WORLD) * k;
    ctx.clearRect(0, 0, size, size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const line = (pts: { x: number; z: number }[], close = false) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(map(p.x), map(p.z)) : ctx.moveTo(map(p.x), map(p.z))));
      if (close) ctx.closePath();
    };
    for (const d of s.districts) {
      line(d.points, true);
      ctx.fillStyle = rgbCss(d.color, 0.16);
      ctx.strokeStyle = rgbCss(d.color, 0.9);
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
    }
    for (const r of s.roads) {
      line(sampleSpline(r.points, !!r.closed, 30));
      const highway = /highway|express|toll/.test(r.typeId);
      ctx.strokeStyle = highway ? '#ffbe55' : r.elevation === 'tunnel' ? 'rgba(200,210,225,.4)' : '#d5dde9';
      ctx.lineWidth = highway ? 3 : 1.6;
      ctx.stroke();
    }
    for (const b of s.buildings) {
      ctx.fillStyle = CATEGORY_COLOR[buildingCategory(b.zone, b.templateId)] ?? '#c4ccd8';
      const w = Math.max(2.5, b.width * k);
      const d = Math.max(2.5, b.depth * k);
      ctx.fillRect(map(b.x) - w / 2, map(b.z) - d / 2, w, d);
    }
    for (const route of s.transport.routes) {
      const pts = route.stopIds.map((id) => s.transport.stops.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
      line(pts);
      ctx.strokeStyle = rgbCss(route.color);
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  };

  const drawField = (s: GameState, mode: OverlayMode) => {
    const ctx = fieldLayer.getContext('2d')!;
    const img = ctx.createImageData(FIELD_RES, FIELD_RES);
    const field = FIELD_FOR[mode] ? s.environment.fields[FIELD_FOR[mode]!] : undefined;
    const good = OVERLAYS.find((o) => o.id === mode)?.goodHigh ?? true;
    for (let j = 0; j < FIELD_RES; j++) {
      for (let i = 0; i < FIELD_RES; i++) {
        const o = (j * FIELD_RES + i) * 4;
        if (mode === 'elevation') {
          const c = elevationColor(sampleHeight(s.terrain, (i / (FIELD_RES - 1)) * WORLD_SIZE - HALF_WORLD, (j / (FIELD_RES - 1)) * WORLD_SIZE - HALF_WORLD));
          img.data.set([c[0], c[1], c[2], 225], o);
        } else {
          const value = Math.max(0, Math.min(1, field?.[j * FIELD_RES + i] ?? 0));
          const q = good ? value : 1 - value;
          img.data.set([255 * Math.min(1, 2 - q * 2), 230 * Math.min(1, q * 2), 90, good && value === 0 ? 70 : 150], o);
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  };

  /** Visible world span and top-left corner. */
  const windowRect = () => {
    const span = WORLD_SIZE / zoom;
    const clampC = (v: number) => Math.max(-HALF_WORLD + span / 2, Math.min(HALF_WORLD - span / 2, v));
    return { span, x0: clampC(view.x) - span / 2, z0: clampC(view.z) - span / 2 };
  };

  const paint = () => {
    const s = ui.state();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const tk = `${s.seed}:${s.terrain.revision}:${s.terrain.waterLevel}`;
    if (tk !== terrainKey) {
      terrainKey = tk;
      drawTerrain(s);
      fieldKey = '';
    }
    const r = s.revisions;
    const sk = `${s.seed}:${r.roads}:${r.buildings}:${r.districts}:${r.transport}:${s.roads.length}:${s.buildings.length}`;
    if (sk !== structureKey) {
      structureKey = sk;
      drawStructures(s);
    }
    const { span, x0, z0 } = windowRect();
    const src = (layer: HTMLCanvasElement) => {
      const k = layer.width / WORLD_SIZE;
      ctx.drawImage(layer, (x0 + HALF_WORLD) * k, (z0 + HALF_WORLD) * k, span * k, span * k, 0, 0, SIZE, SIZE);
    };
    ctx.clearRect(0, 0, SIZE, SIZE);
    src(terrainLayer);
    if (ui.overlay !== 'none') {
      const fk = `${ui.overlay}:${s.environment.fieldsRevision}:${s.terrain.revision}`;
      if (fk !== fieldKey) {
        fieldKey = fk;
        drawField(s, ui.overlay);
      }
      src(fieldLayer);
    }
    src(structureLayer);

    const cam = ui.camera.getState();
    const k = SIZE / span;
    const px = (cam.position.x - x0) * k;
    const pz = (cam.position.z - z0) * k;
    const tx = (cam.target.x - x0) * k;
    const tz = (cam.target.z - z0) * k;
    const top = ui.camera.mode === 'satellite';
    const angle = top ? -Math.PI / 2 : Math.atan2(tz - pz, tx - px);
    const cx = Math.max(6, Math.min(SIZE - 6, top ? tx : px));
    const cz = Math.max(6, Math.min(SIZE - 6, top ? tz : pz));
    // View cone
    ctx.fillStyle = 'rgba(255,255,255,.14)';
    ctx.beginPath();
    ctx.moveTo(cx, cz);
    ctx.arc(cx, cz, 42, angle - 0.5, angle + 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffbe55';
    ctx.strokeStyle = '#0b1220';
    ctx.beginPath();
    ctx.arc(cx, cz, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(tx - 3, tz - 3, 6, 6);
  };

  const focus = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const { span, x0, z0 } = windowRect();
    ui.camera.focusOn(x0 + ((e.clientX - rect.left) / rect.width) * span, z0 + ((e.clientY - rect.top) / rect.height) * span);
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    focus(e);
  });
  canvas.addEventListener('pointermove', (e) => dragging && focus(e));
  const stop = () => (dragging = false);
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);

  const zoomBtn = btn('1×', () => {
    zoom = zoom === 1 ? 2.5 : zoom === 2.5 ? 6 : 1;
    zoomBtn.querySelector('span')!.textContent = `${zoom}×`;
    cameraKey = '';
    timer = 1;
  }, { class: 'minimap-zoom', tip: 'Minimap zoom', aria: 'Change minimap zoom' });

  return {
    el: h('div', 'minimap glass', canvas, zoomBtn),
    invalidate() {
      terrainKey = structureKey = fieldKey = cameraKey = '';
      timer = 1;
    },
    update(dt: number) {
      timer += dt;
      const cam = ui.camera.getState();
      const ck = [cam.position.x, cam.position.z, cam.target.x, cam.target.z, ui.overlay].map((v) => (typeof v === 'number' ? Math.round(v / 4) : v)).join();
      const moved = ck !== cameraKey;
      if (timer < (moved ? 0.066 : 0.5)) return;
      timer = 0;
      cameraKey = ck;
      // Keep the zoomed window still while the player drags on it.
      if (!dragging) view = { x: cam.target.x, z: cam.target.z };
      paint();
    },
  };
}

function buildingCategory(zone: string | undefined, templateId: string): string {
  if (zone?.startsWith('res_')) return 'residential';
  if (zone?.startsWith('com_')) return 'commercial';
  if (zone?.startsWith('ind_')) return 'industrial';
  return getBuildingTemplate(templateId)?.category ?? 'other';
}
