/** METROPOLIS WebGL2 renderer: owns GPU resources, incremental world meshes and the frame graph. */
import type { RendererApi } from '../core/contracts';
import { DEFAULT_GRAPHICS_SETTINGS, type GraphicsSettings } from '../core/settings';
import {
  FIELD_RES, GRID_CELLS, HALF_WORLD, TERRAIN_RES, WORLD_SIZE,
  type Building, type GameState, type Road, type OverlayMode, type RenderFrame, type RenderStats, type RGB, type ToolPreview, type VehicleKind, type Vec2,
} from '../core/types';
import { clamp, hashString, lerp, sampleRoadPath, sampleSpline } from '../core/geometry';
import type { SkyscraperSpec } from '../core/infra';
import { getBuildingTemplate } from '../world/catalog';
import { roadHalfWidth } from '../world/roads';
import { terrainAt } from '../world/terrain';
import { buildBuilding, litUse, type LitUse } from './buildings';
import { emptySinks, type BuildingSinks } from './buildingKit';
import { overlayField, overlayRamp, Occupancy, scatterTrees, terrainNormals, terrainSplat, zonePixels } from './fields';
import { FlatBatch, type Rgba } from './flat';
import { createProgram, createTarget, createTexture, deleteTarget, UNIT, type GL, type Program, type Target } from './gl';
import { InstanceList, POOL_GRID, PropPool, type LightSource, type PropKind } from './instances';
import { computeLighting, hourOfDay, windowLitFraction, type Lighting } from './lighting';
import { aabbInFrustum, buildNoisePixels, distToRect, frustumPlanes, invert, keepByDensity, lookAt, mat4, multiply, ortho, perspective, transformPoint } from './math';
import { MAT, MeshBuilder, VERTEX_STRIDE } from './MeshBuilder';
import { buildPersonMesh, buildPropMesh, buildVehicleMesh, DECORATION_PROP, IS_TREE, VEHICLE_SIZE } from './props';
import { chunkIndex, CHUNKS, GroundBatch, pool, RoadCache, ROAD_STRIDE, type RibbonBuilder, type RoadBuildResult } from './roadMesh';
import { gapAt, TUNNEL_LEVELS } from './roadGeo';
import { buildTower, sanitizeSpec, silhouetteOf, towerHeight, towerKey, towerSurroundings, type Silhouette } from './skyscraper';
import type { HeightAt } from './roadNetwork';
import * as S from './shaders';
import { setActiveGround } from './terrainContext';

interface GpuMesh {
  vao: WebGLVertexArrayObject; vbo: WebGLBuffer; ibo: WebGLBuffer;
  core: number; total: number;
  min: [number, number, number]; max: [number, number, number];
}
interface Chunk { mesh: GpuMesh | null; sinks: BuildingSinks; sig: number; members: Building[]; x: number; z: number }
interface Tower { b: Building; key: string; slot: number; y: number; foundation: number; progress: number; h: number; r: number; shape: Silhouette; color: RGB; spec: SkyscraperSpec }
interface TowerMesh { mesh: GpuMesh | null; used: number }
interface ShapeMesh { vbo: WebGLBuffer; ibo: WebGLBuffer; count: number }
interface InstanceDraw { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number; idx: number; key: string }
interface PropDraw { draw: InstanceDraw; kind: PropKind; fade: number }

type ProgName =
  | 'terrain' | 'terrainDepth' | 'road' | 'roadDepth' | 'mesh' | 'inst' | 'meshDepth' | 'instDepth' | 'grass' | 'water' | 'sky' | 'flat' | 'glow' | 'rain' | 'smoke' | 'ground'
  | 'ssao' | 'down' | 'up' | 'composite' | 'fxaa';

const TC = 4; // terrain chunks per side
const TQ = (TERRAIN_RES - 1) / TC;
const GROUND_RES = 2048;
const ZERO_STATS: RenderStats = { fps: 0, frameTimeMs: 0, drawCalls: 0, triangles: 0, instances: 0 };
const TREE_SWAY: Partial<Record<PropKind, number>> = { oak: 0.8, neem: 0.9, palm: 1.1, pine: 0.5, bush: 2.5 };
/** Maximum draw distance as a share of (viewDistance | drawDistance). */
const PROP_RANGE: Partial<Record<PropKind, number>> = {
  bench: 0.28, bollard: 0.25, flowerbed: 0.4, bush: 0.42, parkedcar: 0.62, sign: 0.4, barrier: 0.4, signal: 0.6, path: 0.7, stop: 0.6, lamp: 0.85, lamp2: 0.85, shelter: 0.6, playground: 0.7, statue: 0.9, fountain: 0.9,
};

export class MetropolisRenderer implements RendererApi {
  readonly canvas: HTMLCanvasElement;
  ready = false;

  private gl!: GL;
  private set: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
  private hdr = true;
  private lost = false;
  private overlayEl: HTMLElement | null = null;
  private stats: RenderStats = { ...ZERO_STATS };
  private prog: Partial<Record<ProgName, Program>> = {};
  private progKey = '';
  private aniso: EXT_texture_filter_anisotropic | null = null;
  private timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private queries: WebGLQuery[] = [];
  private queryActive = false;
  private gpuMs: number | undefined;

  // state
  private state: GameState | null = null;
  private height: HeightAt = () => 0;
  private rev = { terrain: NaN, roads: NaN, buildings: NaN, zones: NaN, decorations: NaN, transport: NaN, water: NaN };
  private roadsDirtyAt = -1;
  private buildingsDirty = false;
  private lastScan = 0;
  private treesDirty = true;
  private groundDirty = true;
  private waterVisible = true;
  private terrainRange: [number, number][] = [];

  // textures
  private tex: Record<string, WebGLTexture> = {};
  private noiseSize = 0;
  private groundFbo: WebGLFramebuffer | null = null;
  private bdPixels = new Uint8Array(256 * 256 * 4);
  private roadPixels = new Uint8Array(256 * 256 * 2);
  private slots = new Map<string, number>();
  private freeSlots: number[] = [];
  private nextSlot = 1;
  private occ = new Occupancy();

  // geometry
  private terrainVao!: WebGLVertexArrayObject;
  private terrainChunks: { first: number; count: number; ix: number; iz: number }[] = [];
  private apron = { first: 0, count: 0 };
  private waterVao!: WebGLVertexArrayObject; private waterCount = 0;
  private emptyVao!: WebGLVertexArrayObject;
  private grassVao!: WebGLVertexArrayObject; private grassIdx = 0;
  private roads: RoadBuildResult | null = null;
  private roadMeshes: (GpuMesh | null)[] = [];
  private roadCache = new RoadCache();
  private tunnelMeshes: (GpuMesh | null)[] = [];
  private interiorMeshes: (GpuMesh | null)[] = [];
  private level: number | null = null; private ugLevel: number | null = null;
  private towers: Tower[] = [];
  private towerMeshes = new Map<string, TowerMesh>();
  private towerJob: { key: string; gen: Generator<void, void, void> } | null = null;
  private towerScratch = new MeshBuilder(16384);
  private structMeshes: (GpuMesh | null)[] = [];
  private chunks: Chunk[] = [];
  private decor = new PropPool();
  private wild = new PropPool();
  private stopsPool = new PropPool();
  private propVersion = 0;
  private roadIndex = new Map<string, number>();
  private scratch = new MeshBuilder(65536);
  private shapes = new Map<string, ShapeMesh>();
  private ghosts = new Map<string, GpuMesh>();
  private gather = new InstanceList(1024);
  private sets: Map<string, InstanceDraw>[] = [new Map(), new Map(), new Map(), new Map()];
  private setKeys: string[] = ['', '', '', ''];
  private setDraws: PropDraw[][] = [[], [], [], []];
  private dyn: { vbo: WebGLBuffer; vao: WebGLVertexArrayObject } | null = null;
  private glow!: { vbo: WebGLBuffer; vao: WebGLVertexArrayObject; data: Float32Array; count: number };
  private smokeB!: { vbo: WebGLBuffer; vao: WebGLVertexArrayObject; count: number };
  private groundB!: { vbo: WebGLBuffer; vao: WebGLVertexArrayObject };
  private flat = new FlatBatch();

  // targets
  private main: Target | null = null; private resolve: Target | null = null; private ao: Target | null = null; private ldr: Target | null = null;
  private bloom: Target[] = [];
  private shadowTex: WebGLTexture | null = null; private shadowFbo: WebGLFramebuffer[] = []; private shadowRes = 0; private cascades = 0;
  private targetKey = '';
  private css: [number, number, number] = [1, 1, 1];
  private dynScale = 1; private slow = 0; private fast = 0; private raiseWait = 3; private scaleHold = 0;

  // frame data
  private ubo!: WebGLBuffer;
  private u = new Float32Array(148);
  private proj = mat4(); private view = mat4(); private vp = mat4(); private inv = mat4(); private prevVp = mat4();
  private shadowM = [mat4(), mat4(), mat4()];
  private planes = new Float32Array(24); private shadowPlanes = new Float32Array(24);
  private cam: [number, number, number] = [0, 100, 0];
  private tgt: [number, number, number] = [0, 0, 0];
  private L!: Lighting;
  private wx = { cloud: 0.15, wet: 0, snow: 0, fog: 0, storm: 0, wind: 0.3, windX: 0.8, windZ: 0.4, precip: 0 };
  private clock = 0; private last = 0; private frameAvg = 16; private frameNo = 0;
  private overlayKey = ''; private overlayMode: OverlayMode = 'none';
  private viewDist = 3200; private under = false;
  private calls = 0; private tris = 0; private inst = 0;
  private v4 = new Float32Array(4);
  private onLost = (e: Event): void => { e.preventDefault(); this.lost = true; };
  private onRestored = (): void => { this.lost = false; try { this.init(); if (this.state) this.setState(this.state); } catch (err) { this.fail(err); } };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) { this.fail('WebGL2 is not available in this browser.'); return; }
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    try {
      this.init();
      this.resize(canvas.clientWidth || canvas.width || 1280, canvas.clientHeight || canvas.height || 720, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    } catch (e) { this.fail(e); }
  }

  private fail(err: unknown): void {
    this.ready = false;
    console.error('[metropolis/render]', err);
    const parent = this.canvas.parentElement;
    if (!parent || this.overlayEl) return;
    const el = document.createElement('div');
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;background:#0b1220;color:#e8eef8;font:500 15px/1.6 system-ui,sans-serif;text-align:center;padding:32px;z-index:5';
    const box = document.createElement('div');
    box.style.maxWidth = '460px';
    const h = document.createElement('h2');
    h.textContent = '3D view unavailable';
    h.style.cssText = 'margin:0 0 8px;font-size:22px';
    const p = document.createElement('p');
    p.textContent = 'METROPOLIS needs WebGL2 with hardware acceleration. Update your browser or graphics driver, enable hardware acceleration in browser settings, then reload the page.';
    p.style.margin = '0';
    box.append(h, p);
    el.append(box);
    parent.append(el);
    this.overlayEl = el;
  }

  /* ================================================================ */
  /* Initialisation                                                    */
  /* ================================================================ */

  private init(): void {
    const gl = this.gl;
    this.hdr = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as typeof this.timer;
    this.prog = {}; this.progKey = ''; this.targetKey = ''; this.main = this.resolve = this.ao = this.ldr = null; this.bloom = [];
    this.shadowTex = null; this.shadowFbo = []; this.shadowRes = 0; this.cascades = 0; this.noiseSize = 0; this.queries = []; this.queryActive = false;
    this.shapes.clear(); this.ghosts.clear(); this.sets.forEach((s) => s.clear()); this.setKeys.fill(''); this.dyn = null; this.tex = {};
    this.roadMeshes = []; this.structMeshes = []; this.tunnelMeshes = []; this.interiorMeshes = []; this.roadCache = new RoadCache(); this.towerMeshes.clear(); this.towerJob = null; this.chunks = [];

    this.ubo = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, this.u.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.ubo);
    this.emptyVao = gl.createVertexArray() as WebGLVertexArrayObject;
    this.buildTerrainGrid();
    this.buildWaterGrid();
    this.buildGrass();
    this.glow = { ...this.floatVao([[0, 4], [1, 4]], true), data: new Float32Array(8 * 256), count: 0 };
    this.smokeB = { ...this.floatVao([[0, 4], [1, 4]], true, 10), count: 0 };
    this.groundB = this.floatVao([[0, 2], [1, 4]], false);
    this.dyn = this.floatVao([[0, 3], [1, 4]], false);

    const px = (d: number[]): Uint8Array => new Uint8Array(d);
    const small = (unit: number, d: number[]): WebGLTexture => { gl.activeTexture(gl.TEXTURE0 + unit); return createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: 1, h: 1, data: px(d), filter: gl.LINEAR }); };
    gl.activeTexture(gl.TEXTURE0 + UNIT.height);
    this.tex.height = createTexture(gl, { internal: gl.R32F, format: gl.RED, type: gl.FLOAT, w: TERRAIN_RES, h: TERRAIN_RES, data: new Float32Array(TERRAIN_RES * TERRAIN_RES) });
    this.tex.normal = small(UNIT.normal, [128, 128, 0, 255]); this.tex.splatA = small(UNIT.splatA, [255, 0, 0, 0]); this.tex.splatB = small(UNIT.splatB, [0, 0, 0, 0]);
    this.tex.zone = small(UNIT.zone, [0, 0, 0, 0]); this.tex.field = small(UNIT.field, [0, 0, 0, 0]); this.tex.ramp = small(UNIT.ramp, [128, 128, 128, 255]);
    gl.activeTexture(gl.TEXTURE0 + UNIT.building);
    this.bdPixels.fill(0); this.bdPixels.set([255, 0, 110, 255], 0);
    this.tex.building = createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: 256, h: 256, data: this.bdPixels });
    gl.activeTexture(gl.TEXTURE0 + UNIT.road);
    this.tex.road = createTexture(gl, { internal: gl.RG8, format: gl.RG, type: gl.UNSIGNED_BYTE, w: 256, h: 256, data: this.roadPixels });
    gl.activeTexture(gl.TEXTURE0 + UNIT.ground);
    this.tex.ground = createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: GROUND_RES, h: GROUND_RES, filter: gl.LINEAR });
    this.groundFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.groundFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex.ground, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.ready = true;
    this.configure();
  }

  private floatVao(attrs: [number, number][], instanced: boolean, divisor = 1): { vbo: WebGLBuffer; vao: WebGLVertexArrayObject } {
    const gl = this.gl, vao = gl.createVertexArray() as WebGLVertexArrayObject, vbo = gl.createBuffer() as WebGLBuffer;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = attrs.reduce((s, a) => s + a[1], 0) * 4;
    let o = 0;
    for (const [loc, n] of attrs) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, o); if (instanced) gl.vertexAttribDivisor(loc, divisor); o += n * 4; }
    gl.bindVertexArray(null);
    return { vao, vbo };
  }

  private buildTerrainGrid(): void {
    const gl = this.gl, N = TERRAIN_RES, pos: number[] = [], idx: number[] = [];
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) pos.push(-HALF_WORLD + (x / (N - 1)) * WORLD_SIZE, -HALF_WORLD + (z / (N - 1)) * WORLD_SIZE);
    this.terrainChunks = [];
    for (let cz = 0; cz < TC; cz++) for (let cx = 0; cx < TC; cx++) {
      const first = idx.length;
      for (let z = cz * TQ; z < (cz + 1) * TQ; z++) for (let x = cx * TQ; x < (cx + 1) * TQ; x++) { const a = z * N + x; idx.push(a, a + N, a + 1, a + 1, a + N, a + N + 1); }
      this.terrainChunks.push({ first, count: idx.length - first, ix: cx, iz: cz });
    }
    // surrounding countryside: rings scaled out from the map edge
    const ring: number[] = [];
    for (let i = 0; i < N - 1; i++) ring.push(i);
    for (let i = 0; i < N - 1; i++) ring.push(i * N + N - 1);
    for (let i = N - 1; i > 0; i--) ring.push((N - 1) * N + i);
    for (let i = N - 1; i > 0; i--) ring.push(i * N);
    const base = pos.length / 2, R = [1, 1.012, 1.04, 1.09, 1.17, 1.3, 1.5, 1.8, 2.3, 3, 4.2, 6.5], M = ring.length;
    for (const s of R) for (const i of ring) pos.push(pos[i * 2] * s, pos[i * 2 + 1] * s);
    this.apron.first = idx.length;
    for (let r = 0; r < R.length - 1; r++) for (let i = 0; i < M; i++) { const a = base + r * M + i, b = base + r * M + ((i + 1) % M); idx.push(a, b, a + M, b, b + M, a + M); }
    this.apron.count = idx.length - this.apron.first;
    this.terrainVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.terrainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  private buildWaterGrid(): void {
    const gl = this.gl, pos: number[] = [], idx: number[] = [], n = 24;
    for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { const f = (t: number): number => { const k = (t / n) * 2 - 1; return Math.sign(k) * Math.pow(Math.abs(k), 1.6) * 15500; }; pos.push(f(x), f(z)); }
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const a = z * (n + 1) + x; idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    this.waterVao = gl.createVertexArray() as WebGLVertexArrayObject; this.waterCount = idx.length;
    gl.bindVertexArray(this.waterVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  private buildGrass(): void {
    const gl = this.gl, v: number[] = [];
    for (let b = 0; b < 7; b++) { const a = b * 1.7, o = b * 0.9; v.push(-1, 0, a, o, 1, 0, a, o, 0, 0.75 + (b % 3) * 0.14, a, o); }
    this.grassIdx = v.length / 4;
    this.grassVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.grassVao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  /** (Re)compile shaders and lookup resources that depend on settings. */
  private configure(): void {
    if (!this.ready) return;
    const gl = this.gl, s = this.set;
    const q = clamp(Math.round(s.renderQuality), 0, 2), sh = s.shadowQuality <= 0 ? 0 : s.shadowQuality >= 2 ? 2 : 1;
    const o: S.ShaderOptions = { quality: q, shadows: sh, hdr: this.hdr, water: clamp(s.waterQuality, 0, 2), reflections: clamp(s.reflectionQuality, 0, 2), lighting: clamp(s.lightingQuality, 0, 2) };
    const key = JSON.stringify(o);
    if (key !== this.progKey) {
      this.progKey = key;
      for (const p of Object.values(this.prog)) gl.deleteProgram(p.handle);
      const d = S.defines(o), di = S.defines(o, '#define INSTANCED'), P: Partial<Record<ProgName, Program>> = {};
      const mk = (n: ProgName, vs: string, fs: string, h = d): void => { const p = createProgram(gl, n, h + vs, h + fs); if (p) P[n] = p; };
      mk('terrain', S.TERRAIN_VS, S.TERRAIN_FS); mk('road', S.ROAD_VS, S.ROAD_FS); mk('mesh', S.MESH_VS, S.MESH_FS); mk('inst', S.MESH_VS, S.MESH_FS, di);
      mk('terrainDepth', S.TERRAIN_VS, S.TERRAIN_DEPTH_FS); mk('roadDepth', S.ROAD_VS, S.DEPTH_FS); mk('meshDepth', S.MESH_VS, S.DEPTH_FS); mk('instDepth', S.MESH_VS, S.DEPTH_FS, di);
      mk('grass', S.GRASS_VS, S.GRASS_FS); mk('water', S.WATER_VS, S.WATER_FS); mk('sky', S.FULLSCREEN_VS, S.SKY_FS);
      mk('flat', S.FLAT_VS, S.FLAT_FS); mk('glow', S.GLOW_VS, S.GLOW_FS); mk('rain', S.RAIN_VS, S.RAIN_FS); mk('smoke', S.SMOKE_VS, S.SMOKE_FS); mk('ground', S.GROUNDMAP_VS, S.GROUNDMAP_FS);
      mk('ssao', S.FULLSCREEN_VS, S.SSAO_FS); mk('down', S.FULLSCREEN_VS, S.BLOOM_DOWN_FS); mk('up', S.FULLSCREEN_VS, S.BLOOM_UP_FS); mk('composite', S.FULLSCREEN_VS, S.COMPOSITE_FS); mk('fxaa', S.FULLSCREEN_VS, S.FXAA_FS);
      this.prog = P;
    }
    const size = s.textureQuality >= 2 ? 512 : 256;
    if (size !== this.noiseSize) {
      this.noiseSize = size;
      if (this.tex.noise) gl.deleteTexture(this.tex.noise);
      gl.activeTexture(gl.TEXTURE0 + UNIT.noise);
      this.tex.noise = createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: size, h: size, data: buildNoisePixels(size), filter: gl.LINEAR, min: gl.LINEAR_MIPMAP_LINEAR, wrap: gl.REPEAT, mip: true });
    }
    if (this.aniso) {
      gl.activeTexture(gl.TEXTURE0 + UNIT.noise); gl.bindTexture(gl.TEXTURE_2D, this.tex.noise);
      gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min([1, 2, 4, 8][clamp(Math.round(s.textureQuality), 0, 3)], gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
    }
    this.setupShadows();
  }

  private setupShadows(): void {
    const gl = this.gl, q = clamp(Math.round(this.set.shadowQuality), 0, 3), n = q, max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const res = Math.min(max, [0, 1024, 2048, 3072][q]);
    if (res === this.shadowRes && n === this.cascades) return;
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    for (const f of this.shadowFbo) gl.deleteFramebuffer(f);
    this.shadowFbo = []; this.shadowTex = null; this.shadowRes = res; this.cascades = n;
    if (!n) return;
    this.shadowTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UNIT.shadow); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.shadowTex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, res, res, n);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    for (let i = 0; i < n; i++) {
      const f = gl.createFramebuffer() as WebGLFramebuffer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.shadowTex, 0, i);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { console.warn('[metropolis/render] shadow maps unsupported; disabled'); this.cascades = 0; }
      this.shadowFbo.push(f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  applyGraphicsSettings(settings: GraphicsSettings): void {
    const p = this.set;
    this.set = { ...DEFAULT_GRAPHICS_SETTINGS, ...settings };
    if (!this.ready || this.lost) return;
    if (!settings.dynamicResolution) this.dynScale = 1;
    try {
      this.configure();
      const s = this.set;
      if (p.buildingDetail !== s.buildingDetail) { this.ghosts.forEach((g) => this.freeMesh(g)); this.ghosts.clear(); this.towerJob = null; for (const t of this.towers) t.key = ''; for (const c of this.chunks) c.sig = NaN; this.buildingsDirty = true; this.rev.roads = NaN; }
      if (p.treeDensity !== s.treeDensity) { this.treesDirty = true; this.rev.roads = NaN; }
      if (p.renderQuality !== s.renderQuality || p.lodDistance !== s.lodDistance) this.rev.roads = NaN;
      this.setKeys.fill('');
    } catch (e) { console.error('[metropolis/render] applying settings failed', e); }
  }

  /** Show one underground level (1..5) solid and ghost the rest; null shows all. `frame.undergroundLevel` takes precedence. */
  setUndergroundLevel(level: number | null): void { this.ugLevel = level; }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const d = clamp(dpr || 1, 0.5, 2);
    this.css = [Math.max(1, cssWidth), Math.max(1, cssHeight), d];
    const w = Math.max(1, Math.round(this.css[0] * d)), h = Math.max(1, Math.round(this.css[1] * d));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  private ensureTargets(): boolean {
    const gl = this.gl, s = this.set, cw = this.canvas.width, ch = this.canvas.height;
    // the resolution setting caps internal pixels; the canvas itself stays crisp for the final upscale
    const cap = Math.min(1, Math.sqrt((Math.max(640, s.resolutionWidth) * Math.max(360, s.resolutionHeight)) / (cw * ch)));
    // resize() may already have been given a scaled dpr, so measure the scale against the full-size surface
    const full = this.css[0] * clamp(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 0.5, 2);
    const k = Math.min(cap, (full * clamp(s.resolutionScale, 0.3, 1)) / cw, 1) * this.dynScale;
    const w = Math.max(16, Math.round(cw * k)), h = Math.max(16, Math.round(ch * k));
    const want = s.antiAliasing === 'msaa4x' ? 4 : s.antiAliasing === 'msaa2x' ? 2 : 0;
    const samples = want ? Math.min(want, gl.getParameter(gl.MAX_SAMPLES) as number) : 0;
    const post = s.postProcessing, key = [w, h, samples, post, s.ambientOcclusion, s.reflectionQuality > 0, cw, ch].join();
    if (key === this.targetKey) return !!this.main;
    this.targetKey = key;
    for (const t of [this.main, this.resolve, this.ao, this.ldr, ...this.bloom]) deleteTarget(gl, t);
    this.resolve = this.ao = this.ldr = null; this.bloom = [];
    this.main = createTarget(gl, w, h, { hdr: this.hdr, depth: true, samples });
    if (!this.main && this.hdr) { this.hdr = false; this.progKey = ''; this.configure(); this.main = createTarget(gl, w, h, { hdr: false, depth: true, samples }); }
    if (!this.main) this.main = createTarget(gl, w, h, { hdr: false, depth: true });
    if (!this.main) return false;
    if (this.main.buffers.length || s.reflectionQuality > 0) this.resolve = createTarget(gl, w, h, { hdr: this.hdr, depth: true });
    if (s.ambientOcclusion) this.ao = createTarget(gl, Math.max(8, w >> 1), Math.max(8, h >> 1), { hdr: false });
    this.ldr = createTarget(gl, w, h, { hdr: false });
    if (post) for (let i = 0, bw = w >> 1, bh = h >> 1; i < 5 && Math.min(bw, bh) > 8; i++, bw >>= 1, bh >>= 1) { const t = createTarget(gl, bw, bh, { hdr: this.hdr }); if (t) this.bloom.push(t); }
    return true;
  }

  /* ================================================================ */
  /* World synchronisation                                             */
  /* ================================================================ */

  setState(state: GameState): void {
    this.state = state;
    this.rev = { terrain: NaN, roads: NaN, buildings: NaN, zones: NaN, decorations: NaN, transport: NaN, water: NaN };
    this.overlayKey = '';
    this.slots.clear(); this.freeSlots = []; this.nextSlot = 1;
    const gl = this.gl;
    if (gl) for (const c of this.chunks) this.freeMesh(c.mesh);
    this.chunks = []; this.towers = [];
    for (let i = 0; i < CHUNKS * CHUNKS; i++) this.chunks.push({ mesh: null, sinks: emptySinks(), sig: NaN, members: [], x: ((i % CHUNKS) + 0.5) * (WORLD_SIZE / CHUNKS) - HALF_WORLD, z: (Math.floor(i / CHUNKS) + 0.5) * (WORLD_SIZE / CHUNKS) - HALF_WORLD });
    this.wx.cloud = state.weather?.cloudCover ?? 0.15;
    this.height = terrainAt(state.terrain);
    this.flat.setHeight(this.height);
    setActiveGround({ height: this.height, water: () => state.terrain.waterLevel + (state.weather?.floodSurge || 0) });
    if (this.ready && !this.lost) { try { this.sync(true); } catch (e) { console.error('[metropolis/render] world build failed', e); } }
  }

  private sync(full: boolean): void {
    const st = this.state;
    if (!st) return;
    const gl = this.gl, now = this.last, r = st.revisions, t = st.terrain;
    const tr = (r?.terrain ?? 0) * 1e6 + t.revision;
    if (tr !== this.rev.terrain) {
      const first = Number.isNaN(this.rev.terrain);
      this.rev.terrain = tr;
      this.height = terrainAt(t); this.flat.setHeight(this.height);
      setActiveGround({ height: this.height, water: () => st.terrain.waterLevel + (st.weather?.floodSurge || 0) });
      this.uploadTerrain();
      this.rev.decorations = NaN; this.rev.transport = NaN;
      if (first || full) { this.rev.roads = NaN; this.buildingsDirty = true; } else if (this.roadsDirtyAt < 0) this.roadsDirtyAt = now + 180;
      this.treesDirty = true;
    }
    if (this.roadsDirtyAt >= 0 && now >= this.roadsDirtyAt) { this.roadsDirtyAt = -1; this.rev.roads = NaN; this.buildingsDirty = true; this.treesDirty = true; }
    const zr = (r?.zones ?? 0) * 1e6 + st.zones.revision;
    if (zr !== this.rev.zones) {
      this.rev.zones = zr;
      gl.activeTexture(gl.TEXTURE0 + UNIT.zone); gl.deleteTexture(this.tex.zone);
      this.tex.zone = createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: GRID_CELLS, h: GRID_CELLS, data: zonePixels(st.zones) });
    }
    if ((r?.roads ?? 0) !== this.rev.roads) { this.rev.roads = r?.roads ?? 0; this.rebuildRoads(); this.groundDirty = this.treesDirty = true; }
    if ((r?.buildings ?? 0) !== this.rev.buildings || this.buildingsDirty || now - this.lastScan > 900) {
      this.lastScan = now;
      const changed = (r?.buildings ?? 0) !== this.rev.buildings || this.buildingsDirty;
      this.rev.buildings = r?.buildings ?? 0; this.buildingsDirty = false;
      if (this.scanBuildings() || changed) this.buildingsChanged = true;
      this.scanTowers();
      const open = st.roads.reduce((k, q) => (q.condition?.open ? `${k}${q.id};` : q.condition && (q.condition.lightingOk ?? 1) < 0.5 ? `${k}${q.id}!` : k), '');
      if (open !== this.openKey) { this.openKey = open; this.rev.roads = NaN; }
    }
    this.rebuildChunks(full);
    if ((r?.decorations ?? 0) !== this.rev.decorations) {
      this.rev.decorations = r?.decorations ?? 0; this.decor.clear();
      for (const d of st.decorations) {
        const k = DECORATION_PROP[d.kind], y = this.height(d.x, d.z), sc = (d.scale || 1) * (IS_TREE.has(k) && k !== 'bush' ? 0.75 : 1);
        this.decor.add(k, d.x, y, d.z, d.rotation || 0, sc);
      }
      this.propVersion++; this.groundDirty = true;
    }
    if ((r?.transport ?? 0) * 1e4 + st.transport.stops.length !== this.rev.transport) {
      this.rev.transport = (r?.transport ?? 0) * 1e4 + st.transport.stops.length; this.stopsPool.clear();
      if (this.stops(st) !== this.stationKey && this.roads?.geos.some((g) => g.corridor !== 'road')) this.roadsDirtyAt = now;
      const col: Record<string, RGB> = { bus: [60, 140, 230], tram: [40, 180, 140], metro: [220, 60, 70], train: [150, 90, 200], taxi: [250, 200, 40], air: [120, 190, 230], ship: [40, 90, 160] };
      for (const s of st.transport.stops) { const near = this.nearestRoad(s.x, s.z); this.stopsPool.add('stop', near.x, this.height(near.x, near.z) + 0.2, near.z, near.rot, 1, col[s.mode] ?? [255, 255, 255]); }
      this.propVersion++;
    }
    if (this.groundDirty) { this.groundDirty = false; this.renderGroundMap(); this.collectLights(); this.propVersion++; }
    if (this.treesDirty && (full || now - this.lastTrees > 350)) {
      this.treesDirty = false; this.lastTrees = now;
      this.wild = scatterTrees(t, this.height, st.seed | 0, this.set.treeDensity, this.occ, st.mapPreset); this.propVersion++;
    }
  }
  private lastTrees = 0;
  private openKey = ''; private stationKey = '';
  private buildingsChanged = false;

  private stops(st: GameState): string { return st.transport.stops.map((s) => `${s.mode}${s.x.toFixed(0)},${s.z.toFixed(0)}`).join(); }

  /** Kerbside spot nearest to a point, slid along its road until clear of crossing carriageways. */
  private nearestRoad(x: number, z: number): { x: number; z: number; rot: number } {
    const geos = this.roads?.geos ?? [], out = { x, z, rot: 0 };
    let best = 40, own = -1;
    geos.forEach((g, i) => { if (g.mode === 'tunnel') return; for (const p of g.samples) { const d = Math.hypot(p.x - x, p.z - z); if (d < best) { best = d; own = i; } } });
    if (own < 0) return out;
    const g = geos[own], side = g.hw + Math.max(0.9, g.sw * 0.6);
    const near = geos.filter((o, i) => i !== own && o.samples.some((p) => Math.hypot(p.x - x, p.z - z) < 110));
    let first = true;
    for (const p of [...g.samples].sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))) {
      const px = p.x + p.nx * side, pz = p.z + p.nz * side;
      const clear = !near.some((o) => o.samples.some((q) => Math.hypot(q.x - px, q.z - pz) < o.hw + o.sw + 9));
      if (first || clear) { out.x = px; out.z = pz; out.rot = Math.atan2(-p.nx, -p.nz); first = false; }
      if (clear || Math.hypot(p.x - x, p.z - z) > 60) break;
    }
    return out;
  }

  private uploadTerrain(): void {
    const gl = this.gl, t = this.state!.terrain, N = TERRAIN_RES;
    const tex = (unit: number, name: string, o: Omit<Parameters<typeof createTexture>[1], 'w' | 'h'>): void => { gl.activeTexture(gl.TEXTURE0 + unit); gl.deleteTexture(this.tex[name]); this.tex[name] = createTexture(gl, { ...o, w: N, h: N }); };
    tex(UNIT.height, 'height', { internal: gl.R32F, format: gl.RED, type: gl.FLOAT, data: t.heights });
    const rgba = { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR };
    tex(UNIT.normal, 'normal', { ...rgba, data: terrainNormals(t.heights) });
    const [a, b] = terrainSplat(t.materials);
    tex(UNIT.splatA, 'splatA', { ...rgba, data: a }); tex(UNIT.splatB, 'splatB', { ...rgba, data: b });
    this.terrainRange = []; let lo = Infinity;
    for (let cz = 0; cz < TC; cz++) for (let cx = 0; cx < TC; cx++) {
      let mn = Infinity, mx = -Infinity;
      for (let z = cz * TQ; z <= (cz + 1) * TQ; z++) for (let x = cx * TQ; x <= (cx + 1) * TQ; x++) { const h = t.heights[z * N + x]; if (h < mn) mn = h; if (h > mx) mx = h; }
      this.terrainRange.push([mn, mx]); lo = Math.min(lo, mn);
    }
    this.minHeight = lo;
  }
  private minHeight = 0;

  private upload(m: MeshBuilder | RibbonBuilder, ribbon: boolean): GpuMesh | null {
    const total = m instanceof MeshBuilder ? m.indexCount + m.detailCount : m.indexCount;
    if (!total) return null;
    const gl = this.gl, vao = gl.createVertexArray() as WebGLVertexArrayObject, vbo = gl.createBuffer() as WebGLBuffer, ibo = gl.createBuffer() as WebGLBuffer;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, m.vertexBytes(), gl.STATIC_DRAW);
    if (ribbon) this.ribbonLayout(); else this.meshLayout();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices(), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, core: m.indexCount, total, min: [m.minX, m.minY, m.minZ], max: [m.maxX, m.maxY, m.maxZ] };
  }
  private meshLayout(): void {
    const gl = this.gl, s = VERTEX_STRIDE;
    for (let i = 0; i < 6; i++) gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, s, 0); gl.vertexAttribPointer(1, 4, gl.BYTE, true, s, 12); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, s, 16);
    gl.vertexAttribPointer(3, 2, gl.SHORT, false, s, 20); gl.vertexAttribIPointer(4, 4, gl.UNSIGNED_BYTE, s, 24); gl.vertexAttribIPointer(5, 2, gl.UNSIGNED_SHORT, s, 28);
  }
  private ribbonLayout(): void {
    const gl = this.gl, s = ROAD_STRIDE;
    for (let i = 0; i < 5; i++) gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, s, 0); gl.vertexAttribPointer(1, 4, gl.BYTE, true, s, 12); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, s, 16);
    gl.vertexAttribIPointer(3, 4, gl.UNSIGNED_BYTE, s, 32); gl.vertexAttribIPointer(4, 4, gl.UNSIGNED_BYTE, s, 36);
  }
  private freeMesh(m: GpuMesh | null | undefined): void { if (!m) return; const gl = this.gl; gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo); }

  private rebuildRoads(): void {
    const st = this.state!, s = this.set, q = s.renderQuality; this.stationKey = this.stops(st);
    const u = this.roadCache.update(st.roads, this.height, { spacing: (q >= 2 ? 5 : q >= 1 ? 7 : 10) / clamp(s.lodDistance, 0.6, 1.3), detail: s.buildingDetail, treeDensity: s.treeDensity, waterLevel: st.terrain.waterLevel, stations: st.transport.stops }, this.rev.terrain), r = u.result;
    const swap = (list: (GpuMesh | null)[], i: number, m: MeshBuilder | RibbonBuilder | undefined, ribbon: boolean): void => { this.freeMesh(list[i]); list[i] = m ? this.upload(m, ribbon) : null; };
    for (const i of u.dirtyChunks) { swap(this.roadMeshes, i, r.ribbons[i], true); swap(this.structMeshes, i, r.structures[i], false); }
    for (const i of u.dirtyLevels) { swap(this.tunnelMeshes, i, r.tunnels[i], true); swap(this.interiorMeshes, i, r.interiors[i], false); }
    r.ribbons = []; r.structures = []; r.tunnels = []; r.interiors = [];
    this.roads = r; this.roadIndex.clear();
    for (const g of r.geos) this.roadIndex.set(g.road.id, g.index);
    this.rev.transport = NaN; this.propVersion++; this.selKey = '';
  }

  /* ------------------------------ towers ---------------------------- */

  private scanTowers(): void {
    this.towers = [];
    for (const b of this.state!.buildings) {
      if (!b.skyscraper) continue;
      const spec = sanitizeSpec(b.skyscraper), f = this.footing(b.x, b.z, spec.width, spec.depth, b.rotation), progress = b.status === 'construction' ? clamp(b.constructionProgress || 0, 0, 0.99) : 1;
      const o = { foundation: f.depth, progress, seed: 1, detail: this.set.buildingDetail };
      this.towers.push({ b, spec, key: towerKey(spec, o), slot: this.slot(b.id), y: f.y, foundation: Math.ceil(f.depth), progress: Math.floor(progress * 12) / 12, h: Math.max(6, towerHeight(spec) * progress), r: Math.hypot(spec.width, spec.depth) / 2 + 6, shape: silhouetteOf(spec), color: spec.facade === 'glass_curtain' || spec.facade === 'double_skin' ? spec.glassTint : spec.colour });
    }
  }
  private towerDist(t: Tower): number { return Math.hypot(t.b.x - this.cam[0], t.b.z - this.cam[2], Math.max(0, this.cam[1] - t.y - t.h)); }
  private towerLod(): [number, number] { const s = this.set, k = s.lodDistance * [0.6, 1, 1.4][clamp(s.buildingDetail, 0, 2)]; return [420 * k, Math.min(this.viewDist * 1.3, 1700 * k)]; }

  /** Build missing tower meshes nearest first, spending at most `budget` ms this frame. Silhouettes stand in until a mesh is ready. */
  private buildTowers(budget: number): void {
    if (!this.towers.length) return;
    const t0 = performance.now(), reach = this.towerLod()[1] * 1.1;
    for (let guard = 0; guard < 10000; guard++) {
      if (!this.towerJob) {
        let best: Tower | null = null, bd = reach;
        for (const t of this.towers) { if (!t.key || this.towerMeshes.has(t.key)) continue; const d = this.towerDist(t); if (d < bd) { bd = d; best = t; } }
        if (!best) return;
        this.towerJob = { key: best.key, gen: buildTower(this.towerScratch.reset(), best.spec, { foundation: best.foundation, progress: best.progress, seed: 1, detail: this.set.buildingDetail }) };
      }
      const job = this.towerJob;
      let done = false;
      try { done = !!job.gen.next().done; } catch (e) { console.error('[metropolis/render] tower failed', e); this.towerMeshes.set(job.key, { mesh: null, used: this.frameNo }); this.towerJob = null; continue; }
      if (done) { this.towerScratch.detail = false; this.towerMeshes.set(job.key, { mesh: this.upload(this.towerScratch, false), used: this.frameNo }); this.towerJob = null; this.evictTowers(); }
      if (performance.now() - t0 > budget) return;
    }
  }
  private evictTowers(): void {
    if (this.towerMeshes.size <= 260) return;
    const live = new Set(this.towers.map((t) => t.key));
    for (const [k, t] of [...this.towerMeshes].sort((a, b) => a[1].used - b[1].used)) { if (this.towerMeshes.size <= 220) break; if (live.has(k) && this.frameNo - t.used < 600) continue; this.freeMesh(t.mesh); this.towerMeshes.delete(k); }
  }

  /** Full or simplified meshes near the camera, instanced silhouettes beyond. */
  private drawTowers(p: Program, planes: Float32Array, shadow: number): void {
    const [full, mid] = this.towerLod(), far = this.silhouettes; for (const l of Object.values(far)) l.clear();
    let on = false;
    for (const t of this.towers) {
      const { b } = t; if (!aabbInFrustum(planes, b.x - t.r, t.y - 4, b.z - t.r, b.x + t.r, t.y + t.h + 12, b.z + t.r)) continue;
      const d = this.towerDist(t), m = d < mid ? this.towerMeshes.get(t.key) : undefined;
      if (!m?.mesh) { const c = t.color; far[t.shape].push(b.x, t.y, b.z, b.rotation, t.spec.width * 0.84, t.h, t.spec.depth * 0.84, c[0], c[1], c[2]); continue; }
      m.used = this.frameNo;
      if (!on) { on = true; p.f1('uModelOn', 1).f1('uModelScale', 1); }
      p.f4('uModel', b.x, t.y, b.z, b.rotation).f1('uSlot', t.slot); this.drawMesh(m.mesh, d < full && shadow < 1 ? m.mesh.total : m.mesh.core);
    }
    if (on) p.f1('uModelOn', 0).f1('uSlot', 0);
  }
  private silhouettes: Record<Silhouette, InstanceList> = { box: new InstanceList(16), cyl: new InstanceList(16), taper: new InstanceList(16) };
  private drawSilhouettes(p: Program, setId: number): void {
    const make: Record<Silhouette, () => MeshBuilder> = { box: () => new MeshBuilder(64).color([255, 255, 255]).mat(MAT.Far).box(0, 0, 0, 1, 1, 1), cyl: () => new MeshBuilder(64).color([255, 255, 255]).mat(MAT.Far).cylinder(0, 0, 0, 0.5, 0.5, 1, 14), taper: () => new MeshBuilder(64).color([255, 255, 255]).mat(MAT.Far).cylinder(0, 0, 0, 0.62, 0.2, 1, 4) };
    p.f1('uFade', 1e7);
    for (const k of ['box', 'cyl', 'taper'] as const) { const l = this.silhouettes[k]; if (l.count) this.drawInst(this.instanceDraw(setId, `far:${k}`, this.shape(`far:${k}`, make[k]), l)); }
  }

  private slot(id: string): number {
    let s = this.slots.get(id);
    if (s === undefined) { s = this.freeSlots.pop() ?? (this.nextSlot < 65535 ? this.nextSlot++ : 0); this.slots.set(id, s); }
    return s;
  }

  /** Regroup buildings into chunks and detect which chunks need new meshes. */
  private scanBuildings(): boolean {
    const st = this.state!;
    for (const c of this.chunks) c.members.length = 0;
    const alive = new Set<string>();
    for (const b of st.buildings) { alive.add(b.id); this.chunks[chunkIndex(b.x, b.z)].members.push(b); }
    for (const [id, s] of this.slots) if (!alive.has(id)) { this.slots.delete(id); if (s) this.freeSlots.push(s); }
    let any = false;
    for (const c of this.chunks) {
      let h = c.members.length + 1;
      const mix = (v: number): void => { h = Math.imul(h ^ (v | 0), 16777619); h ^= h >>> 15; };
      for (const b of c.members) {
        mix(hashString(b.id)); mix(hashString(b.templateId)); mix(b.x * 20); mix(b.z * 20); mix(b.rotation * 1000); mix(b.width * 10); mix(b.depth * 10); mix(b.height * 10);
        mix(b.floors); mix(b.variant); mix(b.level); mix(b.status === 'construction' ? 100 + Math.floor((b.constructionProgress || 0) * 8) : b.status === 'active' ? 1 : 2);
        if (b.skyscraper) mix(hashString(JSON.stringify(b.skyscraper))); if (b.customColor) mix(hashString(b.customColor)); for (const m of b.modules ?? []) mix(hashString(m)); mix(this.height(b.x, b.z) * 8);
      }
      if (h !== c.sig) { c.sig = h; (c as { dirty?: boolean }).dirty = true; any = true; }
    }
    return any;
  }

  private rebuildChunks(full: boolean): void {
    const t0 = performance.now(), dirty = this.chunks.filter((c) => (c as { dirty?: boolean }).dirty);
    if (dirty.length) {
      dirty.sort((a, b) => Math.hypot(a.x - this.tgt[0], a.z - this.tgt[2]) - Math.hypot(b.x - this.tgt[0], b.z - this.tgt[2]));
      for (const c of dirty) {
        this.buildChunk(c); (c as { dirty?: boolean }).dirty = false;
        if (!full && performance.now() - t0 > 9) break;
      }
      this.propVersion++;
    }
    if (this.buildingsChanged && !this.chunks.some((c) => (c as { dirty?: boolean }).dirty)) { this.buildingsChanged = false; this.groundDirty = this.treesDirty = true; }
  }

  private buildChunk(c: Chunk): void {
    const m = this.scratch.reset(); c.sinks = emptySinks(); c.sinks.props = new PropPool();
    for (const b of c.members) {
      const f = this.footing(b.x, b.z, b.width, b.depth, b.rotation);
      if (b.skyscraper) { this.slot(b.id); towerSurroundings(b, b.skyscraper, f.y, c.sinks, hashString(b.id)); continue; }
      try { buildBuilding(m, { building: b, template: getBuildingTemplate(b.templateId), baseY: f.y, foundation: f.depth, detail: this.set.buildingDetail, seed: hashString(b.id) }, c.sinks, this.slot(b.id)); }
      catch (e) { console.error(`[metropolis/render] building ${b.templateId} failed`, e); m.detail = false; }
    }
    this.freeMesh(c.mesh);
    c.mesh = this.upload(m, false);
  }

  private footing(x: number, z: number, w: number, d: number, rot: number): { y: number; depth: number } {
    const c = Math.cos(rot), s = Math.sin(rot);
    let lo = Infinity, hi = -Infinity;
    for (const i of [-0.5, 0, 0.5]) for (const j of [-0.5, 0, 0.5]) { const h = this.height(x + i * w * c + j * d * s, z - i * w * s + j * d * c); if (h < lo) lo = h; if (h > hi) hi = h; }
    return { y: hi + 0.06, depth: hi - lo + 1 };
  }

  /** Top-down map with road fields, building footprints, lamp pools and tunnel cuts. */
  private renderGroundMap(): void {
    const gl = this.gl, st = this.state!, p = this.prog.ground, roads = this.roads;
    this.occ.clear();
    for (const g of roads?.geos ?? []) { const r = g.hw + g.sw + 2.5; for (const s of g.samples) if (g.mode === 'ground' || (g.mode === 'deck' ? gapAt(g, s.s) < 14 : gapAt(g, s.s) > -5)) this.occ.disc(s.x, s.z, r, 1); }
    const foot = new GroundBatch(), glow = new GroundBatch();
    for (const b of st.buildings) {
      this.occ.rect(b.x, b.z, b.width + 5, b.depth + 5, b.rotation, 2);
      const c = Math.cos(b.rotation), s = Math.sin(b.rotation), hw = b.width / 2, hd = b.depth / 2;
      const q: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
      for (const [u, v] of q) { const lx = u * (hw + 7), lz = v * (hd + 7); foot.v(b.x + lx * c + lz * s, b.z - lx * s + lz * c, lx, lz, hw, hd); }
    }
    for (const c of this.chunks) for (const [x, z, r, k] of c.sinks.pools) pool(glow, x, z, r, k);
    for (const d of st.decorations) if (d.kind === 'streetlight') pool(glow, d.x + Math.sin(d.rotation) * 2.4, d.z + Math.cos(d.rotation) * 2.4, 18, 0.6);
    if (!p) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.groundFbo); gl.viewport(0, 0, GROUND_RES, GROUND_RES); gl.colorMask(true, true, true, true); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); p.use(); gl.bindVertexArray(this.groundB.vao);
    const pass = (b: GroundBatch | undefined, mode: number, add: boolean): void => {
      if (!b?.count) return;
      gl.blendEquation(add ? gl.FUNC_ADD : gl.MAX); gl.blendFunc(gl.ONE, gl.ONE); p.i1('uMode', mode);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundB.vbo); gl.bufferData(gl.ARRAY_BUFFER, b.data(), gl.STREAM_DRAW); gl.drawArrays(gl.TRIANGLES, 0, b.count);
    };
    pass(roads?.field, 0, false); pass(foot, 1, false); pass(roads?.cuts, 3, false); pass(roads?.lampPools, 2, true); pass(glow, 2, true);
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private lights: LightSource[] = [];
  private collectLights(): void {
    this.lights = [...(this.roads?.lights ?? [])];
    for (const c of this.chunks) for (const l of c.sinks.lights) this.lights.push(l);
    const smoke: number[] = [];
    for (const c of this.chunks) for (const s of c.sinks.smoke) smoke.push(s.x, s.y, s.z, s.size, (s.color[0] / 255) ** 2.2, (s.color[1] / 255) ** 2.2, (s.color[2] / 255) ** 2.2, s.alpha);
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, this.smokeB.vbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(smoke), gl.STATIC_DRAW); this.smokeB.count = smoke.length / 8;
  }

  /** Live per-building and per-road values that change without geometry revisions. */
  private updateDynamicTextures(f: RenderFrame): void {
    const gl = this.gl, st = this.state!, px = this.bdPixels, hour = this.L.hour, lit: Partial<Record<LitUse, number>> = {};
    const sel = f.selection?.buildingId ?? null;
    let rows = 1;
    for (const b of st.buildings) {
      const s = this.slots.get(b.id);
      if (!s) continue;
      const use = litUse(getBuildingTemplate(b.templateId), b), i = s * 4;
      px[i] = b.powered ? 255 : 34;
      px[i + 1] = (b.id === sel ? 1 : 0) | (b.status === 'abandoned' || b.status === 'disabled' ? 2 : 0);
      px[i + 2] = b.status === 'active' ? (lit[use] ??= windowLitFraction(use, hour) * 255) * (b.skyState ? 0.3 + 0.7 * clamp(b.skyState.occupancyRate, 0, 1) : 1) : 0;
      px[i + 3] = 255;
      rows = Math.max(rows, (s >> 8) + 1);
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT.building); gl.bindTexture(gl.TEXTURE_2D, this.tex.building); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, rows, gl.RGBA, gl.UNSIGNED_BYTE, px, 0);
    this.updateRoadTexture(f);
  }

  /** Congestion (r) and highlight (g) per road slot. Selecting any road of an interchange lights up its siblings. */
  private updateRoadTexture(f: RenderFrame): void {
    const st = this.state!, id = f.selection?.roadId ?? null, traffic = f.overlay === 'traffic', key = `${id}|${this.roads?.geos.length}`;
    if (!this.roads || (!traffic && key === this.selKey)) return;
    this.selKey = key;
    const gl = this.gl, px = this.roadPixels, c = st.traffic?.roadCongestion ?? {}; px.fill(0);
    if (traffic) for (const g of this.roads.geos) px[(g.index & 65535) * 2] = clamp((c[g.road.id] ?? 0) * 255, 0, 255);
    if (id) {
      const at = (r: string, v: number): void => { const i = this.roadIndex.get(r); if (i !== undefined) px[(i & 65535) * 2 + 1] = v; };
      for (const r of this.siblings(id)) at(r, 120);
      at(id, 255);
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT.road); gl.bindTexture(gl.TEXTURE_2D, this.tex.road); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 256, gl.RG, gl.UNSIGNED_BYTE, px);
  }
  private selKey = '';
  private siblings(id: string): string[] {
    const st = this.state!, ic = st.roads.find((r) => r.id === id)?.interchangeId;
    return ic ? st.infra?.interchanges.find((q) => q.id === ic)?.roadIds ?? st.roads.filter((r) => r.interchangeId === ic).map((r) => r.id) : [];
  }

  private updateOverlay(f: RenderFrame): void {
    this.overlayMode = f.overlay;
    if (f.overlay === 'none' || !this.state) { this.overlayKey = ''; return; }
    const key = `${f.overlay}|${f.overlay === 'elevation' ? this.rev.terrain : `${this.state.environment?.fieldsRevision}|${this.rev.roads}`}`;
    if (key === this.overlayKey) return;
    const gl = this.gl, mode = f.overlay.length && this.overlayKey.split('|')[0] === f.overlay;
    this.overlayKey = key;
    const o = overlayField(this.state, f.overlay, this.occ);
    gl.activeTexture(gl.TEXTURE0 + UNIT.field); gl.deleteTexture(this.tex.field);
    this.tex.field = createTexture(gl, { internal: gl.R8, format: gl.RED, type: gl.UNSIGNED_BYTE, w: o.res, h: o.res, data: o.data, filter: gl.LINEAR });
    if (!mode) { gl.activeTexture(gl.TEXTURE0 + UNIT.ramp); gl.deleteTexture(this.tex.ramp); this.tex.ramp = createTexture(gl, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, w: 256, h: 1, data: overlayRamp(f.overlay), filter: gl.LINEAR }); }
  }

  /* ================================================================ */
  /* Frame                                                             */
  /* ================================================================ */

  getStats(): RenderStats { return this.stats; }

  render(frame: RenderFrame): RenderStats {
    if (!this.ready || this.lost || !this.state) return this.stats;
    const now = performance.now(), raw = this.last ? now - this.last : 16.7;
    this.last = now;
    const dt = clamp(raw / 1000, 0, 0.1);
    this.clock = (this.clock + dt) % 3600; this.frameNo++;
    if (raw < 400) this.frameAvg += (raw - this.frameAvg) * 0.08;
    try {
      this.adaptResolution(raw);
      if (!this.ensureTargets() || !this.main) return this.stats;
      this.calls = this.tris = this.inst = 0;
      this.beginTimer();
      this.updateEnvironment(frame, dt);
      this.updateCamera(frame);
      this.sync(false);
      this.updateOverlay(frame);
      if (this.frameNo % 20 === 1 || (frame.selection?.buildingId ?? '') !== this.lastSel) { this.lastSel = frame.selection?.buildingId ?? ''; this.updateDynamicTextures(frame); }
      this.updateRoadTexture(frame);
      this.buildTowers(3);
      this.under = frame.undergroundView;
      const lv = frame.undergroundLevel ?? this.ugLevel; this.level = this.under && lv && lv > 0 ? clamp(Math.round(lv), 1, TUNNEL_LEVELS) : null;
      this.bindTextures();
      this.computeCascades();
      this.uploadFrame(frame);
      this.shadowPass(frame);
      this.mainPass(frame);
      this.postPass(frame);
      this.endTimer();
      this.prevVp.set(this.vp);
    } catch (e) {
      if (this.frameNo % 120 === 1) console.error('[metropolis/render] frame failed', e);
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    }
    this.stats = { fps: 1000 / Math.max(1, this.frameAvg), frameTimeMs: this.frameAvg, drawCalls: this.calls, triangles: Math.round(this.tris), instances: this.inst, gpuMs: this.gpuMs };
    return this.stats;
  }
  private lastSel = '';

  private adaptResolution(raw: number): void {
    const s = this.set;
    if (!s.dynamicResolution) { this.dynScale = 1; return; }
    if (raw > 250) return; // background tab or load hitch
    const target = s.fpsLimit > 0 ? 1000 / s.fpsLimit : 16.7;
    const cost = this.gpuMs ?? raw;
    const slowLine = this.gpuMs !== undefined ? Math.max(15, target * 0.95) : Math.max(22, target * 1.35), fastLine = this.gpuMs !== undefined ? Math.max(8, target * 0.5) : Math.max(13, target * 1.08);
    const dt = raw / 1000;
    this.slow = cost > slowLine ? this.slow + dt : Math.max(0, this.slow - dt * 2);
    this.fast = cost < fastLine ? this.fast + dt : 0;
    this.scaleHold -= dt;
    if (this.scaleHold > 0) return;
    if (this.slow > 1.2 && this.dynScale > 0.81) { this.dynScale = Math.max(0.8, this.dynScale - 0.1); this.slow = 0; this.scaleHold = 1.5; this.raiseWait = Math.min(40, this.raiseWait * 1.7); }
    else if (this.fast > this.raiseWait && this.dynScale < 1) { this.dynScale = Math.min(1, this.dynScale + 0.1); this.fast = 0; this.scaleHold = 1.5; }
  }

  private beginTimer(): void {
    const gl = this.gl, t = this.timer;
    if (!t || this.queryActive || this.queries.length > 3 || this.frameNo % 4) return;
    const q = gl.createQuery(); if (!q) return;
    gl.beginQuery(t.TIME_ELAPSED_EXT, q); this.queries.push(q); this.queryActive = true;
  }
  private endTimer(): void {
    const gl = this.gl, t = this.timer; if (!t) return;
    if (this.queryActive) { gl.endQuery(t.TIME_ELAPSED_EXT); this.queryActive = false; }
    const q = this.queries[0];
    if (q && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(t.GPU_DISJOINT_EXT)) { const ms = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6; if (ms > 0 && ms < 1000) this.gpuMs = this.gpuMs === undefined ? ms : lerp(this.gpuMs, ms, 0.2); }
      gl.deleteQuery(q); this.queries.shift();
    }
  }

  private updateEnvironment(f: RenderFrame, dt: number): void {
    const w = f.weather, x = this.wx, k = 1 - Math.exp(-dt * 0.8), snow = w.kind === 'snow', wet = w.precipitation >= 0.15 && !snow ? clamp(w.precipitation * 1.4, 0.4, 1) : 0;
    x.cloud += (clamp(w.cloudCover, 0, 1) - x.cloud) * k; x.wet += (wet - x.wet) * k * (wet > x.wet ? 0.6 : 0.15); x.snow += ((snow ? 0.55 + 0.4 * w.intensity : 0) - x.snow) * k * 0.4;
    const fog = w.kind === 'fog' ? 0.0011 + 0.0022 * w.intensity : w.kind === 'storm' ? 0.0005 : w.kind === 'snow' ? 0.0006 : w.kind === 'rain' ? 0.0003 : w.kind === 'heatwave' ? 0.00012 : 0;
    x.fog += (fog - x.fog) * k; x.storm += ((w.kind === 'storm' ? 1 : w.kind === 'rain' ? 0.45 : 0) - x.storm) * k; x.precip += ((w.precipitation >= 0.15 ? w.precipitation : 0) - x.precip) * k;
    x.wind += (clamp((w.windSpeed || 8) / 38, 0.12, 1.4) - x.wind) * k; const wl = Math.hypot(w.windX, w.windZ) || 1; x.windX += (w.windX / wl - x.windX) * k; x.windZ += (w.windZ / wl - x.windZ) * k;
    const hour = this.state!.settings?.dayNightCycle === false ? 14.5 : hourOfDay(f.time);
    this.L = computeLighting(hour, { ...w, cloudCover: x.cloud });
  }

  private updateCamera(f: RenderFrame): void {
    const c = f.camera, p = c.position, t = c.target;
    this.cam = [p.x, p.y, p.z]; this.tgt = [t.x, t.y, t.z];
    const alt = Math.max(0, p.y - this.height(p.x, p.z));
    this.viewDist = clamp(this.set.viewDistance, 400, 8000) + Math.max(0, alt - 250) * 1.7;
    const fov = f.camera.fov > 0.1 && f.camera.fov < 2.6 ? f.camera.fov : (this.set.fieldOfView * Math.PI) / 180;
    perspective(this.proj, fov, this.css[0] / this.css[1], clamp(c.near, 0.05, 20), this.viewDist * 1.5);
    lookAt(this.view, p.x, p.y, p.z, t.x, t.y, t.z, c.up.x, c.up.y, c.up.z);
    multiply(this.vp, this.proj, this.view); invert(this.inv, this.vp); frustumPlanes(this.planes, this.vp);
  }

  private computeCascades(): void {
    if (!this.cascades) return;
    const L = this.L.lightDir, [cx, cy, cz] = this.cam, [tx, ty, tz] = this.tgt, D = Math.max(30, Math.hypot(cx - tx, cy - ty, cz - tz)), res = this.shadowRes;
    let fx = tx - cx, fz = tz - cz; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const tilt = Math.min(1, fl / D), base = clamp(D * 0.5, 62, 900), V = mat4(), O = mat4();
    for (let i = 0; i < this.cascades; i++) {
      if (i === 2 && this.frameNo % 3 && this.shadowReady) continue;
      const r = Math.min(3400, base * [1, 2.9, 8][i]) * (this.cascades === 1 ? 1.6 : 1), push = r * 0.42 * tilt;
      const gx = tx + fx * push, gz = tz + fz * push, gy = this.height(clamp(gx, -HALF_WORLD, HALF_WORLD), clamp(gz, -HALF_WORLD, HALF_WORLD)), far = Math.max(900, r * 2.4);
      lookAt(V, L[0] * far * 0.5, L[1] * far * 0.5, L[2] * far * 0.5, 0, 0, 0, 0, 1, 0);
      // snap the centre to texels in light space for stable edges
      const tex = (2 * r) / res, lx = Math.round((V[0] * gx + V[4] * gy + V[8] * gz) / tex) * tex, ly = Math.round((V[1] * gx + V[5] * gy + V[9] * gz) / tex) * tex, lz = V[2] * gx + V[6] * gy + V[10] * gz;
      ortho(O, lx - r, lx + r, ly - r, ly + r, -lz - far * 0.55 , -lz + far * 1.5 );
      multiply(this.shadowM[i], O, V);
    }
  }
  private shadowReady = false;

  private uploadFrame(f: RenderFrame): void {
    const u = this.u, L = this.L, x = this.wx, st = this.state!, sel = Math.sin(this.clock * 4) * 0.5 + 0.5;
    u.set(this.vp, 0); u.set(this.inv, 16); u.set(this.view, 32); for (let i = 0; i < 3; i++) u.set(this.shadowM[i], 48 + i * 16);
    const flashSlot = Math.floor(this.clock * 1.4), flash = x.storm > 0.8 && (hashString(`l${flashSlot}`) % 100) > 90 ? Math.exp(-((this.clock * 1.4) % 1) * 7) * (0.7 + 0.3 * Math.sin(this.clock * 70)) : 0;
    const dim = this.under ? 0.55 : 1, water = st.terrain.waterLevel + (f.weather.floodSurge || 0);
    const rows: number[][] = [
      [...this.cam, this.clock], [...L.lightDir, L.day], [...L.lightColor.map((c) => c * dim), L.night], [...L.ambientSky, x.wet], [...L.ambientGround, x.snow], [...L.zenith, x.cloud], [...L.horizon, x.storm],
      [this.viewDist, x.fog, 1, water], [x.windX, x.windZ, x.wind, flash], [this.under ? 0 : this.cascades, 1 / Math.max(1, this.shadowRes), 0.96, sel],
      [clamp(L.night * 1.1, 0, 1) * (this.set.lightingQuality > 0 ? 1 : 0.7), 1, f.overlay === 'none' ? 1 : 0.6, this.under ? 1 : 0], [...L.trueSun, 1], [...L.glow, 0],
    ];
    rows.forEach((r, i) => u.set(r, 96 + i * 4));
    this.setSceneAlpha(1);
  }
  private setSceneAlpha(a: number): void {
    const gl = this.gl; this.u[96 + 10 * 4 + 1] = a;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.u);
  }

  private bindTextures(): void {
    const gl = this.gl, b = (u: number, t: WebGLTexture | null | undefined): void => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t ?? null); };
    b(UNIT.noise, this.tex.noise); b(UNIT.height, this.tex.height); b(UNIT.ground, this.tex.ground); b(UNIT.splatA, this.tex.splatA); b(UNIT.splatB, this.tex.splatB); b(UNIT.zone, this.tex.zone); b(UNIT.field, this.tex.field); b(UNIT.ramp, this.tex.ramp);
    b(UNIT.building, this.tex.building); b(UNIT.road, this.tex.road); b(UNIT.normal, this.tex.normal); b(UNIT.sceneColor, null); b(UNIT.sceneDepth, null); b(UNIT.extra, null); b(UNIT.ao, null);
    gl.activeTexture(gl.TEXTURE0 + UNIT.shadow); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.shadowTex);
  }

  /* ------------------------------ props ----------------------------- */

  private shape(key: string, make: () => MeshBuilder): ShapeMesh {
    let s = this.shapes.get(key);
    if (!s) {
      const gl = this.gl, m = make(); s = { vbo: gl.createBuffer() as WebGLBuffer, ibo: gl.createBuffer() as WebGLBuffer, count: m.indexCount };
      gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo); gl.bufferData(gl.ARRAY_BUFFER, m.vertexBytes(), gl.STATIC_DRAW);
      const tmp = gl.createVertexArray(); gl.bindVertexArray(tmp); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices(), gl.STATIC_DRAW); gl.bindVertexArray(null); gl.deleteVertexArray(tmp);
      this.shapes.set(key, s);
    }
    return s;
  }
  private instanceDraw(setId: number, key: string, shape: ShapeMesh, list: InstanceList): InstanceDraw {
    const gl = this.gl, m = this.sets[setId];
    let d = m.get(key);
    if (!d) {
      d = { vao: gl.createVertexArray() as WebGLVertexArrayObject, buf: gl.createBuffer() as WebGLBuffer, count: 0, idx: shape.count, key };
      gl.bindVertexArray(d.vao); gl.bindBuffer(gl.ARRAY_BUFFER, shape.vbo); this.meshLayout(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shape.ibo); gl.bindBuffer(gl.ARRAY_BUFFER, d.buf);
      for (const [loc, n, o] of [[6, 4, 0], [7, 3, 16]]) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 32, o); gl.vertexAttribDivisor(loc, 1); }
      gl.enableVertexAttribArray(8); gl.vertexAttribPointer(8, 4, gl.UNSIGNED_BYTE, true, 32, 28); gl.vertexAttribDivisor(8, 1); gl.bindVertexArray(null); m.set(key, d);
    }
    d.count = list.count;
    gl.bindBuffer(gl.ARRAY_BUFFER, d.buf); gl.bufferData(gl.ARRAY_BUFFER, list.f.subarray(0, list.count * 8), gl.DYNAMIC_DRAW);
    return d;
  }

  /** Cull prop cells for one view and (re)fill its instance buffers when anything moved. */
  private gatherProps(setId: number, m: Float32Array, planes: Float32Array, shadow: boolean): PropDraw[] {
    let key = `${this.propVersion}`; for (let i = 0; i < 16; i++) key += `,${m[i].toFixed(shadow ? 5 : 4)}`;
    if (key === this.setKeys[setId]) return this.setDraws[setId];
    this.setKeys[setId] = key;
    const out: PropDraw[] = [], s = this.set, sources = [this.wild, this.roads?.props, this.decor, this.stopsPool, ...this.chunks.map((c) => c.sinks.props)], kinds = new Set<PropKind>();
    for (const p of sources) if (p) for (const k of p.cells.keys()) kinds.add(k);
    const cell = WORLD_SIZE / POOL_GRID, [cx, cy, cz] = this.cam, vis: { i: number; d: number }[] = [];
    for (let i = 0; i < POOL_GRID * POOL_GRID; i++) {
      const x = (i % POOL_GRID) * cell - HALF_WORLD, z = Math.floor(i / POOL_GRID) * cell - HALF_WORLD, r = this.terrainRange[Math.min(TC - 1, Math.floor(((Math.floor(i / POOL_GRID)) * TC) / POOL_GRID)) * TC + Math.min(TC - 1, Math.floor(((i % POOL_GRID) * TC) / POOL_GRID))] ?? [0, 100];
      if (aabbInFrustum(planes, x - 8, r[0] - 5, z - 8, x + cell + 8, r[1] + 80, z + cell + 8)) vis.push({ i, d: distToRect(cx, cz, x, z, x + cell, z + cell) });
    }
    const lodR = [70, 115, 165][clamp(s.vegetationQuality, 0, 2)] * s.lodDistance;
    for (const kind of kinds) {
      const tree = IS_TREE.has(kind) && kind !== 'bush', fade = tree || kind === 'rotor' || kind === 'monument' ? this.viewDist * (tree ? [0.5, 0.75, 1][clamp(s.vegetationQuality, 0, 2)] : 1.2) : (s.drawDistance + Math.max(0, cy - this.height(clamp(cx, -2499, 2499), clamp(cz, -2499, 2499)) - 200) * 0.6) * (PROP_RANGE[kind] ?? 0.8);
      if (shadow && (kind === 'path' || kind === 'flowerbed' || kind === 'bollard' || (setId > 1 && !tree))) continue;
      const lods: (0 | 1)[] = shadow ? [1] : [0, 1];
      for (const lod of lods) {
        const g = this.gather; g.clear();
        for (const { i, d } of vis) {
          if (d > fade) continue;
          const near = d < lodR, far = d + cell * 1.5 < fade;
          if (!shadow && lod === 0 && !near) continue;
          for (const p of sources) {
            const l = p?.cells.get(kind)?.[i];
            if (!l) continue;
            if (shadow || (lod === 1 && !near && far)) { g.append(l); continue; }
            for (let q = 0; q < l.count; q++) {
              const o = q * 8, dx = l.f[o] - cx, dy = l.f[o + 1] - cy, dz = l.f[o + 2] - cz, dd = dx * dx + dy * dy + dz * dz;
              if (dd > fade * fade || (dd < lodR * lodR) !== (lod === 0)) continue;
              const c = o * 4 + 28;
              g.push(l.f[o], l.f[o + 1], l.f[o + 2], l.f[o + 3], l.f[o + 4], l.f[o + 5], l.f[o + 6], l.u[c], l.u[c + 1], l.u[c + 2], l.u[c + 3]);
            }
          }
        }
        if (g.count) out.push({ draw: this.instanceDraw(setId, `${kind}${lod}`, this.shape(`p:${kind}${lod}`, () => buildPropMesh(kind, lod)), g), kind, fade });
      }
    }
    this.setDraws[setId] = out;
    return out;
  }

  private drawProps(p: Program, list: PropDraw[]): void {
    for (const d of list) { p.f1('uFade', d.fade).f1('uSway', this.set.vegetationQuality > 0 ? TREE_SWAY[d.kind] ?? 0 : 0).f1('uSpin', d.kind === 'rotor' ? 0.9 + this.wx.wind : 0); this.drawInst(d.draw); }
    p.f1('uSway', 0).f1('uSpin', 0);
  }
  private drawInst(d: InstanceDraw): void {
    const gl = this.gl; gl.bindVertexArray(d.vao); gl.drawElementsInstanced(gl.TRIANGLES, d.idx, gl.UNSIGNED_INT, 0, d.count);
    this.calls++; this.inst += d.count; this.tris += (d.idx / 3) * d.count;
  }
  private drawMesh(m: GpuMesh, count: number): void { const gl = this.gl; gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0); this.calls++; this.tris += count / 3; }
  private seen(m: GpuMesh | null | undefined, planes: Float32Array, maxDist: number): m is GpuMesh {
    return !!m && aabbInFrustum(planes, m.min[0], m.min[1], m.min[2], m.max[0], m.max[1], m.max[2]) && distToRect(this.cam[0], this.cam[2], m.min[0], m.min[2], m.max[0], m.max[2]) < maxDist;
  }

  /* ----------------------------- agents ----------------------------- */

  private agents: { draw: InstanceDraw; walk: boolean }[] = [];
  private buildAgents(f: RenderFrame): void {
    this.agents.length = 0;
    const s = this.set, [cx, cy, cz] = this.cam, range = s.drawDistance + Math.max(0, cy - 150) * 1.2, r2 = range * range, lodR = [0, 70, 150][clamp(s.vehicleDetail, 0, 2)] * s.lodDistance;
    const lists = this.agentLists; for (const l of lists.values()) l.clear();
    const list = (k: string): InstanceList => { let l = lists.get(k); if (!l) { l = new InstanceList(32); lists.set(k, l); } return l; };
    const g = this.glow; g.count = 0;
    const night = this.L.night, h = this.height;
    for (let i = 0; i < f.vehicles.length; i++) {
      const v = f.vehicles[i];
      const special = v.kind === 'emergency' || v.kind === 'bus' || v.kind === 'tram' || v.kind === 'metro' || v.kind === 'train';
      if (!special && !keepByDensity(hashString(v.id) % 997, s.trafficVisualDensity)) continue;
      const dx = v.x - cx, dz = v.z - cz, d2 = dx * dx + dz * dz + (v.y - cy) * (v.y - cy); if (d2 > r2 || !Number.isFinite(d2)) continue;
      const size = VEHICLE_SIZE[v.kind] ?? VEHICLE_SIZE.car, ground = h(v.x, v.z), y = Math.abs(v.y - ground) < 1.1 ? ground + 0.16 : v.y;
      const lod = d2 < lodR * lodR ? 0 : 1, c = v.color, flag = v.braking ? 255 : v.nightLights === false && night < 0.3 ? 0 : 120;
      list(`${v.kind}${lod}`).push(v.x, y, v.z, v.heading, (v.width || size[0]) / size[0], (v.height || size[1]) / size[1], (v.length || size[2]) / size[2], c[0], c[1], c[2], flag);
      if (night > 0.2 && v.kind !== 'bike') {
        const sx = Math.sin(v.heading), cz2 = Math.cos(v.heading), L = (v.length || size[2]) / 2, W = (v.width || size[0]) * 0.36;
        for (const q of v.kind === 'motorcycle' ? [0] : [-1, 1]) { this.addGlow(v.x + sx * L + cz2 * W * q, y + 0.7, v.z + cz2 * L - sx * W * q, 0.75, 1, 0.92, 0.72, 0.9 * night); this.addGlow(v.x - sx * L + cz2 * W * q, y + 0.75, v.z - cz2 * L - sx * W * q, v.braking ? 0.8 : 0.5, 1, 0.05, 0.03, (v.braking ? 1.3 : 0.6) * night); }
      }
      if (v.kind === 'emergency') { const on = Math.sin(this.clock * 15) > 0; this.addGlow(v.x, y + 2.6, v.z, 2.6, on ? 1 : 0.05, 0.08, on ? 0.05 : 1, 0.9); }
    }
    for (const [key, l] of lists) if (l.count) { const kind = key.slice(0, -1) as VehicleKind, lod = key.endsWith('0') ? 0 : 1; this.agents.push({ draw: this.instanceDraw(0, `v:${key}`, this.shape(`v:${key}`, () => buildVehicleMesh(kind, lod)), l), walk: false }); }
    const pr = range * 0.45, near = [0, 26, 60][clamp(s.pedestrianDetail, 0, 2)] * s.lodDistance, a = this.gather;
    const cap = [90, 240, 600][clamp(s.pedestrianDetail, 0, 2)];
    for (const lod of [0, 1] as const) {
      a.clear();
      for (let i = 0; i < f.pedestrians.length && i < cap; i++) {
        const p = f.pedestrians[i], d = Math.hypot(p.x - cx, p.y - cy, p.z - cz); if (!(d < pr) || d < near !== (lod === 0)) continue;
        const ground = h(p.x, p.z), y = Math.abs(p.y - ground) < 1.1 ? ground + 0.3 : p.y, t = 0.93 + (hashString(p.id) % 15) / 100;
        a.push(p.x, y, p.z, p.heading, t, t, t, p.color[0], p.color[1], p.color[2], 255);
      }
      if (a.count) this.agents.push({ draw: this.instanceDraw(0, `person${lod}`, this.shape(`person${lod}`, () => buildPersonMesh(lod)), a), walk: true });
    }
  }
  private agentLists = new Map<string, InstanceList>();
  private addGlow(x: number, y: number, z: number, size: number, r: number, g: number, b: number, k: number): void {
    const o = this.glow; if ((o.count + 1) * 8 > o.data.length) { const n = new Float32Array(o.data.length * 2); n.set(o.data); o.data = n; }
    const i = o.count++ * 8, d = o.data; d[i] = x; d[i + 1] = y; d[i + 2] = z; d[i + 3] = size; d[i + 4] = r; d[i + 5] = g; d[i + 6] = b; d[i + 7] = k;
  }

  /* ----------------------------- shadows ---------------------------- */

  private shadowPass(f: RenderFrame): void {
    this.buildAgents(f);
    if (!this.cascades || this.under) return;
    const gl = this.gl, P = this.prog;
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.viewport(0, 0, this.shadowRes, this.shadowRes); gl.colorMask(false, false, false, false);
    gl.activeTexture(gl.TEXTURE0 + UNIT.shadow); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    for (let i = 0; i < this.cascades; i++) {
      if (i === 2 && this.frameNo % 3 && this.shadowReady) continue;
      const M = this.shadowM[i]; frustumPlanes(this.shadowPlanes, M); gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo[i]); gl.clear(gl.DEPTH_BUFFER_BIT); gl.polygonOffset(1.6, 2.5);
      if (P.terrainDepth && i > 0) { P.terrainDepth.use().m4('uPV', M); gl.polygonOffset(4, 8); this.drawTerrain(this.shadowPlanes, false); gl.polygonOffset(1.6, 2.5); }
      if (P.meshDepth) { P.meshDepth.use().m4('uPV', M).f1('uModelOn', 0); for (const m of [...this.chunks.map((c) => c.mesh), ...this.structMeshes]) if (this.seen(m, this.shadowPlanes, 1e9)) this.drawMesh(m, i === 0 ? m.total : m.core); this.drawTowers(P.meshDepth, this.shadowPlanes, i + 1); }
      if (P.roadDepth && i < 2 && this.hasBridges()) { P.roadDepth.use().m4('uPV', M); for (const m of this.roadMeshes) if (m && m.max[1] - m.min[1] > 4 && this.seen(m, this.shadowPlanes, 1e9)) { gl.polygonOffset(3, 6); this.drawMesh(m, m.total); } gl.polygonOffset(1.6, 2.5); }
      if (P.instDepth) { P.instDepth.use().m4('uPV', M).f1('uWalk', 0).f1('uSway', 0).f1('uSpin', 0); this.drawSilhouettes(P.instDepth, i + 1); this.drawProps(P.instDepth, this.gatherProps(i + 1, M, this.shadowPlanes, true)); if (i === 0) { P.instDepth.f1('uFade', 1e6); for (const a of this.agents) { P.instDepth.f1('uWalk', a.walk ? 1 : 0); this.drawInst(a.draw); } } }
    }
    this.shadowReady = true;
    gl.colorMask(true, true, true, true); gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.activeTexture(gl.TEXTURE0 + UNIT.shadow); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.shadowTex);
  }
  private hasBridges(): boolean { return !!this.roads?.geos.some((g) => g.mode === 'deck'); }

  private drawTerrain(planes: Float32Array, apron: boolean): void {
    const gl = this.gl, S0 = WORLD_SIZE / TC; gl.bindVertexArray(this.terrainVao);
    for (const c of this.terrainChunks) {
      const r = this.terrainRange[c.iz * TC + c.ix] ?? [-50, 400], x = c.ix * S0 - HALF_WORLD, z = c.iz * S0 - HALF_WORLD;
      if (!aabbInFrustum(planes, x, r[0], z, x + S0, r[1], z + S0) || distToRect(this.cam[0], this.cam[2], x, z, x + S0, z + S0) > this.viewDist * 1.5) continue;
      gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_INT, c.first * 4); this.calls++; this.tris += c.count / 3;
    }
    if (apron) { gl.drawElements(gl.TRIANGLES, this.apron.count, gl.UNSIGNED_INT, this.apron.first * 4); this.calls++; this.tris += this.apron.count / 3; }
  }

  /* ------------------------------- main ----------------------------- */

  private mainPass(f: RenderFrame): void {
    const gl = this.gl, P = this.prog, main = this.main!, s = this.set, vd = this.viewDist * 1.3, U = this.under;
    gl.bindFramebuffer(gl.FRAMEBUFFER, main.fbo); gl.viewport(0, 0, main.w, main.h); gl.depthMask(true); gl.clearColor(0.01, 0.015, 0.025, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND);
    const ov: [number, number, number, number] = f.overlay === 'none' ? [0, 1, 0, 0] : f.overlay === 'elevation' ? [1, 256 / 257, 0.5 / 257, 0] : [1, 1, 0, f.overlay === 'traffic' ? 1 : 0];
    const road = (m: GpuMesh | null): void => { if (P.road && this.seen(m, this.planes, vd)) this.drawMesh(m, m.total); };

    // tunnels are always solid; the world fades over them in underground view
    gl.disable(gl.CULL_FACE);
    const tunnels = (pick: (level: number) => boolean): void => {
      if (P.road) { P.road.use().m4('uPV', this.vp).f4('uOverlay', ...ov); this.tunnelMeshes.forEach((m, i) => { if (pick(i + 1)) road(m); }); }
      if (P.mesh) { P.mesh.use().m4('uPV', this.vp).f4('uOverlay', 0, 1, 0, 0).f4('uGhost', 0, 0, 0, 0).f1('uModelOn', 0).f1('uSlot', 0); gl.enable(gl.CULL_FACE); this.interiorMeshes.forEach((m, i) => { if (pick(i + 1) && this.seen(m, this.planes, vd)) this.drawMesh(m, m.total); }); gl.disable(gl.CULL_FACE); }
    };
    const only = this.level;
    tunnels((l) => only === null || l === only);
    if (U) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      if (only !== null) { this.setSceneAlpha(0.22); tunnels((l) => l !== only); }
      this.setSceneAlpha(0.26);
    }

    const structures = (): void => {
      if (!P.mesh) return;
      if (U) this.setSceneAlpha(0.13);
      gl.enable(gl.CULL_FACE); P.mesh.use().m4('uPV', this.vp).f4('uOverlay', ...ov).f4('uGhost', 0, 0, 0, 0).f1('uModelOn', 0).f1('uSlot', 0);
      const lod = [220, 420, 720][clamp(s.buildingDetail, 0, 2)] * s.lodDistance;
      for (const m of [...this.chunks.map((c) => c.mesh), ...this.structMeshes]) if (this.seen(m, this.planes, vd)) {
        const d = distToRect(this.cam[0], this.cam[2], m.min[0], m.min[2], m.max[0], m.max[2]); this.drawMesh(m, Math.hypot(d, Math.max(0, this.cam[1] - m.max[1])) < lod ? m.total : m.core);
      }
      this.drawTowers(P.mesh, this.planes, -1);
    };
    const props = (): void => {
      if (!P.inst) return;
      gl.disable(gl.CULL_FACE); P.inst.use().m4('uPV', this.vp).f4('uOverlay', ...ov).f4('uGhost', 0, 0, 0, 0).f1('uWalk', 0).f1('uSway', 0).f1('uSpin', 0);
      this.drawSilhouettes(P.inst, 0); this.drawProps(P.inst, this.gatherProps(0, this.vp, this.planes, false)); P.inst.f1('uFade', 1e6);
      for (const a of this.agents) { P.inst.f1('uWalk', a.walk ? 1 : 0); this.drawInst(a.draw); }
    };
    const ground = (): void => {
      gl.disable(gl.CULL_FACE);
      if (P.road) { P.road.use().m4('uPV', this.vp).f4('uOverlay', ...ov); for (const m of this.roadMeshes) road(m); }
      if (P.terrain) { P.terrain.use().m4('uPV', this.vp).f4('uOverlay', ...ov).f1('uZoneTint', f.overlay !== 'none' ? 0.03 : f.preview?.length ? 0.2 : 0.055); this.drawTerrain(this.planes, true); }
    };
    // front-to-back-ish: tall geometry first saves terrain shading
    if (U) { ground(); structures(); } else { structures(); props(); ground(); this.drawGrass(ov); }
    if (U) { this.setSceneAlpha(1); gl.disable(gl.BLEND); }

    if (P.sky) { gl.disable(gl.CULL_FACE); gl.depthFunc(gl.LEQUAL); gl.depthMask(false); P.sky.use(); gl.bindVertexArray(this.emptyVao); if (U) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ZERO); gl.disable(gl.BLEND); } gl.drawArrays(gl.TRIANGLES, 0, 3); this.calls++; }

    this.drawWater(ov);
    this.drawTranslucent(f);
  }

  private drawGrass(ov: [number, number, number, number]): void {
    const s = this.set, p = this.prog.grass, gl = this.gl, alt = this.cam[1] - this.height(this.cam[0], this.cam[2]);
    if (!p || s.grassDensity <= 0.01 || s.vegetationQuality <= 0 || alt > 110) return;
    const n = [0, 128, 200][clamp(s.vegetationQuality, 0, 2)], sp = 0.62 / Math.sqrt(clamp(s.grassDensity, 0.1, 1)), r = (n * sp) / 2;
    gl.disable(gl.CULL_FACE); p.use().m4('uPV', this.vp).f4('uOverlay', ...ov).f4('uGrass', n, sp, r, 0.5 + 0.5 * s.grassDensity);
    gl.bindVertexArray(this.grassVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, this.grassIdx, n * n); this.calls++; this.inst += n * n; this.tris += (n * n * this.grassIdx) / 3;
  }

  private drawWater(ov: [number, number, number, number]): void {
    const gl = this.gl, p = this.prog.water, main = this.main!, level = this.u[96 + 7 * 4 + 3];
    if (!p || this.minHeight > level + 0.3) return;
    const ssr = !!this.resolve && this.set.reflectionQuality > 0 && !this.under;
    if (ssr) { this.blit(main, this.resolve!, true); gl.activeTexture(gl.TEXTURE0 + UNIT.sceneColor); gl.bindTexture(gl.TEXTURE_2D, this.resolve!.color); gl.activeTexture(gl.TEXTURE0 + UNIT.sceneDepth); gl.bindTexture(gl.TEXTURE_2D, this.resolve!.depth); gl.bindFramebuffer(gl.FRAMEBUFFER, main.fbo); }
    if (this.under) this.setSceneAlpha(0.4);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(!this.under); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.CULL_FACE);
    p.use().m4('uPV', this.vp).f4('uOverlay', ...ov).f2('uRes', main.w, main.h).f1('uSSR', ssr ? 1 : 0); gl.bindVertexArray(this.waterVao); gl.drawElements(gl.TRIANGLES, this.waterCount, gl.UNSIGNED_SHORT, 0); this.calls++; this.tris += this.waterCount / 3;
    if (this.under) this.setSceneAlpha(1);
    gl.activeTexture(gl.TEXTURE0 + UNIT.sceneColor); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0 + UNIT.sceneDepth); gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private blit(from: Target, to: Target, depth: boolean): void {
    const gl = this.gl; gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.fbo);
    gl.blitFramebuffer(0, 0, from.w, from.h, 0, 0, to.w, to.h, gl.COLOR_BUFFER_BIT | (depth ? gl.DEPTH_BUFFER_BIT : 0), gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /* ------------------------ translucent layers ---------------------- */

  private drawTranslucent(f: RenderFrame): void {
    const gl = this.gl, P = this.prog; gl.bindFramebuffer(gl.FRAMEBUFFER, this.main!.fbo); gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.CULL_FACE);
    if (P.smoke && this.smokeB.count && !this.under && this.set.renderQuality > 0) { gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); P.smoke.use().m4('uPV', this.vp); gl.bindVertexArray(this.smokeB.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.smokeB.count * 10); this.calls++; this.inst += this.smokeB.count * 10; }

    // ghosts, then flat previews and selection outlines
    const b = this.flat; b.clear();
    this.collectOutlines(f, b);
    for (const p of f.preview ?? []) this.preview(p, b);
    if (P.flat && b.count && this.dyn) {
      const gain = 0.85 / this.L.exposure; gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); P.flat.use().m4('uPV', this.vp); gl.bindVertexArray(this.dyn.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.dyn.vbo); gl.bufferData(gl.ARRAY_BUFFER, b.f.subarray(0, b.count * 7), gl.STREAM_DRAW);
      P.flat.f2('uGain', gain, 1); gl.drawArrays(gl.TRIANGLES, 0, b.count); gl.depthFunc(gl.GREATER); P.flat.f2('uGain', gain, 0.32); gl.drawArrays(gl.TRIANGLES, 0, b.count); gl.depthFunc(gl.LEQUAL); this.calls += 2;
    }

    // light sprites
    const night = this.L.night, g = this.glow;
    if (P.glow && night > 0.05 && !this.under) {
      const r = this.set.drawDistance * 1.4 + 300, [cx, , cz] = this.cam, k = night * 0.75; for (const l of this.lights) { const dx = l.x - cx, dz = l.z - cz; if (dx * dx + dz * dz < r * r) this.addGlow(l.x, l.y, l.z, l.size, l.color[0] / 255, (l.color[1] / 255) ** 1.6, (l.color[2] / 255) ** 1.8, l.strength * k); }
    }
    if (P.glow && g.count && !this.under) { gl.blendFunc(gl.ONE, gl.ONE); const pf = this.proj; P.glow.use().m4('uPV', this.vp).f2('uAspect', pf[0], pf[5]); gl.bindVertexArray(g.vao); gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo); gl.bufferData(gl.ARRAY_BUFFER, g.data.subarray(0, g.count * 8), gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.count); this.calls++; this.inst += g.count; }

    if (P.rain && this.wx.precip > 0.04 && !this.under) {
      const snow = f.weather.kind === 'snow', n = Math.round([1200, 3500, 7000][clamp(this.set.renderQuality, 0, 2)] * clamp(this.wx.precip * 1.2, 0.2, 1)); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      P.rain.use().m4('uPV', this.vp).f4('uRain', snow ? 46 : 54, 1.5, snow ? 2.2 : 26, snow ? 1 : 0); gl.bindVertexArray(this.emptyVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); this.calls++; this.inst += n;
    }
    gl.depthMask(true); gl.disable(gl.BLEND);
  }

  private rectPoints(x: number, z: number, w: number, d: number, rot: number): Vec2[] {
    const c = Math.cos(rot), s = Math.sin(rot); return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([a, b]) => ({ x: x + a * c + b * s, z: z - a * s + b * c }));
  }

  private collectOutlines(f: RenderFrame, b: FlatBatch): void {
    const st = this.state!, sel = f.selection, pulse = 0.65 + 0.35 * Math.sin(this.clock * 4), amber: Rgba = [255, 190, 60, 0.9 * pulse], px = clamp(Math.hypot(this.cam[0] - this.tgt[0], this.cam[1] - this.tgt[1], this.cam[2] - this.tgt[2]) * 0.0032, 0.35, 9);
    if (f.overlay !== 'none' || sel?.districtId) for (const d of st.districts) { const on = d.id === sel?.districtId; if (!on && f.overlay === 'none') continue; b.line(d.points, px * (on ? 2.2 : 1.3), [...d.color, on ? 0.95 : 0.55], 0.8, 0, true); if (on) { b.polygon(d.points, [...d.color, 0.16], 0.5); b.curtain(d.points, 26, [...d.color, 0.4], true); } }
    if (sel?.buildingId) { const q = st.buildings.find((v) => v.id === sel.buildingId); if (q) { const p = this.rectPoints(q.x, q.z, q.width + 2, q.depth + 2, q.rotation); b.line(p, Math.max(0.6, px * 1.3), amber, 0.7, 0, true); b.curtain(p, 5, [255, 190, 60, 0.35 * pulse], true); } }
    if (sel?.roadId) { const q = st.roads.find((v) => v.id === sel.roadId); if (q && (q.elevation ?? 'ground') === 'ground') { const w = roadHalfWidth(q) + 0.6; for (const s of [-1, 1]) b.line(this.offset(q.points, !!q.closed, s * w), Math.max(0.5, px), amber, 0.6); } }
    if (sel?.decorationId) { const q = st.decorations.find((v) => v.id === sel.decorationId); if (q) b.ring(q.x, q.z, 3 * (q.scale || 1), 3.6 * (q.scale || 1) + px * 0.5, amber); }
    const routes = f.overlay === 'transport' ? st.transport.routes : st.transport.routes.filter((r) => r.id === sel?.routeId);
    if (routes.length || f.overlay === 'transport' || sel?.stopId) {
      const at = new Map(st.transport.stops.map((s) => [s.id, s]));
      routes.forEach((r, i) => { const pts = r.stopIds.map((id) => at.get(id)).filter((s): s is NonNullable<typeof s> => !!s), on = r.id === sel?.routeId; if (pts.length > 1) b.line(pts, px * (on ? 3 : 1.9), [...r.color, r.active ? 0.9 : 0.4], 2 + i * 0.35, r.active ? 0 : 12); });
      for (const s of st.transport.stops) if (f.overlay === 'transport' || s.id === sel?.stopId || routes.some((r) => r.stopIds.includes(s.id))) { const on = s.id === sel?.stopId; b.ring(s.x, s.z, px * 1.3, px * (on ? 3.6 : 2.6), on ? amber : [250, 252, 255, 0.95], 3.4); }
    }
    if (f.hover && !f.preview?.length && f.overlay === 'none') b.ring(f.hover.x, f.hover.z, px * 0.9, px * 1.25, [255, 255, 255, 0.28], 0.4);
  }

  private offset(pts: Vec2[], closed: boolean, d: number): Vec2[] {
    const s = sampleSpline(pts, closed, 7); return s.map((p, i) => { const a = s[Math.max(0, i - 1)], c = s[Math.min(s.length - 1, i + 1)], l = Math.hypot(c.x - a.x, c.z - a.z) || 1; return { x: p.x - ((c.z - a.z) / l) * d, z: p.z + ((c.x - a.x) / l) * d }; });
  }

  private preview(p: ToolPreview, b: FlatBatch): void {
    const px = clamp(Math.hypot(this.cam[0] - this.tgt[0], this.cam[1] - this.tgt[1], this.cam[2] - this.tgt[2]) * 0.0032, 0.3, 8), ok: RGB = [88, 226, 150], bad: RGB = [255, 84, 76];
    switch (p.kind) {
      case 'road': {
        if (p.points.length < 1) return;
        const c: RGB = p.valid ? p.color ?? ok : bad;
        for (const q of p.points) b.ring(q.x, q.z, px * 0.8, px * 2, [...c, 0.95], 1);
        if (p.points.length < 2) return;
        if (this.previewDeck(p, b, c, px)) return;
        const w = roadHalfWidth({ typeId: p.roadTypeId }), lift = p.elevation === 'bridge' ? Math.max(1.2, p.heightOffset ?? 9) : 0.55, mid = sampleSpline(p.points, !!p.closed, 7);
        b.line(mid, w * 2, [...c, 0.36], lift); for (const s of [-1, 1]) b.line(this.offset(p.points, !!p.closed, s * w), Math.max(0.35, px * 0.8), [...c, 0.95], lift + 0.05); b.line(mid, Math.max(0.25, px * 0.5), [255, 255, 255, 0.85], lift + 0.1, 6);
        if (p.elevation === 'bridge') for (let i = 0; i < mid.length; i += 4) b.box(mid[i].x, this.height(mid[i].x, mid[i].z), mid[i].z, 1.4, lift, 1.4, 0, [...c, 0.4]);
        if (p.elevation === 'tunnel') b.line(mid, w * 1.4, [90, 150, 255, 0.4], 0.7, 9);
        break;
      }
      case 'circle': b.ring(p.x, p.z, p.innerRadius ?? 0, p.radius, [...p.color, 0.2], 0.6, p.y); b.ring(p.x, p.z, Math.max(0, p.radius - Math.max(0.4, px * 1.1)), p.radius, [...p.color, 0.95], 0.7, p.y); break;
      case 'polygon': {
        const c: RGB = p.valid === false ? bad : p.color; if (p.points.length > 2) b.polygon(p.points, [...c, 0.24], 0.5); if (p.points.length > 1) { b.line(p.points, Math.max(0.5, px * 1.4), [...c, 0.95], 0.8, 0, p.closed); b.curtain(p.points, 14, [...c, 0.35], p.closed); } for (const q of p.points) b.ring(q.x, q.z, 0, px * 1.8, [255, 255, 255, 0.95], 1); break;
      }
      case 'line': if (p.points.length > 1) b.line(p.points, Math.max(0.6, px * 1.6), [...p.color, 0.95], 1.4, p.dashed ? Math.max(5, px * 5) : 0); for (const q of p.points) b.ring(q.x, q.z, px * 0.7, px * 1.9, [...p.color, 0.95], 1.5); break;
      case 'box': { const sky = (p as typeof p & { skyscraper?: SkyscraperSpec }).skyscraper; if (sky && this.towerGhost(p, sky, b, p.valid ? ok : bad, px)) break; const c = p.valid ? ok : bad, f = this.footing(p.x, p.z, p.width, p.depth, p.rotation), r = this.rectPoints(p.x, p.z, p.width, p.depth, p.rotation); b.box(p.x, f.y, p.z, p.width * 0.9, Math.max(1, p.height), p.depth * 0.9, p.rotation, [...(p.valid ? p.color : bad), 0.36]); b.polygon(r, [...c, 0.3], 0.5); b.line(r, Math.max(0.5, px), [...c, 0.95], 0.75, 0, true); this.frontArrow(b, p.x, p.z, p.depth, p.rotation, c, px); break; }
      case 'model': this.modelGhost(p, b, p.valid ? ok : bad, px); break;
    }
  }
  /** Engineered alignments (bridges, tunnels, custom elevations) show their true vertical profile with supports. */
  private previewDeck(p: Extract<ToolPreview, { kind: 'road' }>, b: FlatBatch, c: RGB, px: number): boolean {
    const x = p as typeof p & Partial<Pick<Road, 'structure' | 'elevations'>>; if ((p.elevation ?? 'ground') === 'ground' && !x.structure && !x.elevations) return false;
    const tunnel = p.elevation === 'tunnel' || x.structure?.kind === 'tunnel', S = sampleRoadPath({ points: p.points, closed: p.closed, elevation: p.elevation, heightOffset: p.heightOffset, structure: x.structure, elevations: x.elevations }, this.height, 6), w = roadHalfWidth({ typeId: p.roadTypeId }); if (S.length < 2) return false;
    const col: RGB = tunnel && p.valid ? [90, 160, 255] : c, quad = (i: number, l0: number, l1: number, up: number, k: Rgba): void => { const a = S[i], q = S[i + 1], v = (s: typeof a, l: number): void => b.v(s.x + s.nx * l, s.y + up, s.z + s.nz * l, k); v(a, l0); v(q, l0); v(a, l1); v(a, l1); v(q, l0); v(q, l1); };
    const gap = x.structure?.kind === 'bridge' ? x.structure.pierSpacing : x.structure?.kind === 'elevated' ? x.structure.pillarSpacing : 30, edge = Math.max(0.35, px * 0.8); let next = gap;
    for (let i = 0; i < S.length - 1; i++) {
      quad(i, -w, w, 0.1, [...col, 0.4]); for (const e of [-1, 1]) quad(i, e * w - edge / 2, e * w + edge / 2, 0.15, [...col, 0.95]); if (i % 3 < 2) quad(i, -px * 0.25 - 0.1, px * 0.25 + 0.1, 0.2, [255, 255, 255, 0.85]);
      const q = S[i], g = this.height(q.x, q.z); if (!tunnel && q.s >= next) { next += gap; if (q.y - g > 2) b.box(q.x, g, q.z, 1.8, q.y - g, 1.8, Math.atan2(q.tx, q.tz), [...col, 0.45]); }
    }
    return true;
  }
  private frontArrow(b: FlatBatch, x: number, z: number, depth: number, rot: number, c: RGB, px: number): void {
    const s = Math.sin(rot), k = Math.cos(rot), d = depth / 2 + 2, w = Math.max(2, px * 3), P = (l: number, o: number): number[] => { const wx = x + s * l + k * o, wz = z + k * l - s * o; return [wx, this.height(wx, wz) + 0.9, wz]; }; const col: Rgba = [...c, 0.95];
    for (const q of [P(d, -w), P(d, w), P(d + w * 1.4, 0)]) b.v(q[0], q[1], q[2], col);
  }
  private towerGhost(p: Extract<ToolPreview, { kind: 'box' }>, raw: SkyscraperSpec, b: FlatBatch, c: RGB, px: number): boolean {
    const m = this.prog.mesh, spec = sanitizeSpec(raw), o = { foundation: 1, progress: 1, seed: 1, detail: 0 }, key = `s:${towerKey(spec, o)}`; if (!m) return false;
    let g = this.ghosts.get(key);
    if (!g) {
      for (const [k, old] of this.ghosts) if (k.startsWith('s:')) { this.freeMesh(old); this.ghosts.delete(k); }
      const s = this.scratch.reset(); for (const step of buildTower(s, spec, o)) void step;
      const mesh = this.upload(s, false); if (!mesh) return false; g = mesh; this.ghosts.set(key, g);
    }
    this.drawGhost(g, p.x, this.footing(p.x, p.z, p.width, p.depth, p.rotation).y, p.z, p.rotation, 1, c);
    const r = this.rectPoints(p.x, p.z, p.width, p.depth, p.rotation); b.line(r, Math.max(0.5, px), [...c, 0.95], 0.75, 0, true); this.frontArrow(b, p.x, p.z, p.depth, p.rotation, c, px);
    return true;
  }
  private drawGhost(g: GpuMesh, x: number, y: number, z: number, rot: number, scale: number, c: RGB): void {
    const gl = this.gl, m = this.prog.mesh; if (!m) return;
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(true); gl.enable(gl.CULL_FACE); m.use().m4('uPV', this.vp).f4('uOverlay', 0, 1, 0, 0).f4('uGhost', (c[0] / 255) ** 2, (c[1] / 255) ** 2, (c[2] / 255) ** 2, 0.72).f1('uModelOn', 1).f1('uSlot', 0).f1('uModelScale', scale).f4('uModel', x, y, z, rot);
    this.drawMesh(g, g.total); m.f1('uModelOn', 0).f4('uGhost', 0, 0, 0, 0); gl.depthMask(false); gl.disable(gl.CULL_FACE);
  }
  private modelGhost(p: Extract<ToolPreview, { kind: 'model' }>, b: FlatBatch, c: RGB, px: number): void {
    const key = p.templateId ? `t:${p.templateId}` : `d:${p.decorationKind}`, t = p.templateId ? getBuildingTemplate(p.templateId) : undefined;
    let g = this.ghosts.get(key);
    if (!g) {
      const s = this.scratch.reset();
      if (t) buildBuilding(s, { building: ghostBuilding(t), template: t, baseY: 0, foundation: 0.5, detail: Math.min(1, this.set.buildingDetail), seed: 7 }, emptySinks(), 0);
      const mesh = t ? this.upload(s, false) : p.decorationKind ? this.upload(buildPropMesh(DECORATION_PROP[p.decorationKind], 0), false) : null;
      if (!mesh) return;
      g = mesh; this.ghosts.set(key, g);
    }
    const scale = t ? 1 : (p.scale ?? 1) * (p.decorationKind?.startsWith('tree') ? 0.75 : 1), y = t ? this.footing(p.x, p.z, t.width, t.depth, p.rotation).y : this.height(p.x, p.z);
    this.drawGhost(g, p.x, y, p.z, p.rotation, scale, c);
    if (t) { const r = this.rectPoints(p.x, p.z, t.width, t.depth, p.rotation); b.line(r, Math.max(0.5, px), [...c, 0.95], 0.75, 0, true); this.frontArrow(b, p.x, p.z, t.depth, p.rotation, c, px); } else b.ring(p.x, p.z, 2 * scale, 2 * scale + Math.max(0.3, px * 0.7), [...c, 0.95]);
  }

  /* ------------------------------- post ----------------------------- */

  private full(p: Program, t: Target | null): Program {
    const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null); gl.viewport(0, 0, t ? t.w : this.canvas.width, t ? t.h : this.canvas.height); gl.bindVertexArray(this.emptyVao); this.calls++; return p.use();
  }

  private postPass(f: RenderFrame): void {
    const gl = this.gl, P = this.prog, s = this.set, main = this.main!; let src = main;
    if (main.buffers.length && this.resolve) { this.blit(main, this.resolve, true); src = this.resolve; }
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); const tri = (): void => gl.drawArrays(gl.TRIANGLES, 0, 3), bind = (u: number, t: WebGLTexture | null): void => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); };
    bind(UNIT.sceneDepth, src.depth); const ao = !!(this.ao && P.ssao && s.ambientOcclusion && !this.under);
    if (ao) { this.full(P.ssao!, this.ao).f2('uRes', this.ao!.w, this.ao!.h); tri(); }
    const bloom = s.postProcessing && !!P.down && !!P.up && this.bloom.length > 2;
    if (bloom) {
      const B = this.bloom; let from: Target = src;
      B.forEach((t, i) => { bind(UNIT.extra, null); this.full(P.down!, t).f4('uP', 0.5 / from.w * 1.6, 0.5 / from.h * 1.6, i === 0 ? lerp(1.5, 0.75, this.L.night) : 0, 0); bind(UNIT.extra, from.color); tri(); from = t; });
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let i = B.length - 1; i > 0; i--) { this.full(P.up!, B[i - 1]).f4('uP', 1 / B[i].w, 1 / B[i].h, 0, 0.85); bind(UNIT.extra, B[i].color); tri(); } gl.disable(gl.BLEND);
    }
    const c = P.composite; if (!c || !this.ldr) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); return; }
    const vol = s.volumetricEffects && this.L.trueSun[1] > 0.01 && this.wx.cloud < 0.75 ? 0.5 * (1 - this.wx.cloud) : 0, focus = Math.max(4, Math.hypot(this.cam[0] - this.tgt[0], this.cam[1] - this.tgt[1], this.cam[2] - this.tgt[2]));
    bind(UNIT.extra, null); this.full(c, this.ldr).f4('uFx', ao ? 0.85 : 0, bloom ? 0.085 : 0, vol, this.L.exposure).f4('uFx2', s.motionBlur ? 0.55 : 0, s.depthOfField ? 1 : 0, s.postProcessing ? 1 : 0, f.camera.mode === 'first_person' ? 14 : focus).m4('uPrevVP', this.frameNo > 2 ? this.prevVp : this.vp).f2('uRes', src.w, src.h);
    bind(UNIT.sceneColor, src.color); if (bloom) bind(UNIT.extra, this.bloom[0].color); if (ao) bind(UNIT.ao, this.ao!.color); tri();
    bind(UNIT.sceneColor, null); bind(UNIT.sceneDepth, null);
    if (P.fxaa) { this.full(P.fxaa, null).f2('uRes', this.ldr.w, this.ldr.h).f1('uOn', s.antiAliasing === 'fxaa' ? 1 : 0).f1('uSharp', this.ldr.w < this.canvas.width * 0.98 ? 0.8 : 0); bind(UNIT.extra, this.ldr.color); tri(); bind(UNIT.extra, null); } else { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.ldr.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); gl.blitFramebuffer(0, 0, this.ldr.w, this.ldr.h, 0, 0, this.canvas.width, this.canvas.height, gl.COLOR_BUFFER_BIT, gl.LINEAR); }
    gl.bindVertexArray(null);
  }

  /* ================================================================ */
  /* Queries                                                           */
  /* ================================================================ */

  screenToTerrain(sx: number, sy: number): { x: number; z: number; y: number } | null {
    if (!this.state) return null;
    const v = this.v4, nx = (sx / this.css[0]) * 2 - 1, ny = 1 - (sy / this.css[1]) * 2; transformPoint(v, this.inv, nx, ny, 0.5);
    const [ox, oy, oz] = this.cam; let dx = v[0] / v[3] - ox, dy = v[1] / v[3] - oy, dz = v[2] / v[3] - oz; const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    return raycastHeight(this.height, ox, oy, oz, dx, dy, dz);
  }
  worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = this.v4; transformPoint(v, this.vp, x, y, z); if (v[3] <= 1e-6) return { x: -1, y: -1, visible: false };
    const nx = v[0] / v[3], ny = v[1] / v[3]; return { x: (nx * 0.5 + 0.5) * this.css[0], y: (0.5 - ny * 0.5) * this.css[1], visible: Math.abs(nx) <= 1 && Math.abs(ny) <= 1 };
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost); this.canvas.removeEventListener('webglcontextrestored', this.onRestored); this.overlayEl?.remove(); this.overlayEl = null; this.ready = false; this.state = null;
    const gl = this.gl; if (gl) { for (const p of Object.values(this.prog)) gl.deleteProgram(p.handle); for (const t of Object.values(this.tex)) gl.deleteTexture(t); for (const t of [this.main, this.resolve, this.ao, this.ldr, ...this.bloom]) deleteTarget(gl, t); for (const c of this.chunks) this.freeMesh(c.mesh); gl.getExtension('WEBGL_lose_context')?.loseContext(); }
  }
}

/** March a ray against a heightfield, then refine by bisection. */
export function raycastHeight(h: HeightAt, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max = 12000): { x: number; y: number; z: number } | null {
  let t = 0, prev = 0, step = 2;
  while (t < max) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t, gap = y - h(x, z);
    if (gap <= 0) {
      let a = prev, b = t; for (let i = 0; i < 18; i++) { const m = (a + b) / 2; if (oy + dy * m - h(ox + dx * m, oz + dz * m) > 0) a = m; else b = m; }
      const px = ox + dx * b, pz = oz + dz * b; return Math.abs(px) <= HALF_WORLD && Math.abs(pz) <= HALF_WORLD ? { x: px, y: h(px, pz), z: pz } : null;
    }
    prev = t; step = clamp(gap * 0.4, 1.5, 60); t += step; if (dy >= 0 && y > 500) return null;
  }
  return null;
}

function ghostBuilding(t: NonNullable<ReturnType<typeof getBuildingTemplate>>): Building {
  return { id: 'ghost', templateId: t.id, name: t.name, x: 0, z: 0, rotation: 0, width: t.width, depth: t.depth, height: t.height, floors: t.floors, style: t.style, palette: t.palette, zone: t.zone, status: 'active', constructionProgress: 1, constructionDays: 0, constructionCost: 0, level: 1, variant: 0, modules: [], occupancy: 0, jobsFilled: 0, revenue: 0, expenses: 0, profit: 0, powered: true, watered: true, roadConnected: true, landValue: 50, createdAtMinute: 0 };
}

export async function createRenderer(canvas: HTMLCanvasElement): Promise<RendererApi> { return new MetropolisRenderer(canvas); }
void FIELD_RES;
