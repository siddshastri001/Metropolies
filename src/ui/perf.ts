import { GRAPHICS_PRESET_LABELS, GRAPHICS_PRESETS, type GraphicsPreset } from '../core/settings';
import { btn, h, select, stat, View } from './dom';
import { drawLines } from './charts';
import { num } from './format';
import { choosePreset } from './modal';
import type { Ui } from './context';

/** `samples` is the rolling FPS history owned by the caller. */
export function buildPerf(ui: Ui, samples: number[], onClose: () => void): View {
  const v = new View('perf glass');
  const p = () => ui.game.getPerformance();
  const na = (x: number | null | undefined, unit: string, digits = 0) => (x === null || x === undefined ? 'N/A' : `${num(x, digits)}${unit}`);
  const chart = h('canvas', { width: 300, height: 60, class: 'chart', role: 'img', 'aria-label': 'Frames per second history' });
  v.bind(() => drawLines(chart, [samples], ['#4fd8eb']));
  v.add(
    h('header', null, h('strong', null, 'Performance'), btn('', onClose, { icon: 'close', kind: 'ghost', aria: 'Close performance dashboard' })),
    chart,
    h('div', 'stat-grid',
      stat(v, 'FPS', () => num(p().fps)),
      stat(v, 'Frame time', () => na(p().frameTimeMs, ' ms', 1)),
      stat(v, 'Simulation', () => na(p().simStepMs, ' ms', 2)),
      stat(v, 'Render', () => na(p().renderMs, ' ms', 2)),
      stat(v, 'CPU', () => na(p().cpuLoad, '%')),
      stat(v, 'GPU', () => na(p().gpuLoad, '%')),
      stat(v, 'RAM', () => na(p().ramMB, ' MB')),
      stat(v, 'VRAM', () => na(p().vramMB, ' MB')),
      stat(v, 'Citizens', () => num(p().citizensSimulated)),
      stat(v, 'Vehicles', () => num(p().vehiclesSimulated)),
      stat(v, 'Sim speed', () => `${p().simulationSpeed}×`),
      stat(v, 'Draw calls', () => num(p().render?.drawCalls)),
      stat(v, 'Triangles', () => num(p().render?.triangles)),
      stat(v, 'Instances', () => num(p().render?.instances)),
    ),
    select(v, {
      label: 'Graphics preset',
      options: [...GRAPHICS_PRESETS, 'custom' as const].map((x) => [x, GRAPHICS_PRESET_LABELS[x]]),
      get: () => ui.game.getGraphicsSettings().preset,
      set: (x) => x !== 'custom' && choosePreset(ui, x as Exclude<GraphicsPreset, 'custom'>),
    }),
  );
  return v;
}
