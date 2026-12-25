/**
 * METROPOLIS camera: one orbit rig shared by all modes plus pointer-lock walking.
 * Yaw 0 looks north (-Z); pitch is the downward angle in radians.
 */
import type { CameraHandle } from '../core/contracts';
import { HALF_WORLD, type CameraMode, type CameraState, type Vec3 } from '../core/types';
import { angleDelta, clamp } from '../core/geometry';
import { invert, lookAt, mat4, multiply, perspective, transformPoint } from './math';
import { groundHeight, surfaceHeight } from './terrainContext';

interface ModeLimits { minDist: number; maxDist: number; minPitch: number; maxPitch: number }

const LIMITS: Record<CameraMode, ModeLimits> = {
  aerial: { minDist: 22, maxDist: 3600, minPitch: 0.1, maxPitch: 1.5 },
  satellite: { minDist: 90, maxDist: 5200, minPitch: Math.PI / 2, maxPitch: Math.PI / 2 },
  street: { minDist: 8, maxDist: 70, minPitch: 0.04, maxPitch: 0.95 },
  first_person: { minDist: 0, maxDist: 0, minPitch: -1.4, maxPitch: 1.4 },
  third_person: { minDist: 2.5, maxDist: 12, minPitch: -0.35, maxPitch: 1.2 },
  cinematic: { minDist: 60, maxDist: 2200, minPitch: 0.12, maxPitch: 0.9 },
  road_inspection: { minDist: 10, maxDist: 60, minPitch: 0.1, maxPitch: 0.7 },
};

const EYE = 1.7;
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
};

export class OrbitCamera implements CameraHandle {
  [key: string]: unknown;

  private _mode: CameraMode = 'aerial';
  private canvas: HTMLCanvasElement | null = null;
  private vw = 1; private vh = 1;
  private fovDeg = 48;
  private far = 7000;
  private maxAltitude = 5200;

  // goal and smoothed rig values
  private gx = 0; private gz = 0; private gy: number | null = null;
  private gDist = 620; private gYaw = 0.62; private gPitch = 0.62;
  private x = 0; private y = 0; private z = 0;
  private dist = 620; private yaw = 0.62; private pitch = 0.62;
  private eye = 0; // 0 = orbit, 1 = first person eye placement
  private initialised = false;

  private keys = new Set<string>();
  private leftDrag = false;
  private dragging = -1;
  private dragPan = false;
  private lx = 0; private ly = 0;
  private locked = false;
  private saved: { dist: number; pitch: number } = { dist: 620, pitch: 0.62 };

  private state: CameraState = {
    mode: 'aerial', position: { x: 0, y: 400, z: 400 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, fov: 0.84, near: 0.5, far: 7000,
  };
  private vp = mat4(); private inv = mat4(); private view = mat4(); private proj = mat4();
  private tmp = new Float32Array(4);
  private detach: (() => void) | null = null;

  constructor(width = 1, height = 1) { this.setViewport(width, height); this.refresh(); }

  get mode(): CameraMode { return this._mode; }

  attach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) return;
    this.dispose();
    this.canvas = canvas;
    const ac = new AbortController();
    const o = { signal: ac.signal };
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
      this.zoomBy(clamp(e.deltaY * unit, -240, 240) / 100);
    }, { signal: ac.signal, passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      if (this.walking()) {
        if (e.button === 0 && !this.locked) {
          const p = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
          p?.catch?.(() => undefined);
        }
        if (e.button === 0) return;
      }
      if (e.button === 1 || e.button === 2 || (e.button === 0 && this.leftDrag && !this.locked)) {
        if (e.button !== 0) e.preventDefault();
        this.dragging = e.button;
        this.dragPan = e.button === 1 || e.shiftKey;
        this.lx = e.clientX; this.ly = e.clientY;
      }
    }, o);
    window.addEventListener('pointermove', (e) => {
      if (this.locked) { this.rotate(e.movementX, e.movementY); return; }
      if (this.dragging < 0) return;
      const dx = e.clientX - this.lx, dy = e.clientY - this.ly;
      this.lx = e.clientX; this.ly = e.clientY;
      if (this.dragPan && !this.walking()) this.panBy(dx, dy); else this.rotate(dx, dy);
    }, o);
    const release = (e: PointerEvent): void => { if (e.type === 'pointercancel' || e.button === this.dragging) this.dragging = -1; };
    window.addEventListener('pointerup', release, o);
    window.addEventListener('pointercancel', release, o);
    window.addEventListener('blur', () => { this.keys.clear(); this.dragging = -1; }, o);
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || isTyping(document.activeElement)) return;
      if (!MOVE_KEYS.has(e.code)) return;
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow')) e.preventDefault();
    }, o);
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), o);
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === canvas; }, o);
    this.detach = () => ac.abort();
  }

  dispose(): void { this.detach?.(); this.detach = null; this.canvas = null; this.keys.clear(); }

  setViewport(width: number, height: number): void { this.vw = Math.max(1, width); this.vh = Math.max(1, height); this.refresh(); }
  setFieldOfView(deg: number): void { if (Number.isFinite(deg)) this.fovDeg = clamp(deg, 20, 100); this.refresh(); }
  setAltitudeLimits(max: number): void { if (max > 50) this.maxAltitude = max; }
  setGraphicsSettings(s: { fieldOfView?: number; viewDistance?: number }): void {
    if (s.fieldOfView) this.setFieldOfView(s.fieldOfView);
    if (s.viewDistance) this.far = Math.max(2500, s.viewDistance * 1.6);
  }

  private walking(): boolean { return this._mode === 'first_person' || this._mode === 'third_person'; }

  setMode(mode: CameraMode): void {
    if (mode === this._mode || !LIMITS[mode]) return;
    const prev = this._mode;
    if (prev === 'aerial' || prev === 'cinematic') this.saved = { dist: this.gDist, pitch: this.gPitch };
    this._mode = mode;
    this.gYaw = this.yaw;
    this.gy = null;
    if (!this.walking() && this.locked) document.exitPointerLock?.();
    switch (mode) {
      case 'aerial': this.gDist = this.saved.dist; this.gPitch = this.saved.pitch; break;
      case 'satellite': this.gDist = Math.max(900, this.saved.dist * 1.5); this.gYaw = 0; break;
      case 'street': this.gDist = 34; this.gPitch = 0.38; break;
      case 'first_person': this.gDist = 0; this.gPitch = 0.02; break;
      case 'third_person': this.gDist = 4.6; this.gPitch = 0.16; break;
      case 'cinematic': this.gDist = clamp(this.saved.dist, 260, 900); this.gPitch = 0.4; break;
      case 'road_inspection': this.gDist = 26; this.gPitch = 0.3; break;
    }
    this.clampGoal();
  }

  isPointerLocked(): boolean { return this.locked; }
  setLeftDragEnabled(enabled: boolean): void { this.leftDrag = enabled; if (!enabled && this.dragging === 0) this.dragging = -1; }

  rotate(dx: number, dy: number): void {
    const k = this.walking() ? 0.0024 : 0.0052;
    if (this._mode === 'satellite') { this.panBy(dx, dy); return; }
    this.gYaw += dx * k;
    this.gPitch += dy * k;
    this.clampGoal();
  }

  panBy(dx: number, dy: number): void {
    const k = (2 * Math.tan(((this.fovDeg * Math.PI) / 180) / 2) * Math.max(this.dist, 6)) / this.vh;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const f = dy * k / Math.max(0.35, Math.sin(Math.max(0.2, this.pitch)));
    // drag the ground with the cursor: right = (c, s), forward = (s, -c)
    this.gx += -dx * k * c + f * s;
    this.gz += -dx * k * s - f * c;
    this.gy = null;
    this.clampGoal();
  }

  /** Positive = zoom out. One unit is roughly one wheel notch. */
  zoomBy(delta: number): void {
    if (this._mode === 'first_person') return;
    this.gDist *= Math.pow(1.14, delta);
    this.clampGoal();
  }

  focusOn(x: number, z: number, y?: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    this.gx = x; this.gz = z;
    this.gy = y !== undefined && Number.isFinite(y) ? y : null;
    if (this._mode === 'street') this.gDist = Math.min(this.gDist, 26);
    this.clampGoal();
    if (!this.initialised || Math.hypot(this.x - x, this.z - z) > 1800) this.snap();
  }

  /** Jump to the goal without easing. */
  snap(): void {
    this.x = this.gx; this.z = this.gz; this.y = this.goalY();
    this.dist = this.gDist; this.yaw = this.gYaw; this.pitch = this.gPitch;
    this.eye = this._mode === 'first_person' ? 1 : 0;
    this.initialised = true;
    this.refresh();
  }

  /** Directly set the orbit (used for scripted views). */
  setOrbit(yaw: number, pitch: number, distance: number): void { this.gYaw = yaw; this.gPitch = pitch; this.gDist = distance; this.clampGoal(); }

  private clampGoal(): void {
    const l = LIMITS[this._mode];
    this.gDist = clamp(this.gDist, l.minDist, Math.min(l.maxDist, this.maxAltitude));
    this.gPitch = clamp(this.gPitch, l.minPitch, l.maxPitch);
    this.gx = clamp(this.gx, -HALF_WORLD + 2, HALF_WORLD - 2);
    this.gz = clamp(this.gz, -HALF_WORLD + 2, HALF_WORLD - 2);
  }

  private goalY(): number {
    if (this.gy !== null) return this.gy;
    const h = surfaceHeight(this.gx, this.gz);
    return this.walking() ? h + EYE : this._mode === 'street' || this._mode === 'road_inspection' ? h + 2 : h;
  }

  update(dtSeconds: number): void {
    const dt = clamp(dtSeconds, 0, 0.1);
    const k = this.keys;
    const on = (a: string, b: string): number => (k.has(a) || k.has(b) ? 1 : 0);
    const fwd = on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown');
    const side = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft');
    const spin = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    if (spin && this._mode !== 'satellite') this.gYaw += spin * 1.5 * dt;
    if (this._mode === 'cinematic' && this.dragging < 0) this.gYaw += dt * 0.055;
    if (fwd || side) {
      const speed = this.walking() ? (run ? 9 : 3.4) : Math.max(14, this.dist * 0.85) * (run ? 2.4 : 1);
      const n = (speed * dt) / Math.hypot(fwd, side);
      const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
      const nx = this.gx + (s * fwd + c * side) * n;
      const nz = this.gz + (-c * fwd + s * side) * n;
      this.gx = nx; this.gz = nz;
      this.gy = null;
      this.clampGoal();
    }
    const e = 1 - Math.exp(-dt * (this.walking() ? 16 : 9));
    const er = 1 - Math.exp(-dt * (this.locked ? 30 : 13));
    this.x += (this.gx - this.x) * e;
    this.z += (this.gz - this.z) * e;
    this.y += (this.goalY() - this.y) * e;
    // zoom eases in log space so near and far feel the same
    this.dist = this.gDist < 0.01 ? this.dist * (1 - e) : Math.exp(Math.log(Math.max(this.dist, 0.05)) + (Math.log(this.gDist) - Math.log(Math.max(this.dist, 0.05))) * e);
    this.yaw += angleDelta(this.yaw, this.gYaw) * er;
    this.gYaw = this.yaw + angleDelta(this.yaw, this.gYaw);
    this.pitch += (this.gPitch - this.pitch) * er;
    this.eye += ((this._mode === 'first_person' ? 1 : 0) - this.eye) * e;
    this.initialised = true;
    this.refresh();
  }

  private refresh(): void {
    const s = this.state;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const fx = Math.sin(this.yaw) * cp, fy = -sp, fz = -Math.cos(this.yaw) * cp;
    const d = this.dist;
    let px = this.x - fx * d, py = this.y - fy * d, pz = this.z - fz * d;
    if (this._mode === 'third_person') py += 0.5;
    const clearance = this.walking() ? 0.35 : this._mode === 'street' || this._mode === 'road_inspection' ? 1.4 : 4;
    const floor = surfaceHeight(px, pz) + clearance * (1 - this.eye);
    if (this.eye < 0.5 && py < floor) py = floor;
    s.mode = this._mode;
    s.position.x = px; s.position.y = py; s.position.z = pz;
    const look = Math.max(d, 1) - d;
    s.target.x = this.x + fx * look; s.target.y = this.y + fy * look; s.target.z = this.z + fz * look;
    // Heading-aligned up vector near vertical avoids a degenerate basis for top-down views.
    if (cp < 0.09) { s.up.x = Math.sin(this.yaw); s.up.y = 0; s.up.z = -Math.cos(this.yaw); } else { s.up.x = 0; s.up.y = 1; s.up.z = 0; }
    s.fov = (this.fovDeg * Math.PI) / 180 * (this.walking() ? 1.3 : 1);
    const agl = Math.max(0.5, py - groundHeight(px, pz));
    s.near = this.walking() ? 0.12 : clamp(Math.min(agl, d) * 0.08, 0.25, 12);
    s.far = Math.max(this.far, d * 2.5);
    perspective(this.proj, s.fov, this.vw / this.vh, s.near, s.far);
    lookAt(this.view, px, py, pz, s.target.x, s.target.y, s.target.z, s.up.x, s.up.y, s.up.z);
    multiply(this.vp, this.proj, this.view);
    invert(this.inv, this.vp);
  }

  getState(): CameraState { return this.state; }

  screenRay(sx: number, sy: number): { origin: Vec3; dir: Vec3 } {
    const nx = (sx / this.vw) * 2 - 1, ny = 1 - (sy / this.vh) * 2;
    const t = this.tmp;
    const p = this.state.position;
    // Unproject a mid-depth point: numerically safer than the far plane.
    transformPoint(t, this.inv, nx, ny, 0.5);
    const dx = t[0] / t[3] - p.x, dy = t[1] / t[3] - p.y, dz = t[2] / t[3] - p.z;
    const l = Math.hypot(dx, dy, dz) || 1;
    return { origin: { x: p.x, y: p.y, z: p.z }, dir: { x: dx / l, y: dy / l, z: dz / l } };
  }

  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const t = this.tmp;
    transformPoint(t, this.vp, x, y, z);
    if (t[3] <= 1e-6) return { x: -1, y: -1, visible: false };
    const nx = t[0] / t[3], ny = t[1] / t[3], nz = t[2] / t[3];
    return { x: (nx * 0.5 + 0.5) * this.vw, y: (0.5 - ny * 0.5) * this.vh, visible: Math.abs(nx) <= 1 && Math.abs(ny) <= 1 && nz <= 1 };
  }
}

export function createCamera(canvas: HTMLCanvasElement, cssW: number, cssH: number): CameraHandle {
  const cam = new OrbitCamera(cssW, cssH);
  cam.attach(canvas);
  return cam;
}
