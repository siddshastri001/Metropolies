/** Inline stroke icons (24x24). */
const P = {
  select: 'M5 3l14 7-6 2-2 6z',
  bulldoze: 'M3 17h13M5 17v-5h7l3 5M7 12V7h4v5M17 9v8h4',
  terrain: 'M2 19l6-10 4 6 3-4 7 8zM16 5h.01',
  road: 'M7 3L4 21M17 3l3 18M12 4v3M12 10.5v3M12 17v3',
  zone: 'M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z',
  district: 'M4 6l7-3 9 5-3 11-10 2z',
  building: 'M4 21V8l8-5v18M12 9h8v12M2 21h20M7 10h2M7 14h2M15 13h2M15 17h2',
  service: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM12 8v8M8 12h8',
  utility: 'M13 2L4 14h7l-1 8 9-12h-7z',
  transport: 'M5 17V6a3 3 0 013-3h8a3 3 0 013 3v11zM5 11h14M8 21v-3M16 21v-3M8.500 14h.01M15.500 14h.01',
  decor: 'M12 3a6 6 0 016 6c0 3-2.700 5-6 5s-6-2-6-5a6 6 0 016-6zM12 14v7M8 21h8',
  engineering: 'M3 18h18M5 18V9M19 18V9M5 9c2 4 12 4 14 0M9 12v6M15 12v6',
  economy: 'M7 5h10M7 9h10M7 5c8 0 8 9 0 9l8 7',
  government: 'M3 9l9-6 9 6zM5 10v8M10 10v8M14 10v8M19 10v8M3 21h18',
  overlay: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  stats: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900L7 7M17 17l2.100 2.100M4.900 19.100L7 17M17 7l2.100-2.100',
  user: 'M12 4a4 4 0 100 8 4 4 0 000-8zM4 21c0-4 3.500-6 8-6s8 2 8 6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  pause: 'M8 5v14M16 5v14',
  close: 'M6 6l12 12M18 6L6 18',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3',
  camera: 'M3 8h4l2-3h6l2 3h4v11H3zM12 10a3.500 3.500 0 100 7 3.500 3.500 0 000-7z',
  focus: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M12 10v4M10 12h4',
  chevron: 'M9 6l6 6-6 6',
  layers: 'M12 3l9 5-9 5-9-5zM3 14l9 5 9-5',
  save: 'M5 3h12l4 4v14H3V3zM7 3v6h9M7 21v-7h10v7',
  help: 'M9 9a3 3 0 115 2c-1.500 1-2 1.500-2 3M12 18h.01M12 2a10 10 0 100 20 10 10 0 000-20z',
  plus: 'M12 5v14M5 12h14',
  smile: 'M12 2a10 10 0 100 20 10 10 0 000-20zM8 14s1.500 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
  sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M5 19l1.500-1.500M17.500 6.500L19 5',
  cloud: 'M7 18h10a4 4 0 000-8 6 6 0 00-11.500 1.500A3.300 3.300 0 007 18z',
  rain: 'M7 14h10a4 4 0 000-8 6 6 0 00-11.500 1.500A3.300 3.300 0 007 14zM8 17l-1 3M13 17l-1 3M18 17l-1 3',
  moon: 'M20 14.500A8.500 8.500 0 019.500 4a8.500 8.500 0 1010.500 10.500z',
} as const;

export type IconName = keyof typeof P;

export function icon(name: IconName, size = 18): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', P[name]);
  svg.appendChild(path);
  return svg;
}
