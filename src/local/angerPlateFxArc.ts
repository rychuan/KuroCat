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
 *   - **Colour.** The prototype hard-codes `Ra`; the product has a row palette the plate already
 *     follows, and `scripts/test-local-anger-plate.mjs` has locked "the arcs take their colours from
 *     the row" since round 65. `arcPalette()` therefore keeps the prototype's *shape* (six entries, one
 *     of them white, picked at random per respawn) but fills it from the row's `glow` / `hardEdge`.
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
  /** `wm = 16` (line 19): the pool. Only the first `counts[tier]` are ever used, as in the prototype. */
  pool: 16,
  /** The prototype's `data-count` buttons: 8 / 12 / 16, with 12 the selected one. */
  counts: [8, 12, 16],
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
  /** `Ra` (line 17) has six entries and one of them is white; `arcPalette` keeps that shape. */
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
  /** The longest plate life is `pop 220 + hold 5000 + fade 260` — the timeline is built to cover it. */
  maxLifeMs: 6000,
  /**
   * Generation boundaries pre-computed per slot: `ceil(maxLifeMs / respawnMinMs) + margin`. 134 + 10.
   */
  maxGens: 144,
} as const;

/** One concurrent slot. Written in place by `plateArcSchedule`; never allocated per frame. */
export interface PlateArcSlot {
  /**
   * `starts[g]` is the absolute ms at which generation `g` was born, `starts[g] < starts[g + 1]`.
   * Filled up to `gens`; the array itself is allocated once (`createArcSlots`) and reused per shout.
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

/** Concurrent arcs for a strength tier. 低/中/高 → 8 / 12 / 16, the prototype's own three buttons. */
export function arcCount(strength: number): number {
  const tier = strength < 0.75 ? 0 : strength < 1.25 ? 1 : 2;
  return ANGER_PLATE_ARC.counts[tier];
}

/**
 * The six-entry palette, built from the row's `glow` / `hardEdge` so a tint change still moves the
 * arcs (round 65's rule, still locked by the tests). The prototype's `Ra` is six entries with one
 * white; this keeps that mix — three glow-family, two hardEdge-family, one white — so the field has
 * the same spread of brightness and one shared white spark. Non-hex input degrades to the two colours
 * plus white rather than throwing.
 */
export function arcPalette(glow: string, hardEdge: string): string[] {
  const g = parseHex(glow);
  const b = parseHex(hardEdge);
  const white = '#FFFFFF';
  if (!g || !b) return [glow, glow, hardEdge, white, hardEdge, glow];
  const mix = (c: readonly number[], toward: readonly number[], t: number): string => {
    const r = Math.round(c[0] + (toward[0] - c[0]) * t);
    const gr = Math.round(c[1] + (toward[1] - c[1]) * t);
    const bl = Math.round(c[2] + (toward[2] - c[2]) * t);
    return `#${((1 << 24) | (r << 16) | (gr << 8) | bl).toString(16).slice(1)}`;
  };
  const whiteRgb = [255, 255, 255] as const;
  return [
    glow,
    mix(g, whiteRgb, 0.3),
    hardEdge,
    white,
    mix(g, whiteRgb, 0.12),
    mix(b, whiteRgb, 0.45),
  ];
}

/** `#RGB` / `#RRGGBB` → `[r, g, b]`, or `null` when the string is not a plain hex colour. */
function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const s = m[1];
  if (s.length === 3) {
    return [
      Number.parseInt(s[0] + s[0], 16),
      Number.parseInt(s[1] + s[1], 16),
      Number.parseInt(s[2] + s[2], 16),
    ];
  }
  return [
    Number.parseInt(s.slice(0, 2), 16),
    Number.parseInt(s.slice(2, 4), 16),
    Number.parseInt(s.slice(4, 6), 16),
  ];
}

/** A fresh, fully preallocated slot table — the pool the prototype builds once (`wm = 16`). */
export function createArcSlots(): PlateArcSlot[] {
  return Array.from({ length: ANGER_PLATE_ARC.pool }, (_, i) => ({
    starts: new Float64Array(ANGER_PLATE_ARC.maxGens),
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
 * `strength` only picks how many slots are live (`arcCount`); it never changes a slot's own timeline,
 * so switching 低→高 mid-shout just brings the four extra slots in. `rotation` shifts every slot's
 * anchor phase, which is what the old per-shout rotation meant.
 *
 * This is the **only** place that allocates, and only into arrays `createArcSlots` already built.
 */
export function plateArcSchedule(
  hCss: number,
  strength: number,
  out: PlateArcSlot[],
  rotation = 0,
): readonly PlateArcSlot[] {
  const { maxLifeMs, maxGens, birthSpreadMs, pool } = ANGER_PLATE_ARC;
  // `hCss` used to gate a small-size structure; the ribbon width now scales with it inside the draw,
  // so the schedule only needs the timelines. It stays in the signature so the call site and the
  // tests keep one entry point.
  void hCss;
  for (let i = 0; i < out.length && i < pool; i += 1) {
    const slot = out[i];
    const spread = arcHash(slot.seed * 5.3 + 7);
    let at = spread * birthSpreadMs;
    let g = 0;
    slot.starts[0] = at;
    slot.gens = 1;
    while (g + 1 < maxGens) {
      at += arcLifeMs(slot.seed, g);
      if (at > maxLifeMs) break;
      g += 1;
      slot.starts[g] = at;
      slot.gens = g + 1;
    }
    slot.phase = arcHash(slot.seed * 2.9 + 11) * Math.PI * 2 + (rotation * Math.PI) / 8;
  }
  return out;
}

/**
 * The generation alive at `ms`, or `-1` before the first birth. Binary search over the slot's own
 * boundaries — pure, order-independent, no cursor to keep in sync across the back/front passes.
 */
export function arcGenerationAt(slot: PlateArcSlot, ms: number): number {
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

// ---------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------

/** The slice of `CanvasRenderingContext2D` the arcs need — the tests pass a recording stub. */
export interface PlateArcContext {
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
export interface ArcScratch {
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
 * `palette` is the six-entry table `arcPalette()` builds from the row; `strength` is the tier from the
 * plate's 「强度」 row and only decides how many slots are live.
 */
export function drawPlateArcs(
  ctx: PlateArcContext,
  slots: readonly PlateArcSlot[],
  ageSec: number,
  halfW: number,
  halfH: number,
  hCss: number,
  strength: number,
  palette: readonly string[],
  enabled: boolean,
  only: 'behind' | 'front' | null,
  scratch: ArcScratch,
): number {
  if (!enabled || !(ageSec >= 0) || !(halfW > 0) || !(halfH > 0) || !(hCss > 0)) return 0;
  // An empty palette would make the per-arc index NaN; bail before touching the context's state so
  // the caller's composite mode is never left changed.
  if (palette.length === 0) return 0;
  const ms = ageSec * 1000;
  const live = Math.min(slots.length, arcCount(strength));
  if (live <= 0) return 0;
  const a = ANGER_PLATE_ARC;
  const station = scratch.station;
  const stride = 5;
  const halfMax = Math.max(a.ribbonHalfMinPx, hCss * a.ribbonHalfH);
  const prevComposite = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = a.composite;
  let drawn = 0;
  for (let s = 0; s < live; s += 1) {
    const slot = slots[s];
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
    const ax = Math.cos(angle) * halfW * inset;
    const ay = Math.sin(angle) * halfH * inset;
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
    ctx.globalAlpha = opacity * a.haloAlpha;
    fillRibbon(ctx, station, a.segments, stride, halfMax * a.haloScale);
    ctx.globalAlpha = opacity;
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
  const palette: string[] = [];
  let paletteGlow = '';
  let paletteEdge = '';
  let rotation = 0;
  let armed = false;
  return {
    id: 'arc',
    isEnabled: (settings: FxSettings) => settings.arcs !== false,
    schedule(ctx: FxFrameContext): void {
      plateArcSchedule(ctx.hCss, ctx.strength, slots, rotation);
      rotation = (rotation + 1) % 16;
      armed = true;
    },
    draw(ctx: FxFrameContext): void {
      if (!armed || !ctx.ctx) return;
      // The palette is rebuilt only when the row's colours move — never per frame.
      if (ctx.glow !== paletteGlow || ctx.branch !== paletteEdge) {
        paletteGlow = ctx.glow;
        paletteEdge = ctx.branch;
        palette.length = 0;
        palette.push(...arcPalette(ctx.glow, ctx.branch));
      }
      drawPlateArcs(
        ctx.ctx,
        slots,
        ctx.ageSec,
        ctx.halfInkW,
        ctx.halfInkH,
        ctx.hCss,
        ctx.strength,
        palette,
        true,
        ctx.pass === 'back' ? 'behind' : 'front',
        scratch,
      );
    },
    release(): void {
      armed = false;
    },
  };
}
