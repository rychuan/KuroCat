/**
 * The edge-leak effect (round 68): the plate's rim cracks with short-lived lightning ribbons.
 *
 * Round 63–66 built this from a `skim` polyline — eight octants, five fold points, two lives inside a
 * hard 2 s window, a main stroke plus a white core plus branches. Round 68 **replaces the construction**
 * with the owner's own prototype (`电弧效果.html`, kept untracked in the repo root and never committed).
 * The prototype is a three.js scene, so its numbers were lifted out of the minified bundle and its
 * bloom was re-expressed in 2D canvas; every constant below carries the prototype's own value and the
 * expression it came from.
 *
 * What came across verbatim (prototype `app.pretty.js` line numbers are from
 * `npx prettier --parser babel` on the single inline `<script>`):
 *
 *   - `segments = 14` — one arc is a **ribbon of two rails** across 15 stations (`Bi`, line 18), not a
 *     stroked polyline. Each station writes a left and a right vertex (`positions[p * 6 … p * 6 + 5]`,
 *     lines 64–70), triangulated as a quad strip (lines 26–29).
 *   - the **AR(1) jitter**, `u = u * 0.35 + (rand - 0.5) * n * 0.26` (line 60): the offset along the
 *     travel normal decays by 0.35 every station and is kicked proportionally to the arc's own length
 *     `n`. This is what makes the bolt ragged instead of a smooth bow.
 *   - the **half-width taper** `M = 0.03 * (0.35 + 0.65 * sin(PI * v))` (line 63) — thin at both ends,
 *     thickest at the middle, with the 0.35 floor / 0.65 amplitude split.
 *   - the **respawn cadence** `nextAt = now + 0.045 + rand * 0.12` (line 77): an arc does not travel —
 *     it is torn down and rebuilt somewhere else every 45–165 ms. That strobing *is* the effect.
 *   - **opacity** `0.55 + rand * 0.45` (line 74) and **10 % of lives invisible** `visible = rand > 0.1`
 *     (line 75), so the field is never all-on.
 *   - a **6-entry palette** picked at random per respawn (`Ra`, line 17) and **additive blending**
 *     (`blending: ni` = `AdditiveBlending`, line 37) with `toneMapped: false` (line 38).
 *   - the concurrent counts the prototype exposes as buttons, **8 / 12 / 16** (`data-count`, HTML), out
 *     of a pool of `wm = 16` meshes (line 19). 12 is the prototype's own default.
 *
 * What had to be re-derived, and why (also recorded in `LOCAL_FORK.md`):
 *
 *   - **Placement.** The prototype scatters arcs through a world-space field in front of a camera; the
 *     product has no field, it has a plate. Each arc therefore anchors on the plate's own rim (an
 *     ellipse of `halfW × halfH`) and fires outward. The prototype's world units are mapped onto the
 *     plate's height through `PROTO_VISIBLE_H`, the height its camera actually saw at the arcs' depth
 *     (`2 × (6.7 + 7.5) × tan(15°) ≈ 7.6`, from `Ps = new Pt(30, …)` at `z = 6.7` and the arcs' own
 *     `z ∈ [-7.5, -1.5]`).
 *   - **Ribbon width.** `0.03` world units is sub-pixel once scaled to a 73 px plate. The taper's
 *     *shape* is kept exactly; its absolute size is re-derived so the core reads on a 2D canvas
 *     (`ribbonHalfH`), because the prototype relies on a real `UnrealBloomPass` to fatten a hairline.
 *   - **The bloom.** There is no WebGL here on purpose (the plate is a permanent overlay; a second GL
 *     context is not worth it). The prototype's bloom is approximated with `globalCompositeOperation
 *     = 'lighter'` plus a second, wider, dimmer fill of the same ribbon — an additive halo pass. That
 *     keeps the "middle of the bolt is hottest" read the sin taper gives it.
 *   - **Colour.** `Ra` (line 17) is taken **verbatim**, in its own order. Rounds 65–69 instead built a
 *     six-slot table out of the row's `glow` / `hardEdge`, so switching the plate's row moved the
 *     arcs; the owner's 2026-12-13 decision replaced that with the prototype's own colours. The arcs
 *     now read nothing from the row — the row's text and border colours are a separate thing and were
 *     not touched. `arcPalette()` is the whole story: six entries, one chosen per respawn.
 *
 * The behavioural change the owner asked for: the prototype has no "first two seconds" — its arcs run
 * for as long as the scene is up. The old `windowMs = 2000` hard stop is **gone**; arcs now breathe for
 * the plate's whole life (2.48 / 3.48 / 5.48 s depending on 「持续」).
 *
 * Determinism is preserved without a per-frame random source: every random draw the prototype makes is
 * a pure hash of `(slot, generation, stream)`, and the generation boundaries are pre-computed once per
 * shout into a preallocated `Float64Array` (see `plateArcSchedule`). The same age samples therefore
 * always produce the same frames, which is what the tests assert.
 */

import type { FxFrameContext, FxSettings, FxUnit } from './angerPlateFx.ts';
import { angerLevelArcs, angerLevelFadeStep, angerLevelRampCount } from './angerLevel.ts';

// ---------------------------------------------------------------------------------------------
// Constants — the prototype's numbers, with the ones that had to be re-derived marked as such
// ---------------------------------------------------------------------------------------------

/**
 * Tuning for one arc field. Everything in the first block is read straight off the prototype; the
 * second block is the mapping onto a plate, which the prototype had no notion of.
 */
export const ANGER_PLATE_ARC = {
  // ---- straight off the prototype ------------------------------------------------------------
  /** `Bi = 14` (line 18): stations per ribbon, i.e. 15 points and 14 quads. */
  segments: 14,
  /** Round 94: 20 slots, so LV3 can draw its 20 ribbons. Only the first `angerLevelArcs(level)` are used. */
  pool: 20,
  /** `n = 1.4 + rand * 3.2` (line 48): an arc's length, in the prototype's world units. */
  lenMin: 1.4,
  lenSpan: 3.2,
  /** `s = (rand - 0.5) * 1.2` (line 49): ±0.6 rad of spread around the outward direction. */
  angleSpread: 1.2,
  /** `u = u * 0.35 + (rand - 0.5) * n * 0.26` (line 60). */
  jitterDecay: 0.35,
  jitterKick: 0.26,
  /** `M = 0.03 * (0.35 + 0.65 * sin(PI * v))` (line 63): the taper's floor and amplitude. */
  taperFloor: 0.35,
  taperAmp: 0.65,
  /** `opacity = 0.55 + rand * 0.45` (line 74). */
  opacityMin: 0.55,
  opacitySpan: 0.45,
  /** `visible = rand > 0.1` (line 75): ~10 % of lives are dark. */
  hiddenChance: 0.1,
  /** `nextAt = now + 0.045 + rand * 0.12` (line 77), in ms. */
  respawnMinMs: 45,
  respawnSpanMs: 120,
  /** `Ra` (line 17) has six entries and one of them is white; `arcPalette()` is exactly that table. */
  paletteSize: 6,
  /** `blending: AdditiveBlending` (line 37) — `lighter` is the 2D spelling of it. */
  composite: 'lighter' as const,

  // ---- re-derived for a plate (the prototype had no plate) -----------------------------------
  /**
   * The height the prototype's camera actually framed at the arcs' depth: `2 × (z_cam − z_arc) ×
   * tan(fov / 2)` with `z_cam = 6.7`, `z_arc ∈ [-7.5, -1.5]`, `fov = 30°` → ≈ 7.6 world units. This is
   * the only conversion factor between the prototype's units and CSS px.
   */
  protoVisibleH: 7.6,
  /** Length floors/caps in `H`, applied after the world→plate mapping so a small plate still reads. */
  lenMinH: 0.16,
  lenMaxH: 0.62,
  /**
   * Ribbon half-width at the thickest station, as a fraction of `H` (`ribbonHalfH`). `0.03` world units
   * would be 0.29 px at `H = 73.4` — invisible without bloom — so the taper is re-scaled to this.
   */
  ribbonHalfH: 0.016,
  /** Never thinner than this half-width in CSS px, so the 0.47-size plate keeps a visible hairline. */
  ribbonHalfMinPx: 0.75,
  /** The additive halo pass: same ribbon, this much wider and this much dimmer. */
  haloScale: 2.8,
  haloAlpha: 0.22,
  /** Share of the pool that starts under the plate (its root is then covered by the plate itself). */
  behindChance: 0.3,
  /** How far under the plate a behind slot anchors, as a fraction of the rim radius. */
  behindInset: 0.72,
  /** Births are smeared over this window so the field does not flash on one frame. */
  birthSpreadMs: 120,
  /**
   * Round 94: the small-plate count cap is gone (owner: 16/20 must draw at H < 60 too). `smallH` only
   * selects the slight brightness lift below; it never reduces the number of ribbons.
   */
  smallH: 60,
  /** On the small plate only, LV3 gets this much extra relative alpha. */
  boostPerLevel: 0.15,
  /** Round 84: the table is built to this life once; it is no longer a hard cap (see `maxGens`). */
  maxLifeMs: 6000,
  /**
   * Generation boundaries pre-computed per slot at mount: `ceil(maxLifeMs / respawnMinMs) + margin`.
   * 134 + 10. Round 84: **initial table size only** — `ensureArcThrough` appends more when a topped-up
   * hold outlives it, so a long typed run never freezes on its last generation.
   */
  maxGens: 144,
  /** Round 84: extend when the last boundary is this close to `ms`… */
  arcExtendLeadMs: 500,
  /** …and extend the timeline through `ms + this`, so the append is rare, not every frame. */
  arcExtendAheadMs: 1000,
  /** Round 84: capacity grows by this many generations per reallocation. */
  arcGrowGens: 64,
  /**
   * Round 101: the level-up burst. 100 ms (inside the 80–120 ms band), LV1/LV2 temporarily add this
   * many live slots (2 on a small plate); LV3 is already at the pool of 20, so it only brightens.
   */
  burstSec: 0.1,
  burstSlots: 4,
  burstSlotsSmall: 2,
  burstSmallH: 20,
  burstBright: 1.25,
  burstBrightSmall: 1.15,
} as const;

/** One concurrent slot. Written in place by `plateArcSchedule`; never allocated per frame. */
interface PlateArcSlot {
  /**
   * `starts[g]` is the absolute ms at which generation `g` was born, `starts[g] < starts[g + 1]`.
   * **Allocated on first use** and sized to exactly the generations this slot's own hashes produce;
   * the timeline never changes for a slot, so it is built once per mount and only its phase is
   * rewritten per shout. Reused for the whole mount.
   */
  starts: Float64Array;
  /** How many entries of `starts` are valid. */
  gens: number;
  /** 0…1 phase for this slot's anchor on the rim; `plateArcSchedule` adds the per-shout rotation. */
  phase: number;
  /** Stream seed for this slot — feeds every hash below, so slots never share a shape. */
  seed: number;
}

/** Deterministic 0…1 hash — the same one the prototype's `Math.random` stands in for. */
export function arcHash(k: number): number {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** One hashed 0…1 draw from a `(slot, generation, stream)` triple. Pure; allocates nothing. */
function arcDraw(seed: number, gen: number, stream: number): number {
  return arcHash(seed * 1.7 + gen * 13.37 + stream * 71.3);
}

/**
 * Round 101: the level-up burst, written into a caller-owned object (the effect unit keeps one for
 * the mount). `slots` is how many extra ribbons to add on top of the level's own count this frame;
 * `brightness` multiplies alpha. A half sine so the burst starts and ends at rest and peaks 50 ms in.
 */
export interface ArcBurst {
  slots: number;
  brightness: number;
}

export function arcBurstInto(
  out: ArcBurst,
  ageSec: number,
  punchAt: number,
  level: number,
  hCss: number,
): ArcBurst {
  out.slots = 0;
  out.brightness = 1;
  if (!(punchAt >= 0) || !(ageSec >= punchAt)) return out;
  const u = (ageSec - punchAt) / ANGER_PLATE_ARC.burstSec;
  if (!(u >= 0) || u >= 1) return out;
  const small = hCss < ANGER_PLATE_ARC.burstSmallH;
  const peak = small ? ANGER_PLATE_ARC.burstBrightSmall : ANGER_PLATE_ARC.burstBright;
  out.brightness = 1 + (peak - 1) * Math.sin(Math.PI * u);
  // LV3 already draws the whole pool: no extra slots, only the brightness lift.
  if (level < 3) out.slots = small ? ANGER_PLATE_ARC.burstSlotsSmall : ANGER_PLATE_ARC.burstSlots;
  return out;
}

/**
 * `Ra = ["#8be9ff","#4cc9ff","#a78bfa","#ffffff","#ff5cf0","#7dffea"]` — the prototype's own six,
 * in the prototype's own order and case. Not derived from anything in the product.
 */
const PROTO_PALETTE: readonly string[] = [
  '#8be9ff',
  '#4cc9ff',
  '#a78bfa',
  '#ffffff',
  '#ff5cf0',
  '#7dffea',
];

/**
 * The arcs' palette: the prototype's `Ra` (line 17), verbatim. Six entries, exactly one of them white.
 *
 * One entry is drawn per respawn, so a single arc keeps one colour for its whole life and the field as
 * a whole spreads over all six — the prototype's `material.color.set(Ra[...])` behaviour.
 *
 * **2026-12-13 owner decision.** The arcs use these six fixed colours and no longer follow the plate's
 * row palette. Rounds 65–69 built the same six-slot *shape* out of the row's `glow` / `hardEdge`, so a
 * tint change moved the arcs; that rule is retired, and `scripts/test-local-anger-plate.mjs` now pins
 * these six values instead (see its palette test for the same note). Nothing here reads the row, and
 * the row's own text / border colours are untouched by this change.
 */
export function arcPalette(): readonly string[] {
  return PROTO_PALETTE;
}

/**
 * A fresh slot table with **empty** timelines. The prototype builds `wm = 16` meshes up front; here
 * the sixteen slots are cheap records and each slot's `starts` array is allocated on first use by
 * `plateArcSchedule`, sized to that slot's own generations (≈ 52–60 entries for the shipped lives,
 * versus the 144-entry worst-case cap). At the low tier only the first 8 slots are ever touched.
 */
export function createArcSlots(): PlateArcSlot[] {
  return Array.from({ length: ANGER_PLATE_ARC.pool }, (_, i) => ({
    starts: new Float64Array(0),
    gens: 0,
    phase: 0,
    seed: i * 31 + 7,
  }));
}

/**
 * The length of generation `g` of one slot, in ms: the prototype's `0.045 + rand * 0.12` with the
 * hash standing in for `Math.random`. Pure — the timeline below is just its running sum.
 */
export function arcLifeMs(seed: number, gen: number): number {
  const r = arcDraw(seed, gen, 1);
  return ANGER_PLATE_ARC.respawnMinMs + r * ANGER_PLATE_ARC.respawnSpanMs;
}

// ---------------------------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------------------------

/**
 * Fill every slot's generation timeline for one shout. Deterministic: same inputs, same boundaries.
 *
 * The live level does not enter here: `angerLevelArcs(level)` decides how many slots are *drawn*
 * from the pool, so a mid-shout level rise just brings the extra slots in, each on its own unchanged
 * timeline. `rotation` shifts every slot's anchor phase.
 *
 * This is the **only** place that allocates, and only into arrays `createArcSlots` already built.
 */
/**
 * Build (once) a slot's generation timeline and set its phase for this shout. The timeline depends
 * only on the slot's seed, so it is allocated and filled exactly once per mount — sized to the
 * generations the slot actually has (52–60 for the shipped lives), not the 144-entry safety cap.
 */
function ensureSlot(slot: PlateArcSlot, rotation: number): void {
  if (slot.gens === 0) {
    const { maxLifeMs, maxGens, birthSpreadMs } = ANGER_PLATE_ARC;
    const spread = arcHash(slot.seed * 5.3 + 7);
    let at = spread * birthSpreadMs;
    // Count first, so the array is allocated once at its exact length.
    let count = 1;
    let probe = at;
    while (count < maxGens) {
      probe += arcLifeMs(slot.seed, count - 1);
      if (probe > maxLifeMs) break;
      count += 1;
    }
    const starts = new Float64Array(count);
    starts[0] = at;
    for (let g = 1; g < count; g += 1) {
      at += arcLifeMs(slot.seed, g - 1);
      starts[g] = at;
    }
    slot.starts = starts;
    slot.gens = count;
  }
  slot.phase = arcHash(slot.seed * 2.9 + 11) * Math.PI * 2 + (rotation * Math.PI) / 8;
}

/**
 * Prepare `count` slots for one shout: allocate/fill each one's timeline on first use and set its
 * phase. `count` defaults to the whole pool (the tests' entry point); the effect unit passes
 * `angerLevelArcs(level)`, so the lower levels never touch the slots they cannot draw. A later
 * promotion mid-shout calls this again with the larger count and the same rotation — the extra
 * timelines are identical to what a full schedule would have produced.
 */
export function plateArcSchedule(
  out: PlateArcSlot[],
  rotation = 0,
  count = out.length,
): readonly PlateArcSlot[] {
  const live = Math.max(0, Math.min(count, out.length, ANGER_PLATE_ARC.pool));
  for (let i = 0; i < live; i += 1) ensureSlot(out[i], rotation);
  return out;
}

/**
 * The generation alive at `ms`, or `-1` before the first birth. Binary search over the slot's own
 * boundaries — pure, order-independent, no cursor to keep in sync across the back/front passes.
 */
function arcGenerationAt(slot: PlateArcSlot, ms: number): number {
  const { starts, gens } = slot;
  if (gens <= 0 || ms < starts[0]) return -1;
  let lo = 0;
  let hi = gens - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Round 84: keep a slot's timeline covering `targetMs`. The plate can now outlive the table built at
 * mount time (typing tops its hold up), and `arcGenerationAt` would otherwise return the **last**
 * generation forever — the frozen-arc bug. Extension is append-only: every existing `starts` entry is
 * left byte-identical, so every old generation's length / angle / tone / hash is unchanged; only new
 * boundaries are appended with the same `arcLifeMs(seed, gen)` rule.
 *
 * Capacity grows by `+64` generations at a time (the arrays are exact-length today); 64 lives cover
 * ~2.9–10.6 s. Ordinary frames allocate nothing — only the occasional water-mark crossing does.
 * Called by both the back and front passes; the second one sees `targetMs` already covered and is a
 * no-op.
 */
export function ensureArcThrough(slot: PlateArcSlot, targetMs: number): void {
  if (slot.gens <= 0) return;
  let starts = slot.starts;
  let gens = slot.gens;
  if (starts[gens - 1] > targetMs) return;
  let at = starts[gens - 1];
  while (at <= targetMs) {
    if (gens >= starts.length) {
      const grown = new Float64Array(starts.length + ANGER_PLATE_ARC.arcGrowGens);
      grown.set(starts);
      starts = grown;
    }
    at += arcLifeMs(slot.seed, gens - 1);
    starts[gens] = at;
    gens += 1;
  }
  slot.starts = starts;
  slot.gens = gens;
}

// ---------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------

/** The slice of `CanvasRenderingContext2D` the arcs need — the tests pass a recording stub. */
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

/**
 * Station scratch: `[cx, cy, nx, ny, taper]` per point, `segments + 1` points. Allocated once by
 * `createArcScratch()` and rewritten in place, so a frame allocates nothing.
 */
interface ArcScratch {
  station: Float32Array;
}

/** The one buffer a mount needs; `segments + 1` stations of five floats. */
export function createArcScratch(): ArcScratch {
  return { station: new Float32Array((ANGER_PLATE_ARC.segments + 1) * 5) };
}

/**
 * Paint every live arc of one frame in the plate's local space (origin = the plate's centre, canvas y
 * down). Returns how many ribbons were filled — `0` when the switch is off, and only the requested side
 * when `only` is given (`back` before the plate's `drawImage`, `front` after it).
 *
 * No window, no "first two seconds": an arc is on screen whenever its slot has a generation alive at
 * `ageSec`, which is the whole plate life. That is the round-68 behaviour change.
 *
 * `palette` is the six-entry table `arcPalette()` returns (the prototype's `Ra`). `level` is the
 * run's effective anger level (0…3) and decides how many slots are live; `limit`/`fade` let the
 * effect unit spread an upgrade over 60–90 ms per slot and fade a reset out over ~130 ms without
 * rebuilding any slot or timeline.
 */
export function drawPlateArcs(
  ctx: PlateArcContext,
  slots: readonly PlateArcSlot[],
  ageSec: number,
  halfW: number,
  halfH: number,
  hCss: number,
  level: number,
  palette: readonly string[],
  enabled: boolean,
  only: 'behind' | 'front' | null,
  scratch: ArcScratch,
  /** How many slots are allowed to draw this frame (the unit ramps this on an upgrade). */
  limit = slots.length,
  /** 1 normally; fades to 0 over ~130 ms when the level resets, so the arcs do not vanish hard. */
  fade = 1,
  /** Round 95: the union centre of the plate + badge, in plate-local CSS px (default the quad centre). */
  centerX = 0,
  centerY = 0,
  /** Round 101: extra ribbons the level-up burst adds on top of the level's own count. */
  extraSlots = 0,
  /** Round 101: the burst's alpha multiplier (1 outside the 100 ms window). */
  brightness = 1,
): number {
  if (!enabled || !(ageSec >= 0) || !(halfW > 0) || !(halfH > 0) || !(hCss > 0)) return 0;
  // An empty palette would make the per-arc index NaN; bail before touching the context's state so
  // the caller's composite mode is never left changed.
  if (palette.length === 0) return 0;
  const a = ANGER_PLATE_ARC;
  const ms = ageSec * 1000;
  // Round 94: every level draws its own count (12 / 16 / 20) at any plate size. A small plate only
  // gets a mild brightness lift; the count is never capped. Round 101: the level-up burst may add a
  // few temporary ribbons, never past the pool.
  const extra = Math.max(0, Math.floor(extraSlots));
  const live = Math.min(
    slots.length,
    angerLevelArcs(level) + extra,
    Math.max(0, Math.floor(limit)),
  );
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
    // Round 84: keep the timeline ahead of the plate. Only when the last boundary gets within 500 ms
    // does this append (through ms + 1000 ms), so ordinary frames stay allocation-free; a second pass
    // in the same frame finds it already covered and does nothing.
    if (slot.gens > 0 && slot.starts[slot.gens - 1] <= ms + a.arcExtendLeadMs) {
      ensureArcThrough(slot, ms + a.arcExtendAheadMs);
    }
    const gen = arcGenerationAt(slot, ms);
    if (gen < 0) continue;
    // `visible = rand > 0.1` — a tenth of the lives are dark, so the field never reads as all-on.
    if (arcDraw(slot.seed, gen, 2) <= a.hiddenChance) continue;
    const behind = arcDraw(slot.seed, gen, 3) < a.behindChance;
    if (only === 'behind' && !behind) continue;
    if (only === 'front' && behind) continue;

    // ---- the prototype's per-respawn draws (lines 48–51, 72–75) -------------------------------
    const lenU = a.lenMin + arcDraw(slot.seed, gen, 4) * a.lenSpan;
    const angle = slot.phase + (arcDraw(slot.seed, gen, 5) - 0.5) * a.angleSpread;
    const opacity = a.opacityMin + arcDraw(slot.seed, gen, 6) * a.opacitySpan;
    const tone = palette[Math.floor(arcDraw(slot.seed, gen, 7) * palette.length) % palette.length];
    // World units → plate px through the prototype's own visible height, then the readability clamp.
    const lenPx = Math.min(
      Math.max((lenU / a.protoVisibleH) * hCss, a.lenMinH * hCss),
      a.lenMaxH * hCss,
    );

    // ---- anchor on the rim and fire outward ---------------------------------------------------
    const inset = behind ? a.behindInset : 1;
    const ax = centerX + Math.cos(angle) * halfW * inset;
    const ay = centerY + Math.sin(angle) * halfH * inset;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    // The travel normal — the prototype's `(-l, o) / |(o, l)|` (lines 54–56), which for a unit direction
    // is just the perpendicular. The jitter rides along it.
    const nx = -dy;
    const ny = dx;
    const stepX = (dx * lenPx) / a.segments;
    const stepY = (dy * lenPx) / a.segments;

    // ---- the ribbon: 15 stations of centre + normal + taper (lines 58–71) ----------------------
    // `u = u * 0.35 + (rand - 0.5) * n * 0.26`; `n` is the arc's length, so the kick is scaled by
    // `lenPx`/`segments` worth of reach rather than by a world unit.
    let u = 0;
    const kick = (lenPx / a.protoVisibleH) * a.jitterKick;
    for (let p = 0; p <= a.segments; p += 1) {
      const v = p / a.segments;
      u = u * a.jitterDecay + (arcDraw(slot.seed, gen, 20 + p) - 0.5) * kick;
      const w = p * stride;
      station[w] = ax + stepX * p + nx * u;
      station[w + 1] = ay + stepY * p + ny * u;
      station[w + 2] = nx;
      station[w + 3] = ny;
      // `M = 0.03 * (0.35 + 0.65 * sin(PI * v))` — the taper, kept exactly, evaluated once per station.
      station[w + 4] = a.taperFloor + a.taperAmp * Math.sin(Math.PI * v);
    }

    // Two additive fills of the same ribbon: the wide dim one stands in for `UnrealBloomPass`
    // (strength 0.45 / radius 0.45 / threshold 0.15), the exact one is the bolt itself.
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

/**
 * Fill one ribbon: left rail forward, right rail back, closed. The half-width at each station is
 * `width × taper[station]`, so the outline is thin at both ends and thickest in the middle without
 * building a second buffer — the polygon is walked straight off the station scratch.
 */
function fillRibbon(
  ctx: PlateArcContext,
  station: Float32Array,
  segments: number,
  stride: number,
  width: number,
): void {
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

// ---------------------------------------------------------------------------------------------
// The effect unit
// ---------------------------------------------------------------------------------------------

/**
 * One arc field for one mount: the 16-slot pool, the station scratch and the cached palette. `schedule`
 * runs once per shout, `release` when the switch goes off or the mount hides — neither touches the
 * plate's pool, its line cursor or the content revision.
 */
export function createArcFx(): FxUnit {
  const slots = createArcSlots();
  const scratch = createArcScratch();
  // Fixed for the whole life of the mount: the prototype's six colours, nothing from the row.
  const palette = arcPalette();
  let rotation = 0;
  let shoutRotation = 0;
  let scheduledCount = 0;
  let armed = false;
  // Round 78: the level can change mid-shout. `shown` is the float slot count actually allowed to
  // draw, ramped at one slot per 75 ms on upgrades; `fade` dims the field over ~130 ms when the
  // level resets to 0. Neither re-schedules a slot or a timeline.
  let shown = 0;
  let fade = 1;
  let lastAge = -1;
  // Round 101: one reusable burst record for the mount; written in place every frame.
  const burst: ArcBurst = { slots: 0, brightness: 1 };
  return {
    id: 'arc',
    isEnabled: (settings: FxSettings) => settings.arcs !== false,
    schedule(ctx: FxFrameContext): void {
      shoutRotation = rotation;
      rotation = (rotation + 1) % 16;
      scheduledCount = angerLevelArcs(ctx.level);
      plateArcSchedule(slots, shoutRotation, scheduledCount);
      shown = scheduledCount;
      fade = 1;
      lastAge = -1;
      armed = true;
    },
    draw(ctx: FxFrameContext): void {
      if (!armed || !ctx.ctx) return;
      const target = angerLevelArcs(ctx.level);
      // Round 101: inside the 100 ms burst the upgrade is immediate — the new level's slots show at
      // once (the burst is the transition), instead of the 75 ms-per-slot ramp. Timelines untouched.
      const bursting =
        ctx.punchAt >= 0 && ctx.ageSec >= ctx.punchAt && ctx.ageSec - ctx.punchAt < ANGER_PLATE_ARC.burstSec;
      if (bursting && target > shown) {
        shown = target;
        fade = 1;
        if (target > scheduledCount) {
          plateArcSchedule(slots, shoutRotation, target);
          scheduledCount = target;
        }
      }
      if (lastAge >= 0) {
        const elapsed = Math.max(0, ctx.ageSec - lastAge);
        if (target > shown) {
          // Upgrade: one new slot every 75 ms (inside the 60–90 ms band), same timelines.
          shown = angerLevelRampCount(shown, target, elapsed);
          fade = Math.min(1, fade + elapsed / 0.13);
          const need = Math.ceil(shown);
          if (need > scheduledCount) {
            plateArcSchedule(slots, shoutRotation, need);
            scheduledCount = need;
          }
        } else if (target < shown) {
          // Reset: fade the field out over ~130 ms, then allow zero.
          fade = angerLevelFadeStep(fade, elapsed);
          if (fade === 0) {
            shown = target;
            fade = 1;
          }
        } else {
          fade = Math.min(1, fade + elapsed / 0.13);
        }
      }
      lastAge = ctx.ageSec;
      if (shown <= 0) return;
      // Round 84: the plate's own opacity rides along, so the final fade dims the arcs with the text.
      const plateOpacity = Number.isFinite(ctx.plateOpacity)
        ? Math.min(1, Math.max(0, ctx.plateOpacity))
        : 1;
      arcBurstInto(burst, ctx.ageSec, ctx.punchAt, ctx.level, ctx.hCss);
      drawPlateArcs(
        ctx.ctx,
        slots,
        ctx.ageSec,
        ctx.halfInkW,
        ctx.halfInkH,
        ctx.hCss,
        ctx.level,
        palette,
        true,
        ctx.pass === 'back' ? 'behind' : 'front',
        scratch,
        Math.floor(shown) + burst.slots,
        fade * plateOpacity,
        ctx.centerX,
        ctx.centerY,
        burst.slots,
        burst.brightness,
      );
    },
    release(): void {
      armed = false;
    },
  };
}
