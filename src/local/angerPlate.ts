/**
 * LOCAL FORK — anger plate overlay: per-glyph typography, lifecycle, pool warm-up, fit & FX host.
 *
 * Pure helpers live above the mount so Node tests drive them directly; the mount projects the
 * keyboard's top-right corner, bakes once per line, and paints a 2D overlay at full DPR.
 */

import type * as THREE from 'three';
import {
  ANGER_PLATE_COLOR_KEYS,
  ANGER_PLATE_EDGE,
  ANGER_PLATE_TINTS,
  angerPlateLineAt,
  expandAngerPlateLines,
  resolveAngerPlateLines,
  type AngerPlateLine,
  type AngerPlateTint,
} from './angerPlateContent.ts';
export { ANGER_PLATE_TINTS };
export type { AngerPlateTint };

import { createPlateFx, type FxFrameContext, type FxUnit } from './angerPlateFx.ts';
import {
  ANGER_PLATE_BADGE_GAP,
  badgeInsideBox,
  badgeScaleLadder,
  badgeShiftIntoBox,
  badgeTopForInkContact,
  plateBadgePlacement,
  plateComponentUnion,
} from './angerPlateBadge.ts';
import {
  ANGER_LEVEL,
  angerEffectiveLevel,
  angerLevelChargeSec,
  angerLevelShakeRamp,
  angerLevelShakeTier,
  setAngerLevelChargeSec,
  type AngerPlateRunFacts,
} from './angerLevel.ts';
import { stepQuestionPlate } from './questionPlate.ts';

type ThreeNamespace = typeof import('three');

export const ANGER_PLATE_PALETTE = {
  glow: '#D946EF',
  edge: ANGER_PLATE_EDGE,
  hardEdge: '#7C3AED',
  extrudeFrom: '#160628',
  extrudeTo: '#3B0764',
  fillSolid: '#FFFFFF',
} as const;

type AngerPlatePalette = { [K in keyof typeof ANGER_PLATE_PALETTE]: string };

const TINT_PALETTES: readonly AngerPlatePalette[] = ANGER_PLATE_TINTS.map((tint) => ({
  ...ANGER_PLATE_PALETTE,
  ...tint,
}));

export function platePalette(line: number): AngerPlatePalette {
  const n = TINT_PALETTES.length;
  return TINT_PALETTES[((line % n) + n) % n];
}

function platePaletteForLine(line: AngerPlateLine): AngerPlatePalette {
  return {
    fillSolid: line.fillSolid,
    edge: line.edge,
    hardEdge: line.hardEdge,
    glow: line.glow,
    extrudeFrom: line.extrudeFrom,
    extrudeTo: line.extrudeTo,
  };
}

export const ANGER_PLATE_FONT_FAMILY = 'Hiragino Sans';
export const ANGER_PLATE_FONT_STACK =
  `"${ANGER_PLATE_FONT_FAMILY}", "Hiragino Kaku Gothic ProN", "PingFang SC", sans-serif`;

export function plateFont(size: number): string {
  return `italic 900 ${size}px ${ANGER_PLATE_FONT_STACK}`;
}

export function plateBadgeFont(size: number): string { return plateFont(size); }

export const ANGER_PLATE_FONT_PROBE_TEXT = '極・限界突破!!WMwm@0';
export const ANGER_PLATE_FONT_PROBE_SENTINEL = '__anger_plate_missing_font__';

export function plateFontFellBack(measure: (font: string, text: string) => number, size = 64): boolean {
  const real = measure(`italic 900 ${size}px "${ANGER_PLATE_FONT_FAMILY}"`, ANGER_PLATE_FONT_PROBE_TEXT);
  const sentinel = measure(`italic 900 ${size}px "${ANGER_PLATE_FONT_PROBE_SENTINEL}"`, ANGER_PLATE_FONT_PROBE_TEXT);
  return real > 0 && sentinel > 0 && real === sentinel;
}

export interface AngerPlateBakeParams {
  canvasW: number;
  canvasH: number;
  baseSizeMax: number;
  baseSizeMin: number;
  sizeJitter: number;
  smallChars: string;
  smallFactor: number;
  waveAmp: number;
  waveFreq: number;
  overlap: number;
  baselineRiseFactor: number;
  charRotDeg: number;
  skewDeg: number;
  strokeWidthFactor: number;
  strokePasses: number;
  strokeJitterFactor: number;
  strokeWidthJitter: number;
  extrudeStepsMin: number;
  extrudeStepsMax: number;
  extrudeStepFactor: number;
  hardEdgeFactor: number;
  glowBandFactor: number;
  padFactor: number;
}

export const ANGER_PLATE_BAKE: AngerPlateBakeParams = {
  canvasW: 640, canvasH: 200, baseSizeMax: 92, baseSizeMin: 34,
  sizeJitter: 0.08, smallChars: '・!ッン', smallFactor: 0.82,
  waveAmp: 0.04, waveFreq: 1.4, overlap: 0, baselineRiseFactor: 0.55,
  charRotDeg: 2, skewDeg: -4,
  strokeWidthFactor: 0.13, strokePasses: 1, strokeJitterFactor: 0, strokeWidthJitter: 0,
  extrudeStepsMin: 4, extrudeStepsMax: 10, extrudeStepFactor: 0.006,
  hardEdgeFactor: 0.04, glowBandFactor: 0.1, padFactor: 0.7,
};

export const ANGER_PLATE_BAKE_SIZE = {
  devicesPerCss: 1.25, oversample: 3, supersample: 4, maxDrawW: 4096, minW: 640, maxW: 1600,
} as const;

export const ANGER_PLATE_OVERLAY = {
  hostIds: ['pet-canvas-3d', 'obs-canvas-3d'] as const,
  zIndex: 3,
  oversample: 2,
  copySlack: 1.2,
} as const;

export function plateBakeSize(
  displayCssWidth: number,
  size = ANGER_PLATE_BAKE_SIZE,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
): { canvasW: number; canvasH: number } {
  const canvasW = plateBakeWidth(displayCssWidth, size);
  return { canvasW, canvasH: Math.round(canvasW * (params.canvasH / params.canvasW)) };
}

export function plateBakeWidth(displayCssWidth: number, size = ANGER_PLATE_BAKE_SIZE): number {
  const css = Number.isFinite(displayCssWidth) ? Math.max(0, displayCssWidth) : 0;
  return Math.min(size.maxW, Math.max(size.minW, Math.ceil(size.oversample * size.devicesPerCss * css)));
}

interface PlateBakePlan {
  canvasW: number;
  canvasH: number;
  drawW: number;
  drawH: number;
  supersample: number;
}

export function plateBakePlan(
  displayCssWidth: number,
  size = ANGER_PLATE_BAKE_SIZE,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
): PlateBakePlan {
  const { canvasW, canvasH } = plateBakeSize(displayCssWidth, size, params);
  const room = Math.floor(size.maxDrawW / Math.max(1, canvasW));
  const supersample = Math.max(1, Math.min(Math.round(size.supersample), room));
  return { canvasW, canvasH, drawW: canvasW * supersample, drawH: canvasH * supersample, supersample };
}

export const ANGER_PLATE_POLICY = {
  widthVsViewportHeight: 0.53386,
  upFactor: 0.28,
  rightMarginNdc: 0.005,
  viewportInset: 0.99,
  distance: 1.2,
  eyelidClearanceVsKeyboardWidth: 0.36,
  staleMs: 400,
};

export interface AngerPlateTiming {
  popMs: number;
  holdMs: number;
  fadeMs: number;
  popFrom: number;
  popPeak: number;
  shakeMs: number;
  shakeFactor: number;
  shakeRotDeg: number;
  breathAmp: number;
  breathHz: number;
}

export const ANGER_PLATE_TIMING: AngerPlateTiming = {
  popMs: 220, holdMs: 3000, fadeMs: 260,
  popFrom: 0.62, popPeak: 1.2,
  shakeMs: 600, shakeFactor: 0.022, shakeRotDeg: 3.5,
  breathAmp: 0.015, breathHz: 3,
};

export const ANGER_PLATE_SHAKE_HZ = { x: 12.5, y: 9.5, rot: 7.5 } as const;
export const ANGER_PLATE_SCALE_RANGE = { min: 0.8, max: 1.4, step: 0.05 } as const;
export const ANGER_PLATE_OFFSET_RANGE = { min: -0.5, max: 0.5, step: 0.01 } as const;
export const ANGER_PLATE_HOLD_RANGE = { min: 2, max: 5, default: 3, tiers: [2, 3, 5] as const } as const;

export const ANGER_PLATE_SHAKE_TIERS: readonly AngerPlateTiming[] = [
  { ...ANGER_PLATE_TIMING, shakeFactor: 0.011, shakeRotDeg: 1.8, popPeak: 1.12 },
  ANGER_PLATE_TIMING,
  { ...ANGER_PLATE_TIMING, shakeFactor: 0.034, shakeRotDeg: 5, popPeak: 1.28 },
];

export const ANGER_PLATE_HOLD_TIMINGS: readonly (readonly AngerPlateTiming[])[] =
  ANGER_PLATE_SHAKE_TIERS.map((timing) =>
    ANGER_PLATE_HOLD_RANGE.tiers.map((holdSec) =>
      holdSec === ANGER_PLATE_HOLD_RANGE.default ? timing : { ...timing, holdMs: Math.round(holdSec * 1000) },
    ),
  );

const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function clampToGrid(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? Math.round(clampNum(n, min, max) * 100) / 100 : fallback;
}

export function clampAngerPlateShake(raw: unknown): number {
  const n = Math.round(Number(raw));
  return Number.isInteger(n) && n >= 0 && n <= 2 ? n : 1;
}

export function angerPlateTiming(tier = 1, holdSec: number = ANGER_PLATE_HOLD_RANGE.default): AngerPlateTiming {
  const hold = clampAngerPlateHoldSec(holdSec);
  const holdIndex = ANGER_PLATE_HOLD_RANGE.tiers.indexOf(hold as (typeof ANGER_PLATE_HOLD_RANGE.tiers)[number]);
  return ANGER_PLATE_HOLD_TIMINGS[clampAngerPlateShake(tier)][Math.max(0, holdIndex)];
}

export function clampAngerPlateHoldSec(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : raw == null ? Number.NaN : Number(raw);
  const { min, max, tiers } = ANGER_PLATE_HOLD_RANGE;
  if (!Number.isFinite(n) || n < min || n > max) return ANGER_PLATE_HOLD_RANGE.default;
  let best: number = tiers[0];
  for (const tier of tiers) {
    if (Math.abs(n - tier) < Math.abs(n - best)) best = tier;
  }
  return best;
}

export function angerPlateHoldSecs(): readonly number[] {
  return ANGER_PLATE_HOLD_RANGE.tiers;
}

export function clampAngerPlateScale(raw: unknown): number {
  return clampToGrid(raw, ANGER_PLATE_SCALE_RANGE.min, ANGER_PLATE_SCALE_RANGE.max, 1);
}

export function clampAngerPlateOffset(raw: unknown): number {
  return clampToGrid(raw, ANGER_PLATE_OFFSET_RANGE.min, ANGER_PLATE_OFFSET_RANGE.max, 0);
}

export interface AngerPlateSettings {
  enabled: boolean;
  scale: number;
  shake: number;
  hold: number;
  arcs: boolean;
  offsetX: number;
  offsetY: number;
  followAnger: boolean;
  levelBadge: boolean;
}

export const ANGER_PLATE_DEFAULT_SETTINGS: AngerPlateSettings = {
  enabled: true,
  scale: 1,
  shake: 1,
  hold: ANGER_PLATE_HOLD_RANGE.default,
  arcs: true,
  offsetX: 0,
  offsetY: 0,
  followAnger: true,
  levelBadge: true,
};

type RawSettings = {
  angerPlateEnabled?: unknown;
  angerPlateScale?: unknown;
  angerPlateShake?: unknown;
  angerPlateHoldSec?: unknown;
  angerPlateArcsEnabled?: unknown;
  angerPlateOffsetX?: unknown;
  angerPlateOffsetY?: unknown;
  angerPlateFollowAnger?: unknown;
  angerPlateLevelBadge?: unknown;
  angerPlateContent?: unknown;
} | null;

export function normalizeAngerPlateSettings(raw?: RawSettings): AngerPlateSettings {
  return {
    enabled: raw?.angerPlateEnabled !== false,
    scale: clampAngerPlateScale(raw?.angerPlateScale ?? 1),
    shake: clampAngerPlateShake(raw?.angerPlateShake ?? 1),
    hold: clampAngerPlateHoldSec(raw?.angerPlateHoldSec ?? ANGER_PLATE_HOLD_RANGE.default),
    arcs: raw?.angerPlateArcsEnabled !== false,
    offsetX: clampAngerPlateOffset(raw?.angerPlateOffsetX ?? 0),
    offsetY: clampAngerPlateOffset(raw?.angerPlateOffsetY ?? 0),
    followAnger: raw?.angerPlateFollowAnger !== false,
    levelBadge: raw?.angerPlateLevelBadge !== false,
  };
}

export interface AngerPlateContentSettings {
  version: number;
  linesByLocale: Record<string, readonly AngerPlateLine[]>;
}

const EMPTY_CONTENT: AngerPlateContentSettings = { version: 1, linesByLocale: {} };
let activeSettings: AngerPlateSettings = { ...ANGER_PLATE_DEFAULT_SETTINGS };
let activeContent: AngerPlateContentSettings = EMPTY_CONTENT;
let activeContentSignature = JSON.stringify(EMPTY_CONTENT);
let contentRevision = 0;

function asStr(raw: unknown, key: string): string {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' ? v : '';
}

export function normalizeAngerPlateContent(raw: unknown): AngerPlateContentSettings {
  if (!raw || typeof raw !== 'object') return { version: 1, linesByLocale: {} };
  const obj = raw as Record<string, unknown>;
  const version = Number.isFinite(Number(obj.version)) ? Math.max(0, Math.trunc(Number(obj.version))) : 1;
  const linesByLocale: Record<string, AngerPlateLine[]> = {};
  if (obj.linesByLocale && typeof obj.linesByLocale === 'object' && !Array.isArray(obj.linesByLocale)) {
    for (const [locale, rows] of Object.entries(obj.linesByLocale as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      linesByLocale[locale] = rows.map((row) => {
        const line = { text: asStr(row, 'text') } as AngerPlateLine;
        for (const k of ANGER_PLATE_COLOR_KEYS) line[k] = asStr(row, k);
        return line;
      });
    }
  }
  return { version, linesByLocale };
}

export const angerPlateContent = (): AngerPlateContentSettings => activeContent;
export const angerPlateContentRevision = (): number => contentRevision;
export const angerPlateSettings = (): AngerPlateSettings => activeSettings;

export function setAngerPlateSettings(raw?: RawSettings): AngerPlateSettings {
  const nextContent = normalizeAngerPlateContent(raw?.angerPlateContent);
  const sig = JSON.stringify(nextContent);
  if (sig !== activeContentSignature) {
    activeContentSignature = sig;
    activeContent = nextContent;
    contentRevision += 1;
    rowsCache = null;
  }
  activeSettings = normalizeAngerPlateSettings(raw);
  setAngerLevelChargeSec(activeSettings.hold);
  return activeSettings;
}

const FIT_KEYS = [
  'scale', 'requested', 'clamped', 'offsetX', 'offsetY',
  'effectiveOffsetX', 'effectiveOffsetY', 'offsetClamped',
] as const;

let fitListener: ((fit: PlateScaleFit) => void) | null = null;
const REPORTED_FIT: PlateScaleFit = {
  scale: 1, requested: 1, clamped: false, shiftX: 0, shiftY: 0,
  offsetX: 0, offsetY: 0, effectiveOffsetX: 0, effectiveOffsetY: 0, offsetClamped: false,
};

export function onAngerPlateFit(listener: ((fit: PlateScaleFit) => void) | null): void {
  fitListener = listener;
  REPORTED_FIT.requested = NaN;
}

// ---------------------------------------------------------------------------------------------
// Typography (pure)
// ---------------------------------------------------------------------------------------------

export interface PlateGlyph { ch: string; size: number; dy: number; rot: number; x: number; w: number; }
export interface PlateBox { left: number; right: number; top: number; bottom: number; }
export interface PlateLayout {
  text: string;
  seed: number;
  baseSize: number;
  canvasW: number;
  canvasH: number;
  glyphs: PlateGlyph[];
  totalW: number;
  naturalW: number;
  startX: number;
  centerY: number;
  skewDeg: number;
  extrudeSteps: number;
  ink: PlateBox;
}

export function plateExtrudeSteps(size: number, params: AngerPlateBakeParams = ANGER_PLATE_BAKE): number {
  return clampNum(Math.round(params.extrudeStepFactor * size * 10), params.extrudeStepsMin, params.extrudeStepsMax);
}

function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function layoutPlate(
  text: string,
  measure: (ch: string, size: number) => number,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  seed: number = hashText(text),
): PlateLayout {
  const chars = Array.from(text || ' ');
  const { canvasW, canvasH } = params;

  const build = (baseSize: number): PlateLayout => {
    const rnd = mulberry32(seed);
    const glyphs: PlateGlyph[] = [];
    let naturalW = 0;
    let totalW = 0;
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      const small = params.smallChars.includes(ch) ? params.smallFactor : 1;
      const size = baseSize * small * (1 + (rnd() * 2 - 1) * params.sizeJitter);
      const phase = i * params.waveFreq * Math.PI;
      const u = chars.length > 1 ? i / (chars.length - 1) : 0.5;
      const dy =
        Math.sin(phase) * size * params.waveAmp * 0.5 +
        Math.cos(phase * 0.62 + 1.1) * size * params.waveAmp * 0.22 -
        (u - 0.5) * params.baselineRiseFactor * size;
      const rot = (rnd() * 2 - 1) * params.charRotDeg + Math.sin(phase * 0.5) * params.charRotDeg * 0.35;
      const w = Math.max(1, measure(ch, size));
      glyphs.push({ ch, size, dy, rot, x: totalW + w / 2, w });
      naturalW += w;
      totalW += w * (1 - params.overlap);
    }
    const startX = canvasW / 2 - totalW / 2;
    const centerY = canvasH / 2 + baseSize * 0.03;
    const extrudeSteps = plateExtrudeSteps(baseSize, params);
    return {
      text, seed, baseSize, canvasW, canvasH, glyphs, totalW, naturalW,
      startX, centerY, skewDeg: params.skewDeg, extrudeSteps,
      ink: measureInk(glyphs, startX, centerY, params, extrudeSteps),
    };
  };

  let baseSize = params.baseSizeMax;
  let layout = build(baseSize);
  for (let pass = 0; pass < 4; pass += 1) {
    const pad = params.padFactor * baseSize;
    if (layout.totalW + pad * 2 <= canvasW) break;
    const next = clampNum(
      baseSize * (Math.max(1, canvasW - pad * 2) / layout.totalW) * 0.995,
      params.baseSizeMin,
      params.baseSizeMax,
    );
    if (!(next < baseSize - 0.01)) break;
    baseSize = next;
    layout = build(baseSize);
  }
  return layout;
}

const ANGER_PLATE_MIN_STROKE_PX = 1.1;

function measureInk(
  glyphs: PlateGlyph[],
  startX: number,
  centerY: number,
  params: AngerPlateBakeParams,
  extrudeSteps: number,
): PlateBox {
  const skewTan = Math.tan((params.skewDeg * Math.PI) / 180);
  const extrude = extrudeSteps * params.extrudeStepFactor;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const g of glyphs) {
    const rad = (g.rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfStroke = Math.max(ANGER_PLATE_MIN_STROKE_PX, params.strokeWidthFactor * g.size) / 2;
    const hx = g.w / 2 + halfStroke + extrude * g.size;
    const hy = g.size / 2 + halfStroke + extrude * g.size;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const ly = sy * hy;
        const shearedX = sx * hx + skewTan * ly;
        const px = startX + g.x + shearedX * cos - ly * sin;
        const py = centerY + g.dy + shearedX * sin + ly * cos;
        if (px < left) left = px;
        if (px > right) right = px;
        if (py < top) top = py;
        if (py > bottom) bottom = py;
      }
    }
  }
  return { left, right, top, bottom };
}

// ---------------------------------------------------------------------------------------------
// Painting (pure)
// ---------------------------------------------------------------------------------------------

export interface PlatePaintContext {
  clearRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  measureText(text: string): { width: number };
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): { addColorStop(stop: number, color: string): void };
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  font: string; textAlign: string; textBaseline: string; lineJoin: string;
  miterLimit: number; lineWidth: number; strokeStyle: unknown; fillStyle: unknown;
  shadowColor: string; shadowBlur: number; globalAlpha: number;
}

const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export function mixHex(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const k = clampNum(t, 0, 1);
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)},${Math.round(a[1] + (b[1] - a[1]) * k)},${Math.round(a[2] + (b[2] - a[2]) * k)})`;
}

/** Layer order: extrusion -> solid glow rim -> dark outline -> hard purple edge -> flat fill. */
export function drawPlate(
  ctx: PlatePaintContext,
  layout: PlateLayout,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  palette: AngerPlatePalette = ANGER_PLATE_PALETTE,
  seed: number = layout.seed ^ 0x9e3779b9,
  fontFor: (size: number) => string = plateFont,
): void {
  const rnd = mulberry32(seed);
  const skewTan = Math.tan((layout.skewDeg * Math.PI) / 180);
  const steps = layout.extrudeSteps;
  ctx.clearRect(0, 0, layout.canvasW, layout.canvasH);

  for (const g of layout.glyphs) {
    const size = g.size;
    const strokeW = Math.max(ANGER_PLATE_MIN_STROKE_PX, params.strokeWidthFactor * size);
    const step = params.extrudeStepFactor * size;
    const jitterPx = params.strokeJitterFactor * size;

    ctx.save();
    ctx.translate(layout.startX + g.x, layout.centerY + g.dy);
    ctx.rotate((g.rot * Math.PI) / 180);
    ctx.transform(1, 0, skewTan, 1, 0, 0);
    ctx.font = fontFor(size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    for (let i = steps; i >= 1; i -= 1) {
      const colour = mixHex(palette.extrudeFrom, palette.extrudeTo, 1 - i / steps);
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = colour;
      ctx.fillStyle = colour;
      ctx.strokeText(g.ch, i * step, i * step);
      ctx.fillText(g.ch, i * step, i * step);
    }
    if (params.glowBandFactor > 0) {
      ctx.lineWidth = Math.max(1, 2 * (params.glowBandFactor + params.strokeWidthFactor / 2) * size);
      ctx.strokeStyle = palette.glow;
      ctx.strokeText(g.ch, 0, 0);
    }
    for (let p = 0; p < params.strokePasses; p += 1) {
      if (jitterPx > 0) {
        ctx.lineWidth = strokeW * (1 + (rnd() - 0.5) * params.strokeWidthJitter);
        ctx.strokeStyle = palette.edge;
        ctx.strokeText(g.ch, (rnd() - 0.5) * jitterPx * 2, (rnd() - 0.5) * jitterPx * 2);
      } else {
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = palette.edge;
        ctx.strokeText(g.ch, 0, 0);
      }
    }
    if (params.hardEdgeFactor > 0) {
      ctx.lineWidth = Math.max(1, params.hardEdgeFactor * size);
      ctx.strokeStyle = palette.hardEdge;
      ctx.strokeText(g.ch, 0, 0);
    }
    ctx.fillStyle = palette.fillSolid;
    ctx.fillText(g.ch, 0, 0);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------------------------
// Lifecycle (pure)
// ---------------------------------------------------------------------------------------------

export interface PlatePhase {
  visible: boolean;
  scale: number;
  opacity: number;
  shake: number;
  shakeX: number;
  shakeY: number;
  rotDeg: number;
}

const createPlatePhase = (): PlatePhase => ({
  visible: false, scale: 0, opacity: 0, shake: 0, shakeX: 0, shakeY: 0, rotDeg: 0,
});

function hidePhase(out: PlatePhase): PlatePhase {
  out.visible = false;
  out.scale = 0; out.opacity = 0; out.shake = 0; out.shakeX = 0; out.shakeY = 0; out.rotDeg = 0;
  return out;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;
const easeInOutQuad = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export function plateShakeEnvelope(ageSec: number, timing = ANGER_PLATE_TIMING): number {
  const ms = ageSec * 1000;
  if (!(ms >= 0) || ms >= timing.shakeMs) return 0;
  const linear = 1 - ms / timing.shakeMs;
  return linear * linear;
}

export const ANGER_PLATE_SHAKE_BURST = { ms: 100, weight: 0.6, cellsPerSec: 45 } as const;

export const ANGER_PLATE_UPGRADE_PUNCH = {
  ms: 120, peak: 1.06, peakSmall: 1.04, smallH: 20, smallW: 320, smallViewportH: 260,
} as const;

export const upgradePunchSmall = (hCss: number, viewW: number, viewH: number): boolean =>
  hCss < ANGER_PLATE_UPGRADE_PUNCH.smallH ||
  viewW <= ANGER_PLATE_UPGRADE_PUNCH.smallW ||
  viewH <= ANGER_PLATE_UPGRADE_PUNCH.smallViewportH;

export const upgradePunchPeak = (small: boolean): number =>
  small ? ANGER_PLATE_UPGRADE_PUNCH.peakSmall : ANGER_PLATE_UPGRADE_PUNCH.peak;

export function upgradePunchFactor(punchAt: number, ageSec: number, small: boolean): number {
  if (!(punchAt >= 0) || !(ageSec >= punchAt)) return 1;
  const u = (ageSec - punchAt) / (ANGER_PLATE_UPGRADE_PUNCH.ms / 1000);
  return u >= 0 && u < 1 ? 1 + (upgradePunchPeak(small) - 1) * Math.sin(Math.PI * u) : 1;
}

export const ANGER_PLATE_DESK_HOP_CAP = { smallPx: 3.5, largePx: 5.5 } as const;

export function clampDeskHopPx(px: number, small: boolean): number {
  const cap = small ? ANGER_PLATE_DESK_HOP_CAP.smallPx : ANGER_PLATE_DESK_HOP_CAP.largePx;
  return clampNum(px, -cap, cap);
}

function shakeCell(cell: number, axis: number): number {
  let h = Math.imul(cell ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(axis + 1, 0x27d4eb2d);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

function shakeNoise(ageSec: number, axis: number): number {
  const t = ageSec * ANGER_PLATE_SHAKE_BURST.cellsPerSec;
  const cell = Math.floor(t);
  const f = t - cell;
  return lerp(shakeCell(cell, axis), shakeCell(cell + 1, axis), f * f * (3 - 2 * f));
}

function shakeBurstWeight(ageSec: number): number {
  const { ms, weight } = ANGER_PLATE_SHAKE_BURST;
  if (!(ageSec >= 0) || ageSec * 1000 >= ms) return 0;
  const left = 1 - (ageSec * 1000) / ms;
  return weight * left * left;
}

const breathScale = (elapsedMs: number, timing = ANGER_PLATE_TIMING): number =>
  1 + timing.breathAmp * Math.sin((2 * Math.PI * timing.breathHz * elapsedMs) / 1000);

export function platePhase(
  ageSec: number,
  timing = ANGER_PLATE_TIMING,
  out: PlatePhase = createPlatePhase(),
  holdBonusMs = 0,
): PlatePhase {
  const ms = ageSec * 1000;
  const bonus = Math.max(0, holdBonusMs);
  const popEnd = timing.popMs;
  const holdEnd = popEnd + timing.holdMs + bonus;
  if (!(ageSec >= 0) || ms >= holdEnd + timing.fadeMs) return hidePhase(out);

  out.shake = ms < holdEnd ? plateShakeEnvelope(ageSec, timing) : 0;
  if (out.shake > 0) {
    const burst = shakeBurstWeight(ageSec);
    const sine = 1 - burst;
    out.shakeX = out.shake * (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.x * ageSec) + burst * shakeNoise(ageSec, 0));
    out.shakeY = out.shake * (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.y * ageSec + 1.7) + burst * shakeNoise(ageSec, 1));
    out.rotDeg = timing.shakeRotDeg * out.shake * (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.rot * ageSec) + burst * shakeNoise(ageSec, 2));
  } else {
    out.shakeX = 0; out.shakeY = 0; out.rotDeg = 0;
  }
  out.visible = true;
  if (ms < popEnd) {
    const split = 0.7;
    const u = ms / popEnd;
    out.scale = u < split
      ? lerp(timing.popFrom, timing.popPeak, easeOutCubic(u / split))
      : lerp(timing.popPeak, 1, easeInOutQuad((u - split) / (1 - split)));
    out.opacity = Math.min(1, u / 0.5);
    return out;
  }
  if (ms < holdEnd) {
    out.scale = breathScale(ms - popEnd, timing);
    out.opacity = 1;
    return out;
  }
  out.scale = breathScale(timing.holdMs + bonus, timing);
  const fadeT = (ms - holdEnd) / timing.fadeMs;
  out.opacity = 1 - fadeT * fadeT;
  return out;
}

export interface PlateClock {
  primed: boolean;
  seen: number;
  age: number;
  timing: AngerPlateTiming;
  holdBonus: number;
}

export interface PlateAdvance {
  phase: PlatePhase;
  started: boolean;
  age: number;
  timing: AngerPlateTiming;
}

export const createPlateClock = (): PlateClock => ({
  primed: false, seen: NaN, age: -1, timing: ANGER_PLATE_TIMING, holdBonus: 0,
});

export function advancePlate(
  clock: PlateClock,
  dt: number,
  crossSince: number,
  timing = ANGER_PLATE_TIMING,
  out: PlateAdvance = { phase: createPlatePhase(), started: false, age: -1, timing: ANGER_PLATE_TIMING },
  extendHold = false,
  phaseAgeShift = 0,
): PlateAdvance {
  let started = false;
  if (!clock.primed) {
    clock.primed = true;
    clock.seen = crossSince;
    clock.timing = timing;
  } else if (crossSince !== clock.seen) {
    clock.seen = crossSince;
    clock.age = 0;
    clock.holdBonus = 0;
    clock.timing = timing;
    started = true;
  } else if (clock.age < 0) {
    clock.timing = timing;
  }
  if (clock.age < 0) {
    out.started = started; out.age = -1; out.timing = clock.timing;
    hidePhase(out.phase);
    return out;
  }
  clock.age += Math.max(0, dt);
  if (extendHold) {
    const held = clock.age * 1000 - clock.timing.popMs;
    if (held > clock.holdBonus) clock.holdBonus = held;
  }
  const phase = platePhase(clock.age + phaseAgeShift, clock.timing, out.phase, clock.holdBonus);
  if (!phase.visible) clock.age = -1;
  out.started = started; out.age = clock.age; out.timing = clock.timing;
  return out;
}

export function plateStale(age: number, lastStepMs: number, nowMs: number, staleMs = ANGER_PLATE_POLICY.staleMs): boolean {
  return age >= 0 && nowMs - lastStepMs > staleMs;
}

// ---------------------------------------------------------------------------------------------
// Placement (pure)
// ---------------------------------------------------------------------------------------------

export interface NdcRect { left: number; right: number; top: number; bottom: number; width: number; height: number; }

export function plateNdcRect(
  board: PlateBox,
  viewport: { width: number; height: number },
  policy = ANGER_PLATE_POLICY,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  out?: NdcRect,
): NdcRect {
  const kbWidth = Math.max(0.0001, board.right - board.left);
  const aspect = Math.max(0.1, viewport.width / Math.max(1, viewport.height));
  const width = (2 * policy.widthVsViewportHeight) / aspect;
  const height = (width * aspect * params.canvasH) / params.canvasW;
  const inset = policy.viewportInset;
  let right = Math.min(inset, board.right + policy.rightMarginNdc);
  let top = Math.min(inset, board.top + kbWidth * policy.upFactor);
  let left = right - width;
  let bottom = top - height;
  if (bottom < -inset) { const dy = -inset - bottom; bottom += dy; top += dy; }
  if (left < -inset) { const dx = -inset - left; left += dx; right += dx; }
  if (right > inset) { const dx = right - inset; left -= dx; right -= dx; }
  const rect = out ?? ({} as NdcRect);
  rect.left = left; rect.right = right; rect.top = top; rect.bottom = bottom;
  rect.width = width; rect.height = height;
  return rect;
}

export function plateScaleRect(rect: NdcRect, multiplier: number, out?: NdcRect): NdcRect {
  const m = Number.isFinite(multiplier) ? multiplier : 1;
  const width = rect.width * m;
  const height = rect.height * m;
  const right = rect.right;
  const bottom = rect.bottom;
  const target = out ?? ({} as NdcRect);
  target.left = right - width; target.right = right;
  target.top = bottom + height; target.bottom = bottom;
  target.width = width; target.height = height;
  return target;
}

export function plateShiftRect(rect: NdcRect, dx: number, dy: number, out?: NdcRect): NdcRect {
  const target = out ?? ({} as NdcRect);
  if (target !== rect) { target.width = rect.width; target.height = rect.height; }
  target.left = rect.left + dx; target.right = rect.right + dx;
  target.top = rect.top + dy; target.bottom = rect.bottom + dy;
  return target;
}

export interface PlateScaleFit {
  scale: number;
  requested: number;
  clamped: boolean;
  shiftX: number;
  shiftY: number;
  offsetX: number;
  offsetY: number;
  effectiveOffsetX: number;
  effectiveOffsetY: number;
  offsetClamped: boolean;
}

const FIT_PHASE = createPlatePhase();
const FIT_EXTENT = { left: 0, right: 0, top: 0, bottom: 0 };
const FIT_OVER = { left: 0, right: 0, top: 0, bottom: 0 };
const PEAK_SCAN_STEP_MS = 2;
const PEAK_SCAN_PAD_PX = 0.5;

function peakOverflow(minX: number, maxX: number, minY: number, maxY: number): void {
  FIT_OVER.left = FIT_EXTENT.left < minX ? minX - FIT_EXTENT.left + PEAK_SCAN_PAD_PX : 0;
  FIT_OVER.right = FIT_EXTENT.right > maxX ? FIT_EXTENT.right - maxX + PEAK_SCAN_PAD_PX : 0;
  FIT_OVER.top = FIT_EXTENT.top < minY ? minY - FIT_EXTENT.top + PEAK_SCAN_PAD_PX : 0;
  FIT_OVER.bottom = FIT_EXTENT.bottom > maxY ? FIT_EXTENT.bottom - maxY + PEAK_SCAN_PAD_PX : 0;
}

function measurePeakExtent(
  left: number, right: number, top: number, bottom: number,
  layout: PlateLayout, board: PlateBox, viewport: { width: number; height: number },
  timing: AngerPlateTiming, peakScale = 1, extraDyPx = 0,
): void {
  const w = ((right - left) / 2) * viewport.width;
  const h = ((top - bottom) / 2) * viewport.height;
  const cx = (((left + right) / 2) * 0.5 + 0.5) * viewport.width;
  const cy = (0.5 - ((top + bottom) / 2) * 0.5) * viewport.height;
  const amp = timing.shakeFactor * Math.max(1e-6, (board.right - board.left) * (viewport.width / 2));
  const canvasW = Math.max(1, layout.canvasW);
  const canvasH = Math.max(1, layout.canvasH);
  const fx0 = layout.ink.left / canvasW - 0.5, fx1 = layout.ink.right / canvasW - 0.5;
  const fy0 = layout.ink.top / canvasH - 0.5, fy1 = layout.ink.bottom / canvasH - 0.5;
  let lo = Infinity, hi = -Infinity, up = Infinity, down = -Infinity;
  for (let ms = 0; ms <= timing.shakeMs; ms += PEAK_SCAN_STEP_MS) {
    const phase = platePhase(ms / 1000, timing, FIT_PHASE);
    const rad = (phase.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const dx = phase.shakeX * amp;
    const dy = -phase.shakeY * amp + extraDyPx;
    const sc = phase.scale > peakScale ? phase.scale : peakScale;
    for (let fi = 0; fi < 2; fi += 1) {
      const ox = w * (fi === 0 ? fx0 : fx1);
      for (let gi = 0; gi < 2; gi += 1) {
        const oy = h * (gi === 0 ? fy0 : fy1);
        const x = cx + sc * (ox * cos - oy * sin) + dx;
        const y = cy + sc * (ox * sin + oy * cos) + dy;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
        if (y < up) up = y;
        if (y > down) down = y;
      }
    }
  }
  FIT_EXTENT.left = lo; FIT_EXTENT.right = hi; FIT_EXTENT.top = up; FIT_EXTENT.bottom = down;
}

export function plateScaleFit(
  base: NdcRect, layout: PlateLayout | null, board: PlateBox,
  viewport: { width: number; height: number }, requested: number,
  timing: AngerPlateTiming = ANGER_PLATE_TIMING, policy = ANGER_PLATE_POLICY,
  out?: PlateScaleFit, peakScale = 1, extraDyPx = 0,
): PlateScaleFit {
  const want = clampAngerPlateScale(requested);
  const result = out ?? ({} as PlateScaleFit);
  result.requested = want; result.scale = want; result.clamped = false;
  result.shiftX = 0; result.shiftY = 0;
  result.offsetX = 0; result.offsetY = 0;
  result.effectiveOffsetX = 0; result.effectiveOffsetY = 0; result.offsetClamped = false;
  if (!layout || !(viewport.width > 0) || !(viewport.height > 0)) return result;

  const lidNdc = board.top + policy.eyelidClearanceVsKeyboardWidth * Math.max(1e-6, board.right - board.left);
  const lidPx = (0.5 - lidNdc * 0.5) * viewport.height;
  const topLimitPx = extraDyPx < 0 ? Math.max(0, lidPx) : 0;
  if (!(want > 1)) {
    slideIntoFrame(result, base, layout, board, viewport, timing, peakScale, extraDyPx, topLimitPx);
    return result;
  }

  const sx = viewport.width / 2, sy = viewport.height / 2;
  const kbWidthPx = Math.max(1e-6, (board.right - board.left) * sx);
  const quadW = base.width * sx, quadH = base.height * sy;
  const rightPx = (0.5 + base.right * 0.5) * viewport.width;
  const bottomPx = (0.5 - base.bottom * 0.5) * viewport.height;
  const canvasW = Math.max(1, layout.canvasW), canvasH = Math.max(1, layout.canvasH);
  const fx0 = layout.ink.left / canvasW - 0.5, fx1 = layout.ink.right / canvasW - 0.5;
  const fy0 = layout.ink.top / canvasH - 0.5, fy1 = layout.ink.bottom / canvasH - 0.5;

  let ceiling = Infinity;
  for (let ms = 0; ms <= timing.shakeMs; ms += PEAK_SCAN_STEP_MS) {
    const phase = platePhase(ms / 1000, timing, FIT_PHASE);
    const rad = (phase.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const ax = rightPx + phase.shakeX * timing.shakeFactor * kbWidthPx;
    const ay = bottomPx - phase.shakeY * timing.shakeFactor * kbWidthPx + extraDyPx;
    const sc = phase.scale > peakScale ? phase.scale : peakScale;
    for (let fi = 0; fi < 2; fi += 1) {
      const ox = quadW * (fi === 0 ? fx0 : fx1);
      for (let gi = 0; gi < 2; gi += 1) {
        const oy = quadH * (gi === 0 ? fy0 : fy1);
        const bx = -quadW / 2 + sc * (ox * cos - oy * sin);
        const by = -quadH / 2 + sc * (ox * sin + oy * cos);
        if (bx < 0) ceiling = Math.min(ceiling, -ax / bx);
        if (by > 0) ceiling = Math.min(ceiling, (viewport.height - ay) / by);
        else if (by < 0) ceiling = Math.min(ceiling, (lidPx - ay) / by);
      }
    }
  }
  const allowed = Math.min(want, Math.max(ANGER_PLATE_SCALE_RANGE.min, ceiling));
  const snapped = Math.max(ANGER_PLATE_SCALE_RANGE.min, Math.floor(allowed * 100 + 1e-9) / 100);
  result.scale = snapped < want ? snapped : want;
  result.clamped = result.scale < want;
  slideIntoFrame(result, base, layout, board, viewport, timing, peakScale, extraDyPx, topLimitPx);
  return result;
}

function slideIntoFrame(
  result: PlateScaleFit, base: NdcRect, layout: PlateLayout, board: PlateBox,
  viewport: { width: number; height: number }, timing: AngerPlateTiming,
  peakScale = 1, extraDyPx = 0, topLimitPx = 0,
): void {
  const w = base.width * result.scale, h = base.height * result.scale;
  const left = base.right - w, right = base.right, top = base.bottom + h, bottom = base.bottom;
  const wPx = (w / 2) * viewport.width, hPx = (h / 2) * viewport.height;
  const cx = (((left + right) / 2) * 0.5 + 0.5) * viewport.width;
  const cy = (0.5 - ((top + bottom) / 2) * 0.5) * viewport.height;
  const canvasW = Math.max(1, layout.canvasW), canvasH = Math.max(1, layout.canvasH);
  const oxMax = wPx * Math.max(Math.abs(layout.ink.left / canvasW - 0.5), Math.abs(layout.ink.right / canvasW - 0.5));
  const oyMax = hPx * Math.max(Math.abs(layout.ink.top / canvasH - 0.5), Math.abs(layout.ink.bottom / canvasH - 0.5));
  const scaleMax = Math.max(timing.popPeak, 1 + timing.breathAmp, peakScale);
  const sinMax = Math.sin((timing.shakeRotDeg * Math.PI) / 180);
  const amp = timing.shakeFactor * Math.max(1e-6, (board.right - board.left) * (viewport.width / 2));
  const reachX = scaleMax * (oxMax + oyMax * sinMax) + amp;
  const reachY = scaleMax * (oyMax + oxMax * sinMax) + amp + Math.abs(extraDyPx);
  if (cx - reachX >= 0 && cx + reachX <= viewport.width && cy - reachY >= topLimitPx && cy + reachY <= viewport.height) {
    return;
  }
  measurePeakExtent(left, right, top, bottom, layout, board, viewport, timing, peakScale, extraDyPx);
  peakOverflow(0, viewport.width, topLimitPx, viewport.height);
  result.shiftX = ((FIT_OVER.left - FIT_OVER.right) / viewport.width) * 2;
  const shiftNdcY = ((FIT_OVER.top - FIT_OVER.bottom) / viewport.height) * 2;
  result.shiftY = shiftNdcY === 0 ? 0 : -shiftNdcY;
}

export function applyAngerPlateOffset(
  rect: NdcRect, requestedX: number, requestedY: number, board: PlateBox,
  layout: PlateLayout | null, viewport: { width: number; height: number },
  timing: AngerPlateTiming, policy: typeof ANGER_PLATE_POLICY, out: NdcRect, fit: PlateScaleFit,
): NdcRect {
  const reqX = clampAngerPlateOffset(requestedX);
  const reqY = clampAngerPlateOffset(requestedY);
  fit.offsetX = reqX; fit.offsetY = reqY;
  fit.effectiveOffsetX = reqX; fit.effectiveOffsetY = reqY; fit.offsetClamped = false;
  const kbW = Math.max(1e-6, board.right - board.left);
  const vw = viewport.width, vh = viewport.height;
  const dyScale = vw / Math.max(1e-6, vh);
  const shifted = plateShiftRect(rect, reqX * kbW, -reqY * kbW * dyScale, out);
  if ((reqX === 0 && reqY === 0) || !layout || !(vw > 0) || !(vh > 0)) return shifted;

  measurePeakExtent(shifted.left, shifted.right, shifted.top, shifted.bottom, layout, board, viewport, timing);
  const kwPx = Math.max(1e-6, kbW * (vw / 2));
  const lidPx = (0.5 - (board.top + policy.eyelidClearanceVsKeyboardWidth * kbW) * 0.5) * vh;
  peakOverflow(0, vw, lidPx, vh);
  let effX = clampAngerPlateOffset(reqX - (FIT_OVER.right - FIT_OVER.left) / kwPx);
  let effY = clampAngerPlateOffset(reqY - (FIT_OVER.bottom - FIT_OVER.top) / kwPx);
  effX = reqX >= 0 ? Math.max(0, effX) : Math.min(0, effX);
  effY = reqY >= 0 ? Math.max(0, effY) : Math.min(0, effY);
  fit.effectiveOffsetX = effX; fit.effectiveOffsetY = effY;
  fit.offsetClamped = Math.abs(effX - reqX) > 1e-9 || Math.abs(effY - reqY) > 1e-9;
  return fit.offsetClamped ? plateShiftRect(rect, effX * kbW, -effY * kbW * dyScale, out) : shifted;
}

export function ndcRectToPx(rect: NdcRect, viewportW: number, viewportH: number): PlateBox & { width: number; height: number } {
  const left = (rect.left * 0.5 + 0.5) * viewportW;
  const right = (rect.right * 0.5 + 0.5) * viewportW;
  const top = (0.5 - rect.top * 0.5) * viewportH;
  const bottom = (0.5 - rect.bottom * 0.5) * viewportH;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

export function inkRectPx(layout: PlateLayout, quad: PlateBox & { width: number; height: number }): PlateBox & { width: number; height: number } {
  const sx = quad.width / layout.canvasW;
  const sy = quad.height / layout.canvasH;
  const left = quad.left + layout.ink.left * sx;
  const right = quad.left + layout.ink.right * sx;
  const top = quad.top + layout.ink.top * sy;
  const bottom = quad.top + layout.ink.bottom * sy;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

// ---------------------------------------------------------------------------------------------
// Mount, idle warm-up pool & 2D overlay
// ---------------------------------------------------------------------------------------------

interface PlateScratch { box: THREE.Box3; corners: THREE.Vector3[]; axis: [number, number]; }

export function createPlateScratch(THREE_: ThreeNamespace): PlateScratch {
  return { box: new THREE_.Box3(), corners: Array.from({ length: 8 }, () => new THREE_.Vector3()), axis: [0, 0] };
}

export const ANGER_PLATE_WARM = { timeoutMs: 1000 } as const;
export const ANGER_PLATE_POOL = { maxBakes: 8 } as const;
export const PLATE_BADGE_TEXTS = ['', 'Lv.1', 'Lv.2', 'Lv.3 MAX'] as const;

interface PlateHostBox { left: number; top: number; width: number; height: number; }
interface PlateDraw { x: number; y: number; rotDeg: number; width: number; height: number; scale: number; opacity: number; }
interface PlateBadgeBake {
  key: string; canvas: HTMLCanvasElement; layout: PlateLayout;
  canvasW: number; canvasH: number; line: AngerPlateLine; palette: AngerPlatePalette;
  paintTop: number; paintBottom: number;
}
interface PlateBake {
  key: string; text: string; line: AngerPlateLine;
  canvas: HTMLCanvasElement; copy: HTMLCanvasElement | null; layout: PlateLayout;
  canvasW: number; copyW: number; paintTop: number; paintBottom: number;
}
interface PlateRow { key: string; line: AngerPlateLine; index: number; }

let plateTextSource: (() => readonly string[]) | null = null;
let plateLocaleSource: (() => string) | null = null;
let plateLine = 0;
let rowsCache: { locale: string; revision: number; rows: readonly PlateRow[] } | null = null;
let angerPlateDebug = false;

export const setAngerPlateTextSource = (source: (() => readonly string[]) | null): void => { plateTextSource = source; };
export const setAngerPlateLocaleSource = (source: (() => string) | null): void => { plateLocaleSource = source; rowsCache = null; };
export const angerPlateLine = (): number => plateLine;
export const setAngerPlateDebug = (on: boolean): void => { angerPlateDebug = on; };
const badgeDebug = (...parts: unknown[]): void => { if (angerPlateDebug) console.debug('[anger-badge]', ...parts); };

function rowsWithKeys(lines: readonly AngerPlateLine[]): readonly PlateRow[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line.text, (counts.get(line.text) ?? 0) + 1);
  const seen = new Map<string, number>();
  return lines.map((line, index) => {
    if ((counts.get(line.text) ?? 0) <= 1) return { key: line.text, line, index };
    const n = seen.get(line.text) ?? 0;
    seen.set(line.text, n + 1);
    return { key: `${n}\u0000${line.text}`, line, index };
  });
}

function rowsForLocale(locale: string): readonly PlateRow[] {
  if (rowsCache && rowsCache.locale === locale && rowsCache.revision === contentRevision) return rowsCache.rows;
  const rows = rowsWithKeys(resolveAngerPlateLines(locale, activeContent.linesByLocale[locale] ?? null));
  rowsCache = { locale, revision: contentRevision, rows };
  return rows;
}

function mountRows(fallback: string): readonly PlateRow[] {
  if (plateLocaleSource) return rowsForLocale(plateLocaleSource());
  const texts = plateTextSource?.() ?? [];
  return rowsWithKeys(texts.length === 0 ? [angerPlateLineAt(fallback, 0)] : expandAngerPlateLines(Array.from(new Set(texts))));
}

function rowForText(rows: readonly PlateRow[], text: string): PlateRow {
  if (rows.length > 0) {
    const cursor = ((plateLine % rows.length) + rows.length) % rows.length;
    if (rows[cursor].line.text === text) return rows[cursor];
    for (const row of rows) if (row.line.text === text) return row;
  }
  return { key: text, line: angerPlateLineAt(text, 0), index: 0 };
}

export function angerPlateCurrentText(locale: string): string {
  const rows = rowsForLocale(locale);
  return rows.length === 0 ? '' : rows[((plateLine % rows.length) + rows.length) % rows.length].line.text;
}

function makeGlyphMeasurer(ctx: CanvasRenderingContext2D, fontFor: (size: number) => string = plateFont) {
  return (ch: string, size: number): number => {
    ctx.font = fontFor(size);
    const w = ctx.measureText(ch).width;
    return Number.isFinite(w) && w > 0 ? w : size * 0.5;
  };
}

function zeroCanvas(canvas: HTMLCanvasElement | null): void {
  if (canvas) { canvas.width = 0; canvas.height = 0; }
}

function putLruBake<T>(pool: Map<string, T>, max: number, key: string, val: T, free: (v: T) => void): void {
  pool.delete(key);
  pool.set(key, val);
  while (pool.size > max) {
    const oldest = pool.keys().next().value as string;
    free(pool.get(oldest)!);
    pool.delete(oldest);
  }
}

interface PlateMount {
  clock: PlateClock;
  advance: PlateAdvance;
  lastStepMs: number;
  text: string;
  line: AngerPlateLine | null;
  canvas: HTMLCanvasElement | null;
  copy: HTMLCanvasElement | null;
  layout: PlateLayout | null;
  canvasW: number;
  copyW: number;
  pool: Map<string, PlateBake>;
  key: string | null;
  lockedRow: PlateRow | null;
  revision: number;
  warm: 'idle' | 'queued' | 'done';
  bakes: number;
  visible: boolean;
  overlay: HTMLCanvasElement | null;
  host: HTMLCanvasElement | null;
  box: PlateHostBox;
  dpr: number;
  draw: PlateDraw;
  runLevel: number;
  shakeTier: number;
  rawLevel: number;
  rawLevelPrev: number;
  badgeLevel: number;
  outgoingBadgeLevel: number;
  pendingBadgeLevel: number;
  upgradePunchAt: number;
  runRowIndex: number;
  pendingRow: PlateRow | null;
  outgoingSource: CanvasImageSource | null;
  transitionAt: number;
  badgePool: Map<string, PlateBadgeBake>;
  outgoingLine: AngerPlateLine | null;
  paintTop: number;
  paintBottom: number;
  fadeShift: number;
  fx: FxUnit[];
  fxEnabled: boolean[];
  fxFrame: FxFrameContext;
  staleTimer: ReturnType<typeof setTimeout> | null;
  viewport: { width: number; height: number };
  scratch: PlateScratch;
  boardNdc: PlateBox;
  baseNdc: NdcRect;
  scaledNdc: NdcRect;
  offsetNdc: NdcRect;
  fit: PlateScaleFit;
}

const MOUNTS = new WeakMap<object, PlateMount>();
type MountLink = { deref: () => PlateMount | undefined };
const OVERLAYS: Array<{ overlay: HTMLCanvasElement; host: HTMLCanvasElement; mount: MountLink }> = [];

const linkMount = (mount: PlateMount): MountLink =>
  typeof WeakRef === 'function' ? new WeakRef(mount) : { deref: () => mount };

function reclaimDetachedOverlays(): void {
  for (let i = OVERLAYS.length - 1; i >= 0; i -= 1) {
    const entry = OVERLAYS[i];
    if (entry.host.isConnected) continue;
    OVERLAYS.splice(i, 1);
    const owner = entry.mount.deref();
    if (owner && owner.overlay === entry.overlay) { owner.overlay = null; owner.host = null; }
    entry.overlay.remove();
  }
}

function trackOverlay(overlay: HTMLCanvasElement, host: HTMLCanvasElement, mount: PlateMount): void {
  const known = OVERLAYS.find((entry) => entry.overlay === overlay);
  if (known) known.host = host;
  else OVERLAYS.push({ overlay, host, mount: linkMount(mount) });
}

export const angerPlateMount = (camera: object): Readonly<PlateMount> | undefined => MOUNTS.get(camera);
const nowMs = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
const readDpr = (): number => {
  const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
};

export function boardNdcRect(
  camera: THREE.PerspectiveCamera, boardGroup: THREE.Object3D, scratch: PlateScratch, out?: PlateBox,
): PlateBox {
  camera.updateMatrixWorld();
  const box = scratch.box.makeEmpty();
  boardGroup.updateWorldMatrix(true, true);
  for (const child of boardGroup.children) {
    if ((child as THREE.Object3D & { isInstancedMesh?: boolean }).isInstancedMesh) box.expandByObject(child);
  }
  if (box.isEmpty()) box.setFromObject(boardGroup);
  let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
  let i = 0;
  const axis = scratch.axis;
  for (let a = 0; a < 2; a += 1) {
    axis[0] = a === 0 ? box.min.x : box.max.x;
    for (let b = 0; b < 2; b += 1) {
      axis[1] = b === 0 ? box.min.y : box.max.y;
      for (let c = 0; c < 2; c += 1) {
        const v = scratch.corners[i++];
        v.set(axis[0], axis[1], c === 0 ? box.min.z : box.max.z).project(camera);
        if (v.x < left) left = v.x;
        if (v.x > right) right = v.x;
        if (v.y > top) top = v.y;
        if (v.y < bottom) bottom = v.y;
      }
    }
  }
  const rect = out ?? { left: 0, right: 0, top: 0, bottom: 0 };
  rect.left = left; rect.right = right; rect.top = top; rect.bottom = bottom;
  return rect;
}

function resetRunFields(mount: PlateMount): void {
  mount.runRowIndex = -1;
  mount.lockedRow = null;
  mount.pendingRow = null;
  mount.outgoingSource = null;
  mount.outgoingLine = null;
  mount.transitionAt = -1;
  mount.rawLevel = 0;
  mount.rawLevelPrev = 0;
  mount.badgeLevel = 0;
  mount.outgoingBadgeLevel = 0;
  mount.pendingBadgeLevel = 0;
  mount.upgradePunchAt = -1;
  mount.fadeShift = 0;
}

function hideMount(mount: PlateMount): void {
  mount.clock.age = -1;
  clearStaleTimer(mount);
  if (mount.visible) plateLine = mount.runRowIndex >= 0 ? mount.runRowIndex + 1 : plateLine + 1;
  mount.visible = false;
  for (let i = 0; i < mount.fx.length; i += 1) {
    mount.fx[i].release();
    mount.fxEnabled[i] = false;
  }
  resetRunFields(mount);
  for (const bake of mount.badgePool.values()) zeroCanvas(bake.canvas);
  mount.badgePool.clear();
  if (mount.overlay) {
    zeroCanvas(mount.overlay);
    mount.overlay.style.visibility = 'hidden';
  }
  REPORTED_FIT.requested = NaN;
}

function readViewportCss(out: { width: number; height: number }): void {
  const w = typeof window === 'undefined' ? 0 : Number(window.innerWidth);
  const h = typeof window === 'undefined' ? 0 : Number(window.innerHeight);
  out.width = Number.isFinite(w) && w > 0 ? w : 0;
  out.height = Number.isFinite(h) && h > 0 ? h : 0;
}

export function paintBake(
  ctx: CanvasRenderingContext2D, text: string, measure: (ch: string, size: number) => number,
  params: AngerPlateBakeParams, plan: PlateBakePlan,
  palette: AngerPlatePalette = ANGER_PLATE_PALETTE, fontFor: (size: number) => string = plateFont,
): void {
  const layout = layoutPlate(text, measure, params);
  if (!(plan.supersample > 1)) {
    drawPlate(ctx, layout, params, palette, layout.seed ^ 0x9e3779b9, fontFor);
    return;
  }
  const hi = document.createElement('canvas');
  hi.width = plan.drawW;
  hi.height = plan.drawH;
  const hiCtx = hi.getContext('2d');
  if (!hiCtx) return;
  hiCtx.scale(plan.supersample, plan.supersample);
  drawPlate(hiCtx, layout, params, palette, layout.seed ^ 0x9e3779b9, fontFor);
  ctx.clearRect(0, 0, plan.canvasW, plan.canvasH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(hi, 0, 0, plan.canvasW, plan.canvasH);
  ctx.getImageData(0, 0, 1, 1);
  zeroCanvas(hi);
}

const releaseBake = (bake: PlateBake): void => { zeroCanvas(bake.canvas); zeroCanvas(bake.copy); };

function bakeMount(mount: PlateMount, row: PlateRow, rect: NdcRect, deviceWidth: number): boolean {
  syncContentRevision(mount);
  const text = row.line.text;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const measure = makeGlyphMeasurer(ctx);
  const plan = plateBakePlan((rect.width / 2) * mount.viewport.width);
  const { canvasW, canvasH } = plan;
  canvas.width = canvasW;
  canvas.height = canvasH;
  const baseParams = canvasW === ANGER_PLATE_BAKE.canvasW && canvasH === ANGER_PLATE_BAKE.canvasH
    ? ANGER_PLATE_BAKE
    : { ...ANGER_PLATE_BAKE, canvasW, canvasH };
  const allRows = mountRows(text);
  const common = allRows.length > 1
    ? allRows.reduce((min, c) => Math.min(min, layoutPlate(c.line.text, measure, baseParams).baseSize), baseParams.baseSizeMax)
    : baseParams.baseSizeMax;
  const params = allRows.length > 1
    ? { ...baseParams, baseSizeMax: common, baseSizeMin: Math.min(baseParams.baseSizeMin, common) }
    : baseParams;
  const layout = layoutPlate(text, measure, params);
  paintBake(ctx, text, measure, params, plan, platePaletteForLine(row.line));
  const paint = scanPaintBounds(canvas);
  const bake: PlateBake = {
    key: row.key, text, line: row.line, canvas, copy: null, layout,
    canvasW, copyW: canvasW,
    paintTop: paint ? paint.top : layout.ink.top,
    paintBottom: paint ? paint.bottom : layout.ink.bottom,
  };
  putLruBake(mount.pool, ANGER_PLATE_POOL.maxBakes, row.key, bake, releaseBake);
  mount.bakes += 1;
  makeCopy(bake, deviceWidth);
  useBake(mount, bake);
  mount.warm = allRows.some((c) => !mount.pool.has(c.key)) ? 'idle' : 'done';
  return true;
}

function releaseBakes(mount: PlateMount): void {
  mount.outgoingSource = null;
  mount.transitionAt = -1;
  for (const bake of mount.pool.values()) releaseBake(bake);
  mount.pool.clear();
  mount.key = null; mount.text = ''; mount.line = null;
  mount.canvas = null; mount.copy = null; mount.layout = null;
  mount.canvasW = 0; mount.copyW = 0;
}

function syncContentRevision(mount: PlateMount): void {
  if (mount.revision === contentRevision || mount.visible) return;
  releaseBakes(mount);
  mount.warm = 'idle';
  mount.revision = contentRevision;
}

function useBake(mount: PlateMount, bake: PlateBake): void {
  mount.pool.delete(bake.key);
  mount.pool.set(bake.key, bake);
  mount.key = bake.key; mount.text = bake.text; mount.line = bake.line;
  mount.canvas = bake.canvas; mount.copy = bake.copy; mount.layout = bake.layout;
  mount.canvasW = bake.canvasW; mount.copyW = bake.copyW;
  mount.paintTop = bake.paintTop; mount.paintBottom = bake.paintBottom;
}

function makeCopy(bake: PlateBake, deviceWidth: number): void {
  zeroCanvas(bake.copy);
  bake.copy = null;
  bake.copyW = bake.canvasW;
  const source = bake.canvas;
  if (!(deviceWidth > 0)) return;
  const wanted = Math.ceil(ANGER_PLATE_OVERLAY.oversample * deviceWidth);
  if (wanted >= source.width) return;
  const copy = document.createElement('canvas');
  copy.width = wanted;
  copy.height = Math.max(1, Math.round((wanted * source.height) / source.width));
  const ctx = copy.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, copy.width, copy.height);
  ctx.getImageData(0, 0, 1, 1);
  bake.copy = copy;
  bake.copyW = wanted;
}

const plateCopyStale = (bake: PlateBake, deviceWidth: number): boolean =>
  bake.copyW < bake.canvasW &&
  Math.ceil(ANGER_PLATE_OVERLAY.oversample * deviceWidth) > bake.copyW * ANGER_PLATE_OVERLAY.copySlack;

const plateBakeStale = (bake: PlateBake, rect: NdcRect, viewportWidth: number): boolean =>
  plateBakeWidth((rect.width / 2) * viewportWidth) > bake.canvasW * 1.2;

interface PlateLocalQuad { x: number; y: number; widthUnits: number; heightUnits: number; }

export function plateLocalQuad(
  camera: THREE.PerspectiveCamera, rect: NdcRect,
  distance: number = ANGER_PLATE_POLICY.distance, out?: PlateLocalQuad,
): PlateLocalQuad {
  const e = camera.projectionMatrix.elements;
  const quad = out ?? ({} as PlateLocalQuad);
  quad.x = (((rect.left + rect.right) / 2 + e[8]) * distance) / e[0];
  quad.y = (((rect.top + rect.bottom) / 2 + e[9]) * distance) / e[5];
  quad.widthUnits = (rect.width * distance) / e[0];
  quad.heightUnits = (rect.height * distance) / e[5];
  return quad;
}

function deskHopProjectedPx(camera: THREE.PerspectiveCamera, mount: PlateMount, hopY: number): number {
  if (!(Math.abs(hopY) > 1e-9)) return 0;
  const scratch = mount.scratch;
  const a = scratch.corners[0], b = scratch.corners[1];
  scratch.box.getCenter(a);
  const { x, y, z } = a;
  a.set(x, y, z).project(camera);
  b.set(x, y + hopY, z).project(camera);
  return -(b.y - a.y) * 0.5 * mount.viewport.height;
}

function projectPlate(
  camera: THREE.PerspectiveCamera, boardGroup: THREE.Object3D, mount: PlateMount,
  settings: AngerPlateSettings, timing: AngerPlateTiming, deskHopY = 0,
): NdcRect {
  readViewportCss(mount.viewport);
  const board = boardNdcRect(camera, boardGroup, mount.scratch, mount.boardNdc);
  const base = plateNdcRect(board, mount.viewport, ANGER_PLATE_POLICY, ANGER_PLATE_BAKE, mount.baseNdc);
  const plateHCss = base.height * mount.viewport.height * 0.5;
  const punchSmall = upgradePunchSmall(plateHCss, mount.viewport.width, mount.viewport.height);
  const hopPxRaw = deskHopProjectedPx(camera, mount, deskHopY);
  const hopPx = clampDeskHopPx(hopPxRaw, punchSmall);
  const fit = plateScaleFit(
    base,
    mount.layout,
    board,
    mount.viewport,
    settings.scale,
    timing,
    ANGER_PLATE_POLICY,
    mount.fit,
    upgradePunchPeak(punchSmall),
    hopPx,
  );
  const shifted = plateShiftRect(plateScaleRect(base, fit.scale, mount.scaledNdc), fit.shiftX, fit.shiftY, mount.scaledNdc);
  return applyAngerPlateOffset(
    shifted,
    settings.offsetX,
    settings.offsetY,
    board, mount.layout, mount.viewport, timing, ANGER_PLATE_POLICY, mount.offsetNdc, fit,
  );
}

function whenIdle(callback: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => callback(), { timeout: ANGER_PLATE_WARM.timeoutMs });
  else setTimeout(callback, ANGER_PLATE_WARM.timeoutMs);
}

function readHost(mount: PlateMount): HTMLCanvasElement | null {
  const doc = typeof document === 'undefined' ? undefined : document;
  if (!doc || typeof doc.getElementById !== 'function') return null;
  const box = mount.box;
  for (const id of ANGER_PLATE_OVERLAY.hostIds) {
    const host = doc.getElementById(id) as HTMLCanvasElement | null;
    if (!host || !host.isConnected) continue;
    const rect = host.getBoundingClientRect();
    box.left = rect.left; box.top = rect.top; box.width = rect.width; box.height = rect.height;
    return box.width > 0 && box.height > 0 ? host : null;
  }
  return null;
}

function syncOverlay(mount: PlateMount, host: HTMLCanvasElement): CanvasRenderingContext2D | null {
  let overlay = mount.overlay;
  if (!overlay) {
    overlay = document.createElement('canvas');
    overlay.style.position = 'fixed';
    overlay.style.zIndex = String(ANGER_PLATE_OVERLAY.zIndex);
    overlay.style.pointerEvents = 'none';
    mount.overlay = overlay;
  }
  if (mount.host !== host) { host.after(overlay); mount.host = host; }
  trackOverlay(overlay, host, mount);
  const { left, top, width, height } = mount.box;
  overlay.style.left = `${left}px`;
  overlay.style.top = `${top}px`;
  overlay.style.width = `${width}px`;
  overlay.style.height = `${height}px`;
  const pw = Math.max(1, Math.round(width * mount.dpr));
  const ph = Math.max(1, Math.round(height * mount.dpr));
  if (overlay.width !== pw) overlay.width = pw;
  if (overlay.height !== ph) overlay.height = ph;
  const ctx = overlay.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pw, ph);
  return ctx;
}

function scanPaintBounds(canvas: HTMLCanvasElement): { top: number; bottom: number } | null {
  const { width: w, height: h } = canvas;
  if (!(w > 0 && h > 0)) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.getImageData !== 'function') return null;
  let data: Uint8ClampedArray;
  try { data = ctx.getImageData(0, 0, w, h).data; } catch { return null; }
  if (!data || data.length < w * h * 4) return null;
  let top = -1, bottom = -1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      if (data[row + x * 4 + 3] > 8) { if (top < 0) top = y; bottom = y; break; }
    }
  }
  return top < 0 ? null : { top, bottom: bottom + 1 };
}

function badgeBakeFor(mount: PlateMount, level: number, line: AngerPlateLine, baseSize: number): PlateBadgeBake | null {
  const text = PLATE_BADGE_TEXTS[level];
  if (!text || !(baseSize > 0)) return null;
  const key = `${level}\u0000${line.text}\u0000${line.glow}${line.hardEdge}${line.fillSolid}\u0000${baseSize.toFixed(2)}`;
  const hit = mount.badgePool.get(key);
  if (hit) return hit;
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe) return null;
  const measure = makeGlyphMeasurer(probe, plateBadgeFont);
  let raw = 0;
  for (const ch of Array.from(text)) raw += measure(ch, baseSize);
  const canvasW = Math.max(8, Math.ceil(raw * 1.12 + baseSize * (2 * ANGER_PLATE_BAKE.padFactor + 0.5)));
  const canvasH = Math.max(8, Math.ceil(baseSize * 1.8));
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const params: AngerPlateBakeParams = {
    ...ANGER_PLATE_BAKE, canvasW, canvasH, baseSizeMax: baseSize, baseSizeMin: Math.max(6, baseSize * 0.5),
  };
  const layout = layoutPlate(text, measure, params);
  const palette = platePaletteForLine(line);
  paintBake(ctx, text, measure, params, { canvasW, canvasH, drawW: canvasW * 4, drawH: canvasH * 4, supersample: 4 }, palette, plateBadgeFont);
  const paint = scanPaintBounds(canvas);
  const bake: PlateBadgeBake = {
    key, canvas, layout, canvasW, canvasH, line, palette,
    paintTop: paint ? paint.top : layout.ink.top,
    paintBottom: paint ? paint.bottom : layout.ink.bottom,
  };
  putLruBake(mount.badgePool, 4, key, bake, (old) => zeroCanvas(old.canvas));
  badgeDebug('bake', { level, baseSize, canvasW, canvasH });
  return bake;
}

interface BadgeFrameDraw {
  bake: PlateBadgeBake; left: number; top: number; width: number; height: number; rect: PlateBox;
}

function layoutBadge(
  mount: PlateMount, line: AngerPlateLine, baseSize: number, k: number,
  plateInk: PlateBox, platePaintTop: number, boxW: number, boxH: number, draw: PlateDraw, level: number,
): BadgeFrameDraw | null {
  if (level < 1 || !(k > 0)) return null;
  for (const scale of badgeScaleLadder()) {
    const bake = badgeBakeFor(mount, level, line, baseSize * scale);
    if (!bake) return null;
    const width = bake.canvasW * k, height = bake.canvasH * k;
    const { left } = plateBadgePlacement(plateInk, width, height, ANGER_PLATE_BADGE_GAP);
    const rimOverlap = (baseSize + bake.layout.baseSize) * ANGER_PLATE_BAKE.glowBandFactor * k;
    const top = badgeTopForInkContact(platePaintTop, bake.paintBottom * k, rimOverlap);
    const rect = { left, top, right: left + width, bottom: top + height };
    const screen = { left: rect.left + draw.x, top: rect.top + draw.y, right: rect.right + draw.x, bottom: rect.bottom + draw.y };
    if (screen.left >= 0 && screen.right <= boxW && screen.top >= 0 && screen.bottom <= boxH) {
      return { bake, left, top, width, height, rect };
    }
    const shift = badgeShiftIntoBox(screen, boxW, boxH);
    const shiftedScreen = { left: screen.left + shift.dx, top: screen.top + shift.dy, right: screen.right + shift.dx, bottom: screen.bottom + shift.dy };
    if (badgeInsideBox(shiftedScreen, boxW, boxH)) {
      draw.x += shift.dx; draw.y += shift.dy;
      return { bake, left, top, width, height, rect };
    }
  }
  return null;
}

function drawOverlay(
  ctx: CanvasRenderingContext2D, mount: PlateMount, advance: PlateAdvance,
  rect: NdcRect, keyboardWidthNdc: number, timing: AngerPlateTiming, settings: AngerPlateSettings,
): void {
  const phase = advance.phase;
  const { width: boxW, height: boxH } = mount.box;
  const draw = mount.draw;
  draw.x = ((rect.left + rect.right) * 0.25 + 0.5) * boxW;
  draw.y = (0.5 - (rect.top + rect.bottom) * 0.25) * boxH;
  draw.rotDeg = 0;
  if (phase.shake > 0) {
    const st = mount.shakeTier;
    const lo = clampNum(Math.floor(st), 0, 2);
    const hi = Math.min(2, lo + 1);
    const f = st - lo;
    const tLo = ANGER_PLATE_SHAKE_TIERS[lo], tHi = ANGER_PLATE_SHAKE_TIERS[hi];
    const amp = lerp(tLo.shakeFactor, tHi.shakeFactor, f) * keyboardWidthNdc * 0.5 * boxW;
    draw.x += phase.shakeX * amp;
    draw.y -= phase.shakeY * amp;
    draw.rotDeg = timing.shakeRotDeg > 0 ? phase.rotDeg * (lerp(tLo.shakeRotDeg, tHi.shakeRotDeg, f) / timing.shakeRotDeg) : 0;
  }
  const plateHCss = (rect.height / 2) * boxH;
  const scaleNow = phase.scale * upgradePunchFactor(mount.upgradePunchAt, advance.age, upgradePunchSmall(plateHCss, mount.viewport.width, mount.viewport.height));
  const w = (rect.width / 2) * boxW * scaleNow;
  const h = (rect.height / 2) * boxH * scaleNow;
  draw.width = w; draw.height = h; draw.scale = scaleNow; draw.opacity = phase.opacity;

  const layoutNow = mount.layout;
  const sx = w / Math.max(1, mount.canvasW);
  const sy = h / Math.max(1, layoutNow ? layoutNow.canvasH : 1);
  const plateInk = layoutNow
    ? { left: -w / 2 + layoutNow.ink.left * sx, right: -w / 2 + layoutNow.ink.right * sx, top: -h / 2 + layoutNow.ink.top * sy, bottom: -h / 2 + layoutNow.ink.bottom * sy }
    : { left: -w / 2, right: w / 2, top: -h / 2, bottom: h / 2 };
  const platePaintTopLocal = mount.paintTop > 0 ? -h / 2 + mount.paintTop * sy : plateInk.top;
  const baseSize = layoutNow ? layoutNow.baseSize : 0;
  const badgeDraw = settings.levelBadge && mount.line
    ? layoutBadge(mount, mount.line, baseSize, sx, plateInk, platePaintTopLocal, boxW, boxH, draw, mount.badgeLevel)
    : null;
  const outgoingBadgeDraw = badgeDraw && mount.transitionAt >= 0 && mount.outgoingLine
    ? layoutBadge(mount, mount.outgoingLine, baseSize, sx, plateInk, platePaintTopLocal, boxW, boxH, { ...draw }, mount.outgoingBadgeLevel)
    : null;
  const union = plateComponentUnion(plateInk, badgeDraw ? badgeDraw.rect : null);

  ctx.setTransform(mount.dpr, 0, 0, mount.dpr, 0, 0);
  ctx.translate(draw.x, draw.y);
  if (phase.shake > 0) ctx.rotate((-draw.rotDeg * Math.PI) / 180);

  const frame = mount.fxFrame;
  frame.ctx = ctx; frame.ageSec = advance.age; frame.started = advance.started;
  frame.hCss = plateHCss;
  frame.halfInkW = Math.max(1e-6, (union.ink.right - union.ink.left) / 2);
  frame.halfInkH = Math.max(1e-6, (union.ink.bottom - union.ink.top) / 2);
  frame.centerX = union.centerX; frame.centerY = union.centerY;
  frame.level = mount.runLevel; frame.plateOpacity = phase.opacity;
  frame.punchAt = mount.upgradePunchAt;
  frame.pass = 'back';
  for (let i = 0; i < mount.fx.length; i += 1) {
    const unit = mount.fx[i];
    if (!unit.isEnabled(settings)) {
      if (mount.fxEnabled[i]) { unit.release(); mount.fxEnabled[i] = false; }
      continue;
    }
    if (!mount.fxEnabled[i] || advance.started) { unit.schedule(frame); mount.fxEnabled[i] = true; }
    unit.draw(frame);
  }
  const source = mount.copy ?? mount.canvas;
  const fadeT = mount.transitionAt >= 0 ? clampNum((advance.age - mount.transitionAt) / 0.12, 0, 1) : 1;
  if (mount.outgoingSource && fadeT < 1) {
    ctx.globalAlpha = phase.opacity * (1 - fadeT);
    ctx.drawImage(mount.outgoingSource, -w / 2, -h / 2, w, h);
  }
  ctx.globalAlpha = phase.opacity * (mount.outgoingSource ? fadeT : 1);
  if (source) ctx.drawImage(source, -w / 2, -h / 2, w, h);
  if (fadeT >= 1) { mount.outgoingSource = null; mount.outgoingLine = null; mount.transitionAt = -1; }
  ctx.globalAlpha = 1;
  frame.pass = 'front';
  for (let i = 0; i < mount.fx.length; i += 1) {
    if (mount.fxEnabled[i]) mount.fx[i].draw(frame);
  }
  if (badgeDraw) {
    ctx.globalAlpha = mount.outgoingSource && fadeT < 1 ? phase.opacity * fadeT : phase.opacity;
    ctx.drawImage(badgeDraw.bake.canvas, badgeDraw.left, badgeDraw.top, badgeDraw.width, badgeDraw.height);
    if (outgoingBadgeDraw && fadeT < 1) {
      ctx.globalAlpha = phase.opacity * (1 - fadeT);
      ctx.drawImage(outgoingBadgeDraw.bake.canvas, outgoingBadgeDraw.left, outgoingBadgeDraw.top, outgoingBadgeDraw.width, outgoingBadgeDraw.height);
    }
    ctx.globalAlpha = 1;
  }
}

function armStale(mount: PlateMount): void {
  if (mount.staleTimer !== null) return;
  const timer = setTimeout(() => {
    mount.staleTimer = null;
    if (plateStale(mount.clock.age, mount.lastStepMs, nowMs())) hideMount(mount);
    else if (mount.visible) armStale(mount);
  }, Math.max(0, mount.lastStepMs + ANGER_PLATE_POLICY.staleMs - nowMs()));
  (timer as unknown as { unref?: () => void }).unref?.();
  mount.staleTimer = timer;
}

function clearStaleTimer(mount: PlateMount): void {
  if (mount.staleTimer !== null) { clearTimeout(mount.staleTimer); mount.staleTimer = null; }
}

function warmMount(camera: THREE.PerspectiveCamera, boardGroup: THREE.Object3D, mount: PlateMount, text: string): void {
  const settings = angerPlateSettings();
  if (!settings.enabled || MOUNTS.get(camera) !== mount || typeof document === 'undefined') { mount.warm = 'done'; return; }
  if (mount.visible) { mount.warm = 'idle'; return; }
  syncContentRevision(mount);
  if (!readHost(mount)) { mount.warm = 'done'; return; }
  const rect = projectPlate(camera, boardGroup, mount, settings, angerPlateTiming(ANGER_LEVEL.max - 1, settings.hold));
  mount.dpr = readDpr();
  const rows = mountRows(text);
  const missing = rows.find((row) => !mount.pool.has(row.key));
  const baked = missing !== undefined && bakeMount(mount, missing, rect, (rect.width / 2) * mount.box.width * mount.dpr);
  mount.warm = baked && mountRows(text).some((row) => !mount.pool.has(row.key)) ? 'idle' : 'done';
}

function queueWarm(camera: THREE.PerspectiveCamera, boardGroup: THREE.Object3D, mount: PlateMount, text: string): void {
  mount.warm = 'queued';
  const revision = contentRevision;
  whenIdle(() => {
    if (revision !== contentRevision) { if (mount.warm === 'queued') mount.warm = 'idle'; return; }
    warmMount(camera, boardGroup, mount, text);
  });
}

function createMount(THREE_: ThreeNamespace): PlateMount {
  const fx = createPlateFx();
  return {
    clock: createPlateClock(),
    advance: { phase: createPlatePhase(), started: false, age: -1, timing: ANGER_PLATE_TIMING },
    lastStepMs: 0, text: '', line: null, canvas: null, copy: null, layout: null,
    canvasW: 0, copyW: 0, pool: new Map(), key: null, lockedRow: null,
    revision: contentRevision, warm: 'idle', bakes: 0, visible: false,
    overlay: null, host: null, box: { left: 0, top: 0, width: 0, height: 0 }, dpr: 1,
    draw: { x: 0, y: 0, rotDeg: 0, width: 0, height: 0, scale: 0, opacity: 0 },
    runLevel: 0, shakeTier: 0, rawLevel: 0, rawLevelPrev: 0,
    badgeLevel: 0, outgoingBadgeLevel: 0, pendingBadgeLevel: 0,
    upgradePunchAt: -1, runRowIndex: -1, pendingRow: null,
    outgoingSource: null, transitionAt: -1, badgePool: new Map(), outgoingLine: null,
    paintTop: 0, paintBottom: 0, fadeShift: 0,
    fx, fxEnabled: fx.map(() => false),
    fxFrame: {
      ctx: null, pass: 'back', ageSec: -1, started: false, hCss: 0, halfInkW: 0, halfInkH: 0,
      level: 0, plateOpacity: 1, centerX: 0, centerY: 0, punchAt: -1,
    },
    staleTimer: null, viewport: { width: 0, height: 0 }, scratch: createPlateScratch(THREE_),
    boardNdc: { left: 0, right: 0, top: 0, bottom: 0 },
    baseNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
    scaledNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
    offsetNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
    fit: {
      scale: 1, requested: 1, clamped: false, shiftX: 0, shiftY: 0,
      offsetX: 0, offsetY: 0, effectiveOffsetX: 0, effectiveOffsetY: 0, offsetClamped: false,
    },
  };
}

export function stepAngerPlate(
  THREE_: ThreeNamespace, _scene: THREE.Scene, camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D, crossSince: number, dt: number, text: string,
  level = 0, run: AngerPlateRunFacts | null = null, deskHopY = 0,
): number {
  stepQuestionPlate(THREE_, camera, boardGroup);
  if (run) { run.available = false; run.active = false; run.ended = false; run.plateSec = 0; }
  reclaimDetachedOverlays();
  const settings = angerPlateSettings();
  const existing = MOUNTS.get(camera);
  if (existing) syncContentRevision(existing);
  if (run?.peekSuppressed) {
    if (existing) {
      if (existing.visible) hideMount(existing);
      existing.clock.seen = crossSince;
      existing.clock.primed = true;
      existing.advance.started = false;
    }
    run.available = true;
    return 0;
  }
  if (!settings.enabled) {
    if (existing && existing.visible) hideMount(existing);
    return 0;
  }

  let mount = existing;
  if (!mount) {
    mount = createMount(THREE_);
    MOUNTS.set(camera, mount);
    queueWarm(camera, boardGroup, mount, text);
  }
  if (mount.clock.primed && mount.clock.age < 0 && crossSince === mount.clock.seen) {
    if (run) run.available = true;
    if (mount.warm === 'idle') queueWarm(camera, boardGroup, mount, text);
    return 0;
  }

  const firstCall = !mount.clock.primed;
  const startsNow = !firstCall && crossSince !== mount.clock.seen;
  if (startsNow) {
    mount.runLevel = angerEffectiveLevel(level);
    mount.shakeTier = angerLevelShakeTier(mount.runLevel);
    mount.fadeShift = 0;
    mount.upgradePunchAt = -1;
  }
  const timing = angerPlateTiming(ANGER_LEVEL.max - 1, settings.hold);
  if (mount.visible && mount.clock.age >= 0 && (run?.silentSec ?? 0) >= angerLevelChargeSec()) {
    const rt = mount.clock.timing;
    const fadeStart = (rt.popMs + rt.holdMs + mount.clock.holdBonus) / 1000;
    if (mount.fadeShift === 0 && mount.clock.age < fadeStart) mount.fadeShift = fadeStart - mount.clock.age;
  }
  const ageBefore = mount.clock.age;
  const advance = advancePlate(mount.clock, dt, crossSince, timing, mount.advance, run?.typing === true, mount.fadeShift);
  const runTiming = advance.timing;
  mount.runLevel = angerEffectiveLevel(level);
  mount.shakeTier = angerLevelShakeRamp(mount.shakeTier, angerLevelShakeTier(mount.runLevel), dt);
  const rawLevel = clampNum(Math.round(level) || 0, 0, 3);
  if (startsNow) { mount.rawLevelPrev = rawLevel; mount.badgeLevel = rawLevel; }
  if (rawLevel > mount.rawLevelPrev) {
    if (mount.rawLevelPrev >= 1 && advance.age >= 0) mount.upgradePunchAt = advance.age;
    mount.rawLevelPrev = rawLevel;
    const rows = mountRows(text);
    const at = rows.findIndex((c) => c.key === mount.key);
    const next = rows.length > 1 ? rows[at >= 0 ? (at + 1) % rows.length : 0] : null;
    if (next && next.key !== mount.key) { mount.pendingRow = next; mount.pendingBadgeLevel = rawLevel; }
    else { mount.outgoingBadgeLevel = mount.badgeLevel; mount.badgeLevel = rawLevel; }
  } else if (rawLevel < mount.rawLevelPrev) {
    mount.rawLevelPrev = rawLevel;
  }
  mount.rawLevel = rawLevel;

  const plannedSec = (runTiming.popMs + runTiming.holdMs + mount.clock.holdBonus + runTiming.fadeMs) / 1000;
  if (!advance.phase.visible) {
    const endedSec = firstCall ? 0 : Math.max(0, ageBefore >= 0 ? ageBefore : 0) + Math.max(0, dt);
    if (run) { run.available = true; run.ended = mount.visible; run.plateSec = endedSec; }
    if (mount.visible) hideMount(mount);
    return endedSec;
  }

  const rect = projectPlate(camera, boardGroup, mount, settings, runTiming, deskHopY);
  const fit = mount.fit;
  const keyboardWidthNdc = Math.max(1e-6, mount.boardNdc.right - mount.boardNdc.left);
  if (fitListener) {
    let changed = false;
    for (let i = 0; i < FIT_KEYS.length; i += 1) {
      const k = FIT_KEYS[i];
      if (REPORTED_FIT[k] !== fit[k]) { changed = true; break; }
    }
    if (changed) {
      for (let i = 0; i < FIT_KEYS.length; i += 1) {
        const k = FIT_KEYS[i];
        (REPORTED_FIT as unknown as Record<string, unknown>)[k] = fit[k];
      }
      fitListener(REPORTED_FIT);
    }
  }

  const host = readHost(mount);
  if (!host) { if (mount.visible) hideMount(mount); return 0; }
  mount.dpr = readDpr();
  const deviceWidth = (rect.width / 2) * mount.box.width * mount.dpr;
  if (mount.runRowIndex < 0) mount.runRowIndex = plateLine;
  if (mount.pendingRow) {
    const nextBake = mount.pool.get(mount.pendingRow.key);
    if (nextBake) {
      if (mount.key !== nextBake.key) {
        mount.outgoingSource = mount.copy ?? mount.canvas;
        mount.outgoingLine = mount.line;
        mount.outgoingBadgeLevel = mount.badgeLevel;
        mount.badgeLevel = mount.pendingBadgeLevel;
        mount.transitionAt = advance.age;
        useBake(mount, nextBake);
        mount.lockedRow = mount.pendingRow;
        mount.runRowIndex += 1;
      }
      mount.pendingRow = null;
      mount.pendingBadgeLevel = 0;
    }
  }
  const row = mount.visible && mount.lockedRow ? mount.lockedRow : rowForText(mountRows(text), text);
  const hit = mount.pool.get(row.key);
  if (hit && mount.key !== row.key) useBake(mount, hit);
  if (!hit || plateBakeStale(hit, rect, mount.viewport.width)) {
    if (hit) releaseBakes(mount);
    bakeMount(mount, row, rect, deviceWidth);
    if (mount.key !== row.key || !mount.canvas) return 0;
  } else if (plateCopyStale(hit, deviceWidth)) {
    makeCopy(hit, deviceWidth);
    useBake(mount, hit);
  }
  if (run) run.plateSec = plannedSec;

  const ctx = syncOverlay(mount, host);
  if (!ctx) return 0;
  mount.lastStepMs = nowMs();
  drawOverlay(ctx, mount, advance, rect, keyboardWidthNdc, runTiming, settings);
  mount.overlay!.style.visibility = 'visible';
  mount.lockedRow = row;
  mount.visible = true;
  if (run) { run.available = true; run.active = true; }
  armStale(mount);
  return plannedSec;
}
