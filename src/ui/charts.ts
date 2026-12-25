/** Small canvas line charts. */
import { h, View } from './dom';

export function lineChart(v: View, series: { label: string; color: string; values: () => number[] }[], height = 90): HTMLElement {
  const canvas = h('canvas', { width: 400, height, class: 'chart', role: 'img', 'aria-label': series.map((s) => s.label).join(', ') });
  const empty = h('p', 'muted', 'History appears as the city records data.');
  let last = '';
  v.bind(() => {
    const data = series.map((s) => s.values().filter(Number.isFinite));
    const key = data.map((d) => `${d.length}:${d[d.length - 1]}:${d[0]}`).join('|');
    if (key === last) return;
    last = key;
    const all = data.flat();
    const ok = data.some((d) => d.length > 1);
    canvas.hidden = !ok;
    empty.hidden = ok;
    if (!ok) return;
    drawLines(canvas, data, series.map((s) => s.color));
  });
  const legend = h('div', 'legend', ...series.map((s) => {
    const dot = h('i');
    dot.style.background = s.color;
    return h('span', null, dot, s.label);
  }));
  return h('div', 'chart-wrap', legend, canvas, empty);
}

export function drawLines(canvas: HTMLCanvasElement, data: number[][], colors: string[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: hh } = canvas;
  const all = data.flat();
  const lo = Math.min(0, ...all);
  const hi = Math.max(1e-6, ...all);
  ctx.clearRect(0, 0, w, hh);
  ctx.strokeStyle = 'rgba(160,190,230,.14)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(0, (hh * i) / 4);
    ctx.lineTo(w, (hh * i) / 4);
    ctx.stroke();
  }
  data.forEach((d, s) => {
    if (d.length < 2) return;
    ctx.strokeStyle = colors[s];
    ctx.lineWidth = 2;
    ctx.beginPath();
    d.forEach((value, i) => {
      const x = (i / (d.length - 1)) * w;
      const y = hh - 3 - ((value - lo) / (hi - lo || 1)) * (hh - 6);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  });
}
