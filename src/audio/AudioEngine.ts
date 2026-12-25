/**
 * METROPOLIS — procedural Web Audio engine.
 *
 * Everything is synthesised at runtime (no audio assets):
 *  - generative ambient music: slow pad chords + sparse pentatonic bell melody + soft bass
 *  - city ambience: filtered noise bed that scales with population, time of day, weather and
 *    traffic congestion, with a gentle wind layer
 *  - UI / alert one-shots (click, build, error, notify, achievement)
 *
 * The AudioContext is created lazily from init() (call from a user gesture) and the engine
 * degrades silently when Web Audio is unavailable.
 */
import type { AudioApi } from '../core/contracts';
import type { CameraState, GameState, TimeSpeed } from '../core/types';

type AlertKind = 'click' | 'build' | 'error' | 'notify' | 'achievement';

const CHORDS: number[][] = [
  [50, 57, 62, 65, 69], // Dm9-ish (D3 A3 D4 F4 A4)
  [46, 53, 58, 62, 65], // Bb
  [53, 60, 65, 69, 72], // F
  [48, 55, 60, 64, 67], // C
  [50, 57, 62, 65, 72], // Dm add9
  [43, 50, 55, 59, 62], // G
  [45, 52, 57, 60, 64], // Am
  [48, 55, 60, 63, 67], // Cmaj7
];

const SCALE = [62, 65, 67, 69, 72, 74, 77, 79, 81, 84, 86, 89]; // D minor pentatonic-ish across octaves

function midiToHz(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export class MetropolisAudio implements AudioApi {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambienceBus: GainNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private cityFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private masterVol = 0.7;
  private musicVol = 0.45;
  private sfxVol = 0.7;
  private initialized = false;
  private disposed = false;
  private nextChordTime = 0;
  private nextMelodyTime = 0;
  private chordIndex = 0;
  private scheduleClock = 0;
  private melodyStep = 0;
  private lastSpeed: TimeSpeed = 1;
  private targetCity = 0.12;
  private targetRain = 0;
  private targetWind = 0.1;
  private shake = 0;
  private rngState = 0x9e3779b9;

  private rand(): number {
    this.rngState ^= this.rngState << 13;
    this.rngState ^= this.rngState >>> 17;
    this.rngState ^= this.rngState << 5;
    this.rngState >>>= 0;
    return this.rngState / 0x100000000;
  }

  async init(): Promise<void> {
    if (this.initialized || this.disposed) return;
    if (typeof window === 'undefined') return;
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      const ctx = new Ctor({ latencyHint: 'interactive' });
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 3.2;
      comp.attack.value = 0.01;
      comp.release.value = 0.35;
      comp.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = 0;
      master.connect(comp);
      const music = ctx.createGain();
      music.gain.value = this.musicVol;
      music.connect(master);
      const sfx = ctx.createGain();
      sfx.gain.value = this.sfxVol;
      sfx.connect(master);
      const ambience = ctx.createGain();
      ambience.gain.value = 0.9;
      ambience.connect(master);

      this.ctx = ctx;
      this.master = master;
      this.musicBus = music;
      this.sfxBus = sfx;
      this.ambienceBus = ambience;
      this.masterVol = Number.isFinite(this.masterVol) ? Math.max(0, Math.min(1, this.masterVol)) : 0.7;

      const now = ctx.currentTime;
      master.gain.setValueAtTime(0, now);
      master.gain.linearRampToValueAtTime(this.masterVol, now + 1.4);
      this.buildAmbience(ctx, ambience, now);

      this.nextChordTime = now + 1.2;
      this.nextMelodyTime = now + 6.5;
      this.initialized = true;
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          /* will resume on next gesture */
        }
      }
    } catch {
      this.ctx = null;
      this.initialized = false;
    }
  }

  /** Ensure a suspended context resumes (browsers require a user gesture). */
  resume(): void {
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => undefined);
  }

  setVolumes(master: number, music: number, sfx: number): void {
    this.masterVol = Math.max(0, Math.min(1, Number.isFinite(master) ? master : 0.7));
    this.musicVol = Math.max(0, Math.min(1, Number.isFinite(music) ? music : 0.45));
    this.sfxVol = Math.max(0, Math.min(1, Number.isFinite(sfx) ? sfx : 0.7));
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.musicBus || !this.sfxBus) return;
    const t = ctx.currentTime;
    this.master.gain.setTargetAtTime(this.masterVol, t, 0.08);
    this.musicBus.gain.setTargetAtTime(this.musicVol, t, 0.1);
    this.sfxBus.gain.setTargetAtTime(this.sfxVol, t, 0.08);
  }

  private buildAmbience(ctx: AudioContext, out: GainNode, now: number): void {
    // 2 seconds of filtered brown noise, looped.
    const len = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = this.rand() * 2 - 1;
      last = (last + 0.035 * white) / 1.035;
      data[i] = last * 3.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const cityFilter = ctx.createBiquadFilter();
    cityFilter.type = 'lowpass';
    cityFilter.frequency.value = 320;
    cityFilter.Q.value = 0.4;
    const cityGain = ctx.createGain();
    cityGain.gain.value = 0.0;
    cityGain.gain.setTargetAtTime(this.targetCity * 0.5, now, 1.5);
    src.connect(cityFilter);
    cityFilter.connect(cityGain);
    cityGain.connect(out);

    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 2400;
    rainFilter.Q.value = 0.45;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    src.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(out);

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 480;
    windFilter.Q.value = 0.7;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.02;
    src.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(out);

    src.start(now);

    this.noiseSource = src;
    this.cityFilter = cityFilter;
    this.rainGain = rainGain;
    this.windFilter = windFilter;
    this.windGain = windGain;
    this._cityGain = cityGain;
  }
  private _cityGain: GainNode | null = null;

  update(state: GameState, _camera: CameraState, dtSeconds: number): void {
    if (!this.ctx || !this.initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dt = Math.max(0, Math.min(0.25, dtSeconds));

    // Ambience targets from city state.
    const pop = Math.max(state.stats?.population ?? 0, state.citizens?.population ?? 0);
    const hour = (state.time.totalMinutes % 1440) / 60;
    const dayFactor = 0.55 + 0.45 * Math.max(0, Math.sin(((hour - 6) / 24) * Math.PI * 2 - Math.PI / 2));
    const rush = (hour > 7 && hour < 11) || (hour > 16.5 && hour < 21) ? 1.3 : 0.85;
    const congestion = Math.max(0, Math.min(1.5, state.traffic?.congestionIndex ?? 0));
    const cityTarget = Math.min(0.5, 0.045 + (Math.log10(1 + pop) / 3.2) * 0.28) * dayFactor * rush * (0.7 + congestion * 0.4);
    const precip = state.settings?.weatherEnabled === false ? 0 : (state.weather?.precipitation ?? 0);
    const wind = state.settings?.weatherEnabled === false ? 0 : (state.weather?.windSpeed ?? 0) / 60;

    this.targetCity += (cityTarget - this.targetCity) * Math.min(1, dt * 0.6);
    this.targetRain += (precip - this.targetRain) * Math.min(1, dt * 0.5);
    this.targetWind += (Math.min(0.35, 0.015 + wind * 0.22) - this.targetWind) * Math.min(1, dt * 0.5);

    if (this._cityGain) this._cityGain.gain.setTargetAtTime(this.targetCity, now, 0.5);
    if (this.rainGain) this.rainGain.gain.setTargetAtTime(this.targetRain * 0.09, now, 0.5);
    if (this.windGain) this.windGain.gain.setTargetAtTime(this.targetWind, now, 0.8);
    if (this.windFilter) this.windFilter.frequency.setTargetAtTime(380 + this.targetWind * 2200 + Math.sin(now * 0.23) * 90, now, 0.6);
    if (this.cityFilter) this.cityFilter.frequency.setTargetAtTime(260 + Math.min(1, pop / 40000) * 280, now, 0.8);

    // Fast-forward mode changes the musical feel (brighter, shorter chords).
    const speed: TimeSpeed = state.time.paused ? 0 : state.time.speed;
    const speedChanged = speed !== this.lastSpeed;
    this.lastSpeed = speed;
    const intensity = speed >= 3 ? 0.9 : speed === 0 ? 0.55 : 0.72;
    this._intensity = intensity;
    if (speedChanged) this.shake = 0.6;

    // Scheduling music slightly ahead of the audio clock.
    this.scheduleClock += dt;
    if (this.scheduleClock >= 0.25) {
      this.scheduleClock = 0;
      this.scheduleMusic(now);
    }
  }
  private _intensity = 0.72;

  private scheduleMusic(now: number): void {
    const ctx = this.ctx!;
    const ahead = now + 0.6;
    let guard = 0;
    const chordLen = this._intensity > 0.8 ? 7 : 9;
    while (this.nextChordTime < ahead && guard++ < 4) {
      this.playPad(ctx, CHORDS[this.chordIndex % CHORDS.length], this.nextChordTime, chordLen);
      this.chordIndex = (this.chordIndex + 1 + Math.floor(this.rand() * 2)) % CHORDS.length;
      this.nextChordTime += chordLen;
    }
    guard = 0;
    while (this.nextMelodyTime < ahead + 1 && guard++ < 4) {
      const rest = this.rand() < (this._intensity > 0.8 ? 0.35 : 0.52);
      if (!rest) {
        const note = SCALE[Math.floor(this.rand() * SCALE.length)];
        this.playBell(ctx, note, this.nextMelodyTime, 0.055 + this.rand() * 0.035);
      }
      this.melodyStep++;
      this.nextMelodyTime += (this._intensity > 0.8 ? 1.1 : 1.65) * (0.75 + this.rand() * 0.6);
    }
  }

  private playPad(ctx: AudioContext, notes: number[], when: number, length: number): void {
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, when);
    out.gain.linearRampToValueAtTime(0.095 * this._intensity, when + 2.2);
    out.gain.setValueAtTime(0.095 * this._intensity, when + length * 0.68);
    out.gain.linearRampToValueAtTime(0, when + length + 1.2);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(620, when);
    filter.frequency.linearRampToValueAtTime(1050, when + length * 0.5);
    filter.frequency.linearRampToValueAtTime(540, when + length + 1);
    filter.Q.value = 0.6;
    out.connect(filter);
    filter.connect(this.musicBus!);

    notes.forEach((m, i) => {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'triangle' : i < 3 ? 'sine' : 'triangle';
      osc.frequency.value = midiToHz(m);
      osc.detune.value = (this.rand() - 0.5) * 9;
      const g = ctx.createGain();
      const level = (i === 0 ? 0.62 : i < 3 ? 0.34 : 0.2) / notes.length;
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(level, when + 1.8 + i * 0.15);
      g.gain.linearRampToValueAtTime(level * 0.7, when + length * 0.75);
      g.gain.linearRampToValueAtTime(0.0001, when + length + 1.35);
      osc.connect(g);
      g.connect(out);
      osc.start(when);
      osc.stop(when + length + 1.5);
    });

    // Soft sub bass on the root.
    const bass = ctx.createOscillator();
    bass.type = 'sine';
    bass.frequency.value = midiToHz(notes[0] - 12);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, when);
    bg.gain.linearRampToValueAtTime(0.11, when + 1.4);
    bg.gain.setValueAtTime(0.11, when + length * 0.6);
    bg.gain.linearRampToValueAtTime(0.0001, when + length * 0.95);
    bass.connect(bg);
    bg.connect(this.musicBus!);
    bass.start(when);
    bass.stop(when + length + 0.2);
  }

  private playBell(ctx: AudioContext, midi: number, when: number, level: number): void {
    const f = midiToHz(midi + 12);
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, when);
    out.gain.exponentialRampToValueAtTime(level, when + 0.02);
    out.gain.exponentialRampToValueAtTime(0.0001, when + 2.8);
    out.connect(this.musicBus!);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f;
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = f * 2.004;
    const g2 = ctx.createGain();
    g2.gain.value = 0.22;
    osc.connect(out);
    osc2.connect(g2);
    g2.connect(out);
    osc.start(when);
    osc.stop(when + 3);
    osc2.start(when);
    osc2.stop(when + 3);

    // Subtle echo for space.
    const echo = ctx.createDelay(0.6);
    echo.delayTime.value = 0.34;
    const wet = ctx.createGain();
    wet.gain.value = 0.28;
    out.connect(echo);
    echo.connect(wet);
    wet.connect(this.musicBus!);
  }

  playAlert(kind: AlertKind): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus || this.disposed) return;
    const now = ctx.currentTime + 0.01;
    const tone = (freq: number, start: number, dur: number, type: OscillatorType, level: number, endFreq?: number) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), start + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(level, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(g);
      g.connect(this.sfxBus!);
      osc.start(start);
      osc.stop(start + dur + 0.03);
    };
    const noise = (start: number, dur: number, freq: number, level: number) => {
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (this.rand() * 2 - 1) * (1 - i / len) ** 2;
      const s = ctx.createBufferSource();
      s.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = 1.1;
      const g = ctx.createGain();
      g.gain.value = level;
      s.connect(f);
      f.connect(g);
      g.connect(this.sfxBus!);
      s.start(start);
    };

    switch (kind) {
      case 'click':
        tone(880, now, 0.055, 'triangle', 0.06, 640);
        break;
      case 'build':
        tone(330, now, 0.12, 'triangle', 0.09, 440);
        tone(494, now + 0.085, 0.16, 'triangle', 0.08, 660);
        noise(now, 0.09, 900, 0.05);
        break;
      case 'error':
        tone(210, now, 0.16, 'sawtooth', 0.055, 150);
        tone(170, now + 0.12, 0.2, 'sawtooth', 0.05, 120);
        break;
      case 'notify':
        tone(740, now, 0.12, 'sine', 0.075);
        tone(988, now + 0.1, 0.2, 'sine', 0.065);
        break;
      case 'achievement':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, now + i * 0.095, 0.42, 'triangle', 0.075));
        tone(1568, now + 0.42, 0.7, 'sine', 0.05);
        break;
    }
  }

  /** Short haptic-style pulse; kept for future camera impacts (no-op without context). */
  get ready(): boolean {
    return this.initialized && !this.disposed;
  }

  get contextState(): string {
    return this.ctx?.state ?? 'uninitialized';
  }

  get shakeAmount(): number {
    return this.shake;
  }

  dispose(): void {
    this.disposed = true;
    try {
      this.noiseSource?.stop();
    } catch {
      /* already stopped */
    }
    try {
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.initialized = false;
    this.master = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.ambienceBus = null;
    this.noiseSource = null;
    this.cityFilter = null;
    this.rainGain = null;
    this.windFilter = null;
    this.windGain = null;
    this._cityGain = null;
  }
}
