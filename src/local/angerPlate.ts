/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The plate the cat slaps up over the right-hand end of the keyboard the moment it loses its
 * temper: per-glyph jittered lettering with a single hard ink outline, a size-scaled extrusion and a
 * flat white paint job. The owner picked this look out of the prototype (variant **5 「收敛版」** of
 * `plate-clarity.html` — the variant whose whole point is readability at the pet's real size: the
 * wobble is halved, the outline is one pass painted at the glyph's own origin, and the fill is
 * plain #FFFFFF instead of the lilac→white→purple ramp); the numbers below are that prototype's,
 * re-expressed relative to the font size so one bake is correct at any resolution.
 *
 * Round `local/5.2.4-21` opened the letters up and thinned the outline (overlap 0.20 → 0.13,
 * strokeWidthFactor 0.23 → 0.17) because at the pet's real ~35 px per glyph the strokes of
 * 「限界突破」were still crowding each other, made the extrusion honest by deriving its step count
 * from the font size instead of pinning it at 9, and gave the entrance back its punch: a 0.62 →
 * 1.14 → 1.00 pop with a 0.45 s positional + roll jitter, then a 3.0 s hold with a light breath so
 * the shout is actually readable instead of blinking past in 1.4 s.
 *
 * Round `local/5.2.4-22` is the owner's three complaints in one pass — 「重叠还是太多 / 粗细再减 /
 * 抖动再强」. Advances now keep 95 % of the glyph width (**overlap 0.13 → 0.05**), the outline and its
 * inner purple line go thinner again (**0.17 → 0.13** and **0.06 → 0.05**), and the entrance shiver
 * is roughly twice the travel over a third more time (**0.012 → 0.022 × the keyboard's projected
 * width, 0.45 s → 0.60 s, ±2° → ±3.5°**, and the pop 0.62 → **1.20** → 1.00 inside 220 ms).
 *
 * The spacing relaxation is why `canvasW` grew 560 → **640**: the fit loop below shrinks the base
 * size until the string fits the *bake canvas*, so a looser string in a 560-wide canvas would have
 * dropped the type from 73.04 px to 66.89 px — trading legibility for spacing, which the owner
 * explicitly refused. Widening the canvas keeps the fitted size at **79.30 px** (measured ink
 * 560 × 124 bake px vs round 21's 482 × 118, i.e. nothing shrank) and, with `widthFactor` raised
 * 0.62 → 0.70 to match, the glyphs land **1.7 px taller** on the pet (ink 45.5 px vs 43.9 px) while
 * the drawn outline is still *thinner* in absolute terms (3.78 px vs 4.61 px at real size).
 *
 * Note on the owner's diagnosis: on its own `widthFactor` cannot shrink the baked type — the fit
 * loop measures against the canvas, not the screen — but it *does* set how far the finished bake is
 * scaled down, so both levers are needed and both are locked in
 * `scripts/test-local-anger-plate.mjs`.
 *
 * Round `local/5.2.4-23` is the owner's 「文字还是模糊」, and the diagnosis this time is **not how it
 * is painted — it is how few pixels there are to paint into**. The whole 3D scene is drawn at no more
 * than 1.25 device pixels per CSS pixel (`catEngine3d.ts` `setPixelRatio(Math.min(1.25, dpr))`), and
 * the owner runs `settings.scale = 0.47`, which pulls the camera 2.13× back; the plate rides the
 * keyboard's projection, so at that scale its ink was only 19.6 × 89.1 CSS px — 24.5 × 111 of the
 * *1.25-px* pixels this renderer ever has, i.e. glyph stems a pixel or two wide. So this round adds
 * pixels and takes softness out, in three parts:
 *
 *   1. **A floor under the on-screen size** (`policy.minInkHeightCssPx = 34`): if the projected ink is
 *      shorter than that, the whole quad is scaled up about its **right and bottom** edges, so it only
 *      ever grows leftwards and upwards and never sinks into the keyboard it hangs off. It stops at
 *      whichever comes first — the narrow window, or the width of the board itself
 *      (`policy.maxInkWidthVsKeyboard`), because a plate wider than its keyboard swallows the keys and
 *      climbs into the cat's face. At 0.47 both caps bite at 1.678× and the ink comes out **32.9 px**
 *      (65 % layout) and **31.6 px** (108 %) tall instead of 34, which is the honest maximum: at 34
 *      the 108 % plate's ink would cross the cat's lower eyelid on the entrance's peak frame. At
 *      `settings.scale` 1.0 the floor never fires at all — the ink is already 43.9 / 41.8 px;
 *   2. **A bake sized in device pixels** (`plateBakeSize`): `ceil(3 × 1.25 × the displayed CSS width)`,
 *      capped at 1600, instead of a hard-wired 640. At the owner's 0.47 the plate used to be so small
 *      that 640 already over-sampled it ~5×, so this part is nearly a no-op there; at
 *      `settings.scale` 1.0 it takes the texture from 640 to ~880 and it is what keeps the new, larger
 *      plate at ≥3× once the floor above grows it;
 *   3. **Less softness**: the outer glow's blur drops 0.20 → **0.08 × size** and is painted **once**
 *      (it used to be stroked twice, and two glow passes stack into a grey halo), the inner purple line
 *      is gone (two rings at this resolution pollute each other into mush), and a hard `#7C3AED` edge
 *      is added between the white fill and the dark outline, so the transition reads
 *      「白 → 硬紫边 → 深描边 → 光晕」 instead of one long blur.
 *
 * Nothing about the type or the motion moved: `overlap` 0.05, `strokeWidthFactor` 0.13, `sizeJitter`
 * 0.08, the wave/rotation/lean, `fillMode` solid, the 220 + 3000 + 260 ms life and the 0.022 ×
 * keyboard-width shiver are all round 22's.
 *
 * Two halves on purpose:
 *
 *   1. everything above the mount is pure — no DOM, no THREE, no clock — so
 *      `scripts/test-local-anger-plate.mjs` can assert the typography and the lifecycle in plain
 *      Node;
 *   2. the mount at the bottom bakes once (on the first outburst, never at startup) and then
 *      projects the keyboard's top-right corner every frame while the plate is on screen.
 *
 * `three` is only ever `import type`d. The menus and the OBS overlay import the `./local` barrel,
 * and a top-level `import * as THREE` here would drag the whole engine into those bundles.
 *
 * Honest limitation: the layout wobble (glyph size, baseline, rotation) is still *procedural* — a
 * seeded PRNG, not hand lettering — so two bakes of the same text are pixel-identical and neither
 * is drawn by a human. Since variant 5 the outline itself is no longer jittered at all, which is
 * exactly why the glyphs read cleanly at 30-odd px on screen.
 */

import type * as THREE from 'three';

type ThreeNamespace = typeof import('three');

/** Colours, straight out of the prototype. */
export const ANGER_PLATE_PALETTE = {
  glow: '#D946EF',
  edge: '#1B0833',
  /**
   * Round 23's hard edge, stroked **between** the dark outline and the white fill.
   *
   * It replaces round 22's inner purple line (`#4C1D95`): two soft purple rings inside one dark
   * outline is one ring too many at 20-odd screen px — they bleed into each other and the whole
   * boundary reads as a lilac haze. One saturated step is a step; two are a gradient.
   */
  hardEdge: '#7C3AED',
  extrudeFrom: '#160628',
  extrudeTo: '#3B0764',
  /** Variant 5 paints every glyph flat white; the four stops below are the older gradient. */
  fillSolid: '#FFFFFF',
  fillTop: '#F5EAFF',
  fillMid: '#FFFFFF',
  fillLower: '#DDD6FE',
  fillBottom: '#A855F7',
} as const;

/** Style + stack. Hiragino Sans has no italic; the renderer synthesises the slant. */
export const ANGER_PLATE_FONT_STACK =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang SC", sans-serif';

/** `italic 900 92px "Hiragino Sans", …` — the one font string the bake and the measure share. */
export function plateFont(size: number): string {
  return `italic 900 ${size}px ${ANGER_PLATE_FONT_STACK}`;
}

export interface AngerPlateBakeParams {
  /**
   * Bake canvas, px. Two jobs at once:
   *
   *   - **width** is the typography budget: `layoutPlate` shrinks the base size until the string fits
   *     `canvasW − 2 × padFactor × size`, so round 22's looser spacing (overlap 0.05) needed 640 px
   *     to keep the fitted size at 79.30 px instead of 66.89 px;
   *   - **size** is the sampling ratio: the quad is ~235 × 73 px on the pet at `settings.scale` 1.0,
   *     so 640 × 200 is a 2.7× bake and `LinearFilter` without mips shows no aliasing at that
   *     reduction.
   *
   * Since round 23 these are the **reference** numbers, not the pair every bake uses: the mount
   * derives the real one from the projection with `plateBakeSize` (≈ 3 × the plate's device pixels,
   * capped at 1600 wide). Their *ratio* is what the quad's height comes from, so the shape of this
   * pair is the shape of every bake.
   */
  canvasW: number;
  canvasH: number;
  /** Prototype's own base size, and the floor the fit loop may shrink to. */
  baseSizeMax: number;
  baseSizeMin: number;
  /** Per-glyph size wobble: size = base × small × (1 ± sizeJitter). */
  sizeJitter: number;
  /** Glyphs that ride smaller than the rest. */
  smallChars: string;
  smallFactor: number;
  /** dy = sin(i·waveFreq·π)·size·waveAmp/2 + cos(i·waveFreq·π·0.62 + 1.1)·size·waveAmp·0.22. */
  waveAmp: number;
  waveFreq: number;
  /** Each advance keeps (1 − overlap) of its width, so neighbours overlap. */
  overlap: number;
  /** Per-glyph rotation: ±charRotDeg, plus sin(phase/2)·charRotDeg·0.35. */
  charRotDeg: number;
  /** Whole-string lean, degrees. Negative leans right-hand-side up. */
  skewDeg: number;
  /** Outline width, as a fraction of the glyph size (0.13 ≈ 10 px at this bake's 79.3 px base
   * size; the prototype's 21 px at 92 px thinned twice, rounds 21 and 22). */
  strokeWidthFactor: number;
  /**
   * How many outline passes. 1 since variant 5: the same outline painted twice or three times at
   * slightly different offsets/sizes reads as a soft, smudged edge at 30 px, which is the one thing
   * the owner kept rejecting. 0 would drop the outline entirely; 2+ brings the mush back.
   */
  strokePasses: number;
  /**
   * Outline jitter, as a fraction of the glyph size (0 would be a clean single pass).
   * 0 since variant 5, and `strokeWidthJitter` with it — see the guard in `drawPlate`.
   */
  strokeJitterFactor: number;
  /** Line width wobble per pass, as a fraction of the outline width (±15 %). 0 alongside the above. */
  strokeWidthJitter: number;
  /**
   * Extrusion drop-shadow. The step count is **not** a constant any more: it follows the glyph size
   * (`round(extrudeStepFactor × size × 10)`), clamped to this range so a small bake keeps a readable
   * 4 steps and a very large one cannot smear the shadow into a long tail. `extrudeStepFactor` is how
   * far one step moves, × glyph size.
   */
  extrudeStepsMin: number;
  extrudeStepsMax: number;
  extrudeStepFactor: number;
  /**
   * The hard `#7C3AED` edge, as a fraction of the **glyph size**, and the one number round 23 added
   * to the stack. `max(1, 0.012 × size)` at the real 79.3 px bake is exactly 1 bake px: a hairline
   * just outside the white fill, inside the 0.13 × size dark outline, which gives the boundary an
   * intermediate saturated step instead of one antialiased white→navy jump.
   *
   * 0 skips the pass entirely (the guard in `drawPlate`), which is how round 22's stack is still
   * reachable from this one table.
   */
  hardEdgeFactor: number;
  /**
   * Outer glow blur, as a fraction of the glyph size. Round 22 had 0.2 (the prototype's 18 px at
   * 92 px); round 23 cuts it to **0.08** — a glow that wide, on a plate that small, is a grey halo
   * around every glyph, which is a large part of what the owner read as 「模糊」.
   */
  glowBlurFactor: number;
  /** White top highlight: alpha, and how far up-left it sits (× glyph size). */
  highlightAlpha: number;
  highlightDxFactor: number;
  highlightDyFactor: number;
  /**
   * `solid` fills every glyph flat `palette.fillSolid`; `gradient` walks the palette's four stops
   * top-to-bottom. Variant 5 is `solid` — the gradient is what read as "washed out" at pet size.
   */
  fillMode: 'solid' | 'gradient';
  /** Air around the glyphs for the glow and the extrusion, × base size. */
  padFactor: number;
}

/**
 * The bake parameters. Every geometric number is relative to the font size, so the same table is
 * correct at 92 px (the prototype) and at 200 px (this bake).
 */
export const ANGER_PLATE_BAKE: AngerPlateBakeParams = {
  canvasW: 640,
  canvasH: 200,
  baseSizeMax: 92,
  baseSizeMin: 34,
  // Variant 5 "收敛", opened up twice: round 21 took the advances from 80 % to 87 %, round 22 to
  // **95 %** (overlap 0.05) because 「重叠还是太多」 — neighbouring strokes now stand clear of each
  // other at pet size. The outline is one hard pass, twice thinned (0.23 → 0.17 → **0.13** ≈ 10 px at
  // this bake's 79.3 px base size) followed since round 23 by a 1-px hard `#7C3AED` edge
  // (**0.012 × size**) instead of round 22's 0.05 × size inner purple line. The extrusion count is
  // derived from the font size (5 steps in the real bake) rather than pinned at 9, the size wobble is
  // ±8 %, the baseline wave is gentle, the rotation is small, the lean is shallow, the fill is flat
  // white and the glow is **0.08 × size** (round 22: 0.2), painted once.
  sizeJitter: 0.08,
  smallChars: '・!ッン',
  smallFactor: 0.82,
  waveAmp: 0.07,
  waveFreq: 1.4,
  overlap: 0.05,
  charRotDeg: 4,
  skewDeg: -8,
  strokeWidthFactor: 0.13,
  strokePasses: 1,
  strokeJitterFactor: 0,
  strokeWidthJitter: 0,
  extrudeStepsMin: 4,
  extrudeStepsMax: 10,
  extrudeStepFactor: 0.006,
  hardEdgeFactor: 0.012,
  glowBlurFactor: 0.08,
  highlightAlpha: 0.28,
  highlightDxFactor: 0.012,
  highlightDyFactor: 0.05,
  fillMode: 'solid',
  padFactor: 0.7,
};

/**
 * The bake-size rule (round 23). The plate is the one thing in the scene whose whole job is to be
 * *read*, so its texture is measured against the pixels the renderer actually has — device pixels,
 * not CSS pixels:
 *
 *     bakeW = ceil(oversample × devicesPerCss × displayedCssWidth)     clamped to [minW, maxW]
 *
 * `devicesPerCss` is not a free number: `catEngine3d.ts` caps the whole scene's pixel ratio at
 * `min(1.25, devicePixelRatio)`, so a CSS pixel is worth at most 1.25 render pixels no matter what
 * the display does. That cap is an upstream performance decision and this file deliberately does not
 * touch it — the plate just stops pretending CSS pixels are free. `oversample` 3 is what the owner
 * asked for: three texture texels per device pixel, so the bilinear filter has something to work
 * with and the downscale cannot smear an edge.
 *
 * `minW` 640 is round 22's proven canvas (below that the fit loop starts shrinking the type, and
 * `baseSizeMin` eventually clips it); `maxW` 1600 is the memory ceiling — 1600 × 500 RGBA is 3.2 MB,
 * which is a lot of texture for one shout but still trivial next to the scene.
 */
export const ANGER_PLATE_BAKE_SIZE = {
  devicesPerCss: 1.25,
  oversample: 3,
  minW: 640,
  maxW: 1600,
} as const;

/**
 * The bake canvas for a plate displayed `displayCssWidth` CSS px wide: `ceil(3 × 1.25 × width)`,
 * clamped to 640…1600, with the height following the reference canvas's 3.2 : 1 shape.
 *
 * `displayCssWidth` 0 or `NaN` (no viewport yet — the bake is being sized before anything has been
 * projected) falls through to the reference 640 × 200, which is exactly round 22's behaviour.
 */
export function plateBakeSize(
  displayCssWidth: number,
  size = ANGER_PLATE_BAKE_SIZE,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
): { canvasW: number; canvasH: number } {
  const css = Number.isFinite(displayCssWidth) ? Math.max(0, displayCssWidth) : 0;
  const wanted = Math.ceil(size.oversample * size.devicesPerCss * css);
  const canvasW = Math.min(size.maxW, Math.max(size.minW, wanted));
  const canvasH = Math.round(canvasW * (params.canvasH / params.canvasW));
  return { canvasW, canvasH };
}

/** Where the plate hangs and how big it is, in screen terms. */
export const ANGER_PLATE_POLICY = {
  /**
   * Plate width = widthFactor × the keyboard's projected width. 0.62 → **0.70** on round 22: the
   * looser spacing makes the string ~9 % wider, and at the old outer width the extra width would
   * have come out of the glyphs on screen. The extra width grows leftwards — the right edge is
   * still pinned a hair past the keyboard's, and the left edge stays well inside the viewport.
   */
  widthFactor: 0.70,
  /** The plate's TOP edge sits upFactor × the keyboard's projected width above the keyboard's top edge. */
  upFactor: 0.28,
  /** Gap past the keyboard's right edge, in NDC (≈1 px on the 420 px pet window). */
  rightMarginNdc: 0.005,
  /** Nothing may cross this NDC bound, so the plate is always fully on screen. */
  viewportInset: 0.99,
  /** Camera-local distance in front of the camera. Everything in the scene is ≥4 units away. */
  distance: 1.2,
  /**
   * The floor under the on-screen size, in **CSS px of ink height** (round 23).
   *
   * Why a height and not a width: the plate is a line of text, and what makes text illegible is the
   * *stroke* thinning out, which tracks the glyph height. At the owner's `settings.scale` 0.47 the
   * plate's ink measured ~19.6 CSS px tall — under 25 render pixels for a whole line of 900-weight
   * kabuki type, which is the blur the owner keeps seeing. 34 px puts it back in the range where a
   * 0.13 × size outline is still ~3 render pixels wide.
   *
   * When the projected ink is shorter than this, `plateFitScale` grows the quad about its right and
   * bottom edges until it is 34 px tall — or until it hits one of the caps in
   * `maxInkWidthVsKeyboard` / `viewportInset`, whichever comes first. The floor is a *target*, not a
   * promise: a 420-px-wide window at 0.47 cannot show 34 px of ink without a plate wider than the
   * keyboard it hangs off, and this file would rather report the shortfall than cover the cat.
   */
  minInkHeightCssPx: 34,
  /**
   * …and the cap that decides the shortfall: the ink may not get wider than the keyboard it hangs
   * off (`1.0` = exactly as wide). A plate wider than the board stops reading as a shout pinned to
   * the keys and starts reading as a banner over the whole scene — and, measured at the owner's
   * window, it is also what would push the ink's top edge into the cat's lower eyelid (see
   * `scripts/test-local-anger-plate.mjs` for the px). 0 disables the cap (the window still applies).
   */
  maxInkWidthVsKeyboard: 1.0,
  /** Above every renderOrder the engine uses (paws 20/21, anger sprite 45, click marker 150). */
  renderOrder: 200,
  /**
   * No step for this long while visible → hide. Privacy / sleep / being scruffed stop the driver
   * inside `catEngine3d`, and this is the backstop that takes the plate off screen instead of
   * leaving it frozen. 400 ms is ~24 frames at 60 Hz: long enough to ride out a compile hitch,
   * short enough to vanish before the privacy paws finish closing.
   */
  staleMs: 400,
};

/**
 * Pop in → hold → fade out, plus the two entrance motions.
 *
 * Round 21 took the hold from 1.4 s to 3.0 s (the plate used to blink past before the owner could
 * read it) and gave the entrance its punch back. Round 22 turns that punch up: the pop overshoots
 * to **1.20** over **220 ms**, the positional + roll jitter travels ~1.8× as far and lasts 0.60 s
 * instead of 0.45 s, and the hold keeps its light breath. Only `sprite.position / sprite.scale /
 * sprite.rotation` move; nothing is re-baked per frame.
 *
 * Total lifetime is now pop 220 + hold 3000 + fade 260 = **3480 ms**; the hold and the fade are
 * untouched (round 21's 180 + 3000 + 260 = 3440 only had the shorter 180 ms pop).
 */
export const ANGER_PLATE_TIMING = {
  /** Pop in: 0.62 → 1.20 → 1.00, the whole overshoot inside these 220 ms. */
  popMs: 220,
  /** Hold. 3.0 s is long enough to read 「極・限界突破!!」 at 30-odd px. */
  holdMs: 3000,
  fadeMs: 260,
  popFrom: 0.62,
  popPeak: 1.20,
  /**
   * Entrance jitter window, measured from the first frame. It outlives the 220 ms pop by 380 ms, so
   * the plate's tail is still shivering well after it lands — that overlap is deliberate.
   */
  shakeMs: 600,
  /**
   * Jitter amplitude as a fraction of the keyboard's projected width. `placeMount` applies it in the
   * plate's own camera-local space, where the keyboard measures ~0.356 units at `distance` 1.2 — the
   * same 2.2 % of the ~2.4-unit board the scene holds (~0.0078 scene-world units), which is ~7.4 px
   * of travel on the 65 % layout and ~7.0 px on the 108 % one.
   */
  shakeFactor: 0.022,
  /** Roll jitter on top of the positional one, degrees, same decaying envelope. */
  shakeRotDeg: 3.5,
  /** Breathing while it hangs: ±1.5 % at ~3 Hz. A whole number of cycles over the 3.0 s hold, so
   * the breath is back at exactly 1.0 when the fade starts. */
  breathAmp: 0.015,
  breathHz: 3,
};

/**
 * The three jitter frequencies, Hz. All well under half the 60 Hz frame rate, so the shiver reads as
 * a shiver and not as aliasing; the three differ so the path is a slow figure, not a diagonal line.
 */
export const ANGER_PLATE_SHAKE_HZ = { x: 12.5, y: 9.5, rot: 7.5 } as const;

// ---------------------------------------------------------------------------------------------
// Typography (pure)
// ---------------------------------------------------------------------------------------------

export interface PlateGlyph {
  ch: string;
  /** Font size for this glyph, bake px. */
  size: number;
  /** Baseline wobble, bake px. */
  dy: number;
  /** Rotation for this glyph, degrees. */
  rot: number;
  /** Centre of the glyph on the baseline, bake px from the start of the string. */
  x: number;
  /** Measured advance width, bake px. */
  w: number;
}

export interface PlateBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PlateLayout {
  text: string;
  /** Seed of the bake-time PRNG; the same seed always yields the same drawing. */
  seed: number;
  baseSize: number;
  canvasW: number;
  canvasH: number;
  glyphs: PlateGlyph[];
  /** Width after the overlap is taken out of the advances. */
  totalW: number;
  /** Width if nothing overlapped. */
  naturalW: number;
  /** Left edge of the string inside the canvas. */
  startX: number;
  /** Baseline centre inside the canvas. */
  centerY: number;
  skewDeg: number;
  /**
   * Extrusion passes for this bake, derived from `baseSize` by `plateExtrudeSteps`. It lives on the
   * layout (not on the params) because the fit loop below decides the base size: `drawPlate` and
   * `measureInk` have to agree on a number that only the finished layout knows.
   */
  extrudeSteps: number;
  /** Bounding box of the painted glyphs (em box + half the outline + the extrusion), bake px. */
  ink: PlateBox;
}

/**
 * Extrusion passes for a glyph of `size` px: `round(0.006 × size × 10)` clamped to the params' range.
 *
 * 0.006 × size is how far one step travels, so the shadow's total reach is
 * `steps × 0.006 × size` — ~3.5 % of the glyph at 5 steps. The real Hiragino bake fits
 * 「極・限界突破!!」 to 79.30 px (round 22's 640-px canvas), so the formula gives 4.76 → **5** steps
 * here (6 for the test's arithmetic stub, which fits to ~92 px); the clamp only bites at the
 * extremes (a tiny bake keeps 4 so the shadow is still a shadow, a huge one stops at 10 so it
 * cannot grow a long tail).
 */
export function plateExtrudeSteps(size: number, params: AngerPlateBakeParams = ANGER_PLATE_BAKE): number {
  const raw = Math.round(params.extrudeStepFactor * size * 10);
  return Math.min(params.extrudeStepsMax, Math.max(params.extrudeStepsMin, raw));
}

function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic 32-bit PRNG — the prototype's, so a bake is reproducible frame to frame. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Lay the shout out glyph by glyph: each one gets its own size, baseline offset and rotation, and
 * the advances are tightened so neighbours press into each other. This is what separates it from
 * "one canvas fillText of the whole string", which never looks hand-made.
 *
 * `measure(ch, size)` must return the advance width of one glyph at one font size — the bake passes
 * the real 2D context, the tests pass an arithmetic stub.
 */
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
      const jitter = 1 + (rnd() * 2 - 1) * params.sizeJitter;
      const size = baseSize * small * jitter;
      const phase = i * params.waveFreq * Math.PI;
      const dy =
        Math.sin(phase) * size * params.waveAmp * 0.5 +
        Math.cos(phase * 0.62 + 1.1) * size * params.waveAmp * 0.22;
      const rot = (rnd() * 2 - 1) * params.charRotDeg + Math.sin(phase * 0.5) * params.charRotDeg * 0.35;
      const w = Math.max(1, measure(ch, size));
      glyphs.push({ ch, size, dy, rot, x: totalW + w / 2, w });
      naturalW += w;
      totalW += w * (1 - params.overlap);
    }

    const startX = canvasW / 2 - totalW / 2;
    // The prototype's `cy = cssH / 2 + base × 0.03`: the string sits a hair below the middle so the
    // extrusion (which climbs back up-right) stays inside the canvas.
    const centerY = canvasH / 2 + baseSize * 0.03;
    const extrudeSteps = plateExtrudeSteps(baseSize, params);
    const ink = measureInk(glyphs, startX, centerY, params, extrudeSteps);

    return {
      text,
      seed,
      baseSize,
      canvasW,
      canvasH,
      glyphs,
      totalW,
      naturalW,
      startX,
      centerY,
      skewDeg: params.skewDeg,
      extrudeSteps,
      ink,
    };
  };

  // Fit the string into the canvas: shrink the base size until the glyphs plus the glow/extrusion
  // margin fit, exactly like the prototype does (it just does a single pass; four is cheap).
  let baseSize = params.baseSizeMax;
  let layout = build(baseSize);
  for (let pass = 0; pass < 4; pass += 1) {
    const pad = params.padFactor * baseSize;
    if (layout.totalW + pad * 2 <= canvasW) break;
    const usable = Math.max(1, canvasW - pad * 2);
    const next = clampSize(baseSize * (usable / layout.totalW) * 0.995, params.baseSizeMin, params.baseSizeMax);
    if (!(next < baseSize - 0.01)) break;
    baseSize = next;
    layout = build(baseSize);
  }
  return layout;
}

function clampSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Union of every glyph's painted ink after its own rotation and the string's lean: the em box grown
 * by half the outline (a stroked glyph is `strokeWidth` wider on every side) plus the extrusion's
 * reach down-right — `extrudeSteps × extrudeStepFactor`, which round 21 derives from the fitted base
 * size instead of pinning at 9. The glow is deliberately left out — it is a soft 0.2 × size blur
 * whose last few percent are invisible, so counting it would shrink the type for no visible gain.
 */
function measureInk(
  glyphs: PlateGlyph[],
  startX: number,
  centerY: number,
  params: AngerPlateBakeParams,
  extrudeSteps: number,
): PlateBox {
  const skewTan = Math.tan((params.skewDeg * Math.PI) / 180);
  const extrude = extrudeSteps * params.extrudeStepFactor;
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const g of glyphs) {
    const rad = (g.rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfStroke = Math.max(1.1, params.strokeWidthFactor * g.size) / 2;
    const hx = g.w / 2 + halfStroke + extrude * g.size;
    const hy = g.size / 2 + halfStroke + extrude * g.size;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const lx = sx * hx;
        const ly = sy * hy;
        const shearedX = lx + skewTan * ly;
        const px = startX + g.x + shearedX * cos - ly * sin;
        const py = centerY + g.dy + shearedX * sin + ly * cos;
        left = Math.min(left, px);
        right = Math.max(right, px);
        top = Math.min(top, py);
        bottom = Math.max(bottom, py);
      }
    }
  }
  return { left, right, top, bottom };
}

// ---------------------------------------------------------------------------------------------
// Painting (pure: any object with a 2D-context-shaped API works)
// ---------------------------------------------------------------------------------------------

/** The slice of `CanvasRenderingContext2D` the bake touches. */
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
  font: string;
  textAlign: string;
  textBaseline: string;
  lineJoin: string;
  miterLimit: number;
  lineWidth: number;
  strokeStyle: unknown;
  fillStyle: unknown;
  shadowColor: string;
  shadowBlur: number;
  globalAlpha: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `mix('#160628', '#3B0764', t)` — the prototype's little colour ramp. */
export function mixHex(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const k = Math.min(1, Math.max(0, t));
  const c = (i: number) => Math.round(a[i] + (b[i] - a[i]) * k);
  return `rgb(${c(0)},${c(1)},${c(2)})`;
}

/**
 * Paint the plate. Layer order per glyph is the prototype's, and it matters:
 *
 *     glow → extrusion → dark outline → hard purple edge → flat white fill → highlight
 *
 * so the boundary a pixel travels is 「白 → #7C3AED → #1B0833 → 光晕」 — two saturated steps and then
 * a narrow halo, instead of round 22's
 *
 *     white → soft purple line → navy → wide double-painted glow
 *
 * which at 20-odd screen px is one continuous lilac-to-grey gradient, i.e. blur.
 *
 * Variant 5 dropped the two extra outline passes and their per-pass jitter, so the outline loop below
 * has no random branch at all in the shipped configuration (`strokeJitterFactor: 0`); the jittered
 * path is kept so the numbers stay in one table rather than in a branch away from them.
 */
export function drawPlate(
  ctx: PlatePaintContext,
  layout: PlateLayout,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  palette = ANGER_PLATE_PALETTE,
  seed: number = layout.seed ^ 0x9e3779b9,
): void {
  const rnd = mulberry32(seed);
  const skewTan = Math.tan((layout.skewDeg * Math.PI) / 180);
  // The step count is the layout's (derived from the fitted base size), not a constant.
  const steps = layout.extrudeSteps;
  ctx.clearRect(0, 0, layout.canvasW, layout.canvasH);

  for (const g of layout.glyphs) {
    const size = g.size;
    const strokeW = Math.max(1.1, params.strokeWidthFactor * size);
    const glowBlur = params.glowBlurFactor * size;
    const step = params.extrudeStepFactor * size;
    const jitterPx = params.strokeJitterFactor * size;

    ctx.save();
    ctx.translate(layout.startX + g.x, layout.centerY + g.dy);
    ctx.rotate((g.rot * Math.PI) / 180);
    ctx.transform(1, 0, skewTan, 1, 0, 0);
    ctx.font = plateFont(size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    // 1) outer glow — stroke only, so the fill stays crisp, and **one** pass: the same stroke painted
    //    twice stacks two 8 %-opacity haloes into a 15 %-opacity grey ring, which is half of what the
    //    owner was calling blur.
    ctx.save();
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = glowBlur;
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = palette.glow;
    ctx.strokeText(g.ch, 0, 0);
    ctx.restore();

    // 2) extrusion — `steps` copies drifting down-right, dark plum into mid purple.
    for (let i = steps; i >= 1; i -= 1) {
      const t = i / steps;
      const colour = mixHex(palette.extrudeFrom, palette.extrudeTo, 1 - t);
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = colour;
      ctx.fillStyle = colour;
      ctx.strokeText(g.ch, i * step, i * step);
      ctx.fillText(g.ch, i * step, i * step);
    }

    // 3) the outline. One pass, one width, painted at the glyph's own origin: no offset, no width
    //    wobble, no PRNG. `strokeJitterFactor: 0` is what makes this the "hard edge" variant.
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

    // 4) the hard purple edge: a hairline stroked *inside* the navy outline and *outside* the white
    //    fill, so the fill's own edge meets a saturated colour before it meets the dark ring. Drawn
    //    after the outline (it has to cover the outline's inner half) and before the fill (which
    //    covers its inner half). `hardEdgeFactor: 0` skips it, which is how round 22's stack is still
    //    reachable from this table.
    if (params.hardEdgeFactor > 0) {
      ctx.lineWidth = Math.max(1, params.hardEdgeFactor * size);
      ctx.strokeStyle = palette.hardEdge;
      ctx.strokeText(g.ch, 0, 0);
    }

    // 5) the fill: flat white for variant 5, or the older lilac → white → violet → purple ramp.
    if (params.fillMode === 'solid') {
      ctx.fillStyle = palette.fillSolid;
      ctx.fillText(g.ch, 0, 0);
    } else {
      const grad = ctx.createLinearGradient(0, -size * 0.82, 0, size * 0.62);
      grad.addColorStop(0, palette.fillTop);
      grad.addColorStop(0.42, palette.fillMid);
      grad.addColorStop(0.78, palette.fillLower);
      grad.addColorStop(1, palette.fillBottom);
      ctx.fillStyle = grad;
      ctx.fillText(g.ch, 0, 0);
    }

    // 6) white top highlight.
    ctx.save();
    ctx.globalAlpha = params.highlightAlpha;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(g.ch, -size * params.highlightDxFactor, -size * params.highlightDyFactor);
    ctx.restore();

    ctx.restore();
  }
}

// ---------------------------------------------------------------------------------------------
// Lifecycle (pure)
// ---------------------------------------------------------------------------------------------

export interface PlatePhase {
  visible: boolean;
  /** Uniform scale of the quad: the pop overshoot, times the breathing. */
  scale: number;
  opacity: number;
  /**
   * The entrance jitter's envelope at this age: 1 on the very first frame, decaying to 0 by
   * `shakeMs`, and 0 for the rest of the plate's life. Kept on the phase so the mount can skip the
   * whole jitter branch once it has died out.
   */
  shake: number;
  /**
   * Screen-space jitter, −1…1, before the caller multiplies it by its amplitude
   * (`shakeFactor × the keyboard's projected width`). Zero while fading.
   */
  shakeX: number;
  shakeY: number;
  /** Roll jitter in degrees, already scaled by `shakeRotDeg`, so never more than ±3.5°. */
  rotDeg: number;
}

/** A phase object with every field at its hidden value — also the shape `platePhase` mutates. */
export function createPlatePhase(): PlatePhase {
  return { visible: false, scale: 0, opacity: 0, shake: 0, shakeX: 0, shakeY: 0, rotDeg: 0 };
}

function hidePhase(out: PlatePhase): PlatePhase {
  out.visible = false;
  out.scale = 0;
  out.opacity = 0;
  out.shake = 0;
  out.shakeX = 0;
  out.shakeY = 0;
  out.rotDeg = 0;
  return out;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/**
 * The entrance jitter's envelope: 1 at the first frame, a straight line down to 0 at `shakeMs`, then
 * 0 for the rest of the plate's life.
 *
 * Linear on purpose: it is the one shape that is unambiguously "monotonically decaying to zero", so
 * the unit test can assert exactly that, and an exponential tail would leave a wobble on screen long
 * after the eye stopped seeing it as a shiver (it would read as bad tracking).
 */
export function plateShakeEnvelope(ageSec: number, timing = ANGER_PLATE_TIMING): number {
  const ms = ageSec * 1000;
  if (!(ms >= 0) || ms >= timing.shakeMs) return 0;
  return 1 - ms / timing.shakeMs;
}

/**
 * Breathing during the hold: `1 ± breathAmp` at `breathHz`. Measured from the end of the pop, so it
 * starts at exactly 1.0, and 3 Hz × 3.0 s is nine whole cycles — the breath is back at 1.0 when the
 * fade begins, which is what lets the fade freeze `scale` at 1 without a visible snap.
 */
function breathScale(elapsedMs: number, timing = ANGER_PLATE_TIMING): number {
  return 1 + timing.breathAmp * Math.sin((2 * Math.PI * timing.breathHz * elapsedMs) / 1000);
}

/**
 * Where the plate is in its life at `ageSec`.
 *
 *   pop    0 → 220 ms : scale 0.62 → **1.20** → 1.00 (overshoot at 70 % of the pop, then settle)
 *   hold   220 ms → 3.22 s : scale 1 ± 1.5 % at 3 Hz, opacity 1
 *   fade   3.22 s → 3.48 s : opacity 1 → 0, scale frozen at 1, no jitter, no breathing
 *   jitter 0 → 600 ms : ±(0.022 × keyboard width) position and ±3.5° roll, envelope ×(1 − t/0.60 s)
 *
 * The jitter deliberately outlives the pop by 380 ms — the plate is still shivering as it lands.
 * Nothing is allocated here; the caller's `out` object is reused.
 */
export function platePhase(
  ageSec: number,
  timing = ANGER_PLATE_TIMING,
  out: PlatePhase = createPlatePhase(),
): PlatePhase {
  const ms = ageSec * 1000;
  const popEnd = timing.popMs;
  const holdEnd = popEnd + timing.holdMs;
  const end = holdEnd + timing.fadeMs;
  if (!(ageSec >= 0) || ms >= end) return hidePhase(out);

  // 1) jitter — entrance only. The fade paints over nothing here: by 3.22 s the envelope has been 0
  //    for 2.62 s, and the explicit `ms < holdEnd` guard keeps that true if the numbers are retuned.
  out.shake = ms < holdEnd ? plateShakeEnvelope(ageSec, timing) : 0;
  if (out.shake > 0) {
    out.shakeX = out.shake * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.x * ageSec);
    out.shakeY = out.shake * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.y * ageSec + 1.7);
    out.rotDeg = timing.shakeRotDeg * out.shake * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.rot * ageSec);
  } else {
    out.shakeX = 0;
    out.shakeY = 0;
    out.rotDeg = 0;
  }

  out.visible = true;

  // 2) pop: the first 70 % of 220 ms overshoots to popPeak, the last 30 % settles back onto 1.
  if (ms < popEnd) {
    const split = 0.7;
    const u = ms / popEnd;
    out.scale =
      u < split
        ? lerp(timing.popFrom, timing.popPeak, easeOutCubic(u / split))
        : lerp(timing.popPeak, 1, easeInOutQuad((u - split) / (1 - split)));
    out.opacity = Math.min(1, u / 0.5);
    return out;
  }

  // 3) hold: full opacity, a light breath, no jitter once the envelope is spent.
  if (ms < holdEnd) {
    out.scale = breathScale(ms - popEnd, timing);
    out.opacity = 1;
    return out;
  }

  // 4) fade: opacity only. `scale` is constant — frozen at the hold's last value, which is exactly 1
  //    because the breath runs a whole number of cycles across the hold.
  out.scale = breathScale(timing.holdMs, timing);
  out.opacity = 1 - (ms - holdEnd) / timing.fadeMs;
  return out;
}

/**
 * The trigger rule: `crossSince` only moves when a fresh outburst starts, so comparing it is what
 * keeps the plate to one appearance per outburst. The very first call only remembers the value, so
 * starting the app mid-outburst (or with `crossSince` at its `-100` default) cannot fire it.
 *
 * A running plate is never cut short: an outburst that ends inside the 3.0 s hold does not touch
 * `crossSince`, so the plate walks its full pop → hold → fade. A *new* outburst only lands as a
 * fresh `crossSince`, which is allowed to restart the plate from its pop — the owner asked for
 * exactly that ("下一段生气允许重新触发").
 */
export interface PlateClock {
  primed: boolean;
  seen: number;
  age: number;
}

export interface PlateAdvance {
  phase: PlatePhase;
  started: boolean;
  age: number;
}

export function createPlateClock(): PlateClock {
  return { primed: false, seen: Number.NaN, age: -1 };
}

export function advancePlate(
  clock: PlateClock,
  dt: number,
  crossSince: number,
  timing = ANGER_PLATE_TIMING,
  out: PlateAdvance = { phase: createPlatePhase(), started: false, age: -1 },
): PlateAdvance {
  if (!clock.primed) {
    clock.primed = true;
    clock.seen = crossSince;
    out.started = false;
    out.age = -1;
    hidePhase(out.phase);
    return out;
  }
  let started = false;
  if (crossSince !== clock.seen) {
    clock.seen = crossSince;
    clock.age = 0;
    started = true;
  }
  if (clock.age < 0) {
    out.started = started;
    out.age = -1;
    hidePhase(out.phase);
    return out;
  }
  clock.age += Math.max(0, dt);
  const phase = platePhase(clock.age, timing, out.phase);
  if (!phase.visible) clock.age = -1;
  out.started = started;
  out.age = clock.age;
  return out;
}

/** True once the driver stopped feeding us (privacy, sleep, being scruffed) while still visible. */
export function plateStale(age: number, lastStepMs: number, nowMs: number, staleMs = ANGER_PLATE_POLICY.staleMs): boolean {
  return age >= 0 && nowMs - lastStepMs > staleMs;
}

// ---------------------------------------------------------------------------------------------
// Placement (pure arithmetic; the projection itself lives in the mount)
// ---------------------------------------------------------------------------------------------

export interface NdcRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Where the plate goes, in NDC. It hangs off the keyboard's top-right corner: right edge a hair past
 * the keyboard's, top edge `upFactor` × the keyboard's width above the keyboard's top edge, width a
 * fixed fraction of the keyboard's.
 *
 * `upFactor` is applied to the plate's TOP edge rather than its centre — at 0.28 on the centre the
 * 108 %-layout corner makes the plate's top edge climb into the cat's right eye.
 */
export function plateNdcRect(
  board: { left: number; right: number; top: number; bottom: number },
  aspect: number,
  policy = ANGER_PLATE_POLICY,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
): NdcRect {
  const kbWidth = Math.max(0.0001, board.right - board.left);
  const width = kbWidth * policy.widthFactor;
  const height = (width * Math.max(0.1, aspect) * params.canvasH) / params.canvasW;
  let right = Math.min(policy.viewportInset, board.right + policy.rightMarginNdc);
  let top = Math.min(policy.viewportInset, board.top + kbWidth * policy.upFactor);
  let left = right - width;
  let bottom = top - height;

  const inset = policy.viewportInset;
  if (bottom < -inset) {
    const dy = -inset - bottom;
    bottom += dy;
    top += dy;
  }
  if (left < -inset) {
    const dx = -inset - left;
    left += dx;
    right += dx;
  }
  if (right > inset) {
    const dx = right - inset;
    left -= dx;
    right -= dx;
  }
  return { left, right, top, bottom, width, height };
}

/**
 * The ink's share of the bake canvas, both axes. A placed quad's ink is the quad scaled by this, and
 * it is the only thing that is *stable* across bakes: `layoutPlate` fits the string to the canvas, so
 * a 640-px bake and a 1600-px bake of the same text are the same drawing at two scales.
 */
export function plateInkFraction(layout: PlateLayout): { w: number; h: number } {
  return {
    w: Math.max(1e-6, (layout.ink.right - layout.ink.left) / Math.max(1, layout.canvasW)),
    h: Math.max(1e-6, (layout.ink.bottom - layout.ink.top) / Math.max(1, layout.canvasH)),
  };
}

/**
 * How tall the ink lands on screen, CSS px, for a quad placed on `rect`. NDC spans 2 units over the
 * window's height, hence the `/ 2`; `viewportCssHeight` 0 (nothing measured yet) answers 0.
 */
export function plateInkHeightCss(
  rect: NdcRect,
  layout: PlateLayout,
  viewportCssHeight: number,
): number {
  if (!(viewportCssHeight > 0) || !(rect.height > 0)) return 0;
  return (rect.height * plateInkFraction(layout).h * viewportCssHeight) / 2;
}

/**
 * The scale the quad needs so its ink is `policy.minInkHeightCssPx` tall — 1 when it already is, and
 * never more than the plate can have without running out of room:
 *
 *   - `maxInkWidthVsKeyboard` keeps the ink no wider than the board it hangs off;
 *   - `viewportInset` keeps it inside the window (the left shrink and the top climb).
 *
 * All three are honest limits on the same growth, so the answer is the `min` of the four and never
 * below 1: this function can only ever make the plate bigger, never smaller, which is what keeps
 * round 22's placement intact at `settings.scale` 1.0 (ink 43.9 px there, so the floor never fires).
 */
export function plateFitScale(
  rect: NdcRect,
  layout: PlateLayout,
  keyboardWidthNdc: number,
  viewportCssHeight: number,
  policy = ANGER_PLATE_POLICY,
): number {
  const ink = plateInkFraction(layout);
  const target = policy.minInkHeightCssPx;
  if (!(target > 0) || !(viewportCssHeight > 0) || !(keyboardWidthNdc > 0)) return 1;
  const inkCss = plateInkHeightCss(rect, layout, viewportCssHeight);
  if (!(inkCss > 0)) return 1;
  const wanted = target / inkCss;
  const widthCap =
    policy.maxInkWidthVsKeyboard > 0
      ? (keyboardWidthNdc * policy.maxInkWidthVsKeyboard) / Math.max(1e-6, rect.width * ink.w)
      : Number.POSITIVE_INFINITY;
  const leftCap = (rect.right + policy.viewportInset) / Math.max(1e-6, rect.width);
  const topCap = (policy.viewportInset - rect.bottom) / Math.max(1e-6, rect.height);
  return Math.max(1, Math.min(wanted, widthCap, leftCap, topCap));
}

/**
 * `plateNdcRect`, scaled up about its **right and bottom** edges so a plate that came out too small
 * only ever grows leftwards and upwards.
 *
 * Which pair of edges is pinned is not a detail. Pinning the top edge instead (the obvious reading of
 * 「顶部挂在键盘上方」) looks harmless until it is measured at the owner's 0.47: the plate then grows
 * straight down into the keyboard — scaling by 1.678 pushes the bottom edge ~11 px inside the keys,
 * because the gap between the plate and the keys is itself only 11.2 px at that scale. Pinning the
 * bottom edge keeps that gap exactly where round 22 put it, and spends the extra height on the empty
 * screen between the plate and the cat.
 */
export function plateFitRect(
  rect: NdcRect,
  layout: PlateLayout,
  keyboardWidthNdc: number,
  viewportCssHeight: number,
  policy = ANGER_PLATE_POLICY,
): NdcRect {
  const k = plateFitScale(rect, layout, keyboardWidthNdc, viewportCssHeight, policy);
  if (!(k > 1)) return rect;
  const width = rect.width * k;
  const height = rect.height * k;
  const right = rect.right;
  const bottom = rect.bottom;
  return { left: right - width, right, top: bottom + height, bottom, width, height };
}

/** NDC (y up) → window px (y down), for the report and the projection tests. */
export function ndcRectToPx(
  rect: NdcRect,
  viewportW: number,
  viewportH: number,
): PlateBox & { width: number; height: number } {
  const left = (rect.left * 0.5 + 0.5) * viewportW;
  const right = (rect.right * 0.5 + 0.5) * viewportW;
  const top = (0.5 - rect.top * 0.5) * viewportH;
  const bottom = (0.5 - rect.bottom * 0.5) * viewportH;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

/** The glyph ink box (not the transparent padding) inside a placed quad, in window px. */
export function inkRectPx(
  layout: PlateLayout,
  quad: PlateBox & { width: number; height: number },
): PlateBox & { width: number; height: number } {
  const sx = quad.width / layout.canvasW;
  const sy = quad.height / layout.canvasH;
  const left = quad.left + layout.ink.left * sx;
  const right = quad.left + layout.ink.right * sx;
  const top = quad.top + layout.ink.top * sy;
  const bottom = quad.top + layout.ink.bottom * sy;
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

// ---------------------------------------------------------------------------------------------
// The mount: lazy bake, then a per-frame billboard
// ---------------------------------------------------------------------------------------------

/** Reusable objects for the keyboard projection, so a visible plate allocates nothing per frame. */
export interface PlateScratch {
  box: THREE.Box3;
  corners: THREE.Vector3[];
}

export function createPlateScratch(THREE_: ThreeNamespace): PlateScratch {
  return { box: new THREE_.Box3(), corners: Array.from({ length: 8 }, () => new THREE_.Vector3()) };
}

interface PlateMount {
  clock: PlateClock;
  advance: PlateAdvance;
  lastStepMs: number;
  text: string;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null;
  texture: THREE.CanvasTexture | null;
  layout: PlateLayout | null;
  /** Width of the canvas `mount.layout` was fitted to — the bake's half of `plateBakeStale`. */
  canvasW: number;
  /** The engine viewport in CSS px, refreshed in place every visible frame (no allocation). */
  viewport: { width: number; height: number };
  scratch: PlateScratch;
  quaternion: THREE.Quaternion;
  scaleOut: THREE.Vector3;
}

const MOUNTS = new WeakMap<object, PlateMount>();

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/**
 * Project the keyboard's keyed area and hand back its NDC bounds. The keys (the two instanced
 * meshes) rather than the chassis: they are what the eye reads as "the keyboard", and they are what
 * the plate is meant to hang off.
 */
export function boardNdcRect(
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  scratch: PlateScratch,
): PlateBox {
  camera.updateMatrixWorld();
  const box = scratch.box.makeEmpty();
  boardGroup.updateWorldMatrix(true, true);
  for (const child of boardGroup.children) {
    if ((child as THREE.Object3D & { isInstancedMesh?: boolean }).isInstancedMesh) {
      box.expandByObject(child as THREE.Object3D);
    }
  }
  if (box.isEmpty()) box.setFromObject(boardGroup);

  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;
  let i = 0;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const v = scratch.corners[i];
        i += 1;
        v.set(x, y, z).project(camera);
        left = Math.min(left, v.x);
        right = Math.max(right, v.x);
        top = Math.max(top, v.y);
        bottom = Math.min(bottom, v.y);
      }
    }
  }
  return { left, right, top, bottom };
}

function hideMount(mount: PlateMount): void {
  mount.clock.age = -1;
  if (mount.mesh) {
    mount.mesh.visible = false;
    mount.mesh.material.opacity = 0;
  }
}

/**
 * The engine's viewport in CSS px, written into `out`.
 *
 * The pet canvas fills `.pet-stage`, which is `100vw × (100vh − --bubble-headroom)`, and the headroom
 * is `0px` unless a bubble is open (`main.ts`), so the window *is* the viewport to within the bubble's
 * headroom — and the headroom only makes this number slightly large, i.e. the floor below would ask
 * for slightly less growth than it could. `0` means "no browser" and switches the CSS-px rules off.
 */
function readViewportCss(out: { width: number; height: number }): void {
  const w = typeof window === 'undefined' ? 0 : Number(window.innerWidth);
  const h = typeof window === 'undefined' ? 0 : Number(window.innerHeight);
  out.width = Number.isFinite(w) && w > 0 ? w : 0;
  out.height = Number.isFinite(h) && h > 0 ? h : 0;
}

/**
 * Bake the plate — the first outburst only, at the resolution this placement actually needs.
 *
 * Two passes over the same canvas, and the first one never paints: `layoutPlate` is cheap (it only
 * measures) and it is the only way to learn the ink's share of the canvas, which is what turns
 * 「ink must be ≥ 34 CSS px tall」 into a displayed width, which is in turn what `plateBakeSize`
 * wants. The ratio is size-invariant — the fit loop scales the whole layout with the canvas — so the
 * probe's answer is the final layout's answer to within the fit loop's rounding.
 */
function bakeMount(
  THREE_: ThreeNamespace,
  scene: THREE.Scene,
  mount: PlateMount,
  text: string,
  base: NdcRect,
  keyboardWidthNdc: number,
): void {
  const canvas = document.createElement('canvas');
  canvas.width = ANGER_PLATE_BAKE.canvasW;
  canvas.height = ANGER_PLATE_BAKE.canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const measure = (ch: string, size: number): number => {
    ctx.font = plateFont(size);
    const w = ctx.measureText(ch).width;
    return Number.isFinite(w) && w > 0 ? w : size * 0.5;
  };

  // 1) probe at the reference size, purely to learn how big the ink is.
  const probe = layoutPlate(text, measure, ANGER_PLATE_BAKE);
  // 2) the quad the plate will really occupy, display CSS px: the floor from `plateFitScale`, then
  //    NDC → CSS (2 NDC units span the viewport).
  const fit = plateFitScale(base, probe, keyboardWidthNdc, mount.viewport.height);
  const displayCssWidth = ((base.width * fit) / 2) * mount.viewport.width;
  // 3) three device pixels per displayed pixel, capped at 1600 wide.
  const { canvasW, canvasH } = plateBakeSize(displayCssWidth);
  canvas.width = canvasW;
  canvas.height = canvasH;
  const params =
    canvasW === ANGER_PLATE_BAKE.canvasW && canvasH === ANGER_PLATE_BAKE.canvasH
      ? ANGER_PLATE_BAKE
      : { ...ANGER_PLATE_BAKE, canvasW, canvasH };
  const layout = layoutPlate(text, measure, params);
  drawPlate(ctx, layout, params, ANGER_PLATE_PALETTE);

  const texture = new THREE_.CanvasTexture(canvas);
  texture.colorSpace = THREE_.SRGBColorSpace;
  texture.minFilter = THREE_.LinearFilter;
  texture.magFilter = THREE_.LinearFilter;
  texture.generateMipmaps = false;

  const material = new THREE_.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    opacity: 0,
  });
  const mesh = new THREE_.Mesh(new THREE_.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  // Topmost thing in the scene. The cat is not opaque: paws/toes are alpha-blended at renderOrder
  // 20/21, the anger sprite 45, the dizzy stars 46, the keyboard's click marker 150 — anything at or
  // below those paints straight over the plate, and the plate hangs in front of the camera, so it
  // has to come last.
  mesh.renderOrder = ANGER_PLATE_POLICY.renderOrder;
  mesh.visible = false;
  // Privacy, sleep and being scruffed all stop the driver inside `catEngine3d`; this is the
  // backstop that takes a frozen plate off screen instead of leaving it hanging there.
  mesh.onBeforeRender = () => {
    if (plateStale(mount.clock.age, mount.lastStepMs, nowMs())) hideMount(mount);
  };

  scene.add(mesh);
  mount.mesh = mesh;
  mount.texture = texture;
  mount.layout = layout;
  mount.canvasW = canvasW;
  mount.text = text;
}

/**
 * True when the baked canvas has become materially too small for the placement — i.e. the owner opened
 * the pet window, or turned `settings.scale` up, since the shout was baked. Only *growth* counts: a
 * bake that is now over-sampled than asked is still sharp, and re-baking it would only cost a frame.
 * The 1.2 slack keeps a window drag from re-baking on every pixel.
 */
function plateBakeStale(mount: PlateMount, base: NdcRect, keyboardWidthNdc: number): boolean {
  if (!mount.layout) return true;
  const fit = plateFitScale(base, mount.layout, keyboardWidthNdc, mount.viewport.height);
  const want = plateBakeSize(((base.width * fit) / 2) * mount.viewport.width).canvasW;
  return want > mount.canvasW * 1.2;
}

export interface PlateLocalQuad {
  /** Centre of the quad in camera-local units. */
  x: number;
  y: number;
  /** Size of the quad in camera-local units at `distance` in front of the camera. */
  widthUnits: number;
  heightUnits: number;
}

/**
 * Turn the NDC rect into a camera-local quad. Derived from the projection itself rather than from
 * fov/aspect, so the Magic Trackpad's `setViewOffset` frustum and any future zoom keep working:
 * clip.x = e[0]·X + e[8]·Z with Z = −d and a w divide of exactly `d`, hence
 * X = (ndc + e[8])·d / e[0] and ΔX = Δndc·d / e[0] (same for y).
 */
export function plateLocalQuad(
  camera: THREE.PerspectiveCamera,
  rect: NdcRect,
  distance: number = ANGER_PLATE_POLICY.distance,
): PlateLocalQuad {
  const e = camera.projectionMatrix.elements;
  return {
    x: (((rect.left + rect.right) / 2 + e[8]) * distance) / e[0],
    y: (((rect.top + rect.bottom) / 2 + e[9]) * distance) / e[5],
    widthUnits: (rect.width * distance) / e[0],
    heightUnits: (rect.height * distance) / e[5],
  };
}

function placeMount(
  camera: THREE.PerspectiveCamera,
  mount: PlateMount,
  phase: PlatePhase,
  base: NdcRect,
  keyboardWidthNdc: number,
): void {
  const mesh = mount.mesh;
  if (!mesh || !mount.layout) return;
  // The min-size floor from round 23: right and bottom pinned, so the plate only ever grows left and
  // up. At `settings.scale` 1.0 the floor never fires and this is exactly round 22's rect.
  const rect = plateFitRect(base, mount.layout, keyboardWidthNdc, mount.viewport.height);
  const quad = plateLocalQuad(camera, rect);
  const d = ANGER_PLATE_POLICY.distance;

  camera.matrixWorld.decompose(mesh.position, mount.quaternion, mount.scaleOut);
  mesh.quaternion.copy(mount.quaternion);
  mesh.translateX(quad.x);
  mesh.translateY(quad.y);
  mesh.translateZ(-d);
  mesh.scale.set(quad.widthUnits * phase.scale, quad.heightUnits * phase.scale, 1);
  if (phase.shake > 0) {
    // Entrance jitter, in this billboard's own (screen-aligned) axes: 0.022 × the keyboard's
    // projected width. The keyboard is measured in the same camera-local space the plate lives in
    // — ΔX = Δndc·d/e[0], the same identity `plateLocalQuad` uses — which is ~0.356 units at
    // `distance` 1.2, so the amplitude is ~0.0078 units ≈ 7.4 px, i.e. the 2.2 % of the board the
    // owner asked for on round 22. Multiplying the phase's −1…1 offsets by it keeps the arithmetic
    // here.
    const e = camera.projectionMatrix.elements;
    const kbWidthUnits = (keyboardWidthNdc * d) / e[0];
    const amp = ANGER_PLATE_TIMING.shakeFactor * kbWidthUnits;
    mesh.translateX(phase.shakeX * amp);
    mesh.translateY(phase.shakeY * amp);
    mesh.rotateZ((phase.rotDeg * Math.PI) / 180);
  }
  mesh.material.opacity = phase.opacity;
  mesh.visible = true;
}

/**
 * Called once per frame from the grumpy block in `catEngine3d`. When the cat is calm this is a few
 * comparisons and no allocation; the first outburst bakes the texture, and every later one reuses it
 * unless the placement outgrew the canvas it was baked at.
 */
export function stepAngerPlate(
  THREE_: ThreeNamespace,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  crossSince: number,
  dt: number,
  text: string,
): void {
  let mount = MOUNTS.get(camera);
  if (!mount) {
    mount = {
      clock: createPlateClock(),
      advance: { phase: createPlatePhase(), started: false, age: -1 },
      lastStepMs: 0,
      text: '',
      mesh: null,
      texture: null,
      layout: null,
      canvasW: 0,
      viewport: { width: 0, height: 0 },
      scratch: createPlateScratch(THREE_),
      quaternion: new THREE_.Quaternion(),
      scaleOut: new THREE_.Vector3(),
    };
    MOUNTS.set(camera, mount);
  }
  // Calm: nothing started, nothing running. This is the whole per-frame cost of the feature.
  if (mount.clock.primed && mount.clock.age < 0 && crossSince === mount.clock.seen) return;

  const advance = advancePlate(mount.clock, dt, crossSince, ANGER_PLATE_TIMING, mount.advance);
  if (!advance.phase.visible) {
    if (mount.mesh && mount.mesh.visible) hideMount(mount);
    return;
  }

  // Project once: the bake size, the min-size floor and the shake amplitude all come off it.
  readViewportCss(mount.viewport);
  const board = boardNdcRect(camera, boardGroup, mount.scratch);
  const base = plateNdcRect(board, camera.aspect);
  const keyboardWidthNdc = Math.max(1e-6, board.right - board.left);

  if (!mount.mesh || mount.text !== text || plateBakeStale(mount, base, keyboardWidthNdc)) {
    if (mount.mesh) {
      scene.remove(mount.mesh);
      mount.mesh.geometry.dispose();
      mount.mesh.material.dispose();
      mount.texture?.dispose();
      mount.mesh = null;
      mount.texture = null;
    }
    bakeMount(THREE_, scene, mount, text, base, keyboardWidthNdc);
    if (!mount.mesh) return;
  }

  mount.lastStepMs = nowMs();
  placeMount(camera, mount, advance.phase, base, keyboardWidthNdc);
}
