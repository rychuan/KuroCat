/**
 * Edge-leak lightning ribbon FX for the anger plate (fixed 6-colour palette, additive halo).
 */

import type { FxFrameContext, FxSettings, FxUnit } from './angerPlateFx.ts';
import { angerLevelArcs, angerLevelFadeStep, angerLevelRampCount } from './angerLevel.ts';

export const ANGER_PLATE_ARC = {
  segments: 14, pool: 20, lenMin: 1.4, lenSpan: 3.2, angleSpread: 1.2,
  jitterDecay: 0.35, jitterKick: 0.26, taperFloor: 0.35, taperAmp: 0.65,
  opacityMin: 0.55, opacitySpan: 0.45, hiddenChance: 0.1,
  respawnMinMs: 45, respawnSpanMs: 120, paletteSize: 6, composite: 'lighter' as const,
  protoVisibleH: 7.6, lenMinH: 0.16, lenMaxH: 0.62, ribbonHalfH: 0.016, ribbonHalfMinPx: 0.75,
  haloScale: 2.8, haloAlpha: 0.22, behindChance: 0.3, behindInset: 0.72, birthSpreadMs: 120,
  smallH: 60, boostPerLevel: 0.15, maxLifeMs: 6000, maxGens: 144,
  arcExtendLeadMs: 500, arcExtendAheadMs: 1000, arcGrowGens: 64,
  burstSec: 0.1, burstSlots: 4, burstSlotsSmall: 2, burstSmallH: 20,
  burstBright: 1.25, burstBrightSmall: 1.15,
} as const;

interface PlateArcSlot { starts: Float64Array; gens: number; phase: number; seed: number; }
export interface ArcBurst { slots: number; brightness: number; }

export function arcHash(k: number): number {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const arcDraw = (seed: number, gen: number, stream: number): number =>
  arcHash(seed * 1.7 + gen * 13.37 + stream * 71.3);

export function arcBurstInto(out: ArcBurst, ageSec: number, punchAt: number, level: number, hCss: number): ArcBurst {
  out.slots = 0;
  out.brightness = 1;
  if (!(punchAt >= 0) || !(ageSec >= punchAt)) return out;
  const u = (ageSec - punchAt) / ANGER_PLATE_ARC.burstSec;
  if (!(u >= 0) || u >= 1) return out;
  const small = hCss < ANGER_PLATE_ARC.burstSmallH;
  const peak = small ? ANGER_PLATE_ARC.burstBrightSmall : ANGER_PLATE_ARC.burstBright;
  out.brightness = 1 + (peak - 1) * Math.sin(Math.PI * u);
  if (level < 3) out.slots = small ? ANGER_PLATE_ARC.burstSlotsSmall : ANGER_PLATE_ARC.burstSlots;
  return out;
}

const PROTO_PALETTE: readonly string[] = ['#8be9ff', '#4cc9ff', '#a78bfa', '#ffffff', '#ff5cf0', '#7dffea'];
export const arcPalette = (): readonly string[] => PROTO_PALETTE;

export function createArcSlots(): PlateArcSlot[] {
  return Array.from({ length: ANGER_PLATE_ARC.pool }, (_, i) => ({
    starts: new Float64Array(0), gens: 0, phase: 0, seed: i * 31 + 7,
  }));
}

export const arcLifeMs = (seed: number, gen: number): number =>
  ANGER_PLATE_ARC.respawnMinMs + arcDraw(seed, gen, 1) * ANGER_PLATE_ARC.respawnSpanMs;

function ensureSlot(slot: PlateArcSlot, rotation: number): void {
  if (slot.gens === 0) {
    const { maxLifeMs, maxGens, birthSpreadMs } = ANGER_PLATE_ARC;
    let at = arcHash(slot.seed * 5.3 + 7) * birthSpreadMs;
    const tmp = new Float64Array(maxGens);
    tmp[0] = at;
    let count = 1;
    while (count < maxGens) {
      at += arcLifeMs(slot.seed, count - 1);
      if (at > maxLifeMs) break;
      tmp[count++] = at;
    }
    slot.starts = tmp.slice(0, count);
    slot.gens = count;
  }
  slot.phase = arcHash(slot.seed * 2.9 + 11) * Math.PI * 2 + (rotation * Math.PI) / 8;
}

export function plateArcSchedule(out: PlateArcSlot[], rotation = 0, count = out.length): readonly PlateArcSlot[] {
  const live = Math.max(0, Math.min(count, out.length, ANGER_PLATE_ARC.pool));
  for (let i = 0; i < live; i += 1) ensureSlot(out[i], rotation);
  return out;
}

function arcGenerationAt(slot: PlateArcSlot, ms: number): number {
  const { starts, gens } = slot;
  if (gens <= 0 || ms < starts[0]) return -1;
  let lo = 0, hi = gens - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function ensureArcThrough(slot: PlateArcSlot, targetMs: number): void {
  if (slot.gens <= 0 || slot.starts[slot.gens - 1] > targetMs) return;
  let { starts, gens } = slot;
  let at = starts[gens - 1];
  while (at <= targetMs) {
    if (gens >= starts.length) {
      const grown = new Float64Array(starts.length + ANGER_PLATE_ARC.arcGrowGens);
      grown.set(starts);
      starts = grown;
    }
    at += arcLifeMs(slot.seed, gens - 1);
    starts[gens++] = at;
  }
  slot.starts = starts;
  slot.gens = gens;
}

interface PlateArcContext {
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  fillStyle: string | CanvasGradient | CanvasPattern;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
}

interface ArcScratch { station: Float32Array; }
export const createArcScratch = (): ArcScratch => ({ station: new Float32Array((ANGER_PLATE_ARC.segments + 1) * 5) });

export function drawPlateArcs(
  ctx: PlateArcContext, slots: readonly PlateArcSlot[], ageSec: number,
  halfW: number, halfH: number, hCss: number, level: number,
  palette: readonly string[], enabled: boolean, only: 'behind' | 'front' | null,
  scratch: ArcScratch, limit = slots.length, fade = 1,
  centerX = 0, centerY = 0, extraSlots = 0, brightness = 1,
): number {
  if (!enabled || !(ageSec >= 0) || !(halfW > 0) || !(halfH > 0) || !(hCss > 0) || palette.length === 0) return 0;
  const a = ANGER_PLATE_ARC;
  const ms = ageSec * 1000;
  const live = Math.min(slots.length, angerLevelArcs(level) + Math.max(0, Math.floor(extraSlots)), Math.max(0, Math.floor(limit)));
  if (live <= 0 || fade <= 0) return 0;

  const station = scratch.station;
  const stride = 5;
  const smallBoost = hCss < a.smallH ? 1 + Math.max(0, Math.min(3, level) - 2) * a.boostPerLevel : 1;
  const alphaBoost = smallBoost * Math.max(0, brightness) * Math.min(1, Math.max(0, fade));
  const halfMax = Math.max(a.ribbonHalfMinPx, hCss * a.ribbonHalfH) * smallBoost;
  const prevComposite = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = a.composite;
  let drawn = 0;

  for (let s = 0; s < live; s += 1) {
    const slot = slots[s];
    if (slot.gens > 0 && slot.starts[slot.gens - 1] <= ms + a.arcExtendLeadMs) {
      ensureArcThrough(slot, ms + a.arcExtendAheadMs);
    }
    const gen = arcGenerationAt(slot, ms);
    if (gen < 0 || arcDraw(slot.seed, gen, 2) <= a.hiddenChance) continue;
    const behind = arcDraw(slot.seed, gen, 3) < a.behindChance;
    if ((only === 'behind' && !behind) || (only === 'front' && behind)) continue;

    const lenU = a.lenMin + arcDraw(slot.seed, gen, 4) * a.lenSpan;
    const angle = slot.phase + (arcDraw(slot.seed, gen, 5) - 0.5) * a.angleSpread;
    const opacity = a.opacityMin + arcDraw(slot.seed, gen, 6) * a.opacitySpan;
    const tone = palette[Math.floor(arcDraw(slot.seed, gen, 7) * palette.length) % palette.length];
    const lenPx = Math.min(Math.max((lenU / a.protoVisibleH) * hCss, a.lenMinH * hCss), a.lenMaxH * hCss);

    const inset = behind ? a.behindInset : 1;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const nx = -dy, ny = dx;
    const ax = centerX + dx * halfW * inset, ay = centerY + dy * halfH * inset;
    const stepX = (dx * lenPx) / a.segments, stepY = (dy * lenPx) / a.segments;
    const kick = (lenPx / a.protoVisibleH) * a.jitterKick;
    let u = 0;
    for (let p = 0; p <= a.segments; p += 1) {
      u = u * a.jitterDecay + (arcDraw(slot.seed, gen, 20 + p) - 0.5) * kick;
      const w = p * stride;
      station[w] = ax + stepX * p + nx * u;
      station[w + 1] = ay + stepY * p + ny * u;
      station[w + 2] = nx;
      station[w + 3] = ny;
      station[w + 4] = a.taperFloor + a.taperAmp * Math.sin(Math.PI * (p / a.segments));
    }
    ctx.fillStyle = tone;
    ctx.globalAlpha = Math.min(1, opacity * a.haloAlpha * alphaBoost);
    fillRibbon(ctx, station, a.segments, stride, halfMax * a.haloScale);
    ctx.globalAlpha = Math.min(1, opacity * alphaBoost);
    fillRibbon(ctx, station, a.segments, stride, halfMax);
    drawn += 1;
  }
  ctx.globalCompositeOperation = prevComposite;
  ctx.globalAlpha = 1;
  return drawn;
}

function fillRibbon(ctx: PlateArcContext, station: Float32Array, segments: number, stride: number, width: number): void {
  ctx.beginPath();
  for (let p = 0; p <= segments; p += 1) {
    const w = p * stride;
    const m = width * station[w + 4];
    const x = station[w] + station[w + 2] * m;
    const y = station[w + 1] + station[w + 3] * m;
    if (p === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let p = segments; p >= 0; p -= 1) {
    const w = p * stride;
    const m = width * station[w + 4];
    ctx.lineTo(station[w] - station[w + 2] * m, station[w + 1] - station[w + 3] * m);
  }
  ctx.closePath();
  ctx.fill();
}

export function createArcFx(): FxUnit {
  const slots = createArcSlots();
  const scratch = createArcScratch();
  const palette = arcPalette();
  const burst: ArcBurst = { slots: 0, brightness: 1 };
  let rotation = 0, shoutRotation = 0, scheduledCount = 0, armed = false, shown = 0, fade = 1, lastAge = -1;
  const scheduleTo = (n: number): void => {
    if (n > scheduledCount) { plateArcSchedule(slots, shoutRotation, n); scheduledCount = n; }
  };

  return {
    id: 'arc',
    isEnabled: (settings: FxSettings) => settings.arcs !== false,
    schedule(ctx: FxFrameContext): void {
      shoutRotation = rotation;
      rotation = (rotation + 1) % 16;
      scheduledCount = angerLevelArcs(ctx.level);
      plateArcSchedule(slots, shoutRotation, scheduledCount);
      shown = scheduledCount; fade = 1; lastAge = -1; armed = true;
    },
    draw(ctx: FxFrameContext): void {
      if (!armed || !ctx.ctx) return;
      const target = angerLevelArcs(ctx.level);
      const bursting = ctx.punchAt >= 0 && ctx.ageSec >= ctx.punchAt && ctx.ageSec - ctx.punchAt < ANGER_PLATE_ARC.burstSec;
      if (bursting && target > shown) { shown = target; fade = 1; scheduleTo(target); }
      if (lastAge >= 0) {
        const elapsed = Math.max(0, ctx.ageSec - lastAge);
        if (target > shown) {
          shown = angerLevelRampCount(shown, target, elapsed);
          fade = Math.min(1, fade + elapsed / 0.13);
          scheduleTo(Math.ceil(shown));
        } else if (target < shown) {
          fade = angerLevelFadeStep(fade, elapsed);
          if (fade === 0) { shown = target; fade = 1; }
        } else {
          fade = Math.min(1, fade + elapsed / 0.13);
        }
      }
      lastAge = ctx.ageSec;
      if (shown <= 0) return;
      const plateOpacity = Number.isFinite(ctx.plateOpacity) ? Math.min(1, Math.max(0, ctx.plateOpacity)) : 1;
      arcBurstInto(burst, ctx.ageSec, ctx.punchAt, ctx.level, ctx.hCss);
      drawPlateArcs(
        ctx.ctx, slots, ctx.ageSec, ctx.halfInkW, ctx.halfInkH, ctx.hCss, ctx.level,
        palette, true, ctx.pass === 'back' ? 'behind' : 'front', scratch,
        Math.floor(shown) + burst.slots, fade * plateOpacity,
        ctx.centerX,
        ctx.centerY,
        burst.slots,
        burst.brightness,
      );
    },
    release(): void { armed = false; },
  };
}
