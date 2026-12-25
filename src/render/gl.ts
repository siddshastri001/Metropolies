/** Thin WebGL2 helpers: programs, textures, render targets. */

export type GL = WebGL2RenderingContext;

/** Fixed texture units shared by every program. */
export const UNIT = {
  noise: 0, height: 1, ground: 2, shadow: 3, splatA: 4, splatB: 5, zone: 6, field: 7, ramp: 8,
  building: 9, road: 10, sceneColor: 11, sceneDepth: 12, normal: 13, extra: 14, ao: 15,
} as const;

const SAMPLERS: Record<string, number> = {
  uNoise: UNIT.noise, uHeight: UNIT.height, uGround: UNIT.ground, uShadow: UNIT.shadow, uSplatA: UNIT.splatA,
  uSplatB: UNIT.splatB, uZone: UNIT.zone, uField: UNIT.field, uRamp: UNIT.ramp, uBuildingTex: UNIT.building,
  uRoadTex: UNIT.road, uSceneColor: UNIT.sceneColor, uSceneDepth: UNIT.sceneDepth, uTNormal: UNIT.normal, uExtra: UNIT.extra,
  uBloom: UNIT.extra, uAO: UNIT.ao,
};

export class Program {
  private locs = new Map<string, WebGLUniformLocation | null>();
  constructor(private gl: GL, readonly handle: WebGLProgram, readonly name: string) {}
  loc(n: string): WebGLUniformLocation | null {
    let l = this.locs.get(n);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, n);
      this.locs.set(n, l);
    }
    return l;
  }
  use(): this { this.gl.useProgram(this.handle); return this; }
  f1(n: string, a: number): this { this.gl.uniform1f(this.loc(n), a); return this; }
  i1(n: string, a: number): this { this.gl.uniform1i(this.loc(n), a); return this; }
  f2(n: string, a: number, b: number): this { this.gl.uniform2f(this.loc(n), a, b); return this; }
  f3(n: string, a: number, b: number, c: number): this { this.gl.uniform3f(this.loc(n), a, b, c); return this; }
  f4(n: string, a: number, b: number, c: number, d: number): this { this.gl.uniform4f(this.loc(n), a, b, c, d); return this; }
  m4(n: string, m: Float32Array): this { this.gl.uniformMatrix4fv(this.loc(n), false, m); return this; }
}

function compile(gl: GL, type: number, src: string, name: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(s) ?? '';
    const m = /ERROR: \d+:(\d+)/.exec(log);
    const line = m ? Number(m[1]) : 0;
    const ctx = src.split('\n').slice(Math.max(0, line - 3), line + 2).join('\n');
    console.error(`[metropolis/render] ${name} ${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader failed:\n${log}\n${ctx}`);
    gl.deleteShader(s);
    return null;
  }
  return s;
}

/** Compile + link. Returns null after logging when it fails, so callers can skip the feature. */
export function createProgram(gl: GL, name: string, vs: string, fs: string): Program | null {
  const v = compile(gl, gl.VERTEX_SHADER, vs, name);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs, name);
  if (!v || !f) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    console.error(`[metropolis/render] ${name} link failed: ${gl.getProgramInfoLog(p) ?? ''}`);
    gl.deleteProgram(p);
    return null;
  }
  const prog = new Program(gl, p, name);
  gl.useProgram(p);
  for (const k in SAMPLERS) {
    const l = gl.getUniformLocation(p, k);
    if (l) gl.uniform1i(l, SAMPLERS[k]);
  }
  const block = gl.getUniformBlockIndex(p, 'Frame');
  if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, block, 0);
  return prog;
}

export interface TexOpts {
  internal: number; format: number; type: number;
  w: number; h: number;
  data?: ArrayBufferView | null;
  filter?: number; min?: number; wrap?: number; mip?: boolean;
}

export function createTexture(gl: GL, o: TexOpts): WebGLTexture {
  const t = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, o.internal, o.w, o.h, 0, o.format, o.type, o.data ?? null);
  const f = o.filter ?? gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.min ?? f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, o.wrap ?? gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, o.wrap ?? gl.CLAMP_TO_EDGE);
  if (o.mip) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}

export interface Target {
  fbo: WebGLFramebuffer;
  color: WebGLTexture | null;
  depth: WebGLTexture | null;
  buffers: WebGLRenderbuffer[];
  w: number;
  h: number;
}

export function createTarget(
  gl: GL, w: number, h: number,
  opts: { hdr: boolean; depth?: boolean; samples?: number; linear?: boolean },
): Target | null {
  const fbo = gl.createFramebuffer() as WebGLFramebuffer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const t: Target = { fbo, color: null, depth: null, buffers: [], w, h };
  const internal = opts.hdr ? gl.RGBA16F : gl.RGBA8;
  if (opts.samples) {
    const rb = gl.createRenderbuffer() as WebGLRenderbuffer;
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, opts.samples, internal, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    const db = gl.createRenderbuffer() as WebGLRenderbuffer;
    gl.bindRenderbuffer(gl.RENDERBUFFER, db);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, opts.samples, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, db);
    t.buffers.push(rb, db);
  } else {
    gl.activeTexture(gl.TEXTURE0 + UNIT.extra);
    t.color = createTexture(gl, {
      internal, format: gl.RGBA, type: opts.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, w, h, filter: gl.LINEAR,
    });
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.color, 0);
    if (opts.depth) {
      t.depth = createTexture(gl, {
        internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, w, h, filter: gl.NEAREST,
      });
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t.depth, 0);
    }
  }
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) {
    deleteTarget(gl, t);
    return null;
  }
  return t;
}

export function deleteTarget(gl: GL, t: Target | null): void {
  if (!t) return;
  gl.deleteFramebuffer(t.fbo);
  if (t.color) gl.deleteTexture(t.color);
  if (t.depth) gl.deleteTexture(t.depth);
  for (const b of t.buffers) gl.deleteRenderbuffer(b);
}
