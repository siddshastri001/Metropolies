/** GLSL sources. Every program shares COMMON (frame uniforms, sky, lighting, fog). */

export interface ShaderOptions {
  /** 0..2 overall shader tier. */
  quality: number;
  /** 0 = no shadow map, 1 = 4-tap, 2 = 9-tap. */
  shadows: number;
  /** HDR target available. */
  hdr: boolean;
  /** 0..2 */
  water: number;
  /** 0..2 */
  reflections: number;
  /** 0..2 */
  lighting: number;
}

export function defines(o: ShaderOptions, extra = ''): string {
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArrayShadow;
#define QUALITY ${o.quality}
#define SHADOWS ${o.shadows}
#define WATERQ ${o.water}
#define REFLECT ${o.reflections}
#define LIGHTQ ${o.lighting}
#define OUT_SCALE ${o.hdr ? '1.0' : '0.25'}
${extra}
`;
}

export const FRAME_BLOCK = `
layout(std140) uniform Frame {
  mat4 uVP; mat4 uInvVP; mat4 uView; mat4 uShadowM[3];
  vec4 uCam;      // xyz, time seconds
  vec4 uSunDir;   // xyz light direction (sun or moon), w day factor
  vec4 uSunCol;   // rgb, w night factor
  vec4 uAmbSky;   // rgb, w wetness
  vec4 uAmbGnd;   // rgb, w snow cover
  vec4 uZenith;   // rgb, w cloud cover
  vec4 uHorizon;  // rgb, w storm darkness
  vec4 uFog;      // x view distance, y weather density, z overlay strength, w water level
  vec4 uWind;     // xy dir, z strength, w lightning flash
  vec4 uShadowP;  // x cascade count, y texel, z strength, w pulse
  vec4 uMisc;     // x lamp strength, y scene alpha, z glow, w underground view
  vec4 uTrueSun;  // xyz real sun direction, w moon phase brightness
  vec4 uSunGlow;  // rgb glow tint, w unused
};
`;

const COMMON = FRAME_BLOCK + `
const float PI = 3.14159265;
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 corridorTint(int c){ return c == 1 || c == 7 ? vec3(1., .42, .10) : c == 2 ? vec3(.95, .12, .22) : c == 3 ? vec3(.10, .85, .50) : c == 4 || c == 5 ? vec3(.95, .85, .30) : c == 6 ? vec3(.65, .35, 1.) : c == 8 ? vec3(.10, .65, 1.) : vec3(.22, .55, 1.); }
vec3 toLin(vec3 c){ return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878); }
`;

const HEIGHT = `
uniform highp sampler2D uHeight;
float hAt(vec2 p){
  vec2 f = clamp((p + 2500.) / 5000., 0., 1.) * 256.;
  vec2 b = min(floor(f), 255.); vec2 t = f - b; ivec2 i = ivec2(b);
  float a = texelFetch(uHeight, i, 0).r, c = texelFetch(uHeight, i + ivec2(1,0), 0).r;
  float d = texelFetch(uHeight, i + ivec2(0,1), 0).r, e = texelFetch(uHeight, i + ivec2(1,1), 0).r;
  return mix(mix(a, c, t.x), mix(d, e, t.x), t.y);
}
float vh(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), f.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), f.x), f.y); }
// Terrain continues past the playable square as soft hills so the horizon never ends abruptly.
float worldH(vec2 p){
  vec2 c = clamp(p, -2500., 2500.);
  float d = length(p - c); float h = hAt(c);
  if (d > 0.) {
    float land = smoothstep(uFog.w - 1., uFog.w + 5., h);
    float n = vh(p / 900.) * .65 + vh(p / 380. + 7.) * .35;
    h += land * smoothstep(150., 3200., d) * n * n * 420.;
    h = mix(h, min(h, uFog.w - 8.), (1. - land) * smoothstep(0., 400., d));
  }
  return h;
}
`;

const SKY = `
uniform sampler2D uNoise;
vec3 skyBase(vec3 d){
  float y = max(d.y, 0.);
  vec3 c = mix(uHorizon.rgb, uZenith.rgb, 1. - exp(-y * 3.6));
  float s = max(dot(d, uTrueSun.xyz), 0.);
  float low = exp(-y * 5.);
  c += uSunGlow.rgb * (pow(s, 6.) * .22 * (0.3 + low) + pow(s, 48.) * .35);
  return c * (1. + uWind.w * 2.);
}
`;

const SHADOW = `
#if SHADOWS > 0
uniform sampler2DArrayShadow uShadow;
float shadowAt(vec3 P, vec3 N){
  if (uShadowP.x < .5) return 1.;
  int n = int(uShadowP.x);
  for (int i = 0; i < n; i++) {
    float bias = (i == 0 ? .12 : i == 1 ? .5 : 1.6);
    vec4 q = uShadowM[i] * vec4(P + N * bias, 1.);
    vec3 s = q.xyz * .5 + .5;
    vec2 e = abs(s.xy - .5);
    float m = max(e.x, e.y);
    if (m < .488 && s.z < 1. && s.z > 0.) {
      float z = s.z - .0006; float r = 0.; float t = uShadowP.y;
#if SHADOWS > 1
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
        r += texture(uShadow, vec4(s.xy + vec2(x, y) * t * 1.1, float(i), z));
      r /= 9.;
#else
      r = (texture(uShadow, vec4(s.xy + vec2(-.5,-.5)*t, float(i), z)) + texture(uShadow, vec4(s.xy + vec2(.5,-.5)*t, float(i), z))
        + texture(uShadow, vec4(s.xy + vec2(-.5,.5)*t, float(i), z)) + texture(uShadow, vec4(s.xy + vec2(.5,.5)*t, float(i), z))) * .25;
#endif
      if (i == n - 1) r = mix(r, 1., smoothstep(.4, .488, m));
      return mix(1., r, uShadowP.z);
    }
  }
  return 1.;
}
#else
float shadowAt(vec3 P, vec3 N){ return 1.; }
#endif
`;

/** Requires SKY, SHADOW. */
const LIGHT = `
uniform sampler2D uGround;   // r road field, g building field, b lamp light, a tunnel cut
uniform sampler2D uField; uniform sampler2D uRamp;
uniform vec4 uOverlay;       // x enabled, y field uv scale, z field uv offset, w mode (1 = traffic roads)
vec4 groundAt(vec2 p){ return texture(uGround, p / 5000. + .5); }
vec3 overlayColor(vec2 p){
  float v = texture(uField, (p / 5000. + .5) * uOverlay.y + uOverlay.z).r;
  return toLin(texture(uRamp, vec2(v * .992 + .004, .5)).rgb);
}
vec3 applyFog(vec3 c, vec3 P){
  vec3 d = P - uCam.xyz; float l = length(d);
  float x = l / uFog.x;
  float f = 1. - exp(-pow(x * 1.18, 3.0) - l * uFog.y);
  // thin blue aerial perspective nearer in
  float hz = 1. - exp(-l * .00007);
  vec3 dir = d / max(l, .001);
  vec3 fc = skyBase(normalize(vec3(dir.x, max(dir.y, 0.) + .012, dir.z)));
  c = mix(c, fc, hz * .5);
  return mix(c, fc, clamp(f, 0., 1.));
}
float cloudShadow(vec2 p){
#if LIGHTQ > 0
  float n = texture(uNoise, p / 5200. + uWind.xy * uCam.w * .0011).r;
  return 1. - smoothstep(1. - uZenith.w * .75, 1.15 - uZenith.w * .55, n + .12) * .55 * uSunDir.w;
#else
  return 1.;
#endif
}
float ggx(vec3 N, vec3 V, vec3 L, float r){
  vec3 H = normalize(V + L); float a = r * r; float a2 = a * a;
  float nh = max(dot(N, H), 0.); float d = nh * nh * (a2 - 1.) + 1.;
  float nl = max(dot(N, L), 0.), nv = max(dot(N, V), .05);
  float k = (r + 1.) * (r + 1.) / 8.;
  float g = 1. / ((nl * (1. - k) + k) * (nv * (1. - k) + k) * 4.);
  return a2 / (PI * d * d) * g * nl;
}
float gSun = 1.; // 0 inside covered tunnels
// lampH: height above local ground, used to fade ground light pools.
vec3 shade(vec3 alb, vec3 N, vec3 P, float rough, float f0, float ao, vec3 emis, float lampH, float extraLamp){
  vec3 V = normalize(uCam.xyz - P); vec3 L = uSunDir.xyz;
  float nl = max(dot(N, L), 0.);
  float sh = nl > 0. && gSun > 0. ? shadowAt(P, N) * cloudShadow(P.xz) : 0.; ao *= .3 + .7 * gSun;
  vec3 amb = mix(uAmbGnd.rgb, uAmbSky.rgb, N.y * .5 + .5) * ao;
  vec3 bounce = uSunCol.rgb * uSunDir.y * .055 * (1. - abs(N.y)) * vec3(1., .93, .8) * ao;
  vec3 c = alb * (uSunCol.rgb * nl * sh / PI * 1.25 + amb + bounce);
#if QUALITY > 0
  float fr = f0 + (max(1. - rough, f0) - f0) * pow(1. - max(dot(N, V), 0.), 5.);
  c += uSunCol.rgb * sh * min(ggx(N, V, L, rough), 40.) * fr;
#if REFLECT > 0
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  c += skyBase(R) * fr * (1. - rough) * (1. - rough) * ao * .55;
#endif
#endif
  if (uMisc.x > .001) {
    float l = groundAt(P.xz).b * exp(-max(lampH, 0.) * .13) + extraLamp;
    c += alb * l * uMisc.x * vec3(1., .66, .34) * 2.1;
  }
  return c + emis;
}
vec3 snowify(vec3 a, vec3 N, float amt){ return mix(a, vec3(.82, .86, .92), clamp(uAmbGnd.w * smoothstep(.35, .8, N.y) * amt, 0., 1.)); }
out vec4 oColor;
void emit(vec3 c, float a){ oColor = vec4(max(c, 0.) * OUT_SCALE, a); }
`;

const FULL_FS = COMMON + SKY + SHADOW + LIGHT;

/* ================================================================== */
/* Terrain                                                             */
/* ================================================================== */

export const TERRAIN_VS = COMMON + HEIGHT + `
layout(location=0) in vec2 aPos;
uniform mat4 uPV;
out vec3 vP;
void main(){ vP = vec3(aPos.x, worldH(aPos), aPos.y); gl_Position = uPV * vec4(vP, 1.); }
`;

const GROUND_MATS = `
uniform sampler2D uSplatA; uniform sampler2D uSplatB; uniform sampler2D uTNormal;
vec3 grassColor(vec2 p, float n1){
  float n2 = texture(uNoise, p / 610.).g;
  vec3 a = mix(vec3(.066, .104, .032), vec3(.118, .150, .052), n1);
  a = mix(a, vec3(.205, .200, .072), smoothstep(.52, .92, n2) * .62);
  return a * (.86 + .28 * texture(uNoise, p / 47.).g);
}
`;

export const TERRAIN_FS = FULL_FS + GROUND_MATS + `
in vec3 vP;
uniform sampler2D uZone;
uniform float uZoneTint;
void main(){
  vec4 gm = groundAt(vP.xz);
  if (gm.a > .5) discard;
  if (gm.r > .53) discard; // road ribbon replaces the ground here
  vec2 p = vP.xz; float dist = length(uCam.xyz - vP);
  vec2 tc = clamp((p + 2500.) / 5000., 0., 1.) * (256. / 257.) + .5 / 257.;
  vec4 tn = texture(uTNormal, tc);
  vec3 N = vec3(tn.r * 2. - 1., 0., tn.g * 2. - 1.); N.y = sqrt(max(1. - dot(N.xz, N.xz), .02));
  float out_ = max(max(abs(p.x), abs(p.y)) - 2500., 0.);
  if (out_ > 0.) { vec3 fn = normalize(cross(dFdx(vP), dFdy(vP))); if (fn.y < 0.) fn = -fn; N = normalize(mix(N, fn, smoothstep(0., 200., out_))); }
  float n1 = texture(uNoise, p / 190.).r;
  float n3 = texture(uNoise, p / 13.).b;
#if QUALITY > 0
  float n4 = texture(uNoise, p / 3.7).r;
#else
  float n4 = .5;
#endif
  // organic material borders
  vec2 jt = (vec2(texture(uNoise, p / 61.).r, texture(uNoise, p / 61. + .37).g) - .5) * 26. / 5000.;
  vec4 A = texture(uSplatA, tc + jt), B = texture(uSplatB, tc + jt);
  float slope = 1. - N.y;
  float rockS = smoothstep(.12, .26, slope + (n1 - .5) * .08);
  vec3 grass = grassColor(p, n1);
#if QUALITY > 0
  // faint agricultural patchwork away from built-up ground
  vec2 fc = p / vec2(150., 105.) + vec2(n1, 0.) * .05; fc.x += floor(fc.y) * .37;
  float field = hash12(floor(fc)); vec2 ff = abs(fract(fc) - .5);
  float farm = smoothstep(.60, .74, texture(uNoise, p / 3900. + .21).g) * (1. - rockS) * smoothstep(.06, .02, slope);
  vec3 crop = field < .3 ? vec3(.23, .20, .075) : field < .55 ? vec3(.10, .165, .035) : field < .8 ? vec3(.155, .19, .055) : vec3(.16, .115, .065);
  float rows = .9 + .1 * sin(p.x * (field > .5 ? 2.1 : 0.) + p.y * (field > .5 ? 0. : 2.1)) * smoothstep(500., 60., dist);
  float hedge = smoothstep(.475, .495, max(ff.x, ff.y));
  grass = mix(grass, mix(crop * rows, vec3(.045, .085, .022), hedge), farm * .85);
#endif
  vec3 sand = mix(vec3(.50, .41, .26), vec3(.60, .51, .34), n1);
  vec3 rock = mix(vec3(.155, .140, .125), vec3(.30, .275, .245), n1 * .5 + n3 * .5);
  vec3 soil = mix(vec3(.175, .115, .068), vec3(.255, .175, .105), n3);
  vec3 forest = mix(vec3(.040, .078, .022), vec3(.078, .105, .034), n3);
  vec3 conc = vec3(.36, .355, .34) * (.88 + .2 * n3);
  vec2 slab = abs(fract(p / 4.) - .5); conc *= 1. - .18 * smoothstep(.485, .497, max(slab.x, slab.y)) * smoothstep(300., 40., dist);
  float w = A.r + A.g + A.b + A.a + B.r + B.g + B.b + .0001;
  vec3 c = (grass * A.r + sand * A.g + rock * A.b + soil * A.a + forest * B.r + conc * B.g + vec3(.80,.85,.92) * B.b) / w;
  c = mix(c, rock, rockS * (1. - B.g));
  // beaches and wet shoreline
  float sh = vP.y - uFog.w;
  c = mix(c, sand, smoothstep(2.4, .5, sh + (n1 - .5) * 2.) * (1. - rockS) * (1. - A.b));
  c *= mix(.52, 1., smoothstep(.0, 1.1, sh));
  c = mix(c, c * vec3(.35, .5, .55), smoothstep(0., -9., sh));
  c *= .80 + .40 * mix(.5, n4 * .5 * smoothstep(170., 20., dist) + .25 * (1. - smoothstep(170., 20., dist)) + n3 * .5, smoothstep(420., 40., dist));
  // worn verge beside roads and contact darkening beside buildings
  float verge = smoothstep(.34, .52, gm.r) * (.6 + .5 * n3);
  c = mix(c, mix(soil, conc, .45) * .85, verge * .55);
  float ao = tn.a * (1. - .42 * smoothstep(.18, .62, gm.g));
#if QUALITY > 0
  float bump = smoothstep(260., 15., dist);
  vec2 g = vec2(texture(uNoise, p / 9. + vec2(.004, 0.)).r - texture(uNoise, p / 9. - vec2(.004, 0.)).r,
                texture(uNoise, p / 9. + vec2(0., .004)).r - texture(uNoise, p / 9. - vec2(0., .004)).r);
  N = normalize(N - vec3(g.x, 0., g.y) * (1.4 + rockS * 3.) * bump);
#endif
  // zoning tint with crisp cell borders
  if (uZoneTint > 0. && out_ <= 0.) {
    vec4 z = texture(uZone, p / 5000. + .5);
    if (z.a > .1) {
      vec2 e = abs(fract(p / 10.) - .5); vec2 fw = fwidth(p / 10.);
      float line = smoothstep(.5 - max(fw.x, .02) * 1.6, .5 - fw.x * .4, max(e.x, e.y)) * smoothstep(1500., 200., dist);
      c = mix(c, toLin(z.rgb), uZoneTint * (1. + line * 1.2));
    }
  }
  c = snowify(c, N, 1. - .35 * n1);
  c *= 1. - uAmbSky.w * .28;
  float ov = uOverlay.x * step(out_, 0.);
  if (ov > 0.) {
    vec3 o = overlayColor(p); float l = dot(c, vec3(.3, .6, .1));
    c = mix(mix(c, vec3(l), .75), o * (.55 + l * 2.2), ov * .74);
  }
  vec3 col = shade(c, N, vP, .93 - uAmbSky.w * .25, .02, ao, vec3(0.), 0., 0.);
  if (ov > 0. && uSunDir.w < .5) col += overlayColor(p) * .10 * (1. - uSunDir.w);
  emit(applyFog(col, vP), uMisc.y);
}
`;

/* ================================================================== */
/* Roads                                                               */
/* ================================================================== */

export const ROAD_VS = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aN; layout(location=2) in vec4 aL;
layout(location=3) in uvec4 aA; layout(location=4) in uvec4 aB;
uniform mat4 uPV;
out vec3 vP; out vec3 vN; out vec4 vL; flat out uvec4 vA; flat out uvec4 vB; flat out float vKind;
void main(){ vP = aPos; vN = aN.xyz; vKind = floor(aN.w * 127. + .5); vL = aL; vA = aA; vB = aB; gl_Position = uPV * vec4(aPos, 1.); }
`;

export const ROAD_FS = FULL_FS + `
in vec3 vP; in vec3 vN; in vec4 vL; flat in uvec4 vA; flat in uvec4 vB; flat in float vKind;
uniform sampler2D uRoadTex; // r congestion, g selection
// vL: x lateral (m), y distance along (m), z distance to junction (m), w carriageway half width
// vA: lanes, laneWidth*20, flags, median*10   vB: surface, road index lo, hi, tag flags
float band(float d, float hw, float w){ return clamp((hw - abs(d)) / max(w, 1e-4) + .5, 0., 1.) * min(1., hw * 2. / max(w, 1e-4)); }
void main(){
  float dist = length(uCam.xyz - vP);
  vec3 N = normalize(vN); vec2 p = vP.xz;
  float lat = vL.x, s = vL.y, jd = vL.z, hw = vL.w;
  float n1 = texture(uNoise, p / 37.).r, n2 = texture(uNoise, p / 2.3).b, n3 = texture(uNoise, p / 160.).g;
  int flags = int(vA.z), tags = int(vB.w), surf = int(vB.x) & 15, corr = int(vB.x) >> 4;
  bool deck = (tags & 64) != 0;
  float fine = smoothstep(240., 20., dist);
  vec3 c; float rough = .86; float f0 = .04; vec3 em = vec3(0.); float ao = 1.;
  float sel = 0.; int rid = int(vB.y) + int(vB.z) * 256;
  vec2 live = texelFetch(uRoadTex, ivec2(rid % 256, rid / 256), 0).rg; float congestion = live.r;
  if (live.g > .1) sel = live.g * (.35 + .25 * uShadowP.w);
  if (vKind < .5) {
    // --- carriageway -------------------------------------------------
    if (surf == 1) { c = vec3(.30, .295, .28) * (.85 + .3 * n1); vec2 j = abs(fract(vec2(s / 5., lat / 3.5)) - .5); c *= 1. - .22 * fine * smoothstep(.49, .498, max(j.x, j.y)); }
    else if (surf == 2) { vec2 q = p * 2.2; q.x += floor(q.y) * .5; vec2 f = abs(fract(q) - .5); c = mix(vec3(.24, .215, .19), vec3(.36, .325, .285), hash12(floor(q))); c *= 1. - .5 * fine * smoothstep(.36, .48, max(f.x, f.y)); c = mix(vec3(.275, .25, .22), c, fine); }
    else if (surf == 3) { vec2 q = vec2(p.x * 2., p.y * 4.5); q.x += floor(q.y) * .5; vec2 f = abs(fract(q) - .5); c = mix(vec3(.30, .125, .08), vec3(.42, .19, .12), hash12(floor(q))); c *= 1. - .4 * fine * smoothstep(.4, .49, max(f.x, f.y)); c = mix(vec3(.34, .15, .1), c, fine); }
    else if (surf == 4) { c = mix(vec3(.24, .195, .145), vec3(.38, .33, .26), n1 * .6 + n2 * .4); }
    else if (surf == 5) { vec2 q = vec2(s, lat) * 1.6; vec2 f = abs(fract(q) - .5); c = mix(vec3(.42, .43, .43), vec3(.52, .53, .52), hash12(floor(q))) * (.88 + .15 * n1); c *= 1. - .3 * fine * smoothstep(.46, .49, max(f.x, f.y)); rough = .35; }
    else if (surf == 6 || surf == 7) {
      // ballast (or slab) track bed; sleepers follow every track centre
      float tw = hw * 2. / max(float(vA.x), 1.); float tx = (fract((lat + hw) / tw) - .5) * tw;
      vec3 bed = surf == 6 ? mix(vec3(.13, .115, .10), vec3(.27, .245, .22), n2 * .7 + n1 * .3) * mix(1., .75 + .5 * hash12(floor(p * 9.)), fine) : vec3(.30, .295, .285) * (.8 + .3 * n1);
      float sl = clamp((.17 - abs(fract(s / .62) - .5) * .62) / max(fwidth(s), .001) + .5, 0., 1.); sl = mix(sl, .5, smoothstep(.2, .7, fwidth(s))) * step(abs(tx), 1.28);
      c = mix(bed, surf == 6 ? vec3(.33, .32, .30) * (.8 + .3 * n1) : vec3(.20, .20, .20), sl * .9); c *= mix(1., .72, smoothstep(.2, .0, abs(abs(tx) - .72)) * .6); rough = .93;
    }
    else if (surf == 8) { float q = s / .22; c = mix(vec3(.19, .11, .06), vec3(.31, .20, .115), hash12(vec2(floor(q), 3.))) * (.8 + .35 * n1); c *= 1. - .55 * fine * smoothstep(.42, .49, abs(fract(q) - .5)); rough = .8; }
    else if (surf == 9) { c = vec3(.30, .32, .335) * (.9 + .15 * n1); vec2 f = abs(fract(vec2(s / 3., lat / 1.5)) - .5); c *= 1. - .3 * fine * smoothstep(.485, .497, max(f.x, f.y)); rough = .5; f0 = .1; }
    else { c = vec3(.052, .054, .059) * (.80 + .35 * n1 + .28 * (n2 - .3) * fine); c = mix(c, vec3(.080, .080, .082), smoothstep(.6, .9, n3) * .5);
#if QUALITY > 1
      float cr = abs(texture(uNoise, p / 23. + .5).g - .5); c *= 1. - .30 * fine * smoothstep(.012, .0, cr) * step(.55, n3);
#endif
    }
    float lanes = float(vA.x), lw = float(vA.y) / 20., mh = float(vA.w) / 20.;
    bool oneway = (flags & 1) != 0, bus = (flags & 2) != 0, bike = (flags & 4) != 0, park = (flags & 8) != 0;
    bool cross_ = (flags & 16) != 0, hwy = (flags & 32) != 0, plain = (flags & 64) != 0, bikeroad = (flags & 128) != 0;
    float fl = fwidth(lat) + 1e-4, fs = fwidth(s) + 1e-4;
    float al = abs(lat); float edge = lanes * lw * .5 + mh;
    float outJ = smoothstep(-.05, .1, jd);
    float white = 0., yellow = 0.;
    if (bikeroad) c = mix(c, vec3(.13, .045, .03), .75);
    if (!plain) {
      bool split = mh > .3;
      float x = split ? al - mh : lat + edge; float nl = split ? lanes * .5 : lanes;
      // tyre wear along each lane
      if (surf < 2) { float t = abs(fract(x / lw) - .5); c *= 1. - .13 * smoothstep(.12, .0, abs(t - .27)) * step(0., x) * step(al, edge); }
      float k = floor(x / lw + .5); float dl = x - k * lw;
      float dashLen = hwy ? 12. : 8., duty = hwy ? .42 : .45;
      float ds = (abs(fract(s / dashLen) - .5) - duty * .5) * dashLen;
      float dash = mix(clamp(.5 - ds / fs, 0., 1.), duty, smoothstep(.3, 1.2, fs / dashLen));
      if ((tags & 1) != 0) dash = clamp(.5 - (abs(fract(s / 5.) - .5) - .25) * 5. / fs, 0., 1.);
      if (cross_) dash = mix(dash, 1., smoothstep(26., 24., jd)); // solid on approach
      if (k > .5 && k < nl - .5) {
        bool centre = !split && !oneway && abs(k * 2. - nl) < 1.1;
        if (centre && (tags & 2) != 0) yellow += band(abs(dl) - .16, .07, fl);
        else if (centre && (tags & 1) != 0) white += band(dl, .07, fl) * dash;
        else if (centre && nl > 2.5) {
          if (mod(nl, 2.) < .5) yellow += band(abs(dl) - .16, .07, fl);
          else yellow += band(dl, .075, fl) * dash;
        } else if (centre) yellow += band(dl, .07, fl) * (hwy ? 1. : dash);
        else white += band(dl, .065, fl) * dash;
      }
      if (split) yellow += band(al - mh - .3, .075, fl);
      if (lanes > 2.5 || hwy || oneway) white += band(al - edge + (hwy ? .25 : .15), .07, fl);
      if (bus && al > edge - lw && al < edge) c = mix(c, vec3(.27, .055, .035), .55 * outJ);
      float bx = al - edge;
      if (bike && bx > 0. && bx < 1.8) { c = mix(c, vec3(.045, .165, .085), .72 * outJ); white += band(bx - .06, .06, fl); }
      float px = bx - (bike ? 1.8 : 0.);
      if (park && px > 0.) { c = mix(c, c * 1.35, .6); white += (band(px - .05, .05, fl) + band((abs(fract(s / 6.) - .5) - .5) * 6., .06, fs) * step(px, 2.1)) * .75 * smoothstep(3., 9., jd); }
#if QUALITY > 0
      // lane arrows on approaches
      if (cross_ && !bikeroad && x > 0. && al < edge && lanes > 2.5) {
        bool app = (tags & 32) != 0 ? lat > 0. || oneway : lat < 0. && !oneway;
        float ax = (fract(x / lw) - .5) * lw, ay = jd - 11.;
        float stem = band(ax, .08, fl) * step(0., ay) * step(ay, 2.4);
        float head = step(-1.3, ay) * step(ay, 0.) * step(abs(ax), (ay + 1.3) * .34);
        if (app) white += (stem + head) * .8 * smoothstep(300., 120., dist);
      }
#endif
      if (cross_) {
        // zebra crossing and stop line
        float zb = step(1.1, jd) * step(jd, 4.1);
        float st = mix(clamp(.5 - (abs(fract(lat / 1.1) - .5) - .25) * 1.1 / fl, 0., 1.), .5, smoothstep(.4, 1.1, fl));
        float inCar = step(al, hw - .25);
        white = mix(white, st * inCar, zb); yellow *= 1. - zb;
        bool stopSide = (tags & 32) != 0 ? lat > 0. || oneway : lat < 0. && !oneway;
        if (stopSide) white += band(jd - 5.3, .2, fs) * inCar * step(al, edge);
        yellow *= step(5.4, jd);
      }
    }
    float wear = .55 + .45 * smoothstep(.15, .5, n1 * .6 + n2 * .4);
    c = mix(c, vec3(.62, .62, .60), clamp(white, 0., 1.) * outJ * wear);
    c = mix(c, vec3(.66, .42, .055), clamp(yellow, 0., 1.) * outJ * wear);
    ao = mix(.72, 1., smoothstep(0., .5, hw - al));
    if (uAmbSky.w > 0.) { float pud = smoothstep(.45, .7, n1); c *= 1. - .45 * uAmbSky.w; rough = mix(rough, mix(.35, .08, pud), uAmbSky.w); f0 = mix(f0, .06, uAmbSky.w); }
    c = mix(c, vec3(.75, .79, .85), uAmbGnd.w * .55 * smoothstep(.25, .75, n1));
    if (uOverlay.x > 0.) {
      vec3 o = uOverlay.w > .5 ? toLin(texture(uRamp, vec2(congestion * .99 + .005, .5)).rgb) : overlayColor(p);
      float a = uOverlay.w > .5 ? .88 : .5; c = mix(c, o * .8, a * uOverlay.x); em += o * a * .16;
    }
  } else if (vKind < 1.5) {
    // --- sidewalk ----------------------------------------------------
    vec2 q = p / 1.2; vec2 f = abs(fract(q) - .5); float t = hash12(floor(q));
    c = mix(vec3(.31, .295, .27), vec3(.37, .35, .32), mix(.5, t, fine)) * (.86 + .24 * n1);
    c *= 1. - .22 * fine * smoothstep(.475, .495, max(f.x, f.y)); c = snowify(c, N, .8); c *= 1. - .3 * uAmbSky.w; rough = .9 - .4 * uAmbSky.w;
    if (uOverlay.x > 0.) c = mix(c, vec3(dot(c, vec3(.33))), .6);
  } else if (vKind < 2.5) {
    c = vec3(.42, .41, .385) * (.85 + .25 * n1); ao = .85; // kerb & skirts
    if ((tags & 16) != 0 && dist < 400.) c = mix(c, fract(s / 1.6) < .5 ? vec3(.55, .42, .05) : vec3(.03), .85);
  } else if (vKind < 3.5) {
    c = mix(vec3(.060, .115, .028), vec3(.11, .165, .045), n1) * (.75 + .5 * n2); c = snowify(c, N, .9); rough = .95; // planted median
  } else if (vKind < 4.5) {
    c = vec3(.30, .295, .285) * (.75 + .35 * n1); vec2 j = abs(fract(vec2(s / 6., vP.y / 3.)) - .5); c *= 1. - .25 * smoothstep(.485, .497, max(j.x, j.y)); ao = .85; // structural concrete
  } else if (vKind > 5.5 && vKind < 6.5) { c = vec3(.40, .385, .37) * (.8 + .3 * n1); rough = .28; f0 = .35; // rail head
  } else if (vKind > 6.5) { // open channel
    vec2 w = vec2(texture(uNoise, vec2(s * .05 - uCam.w * .10, lat * .12)).r, texture(uNoise, vec2(s * .11 - uCam.w * .17, lat * .2 + .4)).g) - .5; N = normalize(vec3(w.x * .30, 1., w.y * .30)); c = vec3(.025, .10, .115) * (1. + w.x); rough = .08; f0 = .06; c = mix(c, vec3(.5), smoothstep(.22, .36, w.x + w.y) * .35);
  } else {
    // tunnel lining: tiled wall with a continuous light strip
    c = vec3(.34, .35, .36) * (.8 + .3 * n1); float up = lat;
    em = vec3(1., .86, .62) * (.10 + 2.2 * band(up - 1., .035, fwidth(up) + .001) * step(.35, fract(s / 9.)));
  }
  if ((tags & 128) != 0) { gSun = 0.; em += c * vec3(1., .88, .68) * 1.15; // lit tunnel interior
    if (uMisc.w > .5) { vec3 t = corridorTint(corr); em = mix(em, t * (.12 + dot(em, vec3(.4))), .55); c *= .5; } }
  if (sel > 0.) { c = mix(c, vec3(1., .72, .2), sel * .45); em += vec3(1., .6, .12) * sel * .25; }
  float lamp = deck ? texture(uGround, p / 5000. + .5).b : 0.;
  emit(applyFog(shade(c, N, vP, rough, f0, ao, em, deck ? 60. : 0., lamp), vP), uMisc.y);
}
`;

/* ================================================================== */
/* Buildings, props, vehicles, people                                  */
/* ================================================================== */

export const MESH_VS = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aN; layout(location=2) in vec4 aC;
layout(location=3) in vec2 aUV; layout(location=4) in uvec4 aM; layout(location=5) in uvec2 aId;
uniform mat4 uPV;
out vec3 vP; out vec3 vN; out vec4 vC; out vec2 vUV; flat out uvec4 vM; flat out vec4 vB; flat out float vSeed; out float vH;
#ifdef INSTANCED
layout(location=6) in vec4 iPos; layout(location=7) in vec3 iScale; layout(location=8) in vec4 iCol;
uniform float uSway, uSpin, uWalk, uFade;
out float vFade;
#else
uniform sampler2D uBuildingTex;
uniform vec4 uModel; uniform float uModelOn; uniform float uModelScale; uniform float uSlot;
#endif
void main(){
  vec3 q = aPos, n = aN.xyz; vC = aC; vM = aM; vUV = aUV / 64.; vB = vec4(1.);
#ifdef INSTANCED
  vSeed = fract(dot(iPos.xz, vec2(.1371, .7193)));
  if (uSpin > 0.) { float a = uCam.w * uSpin * (.8 + vSeed * .4) + vSeed * 6.; float cs = cos(a), sn = sin(a);
    q.xy = vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs); n.xy = vec2(n.x * cs - n.y * sn, n.x * sn + n.y * cs); }
  if (uWalk > 0.) { float leg = q.y < .85 ? sign(q.x) : -sign(q.x) * step(.2, abs(q.x)); float ph = uCam.w * 6.5 + vSeed * 40.;
    float am = q.y < .85 ? (.85 - q.y) : max(0., 1.4 - q.y) * .6; q.z += leg * sin(ph) * am * .55; q.y += abs(cos(ph)) * .03; }
  q *= iScale; vH = q.y;
  float c = cos(iPos.w), s = sin(iPos.w);
  vec3 w = vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c); n = vec3(n.x * c + n.z * s, n.y, -n.x * s + n.z * c);
  if (uSway > 0.) { float a = uCam.w * 1.7 + iPos.x * .07 + iPos.z * .09; w.xz += uWind.xy * (sin(a) * .6 + .5 + sin(a * 2.7 + q.x) * .25) * uWind.z * uSway * q.y * q.y * .0016; }
  // props shrink out instead of popping
  float d = distance(uCam.xyz, iPos.xyz); vFade = 1. - smoothstep(uFade * .86, uFade, d); w *= vFade;
  vP = iPos.xyz + w; vB = iCol;
  if (aM.x == 17u || aM.x == 8u || aM.x == 23u || aM.x == 29u) vC.rgb *= iCol.rgb;
#else
  int slot = uSlot > .5 ? int(uSlot + .5) : int(aId.x);
  vB = texelFetch(uBuildingTex, ivec2(slot % 256, slot / 256), 0); vSeed = uSlot > .5 ? fract(uSlot * .61803) : float(aId.y) / 65535.;
  vP = q; vH = q.y;
  if (uModelOn > 0.) { q *= uModelScale; float c = cos(uModel.w), s = sin(uModel.w); vP = uModel.xyz + vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c); n = vec3(n.x * c + n.z * s, n.y, -n.x * s + n.z * c); }
#endif
  vN = n; gl_Position = uPV * vec4(vP, 1.);
}
`;

export const MESH_FS = FULL_FS + HEIGHT + `
in vec3 vP; in vec3 vN; in vec4 vC; in vec2 vUV; flat in uvec4 vM; flat in vec4 vB; flat in float vSeed; in float vH;
#ifdef INSTANCED
in float vFade;
#endif
uniform vec4 uGhost; // rgb tint, a alpha (0 = solid)
// structural finishes: 0 concrete, 1 steel, 2 stone, 3 timber, 4 composite, 5 brick, 15 glazed tile; q in metres
vec3 finish(int k, vec3 c, vec2 q, float n1, float fine, inout float rough, inout float f0){
  if (k == 1) { vec2 f = abs(fract(q / vec2(3., 1.5)) - .5); c *= (.86 + .2 * n1) * (1. - .2 * fine * smoothstep(.47, .495, max(f.x, f.y))); rough = .45; f0 = .16; }
  else if (k == 2) { vec2 b = q / vec2(1.1, .55); b.x += mod(floor(b.y), 2.) * .5; vec2 f = abs(fract(b) - .5); c *= mix(1., .78 + .36 * hash12(floor(b)), .4 + .6 * fine) * (.85 + .25 * n1); c *= 1. - .4 * fine * smoothstep(.44, .49, max(f.x, f.y * .97)); rough = .92; }
  else if (k == 3) { vec2 b = vec2(q.x * .3, q.y / .24); c *= (.7 + .5 * hash12(vec2(floor(b.y), floor(b.x)))) * (.8 + .3 * n1); c *= 1. - .5 * fine * smoothstep(.40, .49, abs(fract(b.y) - .5)); rough = .85; }
  else if (k == 4) { vec2 f = abs(fract(q / vec2(4., 2.)) - .5); c *= (.95 + .08 * n1) * (1. - .25 * fine * smoothstep(.485, .497, max(f.x, f.y))); rough = .4; f0 = .06; }
  else if (k == 5) { vec2 b = q / vec2(.5, .22); b.x += mod(floor(b.y), 2.) * .5; vec2 f = abs(fract(b) - .5); c *= mix(1., .75 + .45 * hash12(floor(b)), fine); c = mix(c, vec3(.34), fine * .7 * smoothstep(.40, .47, max(f.x, f.y * .95))); rough = .9; }
  else if (k == 15) { vec2 b = q / vec2(.6, .3); vec2 f = abs(fract(b) - .5); c *= (.92 + .1 * hash12(floor(b))) * (1. - .22 * fine * smoothstep(.46, .49, max(f.x, f.y))); rough = .25; f0 = .06; }
  else { vec2 f = abs(fract(q / vec2(5., 2.4)) - .5); c *= (.78 + .32 * n1) * (1. - .16 * fine * smoothstep(.487, .497, max(f.x, f.y))); rough = .9; }
  return c;
}
float aabox(vec2 f, vec2 c, vec2 h, vec2 w){ vec2 d = h - abs(f - c); vec2 m = clamp(d / max(w, vec2(1e-4)) + .5, 0., 1.); return m.x * m.y; }
void main(){
  vec3 N = normalize(vN); vec3 V = normalize(uCam.xyz - vP); float dist = length(uCam.xyz - vP);
  vec3 c = toLin(vC.rgb); float ao = vC.a; float rough = .82, f0 = .04; vec3 em = vec3(0.);
  int m = int(vM.x); float night = uSunCol.w;
#ifdef INSTANCED
  if (vFade <= .001) discard;
  float gh = vP.y - vH; float power = 1., litK = .4; bool selected = false, dead = false;
#else
  float power = vB.r, litK = vB.b; int st = int(vB.g * 255. + .5); bool selected = (st & 1) != 0, dead = (st & 2) != 0;
#endif
  float fine = smoothstep(420., 60., dist);
  float n1 = texture(uNoise, vec2(vP.x + vP.z, vP.y - vP.z * .3) / 17.).r;
  float glass = 0.; vec3 glassTint = vec3(.05, .075, .095);
  if (m == 1) {
    // ================= facades: uv.x in bays, uv.y in floors =================
    int win = int(vM.y) & 15; float wd = float(int(vM.y) >> 4) / 15.; float fh = max(float(vM.z) * .1, .5), bw = max(float(vM.w) * .1, .5);
    vec2 g = vUV; vec2 id = floor(g + 1e-4), f = g - id; vec2 w = fwidth(g); vec2 px = w;
    float far = smoothstep(.35, 1.1, max(w.x, w.y));
    vec2 wc = vec2(.5, .52), wh = vec2(.27, .29); float cover = .31; float framed = .035; float lamp = litK;
    vec3 wall = c * (.86 + .24 * n1);
    // rain streaks and plinth grime
    wall *= .93 + .07 * smoothstep(0., .5, g.y);
    if (win == 2) { wh = vec2(.475, .44); wc.y = .5; cover = .80; framed = 0.; }
    else if (win == 3) { wh = vec2(.505, .25); wc.y = .56; cover = .5; framed = .0; }
    else if (win == 5) { wh = vec2(.45, .36); wc.y = .42; cover = .62; framed = .03; }
    else if (win == 7) { wh = vec2(.33, .47); wc.y = .5; cover = .60; framed = 0.; }
    else if (win == 9) { wh = vec2(.35, .38); wc.y = .43; cover = .50; }
    else if (win == 10) { wh = vec2(.30, .30); wc.y = .5; cover = .24; }
    else if (win == 8) { wh = vec2(.21, .29); cover = .24; }
    else if (win == 12) { wh = vec2(.38, .36); wc.y = .5; cover = .55; framed = 0.; }
    else if (win == 13) { wh = vec2(.485, .46); wc.y = .5; cover = .78; framed = 0.; }
    if (wd > 0.) { wh.x = min(wh.x * mix(.55, 1.22, wd), .505); cover *= mix(.55, 1.12, wd); }
    float mask = 0., frame = 0.;
#if QUALITY > 0
    if (win == 8 || win == 10) { // masonry coursing
      vec2 b = vec2(g.x * bw / .5, g.y * fh / .22); b.x += mod(floor(b.y), 2.) * .5; vec2 bf = abs(fract(b) - .5);
      float near = smoothstep(130., 25., dist); wall *= mix(1., .82 + .3 * hash12(floor(b)), near); wall = mix(wall, wall * 1.35 + .03, near * smoothstep(.40, .47, max(bf.x, bf.y * .95)) * .6);
    }
#endif
    if (win == 6) { // corrugated sheet with clerestory
      float r = sin(g.x * bw * 9.); wall *= 1. + .13 * r * smoothstep(160., 30., dist); rough = .5; f0 = .12; mask = 0.; cover = 0.;
      wall *= 1. - .25 * smoothstep(.55, .85, texture(uNoise, vP.xz / 31. + vP.y / 19.).g);
    } else if (win == 11) { float r = fract(g.y * 7.); wall *= .8 + .25 * r; rough = .45; f0 = .1; cover = 0.;
    } else if (win != 0) {
      mask = aabox(f, wc, wh, w);
      if (win == 4 || win == 10) { // arched head
        vec2 q = vec2((f.x - wc.x) * bw, (f.y - wc.y - wh.y + wh.x * bw / fh * .9) * fh); float r = wh.x * bw;
        if (q.y > 0.) mask *= clamp((r - length(q * vec2(1., 1.05))) / max(w.y * fh, .001) + .5, 0., 1.);
      }
      if (framed > 0.) { vec2 o = wh + vec2(framed * 3.2 / bw, framed * 3.2 / fh); frame = aabox(f, wc, o, w) - mask; if (win == 4 || win == 10) frame *= step(f.y, wc.y + wh.y * .4); }
#if QUALITY > 0
      // mullions and transoms
      if (win == 1 || win == 8 || win == 9) mask *= 1. - (1. - far) * .9 * clamp((.03 - abs(f.x - .5) * bw) / max(w.x * bw, .001) + .5, 0., 1.);
      if (win == 12) wall *= mix(1., .62 + .38 * smoothstep(.0, .10, min(abs(f.x - .5 - wh.x), abs(f.x - .5 + wh.x))), (1. - far) * fine);
      if (win == 13) { // outer skin with a diagonal shading frame
        vec2 q = vec2(g.x / 4., g.y / 6.); float d1 = abs(fract(q.x + q.y) - .5), d2 = abs(fract(q.x - q.y) - .5); float dg = 1. - smoothstep(.03, .045 + w.x * .4, min(d1, d2)); mask *= 1. - dg * .85 * (1. - far * .5); }
      if (win == 3) mask *= 1. - (1. - far) * .8 * clamp((.035 - abs(fract(f.x * 2.) - .5) * bw * .5) / max(w.x * bw, .001) + .5, 0., 1.);
      if (win == 5) frame += (1. - far) * aabox(f, vec2(.5, .9), vec2(.5, .07), w) * .4;
      if (win == 10) { vec2 jl = abs(fract(vec2(f.x * bw, f.y * fh) * 3.) - .5); mask *= mix(1., step(max(jl.x, jl.y), .36), (1. - far) * fine); }
#endif
      mask = mix(mask, cover, far); frame *= 1. - far;
    }
    if (dead) { mask *= .75; wall = mix(wall, vec3(dot(wall, vec3(.33))) * .55, .7); }
    c = mix(wall, win == 1 || win == 9 ? vec3(.62, .61, .58) : wall * 1.35, clamp(frame, 0., 1.) * .85);
    glass = mask;
    // fake reveal: windows sit back from the wall
#if QUALITY > 0
    if (win != 2 && win != 7 && win != 13) glassTint *= mix(1., .55 + .45 * smoothstep(0., .22, (wc.y + wh.y - f.y) / wh.y), 1. - far);
#endif
    if (win == 2 || win == 7 || win == 13) glassTint = mix(glassTint, toLin(vC.rgb) * .38, .7);
    // interiors
    float hId = hash12(id + vSeed * 917.); float hF = hash12(vec2(id.y, vSeed * 331.));
    float lit = step(hId * .72 + hF * .28, lamp);
    vec3 lc = mix(vec3(1., .62, .28), vec3(.95, .92, .82), step(.55, fract(hId * 7.3))); if (win == 2 || win == 3 || win == 7 || win > 11) lc = mix(vec3(1., .80, .52), vec3(.78, .90, 1.), step(.62, hF));
    if (win == 5) { lit = 1.; lc = mix(vec3(1., .78, .46), vec3(.85, .95, 1.), step(.6, vSeed)); }
    float room = .55 + .45 * hash12(id * 1.7 + 3.); 
#if QUALITY > 1
    room *= mix(1., .55 + .7 * smoothstep(-.1, .5, f.y) * (1. - .35 * step(.5, fract(f.x * 2. + hId))), 1. - far);
#endif
    float litF = mix(lit * room, lamp * .62, smoothstep(.9, 2.6, max(w.x, w.y)));
    em = lc * litF * mask * night * power * (win == 5 ? 1.25 : .82) * uMisc.z;
    // curtains / blinds in daylight
#if QUALITY > 0
    glassTint = mix(glassTint, vec3(.34, .32, .28), step(.68, fract(hId * 13.7)) * .5 * (win == 1 || win == 8 || win == 9 ? 1. : .25) * (1. - far * .7));
#endif
    c = mix(c, glassTint, glass);
  } else if (m == 2) { // roof tiles
    vec2 q = vec2(vUV.x * 3.2, vUV.y * 2.6); q.x += mod(floor(q.y), 2.) * .5; vec2 f = fract(q); float nr = smoothstep(170., 30., dist);
    c *= .80 + .32 * n1; c *= mix(1., (.70 + .42 * f.y) * (.88 + .22 * hash12(floor(q))), nr); rough = .85;
  } else if (m == 3) { // flat roof membrane
    c *= .78 + .36 * texture(uNoise, vP.xz / 11.).r; vec2 q = abs(fract(vP.xz / 5.) - .5); c *= 1. - .14 * fine * smoothstep(.485, .496, max(q.x, q.y)); rough = .92;
  } else if (m == 4) { // metal
    rough = .42; f0 = .22; float r = abs(fract(vUV.x * 1.8) - .5); c *= (1. - .22 * smoothstep(200., 30., dist) * smoothstep(.40, .48, r)) * (.86 + .2 * n1);
  } else if (m == 5) { // photovoltaic
    vec2 q = abs(fract(vUV * vec2(1., 1.)) - .5); float l = smoothstep(.46, .485, max(q.x, q.y)); c = mix(vec3(.012, .022, .062), vec3(.25), l * fine); rough = .16; f0 = .07; glass = .5 * (1. - l);
  } else if (m == 6) { // lawn
    vec3 gc = mix(vec3(.060, .106, .030), vec3(.108, .156, .048), texture(uNoise, vP.xz / 23.).r); c = gc * (.72 + .55 * texture(uNoise, vP.xz / 2.9).b) * (vC.g > .3 ? 1. : .8); rough = .95;
  } else if (m == 7) { // pool
    vec2 t = vP.xz * .22 + uCam.w * .03; float k = texture(uNoise, t * .5).r + texture(uNoise, -t * .37 + .3).g; c = mix(vec3(.02, .25, .33), vec3(.10, .48, .55), smoothstep(.8, 1.3, k)) * (.6 + dot(toLin(vC.rgb), vec3(.33)));
    N = normalize(N + vec3(k - 1., 0., texture(uNoise, t.yx * .5).g - .5) * .12); rough = .06; f0 = .05; em = vec3(.02, .20, .26) * night * power;
  } else if (m == 8) { // foliage
    float lf = texture(uNoise, vec2(vP.x + vP.y * .7, vP.z - vP.y * .4) / 2.1).b; float l2 = texture(uNoise, vP.xz / 7. + vP.y / 9.).r;
    c *= (.55 + .55 * lf + .45 * l2) * ao; c = mix(c, c * vec3(1.35, 1.12, .6), smoothstep(.55, .9, l2) * .4);
    N = normalize(N + (vec3(lf, l2, texture(uNoise, vP.zx / 2.6 + vP.y).b) - .5) * 1.1 * smoothstep(320., 30., dist));
    float back = pow(max(dot(-V, uSunDir.xyz), 0.), 3.); em = c * uSunCol.rgb * back * .16 * uSunDir.w; rough = .9; ao = mix(ao, 1., .25);
  } else if (m == 9) { em = vec3(1., .74, .42) * (.02 + night * 5.) * power; c = vec3(.75);
  } else if (m == 10) { em = c * (.10 + night * 2.0) * power; rough = .35;
  } else if (m == 11) { // paving
    vec2 q = vP.xz / 1.5; vec2 f = abs(fract(q) - .5); c *= (.84 + .22 * n1) * mix(1., .92 + .14 * hash12(floor(q)), fine); c *= 1. - .2 * fine * smoothstep(.47, .495, max(f.x, f.y));
  } else if (m == 12) { c *= .72 + .5 * texture(uNoise, vec2(vUV.x * .15, vUV.y * 1.3)).b; rough = .8;
  } else if (m == 13) { glass = .92; glassTint = mix(glassTint, c * .45, .5); vec2 q = abs(fract(vUV * .5) - .5); float l = fine * smoothstep(.46, .485, max(q.x, q.y)); glass *= 1. - l; c = mix(glassTint, vec3(.5), l); em = vec3(1., .78, .5) * .38 * night * power * litK * (1. - l);
  } else if (m == 14) { // asphalt yards; p1: 1 = parking bays, 2 = runway, 3 = court lines
    c = vec3(.062, .063, .067) * (.8 + .4 * texture(uNoise, vP.xz / 29.).r); vec2 w = fwidth(vUV);
    if (vM.y == 1u) { vec2 q = vec2(vUV.x / 2.6, vUV.y / 16.); float yy = abs(fract(q.y) - .5) * 16.; float bay = step(3., yy); float l = clamp((abs(fract(q.x) - .5) * 2.6 - 1.24) / max(w.x, .001) + .5, 0., 1.) * min(1., .12 / max(w.x, .001)); c = mix(c, vec3(.6), bay * l * .85); }
    if (vM.y == 2u) { float L = float(vM.z) * 4., W = float(vM.w); vec2 q = vec2(vUV.x, vUV.y - W * .5); float cl = step(abs(q.y), .5) * step(fract(q.x / 50.), .6); float ed = step(abs(abs(q.y) - W * .5 + 1.5), .5); float e = min(q.x, L - q.x); float th = step(8., e) * step(e, 34.) * step(.5, fract(q.y / 3.6)) * step(abs(q.y), W * .5 - 3.); float td = step(70., e) * step(e, 100.) * step(abs(abs(q.y) - W * .2), 2.2); c = mix(c, vec3(.68), clamp(cl * step(44., e) + ed + th + td, 0., 1.)); c *= 1. - .35 * smoothstep(5., 1., abs(abs(q.y) - 3.)) * smoothstep(40., 90., e) * smoothstep(260., 120., e); }
    rough = mix(.88, .3, uAmbSky.w);
  } else if (m == 15) { // sports turf with mowing stripes
    float s = step(.5, fract(vUV.x / 12.)); c = mix(vec3(.060, .150, .030), vec3(.095, .205, .045), s) * (.85 + .3 * texture(uNoise, vP.xz / 5.).b); if (vC.r > vC.g) c = toLin(vC.rgb) * (.85 + .3 * n1);
  } else if (m == 16) { float b = pow(max(sin(uCam.w * 2.6 + vSeed * 9.), 0.), 6.); em = vec3(1., .06, .03) * (.4 + 5. * b) * (.15 + night); c = vec3(.4, .02, .02);
  } else if (m == 17) { rough = .28; f0 = .07; c *= .95; // vehicle paint / clothing
  } else if (m == 18) { c = vec3(.8); em = vec3(1., .93, .78) * (.05 + 5. * night);
  } else if (m == 19) { float br = vB.a > .6 ? 1. : .22; c = vec3(.35, .01, .01); em = vec3(1., .03, .015) * (br * (.35 + 2.2 * night) + .02);
  } else if (m == 20) { c *= .6 + .6 * texture(uNoise, vec2(vP.x + vP.z, vP.y * .3) / 1.7).b;
  } else if (m == 21) { float b = step(.5, fract(uCam.w * 2.4 + (vUV.x > .5 ? .5 : 0.))); em = (vUV.x > .5 ? vec3(1., .04, .03) : vec3(.05, .15, 1.)) * b * 5.; c = vec3(.2);
  } else if (m == 22) { c = mix(vec3(.17, .15, .13), vec3(.27, .24, .21), n1); vec2 q = vec2(vUV.x, abs(vUV.y - .5)); float r = smoothstep(.03, .0, abs(q.y - .18)); c = mix(c * (.7 + .5 * step(.5, fract(q.x * 1.4)) * step(q.y, .32)), vec3(.45, .42, .4), r);
  } else if (m == 23) { float h = hash12(floor(vP.xz * 2.6)); c = mix(c, h < .33 ? vec3(.7, .06, .08) : h < .66 ? vec3(.8, .5, .03) : vec3(.45, .1, .5), step(.35, hash12(floor(vP.xz * 5.)))) * (.7 + .4 * n1);
  } else if (m == 24) { // traffic signal lens
#ifdef INSTANCED
    float ph = fract(uCam.w / 24. + (vB.r > .5 ? .5 : 0.)); int on = ph < .42 ? 2 : ph < .5 ? 1 : 0; vec3 lc = vM.y == 0u ? vec3(1., .05, .03) : vM.y == 1u ? vec3(1., .5, .04) : vec3(.05, 1., .35); em = lc * (int(vM.y) == on ? 3.2 : .02); c = lc * .08;
#endif
  } else if (m == 25) { // tunnel lining and equipment: p1 finish, p2 lamp level, p3 corridor
    if (uMisc.w > .5 && N.y < -.2) discard; // lift the roof off in the underground view
    c = finish(int(vM.y), c, vUV, n1, fine, rough, f0); float lv = vM.z == 0u ? .45 : float(vM.z) / 255.; em = c * vec3(1., .92, .80) * lv * 2.; gSun = 0.;
    if (uMisc.w > .5) { vec3 t = corridorTint(int(vM.w)); em = mix(em, t * (.10 + dot(em, vec3(.35))), .7) + t * .16 * pow(1. - abs(dot(N, V)), 2.); c *= .45; }
  } else if (m == 26) { gSun = 0.; em = c * (vM.y == 2u ? 5. : 2.6); 
  } else if (m == 27) { // architectural lighting: 1 warm, 2 cool, 3 colour cycle, 4 facade show
    float t = uCam.w; vec3 w = vM.y == 1u ? vec3(1., .62, .26) : vM.y == 2u ? vec3(.45, .72, 1.) : .5 + .5 * cos(6.283 * (vec3(0., .33, .67) + t * .05 + (vM.y == 4u ? vP.y * .012 : vSeed)));
    float k = vM.y == 4u ? .35 + .65 * smoothstep(.2, .8, .5 + .5 * sin(vP.y * .09 - t * 2.2 + vSeed * 20.)) : 1.; c = vec3(.35); em = w * k * night * 3.2;
  } else if (m == 28) { c = finish(int(vM.y), c, vUV, n1, fine, rough, f0);
  } else if (m == 29) { // distant tower silhouette
    vec2 q = vec2(abs(N.x) > .5 ? vP.z : vP.x, vH) / 4.; float side_ = step(abs(N.y), .6); vec2 e = fwidth(q); float av = smoothstep(.5, 1.6, max(e.x, e.y));
    float on = mix(step(.62, hash12(floor(q) + vSeed * 91.)), .32, av); em = vec3(1., .78, .5) * on * night * .55 * side_ * mix(step(.2, fract(q.y)), .8, av); c *= mix(1., mix(.55 + .45 * step(.62, fract(q.y)), .72, av), side_); rough = .3; f0 = .08;
    glass = .35 * side_;
  } else { c *= .90 + .18 * n1; }
  if (m != 1 && dead) c = mix(c, vec3(dot(c, vec3(.33))) * .6, .6);
#ifndef INSTANCED
  if (m != 7 && m != 13 && m != 8) c = snowify(c, N, .95);
#else
  if (m == 8) c = snowify(c, N, .8);
#endif
  if (glass > .01) {
    // sky reflection with a suggestion of a skyline
    vec3 R = reflect(-V, N); float fr = .05 + .95 * pow(1. - max(dot(N, V), 0.), 5.); rough = mix(rough, .12, glass);
#if REFLECT > 0
    vec3 sk = skyBase(normalize(vec3(R.x, abs(R.y) + .02, R.z)));
#if QUALITY > 1
    float line = texture(uNoise, vec2(atan(R.x, R.z) * .9, .13)).r * .32; sk = mix(sk * .42, sk, smoothstep(line - .02, line + .05, R.y + .08));
    sk += texture(uNoise, R.xz / (abs(R.y) + .35) * .11).r * uHorizon.rgb * .16 * uSunDir.w;
#endif
#else
    vec3 sk = uHorizon.rgb;
#endif
    em += sk * (fr + (m == 1 && ((vM.y & 15u) == 2u || (vM.y & 15u) == 7u || (vM.y & 15u) == 13u) ? .26 : .12)) * glass * (dead ? .2 : 1.); f0 = mix(f0, .06, glass);
  }
#ifndef INSTANCED
  if (uOverlay.x > 0. && uGhost.a <= 0.) {
    float l = dot(c, vec3(.3, .6, .1)); vec3 o = overlayColor(vP.xz); c = mix(mix(c, vec3(l), .8), o * (.35 + l * 1.3), .58 * uOverlay.x); em = em * .25 + o * .035;
  }
  float ground = vP.y - hAt(vP.xz);
#else
  float ground = vH;
  if (uOverlay.x > 0.) { float l = dot(c, vec3(.3, .6, .1)); c = mix(c, vec3(l), .55 * uOverlay.x); }
#endif
  ao *= mix(.62, 1., smoothstep(-.3, 3.2, ground));
  if (uGhost.a > 0.) {
    float rim = pow(1. - abs(dot(N, V)), 2.); vec3 g = mix(c, uGhost.rgb, .62) * (.45 + .6 * max(dot(N, uSunDir.xyz), 0.)) * (.7 + uSunDir.w) + uGhost.rgb * (.16 + rim * .6);
    emit(g, uGhost.a); return;
  }
  vec3 col = shade(c, N, vP, rough, f0, ao, em, ground, 0.);
  if (selected) { float rim = pow(1. - abs(dot(N, V)), 1.6); col = mix(col, vec3(1., .66, .16) * .8, .14 + .10 * uShadowP.w) + vec3(1., .58, .12) * rim * (.5 + .4 * uShadowP.w); }
  emit(applyFog(col, vP), uMisc.y);
}
`;

/** Terrain casts no shadow where the ground map cuts it open for tunnel approaches. */
export const TERRAIN_DEPTH_FS = `in vec3 vP; uniform sampler2D uGround; out vec4 oColor;
void main(){ if (texture(uGround, vP.xz / 5000. + .5).a > .5) discard; oColor = vec4(1.); }
`;

export const DEPTH_FS = `
out vec4 oColor;
void main(){ oColor = vec4(1.); }
`;

/* ================================================================== */
/* Grass tufts (fully GPU placed)                                      */
/* ================================================================== */

export const GRASS_VS = COMMON + HEIGHT + SKY + `
layout(location=0) in vec4 aBlade; // x side, y height 0..1, z blade angle, w offset
uniform mat4 uPV; uniform vec4 uGrass; // grid n, spacing, radius, density
uniform sampler2D uGround;
` + GROUND_MATS + `
out vec3 vP; out vec3 vC; out float vY;
void main(){
  int n = int(uGrass.x); vec2 cell = floor(uCam.xz / uGrass.y) + vec2(gl_InstanceID % n, gl_InstanceID / n) - float(n / 2);
  float r1 = hash12(cell), r2 = hash12(cell + 91.7), r3 = hash12(cell * 1.3 + 17.);
  vec2 p = (cell + vec2(r1, r2)) * uGrass.y; float d = distance(uCam.xz, p);
  float keep = step(r3, uGrass.w) * step(max(abs(p.x), abs(p.y)), 2495.);
  vec2 tc = (p + 2500.) / 5000. * (256. / 257.) + .5 / 257.; vec4 A = texture(uSplatA, tc), B = texture(uSplatB, tc);
  vec4 gm = texture(uGround, p / 5000. + .5); float h = hAt(p);
  float w = A.r + B.r * .7; keep *= step(.45, w) * step(gm.r, .36) * step(gm.g, .22) * step(gm.a, .1) * step(uFog.w + 1.4, h) * step(.9, texture(uTNormal, tc).r * 0. + 1.);
  float size = keep * (1. - smoothstep(uGrass.z * .6, uGrass.z, d)) * (.55 + .75 * r2) * (1. - uAmbGnd.w * .7);
  if (size < .02) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float a = r1 * 6.28 + aBlade.z; vec2 dir = vec2(cos(a), sin(a));
  vec3 q = vec3(dir.x * aBlade.x * .026 + cos(aBlade.w + r2 * 9.) * .24, aBlade.y * .33, dir.y * aBlade.x * .026 + sin(aBlade.w + r2 * 9.) * .24) * size * 1.35;
  float sw = sin(uCam.w * 2.1 + p.x * .35 + p.y * .27) * .5 + .6; q.xz += (uWind.xy * uWind.z * .10 * sw + dir.yx * vec2(.10, -.10)) * aBlade.y * aBlade.y * size;
  vP = vec3(p.x, h, p.y) + q; vY = aBlade.y; vC = grassColor(p, texture(uNoise, p / 190.).r) * mix(.8, 1.4, aBlade.y) * (.8 + .4 * r3);
  gl_Position = uPV * vec4(vP, 1.);
}
`;
export const GRASS_FS = COMMON + SKY + SHADOW + LIGHT + `
in vec3 vP; in vec3 vC; in float vY;
void main(){ vec3 c = snowify(vC, vec3(0,1,0), .7); if (uOverlay.x > 0.) c = mix(vec3(dot(c, vec3(.33))), overlayColor(vP.xz) * .3, .6);
  emit(applyFog(shade(c, vec3(0., 1., 0.), vP, .9, .02, mix(.55, 1., vY), vec3(0.), 0., 0.), vP), uMisc.y); }
`;

/* ================================================================== */
/* Water                                                               */
/* ================================================================== */

export const WATER_VS = COMMON + `
layout(location=0) in vec2 aPos; uniform mat4 uPV; out vec3 vP;
void main(){ vP = vec3(aPos.x, uFog.w, aPos.y); gl_Position = uPV * vec4(vP, 1.); }
`;
export const WATER_FS = FULL_FS + HEIGHT + `
in vec3 vP; uniform sampler2D uSceneColor; uniform highp sampler2D uSceneDepth; uniform vec2 uRes; uniform float uSSR;
vec2 wav(vec2 p, float t){
  vec2 a = texture(uNoise, p / 41. + vec2(t * .011, t * .007)).rg + texture(uNoise, p / 17. - vec2(t * .017, -t * .012)).gr;
#if WATERQ > 0
  a += (texture(uNoise, p / 6.3 + vec2(-t * .03, t * .035)).rg - .5) * .6;
#endif
#if WATERQ > 1
  a += texture(uNoise, p / 190. + t * .003).gr - .5;
#endif
  return a - 1.;
}
void main(){
  float h = worldH(vP.xz); float depth = uFog.w - h; if (depth < -.25) discard;
  float dist = length(uCam.xyz - vP); vec3 V = normalize(uCam.xyz - vP); float t = uCam.w;
  float amp = (.16 + uWind.z * .12) * mix(1., .32, smoothstep(150., 2200., dist)) * smoothstep(-.2, 3., depth);
  vec2 g = wav(vP.xz, t); vec3 N = normalize(vec3(g.x * amp, 1., g.y * amp));
  float fr = .02 + .98 * pow(1. - max(dot(N, V), 0.), 5.);
  vec3 R = reflect(-V, N); R.y = abs(R.y) + .01; vec3 refl = skyBase(normalize(R));
#if REFLECT > 0
  if (uSSR > .5 && dist < 1800.) {
    // short screen-space march for shoreline reflections
    vec3 rp = vP; float stp = 1.5 + dist * .02; vec3 rd = normalize(vec3(R.x, R.y, R.z));
#if REFLECT > 1
    const int STEPS = 26;
#else
    const int STEPS = 14;
#endif
    for (int i = 0; i < STEPS; i++) {
      rp += rd * stp; stp *= 1.22; vec4 q = uVP * vec4(rp, 1.); if (q.w <= 0.) break; vec3 s = q.xyz / q.w * .5 + .5;
      if (s.x < 0. || s.x > 1. || s.y < 0. || s.y > 1.) break;
      float z = texture(uSceneDepth, s.xy).r; if (z >= 1.) continue;
      vec4 wp = uInvVP * vec4(s.xy * 2. - 1., z * 2. - 1., 1.); wp /= wp.w; float sd = length(wp.xyz - uCam.xyz), rdz = length(rp - uCam.xyz);
      if (sd < rdz && rdz - sd < stp * 2.2 + 1.5) { float e = max(abs(s.x - .5), abs(s.y - .5)); refl = mix(texture(uSceneColor, s.xy).rgb / OUT_SCALE, refl, smoothstep(.38, .5, e)); break; }
    }
  }
#endif
  float sh = shadowAt(vP, vec3(0, 1, 0)) * cloudShadow(vP.xz);
  vec3 amb = uAmbSky.rgb + uSunCol.rgb * max(uSunDir.y, 0.) * .32 * sh;
  float dd = max(depth, 0.);
  vec3 deep = vec3(.010, .052, .078), shallow = vec3(.055, .225, .215);
  vec3 body = mix(shallow, deep, 1. - exp(-dd * .30)) * amb * 1.25;
  vec3 c = mix(body, refl, fr * .92);
  vec3 L = uSunDir.xyz; float sp = pow(max(dot(reflect(-L, N), V), 0.), mix(420., 90., smoothstep(100., 2000., dist))); c += uSunCol.rgb * sp * 1.6 * sh;
#if WATERQ > 0
  // foam: rolling bands towards the shore plus whitecaps in wind
  float fn = texture(uNoise, vP.xz / 8. + t * .012).r * .6 + texture(uNoise, vP.xz / 2.6 - t * .02).b * .4;
  float bandF = sin(dd * 3.2 + t * .9 + fn * 5.) * .5 + .5; float foam = smoothstep(1.5, 0., dd) * smoothstep(.45, .78, fn * .75 + bandF * .35);
  foam = max(foam, smoothstep(.35, .05, dd) * .75);
  foam += smoothstep(.80, .92, texture(uNoise, vP.xz / 27. + uWind.xy * t * .02).r) * smoothstep(.55, 1.1, uWind.z) * .5 * smoothstep(900., 200., dist);
  c = mix(c, vec3(.80, .86, .88) * amb * .95, clamp(foam, 0., 1.) * .75);
#endif
  float lamp = groundAt(vP.xz).b; c += vec3(1., .66, .34) * lamp * uMisc.x * .25;
  float a = mix(.30, 1., 1. - exp(-dd * .85)); a = max(a, fr); a *= smoothstep(-.25, .12, depth);
  if (uOverlay.x > 0.) c = mix(c, vec3(dot(c, vec3(.33))) * vec3(.75, .9, 1.), .55 * uOverlay.x);
  emit(applyFog(c, vP), a * uMisc.y);
}
`;

/* ================================================================== */
/* Sky                                                                 */
/* ================================================================== */

export const FULLSCREEN_VS = `
out vec2 vUV;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUV = p; gl_Position = vec4(p * 2. - 1., 1., 1.); }
`;

export const SKY_FS = COMMON + SKY + `
in vec2 vUV; out vec4 oColor;
void main(){
  vec4 a = uInvVP * vec4(vUV * 2. - 1., 1., 1.); vec3 d = normalize(a.xyz / a.w - uCam.xyz);
  vec3 c = skyBase(vec3(d.x, max(d.y, .012), d.z));
  float night = uSunCol.w;
  // stars
  if (night > .05 && d.y > 0.) {
    vec3 q = d * 210.; vec3 i = floor(q); vec3 f = fract(q) - .5; float h = hash12(i.xy + i.z * 57.3); float s = step(.9915, h) * smoothstep(.34, .0, length(f + (h - .996) * 30. * .2));
    c += s * night * (1. - uZenith.w) * smoothstep(0., .25, d.y) * mix(vec3(.7, .8, 1.), vec3(1., .85, .7), fract(h * 991.)) * (.7 + .5 * sin(uCam.w * 2. + h * 9000.));
    c += texture(uNoise, d.xz / (d.y + .6) * .35).r * smoothstep(.55, .0, abs(dot(d, normalize(vec3(.5, .35, -.6))))) * vec3(.018, .02, .034) * night * (1. - uZenith.w) * smoothstep(0., .3, d.y);
  }
  // sun and moon discs
  float s = dot(d, uTrueSun.xyz); c += vec3(1., .86, .62) * smoothstep(.99965, .99985, s) * 26. * (1. - uZenith.w * .9) * step(-.02, d.y) * smoothstep(-.06, .03, uTrueSun.y);
  vec3 md = normalize(vec3(-uTrueSun.x, max(-uTrueSun.y, .12), -uTrueSun.z + .25)); float mo = dot(d, md);
  if (mo > .9990) { float r = smoothstep(.99955, .99968, mo); c = mix(c, vec3(.92, .94, 1.) * (.65 + .5 * texture(uNoise, d.xy * 9.).r) * 1.4, r * night * (1. - uZenith.w * .8)); }
  c += vec3(.5, .6, .85) * pow(max(mo, 0.), 240.) * .11 * night;
  // cloud decks
  if (d.y > .015) {
    vec2 u = d.xz / (d.y + .11); vec2 w = uWind.xy * uCam.w * .0016;
    float n = texture(uNoise, u * .055 + w).r * .55 + texture(uNoise, u * .13 + w * 1.7 + .3).g * .28 + texture(uNoise, u * .37 + w * 2.6).r * .17;
    float cov = mix(.72, .20, uZenith.w); float k = smoothstep(cov, cov + .22, n);
#if QUALITY > 0
    vec2 ld = normalize(uSunDir.xz + 1e-4) * .02; float n2 = texture(uNoise, (u + ld * 14.) * .055 + w).r * .55 + texture(uNoise, (u + ld * 14.) * .13 + w * 1.7 + .3).g * .28 + n * .17;
    float edge = clamp((n - n2) * 5. + .55, 0., 1.);
#else
    float edge = .6;
#endif
    vec3 lit = uSunCol.rgb * .30 * mix(1., .35, uHorizon.w) + uAmbSky.rgb * .85, dark = uAmbSky.rgb * mix(.80, .42, uHorizon.w);
    vec3 cc = mix(dark, lit, edge) + uSunGlow.rgb * pow(max(s, 0.), 8.) * .35; cc *= 1. + uWind.w * 3.;
    c = mix(c, cc, k * smoothstep(.015, .16, d.y) * .92);
  }
  oColor = vec4(c * OUT_SCALE, 1.);
}
`;

/* ================================================================== */
/* Lines / translucent overlays, glow sprites, precipitation, smoke    */
/* ================================================================== */

export const FLAT_VS = `
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aC; uniform mat4 uPV; out vec4 vC;
void main(){ vC = aC; gl_Position = uPV * vec4(aPos, 1.); }
`;
export const FLAT_FS = `in vec4 vC; uniform vec2 uGain; out vec4 oColor;
void main(){ oColor = vec4(vC.rgb * vC.rgb * uGain.x * OUT_SCALE, vC.a * uGain.y); }`;

export const GLOW_VS = COMMON + `
layout(location=0) in vec4 iPos; layout(location=1) in vec4 iCol; uniform mat4 uPV; uniform vec2 uAspect; out vec2 vQ; out vec3 vC;
void main(){ vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vQ = q; float d = distance(uCam.xyz, iPos.xyz);
  float x = d / uFog.x; vC = iCol.rgb * iCol.a * exp(-pow(x * 1.35, 2.6) - d * uFog.y); vec4 c = uPV * vec4(iPos.xyz, 1.); float r = max(iPos.w / max(c.w, .1), .0016); c.xy += q * r * uAspect * c.w; c.z -= .0004 * c.w; gl_Position = c; }
`;
export const GLOW_FS = `in vec2 vQ; in vec3 vC; out vec4 oColor;
void main(){ float r = dot(vQ, vQ); if (r > 1.) discard; float k = (1. - r); k = k * k * k * .55 + smoothstep(.05, 0., r) * .8; oColor = vec4(vC * k * OUT_SCALE, 0.); }`;

export const RAIN_VS = COMMON + `
uniform mat4 uPV; uniform vec4 uRain; // box size, streak length, speed, snow
out float vA; out vec2 vQ;
void main(){
  int id = gl_InstanceID; vec3 r = vec3(hash12(vec2(id, 1.7)), hash12(vec2(id, 9.1)), hash12(vec2(id, 23.9))); float B = uRain.x;
  vec3 drift = vec3(uWind.x * uWind.z * 5., -uRain.z * (.85 + .3 * r.y), uWind.y * uWind.z * 5.); vec3 o = r * B + drift * uCam.w;
  if (uRain.w > .5) o.xz += sin(uCam.w * vec2(1.1, .9) + r.xy * 30.) * .5;
  vec3 c = uCam.xyz + mod(o - uCam.xyz, B) - B * .5; vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1); vQ = q * 2. - 1.;
  vec3 view = normalize(c - uCam.xyz); vec3 up = uRain.w > .5 ? normalize(cross(view, vec3(.3, .1, .9))) : normalize(drift); vec3 side = normalize(cross(view, up)); float w = uRain.w > .5 ? .035 : .008;
  float d = distance(c, uCam.xyz); w *= 1. + d * .05; vec3 P = c + side * (q.x - .5) * w * 2. + up * (q.y - .5) * (uRain.w > .5 ? w * 2. : uRain.y); vA = smoothstep(B * .5, B * .2, d) * smoothstep(.4, 1.6, d); gl_Position = uPV * vec4(P, 1.);
}
`;
export const RAIN_FS = COMMON + `in float vA; in vec2 vQ; uniform vec4 uRain; out vec4 oColor;
void main(){ float k = uRain.w > .5 ? smoothstep(1., .2, dot(vQ, vQ)) * .85 : (1. - abs(vQ.x)) * .30; vec3 c = uHorizon.rgb * .8 + uAmbSky.rgb * .6 + vec3(.02); oColor = vec4(c * OUT_SCALE, vA * k); }`;

export const SMOKE_VS = COMMON + `
layout(location=0) in vec4 iPos; layout(location=1) in vec4 iCol; uniform mat4 uPV; out vec2 vQ; out vec4 vC;
void main(){ int k = gl_InstanceID % 10; float t = fract(uCam.w * .045 + float(k) * .1); vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vQ = q;
  float s = iPos.w * (.8 + t * 5.); vec3 c = iPos.xyz + vec3(uWind.x, 0., uWind.y) * uWind.z * t * 42. + vec3(0., t * (26. + iPos.w * 5.), 0.); c.xz += sin(vec2(k, k * 3) + t * 5.) * iPos.w * .5 * t;
  vec3 r = vec3(uView[0][0], uView[1][0], uView[2][0]), u = vec3(uView[0][1], uView[1][1], uView[2][1]); float d = distance(c, uCam.xyz);
  vC = vec4(iCol.rgb * (uAmbSky.rgb + uSunCol.rgb * .22), iCol.a * (1. - t) * smoothstep(0., .08, t) * exp(-pow(d / uFog.x * 1.35, 2.6))); gl_Position = uPV * vec4(c + (r * q.x + u * q.y) * s, 1.); }
`;
export const SMOKE_FS = COMMON + `in vec2 vQ; in vec4 vC; uniform sampler2D uNoise; out vec4 oColor;
void main(){ float r = length(vQ); float n = texture(uNoise, vQ * .12 + vC.a).r; float a = smoothstep(1., .15, r + (n - .5) * .5) * vC.a; oColor = vec4(vC.rgb * (.8 + .3 * n) * OUT_SCALE, a); }`;

/** Rasterises roads / building footprints / lamps into the world ground map. */
export const GROUNDMAP_VS = `
layout(location=0) in vec2 aPos; layout(location=1) in vec4 aV; out vec4 vV;
void main(){ vV = aV; gl_Position = vec4(aPos / 2500., 0., 1.); }
`;
export const GROUNDMAP_FS = `in vec4 vV; uniform int uMode; out vec4 oColor;
void main(){
  if (uMode == 0) { float e = (vV.y - abs(vV.x)); oColor = vec4(clamp(.5 + (e + vV.z) / 16., 0., 1.), 0., 0., 0.); }       // road field, 16 m ramp
  else if (uMode == 1) { vec2 d = vV.zw - abs(vV.xy); float e = min(d.x, d.y); oColor = vec4(0., clamp(.5 + e / 14., 0., 1.), 0., 0.); }
  else if (uMode == 2) { float r = dot(vV.xy, vV.xy); float k = max(1. - r, 0.); oColor = vec4(0., 0., k * k * vV.z, 0.); }
  else { oColor = vec4(0., 0., 0., clamp(.5 + (vV.y - abs(vV.x)) / 16., 0., 1.)); }
}`;

/* ================================================================== */
/* Post processing                                                     */
/* ================================================================== */

export const SSAO_FS = COMMON + `
in vec2 vUV; uniform highp sampler2D uSceneDepth; uniform vec2 uRes; out vec4 oColor;
vec3 wp(vec2 u){ float z = texture(uSceneDepth, u).r; vec4 p = uInvVP * vec4(vec3(u, z) * 2. - 1., 1.); return p.xyz / p.w; }
void main(){
  float z = texture(uSceneDepth, vUV).r; if (z >= .99999) { oColor = vec4(1.); return; }
  vec3 P = wp(vUV); vec2 e = 1. / uRes; vec3 a = wp(vUV + vec2(e.x, 0.)) - P, b = P - wp(vUV - vec2(e.x, 0.)), c = wp(vUV + vec2(0., e.y)) - P, d = P - wp(vUV - vec2(0., e.y));
  vec3 dx = dot(a, a) < dot(b, b) ? a : b, dy = dot(c, c) < dot(d, d) ? c : d; vec3 N = normalize(cross(dx, dy)); float dist = length(P - uCam.xyz); vec3 V = (uCam.xyz - P) / dist; if (dot(N, V) < 0.) N = -N;
  float R = clamp(dist * .012, .7, 7.); float pr = min(R / dist * 1.1, .09); float rot = hash12(gl_FragCoord.xy) * 6.283; float o = 0.; float asp = uRes.x / uRes.y;
  for (int i = 0; i < 10; i++) { float t = (float(i) + .5) / 10.; float an = rot + float(i) * 2.39996; vec2 u = vUV + vec2(cos(an), sin(an) * asp) * pr * sqrt(t);
    vec3 q = wp(u) - P; float l = length(q) + 1e-4; float nd = dot(N, q / l); o += max(nd - .10, 0.) * smoothstep(R * 2.2, R * .3, l); }
  oColor = vec4(clamp(1. - o / 10. * 2.3, 0., 1.));
}`;
export const BLOOM_DOWN_FS = `in vec2 vUV; uniform sampler2D uExtra; uniform vec4 uP; out vec4 oColor;
void main(){ vec2 e = uP.xy; vec3 c = texture(uExtra, vUV + e * vec2(-1, -1)).rgb + texture(uExtra, vUV + e * vec2(1, -1)).rgb + texture(uExtra, vUV + e * vec2(-1, 1)).rgb + texture(uExtra, vUV + e * vec2(1, 1)).rgb; c *= .25;
  if (uP.z > 0.) { c = min(c / OUT_SCALE, vec3(24.)); float l = max(c.r, max(c.g, c.b)); c *= smoothstep(uP.z, uP.z * 2.2, l) * OUT_SCALE; } oColor = vec4(c, 1.); }`;
export const BLOOM_UP_FS = `in vec2 vUV; uniform sampler2D uExtra; uniform vec4 uP; out vec4 oColor;
void main(){ vec2 e = uP.xy; vec3 c = texture(uExtra, vUV).rgb * 4.; c += (texture(uExtra, vUV + vec2(e.x, 0.)).rgb + texture(uExtra, vUV - vec2(e.x, 0.)).rgb + texture(uExtra, vUV + vec2(0., e.y)).rgb + texture(uExtra, vUV - vec2(0., e.y)).rgb) * 2.;
  c += texture(uExtra, vUV + e).rgb + texture(uExtra, vUV - e).rgb + texture(uExtra, vUV + vec2(e.x, -e.y)).rgb + texture(uExtra, vUV + vec2(-e.x, e.y)).rgb; oColor = vec4(c / 16. * uP.w, 1.); }`;

export const COMPOSITE_FS = COMMON + `
in vec2 vUV; uniform sampler2D uSceneColor; uniform highp sampler2D uSceneDepth; uniform sampler2D uAO; uniform sampler2D uBloom;
uniform vec4 uFx; // ao, bloom, volumetric, exposure
uniform vec4 uFx2; // motion blur, dof, vignette/grade, focus distance
uniform mat4 uPrevVP; uniform vec2 uRes; out vec4 oColor;
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }
void main(){
  vec3 c; float z = 1.; bool needZ = uFx.x > 0. || uFx.z > 0. || uFx2.x > 0. || uFx2.y > 0.; if (needZ) z = texture(uSceneDepth, vUV).r;
  c = texture(uSceneColor, vUV).rgb;
  vec4 wp = vec4(0.); if (needZ) { wp = uInvVP * vec4(vec3(vUV, z) * 2. - 1., 1.); wp /= wp.w; } float dist = length(wp.xyz - uCam.xyz);
  if (uFx2.y > 0. && z < 1.) { // depth of field: gather with a circle of confusion around the camera target
    float coc = clamp(abs(dist - uFx2.w) / max(dist, 1.) - .38, 0., 1.) * uFx2.y; if (coc > .02) { float w = 1.; for (int i = 0; i < 14; i++) { float a = float(i) * 2.39996, r = sqrt((float(i) + .5) / 14.) * coc * 6.; vec2 o = vec2(cos(a), sin(a)) * r / uRes; vec3 s = texture(uSceneColor, vUV + o).rgb; c += min(s, vec3(8.)); w += 1.; } c /= w; }
  }
  if (uFx2.x > 0.) { vec4 pp = uPrevVP * vec4(wp.xyz, 1.); vec2 v = (vUV - (pp.xy / pp.w * .5 + .5)) * uFx2.x; float l = length(v); if (pp.w > 0. && l > .0008) { v *= min(1., .035 / l); vec3 s = c; for (int i = 1; i < 7; i++) s += texture(uSceneColor, vUV - v * float(i) / 6.).rgb; c = s / 7.; } }
  c /= OUT_SCALE;
  if (uFx.x > 0. && z < 1.) { vec2 e = 1.5 / uRes; float a = (texture(uAO, vUV + e * vec2(-1, -.5)).r + texture(uAO, vUV + e * vec2(.5, -1)).r + texture(uAO, vUV + e * vec2(1, .5)).r + texture(uAO, vUV + e * vec2(-.5, 1)).r) * .25; c *= mix(1., a, uFx.x * smoothstep(uFog.x * .7, uFog.x * .12, dist)); }
  if (uFx.y > 0.) c += texture(uBloom, vUV).rgb / OUT_SCALE * uFx.y;
  if (uFx.z > 0.) { // screen-space light shafts
    vec4 sp = uVP * vec4(uCam.xyz + uTrueSun.xyz * 1000., 1.); if (sp.w > 0.) { vec2 su = sp.xy / sp.w * .5 + .5; float vis = smoothstep(1.5, .4, length(su - .5)); if (vis > 0.) { vec2 d = (su - vUV) / 18.; vec2 u = vUV + d * hash12(gl_FragCoord.xy); float a = 0.; for (int i = 0; i < 18; i++) { a += step(.99999, texture(uSceneDepth, clamp(u, 0., 1.)).r) * (1. - float(i) / 26.); u += d; } vec4 far = uInvVP * vec4(vUV * 2. - 1., 1., 1.); vec3 dir = normalize(far.xyz / far.w - uCam.xyz); float ph = pow(max(dot(dir, uTrueSun.xyz), 0.), 7.); c += uSunGlow.rgb * a / 18. * ph * vis * uFx.z; } } }
  c *= uFx.w;
  c = aces(c * .82);
  if (uFx2.z > 0.) { float l = dot(c, vec3(.2126, .7152, .0722)); c = mix(vec3(l), c, 1.04); c = mix(c, c * c * (3. - 2. * c), .16); c *= mix(vec3(.96, .99, 1.05), vec3(1.03, 1.005, .965), smoothstep(.1, .75, l)); vec2 q = vUV - .5; c *= 1. - dot(q, q) * .42 * uFx2.z; }
  c = pow(max(c, 0.), vec3(1. / 2.2)); c += (hash12(gl_FragCoord.xy + fract(uCam.w)) - .5) / 255.;
  oColor = vec4(c, dot(c, vec3(.299, .587, .114)));
}`;

export const FXAA_FS = `in vec2 vUV; uniform sampler2D uExtra; uniform vec2 uRes; uniform float uOn, uSharp; out vec4 oColor;
void main(){
  vec4 m = texture(uExtra, vUV); vec2 e = 1. / uRes;
  if (uSharp > 0.) { // contrast-adaptive sharpen while the internal image is being upscaled
    vec3 n = texture(uExtra, vUV + vec2(0., e.y)).rgb, s = texture(uExtra, vUV - vec2(0., e.y)).rgb, w = texture(uExtra, vUV - vec2(e.x, 0.)).rgb, x = texture(uExtra, vUV + vec2(e.x, 0.)).rgb;
    vec3 lo = min(m.rgb, min(min(n, s), min(w, x))), hi = max(m.rgb, max(max(n, s), max(w, x))); vec3 k = sqrt(clamp(min(lo, 1. - hi) / max(hi, vec3(.004)), 0., 1.)) * -.2 * uSharp;
    vec3 r = clamp((m.rgb + (n + s + w + x) * k) / (1. + 4. * k), 0., 1.); if (uOn < .5) { oColor = vec4(r, 1.); return; } m.rgb = mix(m.rgb, r, .8);
  }
  if (uOn < .5) { oColor = vec4(m.rgb, 1.); return; }
  float nw = texture(uExtra, vUV + e * vec2(-1, -1)).a, ne = texture(uExtra, vUV + e * vec2(1, -1)).a, sw = texture(uExtra, vUV + e * vec2(-1, 1)).a, se = texture(uExtra, vUV + e).a;
  float lo = min(m.a, min(min(nw, ne), min(sw, se))), hi = max(m.a, max(max(nw, ne), max(sw, se))); if (hi - lo < max(.035, hi * .10)) { oColor = vec4(m.rgb, 1.); return; }
  vec2 d = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se)); float r = max((nw + ne + sw + se) * .25 * .125, 1. / 128.); float k = 1. / (min(abs(d.x), abs(d.y)) + r); d = clamp(d * k, -8., 8.) * e;
  vec3 a = .5 * (texture(uExtra, vUV + d * (1. / 3. - .5)).rgb + texture(uExtra, vUV + d * (2. / 3. - .5)).rgb); vec3 b = a * .5 + .25 * (texture(uExtra, vUV - d * .5).rgb + texture(uExtra, vUV + d * .5).rgb);
  float lb = dot(b, vec3(.299, .587, .114)); oColor = vec4(lb < lo || lb > hi ? a : b, 1.);
}`;
