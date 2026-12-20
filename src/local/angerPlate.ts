/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The plate the cat slaps up over the right-hand end of the keyboard when it loses its temper:
 * per-glyph jittered lettering, one hard ink outline, a size-scaled extrusion and a flat white paint.
 * The look is the owner's pick from `plate-clarity.html` variant **5 「收敛版」** — the variant built
 * for readability at pet size — and every geometric number below is expressed relative to the font
 * size, so one bake is correct at any resolution.
 *
 * What is shipped and why (the reasons are the part a later round must not lose):
 *
 *   - **solid `#FFFFFF` fill**, no gradient: the lilac→white→purple ramp read as washed out at ~30 px.
 *     The gradient and the white highlight it carried were removed on 2026-12-13 (owner decision);
 *     the fill is the flat colour, full stop.
 *   - **One outline pass, not jittered**, `strokeWidthFactor` 0.13 ≈ 10 px at the shipped 79.30 px
 *     Hiragino fit: painting it two or three times at slightly different offsets is a smudge at this
 *     size, so the outline is clean by construction.
 *   - **No blur.** The rim is a hard `#D946EF` band (`glowBandFactor` 0.10 × size) plus a
 *     `#7C3AED` step (`hardEdgeFactor` 0.04 × size) between fill and navy outline. Round 23's
 *     `shadowBlur` spread the edge over 1–2 CSS px and was the owner's 「模糊」; the blur path, the
 *     second dark band and their fields were removed on 2026-12-13 (owner decision).
 *   - **`canvasW` 640 and `widthVsViewportHeight` 0.53386.** The fit loop shrinks the type until it fits the bake
 *     canvas, so wider advances (overlap 0, round 62) in a 560 canvas would have shrunk the type
 *     instead of spacing it; widening the canvas keeps the fitted size at 79.30 px and the quad at
 *     0.53386 × the window's CSS height (234.9 px at 65/100%), so the glyphs stay sharp.
 *   - **No on-screen size floor.** Round 23 grew the quad 1.678× at `settings.scale` 0.47 and the
 *     owner refused the bigger plate; round 24 set the floor to 0, and on 2026-12-13 the owner had
 *     the unreachable growth path (`plateFitScale` / `plateFitRect`, `minInkHeightCssPx`,
 *     `maxInkWidthVsKeyboard`) deleted outright.
 *   - **Hiragino Sans** leads `ANGER_PLATE_FONT_STACK`. Toppan Bunkyu was tried and reverted: it ships
 *     under `AssetsV2`, which WKWebView's WebContent process cannot see, so the app silently painted
 *     Hiragino while Chrome measured Toppan. `plateFontFellBack` stays exported/tested but is not
 *     called by the bake path (it was a warn-in-every-log line either way).
 *   - **Settings:** on/off (off = no mount, bake or projection); a relative size multiplier 0.8–1.4
 *     applied to the final quad about its right/bottom edges and clamped by `plateScaleFit` against
 *     the window and the cat's lower eyelid at the **worst frame of the entrance**; three intensity
 *     tiers that move only `shakeFactor` / `shakeRotDeg` / `popPeak` (中 *is* the base timing table);
 *     and a hold of 2 / 3 / 5 s, i.e. lifetimes 2.48 / 3.48 / 5.48 s because the 220 ms pop and
 *     260 ms fade are feel, not duration. A run locks its `timing`, so a mid-shout change applies to
 *     the next shout only.
 *   - **Position offsets** (round 66) are in keyboard-projected-width units, x right / y down. They
 *     are applied **after** the size fit and the automatic nudge; the worst-frame scan then gives
 *     back only the offset the window cannot hold (never the size), and the effective value is display
 *     state — it is not written back, so a bigger window restores the request by itself.
 *   - **Bake size** is `ceil(3 × 1.25 × displayed CSS width)`, capped at 1600 texels; the bake paints
 *     at 4× and box-filters down, then releases the supersample store. At the owner's 0.47 the old
 *     fixed 640 was already ~6 texels per CSS px, so the derived size mainly serves `scale` 1.0.
 *   - **The bake is warmed during calm frames** (`ANGER_PLATE_WARM`): on WKWebView the first angry
 *     frame cost 48–56 ms vs ~1 ms normal; one idle slice later the shout finds the bake waiting and
 *     the first angry frame costs 2–3 ms. The pool warms/caches **one line per slice**, and a stale
 *     bake is still remade on the frame that needs it.
 *   - **The plate is painted on a 2D overlay**, not in the 3D scene (round 35): the engine caps its
 *     pixel ratio at 1.25, so a 104.7 CSS px quad was ~131 device px there; the overlay paints at the
 *     screen's real pixel ratio (~209 device px) with document order and `pointer-events` doing the
 *     layering. `three` is only ever `import type`d.
 *   - **Effects are their own modules** (round 66): `angerPlateFx.ts` defines `FxUnit`/frames and
 *     `mount.fx`; `angerPlateFxArc.ts` owns the arcs. The host runs one reusable frame context through
 *     two passes, `back` → plate → `front`, and a disabled unit is released, never drawn.
 *   - **Zero allocation on a visible frame**: projections write into the mount's scratch objects and
 *     the fit reads its inputs before building anything.
 *
 * Two halves on purpose: everything above the mount is pure (no DOM, no THREE, no clock) and tested in
 * plain Node by `scripts/test-local-anger-plate.mjs`; the mount projects the keyboard's top-right
 * corner, bakes once, and draws the overlay while the plate is on screen.
 *
 * Honest limitation: the layout wobble is procedural (a seeded PRNG), so two bakes of the same text are
 * pixel-identical and neither was drawn by a human. That is deliberate — it is why the glyphs read
 * cleanly at 30-odd px.
 */

import type * as THREE from 'three';

// Round 40: the default text and colours now live in `angerPlateContent.ts` (the only copy); these
// re-exports keep the plate's public surface — and every existing caller/test — unchanged.
import {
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

// Round 66: the effects are their own modules; the plate owns only the mount and the pass loop.
import { createPlateFx, type FxFrameContext, type FxUnit } from './angerPlateFx.ts';
import { ANGER_PLATE_BADGE_GAP, badgeScaleLadder, badgeShiftIntoBox, badgeTopForInkContact, plateBadgePlacement, plateComponentUnion } from './angerPlateBadge.ts';
import { angerEffectiveLevel, angerLevelShakeRamp, angerLevelShakeTier } from './angerLevel.ts';
import { ANGER_LEVEL, angerLevelChargeSec, setAngerLevelChargeSec } from './angerLevel.ts';
import type { AngerPlateRunFacts } from './angerLevel.ts';

type ThreeNamespace = typeof import('three');

/** Colours, straight out of the prototype. */
export const ANGER_PLATE_PALETTE = {
  /**
   * The outer band (round 24: a **solid** stroke, not a blurred glow).
   *
   * Round 23 painted this colour as `shadowBlur = 0.08 × size`; at the plate's real 17-odd px of ink
   * that halo is ~1.3 CSS px of Gaussian on every side of a 0.13 × size outline, so the boundary
   * stops being a boundary and becomes a gradient — the owner read it as 「模糊」 for two rounds
   * running. It is now stroked with zero blur and zero transparency, which keeps the same purple at
   * the same place but gives it an edge.
   */
  glow: '#D946EF',
  edge: ANGER_PLATE_EDGE,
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
  /** Variant 5 paints every glyph flat white. */
  fillSolid: '#FFFFFF',
} as const;

/** `ANGER_PLATE_PALETTE` with its colours widened to `string` — what a tinted palette is. */
type AngerPlatePalette = { [K in keyof typeof ANGER_PLATE_PALETTE]: string };

const TINT_PALETTES: readonly AngerPlatePalette[] = ANGER_PLATE_TINTS.map((tint) => ({
  ...ANGER_PLATE_PALETTE,
  ...tint,
}));

/** The palette of line `line` of the rotation. Any integer is accepted — it wraps — and nothing is built. */
export function platePalette(line: number): AngerPlatePalette {
  const n = TINT_PALETTES.length;
  return TINT_PALETTES[((line % n) + n) % n];
}

/**
 * Round 41: the palette of one **row**, with that row's six colours over the shared base. This is what
 * `bakeMount` paints with now — the line's own colours move with the line, so two rows that say the same
 * text in different colours are two different bakes.
 */
function platePaletteForLine(line: AngerPlateLine): AngerPlatePalette {
  return {
    ...ANGER_PLATE_PALETTE,
    fillSolid: line.fillSolid,
    edge: line.edge,
    hardEdge: line.hardEdge,
    glow: line.glow,
    extrudeFrom: line.extrudeFrom,
    extrudeTo: line.extrudeTo,
  };
}

/**
 * Style + stack. **Hiragino Sans** — the OS's own Japanese gothic, on every macOS since forever, so it
 * is one name away from being there and needs no licence, no download and no asset. Weight `900` picks
 * W8/W9, the heaviest cut the family has, which is what a line of 「極・限界突破!!」 at ~18 px of ink
 * needs; there is no separate italic, so the renderer synthesises the slant.
 *
 * **This is the whole typeface story**: change `ANGER_PLATE_FONT_FAMILY` and the stack below follows it,
 * because `plateFont()` is the only font string in the file and both the painter and the measurer call
 * it. Nothing else in here knows a font name.
 *
 * **Referenced by name only, never shipped.** No `.otf`/`.ttf` — ours or anyone's — is bundled or
 * embedded: Hiragino is part of macOS, and a commercial display face (Toppan Bunkyu Midashi Gothic was
 * evaluated in round 25 and dropped, see the header) would also be a licence violation to ship. The
 * fallbacks behind it carry the feature on any machine that resolves neither: Hiragino Kaku Gothic
 * ProN, PingFang SC, `sans-serif`.
 *
 * `plateFontFellBack` below still exists — exported, unit-tested, and deliberately **not** called from
 * the bake path — so that whoever changes the constant next gets a two-line detector instead of a
 * silent fallback. See the header for why the warning it used to print was removed.
 */
export const ANGER_PLATE_FONT_FAMILY = 'Hiragino Sans';

export const ANGER_PLATE_FONT_STACK =
  `"${ANGER_PLATE_FONT_FAMILY}", "Hiragino Kaku Gothic ProN", "PingFang SC", sans-serif`;

/** `italic 900 92px "Hiragino Sans", …` — the one font string the bake and the measure share. */
export function plateFont(size: number): string {
  return `italic 900 ${size}px ${ANGER_PLATE_FONT_STACK}`;
}

/** Round 92: the badge's own upright cut of the same face — `900`, no italic. */
export function plateBadgeFont(size: number): string {
  return `900 ${size}px ${ANGER_PLATE_FONT_STACK}`;
}

/**
 * Does `ANGER_PLATE_FONT_STACK` actually reach the family we asked for, or is the bake silently
 * running on the fallback?
 *
 * The test is the old CSS trick, and it needs no `document.fonts` support: measure the same string
 * twice, once asking for **our family alone** and once for a family that cannot exist. A missing
 * family is skipped by the cascade, so both strings resolve through the *same* default face and
 * produce **exactly equal** widths; if the target is installed, its own metrics win and the two
 * differ. (`document.fonts.check` is deliberately not used: on macOS it answers `true` for families
 * that are not there at all, which is exactly the silent fallback this probe exists to catch.)
 *
 * **Each side is one family, no fallback chain.** Prepending the sentinel to the *full* stack — the
 * obvious-looking variant — carries no signal at all: the cascade just walks past a missing family
 * to the next one in the same list, so `"<missing>", "<real>"` and `"<real>"` measure identical
 * whether or not the real family exists.
 *
 * The probe string mixes CJK and Latin (`WMwm@0`) on purpose: a Latin-only string can measure equal
 * across two faces that disagree wildly on kanji, which is the only script that matters here.
 *
 * `measure(font, text)` is the caller's 2D context, so this stays pure and unit-testable in Node.
 *
 * **Deliberately not called from `bakeMount` any more**. Round 25 wired it there to print one
 * `console.warn` per app run when Toppan was missing — which, in WKWebView, was *every* run, so the
 * warning was permanent noise describing a state the owner had already accepted. The stack leads with
 * Hiragino now and the probe is a tool, not a watchdog: call it from `bakeMount` again if the family
 * constant ever names something that is not guaranteed to exist.
 */
export const ANGER_PLATE_FONT_PROBE_TEXT = '極・限界突破!!WMwm@0';

/** The impossible family used as the control: no font does (or ever will) ship under this name. */
export const ANGER_PLATE_FONT_PROBE_SENTINEL = '__anger_plate_missing_font__';

export function plateFontFellBack(measure: (font: string, text: string) => number, size = 64): boolean {
  const real = measure(`italic 900 ${size}px "${ANGER_PLATE_FONT_FAMILY}"`, ANGER_PLATE_FONT_PROBE_TEXT);
  const sentinel = measure(
    `italic 900 ${size}px "${ANGER_PLATE_FONT_PROBE_SENTINEL}"`,
    ANGER_PLATE_FONT_PROBE_TEXT,
  );
  if (!(real > 0) || !(sentinel > 0)) return false;
  return real === sentinel;
}

export interface AngerPlateBakeParams {
  /**
   * Bake canvas, px. Two jobs at once:
   *
   *   - **width** is the typography budget: `layoutPlate` shrinks the base size until the string fits
   *     `canvasW − 2 × padFactor × size`, so round 22's looser spacing (overlap 0.05) needed 640 px
   *     to keep the fitted size at 79.30 px instead of 66.89 px;
   *   - **size** is the sampling ratio: the quad is ~235 × 73 px on the pet at `settings.scale` 1.0,
   *     so 640 × 200 is a 2.7× bake. How those texels are averaged down to screen pixels is the
   *     display copy's job (round 35, `makeCopy`; until round 34 it was `ANGER_PLATE_SAMPLING`'s).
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
  /**
   * Round 62: linear baseline rise across the string, as a fraction of each glyph's size.
   * `dy` gets `−(u − 0.5) × factor × size` (canvas y is down), so the first glyph sits low and the
   * last sits `factor × size` higher; a one-glyph string uses u = 0.5 and does not tilt.
   */
  baselineRiseFactor: number;
  /** Per-glyph rotation: ±charRotDeg, plus sin(phase/2)·charRotDeg·0.35. */
  charRotDeg: number;
  /** Whole-string lean, degrees. Negative leans right-hand-side up. */
  skewDeg: number;
  /** Outline width, as a fraction of the glyph size (0.13 ≈ **10.31 px** at the shipped Hiragino fit of
   * 79.30 px; the prototype's 21 px at 92 px thinned twice, rounds 21 and 22). */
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
   * The hard `#7C3AED` edge, as a fraction of the **glyph size**. `max(1, factor × size)` bake px,
   * stroked a hair outside the white fill and inside the `0.13 × size` dark outline.
   *
   * Round 23 used 0.012, which at that round's enlarged plate (bake 3.75 texels per CSS px) came to
   * **0.29 CSS px** — sub-pixel, i.e. a saturated *transition* rather than a step: the fill, the hard
   * edge and the navy outline all landed inside the same device pixel. Round 24 raises it to **0.040
   * × size**, which is **3.17 bake px** at the shipped 79.30 px fit:
   * with round 23's growth removed that is 0.53 CSS px / 0.66 device px, and with 4× supersampling it
   * resolves as a clean partial-coverage step
   * instead of a smear (see `ANGER_PLATE_BAKE_SIZE.supersample`).
   *
   * 0 skips the pass entirely (the guard in `drawPlate`), which is how round 22's stack is still
   * reachable from this one table.
   */
  hardEdgeFactor: number;
  /**
   * The outer `#D946EF` band's **visible thickness**, as a fraction of the glyph size (round 24).
   *
   * A band and not a width, because a stroke is centred on the glyph's edge: the dark outline is
   * `strokeWidthFactor` wide, so it already covers `strokeWidthFactor / 2` on the outside. What is
   * left of a band stroked `b + strokeWidthFactor / 2` wide is exactly `b` — so `drawPlate` strokes
   * `2 × (glowBandFactor + strokeWidthFactor / 2) × size` and the visible purple rim is
   * `glowBandFactor × size` = **0.10 × 79.30 ≈ 7.9 bake px ≈ 1.3 CSS px ≈ 1.7 device px** at the
   * owner's 0.47. One solid purple pixel and a half is what makes the letter edge read as deliberate
   * against any wallpaper; a blurred one of the same weight reads as softness.
   */
  glowBandFactor: number;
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
  // the shipped 79.30 px Hiragino fit), ringed
  // since round 24 by a solid **0.10 × size** `#D946EF` band
  // instead of round 23's 0.08 × size blur (and round 22's 0.2 × size one), and stepped by a
  // **0.040 × size** `#7C3AED` edge inside it (round 23: 0.012, sub-pixel). The extrusion count is
  // derived from the font size (5 steps in the real bake) rather than pinned at 9, the size wobble is
  // ±8 %, the baseline wave is gentle, the rotation is small, the lean is shallow and the fill is flat
  // white.
  //
  // Round 24 halves the two motions that cost the most at 17 px: the string's lean (−8° → **−4°**) and
  // the per-glyph roll (±4° → **±2°**), and halves the baseline wave (0.07 → **0.04**). Rotation and
  // shear are what make a downscale *re-sample* rather than *average*: at 6.11 texels per CSS px a
  // 4° roll displaces the glyph's corners by ~0.07 × size ≈ 5.5 bake px across the height, so the
  // horizontal and vertical stroke edges stop aligning with the texel grid over the whole glyph and
  // every one of them is interpolated from four texels instead of one. At 2° that displacement is
  // ~2.8 bake px, i.e. a fifth of a CSS px over a whole glyph. `waveFreq` stays 1.4 — the wave is
  // still there, it just travels less.
  sizeJitter: 0.08,
  smallChars: '・!ッン',
  smallFactor: 0.82,
  waveAmp: 0.04,
  waveFreq: 1.4,
  overlap: 0,
  baselineRiseFactor: 0.55,
  charRotDeg: 2,
  skewDeg: -4,
  strokeWidthFactor: 0.13,
  strokePasses: 1,
  strokeJitterFactor: 0,
  strokeWidthJitter: 0,
  extrudeStepsMin: 4,
  extrudeStepsMax: 10,
  extrudeStepFactor: 0.006,
  hardEdgeFactor: 0.04,
  glowBandFactor: 0.1,
  padFactor: 0.7,
};

/**
 * The bake-size rule (round 23). The plate is the one thing in the scene whose whole job is to be
 * *read*, so its texture is measured against the pixels the renderer actually has — device pixels,
 * not CSS pixels:
 *
 *     bakeW = ceil(oversample × devicesPerCss × displayedCssWidth)     clamped to [minW, maxW]
 *
 * `devicesPerCss` 1.25 was the scene's pixel ratio: `catEngine3d.ts` caps the whole scene at
 * `min(1.25, devicePixelRatio)`, so when the plate was a quad in that scene a CSS pixel was worth at
 * most 1.25 render pixels. **Since round 35 the plate is no longer in the scene** — it is painted by
 * its own canvas at the real `devicePixelRatio` (`ANGER_PLATE_OVERLAY`) — and the number is kept
 * as it was so the bake, and therefore the fitted type size, is byte-identical to rounds 24–34. The
 * consequence, stated plainly: at the owner's 0.47 the bake is 640 wide behind ~209 device px,
 * i.e. 3.06 texels per device pixel; a plate wider than ~171 CSS px gets 1.875, because the bake
 * rule still counts 1.25 where the screen has 2. `oversample` is what the owner asked for at the
 * time: three texels per device pixel.
 *
 * `minW` 640 is round 22's proven canvas (below that the fit loop starts shrinking the type, and
 * `baseSizeMin` eventually clips it); `maxW` 1600 is the memory ceiling — 1600 × 500 RGBA is 3.2 MB,
 * which is a lot of texture for one shout but still trivial next to the scene.
 *
 * Round 24 adds `supersample` to the same table: the texture keeps this rule, and the *painting* is
 * done on a `supersample ×` canvas that is then filtered down to it. The two are independent — the
 * texture is sized against the device pixels the quad will be drawn into, the supersample is how many
 * samples per texel the painter gets to average before that.
 */
export const ANGER_PLATE_BAKE_SIZE = {
  devicesPerCss: 1.25,
  oversample: 3,
  /**
   * Internal drawing multiplier (round 24). The bake is painted at `supersample × canvasW` and then
   * box-filtered down to `canvasW` with `drawImage` + `imageSmoothingQuality: 'high'`.
   *
   * Why: at the owner's 0.47 the texture is already 6.11 texels per CSS px, so there are plenty of
   * *texels* — but every texel gets squashed into 1.25-device-px quad pixels, and each of those is
   * then sampled bilinearly by the GPU. Painting at 4× and averaging down turns the GPU's bilinear
   * guess into a real area average: the outline's edge lands on 4 sub-texels that are then summed, so
   * a 0.52-CSS-px hard edge survives the reduction at the right *weight* instead of being softened by
   * the filter. It is one extra canvas per bake, i.e. milliseconds (measured in WKWebView, round 34:
   * 9–10 ms at 640 × 200, 12–13 ms at ~880 wide). 4 is the shipped value; 3 is the
   * fallback if a slow machine ever measures > 300 ms (the bake happens once per mount).
   *
   * Capped by `maxDrawW` below: four times a 1600-px texture is 51 MB of RGBA, which is too much to
   * allocate for one shout, so a bake that wide drops to whatever whole multiple still fits.
   */
  supersample: 4,
  /**
   * Ceiling for the **drawing** canvas, px (round 24). The texture's own ceiling is `maxW` 1600; this
   * bounds the transient canvas the supersample allocates: 4096 wide × 1280 tall RGBA is 21 MB, which
   * is the most this file is willing to hold for a frame. At the owner's 0.47 the drawing canvas is
   * 2560 × 800 (8.2 MB); at `settings.scale` 1.0 it is 3524 × 1100 (15.5 MB).
   */
  maxDrawW: 4096,
  minW: 640,
  maxW: 1600,
} as const;

/**
 * How the quad **reads** the bake (round 33). Independent of how it is painted: nothing above changes.
 *
 * The bake is a 640-texel-wide picture of a quad that is only ~131 device px wide at the owner's
 * `settings.scale` 0.47 — 4.89 texels per screen pixel, i.e. ~24 texels behind every pixel — and until
 * now the GPU chose 4 of them (bilinear, no mip chain). Thin details then land on whatever those 4
 * happen to be: the 0.65-device-px hard edge and the 1.6-device-px outline break into irregular
 * light and dark steps, and because the plate jitters, breathes and rolls every frame, the sampling
 * grid slides over them and the edges crawl. The painter's 4× box filter cannot help — it averages
 * *before* the texture exists, and the GPU still throws 24 texels into 4.
 */
export const ANGER_PLATE_OVERLAY = {
  /**
   * The engine's own canvas, by `id`, in the order they are looked up: the pet window's and the OBS
   * overlay's. The first one that is in the document is the plate's host.
   *
   * Looked up again on every visible frame, never cached: `main.ts` replaces `#pet-canvas-3d` with a
   * brand-new element when it switches between the 2D and the 3D pet, so a reference kept from an
   * earlier frame would point at a canvas that is no longer on screen. Without one of these — plain
   * Node, the wardrobe's offscreen thumbnail engine — there is no plate: nothing is baked and
   * `stepAngerPlate` answers `0`.
   */
  hostIds: ['pet-canvas-3d', 'obs-canvas-3d'] as const,
  /** Above the pet canvas (2), below the guest canvas (4) and every other HUD canvas (11+). */
  zIndex: 3,
  /**
   * Backing pixels per device pixel of the **display copy** (see `makeCopy`). 2, so that the copy
   * is never the coarsest link when the plate breathes (its scale moves a little every frame) and
   * the entrance rolls it: the per-frame draw is then always a slight *downscale* of a picture that
   * was filtered once with `imageSmoothingQuality: 'high'`, instead of a 3× downscale of the bake
   * re-filtered by the browser on every frame — which, on a GPU-backed canvas, is plain bilinear and
   * makes a hard 1-px outline shimmer as the sampling grid slides over it. Clamped to the bake's own
   * width: when the bake is already finer than this, it is drawn directly.
   */
  oversample: 2,
  /**
   * A wider display copy is made only when the plate has grown past `copySlack` × the width the
   * current one was filtered for — the same 1.2 the bake keeps (`plateBakeStale`), so a window drag
   * cannot rebuild it on every pixel.
   */
  copySlack: 1.2,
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
  const canvasW = plateBakeWidth(displayCssWidth, size);
  const canvasH = Math.round(canvasW * (params.canvasH / params.canvasW));
  return { canvasW, canvasH };
}

/**
 * Just the texture width from `plateBakeSize`'s rule — the number `plateBakeStale` needs every visible
 * frame, as a **number** instead of a `{ canvasW, canvasH }` pair.
 *
 * It exists only so the staleness check allocates nothing: a visible plate already reuses its rects,
 * quads and corner vectors, and returning an object here was the last literal left on the per-frame
 * path. `plateBakeSize` is `plateBakeWidth` plus the height derived from the reference canvas's shape,
 * so the two cannot disagree about what the width is.
 */
export function plateBakeWidth(
  displayCssWidth: number,
  size = ANGER_PLATE_BAKE_SIZE,
): number {
  const css = Number.isFinite(displayCssWidth) ? Math.max(0, displayCssWidth) : 0;
  const wanted = Math.ceil(size.oversample * size.devicesPerCss * css);
  return Math.min(size.maxW, Math.max(size.minW, wanted));
}

/** A whole bake, planned before anything is allocated: the texture it ends up as, and the canvas it is painted on. */
interface PlateBakePlan {
  /** The texture's width and height — what the quad samples. */
  canvasW: number;
  canvasH: number;
  /** The canvas `drawPlate` actually receives: `supersample ×` the texture. */
  drawW: number;
  drawH: number;
  supersample: number;
}

/**
 * `plateBakeSize` plus the supersampling factor — one place that knows both, so the mount, the tests
 * and the report cannot disagree about what "4×" means.
 *
 * The *texture* is always `plateBakeSize`'s answer (round 23's device-pixel rule, unchanged), and the
 * drawing canvas is a whole multiple of it — the table's `supersample`, or less when `maxDrawW` says
 * the transient canvas would get too big. The shape is preserved exactly because the multiplier is an
 * integer on both axes: `drawW / drawH === canvasW / canvasH`.
 */
export function plateBakePlan(
  displayCssWidth: number,
  size = ANGER_PLATE_BAKE_SIZE,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
): PlateBakePlan {
  const { canvasW, canvasH } = plateBakeSize(displayCssWidth, size, params);
  // Never allocate more than `maxDrawW` of drawing canvas; below that the multiplier is the table's.
  const room = Math.floor(size.maxDrawW / Math.max(1, canvasW));
  const supersample = Math.max(1, Math.min(Math.round(size.supersample), room));
  return { canvasW, canvasH, drawW: canvasW * supersample, drawH: canvasH * supersample, supersample };
}

/** Where the plate hangs and how big it is, in screen terms. */
export const ANGER_PLATE_POLICY = {
  /** Base plate width in CSS px = widthVsViewportHeight × the window's CSS height. */
  widthVsViewportHeight: 0.53386,
  /** The plate's TOP edge sits upFactor × the keyboard's projected width above the keyboard's top edge. */
  upFactor: 0.28,
  /** Gap past the keyboard's right edge, in NDC (≈1 px on the 420 px pet window). */
  rightMarginNdc: 0.005,
  /** Nothing may cross this NDC bound, so the plate is always fully on screen. */
  viewportInset: 0.99,
  /**
   * Camera-local distance in front of the camera at which `plateLocalQuad` measures the plate. Until
   * round 35 the plate hung there, as a quad in the scene; since then it is painted on its own
   * canvas and this is only the unit the projection tests (`scripts/test-local-anger-plate.mjs`)
   * measure the on-screen size in.
   */
  distance: 1.2,
  // The round-23 on-screen size floor and its width cap were removed on 2026-12-13 (owner
  // decision): the shipped policy never enabled them, so plateFitScale/plateFitRect are gone too.
  /**
   * How far the plate's ink may rise **above the keyboard's top edge**, as a fraction of the
   * keyboard's projected width — the cat's lower eyelid, expressed as a number this file can check
   * without a reference to the cat.
   *
   * Measured at the owner's window (420 × 440, engine's default camera, both layouts, `settings.scale`
   * 1.0 and 0.47) the eyelid sits **0.369 … 0.468** of the keyboard's width above that edge, in the
   * same NDC units `plateNdcRect` works in (the tightest is the 108 % layout at `scale` 1.0; the
   * 65 % layout at 0.47 is the loosest). Both numbers are projections of the same camera, so the
   * ratio survives a window resize, a layout switch and a `settings.scale` change — only the aspect
   * ratio sliding the keyboard's width in NDC changes it, which is why the budget is a ratio and not
   * a pixel value.
   *
   * **0.36 rather than 0.369**: it leaves ~9 px of air at the tightest measured regime, which is what
   * absorbs the difference between the discrete worst frame `plateScaleFit` measures and the
   * continuous worst frame (the scan steps 10 ms apart). The plate's own size at 1.0 uses 0.278 of
   * it, so the whole margin is spent on the owner's size slider, not on the shipped look.
   */
  eyelidClearanceVsKeyboardWidth: 0.36,
  /**
   * No step for this long while visible → hide. Privacy / sleep / being scruffed stop the driver
   * inside `catEngine3d`, and this is the backstop that takes the plate off screen instead of
   * leaving it frozen. 400 ms is ~24 frames at 60 Hz: long enough to ride out a compile hitch,
   * short enough to vanish before the privacy paws finish closing. Since round 35 (no scene to
   * render, so no render hook) it is a timer — see `armStale`.
   */
  staleMs: 400,
};

/**
 * One plate's lifetime: pop in → hold → fade out, plus the two entrance motions.
 *
 * Round 21 took the hold from 1.4 s to 3.0 s (the plate used to blink past before the owner could
 * read it) and gave the entrance its punch back. Round 22 turns that punch up: the pop overshoots
 * to **1.20** over **220 ms**, the positional + roll jitter travels ~1.8× as far and lasts 0.60 s
 * instead of 0.45 s, and the hold keeps its light breath. Only `sprite.position / sprite.scale /
 * sprite.rotation` move; nothing is re-baked per frame.
 *
 * Total lifetime is now pop 220 + hold 3000 + fade 260 = **3480 ms**; the hold and the fade are
 * untouched (round 21's 180 + 3000 + 260 = 3440 only had the shorter 180 ms pop).
 *
 * Round `local/5.2.4-27` makes three of these numbers selectable from the menu (the owner's
 * 「强度」 row): `popPeak`, `shakeFactor` and `shakeRotDeg`. The table below stays **medium**, which
 * is byte-identical to round 22's look, and `ANGER_PLATE_SHAKE_TIERS` holds the two other tiers as
 * copies of it. Nothing else in the lifetime moves with the tier — not the glyphs, not the three
 * durations — because the owner asked for 「只改抖动与过冲幅度」.
 */
export interface AngerPlateTiming {
  popMs: number;
  holdMs: number;
  fadeMs: number;
  popFrom: number;
  /** The entrance's overshoot, 1.20 at the shipped (medium) tier. */
  popPeak: number;
  shakeMs: number;
  shakeFactor: number;
  shakeRotDeg: number;
  breathAmp: number;
  breathHz: number;
}

export const ANGER_PLATE_TIMING: AngerPlateTiming = {
  /** Pop in: 0.62 → 1.20 → 1.00, the whole overshoot inside these 220 ms. */
  popMs: 220,
  /**
   * Hold. 3.0 s is long enough to read 「極・限界突破!!」 at 30-odd px, and it is the **default** since
   * round 29 — the menu's 「持续」 row can make it 2.0 or 5.0 instead (`ANGER_PLATE_HOLD_RANGE`), which
   * moves only this field of only this run's table. The pop and the fade never move: they are feel,
   * not duration, so the three lifetimes are 2.48 / 3.48 / 5.48 s.
   */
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
// The menu's three settings (round 27)
// ---------------------------------------------------------------------------------------------

/** The size slider's domain: a **relative** multiplier, 1.0 = the plate as it is without this
 * setting (i.e. whatever the keyboard's projection makes it at the owner's `settings.scale`).
 *
 * Relative and not absolute on purpose: the absolute size already follows `settings.scale`, the
 * window size and the keyboard layout every frame, so an absolute number in `settings.json` would
 * mean something different on the next window resize. This one means the same thing everywhere.
 */
export const ANGER_PLATE_SCALE_RANGE = { min: 0.8, max: 1.4, step: 0.05 } as const;

/**
 * The hold's domain — the 「持续」 row's three tiers, in **seconds of hold only**.
 *
 * This is the one place in the plate's settings where the number is not the whole story: the plate's
 * lifetime is `popMs + holdMs + fadeMs`, the pop (220 ms) and the fade (260 ms) are hand feel rather
 * than duration and stay put, so the three tiers are lifetimes of **2.48 / 3.48 / 5.48 s** while the
 * menu shows **2 / 3 / 5 s**. Every string that surfaces this setting says both (`angerPlateHint`),
 * and every test asserts the total, not just the middle segment.
 *
 * `min`/`max` are the ends of the row (not a free slider): `default` is the shipped 3.0, i.e. rounds
 * 21–28 exactly.
 */
export const ANGER_PLATE_HOLD_RANGE = {
  min: 2,
  max: 5,
  default: 3,
  /** The row's three buttons, in order. `angerPlateHoldSecs()` is this list, clamped. */
  tiers: [2, 3, 5] as const,
} as const;

/**
 * The three intensity tiers. **Index 1 is `ANGER_PLATE_TIMING` itself**, so 「中」 is exactly the
 * look rounds 22–26 shipped and there is no second copy of those numbers to drift.
 *
 * A tier moves three numbers and nothing else:
 *
 *   - `shakeFactor` × the keyboard's projected width — the entrance's travel;
 *   - `shakeRotDeg` — the entrance's roll;
 *   - `popPeak` — the overshoot the pop reaches at 70 % of `popMs`.
 *
 * The glyphs, the outline, the extrusion, the 220 + 3000 + 260 ms lifetime and the breathing are
 * the same at all three, which is what the owner asked for (「只改抖动与过冲幅度，不动字号、不动生命
 * 周期」). Multiplied against the shipped `shakeFactor` these are ×0.5 / ×1 / ×1.55 and against the
 * shipped `shakeRotDeg` ×0.51 / ×1 / ×1.43.
 *
 * The high tier is the one that can push the ink out of the window: `plateScaleFit` measures the
 * **peak frame** of whichever tier is active, so raising the tier also tightens the size clamp.
 */
export const ANGER_PLATE_SHAKE_TIERS: readonly AngerPlateTiming[] = [
  // 低 — half the travel, a shallower pop.
  { ...ANGER_PLATE_TIMING, shakeFactor: 0.011, shakeRotDeg: 1.8, popPeak: 1.12 },
  // 中 — the shipped look (rounds 22–26).
  ANGER_PLATE_TIMING,
  // 高 — the most violent entrance; the clamp measures this one's peak frame.
  { ...ANGER_PLATE_TIMING, shakeFactor: 0.034, shakeRotDeg: 5, popPeak: 1.28 },
];

/** The tier index for a raw setting: anything that is not 0…2 (including `NaN`) means 「中」. */
export function clampAngerPlateShake(raw: unknown): number {
  const n = Math.round(Number(raw));
  return Number.isInteger(n) && n >= 0 && n <= 2 ? n : 1;
}

/** The timing table for a tier. `angerPlateTiming()` with no argument answers 「中」 at the shipped 3 s
 * hold.
 *
 * The hold is the one number the menu can change, and it is **not** free: it is one of
 * `ANGER_PLATE_HOLD_RANGE.tiers` (2 / 3 / 5 s), which is why this takes the raw setting and snaps it.
 * Every (tier, hold) pair is precomputed once at module load, so a per-frame lookup still allocates
 * nothing — and the default-hold entry **is** the tier's own object, so 「中」 at 3 s stays identical
 * (`===`) to `ANGER_PLATE_TIMING` and cannot drift from rounds 22–28.
 */
export function angerPlateTiming(
  tier: number = 1,
  holdSec: number = ANGER_PLATE_HOLD_RANGE.default,
): AngerPlateTiming {
  const shake = clampAngerPlateShake(tier);
  const hold = clampAngerPlateHoldSec(holdSec);
  const holdIndex = ANGER_PLATE_HOLD_RANGE.tiers.findIndex((tier_) => tier_ === hold);
  return ANGER_PLATE_HOLD_TIMINGS[shake][Math.max(0, holdIndex)];
}

/** Plain copy for the two non-default holds; the default tier object is passed through as-is. */
function holdTiming(timing: AngerPlateTiming, holdSec: number): AngerPlateTiming {
  if (holdSec === ANGER_PLATE_HOLD_RANGE.default) return timing;
  return { ...timing, holdMs: Math.round(holdSec * 1000) };
}

/**
 * `[tier][holdIndex]` — three tiers × three holds, built once. No allocation on the frame path, and
 * `ANGER_PLATE_HOLD_TIMINGS[1][1] === ANGER_PLATE_TIMING`.
 */
export const ANGER_PLATE_HOLD_TIMINGS: readonly (readonly AngerPlateTiming[])[] =
  ANGER_PLATE_SHAKE_TIERS.map((timing) =>
    ANGER_PLATE_HOLD_RANGE.tiers.map((holdSec) => holdTiming(timing, holdSec)),
  );

/**
 * Snap a stored hold (seconds) onto the three tiers the menu can express.
 *
 * Same rule as the Rust side (`normalize_anger_plate_hold_sec`), and for the same reason — the only
 * way a value this function sees is not already a tier is a hand-edited `settings.json` or a stale
 * payload:
 *
 *   - **inside** 2…5 but not a tier (4.2, 2.5) → the nearest tier, because the intent was a duration
 *     in the row's range and the row can only say 2 / 3 / 5;
 *   - **outside** it, or not a number at all (`null`, `"3"`, `NaN`, `Infinity`) → the **default 3.0**,
 *     never the nearest edge: 1 or 9 in that file is a typo, and pretending it meant 「the shortest」
 *     or 「the longest」 would give a stray digit a meaning it never had.
 *
 * `null` is reachable in practice: the OBS overlay and a stale `kuro-settings` payload are both plain
 * JSON objects, and the menu writes `angerPlateHoldSec` into the same file the owner may hand-edit.
 */
export function clampAngerPlateHoldSec(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : raw == null ? Number.NaN : Number(raw);
  const { min, max, tiers } = ANGER_PLATE_HOLD_RANGE;
  if (!Number.isFinite(n) || n < min || n > max) return ANGER_PLATE_HOLD_RANGE.default;
  let best: number = tiers[0];
  let bestGap = Math.abs(n - best);
  for (const tier of tiers) {
    const gap = Math.abs(n - tier);
    if (gap < bestGap) {
      best = tier;
      bestGap = gap;
    }
  }
  return best;
}

/** The row's three buttons in seconds — what `menu.html` ships and what the tests pin. */
export function angerPlateHoldSecs(): readonly number[] {
  return ANGER_PLATE_HOLD_RANGE.tiers;
}

/**
 * Clamp a size multiplier into the slider's domain, rounded to the slider's own 0.05 grid so a
 * value that made the round trip through `settings.json` cannot come back as `1.2000000000000002`.
 *
 * Clamping (rather than rejecting) is deliberate: the only way a value outside 0.8…1.4 reaches
 * this function is a hand-edited `settings.json`, and a plate at 3× is not what that typo meant.
 */
export function clampAngerPlateScale(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 1;
  const clamped = Math.min(ANGER_PLATE_SCALE_RANGE.max, Math.max(ANGER_PLATE_SCALE_RANGE.min, n));
  return Math.round(clamped * 100) / 100;
}

/**
 * Round 66: the position offsets' domain, in **keyboard-projected-width** units: 1.0 = one keyboard
 * width, x positive right, y positive down. ±0.50 is what the menu can express; the window may still
 * pull the effective offset back (see `applyAngerPlateOffset`), and that effective value is never
 * written back.
 */
export const ANGER_PLATE_OFFSET_RANGE = { min: -0.5, max: 0.5, step: 0.01 } as const;

/** Anything non-numeric is the shipped 0; otherwise ±0.50 snapped to the 0.01 grid. */
export function clampAngerPlateOffset(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.min(ANGER_PLATE_OFFSET_RANGE.max, Math.max(ANGER_PLATE_OFFSET_RANGE.min, n));
  return Math.round(clamped * 100) / 100;
}

/** The settings the plate reads, in the frontend's own units. */
export interface AngerPlateSettings {
  /**
   * `false` = no mount is created, no warm-up is queued, nothing is baked and nothing is projected: the
   * feature costs nothing but this branch. (A mount baked while the plate was on keeps its invisible
   * mesh, as it keeps it between two outbursts.)
   */
  enabled: boolean;
  /** Relative size multiplier, 0.8…1.4 (`ANGER_PLATE_SCALE_RANGE`). */
  scale: number;
  /** Intensity tier: 0 = 低, 1 = 中 (shipped), 2 = 高. */
  shake: number;
  /**
   * How long the plate **stays** up, in seconds of hold: 2 / 3 / 5 (`ANGER_PLATE_HOLD_RANGE`), 3 =
   * the shipped look. The lifetime is this plus the fixed 220 ms pop and 260 ms fade, i.e.
   * 2.48 / 3.48 / 5.48 s — see `ANGER_PLATE_HOLD_RANGE`.
   */
  hold: number;
  /**
   * Round 65: the edge-leak arcs. Default **on**; off means the overlay paints the plate alone — no
   * bake, revision or visibility change follows from it (only the fx list skips it).
   */
  arcs: boolean;
  /** Round 66: placement offset in keyboard-width units, x right / y down, ±0.50 (±50 % KW). */
  offsetX: number;
  offsetY: number;
  /**
   * Round 78: let the live anger level set the intensity, capped by the manual 「强度」 + 1
   * (manual low→LV1, mid→LV2, high→LV3). Default on; off fixes the manual tier's level.
   */
  followAnger: boolean;
  /**
   * Round 85: the left-middle `Lv.n` badge. Default **on**; off = 0 badge bake / 0 badge warm-up /
   * 0 badge canvas, while the level keeps ticking for the arcs exactly as before.
   */
  levelBadge: boolean;
}

/** What an older `settings.json` (no `angerPlate*` keys) has to behave like. */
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

/**
 * Turn whatever arrived on the `kuro-settings` event (or nothing at all) into usable settings.
 *
 * The wire names are the camelCase ones `AppSettings` serializes (`angerPlateEnabled` /
 * `angerPlateScale` / `angerPlateShake` / `angerPlateHoldSec`); a missing or non-boolean `enabled`
 * means **on**, which is what keeps an old `settings.json` — and the OBS overlay's own, narrower
 * settings object — working.
 */
export function normalizeAngerPlateSettings(
  raw?: {
    angerPlateEnabled?: unknown;
    angerPlateScale?: unknown;
    angerPlateShake?: unknown;
    angerPlateHoldSec?: unknown;
    angerPlateArcsEnabled?: unknown;
    angerPlateOffsetX?: unknown;
    angerPlateOffsetY?: unknown;
    angerPlateFollowAnger?: unknown;
    angerPlateLevelBadge?: unknown;
  } | null,
): AngerPlateSettings {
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

let activeSettings: AngerPlateSettings = { ...ANGER_PLATE_DEFAULT_SETTINGS };

/**
 * Round 41: the owner's per-locale content overrides, as the `kuro-settings` payload carries them.
 * Only the locales in `linesByLocale` are overrides; the rest resolve through
 * `angerPlateContent.ts`'s defaults.
 */
export interface AngerPlateContentSettings {
  version: number;
  linesByLocale: Record<string, readonly AngerPlateLine[]>;
}

const EMPTY_CONTENT: AngerPlateContentSettings = { version: 1, linesByLocale: {} };

function contentString(raw: unknown, key: string): string {
  if (!raw || typeof raw !== 'object') return '';
  const value = (raw as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

/**
 * Defensive: a hand-edited payload never throws. Invalid rows are kept (with whatever text/colours
 * they carry) so `resolveAngerPlateLines` can reject or repair them by position.
 */
export function normalizeAngerPlateContent(raw: unknown): AngerPlateContentSettings {
  if (!raw || typeof raw !== 'object') return { version: 1, linesByLocale: {} };
  const obj = raw as Record<string, unknown>;
  const version = Number.isFinite(Number(obj.version)) ? Math.max(0, Math.trunc(Number(obj.version))) : 1;
  const linesByLocale: Record<string, AngerPlateLine[]> = {};
  const map = obj.linesByLocale;
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    for (const [locale, rows] of Object.entries(map as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      linesByLocale[locale] = rows.map((row) => ({
        text: contentString(row, 'text'),
        fillSolid: contentString(row, 'fillSolid'),
        edge: contentString(row, 'edge'),
        hardEdge: contentString(row, 'hardEdge'),
        glow: contentString(row, 'glow'),
        extrudeFrom: contentString(row, 'extrudeFrom'),
        extrudeTo: contentString(row, 'extrudeTo'),
      }));
    }
  }
  return { version, linesByLocale };
}

let activeContent: AngerPlateContentSettings = EMPTY_CONTENT;
let activeContentSignature = JSON.stringify(EMPTY_CONTENT);

/**
 * Monotonic generation of the content block (round 41). It bumps only when the **canonical content**
 * changes — saving the same rows again, or changing `enabled`/`scale`/`shake`/`hold`, does not clear
 * a pool. Those four keep their own paths: `plateBakeStale` handles the size, the switch has its
 * branch, and the clock reads shake/hold, so bumping here would only re-bake text nobody changed (and
 * would contradict the locked "a settings change does not re-bake" test).
 */
let contentRevision = 0;

/** The normalized content overrides in force. Read-only; change them through `setAngerPlateSettings`. */
export function angerPlateContent(): AngerPlateContentSettings {
  return activeContent;
}

/** The current content generation — for tests and for anything that wants to cache by it. */
export function angerPlateContentRevision(): number {
  return contentRevision;
}

/**
 * Apply a settings snapshot (partial or not) to the plate. Called from `angerPlateWiring.ts` on
 * every `kuro-settings` event and once at startup, in both windows that own a 3D scene — the pet
 * and the OBS overlay each have their own JS context, so each has to be told.
 */
export function setAngerPlateSettings(
  raw?: {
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
  } | null,
): AngerPlateSettings {
  const nextContent = normalizeAngerPlateContent(raw?.angerPlateContent);
  const signature = JSON.stringify(nextContent);
  if (signature !== activeContentSignature) {
    activeContentSignature = signature;
    activeContent = nextContent;
    contentRevision += 1;
    rowsCache = null;
  }
  activeSettings = normalizeAngerPlateSettings(raw);
  // Round 94: 「蓄力时长」 T is the LV1 threshold, the stop residual and the LV0 rate divisor.
  setAngerLevelChargeSec(activeSettings.hold);
  return activeSettings;
}

/** The settings `stepAngerPlate` is using. Read-only: change them through `setAngerPlateSettings`. */
export function angerPlateSettings(): AngerPlateSettings {
  return activeSettings;
}

/**
 * Who is told what the size slider **actually got** (round 33), and the last answer they were told.
 *
 * `plateScaleFit` measures `clamped` on every visible frame, but until round 33 nothing read it: the
 * owner's window tops out near 1.25× while the slider goes to 1.4×, so dragging past that moved the
 * thumb and changed nothing on screen — a dead stretch of slider with no way to know. The number is
 * only ever known here, inside the pet window's engine context, while a plate is visible; the menu
 * is a separate window, so `angerPlateWiring.ts` relays this callback as a Tauri event.
 *
 * The listener is called on the first visible frame of every outburst — a hidden plate invalidates the
 * previous answer, so a menu opened later hears it on the next outburst — and on any later frame where
 * the answer changed, e.g. a resize or a new slider value while the plate is up. It receives the
 * module's own scratch object, valid only until the next call: read the three numbers, do not keep the
 * object. With no listener registered the check is one null test per visible frame.
 */
let fitListener: ((fit: PlateScaleFit) => void) | null = null;
const REPORTED_FIT: PlateScaleFit = {
  scale: 1,
  requested: 1,
  clamped: false,
  shiftX: 0,
  shiftY: 0,
  offsetX: 0,
  offsetY: 0,
  effectiveOffsetX: 0,
  effectiveOffsetY: 0,
  offsetClamped: false,
};

/** Registers (or, with `null`, drops) the fit listener. The next visible frame reports unconditionally. */
export function onAngerPlateFit(listener: ((fit: PlateScaleFit) => void) | null): void {
  fitListener = listener;
  // `NaN` differs from every number, so a listener attached mid-life is not left waiting for a change.
  REPORTED_FIT.requested = NaN;
}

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
 * 「極・限界突破!!」 to **79.30 px** on the 640-px canvas (round 24's and round 26's measurement), so the
 * formula gives 4.76 → **5** steps here (6 for the test's
 * arithmetic stub, which fits to ~92 px); the clamp only bites at the extremes (a tiny bake keeps 4 so
 * the shadow is still a shadow, a huge one stops at 10 so it cannot grow a long tail).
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
function mulberry32(seed: number): () => number {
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
      // Round 62: the baseline climbs left→right. `dy` is canvas-down, so subtract the rise.
      const u = chars.length > 1 ? i / (chars.length - 1) : 0.5;
      const rise = (u - 0.5) * params.baselineRiseFactor * size;
      const dy =
        Math.sin(phase) * size * params.waveAmp * 0.5 +
        Math.cos(phase * 0.62 + 1.1) * size * params.waveAmp * 0.22 -
        rise;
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
 * The narrowest an outline is ever allowed to be, in **bake px**.
 *
 * `strokeWidthFactor × size` is 0.13 × 79.30 = 10.31 bake px at the shipped fit, so this floor is inert
 * there — it exists for the small end: `baseSizeMin` 34 would put the outline at 4.4 px, and a 1-px
 * `lineWidth` at a hand-made tiny bake would vanish into the fill.
 *
 * **One constant, two readers.** `measureInk` (what the layout reserves) and `drawPlate` (what actually
 * paints) both need the same number: if they drifted, the ink box the placement reasons about would be
 * narrower or wider than the ink on screen and the plate would either clip its rim or float in its
 * padding. That is why this is not a literal in either place.
 */
const ANGER_PLATE_MIN_STROKE_PX = 1.1;

/**
 * Union of every glyph's painted ink after its own rotation and the string's lean: the em box grown
 * by half the outline (a stroked glyph is `strokeWidth` wider on every side) plus the extrusion's
 * reach down-right — `extrudeSteps × extrudeStepFactor`, which round 21 derives from the fitted base
 * size instead of pinning at 9. The outer band is deliberately left out (as the glow was before it):
 * it sits entirely inside `padFactor × baseSize` of transparent canvas padding, and counting it here
 * would make 「the ink」 mean 「the ink plus its rim」 and shrink the type for no visible gain.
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
    const halfStroke = Math.max(ANGER_PLATE_MIN_STROKE_PX, params.strokeWidthFactor * g.size) / 2;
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
 * Paint the plate. Round 24's layer order per glyph, and it matters:
 *
 *     extrusion → solid #D946EF band → dark outline → hard #7C3AED edge → flat white fill
 *     (→ white highlight, in `gradient` mode only: see step 6)
 *
 * so the boundary a pixel travels is 「白 → #7C3AED → #1B0833 → #D946EF」: three *hard* steps on the way
 * out, and then nothing. Round 23 had the same four colours but painted the outermost one as a
 * `shadowBlur = 0.08 × size` halo, and round 22 as 0.2 with two passes — both of which turn the last
 * step into a ramp, which at 17-odd px of ink reads as 「糊」. A band with `shadowBlur: 0` costs nothing
 * and survives 6:1 downscaling; a Gaussian loses to it at every size.
 *
 * The band is stroked with `2 × (glowBandFactor + strokeWidthFactor / 2) × size` so that the part
 * sticking out past the dark outline is exactly `glowBandFactor × size` (a stroke is centred on the
 * glyph's edge, so half of the dark outline already covers half of the band's inward half).
 *
 * Variant 5 dropped the two extra outline passes and their per-pass jitter, so the outline loop below
 * has no random branch at all in the shipped configuration (`strokeJitterFactor: 0`); the jittered
 * path is kept so the numbers stay in one table rather than in a branch away from them.
 */
export function drawPlate(
  ctx: PlatePaintContext,
  layout: PlateLayout,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  palette: AngerPlatePalette = ANGER_PLATE_PALETTE,
  seed: number = layout.seed ^ 0x9e3779b9,
  /** Round 92: the font string per size; the badge passes its upright `plateBadgeFont`. */
  fontFor: (size: number) => string = plateFont,
): void {
  const rnd = mulberry32(seed);
  const skewTan = Math.tan((layout.skewDeg * Math.PI) / 180);
  // The step count is the layout's (derived from the fitted base size), not a constant.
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

    // 1) extrusion — `steps` copies drifting down-right, dark plum into mid purple. Painted first:
    //    everything below is the glyph's own edge and has to sit on top of the shadow.
    for (let i = steps; i >= 1; i -= 1) {
      const t = i / steps;
      const colour = mixHex(palette.extrudeFrom, palette.extrudeTo, 1 - t);
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = colour;
      ctx.fillStyle = colour;
      ctx.strokeText(g.ch, i * step, i * step);
      ctx.fillText(g.ch, i * step, i * step);
    }

    // 2) the outer band — one solid, unblurred stroke. The blur, the second dark band and their
    //    legacy variants were removed on 2026-12-13 (owner decision); the rim is the whole story.
    if (params.glowBandFactor > 0) {
      const bandHalf = params.glowBandFactor + params.strokeWidthFactor / 2;
      ctx.lineWidth = Math.max(1, 2 * bandHalf * size);
      ctx.strokeStyle = palette.glow;
      ctx.strokeText(g.ch, 0, 0);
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

    // 4) the hard purple edge: a saturated step stroked *inside* the navy outline and *outside* the
    //    white fill, so the fill's own edge meets a colour before it meets the dark ring. Drawn after
    //    the outline (it has to cover the outline's inner half) and before the fill (which covers its
    //    inner half). `hardEdgeFactor: 0` skips it, which is how round 22's stack is still reachable
    //    from this table.
    if (params.hardEdgeFactor > 0) {
      ctx.lineWidth = Math.max(1, params.hardEdgeFactor * size);
      ctx.strokeStyle = palette.hardEdge;
      ctx.strokeText(g.ch, 0, 0);
    }

    // 5) the fill: flat white for variant 5. The gradient and the white highlight that went with it
    //    were removed on 2026-12-13 (owner decision); `drawPlate` touches neither gradients nor
    //    `shadowBlur` any more.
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
function createPlatePhase(): PlatePhase {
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
 * The entrance jitter's envelope: 1 at the first frame, `(1 − t)²` down to 0 at `shakeMs`, then 0 for
 * the rest of the plate's life.
 *
 * Squared since round 33 (it was a straight line): a linear decay still shakes at half amplitude
 * 300 ms in and a tenth at 540 ms, so three quarters of the window was a faint, tired tremor — what
 * reads as bad tracking rather than temper. The square spends the same 600 ms the way an impact does:
 * full strength at the hit, a quarter at 300 ms, gone from perception well before 0.60 s. It is still
 * monotonically decaying to exactly 0 (the unit test asserts both), and never negative.
 *
 * (Not an exponential: that leaves a wobble on screen long after the eye stopped seeing it as a
 * shiver, and it never reaches a hard 0.)
 */
export function plateShakeEnvelope(ageSec: number, timing = ANGER_PLATE_TIMING): number {
  const ms = ageSec * 1000;
  if (!(ms >= 0) || ms >= timing.shakeMs) return 0;
  const linear = 1 - ms / timing.shakeMs;
  return linear * linear;
}

/**
 * The impact rattle (round 33): the first `ms` of the shiver are part sine, part **noise**.
 *
 * Rounds 22–32 shook along three pure sines (12.5 / 9.5 / 7.5 Hz), which is a wobble — smooth,
 * periodic, the same on every frame of every outburst, and at its *calmest* on the one frame that
 * should hit hardest (every sine starts at zero). A plate that has just been slapped is not hit by a
 * wobble; it rattles. So for a tenth of a second each axis is `(1 − b) × sine + b × noise`, where `b`
 * falls from `weight` to 0 — the rattle is the whole blow at the first frame and is gone by `ms`,
 * leaving exactly the round-22 shiver for the remaining 500 ms.
 *
 * The "noise" is a pure function of age — a hash of the time cell, smooth-stepped between cells — so
 * `platePhase` stays deterministic (no `Math.random`), allocates nothing, and a test can assert the
 * same frame twice. At `cellsPerSec` 45 a new random target every 22 ms is, at 60 fps, a different
 * offset on every frame: what a hand-held camera calls a shake.
 */
export const ANGER_PLATE_SHAKE_BURST = { ms: 100, weight: 0.6, cellsPerSec: 45 } as const;

/**
 * Round 101: the level-up punch (only LV1→LV2 and LV2→LV3 — LV0→LV1 already owns the opening pop).
 * One scalar envelope multiplied into `phase.scale`, so the plate and the badge scale together; no
 * white flash, no second bake. 0 ms → 1.00, 60 ms → 1.06 (small plate 1.04), 120 ms → 1.00.
 */
export const ANGER_PLATE_UPGRADE_PUNCH = {
  ms: 120,
  peak: 1.06,
  peakSmall: 1.04,
  /** A plate this short — or a window this small — takes the gentle peak. */
  smallH: 20,
  smallW: 320,
  smallViewportH: 260,
} as const;

/** True when the level-up effects take their small-window downgrade. */
export function upgradePunchSmall(hCss: number, viewW: number, viewH: number): boolean {
  return (
    hCss < ANGER_PLATE_UPGRADE_PUNCH.smallH ||
    viewW <= ANGER_PLATE_UPGRADE_PUNCH.smallW ||
    viewH <= ANGER_PLATE_UPGRADE_PUNCH.smallViewportH
  );
}

/** The punch's peak multiplier for the frame's size. */
export function upgradePunchPeak(small: boolean): number {
  return small ? ANGER_PLATE_UPGRADE_PUNCH.peakSmall : ANGER_PLATE_UPGRADE_PUNCH.peak;
}

/**
 * The punch scalar at `ageSec` for an upgrade recorded at `punchAt` (both are the run's own age,
 * seconds). Exactly 1 outside the 120 ms window; a half sine inside, so it leaves and returns at
 * 1.00 and peaks at 60 ms. Pure and allocation-free.
 */
export function upgradePunchFactor(punchAt: number, ageSec: number, small: boolean): number {
  if (!(punchAt >= 0) || !(ageSec >= punchAt)) return 1;
  const u = (ageSec - punchAt) / (ANGER_PLATE_UPGRADE_PUNCH.ms / 1000);
  if (!(u >= 0) || u >= 1) return 1;
  return 1 + (upgradePunchPeak(small) - 1) * Math.sin(Math.PI * u);
}

/**
 * Round 102: how far the desk hop may move the plate's fit input. Owner feedback made the upgrade
 * hop visible (2.5–3.0 px small / 4.0–5.0 px large), and the plate is expected to follow it — this
 * only bounds the value the fit reserves room for. The desk impulse itself is clamped to this too,
 * so the plate can never be asked to leave the window on the hop's account.
 */
export const ANGER_PLATE_DESK_HOP_CAP = { smallPx: 3.5, largePx: 5.5 } as const;

export function clampDeskHopPx(px: number, small: boolean): number {
  const cap = small ? ANGER_PLATE_DESK_HOP_CAP.smallPx : ANGER_PLATE_DESK_HOP_CAP.largePx;
  return Math.max(-cap, Math.min(cap, px));
}

/** −1…1 from an integer: the same cell always answers the same value. */
function shakeCell(cell: number, axis: number): number {
  let h = Math.imul(cell ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(axis + 1, 0x27d4eb2d);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

/** Smooth-stepped value noise in −1…1 at `ageSec`, a different stream per axis. */
function shakeNoise(ageSec: number, axis: number): number {
  const t = ageSec * ANGER_PLATE_SHAKE_BURST.cellsPerSec;
  const cell = Math.floor(t);
  const f = t - cell;
  const s = f * f * (3 - 2 * f);
  return lerp(shakeCell(cell, axis), shakeCell(cell + 1, axis), s);
}

/** How much of the rattle is left at `ageSec`: `weight` at the hit, 0 from `ms` on. */
function shakeBurstWeight(ageSec: number): number {
  const { ms, weight } = ANGER_PLATE_SHAKE_BURST;
  if (!(ageSec >= 0) || ageSec * 1000 >= ms) return 0;
  const left = 1 - (ageSec * 1000) / ms;
  return weight * left * left;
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
 *   fade   3.22 s → 3.48 s : opacity 1 → 0 along `1 − t²` (still opaque, then gone), scale frozen at
 *          1, no jitter, no breathing
 *   jitter 0 → 600 ms : ±(0.022 × keyboard width) position and ±3.5° roll, envelope (1 − t/0.60 s)²;
 *          the first 100 ms of it is 60 % rattle (`ANGER_PLATE_SHAKE_BURST`)
 *
 * The jitter deliberately outlives the pop by 380 ms — the plate is still shivering as it lands.
 * Nothing is allocated here; the caller's `out` object is reused.
 */
export function platePhase(
  ageSec: number,
  timing = ANGER_PLATE_TIMING,
  out: PlatePhase = createPlatePhase(),
  /** Round 83: extra hold the run has earned by being typed on (ms); fade shifts back by this much. */
  holdBonusMs = 0,
): PlatePhase {
  const ms = ageSec * 1000;
  const popEnd = timing.popMs;
  const holdEnd = popEnd + timing.holdMs + Math.max(0, holdBonusMs);
  const end = holdEnd + timing.fadeMs;
  if (!(ageSec >= 0) || ms >= end) return hidePhase(out);

  // 1) jitter — entrance only. The fade paints over nothing here: by 3.22 s the envelope has been 0
  //    for 2.62 s, and the explicit `ms < holdEnd` guard keeps that true if the numbers are retuned.
  out.shake = ms < holdEnd ? plateShakeEnvelope(ageSec, timing) : 0;
  if (out.shake > 0) {
    // Part sine, part rattle for the first `ANGER_PLATE_SHAKE_BURST.ms` (round 33). A convex mix of
    // two signals that each stay inside −1…1 stays inside −1…1, so the envelope is still the bound on
    // every axis and `plateScaleFit`'s measurement of the peak frame still holds.
    const burst = shakeBurstWeight(ageSec);
    const sine = 1 - burst;
    out.shakeX =
      out.shake * (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.x * ageSec) + burst * shakeNoise(ageSec, 0));
    out.shakeY =
      out.shake *
      (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.y * ageSec + 1.7) + burst * shakeNoise(ageSec, 1));
    out.rotDeg =
      timing.shakeRotDeg *
      out.shake *
      (sine * Math.sin(2 * Math.PI * ANGER_PLATE_SHAKE_HZ.rot * ageSec) + burst * shakeNoise(ageSec, 2));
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

  // 4) fade (round 33): 260 ms in which **opacity eases in** — `1 − t²`, so the plate is still 94 %
  //    opaque a quarter of the way in, 75 % at the half and then drops away; it was a straight line,
  //    which spends the first half of its time taking the plate from invisible-to-the-eye to
  //    noticeably thinner, i.e. a slow dissolve. `scale` is still constant — frozen at the hold's last
  //    value, which is exactly 1 because the breath runs a whole number of cycles across the hold —
  //    and nothing else moves: a plate that shrinks or breathes on its way out reads as "it changed
  //    its mind".
  out.scale = breathScale(timing.holdMs + Math.max(0, holdBonusMs), timing);
  const fadeT = (ms - holdEnd) / timing.fadeMs;
  out.opacity = 1 - fadeT * fadeT;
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
  /**
   * The timing **this run** is walking, locked at the outburst that started it.
   *
   * The hold is a setting, and settings can change in the middle of a shout. Recomputing the
   * boundaries from the current setting every frame would do one of two ugly things the moment the
   * owner picks another tier while the plate is up: a shorter hold would cut a half-read plate off
   * mid-word, a longer one would stretch the fade the owner is watching. So the run owns its timing:
   * `advancePlate` adopts the value it is handed **when a fresh outburst starts** (and while the
   * plate is idle, so the very next one is already the new value) and ignores every later change
   * until this run has walked pop → hold → fade and hidden itself. 「当前这一次按旧值走完，下一次生气
   * 用新值」 is exactly this field.
   *
   * It is also what `stepAngerPlate` reads for the entrance's amplitude and the placement's
   * peak-frame scan, so one run is measured against **one** table rather than two.
   */
  timing: AngerPlateTiming;
  /**
   * Round 83: extra hold (ms) this run has earned by being typed on. While the person is typing, the
   * clock is topped up so the remaining hold stays at the run's full `holdMs`; once typing stops the
   * bonus freezes and the run walks its remaining hold and fade normally. Reset when a fresh shout
   * restarts the clock, never touched by a settings change.
   */
  holdBonus: number;
}

export interface PlateAdvance {
  phase: PlatePhase;
  started: boolean;
  age: number;
  /** The timing the returned phase was computed with — `clock.timing`, handed back for the caller. */
  timing: AngerPlateTiming;
}

export function createPlateClock(): PlateClock {
  return { primed: false, seen: Number.NaN, age: -1, timing: ANGER_PLATE_TIMING, holdBonus: 0 };
}

export function advancePlate(
  clock: PlateClock,
  dt: number,
  crossSince: number,
  timing = ANGER_PLATE_TIMING,
  out: PlateAdvance = { phase: createPlatePhase(), started: false, age: -1, timing: ANGER_PLATE_TIMING },
  /** Round 83: while true, keep the run's remaining hold topped up to its `holdMs`. */
  extendHold = false,
  /**
   * Round 89: a virtual-age offset for the early 2 s cut. The clock's age stays **real** (that is what
   * the fade-end frame reports); the phase is evaluated at `age + phaseAgeShift`, so the plate looks
   * like the hold already elapsed without the reported time skipping it.
   */
  phaseAgeShift = 0,
): PlateAdvance {
  if (!clock.primed) {
    clock.primed = true;
    clock.seen = crossSince;
    // Not a real run: adopt the setting so the *first* outburst uses it.
    clock.timing = timing;
    out.started = false;
    out.age = -1;
    out.timing = clock.timing;
    hidePhase(out.phase);
    return out;
  }
  let started = false;
  if (crossSince !== clock.seen) {
    clock.seen = crossSince;
    clock.age = 0;
    clock.holdBonus = 0;
    started = true;
    // A new shout walks the table that is in force **now** — this is the only place a settings
    // change takes effect (see `PlateClock.timing`).
    clock.timing = timing;
  } else if (clock.age < 0) {
    // Idle between shouts: stay in step with the setting, so the next outburst starts on it even if
    // nothing re-started this clock.
    clock.timing = timing;
  }
  if (clock.age < 0) {
    out.started = started;
    out.age = -1;
    out.timing = clock.timing;
    hidePhase(out.phase);
    return out;
  }
  clock.age += Math.max(0, dt);
  // The owner's round-83 rule: while typing, the remaining hold is refilled to `holdMs`, so the
  // plate cannot drift into its fade under a typist's hands. Only the hold moves — the pop is long
  // over, the bake and the timeline are untouched.
  if (extendHold) {
    const held = clock.age * 1000 - clock.timing.popMs;
    if (held > clock.holdBonus) clock.holdBonus = held;
  }
  const phase = platePhase(clock.age + phaseAgeShift, clock.timing, out.phase, clock.holdBonus);
  if (!phase.visible) clock.age = -1;
  out.started = started;
  out.age = clock.age;
  out.timing = clock.timing;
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
 * the keyboard's, top edge `upFactor` × the keyboard's width above the keyboard's top edge. Base size
 * comes only from the window: `widthVsViewportHeight × viewport.height` CSS px.
 *
 * `upFactor` is applied to the plate's TOP edge rather than its centre — at 0.28 on the centre the
 * 108 %-layout corner makes the plate's top edge climb into the cat's right eye.
 */
export function plateNdcRect(
  board: { left: number; right: number; top: number; bottom: number },
  viewport: { width: number; height: number },
  policy = ANGER_PLATE_POLICY,
  params: AngerPlateBakeParams = ANGER_PLATE_BAKE,
  /** Reused by the mount (a visible plate must not allocate); omitted, a fresh rect comes back. */
  out?: NdcRect,
): NdcRect {
  const kbWidth = Math.max(0.0001, board.right - board.left);
  const aspect = viewport.width / Math.max(1, viewport.height);
  const width = (2 * policy.widthVsViewportHeight) / Math.max(0.1, aspect);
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
  const rect = out ?? ({} as NdcRect);
  rect.left = left;
  rect.right = right;
  rect.top = top;
  rect.bottom = bottom;
  rect.width = width;
  rect.height = height;
  return rect;
}

/**
 * The plate's quad scaled by `multiplier` about its **right and bottom** edges — the owner's size
 * setting (`ANGER_PLATE_SCALE_RANGE`), applied to the placement `plateNdcRect` computed.
 *
 * Same pair of pinned edges as round 23's floor, and for the same measured reason: the right edge
 * stays a hair past the keyboard's right end, and the bottom edge keeps the gap between the plate
 * and the keys at whatever the projection gave it. So the plate only ever grows **leftwards and
 * upwards**, which is the direction with room in it: to the left is window, above is the space
 * between the keyboard and the cat.
 *
 * `out` is the mount's own rect, so a visible frame allocates nothing.
 */
export function plateScaleRect(rect: NdcRect, multiplier: number, out?: NdcRect): NdcRect {
  const m = Number.isFinite(multiplier) ? multiplier : 1;
  const width = rect.width * m;
  const height = rect.height * m;
  const right = rect.right;
  const bottom = rect.bottom;
  const target = out ?? ({} as NdcRect);
  target.left = right - width;
  target.right = right;
  target.top = bottom + height;
  target.bottom = bottom;
  target.width = width;
  target.height = height;
  return target;
}

/**
 * Move a placed quad by an NDC nudge, in place when `out` is the same object (`plateScaleFit`'s
 * `shiftX`/`shiftY` are the only callers). A rigid translation: the size and the shape do not change,
 * only where the whole plate sits — which is what lets a plate that is the right *size* still keep
 * its ink inside the window at the entrance's worst frame.
 */
export function plateShiftRect(rect: NdcRect, dx: number, dy: number, out?: NdcRect): NdcRect {
  const target = out ?? ({} as NdcRect);
  if (target !== rect) {
    target.width = rect.width;
    target.height = rect.height;
  }
  target.left = rect.left + dx;
  target.right = rect.right + dx;
  target.top = rect.top + dy;
  target.bottom = rect.bottom + dy;
  return target;
}

/** What the size slider is actually allowed to do, and whether the room ran out first. */
export interface PlateScaleFit {
  /** The multiplier that will be applied (≤ `requested`). */
  scale: number;
  /** What the slider asked for, after its own 0.8…1.4 clamp. */
  requested: number;
  /** True when the window or the cat's eyelid forced `scale` below `requested`. */
  clamped: boolean;
  /**
   * A small NDC nudge — **0 at 低 and 中 in every measured placement** — that keeps the *peak frame*
   * of the entrance inside the window (see `plateShiftRect`).
   *
   * It exists for one measured case: the 高 tier's travel is 0.034 × the keyboard's width ≈ 11 px,
   * and in the tightest placement (65 % layout, `settings.scale` 1.0, a 420 px window) the plate's
   * right edge is only 14 px from the window's, so the shiver would push ~2 px of the extrusion past
   * the edge for the ~30 ms around 102 ms. Sliding the whole plate those 2 px to the left keeps
   * 「墨迹不出框」 true at every tier without shrinking the plate and without touching the anchor at
   * the tiers that never needed it.
   */
  shiftX: number;
  /** Vertical half of `shiftX`, same units. Measured 0 in every shipped placement. */
  shiftY: number;
  /**
   * Round 66: the owner's requested position offset, in keyboard-width units (x right, y down), and
   * the **effective** value after the window/lid clamp. `effective` is what the frame used; it is
   * never written back, so a resize that makes room restores the request automatically.
   */
  offsetX: number;
  offsetY: number;
  effectiveOffsetX: number;
  effectiveOffsetY: number;
  /** True when the window/lid forced `effective` away from the request. */
  offsetClamped: boolean;
}

/**
 * Scratch objects for `plateScaleFit`'s scans. Module-level because the scans run on the
 * visible-frame path and a visible frame is documented to allocate nothing; JS is single-threaded
 * and neither function re-enters itself, so one of each is enough.
 */
const FIT_PHASE = createPlatePhase();
/** Worst frame of the entrance for one placement, in window px (`measurePeakExtent` writes here). */
const FIT_EXTENT = { left: 0, right: 0, top: 0, bottom: 0 };

/**
 * Step of both worst-frame scans, in ms. The entrance's own peak is at 154 ms (70 % of the 220 ms
 * pop), where the scale curve turns; 2 ms puts 110 samples on that knee and still only costs
 * ~1 200 corner projections per scan, which is nothing next to the frame that draws the plate.
 */
const PEAK_SCAN_STEP_MS = 2;

/**
 * Half a pixel of slack added to a nudge that the scan says is needed. The scans are discrete, so a
 * continuous worst frame can sit up to ~0.02 px beyond the sampled one; this pad covers that and
 * keeps 「不出框」 true for the continuous motion, not just for the sampled frames. It is only ever
 * added when the ink really did cross an edge, so a plate that already fits keeps a nudge of exactly
 * zero.
 */
const PEAK_SCAN_PAD_PX = 0.5;

/**
 * The ink's box on the **worst frame of the entrance**, in window px, for a quad placed on
 * `[left, right] × [top, bottom]` (NDC). Writes into `FIT_EXTENT`; allocates nothing.
 *
 * Same order of operations as `placeMount` — scale about the quad's centre, roll about the centre,
 * then translate by the jitter — and the same 10 ms frame step as the ceiling scan, so the two
 * measurements cannot disagree about which frame is the worst one.
 *
 * The roll is applied in the px frame (y down) with the same sign convention the placement uses;
 * both jitters are fractions of the **keyboard's** width, so neither follows the plate's size.
 */
function measurePeakExtent(
  left: number,
  right: number,
  top: number,
  bottom: number,
  layout: PlateLayout,
  board: PlateBox,
  viewport: { width: number; height: number },
  timing: AngerPlateTiming,
  /** Round 101: the level-up punch peak, folded into every scanned frame. */
  peakScale = 1,
  /** Round 101: the desk hop's projected vertical displacement, window px (y down). */
  extraDyPx = 0,
): void {
  const w = ((right - left) / 2) * viewport.width;
  const h = ((top - bottom) / 2) * viewport.height;
  const cx = (((left + right) / 2) * 0.5 + 0.5) * viewport.width;
  const cy = (0.5 - ((top + bottom) / 2) * 0.5) * viewport.height;
  const amp = timing.shakeFactor * Math.max(1e-6, (board.right - board.left) * (viewport.width / 2));
  const canvasW = Math.max(1, layout.canvasW);
  const canvasH = Math.max(1, layout.canvasH);
  const fx = [layout.ink.left / canvasW, layout.ink.right / canvasW];
  const fy = [layout.ink.top / canvasH, layout.ink.bottom / canvasH];
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  let up = Number.POSITIVE_INFINITY;
  let down = Number.NEGATIVE_INFINITY;
  for (let ms = 0; ms <= timing.shakeMs; ms += PEAK_SCAN_STEP_MS) {
    const phase = platePhase(ms / 1000, timing, FIT_PHASE);
    const rad = (phase.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = phase.shakeX * amp;
    const dy = -phase.shakeY * amp + extraDyPx;
    const sc = phase.scale > peakScale ? phase.scale : peakScale;
    for (const f of fx) {
      for (const g of fy) {
        const ox = w * (f - 0.5);
        const oy = h * (g - 0.5);
        const x = cx + sc * (ox * cos - oy * sin) + dx;
        const y = cy + sc * (ox * sin + oy * cos) + dy;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
        if (y < up) up = y;
        if (y > down) down = y;
      }
    }
  }
  FIT_EXTENT.left = lo;
  FIT_EXTENT.right = hi;
  FIT_EXTENT.top = up;
  FIT_EXTENT.bottom = down;
}

/**
 * How big the owner's size multiplier may actually be, given where the plate landed.
 *
 * Growing the quad left-and-up can run out of two things, and this is the function that measures
 * both **at the worst frame of the entrance** rather than at rest:
 *
 *   1. **the window** — the ink may not cross any of its four edges, and the entrance is when it
 *      comes closest: the pop overshoots (up to 1.28 at the high tier) and the shiver translates it
 *      (up to 0.034 × the keyboard's width);
 *   2. **the cat's lower eyelid** — `policy.eyelidClearanceVsKeyboardWidth` above the keyboard's top
 *      edge, and that is the tight one in practice: the plate's ink top is already 0.278 of the
 *      keyboard's width up at rest, so the room above it is the budget the slider spends.
 *
 * Both constraints are **linear** in the multiplier for any one frame (the quad scales about a fixed
 * pair of edges, so every ink corner is `a + m·b`), so no bisection is needed: the scan below solves
 * each corner's inequality for `m` and keeps the smallest answer. That is exact for the frames it
 * visits; the frames themselves are stepped 10 ms apart, and the 0.36-vs-0.369 budget absorbs the
 * difference between a stepped worst frame and a continuous one.
 *
 * **Shrinking is never clamped.** `requested ≤ 1` skips the size measurement entirely: a smaller
 * plate sits strictly inside the rect `plateNdcRect` already clamped into the window, so there is no
 * size to give back. What is still measured at every multiplier is the *position* — `slideIntoFrame`
 * below, one peak-frame scan, which is what keeps the high tier's shiver from poking a couple of
 * pixels of the extrusion past the window's right edge.
 *
 * The result is one sentence: **whatever tier and whatever multiplier, the ink stays inside the
 * window and below the cat's eyelid at the entrance's worst frame** — and the shipped 1.0/中
 * configuration comes out of it bit-for-bit unchanged (`shiftX`/`shiftY` are 0 there).
 */
export function plateScaleFit(
  base: NdcRect,
  layout: PlateLayout | null,
  board: PlateBox,
  viewport: { width: number; height: number },
  requested: number,
  timing: AngerPlateTiming = ANGER_PLATE_TIMING,
  policy = ANGER_PLATE_POLICY,
  out?: PlateScaleFit,
  /**
   * Round 101: the highest scale the run can reach **after** the entrance — the level-up punch
   * (1.06, small 1.04). Folded into every scanned frame so the fit reserves room for it too; it is
   * below the pop peak in practice, so the shipped numbers do not move.
   */
  peakScale = 1,
  /**
   * Round 101: an extra vertical displacement (window px, y down) the run adds after the entrance —
   * the desk hop. Every scanned frame is offset by it, so the fit reserves the room.
   */
  extraDyPx = 0,
): PlateScaleFit {
  const want = clampAngerPlateScale(requested);
  const result = out ?? ({} as PlateScaleFit);
  result.requested = want;
  result.scale = want;
  result.clamped = false;
  result.shiftX = 0;
  result.shiftY = 0;
  result.offsetX = 0;
  result.offsetY = 0;
  result.effectiveOffsetX = 0;
  result.effectiveOffsetY = 0;
  result.offsetClamped = false;
  // Nothing to measure: nothing to clamp against. (The first visible frame bakes its own texture and
  // is placed with the requested multiplier once; the very next frame has a layout and is measured,
  // and the pop is still at 0.62 of its final size on frame 1, so the one unclamped frame shows the
  // plate at its smallest.)
  if (!layout || !(viewport.width > 0) || !(viewport.height > 0)) return result;
  // The eyelid, in window px. NDC y is up, window px y is down, hence `0.5 − y/2`. Round 102: an
  // upward desk hop may not push the plate into it, so the positional nudge treats it as the top
  // bound in that case (the plate is moved back, never shrunk).
  const lidNdc = board.top + policy.eyelidClearanceVsKeyboardWidth * Math.max(1e-6, board.right - board.left);
  const lidPx = (0.5 - lidNdc * 0.5) * viewport.height;
  const topLimitPx = extraDyPx < 0 ? Math.max(0, lidPx) : 0;
  if (!(want > 1)) {
    // Shrinking (or the shipped 1.0) cannot leave the frame *because of its size* — it sits inside
    // the rect `plateNdcRect` already clamped. Only the tier's own shiver can still poke out, and
    // that is measured below for every multiplier.
    slideIntoFrame(result, base, layout, board, viewport, timing, peakScale, extraDyPx, topLimitPx);
    return result;
  }

  const sx = viewport.width / 2;
  const sy = viewport.height / 2;
  const kbWidthPx = Math.max(1e-6, (board.right - board.left) * sx);

  // The quad at multiplier 1, in px, and the ink's box inside it. Every corner is then `a + m·b`.
  const rightPx = (0.5 + base.right * 0.5) * viewport.width;
  const bottomPx = (0.5 - base.bottom * 0.5) * viewport.height;
  const quadW = base.width * sx;
  const quadH = base.height * sy;
  const cx = rightPx - quadW / 2;
  const cy = bottomPx - quadH / 2;
  const canvasW = Math.max(1, layout.canvasW);
  const canvasH = Math.max(1, layout.canvasH);
  const fx = [layout.ink.left / canvasW, layout.ink.right / canvasW];
  const fy = [layout.ink.top / canvasH, layout.ink.bottom / canvasH];

  let ceiling = Number.POSITIVE_INFINITY;
  for (let ms = 0; ms <= timing.shakeMs; ms += PEAK_SCAN_STEP_MS) {
    const phase = platePhase(ms / 1000, timing, FIT_PHASE);
    const rad = (phase.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Both jitters are fractions of the *keyboard's* width, so the amplitude does not follow `m`.
    const dx = phase.shakeX * timing.shakeFactor * kbWidthPx;
    const dy = -phase.shakeY * timing.shakeFactor * kbWidthPx + extraDyPx;
    // Round 101: the level-up punch can peak above this frame's phase scale (the hold breathes at
    // ~1), so the scan measures the larger of the two.
    const sc = phase.scale > peakScale ? phase.scale : peakScale;
    for (const f of fx) {
      for (const g of fy) {
        const ox = quadW * (f - 0.5);
        const oy = quadH * (g - 0.5);
        const ax = cx + quadW / 2 + dx;
        const ay = cy + quadH / 2 + dy;
        const bx = -quadW / 2 + sc * (ox * cos - oy * sin);
        const by = -quadH / 2 + sc * (ox * sin + oy * cos);
        // x(m) = ax + m·bx must stay in [0, width]; y(m) = ay + m·by in [lid, height].
        //
        // **The window's right edge is deliberately not a size constraint.** Growth is pinned to the
        // quad's right and bottom edges, so a larger multiplier moves the ink's right edge *left*,
        // never right: the only thing that can push ink past the right edge is the entrance's own
        // travel, which is the same at every multiplier and is what `slideIntoFrame` answers with a
        // positional nudge. Treating it as a size limit here made 「高」 shrink the plate to 0.8× in
        // the tightest layout for an overflow the nudge fixes with 2 px — measured, and the reason
        // this exclusion exists.
        if (bx < 0) ceiling = Math.min(ceiling, -ax / bx);
        if (by > 0) ceiling = Math.min(ceiling, (viewport.height - ay) / by);
        else if (by < 0) ceiling = Math.min(ceiling, (lidPx - ay) / by);
      }
    }
  }

  // `ceiling` is what the room allows; the slider only ever uses the smaller of that and its wish.
  // It can never fall under the slider's own floor for the shipped placements (at m = 0.8 the plate
  // is 20 % smaller than a rect that already fits), but the guard costs nothing. The answer is
  // **floored** to the slider's 0.05 grid: rounding to the nearest step could hand back a multiplier
  // a hair above `ceiling`, i.e. exactly the frame the clamp exists to prevent.
  const allowed = Math.min(want, Math.max(ANGER_PLATE_SCALE_RANGE.min, ceiling));
  const snapped = Math.max(ANGER_PLATE_SCALE_RANGE.min, Math.floor(allowed * 100 + 1e-9) / 100);
  result.scale = snapped < want ? snapped : want;
  result.clamped = result.scale < want;
  // Even a plate that fits by size can be pushed out by the entrance's own shiver — that is what the
  // slide below is for, and it is measured at the multiplier we just settled on.
  slideIntoFrame(result, base, layout, board, viewport, timing, peakScale, extraDyPx, topLimitPx);
  return result;
}

/**
 * The second half of 「墨迹不出框」, and the only part the size clamp cannot answer: a plate that is
 * the right *size* can still be shoved past the window's edge by the entrance's own travel. So this
 * measures the worst frame at the multiplier `result` just chose and, if the ink crossed an edge,
 * writes the NDC nudge that puts it back inside (`result.shiftX` / `result.shiftY`).
 *
 * The nudge is tiny and rare by construction — the plate hangs off the keyboard's right end, which
 * leaves it ~14 px of room in the tightest layout, and only the 高 tier's 0.034 × keyboard-width
 * travel spends all of it. It is deliberately *positional* rather than another size reduction:
 * sliding the plate 2 px left keeps its size and the anchor at 低/中 (where the shift is exactly 0),
 * while shrinking it for the same 2 px would change the look everywhere.
 *
 * A vertical nudge would move the plate towards the keys, so it is only ever produced when the ink
 * really does leave the top or the bottom of the window; measured, it is 0 in every shipped
 * placement (and `scripts/test-local-anger-plate.mjs` asserts exactly that).
 */
function slideIntoFrame(
  result: PlateScaleFit,
  base: NdcRect,
  layout: PlateLayout,
  board: PlateBox,
  viewport: { width: number; height: number },
  timing: AngerPlateTiming,
  peakScale = 1,
  extraDyPx = 0,
  /** Round 102: the top bound for an upward desk hop (the eyelid, in window px); 0 otherwise. */
  topLimitPx = 0,
): void {
  const w = base.width * result.scale;
  const h = base.height * result.scale;
  const left = base.right - w;
  const right = base.right;
  const top = base.bottom + h;
  const bottom = base.bottom;

  // A **sufficient** early-out, and the reason the shipped configuration costs nothing here: the
  // entrance's furthest reach is bounded by the pop's peak scale over the ink's largest offset, the
  // roll at its full amplitude, and the jitter's travel. If that whole bound is already inside the
  // window the scan cannot find anything, so it is skipped — which is the case for 低 and 中 (and for
  // 高 east of the tightest layout). Only a placement near an edge pays the 2 ms scan.
  const wPx = ((right - left) / 2) * viewport.width;
  const hPx = ((top - bottom) / 2) * viewport.height;
  const cx = (((left + right) / 2) * 0.5 + 0.5) * viewport.width;
  const cy = (0.5 - ((top + bottom) / 2) * 0.5) * viewport.height;
  const canvasW = Math.max(1, layout.canvasW);
  const canvasH = Math.max(1, layout.canvasH);
  const oxMax = wPx * Math.max(Math.abs(layout.ink.left / canvasW - 0.5), Math.abs(layout.ink.right / canvasW - 0.5));
  const oyMax = hPx * Math.max(Math.abs(layout.ink.top / canvasH - 0.5), Math.abs(layout.ink.bottom / canvasH - 0.5));
  const scaleMax = Math.max(timing.popPeak, 1 + timing.breathAmp, peakScale);
  const sinMax = Math.sin((timing.shakeRotDeg * Math.PI) / 180);
  const amp = timing.shakeFactor * Math.max(1e-6, (board.right - board.left) * (viewport.width / 2));
  const reachX = scaleMax * (oxMax + oyMax * sinMax) + amp;
  const reachY = scaleMax * (oyMax + oxMax * sinMax) + amp + Math.abs(extraDyPx);
  if (
    cx - reachX >= 0 &&
    cx + reachX <= viewport.width &&
    cy - reachY >= topLimitPx &&
    cy + reachY <= viewport.height
  ) {
    return;
  }

  measurePeakExtent(left, right, top, bottom, layout, board, viewport, timing, peakScale, extraDyPx);
  const overLeft = FIT_EXTENT.left < 0 ? -FIT_EXTENT.left + PEAK_SCAN_PAD_PX : 0;
  const overRight = FIT_EXTENT.right > viewport.width ? FIT_EXTENT.right - viewport.width + PEAK_SCAN_PAD_PX : 0;
  const overTop = FIT_EXTENT.top < topLimitPx ? topLimitPx - FIT_EXTENT.top + PEAK_SCAN_PAD_PX : 0;
  const overBottom = FIT_EXTENT.bottom > viewport.height ? FIT_EXTENT.bottom - viewport.height + PEAK_SCAN_PAD_PX : 0;
  const shiftPx = overLeft - overRight;
  const shiftDownPx = overTop - overBottom;
  result.shiftX = (shiftPx / viewport.width) * 2;
  // Window px y is down, NDC y is up: a downward nudge is a smaller NDC y. The `=== 0` guard keeps a
  // no-nudge frame at exactly `0` rather than `-0`, so callers (and the tests) can compare directly.
  const shiftNdcY = (shiftDownPx / viewport.height) * 2;
  result.shiftY = shiftNdcY === 0 ? 0 : -shiftNdcY;
}

/**
 * Round 66: the owner's position offset, applied **after** the size fit and the automatic nudge.
 *
 * `rect` is the fitted/shifted placement. The request is in keyboard-projected-width units (1.0 =
 * one keyboard width, x right, y down), converted to NDC with the current keyboard:
 *
 *   dxNdc = dx × kbNdcW
 *   dyNdc = −dy × kbNdcW × viewportW / viewportH   (NDC y is up)
 *
 * The offset is then clamped against the **worst frame of the entrance** — the same scan the size
 * clamp uses, plus the cat's lower eyelid — and only the excess is given back, into `fit`'s
 * `effectiveOffset*`. The plate is never shrunk for an offset, and the effective value is display
 * state only: it is not written to settings, so a bigger window restores the request by itself.
 */
export function applyAngerPlateOffset(
  rect: NdcRect,
  requestedX: number,
  requestedY: number,
  board: PlateBox,
  layout: PlateLayout | null,
  viewport: { width: number; height: number },
  timing: AngerPlateTiming,
  policy: typeof ANGER_PLATE_POLICY,
  out: NdcRect,
  fit: PlateScaleFit,
): NdcRect {
  const reqX = clampAngerPlateOffset(requestedX);
  const reqY = clampAngerPlateOffset(requestedY);
  fit.offsetX = reqX;
  fit.offsetY = reqY;
  fit.effectiveOffsetX = reqX;
  fit.effectiveOffsetY = reqY;
  fit.offsetClamped = false;
  const kbW = Math.max(1e-6, board.right - board.left);
  const vw = viewport.width;
  const vh = viewport.height;
  const dyScale = vw / Math.max(1e-6, vh);
  const shifted = plateShiftRect(rect, reqX * kbW, -reqY * kbW * dyScale, out);
  // Nothing to clamp against, or nothing requested: the request is the answer.
  if ((reqX === 0 && reqY === 0) || !layout || !(vw > 0) || !(vh > 0)) return shifted;

  measurePeakExtent(shifted.left, shifted.right, shifted.top, shifted.bottom, layout, board, viewport, timing);
  const kwPx = kbW * (vw / 2);
  const lidNdc = board.top + policy.eyelidClearanceVsKeyboardWidth * kbW;
  const lidPx = (0.5 - lidNdc * 0.5) * vh;
  const overLeft = FIT_EXTENT.left < 0 ? -FIT_EXTENT.left + PEAK_SCAN_PAD_PX : 0;
  const overRight = FIT_EXTENT.right > vw ? FIT_EXTENT.right - vw + PEAK_SCAN_PAD_PX : 0;
  const overTop = FIT_EXTENT.top < lidPx ? lidPx - FIT_EXTENT.top + PEAK_SCAN_PAD_PX : 0;
  const overBottom = FIT_EXTENT.bottom > vh ? FIT_EXTENT.bottom - vh + PEAK_SCAN_PAD_PX : 0;
  // Recover in px, then back into keyboard-width units; only ever toward the anchor.
  let effX = clampAngerPlateOffset(reqX - (overRight - overLeft) / Math.max(1e-6, kwPx));
  let effY = clampAngerPlateOffset(reqY - (overBottom - overTop) / Math.max(1e-6, kwPx));
  if (reqX >= 0) effX = Math.max(0, effX);
  else effX = Math.min(0, effX);
  if (reqY >= 0) effY = Math.max(0, effY);
  else effY = Math.min(0, effY);
  fit.effectiveOffsetX = effX;
  fit.effectiveOffsetY = effY;
  fit.offsetClamped = Math.abs(effX - reqX) > 1e-9 || Math.abs(effY - reqY) > 1e-9;
  if (!fit.offsetClamped) return shifted;
  return plateShiftRect(rect, effX * kbW, -effY * kbW * dyScale, out);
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
// The mount: one bake per line — warmed up in idle slices when they get there first — then a per-frame
// billboard
// ---------------------------------------------------------------------------------------------

/** Reusable objects for the keyboard projection, so a visible plate allocates nothing per frame. */
interface PlateScratch {
  box: THREE.Box3;
  corners: THREE.Vector3[];
  /**
   * The eight-corner loop's `[min, max]` pair, reused across the three axes and across frames. It used
   * to be three array literals built per frame (`[box.min.x, box.max.x]` and friends) — three short
   * lived allocations per visible frame for nothing.
   */
  axis: [number, number];
}

export function createPlateScratch(THREE_: ThreeNamespace): PlateScratch {
  return {
    box: new THREE_.Box3(),
    corners: Array.from({ length: 8 }, () => new THREE_.Vector3()),
    axis: [0, 0],
  };
}

/**
 * The idle warm-up of the bake (round 34).
 *
 * On WKWebView — the engine the macOS app runs — the first angry frame used to bake synchronously:
 * **48–56 ms**, three dropped frames at 60 Hz, landing exactly when the cat snaps; even with the font
 * warm it cost 19–22 ms. Two changes bring it to **2–3 ms**:
 *
 *   1. `paintBake` rasterises the downscale before releasing the 4× canvas (the bake itself goes from
 *      19–22 ms to 9–10 ms);
 *   2. the bake moves off the angry frame: the mount is made on the first calm frame and one idle
 *      callback later bakes against the same projection the first angry frame would use, so the shout
 *      finds it waiting. The bake cost is paid while the cat is calm (9–15 ms warm font, 32–34 ms on
 *      the process's first bake).
 *
 * Not covered on purpose: a re-bake (text changed, or the placement outgrew the canvas —
 * `plateBakeStale`) still happens on the frame that needs it (9–10 ms with a warm font); the shader
 * program compiles on the first drawn frame, once per process; and it is one attempt per mount —
 * switching the plate off and on does not re-warm a mount whose callback found it off. Memory: a calm
 * session now holds one bake canvas (~1.2 MB) it did not before; any shout would have held it anyway.
 */
export const ANGER_PLATE_WARM = {
  /**
   * Worst-case wait for the bake, ms. It is `requestIdleCallback`'s `timeout` — idle time is taken
   * when it comes, and this is only the promise that a busy page cannot postpone it forever — and, on
   * an engine without `requestIdleCallback`, the timer's delay.
   */
  timeoutMs: 1000,
} as const;

/** The engine canvas's box on screen, CSS px, refreshed in place every visible frame. */
interface PlateHostBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * What the last visible frame painted (round 35), in the overlay's own CSS px. The plate's whole
 * position and motion in one plain object — which is what the tests read instead of looking for an
 * object in the scene.
 */
interface PlateDraw {
  /** Centre of the plate, jitter included. */
  x: number;
  y: number;
  /** Roll in degrees, counter-clockwise positive; 0 outside the jitter window. */
  rotDeg: number;
  /** Drawn size: the placement × the phase's own scale (the pop, the breath). */
  width: number;
  height: number;
  scale: number;
  opacity: number;
}

/**
 * The line pool (round 36).
 *
 * Until this round the plate had exactly one shout per language, baked once and shown by every
 * outburst. The warm-up (round 34) had made that bake free, and the overlay (round 35) had made showing
 * it a single `drawImage` — so the price of another line is an idle slice to bake it and the memory to
 * keep it, not a frame of the shout — and the one thing the plate still lacked was something new to say.
 *
 * Three pieces, and the engine's call site is not one of them: `angerPlateText()` is still passed in
 * every frame, unchanged.
 *
 *   1. **Where the lines come from.** This module must not import the string tables (they import
 *      `ANGER_PLATE_TIMING` from here), so `strings.ts` hands its lines over through
 *      `setAngerPlateTextSource` instead — a function, not a fixed array, because the language can change
 *      while the app runs and the warm-up should bake the lines that are current. With no source (the
 *      tests) the pool is the one line the caller keeps passing;
 *   2. **Which line is next.** `angerPlateLine()` is a cursor that moves on by one each time a plate
 *      is hidden (`hideMount`) — once per shout that was actually shown, never during one — and
 *      `strings.ts` indexes its lines with it. A rotation rather than a random pick: every line is
 *      shown before any line repeats, and no two shouts in a row say the same thing;
 *   3. **One bake per line, kept.** `mount.pool` holds the bake and the display copy of every line
 *      baked so far, keyed by the line. A shout whose line is in the pool finds it waiting and bakes
 *      nothing — whether the warm-up put it there or an earlier shout did. The warm-up fills the pool
 *      **one line per idle slice**, so it never holds the main thread for several bakes in a row.
 */
export const ANGER_PLATE_POOL = {
  /**
   * How many baked lines one mount keeps at once; past it the least recently used line is released.
   * It only ever binds when lines keep arriving that are not in the pool — a language switch for
   * every catalog in one session — because in normal use the pool holds exactly the lines the source
   * lists. A source with more lines than this has the ones past it baked on demand (they evict the
   * least recently used line as they arrive), never warmed. Each line held costs its bake (640 × 200,
   * 0.5 MB at the owner's `settings.scale`) plus its display copy (~0.26 MB).
   */
  maxBakes: 8,
} as const;

/** Round 95: one baked LV badge at the plate's own type size. */
interface PlateBadgeBake {
  key: string;
  canvas: HTMLCanvasElement;
  layout: PlateLayout;
  canvasW: number;
  canvasH: number;
  line: AngerPlateLine;
  palette: AngerPlatePalette;
  /** Round 99: painted alpha bounds, in bake pixels. */
  paintTop: number;
  paintBottom: number;
}

/** One baked line: the bake, the layout it was fitted with, and its display copy (round 35). */
interface PlateBake {
  /** The pool key this bake is stored under (the text, or a de-duplicated composite for duplicates). */
  key: string;
  text: string;
  /** The full row this bake was painted from — its six colours, not an index into a static table. */
  line: AngerPlateLine;
  canvas: HTMLCanvasElement;
  /** The bake filtered down to the display size (`makeCopy`), or `null` when the bake itself is drawn. */
  copy: HTMLCanvasElement | null;
  layout: PlateLayout;
  /** Width of the canvas `layout` was fitted to — the bake's half of `plateBakeStale`. */
  canvasW: number;
  /** Width of whichever of the two canvases is drawn — the display copy's half of `plateCopyStale`. */
  copyW: number;
  /** Round 99: painted alpha bounds of the bake, in bake pixels (vertical ink contact only). */
  paintTop: number;
  paintBottom: number;
}

/** One row of the effective rotation, with the pool key it is stored under. */
interface PlateRow {
  key: string;
  line: AngerPlateLine;
  index: number;
}

let plateTextSource: (() => readonly string[]) | null = null;
let plateLocaleSource: (() => string) | null = null;
let plateLine = 0;

/**
 * Hand the plate the lines it may shout, in rotation order. Kept for the tests, which drive a fixed
 * table without a locale; `strings.ts` registers `setAngerPlateLocaleSource` instead.
 */
export function setAngerPlateTextSource(source: (() => readonly string[]) | null): void {
  plateTextSource = source;
}

/**
 * Hand the plate the locale whose effective rows it should bake (round 41). `strings.ts` registers
 * `getActiveLocale`; the plate then resolves that locale's overrides + defaults itself, because the
 * content lives in this module's settings, not in the string table.
 */
export function setAngerPlateLocaleSource(source: (() => string) | null): void {
  plateLocaleSource = source;
  rowsCache = null;
}

/** Which line of the pool the next shout uses, `0` first — the index `strings.ts` picks its line by. */
export function angerPlateLine(): number {
  return plateLine;
}

/**
 * The effective rows for a locale, with that locale's stored override resolved against the single
 * default source. Cached by (locale, content revision): a settings event is the only thing that can
 * change either, so the per-frame path never rebuilds it.
 */
let rowsCache: { locale: string; revision: number; rows: readonly PlateRow[] } | null = null;

function rowsWithKeys(lines: readonly AngerPlateLine[]): readonly PlateRow[] {
  // The pool is keyed by text today, and every caller/test reads it that way. Duplicate texts (this
  // model allows them) would collapse into one key, so those rows get a positional prefix instead:
  // `0\0TEXT`, `1\0TEXT`… Unique texts keep the plain text key, which is what the public pool shows.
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
  if (rowsCache && rowsCache.locale === locale && rowsCache.revision === contentRevision) {
    return rowsCache.rows;
  }
  const rows = rowsWithKeys(resolveAngerPlateLines(locale, activeContent.linesByLocale[locale] ?? null));
  rowsCache = { locale, revision: contentRevision, rows };
  return rows;
}

/** The rows the plate may bake: the active locale's, or the tests' fixed text table. */
function mountRows(fallback: string): readonly PlateRow[] {
  if (plateLocaleSource) return rowsForLocale(plateLocaleSource());
  const texts = plateTextSource?.() ?? [];
  const lines =
    texts.length === 0
      ? [angerPlateLineAt(fallback, 0)]
      : expandAngerPlateLines(Array.from(new Set(texts)));
  return rowsWithKeys(lines);
}

/**
 * The row a frame's `text` refers to. The cursor the string table used wins when it agrees (that is
 * how two rows with the same text are told apart); otherwise the text's single match, preserving the
 * tests' "pass one of the pool's texts" convention; otherwise a synthetic first-tinted row.
 */
function rowForText(rows: readonly PlateRow[], text: string): PlateRow {
  if (rows.length > 0) {
    const cursor = ((plateLine % rows.length) + rows.length) % rows.length;
    if (rows[cursor].line.text === text) return rows[cursor];
    for (const row of rows) if (row.line.text === text) return row;
  }
  return { key: text, line: angerPlateLineAt(text, 0), index: 0 };
}

/**
 * The text of the row the rotation cursor points at, for a locale (round 41). `strings.ts` calls this
 * every frame in place of its old fixed table; it resolves the owner's override first, and the plate
 * selects the very same row from the same cached list.
 */
export function angerPlateCurrentText(locale: string): string {
  const rows = rowsForLocale(locale);
  if (rows.length === 0) return '';
  return rows[((plateLine % rows.length) + rows.length) % rows.length].line.text;
}

interface PlateMount {
  clock: PlateClock;
  advance: PlateAdvance;
  lastStepMs: number;
  /**
   * The line in play (round 36): the one the last bake, or the last visible frame, selected. The five
   * fields below always describe that one entry of `pool`.
   */
  text: string;
  /** Round 41: the full row in play (text + six colours), or `null` before the first bake. */
  line: AngerPlateLine | null;
  /** The baked plate. `null` until something has been baked. */
  canvas: HTMLCanvasElement | null;
  /** The bake filtered down to the display size (`makeCopy`), or `null` when the bake itself is drawn. */
  copy: HTMLCanvasElement | null;
  layout: PlateLayout | null;
  /** Width of the canvas `mount.layout` was fitted to — the bake's half of `plateBakeStale`. */
  canvasW: number;
  /** Width of whichever of the two canvases is drawn — the display copy's half of `plateCopyStale`. */
  copyW: number;
  /**
   * Every line baked and not yet released (round 36), keyed by the line, least recently used first.
   * All of them were baked at the same size — the bake's size is the placement's, not the line's — so
   * they are interchangeable.
   */
  pool: Map<string, PlateBake>;
  /** The pool key in play; `mount.text` is that row's text. `null` until a bake is used. */
  key: string | null;
  /**
   * Round 41: the row locked for the run currently on screen. A content revision that arrives
   * mid-shout is deferred (the visible plate is not re-baked); the lock ends in `hideMount`.
   */
  lockedRow: PlateRow | null;
  /** The content generation this mount's pool was built for — see `syncContentRevision`. */
  revision: number;
  /**
   * What the idle warm-up still owes this mount (round 36): `'idle'` a slice, because a line of the
   * pool is not baked yet; `'queued'` one is pending; `'done'` nothing, until the next bake on a
   * visible frame.
   */
  warm: 'idle' | 'queued' | 'done';
  /** How many times this mount has baked — "the bake was reused" is `bakes` not moving. */
  bakes: number;
  /** True from the first frame that painted the plate until `hideMount`. */
  visible: boolean;
  /** The 2D canvas laid over the engine's, made on the first visible frame. */
  overlay: HTMLCanvasElement | null;
  /** The engine canvas `overlay` currently sits after. */
  host: HTMLCanvasElement | null;
  box: PlateHostBox;
  /** Device pixels per CSS px the overlay was last drawn at. */
  dpr: number;
  draw: PlateDraw;
  /**
   * Round 78: the run's locked manual cap and follow switch (a settings change mid-shout waits for
   * the next one), plus the **live** effective level and its ramped shake tier. The level may rise or
   * reset mid-shout (arcs ramp in / fade out, shake ramps over ~150 ms), while the fit is always
   * measured against `runManualTier` — the highest level this run can ever reach.
   */
  runManualTier: number;
  runFollow: boolean;
  runLevel: number;
  /** Float tier 0…2, ramped toward the level's tier at one tier per 150 ms. */
  shakeTier: number;
  /** Round 85: the raw level this frame (upgrade detector) and the previous frame's. */
  rawLevel: number;
  rawLevelPrev: number;
  /** Level shown by the component for the whole run; drops only when the plate hides. */
  displayLevel: number;
  /** Previous display level used only during the row cross-fade. */
  outgoingLevel: number;
  /** Fixed reference layout shared by fit, offset and badge anchoring, never recomputed per row. */
  frameLayout: PlateLayout | null;
  /** Fixed reference ink frame shared by every row in this mount, never recomputed per row. */
  frameInk: PlateBox | null;
  /** Painted top of that same reference row, in bake pixels. */
  framePaintTop: number;
  /**
   * Round 101: the run age (seconds) of the last LV1→LV2 / LV2→LV3 rise; the punch envelope and the
   * arc burst both read this scalar. `-1` between events / after a hide.
   */
  upgradePunchAt: number;
  /** Round 85: the row index this run ended on (upgrades move it); `-1` when nothing was shown. */
  runRowIndex: number;
  /** Round 85: the row the next baked frame should cross-fade to, once its bake exists. */
  pendingRow: PlateRow | null;
  /** Badge level waiting for that same row transition. */
  pendingLevel: number;
  /** Round 85: the outgoing canvas during the 120 ms row cross-fade, and when it started. */
  outgoingSource: CanvasImageSource | null;
  transitionAt: number;
  /** Round 95: the Lv badges baked on demand (current + outgoing during a row cross-fade). */
  badgePool: Map<string, PlateBadgeBake>;
  /** Round 95: the outgoing row's line during a cross-fade, for its badge tint. */
  outgoingLine: AngerPlateLine | null;
  /** Round 99: painted alpha bounds of the bake in play (bake pixels). */
  paintTop: number;
  paintBottom: number;
  /** Round 89: virtual-age offset while the 2 s rule runs the fade early (0 for normal runs). */
  fadeShift: number;
  /**
   * Round 66: the effect units this mount owns (one instance each, created with the mount) and
   * whether each was enabled on the previous frame — the host releases a unit once when it turns off
   * and schedules it when a shout starts or it turns back on. `fxFrame` is the single reusable frame
   * context; nothing here is allocated per frame.
   */
  fx: FxUnit[];
  fxEnabled: boolean[];
  fxFrame: FxFrameContext;
  /** The one-shot staleness timer (`armStale`), while a plate is on screen. */
  staleTimer: ReturnType<typeof setTimeout> | null;
  /** The engine viewport in CSS px, refreshed in place every visible frame (no allocation). */
  viewport: { width: number; height: number };
  scratch: PlateScratch;
  /**
   * The objects a visible frame would otherwise allocate. `board` is the keyboard's projection,
   * `base` the plate's un-fitted NDC rect, `scaled` the same rect after the owner's size multiplier
   * (`plateScaleRect`), `fit` the clamp's answer — all written in place by `boardNdcRect` /
   * `plateNdcRect` / `plateScaleRect` / `plateScaleFit` via their optional `out` argument.
   */
  boardNdc: PlateBox;
  baseNdc: NdcRect;
  scaledNdc: NdcRect;
  /** Round 66: the offset placement's own rect, so the fit and the offset never alias. */
  offsetNdc: NdcRect;
  fit: PlateScaleFit;
}

const MOUNTS = new WeakMap<object, PlateMount>();

/**
 * The overlays currently in the document, each with the host it was inserted after and a reference to
 * the mount it belongs to (round 37). A 2D ↔ 3D switch replaces the engine canvas (`main.ts`
 * `replaceCanvas3d`), and the overlay is a sibling of that canvas, so replacing the host does not take
 * the overlay with it — and the old mount belongs to a camera nobody steps again. Without this list the
 * element would stay in the DOM forever, one hidden canvas per switch. `stepAngerPlate` sweeps it on
 * every call, which is also the only time the element is actually taken out: while the pet stays in
 * 2D, the overlay stays in the document (the round-38 doc note).
 *
 * The mount is a weak reference (round 38): a strong one would pin the old pool — five bakes plus
 * their display copies — until the next 3D frame, which may never come. Weak, the pool goes back to
 * being reachable only from the disposed engine's camera, exactly as it was before round 37.
 */
type MountLink = { deref: () => PlateMount | undefined };
const OVERLAYS: Array<{ overlay: HTMLCanvasElement; host: HTMLCanvasElement; mount: MountLink }> = [];

/** A `WeakRef` where the WebView has one; the strong fallback is the pre-round-38 lifetime. */
function linkMount(mount: PlateMount): MountLink {
  return typeof WeakRef === 'function' ? new WeakRef(mount) : { deref: () => mount };
}

/** Remove every overlay whose host has left the document. Called from `stepAngerPlate`. */
function reclaimDetachedOverlays(): void {
  for (let i = OVERLAYS.length - 1; i >= 0; i -= 1) {
    const entry = OVERLAYS[i];
    if (entry.host.isConnected) continue;
    OVERLAYS.splice(i, 1);
    const owner = entry.mount.deref();
    if (owner && owner.overlay === entry.overlay) {
      owner.overlay = null;
      owner.host = null;
    }
    entry.overlay.remove();
  }
}

/** Keep the sweep's record in step with `syncOverlay`'s move, without growing a second entry. */
function trackOverlay(overlay: HTMLCanvasElement, host: HTMLCanvasElement, mount: PlateMount): void {
  const known = OVERLAYS.find((entry) => entry.overlay === overlay);
  if (known) {
    known.host = host;
    return;
  }
  OVERLAYS.push({ overlay, host, mount: linkMount(mount) });
}

/**
 * The mount a camera's plate lives in, read-only — for the tests, and for anything that wants to ask
 * where the plate is without painting one. `undefined` until `stepAngerPlate` has been called for
 * that camera with the switch on.
 */
export function angerPlateMount(camera: object): Readonly<PlateMount> | undefined {
  return MOUNTS.get(camera);
}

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
  /** Reused by the mount; omitted, a fresh `PlateBox` comes back (what the tests and the report want). */
  out?: PlateBox,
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
  const axis = scratch.axis;
  for (let a = 0; a < 2; a += 1) {
    axis[0] = a === 0 ? box.min.x : box.max.x;
    for (let b = 0; b < 2; b += 1) {
      axis[1] = b === 0 ? box.min.y : box.max.y;
      for (let c = 0; c < 2; c += 1) {
        const v = scratch.corners[i];
        i += 1;
        v.set(axis[0], axis[1], c === 0 ? box.min.z : box.max.z).project(camera);
        left = Math.min(left, v.x);
        right = Math.max(right, v.x);
        top = Math.max(top, v.y);
        bottom = Math.min(bottom, v.y);
      }
    }
  }
  const rect = out ?? { left: 0, right: 0, top: 0, bottom: 0 };
  rect.left = left;
  rect.right = right;
  rect.top = top;
  rect.bottom = bottom;
  return rect;
}

function hideMount(mount: PlateMount): void {
  mount.clock.age = -1;
  clearStaleTimer(mount);
  // Round 36: a line that has been on screen is spent — the next shout takes the next one. Read before
  // `visible` is cleared, and only for a plate that really was shown: a hide with nothing on screen
  // (the stale timer firing while calm) must not skip a line nobody has seen. Round 85: an upgrade
  // moved the run to a later row; the next shout continues after **that** row, so the cursor does not
  // jump twice (once for the upgrade, once for the hide).
  if (mount.visible) plateLine = mount.runRowIndex >= 0 ? mount.runRowIndex + 1 : plateLine + 1;
  mount.runRowIndex = -1;
  mount.visible = false;
  // Round 66: every effect forgets its run (the arc's next shout schedules a fresh rotation).
  for (let i = 0; i < mount.fx.length; i += 1) {
    mount.fx[i].release();
    mount.fxEnabled[i] = false;
  }
  // Round 41: the run is over, so the next shout selects from the current content again.
  mount.lockedRow = null;
  // A pending row switch and a half-done cross-fade both end here; the badge dies with the plate.
  mount.pendingRow = null;
  mount.pendingLevel = 0;
  mount.outgoingSource = null;
  mount.outgoingLine = null;
  mount.transitionAt = -1;
  mount.rawLevel = 0;
  mount.rawLevelPrev = 0;
  mount.displayLevel = 0;
  mount.outgoingLevel = 0;
  mount.upgradePunchAt = -1;
  mount.outgoingLine = null;
  for (const bake of mount.badgePool.values()) {
    bake.canvas.width = 0;
    bake.canvas.height = 0;
  }
  mount.badgePool.clear();
  mount.fadeShift = 0;
  const overlay = mount.overlay;
  if (overlay) {
    // Empty, then 0 × 0 — the one portable way to hand the backing store back. A full-window
    // overlay at the screen's pixel ratio is ~3 MB on a Retina display, and it is now held for the
    // length of a shout and no longer.
    overlay.width = 0;
    overlay.height = 0;
    overlay.style.visibility = 'hidden';
  }
  // A hidden plate has no size to report, so make the next visible frame answer again (round 33).
  // Without this the fit listener would only fire on a *change*, and a menu opened while the cat was
  // calm would never hear an answer that had not changed since the previous outburst.
  REPORTED_FIT.requested = NaN;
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
 * Paint one bake into `ctx` at `plan.supersample ×` and filter it down, or straight into it when the
 * multiplier is 1 (the tests' and any future "no supersample" path).
 *
 * `drawImage(hi, 0, 0, canvasW, canvasH)` with `imageSmoothingQuality: 'high'` is the box filter: the
 * browser averages the 4 × 4 block of painted texels behind every destination texel, so a 3.2-texel
 * hard edge keeps its weight instead of being anti-aliased *again* by the texture sample. Cost is one
 * extra canvas and one scaled blit per bake — the bake happens once (ahead of the first outburst
 * when the idle warm-up gets there first, otherwise on the frame that first needs it — round 34) and
 * never again unless the placement grows or the text changes (see `plateBakeStale`).
 *
 * The transient canvas is **released before this returns** (round 26) — but only after the blit has
 * been rasterised (round 34, see the end of the function). Dropping the local reference is
 * not enough on its own: the backing store is 8.2 MB at the owner's `settings.scale` 0.47 and 15.6 MB
 * at 1.0, and a WebView is free to keep a canvas that big alive until its next GC — which for a plate
 * that shows up once per outburst means megabytes held for no reason. Setting both dimensions to 0 is
 * the one portable way to hand the memory back deterministically.
 */
export function paintBake(
  ctx: CanvasRenderingContext2D,
  text: string,
  measure: (ch: string, size: number) => number,
  params: AngerPlateBakeParams,
  plan: PlateBakePlan,
  palette: AngerPlatePalette = ANGER_PLATE_PALETTE,
  fontFor: (size: number) => string = plateFont,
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
  // **The same layout, drawn 4× larger** — via the context transform, not via a re-layout.
  //
  // This is the whole trick: `hiCtx.scale(s, s)` then `drawPlate` renders every glyph outline and
  // every stroke width in vector form at s times the sample rate, so the big canvas is a genuine
  // supersampled version of the picture rather than a second fit of the same string (a second
  // `layoutPlate` would have hit `baseSizeMax` / `extrudeStepsMax` and produced different type at a
  // different extrusion reach). The one thing the transform does not scale is `shadowBlur`, which the
  // spec applies in device space; the painter no longer sets it at all (the blur path was removed on
  // 2026-12-13), so there is nothing here to compensate for.
  hiCtx.scale(plan.supersample, plan.supersample);
  drawPlate(hiCtx, layout, params, palette, layout.seed ^ 0x9e3779b9, fontFor);
  ctx.clearRect(0, 0, plan.canvasW, plan.canvasH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(hi, 0, 0, plan.canvasW, plan.canvasH);
  // Rasterise that blit *before* letting the supersample canvas go (round 34). A 2D context only
  // records its calls — the pixels are not made until something reads the canvas — and a source
  // canvas that is resized while its work is still pending has to be snapshotted whole first. Measured
  // in WKWebView (the engine the macOS app runs in) that snapshot is half the bake: 20 ms with it,
  // 10 ms without, at the owner's 640 × 200. Blink does not care either way. A 1 × 1 read is the
  // cheapest thing that forces the raster, and it also means the display copy's one downscale
  // (round 35, `makeCopy`) reads pixels that are already there.
  ctx.getImageData(0, 0, 1, 1);
  // Hand the supersample canvas's backing store back now: `drawImage` has copied everything the
  // plate needs, and this is the only reference anywhere. 0 × 0 is specified to drop the buffer.
  hi.width = 0;
  hi.height = 0;
}

/**
 * Bake the plate — once, at the resolution this placement actually needs. Either the idle warm-up
 * calls it ahead of the first outburst (`warmMount`, round 34), or the first frame that needs a plate
 * and finds none does; from there the result is the same.
 *
 * Three steps, and only the last two paint:
 *
 *   1. `layoutPlate` at the reference size, purely to learn the ink's share of the canvas. The ratio is
 *      size-invariant — the fit loop scales the whole layout with the canvas — so the probe's answer is
 *      the final layout's answer to within the fit loop's rounding. It is what turns a displayed
 *      width into a canvas size, which is what `plateBakeSize` wants;
 *   2. `plateBakePlan` → the **bake** size (round 23's rule) and the **drawing** size
 *      (`supersample ×` the bake, round 24);
 *   3. paint the drawing canvas, then `drawImage` it down onto the bake with high-quality smoothing.
 *      That final reduction is a real area average, which is what keeps the outline from being
 *      slurried; the stored `mount.layout` is still the **bake-sized** one, because every fraction the
 *      placement uses is relative to the canvas it was laid out for.
 *
 * `rect` arrives **finished** (round 27): the min-size floor and the owner's size multiplier are both
 * already in it, so this function only has to turn its width into a bake size. That is deliberate —
 * the multiplier is a property of the placement, and a size change that does not cross a resolution
 * threshold must not re-bake.
 *
 * `deviceWidth` is the width the plate is about to be drawn at, in device px: it sizes the display
 * copy (round 35). `0` means "not known yet" and simply makes no copy. Answers whether a bake was made
 * at all (there is no 2D context to bake into when it was not).
 */
function bakeMount(mount: PlateMount, row: PlateRow, rect: NdcRect, deviceWidth: number): boolean {
  // Round 41: the third pool reader. A bake on a stale generation must never see the old pool.
  syncContentRevision(mount);
  const text = row.line.text;
  // No `canvasW`/`canvasH` here on purpose: the bake size is not known until the projection has
  // been read below, and sizing the canvas twice (640 × 200, then the real size, which clears it) is a
  // wasted allocation. `measureText` does not depend on the canvas's size, only on `ctx.font`.
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const measure = (ch: string, size: number): number => {
    ctx.font = plateFont(size);
    const w = ctx.measureText(ch).width;
    return Number.isFinite(w) && w > 0 ? w : size * 0.5;
  };

  // The font-availability probe is **not** called here (round 26): it used to print one
  // `console.warn` per app run whenever the stack fell through, and with a family that WKWebView can
  // never see that was every run. `plateFontFellBack` is still exported and unit-tested — see the
  // comment on it — so re-enabling the detector is a call, not a rewrite.

  // 1) `rect` already carries the size: the owner's multiplier (`plateScaleFit` + `plateScaleRect`).
  //    So the first thing this function needs is the width that lands on screen, in CSS px:
  //    NDC → CSS, because 2 NDC units span the viewport.
  const displayCssWidth = (rect.width / 2) * mount.viewport.width;
  // 2) the bake's size (round 23's rule) plus the painting multiplier (round 24).
  const plan = plateBakePlan(displayCssWidth);
  const { canvasW, canvasH } = plan;
  canvas.width = canvasW;
  canvas.height = canvasH;
  const baseParams =
    canvasW === ANGER_PLATE_BAKE.canvasW && canvasH === ANGER_PLATE_BAKE.canvasH
      ? ANGER_PLATE_BAKE
      : { ...ANGER_PLATE_BAKE, canvasW, canvasH };
  // Round 85: every row in this locale shares one font-size tier — the smallest fitted size of the
  // pool — so switching rows on a level-up cannot change the type size. A short row is simply
  // narrower and stays centred; it is no longer blown up. Measured once per bake at the bake's own
  // canvas size, which is where the old per-row fit lived.
  const allRows = mountRows(text);
  const common =
    allRows.length > 1
      ? allRows.reduce(
          (min, candidate) => Math.min(min, layoutPlate(candidate.line.text, measure, baseParams).baseSize),
          baseParams.baseSizeMax,
        )
      : baseParams.baseSizeMax;
  const params =
    allRows.length > 1
      ? { ...baseParams, baseSizeMax: common, baseSizeMin: Math.min(baseParams.baseSizeMin, common) }
      : baseParams;
  const layout = layoutPlate(text, measure, params);
  const referenceRow = allRows[0] ?? row;
  const referenceLayout = layoutPlate(referenceRow.line.text, measure, params);
  mount.frameLayout = referenceLayout;
  if (!mount.frameInk) mount.framePaintTop = referenceLayout.ink.top;
  mount.frameInk = { ...referenceLayout.ink };
  // 3) paint it, in this row's own colours (round 41). The palette travels with the row, so two rows
  //    that say the same text in different colours are two different bakes — `indexOf` is gone.
  paintBake(ctx, text, measure, params, plan, platePaletteForLine(row.line));

  // Round 36: the bake goes into the pool as its own row and becomes the row in play. It is added
  // last, so the entry that goes when the pool is over its limit is always the least recently used.
  const paint = scanPaintBounds(canvas);
  const bake: PlateBake = {
    key: row.key,
    text,
    line: row.line,
    canvas,
    copy: null,
    layout,
    canvasW,
    copyW: canvasW,
    paintTop: paint ? paint.top : layout.ink.top,
    paintBottom: paint ? paint.bottom : layout.ink.bottom,
  };
  mount.pool.delete(row.key);
  mount.pool.set(row.key, bake);
  const referenceBake = mount.pool.get(referenceRow.key);
  if (referenceBake) mount.framePaintTop = referenceBake.paintTop;
  while (mount.pool.size > ANGER_PLATE_POOL.maxBakes) {
    const oldest = mount.pool.keys().next().value as string;
    releaseBake(mount.pool.get(oldest) as PlateBake);
    mount.pool.delete(oldest);
  }
  mount.bakes += 1;
  makeCopy(bake, deviceWidth);
  useBake(mount, bake);
  // And the warm-up owes what is still missing (round 36) — the next calm frame queues a slice for it.
  mount.warm = mountRows(text).some((candidate) => !mount.pool.has(candidate.key)) ? 'idle' : 'done';
  return true;
}

/** Hand one line's bake and display copy back, and forget the entry. */
function releaseBake(bake: PlateBake): void {
  for (const canvas of [bake.canvas, bake.copy]) {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/** Empty the pool, and with it the line in play. */
function releaseBakes(mount: PlateMount): void {
  // Round 89: this is the single entry point for "release the whole pool". A row cross-fade may still
  // reference one of these canvases as `outgoingSource`; end the transition **before** any canvas is
  // zeroed, so no later frame ever calls `drawImage` on a 0 × 0 source. The new bake replaces the
  // source on the next frame; the visual cost is only the cancelled remainder of a 120 ms fade.
  mount.outgoingSource = null;
  mount.transitionAt = -1;
  for (const bake of mount.pool.values()) releaseBake(bake);
  mount.pool.clear();
  mount.key = null;
  mount.text = '';
  mount.line = null;
  mount.canvas = null;
  mount.copy = null;
  mount.layout = null;
  mount.canvasW = 0;
  mount.copyW = 0;
  mount.frameLayout = null;
  mount.frameInk = null;
  mount.framePaintTop = 0;
}

/**
 * Round 41: apply a pending content generation. Called before every pool read (the calm path, the
 * visible path, `warmMount`, `bakeMount`). A **visible** plate is deliberately left alone: its row is
 * locked until `hideMount`, which is the "the line on screen does not change mid-shout" rule. The
 * clearing therefore happens on the first calm frame after the shout.
 */
function syncContentRevision(mount: PlateMount): void {
  if (mount.revision === contentRevision || mount.visible) return;
  releaseBakes(mount);
  mount.warm = 'idle';
  mount.revision = contentRevision;
}

/**
 * Make `bake` the line in play: its canvases and layout are what `mount.canvas`, `mount.copy`,
 * `mount.layout`, `mount.canvasW` and `mount.copyW` answer from now on, and it becomes the pool's most
 * recently used entry (the one `ANGER_PLATE_POOL.maxBakes` evicts last).
 */
function useBake(mount: PlateMount, bake: PlateBake): void {
  mount.pool.delete(bake.key);
  mount.pool.set(bake.key, bake);
  mount.key = bake.key;
  mount.text = bake.text;
  mount.line = bake.line;
  mount.canvas = bake.canvas;
  mount.copy = bake.copy;
  mount.layout = bake.layout;
  mount.canvasW = bake.canvasW;
  mount.copyW = bake.copyW;
  mount.paintTop = bake.paintTop;
  mount.paintBottom = bake.paintBottom;
}

/**
 * The **display copy** (round 35): the bake, filtered down once to `ANGER_PLATE_OVERLAY.oversample ×`
 * the plate's width in device px, so that the draw every frame makes is a small, well-behaved
 * resample instead of a 3× downscale.
 *
 * Why it exists. The bake is deliberately over-resolved — 640 px behind a plate ~209 device px wide
 * at the owner's `settings.scale` 0.47 — and a canvas `drawImage` that shrinks by that much is, on a
 * GPU-backed canvas, a 2 × 2 bilinear pick: it looks at four texels out of every ~9 it should
 * average. On a still picture that only costs a little crispness; on this plate, which breathes,
 * rolls and is drawn at a fractional offset every frame, the sampling grid slides and a 1-device-px
 * outline starts to crawl — the same failure the mip chain was added for in round 33, back when the
 * plate was a texture. One high-quality downscale ahead of time (`imageSmoothingQuality: 'high'`,
 * rasterised on the spot the way `paintBake` does it) leaves the per-frame draw a ~2:1 reduction of
 * an already smooth picture.
 *
 * Nothing is made when the bake is already finer than asked for: then the bake itself is drawn.
 * `mount.copyW` is the width of whichever of the two is drawn, which is what `plateCopyStale` reads.
 */
function makeCopy(bake: PlateBake, deviceWidth: number): void {
  if (bake.copy) {
    bake.copy.width = 0;
    bake.copy.height = 0;
    bake.copy = null;
  }
  bake.copyW = bake.canvasW;
  const source = bake.canvas;
  if (!(deviceWidth > 0)) return;
  const wanted = Math.ceil(ANGER_PLATE_OVERLAY.oversample * deviceWidth);
  // Clamped to the bake: an upscaled copy would be a blurrier bake plus a canvas.
  if (wanted >= source.width) return;
  const copy = document.createElement('canvas');
  copy.width = wanted;
  copy.height = Math.max(1, Math.round((wanted * source.height) / source.width));
  const ctx = copy.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, copy.width, copy.height);
  // Rasterise now rather than on the first frame that draws from it — same reason as `paintBake`.
  ctx.getImageData(0, 0, 1, 1);
  bake.copy = copy;
  bake.copyW = wanted;
}

/**
 * True when the display copy has become too coarse for the plate — the window was dragged to a
 * denser display, or the plate grew more than the `copySlack`. Never true while the bake itself is
 * what is drawn (`copyW === canvasW`), because there is nothing finer to filter.
 */
function plateCopyStale(bake: PlateBake, deviceWidth: number): boolean {
  return (
    bake.copyW < bake.canvasW &&
    Math.ceil(ANGER_PLATE_OVERLAY.oversample * deviceWidth) > bake.copyW * ANGER_PLATE_OVERLAY.copySlack
  );
}

/**
 * True when the baked canvas has become materially too small for the placement — i.e. the owner opened the
 * pet window, or turned `settings.scale` up, since the shout was baked. Only *growth* counts: a
 * bake that is now over-sampled than asked is still sharp, and re-baking it would only cost a frame.
 * The 1.2 slack keeps a window drag from re-baking on every pixel.
 *
 * **What this does and does not cover.** The plate's *geometry* — where it sits and how big it is on
 * screen — is recomputed every visible frame from the live projection (`boardNdcRect` →
 * `plateNdcRect` → the overlay's draw), so changing the keyboard layout (65 ↔ 98 ↔ 108),
 * `settings.scale` or the window size **can never leave a wrongly-sized plate on screen**. Only the
 * bake's resolution is cached, and it is cached deliberately:
 *
 *   - **the pixel ratio cannot stale it**: the rule that sizes the bake (`ANGER_PLATE_BAKE_SIZE`) does
 *     not read it. The screen's ratio moves what the display copy is filtered for
 *     (`plateCopyStale`), not the bake;
 *   - **a layout or scale change does not re-bake while the plate is under ~205 CSS px wide**, because
 *     `plateBakeSize` clamps to `minW` 640 and this test needs `want > 768`. Above that it re-bakes
 *     once per crossing, which is the case round 23 wrote it for;
 *   - **shrinking never re-bakes**, by design: a 640-px bake on a now-100-px plate is sharper than
 *     asked, not blurrier.
 *
 * At the owner's 0.47 the plate is 104.7 CSS px, so the bake is pinned at 640 whatever the display:
 * 6.11 px per CSS px, i.e. **3.06 per device px on a 2× display**.
 */
function plateBakeStale(bake: PlateBake, rect: NdcRect, viewportWidth: number): boolean {
  // `rect` is the final placement (floor + the owner's multiplier), so this asks the only question
  // that matters: is the picture we baked too coarse for the plate we are about to draw it into?
  const want = plateBakeWidth((rect.width / 2) * viewportWidth);
  return want > bake.canvasW * 1.2;
}

interface PlateLocalQuad {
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
 *
 * Round 35: nothing in the plate is drawn in camera space any more — `drawOverlay` goes straight from
 * NDC to the overlay's pixels — so this is kept for the projection tests, which measure the plate's
 * on-screen size through it.
 */
export function plateLocalQuad(
  camera: THREE.PerspectiveCamera,
  rect: NdcRect,
  distance: number = ANGER_PLATE_POLICY.distance,
  /** Reused by the mount (a visible plate must not allocate); omitted, a fresh quad comes back. */
  out?: PlateLocalQuad,
): PlateLocalQuad {
  const e = camera.projectionMatrix.elements;
  const quad = out ?? ({} as PlateLocalQuad);
  quad.x = (((rect.left + rect.right) / 2 + e[8]) * distance) / e[0];
  quad.y = (((rect.top + rect.bottom) / 2 + e[9]) * distance) / e[5];
  quad.widthUnits = (rect.width * distance) / e[0];
  quad.heightUnits = (rect.height * distance) / e[5];
  return quad;
}

/**
 * Where the plate sits, for the camera and the keyboard as they are right now: the keyboard's
 * projection, the plate's rect on it, and the owner's size multiplier clamped to the room there
 * actually is.
 *
 * Both callers go through here — the visible path and the idle warm-up (round 34) — so a bake made
 * ahead of an outburst is sized exactly as the first angry frame would have sized it, and the two
 * cannot drift apart. Everything is written into the mount's own objects; this allocates nothing.
 *
 * `mount.layout` is `null` until something has been baked, which is the same state the first angry
 * frame used to be in.
 */
/**
 * Round 101: how far the desk hop moves the board on screen, in window px (y down). Projects the
 * board's world centre twice — once at rest, once `hopY` higher — and reuses the scratch vectors, so
 * a frame with no hop does not even touch the camera.
 */
function deskHopProjectedPx(camera: THREE.PerspectiveCamera, mount: PlateMount, hopY: number): number {
  if (!(Math.abs(hopY) > 1e-9)) return 0;
  const scratch = mount.scratch;
  const a = scratch.corners[0];
  const b = scratch.corners[1];
  scratch.box.getCenter(a);
  const x = a.x;
  const y = a.y;
  const z = a.z;
  a.set(x, y, z).project(camera);
  b.set(x, y + hopY, z).project(camera);
  // NDC y is up, window y is down.
  return -(b.y - a.y) * 0.5 * mount.viewport.height;
}

function projectPlate(
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  mount: PlateMount,
  settings: AngerPlateSettings,
  timing: AngerPlateTiming,
  deskHopY = 0,
): NdcRect {
  readViewportCss(mount.viewport);
  const board = boardNdcRect(camera, boardGroup, mount.scratch, mount.boardNdc);
  const base = plateNdcRect(board, mount.viewport, ANGER_PLATE_POLICY, ANGER_PLATE_BAKE, mount.baseNdc);
  // The owner's relative multiplier — measured against the **worst frame of the entrance**, so a
  // 1.4× plate can never poke out of the window or climb into the cat's eyelid (`plateScaleFit`).
  // Round 101: the level-up punch peak and the desk hop are folded into that same worst frame.
  const plateHCss = base.height * mount.viewport.height * 0.5;
  const punchSmall = upgradePunchSmall(plateHCss, mount.viewport.width, mount.viewport.height);
  // Round 102: the hop is now visible (2.5–5 px), so the fit reserves it; the cap keeps any future
  // impulse from asking for more room than the window has.
  const hopPxRaw = deskHopProjectedPx(camera, mount, deskHopY);
  const hopPx = clampDeskHopPx(hopPxRaw, punchSmall);
  const fit = plateScaleFit(
    base,
    mount.frameLayout ?? mount.layout,
    board,
    mount.viewport,
    settings.scale,
    timing,
    ANGER_PLATE_POLICY,
    mount.fit,
    upgradePunchPeak(punchSmall),
    hopPx,
  );
  // The multiplier, then the (rare, small) nudge that keeps the peak frame inside the window, then
  // the owner's own offset (round 66) — clamped last, and only by giving back offset, never size.
  const shifted = plateShiftRect(
    plateScaleRect(base, fit.scale, mount.scaledNdc),
    fit.shiftX,
    fit.shiftY,
    mount.scaledNdc,
  );
  return applyAngerPlateOffset(
    shifted,
    settings.offsetX,
    settings.offsetY,
    board,
    mount.frameLayout ?? mount.layout,
    mount.viewport,
    timing,
    ANGER_PLATE_POLICY,
    mount.offsetNdc,
    fit,
  );
}

/** `requestIdleCallback` where the engine has it, a timer where it does not. */
function whenIdle(callback: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => callback(), { timeout: ANGER_PLATE_WARM.timeoutMs });
    return;
  }
  setTimeout(callback, ANGER_PLATE_WARM.timeoutMs);
}

/**
 * The engine's canvas — the plate's host — and its box on screen in CSS px (written into
 * `mount.box`), or `null` when there is none to paint on. See `ANGER_PLATE_OVERLAY.hostIds` for
 * which element that is and why it is looked up every time instead of kept.
 *
 * A host that is in the document but has no box (`display: none`, i.e. the 2D pet is showing)
 * counts as absent.
 */
function readHost(mount: PlateMount): HTMLCanvasElement | null {
  const doc = typeof document === 'undefined' ? undefined : document;
  if (!doc || typeof doc.getElementById !== 'function') return null;
  const box = mount.box;
  for (const id of ANGER_PLATE_OVERLAY.hostIds) {
    const host = doc.getElementById(id) as HTMLCanvasElement | null;
    if (!host || !host.isConnected) continue;
    const rect = host.getBoundingClientRect();
    box.left = rect.left;
    box.top = rect.top;
    box.width = rect.width;
    box.height = rect.height;
    return box.width > 0 && box.height > 0 ? host : null;
  }
  return null;
}

/** The screen's device pixels per CSS px; 1 where there is no screen. */
function readDpr(): number {
  const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

/**
 * Make sure the overlay canvas sits exactly over the host, is backed by host-size × dpr pixels, and
 * is empty; answer its 2D context. Called on every visible frame; it reallocates the backing store
 * only when the window's size or the display's pixel ratio actually changed.
 *
 * The overlay is inserted **right after** the host in document order, not appended to the stage: the
 * HUD canvases that follow the engine's canvas in `index.html` (fishing, café) keep painting over the
 * plate, exactly as they did when the plate lived inside the engine's canvas.
 */
function syncOverlay(mount: PlateMount, host: HTMLCanvasElement): CanvasRenderingContext2D | null {
  let overlay = mount.overlay;
  if (!overlay) {
    overlay = document.createElement('canvas');
    overlay.style.position = 'fixed';
    // DOM order alone cannot lift the plate above the pet canvas's explicit z-index: 2.
    overlay.style.zIndex = String(ANGER_PLATE_OVERLAY.zIndex);
    overlay.style.pointerEvents = 'none';
    mount.overlay = overlay;
  }
  // The engine's canvas was replaced since the last frame (`main.ts` does so on a 2D ↔ 3D switch):
  // move, do not recreate.
  if (mount.host !== host) {
    host.after(overlay);
    mount.host = host;
  }
  // Round 37: the sweep in `stepAngerPlate` needs to know which host an overlay has left behind.
  trackOverlay(overlay, host, mount);
  const { left, top, width, height } = mount.box;
  const style = overlay.style;
  style.left = `${left}px`;
  style.top = `${top}px`;
  style.width = `${width}px`;
  style.height = `${height}px`;
  const pw = Math.max(1, Math.round(width * mount.dpr));
  const ph = Math.max(1, Math.round(height * mount.dpr));
  // Assigning the same value is specified to be a no-op, so this is safe to do every frame.
  if (overlay.width !== pw) overlay.width = pw;
  if (overlay.height !== ph) overlay.height = ph;
  const ctx = overlay.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pw, ph);
  return ctx;
}

/**
 * Paint one frame of the plate: the display copy (or the bake), centred on the placement, with the
 * entrance's own jitter, roll, scale and the phase's opacity. The same arithmetic the billboard used
 * to do in camera space, done in the overlay's CSS px instead — same order, so the motion is the same
 * motion: centre, then the jitter offset, then the roll and the scale about that centre.
 *
 * Nothing here allocates: the numbers are written into `mount.draw`, which is also what the tests
 * read back.
 */
/** Round 99: the painted alpha bounds of one bake, in bake pixels. */
interface PaintBounds {
  top: number;
  bottom: number;
}

/**
 * Round 99: scan a finished bake for its real painted ink (alpha > 8). Called **once per bake**, never
 * per frame; `layout.ink` keeps serving fit/arcs, this only drives the badge's vertical contact.
 */
function scanPaintBounds(canvas: HTMLCanvasElement): PaintBounds | null {
  const w = canvas.width;
  const h = canvas.height;
  if (!(w > 0 && h > 0)) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.getImageData !== 'function') return null;
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
  if (!data || data.length < w * h * 4) return null;
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w * 4;
    let painted = false;
    for (let x = 0; x < w; x += 1) {
      if (data[row + x * 4 + 3] > 8) {
        painted = true;
        break;
      }
    }
    if (painted) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  return top < 0 ? null : { top, bottom: bottom + 1 };
}

/** Round 95: the LV badge's lettering (LV0 draws nothing). */
export const PLATE_BADGE_TEXTS = ['', 'Lv.1', 'Lv.2', 'Lv.3 MAX'] as const;

/**
 * Round 95: bake one LV badge at the plate's own type size. Every label shares the widest label's
 * canvas, so the component's badge frame cannot change size with the level; the tint is the row's.
 */
function badgeBakeFor(mount: PlateMount, level: number, line: AngerPlateLine, baseSize: number): PlateBadgeBake | null {
  const text = PLATE_BADGE_TEXTS[level];
  if (!text || !(baseSize > 0)) return null;
  const key = `${level}\u0000${line.text}\u0000${line.glow}${line.hardEdge}${line.fillSolid}\u0000${baseSize.toFixed(2)}`;
  const hit = mount.badgePool.get(key);
  if (hit) return hit;
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe) return null;
  const measure = (ch: string, size: number): number => {
    probe.font = plateBadgeFont(size);
    const w = probe.measureText(ch).width;
    return Number.isFinite(w) && w > 0 ? w : size * 0.5;
  };
  let raw = 0;
  for (const badgeText of PLATE_BADGE_TEXTS) {
    let candidate = 0;
    for (const ch of Array.from(badgeText)) candidate += measure(ch, baseSize);
    raw = Math.max(raw, candidate);
  }
  const canvasW = Math.max(8, Math.ceil(raw * 1.12 + baseSize * 0.5));
  const canvasH = Math.max(8, Math.ceil(baseSize * 1.8));
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const params: AngerPlateBakeParams = {
    ...ANGER_PLATE_BAKE,
    canvasW,
    canvasH,
    baseSizeMax: baseSize,
    baseSizeMin: Math.max(6, baseSize * 0.5),
    padFactor: 0.2,
    skewDeg: 0,
    charRotDeg: 1,
    sizeJitter: 0.03,
    waveAmp: 0.02,
    baselineRiseFactor: 0,
  };
  const layout = layoutPlate(text, measure, params);
  const palette = platePaletteForLine(line);
  paintBake(
    ctx,
    text,
    measure,
    params,
    { canvasW, canvasH, drawW: canvasW * 4, drawH: canvasH * 4, supersample: 4 },
    palette,
    plateBadgeFont,
  );
  const paint = scanPaintBounds(canvas);
  const bake: PlateBadgeBake = {
    key,
    canvas,
    layout,
    canvasW,
    canvasH,
    line,
    palette,
    paintTop: paint ? paint.top : layout.ink.top,
    paintBottom: paint ? paint.bottom : layout.ink.bottom,
  };
  mount.badgePool.set(key, bake);
  while (mount.badgePool.size > 4) {
    const oldest = mount.badgePool.keys().next().value as string;
    const old = mount.badgePool.get(oldest);
    if (old) {
      old.canvas.width = 0;
      old.canvas.height = 0;
      mount.badgePool.delete(oldest);
    }
  }
  badgeDebug('bake', { level, baseSize, canvasW, canvasH });
  return bake;
}

/**
 * Round 95: where the badge goes in the plate's local space and whether the whole component has to
 * shift so it stays in the window. Never hides: the ladder only scales the badge (1 / 0.85 / 0.75).
 */
interface BadgeFrameDraw {
  bake: PlateBadgeBake;
  left: number;
  top: number;
  width: number;
  height: number;
  rect: { left: number; top: number; right: number; bottom: number };
}

function layoutBadge(
  mount: PlateMount,
  line: AngerPlateLine,
  baseSize: number,
  k: number,
  plateInk: { left: number; right: number; top: number; bottom: number },
  platePaintTop: number,
  boxW: number,
  boxH: number,
  draw: PlateDraw,
  level: number,
): BadgeFrameDraw | null {
  if (level < 1 || !(k > 0)) return null;
  for (const scale of badgeScaleLadder()) {
    // The ladder value is the badge font as a fraction of the plate's own base size (0.85 baseline,
    // then 0.75 / 0.65 when space is short). The host scale `k` is still the plate's, so the badge
    // shares the whole component's transform.
    const bake = badgeBakeFor(mount, level, line, baseSize * scale);
    if (!bake) return null;
    // Horizontal uses the fixed reference ink right; vertical uses painted alpha edges so the
    // visible glyphs touch (half a pixel of anti-aliasing air), not the canvas boxes.
    const width = bake.canvasW * k;
    const height = bake.canvasH * k;
    const place = plateBadgePlacement(plateInk, width, height, ANGER_PLATE_BADGE_GAP);
    const left = place.left;
    const top = badgeTopForInkContact(platePaintTop, bake.paintBottom * k);
    const rect = { left, top, right: left + width, bottom: top + height };
    const screen = { left: rect.left + draw.x, top: rect.top + draw.y, right: rect.right + draw.x, bottom: rect.bottom + draw.y };
    if (screen.left >= 0 && screen.right <= boxW && screen.top >= 0 && screen.bottom <= boxH) {
      return { bake, left, top, width, height, rect };
    }
    // Move the whole component before trying a smaller font: a wider shared badge frame must not
    // shrink or disappear merely because the fixed anchor put it beyond a window edge.
    const shift = badgeShiftIntoBox(screen, boxW, boxH);
    if (Math.abs(shift.dx) < boxW && Math.abs(shift.dy) < boxH) {
      draw.x += shift.dx;
      draw.y += shift.dy;
      return { bake, left, top, width, height, rect };
    }
  }
  return null;
}

function drawOverlay(
  ctx: CanvasRenderingContext2D,
  mount: PlateMount,
  advance: PlateAdvance,
  rect: NdcRect,
  keyboardWidthNdc: number,
  timing: AngerPlateTiming,
  settings: AngerPlateSettings,
): void {
  const phase = advance.phase;
  const boxW = mount.box.width;
  const boxH = mount.box.height;
  const draw = mount.draw;
  // NDC → the overlay's CSS px. The overlay is exactly the engine canvas, so the engine's NDC square
  // is the overlay's box: x = (ndc + 1) / 2 × width, y = (1 − ndc) / 2 × height (window px run down).
  draw.x = ((rect.left + rect.right) * 0.25 + 0.5) * boxW;
  draw.y = (0.5 - (rect.top + rect.bottom) * 0.25) * boxH;
  draw.rotDeg = 0;
  if (phase.shake > 0) {
    // Entrance jitter: `timing.shakeFactor` × the keyboard's projected width — 0.022 at the shipped
    // 「中」 tier, 0.011 at 低 and 0.034 at 高 (`ANGER_PLATE_SHAKE_TIERS`). Half the keyboard's NDC
    // width is its share of the box's width, so ~0.356 × 105 ≈ 7.4 px at the owner's window, i.e. the
    // 2.2 % of the board the owner asked for on round 22.
    // Round 78: the amplitude and roll are the level's **ramped** tier, not the run's locked tier.
    // `phase.shakeX/Y/rotDeg` carry the envelope and sines from `runTiming`; scaling them here lets a
    // mid-shout level change move toward the new tier over ~150 ms without touching pop/hold/fade.
    const st = mount.shakeTier;
    const lo = Math.min(2, Math.max(0, Math.floor(st)));
    const hi = Math.min(2, lo + 1);
    const f = st - lo;
    const shakeFactorNow =
      ANGER_PLATE_SHAKE_TIERS[lo].shakeFactor +
      (ANGER_PLATE_SHAKE_TIERS[hi].shakeFactor - ANGER_PLATE_SHAKE_TIERS[lo].shakeFactor) * f;
    const shakeRotNow =
      ANGER_PLATE_SHAKE_TIERS[lo].shakeRotDeg +
      (ANGER_PLATE_SHAKE_TIERS[hi].shakeRotDeg - ANGER_PLATE_SHAKE_TIERS[lo].shakeRotDeg) * f;
    const amp = (shakeFactorNow * keyboardWidthNdc * 0.5) * boxW;
    draw.x += phase.shakeX * amp;
    // NDC y is up, the overlay's y is down.
    draw.y -= phase.shakeY * amp;
    // And a positive roll is counter-clockwise on screen, which is negative here for the same reason.
    draw.rotDeg = timing.shakeRotDeg > 0 ? phase.rotDeg * (shakeRotNow / timing.shakeRotDeg) : 0;
  }
  // Round 101: the level-up punch is one scalar on top of the phase's own scale, so the plate, the
  // badge (whose `k` is derived from `w`) and the FX envelope all move together.
  const plateHCss = (rect.height / 2) * boxH;
  const punchSmall = upgradePunchSmall(plateHCss, mount.viewport.width, mount.viewport.height);
  const scaleNow = phase.scale * upgradePunchFactor(mount.upgradePunchAt, advance.age, punchSmall);
  const w = (rect.width / 2) * boxW * scaleNow;
  const h = (rect.height / 2) * boxH * scaleNow;
  draw.width = w;
  draw.height = h;
  draw.scale = scaleNow;
  draw.opacity = phase.opacity;

  const layoutNow = mount.layout;
  const canvasW = Math.max(1, mount.canvasW);
  const canvasH = Math.max(1, layoutNow ? layoutNow.canvasH : 1);
  const sx = w / canvasW;
  const sy = h / canvasH;
  const plateInk = mount.frameInk
    ? {
        left: -w / 2 + mount.frameInk.left * sx,
        right: -w / 2 + mount.frameInk.right * sx,
        top: -h / 2 + mount.frameInk.top * sy,
        bottom: -h / 2 + mount.frameInk.bottom * sy,
      }
    : layoutNow
      ? {
          left: -w / 2 + layoutNow.ink.left * sx,
          right: -w / 2 + layoutNow.ink.right * sx,
          top: -h / 2 + layoutNow.ink.top * sy,
          bottom: -h / 2 + layoutNow.ink.bottom * sy,
        }
      : { left: -w / 2, right: w / 2, top: -h / 2, bottom: h / 2 };
  // The badge contacts the fixed reference row's painted ink, not the current row's changing ink.
  const platePaintTopLocal = mount.frameInk
    ? -h / 2 + mount.framePaintTop * sy
    : mount.paintTop > 0
      ? -h / 2 + mount.paintTop * sy
      : plateInk.top;
  // Round 95: lay the badge out before the FX frame so the arcs can wrap the whole component.
  const badgeDraw =
    settings.levelBadge && mount.line
      ? layoutBadge(mount, mount.line, layoutNow ? layoutNow.baseSize : 0, sx, plateInk, platePaintTopLocal, boxW, boxH, draw, mount.displayLevel)
      : null;
  let outgoingBadgeDraw: BadgeFrameDraw | null = null;
  if (badgeDraw && mount.transitionAt >= 0 && mount.outgoingLine) {
    const probeDraw = { ...draw };
    outgoingBadgeDraw = layoutBadge(
      mount,
      mount.outgoingLine,
      layoutNow ? layoutNow.baseSize : 0,
      sx,
      plateInk,
      platePaintTopLocal,
      boxW,
      boxH,
      probeDraw,
      mount.outgoingLevel,
    );
  }
  const union = plateComponentUnion(plateInk, badgeDraw ? badgeDraw.rect : null);

  ctx.setTransform(mount.dpr, 0, 0, mount.dpr, 0, 0);
  ctx.translate(draw.x, draw.y);
  if (phase.shake > 0) ctx.rotate((-draw.rotDeg * Math.PI) / 180);
  // Round 66: one reusable frame context for every effect, two fixed pass loops around `drawImage`
  // (`back` → plate → `front`). A disabled effect is released once and skipped; nothing here touches
  // the bake, the revision or the plate's visibility.
  const frame = mount.fxFrame;
  frame.ctx = ctx;
  frame.ageSec = advance.age;
  frame.started = advance.started;
  frame.hCss = plateHCss;
  frame.halfInkW = Math.max(1e-6, (union.ink.right - union.ink.left) / 2);
  frame.halfInkH = Math.max(1e-6, (union.ink.bottom - union.ink.top) / 2);
  frame.centerX = union.centerX;
  frame.centerY = union.centerY;
  frame.level = mount.runLevel;
  frame.plateOpacity = phase.opacity;
  frame.punchAt = mount.upgradePunchAt;
  frame.pass = 'back';
  for (let i = 0; i < mount.fx.length; i += 1) {
    const unit = mount.fx[i];
    if (!unit.isEnabled(settings)) {
      if (mount.fxEnabled[i]) {
        unit.release();
        mount.fxEnabled[i] = false;
      }
      continue;
    }
    if (!mount.fxEnabled[i] || advance.started) {
      unit.schedule(frame);
      mount.fxEnabled[i] = true;
    }
    unit.draw(frame);
  }
  const source = mount.copy ?? mount.canvas;
  // Round 85: a level-up row switch is a 120 ms cross-fade between two already-baked rows, sharing
  // this frame's quad. Nothing else about the run changes.
  let fadeT = 1;
  if (mount.transitionAt >= 0) {
    fadeT = Math.min(1, Math.max(0, (advance.age - mount.transitionAt) / 0.12));
  }
  if (mount.outgoingSource && fadeT < 1) {
    ctx.globalAlpha = phase.opacity * (1 - fadeT);
    ctx.drawImage(mount.outgoingSource, -w / 2, -h / 2, w, h);
  }
  ctx.globalAlpha = phase.opacity * (mount.outgoingSource ? fadeT : 1);
  if (source) ctx.drawImage(source, -w / 2, -h / 2, w, h);
  if (fadeT >= 1) {
    mount.outgoingSource = null;
    mount.outgoingLine = null;
    mount.transitionAt = -1;
  }
  ctx.globalAlpha = 1;
  frame.pass = 'front';
  for (let i = 0; i < mount.fx.length; i += 1) {
    if (mount.fxEnabled[i]) mount.fx[i].draw(frame);
  }
  // The badge is drawn last in this very transform (same translate/rotate/scale/opacity).
  if (badgeDraw) {
    const alpha = mount.outgoingSource && fadeT < 1 ? phase.opacity * fadeT : phase.opacity;
    ctx.globalAlpha = alpha;
    ctx.drawImage(badgeDraw.bake.canvas, badgeDraw.left, badgeDraw.top, badgeDraw.width, badgeDraw.height);
    if (outgoingBadgeDraw && fadeT < 1) {
      ctx.globalAlpha = phase.opacity * (1 - fadeT);
      ctx.drawImage(
        outgoingBadgeDraw.bake.canvas,
        outgoingBadgeDraw.left,
        outgoingBadgeDraw.top,
        outgoingBadgeDraw.width,
        outgoingBadgeDraw.height,
      );
    }
    ctx.globalAlpha = 1;
  }
}

/**
 * The plate's backstop (round 35). Privacy, sleep and being scruffed stop the grumpy block inside
 * `catEngine3d`, so `stepAngerPlate` stops being called — but the overlay is not part of the scene
 * any more, so there is no render hook to notice. Instead, the first visible frame of a stretch
 * starts one timer, due exactly when the gap since the last step reaches `staleMs`; if it fires and
 * the plate really has not been stepped since, the plate is hidden, otherwise it re-arms. So while
 * the cat is being driven it ticks about every `staleMs` (never per frame), and the moment the driver
 * stops, the plate is gone within `staleMs`. Hiding the plate any other way clears the timer.
 */
function armStale(mount: PlateMount): void {
  if (mount.staleTimer !== null) return;
  const timer = setTimeout(() => {
    mount.staleTimer = null;
    if (plateStale(mount.clock.age, mount.lastStepMs, nowMs())) {
      hideMount(mount);
      return;
    }
    if (mount.visible) armStale(mount);
  }, Math.max(0, mount.lastStepMs + ANGER_PLATE_POLICY.staleMs - nowMs()));
  // Under Node (the tests) a live timer would hold the process open for a shout it never shows.
  (timer as unknown as { unref?: () => void }).unref?.();
  mount.staleTimer = timer;
}

function clearStaleTimer(mount: PlateMount): void {
  const timer = mount.staleTimer;
  if (timer !== null) {
    clearTimeout(timer);
    mount.staleTimer = null;
  }
}

/**
 * The idle callback (round 34): bake the plate while the cat is calm, so the first angry frame finds
 * it waiting. The projection is the visible path's own (`projectPlate`) and the bake is the same
 * `bakeMount`; nothing here touches the clock, the placement or the fit report, and the overlay is
 * left untouched until an outburst draws into it.
 *
 * It bakes nothing — and that is by design, not a retry — when the plate was switched off in the
 * meantime, the camera the mount was made for has been replaced, there is no engine canvas to paint
 * on (plain Node, the wardrobe's thumbnail engine — round 35), or a shout has put the plate on screen
 * (round 37). Those end the warm-up for the mount, except the on-screen case: it leaves the slice owed
 * so the next calm frame can queue it again; an outburst that already baked the line it wants does not
 * end it either, since the pool may still be missing others (round 36).
 *
 * Round 36: **one line per slice.** A pool of several lines is several bakes, and a slice that did all
 * of them would hold the main thread for all of them at once. So the callback bakes the first line of
 * the pool that is not baked yet and leaves the mount `'idle'` when lines are still missing — the next
 * calm frame queues the next slice (`ANGER_PLATE_POOL`) — and marks it `'done'` when the pool is
 * complete.
 */
function warmMount(
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  mount: PlateMount,
  text: string,
): void {
  const settings = angerPlateSettings();
  if (!settings.enabled || MOUNTS.get(camera) !== mount || typeof document === 'undefined') {
    mount.warm = 'done';
    return;
  }
  // Round 37: a slice queued while calm must not land while a shout is on screen. It would spend
  // 9–15 ms on the frame that is painting the plate (32–34 ms with a cold font) and swap the line in
  // play for the one it bakes. Stay owed (`'idle'`), and the next calm frame queues it again.
  if (mount.visible) {
    mount.warm = 'idle';
    return;
  }
  // Round 41: a slice is a pool reader too — a stale generation is cleared before the read.
  syncContentRevision(mount);
  if (!readHost(mount)) {
    mount.warm = 'done';
    return;
  }
  const rect = projectPlate(
    camera,
    boardGroup,
    mount,
    settings,
    angerPlateTiming(ANGER_LEVEL.max - 1, settings.hold),
  );
  mount.dpr = readDpr();
  const rows = mountRows(text);
  const missing = rows.find((row) => !mount.pool.has(row.key));
  const baked =
    missing !== undefined && bakeMount(mount, missing, rect, (rect.width / 2) * mount.box.width * mount.dpr);
  const stillMissing = baked && mountRows(text).some((row) => !mount.pool.has(row.key));
  mount.warm = stillMissing ? 'idle' : 'done';
}

// Round 92: flip on with `setAngerPlateDebug(true)` to see badge supply transitions on a real run.
let angerPlateDebug = false;
export function setAngerPlateDebug(on: boolean): void {
  angerPlateDebug = on;
}
function badgeDebug(...parts: unknown[]): void {
  if (angerPlateDebug) console.debug('[anger-badge]', ...parts);
}

/** Queue one warm-up slice for a mount that is owed one. */
function queueWarm(
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  mount: PlateMount,
  text: string,
): void {
  mount.warm = 'queued';
  // Round 41: the callback belongs to the generation it was queued under. If the content moved on
  // before the idle time arrived, drop it and stay owed — the next calm frame queues the new rows.
  const revision = contentRevision;
  whenIdle(() => {
    if (revision !== contentRevision) {
      if (mount.warm === 'queued') mount.warm = 'idle';
      return;
    }
    warmMount(camera, boardGroup, mount, text);
  });
}

/**
 * Called once per frame from the grumpy block in `catEngine3d`. When the cat is calm this is a few
 * comparisons and no allocation. The plate is baked once per line per mount: ahead of the outburst that wants it, in
 * idle slices, whenever they get there first (round 34, `ANGER_PLATE_WARM`); otherwise on the first
 * frame that needs it. Every later outburst reuses its line's bake unless the placement outgrew the
 * canvas it was baked at. While a plate is on screen, every frame paints it into the overlay canvas
 * (round 35, `ANGER_PLATE_OVERLAY`). Which line a shout gets is not decided here — the caller passes
 * it (round 36, `ANGER_PLATE_POOL`).
 *
 * `scene` has not been used since round 35 — the plate is no longer an object in it — and stays in
 * the signature because the engine's call site does not change.
 *
 * **The return value is the plate's half of the anger contract (round 31):** how many seconds the run
 * this frame belongs to stays on screen — `popMs + holdMs + fadeMs`, from the **locked**
 * `PlateClock.timing` of the run, not from the setting in force right now — or **0** when no plate is in
 * play, i.e. the switch is off, the plate was never built, or there is no canvas to show it on. The
 * caller hands it straight to `outburstOver(…, plateSec)`, which is what makes the cat stop being
 * angry on the very frame the plate finishes its fade instead of on a cap of its own.
 *
 * One number, one source: the engine never re-adds the three durations, and this function is the only
 * place that knows which table a run is walking (a 「持续」 changed mid-shout keeps the old value, so
 * the anger keeps it too — see `PlateClock.timing`).
 */
export function stepAngerPlate(
  THREE_: ThreeNamespace,
  _scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  crossSince: number,
  dt: number,
  text: string,
  /** The live anger level (0…3) this frame; the run caps it with the locked manual tier. */
  level = 0,
  /**
   * Round 83: the engine's per-frame facts object (one per engine, mutated in place). `typing` is the
   * input — while true the run's remaining hold is topped back up to `holdMs`; the three outputs say
   * whether a plate could run, whether a run is on screen, and whether this is the frame its fade
   * ended (the level clears that same frame).
   */
  run: AngerPlateRunFacts | null = null,
  /**
   * Round 101: the desk hop's current vertical offset in world units. The plate is projected off the
   * board, so this is the same motion; folding it into the fit's worst frame keeps the plate inside
   * the window while the desk is displaced.
   */
  deskHopY = 0,
): number {
  if (run) {
    run.available = false;
    run.active = false;
    run.ended = false;
    run.plateSec = 0;
  }
  // Round 37: take out overlays whose engine canvas was replaced (a 2D ↔ 3D switch). The mount that
  // owned one belongs to the disposed camera and is never stepped again, so this is the only place
  // that can reclaim it.
  reclaimDetachedOverlays();
  // The switch is read **before** the mount is looked up, let alone created: with the plate off there
  // is no mount, no bake and no projection — the whole feature is this branch, plus one
  // `hideMount` if it was switched off while a plate was still on screen (LOCAL_FORK.md #23).
  const settings = angerPlateSettings();
  const existing = MOUNTS.get(camera);
  // Round 41: first pool reader — a new generation is applied before anything reads `mount.pool`.
  // A visible plate is exempt inside `syncContentRevision` (its row is locked until it hides).
  if (existing) syncContentRevision(existing);
  // Round 104: Edge-Peek (and its drag preview) hides the whole plate component. An existing run
  // ends on this very frame — `hideMount` clears the overlay and FX — and with no mount nothing is
  // created or baked. While suppressed the clock follows `crossSince`, so a shout that starts (or
  // churns) during the peek is not replayed on return: only a genuinely new crossSince after the
  // return starts a plate. `plateSec` stays 0, so `outburstOver` uses its no-plate cap/early rules.
  if (run?.peekSuppressed) {
    if (existing) {
      if (existing.visible) hideMount(existing);
      existing.clock.seen = crossSince;
      existing.clock.primed = true;
      // No new run started on this frame; a test (or any reader) must not see the last visible
      // frame's `started` flag and mistake the suppression for a replay.
      existing.advance.started = false;
    }
    run.available = true;
    return 0;
  }
  if (!settings.enabled) {
    if (existing && existing.visible) hideMount(existing);
    // `0` = "the plate has no say": `outburstOver` runs its own cap/early rules, which are exactly the
    // pre-plate rules, so switching the plate off leaves the outburst length untouched.
    return 0;
  }

  let mount = existing;
  if (!mount) {
    // Round 66: each mount owns one instance of every effect (their state lives in those files).
    const fx = createPlateFx();
    mount = {
      clock: createPlateClock(),
      advance: { phase: createPlatePhase(), started: false, age: -1, timing: ANGER_PLATE_TIMING },
      lastStepMs: 0,
      text: '',
      line: null,
      canvas: null,
      copy: null,
      layout: null,
      canvasW: 0,
      copyW: 0,
      pool: new Map(),
      key: null,
      lockedRow: null,
      revision: contentRevision,
      warm: 'idle',
      bakes: 0,
      visible: false,
      overlay: null,
      host: null,
      box: { left: 0, top: 0, width: 0, height: 0 },
      dpr: 1,
      draw: { x: 0, y: 0, rotDeg: 0, width: 0, height: 0, scale: 0, opacity: 0 },
      // Round 94: the strength tier is no longer a user setting — the fit always measures the highest
      // level's tier (高, index 2), and the live level ramps the shake itself.
      runManualTier: ANGER_LEVEL.max - 1,
      runFollow: true,
      runLevel: 0,
      shakeTier: 0,
      rawLevel: 0,
      rawLevelPrev: 0,
      displayLevel: 0,
      outgoingLevel: 0,
      frameLayout: null,
      frameInk: null,
      framePaintTop: 0,
      upgradePunchAt: -1,
      runRowIndex: -1,
      pendingRow: null,
      pendingLevel: 0,
      outgoingSource: null,
      transitionAt: -1,
      badgePool: new Map(),
      outgoingLine: null,
      paintTop: 0,
      paintBottom: 0,
      fadeShift: 0,
      fx,
      fxEnabled: fx.map(() => false),
      fxFrame: {
        ctx: null,
        pass: 'back',
        ageSec: -1,
        started: false,
        hCss: 0,
        halfInkW: 0,
        halfInkH: 0,
        level: 0,
        plateOpacity: 1,
        centerX: 0,
        centerY: 0,
        punchAt: -1,
      },
      staleTimer: null,
      viewport: { width: 0, height: 0 },
      scratch: createPlateScratch(THREE_),
      boardNdc: { left: 0, right: 0, top: 0, bottom: 0 },
      baseNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      scaledNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      offsetNdc: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      fit: {
        scale: 1,
        requested: 1,
        clamped: false,
        shiftX: 0,
        shiftY: 0,
        offsetX: 0,
        offsetY: 0,
        effectiveOffsetX: 0,
        effectiveOffsetY: 0,
        offsetClamped: false,
      },
    };
    MOUNTS.set(camera, mount);
    // Round 34: have the bake ready before the first outburst needs it — see `ANGER_PLATE_WARM`. One
    // idle callback at a time per mount, and it only ever bakes lines that are not baked yet.
    queueWarm(camera, boardGroup, mount, text);
  }
  // Calm: nothing started, nothing running. This is the whole per-frame cost of the feature — plus,
  // while the pool is still short of a line (round 36), queueing the next warm-up slice.
  if (mount.clock.primed && mount.clock.age < 0 && crossSince === mount.clock.seen) {
    if (run) run.available = true;
    if (mount.warm === 'idle') queueWarm(camera, boardGroup, mount, text);
    return 0;
  }

  // Read *before* `advancePlate` primes the clock: the very first call for this mount only remembers
  // `crossSince` (so a shout that was already running when the plate was switched on does not graft a
  // plate onto itself), and that frame must answer `0` — no plate is on screen and none is coming for
  // this outburst.
  const firstCall = !mount.clock.primed;
  // Round 78: the manual cap and the follow switch lock at the shout start; the live level does not.
  // The fit below always measures the run's highest possible level (`manual + 1`), which is exactly
  // `runManualTier`'s shake tier, so a mid-shout level rise can never leave the frame.
  const startsNow = !firstCall && crossSince !== mount.clock.seen;
  if (startsNow) {
    // Round 94: no manual tier any more; the run reserves the highest level's clearance.
    mount.runManualTier = ANGER_LEVEL.max - 1;
    mount.runFollow = true;
    mount.runLevel = angerEffectiveLevel(level);
    mount.shakeTier = angerLevelShakeTier(mount.runLevel);
    mount.fadeShift = 0;
    mount.upgradePunchAt = -1;
  }
  // 「强度」 picks the timing table (the run's cap, and its max-clearance tier) and 「持续」 its hold.
  // The live level only ramps the shake **amplitude/roll** inside `drawOverlay`; pop, hold and fade
  // stay on this table and are never replayed by a level change.
  const timing = angerPlateTiming(ANGER_LEVEL.max - 1, settings.hold);
  // Round 87: two seconds without a real key (or a level already at 0) ends the run **early** — the
  // remaining hold is skipped and the ordinary 260 ms fade starts on this frame. Only the hold is
  // cut: pop, bake, position, arcs and the clock's other fields are untouched, and the shot's own
  // length is reported on the fade-end frame so `outburstOver` closes with the plate.
  if (
    mount.visible &&
    mount.clock.age >= 0 &&
    (run?.silentSec ?? 0) >= angerLevelChargeSec()
  ) {
    const runTable = mount.clock.timing;
    const fadeStart = (runTable.popMs + runTable.holdMs + mount.clock.holdBonus) / 1000;
    if (mount.fadeShift === 0 && mount.clock.age < fadeStart) {
      // Keep the real age untouched; only the phase jumps forward, so the fade-end frame can report
      // the true elapsed time (the review's `cutAt` was a skipped age, not real time).
      mount.fadeShift = fadeStart - mount.clock.age;
    }
  }
  // Round 89: the one number this frame reports. Visible frames plan to `pop + hold + holdBonus +
  // fade` (the hold bonus included, so a topped-up run is never reported short); the fade-end frame
  // reports the real elapsed age below. The same scalar goes to `run.plateSec` and the return value.
  const ageBefore = mount.clock.age;
  const advance = advancePlate(mount.clock, dt, crossSince, timing, mount.advance, run?.typing === true, mount.fadeShift);
  // The run's own table, not the one just read: a hold changed while this plate is on screen must
  // not stretch or cut this appearance, and the entrance and the placement are part of that
  // appearance (`PlateClock.timing`). It is also what this frame answers with, so the anger and the
  // plate are cut to the same length even when the setting moved mid-shout.
  const runTiming = advance.timing;
  // Live level → effective level each frame, with a 150 ms-per-tier scalar ramp for the shake.
  mount.runLevel = angerEffectiveLevel(level);
  mount.shakeTier = angerLevelShakeRamp(mount.shakeTier, angerLevelShakeTier(mount.runLevel), dt);
  // A genuine rise queues the next row and its badge level. `level` can reset to 0 mid-run; the
  // displayed component keeps its level until the shared row transition or the shared hide.
  const rawLevel = Math.max(0, Math.min(3, Math.round(level) || 0));
  if (startsNow) {
    mount.rawLevelPrev = rawLevel;
    mount.displayLevel = rawLevel;
  }
  if (rawLevel > mount.rawLevelPrev) {
    // Round 101: only 1→2 and 2→3 punch; LV0→1 already owns the plate's opening pop.
    if (mount.rawLevelPrev >= 1 && advance.age >= 0) mount.upgradePunchAt = advance.age;
    mount.rawLevelPrev = rawLevel;
    const rows = mountRows(text);
    const at = rows.findIndex((candidate) => candidate.key === mount.key);
    const next = rows.length > 1 ? rows[at >= 0 ? (at + 1) % rows.length : 0] : null;
    if (next && next.key !== mount.key) {
      mount.pendingRow = next;
      mount.pendingLevel = rawLevel;
    } else {
      mount.outgoingLevel = mount.displayLevel;
      mount.displayLevel = rawLevel;
    }
  } else if (rawLevel < mount.rawLevelPrev) {
    mount.rawLevelPrev = rawLevel;
  }
  mount.rawLevel = rawLevel;
  // The run's current planned end: its locked table's pop/hold/fade plus the hold the typist has
  // earned. This is what a visible frame reports.
  const plannedSec =
    (runTiming.popMs + runTiming.holdMs + mount.clock.holdBonus + runTiming.fadeMs) / 1000;
  if (!advance.phase.visible) {
    // The real time that passed from the shout's start to the fade ending. `advance.age` is already
    // -1 on this frame, so take the age the clock reached (previous age + this dt); the 2 s early
    // cut jumps the age, and this reports the shortened run instead of the theoretical hold.
    const endedSec = firstCall ? 0 : Math.max(0, ageBefore >= 0 ? ageBefore : 0) + Math.max(0, dt);
    if (run) {
      run.available = true;
      // `mount.visible` is still the previous frame's: the fade ended on this frame exactly then.
      run.ended = mount.visible;
      run.plateSec = endedSec;
    }
    if (mount.visible) hideMount(mount);
    // The same scalar the facts carry: the engine closes the outburst on this very frame.
    return endedSec;
  }
  if (run) run.plateSec = plannedSec;

  // Project once: the bake size, the min-size floor, the owner's multiplier and the shake amplitude
  // all come off it. Every buffer is the mount's, so a visible frame allocates nothing (see
  // `PlateMount`).
  const rect = projectPlate(camera, boardGroup, mount, settings, runTiming, deskHopY);
  const fit = mount.fit;
  const keyboardWidthNdc = Math.max(1e-6, mount.boardNdc.right - mount.boardNdc.left);
  // Relay a changed answer to the menu (round 33, `onAngerPlateFit`): three comparisons, and a
  // call only on the frames where one of them flipped.
  if (
    fitListener &&
    (REPORTED_FIT.scale !== fit.scale ||
      REPORTED_FIT.requested !== fit.requested ||
      REPORTED_FIT.clamped !== fit.clamped ||
      REPORTED_FIT.offsetX !== fit.offsetX ||
      REPORTED_FIT.offsetY !== fit.offsetY ||
      REPORTED_FIT.effectiveOffsetX !== fit.effectiveOffsetX ||
      REPORTED_FIT.effectiveOffsetY !== fit.effectiveOffsetY ||
      REPORTED_FIT.offsetClamped !== fit.offsetClamped)
  ) {
    REPORTED_FIT.scale = fit.scale;
    REPORTED_FIT.requested = fit.requested;
    REPORTED_FIT.clamped = fit.clamped;
    REPORTED_FIT.offsetX = fit.offsetX;
    REPORTED_FIT.offsetY = fit.offsetY;
    REPORTED_FIT.effectiveOffsetX = fit.effectiveOffsetX;
    REPORTED_FIT.effectiveOffsetY = fit.effectiveOffsetY;
    REPORTED_FIT.offsetClamped = fit.offsetClamped;
    fitListener(REPORTED_FIT);
  }

  // The engine canvas this plate is painted on (round 35). Without one — no document, or the 2D pet
  // is showing — there is no plate, and nothing is baked for it either.
  const host = readHost(mount);
  if (!host) {
    if (mount.visible) hideMount(mount);
    return 0;
  }
  mount.dpr = readDpr();
  const deviceWidth = (rect.width / 2) * mount.box.width * mount.dpr;
  // Round 85: a queued level-up row switches as soon as its bake exists. The switch only swaps the
  // `drawImage` source over 120 ms — the clock, arcs, shake, holdBonus and fit are not touched, and
  // nothing is baked here (`pendingRow` waits for the idle warm-up otherwise).
  if (mount.runRowIndex < 0) mount.runRowIndex = plateLine;
  if (mount.pendingRow) {
    const nextBake = mount.pool.get(mount.pendingRow.key);
    if (nextBake) {
      if (mount.key !== nextBake.key) {
        mount.outgoingSource = mount.copy ?? mount.canvas;
        mount.outgoingLine = mount.line;
        mount.outgoingLevel = mount.displayLevel;
        mount.displayLevel = mount.pendingLevel;
        mount.transitionAt = advance.age;
        useBake(mount, nextBake);
        mount.lockedRow = mount.pendingRow;
        mount.runRowIndex += 1;
      }
      mount.pendingRow = null;
      mount.pendingLevel = 0;
    }
  }
  // Round 41: pick the row this frame draws. While a run is on screen its row is locked, so a content
  // edit that arrives mid-shout waits for the next one; the first frame selects from the current rows
  // (the rotation cursor first, which is what tells two rows with the same text apart).
  const row =
    mount.visible && mount.lockedRow ? mount.lockedRow : rowForText(mountRows(text), text);
  // A row that is already in the pool — warmed up, or shown by an earlier shout — is reused as it is.
  const hit = mount.pool.get(row.key);
  if (hit && mount.key !== row.key) useBake(mount, hit);
  if (!hit || plateBakeStale(hit, rect, mount.viewport.width)) {
    // Nothing baked for this row yet, or what was baked is too coarse for the placement now. In the
    // latter case every row of the pool is: they were all baked at the same size, so they all go.
    if (hit) releaseBakes(mount);
    bakeMount(mount, row, rect, deviceWidth);
    // No bake means no plate on screen (no 2d context) — the outburst is not held hostage to it.
    if (mount.key !== row.key || !mount.canvas) return 0;
  } else if (plateCopyStale(hit, deviceWidth)) {
    makeCopy(hit, deviceWidth);
    useBake(mount, hit);
  }

  const ctx = syncOverlay(mount, host);
  // No 2d context on the overlay: same answer as no bake.
  if (!ctx) return 0;
  mount.lastStepMs = nowMs();
  drawOverlay(ctx, mount, advance, rect, keyboardWidthNdc, runTiming, settings);
  mount.overlay!.style.visibility = 'visible';
  // Round 41: lock this run to this row until `hideMount`.
  mount.lockedRow = row;
  mount.visible = true;
  if (run) {
    run.available = true;
    run.active = true;
  }
  armStale(mount);
  return plannedSec;
}
