import { parseHexColorRgb } from "./prismDitherCanvas.ts";

/**
 * Obsidian Prism 切工白水晶棱镜条(移植自 RMvdesi/obsidian-prism `crystal-prism-core.js`)。
 * 支持 WebGL2 实时 Voronoi 晶面光学着色 + 指针近场柯西色散 + 4 路异步星芒,并在无 WebGL2 时自动降级为 2D 切面渲染。
 * 不在模块顶层访问 document/window,确保 SSR 与 Node 测试环境安全。
 */

export interface PrismCrystalState {
  readonly isDark: boolean;
  readonly reduceMotion: boolean;
  readonly fillRatio: number;
  readonly accentColor?: string | undefined;
}

export interface PrismCrystalController {
  readonly step: (dtSec?: number) => boolean;
  readonly isIdle: () => boolean;
  readonly setReduceMotion: (flag: boolean) => void;
  readonly setPointerClient: (clientX: number, clientY: number) => void;
  readonly wake: () => void;
  readonly dispose: () => void;
}

const PROXIMITY_RADIUS_PX = 105;
const PROXIMITY_ATTACK_SEC = 0.045;
const PROXIMITY_RELEASE_SEC = 0.28;
const WAKE_DURATION_SEC = 0.7;
const TWO_PI = Math.PI * 2;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

type RgbFloat3 = readonly [number, number, number];
type Spectrum4 = readonly [RgbFloat3, RgbFloat3, RgbFloat3, RgbFloat3];

const DEFAULT_GL_SPECTRUM: Spectrum4 = [
  [0.298, 0.553, 0.965],
  [0.608, 0.447, 0.796],
  [0.851, 0.396, 0.439],
  [0.949, 0.722, 0.294],
];

const DEFAULT_FALLBACK_HEX = ["#4c8df6", "#9b72cb", "#d96570", "#f2b84b"] as const;

function buildSpectrum(accentColor: string | undefined): {
  readonly gl: Spectrum4;
  readonly hex: readonly [string, string, string, string];
  readonly accentFlag: number;
} {
  const rgb = parseHexColorRgb(accentColor);
  if (rgb === undefined) {
    return { gl: DEFAULT_GL_SPECTRUM, hex: DEFAULT_FALLBACK_HEX, accentFlag: 0 };
  }
  const [r, g, b] = rgb.map((c) => c / 255) as [number, number, number];
  const mix = (t: number, target: number): RgbFloat3 => [
    r + (target - r) * t,
    g + (target - g) * t,
    b + (target - b) * t,
  ];
  const toHex = (c: RgbFloat3) =>
    `#${c
      .map((v) =>
        Math.round(clamp(v, 0, 1) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  const s0 = mix(0.24, 0.06);
  const s1: RgbFloat3 = [r, g, b];
  const s2 = mix(0.32, 0.95);
  const s3 = mix(0.62, 1.0);
  return {
    gl: [s0, s1, s2, s3],
    hex: [toHex(s0), toHex(s1), toHex(s2), toHex(s3)],
    accentFlag: 2,
  };
}

function computeProximityFactor(
  localX: number,
  localY: number,
  width: number,
  height: number,
  radius = PROXIMITY_RADIUS_PX,
): number {
  if (!Number.isFinite(localX) || !Number.isFinite(localY) || localX < -2000 || localY < -2000) {
    return 0;
  }
  const w = Math.max(2, width);
  const h = Math.max(2, height);
  const capR = Math.min(w, h) * 0.5;
  const cx = localX - w * 0.5;
  const cy = localY - h * 0.5;
  const dx = Math.max(0, Math.abs(cx) - Math.max(0, w * 0.5 - capR));
  const dist = Math.hypot(dx, Math.abs(cy)) - capR;
  if (dist <= 0) return 1;
  if (dist >= radius) return 0;
  const u = 1 - dist / radius;
  return u * u * (3 - 2 * u);
}

const GLINT_ANCHORS = [
  { u: 0.17, v: 0.3, freq: 0.2718282, phase: 0.15, wobFreq: 0.0713, wobAmp: 0.55, wobPhase: 0.4 },
  { u: 0.41, v: 0.64, freq: 0.381966, phase: 1.72, wobFreq: 0.0527, wobAmp: 0.62, wobPhase: 2.1 },
  { u: 0.63, v: 0.32, freq: 0.2236068, phase: 3.29, wobFreq: 0.0891, wobAmp: 0.48, wobPhase: 4.3 },
  { u: 0.83, v: 0.62, freq: 0.3141593, phase: 4.86, wobFreq: 0.0618, wobAmp: 0.58, wobPhase: 5.6 },
] as const;

const REDUCED_GLINT_INTENSITY = [0, 0.42, 0.24, 0] as const;

function fillGlintIntensities(timeSec: number, reduceMotion: boolean, out: Float32Array): void {
  if (reduceMotion) {
    for (let i = 0; i < 4; i += 1) out[i] = REDUCED_GLINT_INTENSITY[i]!;
    return;
  }
  const t = Math.max(0, timeSec);
  for (let i = 0; i < 4; i += 1) {
    const a = GLINT_ANCHORS[i]!;
    const wob = a.wobAmp * Math.sin(t * TWO_PI * a.wobFreq + a.wobPhase);
    const wave = Math.sin(t * TWO_PI * a.freq + a.phase + wob);
    out[i] = wave > 0 ? Math.pow(wave, 16) : 0;
  }
}

const VS_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 u_res;
uniform float u_dpr;
uniform float u_time;
uniform float u_dark;
uniform vec2 u_pointer;
uniform float u_proximity;
uniform float u_reduce;
uniform vec4 u_glints;
uniform vec4 u_glintU;
uniform vec4 u_glintV;
uniform vec2 u_wake;
uniform float u_accent;
uniform float u_ambient;
uniform vec3 u_sp0;
uniform vec3 u_sp1;
uniform vec3 u_sp2;
uniform vec3 u_sp3;

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void fVor(vec2 p, out vec2 cId, out vec2 nbId, out vec2 eN, out float eD) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  vec2 mg = vec2(0.0);
  vec2 mr = vec2(0.0);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = 0.12 + 0.76 * hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) { md = d; mr = r; mg = g; }
    }
  }
  cId = n + mg;
  nbId = cId;
  eN = vec2(1.0, 0.0);
  eD = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) continue;
      vec2 g = mg + vec2(float(i), float(j));
      vec2 o = 0.12 + 0.76 * hash22(n + g);
      vec2 r = g + o - f;
      vec2 dr = r - mr;
      float d2 = dot(dr, dr);
      if (d2 > 0.00001) {
        vec2 nn = dr * inversesqrt(d2);
        float d = dot(0.5 * (mr + r), nn);
        if (d < eD) { eD = d; eN = nn; nbId = n + g; }
      }
    }
  }
}

float sdCap(vec2 p, vec2 hs, float r) {
  vec2 q = abs(p) - (hs - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 cSp(float t) {
  float s = clamp(t, 0.0, 1.0) * 3.0;
  vec3 a = mix(u_sp0, u_sp1, clamp(s, 0.0, 1.0));
  vec3 b = mix(a, u_sp2, clamp(s - 1.0, 0.0, 1.0));
  return mix(b, u_sp3, clamp(s - 2.0, 0.0, 1.0));
}

vec3 iRmp(float l, float dk) {
  vec3 a = dk > 0.5 ? vec3(0.036, 0.036, 0.044) : vec3(0.25, 0.28, 0.34);
  vec3 st = dk > 0.5 ? vec3(0.38, 0.43, 0.53) : vec3(0.63, 0.69, 0.78);
  vec3 ic = dk > 0.5 ? vec3(0.84, 0.88, 0.95) : vec3(0.90, 0.93, 0.975);
  vec3 wh = vec3(1.02, 1.03, 1.05);
  l = clamp(l, 0.0, 1.2);
  if (l < 0.42) return mix(a, st, smoothstep(0.0, 0.42, l));
  if (l < 0.85) return mix(st, ic, smoothstep(0.42, 0.85, l));
  return mix(ic, wh, clamp((l - 0.85) / 0.35, 0.0, 1.0));
}

void main() {
  vec2 cr = max(u_res, vec2(4.0));
  vec2 px = (vUv - 0.5) * cr;
  vec2 hs = cr * 0.5;
  float capR = min(hs.x, hs.y);
  float dpr = max(1.0, u_dpr);
  float dk = u_dark;

  float sdf = sdCap(px, hs, capR);
  float edgeAa = max(0.65, 0.95 / dpr);
  float alphaMask = 1.0 - smoothstep(-edgeAa, edgeAa, sdf + 0.35 / dpr);
  if (alphaMask < 0.002) {
    fragColor = vec4(0.0);
    return;
  }
  float rimD = max(0.0, -sdf);

  float ch = cr.y * 0.66;
  float cw = ch * 2.2;
  float sh = 0.38;
  vec2 gp = vec2(px.x / cw + (px.y / ch) * sh, px.y / ch) + vec2(3.17, 1.41);
  vec2 cId; vec2 nbId; vec2 eNg; float eDg;
  fVor(gp, cId, nbId, eNg, eDg);
  vec2 eNp = vec2(eNg.x / cw, eNg.x * sh / ch + eNg.y / ch);
  float eSc = max(length(eNp), 1e-5);
  float pxD = eDg / eSc;
  vec2 nE = eNp / eSc;

  float h1 = hash21(cId);
  float h2 = hash21(cId + vec2(17.3, 9.1));
  float h3 = hash21(cId + vec2(5.7, 31.4));

  float yN = clamp(px.y / max(1.0, hs.y), -1.0, 1.0);
  float cEn = clamp((abs(px.x) - (hs.x - capR)) / max(1.0, capR), 0.0, 1.0);
  vec3 Nr = vec3(sign(px.x) * cEn * 0.55, yN * 0.62, 1.0);
  vec3 N = normalize(Nr + vec3((h1 - 0.5) * 1.10, (h2 - 0.5) * 0.70, 0.0));
  const vec3 V = vec3(0.0, 0.0, 1.0);
  const vec3 Lk = vec3(-0.382012, 0.623283, 0.683601);
  const vec3 Hk = vec3(-0.207807, 0.339053, 0.915843);
  const vec2 LkXY = vec2(-0.522670, 0.852535);
  vec3 rD = refract(-V, N, 1.0 / 1.54);

  float crn = smoothstep(-0.20, 0.80, yN);
  float pav = smoothstep(-0.15, -0.95, yN);
  float lit = clamp((dot(N, Lk) - 0.62) * 2.6, -1.0, 1.0);
  float inr = sin((px.x + rD.x * 42.0) * 0.040 + (px.y + rD.y * 30.0) * 0.11 + 1.3);
  float lum = 0.48 + 0.34 * crn + 0.30 * lit + 0.09 * inr - 0.10 * pav;
  float dyC = (yN - 0.58) * 5.0;
  lum += exp(-dyC * dyC) * (0.20 + 0.12 * lit);

  float tSl = smoothstep(0.50, 0.85, h3) * smoothstep(0.15, -0.35, lit + 0.2 * crn);
  float tir = clamp(pav * (0.30 + 0.75 * tSl), 0.0, 1.0);
  lum = mix(lum, lum * 0.10, tir * (dk > 0.5 ? 0.92 : 0.70));

  vec3 col = iRmp(lum, dk);
  float cZ = (1.0 - crn) * (1.0 - pav) * smoothstep(0.30, 0.70, lum);
  vec3 cT = u_accent > 0.5 ? mix(vec3(0.82, 0.85, 0.90), cSp(0.55), 0.55) : vec3(0.72, 0.82, 0.97);
  col = mix(col, cT * (0.55 + 0.5 * lum), cZ * (dk > 0.5 ? 0.22 : 0.16) * (0.35 + 0.65 * u_ambient));
  float hk1 = max(dot(N, Hk), 0.0), hk2 = hk1 * hk1, hk4 = hk2 * hk2, hk8 = hk4 * hk4, hk16 = hk8 * hk8;
  col += vec3(0.92, 0.95, 1.0) * (hk16 * hk16 * hk4 * hk2) * (dk > 0.5 ? 0.42 : 0.28);

  if (u_ambient > 0.01) {
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float cx = (k == 0 ? 0.27 : (k == 1 ? 0.555 : 0.775)) - 0.5;
      float st = (k == 0 ? 1.0 : (k == 1 ? 0.78 : 0.56)) * u_ambient;
      float d = (px.x + rD.x * 16.0) - cx * cr.x - px.y * (0.80 + 0.12 * fk);
      float vf = 1.0 - smoothstep(0.55, 0.95, abs(yN));
      vec3 tn = u_accent > 0.5
        ? cSp(d < 0.0 ? 0.28 : 0.72)
        : (d < 0.0 ? vec3(0.50, 0.68, 1.00) : vec3(0.68, 0.58, 0.98));
      col = mix(col, tn * (0.62 + 0.40 * clamp(lum, 0.0, 1.0)), 0.15 * exp(-d * d / 4.5) * vf * st);
      col += vec3(0.86, 0.90, 0.98) * exp(-d * d / 1.2) * vf * st * 0.08;
    }
  }

  vec3 Nb = normalize(vec3(nE * 0.45, 0.89) + vec3(Nr.xy * 0.12, 0.0));
  float rs1 = max(dot(Nb, Hk), 0.0), rs2 = rs1 * rs1, rs4 = rs2 * rs2;
  float rSp = rs4 * rs4 * rs4;
  float fM = 0.55 + 0.45 * yN * yN;
  float eG = mix(0.18, 1.0, step(0.32, hash21(cId + nbId)));
  float aaPx = max(0.75, 1.15 / dpr);
  float bld = 1.0 - smoothstep(max(0.0, 0.85 - aaPx), 0.85 + aaPx, pxD);
  float hr = 1.0 - smoothstep(0.0, 0.55 + aaPx, pxD);
  col += vec3(0.96, 0.98, 1.0) * bld * rSp * eG * fM * (dk > 0.5 ? 0.92 : 0.68);
  col *= 1.0 - hr * (1.0 - rSp) * eG * (dk > 0.5 ? 0.20 : 0.12);

  if (u_proximity > 0.004) {
    vec2 dp = px - u_pointer;
    float sp0 = 1.0 - smoothstep(0.0, max(cr.y * 3.0, 84.0), length(dp * vec2(0.85, 1.2)));
    float sp = sp0 * sqrt(sp0);
    float rc = u_proximity * (0.22 + 0.78 * sp);
    vec3 Lp = normalize(vec3(-dp, capR * 2.6));
    vec3 Hp = normalize(Lp + V);
    float hp1 = max(dot(N, Hp), 0.0), hp2 = hp1 * hp1, hp4 = hp2 * hp2, hp8 = hp4 * hp4;
    col += vec3(0.94, 0.97, 1.0) * ((hp8 * hp8 * hp8 * hp2) * 0.42 + sp * 0.10) * rc;
    float fiM = smoothstep(0.60, 0.95, dot(N, Lp)) * (0.30 + 0.70 * h2);
    vec3 fi = cSp(fract(h1 * 1.7 + dot(N.xy, Lp.xy) * 1.4 + 0.2));
    col = mix(col, col * mix(vec3(1.0), fi * 1.55, 0.40), fiM * rc * 0.38);
    float el1 = max(dot(Nb, Hp), 0.0), el2 = el1 * el1, el4 = el2 * el2;
    float eL = el4 * el4 * el1 * eG;
    float fT = (pxD - 0.55) / 2.2;
    float fMk = smoothstep(0.0, 0.12, fT) * (1.0 - smoothstep(0.82, 1.0, fT));
    col += cSp(fT) * fMk * eL * rc * (0.6 + 0.8 * sp) * (dk > 0.5 ? 1.70 : 1.25);
    col += vec3(1.0) * bld * eL * rc * 0.55;
  }

  for (int i = 0; i < 4; i++) {
    float gi = u_glints[i] * u_ambient;
    if (gi > 0.01) {
      vec2 g = px - vec2((u_glintU[i] - 0.5) * cr.x, (0.5 - u_glintV[i]) * cr.y);
      vec2 rg = vec2(g.x * 0.956 - g.y * 0.292, g.x * 0.292 + g.y * 0.956);
      float sx = abs(rg.x);
      float sy = abs(rg.y);
      float spX = exp(-rg.y * rg.y * 2.4) * exp(-sx * 0.24);
      float spY = exp(-rg.x * rg.x * 2.4) * exp(-sy * 0.40);
      float co = exp(-dot(g, g) * 0.42) + exp(-length(g) * 0.55) * 0.30;
      vec3 tX = mix(vec3(1.0), cSp(fract(sx * 0.085 + float(i) * 0.23)) * 1.25, smoothstep(2.5, 7.0, sx) * 0.70);
      vec3 tY = mix(vec3(1.0), cSp(fract(sy * 0.120 + float(i) * 0.31)) * 1.25, smoothstep(2.0, 5.0, sy) * 0.70);
      col += (vec3(0.96, 0.98, 1.0) * co * 1.20 + tX * spX * 0.78 + tY * spY * 0.62) * gi * (dk > 0.5 ? 1.15 : 0.80);
    }
  }

  if (u_wake.y > 0.001) {
    float d = px.x - (u_wake.x - 0.5) * cr.x - px.y * 0.55;
    col += vec3(0.90, 0.95, 1.0) * (exp(-d * d / 60.0) * 0.55 + exp(-d * d / 1.6) * 0.80) * u_wake.y;
  }

  vec2 rN = normalize(vec2(sign(px.x) * max(0.0, abs(px.x) - (hs.x - capR)), px.y) + vec2(0.0001));
  float rL = 0.20 + 0.80 * smoothstep(-0.3, 0.85, dot(rN, LkXY));
  float wS = 1.0 - smoothstep(0.0, 3.2, rimD);
  float rimLine = smoothstep(1.0, 1.8, rimD) * (1.0 - smoothstep(1.8, 3.0, rimD));
  if (dk > 0.5) {
    col *= 1.0 - wS * 0.42;
    col += vec3(0.88, 0.93, 1.0) * rimLine * rL * 0.34;
  } else {
    col *= 1.0 - wS * 0.20;
    col += vec3(1.0) * rimLine * rL * 0.28;
    float tL = smoothstep(0.3, 0.9, rimD) * (1.0 - smoothstep(1.1, 1.1 + aaPx, rimD));
    col = mix(col, vec3(0.47, 0.52, 0.59), tL * 0.72);
  }

  if (u_reduce > 1.5) {
    float fU = clamp(u_reduce > 3.5 ? (u_reduce - 4.0) : (u_reduce - 2.0), 0.0, 1.0);
    float aM = 1.0 - smoothstep(fU - 0.012, fU + 0.012, vUv.x);
    vec3 sT = cSp(clamp(vUv.x * 0.82 + 0.08, 0.0, 1.0));

    float tSh = smoothstep(0.14, 0.96, yN);
    float wSh = 1.0 - smoothstep(0.0, 5.2, rimD);
    float dBv = (yN + 0.86) / 0.14;
    float bBv = exp(-dBv * dBv);
    float dCs = max(0.0, vUv.x - fU) / 0.065;
    float kCs = exp(-dCs * dCs);
    float bW = (1.0 - smoothstep(0.0, 1.15 + aaPx, pxD)) * (0.30 + 0.50 * eG);
    float tLq = u_reduce > 3.5 ? 0.0 : u_time * 0.65;
    float w1 = sin(px.x * 0.056 - tLq * 1.15 + sin(px.y * 0.16 + tLq * 0.72) * 1.35);
    float w2 = sin(px.x * 0.094 + px.y * 0.13 + tLq * 0.84 + h1 * 1.5);
    float lFl = 0.5 + 0.5 * (w1 * 0.58 + w2 * 0.42);
    float lCs = pow(clamp(lFl, 0.0, 1.0), 2.8);
    float dBd = (yN + 0.10 - 0.16 * sin(px.x * 0.044 - tLq)) / 0.48;
    float lBd = exp(-dBd * dBd);
    float lAm = 0.32 + 0.68 * u_ambient;
    vec3 lTn = mix(vec3(0.36, 0.52, 0.82), sT, 0.42);
    vec3 gC;
    if (dk > 0.5) {
      gC = mix(vec3(0.092, 0.108, 0.152), vec3(0.040, 0.048, 0.072), tSh * 0.86);
      gC += vec3(0.030, 0.036, 0.054) * (h1 - 0.5);
      gC += vec3(0.28, 0.36, 0.52) * bW * (0.20 + 0.24 * lFl) * (1.0 - tSh * 0.45);
      gC += lTn * (lCs * 0.22 + lFl * 0.07) * lBd * lAm;
      gC *= 1.0 - wSh * 0.48;
      gC *= 1.0 - kCs * 0.52;
      gC += vec3(0.28, 0.35, 0.48) * bBv * 0.24 * (1.0 - kCs * 0.68);
    } else {
      gC = mix(vec3(0.75, 0.79, 0.87), vec3(0.58, 0.64, 0.74), tSh * 0.78);
      gC += vec3(0.035) * (h1 - 0.5);
      gC -= vec3(0.10, 0.12, 0.16) * bW * 0.24;
      gC += mix(vec3(0.88, 0.94, 1.0), lTn, 0.35) * lCs * lBd * 0.18 * lAm;
      gC *= 1.0 - wSh * 0.20;
      gC *= 1.0 - kCs * 0.24;
      gC += vec3(1.0) * bBv * 0.28;
    }

    float eB = 0.25 + 0.75 * fU;
    float gM = dk > 0.5 ? 1.0 : 0.72;
    vec3 aC = pow(max(col, vec3(0.0)), vec3(1.06)) * (dk > 0.5 ? 1.08 : 1.02);
    float dTr = (yN - 0.52 - N.x * 0.14) / 0.16, tBr = exp(-dTr * dTr);
    float dKn = (yN - 0.62 - N.x * 0.07) / 0.085, tKn = exp(-dKn * dKn);
    float dBn = (yN + 0.72 - N.x * 0.06) / 0.10, bBn = exp(-dBn * dBn);
    aC += vec3(0.95, 0.98, 1.0) * (tBr * 0.12 + tKn * 0.22) * gM;
    aC += mix(vec3(0.72, 0.86, 1.0), sT, 0.50) * bBn * 0.22 * eB * gM;
    aC += vec3(0.96, 0.98, 1.0) * bld * rSp * eG * (dk > 0.5 ? 0.36 : 0.24);
    aC += sT * (0.10 + 0.16 * eB) * (0.40 + 0.60 * crn) * (0.35 + 0.65 * u_ambient) * gM;
    float dEg = max(0.0, fU - vUv.x) / 0.07;
    aC += mix(vec3(0.90, 0.96, 1.0), sT, 0.42) * exp(-dEg * dEg) * aM * (dk > 0.5 ? 0.26 : 0.16);
    col = mix(gC, aC, aM);
  }

  col = max(col, vec3(0.0));
  col = col / (1.0 + col * 0.12);
  col += (hash21(gl_FragCoord.xy + vec2(17.0, 59.0)) - 0.5) * (2.0 / 255.0);
  fragColor = vec4(clamp(col, 0.0, 1.0) * alphaMask, alphaMask);
}`;

function createShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (sh === null) throw new Error("Failed to allocate WebGL shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(sh) ?? "shader compile error";
    gl.deleteShader(sh);
    throw new Error(err);
  }
  return sh;
}

interface GlProgramBundle {
  readonly gl: WebGL2RenderingContext;
  readonly prog: WebGLProgram;
  readonly buf: WebGLBuffer;
  readonly u: {
    readonly res: WebGLUniformLocation | null;
    readonly dpr: WebGLUniformLocation | null;
    readonly time: WebGLUniformLocation | null;
    readonly dark: WebGLUniformLocation | null;
    readonly pointer: WebGLUniformLocation | null;
    readonly proximity: WebGLUniformLocation | null;
    readonly reduce: WebGLUniformLocation | null;
    readonly glints: WebGLUniformLocation | null;
    readonly glintU: WebGLUniformLocation | null;
    readonly glintV: WebGLUniformLocation | null;
    readonly wake: WebGLUniformLocation | null;
    readonly accent: WebGLUniformLocation | null;
    readonly ambient: WebGLUniformLocation | null;
    readonly sp: readonly [
      WebGLUniformLocation | null,
      WebGLUniformLocation | null,
      WebGLUniformLocation | null,
      WebGLUniformLocation | null,
    ];
  };
}

function initWebGL2(gl: WebGL2RenderingContext): GlProgramBundle {
  const vs = createShader(gl, gl.VERTEX_SHADER, VS_SRC);
  const fs = createShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
  const prog = gl.createProgram();
  if (prog === null) throw new Error("Failed to allocate WebGL program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? "program link error";
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  const buf = gl.createBuffer();
  if (buf === null) throw new Error("Failed to allocate WebGL buffer");
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const ul = (name: string) => gl.getUniformLocation(prog, name);
  return {
    gl,
    prog,
    buf,
    u: {
      res: ul("u_res"),
      dpr: ul("u_dpr"),
      time: ul("u_time"),
      dark: ul("u_dark"),
      pointer: ul("u_pointer"),
      proximity: ul("u_proximity"),
      reduce: ul("u_reduce"),
      glints: ul("u_glints"),
      glintU: ul("u_glintU"),
      glintV: ul("u_glintV"),
      wake: ul("u_wake"),
      accent: ul("u_accent"),
      ambient: ul("u_ambient"),
      sp: [ul("u_sp0"), ul("u_sp1"), ul("u_sp2"), ul("u_sp3")],
    },
  };
}

function drawFallback2D(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  isDark: boolean,
  pointerLocalX: number,
  pointerLocalY: number,
  proximityFactor: number,
  glintIntensities: Float32Array,
  wakeU: number,
  wakeAmp: number,
  spectrumHex: readonly [string, string, string, string],
  sliderFillRatio: number,
): void {
  const r = cssH * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(0, 0, cssW, cssH, r);
  ctx.clip();

  const baseGrad = ctx.createLinearGradient(0, 0, 0, cssH);
  if (isDark) {
    baseGrad.addColorStop(0, "#c4ccd8");
    baseGrad.addColorStop(0.22, "#dfe5ee");
    baseGrad.addColorStop(0.55, "#8d97a8");
    baseGrad.addColorStop(0.85, "#2a2e37");
    baseGrad.addColorStop(1, "#0b0b0e");
  } else {
    baseGrad.addColorStop(0, "#e9eef5");
    baseGrad.addColorStop(0.22, "#f7f9fc");
    baseGrad.addColorStop(0.55, "#c9d1dd");
    baseGrad.addColorStop(1, "#5d6778");
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  const cols = Math.max(4, Math.round(cssW / 52));
  const xs: number[] = [];
  for (let i = 0; i <= cols; i += 1) {
    const jitter = i === 0 || i === cols ? 0 : Math.sin(i * 4.7) * 0.18;
    xs.push(((i + jitter) / cols) * cssW);
  }

  const edges: Array<[number, number, number, number]> = [];
  const facetPoly = (
    pts: ReadonlyArray<readonly [number, number]>,
    idx: number,
    lowerHalf: boolean,
  ) => {
    const shade = 0.5 + 0.5 * Math.sin(idx * 2.37 + 0.8);
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let k = 1; k < pts.length; k += 1) ctx.lineTo(pts[k]![0], pts[k]![1]);
    ctx.closePath();
    if (shade > 0.55) {
      ctx.fillStyle = `rgba(255, 255, 255, ${((shade - 0.55) * (isDark ? 0.42 : 0.5)).toFixed(3)})`;
    } else {
      const a = (0.55 - shade) * (lowerHalf ? (isDark ? 0.9 : 0.42) : isDark ? 0.32 : 0.16);
      ctx.fillStyle = isDark
        ? `rgba(9, 9, 11, ${a.toFixed(3)})`
        : `rgba(40, 50, 70, ${a.toFixed(3)})`;
    }
    ctx.fill();

    if (pointerLocalX > -2000 && proximityFactor > 0.02) {
      let cx = 0;
      let cy = 0;
      for (const p of pts) {
        cx += p[0];
        cy += p[1];
      }
      cx /= pts.length;
      cy /= pts.length;
      const spot =
        proximityFactor * Math.max(0, 1 - Math.hypot(cx - pointerLocalX, cy - pointerLocalY) / 95);
      if (spot > 0.05) {
        ctx.save();
        ctx.globalAlpha = spot * 0.22;
        ctx.fillStyle = spectrumHex[idx % spectrumHex.length]!;
        ctx.fill();
        ctx.restore();
      }
    }
  };

  let fIdx = 0;
  for (let i = 0; i < cols; i += 1) {
    const x0 = xs[i]!;
    const x1 = xs[i + 1]!;
    const midA = cssH * (0.38 + 0.24 * (0.5 + 0.5 * Math.sin(i * 3.1 + 1.2)));
    const midB = cssH * (0.38 + 0.24 * (0.5 + 0.5 * Math.sin((i + 1) * 3.1 + 1.2)));
    const slant = cssH * 0.35;
    facetPoly(
      [
        [x0 + slant, 0],
        [x1 + slant, 0],
        [x1, midB],
        [x0, midA],
      ],
      fIdx++,
      false,
    );
    facetPoly(
      [
        [x0, midA],
        [x1, midB],
        [x1 - slant, cssH],
        [x0 - slant, cssH],
      ],
      fIdx++,
      true,
    );
    edges.push([x0, midA, x1, midB]);
    edges.push([x0 + slant, 0, x0, midA]);
    edges.push([x0, midA, x0 - slant, cssH]);
  }

  for (let e = 0; e < edges.length; e += 1) {
    const [ax, ay, bx, by] = edges[e]!;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / len;
    const ny = (bx - ax) / len;
    const facingLight = Math.abs(nx * -0.53 + ny * -0.85);
    const sel = 0.5 + 0.5 * Math.sin(e * 5.13 + 0.7);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    if (facingLight * sel > 0.42) {
      ctx.lineWidth = 1.0;
      ctx.strokeStyle = `rgba(250, 252, 255, ${(0.22 + 0.34 * facingLight * sel).toFixed(3)})`;
    } else {
      ctx.lineWidth = 0.6;
      ctx.strokeStyle = isDark ? "rgba(9, 9, 11, 0.16)" : "rgba(60, 70, 90, 0.10)";
    }
    ctx.stroke();
  }

  if (pointerLocalX > -2000 && proximityFactor > 0.02) {
    const a = 0.28 * proximityFactor;
    const pg = ctx.createRadialGradient(
      pointerLocalX,
      pointerLocalY,
      0,
      pointerLocalX,
      pointerLocalY,
      70,
    );
    pg.addColorStop(0, `rgba(240,246,255,${a.toFixed(3)})`);
    pg.addColorStop(1, "rgba(240,246,255,0)");
    ctx.fillStyle = pg;
    ctx.fillRect(0, 0, cssW, cssH);
  }

  if (wakeAmp > 0.001) {
    const sx = wakeU * cssW;
    const a = 0.55 * wakeAmp;
    const wg = ctx.createLinearGradient(sx - 16, 0, sx + 16, 0);
    wg.addColorStop(0, "rgba(235,244,255,0)");
    wg.addColorStop(0.5, `rgba(235,244,255,${a.toFixed(3)})`);
    wg.addColorStop(1, "rgba(235,244,255,0)");
    ctx.fillStyle = wg;
    ctx.fillRect(0, 0, cssW, cssH);
  }

  for (let i = 0; i < 4; i += 1) {
    const inten = glintIntensities[i]!;
    if (inten <= 0.05) continue;
    const a = GLINT_ANCHORS[i]!;
    const gx = a.u * cssW;
    const gy = a.v * cssH;
    ctx.save();
    ctx.globalAlpha = inten * (isDark ? 0.9 : 0.75);
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(gx - 4.5, gy - 1.2);
    ctx.lineTo(gx + 4.5, gy + 1.2);
    ctx.moveTo(gx - 1.2, gy + 4.5);
    ctx.lineTo(gx + 1.2, gy - 4.5);
    ctx.stroke();
    ctx.restore();
  }

  const splitX = clamp(sliderFillRatio, 0, 1) * cssW;
  if (splitX < cssW) {
    const slotGrad = ctx.createLinearGradient(0, 0, 0, cssH);
    if (isDark) {
      slotGrad.addColorStop(0, "#07090f");
      slotGrad.addColorStop(0.45, "#10141f");
      slotGrad.addColorStop(0.92, "#141a28");
      slotGrad.addColorStop(1, "#263046");
    } else {
      slotGrad.addColorStop(0, "#96a2b6");
      slotGrad.addColorStop(0.55, "#bcc6d6");
      slotGrad.addColorStop(1, "#e4eaf4");
    }
    ctx.fillStyle = slotGrad;
    ctx.fillRect(splitX, 0, cssW - splitX, cssH);
  }
  if (splitX > 1) {
    const hiGrad = ctx.createLinearGradient(0, 0, 0, cssH);
    hiGrad.addColorStop(0, "rgba(255,255,255,.08)");
    hiGrad.addColorStop(0.22, isDark ? "rgba(255,255,255,.28)" : "rgba(255,255,255,.24)");
    hiGrad.addColorStop(0.42, "rgba(255,255,255,.02)");
    hiGrad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = hiGrad;
    ctx.fillRect(0, 0, splitX, cssH);
  }

  ctx.beginPath();
  ctx.roundRect(1.25, 1.25, cssW - 2.5, cssH - 2.5, Math.max(1, r - 1.25));
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = isDark ? "rgba(225, 235, 250, 0.20)" : "rgba(112, 122, 138, 0.65)";
  ctx.stroke();
  ctx.restore();
}

export function mountPrismCrystal(
  canvas: HTMLCanvasElement,
  getState: () => PrismCrystalState,
  options?: { readonly force2D?: boolean; readonly onWebglLost?: () => void },
): PrismCrystalController | null {
  let pointerClientX = -9999;
  let pointerClientY = -9999;
  let pointerLocalX = -9999;
  let pointerLocalY = -9999;
  let rectAge = 0;
  let currentProximity = 0;
  let targetProximity = 0;
  let elapsedTime = 0.25;
  let wakeT = -1;
  let reduceMotion = Boolean(getState().reduceMotion);

  let hasDrawnFrame = false;
  let lastDrawW = -1;
  let lastDrawH = -1;
  let lastDrawDpr = -1;
  let lastDrawDark = false;
  let lastDrawAccent: string | undefined;
  let lastDrawReduce = false;
  let lastDrawFillRatio = -1;
  let fillSettleSec = 0;
  let liquidAccumSec = 0;
  let wasLiquidFlow = false;
  let wasProximityActive = false;
  let wasGlintActive = false;
  let wasWaking = false;
  let glintAccumSec = 0;
  const glintBuf = new Float32Array(4);
  const lastDrawnGlint = new Float32Array(4);

  let cachedW = 0;
  let cachedH = 0;
  let cachedL = 0;
  let cachedT = 0;
  let hasRect = false;

  const seedSizeFromRect = () => {
    const rect = canvas.getBoundingClientRect();
    cachedW = rect.width;
    cachedH = rect.height;
    if (rect.width >= 10) {
      cachedL = rect.left;
      cachedT = rect.top;
      hasRect = true;
      rectAge = 0;
    }
  };

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === canvas) {
          cachedW = entry.contentRect.width;
          cachedH = entry.contentRect.height;
        }
      }
      hasRect = false;
      rectAge = 999;
    });
    resizeObserver.observe(canvas);
  }
  seedSizeFromRect();

  let glState: GlProgramBundle | null = null;
  let ctx2d: CanvasRenderingContext2D | null = null;
  if (options?.force2D !== true) {
    try {
      const gl = canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
      });
      if (gl !== null && !gl.isContextLost()) glState = initWebGL2(gl);
    } catch {
      glState = null;
    }
  }
  if (glState === null) {
    ctx2d = canvas.getContext("2d");
    if (ctx2d === null) {
      resizeObserver?.disconnect();
      return null;
    }
  }

  const onContextLost = (event: Event) => {
    event.preventDefault();
    options?.onWebglLost?.();
  };
  const onContextRestored = () => {
    if (glState !== null) {
      try {
        glState = initWebGL2(glState.gl);
        hasDrawnFrame = false;
      } catch {
        glState = null;
      }
    }
  };
  if (glState !== null) {
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
  }

  const syncPointerFromRect = (force = false) => {
    if (pointerClientX < -2000 || pointerClientY < -2000) {
      pointerLocalX = -9999;
      pointerLocalY = -9999;
      return;
    }
    if (!force && hasRect && rectAge < 0.35) {
      pointerLocalX = pointerClientX - cachedL;
      pointerLocalY = pointerClientY - cachedT;
      return;
    }
    rectAge = 0;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10) {
      hasRect = false;
      pointerLocalX = -9999;
      pointerLocalY = -9999;
      return;
    }
    if (resizeObserver === null) {
      cachedW = rect.width;
      cachedH = rect.height;
    }
    cachedL = rect.left;
    cachedT = rect.top;
    hasRect = true;
    pointerLocalX = pointerClientX - cachedL;
    pointerLocalY = pointerClientY - cachedT;
  };

  const step = (dtSec = 0.016): boolean => {
    const dt = clamp(dtSec, 0.001, 0.08);
    if (!reduceMotion) elapsedTime += dt;

    if (resizeObserver === null) seedSizeFromRect();
    if (cachedW < 12 || cachedH < 10) return false;

    if (pointerClientX > -2000) {
      rectAge += dt;
      if (rectAge > 0.35) syncPointerFromRect(true);
    }

    const st = getState();
    reduceMotion = st.reduceMotion;
    const isDark = st.isDark;
    const fillRatio = clamp(st.fillRatio, 0, 1);
    const fillChanged = Math.abs(fillRatio - lastDrawFillRatio) > 0.0008;
    if (fillChanged && hasDrawnFrame) fillSettleSec = 0.24;
    else if (fillSettleSec > 0) fillSettleSec = Math.max(0, fillSettleSec - dt);

    const spectrum = buildSpectrum(st.accentColor);
    const cssW = Math.round(cachedW * 10) / 10;
    const cssH = Math.round(cachedH * 10) / 10;

    targetProximity =
      !reduceMotion && pointerLocalX > -2000
        ? computeProximityFactor(pointerLocalX, pointerLocalY, cssW, cssH, PROXIMITY_RADIUS_PX)
        : 0;
    if (reduceMotion) {
      currentProximity = 0;
    } else {
      const tau = targetProximity > currentProximity ? PROXIMITY_ATTACK_SEC : PROXIMITY_RELEASE_SEC;
      currentProximity += (targetProximity - currentProximity) * (1 - Math.exp(-dt / tau));
      if (Math.abs(targetProximity - currentProximity) < 0.001) currentProximity = targetProximity;
    }

    const dpr = Math.min(1.5, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
    const targetW = Math.max(4, Math.round(cssW * dpr));
    const targetH = Math.max(4, Math.round(cssH * dpr));

    fillGlintIntensities(elapsedTime, reduceMotion, glintBuf);

    let wakeU = 0;
    let wakeAmp = 0;
    if (wakeT >= 0) {
      if (reduceMotion) {
        wakeT = -1;
      } else {
        wakeT += dt;
        const p = wakeT / WAKE_DURATION_SEC;
        if (p >= 1) {
          wakeT = -1;
        } else {
          const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          wakeU = -0.1 + 1.2 * eased;
          wakeAmp = Math.pow(Math.sin(Math.PI * p), 0.6);
          for (let i = 0; i < 4; i += 1) {
            const d = wakeU - GLINT_ANCHORS[i]!.u;
            const boost = Math.exp(-(d * d) / 0.006) * 0.95;
            if (boost > glintBuf[i]!) glintBuf[i] = boost;
          }
        }
      }
    }

    const maxGlint = Math.max(glintBuf[0]!, glintBuf[1]!, glintBuf[2]!, glintBuf[3]!);
    let maxGlintDelta = 0;
    for (let i = 0; i < 4; i += 1) {
      const gd = Math.abs(glintBuf[i]! - lastDrawnGlint[i]!);
      if (gd > maxGlintDelta) maxGlintDelta = gd;
    }
    glintAccumSec += dt;
    liquidAccumSec += dt;
    const proximityActive = currentProximity > 0.001;
    const liquidFlowActive = !reduceMotion && fillRatio < 0.985;
    const liquidDirty = liquidFlowActive && liquidAccumSec >= 0.036;
    const glintVisible = !reduceMotion && maxGlint > 0.015;
    const glintDirty =
      !reduceMotion &&
      ((glintVisible && maxGlintDelta > 0.012 && glintAccumSec >= 0.03) ||
        (!glintVisible && wasGlintActive));
    const wakingNow = wakeT >= 0 && wakeAmp > 0.001;

    const paramsChanged =
      !hasDrawnFrame ||
      canvas.width !== targetW ||
      canvas.height !== targetH ||
      cssW !== lastDrawW ||
      cssH !== lastDrawH ||
      dpr !== lastDrawDpr ||
      isDark !== lastDrawDark ||
      st.accentColor !== lastDrawAccent ||
      reduceMotion !== lastDrawReduce ||
      fillChanged;

    const needsRender =
      paramsChanged ||
      proximityActive ||
      wasProximityActive ||
      glintDirty ||
      liquidDirty ||
      wakingNow ||
      wasWaking;
    if (!needsRender) return false;

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    if (glState !== null) {
      const { gl, prog, u } = glState;
      gl.viewport(0, 0, targetW, targetH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.uniform2f(u.res, cssW, cssH);
      gl.uniform1f(u.dpr, dpr);
      gl.uniform1f(u.time, elapsedTime);
      gl.uniform1f(u.dark, isDark ? 1 : 0);
      if (pointerLocalX > -2000) {
        gl.uniform2f(u.pointer, pointerLocalX - cssW * 0.5, cssH * 0.5 - pointerLocalY);
      } else {
        gl.uniform2f(u.pointer, -9999, -9999);
      }
      gl.uniform1f(u.proximity, currentProximity);
      gl.uniform1f(u.reduce, (reduceMotion ? 4 : 2) + fillRatio);
      gl.uniform4f(u.glints, glintBuf[0]!, glintBuf[1]!, glintBuf[2]!, glintBuf[3]!);
      gl.uniform4f(
        u.glintU,
        GLINT_ANCHORS[0].u,
        GLINT_ANCHORS[1].u,
        GLINT_ANCHORS[2].u,
        GLINT_ANCHORS[3].u,
      );
      gl.uniform4f(
        u.glintV,
        GLINT_ANCHORS[0].v,
        GLINT_ANCHORS[1].v,
        GLINT_ANCHORS[2].v,
        GLINT_ANCHORS[3].v,
      );
      gl.uniform2f(u.wake, wakeU, wakeAmp);
      gl.uniform1f(u.accent, spectrum.accentFlag);
      gl.uniform1f(u.ambient, 1.0);
      for (let i = 0; i < 4; i += 1) {
        const s = spectrum.gl[i]!;
        gl.uniform3f(u.sp[i]!, s[0], s[1], s[2]);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (ctx2d !== null) {
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, cssW, cssH);
      drawFallback2D(
        ctx2d,
        cssW,
        cssH,
        isDark,
        pointerLocalX,
        pointerLocalY,
        currentProximity,
        glintBuf,
        wakeU,
        wakeAmp,
        spectrum.hex,
        fillRatio,
      );
    }

    hasDrawnFrame = true;
    lastDrawW = cssW;
    lastDrawH = cssH;
    lastDrawDpr = dpr;
    lastDrawDark = isDark;
    lastDrawAccent = st.accentColor;
    lastDrawReduce = reduceMotion;
    lastDrawFillRatio = fillRatio;
    wasProximityActive = proximityActive;
    wasGlintActive = glintVisible;
    wasLiquidFlow = liquidFlowActive;
    wasWaking = wakingNow;
    glintAccumSec = 0;
    liquidAccumSec = 0;
    for (let i = 0; i < 4; i += 1) lastDrawnGlint[i] = glintBuf[i]!;
    return true;
  };

  const isIdle = (): boolean => {
    if (
      !hasDrawnFrame ||
      wakeT >= 0 ||
      fillSettleSec > 0 ||
      currentProximity > 0.001 ||
      targetProximity > 0.001
    ) {
      return false;
    }
    if (reduceMotion) return true;
    if (wasLiquidFlow) return false;
    fillGlintIntensities(elapsedTime, false, glintBuf);
    return Math.max(glintBuf[0]!, glintBuf[1]!, glintBuf[2]!, glintBuf[3]!) <= 0.015;
  };

  return {
    step,
    isIdle,
    setReduceMotion(flag: boolean) {
      if (reduceMotion !== flag) {
        reduceMotion = flag;
        if (flag) {
          wakeT = -1;
          currentProximity = 0;
          targetProximity = 0;
        }
        hasDrawnFrame = false;
      }
    },
    setPointerClient(clientX: number, clientY: number) {
      pointerClientX = Number.isFinite(clientX) ? clientX : -9999;
      pointerClientY = Number.isFinite(clientY) ? clientY : -9999;
      syncPointerFromRect();
    },
    wake() {
      if (!reduceMotion) wakeT = 0;
    },
    dispose() {
      if (resizeObserver !== null) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (glState !== null) {
        canvas.removeEventListener("webglcontextlost", onContextLost);
        canvas.removeEventListener("webglcontextrestored", onContextRestored);
        const { gl, prog, buf } = glState;
        try {
          if (!gl.isContextLost()) {
            gl.deleteProgram(prog);
            gl.deleteBuffer(buf);
          }
        } catch {
          // 忽略销毁期 WebGL 异常
        }
        glState = null;
      }
      ctx2d = null;
    },
  };
}
