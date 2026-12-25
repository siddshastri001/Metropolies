/** Sun, moon, sky and ambient colours as a pure function of time and weather. */
import type { TimeState, WeatherState } from '../core/types';
import { clamp, lerp, smoothstep } from '../core/geometry';

export type Col = [number, number, number];

export interface Lighting {
  hour: number;
  /** Real sun direction (may be below the horizon). */
  trueSun: Col;
  /** Direction of the active directional light (sun by day, moon by night). */
  lightDir: Col;
  lightColor: Col;
  zenith: Col;
  horizon: Col;
  ambientSky: Col;
  ambientGround: Col;
  glow: Col;
  day: number;
  night: number;
  exposure: number;
}

const SUNRISE = 5.4;
const SUNSET = 18.8;
const mix = (a: Col, b: Col, t: number): Col => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const mul = (a: Col, k: number): Col => [a[0] * k, a[1] * k, a[2] * k];

export function hourOfDay(time: TimeState): number {
  return ((((time.totalMinutes % 1440) + 1440) % 1440) / 60);
}

/** Sun elevation in radians for a given hour. */
export function sunElevation(hour: number): number {
  if (hour >= SUNRISE && hour <= SUNSET) {
    const t = (hour - SUNRISE) / (SUNSET - SUNRISE);
    return Math.pow(Math.sin(Math.PI * t), 0.82) * 1.08;
  }
  const night = 24 - (SUNSET - SUNRISE);
  const t = ((hour - SUNSET + 24) % 24) / night;
  return -Math.pow(Math.sin(Math.PI * t), 0.82) * 0.9;
}

export function computeLighting(hour: number, weather: Pick<WeatherState, 'cloudCover' | 'intensity' | 'kind' | 'precipitation'>): Lighting {
  const el = sunElevation(hour);
  // Azimuth sweeps east -> south -> west; tilted so facades always receive raking light.
  const az = ((hour - SUNRISE) / (SUNSET - SUNRISE)) * Math.PI;
  const ce = Math.cos(el);
  const sun: Col = [Math.cos(az) * ce, Math.sin(el), Math.sin(az) * ce * 0.85 + 0.25 * ce];
  const l = Math.hypot(...sun);
  sun[0] /= l; sun[1] /= l; sun[2] /= l;

  const day = smoothstep(-0.05, 0.22, sun[1]);
  const night = 1 - smoothstep(-0.1, 0.1, sun[1]);
  const dusk = smoothstep(-0.22, 0.0, sun[1]) * (1 - smoothstep(0.06, 0.42, sun[1]));
  const storm = weather.kind === 'storm' ? 0.6 + 0.4 * weather.intensity : weather.kind === 'rain' ? 0.45 : weather.kind === 'fog' ? 0.3 : weather.kind === 'snow' ? 0.2 : 0;
  const cloud = clamp(weather.cloudCover, 0, 1);
  const overcast = clamp(Math.max(storm, (cloud - 0.45) * 1.5), 0, 1);

  let zenith = mix([0.0045, 0.0085, 0.024], [0.075, 0.215, 0.56], day);
  let horizon = mix([0.017, 0.026, 0.056], [0.46, 0.64, 0.86], day);
  zenith = mix(zenith, [0.085, 0.135, 0.31], dusk * 0.6);
  horizon = mix(horizon, [0.83, 0.47, 0.27], dusk * 0.78);
  const grey = lerp(0.03, 0.42, day);
  zenith = mix(zenith, [grey * 0.72, grey * 0.79, grey * 0.9], overcast * 0.85);
  horizon = mix(horizon, [grey * 1.05, grey * 1.1, grey * 1.16], overcast * 0.8);
  zenith = mul(zenith, 1 - storm * 0.42);
  horizon = mul(horizon, 1 - storm * 0.36);
  if (weather.kind === 'heatwave') horizon = mix(horizon, [0.86 * day, 0.66 * day, 0.44 * day], 0.35);

  const warm = 1 - smoothstep(0.04, 0.5, sun[1]);
  const sunUp = smoothstep(-0.02, 0.12, sun[1]);
  const moonUp = 1 - smoothstep(-0.16, -0.05, sun[1]);
  let lightDir: Col;
  let lightColor: Col;
  if (sun[1] > -0.035) {
    const y = Math.max(sun[1], 0.075);
    const k = 1 / Math.hypot(sun[0], y, sun[2]);
    lightDir = [sun[0] * k, y * k, sun[2] * k];
    lightColor = mul(mix([1.0, 0.95, 0.86], [1.0, 0.57, 0.27], warm), 5.6 * sunUp);
  } else {
    const y = Math.max(-sun[1], 0.35);
    const k = 1 / Math.hypot(sun[0], y, sun[2] - 0.25);
    lightDir = [-sun[0] * k, y * k, (-sun[2] + 0.25) * k];
    lightColor = mul([0.34, 0.47, 0.82], 0.42 * moonUp);
  }
  lightColor = mul(lightColor, 1 - overcast * 0.82);

  let ambientSky = mix([0.030, 0.043, 0.088], [0.50, 0.66, 0.94], day);
  ambientSky = mix(ambientSky, [0.50, 0.44, 0.50], dusk * 0.55);
  ambientSky = mix(ambientSky, [grey * 1.45, grey * 1.52, grey * 1.62], overcast * 0.8);
  ambientSky = mul(ambientSky, 1 - storm * 0.28);
  let ambientGround = mix([0.018, 0.019, 0.026], [0.235, 0.215, 0.175], day);
  ambientGround = mix(ambientGround, [0.21, 0.16, 0.13], dusk * 0.5);
  const glow = mul(mix([1.0, 0.86, 0.62], [1.0, 0.46, 0.17], warm), (0.85 + dusk * 1.0) * smoothstep(-0.2, 0.05, sun[1]) * (1 - overcast * 0.9));
  return {
    hour, trueSun: sun, lightDir, lightColor, zenith, horizon, ambientSky, ambientGround, glow,
    day, night, exposure: lerp(1.0, 1.5, night) * (1 + overcast * 0.12),
  };
}

/** Fraction of lit windows by use and hour (0..1). */
export function windowLitFraction(use: 'home' | 'work' | 'always' | 'leisure' | 'industry', hour: number): number {
  const bump = (a: number, b: number, c: number, d: number): number => {
    const h = hour < a ? hour + 24 : hour;
    return smoothstep(a, b, h) * (1 - smoothstep(c, d, h));
  };
  switch (use) {
    case 'home': return 0.07 + 0.55 * bump(17.2, 19.5, 22.2, 25) + 0.28 * bump(4.8, 6.1, 7.2, 8.4);
    case 'work': return 0.10 + 0.62 * bump(6.5, 8, 18.8, 22.5);
    case 'leisure': return 0.16 + 0.62 * bump(16.5, 18.5, 23, 25.5);
    case 'industry': return 0.36;
    default: return 0.62;
  }
}
