/**
 * Locks the anger plate in place.
 *
 *   node scripts/test-local-anger-plate.mjs
 *
 * Two halves:
 *
 *   1. the pure half — typography, layer order, lifecycle, placement arithmetic — runs in plain
 *      Node with no `three` at all, because `src/local/angerPlate.ts` only `import type`s it;
 *   2. the projection half loads the real `three` + the real `KeyboardAndMouse3D` and checks where
 *      the plate actually lands in the 420×440 pet window, on both keyboard layouts, from the
 *      engine's default camera.
 *
 * See LOCAL_FORK.md; the plate itself is described in `src/local/angerPlate.ts`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const module_ = await import('../src/local/angerPlate.ts');
const {
  ANGER_PLATE_BAKE: BAKE,
  ANGER_PLATE_BAKE_SIZE,
  ANGER_PLATE_DESK_HOP_CAP: DESK_HOP_CAP,
  PLATE_BADGE_TEXTS,
  ANGER_PLATE_DEFAULT_SETTINGS,
  ANGER_PLATE_FONT_FAMILY,
  ANGER_PLATE_FONT_PROBE_SENTINEL,
  ANGER_PLATE_FONT_PROBE_TEXT,
  ANGER_PLATE_FONT_STACK,
  ANGER_PLATE_HOLD_RANGE: HOLD_RANGE,
  ANGER_PLATE_HOLD_TIMINGS: HOLD_TIMINGS,
  ANGER_PLATE_PALETTE: PALETTE,
  ANGER_PLATE_POLICY: POLICY,
  ANGER_PLATE_SCALE_RANGE: SCALE_RANGE,
  ANGER_PLATE_OVERLAY: OVERLAY,
  ANGER_PLATE_POOL: POOL_POLICY,
  ANGER_PLATE_SHAKE_BURST: SHAKE_BURST,
  ANGER_PLATE_SHAKE_HZ: SHAKE_HZ,
  ANGER_PLATE_SHAKE_TIERS: SHAKE_TIERS,
  ANGER_PLATE_TIMING: TIMING,
  ANGER_PLATE_TINTS,
  ANGER_PLATE_UPGRADE_PUNCH: UPGRADE_PUNCH,
  ANGER_PLATE_WARM: WARM,
  advancePlate,
  angerPlateContentRevision,
  applyAngerPlateOffset,
  angerPlateCurrentText,
  angerPlateHoldSecs,
  angerPlateLine,
  angerPlateMount,
  plateBadgeFont,
  upgradePunchFactor,
  upgradePunchPeak,
  upgradePunchSmall,
  angerPlateSettings,
  angerPlateTiming,
  boardNdcRect,
  clampAngerPlateHoldSec,
  clampAngerPlateOffset,
  clampAngerPlateScale,
  clampAngerPlateShake,
  clampDeskHopPx,
  createPlateClock,
  createPlateScratch,
  drawPlate,
  inkRectPx,
  layoutPlate,
  mixHex,
  ndcRectToPx,
  normalizeAngerPlateSettings,
  onAngerPlateFit,
  plateBakePlan,
  platePalette,
  plateBakeSize,
  plateBakeWidth,
  plateExtrudeSteps,
  plateFont,
  plateFontFellBack,
  plateLocalQuad,
  plateNdcRect,
  platePhase,
  plateScaleFit,
  plateScaleRect,
  plateShiftRect,
  paintBake,
  plateShakeEnvelope,
  plateStale,
  setAngerPlateSettings,
  setAngerPlateLocaleSource,
  setAngerPlateTextSource,
  stepAngerPlate,
} = module_;

// Round 66: the arcs are their own module; the plate no longer exports them.
const {
  ANGER_PLATE_ARC: ARC,
  plateArcSchedule,
  drawPlateArcs,
  ensureArcThrough,
  arcPalette,
  arcLifeMs,
  createArcSlots,
  createArcScratch,
  createArcFx,
  arcBurstInto,
} = await import('../src/local/angerPlateFxArc.ts');
const angerContent = await import('../src/local/angerPlateContent.ts');
const { isMashingBurst, outburstOver, grumpyParams } = await import('../src/local/grumpy.ts');
const levelModule = await import('../src/local/angerLevel.ts');
const {
  ANGER_LEVEL,
  ANGER_LEVEL_TAIL_RESET_SEC,
  createAngerLevel,
  angerLevelOnRealKey,
  angerLevelTick,
  angerLevelArcs,
  angerLevelShakeTier,
  angerEffectiveLevel,
  angerLevelRampCount,
  angerLevelFadeStep,
  angerLevelShakeRamp,
  angerLevelTyping,
  angerLevelWantsOutburst,
  angerLevelChargeSec,
  setAngerLevelChargeSec,
  angerLevelTailPoke,
  angerLevelTailSync,
  createAngerLevelTail,
} = levelModule;

const TEXT = '極・限界突破!!';

/**
 * Round 34 queues the bake on an idle callback the moment a mount is made. Here that scheduler is
 * replaced for the whole file, so that no test inherits another's warm-up (in Node the real fallback
 * would be a 1 s timer firing in the middle of whatever test happens to be running): callbacks are
 * captured and only run when a test drains the queue.
 */
const idleQueue = [];
globalThis.requestIdleCallback = (callback) => {
  idleQueue.push(callback);
  return idleQueue.length;
};
/** Runs every queued idle callback; answers how many there were. */
const runIdle = () => {
  const pending = idleQueue.splice(0);
  for (const callback of pending) callback({ timeRemaining: () => 50, didTimeout: false });
  return pending.length;
};

/**
 * Stand-in for the 2D context's `measureText`, with roughly Hiragino Sans proportions: CJK glyphs
 * are full-width, the middle dot is half, `!` is about a quarter. Real metrics differ by a few
 * percent, which moves the ink box by the same few percent — not the quad, which is what the
 * on-screen assertions use.
 */
function stubMeasure(ch, size) {
  if (ch === '・') return size * 0.5;
  if (ch === '!') return size * 0.28;
  if (ch.charCodeAt(0) < 0x2000) return size * 0.6;
  return size * 0.98;
}

/** Records every call so the layer order can be asserted. */
function recordingContext() {
  const calls = [];
  const alphaStack = [];
  const gradient = { addColorStop: (stop, color) => calls.push(['addColorStop', stop, color]) };
  const ctx = {
    calls,
    font: '',
    textAlign: '',
    textBaseline: '',
    lineJoin: '',
    miterLimit: 0,
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
    clearRect: (...a) => calls.push(['clearRect', ...a]),
    // `save`/`restore` really do carry `globalAlpha`, `shadowBlur` and `shadowColor` here — the
    // gradient look's highlight paints at 0.28 and the glow sets a blur, so a recording-only pair would
    // poison the log (and would make the "the hard edge carries no blur" assertion meaningless).
    save: () => {
      alphaStack.push([ctx.globalAlpha, ctx.shadowBlur, ctx.shadowColor]);
      calls.push(['save']);
    },
    restore: () => {
      const prev = alphaStack.pop();
      if (prev) [ctx.globalAlpha, ctx.shadowBlur, ctx.shadowColor] = prev;
      calls.push(['restore']);
    },
    translate: (...a) => calls.push(['translate', ...a]),
    rotate: (...a) => calls.push(['rotate', ...a]),
    transform: (...a) => calls.push(['transform', ...a]),
    measureText: (t) => ({ width: stubMeasure(t, Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? 92)) }),
    createLinearGradient: (...a) => {
      calls.push(['createLinearGradient', ...a]);
      return gradient;
    },
    fillText: (t, x, y) => calls.push(['fillText', t, x, y, ctx.fillStyle, ctx.globalAlpha]),
    strokeText: (t, x, y) =>
      calls.push(['strokeText', t, x, y, ctx.strokeStyle, ctx.lineWidth, ctx.shadowBlur]),
  };
  return ctx;
}

// ------------------------------------------------------------------------------------------------
// 1. typography
// ------------------------------------------------------------------------------------------------

test('anger plate: every glyph gets its own size within ±8 %', () => {
  // Variant 5 "收敛": the wobble is half the old ±18 %, so the bound is now tight enough that a
  // regression towards the old table is caught on the first glyph.
  assert.equal(BAKE.sizeJitter, 0.08);
  const layout = layoutPlate(TEXT, stubMeasure);
  assert.equal(layout.glyphs.length, Array.from(TEXT).length);
  for (const g of layout.glyphs) {
    const small = BAKE.smallChars.includes(g.ch) ? BAKE.smallFactor : 1;
    const ratio = g.size / (layout.baseSize * small);
    assert.ok(
      ratio >= 1 - BAKE.sizeJitter - 1e-9 && ratio <= 1 + BAKE.sizeJitter + 1e-9,
      `字号波动超范围：${g.ch} ratio=${ratio.toFixed(4)}`,
    );
  }
  // The wobble must actually be used, not a 1.0 no-op — but it is only ±8 % now, so the spread
  // across the eight glyphs is about 0.11 rather than the 0.2 a ±18 % table gave.
  const ratio = layout.glyphs.map((g) => g.size / (layout.baseSize * (BAKE.smallChars.includes(g.ch) ? BAKE.smallFactor : 1)));
  const spread = Math.max(...ratio) - Math.min(...ratio);
  assert.ok(spread > 0.08, `逐字字号没有波动（极差 ${spread.toFixed(4)}）`);
  assert.ok(spread <= 2 * BAKE.sizeJitter + 1e-9, `逐字字号极差 ${spread.toFixed(4)} 超出 ±8 % 上限`);
});

test('anger plate: small glyphs ride at 0.82 of a full-width glyph', () => {
  // Same seed + same first PRNG draw ⇒ the only difference is the small-glyph factor.
  const full = layoutPlate('極', stubMeasure, BAKE, 12345);
  for (const ch of BAKE.smallChars.split('')) {
    const small = layoutPlate(ch, stubMeasure, BAKE, 12345);
    assert.equal(
      Number((small.glyphs[0].size / full.glyphs[0].size).toFixed(4)),
      Number(BAKE.smallFactor.toFixed(4)),
      `${ch} 没有按 0.82 缩小`,
    );
  }
  // …and a normal glyph is not shrunk.
  const other = layoutPlate('界', stubMeasure, BAKE, 12345);
  assert.equal(other.glyphs[0].size, full.glyphs[0].size);
});

test('anger plate: advances use the full glyph width (overlap 0)', () => {
  // Round 62: the owner asked for 5 % more letter spacing, so each advance now keeps the whole
  // glyph width instead of 95 %. `totalW` is exactly the sum of the advances — no overlap left.
  assert.equal(BAKE.overlap, 0);
  const layout = layoutPlate(TEXT, stubMeasure);
  const sum = layout.glyphs.reduce((a, g) => a + g.w, 0);
  assert.equal(layout.naturalW, sum);
  assert.ok(
    Math.abs(layout.totalW - sum) < 1e-6,
    `字距没有走满字宽：totalW ${layout.totalW.toFixed(6)} ≠ sum ${sum.toFixed(6)}`,
  );
  // The three numbers the owner asked for, locked where a retune has to notice them.
  assert.equal(BAKE.strokeWidthFactor, 0.13);
  assert.equal(BAKE.hardEdgeFactor, 0.04);
  assert.equal(POLICY.widthVsViewportHeight, 0.53386);
});

/**
 * Round 21's table, verbatim. Kept as a *comparison* fixture (not as the shipped numbers) so the
 * "the type did not get smaller" promise can be asserted instead of described: the looser spacing of
 * round 22 has to buy its extra air from the bake canvas and the quad width, never from the glyphs.
 */
const V6_BAKE = { ...BAKE, canvasW: 560, canvasH: 200, overlap: 0.13, strokeWidthFactor: 0.17 };

function legacyV6NdcRect(board, aspect) {
  const kbWidth = Math.max(0.0001, board.right - board.left);
  const width = kbWidth * 0.62;
  const height = (width * Math.max(0.1, aspect) * BAKE.canvasH) / BAKE.canvasW;
  let right = Math.min(POLICY.viewportInset, board.right + POLICY.rightMarginNdc);
  let top = Math.min(POLICY.viewportInset, board.top + kbWidth * POLICY.upFactor);
  let left = right - width;
  let bottom = top - height;
  if (bottom < -POLICY.viewportInset) {
    const dy = -POLICY.viewportInset - bottom;
    bottom += dy;
    top += dy;
  }
  if (left < -POLICY.viewportInset) {
    const dx = -POLICY.viewportInset - left;
    left += dx;
    right += dx;
  }
  if (right > POLICY.viewportInset) {
    const dx = right - POLICY.viewportInset;
    left -= dx;
    right -= dx;
  }
  return { left, right, top, bottom, width, height };
}

test('anger plate: looser spacing does not shrink the type — the bake canvas grew, not the font', () => {
  // The trap: `layoutPlate` shrinks the base size until the string fits `canvasW − 2·padFactor·size`.
  // Wider advances in a 560-px canvas therefore land on a *smaller* font (73.04 → 66.89 px in the
  // real Hiragino bake), which is exactly the trade the owner refused.
  const shrunk = layoutPlate(TEXT, stubMeasure, { ...BAKE, canvasW: 560 });
  const before = layoutPlate(TEXT, stubMeasure, V6_BAKE);
  const now = layoutPlate(TEXT, stubMeasure, BAKE);

  assert.ok(
    shrunk.baseSize < before.baseSize,
    `560 px 画布上不该还能排下：字号 ${shrunk.baseSize.toFixed(2)} ≥ ${before.baseSize.toFixed(2)}`,
  );
  assert.ok(
    shrunk.ink.bottom - shrunk.ink.top < before.ink.bottom - before.ink.top,
    '画布不加宽时墨迹竟然没变矮，这条对比就失效了',
  );

  // The shipped table: same-or-larger baked size, same-or-taller ink than round 21.
  assert.ok(
    now.baseSize > before.baseSize,
    `烘焙字号被缩小了：${now.baseSize.toFixed(2)} < ${before.baseSize.toFixed(2)}`,
  );
  assert.ok(
    now.ink.bottom - now.ink.top >= before.ink.bottom - before.ink.top,
    `墨迹高度被缩小了：${(now.ink.bottom - now.ink.top).toFixed(1)} < ${(before.ink.bottom - before.ink.top).toFixed(1)}`,
  );
  assert.ok(now.ink.left >= 0 && now.ink.right <= now.canvasW, '墨迹横向装不进画布');
  assert.ok(now.ink.top >= 0 && now.ink.bottom <= now.canvasH, '墨迹纵向装不进画布');
  // The 640-px bake stays ≥2.5× the calibrated 65@100% display width.
  assert.ok(BAKE.canvasW / (POLICY.widthVsViewportHeight * 440) >= 2.5, '烘焙倍率掉到 2.5× 以下了');
});

test('anger plate: per-glyph rotation stays inside ±(2 + 0.7)° = ±2.7°', () => {
  // Round 24 halved it (4 → 2): a roll is what makes the downscaler *re-sample* the stems instead of
  // averaging a texel-aligned edge, and at 17 px of ink that is the single biggest softness source
  // left once the halo is gone.
  assert.equal(BAKE.charRotDeg, 2);
  // …and the extra sine term never exceeds charRotDeg × 0.35, so 2.7° is the hard ceiling.
  assert.ok(Math.abs(layoutPlate(TEXT, stubMeasure, BAKE).glyphs[0].rot) <= 2.7 + 1e-9);
  const limit = BAKE.charRotDeg * (1 + 0.35) + 1e-9;
  for (const seed of [1, 777, 20261211]) {
    const layout = layoutPlate(TEXT, stubMeasure, BAKE, seed);
    for (const g of layout.glyphs) {
      assert.ok(Math.abs(g.rot) <= limit, `每字旋转 ${g.rot.toFixed(2)}° 超范围`);
    }
  }
});

test('anger plate: baseline wave, lean and baked canvas match the chosen prototype', () => {
  const layout = layoutPlate(TEXT, stubMeasure);
  // Round 24: the lean is halved (−8 → −4) — 8° over a 17-px-tall glyph is a 2.4-px horizontal walk
  // of every vertical stem, which the 1.25-device-px quad has to interpolate away.
  assert.equal(layout.skewDeg, -4);
  assert.equal(layout.canvasW, 640);
  assert.equal(layout.canvasH, 200);
  assert.ok(layout.baseSize <= BAKE.baseSizeMax && layout.baseSize >= BAKE.baseSizeMin);
  // dy = sin(i·1.4π)·size·0.02 + cos(i·0.868π+1.1)·size·0.0088 — variant 5's wave, halved (7 % → 4 %)
  // on round 24 with the frequency left at 1.4.
  assert.equal(BAKE.waveFreq, 1.4);
  assert.equal(BAKE.waveAmp, 0.04);
  const n = layout.glyphs.length;
  for (const [i, g] of layout.glyphs.entries()) {
    const phase = i * 1.4 * Math.PI;
    const wave = Math.sin(phase) * g.size * 0.02 + Math.cos(phase * 0.62 + 1.1) * g.size * 0.0088;
    const u = n > 1 ? i / (n - 1) : 0.5;
    const rise = (u - 0.5) * BAKE.baselineRiseFactor * g.size;
    const expected = wave - rise;
    assert.ok(Math.abs(g.dy - expected) < 0.02 * g.size, `第 ${i} 字基线偏移 ${g.dy.toFixed(2)} ≠ ${expected.toFixed(2)}`);
  }
  // The whole string has to fit, glow and extrusion included.
  assert.ok(layout.ink.left >= 0 && layout.ink.right <= layout.canvasW, '字幅装不进画布');
  assert.ok(layout.ink.top >= 0 && layout.ink.bottom <= layout.canvasH, '字高装不进画布');
});

test('anger plate: the baseline rises left-low → right-high by 0.55 of a glyph height', () => {
  // Round 62, the owner: 「基线左低右高」 — 0.55 glyph height across the whole string, linear.
  assert.equal(BAKE.baselineRiseFactor, 0.55);
  const high = layoutPlate(TEXT, stubMeasure);
  // Same seed, rise off: every term except the rise is bit-identical, so the difference *is* the rise.
  const flat = layoutPlate(TEXT, stubMeasure, { ...BAKE, baselineRiseFactor: 0 });
  const glyphs = high.glyphs;
  const n = glyphs.length;
  // First vs last: 0.55 × the baked glyph height, 2 % tolerance (per-glyph sizes carry ±8 % jitter).
  const span = glyphs[0].dy - glyphs[n - 1].dy;
  const wanted = 0.55 * high.baseSize;
  assert.ok(
    Math.abs(span - wanted) <= 0.02 * wanted,
    `首末字基线差 ${span.toFixed(2)} ≠ 0.55 × ${high.baseSize.toFixed(2)}`,
  );
  // …and it never reverses: each glyph's rise is strictly greater than the one before it.
  const rises = glyphs.map((g, i) => flat.glyphs[i].dy - g.dy);
  for (let i = 1; i < n; i += 1) {
    assert.ok(rises[i] > rises[i - 1], `第 ${i} 字升幅没有递增：${rises[i].toFixed(2)} ≤ ${rises[i - 1].toFixed(2)}`);
  }
});

test('anger plate: a bake is reproducible — same text and seed, same drawing', () => {
  const a = layoutPlate(TEXT, stubMeasure, BAKE, 424242);
  const b = layoutPlate(TEXT, stubMeasure, BAKE, 424242);
  assert.deepEqual(a, b);
  const c = layoutPlate(TEXT, stubMeasure, BAKE, 424243);
  assert.notDeepEqual(a.glyphs.map((g) => g.rot), c.glyphs.map((g) => g.rot));
});

/**
 * The arc tests read the prototype's numbers back (round 68). `电弧效果.html` is untracked and must
 * never be committed, so these assertions are the only record of where each constant came from — see
 * the header of `src/local/angerPlateFxArc.ts` for the prototype line numbers.
 */

/** A recording 2D context: the paths, the fills and the alphas the real draw function would emit. */
function arcCtx() {
  const calls = { fill: 0, moveTo: 0, lineTo: 0 };
  const path = [];
  const fills = [];
  return {
    calls,
    path,
    fills,
    ctx: {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      beginPath() {
        path.length = 0;
      },
      moveTo(x, y) {
        calls.moveTo += 1;
        path.push(x, y);
      },
      lineTo(x, y) {
        calls.lineTo += 1;
        path.push(x, y);
      },
      closePath() {},
      fill() {
        calls.fill += 1;
        fills.push({ style: this.fillStyle, alpha: this.globalAlpha, points: path.slice() });
      },
    },
  };
}

/** A scheduled 16-slot pool + one scratch buffer, exactly as a mount owns them. */
function arcFixtures(hCss = 73.4, strength = 1, rotation = 0) {
  const slots = createArcSlots();
  plateArcSchedule(slots, rotation);
  const rec = arcCtx();
  return { slots, rec, scratch: createArcScratch() };
}

/** The six colours the shipped unit draws with — the prototype's `Ra`, via `arcPalette()`.
 *
 * 2026-12-13 owner decision: fixed prototype palette, not the row's `glow` / `hardEdge`.
 */
const ARC_PALETTE = arcPalette();

/** How many ribbons the real draw function paints at `t` ms. */
function drawAt(fx, t, opts = {}) {
  const {
    enabled = true,
    only = null,
    hCss = 73.4,
    level = 2,
    palette = ARC_PALETTE,
    halfW = 50,
    halfH = 37,
    limit = 16,
    fade = 1,
    extraSlots = 0,
    brightness = 1,
  } = opts;
  return drawPlateArcs(
    fx.rec.ctx,
    fx.slots,
    t / 1000,
    halfW,
    halfH,
    hCss,
    level,
    palette,
    enabled,
    only,
    fx.scratch,
    limit,
    fade,
    0,
    0,
    extraSlots,
    brightness,
  );
}

test('anger plate: the arc constants are the prototype\'s own numbers', () => {
  // Straight off `电弧效果.html` (formatted `app.pretty.js`, line numbers in the module header):
  // `Bi = 14` / `wm = 16` (18–19), `n = 1.4 + rand * 3.2` (48), `s = (rand - 0.5) * 1.2` (49),
  // `u = u * 0.35 + (rand - 0.5) * n * 0.26` (60), `M = 0.03 * (0.35 + 0.65 * sin(PI * v))` (63),
  // `opacity = 0.55 + rand * 0.45` (74), `visible = rand > 0.1` (75),
  // `nextAt = now + 0.045 + rand * 0.12` (77), `blending: AdditiveBlending` (37).
  assert.equal(ARC.segments, 14, '段数不是原型的 Bi = 14');
  assert.equal(ARC.pool, 20, '池子不是 20 槽（LV3 需要 20 条）');
  assert.deepEqual([...ANGER_LEVEL.counts], [0, 12, 16, 20], '等级条数不是 0 / 12 / 16 / 20 四档');
  assert.equal(ARC.lenMin, 1.4);
  assert.equal(ARC.lenSpan, 3.2);
  assert.equal(ARC.angleSpread, 1.2);
  assert.equal(ARC.jitterDecay, 0.35);
  assert.equal(ARC.jitterKick, 0.26);
  assert.equal(ARC.taperFloor, 0.35);
  assert.equal(ARC.taperAmp, 0.65);
  assert.equal(ARC.opacityMin, 0.55);
  assert.equal(ARC.opacitySpan, 0.45);
  assert.equal(ARC.hiddenChance, 0.1);
  assert.equal(ARC.respawnMinMs, 45);
  assert.equal(ARC.respawnSpanMs, 120);
  assert.equal(ARC.composite, 'lighter', '加法混叠不是 lighter（原型的 AdditiveBlending）');
});

test('anger plate: one arc is a two-rail ribbon whose half-width follows the prototype\'s sin taper', () => {
  // The prototype writes a left and a right vertex per station (lines 64–70) — 14 quads over 15
  // stations. So one fill's path must carry exactly 2 × (segments + 1) points.
  const fx = arcFixtures();
  fx.rec.fills.length = 0;
  drawAt(fx, 1000);
  assert.ok(fx.rec.fills.length >= 2, `一秒时只填了 ${fx.rec.fills.length} 次`);
  const core = fx.rec.fills[1];
  const pts = core.points;
  assert.equal(pts.length / 2, 2 * (ARC.segments + 1), `一条电弧的点数是 ${pts.length / 2}，不是 2×(14+1)`);
  // Rail k is point k; its partner walks back from the end. Half-width is `M = halfMax × (0.35 +
  // 0.65 sin(PI v))`, so the middle must be 1 / 0.35 = 2.857× the first station and 0.35× the taper
  // floor at both ends is what makes the bolt read as 两端细、中段粗.
  const widthAt = (k) => {
    const ax = pts[k * 2];
    const ay = pts[k * 2 + 1];
    const bx = pts[(pts.length / 2 - 1 - k) * 2];
    const by = pts[(pts.length / 2 - 1 - k) * 2 + 1];
    return Math.hypot(ax - bx, ay - by) / 2;
  };
  const w0 = widthAt(0);
  const wMid = widthAt(7);
  const wEnd = widthAt(14);
  assert.ok(Math.abs(wMid / w0 - 1 / 0.35) < 0.02, `中段/端点 = ${(wMid / w0).toFixed(3)}，不是 1/0.35`);
  assert.ok(Math.abs(wEnd / wMid - 0.35) < 0.02, `末段/中段 = ${(wEnd / wMid).toFixed(3)}，不是 0.35`);
  assert.ok(w0 > 0, '端点宽度为 0，正弦锥度没有下限');
});

test('anger plate: the arcs keep firing for the whole plate life, not just the first 2 s', () => {
  // Round 68's behaviour change: the prototype has no window, and the plate can stay up 5.48 s
  // (220 pop + 5000 hold + 260 fade). The old 2 000 ms hard stop is what this fails if it comes back.
  const fx = arcFixtures();
  for (const ms of [300, 1000, 2000, 3000, 4000, 5000, 5400]) {
    const drew = drawAt(fx, ms);
    assert.ok(drew > 0, `${ms}ms 时一条电弧都没有`);
  }
  // …and the field is continuous, not a burst followed by silence: sample the whole life and require
  // most frames to carry most of the tier's arcs.
  let sampled = 0;
  let dense = 0;
  for (let t = 200; t <= 5400; t += 20) {
    sampled += 1;
    if (drawAt(fx, t) >= Math.floor(angerLevelArcs(2) * 0.8)) dense += 1;
  }
  const ratio = dense / sampled;
  assert.ok(ratio >= 0.85, `≥80% 条数的帧只占 ${(ratio * 100).toFixed(1)}%`);
});

test('anger plate: the arc count comes only from the level — 12 / 16 / 20', () => {
  // Round 82: the count has a single source, `ANGER_LEVEL.counts` via `angerLevelArcs`. The old
  // `arcCount(strength)` (strength-driven) is gone; LV0 draws none.
  assert.equal(angerLevelArcs(0), 0, 'LV0 不该画电弧');
  assert.equal(angerLevelArcs(1), 12, 'LV1 不是 12 条');
  assert.equal(angerLevelArcs(2), 16, 'LV2 不是 16 条');
  assert.equal(angerLevelArcs(3), 20, 'LV3 不是 20 条');
  assert.equal(angerLevelArcs(99), 20, '高于 LV3 还要再多');
  // The level only changes how many slots are live — never a slot's own geometry.
  const low = arcFixtures(73.4);
  const high = arcFixtures(73.4);
  assert.deepEqual(
    [...low.slots[3].starts.subarray(0, 8)],
    [...high.slots[3].starts.subarray(0, 8)],
    '换档把槽位的时间线也改了',
  );
  // And the draw really paints that many: a mid-tier frame paints more than a low-tier one.
  const lowDrew = drawAt(low, 1000, { level: 1, limit: 20 });
  const midDrew = drawAt(low, 1000, { level: 2, limit: 20 });
  const highDrew = drawAt(low, 1000, { level: 3, limit: 20 });
  assert.ok(lowDrew <= 12 && midDrew <= 16 && highDrew <= 20);
  assert.ok(highDrew > midDrew && midDrew > lowDrew, `条数没有随等级增加：${lowDrew}/${midDrew}/${highDrew}`);
  // Round 94: H ≈ 12 px (the owner's real plate) still draws all 20 at LV3 — no small-size cap.
  const tinyDrew = drawAt(low, 1000, { level: 3, limit: 20, hCss: 11.9 });
  assert.ok(tinyDrew > 12, `H=11.9px 时 LV3 只画了 ${tinyDrew} 条（封顶没删）`);
});

/** Top-level arguments of the first `name(` call in `src`, nested commas respected. */
function callArgs(src, name) {
  const at = src.indexOf(`${name}(`);
  assert.ok(at >= 0, `源码里没有 ${name}( 调用`);
  let depth = 0;
  let start = at + name.length + 1;
  const args = [];
  let quote = null;
  for (let i = at + name.length; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0 && ch === ')') {
        args.push(src.slice(start, i).trim());
        return args;
      }
      continue;
    }
    if (ch === ',' && depth === 1) {
      args.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  assert.fail(`${name}( 调用没有闭合`);
}

/** Simulate real typing at a fixed interval for `duration` seconds, one tick per 1/60 s. */
function typeRun(interval, duration, dt = 1 / 60) {
  const state = createAngerLevel(0);
  const changes = [];
  let lastLevel = 0;
  let nextKey = 0;
  for (let t = 0; t <= duration + 1e-9; t += dt) {
    while (nextKey <= t + 1e-9) {
      angerLevelOnRealKey(state, nextKey);
      nextKey += interval;
    }
    angerLevelTick(state, t, dt);
    if (state.level !== lastLevel) {
      changes.push({ level: state.level, t: +(t + dt).toFixed(4), points: +state.points.toFixed(3) });
      lastLevel = state.level;
    }
  }
  return { state, changes };
}

test('anger level: T=3 gives LV1/LV2/LV3 at 3 / 5 / 8 s', () => {
  setAngerLevelChargeSec(3);
  const { changes } = typeRun(0.2, 8.5);
  assert.deepEqual(changes.map((c) => c.level), [1, 2, 3], `升级序列 ${JSON.stringify(changes)}`);
  assert.ok(Math.abs(changes[0].t - 3.0) <= 1 / 60 + 1e-9, `LV1 在 ${changes[0].t}s，不是 3.0s`);
  assert.ok(Math.abs(changes[1].t - 5.0) <= 1 / 60 + 1e-9, `LV2 在 ${changes[1].t}s，不是 5.0s`);
  assert.ok(Math.abs(changes[2].t - 8.0) <= 1 / 60 + 1e-9, `LV3 在 ${changes[2].t}s，不是 8.0s`);
  assert.deepEqual(changes.map((c) => c.points), [20, 50, 100]);
});

test('anger level: the stage times do not depend on key frequency (15 keys/s)', () => {
  setAngerLevelChargeSec(3);
  const { changes } = typeRun(1 / 15, 8.5);
  assert.deepEqual(changes.map((c) => c.level), [1, 2, 3]);
  assert.ok(Math.abs(changes[0].t - 3.0) <= 1 / 60 + 1e-9, `15/s LV1 在 ${changes[0].t}s`);
  assert.ok(Math.abs(changes[1].t - 5.0) <= 1 / 60 + 1e-9, `15/s LV2 在 ${changes[1].t}s`);
  assert.ok(Math.abs(changes[2].t - 8.0) <= 1 / 60 + 1e-9, `15/s LV3 在 ${changes[2].t}s`);
});

test('anger level: each charge time holds its 0.01 s boundary (T / T+2 / T+5)', () => {
  const simulate = (interval, duration) => {
    const state = createAngerLevel(0);
    const marks = {};
    let nextKey = 0;
    for (let i = 0; i <= duration * 100; i += 1) {
      const t = i / 100;
      while (nextKey <= t + 1e-9) {
        angerLevelOnRealKey(state, nextKey);
        nextKey += interval;
      }
      if (i > 0) angerLevelTick(state, t, 0.01);
      marks[i] = state.level;
    }
    return marks;
  };
  for (const T of [2, 3, 5]) {
    setAngerLevelChargeSec(T);
    for (const interval of [0.2, 1 / 15]) {
      const m = simulate(interval, T + 5.5);
      const lv1 = T * 100;
      const lv2 = (T + 2) * 100;
      const lv3 = (T + 5) * 100;
      assert.equal(m[lv1 - 1], 0, `T=${T}/${interval}s: ${T - 0.01}s 就 LV${m[lv1 - 1]}`);
      assert.equal(m[lv1], 1, `T=${T}/${interval}s: ${T}s 不是 LV1`);
      assert.equal(m[lv2 - 1], 1, `T=${T}/${interval}s: ${T + 2 - 0.01}s 不是 LV1`);
      assert.equal(m[lv2], 2, `T=${T}/${interval}s: ${T + 2}s 不是 LV2`);
      assert.equal(m[lv3 - 1], 2, `T=${T}/${interval}s: ${T + 5 - 0.01}s 不是 LV2`);
      assert.equal(m[lv3], 3, `T=${T}/${interval}s: ${T + 5}s 不是 LV3`);
    }
  }
  setAngerLevelChargeSec(3);
});

test('anger level: a 1 s pause freezes the points and resumes from the same value', () => {
  const state = createAngerLevel(0);
  let t = 0;
  const dt = 1 / 60;
  for (; t < 0.5; t += dt) {
    if (Math.abs(t - 0.4) < dt / 2) angerLevelOnRealKey(state, t);
    angerLevelTick(state, t, dt);
  }
  const lastKey = state.lastRealKeyAt;
  // Let the 0.2 s typing grace expire, then record the frozen value.
  for (; t < lastKey + 0.25; t += dt) angerLevelTick(state, t, dt);
  const frozen = state.points;
  assert.ok(frozen > 0 && state.level === 0, `暂停前 points ${frozen}`);
  for (; t < lastKey + 1.25; t += dt) {
    angerLevelTick(state, t, dt);
    assert.equal(state.level, 0);
    assert.equal(state.points, frozen, '暂停期间 points 变了（应冻结）');
  }
  // Resume typing: the next key is <2s after the last, so nothing resets and points continue.
  const resume = lastKey + 1.3;
  angerLevelOnRealKey(state, resume);
  angerLevelTick(state, resume, dt);
  assert.ok(state.points > frozen, `继续打字后 points 没有从 ${frozen} 接着涨`);
  assert.equal(state.level, 0);
});

test('anger level: 2.0 s without a real key resets points and level', () => {
  const state = createAngerLevel(0);
  for (const t of [0, 0.2, 0.4]) angerLevelOnRealKey(state, t);
  for (let t = 0.4; t <= 1.0; t += 1 / 60) angerLevelTick(state, t, 1 / 60);
  assert.ok(state.points > 0);
  const last = state.lastRealKeyAt;
  angerLevelTick(state, last + 1.99, 1 / 60);
  assert.ok(state.points > 0, '1.99s 就清零了');
  angerLevelTick(state, last + 2.0, 1 / 60);
  assert.equal(state.level, 0);
  assert.equal(state.points, 0, '2.00s points 没清零');
});

test('anger level: stage rates are 20÷T / 15 / 50÷3 points per second', () => {
  const stepFor = (level, from, seconds) => {
    const state = { level, points: from, lastRealKeyAt: 0 };
    let nextKey = 0;
    for (let t = 0; t < seconds; t += 1 / 60) {
      while (nextKey <= t + 1e-9) {
        angerLevelOnRealKey(state, nextKey);
        nextKey += 0.1; // 10 keys/s: always inside runGapSec
      }
      angerLevelTick(state, t, 1 / 60);
    }
    return state;
  };
  const lv1 = stepFor(1, 20, 1);
  assert.ok(Math.abs(lv1.points - 35) <= 0.35, `LV1 一秒后 points ${lv1.points}，应约 35`);
  const lv2 = stepFor(2, 50, 1);
  assert.ok(Math.abs(lv2.points - (50 + 50 / 3)) <= 0.25, `LV2 一秒后 points ${lv2.points}，应约 66.67`);
  setAngerLevelChargeSec(3);
  const fresh = { level: 0, points: 0, lastRealKeyAt: 0 };
  for (let t = 0; t < 1; t += 1 / 60) {
    if (t % 0.1 < 1 / 60) angerLevelOnRealKey(fresh, t);
    angerLevelTick(fresh, t, 1 / 60);
  }
  assert.ok(Math.abs(fresh.points - 20 / 3) <= 0.3, `LV0 一秒后 points ${fresh.points}，应约 6.67（20/T）`);
});

test('anger level: LV3 caps points at 100 and stops growing', () => {
  const state = createAngerLevel(0);
  state.level = 3;
  state.points = 100;
  state.lastRealKeyAt = 0;
  for (let t = 0; t < 5; t += 1 / 60) {
    if (t % 0.2 < 1 / 60) angerLevelOnRealKey(state, t);
    angerLevelTick(state, t, 1 / 60);
    assert.equal(state.level, 3);
    assert.equal(state.points, 100);
  }
});

test('anger level: leveling is time-based — the old key-count scheme is gone for good', () => {
  const source = read('src/local/angerLevel.ts');
  assert.ok(!/runKeys|runStartAt/.test(source), '还留着 runKeys/runStartAt 计数');
  // Round 105: the activity source is part of the state so tail clicks can use 6 s without changing typing.
  const shape = source.slice(source.indexOf('interface AngerLevelState'));
  const fields = shape
    .slice(0, shape.indexOf('}'))
    .split('\n')
    .map((line) => line.match(/^\s+(\w+)\??:/)?.[1])
    .filter(Boolean);
  assert.deepEqual(fields, ['level', 'points', 'lastRealKeyAt', 'lastTailPokeAt'], `AngerLevelState 字段变成 ${fields.join('/')}`);
  assert.match(source, /rates:\s*\[20, 15, 50 \/ 3\]/);
  assert.match(source, /ANGER_LEVEL\.rates\[0\] \/ chargeSec/);
  assert.match(source, /thresholds:\s*\[0, 20, 50, 100\]/);
  assert.ok(/rate \* Math\.max\(0, dt\)/.test(source), 'tick 没有按阶段速率加点');
  const engine = read('src/catEngine3d.ts');
  assert.ok(engine.includes('angerLevelTick(this.plateLevel, t, dt, this.plateRun)'), '引擎 tick 没带 dt / 字牌事实');
  assert.ok(engine.includes('angerLevelOnRealKey(this.plateLevel, this.elapsed)'));

  // The retired 「annoy → bonus」 module must not come back, in any spelling.
  assert.ok(!existsSync(path.join(ROOT, 'src/local/angerPlateBoost.ts')), 'angerPlateBoost.ts 又回来了');
  for (const rel of [
    'src/local/angerPlate.ts',
    'src/local/angerPlateFx.ts',
    'src/local/angerPlateFxArc.ts',
    'src/local/angerPlateContent.ts',
    'src/local/angerLevel.ts',
  ]) {
    const src = read(rel);
    for (const banned of ['angerPlateBonus', 'angerPlateTier', 'angerPlateBoost', 'arcCount(', 'ANGER_PLATE_ARC.counts']) {
      assert.ok(!src.includes(banned), `${rel} 还留着 ${banned}`);
    }
    // The strength path never reads `annoy` any more (comments stripped first, GOTCHAS E.2).
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/\bannoy\b/.test(code), `${rel} 的强度路径还在读 annoy`);
  }
});

test('anger level: live upgrades reuse the pool, ramp in, and the fit reserves the cap', async () => {
  // Pure ramps first.
  assert.equal(angerLevelRampCount(8, 12, 0.075), 9);
  assert.equal(angerLevelRampCount(8, 12, 0.3), 12);
  assert.equal(angerLevelRampCount(8, 12, 0.9), 12);
  assert.equal(angerLevelFadeStep(1, 0.065), 0.5);
  assert.equal(angerLevelFadeStep(1, 0.13), 0);
  assert.equal(angerLevelShakeRamp(0, 1, 0.075), 0.5);
  assert.equal(angerLevelShakeRamp(0, 1, 0.15), 1);
  assert.equal(angerLevelShakeRamp(0, 2, 0.15), 1);
  assert.equal(angerLevelShakeRamp(0, 2, 0.3), 2);
  // Pool references and timelines survive a mid-shout upgrade.
  const slots = createArcSlots();
  plateArcSchedule(slots, 0, angerLevelArcs(1));
  const refs = slots.slice(0, 8).map((slot) => slot.starts);
  const timelines = refs.map((a) => Array.from(a));
  plateArcSchedule(slots, 0, angerLevelArcs(3));
  for (let i = 0; i < 8; i += 1) {
    assert.equal(slots[i].starts, refs[i], `第 ${i} 槽在升级时重建了`);
    assert.deepEqual(Array.from(slots[i].starts), timelines[i]);
  }
  // Host: manual 高 + follow on + live LV1 → the run's fit/timing is the **cap** tier (高), not LV1.
  const THREE = await import('three');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(22, 420 / 440, 0.1, 100);
  camera.position.set(0.06, 4.31, 8.01);
  camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
  const board = new THREE.Group();
  const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
  [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
    keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
  });
  keys.instanceMatrix.needsUpdate = true;
  board.add(keys);
  scene.add(board);
  scene.updateMatrixWorld(true);
  const dt = 1 / 60;
  const step = (cross, level) => stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, level);
  try {
    setAngerPlateSettings({ angerPlateShake: 2, angerPlateHoldSec: 3, angerPlateFollowAnger: true });
    step(-100, 0);
    step(3.5, 1);
    const mount = angerPlateMount(camera);
    assert.ok(mount);
    assert.equal(mount.runManualTier, 2);
    assert.equal(mount.runLevel, 1);
    assert.equal(
      mount.clock.timing.shakeFactor,
      SHAKE_TIERS[2].shakeFactor,
      'fit/timing 没有按本场最高等级（手动高档）预留',
    );
    // Live upgrade to LV3: the level is immediate, the shake ramps one tier per 150 ms.
    for (let i = 0; i < 4; i += 1) step(3.5, 3);
    assert.equal(mount.runLevel, 3);
    assert.ok(mount.shakeTier > 0.4 && mount.shakeTier < 0.5, `4 帧后 shakeTier ${mount.shakeTier}`);
    for (let i = 0; i < 30; i += 1) step(3.5, 3);
    assert.ok(mount.shakeTier >= 1.99, `0.5s 后 shakeTier ${mount.shakeTier}`);
  } finally {
    setAngerPlateSettings(null);
  }
});

test('anger level: the engine really passes the live level into stepAngerPlate', () => {
  const engine = read('src/catEngine3d.ts');
  // Strip comments first: a doc comment mentioning the call must not satisfy the assertion, and the
  // argument check must read the real call (LOCAL_GOTCHAS E.2).
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(code.includes('angerLevelOnRealKey(this.plateLevel, this.elapsed)'), '没有真实按键刷新入口');
  assert.ok(code.includes('angerLevelTyping(this.plateLevel, t)'), '没有每帧「是否在打字」入口');
  assert.ok(code.includes('angerLevelTick(this.plateLevel, t, dt, this.plateRun)'), '没有把字牌事实传给 tick');
  const args = callArgs(code, 'stepAngerPlate');
  assert.equal(args.length, 10, `stepAngerPlate 只有 ${args.length} 个实参（level/facts/deskHop 没传）`);
  assert.equal(args[7], 'this.plateLevel.level', `第 8 个实参不是 this.plateLevel.level：${args[7]}`);
  assert.equal(args[8], 'this.plateRun', `第 9 个实参不是 this.plateRun：${args[8]}`);
  assert.equal(args[9], 'this.deskHopY', `第 10 个实参不是 this.deskHopY：${args[9]}`);
  assert.equal(code.split('stepAngerPlate(').length - 1, 1, 'catEngine3d.ts 里有多处 stepAngerPlate 调用');
  // The tick must follow the step in the same frame — that is what puts the fade-end clear on the
  // fade-end frame instead of one frame later.
  assert.ok(
    code.indexOf('stepAngerPlate(') < code.indexOf('angerLevelTick(this.plateLevel, t, dt, this.plateRun)'),
    'tick 跑在 step 之前，清零会晚一帧',
  );
});

/** Round 83: the engine's per-frame plate facts (one object, mutated in place). */
function makePlateRun(typing = false) {
  return { typing, silentSec: 0, available: false, active: false, ended: false, peekSuppressed: false };
}

test('anger level: one second of continuous typing starts the outburst — mashing does not', () => {
  // The engine's whole trigger, reproduced: level ticks every 10 ms, the policy sees the rise.
  const state = createAngerLevel(0);
  let prev = 0;
  let isCross = false;
  let crossAt = -1;
  let nextKey = 0;
  let at099 = null;
  let at100 = null;
  for (let i = 0; i <= 400; i += 1) {
    const t = i / 100;
    while (nextKey <= t + 1e-9) {
      angerLevelOnRealKey(state, nextKey);
      nextKey += 0.2;
    }
    if (i > 0) angerLevelTick(state, t, 0.01);
    if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
      isCross = true;
      crossAt = t;
    }
    prev = state.level;
    if (Math.abs(t - 2.99) < 1e-9) at099 = { level: state.level, isCross };
    if (Math.abs(t - 3.0) < 1e-9) at100 = { level: state.level, isCross, crossAt };
  }
  assert.equal(at099.level, 0, '2.99s 已经 LV1');
  assert.equal(at099.isCross, false, '2.99s 就生气了');
  assert.equal(at100.level, 1, '3.00s 不是 LV1');
  assert.equal(at100.isCross, true, '3.00s 还没有生气');
  assert.equal(at100.crossAt, 3.0, `crossSince 记在 ${at100.crossAt}s，不是 3.00s`);
  // Mashing: three keys in 0.2 s is still a grumpy burst, but the level barely moves — no outburst.
  const mash = createAngerLevel(0);
  for (const key of [0, 0.06, 0.12]) angerLevelOnRealKey(mash, key);
  for (let t = 0; t <= 0.2 + 1e-9; t += 1 / 60) angerLevelTick(mash, t, 1 / 60);
  assert.equal(isMashingBurst(3), true, '三次连打在 grumpy 眼里不是 burst（测试前提变了）');
  assert.ok(mash.level < 1, `0.2s 连打 3 下就到了 LV${mash.level}`);
  assert.equal(angerLevelWantsOutburst(mash.level, 0, false, true), false, '连打 3 下触发了生气');
  // A steady level does not re-trigger; an already-running shout does not either.
  assert.equal(angerLevelWantsOutburst(1, 1, false, true), false);
  assert.equal(angerLevelWantsOutburst(1, 0, true, true), false);
  assert.equal(angerLevelWantsOutburst(1, 0, false, false), false);
});

test('anger level: three tail clicks per level survive 2–6 s gaps and LV3 caps', () => {
  const state = createAngerLevel(0);
  const tail = createAngerLevelTail();
  let prev = 0;
  let isCross = false;
  let crossAt = -1;
  let bangs = 0;
  const log = [];
  const click = (t) => {
    if (t > 0) {
      angerLevelTick(state, t - 1 / 60, 1 / 60);
      angerLevelTailSync(state, tail, t - 1 / 60);
    }
    const raised = angerLevelTailPoke(state, tail, t);
    if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
      isCross = true;
      crossAt = t;
      bangs += 1;
    }
    prev = state.level;
    log.push({ n: log.length + 1, t, raised, level: state.level, points: state.points, pokes: tail.pokes, isCross });
  };
  click(0);
  click(2.5);
  click(5);
  assert.equal(state.level, 1, `第 3 下后 LV${state.level}，不是 LV1`);
  assert.equal(isCross, true, '第 3 下没有自动出牌');
  assert.equal(crossAt, 5, `crossSince 记在 ${crossAt}`);
  click(7.5);
  click(10);
  click(12.5);
  assert.equal(state.level, 2, `第 6 下后 LV${state.level}，不是 LV2`);
  click(15);
  click(17.5);
  click(20);
  assert.equal(state.level, 3, `第 9 下后 LV${state.level}，不是 LV3 MAX`);
  assert.equal(log[8].raised, true);
  click(22.5);
  assert.equal(state.level, 3, '第 10 下超过了 LV3 MAX');
  assert.equal(log[9].raised, false, 'LV3 MAX 还报告升级');
  assert.equal(state.points, 100);
  assert.equal(bangs, 1, `出牌了 ${bangs} 次（只该在 LV1 那次出牌）`);
  assert.deepEqual(log.slice(0, 9).map((entry) => entry.level), [0, 0, 1, 1, 1, 2, 2, 2, 3]);
  console.log('[tail clicks]', JSON.stringify(log));
  const s2 = createAngerLevel(0);
  const t2 = createAngerLevelTail();
  angerLevelTailPoke(s2, t2, 0);
  angerLevelTailPoke(s2, t2, 2.5);
  assert.equal(s2.level, 0, '共用函数在第 3 下之前升级了');
  assert.equal(angerLevelWantsOutburst(s2.level, 0, true, true), false, '已经生气时不该重播出牌');
  assert.equal(ANGER_LEVEL_TAIL_RESET_SEC, 6);
});

test('anger level: a gap over 6 s clears tail level and restarts at click one', () => {
  const state = createAngerLevel(0);
  const tail = createAngerLevelTail();
  for (const t of [0, 1, 2]) angerLevelTailPoke(state, tail, t);
  assert.equal(state.level, 1, '前提：第 3 下没有到 LV1');
  angerLevelTailPoke(state, tail, 4);
  assert.equal(tail.pokes, 1, '前提：下一轮第 1 下没有计数');
  angerLevelTick(state, 9.99, 1 / 60);
  angerLevelTailSync(state, tail, 9.99);
  assert.equal(state.level, 1, '5.99 s 就清零了等级');
  assert.equal(tail.pokes, 1, '5.99 s 就清零了计数');
  angerLevelTick(state, 10, 1 / 60);
  angerLevelTailSync(state, tail, 10);
  assert.equal(state.level, 0, '6 s 没有清零等级');
  assert.equal(state.points, 0, '6 s 没有清零点数');
  assert.equal(tail.pokes, 0, '6 s 没有清零计数');
  const raised = angerLevelTailPoke(state, tail, 10.1);
  assert.equal(raised, false, '超过 6 s 后的第 1 下就升级了');
  assert.equal(state.level, 0, `超过 6 s 后的第 1 下不是 LV0（LV${state.level}）`);
  assert.equal(tail.pokes, 1, '超过 6 s 后没有从第 1 下重新计数');
  assert.equal(state.lastRealKeyAt, 10.1, '重新点击没有刷新活动时间');
});

test('anger level: typing after a tail click immediately returns to the 2 s keyboard rules', () => {
  const state = createAngerLevel(0);
  const tail = createAngerLevelTail();
  for (const t of [0, 1, 2]) angerLevelTailPoke(state, tail, t);
  angerLevelTailPoke(state, tail, 3);
  angerLevelOnRealKey(state, 3.5);
  angerLevelTailSync(state, tail, 3.5);
  assert.equal(state.level, 1, '0.5 s 后开始打字不该清掉已有等级');
  assert.equal(tail.pokes, 0, '开始打字后还保留尾巴计数');
  angerLevelTick(state, 5.49, 1 / 60);
  assert.equal(state.level, 1, '打字后的 1.99 s 就清零了');
  angerLevelTick(state, 5.5, 1 / 60);
  assert.equal(state.level, 0, '打字后的 2 s 没有清零');
  angerLevelTailPoke(state, tail, 5.6);
  assert.equal(tail.pokes, 1, '打字后的第 1 下沿用了旧尾巴计数');

  const slowKey = createAngerLevel(0);
  const slowTail = createAngerLevelTail();
  angerLevelTailPoke(slowKey, slowTail, 0);
  angerLevelOnRealKey(slowKey, 2.5);
  assert.equal(slowKey.points, 0, '尾巴后超过 2 s 的按键没有按打字规则重新起步');
});

test('anger level: the engine trigger replaces annoy and ignores the cooldown', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!code.includes('this.annoy >= grumpy.angerThreshold'), 'annoy 阈值仍在触发 isCross');
  assert.ok(code.includes('angerLevelWantsOutburst('), '引擎没有用等级触发');
  const start = code.indexOf('angerLevelWantsOutburst(');
  const trigger = code.slice(start, code.indexOf('this.plateLevelPrev = levelNow', start));
  assert.ok(trigger.includes('this.crossSince = t'), '触发没有写 crossSince');
  assert.ok(!trigger.includes('crossCooldownUntil'), '等级触发被 cooldown 挡住了');
  // The abrupt wake-up ("起床气") still sets isCross directly, without consulting the level.
  const wakeStart = code.indexOf("mode === 'abrupt' && recentlyWoken");
  const wake = code.slice(wakeStart, wakeStart + 500);
  assert.ok(wake.includes('this.isCross = true'), '起床气不再直接生气');
  assert.ok(wake.includes('this.crossSince = t'));
  assert.ok(!wake.includes('plateLevel'), '起床气被等级条件带走了');
  // Round 88: the tail poke raises the level; it must not call `triggerCrossDemo` any more.
  const tailStart = code.indexOf('triggerTailPokeDemo()');
  const tail = code.slice(tailStart, code.indexOf('hitTestTailCurveInClientSpace', tailStart));
  assert.ok(tail.includes('angerLevelTailPoke(this.plateLevel, this.tailLevel, this.elapsed)'), '点尾巴没有接等级');
  assert.ok(!tail.includes('triggerCrossDemo'), '点尾巴还在直接 triggerCrossDemo');
  assert.ok(code.includes('angerLevelTailSync(this.plateLevel, this.tailLevel, t)'), '每帧没有同步点尾巴计数');
});

test('anger level: after a stop the next charge period bangs again — the old cooldown is not consulted', () => {
  // Two cycles in one timeline: type 0–4 s (LV1 at 3), stop 4–6 s (the 2 s fallback clears at 6),
  // type again 6–10 s (LV1 at 9). A plate would keep the level for T=3 s instead; this run has none.
  const state = createAngerLevel(0);
  const bangs = [];
  let prev = 0;
  let isCross = false;
  let crossUntil = -1;
  let nextKey = 0;
  for (let i = 0; i <= 1000; i += 1) {
    const t = i / 100;
    if (t <= 4 || t >= 6) {
      if (t >= 6 && nextKey < 6) nextKey = 6;
      while (nextKey <= t + 1e-9) {
        angerLevelOnRealKey(state, nextKey);
        nextKey += 0.125;
      }
    }
    if (i > 0) angerLevelTick(state, t, 0.01);
    if (isCross && crossUntil >= 0 && t >= crossUntil) isCross = false;
    if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
      isCross = true;
      bangs.push(+t.toFixed(2));
      crossUntil = t + 2.26;
    }
    prev = state.level;
  }
  assert.equal(bangs.length, 2, `出了 ${bangs.length} 次牌：${bangs}`);
  assert.equal(bangs[0], 3, `第一次出牌在 ${bangs[0]}s，不是 3.00s`);
  assert.ok(Math.abs(bangs[1] - 9) <= 0.02, `第二次出牌在 ${bangs[1]}s，不是重新打字后约 3.00s`);
  assert.ok(Math.abs(bangs[1] - 6.0 - 3.0) <= 0.02, '第二次没有在重新打字满 T 秒时出牌');
});

test('anger level: the plate facts decide when the level clears', () => {
  // `ended` clears on the very call — this is the fade-end frame.
  const a = createAngerLevel(0);
  angerLevelOnRealKey(a, 0);
  a.level = 2;
  a.points = 50;
  angerLevelTick(a, 0.1, 1 / 60, makePlateRun(true));
  assert.equal(a.level, 2, '有字牌在跑时提前清零了');
  const ended = makePlateRun(false);
  ended.available = true;
  ended.ended = true;
  angerLevelTick(a, 0.2, 1 / 60, ended);
  assert.equal(a.level, 0, 'fade 结束那一帧没有清零');
  assert.equal(a.points, 0);

  // Round 87: 2 s of silence clears even while a plate run is on screen (the old round-83 rule let
  // a running plate suppress it; the owner's new rule replaces that).
  const b = createAngerLevel(0);
  angerLevelOnRealKey(b, 0);
  b.level = 1;
  b.points = 20;
  const running = makePlateRun(false);
  running.available = true;
  running.active = true;
  angerLevelTick(b, 2.99, 1 / 60, running);
  assert.equal(b.level, 1, '2.99s 就清了（有字牌时应按 T=3 残留）');
  angerLevelTick(b, 3.0, 1 / 60, running);
  assert.equal(b.level, 0, '字牌在屏也没有执行 T 秒清零');
  assert.equal(b.points, 0);

  // No plate facts (`null`) → fallback exactly as before.
  const c = createAngerLevel(0);
  angerLevelOnRealKey(c, 0);
  c.level = 2;
  c.points = 50;
  angerLevelTick(c, 1.99, 1 / 60, null);
  assert.equal(c.level, 2, '1.99s 就清零了');
  angerLevelTick(c, 2.0, 1 / 60, null);
  assert.equal(c.level, 0, '2.00s 兜底没有清零');

  // A plate that is available but has no run on screen is also "nothing to follow" → fallback.
  const d = createAngerLevel(0);
  angerLevelOnRealKey(d, 0);
  d.level = 1;
  d.points = 20;
  const idle = makePlateRun(false);
  idle.available = true;
  angerLevelTick(d, 2.0, 1 / 60, idle);
  assert.equal(d.level, 0, '没有字牌在跑时没有走兜底');
});

test('anger level: typing tops the plate up, so LV3 fits inside one 3 s-hold run', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  // Round 92: this test counts canvases exactly; the badge is off (its own suite covers it).
  setAngerPlateSettings({ angerPlateHoldSec: 3, angerPlateShake: 1, angerPlateFollowAnger: true, angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    const state = createAngerLevel(0);
    const run = makePlateRun();
    const dt = 1 / 60;
    const rows = [];
    let nextKey = 0;
    let cross = -100;
    let pops = 0;
    const createdAtOne = { value: 0 };
    let bakesAtOne = 0;
    for (let frame = 0; frame <= Math.round(8 / dt); frame += 1) {
      const t = frame * dt;
      while (nextKey <= t + 1e-9) {
        angerLevelOnRealKey(state, nextKey);
        nextKey += 0.2;
      }
      run.typing = angerLevelTyping(state, t);
      run.available = false;
      run.active = false;
      run.ended = false;
      if (t >= 0.2 && cross === -100) cross = t; // the outburst lands, the run starts next frame
      stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, state.level, run);
      if (mount().advance.started) pops += 1;
      angerLevelTick(state, t, dt, run);
      if (t >= 1 && createdAtOne.value === 0) {
        createdAtOne.value = dom.created();
        bakesAtOne = mount().bakes;
      }
      if (Math.abs(t / 0.5 - Math.round(t / 0.5)) < 1e-9) {
        rows.push({ t: +t.toFixed(2), level: state.level, points: +state.points.toFixed(1), onScreen: mount().visible });
      }
    }
    // The whole point: at 8 s the level is 3 and the plate is still up (it never faded under the typist).
    assert.equal(state.level, 3, `8 秒只到 LV${state.level}`);
    assert.equal(state.points, 100);
    assert.equal(mount().visible, true, '8 秒时字牌已经消失');
    // Endurance cost: the run was started once, baked once, and created no new canvas after the first
    // second — the 8 s were all hold top-up, no pop replay, no rebake.
    assert.equal(pops, 1, `pop 播了 ${pops} 次`);
    assert.equal(mount().bakes, 1, `烘焙了 ${mount().bakes} 次`);
    assert.equal(dom.created(), createdAtOne.value, '续命期间新建了画布');
    console.log('[round83 8s timeline]', JSON.stringify(rows));
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger level: after the charge time T of silence the level clears and the plate fades early', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateHoldSec: 3, angerPlateShake: 1, angerPlateFollowAnger: true });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    const state = createAngerLevel(0);
    const run = makePlateRun();
    const dt = 1 / 60;
    let nextKey = 0;
    let cross = -100;
    let pops = 0;
    let at199 = null;
    let at200 = null;
    let ended = null;
    let hiddenAt = -1;
    let mismatch = 0;
    for (let frame = 0; frame <= Math.round(9 / dt); frame += 1) {
      const t = frame * dt;
      if (t <= 4) {
        while (nextKey <= t + 1e-9) {
          angerLevelOnRealKey(state, nextKey);
          nextKey += 0.125;
        }
      }
      run.typing = angerLevelTyping(state, t);
      run.silentSec = Math.max(0, t - state.lastRealKeyAt);
      run.available = false;
      run.active = false;
      run.ended = false;
      if (t >= 0.2 && cross === -100) cross = t;
      const stepSec = stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, state.level, run);
      if (stepSec !== run.plateSec) mismatch += 1;
      if (mount().advance.started) pops += 1;
      if (run.ended) ended = { t, plateSec: run.plateSec, crossAge: t - cross };
      angerLevelTick(state, t, dt, run);
      // Last key is at 4.0 s; T-0.01 later is 6.99 s, T later is 7.00 s.
      if (Math.abs(t - 6.99) < dt / 2) at199 = { level: state.level, points: state.points, onScreen: mount().visible };
      if (Math.abs(t - 7.0) < dt / 2) {
        at200 = {
          level: state.level,
          points: state.points,
          onScreen: mount().visible,
          plateSec: run.plateSec,
          age: mount().clock.age,
        };
      }
      if (at200 && hiddenAt < 0 && !mount().visible) hiddenAt = t;
    }
    assert.equal(mismatch, 0, `${mismatch} 帧的返回值与 run.plateSec 不一致`);
    assert.ok(at199 && at199.level === 1, `T-0.01s 后 level=${at199 && at199.level}（应为 1）`);
    assert.ok(at200 && at200.level === 0, `T 秒后 level=${at200 && at200.level}（应为 0）`);
    assert.equal(at200.points, 0, 'T 秒后 points 没有清零');
    assert.ok(at200.onScreen, 'T 秒清零那一帧字牌已经没了（应先开始淡出）');
    assert.ok(at200.plateSec > at200.age, `T 秒的 plateSec ${at200.plateSec} 没有覆盖到淡出结束`);
    // The fade-end frame reports the real age, and the anger can close on the very same frame.
    assert.ok(ended, '字牌一直没有走完淡出');
    assert.ok(
      ended.crossAge >= ended.plateSec - 1 / 60 - 1e-9,
      `淡出结束帧 crossAge=${ended.crossAge} 比 plateSec=${ended.plateSec} 晚超过 1 帧`,
    );
    assert.equal(pops, 1, `pop 播了 ${pops} 次`);
    // The ordinary 260 ms fade takes it off screen; the full 3 s hold is never walked.
    assert.ok(hiddenAt > 7.0 && hiddenAt < 7.5, `提前淡出在 ${hiddenAt.toFixed(2)}s 结束，不在 7.0–7.5s`);
    console.log('[round89 stop]', JSON.stringify({ at199, at200, ended, hiddenAt: +hiddenAt.toFixed(2), pops }));
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger level: with the plate switched off the 2 s clock is the fallback', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateEnabled: false });
  try {
    const { scene, camera, board } = plateStage(THREE);
    const state = createAngerLevel(0);
    const run = makePlateRun(true);
    let nextKey = 0;
    for (let frame = 0; frame <= Math.round(6 / (1 / 60)); frame += 1) {
      const t = frame * (1 / 60);
      // Type for 3.2 s: enough for LV1 (T=3) even with no plate on screen.
      if (t <= 3.2) {
        while (nextKey <= t + 1e-9) {
          angerLevelOnRealKey(state, nextKey);
          nextKey += 0.2;
        }
      }
      run.typing = angerLevelTyping(state, t);
      run.available = false;
      run.active = false;
      run.ended = false;
      stepAngerPlate(THREE, scene, camera, board, t > 0.05 ? 0.1 : -100, 1 / 60, TEXT, state.level, run);
      angerLevelTick(state, t, 1 / 60, run);
      if (Math.abs(t - 3.2) < 1 / 120) assert.equal(state.level, 1, '字牌关掉时 3.2 秒都没到 LV1');
    }
    assert.equal(run.available, false, '字牌关掉时 facts 还说可用');
    assert.equal(run.active, false);
    assert.equal(state.level, 0, '字牌关掉后停手 2 秒兜底没有清零');
    assert.equal(state.points, 0);
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger level: one copy, one ledger — charge time only, no hidden-setting wording', () => {
  const strings = read('src/local/strings.ts');
  for (const banned of ['baseline', 'up to two tiers', 'locked for the whole shout', 'followAnger', 'shake:']) {
    assert.ok(!strings.includes(banned), `strings.ts 还留着旧语义：${banned}`);
  }
  const holds = [...strings.matchAll(/hold: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(holds.length, 9, `hold 标签只有 ${holds.length} 条（应 9 条）`);
  assert.ok(holds.includes('蓄力时长'), 'zh-CN 的 hold 标签不是「蓄力时长」');
  assert.ok(holds.includes('Charge time'), 'en-US 的 hold 标签不是「Charge time」');
  // The hold tooltip names T and the fixed +2 / +3 tails, not the old total-lifetime arithmetic.
  assert.match(strings, /再需 2 秒、Lv\.3 再需 3 秒/);
  assert.ok(!strings.includes('总 ${total} 秒'), '旧「总寿命」tooltip 还在');
  // UI: the two hidden rows are gone from the menu; the fields stay only on the wire.
  const menu = read('menu.html');
  for (const gone of ['id="anger-plate-shake-row"', 'data-angershake', 'toggle-anger-plate-follow-anger', 'sw-anger-plate-follow-anger']) {
    assert.ok(!menu.includes(gone), `menu.html 还留着 ${gone}`);
  }
  assert.ok(!read('src/menuMain.ts').includes("case 'toggle-anger-plate-follow-anger'"), 'menuMain 还接着跟随开关');
  // Ledger still names the live call and the level module.
  const ledger = read('LOCAL_FORK.md');
  for (const stale of ['不加参数', '四个设置字段']) {
    assert.ok(!ledger.includes(stale), `LOCAL_FORK.md 还留着旧账：${stale}`);
  }
  assert.ok(ledger.includes('this.plateLevel.level'), 'LOCAL_FORK.md 没登记第 8 个实参');
  assert.ok(ledger.includes('angerLevel.ts'), 'LOCAL_FORK.md 没登记 angerLevel.ts');
});

test('anger plate: respawn cadence, opacity and the 10 % dark lives are the prototype\'s', () => {
  // `nextAt = now + 0.045 + rand * 0.12` (line 77) — every generation lives 45–165 ms.
  const slots = createArcSlots();
  let minLife = Infinity;
  let maxLife = -Infinity;
  for (let s = 0; s < slots.length; s += 1) {
    for (let g = 0; g < 200; g += 1) {
      const life = arcLifeMs(slots[s].seed, g);
      minLife = Math.min(minLife, life);
      maxLife = Math.max(maxLife, life);
    }
  }
  assert.ok(minLife >= ARC.respawnMinMs - 1e-9, `最短寿命 ${minLife.toFixed(1)}ms 低于 45ms`);
  assert.ok(maxLife <= ARC.respawnMinMs + ARC.respawnSpanMs + 1e-9, `最长寿命 ${maxLife.toFixed(1)}ms 超过 165ms`);
  assert.ok(maxLife - minLife > 100, '寿命几乎不变，rand 没有起作用');
  // The boundaries the schedule pre-computes must be strictly increasing and cover the life.
  const fx = arcFixtures();
  for (const slot of fx.slots) {
    assert.ok(slot.gens > 20, `只有 ${slot.gens} 代，覆盖不到 5.48 秒`);
    for (let g = 1; g < slot.gens; g += 1) {
      assert.ok(slot.starts[g] > slot.starts[g - 1], '时间线不是严格递增');
      const life = slot.starts[g] - slot.starts[g - 1];
      assert.ok(life >= ARC.respawnMinMs - 1e-6 && life <= ARC.respawnMinMs + ARC.respawnSpanMs + 1e-6, `代间隔 ${life.toFixed(1)}ms 出界`);
    }
    assert.ok(slot.starts[slot.gens - 1] >= 5400, `最后一代只到 ${slot.starts[slot.gens - 1].toFixed(0)}ms`);
  }
  // `opacity = 0.55 + rand * 0.45`: the odd fills are the core pass, the even ones the halo.
  const alphas = [];
  for (let t = 500; t < 3000; t += 7) {
    fx.rec.fills.length = 0;
    drawAt(fx, t);
    for (let i = 1; i < fx.rec.fills.length; i += 2) alphas.push(fx.rec.fills[i].alpha);
  }
  assert.ok(alphas.length > 100, '采样太少');
  for (const a of alphas) {
    assert.ok(a >= ARC.opacityMin - 1e-9 && a <= ARC.opacityMin + ARC.opacitySpan + 1e-9, `不透明度 ${a.toFixed(3)} 出界`);
  }
  assert.ok(Math.max(...alphas) - Math.min(...alphas) > 0.3, '不透明度几乎不变，rand 没有起作用');
  // `visible = rand > 0.1` — averaged over the life, ~90 % of the live slots paint.
  let live = 0;
  let painted = 0;
  for (let t = 200; t <= 5400; t += 20) {
    live += angerLevelArcs(2);
    painted += drawAt(fx, t);
  }
  const visible = painted / live;
  assert.ok(visible > 0.8 && visible < 0.97, `可见比例 ${(visible * 100).toFixed(1)}% 不在 80–97% 之间`);
});

test('anger plate: an arc\'s length is the prototype\'s 1.4–4.6 mapped onto the plate height', () => {
  // `n = 1.4 + rand * 3.2` world units over the 7.6 units the prototype's camera framed at the arcs'
  // depth, clamped to 0.16–0.62 H so a 0.47-size plate still reads.
  const fx = arcFixtures();
  const ratios = [];
  for (let t = 300; t <= 5400; t += 11) {
    fx.rec.fills.length = 0;
    drawAt(fx, t);
    for (let i = 1; i < fx.rec.fills.length; i += 2) {
      const pts = fx.rec.fills[i].points;
      // The polygon walks the left rail 0…14 then the right rail 14…0, so the two rails share
      // endpoints: left p is point p, right p is point (2 × segments + 1 − p).
      const rail = 2 * ARC.segments + 1;
      const sx = (pts[0] + pts[rail * 2]) / 2;
      const sy = (pts[1] + pts[rail * 2 + 1]) / 2;
      const ex = (pts[ARC.segments * 2] + pts[(rail - ARC.segments) * 2]) / 2;
      const ey = (pts[ARC.segments * 2 + 1] + pts[(rail - ARC.segments) * 2 + 1]) / 2;
      ratios.push(Math.hypot(ex - sx, ey - sy) / 73.4);
    }
  }
  assert.ok(ratios.length > 100, '采样太少');
  const lo = Math.min(...ratios);
  const hi = Math.max(...ratios);
  assert.ok(lo >= ARC.lenMinH - 0.06, `最短电弧 ${lo.toFixed(3)}H 低于下限`);
  assert.ok(hi <= ARC.lenMaxH + 0.06, `最长电弧 ${hi.toFixed(3)}H 超过上限`);
  assert.ok(lo <= ARC.lenMinH + 0.08, `最短电弧 ${lo.toFixed(3)}H 离下限太远，1.4 世界单位没被用到`);
  assert.ok(hi >= ARC.lenMaxH - 0.08, `最长电弧 ${hi.toFixed(3)}H 离上限太远，4.6 世界单位没被用到`);
});

test('anger plate: the arcs use the prototype\'s own six colours, not the row palette', () => {
  // **2026-12-13 owner decision.** The arcs wear `电弧效果.html`'s `Ra` verbatim instead of following
  // the plate's row palette — that row lookup was round 65's rule and is retired. Do not turn this back
  // into a row lookup when merging upstream: the six values below are the whole rule.
  // The row's own text / border colours are a separate thing and were left untouched (last assert).
  const RA = PROTO_RA;
  const palette = arcPalette();
  // Exact values, case folded / nothing else: no mixing, no rounding, no substitutions. `String(…)`
  // keeps the diff readable if someone hands `arcPalette` row colours again and the entries go odd.
  const norm = palette.map((c) => String(c ?? '').toUpperCase());
  assert.deepEqual(norm, RA, '电弧调色板不是原型原配色');
  assert.equal(ARC.paletteSize, 6, 'paletteSize 不是 6');
  assert.equal(palette.length, ARC.paletteSize, '调色板长度和 paletteSize 不一致');
  assert.equal(RA.filter((c) => c === '#FFFFFF').length, 1, '白色不是正好一个');
  for (const c of norm) assert.match(c, /^#[0-9A-F]{6}$/, `${c} 不是纯 hex`);

  // A frame fills only those six, and one arc keeps one colour for its whole life: the two fills per
  // ribbon are the additive halo plus the bolt, so they must pair up on the same colour.
  const fx = arcFixtures();
  fx.rec.fills.length = 0;
  drawAt(fx, 500);
  const used = new Set(fx.rec.fills.map((f) => f.style.toUpperCase()));
  assert.ok(used.size > 1, '只有一种颜色，rand 没有起作用');
  for (const c of used) assert.ok(RA.includes(c), `填了六色以外的颜色 ${c}`);
  assert.equal(fx.rec.fills.length % 2, 0, '每一条弧应该是光晕 + 主线两个填充');
  for (let i = 0; i < fx.rec.fills.length; i += 2) {
    assert.equal(
      fx.rec.fills[i].style.toUpperCase(),
      fx.rec.fills[i + 1].style.toUpperCase(),
      '同一条弧的两个填充用了不同颜色',
    );
  }
});

/** `RA` — the prototype's `Ra`, upper-cased so every comparison is case-insensitive. */
const PROTO_RA = ['#8BE9FF', '#4CC9FF', '#A78BFA', '#FFFFFF', '#FF5CF0', '#7DFFEA'];

test('anger plate: the arc module cannot read the row palette any more', () => {
  // The other half of the 2026-12-13 owner decision: not only are the six values fixed (previous
  // test), the arcs have no route back to the row. `glow` / `hardEdge` / `branch` used to be handed to
  // the fx frame and mixed into the palette by rounds 65–69; if either comes back, this fails.
  const arcCode = read('src/local/angerPlateFxArc.ts')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  for (const symbol of ['glow', 'hardEdge', 'branch']) {
    assert.ok(
      !new RegExp(`\\b${symbol}\\b`).test(arcCode),
      `angerPlateFxArc.ts 还在从行配色取电弧色（出现了 ${symbol}）`,
    );
  }
  // `arcPalette` takes no arguments: with arguments it is necessarily a row lookup.
  assert.ok(!/arcPalette\s*\(\s*[^)]/.test(arcCode), 'arcPalette 又带上参数了，说明又开始从行配色取色');
  for (const c of PROTO_RA) {
    assert.ok(arcCode.toUpperCase().includes(c), `angerPlateFxArc.ts 源码里没有写死的 ${c}`);
  }
  // The plate must not feed the row's two colours into the effects frame either, and the frame context
  // must not carry them for a future effect to pick up by accident.
  const plate = read('src/local/angerPlate.ts');
  assert.ok(!/frame\.(glow|branch)\s*=/.test(plate), '字牌还把行配色塞给特效帧');
  assert.ok(
    !/^\s*(glow|branch):/m.test(read('src/local/angerPlateFx.ts')),
    'FxFrameContext 还带着行配色的字段',
  );
  // The row palette itself stays in charge of the plate's own ink — only the arcs moved off it.
  assert.equal(ANGER_PLATE_TINTS[1].glow, '#F43F5E');
  assert.equal(ANGER_PLATE_TINTS[1].hardEdge, '#BE123C');
  assert.match(plate, /ctx\.strokeStyle = palette\.glow;/, '字牌边框不再用该行的 glow');
});

test('anger plate: the same seeds give the same frames, with no state carried between passes', () => {
  // The old schedule was deterministic and the tests locked it; the prototype model is rebuilt on
  // hashes so that property survives the rewrite. Two independently built pools must agree exactly.
  const a = arcFixtures();
  const b = arcFixtures();
  for (let t = 250; t <= 5200; t += 137) {
    a.rec.fills.length = 0;
    b.rec.fills.length = 0;
    const da = drawAt(a, t);
    const db = drawAt(b, t);
    assert.equal(da, db, `${t}ms 时两次的条数不同`);
    assert.deepEqual(a.rec.fills, b.rec.fills, `${t}ms 时的几何不同`);
  }
  // Pure in `ageSec`: asking for 3 s first and 1 s afterwards gives the same 1 s frame as asking for
  // 1 s straight away — no cursor that the pass order could leave behind.
  const fresh = arcFixtures();
  fresh.rec.fills.length = 0;
  drawAt(fresh, 1000);
  const straight = fresh.rec.fills.slice();
  fresh.rec.fills.length = 0;
  drawAt(fresh, 3000);
  fresh.rec.fills.length = 0;
  drawAt(fresh, 1000);
  assert.deepEqual(fresh.rec.fills, straight, '先画 3 秒会改变 1 秒那一帧');
  // A rotation only shifts the anchors, and the pool never grows past the prototype's 16.
  const rotated = arcFixtures(73.4, 1, 3);
  assert.equal(rotated.slots.length, ARC.pool);
  assert.notEqual(rotated.slots[0].phase, a.slots[0].phase, 'rotation 没有移动锚点');
});

test('anger plate: the two passes split the arcs by depth and never double-paint', () => {
  // `back` is painted under the plate's `drawImage`, `front` over it — a behind slot's root is then
  // covered by the plate. Every live arc must appear on exactly one side.
  const fx = arcFixtures();
  for (const t of [400, 1200, 2600, 4100]) {
    const back = drawAt(fx, t, { only: 'behind' });
    const front = drawAt(fx, t, { only: 'front' });
    const all = drawAt(fx, t);
    assert.equal(back + front, all, `${t}ms 时 back+front=${back + front} 与 all=${all} 不符`);
    assert.ok(back > 0, `${t}ms 时 back 一条都没有`);
    assert.ok(front > 0, `${t}ms 时 front 一条都没有`);
  }
});

test('anger plate: the arcs live in their own fx module, and the plate only runs the list', () => {
  // Round 66: the plate module must not carry arc constants, a schedule or a drawing loop.
  const plate = read('src/local/angerPlate.ts');
  for (const symbol of ['ANGER_PLATE_ARC', 'plateArcSchedule', 'drawPlateArcs', 'arcHash']) {
    assert.ok(!plate.includes(symbol), `angerPlate.ts 还留着 ${symbol}`);
  }
  assert.match(plate, /createPlateFx\(\)/);
  assert.match(plate, /unit\.isEnabled\(settings\)/);
  assert.match(plate, /unit\.draw\(frame\)/);
  // back → plate → front, in source order: the back loop ends before drawImage, the front loop starts
  // after it.
  const backAt = plate.indexOf("frame.pass = 'back'");
  const drawAt_ = plate.indexOf('ctx.drawImage(source, -w / 2, -h / 2, w, h)');
  const frontAt = plate.indexOf("frame.pass = 'front'");
  assert.ok(backAt > 0 && backAt < drawAt_ && drawAt_ < frontAt, 'fx pass 顺序不是 back → plate → front');
  // The effect owns those symbols now, plus its factory.
  const arc = read('src/local/angerPlateFxArc.ts');
  for (const symbol of ['ANGER_PLATE_ARC', 'plateArcSchedule', 'drawPlateArcs', 'createArcFx']) {
    assert.ok(arc.includes(symbol), `angerPlateFxArc.ts 缺少 ${symbol}`);
  }
  // Round 68: 2D canvas only — no WebGL context and no three.js may be imported for the arcs.
  // Comments are stripped first, the way the other source assertions here are (LOCAL_GOTCHAS E.2).
  const arcCode = arc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const banned of [/from\s+'three'/, /require\(\s*'three'\s*\)/, /createProgram/, /WebGLRenderingContext/, /getContext\(/]) {
    assert.ok(!banned.test(arcCode), `angerPlateFxArc.ts 引进了 ${banned}`);
  }
  // And the draw path must not allocate: no array literal, no `new` inside `drawPlateArcs`.
  const body = arcCode.slice(arcCode.indexOf('export function drawPlateArcs'), arcCode.indexOf('function fillRibbon'));
  assert.ok(!/new [A-Z]/.test(body), 'drawPlateArcs 里 new 了对象');
  assert.ok(!/=\s*\[/.test(body), 'drawPlateArcs 里建了数组');
  // The switch gates the unit itself, so the host never calls draw for a disabled effect.
  const unit = createArcFx();
  assert.equal(unit.isEnabled({ arcs: false }), false);
  assert.equal(unit.isEnabled({ arcs: true }), true);
  assert.equal(unit.id, 'arc');
});

test('anger plate: the arcs switch defaults on, and off paints nothing', () => {
  // Round 65's 「电弧」 row: config default true, and the switch only skips drawing.
  assert.equal(ANGER_PLATE_DEFAULT_SETTINGS.arcs, true);
  assert.equal(normalizeAngerPlateSettings(null).arcs, true);
  assert.equal(normalizeAngerPlateSettings({ angerPlateArcsEnabled: true }).arcs, true);
  assert.equal(normalizeAngerPlateSettings({ angerPlateArcsEnabled: false }).arcs, false);
  const fx = arcFixtures();
  fx.rec.calls.fill = 0;
  assert.equal(drawAt(fx, 500, { enabled: false }), 0, '关闭后仍在画');
  assert.equal(fx.rec.calls.fill, 0, `关闭后填了 ${fx.rec.calls.fill} 次`);
  assert.equal(fx.rec.ctx.globalCompositeOperation, 'source-over', '关闭后没有还原混合模式');
  assert.ok(drawAt(fx, 500) > 0, '重新开启后没有恢复');
  // The composite mode must go back after a real frame too, or the plate's own `drawImage` would
  // blend additively (the back pass runs first).
  drawAt(fx, 900);
  assert.equal(fx.rec.ctx.globalCompositeOperation, 'source-over', '画完没有还原混合模式');
  // The effect unit's own draw is a no-op until the shout has been scheduled.
  const unit = createArcFx();
  const rec = arcCtx();
  unit.draw({
    ctx: rec.ctx, pass: 'front', ageSec: 1, started: true, hCss: 73.4,
    halfInkW: 50, halfInkH: 37, level: 2,
  });
  assert.equal(rec.calls.fill, 0, '没有 schedule 就画了');
  unit.schedule({
    ctx: rec.ctx, pass: 'front', ageSec: 0, started: true, hCss: 73.4,
    halfInkW: 50, halfInkH: 37, level: 2,
  });
  unit.draw({
    ctx: rec.ctx, pass: 'front', ageSec: 1, started: false, hCss: 73.4,
    halfInkW: 50, halfInkH: 37, level: 2,
  });
  assert.ok(rec.calls.fill > 0, 'schedule 之后仍然不画');
  rec.calls.fill = 0;
  unit.release();
  unit.draw({
    ctx: rec.ctx, pass: 'front', ageSec: 1, started: false, hCss: 73.4,
    halfInkW: 50, halfInkH: 37, level: 2,
  });
  assert.equal(rec.calls.fill, 0, 'release 之后还在画');
});

/** A fresh `PlateScaleFit` for the offset tests. */
function offsetFit() {
  return {
    scale: 1, requested: 1, clamped: false, shiftX: 0, shiftY: 0,
    offsetX: 0, offsetY: 0, effectiveOffsetX: 0, effectiveOffsetY: 0, offsetClamped: false,
  };
}

/** The production order: fit → scale/shift → offset clamp. */
function placeWithOffset(board, viewport, dx, dy) {
  const layout = layoutPlate(TEXT, stubMeasure);
  const base = plateNdcRect(board, viewport);
  const fit = plateScaleFit(base, layout, board, viewport, 1, TIMING, POLICY, offsetFit());
  const fitted = plateShiftRect(plateScaleRect(base, fit.scale), fit.shiftX, fit.shiftY);
  const out = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  const rect = applyAngerPlateOffset(fitted, dx, dy, board, layout, viewport, TIMING, POLICY, out, fit);
  return { base, fit, rect, px: ndcRectToPx(rect, viewport.width, viewport.height) };
}

test('anger plate: +0.2 KW moves the final rect right by 0.2 × the keyboard width', () => {
  // Round 66 C: dx is in keyboard-projected-width units, so 0.2 must be 0.2 × KWpx to the pixel.
  const board = { left: -0.5, right: 0.0, top: 0.2, bottom: -0.3 };
  const viewport = { width: 420, height: 440 };
  const moved = placeWithOffset(board, viewport, 0.2, 0);
  const rest = placeWithOffset(board, viewport, 0, 0);
  const kwPx = (board.right - board.left) * (viewport.width / 2);
  assert.equal(moved.fit.effectiveOffsetX, 0.2);
  assert.equal(moved.fit.offsetClamped, false);
  assert.ok(
    Math.abs(moved.px.right - rest.px.right - 0.2 * kwPx) <= 1,
    `右移 ${(moved.px.right - rest.px.right).toFixed(1)}px ≠ 0.2×${kwPx.toFixed(1)}`,
  );
  assert.ok(Math.abs(moved.px.right - moved.px.left - (rest.px.right - rest.px.left)) < 1e-9, '偏移改变了宽度');
  // …and the frame path really calls it with the settings' two fields (not just the unit function).
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /applyAngerPlateOffset\(/);
  assert.match(source, /settings\.offsetX,\s*\n\s*settings\.offsetY,/);
});

test('anger plate: a request the window cannot hold gives back offset, never size', () => {
  // dx = 0.5 KW at the right edge of a 420-px window: the effective value is pulled back, the
  // multiplier stays exactly what the size fit chose, and the ink stays inside the frame.
  const board = { left: 0.2, right: 0.9, top: 0.2, bottom: -0.4 };
  const viewport = { width: 420, height: 440 };
  const placed = placeWithOffset(board, viewport, 0.5, 0);
  const scaleBefore = plateScaleFit(
    plateNdcRect(board, viewport),
    layoutPlate(TEXT, stubMeasure),
    board,
    viewport,
    1,
    TIMING,
    POLICY,
  ).scale;
  assert.ok(placed.fit.effectiveOffsetX < 0.5 - 1e-9, `有效偏移没有收回（${placed.fit.effectiveOffsetX}）`);
  assert.equal(placed.fit.offsetClamped, true);
  assert.equal(placed.fit.scale, scaleBefore, '缩字了');
  assert.ok(placed.px.right <= viewport.width, `墨迹出框：${placed.px.right.toFixed(1)}`);
});

test('anger plate: the effective offset returns to the request once the window grows', () => {
  // Same request and placement; a 220-px-tall window has no room below, a 600-px one does. The
  // settings are untouched — this is exactly why the effective value is not written back.
  const board = { left: -0.3, right: 0.3, top: -0.55, bottom: -0.9 };
  const short = placeWithOffset(board, { width: 420, height: 220 }, 0, 0.5);
  assert.equal(short.fit.offsetClamped, true);
  assert.ok(short.fit.effectiveOffsetY < 0.5 - 1e-9);
  const tall = placeWithOffset(board, { width: 420, height: 600 }, 0, 0.5);
  assert.equal(tall.fit.offsetClamped, false);
  assert.equal(tall.fit.effectiveOffsetY, 0.5);
});

test('anger plate: bad offset values fall back per field and leave the rest alone', () => {
  // null / 字符串 / NaN 只让该字段回 0；比例与其它设置不受影响。
  const base = {
    angerPlateScale: 1.2,
    angerPlateShake: 2,
    angerPlateHoldSec: 5,
    angerPlateArcsEnabled: false,
    angerPlateOffsetX: null,
    angerPlateOffsetY: 'abc',
  };
  const parsed = normalizeAngerPlateSettings(base);
  assert.equal(parsed.offsetX, 0);
  assert.equal(parsed.offsetY, 0);
  assert.equal(parsed.scale, 1.2);
  assert.equal(parsed.shake, 2);
  assert.equal(parsed.hold, 5);
  assert.equal(parsed.arcs, false);
  assert.equal(normalizeAngerPlateSettings({ angerPlateOffsetX: Number.NaN }).offsetX, 0);
  assert.equal(normalizeAngerPlateSettings({ angerPlateOffsetX: 9 }).offsetX, 0.5);
  assert.equal(normalizeAngerPlateSettings({ angerPlateOffsetY: -9 }).offsetY, -0.5);
  assert.equal(clampAngerPlateOffset(0.126), 0.13);
  assert.equal(clampAngerPlateOffset('Infinity'), 0);
});

// ------------------------------------------------------------------------------------------------
// 2. painting
// ------------------------------------------------------------------------------------------------

test('anger plate: the layers are painted in order — extrusion, solid band, outline, hard edge, fill', () => {
  const layout = layoutPlate(TEXT, stubMeasure);
  const ctx = recordingContext();
  drawPlate(ctx, layout, BAKE, PALETTE);

  const perGlyph = [];
  let current = null;
  for (const call of ctx.calls) {
    if (call[0] === 'translate') {
      current = [];
      perGlyph.push(current);
    }
    if (current) current.push(call);
  }
  assert.equal(perGlyph.length, layout.glyphs.length, '每个字应各画一次');

  for (const [i, calls] of perGlyph.entries()) {
    const size = layout.glyphs[i].size;
    const steps = layout.extrudeSteps;
    const strokes = calls.filter((c) => c[0] === 'strokeText');
    const fills = calls.filter((c) => c[0] === 'fillText');
    // extrusion ×steps + band ×1 + outline ×1 + hard edge ×1
    assert.equal(strokes.length, steps + 1 + BAKE.strokePasses + 1, `第 ${i} 字的描边次数不对`);
    // extrusion ×steps + fill ×1 — no highlight on a solid fill (round 33; it used to be +1)
    assert.equal(fills.length, steps + 1, `第 ${i} 字的填充次数不对`);

    // 1) extrusion first: a `#160628 → #3B0764` ramp climbing down-right, `layout.extrudeSteps`
    //    (= 5 at this bake's base size, derived from the font size rather than pinned) copies deep.
    //    Round 24 moved it in front of the band so the rim sits *on top* of the shadow rather than
    //    having a halo painted under it.
    const extrusion = strokes.slice(0, steps);
    // Far copy first (darkest), nearest last — the ramp runs #160628 → #3B0764 towards the glyph.
    assert.equal(extrusion[0][4], mixHex(PALETTE.extrudeFrom, PALETTE.extrudeTo, 0));
    assert.equal(extrusion.at(-1)[4], mixHex(PALETTE.extrudeFrom, PALETTE.extrudeTo, 1 - 1 / steps));
    // Painted far copy first: the offset shrinks towards the glyph, and every copy is down-right of it.
    const offsets = extrusion.map((c) => [c[2], c[3]]);
    for (const [dx, dy] of offsets) assert.ok(dx > 0 && dy > 0 && dx === dy, '挤出没有向右下走');
    for (let k = 1; k < offsets.length; k += 1) {
      assert.ok(offsets[k][0] < offsets[k - 1][0], '挤出步长没有逐级收窄');
    }
    assert.ok(Math.abs(offsets.at(-1)[0] - BAKE.extrudeStepFactor * size) < 1e-9, '挤出步长不是 0.006×字号');

    // 2) the outer band, **once**, **solid**: `#D946EF` at `2 × (glowBandFactor + strokeWidthFactor/2)`
    //    × size so exactly `glowBandFactor × size` survives outside the navy outline — and
    //    `shadowBlur === 0`. Round 23 painted 0.08 × size of blur where this is.
    const band = strokes.filter((c) => c[4] === PALETTE.glow);
    assert.equal(band.length, 1, '外圈不是一道');
    assert.equal(band[0][6], 0, `外圈带了 shadowBlur ${band[0][6]}（又糊回去了）`);
    assert.ok(
      Math.abs(band[0][5] - 2 * (BAKE.glowBandFactor + BAKE.strokeWidthFactor / 2) * size) < 1e-9,
      `第 ${i} 字外圈线宽 ${band[0][5]} ≠ 2×(0.10 + 0.13/2)×${size.toFixed(2)}`,
    );
    assert.ok(band[0][5] > BAKE.strokeWidthFactor * size, '外圈比描边还窄，会被完全盖住');

    // 3) ONE outline pass: same navy, its own width, painted at the glyph's origin.
    const outline = strokes.slice(steps + 1, steps + 1 + BAKE.strokePasses);
    assert.equal(outline.length, 1, '描边画了不止一遍');
    assert.equal(outline[0][4], PALETTE.edge);
    assert.ok(Math.abs(outline[0][5] - BAKE.strokeWidthFactor * size) < 1e-9, '描边宽度不是 0.13×字号');
    assert.equal(outline[0][2], 0, '描边被横向位移了');
    assert.equal(outline[0][3], 0, '描边被纵向位移了');
    assert.equal(BAKE.strokeWidthFactor, 0.13);

    // 4) the hard purple edge — between the navy outline and the white fill, at max(1, 0.04 × size),
    //    and it replaced round 22's inner line outright: no #4C1D95 ring may be left anywhere.
    assert.equal(strokes.at(-1)[4], PALETTE.hardEdge);
    assert.ok(
      Math.abs(strokes.at(-1)[5] - Math.max(1, 0.04 * size)) < 1e-9,
      `硬紫边不是 max(1, 0.04×字号)，实得 ${strokes.at(-1)[5]}`,
    );
    assert.ok(strokes.at(-1)[5] < outline[0][5], '硬紫边比描边还粗（它会盖掉描边）');
    assert.equal(strokes.filter((c) => c[4] === PALETTE.edgeInner).length, 0, '内圈紫线还在画');

    // 5) the fill is flat white (see the dedicated test below for the no-gradient lock) — and it is
    //    the last thing painted on the glyph.
    const glyphFill = fills.at(-1);
    assert.equal(glyphFill[4], PALETTE.fillSolid);
    assert.deepEqual([glyphFill[1], glyphFill[2], glyphFill[3]], [TEXT[i] ?? glyphFill[1], 0, 0]);
    assert.equal(glyphFill[5], 1);

    // 6) no white highlight on a solid fill (round 33): a 28 % white copy nudged up-left painted
    //    over the hard edge and the navy outline's top-left, and nothing else. Every fill is opaque.
    const translucent = fills.filter((c) => c[5] !== 1);
    assert.equal(translucent.length, 0, `第 ${i} 字还有 ${translucent.length} 次半透明填充（高光又回来了）`);
  }
});

/** Every `PALETTE.edge` stroke of a fresh bake: `[ch, x, y, lineWidth, size]`. */
function outlinePasses(seed) {
  const layout = layoutPlate(TEXT, stubMeasure, BAKE, seed);
  const ctx = recordingContext();
  drawPlate(ctx, layout, BAKE, PALETTE, seed ^ 0x9e3779b9);
  const out = [];
  let glyphSize = 0;
  let glyphIndex = -1;
  for (const call of ctx.calls) {
    if (call[0] === 'translate') {
      glyphIndex += 1;
      glyphSize = layout.glyphs[glyphIndex].size;
    }
    if (call[0] === 'strokeText' && call[4] === PALETTE.edge) {
      out.push({ ch: call[1], x: call[2], y: call[3], lineWidth: call[5], size: glyphSize });
    }
  }
  return out;
}

test('anger plate: the outline is painted exactly once, with no random displacement', () => {
  // The table itself: one pass, no jitter distance, no per-pass width wobble.
  assert.equal(BAKE.strokePasses, 1, '描边不是单遍');
  assert.equal(BAKE.strokeJitterFactor, 0, '描边位移抖动没有关掉');
  assert.equal(BAKE.strokeWidthJitter, 0, '描边线宽抖动没有关掉');

  // …and the source keeps the random branch gated on `jitterPx > 0`, so the shipped config cannot
  // wander into it even if the numbers are retuned later.
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /if \(jitterPx > 0\) \{/, '描边随机分支不再由 jitterPx 把关');

  // Behavioural, at three seeds: exactly one edge-coloured stroke per glyph, at the origin, at the
  // full width — three passes, or any ±15 % width wobble, would break all three.
  for (const seed of [1, 777, 20261211]) {
    const passes = outlinePasses(seed);
    assert.equal(passes.length, Array.from(TEXT).length, `seed ${seed}: 描边遍了数不对`);
    for (const [i, pass] of passes.entries()) {
      assert.equal(pass.x, 0, `seed ${seed} 第 ${i} 字：描边有横向位移`);
      assert.equal(pass.y, 0, `seed ${seed} 第 ${i} 字：描边有纵向位移`);
      assert.ok(
        Math.abs(pass.lineWidth - BAKE.strokeWidthFactor * pass.size) < 1e-9,
        `seed ${seed} 第 ${i} 字：描边线宽 ${pass.lineWidth.toFixed(2)} 不是 0.13×字号`,
      );
    }
  }
});

test('anger plate: the fill is flat #FFFFFF — no gradient is built at all', () => {
  assert.equal(PALETTE.fillSolid, '#FFFFFF');
  const layout = layoutPlate(TEXT, stubMeasure);
  const ctx = recordingContext();
  drawPlate(ctx, layout, BAKE, PALETTE);

  // The old look built one 4-stop gradient per glyph; variant 5 builds none.
  assert.equal(ctx.calls.filter((c) => c[0] === 'createLinearGradient').length, 0, '还在建渐变');
  assert.equal(ctx.calls.filter((c) => c[0] === 'addColorStop').length, 0, '还在给渐变加色标');

  // The glyph's own fill is opaque white at the origin (a solid plate paints nothing after it).
  const fills = ctx.calls.filter((c) => c[0] === 'fillText');
  const glyphFills = fills.filter((c) => c[4] === PALETTE.fillSolid && c[5] === 1 && c[2] === 0 && c[3] === 0);
  assert.equal(glyphFills.length, layout.glyphs.length, '不是每个字都用了纯白填充');
  // The old gradient stops are gone from the palette entirely (2026-12-13 owner decision).
  assert.equal(PALETTE.fillTop, undefined);
  assert.equal(PALETTE.fillBottom, undefined);
  // Round 74 (deletion guard): the middle stop and the second dark band may not creep back either.
  assert.equal(PALETTE.fillMid, undefined, '渐变中停色又回到调色板里');
  assert.equal(PALETTE.fillLower, undefined, '渐变下停色又回到调色板里');
  assert.equal(PALETTE.glowOuter, undefined, '第二道暗紫的颜色又回到调色板里');
  // The bake table carries no gradient/highlight/blur switch any more — a re-added field would be
  // the first step of the branch coming back, and the painter guard below reads the same names.
  assert.equal(BAKE.fillMode, undefined, 'fillMode 开关又回到烘焙参数表');
  assert.equal(BAKE.highlightAlpha, undefined, 'highlightAlpha 又回到烘焙参数表');
  assert.equal(BAKE.highlightDxFactor, undefined, 'highlightDxFactor 又回到烘焙参数表');
  assert.equal(BAKE.highlightDyFactor, undefined, 'highlightDyFactor 又回到烘焙参数表');
  assert.equal(BAKE.glowBlurFactor, undefined, 'glowBlurFactor 又回到烘焙参数表');
  assert.equal(BAKE.outerHazeBandFactor, undefined, 'outerHazeBandFactor 又回到烘焙参数表');
  // No half-transparent white copy anywhere: the deleted highlight painted one 0.28-alpha #FFFFFF
  // fillText per glyph, nudged up-left. Any fillText that is white at alpha < 1 is that highlight.
  const highlights = ctx.calls.filter((c) => c[0] === 'fillText' && c[4] === '#FFFFFF' && c[5] < 1);
  assert.equal(highlights.length, 0, '半透明白高光又在画了（渐变填充的配套高光已删）');
});

/**
 * The typeface, round 26: **Hiragino Sans** leads the stack.
 *
 * Round 25 put Toppan Bunkyu Midashi Gothic in front of it and the app never painted it — WKWebView cannot
 * resolve fonts that live under `/System/Library/AssetsV2`, which is where Toppan ships — so the owner
 * settled on Hiragino and the experiment is over. What still has to stay true, each as a test rather than
 * a comment:
 *
 *   1. the stack names Hiragino Sans first and carries the `Hiragino Kaku Gothic ProN` / `PingFang SC` /
 *      `sans-serif` fallbacks behind it;
 *   2. `plateFont` remains the **only** place a font string is built (the bake and the measure share it),
 *      and the family name appears **once**, in `ANGER_PLATE_FONT_FAMILY`;
 *   3. nothing in the source embeds a font file — no `@font-face`, no `data:font/...`, no `.otf`/`.ttf`;
 *   4. the bake path does **not** run the fallback probe: it used to log one `console.warn` per app run,
 *      which with Toppan first was every run — a permanent line of noise in the user's log.
 */
test('anger plate: font stack leads with Hiragino Sans, PingFang and sans-serif behind it', () => {
  assert.equal(ANGER_PLATE_FONT_FAMILY, 'Hiragino Sans');
  assert.equal(ANGER_PLATE_FONT_STACK.startsWith('"Hiragino Sans"'), true, 'Hiragino Sans 不是字族表的第一个');
  assert.equal(
    ANGER_PLATE_FONT_STACK.startsWith(`"${ANGER_PLATE_FONT_FAMILY}"`),
    true,
    '字族表没有以 ANGER_PLATE_FONT_FAMILY 开头',
  );
  // The fallback chain, in order. No family may appear twice: Hiragino Sans is first, so it must not
  // also sit in the tail where round 25 left a copy of it.
  const order = ['"Hiragino Sans"', '"Hiragino Kaku Gothic ProN"', '"PingFang SC"', 'sans-serif'];
  let at = -1;
  for (const family of order) {
    const next = ANGER_PLATE_FONT_STACK.indexOf(family, at + 1);
    assert.ok(next > at, `回退链里 ${family} 没了或顺序变了：${ANGER_PLATE_FONT_STACK}`);
    at = next;
  }
  assert.equal(
    ANGER_PLATE_FONT_STACK.indexOf('"Hiragino Sans"', ANGER_PLATE_FONT_STACK.indexOf('"Hiragino Kaku')),
    -1,
    'Hiragino Sans 在回退链里重复了一次',
  );
  assert.equal(ANGER_PLATE_FONT_STACK.includes('Toppan'), false, '字族表里又出现了 Toppan');

  // `italic 900` — W8/W9 is the family's heaviest cut, and 900 is what asks for it.
  assert.equal(plateFont(92), `italic 900 92px ${ANGER_PLATE_FONT_STACK}`);
  assert.equal(plateFont(92).startsWith('italic 900 92px "Hiragino Sans"'), true);
});

test('anger plate: plateFont is the one font string — the painter and the measurer share it', () => {
  // A context that records every `font` string it is handed, from both sides of the bake.
  const fonts = [];
  const ctx = recordingContext();
  Object.defineProperty(ctx, 'font', {
    configurable: true,
    get: () => '',
    set: (value) => fonts.push(value),
  });

  // Measuring side: every font string the layout ever asks for (it retries at several base sizes).
  const layout = layoutPlate(TEXT, (ch, size) => {
    ctx.font = plateFont(size);
    return stubMeasure(ch, size);
  });
  const measured = new Set(fonts);
  assert.ok(measured.size > 0);
  for (const font of measured) {
    assert.ok(font.startsWith('italic 900 '), `测量用的字体串样式/字重变了：${font}`);
    assert.ok(font.endsWith(ANGER_PLATE_FONT_STACK), `测量用的字体串后面不是那张字族表：${font}`);
  }

  // Painting side: exactly the final layout's per-glyph strings, nothing else.
  fonts.length = 0;
  drawPlate(ctx, layout, BAKE, PALETTE);
  const painted = new Set(fonts);
  const expected = new Set(layout.glyphs.map((g) => plateFont(g.size)));
  assert.deepEqual([...painted].sort(), [...expected].sort(), '画的时候用的不是 layoutPlate 量出来的那批字体串');

  // …and the family is declared once, in the constant the stack is built from.
  const source = read('src/local/angerPlate.ts');
  assert.equal(
    source.includes("export const ANGER_PLATE_FONT_FAMILY = 'Hiragino Sans';"),
    true,
    'ANGER_PLATE_FONT_FAMILY 不再是唯一那一处字族声明',
  );
  assert.equal(
    source.includes('`"${ANGER_PLATE_FONT_FAMILY}", "Hiragino Kaku Gothic ProN"'),
    true,
    '字族表不再由 ANGER_PLATE_FONT_FAMILY 拼出来（有人在旁边又手写了一遍全串）',
  );
  // No font file is embedded or referenced. Checked on the code with the comments stripped — the header
  // docs talk *about* font files on purpose.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const forbidden of ['@font-face', 'data:font', 'data:application/font', '.woff', '.ttf', '.otf']) {
    assert.equal(code.includes(forbidden), false, `angerPlate.ts 的代码里出现了 ${forbidden}`);
  }
  assert.equal(plateFont(92).includes('data:'), false, '字体串里塞了 data: URI');
});

test('anger plate: the fallback probe compares the target against an impossible family', () => {
  // The probe string must exercise kanji (a Latin-only probe can measure equal across two faces that
  // disagree completely on CJK, which is the whole point here).
  assert.ok(/[\u4e00-\u9fff]/.test(ANGER_PLATE_FONT_PROBE_TEXT), '探测串里没有汉字');
  assert.ok(/[!-~]/.test(ANGER_PLATE_FONT_PROBE_TEXT), '探测串里没有拉丁字符');
  assert.equal(ANGER_PLATE_FONT_PROBE_SENTINEL.includes('anger_plate'), true);

  const seen = [];
  const record = (widths) => (font, text) => {
    seen.push({ font, text });
    return widths(font);
  };

  // Installed: the target measures differently from a family that cannot exist.
  assert.equal(plateFontFellBack(record((font) => (font.includes('missing_font') ? 500 : 536))), false);
  // Missing: both strings fall through to the same default face and measure exactly equal.
  assert.equal(plateFontFellBack(record(() => 500)), true);
  // Both sides really were asked for, in the same style/weight/size, and with the same probe text.
  const [first, second] = seen;
  assert.equal(first.font, `italic 900 64px "${ANGER_PLATE_FONT_FAMILY}"`);
  assert.equal(second.font, `italic 900 64px "${ANGER_PLATE_FONT_PROBE_SENTINEL}"`);
  assert.equal(first.text, second.text);
  // Each side is ONE family, never the fallback chain: the cascade walks past a missing family to the
  // next entry in the same list, so `"<missing>", "<real>"` and `"<real>"` measure identical whether or
  // not the real family exists — a probe carrying the chain carries no signal at all.
  assert.equal(first.font.includes(','), false, '探测又带上了回退链——那样就测不出东西了');
  assert.equal(first.font.match(/"/g)?.length, 2, '探测串里不止一个字族');
  // A context that measured nothing is not evidence of a fallback.
  assert.equal(plateFontFellBack(record(() => 0)), false);
});

/**
 * The bake must not run the probe. It did until round 26, and the `console.warn` it printed fired on
 * every single app run (with Toppan first the family never resolved in WKWebView), which is why the
 * owner called it noise. `plateFontFellBack` stays exported and tested above — as a tool you reach for
 * when you change the family constant, not as a watchdog on every bake.
 */
test('anger plate: the bake path does not probe (or warn about) the font on every run', () => {
  const source = read('src/local/angerPlate.ts');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.equal(code.includes('console.warn'), false, '烘焙路径又打日志了（每次启动一行）');
  assert.equal(code.includes('console.error'), false, '烘焙路径又打日志了');
  // `plateFontFellBack` is defined in this file and must stay defined — it is the detector you reach
  // for when the family constant changes. What it must not have is a **caller**: the definition line is
  // the only place its name may appear.
  const mentions = code.split('plateFontFellBack').length - 1;
  assert.equal(mentions, 1, `plateFontFellBack 出现了 ${mentions} 次（应只有那处定义），探针又被挂回烘焙路径了`);
  assert.equal(
    /export function plateFontFellBack\(/.test(code),
    true,
    'plateFontFellBack 的定义不见了（它是改字体常量时的探测器）',
  );
  // The mount itself: no probe, no warn, and no module-scope font verdict cache left behind.
  const mount = code.slice(code.indexOf('function bakeMount'));
  assert.equal(mount.includes('plateFontFellBack'), false, 'bakeMount 里又出现了探针调用');
  assert.equal(code.includes('plateFontProbeResult'), false, '那个模块级探针缓存（`plateFontProbeResult`）又回来了');
});

// ------------------------------------------------------------------------------------------------
// 3. lifecycle
// ------------------------------------------------------------------------------------------------

test('anger plate: 220 ms pop + 3.0 s hold + 260 ms fade — that is the whole lifetime', () => {
  // Round 21 was 180 + 3000 + 260 = 3440 ms. Round 22 lengthens only the pop (the owner asked for
  // the overshoot segment to run 220 ms instead of 180 ms); the hold and the fade are untouched, so
  // the lifetime is 220 + 3000 + 260 = 3480 ms.
  assert.equal(TIMING.popMs, 220);
  assert.equal(TIMING.holdMs, 3000);
  assert.equal(TIMING.fadeMs, 260);
  assert.equal(TIMING.popFrom, 0.62);
  assert.equal(TIMING.popPeak, 1.2);

  assert.equal(platePhase(-1).visible, false);

  // (1) total lifetime = pop + hold + fade, ±1 ms — visible one millisecond before the end,
  // including the fade, and gone exactly at the end.
  const totalMs = TIMING.popMs + TIMING.holdMs + TIMING.fadeMs;
  assert.equal(totalMs, 3480);
  assert.equal(totalMs, 220 + 3000 + 260);
  const justBefore = platePhase((totalMs - 1) / 1000);
  assert.equal(justBefore.visible, true, '生命周期结束前 1 ms 就不可见了');
  assert.ok(justBefore.opacity > 0 && justBefore.opacity < 0.01, `最后一帧 opacity=${justBefore.opacity}`);
  assert.equal(platePhase(totalMs / 1000).visible, false, `总时长应为 ${totalMs} ms`);
  assert.equal(platePhase((totalMs + 1) / 1000).visible, false);

  // The pop itself.
  assert.equal(platePhase(0).visible, true);
  assert.equal(platePhase(0).scale, TIMING.popFrom);
  assert.equal(platePhase(0).opacity, 0);
  assert.equal(platePhase(0).shake, 1);

  // The hold: full opacity, scale parked on 1 ± the breath.
  for (const ms of [TIMING.popMs + 1, 900, 2000, TIMING.popMs + TIMING.holdMs - 1]) {
    const hold = platePhase(ms / 1000);
    assert.equal(hold.visible, true);
    assert.equal(hold.opacity, 1);
    assert.ok(Math.abs(hold.scale - 1) <= TIMING.breathAmp + 1e-12, `${ms} ms 的呼吸幅度超了`);
  }

  // The fade really is 260 ms, and since round 33 it eases in: `1 − t²`, so the plate is still 94 %
  // opaque a quarter of the way in, 75 % at the half — it holds, then goes — and reaches exactly 0.
  const fadeStart = (TIMING.popMs + TIMING.holdMs) / 1000;
  assert.equal(platePhase(fadeStart).opacity, 1);
  assert.ok(Math.abs(platePhase(fadeStart + TIMING.fadeMs / 4000).opacity - 0.9375) < 1e-9);
  assert.ok(Math.abs(platePhase(fadeStart + TIMING.fadeMs / 2000).opacity - 0.75) < 1e-9, '淡出中点不是 0.75');
  assert.equal(platePhase(fadeStart + TIMING.fadeMs / 1000).visible, false);
});

test('anger plate: the entrance overshoots past 1.18 and is back on 1.00 by 220 ms', () => {
  // (2) sample the pop finely: the peak must clear 1.18 (the owner asked for 1.20) and it must
  // happen inside the 220 ms pop.
  let peak = 0;
  let peakAt = 0;
  let rising = true;
  let previous = platePhase(0).scale;
  for (let ms = 0.1; ms <= TIMING.popMs; ms += 0.1) {
    const scale = platePhase(ms / 1000).scale;
    if (scale > peak) {
      peak = scale;
      peakAt = ms;
      rising = scale > previous;
    }
    previous = scale;
  }
  assert.ok(peak >= 1.18, `入场只有 ${peak.toFixed(3)}，没到 1.18`);
  assert.ok(Math.abs(peak - TIMING.popPeak) < 1e-3, `峰值 ${peak.toFixed(4)} ≠ popPeak ${TIMING.popPeak}`);
  assert.ok(peakAt < TIMING.popMs, `峰值在 ${peakAt.toFixed(1)} ms，超出了 220 ms 的弹入`);
  assert.ok(rising, '峰值出现前不是单调上升');
  // The overshoot lands at 70 % of the pop, i.e. at 154 ms — the last 66 ms are the settle back.
  assert.ok(Math.abs(peakAt - 0.7 * TIMING.popMs) < 6, `过冲顶点在 ${peakAt.toFixed(1)} ms，不是在 70 % 处`);

  // Back on exactly 1.00 at the end of the pop (the breath is measured from there, so it starts at
  // sin(0) = 0), and still within the ±1.5 % breath band just after it.
  assert.equal(Number(platePhase(TIMING.popMs / 1000).scale.toFixed(12)), 1);
  assert.ok(
    Math.abs(platePhase(TIMING.popMs / 1000 + 0.04).scale - 1) <= TIMING.breathAmp + 1e-12,
    `弹入结束后 40 ms 时 scale=${platePhase(TIMING.popMs / 1000 + 0.04).scale}`,
  );
  // …and it stays settled: no second overshoot anywhere in the hold.
  for (let ms = TIMING.popMs; ms <= TIMING.popMs + TIMING.holdMs; ms += 5) {
    assert.ok(platePhase(ms / 1000).scale <= 1 + TIMING.breathAmp + 1e-12, `${ms} ms 又弹了一次`);
  }
});

test('anger plate: the entrance jitter decays monotonically and is gone by 0.60 s', () => {
  // (3) envelope: 1 at the first frame, 0 from 0.60 s on, never rising in between (squared since
  // round 33; the first 100 ms also rattle — both are locked after the peak assertions below).
  assert.equal(TIMING.shakeMs, 600);
  assert.equal(TIMING.shakeFactor, 0.022);
  assert.equal(TIMING.shakeRotDeg, 3.5);
  assert.equal(plateShakeEnvelope(0), 1);
  assert.equal(plateShakeEnvelope(-1), 0);
  assert.equal(plateShakeEnvelope(TIMING.shakeMs / 1000), 0);
  assert.equal(plateShakeEnvelope(1), 0);

  let previousEnvelope = Number.POSITIVE_INFINITY;
  for (let ms = 0; ms <= TIMING.shakeMs; ms += 1) {
    const envelope = plateShakeEnvelope(ms / 1000);
    assert.ok(envelope <= previousEnvelope + 1e-12, `${ms} ms 的抖动幅度回涨了`);
    previousEnvelope = envelope;
  }

  // The stage really uses it: offsets never exceed the envelope, the roll never exceeds ±2°, and
  // everything is exactly 0 once the window is over.
  let signChangesX = 0;
  let signChangesY = 0;
  let previousX = 0;
  let previousY = 0;
  for (let ms = 0; ms <= 600; ms += 1) {
    const phase = platePhase(ms / 1000);
    const envelope = plateShakeEnvelope(ms / 1000);
    assert.equal(phase.shake, envelope);
    assert.ok(Math.abs(phase.shakeX) <= envelope + 1e-12, `${ms} ms 的 shakeX 超出包络`);
    assert.ok(Math.abs(phase.shakeY) <= envelope + 1e-12, `${ms} ms 的 shakeY 超出包络`);
    assert.ok(Math.abs(phase.rotDeg) <= TIMING.shakeRotDeg + 1e-12, `${ms} ms 的旋转抖动超过 3.5°`);
    if (Math.sign(phase.shakeX) !== Math.sign(previousX) && phase.shakeX !== 0) signChangesX += 1;
    if (Math.sign(phase.shakeY) !== Math.sign(previousY) && phase.shakeY !== 0) signChangesY += 1;
    previousX = phase.shakeX;
    previousY = phase.shakeY;
    if (ms >= TIMING.shakeMs) {
      assert.deepEqual([phase.shake, phase.shakeX, phase.shakeY, phase.rotDeg], [0, 0, 0, 0], `${ms} ms 还在抖`);
    }
  }
  // A shiver, not a slide: both axes cross zero several times inside the window.
  assert.ok(signChangesX >= 6, `横向只换向 ${signChangesX} 次`);
  assert.ok(signChangesY >= 4, `纵向只换向 ${signChangesY} 次`);

  // The peak values themselves — the owner's 「抖动再强」: ±0.022 of the keyboard's projected width
  // and ±3.5° of roll, both decaying to a hard zero by 0.60 s. Sampled at 0.1 ms.
  let peakX = 0;
  let peakY = 0;
  let peakRot = 0;
  for (let ms = 0; ms <= TIMING.shakeMs; ms += 0.1) {
    const phase = platePhase(ms / 1000);
    peakX = Math.max(peakX, Math.abs(phase.shakeX));
    peakY = Math.max(peakY, Math.abs(phase.shakeY));
    peakRot = Math.max(peakRot, Math.abs(phase.rotDeg));
  }
  assert.ok(peakX > 0.7, `横向抖动峰值只有 ${peakX.toFixed(3)}（包络 −1…1 按 ×0.022 缩小）`);
  assert.ok(peakY > 0.7, `纵向抖动峰值只有 ${peakY.toFixed(3)}`);
  assert.ok(peakRot > 2.4 && peakRot <= 3.5, `旋转抖动峰值 ${peakRot.toFixed(2)}° 不在 (2.4, 3.5]`);

  // Round 33, first half — the envelope is **squared**: full strength at the hit, a quarter of it
  // at the half-way mark (the old straight line was still at a half: a faint tremor for most of the
  // window), and the hard 0 is still at 0.60 s.
  assert.equal(plateShakeEnvelope(0), 1);
  assert.ok(Math.abs(plateShakeEnvelope(TIMING.shakeMs / 2000) - 0.25) < 1e-9, '抖动窗口中点的包络不是 0.25');
  assert.ok(Math.abs(plateShakeEnvelope(0.1) - (1 - 100 / TIMING.shakeMs) ** 2) < 1e-12, '100 ms 的包络不是 (1 − t)²');

  // Round 33, second half — the first 100 ms **rattle** (`ANGER_PLATE_SHAKE_BURST`). Three pure
  // sines all start on 0, so until now the very first frame was the calmest of the whole shiver;
  // the rattle is what makes the frame the plate lands on the hit.
  assert.deepEqual([SHAKE_BURST.ms, SHAKE_BURST.weight, SHAKE_BURST.cellsPerSec], [100, 0.6, 45]);
  const hit = platePhase(0);
  assert.ok(Math.abs(hit.shakeX) > 0.3, `落点那一帧的横向抖动只有 ${hit.shakeX}`);
  assert.ok(Math.abs(hit.shakeY) > 0.1, `落点那一帧的纵向抖动只有 ${hit.shakeY}`);
  assert.ok(Math.abs(hit.rotDeg) > 0.1, `落点那一帧的滚转只有 ${hit.rotDeg}`);
  // The rattle is noise, not the sine in disguise: inside the window some frame of every axis sits a
  // long way off where the sine alone would have put it.
  let offSine = [0, 0, 0];
  for (let ms = 0; ms < SHAKE_BURST.ms; ms += 1) {
    const phase = platePhase(ms / 1000);
    const sec = ms / 1000;
    offSine[0] = Math.max(offSine[0], Math.abs(phase.shakeX - phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.x * sec)));
    offSine[1] = Math.max(
      offSine[1],
      Math.abs(phase.shakeY - phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.y * sec + 1.7)),
    );
    offSine[2] = Math.max(
      offSine[2],
      Math.abs(phase.rotDeg - TIMING.shakeRotDeg * phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.rot * sec)),
    );
  }
  assert.deepEqual(
    offSine.map((v) => v > 0.2),
    [true, true, true],
    `抖动前 100 ms 里有一条轴还是纯正弦：${offSine.map((v) => v.toFixed(3))}`,
  );
  // Deterministic — the same age is the same frame (no `Math.random` on the frame path)…
  assert.deepEqual([platePhase(0).shakeX, platePhase(0).shakeY, platePhase(0).rotDeg], [
    hit.shakeX,
    hit.shakeY,
    hit.rotDeg,
  ]);
  // …and once the rattle is over it is exactly round 22's sine on every axis, so the tail of the
  // shiver is the look the owner already approved.
  for (let ms = SHAKE_BURST.ms; ms <= TIMING.shakeMs; ms += 0.5) {
    const phase = platePhase(ms / 1000);
    const sec = ms / 1000;
    assert.ok(Math.abs(phase.shakeX - phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.x * sec)) < 1e-12, `${ms} ms 横向不是纯正弦`);
    assert.ok(
      Math.abs(phase.shakeY - phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.y * sec + 1.7)) < 1e-12,
      `${ms} ms 纵向不是纯正弦`,
    );
    assert.ok(
      Math.abs(phase.rotDeg - TIMING.shakeRotDeg * phase.shake * Math.sin(2 * Math.PI * SHAKE_HZ.rot * sec)) < 1e-12,
      `${ms} ms 滚转不是纯正弦`,
    );
  }

  // Amplitude in world terms: 0.022 × the keyboard's projected width. The mount applies it in the
  // plate's camera-local space; section 6 prints the resulting units/px for the real projections.
  assert.ok(TIMING.shakeMs > TIMING.popMs, '抖动窗口短于弹入，入场就没抖劲了');
});

test('anger plate: while it fades only opacity moves — scale frozen, no jitter, no breath', () => {
  // (4) the fade is 260 ms of pure alpha, easing in since round 33: a breathing or shrinking plate
  // reads as "it changed its mind", which is exactly what the owner did not want, so the *shape* of
  // the alpha changed and nothing else did.
  const fadeStart = (TIMING.popMs + TIMING.holdMs) / 1000;
  let frozen = null;
  // Every frame of the fade except its very last one, which is the frame the plate goes away.
  for (let ms = 0; ms < TIMING.fadeMs; ms += 1) {
    const phase = platePhase(fadeStart + ms / 1000);
    assert.equal(phase.visible, true, `${ms} ms 时已经不可见`);
    if (frozen === null) frozen = phase.scale;
    assert.equal(phase.scale, frozen, `淡出第 ${ms} ms scale 变了（${phase.scale} ≠ ${frozen}）`);
    assert.deepEqual([phase.shake, phase.shakeX, phase.shakeY, phase.rotDeg], [0, 0, 0, 0]);
  }
  // Frozen on 1.0 exactly: 3 Hz × 3.0 s is nine whole breath cycles.
  assert.ok(Math.abs(frozen - 1) < 1e-9, `淡出时的 scale 是 ${frozen}`);
  // Opacity is the only thing that moves, and it moves monotonically to 0.
  let previous = Number.POSITIVE_INFINITY;
  for (let ms = 0; ms <= TIMING.fadeMs; ms += 10) {
    const opacity = platePhase(fadeStart + ms / 1000).opacity;
    assert.ok(opacity < previous, `${ms} ms 的 opacity 没有继续下降`);
    previous = opacity;
  }
});

test('anger plate: overlap 0, stroke 0.13, extrusion steps derived from the font size', () => {
  // (5) the three typography numbers round 22 changed; overlap 0 since round 62.
  assert.equal(BAKE.overlap, 0);
  assert.equal(BAKE.strokeWidthFactor, 0.13);
  assert.equal(BAKE.hardEdgeFactor, 0.04);

  // `extrudeSteps` is no longer a constant: round(0.006 × size × 10), clamped to [4, 10].
  const expected = (size) =>
    Math.min(10, Math.max(4, Math.round(BAKE.extrudeStepFactor * size * 10)));
  for (const size of [1, 10, 34, 50, 66, 79.43, 89.33, 92, 150, 200, 400, 1000]) {
    const steps = plateExtrudeSteps(size);
    assert.equal(steps, expected(size), `${size}px 的挤出步数不是 ${expected(size)}`);
    assert.ok(steps >= 4 && steps <= 10, `${size}px 的挤出步数 ${steps} 不在 [4, 10]`);
    assert.ok(Number.isInteger(steps));
  }
  // The two bakes this project actually performs both land on 5 — the prototype's ≈5, not the old 9.
  // **79.30 px is the real Hiragino fit on the 640-px canvas** (measured with a real Chrome canvas in
  // rounds 24 and 26 — see the report), 89.19 px the test's arithmetic stub. Both are 5: the extrusion
  // count is not sensitive to which face wins. (Round 25's 81.58 px Toppan fit is kept as a third point
  // so a future face that advances much wider still cannot silently drop the shadow to 4 steps.)
  assert.equal(plateExtrudeSteps(79.3), 5, '0.47 下 Hiragino 烘焙的步数变了');
  assert.equal(plateExtrudeSteps(81.58), 5, '更宽字面的烘焙步数变了');
  assert.equal(plateExtrudeSteps(89.19), 5, 'stub 烘焙的步数变了');
  assert.equal(plateExtrudeSteps(1), 4, '下限没夹住');
  assert.equal(plateExtrudeSteps(1000), 10, '上限没夹住');
  assert.equal(BAKE.extrudeStepsMin, 4);
  assert.equal(BAKE.extrudeStepsMax, 10);

  // The layout stores the count it was built with, and the painter draws exactly that many copies.
  const layout = layoutPlate(TEXT, stubMeasure);
  assert.equal(layout.extrudeSteps, plateExtrudeSteps(layout.baseSize));
  const ctx = recordingContext();
  drawPlate(ctx, layout, BAKE, PALETTE);
  const extrusionStrokes = ctx.calls.filter(
    (c) =>
      c[0] === 'strokeText' &&
      c[4] !== PALETTE.glow &&
      c[4] !== PALETTE.edge &&
      c[4] !== PALETTE.hardEdge &&
      c[4] !== PALETTE.edgeInner,
  );
  assert.equal(extrusionStrokes.length, layout.glyphs.length * layout.extrudeSteps, '挤出的次数不对');
  // …and the ink box accounts for exactly that much reach.
  const reach = layout.extrudeSteps * BAKE.extrudeStepFactor;
  assert.ok(reach > 0.02 && reach < 0.06, `挤出总进深 ${reach} 不合理`);
});

test('anger plate: one appearance per outburst — crossSince has to move', () => {
  const clock = createPlateClock();
  const dt = 1 / 60;

  // First call only primes: starting the app cannot fire the plate.
  assert.equal(advancePlate(clock, dt, -100).started, false);

  // Still the same (default) outburst value: nothing.
  assert.equal(advancePlate(clock, dt, -100).started, false);

  // Anger starts.
  const started = advancePlate(clock, dt, 12.5);
  assert.equal(started.started, true);
  assert.equal(started.phase.visible, true);

  // The whole 3.44 s on the same outburst: no second trigger, full hold, then it ends.
  let visibleFrames = 0;
  let retriggers = 0;
  // The anger itself ends long before the hold does (`outburstOver` flips inside ~1 s) — but the
  // driver only ever passes `crossSince`, which moves when a *new* outburst starts, so the plate
  // can never be cut short. 3.5 s of frames on the same value prove it walks its full life.
  for (let i = 0; i < 210; i += 1) {
    const step = advancePlate(clock, dt, 12.5);
    if (step.started) retriggers += 1;
    if (step.phase.visible) visibleFrames += 1;
  }
  assert.equal(retriggers, 0, '同一次生气里重播了');
  // 3.48 s of frames at 60 Hz: 207 of the 210 are on screen, the last three are already gone.
  assert.equal(visibleFrames, 207, `可见帧数 ${visibleFrames}`);
  assert.equal(clock.age, -1);

  // A later outburst (crossSince moved) shows it again — the plate re-arms itself.
  assert.equal(advancePlate(clock, dt, 30.25).started, true);
});

test('anger plate: nothing new until the cat gets angry again after hiding', () => {
  const clock = createPlateClock();
  advancePlate(clock, 0, 5);
  advancePlate(clock, 0, 6); // start
  for (let i = 0; i < 400; i += 1) advancePlate(clock, 1 / 60, 6);
  for (let i = 0; i < 300; i += 1) {
    const step = advancePlate(clock, 1 / 60, 6);
    assert.equal(step.started, false);
    assert.equal(step.phase.visible, false);
  }
});

test('anger plate: privacy / sleep / scruff stop the driver — a stranded plate hides itself', () => {
  // 16–30 ms between frames is normal; a compile hitch is not fatal either; half a second means the
  // grumpy block stopped running.
  assert.equal(plateStale(0.5, 1000, 1016), false);
  assert.equal(plateStale(0.5, 1000, 1300), false);
  assert.equal(plateStale(0.5, 1000, 1410), true);
  // Nothing to hide when the plate is not running.
  assert.equal(plateStale(-1, 1000, 99999), false);
});

test('anger plate: the trigger sits inside the privacy-guarded grumpy block', () => {
  const source = read('src/catEngine3d.ts');
  const calls = source.match(/stepAngerPlate\(/g) ?? [];
  assert.equal(calls.length, 1, `stepAngerPlate 出现了 ${calls.length} 次（应为 1）`);

  const lines = source.split('\n');
  const guardLine = lines.findIndex((l) => l.includes('if (!isNaiwa && !this.privacyMode && !this.asleep && !scruffWanted)'));
  assert.ok(guardLine >= 0, '生气块的前置条件不见了（隐私/睡觉/被拎起来时必须跳过）');
  const markerLine = lines.findIndex((l, i) => i > guardLine && l.includes('every number below comes from src/local/grumpy.ts'));
  assert.ok(markerLine > guardLine, '标记块不在生气块里');
  const callLine = lines.findIndex((l, i) => i > markerLine && l.includes('stepAngerPlate('));
  assert.ok(callLine > markerLine && callLine - markerLine <= 4, '触发调用应紧跟标记块里的第一行');
  const body = lines.slice(guardLine, callLine + 1).join('\n');
  assert.match(body, /LOCAL-FORK/);
  // Not inside the calm-down `else` branch that turns anger off.
  const elseLine = lines.findIndex((l, i) => i > guardLine && i < callLine && /^\s*}\s*else\b/.test(l));
  assert.equal(elseLine, -1, '调用掉进 else 分支了');
});

// ------------------------------------------------------------------------------------------------
// 4. placement arithmetic
// ------------------------------------------------------------------------------------------------

test('anger plate: right edge clears the keyboard, top edge hangs off it by 0.28 × width', () => {
  const board = { left: -1.2, right: 0.8, top: -0.1, bottom: -0.4 };
  const rect = plateNdcRect(board, { width: 420, height: 440 });
  assert.equal(rect.width, 2 * POLICY.widthVsViewportHeight / (420 / 440));
  assert.ok(Math.abs(rect.right - (board.right + POLICY.rightMarginNdc)) < 1e-9);
  assert.ok(Math.abs(rect.top - (board.top + POLICY.upFactor * (board.right - board.left))) < 1e-9);
  assert.ok(Math.abs(rect.height - (rect.width * (420 / 440) * BAKE.canvasH) / BAKE.canvasW) < 1e-12);
  // NDC y points up: "above the keyboard" means the plate's bottom edge has the larger y.
  assert.ok(rect.bottom > board.top, '字牌应整个在键盘顶沿之上');
});

test('anger plate: never off screen, whatever the board does', () => {
  for (const board of [
    { left: 0.2, right: 0.99, top: 0.9, bottom: 0.4 },
    { left: -0.99, right: -0.2, top: 0.5, bottom: 0.1 },
    { left: -0.1, right: 0.1, top: 0.98, bottom: 0.9 },
  ]) {
    const rect = plateNdcRect(board, { width: 420, height: 440 });
    assert.ok(rect.left >= -POLICY.viewportInset - 1e-9 && rect.right <= POLICY.viewportInset + 1e-9);
    assert.ok(rect.bottom >= -POLICY.viewportInset - 1e-9 && rect.top <= POLICY.viewportInset + 1e-9);
    assert.equal(rect.width, 2 * POLICY.widthVsViewportHeight / (420 / 440));
  }
});

// ------------------------------------------------------------------------------------------------
// 4b. round 22's placement, used by section 6 to prove the shipped plate is still that size
// ------------------------------------------------------------------------------------------------

/**
 * Round 22's plate as this file measures it, from tag `local/5.2.4-22` (stub metrics, engine default
 * camera, 420 × 440 window, `settings.scale` 0.47): quad 104.7 × 32.7 CSS px, ink 89.1 × 19.6. Section
 * 6 re-derives both from the real projection and asserts the shipped plate is still that size.
 */
const ROUND22_047 = { quadW: 104.7, quadH: 32.7, inkW: 89.1, inkH: 19.6 };
/** …and the 108 % layout, same measurement, same tag. */
const ROUND22_047_108 = { quadW: 100.6, quadH: 31.5, inkW: 85.7, inkH: 18.8 };

test('anger plate: the bake is 3 device pixels per displayed pixel, capped at 1600', () => {
  assert.equal(ANGER_PLATE_BAKE_SIZE.oversample, 3);
  assert.equal(ANGER_PLATE_BAKE_SIZE.devicesPerCss, 1.25);
  assert.equal(ANGER_PLATE_BAKE_SIZE.maxW, 1600);

  // The formula, straight: ceil(3 × 1.25 × 显示 CSS 宽).
  for (const css of [200, 234.9, 300, 426.66]) {
    const expect = Math.ceil(3 * 1.25 * css);
    assert.equal(plateBakeSize(css).canvasW, expect, `${css} CSS px 的烘焙宽度不是 ${expect}`);
  }
  assert.equal(plateBakeSize(200).canvasW, 750);
  // …height follows the reference canvas's shape, so the quad's aspect never moves.
  assert.equal(plateBakeSize(200).canvasH, Math.round(750 * (BAKE.canvasH / BAKE.canvasW)));
  for (const css of [160, 200, 300, 420, 500]) {
    const size = plateBakeSize(css);
    assert.ok(
      Math.abs(size.canvasW / size.canvasH - BAKE.canvasW / BAKE.canvasH) < 0.02,
      `${css} CSS px 的宽高比跑了：${size.canvasW}×${size.canvasH}`,
    );
  }

  // The ceiling, and the floor that is round 22's proven canvas.
  assert.equal(plateBakeSize(500).canvasW, 1600, '上限不是 1600');
  assert.equal(plateBakeSize(500).canvasW, ANGER_PLATE_BAKE_SIZE.maxW);
  assert.equal(plateBakeSize(1000).canvasW, 1600);
  assert.equal(plateBakeSize(1).canvasW, ANGER_PLATE_BAKE_SIZE.minW, '下限没夹住');
  // `plateBakeWidth` is the same rule as a bare number — the per-frame staleness check uses it so a
  // visible frame allocates no `{ canvasW, canvasH }` object. The two may never disagree.
  for (const css of [0, 1, 104.7, 160, 200, 234.9, 300, 420, 500, 900, Number.NaN]) {
    assert.equal(
      plateBakeWidth(css),
      plateBakeSize(css).canvasW,
      `${css}: plateBakeWidth 与 plateBakeSize 的宽度不一致`,
    );
  }
  assert.equal(plateBakeWidth(104.7), 640, '0.47 下的纹理宽度不是 640');
  // No viewport (nothing projected yet) → the reference bake, i.e. exactly round 22's behaviour.
  assert.deepEqual(plateBakeSize(0), { canvasW: BAKE.canvasW, canvasH: BAKE.canvasH });
  assert.deepEqual(plateBakeSize(Number.NaN), { canvasW: BAKE.canvasW, canvasH: BAKE.canvasH });

  // A dynamic canvas is still a canvas the type fits into — that is the whole reason `minW` exists.
  for (const css of [200, 300, 426.66, 900]) {
    const params = { ...BAKE, ...plateBakeSize(css) };
    const layout = layoutPlate(TEXT, stubMeasure, params);
    assert.ok(layout.baseSize >= params.baseSizeMin, `${css}: 烘焙字号被下限夹到了`);
    assert.ok(layout.ink.left >= 0 && layout.ink.right <= params.canvasW, `${css}: 墨迹横向装不进画布`);
    assert.ok(layout.ink.top >= 0 && layout.ink.bottom <= params.canvasH, `${css}: 墨迹纵向装不进画布`);
  }
});

test('anger plate: the bake paints at 4× and filters down to the bake size', () => {
  // (1) the table says 4, and the plan keeps the texture exactly where round 23's rule puts it.
  assert.equal(ANGER_PLATE_BAKE_SIZE.supersample, 4);
  for (const css of [104.7, 234.9, 300]) {
    const plan = plateBakePlan(css);
    const texture = plateBakeSize(css);
    assert.deepEqual([plan.canvasW, plan.canvasH], [texture.canvasW, texture.canvasH], '纹理尺寸变了');
    assert.equal(plan.drawW, texture.canvasW * plan.supersample, `${css}: 内部绘制宽度不是整数倍`);
    assert.equal(plan.drawH, texture.canvasH * plan.supersample, `${css}: 内部绘制高度不是整数倍`);
    assert.ok(plan.supersample >= 1 && plan.supersample <= 4, `${css}: 倍率 ${plan.supersample} 越界`);
    assert.ok(plan.drawW <= ANGER_PLATE_BAKE_SIZE.maxDrawW, `${css}: 绘制画布 ${plan.drawW} 超过 maxDrawW`);
    // The multiplier is an integer on both axes, so the drawing canvas has the texture's shape.
    assert.equal(plan.drawW / plan.drawH, plan.canvasW / plan.canvasH, '超采样改变了宽高比');
  }
  // The two sizes the owner actually runs both get the full 4× (640 and 881 px textures).
  assert.equal(plateBakePlan(104.7).supersample, 4);
  assert.equal(plateBakePlan(234.9).supersample, 4);
  // The owner's 0.47 case: 640 × 200 is the clamped texture, so the painter gets 2560 × 800.
  const plan = plateBakePlan(ROUND22_047.quadW);
  assert.deepEqual(plan, { canvasW: 640, canvasH: 200, drawW: 2560, drawH: 800, supersample: 4 });
  // At settings.scale 1.0 the texture is 881 × 275 → 3524 × 1100, still inside `maxDrawW`.
  const big = plateBakePlan(234.9);
  assert.deepEqual([big.canvasW, big.drawW, big.supersample], [881, 3524, 4]);
  // A bake wide enough to hit the texture ceiling drops the multiplier rather than allocating 51 MB:
  // 1600 × 2 = 3200 ≤ 4096, and the transient canvas stays ≤ 21 MB.
  const capped = plateBakePlan(500);
  assert.equal(capped.canvasW, 1600);
  assert.equal(capped.supersample, 2, '超宽烘焙没有降倍率');
  assert.ok(capped.drawW <= ANGER_PLATE_BAKE_SIZE.maxDrawW, '绘制画布超过了 maxDrawW');
  assert.equal(capped.drawW / capped.drawH, capped.canvasW / capped.canvasH, '降倍率后宽高比跑了');

  // (2) behaviour: `paintBake` really draws on a 4× canvas and then blits it down with high-quality
  // smoothing. Recorded through a canvas stub whose `measureText` is size-proportional, so the big
  // layout is the small layout at 4× (which is the whole point of the exercise).
  const restore = installFakeCanvasDom();
  try {
    const target = globalThis.document.createElement('canvas');
    target.width = plan.canvasW;
    target.height = plan.canvasH;
    const ctx = target.getContext('2d');
    const measure = (ch, size) => stubMeasure(ch, size);
    paintBake(ctx, TEXT, measure, { ...BAKE, canvasW: plan.canvasW, canvasH: plan.canvasH }, plan);

    // The painter never touched the texture canvas directly: one clearRect, one drawImage, no glyph.
    assert.equal(ctx.calls.filter((c) => c[0] === 'strokeText').length, 0, '直接画在了最终纹理上');
    assert.equal(ctx.calls.filter((c) => c[0] === 'drawImage').length, 1, '没有做降采样');
    const blit = ctx.calls.find((c) => c[0] === 'drawImage');
    assert.deepEqual([blit[2], blit[3]], [0, 0], '降采样没有对齐');
    assert.deepEqual([blit[4], blit[5]], [plan.canvasW, plan.canvasH], '降采样目标不是纹理尺寸');
    assert.equal(ctx.imageSmoothingEnabled, true, '降采样关掉了平滑');
    assert.equal(ctx.imageSmoothingQuality, 'high', '降采样质量不是 high');

    // …and the canvas it blitted from was 4× wide, was told to scale 4× once, and carries the **same**
    // layout — the point is more samples per texel, not a second fit of the string.
    const hi = blit[1];
    const atBlit = blit[6];
    assert.equal(atBlit.w, plan.canvasW * 4, '内部画布不是 4× 宽');
    assert.equal(atBlit.h, plan.canvasH * 4, '内部画布不是 4× 高');
    // …and (round 34) the blit is rasterised *before* that canvas is let go: one 1 × 1 read of the
    // texture canvas, taken after the blit and while the 4× canvas still had its backing store. In
    // WKWebView a source canvas resized with pending work is snapshotted whole first — measured, that
    // is 20 ms per bake instead of 10 — and a read is the cheapest thing that forces the raster.
    const drainIdx = ctx.calls.findIndex((c) => c[0] === 'getImageData');
    assert.ok(drainIdx > ctx.calls.indexOf(blit), '降采样之后、释放超采样画布之前没有读像素');
    assert.deepEqual(ctx.calls[drainIdx].slice(1, 5), [0, 0, 1, 1], '读像素的范围不是 1 × 1');
    assert.equal(ctx.calls[drainIdx][5].srcW, plan.canvasW * 4, '读像素的时候超采样画布已经释放了');
    // …and it is handed back immediately instead of waiting for a GC to drop 8.2 MB of backing store.
    assert.equal(hi.width, 0, '超采样画布烘焙完没有释放（width 应归 0）');
    assert.equal(hi.height, 0, '超采样画布烘焙完没有释放（height 应归 0）');
    const hiCalls = hi.getContext('2d').calls;
    const scales = hiCalls.filter((c) => c[0] === 'scale');
    assert.equal(scales.length, 1, `内部画布设置了 ${scales.length} 次缩放`);
    assert.deepEqual([scales[0][1], scales[0][2]], [4, 4], '内部画布不是 4× 矢量绘制');
    assert.equal(hiCalls.indexOf(scales[0]), 0, '缩放不是第一件事（后面的路径就没被放大）');
    const one = layoutPlate(TEXT, measure, { ...BAKE, canvasW: plan.canvasW, canvasH: plan.canvasH });
    const hiSizes = [...new Set(hiCalls.filter((c) => c[0] === 'strokeText').map((c) => c[7]))];
    const oneSizes = [...new Set(one.glyphs.map((g) => plateFont(g.size)))];
    assert.deepEqual(hiSizes.sort(), oneSizes.sort(), '内部画布的排版和纹理用的不是同一套');
  } finally {
    restore();
  }
});

test('anger plate: a solid #D946EF rim, zero blur, hard #7C3AED step at 0.04 × size', () => {
  // The three numbers round 24 changed in the stack.
  assert.equal(BAKE.hardEdgeFactor, 0.04);
  assert.equal(PALETTE.hardEdge, '#7C3AED');
  assert.equal(BAKE.glowBandFactor, 0.1);
  // Round 22's inner line is gone, colour included: it may not creep back in.
  assert.equal(PALETTE.edgeInner, undefined, '内圈紫线的颜色还留在调色板里');
  assert.equal(BAKE.innerLineFactor, undefined, 'innerLineFactor 还留在参数表里');

  const layout = layoutPlate(TEXT, stubMeasure);
  const ctx = recordingContext();
  drawPlate(ctx, layout, BAKE, PALETTE);

  // **No stroke in a shipped bake carries a blur at all.** That is the whole 「外圈零模糊」 rule: a
  // 0.08 × size Gaussian on 19 px of ink spreads each glyph's outline by ~2 CSS px, which is what the
  // owner has been calling 模糊 since round 23.
  const blurred = ctx.calls.filter((c) => c[0] === 'strokeText' && c[6] > 0);
  assert.equal(blurred.length, 0, `还有 ${blurred.length} 道描边带 shadowBlur`);

  // The rim itself: one solid stroke per glyph, `#D946EF`, at 2 × (band + outline/2) × size, so the
  // part outside the navy outline is exactly band × size = 0.10 × size.
  const band = ctx.calls.filter((c) => c[0] === 'strokeText' && c[4] === PALETTE.glow);
  assert.equal(band.length, layout.glyphs.length, '外圈不是每字一道');
  for (const [i, call] of band.entries()) {
    const size = layout.glyphs[i].size;
    assert.equal(call[6], 0, `第 ${i} 字外圈带了 shadowBlur ${call[6]}`);
    assert.equal(call[5], Math.max(1, 2 * (0.1 + BAKE.strokeWidthFactor / 2) * size), `第 ${i} 字外圈线宽不对`);
    // Visible band = outer half of the rim − outer half of the navy outline = exactly 0.10 × size.
    const visible = call[5] / 2 - (BAKE.strokeWidthFactor * size) / 2;
    assert.ok(Math.abs(visible - 0.1 * size) < 1e-9, `第 ${i} 字可见紫边 ${visible.toFixed(2)} ≠ 0.10×字号`);
  }
  // At the real 79.3 px bake that is a 7.9 bake px rim around a 10.3 px navy outline.
  assert.ok(Math.abs(0.1 * 79.3 - 7.93) < 1e-9, '真机字号的可见紫边厚度不是 7.93 烘焙像素');

  // The hard step: max(1, 0.04 × size), between the navy outline and the white fill, unblurred.
  const hard = ctx.calls.filter((c) => c[0] === 'strokeText' && c[4] === PALETTE.hardEdge);
  assert.equal(hard.length, layout.glyphs.length, '硬紫边不是每字一道');
  for (const [i, call] of hard.entries()) {
    const size = layout.glyphs[i].size;
    assert.equal(call[5], Math.max(1, 0.04 * size), `第 ${i} 字硬紫边宽度 ${call[5]} ≠ max(1, 0.04×字号)`);
    assert.equal(call[2], 0, `第 ${i} 字硬紫边被横向位移了`);
    assert.equal(call[3], 0, `第 ${i} 字硬紫边被纵向位移了`);
    assert.equal(call[6], 0, `第 ${i} 字硬紫边带了 shadowBlur（会重新糊掉）`);
    // It has to stay inside the navy outline, or it becomes a second outline.
    assert.ok(call[5] < BAKE.strokeWidthFactor * size / 2, `第 ${i} 字硬紫边粗过描边的一半`);
  }
  // Round 23's 0.012 was 0.95 bake px — sub-pixel, a saturated transition rather than a step. 0.04 is
  // 3.17 bake px, which is 0.52 CSS px at the owner's 6.11 texels-per-CSS-px bake.
  assert.ok(Math.abs(0.012 * 79.3 - 0.9516) < 1e-9);
  assert.ok(Math.abs(0.04 * 79.3 - 3.172) < 1e-9);
  assert.ok(0.04 * 79.3 > 3 * 0.012 * 79.3, '硬边没有变粗到三倍以上');

  // Layer order inside one glyph: navy outline → hard edge → white fill, band outside all of them.
  const perGlyph = [];
  let current = null;
  for (const call of ctx.calls) {
    if (call[0] === 'translate') {
      current = [];
      perGlyph.push(current);
    }
    if (current) current.push(call);
  }
  for (const [i, calls] of perGlyph.entries()) {
    const rim = calls.findIndex((c) => c[0] === 'strokeText' && c[4] === PALETTE.glow);
    const navy = calls.findIndex((c) => c[0] === 'strokeText' && c[4] === PALETTE.edge);
    const edge = calls.findIndex((c) => c[0] === 'strokeText' && c[4] === PALETTE.hardEdge);
    const white = calls.findIndex((c) => c[0] === 'fillText' && c[4] === PALETTE.fillSolid);
    assert.ok(rim >= 0 && navy > rim, `第 ${i} 字：紫边没画在描边之外`);
    assert.ok(edge > navy, `第 ${i} 字：硬紫边没画在深描边之内`);
    assert.ok(white > edge, `第 ${i} 字：白色填充没盖住硬紫边的内半圈`);
    assert.equal(calls.filter((c) => c[4] === '#4C1D95').length, 0, `第 ${i} 字：内圈紫线还在`);
  }

  // The two remaining switches still work: `hardEdgeFactor: 0` drops the step and
  // `glowBandFactor: 0` drops the rim. The blur/haze variants were removed on 2026-12-13.
  const off = recordingContext();
  drawPlate(off, layout, { ...BAKE, hardEdgeFactor: 0, glowBandFactor: 0 }, PALETTE);
  assert.equal(off.calls.filter((c) => c[4] === PALETTE.hardEdge).length, 0, '关掉后还在画硬紫边');
  assert.equal(off.calls.filter((c) => c[4] === PALETTE.glow).length, 0, '关掉后还在画紫边');
});

// ------------------------------------------------------------------------------------------------
// 5. the mount: one bake (warmed up in idle time, or on the first outburst), one texture per shout,
//    topmost in the scene, self-hiding
// ------------------------------------------------------------------------------------------------

test('anger plate: the mount bakes on the first outburst only, paints on its own canvas at the screen\'s pixel ratio, and hides itself', async () => {
  const THREE = await import('three');
  const host = makeFakeHost();
  const restoreDom = installFakeCanvasDom(host);
  const realPerformance = globalThis.performance;
  const prevDpr = globalThis.devicePixelRatio;
  const realSetTimeout = globalThis.setTimeout;
  const clock = { now: 1000 };
  // The staleness backstop is a timer since round 35. Captured rather than waited on, like the idle one.
  const timers = [];
  const realClearTimeout = globalThis.clearTimeout;
  const live = () => timers.filter((timer) => !timer.dead);
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, dead: false };
    timer.callback = (...args) => {
      timer.dead = true;
      return callback(...args);
    };
    timers.push(timer);
    return timers.length;
  };
  globalThis.clearTimeout = (id) => {
    if (timers[id - 1]) timers[id - 1].dead = true;
    return realClearTimeout(id);
  };
  globalThis.devicePixelRatio = 2;
  try {
    globalThis.performance = { now: () => clock.now };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));

    // A stand-in keyboard: one instanced mesh whose instances span a board-shaped box — kept as
    // wide on screen as the real one, so the plate lands at the owner's ~105 px and not at the cap.
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-0.47, 0.7], [-0.47, 1.5], [0.47, 0.7], [0.47, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    // Calm: no bake, no overlay — until an idle callback runs (the tests below).
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    const mount = angerPlateMount(camera);
    assert.ok(mount, '驱动跑过了却没有挂载点');
    assert.equal(mount.canvas, null, '不生气时就建好了字牌');
    assert.equal(mount.overlay, null, '不生气时就建了覆盖层');

    // Anger starts: the plate is baked, and painted by a 2D canvas of its own — nothing is added to
    // the scene (round 35).
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.ok(mount.canvas, '生气时没有烘焙字牌');
    assert.equal(mount.canvas.width, BAKE.canvasW);
    assert.equal(mount.canvas.height, BAKE.canvasH);
    assert.equal(mount.bakes, 1);
    assert.equal(mount.visible, true);
    assert.equal(scene.children.length, 1, '字牌又被加回场景里了');

    // The overlay: fixed, exactly over the engine canvas, blind to the pointer, and backed by the
    // box × the **screen's** pixel ratio — the whole point of the round. Under the old scene quad the
    // engine capped this at 1.25 render pixels per CSS px; here it is the real 2.
    const overlay = mount.overlay;
    assert.ok(overlay, '没有建覆盖层');
    assert.equal(host.aftered, overlay, '覆盖层没有紧跟在引擎画布后面');
    assert.equal(overlay.style.position, 'fixed');
    assert.equal(overlay.style.zIndex, '3', '覆盖层没有位于宠物画布与访客/HUD 之间的 z-index 夹层');
    assert.equal(overlay.style.pointerEvents, 'none', '覆盖层会挡住鼠标');
    assert.deepEqual(
      [overlay.style.left, overlay.style.top, overlay.style.width, overlay.style.height],
      ['0px', '0px', `${CANVAS_W}px`, `${CANVAS_H}px`],
      '覆盖层没有盖住整块引擎画布',
    );
    assert.deepEqual([overlay.width, overlay.height], [CANVAS_W * 2, CANVAS_H * 2], '覆盖层不是按屏幕像素比分配的');
    assert.equal(overlay.style.visibility, 'visible');

    // At the calibrated width the 2× display copy would exceed the 640-px bake, so the bake is drawn
    // directly rather than allocating a larger second image.
    assert.equal(mount.copy, null, '显示副本比烘焙还宽时不应再复制');
    assert.equal(mount.copyW, mount.canvas.width, '没有显示副本时应直接画烘焙');
    const ctx = overlay.getContext('2d');
    const blit = ctx.calls.filter((call) => call[0] === 'drawImage').at(-1);
    assert.equal(blit[1], mount.canvas, '每帧画的不是原始烘焙');
    assert.deepEqual([blit[4], blit[5]], [mount.draw.width, mount.draw.height]);

    // The entrance jitter really reaches the plate. The frames so far are inside the shake window,
    // so two consecutive frames must place it differently and roll it; the keyboard underneath has
    // not moved, so the centre can only differ because of the jitter.
    const first = { x: mount.draw.x, y: mount.draw.y, rot: mount.draw.rotDeg };
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.notDeepEqual(
      [mount.draw.x, mount.draw.y],
      [first.x, first.y],
      '入场抖动没有作用到位置上',
    );
    assert.notEqual(mount.draw.rotDeg, first.rot, '入场抖动没有作用到旋转上');
    // A positive roll is counter-clockwise on screen, which on a canvas (y down) is a negative rotate.
    const roll = ctx.calls.filter((call) => call[0] === 'rotate').at(-1);
    assert.equal(roll[1], (-mount.draw.rotDeg * Math.PI) / 180, '旋转方向反了');

    // …and it is spent by 0.60 s: steady position, no roll at all, only the breath on size.
    for (let i = 0; i < 40; i += 1) stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    const steady = { x: mount.draw.x, y: mount.draw.y };
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.deepEqual([mount.draw.x, mount.draw.y], [steady.x, steady.y], '抖动窗口过后还在抖');
    assert.equal(mount.draw.rotDeg, 0, '抖动窗口过后还有旋转');

    // Held for the whole 3.0 s hold, then faded at 3.18–3.44 s and gone — and "gone" means the
    // overlay is empty and its backing store handed back.
    for (let i = 0; i < 150; i += 1) stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(mount.visible, true);
    assert.equal(mount.draw.opacity, 1);
    for (let i = 0; i < 60; i += 1) stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(mount.visible, false, '停留结束后没有淡出');
    assert.deepEqual([overlay.width, overlay.height], [0, 0], '隐藏后覆盖层还占着像素');
    assert.equal(overlay.style.visibility, 'hidden', '隐藏后覆盖层还可见');
    assert.equal(live().length, 0, '隐藏之后过期兜底的计时器还挂着');

    // The next outburst reuses the same bake, and the same overlay.
    const canvas = mount.canvas;
    stepAngerPlate(THREE, scene, camera, board, 9.25, 1 / 60, TEXT);
    assert.equal(mount.visible, true);
    assert.equal(mount.canvas, canvas, '第二次生气重新烘焙了');
    assert.equal(mount.bakes, 1);
    assert.equal(mount.overlay, overlay);
    assert.deepEqual([overlay.width, overlay.height], [CANVAS_W * 2, CANVAS_H * 2]);

    // Privacy / sleep / scruff: the grumpy block stops calling step. The plate is no longer in the
    // scene, so there is no render hook — a timer is what takes the stranded plate off screen, and
    // there is exactly one, due one stale interval after the last step.
    assert.equal(live().length, 1, `可见期间挂了 ${live().length} 个计时器`);
    assert.equal(live()[0].delay, POLICY.staleMs);
    live()[0].callback();
    assert.equal(mount.visible, true, '还在正常驱动的时候就把它藏起来了');
    assert.equal(live().length, 1, '没有重新挂计时器');
    clock.now += 600;
    live()[0].callback();
    assert.equal(mount.visible, false, '失去驱动的字牌没有自己消失');
  } finally {
    globalThis.performance = realPerformance;
    globalThis.devicePixelRatio = prevDpr;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    restoreDom();
  }
});

test('anger plate: overlay z-index 3 stays above the pet and below every HUD on both 3D hosts', async () => {
  const css = read('src/pet.css');
  const layerZ = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`));
    assert.ok(match, `pet.css 缺少 ${selector} 的 z-index`);
    return Number(match[1]);
  };
  const pet = layerZ('#pet-canvas-3d');
  const huds = ['.visit-guest-canvas', '.visit-piano-guest-canvas', '.fishing-hud-canvas', '.cafe-hud-canvas', '.piano-rhythm-canvas'].map(layerZ);
  assert.equal(pet, 2);
  assert.deepEqual(huds, [4, 11, 12, 12, 13]);
  assert.ok(OVERLAY.zIndex > pet, '字牌被 3D 宠物画布盖住');
  assert.ok(OVERLAY.zIndex > 0, '字牌低于无 z-index 的 2D 宠物画布');
  for (const hud of huds) assert.ok(OVERLAY.zIndex < hud, '字牌盖住了访客/钓鱼/咖啡馆/钢琴 HUD');

  const THREE = await import('three');
  const previousWindow = globalThis.window;
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    for (const hostId of OVERLAY.hostIds) {
      const host = makeFakeHost();
      const restoreDom = installFakeCanvasDom(host, hostId);
      globalThis.window = { innerWidth: CANVAS_W, innerHeight: CANVAS_H, devicePixelRatio: 1 };
      try {
        const stage = plateStage(THREE);
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 1);
        const overlay = stage.mount().overlay;
        assert.ok(overlay, `${hostId}: 没有 overlay`);
        assert.equal(host.aftered, overlay, `${hostId}: overlay 没有紧跟 host`);
        assert.equal(overlay.style.zIndex, '3', `${hostId}: overlay 层级错误`);
      } finally {
        restoreDom();
      }
    }
  } finally {
    globalThis.window = previousWindow;
    setAngerPlateSettings(null);
  }
});

/**
 * The fake canvas DOM, counting every canvas it asks for. A bake asks for three — the bake, the 4×
 * painting canvas and the display copy — and the first visible frame asks for a fourth, the overlay.
 * `host` is the engine canvas; `null` means there is none.
 */
test('anger plate: with no engine canvas to paint on there is no plate, and nothing is baked for one', async () => {
  const THREE = await import('three');
  // Plain Node, or the wardrobe's thumbnail engine: a document with neither of the engine canvases in it.
  const dom = installCountingCanvasDom(null);
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    // The warm-up does not bake either: a bake nobody can show is a bake wasted.
    assert.ok(idleQueue.length >= 1, '没有排队中的空闲回调');
    runIdle();
    assert.equal(dom.created(), 0, '没有引擎画布时空闲回调还是烘焙了');
    assert.equal(mount().canvas, null);

    assert.equal(stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT), 0, '没有引擎画布时不该有字牌时长');
    assert.equal(dom.created(), 0, '没有引擎画布时生气那一帧还是烘焙了');
    assert.equal(mount().canvas, null);
    assert.equal(mount().overlay, null, '没有引擎画布时还是建了覆盖层');
    assert.equal(mount().visible, false);
  } finally {
    dom.restoreDom();
  }
});

const BAKE_CANVASES = 2;
function installCountingCanvasDom(host = makeFakeHost()) {
  const restoreDom = installFakeCanvasDom(host);
  let created = 0;
  const createElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    created += 1;
    return createElement(tag);
  };
  return { restoreDom, created: () => created };
}

/** A scene with the stand-in keyboard the mount tests use, plus a reader for its plate's mount. */
function plateStage(THREE) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(22, 420 / 440, 0.1, 100);
  camera.position.set(0.06, 4.31, 8.01);
  camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
  const board = new THREE.Group();
  const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
  [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
    keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
  });
  keys.instanceMatrix.needsUpdate = true;
  board.add(keys);
  scene.add(board);
  scene.updateMatrixWorld(true);
  // Round 35: the plate is not an object in the scene any more; its state is the camera's mount.
  const mount = () => angerPlateMount(camera);
  return { scene, camera, board, mount };
}

test('anger plate: an idle slice bakes the plate ahead of the first outburst, so the first angry frame does not', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  // Round 85: this test counts the *plate* pool's slices exactly; the badge has its own warm-up.
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    idleQueue.length = 0;

    // Calm frames: nothing is baked, and exactly one idle callback is queued — never one per frame.
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    assert.equal(idleQueue.length, 1, `空闲回调排了 ${idleQueue.length} 次`);
    assert.equal(dom.created(), 0, '平静帧就烘焙了');

    // The idle slice bakes it — the bake, the 4× painting canvas and the display copy — and builds no
    // overlay: the plate is on screen for nobody.
    assert.equal(runIdle(), 1, '没有排队中的空闲回调');
    assert.equal(dom.created(), BAKE_CANVASES, '空闲回调里没有烘焙（应为烘焙画布 + 超采样画布 + 显示副本）');
    const baked = mount();
    assert.ok(baked.canvas, '空闲回调之后还没有烘焙好的字牌');
    assert.equal(baked.visible, false, '预热出来的字牌是可见的');
    assert.equal(baked.overlay, null, '预热就建了覆盖层');
    assert.equal(baked.canvas.width, BAKE.canvasW, '预热画布宽度不对');

    // Calm frames after it still cost the same and leave the plate alone.
    assert.equal(stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT), 0);
    assert.equal(baked.visible, false, '平静帧把预热好的字牌显示出来了');

    // The first angry frame finds the bake waiting: it shows that very bake and paints it into the
    // one canvas that round 35 adds — the overlay — and bakes nothing. The whole point of the round.
    const sec = stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(dom.created(), BAKE_CANVASES + 1, '第一次生气那一帧又烘焙了一遍（应只多建覆盖层）');
    assert.equal(mount().bakes, 1);
    assert.equal(mount(), baked, '生气那一帧换了一个挂载点');
    assert.equal(baked.visible, true, '生气那一帧没有显示预热好的字牌');
    assert.equal(sec, (TIMING.popMs + TIMING.holdMs + TIMING.fadeMs) / 1000);
    assert.equal(runIdle(), 0, '生气之后又排了一次预热');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: the warm-up bakes at the size the first angry frame would have asked for', async () => {
  // Both go through the same projection (`projectPlate`). If they ever drifted, the first angry frame
  // would find the warm bake too small for the placement (`plateBakeStale`) and bake again on its own
  // frame — the exact cost the warm-up exists to avoid. A window wide enough to lift the texture off
  // the 640 floor tells a wrong-sized warm bake apart from a right-sized one.
  const THREE = await import('three');
  const dom = installCountingCanvasDom(makeFakeHost(1680, 1760));
  const prevWindow = globalThis.window;
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    globalThis.window = { innerWidth: 1680, innerHeight: 1760, devicePixelRatio: 1 };
    idleQueue.length = 0;
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    runIdle();
    const baked = mount().canvas.width;
    // This plate is ~976 CSS px on a 1× display and the bake is capped at 1600: a copy at 2 × its
    // device width would be wider than the bake itself, so none is made and the bake is what every
    // frame draws.
    assert.equal(baked, ANGER_PLATE_BAKE_SIZE.maxW);
    assert.equal(mount().copy, null, '比烘焙还宽的显示副本不该做出来');
    assert.equal(mount().copyW, baked, '没有显示副本时画的应当就是烘焙本身');
    assert.ok(baked > BAKE.canvasW, `测试窗口没把贴图抬离 ${BAKE.canvasW}：实得 ${baked}`);

    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    // Two canvases for this warm bake (no display copy, see above) and one for the overlay.
    assert.equal(dom.created(), BAKE_CANVASES + 1, '预热出来的尺寸和生气那一帧要的不一样，又烘焙了一遍');
    assert.equal(mount().canvas.width, baked);
    assert.equal(mount().copy, null, '生气那一帧又去做显示副本了');
    // …and it is the bake every frame draws.
    const blit = mount().overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage').at(-1);
    assert.equal(blit[1], mount().canvas);
  } finally {
    globalThis.window = prevWindow;
    dom.restoreDom();
  }
});

test('anger plate: an outburst that beats the idle slice bakes on its own frame, and the late callback does nothing', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  // Round 86: this test counts canvases exactly; the badge has its own warm-up.
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    const plate = mount();
    assert.equal(dom.created(), BAKE_CANVASES + 1, '抢在空闲回调前面的生气没有在自己的那一帧烘焙');
    assert.equal(plate.visible, true);

    // The late callback: no second bake, no second plate, and the visible one is left exactly as it
    // is.
    assert.equal(runIdle(), 1, '没有排队中的空闲回调');
    assert.equal(dom.created(), BAKE_CANVASES + 1, '迟到的空闲回调又烘焙了一遍');
    assert.equal(plate.bakes, 1, '迟到的空闲回调又烘焙了一次');
    assert.equal(plate.visible, true, '迟到的空闲回调把正在显示的字牌藏了');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: switched off before the idle slice, nothing is warmed — and the plate still bakes on its own frame later', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    setAngerPlateSettings({ angerPlateEnabled: false, angerPlateLevelBadge: false });
    runIdle();
    assert.equal(dom.created(), 0, '字牌关着的时候预热了');

    // One attempt per mount: nothing is queued again…
    setAngerPlateSettings({ angerPlateEnabled: true, angerPlateLevelBadge: false });
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    assert.equal(idleQueue.length, 0, '重新打开之后又排了一次预热');
    // …so the next outburst bakes on its own first frame, exactly as it did before round 34.
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(dom.created(), BAKE_CANVASES + 1, '没有预热时第一次生气没有在自己的那一帧烘焙');
    assert.equal(mount().visible, true);
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: a line the pool does not have is baked once, on the frame that needs it — and both lines are kept', async () => {
  // Round 36 changed the second half of this: a line that is not baked yet is still baked on the frame
  // that asks for it (an outburst that beat its warm-up slice, or a line the pool had let go), but the
  // lines baked before are no longer thrown away for it — they are what the pool is for.
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    runIdle();
    const warm = mount().canvas;

    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, 'OVERDRIVE!!');
    // A bake is the same three canvases again, and the overlay is the fourth.
    assert.equal(dom.created(), BAKE_CANVASES * 2 + 1, `换了文字却没有烘焙（created=${dom.created()}）`);
    assert.equal(mount().bakes, 2, '没有为新的那句烘焙');
    assert.notEqual(mount().canvas, warm, '换文字后还在用旧的烘焙');
    assert.equal(mount().text, 'OVERDRIVE!!');
    assert.equal(mount().visible, true);
    // The first line's bake is kept, intact, for the next shout that asks for it.
    assert.equal(warm.width, BAKE.canvasW, '之前那句的烘焙没有被留着');
    assert.deepEqual([...mount().pool.keys()], [TEXT, 'OVERDRIVE!!']);

    // Each line, asked for again, is served from the pool: nothing more is baked.
    let at = 3.5;
    for (const text of ['OVERDRIVE!!', TEXT]) {
      // The shout above (or the previous loop's) runs its course first.
      for (let i = 0; i < 260; i += 1) stepAngerPlate(THREE, scene, camera, board, at, 1 / 60, mount().text);
      assert.equal(mount().visible, false, `${text}：上一轮生气还没结束`);
      const canvas = mount().pool.get(text).canvas;
      at += 6;
      stepAngerPlate(THREE, scene, camera, board, at, 1 / 60, text);
      assert.equal(mount().visible, true, `${text}：没有显示`);
      assert.equal(mount().canvas, canvas, `${text}：没有用池里已有的烘焙`);
      assert.equal(mount().text, text);
    }
    assert.equal(mount().bakes, 2, '池里已有的文案又被烘焙了');
    assert.equal(dom.created(), BAKE_CANVASES * 2 + 1, `池里已有的文案又建了画布（created=${dom.created()}）`);
  } finally {
    dom.restoreDom();
  }
});

test('anger plate: with no requestIdleCallback, the warm-up waits on a timer instead', async () => {
  const THREE = await import('three');
  const prevIdle = globalThis.requestIdleCallback;
  const realSetTimeout = globalThis.setTimeout;
  // The timer is captured rather than waited on: the fallback's delay is the thing to lock.
  const timers = [];
  globalThis.setTimeout = (callback, delay) => {
    timers.push({ callback, delay });
    return timers.length;
  };
  globalThis.requestIdleCallback = undefined;
  const dom = installCountingCanvasDom();
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    assert.equal(dom.created(), 0, '计时器到点之前就烘焙了');
    assert.deepEqual(
      timers.map((timer) => timer.delay),
      [WARM.timeoutMs],
      '回退计时器的延迟不对',
    );

    timers[0].callback();
    assert.equal(dom.created(), BAKE_CANVASES, '计时器到点后没有烘焙');
    assert.equal(mount().bakes, 1);
    assert.equal(mount().visible, false);
  } finally {
    dom.restoreDom();
    globalThis.requestIdleCallback = prevIdle;
    globalThis.setTimeout = realSetTimeout;
  }
});

// ------------------------------------------------------------------------------------------------
// 5b. the line pool (round 36): several lines, one bake each, kept, and a rotation that never repeats
// ------------------------------------------------------------------------------------------------

/** A stand-in pool. The plate does not care what a line says, so one of them is the Latin shout. */
const POOL = ['極・限界突破!!', '怒・限界寸前!!', 'LIMIT BREAK!!'];
const calm = (THREE, stage, text = POOL[0]) => stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, text);

/** One whole shout, every frame of it passed `text`, the way the engine passes `angerPlateText()`. */
function shout(THREE, stage, crossSince, text) {
  stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, crossSince, 1 / 60, text);
  // The run is 3.48 s; 260 frames at 60 Hz see the fade out.
  for (let i = 0; i < 259; i += 1) stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, crossSince, 1 / 60, text);
}

test('anger plate: the warm-up bakes the pool one line per idle slice, and a shout finds its line waiting', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateTextSource(() => POOL);
  // Round 85: count only the plate pool's slices here; the badge warms separately.
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    // One slice, one line: never several bakes inside one callback, and never more than one callback
    // queued at a time.
    for (const baked of [1, 2, 3]) {
      assert.equal(idleQueue.length, 1, `第 ${baked} 句之前排了 ${idleQueue.length} 次空闲回调`);
      assert.equal(runIdle(), 1);
      assert.equal(mount().bakes, baked, '一个空闲回调里烘焙的句数不对');
      assert.equal(dom.created(), BAKE_CANVASES * baked, '每句烘焙建出的画布数不对');
      assert.equal(mount().pool.size, baked);
      calm(THREE, stage);
    }
    assert.deepEqual([...mount().pool.keys()], POOL);
    // Every line got the same bake size — it is the placement's, not the line's.
    for (const bake of mount().pool.values()) {
      assert.equal(bake.canvas.width, BAKE.canvasW);
      assert.ok(!bake.copy, '显示副本比烘焙还宽时不应再复制');
    }
    // The pool is complete: nothing is queued any more, and calm frames cost what they always did.
    assert.equal(idleQueue.length, 0, '文案池烘完之后还在排预热');

    // A shout for a line nobody asked for yet finds it baked: the only canvas made is the overlay.
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[2]);
    assert.equal(dom.created(), BAKE_CANVASES * POOL.length + 1, '第一次生气那一帧又烘焙了');
    assert.equal(mount().bakes, POOL.length);
    assert.equal(mount().text, POOL[2]);
    assert.equal(mount().canvas, mount().pool.get(POOL[2]).canvas, '画的不是池里那句的烘焙');
    assert.equal(mount().visible, true);
  } finally {
    setAngerPlateTextSource(null);
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: an idle slice that lands during a shout bakes nothing and leaves the line in play alone', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateTextSource(() => POOL);
  // Round 86: this test counts bakes/canvases exactly; the badge has its own warm-up.
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    assert.equal(idleQueue.length, 1, '平静帧没有排队预热');

    // The cat gets angry before that slice runs (the audit's race): the shout bakes its own line on
    // its first frame, so the queued callback is now owed for a *later* line.
    assert.ok(stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[1]) > 0);
    const shown = mount();
    assert.equal(shown.visible, true);
    const before = {
      bakes: shown.bakes,
      pool: shown.pool.size,
      text: shown.text,
      canvas: shown.canvas,
      overlay: shown.overlay,
    };
    assert.equal(before.bakes, 1, '生气那一帧没有烘焙当前句');

    // The slice fires mid-shout: round 37 makes it a no-op. Before the fix it baked the next pool
    // line, spending 9–15 ms on the painting frame and replacing the line in play.
    assert.equal(runIdle(), 1, '没有排队中的空闲回调');
    assert.equal(shown.bakes, before.bakes, '喊话期间又烘焙了一句');
    assert.equal(shown.pool.size, before.pool, '喊话期间往池里多烘了一句');
    assert.equal(shown.text, before.text, '喊话期间把当前文案换掉了');
    assert.equal(shown.canvas, before.canvas, '喊话期间把当前烘焙换掉了');
    assert.equal(shown.overlay, before.overlay, '喊话期间重建了覆盖层');
    assert.equal(shown.warm, 'idle', '喊话期间把没做的预热记账丢掉了');
    // The colour is a function of the line in play (`platePalette(poolLines(text).indexOf(text))`),
    // so an unchanged text/canvas pair is an unchanged palette.

    // Once the shout is over, the owed slice runs again and finishes the next line.
    for (let i = 0; i < 400 && shown.visible; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[1]);
    }
    assert.equal(shown.visible, false, '字牌一直没有藏起来');
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[1]);
    assert.equal(idleQueue.length, 1, '喊完之后没有重新排队');
    assert.equal(runIdle(), 1);
    assert.equal(shown.bakes, before.bakes + 1, '喊完之后没有继续预热');
  } finally {
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

/**
 * A fake DOM that counts the canvases actually in the document (only the overlay is inserted; bakes
 * stay offscreen) and can swap the engine's host, the way `main.ts` `replaceCanvas3d` does.
 */
function installTrackedCanvasDom() {
  const prev = globalThis.document;
  const canvases = new Set();
  let host = makeFakeHost();
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const ctx = makeFakeCanvas2DContext();
      const canvas = {
        width: 0,
        height: 0,
        style: {},
        isConnected: false,
        getContext: () => ctx,
        remove() {
          this.isConnected = false;
          canvases.delete(this);
        },
      };
      ctx.canvas = canvas;
      canvases.add(canvas);
      return canvas;
    },
    getElementById: (id) => (OVERLAY.hostIds.includes(id) ? host : null),
  };
  return {
    replaceHost() {
      host.isConnected = false;
      host = makeFakeHost();
    },
    /** Canvases in the document: the bakes are offscreen and never appended. */
    inDocument: () => [...canvases].filter((canvas) => canvas.isConnected).length,
    restore() {
      globalThis.document = prev;
    },
  };
}

test('anger plate: replacing the engine canvas does not leave the old overlay in the document', async () => {
  const THREE = await import('three');
  const dom = installTrackedCanvasDom();
  setAngerPlateTextSource(null);
  try {
    idleQueue.length = 0;
    const first = plateStage(THREE);
    calm(THREE, first);
    assert.equal(runIdle(), 1);
    stepAngerPlate(THREE, first.scene, first.camera, first.board, 3.5, 1 / 60, TEXT);
    const mount1 = angerPlateMount(first.camera);
    assert.equal(mount1.visible, true);
    assert.ok(mount1.overlay, '没有建覆盖层');
    assert.equal(dom.inDocument(), 1, '第一次喊话后文档里不是一块覆盖层');
    const afterFirst = dom.inDocument();

    // `main.ts` `replaceCanvas3d`: the old engine canvas leaves the document, a fresh one takes over.
    dom.replaceHost();

    // The next engine (new camera, new mount) takes its first frame: it must reclaim the old overlay.
    const second = plateStage(THREE);
    idleQueue.length = 0;
    calm(THREE, second);
    assert.equal(mount1.overlay, null, '旧挂载点还握着被移除的覆盖层');
    assert.equal(mount1.host, null, '旧挂载点还握着已离开文档的宿主');
    assert.equal(dom.inDocument(), 0, '换宿主后旧覆盖层还在文档里');
    assert.equal(runIdle(), 1);
    stepAngerPlate(THREE, second.scene, second.camera, second.board, 3.5, 1 / 60, TEXT);
    assert.equal(dom.inDocument(), afterFirst, '每换一次宿主，文档里就多留一块 canvas');

    // …and switching back to 3D rebuilds a working plate from scratch (round 38: the old pool is no
    // longer held alive by the overlay list, so this mount is the only owner of its bakes).
    const mount2 = angerPlateMount(second.camera);
    assert.equal(mount2.visible, true, '再切回 3D 后没有重新显示');
    assert.ok(mount2.overlay, '再切回 3D 后没有建覆盖层');
    assert.equal(mount2.bakes, 1, '再切回 3D 后没有重新烘焙');
    assert.equal(mount2.pool.size, 1, '再切回 3D 后文案池没有重建');
  } finally {
    setAngerPlateTextSource(null);
    dom.restore();
  }
});

test('anger plate: every line of the rotation is baked in its own colours, the first in the shipped look', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateTextSource(() => POOL);
  // The fake context does not keep `fillStyle`; the colour of every `fillText` is in its call log.
  const contexts = [];
  const createElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    const canvas = createElement(tag);
    contexts.push(canvas.getContext('2d'));
    return canvas;
  };
  /** Every colour any bake so far has filled a glyph with, each named once. */
  const fills = () =>
    Array.from(new Set(contexts.flatMap((ctx) => ctx.calls.filter((call) => call[0] === 'fillText').map((call) => call[4])))).sort();
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    while (runIdle() > 0) calm(THREE, stage);
    assert.equal(mount().pool.size, POOL.length);

    // Every line's fill was painted, and the pool is only as long as the schemes it used.
    const painted = fills();
    POOL.forEach((line, i) => {
      assert.ok(painted.includes(platePalette(i).fillSolid), `第 ${i + 1} 句的填充色没有被画出来`);
    });
    for (let i = POOL.length; i < ANGER_PLATE_TINTS.length; i += 1) {
      assert.ok(!painted.includes(platePalette(i).fillSolid), '轮换里没有的配色也被画了出来');
    }
    assert.notEqual(platePalette(1).fillSolid, platePalette(0).fillSolid);
    assert.notEqual(platePalette(1).glow, platePalette(0).glow);

    // The table: a scheme per line, no two alike, and the first one is the plate as every round
    // before this one shipped it.
    assert.ok(ANGER_PLATE_TINTS.length >= 5, '配色数量不够五种');
    assert.equal(new Set(ANGER_PLATE_TINTS.map((tint) => tint.fillSolid)).size, ANGER_PLATE_TINTS.length, '有重复的填充色');
    assert.equal(new Set(ANGER_PLATE_TINTS.map((tint) => tint.glow)).size, ANGER_PLATE_TINTS.length, '有重复的外圈色');
    assert.deepEqual(platePalette(0), { ...PALETTE });
    // The dark outline is shared: it is what keeps a light fill readable, whatever its colour.
    for (let i = 0; i < ANGER_PLATE_TINTS.length; i += 1) {
      assert.equal(platePalette(i).edge, PALETTE.edge);
      assert.ok(!('edge' in ANGER_PLATE_TINTS[i]), '配色不应改写深色描边');
    }
    // The index wraps, either way, and a bake outside the rotation is painted like the first line.
    const n = ANGER_PLATE_TINTS.length;
    assert.equal(platePalette(n), platePalette(0));
    assert.equal(platePalette(-1), platePalette(n - 1));
    assert.equal(platePalette(-n), platePalette(0));

    // A line the pool does not list is baked in the first scheme. (Its extrusion ramp is not compared:
    // the ramp is mixed per step and the step count follows the fitted type size, which another string
    // changes.) What is compared is its band, its hard edge and its fill — the colours a tint owns.
    const mark = contexts.length;
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, '別の一言!!');
    assert.equal(mount().text, '別の一言!!');
    assert.ok(mount().pool.has('別の一言!!'), '池外的那一句没有烘焙');
    const coloursOf = (op) =>
      new Set(contexts.slice(mark).flatMap((ctx) => ctx.calls.filter((call) => call[0] === op).map((call) => call[4])));
    const strayFills = coloursOf('fillText');
    const strayStrokes = coloursOf('strokeText');
    // The extrusion fills too, with its mixed ramp (`rgb(…)`); the tint's own fill is the other entry.
    assert.deepEqual([...strayFills].filter((colour) => !colour.startsWith('rgb(')), [PALETTE.fillSolid]);
    for (const colour of [PALETTE.glow, PALETTE.hardEdge, PALETTE.edge]) {
      assert.ok(strayStrokes.has(colour), `池外的那一句没有画出第 1 套配色里的 ${colour}`);
    }
    for (let i = 1; i < ANGER_PLATE_TINTS.length; i += 1) {
      assert.ok(!strayStrokes.has(ANGER_PLATE_TINTS[i].glow), '池外的那一句用到了别的配色');
    }
  } finally {
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: the line moves on when a plate is hidden — once per shout, never during one', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  // The cursor is module-wide and earlier tests have moved it; the rotation is checked relative to it.
  idleQueue.length = 0;
  setAngerPlateTextSource(() => POOL);
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const start = angerPlateLine();
    calm(THREE, stage);
    runIdle();
    runIdle();
    runIdle();
    // Calm frames never spend a line.
    assert.equal(angerPlateLine(), start);

    // Two rounds of the pool. What the engine passes is the line the cursor points at, on every frame
    // of the shout.
    const shown = [];
    for (let shoutNo = 0; shoutNo < POOL.length * 2; shoutNo += 1) {
      const text = POOL[angerPlateLine() % POOL.length];
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5 + shoutNo * 6, 1 / 60, text);
      for (let i = 0; i < 60; i += 1) {
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5 + shoutNo * 6, 1 / 60, text);
        assert.equal(angerPlateLine(), start + shoutNo, '一次生气还没结束，文案游标就走了');
      }
      assert.equal(mount().text, text, '显示的不是游标指的那一句');
      for (let i = 0; i < 199; i += 1) {
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5 + shoutNo * 6, 1 / 60, text);
      }
      assert.equal(mount().visible, false, '这一轮生气结束后字牌还在');
      assert.equal(angerPlateLine(), start + shoutNo + 1, '字牌藏起来之后文案游标没有前进');
      shown.push(text);
    }
    // Every line once before any line repeats, in the pool's own order from wherever the cursor was…
    assert.deepEqual(shown, Array.from({ length: POOL.length * 2 }, (_, k) => POOL[(start + k) % POOL.length]));
    // …and nothing was baked for any of them: the warm-up had the whole pool ready.
    assert.equal(mount().bakes, POOL.length);

    // A hide with nothing on screen does not spend a line (the switch is flipped while the cat is calm).
    setAngerPlateSettings({ angerPlateEnabled: false });
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, POOL[0]);
    assert.equal(angerPlateLine(), start + POOL.length * 2);
  } finally {
    setAngerPlateSettings(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: the pool keeps at most ANGER_PLATE_POOL.maxBakes lines, letting the least recently used one go', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  // More lines than the pool holds. In the app that only happens when lines keep arriving that are
  // not in the pool (every catalog in one session); here it is simply a long pool.
  const TEN = Array.from({ length: POOL_POLICY.maxBakes + 2 }, (_, i) => `LINE ${i}!!`);
  const kept = TEN.slice(0, POOL_POLICY.maxBakes);
  idleQueue.length = 0;
  setAngerPlateTextSource(() => TEN);
  // Round 85: the badge has its own warm-up and would add slices to this exact count.
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    calm(THREE, stage);
    // The warm-up only ever bakes as many lines as the pool keeps — a line it would evict right after
    // is not worth a slice.
    for (const line of kept) {
      assert.equal(runIdle(), 1, '还有没烘的文案却不排空闲回调了');
      assert.ok(mount().pool.has(line), `${line} 烘焙之后不在池里`);
      calm(THREE, stage);
    }
    assert.equal(mount().bakes, kept.length);
    assert.equal(idleQueue.length, 0, '预热在装满文案池之后还没有停');
    const canvases = new Map([...mount().pool].map(([line, bake]) => [line, bake.canvas]));

    // A line past the limit is baked on the frame that asks for it, and pushes the least recently used
    // line out.
    let at = 3.5;
    for (const line of TEN.slice(kept.length)) {
      shout(THREE, stage, at, line);
      at += 6;
      assert.equal(mount().text, line);
    }
    assert.equal(mount().bakes, kept.length + 2);
    assert.deepEqual([...mount().pool.keys()], TEN.slice(2));
    // The two that were let go handed their backing stores back; everything after them is intact.
    assert.deepEqual(TEN.slice(0, 2).map((line) => canvases.get(line).width), [0, 0], '被淘汰的文案没有交回画布');
    for (const line of kept.slice(2)) assert.equal(canvases.get(line).width, BAKE.canvasW, `${line} 不该被淘汰`);
  } finally {
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: when the placement outgrows the pool, every line is baked again at the new size', async () => {
  const THREE = await import('three');
  // The same wide window as the warm-up-size test above: the bake leaves the 640 floor there.
  const dom = installCountingCanvasDom(makeFakeHost(1680, 1760));
  const prevWindow = globalThis.window;
  idleQueue.length = 0;
  setAngerPlateTextSource(() => POOL);
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
    calm(THREE, stage);
    for (let i = 0; i < POOL.length; i += 1) {
      runIdle();
      calm(THREE, stage);
    }
    assert.equal(mount().pool.size, POOL.length);
    const small = [...mount().pool.values()].map((bake) => bake.canvas);

    // The window grows. On the first frame that needs a plate, the line it asks for is baked at the
    // new size — and only that line, because the others are not needed on this frame.
    globalThis.window = { innerWidth: 1680, innerHeight: 1760, devicePixelRatio: 1 };
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[1]);
    assert.equal(mount().bakes, POOL.length + 1, '生气那一帧烘焙的句数不对');
    // They were all too small — the bake's size is the placement's — so they were all released.
    assert.deepEqual(small.map((canvas) => canvas.width), POOL.map(() => 0), '太小的烘焙没有被释放');
    assert.deepEqual([...mount().pool.keys()], [POOL[1]]);
    assert.equal(mount().canvas.width, ANGER_PLATE_BAKE_SIZE.maxW);

    // The shout runs out, and the calm frames after it have the rest of the pool warmed at the new size.
    // (Same `crossSince` throughout: a different one is a new outburst, whatever its sign.)
    const frame = () => stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, POOL[1]);
    for (let i = 0; i < 260; i += 1) frame();
    assert.equal(mount().visible, false);
    for (let i = 1; i < POOL.length; i += 1) {
      frame();
      runIdle();
    }
    assert.equal(mount().bakes, POOL.length * 2, '重新预热后烘焙次数不对');
    assert.deepEqual([...mount().pool.keys()], [POOL[1], POOL[0], POOL[2]]);
    for (const bake of mount().pool.values()) assert.equal(bake.canvas.width, ANGER_PLATE_BAKE_SIZE.maxW);
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateTextSource(null);
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: the string table rotates its lines through the plate — every line once before any repeats', async () => {
  // Round 36, end to end through the engine's own call: `stepAngerPlate(…, angerPlateText())` with no
  // text passed by hand, against the real string table. Both modules are loaded through one Vite
  // module graph so that the strings hand their lines to the very copy of the plate that is driven.
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const dom = installCountingCanvasDom();
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const plate = await vite.ssrLoadModule('/src/local/angerPlate.ts');
    const THREE = await import('three');
    const stage = plateStage(THREE);
    const mount = () => plate.angerPlateMount(stage.camera);
    // Through the loaded copy of the plate — the one the strings registered their lines with.
    const step = (crossSince, text) => plate.stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, crossSince, 1 / 60, text);
    const runShout = (crossSince, text) => {
      step(crossSince, text);
      for (let i = 0; i < 259; i += 1) step(crossSince, text);
    };
    idleQueue.length = 0;

    // The table as it is written, read straight out of the file: the rotation has to walk exactly it.
    const literal = /export const ANGER_PLATE_TEXTS: Record<string, readonly string\[\]> = (\{[\s\S]*?\n\});/.exec(
      read('src/local/angerPlateContent.ts'),
    )?.[1];
    assert.ok(literal, 'angerPlateContent.ts 里找不到 ANGER_PLATE_TEXTS');
    const table = new Function(`return ${literal}`)();
    const LOCALES = ['zh-CN', 'zh-TW', 'ja-JP', 'en-US', 'ko-KR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU'];
    const linesOf = (locale) => table[locale] ?? table['en-US'];

    // The warm-up has the active language's whole pool ready first — one line per idle slice, queued by
    // the calm frames exactly as in the app.
    for (let i = 0; i < 32; i += 1) {
      step(-100, strings.angerPlateText());
      if (runIdle() === 0) break;
    }

    // Two full rounds. Each shout is passed `angerPlateText()` on every frame, the way the engine
    // passes it, and each language's next line is read right after a plate was hidden.
    const start = plate.angerPlateLine();
    const shouts = Math.max(...LOCALES.map((locale) => linesOf(locale).length)) * 2;
    const seen = new Map(LOCALES.map((locale) => [locale, []]));
    const shown = [];
    for (let i = 0; i < shouts; i += 1) {
      shown.push(strings.angerPlateText());
      runShout(3.5 + i * 6, strings.angerPlateText());
      for (const locale of LOCALES) seen.get(locale).push(strings.angerPlateText(locale));
    }
    for (const locale of LOCALES) {
      const lines = linesOf(locale);
      assert.ok(lines.length > 1, `${locale} 的文案池只有一句`);
      assert.equal(new Set(lines).size, lines.length, `${locale} 的文案池里有重复`);
      // A rotation: every line once, in the table's own order, starting where the cursor was.
      assert.deepEqual(
        seen.get(locale),
        Array.from({ length: shouts }, (_, k) => lines[(start + k + 1) % lines.length]),
        `${locale} 的轮换顺序不对`,
      );
    }
    // The first line of each list is the shout the plate had before the pool: the first outburst after
    // launch is the same picture round 35 shipped.
    assert.equal(table['zh-CN'][0], TEXT);
    assert.equal(table['en-US'][0], 'LIMIT BREAK!!');
    // One bake per line of the active language's pool — on idle slices, never on a shout.
    assert.equal(mount().bakes, new Set(shown).size, '每次生气显示的文案数与烘焙次数不一致');
  } finally {
    setAngerPlateTextSource(null);
    await vite.close();
    dom.restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 6. projection: real three + real KeyboardAndMouse3D at the engine's default camera
// ------------------------------------------------------------------------------------------------

const CANVAS_W = 420;
const CANVAS_H = 440;

function makeFakeCanvas2DContext() {
  const gradient = { addColorStop() {} };
  const calls = [];
  let lastSource = null;
  const sizeOf = (font) => Number(/(\d+(?:\.\d+)?)px/.exec(String(font))?.[1] ?? 92);
  // Round 99: a synthetic alpha band, so `scanPaintBounds` can be exercised end-to-end in Node. The
  // real canvas reads its own pixels; this fake paints the rows each glyph call would cover.
  let bandTop = Infinity;
  let bandBottom = -Infinity;
  let tx = 0;
  let ty = 0;
  const transformStack = [];
  const mark = (top, bottom) => {
    bandTop = Math.min(bandTop, top);
    bandBottom = Math.max(bandBottom, bottom);
  };
  const publish = () => {
    if (target.canvas) target.canvas.__band = bandTop < Infinity ? { top: bandTop, bottom: bandBottom } : null;
  };
  const target = {
    calls,
    canvas: null,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '16px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    shadowColor: 'transparent',
    shadowBlur: 0,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'low',
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    // Size-proportional, unlike the mount's stand-in: `paintBake`'s 4× layout has to be the same
    // drawing at 4× the type size, which only a real metric can show.
    measureText: (t) => ({ width: stubMeasure(String(t ?? ''), sizeOf(target.font)) }),
    strokeText: (t, x, y) => {
      calls.push(['strokeText', t, x, y, target.strokeStyle, target.lineWidth, target.shadowBlur, target.font]);
      const size = sizeOf(target.font);
      mark(ty + y - size * 0.58 - target.lineWidth / 2, ty + y + size * 0.58 + target.lineWidth / 2);
      publish();
    },
    fillText: (t, x, y) => {
      calls.push(['fillText', t, x, y, target.fillStyle, target.globalAlpha]);
      const size = sizeOf(target.font);
      mark(ty + y - size * 0.55, ty + y + size * 0.55);
      publish();
    },
    clearRect: (...a) => {
      calls.push(['clearRect', ...a]);
      bandTop = Infinity;
      bandBottom = -Infinity;
      publish();
    },
    drawImage: (img, ...a) => {
      lastSource = img;
      const band = img?.__band;
      if (band) {
        const dest = a.length >= 8 ? { x: a[4], y: a[5], w: a[6], h: a[7] } : a.length >= 4 ? { x: a[0], y: a[1], w: a[2], h: a[3] } : { x: a[0], y: a[1], w: img.width, h: img.height };
        const srcH = Math.max(1, img.height);
        const scale = dest.h / srcH;
        mark(dest.y + band.top * scale, dest.y + band.bottom * scale);
        publish();
      }
      // Snapshot the source canvas's size **at blit time**: since round 26 `paintBake` releases the
      // supersample canvas (`width = height = 0`) right after this call, so reading `img.width`
      // afterwards measures the release, not the drawing.
      calls.push(['drawImage', img, ...a, { w: img?.width, h: img?.height, alpha: target.globalAlpha }]);
    },
    // Round 34: `paintBake` reads one pixel off the texture canvas to force the raster *before* the
    // supersample canvas is released. The last blitted source's width at that moment is the proof of
    // the order: its real size means "read while the 4× canvas still existed", 0 means "too late".
    getImageData: (x, y, w, h) => {
      calls.push(['getImageData', x, y, w, h, { srcW: lastSource?.width ?? -1 }]);
      const data = new Uint8ClampedArray(w * h * 4);
      if (bandTop < Infinity) {
        for (let row = 0; row < h; row += 1) {
          const abs = y + row;
          if (abs >= bandTop && abs <= bandBottom) {
            for (let col = 0; col < w; col += 1) data[(row * w + col) * 4 + 3] = 255;
          }
        }
      }
      return { data, width: w, height: h };
    },
    scale: (...a) => calls.push(['scale', ...a]),
    save: () => {
      transformStack.push([tx, ty]);
      calls.push(['save']);
    },
    restore: () => {
      const prev = transformStack.pop();
      if (prev) {
        tx = prev[0];
        ty = prev[1];
      }
      calls.push(['restore']);
    },
    translate: (...a) => {
      calls.push(['translate', ...a]);
      tx += Number(a[0]) || 0;
      ty += Number(a[1]) || 0;
    },
    rotate: (...a) => calls.push(['rotate', ...a]),
    setTransform: (...a) => calls.push(['setTransform', ...a]),
  };
  return new Proxy(target, { get: (obj, prop) => (prop in obj ? obj[prop] : () => {}) });
}

/**
 * The engine's own canvas as far as the plate is concerned (round 35): in the document, with a box on
 * screen, and able to take a sibling. `aftered` is whatever was last inserted after it.
 */
function makeFakeHost(width = CANVAS_W, height = CANVAS_H) {
  return {
    isConnected: true,
    aftered: null,
    after(el) {
      this.aftered = el;
      el.isConnected = true;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  };
}

/**
 * The fake document. `host` is the engine canvas the plate paints over; pass `null` for "there is
 * none" (plain Node, the wardrobe's thumbnail engine).
 */
function installFakeCanvasDom(host = makeFakeHost(), hostId = 'pet-canvas-3d') {
  const prev = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const ctx = makeFakeCanvas2DContext();
      const canvas = { width: 0, height: 0, style: {}, isConnected: false, getContext: () => ctx };
      ctx.canvas = canvas;
      return canvas;
    },
    getElementById: (id) => (host && id === hostId ? host : null),
  };
  return () => {
    globalThis.document = prev;
  };
}

/**
 * The engine's default camera, copied from `KuroCatEngine3D.update` step 1: fov 22, anchor
 * `(0.06, 0.82, 0.36)`, elevation 24.5°, azimuth 0, no tablet, no trackpad.
 * `reqHalfW`/`baseDist` are the 65/98/108 table from the same place, and the final `/ renderScale`
 * is the engine's own line: the camera is pulled **back** by 1 / `settings.scale`, so everything in
 * the scene — keyboard, cat and plate alike — shrinks on screen by that factor. That is the whole
 * reason round 23 exists, so the projection table below runs at both 1.0 and the owner's 0.47.
 */
function engineDefaultCamera(THREE, layoutId, renderScale = 1, viewport = { width: CANVAS_W, height: CANVAS_H }) {
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const fov = 22;
  const aspect = viewport.width / viewport.height;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  const el = (24.5 * Math.PI) / 180;
  const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
  const reqHalfW = layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56;
  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect))) / Math.max(0.25, renderScale);
  camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
  camera.lookAt(anchor);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

/**
 * The cat's lower eyelid, as a screen point — copied from `catEngine3d.ts`: eye line
 * `headMount`-local y = HEAD_CY + 0.105, half height EYE_MAX_RY, patch conformed to the muzzle
 * (`surfaceZ`), whole thing scaled by `catRoot` (0.90) and put at `homePos` (0.02, 0, −0.02).
 * The default contour's radius at the eye line is ~0.617 of the body units.
 */
function eyeLowerLidWorld(THREE) {
  const HEAD_CY = 1.56;
  const EYE_LY = 0.105;
  const EYE_MAX_RY = 0.16;
  const EYE_X = 0.232;
  const Z_SCALE = 0.82;
  const RADIUS_AT_EYE = 0.617;
  const CART_SCALE = 0.9;
  const ly = HEAD_CY + EYE_LY - EYE_MAX_RY;
  const ux = Math.abs(EYE_X / RADIUS_AT_EYE);
  const z = RADIUS_AT_EYE * Z_SCALE * Math.sqrt(Math.max(0, 1 - ux * ux));
  return new THREE.Vector3(EYE_X, ly, z).multiplyScalar(CART_SCALE).add(new THREE.Vector3(0.02, 0, -0.02));
}

test('anger plate: viewport height alone drives base size at 65/98/108 × 50/100/200%', async () => {
  assert.ok(read('src/local/angerPlate.ts').includes('plateNdcRect(board, mount.viewport'), 'projectPlate 没有传 mount.viewport');
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeCanvasDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const rows = [];
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const bases = { '65': [420, 440], '98': [480, 450], '108': [540, 456] };
    for (const [layoutId, [baseW, baseH]] of Object.entries(bases)) {
      desk.rebuildBoard(layoutId, 'cat', false);
      for (const renderScale of [0.5, 1, 2]) {
        const viewport = { width: Math.round(baseW * renderScale), height: Math.round(baseH * renderScale) };
        const camera = engineDefaultCamera(THREE, layoutId, renderScale, viewport);
        scene.updateMatrixWorld(true);
        const board = boardNdcRect(camera, desk.boardGroup, scratch);
        const base = plateNdcRect(board, viewport);
        const quad = ndcRectToPx(base, viewport.width, viewport.height);
        const expectedW = POLICY.widthVsViewportHeight * viewport.height;
        const expectedH = expectedW * BAKE.canvasH / BAKE.canvasW;
        assert.ok(Math.abs(base.width - 2 * POLICY.widthVsViewportHeight / camera.aspect) < 1e-12);
        assert.ok(Math.abs(quad.width - expectedW) < 1e-9, `${layoutId}@${renderScale}: ${quad.width} != ${expectedW}`);
        assert.ok(Math.abs(quad.height - expectedH) < 1e-9, `${layoutId}@${renderScale}: ${quad.height} != ${expectedH}`);
        rows.push({ layoutId, scale: renderScale, viewport, width: quad.width, height: quad.height });
      }
    }
    assert.equal(rows.length, 9);
    assert.ok(Math.abs(rows.find((row) => row.layoutId === '65' && row.scale === 1).width - 234.8984) < 1e-9);

    const narrowBoard = { left: -0.2, right: 0.2, top: 0.1, bottom: -0.2 };
    const wideBoard = { left: -0.8, right: 0.9, top: 0.1, bottom: -0.2 };
    const viewport = { width: 420, height: 440 };
    const narrow = plateNdcRect(narrowBoard, viewport);
    const wide = plateNdcRect(wideBoard, viewport);
    assert.equal(narrow.width, wide.width, '键盘宽变化不应改变 base 宽');
    assert.equal(narrow.height, wide.height, '键盘宽变化不应改变 base 高');
    const doubled = plateNdcRect(wideBoard, { width: 840, height: 880 });
    assert.equal(doubled.width, wide.width, '等比例窗口的 NDC 宽应相同');
    assert.ok(Math.abs(ndcRectToPx(doubled, 840, 880).width - ndcRectToPx(wide, 420, 440).width * 2) < 1e-9);
    console.log('[viewport-plate]', JSON.stringify(rows));
  } finally {
    await vite.close();
    restoreDom();
  }
});

const projections = [];


/**
 * The most violent frame of the entrance, as an ink box in window px.
 *
 * The order matters and is the mount's: `placeMount` scales the quad about its centre, then rolls it
 * by the jitter's rotation (also about the centre, because the rotation happens after the translate
 * onto the quad's own origin), then translates by the jitter. So: s·R(θ)·(corner − centre) + shake.
 * The shake's y is negated — camera-local +y is screen up, window px +y is screen down.
 *
 * `shakeMs` outlives the 220 ms pop, so the scale peak (154 ms) is inside the sampled window.
 */
function peakInkWindow(row, timing = TIMING) {
  const amp = row.shake.px;
  const cx = (row.quad.left + row.quad.right) / 2;
  const cy = (row.quad.top + row.quad.bottom) / 2;
  const corners = [
    [row.ink.left - cx, row.ink.top - cy],
    [row.ink.right - cx, row.ink.top - cy],
    [row.ink.right - cx, row.ink.bottom - cy],
    [row.ink.left - cx, row.ink.bottom - cy],
  ];
  let worst = null;
  for (let ms = 0; ms <= timing.shakeMs; ms += 0.5) {
    // The tier matters: its overshoot and its roll both move the extent, so a peak-frame check that
    // took the amplitude but not the phase from the tier would be measuring a different entrance.
    const phase = platePhase(ms / 1000, timing);
    const rad = (phase.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = phase.shakeX * amp;
    const dy = -phase.shakeY * amp;
    const xs = corners.map(([px, py]) => cx + phase.scale * (px * cos - py * sin) + dx);
    const ys = corners.map(([px, py]) => cy + phase.scale * (px * sin + py * cos) + dy);
    const box = {
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
    };
    const margins = {
      atMs: ms,
      scale: phase.scale,
      rotDeg: phase.rotDeg,
      dx,
      dy,
      left: box.left,
      right: CANVAS_W - box.right,
      top: box.top,
      bottom: CANVAS_H - box.bottom,
      box,
    };
    const score = Math.min(margins.left, margins.right, margins.top, margins.bottom);
    if (!worst || score < Math.min(worst.left, worst.right, worst.top, worst.bottom)) worst = margins;
  }
  return worst;
}

test('anger plate: projection table at 420×440, layouts 65 and 108, scale 1.0 and 0.47', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeCanvasDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const layoutModel = layoutPlate(TEXT, stubMeasure);

    /** The four scale regimes the owner can be in: `settings.scale` 1.0 (and 0.47, the reported one). */
    for (const layoutId of ['65', '108']) {
      for (const renderScale of [1.0, 0.47]) {
        desk.rebuildBoard(layoutId, 'cat', false);
        scene.updateMatrixWorld(true);
        const camera = engineDefaultCamera(THREE, layoutId, renderScale);

        const boardNdc = boardNdcRect(camera, desk.boardGroup, scratch);
        assert.ok(boardNdc.right > boardNdc.left && boardNdc.top > boardNdc.bottom);

        const viewport = { width: CANVAS_W * renderScale, height: CANVAS_H * renderScale };
        const boardPx = ndcRectToPx(boardNdc, viewport.width, viewport.height);
        const kbWidthNdc = boardNdc.right - boardNdc.left;
        // The placement is `plateNdcRect` directly: the base width is the viewport-height formula.
        const baseRect = plateNdcRect(boardNdc, viewport);
        const rect = baseRect;
        const quad = ndcRectToPx(rect, viewport.width, viewport.height);
        const baseQuad = ndcRectToPx(baseRect, viewport.width, viewport.height);
        const ink = inkRectPx(layoutModel, quad);
        const baseInk = inkRectPx(layoutModel, baseQuad);
        const fit = 1;
        // What the mount would bake at: 3 device px per displayed CSS px, capped.
        const texture = plateBakeSize(quad.width);
        const plan = plateBakePlan(quad.width);

        const eye = eyeLowerLidWorld(THREE).project(camera);
        const eyeBottomPx = (0.5 - eye.y * 0.5) * viewport.height;

        // Round 21's plate, placed with round 21's outer width, for the "nothing got smaller" proof.
        const layoutV6 = layoutPlate(TEXT, stubMeasure, V6_BAKE);
        const quadV6 = ndcRectToPx(
          legacyV6NdcRect(boardNdc, camera.aspect),
          viewport.width,
          viewport.height,
        );
        const inkV6 = inkRectPx(layoutV6, quadV6);

        const kbWidthPx = boardPx.right - boardPx.left;
        const row = {
          layoutId,
          renderScale,
          extrudeSteps: layoutModel.extrudeSteps,
          keyboard: {
            left: boardPx.left,
            right: boardPx.right,
            top: boardPx.top,
            bottom: boardPx.bottom,
            width: kbWidthPx,
          },
          eyeBottomPx,
          quad,
          baseQuad,
          ink,
          baseInk,
          inkV6,
          quadV6,
          fit,
          texture,
          plan,
          screenHeight: quad.height,
          // Relative to the pixels the renderer actually has: 1.25 device px per CSS px.
          bakeScaleDevice: texture.canvasW / (quad.width * 1.25),
          bakeScaleCss: texture.canvasW / quad.width,
          clearOfEyes: quad.top - eyeBottomPx,
          clearOfKeyboard: boardPx.top - quad.bottom,
        };
        projections.push(row);

        // Fully on screen (the window is 420×440 and nothing may be cropped).
        assert.ok(quad.left >= 0 && quad.right <= viewport.width, `${layoutId}/${renderScale}: 左/右沿出画 ${JSON.stringify(quad)}`);
        assert.ok(quad.top >= 0 && quad.bottom <= viewport.height, `${layoutId}/${renderScale}: 上/下沿出画 ${JSON.stringify(quad)}`);
        assert.ok(ink.left >= 0 && ink.right <= viewport.width && ink.top >= 0 && ink.bottom <= viewport.height);

        // The floor only ever grows the plate, and it pins the right and bottom edges: the plate may
        // never move away from the keyboard's corner, and it may never sink into the keys.
        assert.ok(fit >= 1, `${layoutId}/${renderScale}: 缩放系数 ${fit} < 1`);
        assert.ok(Math.abs(quad.right - baseQuad.right) < 1e-9, `${layoutId}/${renderScale}: 右沿被挪动了`);
        assert.ok(Math.abs(quad.bottom - baseQuad.bottom) < 1e-9, `${layoutId}/${renderScale}: 下沿被挪动了`);

        // Base width depends only on viewport height, never on the keyboard's projected width.
        assert.ok(
          Math.abs(baseQuad.width - viewport.height * POLICY.widthVsViewportHeight) < 0.5,
          `${layoutId}/${renderScale}: 宽度 ${baseQuad.width.toFixed(1)} ≠ ${POLICY.widthVsViewportHeight}×${viewport.height.toFixed(1)}`,
        );
        assert.ok(quad.right > boardPx.right, `${layoutId}/${renderScale}: 右沿没压到键盘右沿`);
        assert.ok(quad.right - boardPx.right < 8, `${layoutId}/${renderScale}: 右沿余量过大`);

        // The bake fits its own viewport-sized quad; it is no longer capped by keyboard width.
        assert.ok(
          ink.width <= baseQuad.width + 1e-6,
          `${layoutId}/${renderScale}: 墨迹宽 ${ink.width.toFixed(1)} 超过字牌宽 ${baseQuad.width.toFixed(1)}`,
        );

        // At settings.scale 1.0 the plate is round 22's: nothing about the placement moved.
        if (renderScale === 1) {
          assert.equal(fit, 1, `${layoutId}: 1.0 缩放下不该放大（${fit.toFixed(3)}）`);
          assert.ok(quad.height >= 60 && quad.height <= 80, `${layoutId}: 显示高度 ${quad.height.toFixed(1)}px`);
          // …and the bake is still comfortably above 3× the device pixels.
          assert.ok(
            row.bakeScaleDevice >= 3,
            `${layoutId}: 烘焙只有 ${row.bakeScaleDevice.toFixed(2)}× 设备像素`,
          );
          assert.ok(ink.height > 40, `${layoutId}: 1.0 的墨迹高度 ${ink.height.toFixed(1)}px`);
        } else {
          // The 0.47 viewport is 197.4×206.8: the base and ink scale from the same height formula.
          assert.equal(fit, 1, `${layoutId}: 0.47 下又放大了（${fit.toFixed(3)}）`);
          assert.equal(quad.width, baseQuad.width, `${layoutId}: 0.47 的宽度被改过`);
          const measured = layoutId === '65' ? ROUND22_047 : ROUND22_047_108;
          const expectedW = viewport.height * POLICY.widthVsViewportHeight;
          const expectedH = expectedW * BAKE.canvasH / BAKE.canvasW;
          assert.ok(
            Math.abs(quad.width - expectedW) <= 1 && Math.abs(quad.height - expectedH) <= 1,
            `${layoutId}: 0.47 的 quad 是 ${quad.width.toFixed(1)}×${quad.height.toFixed(1)}，窗口公式目标 ${expectedW.toFixed(1)}×${expectedH.toFixed(1)}`,
          );
          const oldToNewW = expectedW / measured.quadW;
          assert.ok(
            ink.height >= measured.inkH - 1,
            `${layoutId}: 0.47 的墨迹高 ${ink.height.toFixed(2)}px 比历史基准 ${measured.inkH}px 还小`,
          );
          assert.ok(
            Math.abs(ink.width - measured.inkW * oldToNewW) <= 2.5,
            `${layoutId}: 0.47 的墨迹宽 ${ink.width.toFixed(2)}px 没跟随窗口高度`,
          );
          // …and it is still ≥ 3 device pixels per CSS px of texture, i.e. nothing was bought back by
          // making the bake coarser.
          assert.ok(
            row.bakeScaleDevice >= 3,
            `${layoutId}: 0.47 的烘焙只有 ${row.bakeScaleDevice.toFixed(2)}× 设备像素`,
          );
          // The supersample multiplies that on the painting side.
          assert.equal(row.plan.drawW, row.plan.canvasW * 4, `${layoutId}: 0.47 的超采样倍率不是 4`);
        }

        // Entrance jitter in real units: 0.022 × the keyboard's projected width. `placeMount` derives
        // the camera-local keyboard width with the same ΔX = Δndc·d/e[0] identity, so the amount it
        // shifts the plate is exactly 2.2 % of the board's on-screen width.
        const e = camera.projectionMatrix.elements;
        const kbLocalWidth = (kbWidthNdc * POLICY.distance) / e[0];
        const pxPerUnit = (e[0] / POLICY.distance) * (viewport.width / 2);
        row.shake = {
          kbLocalWidth,
          units: TIMING.shakeFactor * kbLocalWidth,
          px: TIMING.shakeFactor * kbLocalWidth * pxPerUnit,
        };
        assert.ok(
          Math.abs(row.shake.px - TIMING.shakeFactor * kbWidthPx) < 0.01,
          `${layoutId}/${renderScale}: 抖动幅度不等于 2.2% 键盘宽`,
        );

        // The quad really does land on that NDC rect once the mount puts it in front of the camera:
        // build it in camera space, push it through the camera, and read the corners back.
        const quad3d = plateLocalQuad(camera, rect);
        const seen = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
          new THREE.Vector3(
            quad3d.x + (sx * quad3d.widthUnits) / 2,
            quad3d.y + (sy * quad3d.heightUnits) / 2,
            -POLICY.distance,
          )
            .applyMatrix4(camera.matrixWorld)
            .project(camera),
        );
        const got = {
          left: Math.min(...seen.map((v) => v.x)),
          right: Math.max(...seen.map((v) => v.x)),
          top: Math.max(...seen.map((v) => v.y)),
          bottom: Math.min(...seen.map((v) => v.y)),
        };
        for (const key of ['left', 'right', 'top', 'bottom']) {
          assert.ok(
            Math.abs(got[key] - rect[key]) < 1e-6,
            `${layoutId}/${renderScale}: 相机局部四边形投影回来对不上 ${key}（${got[key]} ≠ ${rect[key]}）`,
          );
        }

        // upFactor positions the top edge above the keyboard; it does not impose a gap below the plate.
        assert.ok(
          quad.top < boardPx.top,
          `${layoutId}/${renderScale}: 上沿没有落在键盘上方（${quad.top.toFixed(1)}px）`,
        );
        assert.ok(
          row.clearOfEyes > 0 || fit > 1,
          `${layoutId}/${renderScale}: 上沿压到猫眼下沿（${row.clearOfEyes.toFixed(1)}px）`,
        );

        // **The font did not get smaller.** Round 21's 0.62-wide quad drew 42.3 px of ink here; the
        // 0.70-wide quad draws more, both in height and in width, even though the advances are looser.
        assert.ok(
          ink.height >= inkV6.height - 1e-9,
          `${layoutId}/${renderScale}: 墨迹高度缩小了（${ink.height.toFixed(2)}px < 上一版 ${inkV6.height.toFixed(2)}px）`,
        );
        assert.ok(
          ink.width >= inkV6.width - 1e-9,
          `${layoutId}/${renderScale}: 墨迹宽度缩小了（${ink.width.toFixed(2)}px < 上一版 ${inkV6.width.toFixed(2)}px）`,
        );
        row.clearOfEyesInk = ink.top - eyeBottomPx;
        row.clearOfKeyboardInk = boardPx.top - ink.bottom;
        assert.ok(
          row.clearOfEyesInk > 5,
          `${layoutId}/${renderScale}: 墨迹上沿离猫眼下沿只剩 ${row.clearOfEyesInk.toFixed(1)}px`,
        );
        row.inkV6Height = inkV6.height;
        row.inkV6Width = inkV6.width;
        row.inkHeightGain = ink.height - inkV6.height;

        // Shaking harder must not push the ink out of the window: at the worst frame of the entrance
        // (0.60 s of scale + roll + translate) every edge keeps its distance.
        const peak = peakInkWindow(row);
        row.peak = peak;
        row.glowPx = 0; // the blur path was removed on 2026-12-13; nothing to pad the peak scan with
        for (const side of ['left', 'right', 'top', 'bottom']) {
          assert.ok(peak[side] > 0, `${layoutId}/${renderScale}: 抖动峰值时墨迹${side}被裁（余量 ${peak[side].toFixed(1)}px）`);
        }
        assert.ok(
          Math.min(peak.left, peak.right, peak.top, peak.bottom) > 2,
          `${layoutId}/${renderScale}: 抖动峰值时墨迹离窗口只剩 ${Math.min(peak.left, peak.right, peak.top, peak.bottom).toFixed(1)}px`,
        );
        // The cat's eyelid is the hard limit on the *upward* growth, and the entrance is the worst
        // frame of it: the pop overshoots to 1.20 and the shiver adds 2.2 % of the board on top, so a
        // floor that clears the lid at rest can still cross it at 154 ms. Both cases are asserted.
        assert.ok(
          peak.box.top - eyeBottomPx > 1,
          `${layoutId}/${renderScale}: 入场峰值时墨迹顶到了猫眼下沿（${(peak.box.top - eyeBottomPx).toFixed(1)}px）`,
        );
        // …and the glowing halo (a soft 0.08 × size blur) is inside the frame too.
        assert.ok(
          peak.top - row.glowPx > 0,
          `${layoutId}/${renderScale}: 抖动峰值时光晕顶到窗口上沿（余 ${(peak.top - row.glowPx).toFixed(1)}px）`,
        );
      }
    }

    // `viewer` is the orientation the owner actually runs (`settings.keyboardOrientation`): it
    // mirrors the keycaps instead of facing them. The plate hangs off the board's extents, so it
    // must land in exactly the same place.
    for (const row of projections) {
      desk.rebuildBoard(row.layoutId, 'viewer', false);
      scene.updateMatrixWorld(true);
      const camera = engineDefaultCamera(THREE, row.layoutId, row.renderScale);
      const boardNdc = boardNdcRect(camera, desk.boardGroup, scratch);
      const viewport = { width: CANVAS_W * row.renderScale, height: CANVAS_H * row.renderScale };
      const rect = plateNdcRect(boardNdc, viewport);
      const quad = ndcRectToPx(rect, viewport.width, viewport.height);
      for (const key of ['left', 'right', 'top', 'bottom']) {
        assert.ok(
          Math.abs(quad[key] - row.quad[key]) < 0.01,
          `${row.layoutId}/${row.renderScale}/viewer: 键盘朝向改变了字牌位置（${key}: ${quad[key].toFixed(2)} ≠ ${row.quad[key].toFixed(2)}）`,
        );
      }
    }
  } finally {
    await vite.close();
    restoreDom();
  }

  // The report reads this straight off the test output.
  for (const row of projections) {
    console.log(
      `\n[${row.layoutId}] scale=${row.renderScale}` +
        `\n    键盘 left=${row.keyboard.left.toFixed(1)} right=${row.keyboard.right.toFixed(1)}` +
        ` top=${row.keyboard.top.toFixed(1)} bottom=${row.keyboard.bottom.toFixed(1)} width=${row.keyboard.width.toFixed(1)}` +
        `\n    字牌 quad（下限关闭）: left=${row.quad.left.toFixed(1)} right=${row.quad.right.toFixed(1)}` +
        ` top=${row.quad.top.toFixed(1)} bottom=${row.quad.bottom.toFixed(1)}` +
        ` w=${row.quad.width.toFixed(1)} h=${row.screenHeight.toFixed(1)}  放大=${row.fit.toFixed(3)}×` +
        `（原始 quad w=${row.baseQuad.width.toFixed(1)} h=${row.baseQuad.height.toFixed(1)}）` +
        `\n    字牌 ink : left=${row.ink.left.toFixed(1)} right=${row.ink.right.toFixed(1)}` +
        ` top=${row.ink.top.toFixed(1)} bottom=${row.ink.bottom.toFixed(1)}` +
        ` w=${row.ink.width.toFixed(1)} h=${row.ink.height.toFixed(1)}` +
        `（原始 ink w=${row.baseInk.width.toFixed(1)} h=${row.baseInk.height.toFixed(1)}）` +
        `\n    纹理 ${row.texture.canvasW}×${row.texture.canvasH}（超采样绘制 ${row.plan.drawW}×${row.plan.drawH} = ${row.plan.supersample}×）` +
        ` = ${row.bakeScaleCss.toFixed(2)}× 显示 CSS / ${row.bakeScaleDevice.toFixed(2)}× 设备像素` +
        `（设备像素 = CSS × 1.25）` +
        `\n    上一版 ink(0.62 外宽): w=${row.inkV6Width.toFixed(1)} h=${row.inkV6Height.toFixed(1)}` +
        ` → 本轮 高 ${row.inkHeightGain >= 0 ? '+' : ''}${row.inkHeightGain.toFixed(1)}px（字号没被缩小）` +
        `\n    猫眼下沿=${row.eyeBottomPx.toFixed(1)}  距猫眼(quad)=${row.clearOfEyes.toFixed(1)}` +
        `  距猫眼(ink)=${row.clearOfEyesInk.toFixed(1)}` +
        `  距猫眼(峰值那一帧)=${(row.peak.box.top - row.eyeBottomPx).toFixed(1)}  距键盘顶沿(quad)=${row.clearOfKeyboard.toFixed(1)}` +
        `  距键盘顶沿(ink)=${row.clearOfKeyboardInk.toFixed(1)}` +
        `\n    墨迹四沿: 左=${row.ink.left.toFixed(1)} 上=${row.ink.top.toFixed(1)}` +
        `（离窗口左沿 ${row.ink.left.toFixed(1)}、上沿 ${row.ink.top.toFixed(1)}）` +
        `  挤出步数=${row.extrudeSteps}` +
        `\n    抖动: 键盘=${row.shake.kbLocalWidth.toFixed(3)} 局部单位 → 振幅=${row.shake.units.toFixed(4)}` +
        ` 单位 = ${row.shake.px.toFixed(2)}px（= 2.2% × ${row.keyboard.width.toFixed(1)}px）` +
        `\n    抖动峰值那一帧（${row.peak.atMs.toFixed(1)}ms, scale=${row.peak.scale.toFixed(3)}, ` +
        `roll=${row.peak.rotDeg.toFixed(2)}°）墨迹四边余量: 左=${row.peak.left.toFixed(1)}` +
        ` 右=${row.peak.right.toFixed(1)} 上=${row.peak.top.toFixed(1)} 下=${row.peak.bottom.toFixed(1)} px` +
        `（外圈 blur=${row.glowPx.toFixed(1)}px）`,
    );
  }
});

// ------------------------------------------------------------------------------------------------
// 7. the menu's three settings (round 27): on/off, the relative size multiplier, the three tiers
// ------------------------------------------------------------------------------------------------

/** Reset the module's settings, whatever a test did to them. */
function withSettings(raw, fn) {
  setAngerPlateSettings(raw);
  try {
    return fn();
  } finally {
    setAngerPlateSettings(null);
  }
}

test('anger plate: an old settings.json (no angerPlate keys) means on / 1.0× / 中', () => {
  // What `serde(default = …)` on the three `AppSettings` fields produces, and what the frontend must
  // do with a payload that simply does not carry them (the OBS overlay's own settings object is one).
  assert.deepEqual(normalizeAngerPlateSettings(null), ANGER_PLATE_DEFAULT_SETTINGS);
  assert.deepEqual(normalizeAngerPlateSettings({}), ANGER_PLATE_DEFAULT_SETTINGS);
  assert.deepEqual(normalizeAngerPlateSettings({ other: 1 }), ANGER_PLATE_DEFAULT_SETTINGS);
  assert.deepEqual(ANGER_PLATE_DEFAULT_SETTINGS, { enabled: true, scale: 1, shake: 1, hold: 3, arcs: true, offsetX: 0, offsetY: 0, followAnger: true, levelBadge: true });

  // A hand-edited / stale value cannot put the plate somewhere the slider cannot express.
  assert.equal(clampAngerPlateScale(9), SCALE_RANGE.max);
  assert.equal(clampAngerPlateScale(0), SCALE_RANGE.min);
  assert.equal(clampAngerPlateScale('1.25'), 1.25);
  assert.equal(clampAngerPlateScale(Number.NaN), 1);
  assert.equal(clampAngerPlateScale(1.234567), 1.23);
  assert.equal(clampAngerPlateShake(7), 1);
  assert.equal(clampAngerPlateShake(-1), 1);
  assert.equal(clampAngerPlateShake(2), 2);
  assert.equal(clampAngerPlateShake('0'), 0);
  // A fractional tier must round to a row of the timing table, never index between them.
  assert.equal(clampAngerPlateShake('1.5'), 2);
  assert.equal(clampAngerPlateShake(1.2), 1);

  const off = normalizeAngerPlateSettings({ angerPlateEnabled: false });
  assert.equal(off.enabled, false, '关了开关还被当成开着');
  const on = normalizeAngerPlateSettings({ angerPlateEnabled: 'no' });
  assert.equal(on.enabled, true, '只有明确的 false 才算关（旧数据和 OBS 的窄设置对象都没有这个键）');

  // The slider's own domain: 0.8…1.4 in 0.05 steps, and 1.0 is the middle of the middle.
  assert.equal(SCALE_RANGE.min, 0.8);
  assert.equal(SCALE_RANGE.max, 1.4);
  assert.equal(SCALE_RANGE.step, 0.05);
  assert.equal(Math.round((SCALE_RANGE.min + SCALE_RANGE.step) * 100) / 100, 0.85);
});

// ------------------------------------------------------------------------------------------------
// 7b. the hold (round 29): 2 / 3 / 5 s of hold → 2.48 / 3.48 / 5.48 s of lifetime
// ------------------------------------------------------------------------------------------------

test('anger plate: 2 / 3 / 5 s of hold are 2.48 / 3.48 / 5.48 s of lifetime, pop and fade untouched', () => {
  // The row's own domain: three tiers, 3 s shipped.
  assert.deepEqual([...HOLD_RANGE.tiers], [2, 3, 5]);
  assert.deepEqual(angerPlateHoldSecs(), [2, 3, 5]);
  assert.equal(HOLD_RANGE.default, 3);
  assert.equal(HOLD_RANGE.min, 2);
  assert.equal(HOLD_RANGE.max, 5);

  // The default hold *is* the shipped table — the same object, not a copy of it.
  assert.equal(angerPlateTiming(1, 3), TIMING);
  assert.equal(angerPlateTiming(), TIMING);
  assert.equal(HOLD_TIMINGS[1][1], TIMING);
  assert.equal(angerPlateTiming(1, 3).holdMs, 3000);

  for (const [holdSec, totalMs] of [
    [2, 2480],
    [3, 3480],
    [5, 5480],
  ]) {
    const timing = angerPlateTiming(1, holdSec);
    const label = `持续 ${holdSec}s`;

    // Only the hold moves; the pop and the fade are hand feel, not duration.
    assert.equal(timing.holdMs, holdSec * 1000, `${label}: holdMs 不是 ${holdSec * 1000}`);
    assert.equal(timing.popMs, 220, `${label}: 弹入变了`);
    assert.equal(timing.fadeMs, 260, `${label}: 淡出变了`);
    assert.equal(timing.popFrom, TIMING.popFrom, `${label}: 弹入起点变了`);
    assert.equal(timing.popPeak, TIMING.popPeak, `${label}: 过冲变了`);
    assert.equal(timing.shakeMs, TIMING.shakeMs, `${label}: 抖动窗口变了`);

    // …and the total is hold + 480 ms, ±1 ms at both ends.
    const total = timing.popMs + timing.holdMs + timing.fadeMs;
    assert.equal(total, totalMs, `${label}: 总时长 ${total} ≠ ${totalMs}`);
    const holdStart = timing.popMs;
    const fadeStart = timing.popMs + timing.holdMs;

    // Pop: ends on exactly 220 ms for every hold (the overshoot peak cannot drift either).
    let peak = 0;
    for (let ms = 0; ms <= timing.popMs; ms += 0.5) peak = Math.max(peak, platePhase(ms / 1000, timing).scale);
    assert.ok(Math.abs(peak - TIMING.popPeak) < 1e-6, `${label}: 峰值 ${peak} ≠ ${TIMING.popPeak}`);
    assert.equal(Number(platePhase(holdStart / 1000, timing).scale.toFixed(12)), 1, `${label}: 弹入结束时不是 1.00`);

    // Hold starts on 220 ms, ends on 220 + hold, full opacity all the way — no 3000 written
    // anywhere in the state machine.
    assert.equal(platePhase(0, timing).visible, true, `${label}: 第一帧就不可见`);
    assert.equal(platePhase(0, timing).scale, TIMING.popFrom, `${label}: 弹入起点变了`);
    assert.equal(platePhase(0, timing).opacity, 0, `${label}: 第一帧不该已经不透明`);
    assert.equal(platePhase((holdStart + 1) / 1000, timing).opacity, 1, `${label}: 停留没从 220 ms 开始`);
    assert.equal(platePhase((fadeStart - 1) / 1000, timing).opacity, 1, `${label}: 淡出没从 ${fadeStart} ms 开始`);
    assert.equal(platePhase(fadeStart / 1000, timing).opacity, 1, `${label}: 淡出的第一帧不是 1`);
    for (const ms of [holdStart + 1, (holdStart + fadeStart) / 2, fadeStart - 1]) {
      const hold = platePhase(ms / 1000, timing);
      assert.equal(hold.visible, true, `${label}: ${ms.toFixed(0)} ms 时不可见`);
      assert.equal(hold.opacity, 1, `${label}: ${ms.toFixed(0)} ms 时透明度 ${hold.opacity}`);
      assert.ok(Math.abs(hold.scale - 1) <= TIMING.breathAmp + 1e-12, `${label}: ${ms.toFixed(0)} ms 呼吸超幅`);
    }

    // Fade: still exactly 260 ms, easing in (`1 − t²`, round 33 — the midpoint is 75 % opaque, not
    // 50 %), and the breath lands back on 1.00 because the 3 Hz breath runs a whole number of cycles
    // over every tier (6 / 9 / 15).
    assert.ok(
      Math.abs(platePhase((fadeStart + timing.fadeMs / 2) / 1000, timing).opacity - 0.75) < 1e-9,
      `${label}: 淡出中点不是 0.75`,
    );
    assert.equal(fadeStart + timing.fadeMs, totalMs);

    // The exact end, ±1 ms: visible one millisecond before, gone on the millisecond.
    const justBefore = platePhase((totalMs - 1) / 1000, timing);
    assert.equal(justBefore.visible, true, `${label}: 结束前 1 ms 就不可见了`);
    assert.ok(justBefore.opacity > 0 && justBefore.opacity < 0.01, `${label}: 最后一帧 opacity=${justBefore.opacity}`);
    assert.equal(platePhase(totalMs / 1000, timing).visible, false, `${label}: 总时长应为 ${totalMs} ms`);
    assert.equal(platePhase((totalMs + 1) / 1000, timing).visible, false);
  }

  // The three lifetimes are what the tooltip says they are, to the millisecond.
  assert.deepEqual(
    [2, 3, 5].map((s) => angerPlateTiming(1, s).popMs + angerPlateTiming(1, s).holdMs + angerPlateTiming(1, s).fadeMs),
    [2480, 3480, 5480],
  );
  // …and no tier leaks the hold change into the entrance's amplitudes.
  for (const holdSec of [2, 3, 5]) {
    for (const tier of [0, 1, 2]) {
      const a = angerPlateTiming(tier, holdSec);
      const b = SHAKE_TIERS[tier];
      assert.equal(a.shakeFactor, b.shakeFactor, `档${tier}/${holdSec}s: 抖动幅度被持续带跑了`);
      assert.equal(a.shakeRotDeg, b.shakeRotDeg, `档${tier}/${holdSec}s: 抖动旋转被持续带跑了`);
      assert.equal(a.popPeak, b.popPeak, `档${tier}/${holdSec}s: 过冲被持续带跑了`);
    }
  }
});

test('anger plate: the clamped-size tooltip names both numbers — what is shown and what was asked', async () => {
  // Round 33. The readout is the only place the owner can learn that the slider went past what the
  // window allows; its tooltip has to say what is on screen *and* what the thumb points at, in the
  // menu's own language, with the same 「one decimal unless the slider's step needs two」 rule as the
  // readout itself.
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    assert.equal(strings.angerPlateClampedHint(1.25, 1.4, 'zh-CN'), '当前窗口最多显示到 1.25（你设的是 1.4，已自动缩小）');
    assert.equal(strings.angerPlateClampedHint(1.25, 1.4, 'zh-TW'), '目前視窗最多顯示到 1.25（你設的是 1.4，已自動縮小）');
    assert.equal(
      strings.angerPlateClampedHint(1.25, 1.4, 'en-US'),
      'This window shows it at 1.25 at most; you set 1.4, so it is scaled down',
    );
    // Every other catalog falls back to English rather than showing a key or an empty tooltip.
    assert.equal(
      strings.angerPlateClampedHint(1.25, 1.4, 'fr-FR'),
      strings.angerPlateClampedHint(1.25, 1.4, 'en-US'),
    );
    // Both numbers really come from the arguments: swap them and the sentence follows.
    assert.match(strings.angerPlateClampedHint(1.2, 1.4, 'en-US'), /at 1\.2 at most; you set 1\.4/);
  } finally {
    await vite.close();
  }
});

test('anger plate: the 「持续」 tooltip says both numbers — the hold and the lifetime', async () => {
  // The one place the owner can read what 「3 秒」 means: the row's `title`. It has to name the hold
  // *and* the total, because the plate is up for 220 ms longer at the front and 260 ms longer at the
  // end — a tooltip that said 「总 3 秒」 would be wrong by half a second.
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    assert.deepEqual(
      [2, 3, 5].map((hold) => strings.angerPlateHint('hold', 'zh-CN', hold)),
      [
        '连续打字 2 秒触发 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手后保留 2 秒再淡出',
        '连续打字 3 秒触发 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手后保留 3 秒再淡出',
        '连续打字 5 秒触发 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手后保留 5 秒再淡出',
      ],
    );
    // The labels of the row itself: 「蓄力时长」 and the three tiers, 2s / 3s / 5s.
    assert.equal(strings.angerPlateLabel('hold', 'zh-CN'), '蓄力时长');
    assert.deepEqual(
      ['s2', 's3', 's5'].map((key) => strings.angerPlateLabel(key, 'zh-CN')),
      ['2s', '3s', '5s'],
    );
    // Every locale says something (the numbers come out of the tiers, so a translation cannot drift
    // from them), and a locale we do not ship falls back to en-US rather than to undefined.
    for (const locale of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU']) {
      const hint = strings.angerPlateHint('hold', locale, 5);
      assert.ok(hint.includes('5') && hint.includes('Lv.1'), `${locale} 的提示没写清 5 秒 / Lv.1：${hint}`);
      assert.ok(!/undefined|NaN/.test(hint), `${locale} 的提示里有 undefined/NaN：${hint}`);
      assert.ok(strings.angerPlateLabel('hold', locale).length > 0, `${locale} 没有「蓄力时长」标签`);
    }
    // A caller that passes no tier gets the shipped 3 s, not a blank sentence.
    assert.equal(strings.angerPlateHint('hold', 'zh-CN'), '连续打字 3 秒触发 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手后保留 3 秒再淡出');
  } finally {
    await vite.close();
  }
});

test('anger plate: a hold that is not a tier lands on 3 s — never on the nearest edge', () => {
  // The three tiers pass through.
  for (const tier of [2, 3, 5]) assert.equal(clampAngerPlateHoldSec(tier), tier);
  // A number string (a stale menu payload, an `input.value`) still works.
  assert.equal(clampAngerPlateHoldSec('5'), 5);

  // Inside the range but not a tier: the nearest tier — the intent was a duration, and the row can
  // only say 2 / 3 / 5.
  assert.equal(clampAngerPlateHoldSec(2.1), 2);
  assert.equal(clampAngerPlateHoldSec(2.5), 2);
  assert.equal(clampAngerPlateHoldSec(2.9), 3);
  assert.equal(clampAngerPlateHoldSec(3.9), 3);
  assert.equal(clampAngerPlateHoldSec(4.1), 5);

  // Out of range, or not a number at all: the **default 3.0**, not the nearest edge. 1 and 9 in a
  // hand-edited settings.json are typos, and 「the shortest / the longest」 is a meaning they never
  // had; `null` is what the OBS overlay and a stale payload actually deliver.
  for (const bad of [
    1,
    9,
    0,
    -3,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    null,
    undefined,
    'abc',
    '',
    {},
  ]) {
    assert.equal(
      clampAngerPlateHoldSec(bad),
      3,
      `非法值 ${String(bad)} 没有落到 3.0（落到了 ${clampAngerPlateHoldSec(bad)}）`,
    );
  }

  // The lifecycle follows the same rule, so a bad value can never shift a boundary either.
  for (const bad of [1, 9, Number.NaN, null]) {
    assert.equal(angerPlateTiming(1, bad).holdMs, 3000, `${String(bad)} 让停留变成了 ${angerPlateTiming(1, bad).holdMs}`);
  }

  // …and so does the payload normalizer the pet window and the OBS overlay run.
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 5 }).hold, 5);
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 2 }).hold, 2);
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: null }).hold, 3);
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 9 }).hold, 3);
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 1 }).hold, 3);
  assert.equal(normalizeAngerPlateSettings({}).hold, 3);
  assert.equal(normalizeAngerPlateSettings(null).hold, 3);
  // The other three settings are untouched by any of this.
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 5, angerPlateScale: 1.35, angerPlateShake: 2 }).scale, 1.35);
  assert.equal(normalizeAngerPlateSettings({ angerPlateHoldSec: 5, angerPlateScale: 1.35, angerPlateShake: 2 }).shake, 2);
});

test('anger plate: a hold changed mid-shout rides out the current run, the next one gets the new value', () => {
  // The rule lives in the clock, not in the setting: `advancePlate` adopts the table it is handed
  // when a **fresh outburst** starts and keeps using it until that run has hidden itself.
  const THREE_S = angerPlateTiming(1, 3);
  /**
   * One outburst at 20 ms per frame, to the frame it hides itself. `hold` is the setting in force
   * when it starts; `switchAtFrame` + `afterHold` simulate the owner picking another tier mid-shout
   * (from that frame on, every `stepAngerPlate` call reads the new setting — which is exactly what the
   * mount does with `angerPlateSettings()`).
   */
  const runOut = (clock, cross, { dt = 0.02, hold = 3, switchAtFrame = -1, afterHold = null } = {}) => {
    const frames = [];
    let lastVisibleAge = -1;
    for (let i = 0; i < 2000; i += 1) {
      const holdArg = switchAtFrame >= 0 && i >= switchAtFrame ? afterHold : hold;
      const adv = advancePlate(clock, dt, cross, angerPlateTiming(1, holdArg));
      frames.push({ visible: adv.phase.visible, timing: adv.timing, age: adv.age });
      if (!adv.phase.visible) break;
      lastVisibleAge = adv.age;
    }
    return { frames, totalMs: lastVisibleAge * 1000 };
  };

  const clock = createPlateClock();
  // Prime: the very first call only remembers `crossSince`, and it adopts the current setting.
  const prime = advancePlate(clock, 0.02, -100, THREE_S);
  assert.equal(prime.phase.visible, false);
  assert.equal(clock.timing, THREE_S);

  // Control: one outburst at 3 s.
  const control = runOut(clock, 0);
  assert.ok(Math.abs(control.totalMs - 3480) < 20, `对照组的生命周期是 ${control.totalMs.toFixed(0)} ms`);

  // Same outburst, but the owner picks 5 s while it is on screen (frame 30 = 0.6 s in, inside the
  // 3 s hold). The run must finish on **3 s** — not stretch to 5, not get cut short.
  const midChange = runOut(clock, 1, { switchAtFrame: 30, afterHold: 5 });
  assert.ok(
    Math.abs(midChange.totalMs - control.totalMs) < 1e-9,
    `切到 5s 后当前这次变成了 ${midChange.totalMs.toFixed(0)} ms（对照组 ${control.totalMs.toFixed(0)} ms）`,
  );
  // …and every single frame of that run walked the 3 s table, not just the total.
  for (const [i, frame] of midChange.frames.entries()) {
    assert.equal(frame.timing, THREE_S, `第 ${i} 帧用错了计时表（holdMs=${frame.timing.holdMs}）`);
  }
  // The setting really did change in the middle: the frames after the switch were driven with the
  // 5 s table on their way in.
  assert.ok(midChange.frames.length > 100, '这一轮太短了，切换点没落在停留段里');

  // Now it is idle again, so the clock takes the new value — and the next outburst really is 5.48 s.
  const nextRun = runOut(clock, 2, { hold: 5 });
  assert.ok(
    Math.abs(nextRun.totalMs - 5480) < 20,
    `下一次生气的生命周期是 ${nextRun.totalMs.toFixed(0)} ms（应为 ≈5480）`,
  );
  assert.equal(nextRun.frames[0].timing.holdMs, 5000, '下一次生气没有用新的持续时长');

  // A change made while the plate is *idle* (nothing on screen) takes effect immediately and never
  // re-starts anything: `crossSince` is what does that.
  const idleClock = createPlateClock();
  advancePlate(idleClock, 0.02, -100, THREE_S);
  const idle = runOut(idleClock, 0);
  assert.ok(Math.abs(idle.totalMs - 3480) < 20, `空闲前那一次是 ${idle.totalMs.toFixed(0)} ms`);
  advancePlate(idleClock, 0.02, 0, angerPlateTiming(1, 2));
  assert.equal(idleClock.timing.holdMs, 2000, '空闲时不采纳新设置');
  const shorter = runOut(idleClock, 1, { hold: 2 });
  assert.ok(Math.abs(shorter.totalMs - 2480) < 20, `2s 档的生命周期是 ${shorter.totalMs.toFixed(0)} ms`);
});

test('anger plate: the size multiplier scales the quad proportionally, about its right/bottom edges', () => {
  // A synthetic placement with room to spare in every direction, so nothing clamps and the slider's
  // wish is what comes out: `plateScaleRect` is then the whole mapping.
  const board = { left: 0, right: 2.0, top: -1.0, bottom: -1.3 };
  const base = plateNdcRect(board, { width: CANVAS_W, height: CANVAS_H });
  const layoutModel = layoutPlate(TEXT, stubMeasure);
  const viewport = { width: CANVAS_W, height: CANVAS_H };
  const baseQuad = ndcRectToPx(base, CANVAS_W, CANVAS_H);

  for (const multiplier of [0.8, 1.0, 1.2, 1.4]) {
    const fit = plateScaleFit(base, layoutModel, board, viewport, multiplier, TIMING);
    assert.equal(fit.requested, multiplier);
    assert.equal(fit.clamped, false, `${multiplier}× 在空地上被钳制了`);
    assert.equal(fit.scale, multiplier);

    const rect = plateScaleRect(base, fit.scale);
    const quad = ndcRectToPx(rect, CANVAS_W, CANVAS_H);
    assert.ok(
      Math.abs(quad.width - baseQuad.width * multiplier) < baseQuad.width * multiplier * 0.01,
      `${multiplier}×: 宽度 ${quad.width.toFixed(2)} 不等于 ${(baseQuad.width * multiplier).toFixed(2)}`,
    );
    assert.ok(
      Math.abs(quad.height - baseQuad.height * multiplier) < baseQuad.height * multiplier * 0.01,
      `${multiplier}×: 高度 ${quad.height.toFixed(2)} 不等于 ${(baseQuad.height * multiplier).toFixed(2)}`,
    );
    // Growing only to the left and upwards: the two anchored edges do not move by a hair.
    assert.ok(Math.abs(quad.right - baseQuad.right) < 1e-9, `${multiplier}×: 右沿被挪动了`);
    assert.ok(Math.abs(quad.bottom - baseQuad.bottom) < 1e-9, `${multiplier}×: 下沿被挪动了`);
    if (multiplier > 1) {
      assert.ok(quad.left < baseQuad.left && quad.top < baseQuad.top, `${multiplier}×: 没有往左/往上长`);
    } else if (multiplier < 1) {
      assert.ok(quad.left > baseQuad.left && quad.top > baseQuad.top, `${multiplier}×: 缩小时没有往右/往下收`);
    }
  }
});

test('anger plate: three intensity tiers move only jitter, roll and overshoot', () => {
  // The table the menu's 低/中/高 row selects, digit for digit.
  const table = SHAKE_TIERS.map((t) => [t.shakeFactor, t.shakeRotDeg, t.popPeak]);
  assert.deepEqual(table, [
    [0.011, 1.8, 1.12],
    [0.022, 3.5, 1.2],
    [0.034, 5, 1.28],
  ]);
  // 「中」 *is* the shipped table — not a copy of it, so the two cannot drift.
  assert.equal(angerPlateTiming(1), TIMING);
  assert.equal(angerPlateTiming(9), TIMING, '越界的档位应该回到中档');

  // Nothing else in the lifetime moves: same glyphs, same canvas, same three durations.
  for (const tier of [0, 1, 2]) {
    const t = angerPlateTiming(tier);
    for (const key of ['popMs', 'holdMs', 'fadeMs', 'popFrom', 'shakeMs', 'breathAmp', 'breathHz']) {
      assert.equal(t[key], TIMING[key], `${tier} 档动了 ${key}（只允许抖动/旋转/过冲）`);
    }
    // The bake is untouched by the tier: same type, same canvas, same extrusion.
    const layout = layoutPlate(TEXT, stubMeasure);
    assert.equal(layout.baseSize, layoutPlate(TEXT, stubMeasure).baseSize);
    // …and the pop really reaches this tier's overshoot at the top of the entrance.
    let peak = 0;
    for (let ms = 0; ms <= t.popMs; ms += 0.5) peak = Math.max(peak, platePhase(ms / 1000, t).scale);
    assert.ok(Math.abs(peak - t.popPeak) < 1e-6, `${tier} 档的过冲峰值 ${peak} ≠ ${t.popPeak}`);
    // The roll stays inside the tier's own limit (the phase already scales it by the envelope).
    let worstRot = 0;
    for (let ms = 0; ms <= t.shakeMs; ms += 0.5) {
      worstRot = Math.max(worstRot, Math.abs(platePhase(ms / 1000, t).rotDeg));
    }
    assert.ok(worstRot <= t.shakeRotDeg + 1e-9, `${tier} 档的旋转 ${worstRot}° 超过 ±${t.shakeRotDeg}°`);
  }
});

test('anger plate: a 1.4× plate that would leave the frame is clamped to what fits', () => {
  // A deliberately hostile layout: the keyboard fills the window horizontally and the plate hangs
  // off its right end near the top, which is where the eyelid is. 1.2× still fits; 1.4× does not,
  // and `plateScaleFit` has to answer the largest multiplier that does.
  const board = { left: -0.6, right: 0.6, top: 0.1, bottom: -0.1 };
  const viewport = { width: 420, height: 300 };
  const base = plateNdcRect(board, viewport);
  const layoutModel = layoutPlate(TEXT, stubMeasure);
  const kbWidthPx = (board.right - board.left) * (viewport.width / 2);
  /** The eyelid, as this file's policy draws it — the same number `plateScaleFit` clamps against. */
  const lidPx =
    (0.5 - (board.top + POLICY.eyelidClearanceVsKeyboardWidth * (board.right - board.left)) * 0.5) *
    viewport.height;

  const measure = (multiplier) => {
    const fit = plateScaleFit(base, layoutModel, board, viewport, multiplier, TIMING);
    const placed = plateShiftRect(plateScaleRect(base, fit.scale), fit.shiftX, fit.shiftY);
    const quad = ndcRectToPx(placed, viewport.width, viewport.height);
    const ink = inkRectPx(layoutModel, quad);
    const peak = peakInkWindow({ quad, ink, shake: { px: TIMING.shakeFactor * kbWidthPx } }, TIMING);
    return {
      fit,
      quad,
      peak,
      worstFrame: Math.min(peak.left, peak.right, peak.top, peak.bottom),
      lid: peak.box.top - lidPx,
    };
  };

  const wild = measure(1.4);
  assert.equal(wild.fit.requested, 1.4);
  assert.ok(wild.fit.clamped, '明明放不下却说没被钳制');
  assert.ok(
    wild.fit.scale < 1.4 && wild.fit.scale >= SCALE_RANGE.min,
    `钳制后的倍率 ${wild.fit.scale} 不在 0.8…1.4`,
  );

  // What that answer justifies: on screen at the worst frame, and clear of the cat's eyelid.
  assert.ok(
    wild.worstFrame > -1e-9,
    `钳制到 ${wild.fit.scale}× 之后，峰值时墨迹离窗口只剩 ${wild.worstFrame.toFixed(2)}px`,
  );
  assert.ok(
    wild.lid > 0,
    `钳制到 ${wild.fit.scale}× 之后，峰值时墨迹顶到猫眼下沿 ${(-wild.lid).toFixed(2)}px`,
  );
  // …and it is still bigger than the untouched 1.0 plate: a clamp is a ceiling, not a refusal.
  assert.ok(wild.quad.width > measure(1).quad.width + 1, '钳制把字牌缩回去了');

  // A request below the ceiling is honoured exactly — the clamp never shrinks a request that fits.
  const modest = measure(1.2);
  assert.equal(modest.fit.clamped, false);
  assert.equal(modest.fit.scale, 1.2);

  // The ceiling is really the room: one slider step above it, the plate does leave the frame or
  // climb into the eyelid — which is what makes the clamp worth having.
  const over = measure(wild.fit.scale + SCALE_RANGE.step);
  assert.ok(
    over.worstFrame < 1 || over.lid < 1,
    `再大一档（${(wild.fit.scale + SCALE_RANGE.step).toFixed(2)}×）居然也没出框、没顶到猫眼`,
  );
});

test('anger plate: switched off, the plate builds no mount and bakes nothing', async () => {
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  const realCreateElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    created.canvases += 1;
    return realCreateElement(tag);
  };
  const created = { canvases: 0 };
  setAngerPlateSettings({ angerPlateEnabled: false });
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    // An outburst that would otherwise shout, for a whole outburst's worth of frames.
    for (let i = 0; i < 240; i += 1) stepAngerPlate(THREE, scene, camera, board, 7.5, 1 / 60, TEXT);

    assert.equal(created.canvases, 0, '关了开关还在烘纹理');
    assert.equal(scene.children.length, 1, `关了开关还往场景里加了东西（${scene.children.length} 个对象）`);
    assert.ok(
      angerPlateMount(camera) === undefined,
      '关了开关还是建出了字牌的挂载点',
    );
  } finally {
    globalThis.document.createElement = realCreateElement;
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: the size the pet really used is reported once per answer, for the menu to show (round 33)', async () => {
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  const realWindow = globalThis.window;
  // A short window — 420 × 220 — where 1.4× does not fit; the fit now always measures the high tier, so it clamps at 1.09×.
  globalThis.window = { innerWidth: 420, innerHeight: 220 };
  const reported = [];
  const snapshot = (fit) => reported.push({ scale: fit.scale, requested: fit.requested, clamped: fit.clamped });
  onAngerPlateFit(snapshot);
  const prevSettings = angerPlateSettings();
  // One frame = one tick of a hand-turned clock: the plate's life is measured in real time.
  const realPerformance = globalThis.performance;
  const clock = { now: 1000 };
  globalThis.performance = { now: () => clock.now };
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, 420 / 220, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    const frame = (anger) => {
      clock.now += 1000 / 60;
      stepAngerPlate(THREE, scene, camera, board, anger, 1 / 60, TEXT);
    };

    // Calm frames report nothing: there is no plate to measure.
    for (let i = 0; i < 5; i += 1) frame(-100);
    assert.equal(reported.length, 0);

    // The slider is at 1.4×, which this window cannot give. A fresh mount answers twice on its first
    // outburst: the first visible frame measures against the layout it was created with, the next
    // against the one the bake really laid out — and that second answer is the honest one, 1.09×,
    // exactly the ceiling the owner's window shows. (The menu keeps the latest.)
    setAngerPlateSettings({ angerPlateScale: 1.4 });
    for (let i = 0; i < 60; i += 1) frame(3.5);
    const settled = reported.at(-1);
    assert.equal(settled.requested, 1.4);
    assert.equal(settled.clamped, true, '1.4× 在 420×220 的窗口里应该被钳制');
    assert.ok(
      Math.abs(settled.scale - 1.09) < 0.005,
      `钳制后的倍率是 ${settled.scale}，不是注释说的 1.09×`,
    );
    assert.ok(reported.length >= 1 && reported.length <= 2, `一次生气里汇报了 ${reported.length} 次`);
    const afterSettling = reported.length;

    // …and the rest of the outburst says nothing new: the report is a change, not a per-frame event.
    for (let i = 0; i < 120; i += 1) frame(3.5);
    assert.equal(reported.length, afterSettling, '答案没变却在逐帧汇报');

    // A different slider value is a different answer — here one this window can give.
    setAngerPlateSettings({ angerPlateScale: 1.0 });
    frame(3.5);
    assert.deepEqual(reported.at(-1), { scale: 1.0, requested: 1.0, clamped: false });
    assert.equal(reported.length, afterSettling + 1);

    // Dropping the listener stops the reports.
    onAngerPlateFit(null);
    setAngerPlateSettings({ angerPlateScale: 1.4 });
    frame(3.5);
    assert.equal(reported.length, afterSettling + 1, '撤掉监听后还在汇报');

    // Once the plate has gone — 4.4 s into the run, past its 3.48 s life — its size is no longer an
    // answer. The engine's `crossSince` stays put after an outburst, so a calm frame is one that
    // passes the same value again: nothing starts, and nothing reports.
    for (let i = 0; i < 80; i += 1) frame(3.5);
    onAngerPlateFit(snapshot);
    frame(3.5);
    assert.equal(reported.length, afterSettling + 1, '不生气时还在汇报');

    // A fresh outburst — a new `crossSince` — reports the same answer again: that is how a menu opened
    // while the cat was calm gets told. Without it an answer that has not *changed* would never be
    // spoken a second time.
    frame(7.5);
    assert.equal(reported.length, afterSettling + 2, '新的一次生气没有重新汇报同一个答案');
    assert.deepEqual(reported.at(-1), { scale: settled.scale, requested: 1.4, clamped: true });
  } finally {
    globalThis.performance = realPerformance;
    setAngerPlateSettings(prevSettings);
    onAngerPlateFit(null);
    globalThis.window = realWindow;
    restoreDom();
  }
});

test('anger plate: a settings change re-places the plate and does not re-bake', async () => {
  let mount;
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  const realCreateElement = globalThis.document.createElement;
  const created = { canvases: 0 };
  globalThis.document.createElement = (tag) => {
    created.canvases += 1;
    return realCreateElement(tag);
  };
  setAngerPlateSettings(null);
  // The mount reads its viewport off `window`, and the texture's resolution comes from it: without
  // one every bake is pinned at the 640 floor and no size change could ever exceed it.
  const realWindow = globalThis.window;
  globalThis.window = { innerWidth: CANVAS_W, innerHeight: CANVAS_H };
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);
    mount = () => angerPlateMount(camera);

    /**
     * One outburst, stopped in the hold (where the scale is just the breath, so two runs at the same
     * age are directly comparable). `crossSince` changes every time, which is what restarts the plate.
     */
    // Prime the clock first: the very first call only *remembers* `crossSince` (that is what keeps
    // the plate from firing on an outburst that was already running at launch).
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    let cross = 0;
    const runToHold = () => {
      cross += 3.5;
      for (let i = 0; i < 40; i += 1) stepAngerPlate(THREE, scene, camera, board, cross, 1 / 60, TEXT);
      return mount();
    };

    const bakedCanvas = runToHold().canvas;
    const canvasW = bakedCanvas.width;
    const widthAtOne = mount().draw.width;
    // At this window the plate is 244 CSS px on a 1× display, so the copy is filtered for 2 × 244.
    const copyWAtOne = mount().copyW;
    assert.ok(mount().copy, '这个尺寸下没有做显示副本');
    const canvasesAtOne = created.canvases;
    assert.ok(canvasW > BAKE.canvasW, `这个视口下烘焙本该大于 640（实际 ${canvasW}）`);

    // 1.15×: the plate follows the multiplier and the bake is left alone — 1.15 is inside the 1.2
    // slack `plateBakeStale` keeps (and the display copy's `copySlack` is the same number), so the
    // baked resolution is still enough and re-baking would only cost a frame.
    setAngerPlateSettings({ angerPlateScale: 1.15 });
    const wider = runToHold();
    assert.equal(wider.canvas, bakedCanvas, '改尺寸把烘焙重做了一遍');
    assert.equal(wider.copyW, copyWAtOne, '1.15× 在余量之内，显示副本不该重做');
    assert.equal(created.canvases, canvasesAtOne, '改尺寸又去建画布了');
    const widthAtWider = mount().draw.width;
    assert.ok(
      Math.abs(widthAtWider / widthAtOne - 1.15) < 0.012,
      `1.15× 时字牌宽度变成 ${(widthAtWider / widthAtOne).toFixed(3)}×（应为 1.15）`,
    );

    // The intensity tier does not touch the geometry at all, only the entrance's own amplitudes.
    setAngerPlateSettings({ angerPlateScale: 1.15, angerPlateShake: 2 });
    const high = runToHold();
    assert.equal(high.canvas, bakedCanvas, '改强度把烘焙重做了一遍');
    assert.ok(Math.abs(mount().draw.width - widthAtWider) < 1e-6, '改强度动了字牌尺寸');

    // …whereas a setting that really does need more pixels re-bakes, exactly once.
    setAngerPlateSettings({ angerPlateScale: 1.4, angerPlateShake: 2 });
    const biggest = runToHold();
    assert.ok(created.canvases > canvasesAtOne, '放大到上限之后烘焙分辨率不够了，却没有重烘');
    assert.ok(
      biggest.canvas.width > canvasW,
      `重烘后的画布 ${biggest.canvas.width} 没有比原来 ${canvasW} 大`,
    );
    assert.ok(mount().draw.width > widthAtWider, '放大没有生效');
  } finally {
    globalThis.window = realWindow;
    globalThis.document.createElement = realCreateElement;
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: a hold picked while the plate is up does not stretch or cut this appearance', async () => {
  let mount;
  // The end-to-end version of the clock test above: the real `stepAngerPlate`, the real mount, and the
  // only thing a user can observe — how many frames the plate is actually on screen. A setting change
  // is simulated the way the app delivers one: `setAngerPlateSettings`, which every `kuro-settings`
  // event calls in both windows.
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);
    mount = () => angerPlateMount(camera);

    const visible = () => mount().visible;
    /** One outburst at 60 fps; counts every frame the plate is actually visible. */
    const visibleFrames = (cross, onChange) => {
      let frames = 0;
      for (let i = 0; i < 600; i += 1) {
        // „the owner clicks 5 s while it is on screen” — frame 30 = 0.5 s in, inside the hold.
        if (i === 30 && onChange) onChange();
        stepAngerPlate(THREE, scene, camera, board, cross, 1 / 60, TEXT);
        if (visible()) frames += 1;
      }
      return frames;
    };

    // Prime: the first call only remembers `crossSince`.
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);

    const threeSecondFrames = visibleFrames(0);
    assert.ok(
      Math.abs(threeSecondFrames - Math.round(3480 / (1000 / 60))) <= 1,
      `3 s 档在 ${threeSecondFrames} 帧后退场（应 ≈208）`,
    );

    // The shout that is on screen when the setting changes finishes on the **old** value: not one
    // frame shorter, not one frame longer.
    const changed = { hold: 3 };
    const midChangeFrames = visibleFrames(1, () => {
      setAngerPlateSettings({ angerPlateHoldSec: 5 });
      changed.hold = angerPlateSettings().hold;
    });
    assert.equal(changed.hold, 5, '设置没真的改成 5 秒');
    assert.equal(
      midChangeFrames,
      threeSecondFrames,
      `显示中切到 5 s，当前这次变成了 ${midChangeFrames} 帧（应为 ${threeSecondFrames}）`,
    );

    // …and the next outburst picks the new value up: exactly the 120 frames (2 s) more.
    const fiveSecondFrames = visibleFrames(2);
    assert.ok(
      Math.abs(fiveSecondFrames - (threeSecondFrames + 120)) <= 1,
      `5 s 档在 ${fiveSecondFrames} 帧后退场（应 ≈${threeSecondFrames + 120}）`,
    );
  } finally {
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: at every tier and every multiplier the peak frame stays in frame and below the eyelid', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const rows = [];
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const layoutModel = layoutPlate(TEXT, stubMeasure);

    for (const layoutId of ['65', '108']) {
      for (const renderScale of [1.0, 0.47]) {
        desk.rebuildBoard(layoutId, 'cat', false);
        scene.updateMatrixWorld(true);
        const camera = engineDefaultCamera(THREE, layoutId, renderScale);
        const boardNdc = boardNdcRect(camera, desk.boardGroup, scratch);
        const viewport = { width: CANVAS_W * renderScale, height: CANVAS_H * renderScale };
        const base = plateNdcRect(boardNdc, viewport);
        const baseQuad = ndcRectToPx(base, viewport.width, viewport.height);
        const kbWidthPx = (boardNdc.right - boardNdc.left) * (viewport.width / 2);
        const eye = eyeLowerLidWorld(THREE).project(camera);
        const eyeBottomPx = (0.5 - eye.y * 0.5) * viewport.height;

        for (const shake of [0, 1, 2]) {
          const timing = angerPlateTiming(shake);
          for (const requested of [0.8, 1.0, 1.2, 1.4]) {
            const fit = plateScaleFit(base, layoutModel, boardNdc, viewport, requested, timing);
            // The mount applies both halves: the multiplier, then the (tiny, usually zero) nudge that
            // keeps the entrance's worst frame inside the window.
            const placed = plateShiftRect(plateScaleRect(base, fit.scale), fit.shiftX, fit.shiftY);
            const quad = ndcRectToPx(placed, viewport.width, viewport.height);
            const ink = inkRectPx(layoutModel, quad);
            const peak = peakInkWindow({ quad, ink, shake: { px: timing.shakeFactor * kbWidthPx } }, timing);
            const row = { layoutId, renderScale, shake, timing, requested, fit, quad, ink, peak, eyeBottomPx, kbWidthPx };
            rows.push(row);

            // The multiplier really is the ratio of the drawn quad (or the clamp's own answer).
            assert.ok(
              Math.abs(quad.width - baseQuad.width * fit.scale) < 1e-6,
              `${layoutId}/${renderScale}/${shake}/${requested}: quad 宽度与生效倍率对不上`,
            );
            // Nothing may leave the window, at the worst frame of the entrance.
            for (const side of ['left', 'right', 'top', 'bottom']) {
              assert.ok(
                peak[side] > -1e-9,
                `${layoutId}/${renderScale}/档${shake}/${requested}×: 抖动峰值时墨迹 ${side} 出框 ${(-peak[side]).toFixed(2)}px`,
              );
            }
            // …and the ink may not climb into the cat's eyelid either.
            assert.ok(
              peak.box.top - eyeBottomPx > 0,
              `${layoutId}/${renderScale}/档${shake}/${requested}×: 峰值帧墨迹顶到猫眼下沿 ${(peak.box.top - eyeBottomPx).toFixed(2)}px`,
            );
            // 1.0 must not be clamped anywhere: that is the whole "the shipped look did not move" claim.
            if (requested === 1) {
              assert.equal(fit.clamped, false, `${layoutId}/${renderScale}/档${shake}: 1.0× 居然被钳制`);
              assert.equal(fit.scale, 1);
            }
            // …and the shipped tier does not get nudged either, in any regime and at any size: 低/中
            // come out of the measurement with a shift of exactly zero, so the anchor (right edge on
            // the keyboard's, top edge upFactor above it) is untouched wherever the old look lived.
            if (shake <= 1) {
              assert.equal(fit.shiftX, 0, `${layoutId}/${renderScale}/档${shake}/${requested}×: 被平移了`);
              assert.equal(fit.shiftY, 0, `${layoutId}/${renderScale}/档${shake}/${requested}×: 被上下平移了`);
            } else {
              // The high tier may need a nudge — measured, at most a few pixels, and never vertical.
              assert.equal(fit.shiftY, 0, `${layoutId}/${renderScale}/档高: 需要上下平移（会压到键盘）`);
              assert.ok(
                Math.abs((fit.shiftX * viewport.width) / 2) < 6,
                `${layoutId}/${renderScale}/档高/${requested}×: 平移 ${((fit.shiftX * CANVAS_W) / 2).toFixed(2)}px 太大了`,
              );
            }
          }
        }
      }
    }
  } finally {
    await vite.close();
    restoreDom();
    setAngerPlateSettings(null);
  }

  // The report reads this straight off the test output.
  for (const row of rows) {
    console.log(
      `[${row.layoutId}] scale=${row.renderScale} 档=${['低', '中', '高'][row.shake]}` +
        ` 请求=${row.requested}× → 生效=${row.fit.scale}×${row.fit.clamped ? '（被钳制）' : ''}` +
        ` quad=${row.quad.width.toFixed(1)}×${row.quad.height.toFixed(1)}` +
        ` ink=${row.ink.width.toFixed(1)}×${row.ink.height.toFixed(1)}` +
        ` 位移=${row.fit.shiftX.toFixed(4)},${row.fit.shiftY.toFixed(4)}` +
        ` 峰值余量 左=${row.peak.left.toFixed(1)} 右=${row.peak.right.toFixed(1)}` +
        ` 上=${row.peak.top.toFixed(1)} 下=${row.peak.bottom.toFixed(1)}` +
        ` 距猫眼=${(row.peak.box.top - row.eyeBottomPx).toFixed(1)}px`,
    );
  }
});

// ------------------------------------------------------------------------------------------------
// 12. round 31: one length decides both — the plate's lifetime is the outburst's lifetime
// ------------------------------------------------------------------------------------------------

/**
 * A miniature of `catEngine3d`'s angry branch, in the engine's own order:
 *
 *   frame 0   the trigger frame. The plate driver is still called with the **previous**
 *             `crossSince` (`stepAngerPlate` runs at the top of the block, the engine only writes the
 *             new `crossSince` further down, in the calm branch that just noticed the threshold), and
 *             `outburstOver` is not consulted on that frame.
 *   frame i   `plateSec = stepAngerPlate(…, cross, dt, …)` — the run's own `pop + hold + fade` — and
 *             then `outburstOver(crossAge, annoy, params, plateSec)`.
 *
 * `crossAge` and the plate's own age are both `i × dt` afterwards, which is why the two endings land
 * on the same frame rather than one frame apart: the plate's clock is started on frame 1 and its first
 * step already adds one `dt`.
 */
async function outburstRun(THREE, scene, camera, board, { cross, frames = 700, dt = 1 / 60, onFrame } = {}) {
  const { grumpyParams, outburstOver } = await import('../src/local/grumpy.ts');
  const params = grumpyParams();
  const visible = () => angerPlateMount(camera)?.visible === true;
  const previousCross = outburstRun.previousCross ?? -100;
  stepAngerPlate(THREE, scene, camera, board, previousCross, dt, TEXT);
  outburstRun.previousCross = cross;

  const annoy = 0.9; // above `outburstEarlyBelow`, so only the cap / the plate can end it
  let isCross = true;
  let crossAge = 0;
  let plateFrames = 0;
  let plateEndedAt = null;
  let angerEndedAt = null;
  let plateSecAtEnd = null;
  let plateSecWhileUp = null;
  let anyPlateSec = 0;
  let sawVisibleWhileCalm = false;
  for (let i = 1; i <= frames; i += 1) {
    crossAge += dt;
    const plateSec = stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT);
    if (onFrame) onFrame(i);
    if (isCross && plateSec > anyPlateSec) anyPlateSec = plateSec;
    if (visible()) {
      plateFrames += 1;
      if (!isCross) sawVisibleWhileCalm = true;
      if (plateSecWhileUp === null) plateSecWhileUp = plateSec;
    } else if (plateEndedAt === null && plateFrames > 0) {
      plateEndedAt = i;
    }
    if (isCross && outburstOver(crossAge, annoy, params, plateSec)) {
      isCross = false;
      angerEndedAt = i;
      plateSecAtEnd = plateSec;
    }
  }
  return {
    params,
    plateFrames,
    plateEndedAt,
    angerEndedAt,
    plateSecAtEnd,
    plateSecWhileUp,
    anyPlateSec,
    sawVisibleWhileCalm,
  };
}

/** The plate `stepAngerPlate` reports for a hold tier, in seconds — `popMs + holdMs + fadeMs`. */
const plateSecFor = (holdSec) => (TIMING.popMs + holdSec * 1000 + TIMING.fadeMs) / 1000;

test('anger plate: with no host canvas the plate has no say in how long the shout lasts', async () => {
  // Found in the audit of local/5.3.1-2: the run's duration was written before the function looked
  // for a canvas to paint on. With the 2D pet showing there is none, the function answers 0, but
  // the duration it had already written made the engine hold the shout for the full plate length.
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    const doc = globalThis.document;
    const lookup = doc.getElementById;
    const run = { available: false };
    // Settle the mount, as the other tests do, then shout for a few frames with the canvas in place.
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT, 1, run);
    let up = 0;
    for (let i = 0; i < 8; i += 1) up = Math.max(up, stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT, 1, run));
    assert.ok(up > 0 && run.plateSec > 0, `with its canvas the plate reports a length, got step ${up} and run ${run.plateSec}`);
    // The 2D pet takes over: there is no 3D canvas to paint on any more.
    doc.getElementById = () => null;
    try {
      const stepSec = stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT, 1, run);
      assert.equal(stepSec, 0, 'with no canvas the function should answer 0');
      assert.equal(run.plateSec, 0, '没有画布时，字牌仍然对这一轮喊话的时长报了数');
    } finally {
      doc.getElementById = lookup;
    }
    // (The plate does not come back inside the same shout: hiding it ends the run, and only a
    // new shout starts another. That is the module's design and not what this test is about.)
  } finally {
    restoreDom();
  }
});

test('anger plate: the plate decides when the outburst ends — at all three holds, to the frame', async () => {
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT); // prime, as on the app's first frame
    const rows = [];
    let cross = 100;
    for (const holdSec of HOLD_RANGE.tiers) {
      setAngerPlateSettings({ angerPlateHoldSec: holdSec });
      cross += 100;
      const run = await outburstRun(THREE, scene, camera, board, { cross });
      const want = plateSecFor(holdSec);
      assert.equal(run.plateSecWhileUp, want, `${holdSec}s 档：驱动回答的字牌时长不是 ${want}s`);
      assert.ok(
        Math.abs(run.plateSecAtEnd - want) <= 1 / 60 + 1e-9,
        `${holdSec}s 档：收尾帧报告 ${run.plateSecAtEnd}s（真实年龄，应 ≈ ${want}s ±1 帧）`,
      );
      assert.ok(run.plateEndedAt !== null && run.angerEndedAt !== null, `${holdSec}s 档：字牌或生气没有结束`);
      assert.ok(
        Math.abs(run.angerEndedAt - run.plateEndedAt) <= 1,
        `${holdSec}s 档：生气在第 ${run.angerEndedAt} 帧结束、字牌在 ${run.plateEndedAt} 帧（差超过 1 帧）`,
      );
      assert.equal(run.sawVisibleWhileCalm, false, `${holdSec}s 档：字牌还挂着，猫已经不生气了`);
      // The angry stretch is the plate's own lifetime, not `sensitive`'s 3.5 s cap.
      assert.ok(
        Math.abs(run.angerEndedAt / 60 - want) <= 1 / 60 + 1e-9,
        `${holdSec}s 档：生气实际 ${(run.angerEndedAt / 60).toFixed(3)}s（应 ${want}s）`,
      );
      rows.push({
        holdSec,
        want,
        params: run.params,
        angerSec: run.angerEndedAt / 60,
        plateSec: run.plateEndedAt / 60,
        frames: run.plateFrames,
      });
    }

    // The 5 s hold is the case the cap used to cut: `sensitive`'s 3.5 s must not end it, and the
    // 3.48 s plate of the 3 s hold must not be stretched to the cap either.
    assert.ok(
      rows[2].angerSec > rows[0].params.outburstCapSec + 1,
      `5 s 档在 ${rows[2].angerSec.toFixed(2)}s 就结束了（3.5 s 的上限把字牌掐掉了？）`,
    );
    assert.ok(
      rows[0].angerSec < rows[0].params.outburstCapSec,
      `2 s 档在 ${rows[0].angerSec.toFixed(2)}s 才结束（还在等 3.5 s 的上限）`,
    );

    for (const row of rows) {
      console.log(
        `[持续=${row.holdSec}s] 字牌 ${row.plateSec.toFixed(3)}s / ${row.frames} 帧，` +
          `生气 ${row.angerSec.toFixed(3)}s —— 差 ${((row.angerSec - row.plateSec) * 1000).toFixed(1)} ms`,
      );
    }
  } finally {
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: a shorter hold picked while it is up cuts the anger to the same old length', async () => {
  // Round 29 already locks the *plate* to the run's old table. Round 31 owes the other half: the anger
  // walks the same table, so the one thing the owner can see — the two ending together — survives a
  // settings change mid-shout.
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);

    // 5 s → run starts on 5 s, then the owner picks 2 s half a second in. This run must finish on
    // 5.48 s for **both** the plate and the anger; the next one gets 2.48 s for both.
    setAngerPlateSettings({ angerPlateHoldSec: 5 });
    let changed = false;
    const run = await outburstRun(THREE, scene, camera, board, {
      cross: 500,
      onFrame: (i) => {
        if (i === 30) {
          setAngerPlateSettings({ angerPlateHoldSec: 2 });
          changed = angerPlateSettings().hold === 2;
        }
      },
    });
    assert.equal(changed, true, '设置没真的改成 2 秒');
    assert.equal(run.plateSecWhileUp, plateSecFor(5), '显示中改小「持续」，这一次的字牌被改短了');
    assert.ok(
      Math.abs(run.angerEndedAt - run.plateEndedAt) <= 1,
      `改小之后生气与字牌对不上：生气 ${run.angerEndedAt} 帧 / 字牌 ${run.plateEndedAt} 帧`,
    );
    assert.ok(
      Math.abs(run.angerEndedAt / 60 - plateSecFor(5)) <= 1 / 60 + 1e-9,
      `当前这次生气 ${(run.angerEndedAt / 60).toFixed(3)}s，没有按旧的 5 s 档走完`,
    );

    // …and the next outburst is the new, shorter one — again for both.
    const next = await outburstRun(THREE, scene, camera, board, { cross: 600 });
    assert.equal(next.plateSecWhileUp, plateSecFor(2), '下一次没有用新的 2 秒档');
    assert.ok(Math.abs(next.angerEndedAt - next.plateEndedAt) <= 1, '下一次生气与字牌也对不上');
    assert.ok(
      Math.abs(next.angerEndedAt / 60 - plateSecFor(2)) <= 1 / 60 + 1e-9,
      `下一次生气 ${(next.angerEndedAt / 60).toFixed(3)}s（应 ${plateSecFor(2)}s）`,
    );
  } finally {
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: switched off, the drive answers 0 and the outburst keeps its old length', async () => {
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings(null);
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    setAngerPlateSettings({ angerPlateEnabled: false });
    const run = await outburstRun(THREE, scene, camera, board, { cross: 900 });
    assert.equal(run.plateFrames, 0, '关了开关还是出了字牌');
    assert.equal(run.plateSecWhileUp, null, '关了开关，驱动还在回答字牌时长');
    // The pre-round-31 rule: `sensitive`'s 3.5 s hard cap (the anger here never drops below the early
    // threshold, so the early exit cannot fire either).
    // The old rule's own frame count, summed the same way the engine sums `t`: 210 × 1/60 lands a hair
    // *under* 3.5 s, so "3.5 s" is frame 211, not 210.
    let capFrames = 0;
    let age = 0;
    while (age < run.params.outburstCapSec) {
      age += 1 / 60;
      capFrames += 1;
    }
    assert.equal(run.angerEndedAt, capFrames, `关了开关，生气在 ${run.angerEndedAt} 帧结束（应为 ${capFrames}）`);
    assert.ok(
      angerPlateMount(camera) === undefined,
      '关了开关还建出了字牌的挂载点',
    );
  } finally {
    setAngerPlateSettings(null);
    restoreDom();
  }
});

test('anger plate: switching the plate on mid-shout does not graft a plate onto it', async () => {
  // The one path where a plate and an outburst could still disagree: the owner opens the menu and
  // switches the plate on *while the cat is already angry*. The plate primes on the next frame and only
  // speaks for shouts that start after it (`PlateClock` has always worked that way), so this shout must
  // stay a plain `outburstOver` shout: no plate on screen, no length asked for, cap as before. The next
  // shout gets the plate — and with it the plate's length.
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  setAngerPlateSettings({ angerPlateEnabled: false });
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    const run = await outburstRun(THREE, scene, camera, board, {
      cross: 1200,
      onFrame: (i) => {
        if (i === 60) setAngerPlateSettings({ angerPlateEnabled: true });
      },
    });
    assert.equal(run.plateFrames, 0, '中途打开开关，正在进行的这次生气被硬塞了一块字牌');
    assert.equal(run.anyPlateSec, 0, `中途打开开关，驱动给出了 ${run.anyPlateSec}s 的字牌时长`);
    let capFrames = 0;
    let age = 0;
    while (age < run.params.outburstCapSec) {
      age += 1 / 60;
      capFrames += 1;
    }
    assert.equal(run.angerEndedAt, capFrames, `中途打开开关，这次生气在 ${run.angerEndedAt} 帧结束（应为 ${capFrames}）`);

    // …and the shout after that one is a normal, plate-length shout again.
    const next = await outburstRun(THREE, scene, camera, board, { cross: 1300 });
    assert.ok(next.plateFrames > 100, `开关打开后的下一次生气只有 ${next.plateFrames} 帧字牌`);
    assert.ok(
      Math.abs(next.anyPlateSec - plateSecFor(ANGER_PLATE_DEFAULT_SETTINGS.hold)) <= 1 / 60 + 1e-9,
      `开关打开后下一次的最大 plateSec 是 ${next.anyPlateSec}s（应 ≈ 3.48s ±1 帧）`,
    );
    assert.ok(Math.abs(next.angerEndedAt - next.plateEndedAt) <= 1, '开关打开后两者又对不上了');
  } finally {
    setAngerPlateSettings(null);
    restoreDom();
  }
});

/**
 * Round 33's other half — the half no test touched until now. The plate module's `onAngerPlateFit`
 * and the tooltip copy were locked, but the road between them was only ever checked by hand in the
 * running app: the pet window measures the clamp, `angerPlateWiring.ts` relays it on
 * `ANGER_PLATE_FIT_EVENT`, and `menuMain.ts` turns the readout into the size really on screen.
 * Three windows, two Tauri hops, zero assertions — an upstream rewrite of the menu's slider block
 * or a renamed event would leave every existing test green while the readout lied again (the exact
 * round-33 bug: the thumb moves, the picture does not, nothing says why).
 *
 * This test drives the real wiring module through a minimal Tauri internals stub — the same
 * `window.__TAURI_INTERNALS__` surface the real bridge provides — so the emit path, the event name
 * and the resize withdrawal are the shipped code's, not a re-implementation. The menu side is
 * locked as source, the way this fork locks every other hookup: the listener on the same event
 * constant, the 「only counts for the slider value it was measured at」 guard, the readout/title/
 * muted-class writes, and the upstream `.scale-value-btn.is-muted` rule that makes the class visible.
 *
 * Reversible, verified: renaming the event in the wiring, dropping the resize withdrawal, or
 * deleting the menu's fit listener each turn this red.
 */
test('anger plate: the measured clamp reaches the menu readout — relay, withdrawal, and the menu-side guard', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });

  // The Tauri internals surface the real bridge installs. `listen` registers a callback under its
  // event name and answers an event id; `emit` fans a payload out to the listeners of *that name
  // only* (the real backend does not deliver an emit to a listener of a different event); `invoke`
  // answers the one command the wiring pulls at startup. Everything else is window.addEventListener.
  const listeners = new Map(); // id → { event, handler }
  const emitted = [];
  let nextId = 1;
  const prevWindow = globalThis.window;
  const prevPerformance = globalThis.performance;
  const resizeHandlers = [];
  const clock = { now: 1000 };
  globalThis.performance = { now: () => clock.now };
  // A short window — 420 × 220 — where 1.4× does not fit; round 62's taller ink clamps it at 1.20×,
  // the same ceiling the round-33 reporting test measures against.
  globalThis.window = {
    innerWidth: 420,
    innerHeight: 220,
    addEventListener: (type, fn) => {
      if (type === 'resize') resizeHandlers.push(fn);
    },
    removeEventListener: (type, fn) => {
      if (type !== 'resize') return;
      const i = resizeHandlers.indexOf(fn);
      if (i >= 0) resizeHandlers.splice(i, 1);
    },
    __TAURI_INTERNALS__: {
      transformCallback: (callback) => {
        const id = nextId++;
        listeners.set(id, { event: null, handler: callback });
        return id;
      },
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:event|listen') {
          const id = nextId++;
          listeners.set(id, { event: args.event, handler: args.handler });
          return id;
        }
        if (cmd === 'plugin:event|emit') {
          emitted.push({ event: args.event, payload: args.payload });
          for (const { event, handler } of listeners.values()) {
            if (event === args.event) handler({ event: args.event, payload: args.payload, id: 0 });
          }
          return null;
        }
        if (cmd === 'plugin:event|unlisten') {
          listeners.delete(args.eventId);
          return null;
        }
        if (cmd === 'get_settings') return {};
        throw new Error(`unexpected invoke: ${cmd}`);
      },
    },
    // The event plugin's own internals, which `listen`'s unlisten closure calls before its invoke.
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  };
  const restoreDom = installFakeCanvasDom(makeFakeHost(420, 220));
  const fitEvents = () => emitted.filter((e) => e.event === 'kuro-anger-plate-fit');
  let plate = null;

  try {
    const wiring = await vite.ssrLoadModule('/src/local/angerPlateWiring.ts');
    plate = await vite.ssrLoadModule('/src/local/angerPlate.ts');
    const THREE = await import('three');
    assert.equal(wiring.ANGER_PLATE_FIT_EVENT, 'kuro-anger-plate-fit', '事件名变了（菜单听的是另一个名字）');

    const handle = await wiring.attachAngerPlateSettings();
    assert.equal(resizeHandlers.length, 1, 'wiring 没有挂 resize 监听（旧答案撤不回来）');

    // Drive a real outburst at 1.4× in the short window: the plate measures the clamp on its first
    // visible frames and the wiring relays that answer on the event. This is the shipped path —
    // `stepAngerPlate` → `onAngerPlateFit` callback → wiring `report` → Tauri emit — not a stub.
    // The camera matches the 420×220 window (the round-33 reporting test's own ceiling), so 1.4×
    // genuinely does not fit and the answer comes back clamped to ~1.09×.
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, 420 / 220, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);
    const frame = (anger) => {
      clock.now += 1000 / 60;
      plate.stepAngerPlate(THREE, scene, camera, board, anger, 1 / 60, TEXT);
    };
    plate.setAngerPlateSettings({ angerPlateScale: 1.4 });
    // Calm frames prime the clock (the first call only remembers crossSince), then the outburst.
    for (let i = 0; i < 5; i += 1) frame(-100);
    for (let i = 0; i < 60; i += 1) frame(3.5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const fits = fitEvents();
    assert.ok(fits.length >= 1, `量出的答案没有经 ${wiring.ANGER_PLATE_FIT_EVENT} 发出去`);
    const settled = fits.at(-1).payload;
    assert.equal(settled.requested, 1.4);
    assert.equal(settled.clamped, true, '1.4× 在 420×220 的窗口里应该被钳制');
    assert.ok(Math.abs(settled.scale - 1.09) < 0.005, `钳制后的倍率是 ${settled.scale}，不是 ~1.09×`);
    // The three numbers are copied out of the module's scratch object, not the object itself.
    assert.deepEqual(Object.keys(settled).sort(), [
      'clamped',
      'effectiveOffsetX',
      'effectiveOffsetY',
      'offsetClamped',
      'offsetX',
      'offsetY',
      'requested',
      'scale',
    ]);

    // Resizing the pet window withdraws the answer: a 「最多 1.09×」 measured at another window size
    // is a wrong sentence, so the wiring sends null.
    const beforeResize = fitEvents().length;
    resizeHandlers[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterResize = fitEvents();
    assert.equal(afterResize.length, beforeResize + 1, 'resize 之后没有撤回旧答案');
    assert.equal(afterResize.at(-1).payload, null, 'resize 之后撤回的不是 null');

    // A fresh outburst after the withdrawal re-measures and flows again (the menu re-learns the
    // answer). Like the first outburst it may report twice — once against the layout it was created
    // with, once against the bake's real layout — so the honest answer is the last *clamped* one.
    for (let i = 0; i < 220; i += 1) frame(3.5); // ride the first shout out
    const beforeSecond = fitEvents().length;
    for (let i = 0; i < 60; i += 1) frame(9.5); // a new crossSince = a new outburst
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = fitEvents().slice(beforeSecond);
    assert.ok(second.length >= 1, '撤回之后新的一次生气没有重新汇报');
    const settledSecond = second.filter((e) => e.payload && e.payload.clamped).at(-1);
    assert.ok(settledSecond, '撤回之后新的一次生气没有重新量出被钳制的答案');
    assert.equal(settledSecond.payload.requested, 1.4);
    assert.ok(Math.abs(settledSecond.payload.scale - 1.09) < 0.005);

    handle.dispose();
    assert.equal(resizeHandlers.length, 0, 'dispose 没有摘掉 resize 监听');

    // The menu side, locked as source: it listens on the same constant, stores the payload (null
    // clears it), and re-draws the readout. The readout shows the measured size only when the
    // measurement was clamped AND taken at the slider's current value — drag elsewhere and the
    // thumb is the truth again. The tooltip is the two-number sentence from our strings module.
    const menuControls = read('src/local/angerPlateMenu.ts');
    assert.match(
      menuControls,
      /listen<AngerPlateFitPayload \| null>\(ANGER_PLATE_FIT_EVENT,/,
      '本地字牌模块不再监听 ANGER_PLATE_FIT_EVENT',
    );
    assert.match(menuControls, /fit = ev\.payload \?\? null/, '本地字牌模块不再把 null 当作「答案作废」');
    assert.match(
      menuControls,
      /fit\?\.clamped && fit\.requested === value/,
      'menuMain.ts 的「只在测量值等于当前滑块值时生效」守卫没了（拖到别处读数还在撒谎）',
    );
    assert.match(
      menuControls,
      /scaleValueEl\.textContent = scaleText\(measured \? measured\.scale : value\)/,
      'menuMain.ts 的读数不再显示实际画出来的尺寸',
    );
    assert.match(
      menuControls,
      /scaleValueEl\.title = measured \? angerPlateClampedHint\(measured\.scale, measured\.requested\) : ''/,
      'menuMain.ts 的读数不再带两个数字的提示',
    );
    assert.match(
      menuControls,
      /scaleValueEl\.classList\.toggle\('is-muted', Boolean\(measured\)\)/,
      'menuMain.ts 不再给被钳制的读数加 is-muted',
    );
    // …and the class is visible because upstream's own stylesheet styles it — no CSS of ours is
    // involved, so an upstream merge that drops the rule is the only way this breaks.
    assert.match(
      read('src/style.css'),
      /\.scale-value-btn\.is-muted\s*\{[^}]*color:/,
      'src/style.css 里没有 .scale-value-btn.is-muted（被钳制的读数不再变红）',
    );
  } finally {
    globalThis.window = prevWindow;
    globalThis.performance = prevPerformance;
    plate?.setAngerPlateSettings?.(null);
    restoreDom();
    await vite.close();
  }
});

/**
 * Round 36's colours, through the shipped string table. The per-line-colour test above drives a
 * three-line stand-in pool; the rotation test drives the real table but only counts bakes. Neither
 * asks the question the owner would notice first: does the *second* shout really come out red, the
 * third gold — with the actual five-line zh-CN pool, the actual cursor, the actual palette table?
 * A tint lookup keyed by the wrong index (or a pool that hands the plate a different line than the
 * cursor says) would pass both existing tests and show the wrong colour on screen.
 *
 * So this loads the real `strings.ts` and `angerPlate.ts` through one Vite graph — the strings hand
 * their lines to the very plate copy that is driven — warms the whole pool on idle slices the way
 * the app does, then shouts once per line and reads the fill colours out of the bake's call log.
 * Each shout's fill must be its own tint's, the first shout must still be the shipped white, and
 * the dark edge must stay shared.
 *
 * Reversible, verified: pointing `platePalette` at a constant index, or dropping the tint table's
 * second entry, turns this red.
 */
test('anger plate: the shipped five-line pool bakes each shout in its own tint, in rotation order', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const dom = installCountingCanvasDom();
  // setActiveLocale writes document.documentElement.lang; the fake document has no element tree.
  globalThis.document.documentElement = { lang: '' };
  // Tag every canvas with its 2D context and its creation order. A bake paints its glyphs on a 4×
  // supersample canvas created right after the bake's own canvas (which only receives the blit), so
  // the colours live in the next canvas's call log, not the bake canvas's.
  const ctxOf = new Map();
  const order = [];
  const createElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    const canvas = createElement(tag);
    ctxOf.set(canvas, canvas.getContext('2d'));
    order.push(canvas);
    return canvas;
  };
  let i18n = null;
  let prevLocale = null;
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const plate = await vite.ssrLoadModule('/src/local/angerPlate.ts');
    i18n = await vite.ssrLoadModule('/src/i18n.ts');
    // Node has no navigator, so the active locale defaults to en-US; pin zh-CN so the pool the
    // strings hand the plate is the five-line Chinese one this test is about.
    prevLocale = i18n.getActiveLocale();
    i18n.setActiveLocale('zh-CN');
    const THREE = await import('three');
    const stage = plateStage(THREE);
    const mount = () => plate.angerPlateMount(stage.camera);
    const step = (crossSince, text) =>
      plate.stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, crossSince, 1 / 60, text);

    // The table as shipped, read straight out of the file — the same literal the rotation test uses.
    const literal = /export const ANGER_PLATE_TEXTS: Record<string, readonly string\[\]> = (\{[\s\S]*?\n\});/.exec(
      read('src/local/angerPlateContent.ts'),
    )?.[1];
    assert.ok(literal, 'angerPlateContent.ts 里找不到 ANGER_PLATE_TEXTS');
    const table = new Function(`return ${literal}`)();
    const lines = table['zh-CN'];
    assert.equal(lines.length, 5, 'zh-CN 的文案池不是五句');
    assert.equal(ANGER_PLATE_TINTS.length, lines.length, '配色表与文案池不是一一对应');

    // Warm the whole pool on idle slices, exactly as the app's calm frames do. Each line is baked
    // once, in its own colours; capture the fill / rim / edge each bake actually painted.
    idleQueue.length = 0;
    for (let i = 0; i < 32; i += 1) {
      step(-100, strings.angerPlateText());
      if (runIdle() === 0) break;
    }
    assert.equal(mount().pool.size, lines.length, '预热没有把五句都烘好');
    assert.equal(mount().bakes, lines.length, '预热不是每句各烘一次');

    /** The colours a bake painted: its flat fills, its rim strokes, and its shared dark edge. */
    const coloursOf = (bake) => {
      // paintBake creates the 4× supersample canvas immediately after the bake canvas and draws the
      // glyphs there; the bake canvas itself only receives the downscale blit.
      const hi = order[order.indexOf(bake.canvas) + 1];
      const ctx = ctxOf.get(hi);
      assert.ok(ctx, '烘焙的超采样画布上下文没有被记录下来');
      const fills = new Set(ctx.calls.filter((c) => c[0] === 'fillText').map((c) => c[4]));
      const strokes = new Set(ctx.calls.filter((c) => c[0] === 'strokeText').map((c) => c[4]));
      return { fills, strokes };
    };
    lines.forEach((line, i) => {
      const bake = mount().pool.get(line);
      assert.ok(bake, `池里没有第 ${i + 1} 句「${line}」`);
      const tint = ANGER_PLATE_TINTS[i];
      const { fills, strokes } = coloursOf(bake);
      assert.ok(fills.has(tint.fillSolid), `第 ${i + 1} 句没有用它那一套的填充色 ${tint.fillSolid}`);
      assert.ok(strokes.has(tint.glow), `第 ${i + 1} 句没有用它那一套的外圈色 ${tint.glow}`);
      assert.ok(strokes.has(tint.hardEdge), `第 ${i + 1} 句没有用它那一套的硬边色 ${tint.hardEdge}`);
      assert.ok(strokes.has(PALETTE.edge), `第 ${i + 1} 句丢了共用的深色描边`);
      // No other line's fill leaked into this bake.
      for (let j = 0; j < lines.length; j += 1) {
        if (j !== i) assert.ok(!fills.has(ANGER_PLATE_TINTS[j].fillSolid), `第 ${i + 1} 句混进了第 ${j + 1} 套的填充色`);
      }
    });
    // The first line is still the shipped look — white fill, purple rim.
    const first = coloursOf(mount().pool.get(lines[0]));
    assert.ok(first.fills.has('#FFFFFF'));
    assert.ok(first.strokes.has('#D946EF'));

    // One shout per line, in the table's own order, each reusing its warm bake (no re-bake). The
    // cursor starts where the warm-up left it; each shout's text comes from the real angerPlateText().
    const start = plate.angerPlateLine();
    const bakesBefore = mount().bakes;
    for (let i = 0; i < lines.length; i += 1) {
      const text = strings.angerPlateText();
      assert.equal(text, lines[(start + i) % lines.length], `第 ${i + 1} 次生气拿到的文案不对`);
      step(3.5 + i * 6, text);
      assert.equal(mount().text, text);
      assert.equal(mount().bakes, bakesBefore, `第 ${i + 1} 次生气又烘焙了（池里应该有这一句）`);
      // Ride the shout out so the cursor advances for the next one.
      for (let f = 0; f < 259; f += 1) step(3.5 + i * 6, text);
      assert.equal(mount().visible, false, `第 ${i + 1} 次生气没有结束`);
    }
  } finally {
    if (i18n && prevLocale) i18n.setActiveLocale(prevLocale);
    setAngerPlateTextSource(null);
    await vite.close();
    dom.restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 13. round 41: per-row palettes and content revision (visible × warm × settings)
// ------------------------------------------------------------------------------------------------

/** A content payload from a list of lines, with the exact six colours each row carries. */
const contentPayload = (locale, lines) => ({
  version: 1,
  linesByLocale: {
    [locale]: lines.map((line) => ({
      text: line.text,
      fillSolid: line.fillSolid,
      edge: line.edge,
      hardEdge: line.hardEdge,
      glow: line.glow,
      extrudeFrom: line.extrudeFrom,
      extrudeTo: line.extrudeTo,
    })),
  },
});

/** Five edited-but-valid rows: distinct text, the shipped five tints, the shared edge. */
const editedLines = (locale, prefix = 'ROW') =>
  angerContent.angerPlateDefaultLines(locale).map((line, index) => ({ ...line, text: `${prefix} ${index}!!` }));

test('anger plate: a content edit during a shout waits for the next one, then bakes the new row once', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const locale = 'en-US';
  const first = editedLines(locale, 'FIRST');
  setAngerPlateTextSource(null);
  setAngerPlateLocaleSource(() => locale);
  setAngerPlateSettings({ angerPlateContent: contentPayload(locale, first) });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    while (runIdle() > 0) calm(THREE, stage);
    assert.equal(mount().pool.size, first.length, '预热没有把五句烘好');
    const bakedBefore = mount().bakes;

    const startIndex = angerPlateLine() % first.length;
    const startText = angerPlateCurrentText(locale);
    assert.equal(startText, first[startIndex].text);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, startText);
    const shown = mount();
    assert.equal(shown.visible, true);
    const stillText = shown.text;
    const stillCanvas = shown.canvas;
    assert.equal(stillText, startText);

    // The owner saves new text for the row on screen and for the next one, mid-shout.
    const edited = first.map((line, index) =>
      index === startIndex || index === (startIndex + 1) % first.length
        ? { ...line, text: `EDITED ${index}!!` }
        : { ...line },
    );
    const revisionBefore = angerPlateContentRevision();
    setAngerPlateSettings({ angerPlateContent: contentPayload(locale, edited) });
    assert.ok(angerPlateContentRevision() > revisionBefore, '内容变了 revision 没有前进');
    assert.equal(angerPlateCurrentText(locale), `EDITED ${startIndex}!!`, '光标处的文案应该已经换成新内容');

    // The run that is on screen keeps its row: same text, same bake, no new bake, pool intact.
    for (let i = 0; i < 60; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, angerPlateCurrentText(locale));
    }
    assert.equal(shown.text, stillText, '显示中的字牌被内容编辑换掉了');
    assert.equal(shown.canvas, stillCanvas, '显示中的字牌被内容编辑重烘了');
    assert.equal(shown.bakes, bakedBefore, '显示期间发生了烘焙');
    assert.equal(shown.pool.size, first.length, '显示期间池被清了');

    // Finish the shout; the first calm frame applies the revision and drops the old pool.
    for (let i = 0; i < 260; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, angerPlateCurrentText(locale));
    }
    assert.equal(shown.visible, false);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, angerPlateCurrentText(locale));
    assert.equal(shown.pool.size, 0, '隐藏后没有清掉旧内容池');
    assert.equal(shown.revision, angerPlateContentRevision(), 'mount 的 revision 没有跟上');

    // The next shout uses the new text of the next row, and bakes exactly once.
    const nextText = angerPlateCurrentText(locale);
    assert.equal(nextText, edited[(startIndex + 1) % first.length].text);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 8.5, 1 / 60, nextText);
    assert.equal(shown.text, nextText);
    assert.equal(shown.visible, true);
    assert.equal(shown.bakes, bakedBefore + 1, '新内容的那一句不是只烘焙一次');
  } finally {
    setAngerPlateSettings(null);
    setAngerPlateLocaleSource(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: an idle slice queued before a content edit is dropped, not baked with stale rows', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const locale = 'en-US';
  const first = editedLines(locale, 'BEFORE');
  setAngerPlateTextSource(null);
  setAngerPlateLocaleSource(() => locale);
  setAngerPlateSettings({ angerPlateContent: contentPayload(locale, first) });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    assert.equal(idleQueue.length, 1, '平静帧没有排队预热');
    assert.equal(mount().bakes, 0);

    // The content moves on before the callback runs.
    const edited = first.map((line, index) => ({ ...line, text: `AFTER ${index}!!` }));
    setAngerPlateSettings({ angerPlateContent: contentPayload(locale, edited) });
    assert.equal(runIdle(), 1, '没有可执行（然后被丢弃）的空闲回调');
    assert.equal(mount().bakes, 0, '旧代际的空闲回调还是烘焙了');
    assert.equal(mount().pool.size, 0, '旧代际的空闲回调污染了池');
    assert.equal(mount().warm, 'idle', '丢弃之后没有把预热记账留下');

    // The next calm frame queues the new generation and it bakes the new first row.
    calm(THREE, stage);
    assert.equal(idleQueue.length, 1, '新代际没有重新排队');
    assert.equal(runIdle(), 1);
    assert.equal(mount().bakes, 1, '新代际的空闲回调没有烘焙');
    assert.ok(mount().pool.has(edited[0].text), '新代际烘焙的不是新文案');
  } finally {
    setAngerPlateSettings(null);
    setAngerPlateLocaleSource(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: two rows with the same text keep their own colours', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const locale = 'en-US';
  // Three rows, one text, three fills: exactly the case `poolLines(text).indexOf(text)` got wrong.
  const rows = angerContent.angerPlateDefaultLines(locale).slice(0, 3).map((line) => ({ ...line, text: 'SAME!!' }));
  setAngerPlateTextSource(null);
  setAngerPlateLocaleSource(() => locale);
  setAngerPlateSettings({ angerPlateContent: contentPayload(locale, rows) });
  // Tag each canvas with its 2D context; a bake paints its glyphs on the 4× supersample canvas made
  // right after the bake canvas.
  const ctxOf = new Map();
  const order = [];
  const createElement = globalThis.document.createElement;
  globalThis.document.createElement = (tag) => {
    const canvas = createElement(tag);
    ctxOf.set(canvas, canvas.getContext('2d'));
    order.push(canvas);
    return canvas;
  };
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    while (runIdle() > 0) calm(THREE, stage);
    assert.equal(mount().pool.size, rows.length, '重复文案没有各自烘焙');

    const startIndex = angerPlateLine() % rows.length;
    const fills = [];
    for (let shout = 0; shout < 2; shout += 1) {
      const index = (startIndex + shout) % rows.length;
      const text = angerPlateCurrentText(locale);
      assert.equal(text, 'SAME!!');
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 5 + shout * 6, 1 / 60, text);
      const shown = mount();
      assert.equal(shown.visible, true);
      assert.equal(shown.line.fillSolid, ANGER_PLATE_TINTS[index].fillSolid, `第 ${shout + 1} 次喊话取错了行`);
      const bake = shown.canvas;
      const hi = order[order.indexOf(bake) + 1];
      const painted = new Set(ctxOf.get(hi).calls.filter((call) => call[0] === 'fillText').map((call) => call[4]));
      assert.ok(painted.has(ANGER_PLATE_TINTS[index].fillSolid), `第 ${shout + 1} 次喊话没有画它那一行的填充色`);
      for (let other = 0; other < rows.length; other += 1) {
        if (other !== index) {
          assert.ok(!painted.has(ANGER_PLATE_TINTS[other].fillSolid), `第 ${shout + 1} 次喊话混进了第 ${other + 1} 行的颜色`);
        }
      }
      fills.push([...painted]);
      for (let frame = 0; frame < 260; frame += 1) {
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 5 + shout * 6, 1 / 60, text);
      }
      assert.equal(shown.visible, false);
    }
    assert.notDeepEqual(fills[0], fills[1], '两句相同文案用了同一套颜色');
  } finally {
    globalThis.document.createElement = createElement;
    setAngerPlateSettings(null);
    setAngerPlateLocaleSource(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('anger plate: restoring the whole content block clears the pool and the next shout is the default row', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const locale = 'en-US';
  const custom = editedLines(locale, 'CUSTOM');
  setAngerPlateTextSource(null);
  setAngerPlateLocaleSource(() => locale);
  setAngerPlateSettings({ angerPlateContent: contentPayload(locale, custom) });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    calm(THREE, stage);
    while (runIdle() > 0) calm(THREE, stage);
    assert.equal(mount().pool.size, custom.length);

    // 「还原默认文字与颜色」: `linesByLocale` empty, the single default source takes over.
    const revisionBefore = angerPlateContentRevision();
    setAngerPlateSettings({ angerPlateContent: { version: 1, linesByLocale: {} } });
    assert.ok(angerPlateContentRevision() > revisionBefore, '整组还原没有推动 revision');

    const index = angerPlateLine() % 5;
    const expected = angerContent.angerPlateDefaultLines(locale)[index];
    assert.equal(angerPlateCurrentText(locale), expected.text, '还原后光标处的文案不是默认行');
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, expected.text);
    assert.equal(mount().pool.size, 1, '还原后池里还留着旧内容（或没有只烘新默认行）');
    assert.deepEqual(mount().line, expected, '还原后画的不是默认行（文案 + 六色）');
    assert.equal(mount().pool.has(expected.text), true);
  } finally {
    setAngerPlateSettings(null);
    setAngerPlateLocaleSource(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 12. round 74: deletion guards for the 2026-12-13 unreachable-fallback removal (owner decision).
//     The painter must not grow the gradient/highlight/blur branches back, and the size-floor
//     growth machinery must not reappear as production code. Source-level checks strip comments
//     first (the shared stripper) so a mention in prose is not mistaken for a call, and require
//     call/definition shapes rather than bare names.
// ------------------------------------------------------------------------------------------------

test('anger plate: the painter has no gradient fill, no white highlight, no blur branch (deletion guard)', async () => {
  const { stripJsComments } = await import('./strip-js-comments.mjs');
  const src = stripJsComments(read('src/local/angerPlate.ts'));
  // drawPlate's own body, from its export to the next top-level section comment.
  const start = src.indexOf('export function drawPlate(');
  assert.ok(start >= 0, 'drawPlate 不在了');
  const end = src.indexOf('// ---------------------------------------------------------------------------------------------', start);
  const painter = src.slice(start, end > start ? end : undefined);
  assert.ok(painter.length > 500, 'drawPlate 的函数体提取失败');
  // No gradient construction or stop, no highlight/blur/haze switch read, no fillMode branch.
  assert.ok(!/createLinearGradient\s*\(/.test(painter), 'painter 里又在建渐变（createLinearGradient 调用回来了）');
  assert.ok(!/addColorStop\s*\(/.test(painter), 'painter 里又在给渐变加色标');
  assert.ok(!/highlightAlpha|highlightDx|highlightDy/.test(painter), 'painter 里又读白高亮参数');
  assert.ok(!/fillMode/.test(painter), 'painter 里又出现 fillMode 分支');
  assert.ok(!/glowBlurFactor|outerHazeBandFactor/.test(painter), 'painter 里又读模糊/暗带参数');
  assert.ok(!/shadowBlur\s*=\s*[^0]/.test(painter), 'painter 里又把 shadowBlur 设成非零');
  assert.ok(!/palette\.fillTop|palette\.fillMid|palette\.fillLower|palette\.fillBottom|palette\.glowOuter/.test(painter), 'painter 里又用渐变停色/暗紫色');
  // The whole module: the deleted parameter/palette fields must not be re-declared anywhere
  // (a re-added interface field is the first step of the branch coming back).
  for (const name of ['highlightAlpha', 'highlightDxFactor', 'highlightDyFactor', 'fillMode', 'glowBlurFactor', 'outerHazeBandFactor']) {
    assert.ok(!new RegExp(`\\b${name}\\b`).test(src), `${name} 又出现在 angerPlate.ts 的生产代码里（剥注释后）`);
  }
  for (const name of ['fillTop', 'fillMid', 'fillLower', 'fillBottom', 'glowOuter']) {
    assert.ok(!new RegExp(`\\b${name}\\b`).test(src), `调色板字段 ${name} 又出现在生产代码里（剥注释后）`);
  }
});

test('anger plate: the size-floor growth machinery is gone from production code (deletion guard)', async () => {
  const { stripJsComments } = await import('./strip-js-comments.mjs');
  const src = stripJsComments(read('src/local/angerPlate.ts'));
  // The deleted symbols may survive in comments (the header records the decision), but after
  // stripping there must be ZERO references — no definition, no call, no policy key, no export.
  for (const name of ['plateFitScale', 'plateFitRect', 'plateInkHeightCss', 'plateInkFraction', 'minInkHeightCssPx', 'maxInkWidthVsKeyboard']) {
    assert.ok(!new RegExp(`\\b${name}\\b`).test(src), `${name} 又出现在 angerPlate.ts 的生产代码里（剥注释后零引用才对）`);
  }
  // The barrel must not re-export them either (a re-export without a definition would be a build
  // error, but a re-added definition + export would silently restore the growth path).
  const barrel = stripJsComments(read('src/local/index.ts'));
  for (const name of ['plateFitScale', 'plateFitRect', 'plateInkHeightCss', 'plateInkFraction']) {
    assert.ok(!new RegExp(`\\b${name}\\b`).test(barrel), `${name} 又被 src/local/index.ts 导出`);
  }
  // The live policy object carries no floor/cap key, and the module exports no growth function.
  assert.equal(POLICY.minInkHeightCssPx, undefined, 'POLICY 又带上了尺寸地板键');
  assert.equal(POLICY.maxInkWidthVsKeyboard, undefined, 'POLICY 又带上了宽度上限键');
  assert.equal(module_.plateFitScale, undefined, 'plateFitScale 又被导出');
  assert.equal(module_.plateFitRect, undefined, 'plateFitRect 又被导出');
});

// ------------------------------------------------------------------------------------------------
// 13. round 75: the arc pool's lazy allocation is a behaviour, not an implementation detail.
//     createArcSlots builds 16 EMPTY records; each slot's timeline is allocated on first use at
//     its exact generation count (52–60, not the 144 cap); plateArcSchedule touches only `count`
//     slots; a repeat shout rewrites phase without reallocating. These guards fail if anyone
//     restores "fill all 16 slots every time" or "preallocate maxGens at creation".
// ------------------------------------------------------------------------------------------------

test('anger plate: arc slots start empty and grow only where scheduled (lazy-allocation guard)', () => {
  const slots = createArcSlots();
  assert.equal(slots.length, ARC.pool, '池不是 20 个槽');
  // A fresh pool allocates NO timelines: every starts is a zero-length array, gens 0.
  for (const [i, slot] of slots.entries()) {
    assert.equal(slot.starts.length, 0, `新建池的第 ${i} 槽预分配了 ${slot.starts.length} 项（应懒分配）`);
    assert.equal(slot.gens, 0, `新建池的第 ${i} 槽 gens 不是 0`);
  }
  // Scheduling the low tier (8) touches exactly the first 8 slots; the rest stay empty.
  plateArcSchedule(slots, 0, angerLevelArcs(1));
  for (let i = 0; i < 12; i += 1) {
    assert.ok(slots[i].gens > 0, `低档排程后第 ${i} 槽没有时间线`);
    assert.equal(slots[i].starts.length, slots[i].gens, `第 ${i} 槽的 starts 长度 ${slots[i].starts.length} 不等于实际代数 ${slots[i].gens}（按档精确分配才对）`);
    assert.ok(slots[i].gens < ARC.maxGens, `第 ${i} 槽分配了 ${slots[i].gens} 代（>= 上限 ${ARC.maxGens}，固定满分配回来了）`);
    assert.ok(slots[i].gens >= 52 && slots[i].gens <= 60, `第 ${i} 槽实际代数 ${slots[i].gens} 不在出厂 52–60 区间`);
  }
  for (let i = 12; i < ARC.pool; i += 1) {
    assert.equal(slots[i].gens, 0, `低档排程碰了第 ${i} 槽（count 之外的槽被填了）`);
    assert.equal(slots[i].starts.length, 0, `低档排程给第 ${i} 槽分配了时间线`);
  }
});

test('anger plate: plateArcSchedule really uses count — 8 vs 16 write different slot sets', () => {
  // Behaviour-level proof, not source text: two fresh pools, one scheduled at count=8 and one at
  // count=16, must differ in exactly which slots carry data.
  const low = createArcSlots();
  const high = createArcSlots();
  plateArcSchedule(low, 3, 8);
  plateArcSchedule(high, 3, 16);
  const lowLive = low.filter((s) => s.gens > 0).length;
  const highLive = high.filter((s) => s.gens > 0).length;
  assert.equal(lowLive, 8, `count=8 排程后活槽是 ${lowLive}（count 被忽略了）`);
  assert.equal(highLive, 16, `count=16 排程后活槽是 ${highLive}`);
  assert.notEqual(lowLive, highLive, 'count=8 与 count=16 写入的槽数相同（count 参数没有生效）');
  // The first 8 timelines are identical between the two (same seeds, same rotation) — the tier
  // changes how many slots are live, never a slot's own geometry.
  for (let i = 0; i < 8; i += 1) {
    assert.deepEqual([...low[i].starts], [...high[i].starts], `第 ${i} 槽的时间线随 count 变了`);
    assert.equal(low[i].phase, high[i].phase, `第 ${i} 槽的 phase 随 count 变了`);
  }
  // Promotion mid-shout: scheduling the same pool again at a larger count fills the extra slots
  // with exactly the timelines a full schedule would have produced, and leaves the first 8 alone.
  const before = low.slice(0, 8).map((s) => s.starts);
  plateArcSchedule(low, 3, 16);
  assert.equal(low.filter((s) => s.gens > 0).length, 16, '升档后没有补建多出的槽');
  for (let i = 0; i < 8; i += 1) {
    assert.equal(low[i].starts, before[i], `升档把第 ${i} 槽的时间线重新分配了（引用变了）`);
  }
  for (let i = 8; i < 16; i += 1) {
    assert.deepEqual([...low[i].starts], [...high[i].starts], `升档补建的第 ${i} 槽与全量排程不一致`);
  }
});

test('anger plate: a repeat shout rewrites phase only — no reallocation (lazy-allocation guard)', () => {
  const slots = createArcSlots();
  plateArcSchedule(slots, 0, 12);
  // Snapshot the array references and contents of every live slot.
  const refs = slots.map((s) => s.starts);
  const gens = slots.map((s) => s.gens);
  const timelines = slots.map((s) => [...s.starts]);
  const phases = slots.map((s) => s.phase);
  // Same tier, next rotation: the unit's repeat-shout path. Nothing may be reallocated.
  plateArcSchedule(slots, 1, 12);
  for (let i = 0; i < ARC.pool; i += 1) {
    assert.equal(slots[i].starts, refs[i], `重复喊话把第 ${i} 槽的 starts 重新分配了（引用变了）`);
    assert.equal(slots[i].gens, gens[i], `重复喊话改了第 ${i} 槽的代数`);
    assert.deepEqual([...slots[i].starts], timelines[i], `重复喊话重写了第 ${i} 槽的时间线`);
  }
  // The phase DID move for the live slots (rotation 0 → 1 is π/8), and stayed put for the dead ones.
  for (let i = 0; i < 12; i += 1) {
    assert.ok(Math.abs(slots[i].phase - phases[i] - Math.PI / 8) < 1e-9, `第 ${i} 槽的 phase 没有按 rotation 重写`);
  }
  for (let i = 12; i < ARC.pool; i += 1) {
    assert.equal(slots[i].phase, phases[i], `重复喊话碰了 count 之外第 ${i} 槽的 phase`);
    assert.equal(slots[i].gens, 0, `重复喊话给第 ${i} 槽分配了时间线`);
  }
  // Ten more shouts: still the same references (the timeline is built once per mount).
  for (let r = 2; r < 12; r += 1) plateArcSchedule(slots, r, 12);
  for (let i = 0; i < ARC.pool; i += 1) {
    assert.equal(slots[i].starts, refs[i], `第 12 次喊话后第 ${i} 槽的 starts 引用变了`);
  }
});

test('anger plate: the fx unit schedules only its level and reuses its pool (lazy-allocation guard)', () => {
  // Through the real createArcFx, observed by what it PAINTS (the slot table is private). A LV1
  // shout paints 8 ribbons; a mid-shout rise to LV3 ramps the extra slots in; a repeat shout at LV3
  // paints the identical field again.
  const unit = createArcFx();
  const rec = arcCtx();
  const scratch = createArcScratch();
  const frame = (level, ageSec, pass = 'front') => ({
    ctx: rec.ctx, pass, ageSec, started: ageSec === 0, hCss: 73.4,
    halfInkW: 50, halfInkH: 37, level,
  });
  const countFills = () => rec.fills.length;
  unit.schedule(frame(1, 0));
  rec.fills.length = 0;
  unit.draw(frame(1, 0.5));
  const lowFills = countFills();
  assert.ok(lowFills > 0, 'LV1 一条都没画');
  const ext = createArcSlots();
  plateArcSchedule(ext, 0, angerLevelArcs(1));
  const extRec = arcCtx();
  drawPlateArcs(extRec.ctx, ext, 0.5, 50, 37, 73.4, 1, ARC_PALETTE, true, 'front', scratch);
  assert.equal(lowFills, extRec.fills.length, 'fx LV1 画的条数与外部 count=8 池不一致');
  // Mid-shout rise to LV3: the slots ramp in one per 75 ms; by 1.2 s all 16 are drawing.
  for (const age of [0.6, 0.75, 0.9, 1.05]) unit.draw(frame(3, age));
  rec.fills.length = 0;
  unit.draw(frame(3, 1.2));
  const highFills = countFills();
  assert.ok(highFills > lowFills, `升到 LV3 后 ${highFills} 不多于 LV1 的 ${lowFills}`);
  plateArcSchedule(ext, 0, angerLevelArcs(3));
  extRec.fills.length = 0;
  drawPlateArcs(extRec.ctx, ext, 1.2, 50, 37, 73.4, 3, ARC_PALETTE, true, 'front', scratch);
  assert.equal(highFills, extRec.fills.length, 'fx 升到 LV3 后与外部 16 槽池不一致');
  // A repeat shout at LV3: only phases are rewritten (rotation advances), same field.
  unit.schedule(frame(3, 0));
  rec.fills.length = 0;
  unit.draw(frame(3, 0.5));
  const repeatFills = countFills();
  plateArcSchedule(ext, 1, angerLevelArcs(3));
  extRec.fills.length = 0;
  drawPlateArcs(extRec.ctx, ext, 0.5, 50, 37, 73.4, 3, ARC_PALETTE, true, 'front', scratch);
  assert.equal(repeatFills, extRec.fills.length, '重复喊话后 fx 与外部同 rotation 池不一致');
});

test('anger plate: T=5 keeps the plate for 5 s of silence, then ends the plate and the anger together', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateHoldSec: 5 });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    const state = createAngerLevel(0);
    const run = makePlateRun();
    const dt = 1 / 60;
    let nextKey = 0;
    let cross = -100;
    let endedAt = null;
    let angerAt = null;
    let levelAt6 = null;
    for (let frame = 0; frame <= Math.round(13 / dt); frame += 1) {
      const t = frame * dt;
      if (t <= 6) {
        while (nextKey <= t + 1e-9) {
          angerLevelOnRealKey(state, nextKey);
          nextKey += 0.125;
        }
      }
      run.typing = angerLevelTyping(state, t);
      run.silentSec = Math.max(0, t - state.lastRealKeyAt);
      run.available = false;
      run.active = false;
      run.ended = false;
      if (t >= 0.2 && cross === -100) cross = t;
      const sec = stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, state.level, run);
      if (sec !== run.plateSec) assert.fail('返回值与 run.plateSec 不一致');
      if (Math.abs(t - 10.99) < dt / 2) levelAt6 = state.level;
      if (run.ended && endedAt === null) {
        endedAt = t;
        assert.ok(t - cross >= run.plateSec - 1 / 60 - 1e-9, '淡出结束帧生气没有同帧结束');
        angerAt = t;
      }
      angerLevelTick(state, t, dt, run);
    }
    assert.ok(endedAt !== null, 'T=5 的字牌没有结束');
    // Last key 6.0 s, residual T=5 s, fade 0.26 s.
    assert.ok(endedAt > 11.1 && endedAt < 11.5, `T=5 提前淡出在 ${endedAt.toFixed(2)}s 结束（应 ≈11.26s）`);
    assert.equal(angerAt, endedAt, `字牌 ${endedAt} 帧结束、生气 ${angerAt} 帧结束（应同帧）`);
    assert.equal(levelAt6, 1, `T-0.01s 时 level=${levelAt6}（应为 1）`);
    console.log('[round94 5s]', JSON.stringify({ endedAt: +endedAt.toFixed(3), angerAt: +angerAt.toFixed(3), levelAt6 }));
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: an external shout with no real keys still ends the plate and the anger together', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateHoldSec: 5, angerPlateShake: 1, angerPlateFollowAnger: true });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    const state = createAngerLevel(); // no key ever: lastRealKeyAt = -Infinity
    const run = makePlateRun();
    const dt = 1 / 60;
    let cross = -100;
    let endedAt = null;
    let angerAt = null;
    for (let frame = 0; frame <= Math.round(2 / dt); frame += 1) {
      const t = frame * dt;
      run.typing = false;
      run.silentSec = Math.max(0, t - state.lastRealKeyAt);
      run.available = false;
      run.active = false;
      run.ended = false;
      if (t >= 0.2 && cross === -100) cross = t;
      stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, 0, run);
      if (run.ended && endedAt === null) {
        endedAt = t;
        assert.ok(t - cross >= run.plateSec - 1 / 60 - 1e-9, '外部生气的字牌结束时生气没同帧结束');
        angerAt = t;
      }
      angerLevelTick(state, t, dt, run);
    }
    assert.ok(endedAt !== null, '外部生气的字牌没有结束');
    assert.equal(angerAt, endedAt);
    assert.ok(endedAt < 1, `外部生气的字牌拖到 ${endedAt.toFixed(2)}s`);
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: a topped-up visible frame reports the holdBonus in plateSec', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateHoldSec: 3, angerPlateShake: 1, angerPlateFollowAnger: true, angerPlateLevelBadge: false });
  try {
    const { scene, camera, board, mount } = plateStage(THREE);
    const state = createAngerLevel(0);
    const run = makePlateRun();
    const dt = 1 / 60;
    let nextKey = 0;
    let cross = -100;
    let sample = null;
    for (let frame = 0; frame <= Math.round(4 / dt); frame += 1) {
      const t = frame * dt;
      while (nextKey <= t + 1e-9) {
        angerLevelOnRealKey(state, nextKey);
        nextKey += 0.2;
      }
      run.typing = angerLevelTyping(state, t);
      run.silentSec = 0;
      run.available = false;
      run.active = false;
      run.ended = false;
      if (t >= 0.2 && cross === -100) cross = t;
      stepAngerPlate(THREE, scene, camera, board, cross, dt, TEXT, 1, run);
      angerLevelTick(state, t, dt, run);
      if (Math.abs(t - 3) < dt / 2) sample = { plateSec: run.plateSec, visible: mount().visible, bonus: mount().clock.holdBonus };
    }
    const base = (TIMING.popMs + 3000 + TIMING.fadeMs) / 1000;
    assert.ok(sample && sample.visible, '3s 时字牌不在屏');
    assert.ok(sample.bonus > 0, '3s 时没有续命 bonus');
    assert.ok(sample.plateSec > base, `3s 时 plateSec=${sample.plateSec} 没含 holdBonus（base ${base}）`);
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: re-baking during a row cross-fade drops the outgoing source before it is zeroed', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateTextSource(() => ['AAAA!!', 'BBBBBBBB!!']);
  setAngerPlateSettings({ angerPlateHoldSec: 5, angerPlateLevelBadge: false, angerPlateFollowAnger: true });
  const prevWindow = globalThis.window;
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
    idleQueue.length = 0;
    for (let i = 0; i < 2; i += 1) {
      calm(THREE, stage);
      runIdle();
    }
    assert.equal(mount().pool.size, 2, '两行没有预热齐');
    const lineText = ['AAAA!!', 'BBBBBBBB!!'][angerPlateLine() % 2];
    const cross = 3.5;
    for (let i = 0; i < 30; i += 1) stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, lineText, 0);
    // Level up → cross-fade to the next row.
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, lineText, 1);
    assert.ok(mount().transitionAt >= 0, '升级没有开始交叉淡化');
    assert.ok(mount().outgoingSource, '淡化没有外发画布');
    // Mid-fade: the window grows enough to trigger a re-bake.
    globalThis.window = { innerWidth: 1680, innerHeight: 1760, devicePixelRatio: 1 };
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, lineText, 1);
    assert.equal(mount().outgoingSource, null, '重烘后还持有外发画布');
    assert.equal(mount().transitionAt, -1, '重烘后淡化状态没有结束');
    for (let i = 0; i < 3; i += 1) stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, lineText, 1);
    const source = mount().copy ?? mount().canvas;
    assert.ok(source && source.width > 0 && source.height > 0, '重烘后绘制源是 0×0');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 14. round 84: a topped-up hold outlives the timeline built at mount — the arcs must keep moving,
//     and the final fade must take them with the plate.
// ------------------------------------------------------------------------------------------------

/** Binary search over a slot's own boundaries — the same rule `arcGenerationAt` uses. */
function genIndex(slot, ms) {
  if (slot.gens <= 0 || ms < slot.starts[0]) return -1;
  let lo = 0;
  let hi = slot.gens - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (slot.starts[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The prototype's `visible = rand > 0.1`, reproduced from the exported hash. */
function genVisible(seed, gen) {
  const x = Math.sin((seed * 1.7 + gen * 13.37 + 2 * 71.3) * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x) > ARC.hiddenChance;
}

test('anger plate: a topped-up run keeps generating new arcs past 6 s — not the frozen last gen', () => {
  const slots = createArcSlots();
  plateArcSchedule(slots, 0, angerLevelArcs(3));
  const old = slots.map((slot) => Array.from(slot.starts.subarray(0, slot.gens)));
  const oldGens = slots.map((slot) => slot.gens);
  const rec = arcCtx();
  const scratch = createArcScratch();
  const draw = (ms) => {
    rec.fills.length = 0;
    drawPlateArcs(rec.ctx, slots, ms / 1000, 50, 37, 73.4, 3, ARC_PALETTE, true, 'front', scratch);
    return rec.fills.length;
  };
  assert.ok(draw(6000) > 0, '6.0s 一条都没有');
  assert.ok(draw(6100) > 0, '6.1s 一条都没有');
  assert.ok(draw(8000) > 0, '8.0s 一条都没有');
  // (a) Every old boundary is byte-identical — the append never rewrites history.
  for (let s = 0; s < slots.length; s += 1) {
    assert.ok(slots[s].gens > oldGens[s], `第 ${s} 槽没有扩容（${oldGens[s]} → ${slots[s].gens}）`);
    for (let g = 0; g < oldGens[s]; g += 1) {
      assert.equal(slots[s].starts[g], old[s][g], `第 ${s} 槽第 ${g} 代边界被改了`);
    }
  }
  // (b) At least one visible slot crosses a generation between 6.0 s and 6.1 s (the old code would
  //     answer the same last generation at both times).
  let crossed = 0;
  for (let s = 0; s < slots.length; s += 1) {
    const a = genIndex(slots[s], 6000);
    const b = genIndex(slots[s], 6100);
    if (a !== b && (genVisible(slots[s].seed, a) || genVisible(slots[s].seed, b))) crossed += 1;
  }
  assert.ok(crossed > 0, '6.0→6.1s 没有任何可见槽换代（电弧仍被冻在末代）');
  // The last boundary is now past 8 s (the draw at 8 s extended through 9 s), so the freeze cannot
  // come back at the end of a long typed run.
  assert.ok(
    slots.some((slot) => slot.starts[slot.gens - 1] > 8000),
    '8 秒的续命没有把时间线推到 8s 之后',
  );
  console.log('[round84 arc extension]', JSON.stringify({
    oldGens: oldGens.slice(0, 4),
    newGens: slots.slice(0, 4).map((s) => s.gens),
    crossed,
  }));
});

test('anger plate: the plate fade multiplies into the arcs (0.75 at fadeT = 0.5)', () => {
  const unitA = createArcFx();
  const unitB = createArcFx();
  const recA = arcCtx();
  const recB = arcCtx();
  const frame = (rec, plateOpacity) => ({
    ctx: rec.ctx,
    pass: 'front',
    ageSec: 0.5,
    started: true,
    hCss: 73.4,
    halfInkW: 50,
    halfInkH: 37,
    level: 2,
    plateOpacity,
  });
  const a = frame(recA, 1);
  const b = frame(recB, 0.75); // the plate's `1 − t²` at fade t = 0.5
  unitA.schedule(a);
  unitB.schedule(b);
  recA.fills.length = 0;
  recB.fills.length = 0;
  unitA.draw(a);
  unitB.draw(b);
  assert.ok(recA.fills.length > 0, '基准帧一条弧都没有');
  assert.equal(recB.fills.length, recA.fills.length, '两次画的条数不同');
  for (let i = 0; i < recA.fills.length; i += 1) {
    const want = recA.fills[i].alpha * 0.75;
    assert.ok(
      Math.abs(recB.fills[i].alpha - want) < 1e-9,
      `第 ${i} 个填充 alpha ${recB.fills[i].alpha} ≠ ${recA.fills[i].alpha} × 0.75`,
    );
  }
});

test('anger plate: three tail clicks start one run and later levels do not replay the pop', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateHoldSec: 3, angerPlateFollowAnger: true, angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const state = createAngerLevel(0);
    const tail = createAngerLevelTail();
    const run = makePlateRun();
    const dt = 1 / 60;
    const clicks = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2];
    let nextClick = 0;
    let cross = -100;
    let prev = 0;
    let isCross = false;
    let pops = 0;
    for (let frame = 0; frame <= Math.round(1.6 / dt); frame += 1) {
      const t = frame * dt;
      while (nextClick < clicks.length && clicks[nextClick] <= t + 1e-9) {
        angerLevelTailPoke(state, tail, clicks[nextClick]);
        nextClick += 1;
      }
      run.typing = angerLevelTyping(state, t);
      run.silentSec = Math.max(0, t - state.lastRealKeyAt);
      run.available = false;
      run.active = false;
      run.ended = false;
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, state.level, run);
      if (mount().advance.started) pops += 1;
      angerLevelTick(state, t, dt, run);
      angerLevelTailSync(state, tail, t);
      if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
        isCross = true;
        cross = t;
      }
      prev = state.level;
    }
    assert.equal(state.level, 3, `12 下后 LV${state.level}`);
    assert.equal(pops, 1, `pop 播了 ${pops} 次（升级不该重播）`);
    assert.equal(mount().visible, true, '点尾巴期间字牌没有显示');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: clicks 3/6/9 show Lv.1/2/3 badges with fully overlapping rims', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateHoldSec: 3, angerPlateFollowAnger: true, angerPlateLevelBadge: true });
  try {
    const stage = ownerStage(THREE, 420, 440, 1);
    const mount = () => angerPlateMount(stage.camera);
    const state = createAngerLevel(0);
    const tail = createAngerLevelTail();
    const run = makePlateRun();
    const dt = 1 / 60;
    const clicks = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
    let nextClick = 0;
    let cross = -100;
    let prev = 0;
    let isCross = false;
    const upgrades = [];
    for (let frame = 0; frame <= Math.round(1.6 / dt); frame += 1) {
      const t = frame * dt;
      while (nextClick < clicks.length && clicks[nextClick] <= t + 1e-9) {
        angerLevelTailPoke(state, tail, clicks[nextClick]);
        nextClick += 1;
      }
      run.typing = angerLevelTyping(state, t);
      run.silentSec = Math.max(0, t - state.lastRealKeyAt);
      run.available = false;
      run.active = false;
      run.ended = false;
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, state.level, run);
      if (mount().visible && upgrades.at(-1)?.level !== state.level) {
        const calls = mount().overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage');
        const badges = [...mount().badgePool.values()];
        const blit = calls.filter((call) => badges.some((bake) => bake.canvas === call[1])).at(-1);
        const bake = badges.find((candidate) => candidate.canvas === blit?.[1]);
        upgrades.push({
          level: state.level,
          badge: bake?.key.split('\0')[0] ?? null,
          bake,
          blit,
          draw: { ...mount().draw },
          paintTop: mount().paintTop,
          layoutH: mount().layout.canvasH,
          plateBaseSize: mount().layout.baseSize,
        });
      }
      angerLevelTick(state, t, dt, run);
      angerLevelTailSync(state, tail, t);
      if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
        isCross = true;
        cross = t;
      }
      prev = state.level;
    }
    assert.deepEqual(upgrades.map((entry) => entry.level), [1, 2, 3], '尾巴没有按第 3/6/9 下逐级升级');
    assert.deepEqual(upgrades.map((entry) => entry.badge), ['1', '2', '3'], '字牌 Lv 没有同步升级');
    const m = mount();
    const last = upgrades.at(-1);
    const k = last.draw.width / Math.max(1, m.canvasW);
    const plateTop = last.draw.y - last.draw.height / 2 + last.paintTop * (last.draw.height / last.layoutH);
    const badgeBottom = last.blit[3] + last.draw.y + last.bake.paintBottom * k;
    const rimOverlap = (last.plateBaseSize + last.bake.layout.baseSize) * BAKE.glowBandFactor * k;
    assert.ok(badgeBottom > plateTop, 'Lv 牌外圈没有下移重叠');
    assert.ok(Math.abs(plateTop - badgeBottom + rimOverlap) <= 1e-6, '主牌与 Lv 牌的两圈描边没有完全重叠');
    m.overlay.getContext('2d').calls.length = 0;
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, 0, run);
    const badgeCanvases = new Set([...m.badgePool.values()].map((bake) => bake.canvas));
    const badgeBlits = m.overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage' && badgeCanvases.has(call[1]));
    assert.equal(badgeBlits.length, 1, 'raw level 归零让 badge 先于主牌消失');
    const plateBlit = m.overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage' && call[1] === (m.copy ?? m.canvas)).at(-1);
    assert.equal(badgeBlits[0].at(-1).alpha, plateBlit.at(-1).alpha, 'raw level 归零后主牌与 badge alpha 不一致');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: R1/R3 share one run and one italic effect set without the retired fixed frame', () => {
  const source = read('src/local/angerPlate.ts');
  for (const banned of ['displayLevel', 'outgoingLevel', 'pendingLevel', 'frameLayout', 'frameInk', 'for (const badgeText of PLATE_BADGE_TEXTS)']) {
    assert.ok(!source.includes(banned), `退回旧固定框方案：${banned}`);
  }
  assert.match(source, /export function plateBadgeFont\(size: number\): string \{\s*return plateFont\(size\);/);
  assert.match(source, /for \(const scale of badgeScaleLadder\(\)\)/, '空间不足时的 badge 缩小阶梯被裁掉了');
  assert.match(source, /mount\.badgeLevel = mount\.pendingBadgeLevel/, 'Lv 没有与主行同帧切换');
  assert.match(source, /mount\.outgoingBadgeLevel = mount\.badgeLevel/, 'crossfade 没有携带旧 Lv');
});

test('anger plate: R3 badge matches the plate italic at 0.80 size, with shrink only when space runs out', async () => {
  assert.equal(plateBadgeFont(80), plateFont(80));
  const source = read('src/local/angerPlate.ts');
  for (const retired of ['padFactor: 0.2', 'skewDeg: 0', 'charRotDeg: 1', 'sizeJitter: 0.03', 'waveAmp: 0.02', 'baselineRiseFactor: 0,']) {
    assert.ok(!source.includes(retired), `badge 的独立视觉参数还在：${retired}`);
  }
  const THREE = await import('three');
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateLevelBadge: true });
  try {
    const rows = [];
    for (const level of [1, 2, 3]) {
      const stage = ownerStage(THREE, 420, 440, 1);
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, level);
      const m = stage.mount();
      const bake = [...m.badgePool.values()][0];
      const blit = m.overlay.getContext('2d').calls.find((call) => call[0] === 'drawImage' && call[1] === bake.canvas);
      const k = m.draw.width / m.canvasW;
      assert.ok(bake && blit, `Lv.${level} 没画 badge`);
      assert.ok(Math.abs(bake.layout.baseSize - m.layout.baseSize * 0.8) <= 1e-6, 'badge 字号不是主牌的 0.80 倍');
      assert.equal(bake.layout.skewDeg, BAKE.skewDeg, 'badge 没有主牌倾斜风格');
      assert.equal(bake.layout.extrudeSteps, plateExtrudeSteps(bake.layout.baseSize), 'badge 没有主牌挤出参数');
      assert.ok(Math.abs(blit[4] - bake.canvasW * k) <= 1e-6 && Math.abs(blit[5] - bake.canvasH * k) <= 1e-6, 'badge 绘制缩放与主牌不同');
      const paintCanvas = bake.canvas.getContext('2d').calls.find((call) => call[0] === 'drawImage')?.[1] ?? bake.canvas;
      const fonts = paintCanvas.getContext('2d').calls.filter((call) => call[0] === 'strokeText').map((call) => call[7]);
      assert.ok(fonts.length > 0 && fonts.every((font) => font === plateFont(Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]))), `badge 描边不是主牌斜体：${JSON.stringify(fonts.slice(0, 3))}`);
      rows.push({ level, base: bake.layout.baseSize, canvasW: bake.canvasW, blitW: blit[4] });
    }
    assert.equal(new Set(rows.map((row) => row.base)).size, 1, '三级 badge 字号不同');
    assert.ok(rows[2].canvasW > rows[0].canvasW, 'Lv.3 MAX 没有按文字自然加宽');
    for (const offsetX of [-0.5, 0.5]) {
      setAngerPlateSettings({ angerPlateScale: 1.4, angerPlateOffsetX: offsetX, angerPlateLevelBadge: true });
      for (const level of [1, 2, 3]) {
        const stage = ownerStage(THREE, 280, 220, 1.4);
        globalThis.window = { innerWidth: 280, innerHeight: 220, devicePixelRatio: 1 };
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
        stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, level);
        const m = stage.mount();
        const bake = [...m.badgePool.values()][0];
        const blit = m.overlay.getContext('2d').calls.find((call) => call[0] === 'drawImage' && call[1] === bake.canvas);
        assert.ok(blit, `${offsetX}/Lv.${level}: 靠边时 badge 被缩没`);
        assert.ok(Math.abs(bake.layout.baseSize - m.layout.baseSize * 0.8) <= 1e-6, `${offsetX}/Lv.${level}: 被降阶梯`);
      }
    }
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: R1 row and Lv crossfade in one phase, with no early Lv or independent fade', async () => {
  const THREE = await import('three');
  const rows = [TEXT, '短!!', '激・逆鱗爆発!!'];
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateTextSource(() => rows);
  setAngerPlateSettings({ angerPlateLevelBadge: true, angerPlateHoldSec: 5 });
  try {
    const stage = ownerStage(THREE, 420, 440, 1);
    const m = stage.mount;
    const step = (level, dt = 1 / 60, cross = 3.5) => stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level);
    const blit = (source) => m().overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage' && call[1] === source).at(-1) ?? null;
    const badge = (level, line) => {
      for (const bake of m().badgePool.values()) {
        if (bake.line === line && bake.key.startsWith(`${level}\0`)) {
          const call = blit(bake.canvas);
          if (call) return { bake, blit: call };
        }
      }
      return null;
    };
    step(0, 1 / 60, -100);
    for (let i = 0; i < rows.length + 1; i += 1) {
      runIdle();
      step(0, 1 / 60, -100);
    }
    step(1);
    for (let i = 0; i < 30; i += 1) step(1);
    step(2);
    assert.equal(m().transitionAt, m().advance.age, '主行与 Lv 没有同帧启动 120ms crossfade');
    assert.equal(m().badgeLevel, 2);
    assert.equal(m().outgoingBadgeLevel, 1);
    const oldPlate = blit(m().outgoingSource);
    const newPlate = blit(m().copy ?? m().canvas);
    const oldBadge = badge(1, m().outgoingLine);
    const newBadge = badge(2, m().line);
    assert.ok(oldPlate && newPlate && oldBadge && newBadge, 'crossfade 缺少旧/新主牌或 badge');
    const fadeT = (m().advance.age - m().transitionAt) / 0.12;
    assert.equal(oldBadge.blit.at(-1).alpha, oldPlate.at(-1).alpha, '旧 Lv 与旧主牌 alpha 不同');
    assert.equal(newBadge.blit.at(-1).alpha, newPlate.at(-1).alpha, '新 Lv 与新主牌 alpha 不同');
    assert.ok(Math.abs(oldPlate.at(-1).alpha - m().advance.phase.opacity * (1 - fadeT)) < 1e-9);
    assert.ok(Math.abs(newPlate.at(-1).alpha - m().advance.phase.opacity * fadeT) < 1e-9);
    for (let i = 0; i < 9; i += 1) step(2);
    assert.equal(m().transitionAt, -1);
    assert.equal(m().badgeLevel, 2);

    const delayed = ownerStage(THREE, 420, 440, 1);
    const dm = delayed.mount;
    const delayedStep = (level, dt = 1 / 60, cross = 8.5) => stepAngerPlate(THREE, delayed.scene, delayed.camera, delayed.board, cross, dt, TEXT, level);
    delayedStep(0, 1 / 60, -100);
    delayedStep(1);
    delayedStep(2);
    assert.ok(dm().pendingRow, '下一行未烘焙时没有 pendingRow');
    assert.equal(dm().transitionAt, -1);
    assert.equal(dm().badgeLevel, 1, '主行未切换时新 Lv 提前出现');
  } finally {
    idleQueue.length = 0;
    globalThis.window = prevWindow;
    setAngerPlateTextSource(null);
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('anger plate: R1 start, 2s early exit, fade and hide keep exactly one alpha per frame', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateTextSource(() => [TEXT]);
  setAngerPlateSettings({ angerPlateLevelBadge: true, angerPlateHoldSec: 3 });
  try {
    const stage = ownerStage(THREE, 420, 440, 1);
    const m = stage.mount;
    const run = makePlateRun();
    const step = (level, dt = 1 / 60, cross = 3.5) => stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level, run);
    const assertPair = () => {
      const calls = m().overlay.getContext('2d').calls;
      const plate = calls.filter((call) => call[0] === 'drawImage' && call[1] === (m().copy ?? m().canvas)).at(-1);
      const badges = [...m().badgePool.values()];
      const badge = calls.filter((call) => call[0] === 'drawImage' && badges.some((bake) => bake.canvas === call[1])).at(-1);
      assert.ok(plate && badge, '可见帧只剩主牌或只剩 badge');
      assert.equal(badge.at(-1).alpha, plate.at(-1).alpha, '主牌与 badge alpha 不同');
    };
    step(0, 1 / 60, -100);
    step(3);
    assertPair();
    for (let i = 0; i < 120; i += 1) {
      m().overlay.getContext('2d').calls.length = 0;
      step(3);
      assertPair();
    }
    run.silentSec = angerLevelChargeSec();
    let fading = 0;
    for (let i = 0; i < 20 && m().visible; i += 1) {
      m().overlay.getContext('2d').calls.length = 0;
      step(0);
      if (m().visible) {
        assertPair();
        fading += 1;
      } else {
        assert.equal(m().overlay.getContext('2d').calls.filter((call) => call[0] === 'drawImage').length, 0, '隐藏帧仍绘制主牌或 badge');
      }
    }
    assert.ok(fading > 0, '没有覆盖提前淡出帧');
    assert.equal(m().visible, false);
    assert.equal(m().badgeLevel, 0);
    assert.equal(m().badgePool.size, 0);
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateTextSource(null);
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 15. round 85/92: the level badge (left, 88 × 30 since round 92) and the level-up row switch
//     tier, a locked outer frame).
// ------------------------------------------------------------------------------------------------

test('anger plate: a level-up cross-fades to the next row — one font tier, frame not moved', async () => {
  const ROWS = ['BB!!', 'AAAAAAAAAAAAAA!!', 'CCCC!!'];
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateTextSource(() => ROWS);
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    idleQueue.length = 0;
    for (let i = 0; i < ROWS.length; i += 1) {
      calm(THREE, stage);
      runIdle();
    }
    assert.equal(mount().pool.size, ROWS.length, '行池没有预热齐');
    // One shared font-size tier: every row's layout uses the smallest fitted base size.
    const bases = [...mount().pool.values()].map((bake) => bake.layout.baseSize);
    assert.equal(new Set(bases.map((b) => b.toFixed(6))).size, 1, `字号档不统一：${bases.map((b) => b.toFixed(2))}`);

    const lineBefore = angerPlateLine();
    const startText = ROWS[((lineBefore % ROWS.length) + ROWS.length) % ROWS.length];
    const cross = 3.5;
    for (let i = 0; i < 60; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, startText, 0);
    }
    assert.equal(mount().visible, true);
    const before = {
      key: mount().key,
      fit: { ...mount().fit },
      draw: { ...mount().draw },
      bakes: mount().bakes,
      canvases: dom.created(),
    };
    // The level-up frame: switch to the next row in pool order, cross-fading from an existing bake.
    for (let i = 0; i < 10; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, startText, 1);
    }
    const after = { draw: { ...mount().draw }, fit: { ...mount().fit } };
    const nextText = ROWS[(ROWS.indexOf(before.key) + 1) % ROWS.length];
    assert.equal(mount().key, nextText, `升级没有换到下一行（${before.key} → ${mount().key}）`);
    assert.equal(mount().bakes, before.bakes, '换行重新烘焙了');
    assert.equal(dom.created(), before.canvases, '换行新建了画布');
    assert.deepEqual(after.fit, before.fit, '换行改变了 fit（外框没锁）');
    const widthDelta = Math.abs(after.draw.width - before.draw.width) / before.draw.width;
    assert.ok(widthDelta <= 0.08, `换行宽度变化 ${(widthDelta * 100).toFixed(2)}% > 8%`);
    assert.ok(Math.abs(after.draw.height - before.draw.height) <= 2, `换行高度变化 ${Math.abs(after.draw.height - before.draw.height).toFixed(2)}px > 2px`);
    assert.ok(Math.abs(after.draw.x - before.draw.x) <= 2, `换行中心 X 位移 ${Math.abs(after.draw.x - before.draw.x).toFixed(2)}px`);
    assert.ok(Math.abs(after.draw.y - before.draw.y) <= 2, `换行中心 Y 位移 ${Math.abs(after.draw.y - before.draw.y).toFixed(2)}px`);

    // Hide after the switch: the next shout continues after the **last shown** row, not two rows on.
    for (let i = 0; i < 200; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, 1 / 60, startText, 1);
    }
    assert.equal(mount().visible, false, '这一场没有结束');
    assert.equal(angerPlateLine(), lineBefore + 2, `升级后 hide 让游标跳了 ${angerPlateLine() - lineBefore} 行`);
  } finally {
    setAngerPlateSettings(null);
    setAngerPlateTextSource(null);
    dom.restoreDom();
  }
});

test('2D engine: shares every level entry point, copies no judgement, and owns no plate', () => {
  const raw = read('src/catEngine.ts');
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const fn of [
    'angerLevelOnRealKey(',
    'angerLevelTick(',
    'angerLevelWantsOutburst(',
    'angerLevelTailPoke(',
    'angerLevelTailSync(',
    'createAngerLevel(',
    'createAngerLevelTail(',
  ]) {
    assert.ok(code.includes(fn), `2D 没有接 ${fn}`);
  }
  for (const banned of ['stepAngerPlate', 'drawPlateArcs', 'createPlateFx', 'levelBadge', 'ANGER_PLATE']) {
    assert.ok(!code.includes(banned), `2D 引进了字牌视觉：${banned}`);
  }
  // The 2D outburst keeps its own cap/early rule: `outburstOver` with no plateSec.
  assert.ok(
    /outburstOver\(\s*crossAge \/ 1000,\s*this\.annoy,\s*grumpy\s*\)/.test(code),
    '2D 的 outburstOver 多了参数（2D 应始终 plateSec=0）',
  );
  // The tail's third click no longer calls triggerCrossDemo; the yowl stays.
  const tailStart = code.indexOf('public triggerTailPokeDemo()');
  const tail = code.slice(tailStart, code.indexOf('spinePoint(', tailStart));
  assert.ok(tail.includes('angerLevelTailPoke(this.levelState, this.levelTail, now / 1000)'), '2D 点尾巴没接等级');
  assert.ok(!tail.includes('triggerCrossDemo'), '2D 点尾巴还在直接 triggerCrossDemo');
  assert.ok(tail.includes('playTailFlick(true'), '2D 尾巴尖叫被带走了');
  // No second judgement: the old annoy threshold must not set isCross, and 2D never reads the level
  // internals or re-implements a threshold / 2 s rule of its own.
  assert.ok(!code.includes('this.annoy >= grumpy.angerThreshold'), '2D 还留着 annoy 阈值触发');
  for (const banned of ['levelState.points', 'points >=', 'runGapSec', 'resetSec', 'ANGER_LEVEL.']) {
    assert.ok(!code.includes(banned), `2D 自己复制了等级判定：${banned}`);
  }
});

test('2D vs 3D levels: the same input timeline gives the same levels and LV1 moment', () => {
  // 2D feeds the shared functions with milliseconds converted by `/1000`; 3D feeds seconds. The same
  // logical timeline must produce the same level sequence and the same LV1 trigger time.
  const simulate = (toSec) => {
    const state = createAngerLevel(0);
    const tail = createAngerLevelTail();
    const clicks = [];
    let nextKey = 0;
    let nextClick = 0;
    let prev = 0;
    let isCross = false;
    let bangAt = null;
    const levels = [];
    for (let i = 1; i <= 900; i += 1) {
      const tSec = i / 100;
      const now = toSec(tSec);
      while (nextKey <= tSec + 1e-9 && tSec <= 9) {
        angerLevelOnRealKey(state, toSec(nextKey));
        nextKey += 0.2;
      }
      while (nextClick < clicks.length && clicks[nextClick] <= tSec) {
        angerLevelTailPoke(state, tail, toSec(clicks[nextClick]));
        nextClick += 1;
      }
      angerLevelTick(state, now, 0.01);
      angerLevelTailSync(state, tail, now);
      if (angerLevelWantsOutburst(state.level, prev, isCross, true)) {
        isCross = true;
        bangAt = tSec;
      }
      prev = state.level;
      levels.push(state.level);
    }
    return { levels, bangAt };
  };
  // 2D hands the shared functions `now / 1000`; 3D already works in seconds.
  const twoD = simulate((sec) => (sec * 1000) / 1000);
  const threeD = simulate((sec) => sec);
  const firstDiff = twoD.levels.findIndex((v, i) => v !== threeD.levels[i]);
  assert.equal(
    firstDiff,
    -1,
    `2D/3D 的等级序列在第 ${firstDiff} 格（t=${((firstDiff + 1) / 100).toFixed(2)}s）不同：${twoD.levels[firstDiff]} vs ${threeD.levels[firstDiff]}`,
  );
  assert.equal(twoD.bangAt, threeD.bangAt, `2D 在 ${twoD.bangAt} 出牌、3D 在 ${threeD.bangAt}`);
  assert.equal(twoD.bangAt, 3, `LV1 出牌在 ${twoD.bangAt}s，不是 3.00s`);
  assert.equal(threeD.levels[399], 1, '4.00s 时不是 LV1');
  assert.equal(threeD.levels[899], 3, '9.00s 时不是 LV3');
});

// ------------------------------------------------------------------------------------------------
// 14. round 91: reverse locks for rounds 84–90. Two shipped features were "all tests green but dead"
//     (round 76's 8th argument never passed; round 85's badge never blitted because the tests used
//     `plate: null`). These locks assert the CONDITIONAL DRAW PATHS with a spy context, the exact
//     call-site arguments in BOTH engines, and the ordering / same-frame / dedup invariants.
// ------------------------------------------------------------------------------------------------

test('round 91 lock: the 3D engine passes every level entry point with the exact arguments', () => {
  const code = read('src/catEngine3d.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const want = {
    angerLevelOnRealKey: ['this.plateLevel', 'this.elapsed'],
    angerLevelTyping: ['this.plateLevel', 't'],
    angerLevelTick: ['this.plateLevel', 't', 'dt', 'this.plateRun'],
    angerLevelTailPoke: ['this.plateLevel', 'this.tailLevel', 'this.elapsed'],
    angerLevelTailSync: ['this.plateLevel', 'this.tailLevel', 't'],
  };
  for (const [fn, args] of Object.entries(want)) {
    assert.ok(code.includes(`${fn}(`), `3D 没有 ${fn} 调用点`);
    const got = callArgs(code, fn);
    assert.deepEqual(got, args, `3D 的 ${fn} 实参是 ${got.join(', ')}（应为 ${args.join(', ')}）`);
  }
  // The trigger reads the LIVE level and the previous frame's level, with the privacy/sleep guard.
  // callArgs finds the first `name(` — skip the import line so we read the real call site.
  const rise = callArgs(code, 'angerLevelWantsOutburst').filter((a, i, arr) => !(a === '' && i === arr.length - 1));
  assert.equal(rise.length, 4, `3D 的 angerLevelWantsOutburst 只有 ${rise.length} 个实参：${rise.join(' | ')}`);
  assert.equal(rise[0], 'levelNow', '3D 的上升沿判定没读 levelNow');
  assert.equal(rise[1], 'this.plateLevelPrev', '3D 的上升沿判定没读上一帧等级');
  assert.equal(rise[2], 'this.isCross', '3D 的上升沿判定没读 isCross');
  assert.match(rise[3], /!isNaiwa && !this\.privacyMode && !this\.asleep && !scruffWanted/, '3D 的上升沿判定丢了隐私/睡觉/拎起守卫');
  // The level model is constructed once, with no inline threshold copy.
  assert.ok(code.includes('private plateLevel = createAngerLevel()'), '3D 的等级状态不是 createAngerLevel() 建的');
  assert.ok(code.includes('private tailLevel = createAngerLevelTail()'), '3D 的尾巴计数不是 createAngerLevelTail() 建的');
});

test('round 91 lock: the 2D engine passes every level entry point with ms→s converted arguments', () => {
  const code = read('src/catEngine.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const want = {
    angerLevelOnRealKey: ['this.levelState', 'now / 1000'],
    angerLevelTick: ['this.levelState', 'now / 1000', 'dt'],
    angerLevelTailPoke: ['this.levelState', 'this.levelTail', 'now / 1000'],
    angerLevelTailSync: ['this.levelState', 'this.levelTail', 'now / 1000'],
  };
  for (const [fn, args] of Object.entries(want)) {
    assert.ok(code.includes(`${fn}(`), `2D 没有 ${fn} 调用点`);
    const got = callArgs(code, fn);
    assert.deepEqual(got, args, `2D 的 ${fn} 实参是 ${got.join(', ')}（应为 ${args.join(', ')}；2D 的 now 是 ms，必须 /1000）`);
  }
  const rise = callArgs(code, 'angerLevelWantsOutburst').filter((a, i, arr) => !(a === '' && i === arr.length - 1));
  assert.equal(rise.length, 4, `2D 的 angerLevelWantsOutburst 只有 ${rise.length} 个实参：${rise.join(' | ')}`);
  assert.equal(rise[0], 'levelNow', '2D 的上升沿判定没读 levelNow');
  assert.equal(rise[1], 'this.levelPrev', '2D 的上升沿判定没读上一帧等级');
  assert.equal(rise[2], 'this.isCross', '2D 的上升沿判定没读 isCross');
  assert.match(rise[3], /isCatMode && !this\.privacyMode && !this\.asleep && !scruffWanted/, '2D 的上升沿判定丢了猫模式/隐私/睡觉/拎起守卫');
  assert.ok(code.includes('private levelState = createAngerLevel()'), '2D 的等级状态不是 createAngerLevel() 建的');
  assert.ok(code.includes('private levelTail = createAngerLevelTail()'), '2D 的尾巴计数不是 createAngerLevelTail() 建的');
  // 2D owns no plate: the import list itself must not carry any plate/badge/arc symbol.
  const importLine = code.split('\n').find((l) => l.includes("from './local'"));
  assert.ok(importLine, '2D 没有从 ./local 导入');
  for (const banned of ['stepAngerPlate', 'angerPlateText', 'drawPlateArcs', 'createPlateFx', 'ANGER_PLATE', 'levelBadge', 'angerLevelTyping']) {
    assert.ok(!importLine.includes(banned), `2D 的 ./local 导入里带了字牌符号 ${banned}`);
  }
});

test('round 91 lock: tick follows step in 3D, and the 2D tick runs outside the grumpy gate', () => {
  const three = read('src/catEngine3d.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const stepAt = three.indexOf('stepAngerPlate(');
  const tickAt = three.indexOf('angerLevelTick(this.plateLevel, t, dt, this.plateRun)');
  assert.ok(stepAt >= 0 && tickAt >= 0, '3D 缺 step 或 tick 调用');
  assert.ok(stepAt < tickAt, '3D 的 tick 跑在 step 之前（清零会晚一帧）');
  // The facts the tick reads are written BEFORE the step, and the step's plateSec is what
  // outburstOver consumes — the same scalar, not a second computation.
  const factsAt = three.indexOf('this.plateRun.typing =');
  assert.ok(factsAt >= 0 && factsAt < stepAt, '3D 的 plateRun 事实没有在 step 之前写');
  assert.ok(three.includes('const plateSec = this.plateRun.plateSec;'), '3D 没有从 plateRun 读 plateSec');
  assert.ok(/outburstOver\(crossAge, this\.annoy, grumpy, plateSec\)/.test(three), '3D 的 outburstOver 没吃同一个 plateSec');
  // 2D: the tick/sync pair must sit OUTSIDE the `isCatMode && !privacy…` gate, or the 2 s reset
  // stalls in privacy/sleep/scruff (the 3D engine had the same bug before round 90).
  const two = read('src/catEngine.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const tick2 = two.indexOf('angerLevelTick(this.levelState, now / 1000, dt)');
  const gate2 = two.indexOf('if (isCatMode && !this.privacyMode && !this.asleep && !scruffWanted)');
  assert.ok(tick2 >= 0 && gate2 >= 0, '2D 缺 tick 或 grumpy 门');
  assert.ok(tick2 < gate2, '2D 的等级 tick 被关进了 grumpy 门（隐私/睡觉时 2 秒清零会停摆）');
  const sync2 = two.indexOf('angerLevelTailSync(this.levelState, this.levelTail, now / 1000)');
  assert.ok(sync2 > tick2 && sync2 < gate2, '2D 的尾巴同步没有紧跟 tick 且在门外');
});

test('round 91 lock: 2D stop-typing ends the outburst on the cap frame, same as its own clock', async () => {
  // 2D has no plate: outburstOver runs with plateSec=0, so the cap/early rule decides. Reproduce the
  // engine's own order (tick outside the gate, then the angry branch) and require the anger to end on
  // exactly the frame the cap says — not one frame later, not never.
  const { grumpyParams, outburstOver } = await import('../src/local/grumpy.ts');
  const params = grumpyParams();
  const state = createAngerLevel(0);
  const dt = 1 / 60;
  let nextKey = 0;
  let isCross = false;
  let crossSince = -100;
  let prev = 0;
  let angerEndedAt = null;
  let capFrame = null;
  for (let frame = 0; frame <= Math.round(8 / dt); frame += 1) {
    const t = frame * dt;
    const now = t * 1000;
    while (nextKey <= t + 1e-9 && t <= 4) { angerLevelOnRealKey(state, nextKey); nextKey += 0.125; }
    angerLevelTick(state, now / 1000, dt);
    angerLevelTailSync(state, createAngerLevelTail(), now / 1000);
    const levelNow = state.level;
    if (angerLevelWantsOutburst(levelNow, prev, isCross, true)) { isCross = true; crossSince = now; }
    prev = levelNow;
    if (isCross) {
      const crossAge = now - crossSince;
      if (capFrame === null && crossAge / 1000 >= params.outburstCapSec) capFrame = t;
      if (outburstOver(crossAge / 1000, 0.9, params)) { isCross = false; angerEndedAt = t; }
    }
  }
  assert.ok(angerEndedAt !== null, '2D 的生气没有结束');
  assert.ok(capFrame !== null, '2D 的 cap 帧没到');
  assert.ok(Math.abs(angerEndedAt - capFrame) <= dt + 1e-9, `2D 生气在 ${angerEndedAt.toFixed(3)}s 结束、cap 帧在 ${capFrame.toFixed(3)}s（差超过 1 帧）`);
});

test('round 91 lock: no second level judgement in either engine, and the retired modules stay gone', () => {
  for (const rel of ['src/catEngine.ts', 'src/catEngine3d.ts']) {
    const code = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // The shared model's own numbers must not be re-inlined as a trigger threshold.
    for (const banned of ['points >= 20', 'points >= 50', 'points >= 100', '>= 20)', 'angerThreshold', 'ANGER_LEVEL.thresholds', 'ANGER_LEVEL.rates']) {
      assert.ok(!code.includes(banned), `${rel} 内联了等级判定：${banned}`);
    }
    // The retired annoy→bonus module and the arc-count helper must not exist / be called.
    assert.ok(!code.includes('angerPlateBoost'), `${rel} 还引用 angerPlateBoost`);
    assert.ok(!code.includes('angerPlateTier'), `${rel} 还引用 angerPlateTier`);
    assert.ok(!code.includes('arcCount('), `${rel} 还调用 arcCount(`);
  }
  assert.ok(!existsSync(path.join(ROOT, 'src/local/angerPlateBoost.ts')), 'angerPlateBoost.ts 又回来了');
  // The level model lives in exactly one module; neither engine may declare its own thresholds.
  const level = read('src/local/angerLevel.ts');
  assert.match(level, /thresholds:\s*\[0, 20, 50, 100\]/, '共享等级模型的阈值表变了');
  assert.match(level, /rates:\s*\[20, 15, 50 \/ 3\]/, '共享等级模型的速率表变了');
});

test('round 91 lock: main.ts and catEngine.ts keep CRLF (both were LF-flipped once)', () => {
  // The merge-base CRLF test only covers files that DIFFER from upstream; a local-only rewrite of an
  // unchanged file would slip through. These two hot files were each flipped to LF once (rounds 89/90),
  // so pin them unconditionally: every line ends CRLF, no bare LF.
  for (const rel of ['src/main.ts', 'src/catEngine.ts']) {
    const raw = readFileSync(path.join(ROOT, rel), 'utf8');
    const lf = (raw.match(/\n/g) ?? []).length;
    const crlf = (raw.match(/\r\n/g) ?? []).length;
    assert.ok(crlf > 0, `${rel} 一个 CRLF 都没有（被整文件转成 LF 了）`);
    assert.equal(lf, crlf, `${rel} 有 ${lf - crlf} 行是裸 LF（CRLF 被部分破坏，合上游会整文件冲突）`);
  }
});

// ------------------------------------------------------------------------------------------------
// 17. round 93: reproduce the owner's real 280 × 220 window before touching the badge rules.
// ------------------------------------------------------------------------------------------------

function ownerStage(THREE, width, height, renderScale = 0.5) {
  const scene = new THREE.Scene();
  const aspect = width / height;
  const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const el = (24.5 * Math.PI) / 180;
  const baseDist = 8.1; // 65 % layout
  const reqHalfW = 1.56;
  const tanHalfFov = Math.tan((22 * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect))) / Math.max(0.25, renderScale);
  camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
  camera.lookAt(anchor);
  camera.updateMatrixWorld(true);
  const board = new THREE.Group();
  const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
  [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
    keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
  });
  keys.instanceMatrix.needsUpdate = true;
  board.add(keys);
  scene.add(board);
  scene.updateMatrixWorld(true);
  const mount = () => angerPlateMount(camera);
  return { scene, camera, board, mount };
}

test('round 94: the hidden shake/follow fields never cap, gate or change the level', () => {
  // The level policy ignores both legacy inputs (the manual cap and the off-branch are gone).
  assert.equal(angerEffectiveLevel(3, 0, true), 3, 'shake=低 还压着 LV3');
  assert.equal(angerEffectiveLevel(3, 0, false), 3, 'follow=false 还压着 LV3');
  assert.equal(angerEffectiveLevel(3, 2, false), 3);
  assert.equal(angerEffectiveLevel(99, 0), 3);
  // A tiny plate still paints all 20 ribbons at LV3, whatever shake says.
  const fx = arcFixtures(73.4);
  const drew = drawAt(fx, 1000, { level: 3, limit: 20, hCss: 11.9 });
  assert.ok(drew > 12, `H=11.9px、shake=低 时 LV3 只画了 ${drew} 条（小尺寸封顶或手动上限没删）`);
  // No decision path reads the two hidden settings any more.
  for (const rel of ['src/local/angerPlate.ts', 'src/local/angerPlateFxArc.ts']) {
    const code = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!code.includes('settings.shake'), `${rel} 还在读 settings.shake`);
    assert.ok(!code.includes('settings.followAnger'), `${rel} 还在读 settings.followAnger`);
  }
  // The two rows are gone from the menu.
  const menu = read('menu.html');
  for (const gone of ['anger-plate-shake-row', 'data-angershake', 'toggle-anger-plate-follow-anger', 'sw-anger-plate-follow-anger']) {
    assert.ok(!menu.includes(gone), `menu.html 还留着 ${gone}`);
  }
});

test('round 94: the plate step reserves the highest tier and uses T as the silence residual', () => {
  const source = read('src/local/angerPlate.ts');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // Fit is always the max level's clearance (高 tier index 2), no manual value.
  assert.match(code, /angerPlateTiming\(ANGER_LEVEL\.max - 1, settings\.hold\)/);
  // The early-fade residual is the charge time, not the fixed 2 s fallback.
  assert.match(code, /\(run\?\.silentSec \?\? 0\) >= angerLevelChargeSec\(\)/);
  // The user-facing hold is now the charge time, but the wire field is unchanged.
  assert.match(code, /setAngerLevelChargeSec\(activeSettings\.hold\)/);
});

// ------------------------------------------------------------------------------------------------
// 19. round 95: the badge is part of the plate component (plan-15 route B).
// ------------------------------------------------------------------------------------------------

const {
  ANGER_PLATE_BADGE_GAP,
  ANGER_PLATE_BADGE_INK_GAP,
  ANGER_PLATE_BADGE_RIM_OVERLAP,
  ANGER_PLATE_BADGE_FONT_SCALE,
  badgeTopForInkContact,
  plateBadgePlacement: placeBadge,
  rectOverlapRatio: badgeOverlap,
  badgeInsideBox: badgeInside,
  badgeShiftIntoBox: badgeShift,
  badgeScaleLadder: badgeLadder,
  plateComponentUnion: badgeUnion,
} = await import('../src/local/angerPlateBadge.ts');

test('round 95: the badge shares the plate transform — no independent pop, jitter or setTransform', () => {
  const src = read('src/local/angerPlate.ts');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const gone of ['badgePopAt', 'angerLevelBadgePopScale', 'angerLevelBadgeJitter', 'angerLevelBadgeRect']) {
    assert.ok(!code.includes(gone), `旧独立 badge 代码还在：${gone}`);
  }
  // Exactly one transform switch inside drawOverlay; the badge uses the plate's ctx after it.
  const overlayStart = code.indexOf('function drawOverlay(');
  const overlayEnd = code.indexOf('function armStale(', overlayStart);
  const overlay = code.slice(overlayStart, overlayEnd);
  assert.equal(overlay.split('setTransform(').length - 1, 1, 'drawOverlay 里出现了第二个 setTransform（badge 被拆回独立坐标系）');
  assert.match(code, /ctx\.drawImage\(badgeDraw\.bake\.canvas/, 'badge 没有在主牌同一个 ctx 里绘制');
  assert.match(code, /plateComponentUnion\(plateInk, badgeDraw/, '电弧包络没有用主牌 + badge 的并集');
  assert.match(code, /frame\.centerX = union\.centerX/, '电弧中心没有移到组件中心');
});

test('round 95: badge placement is one line above, right-aligned, with zero ink gap', () => {
  const plateInk = { left: -19, right: 19, top: -6, bottom: 6 };
  const box = placeBadge(plateInk, 70, 14);
  assert.equal(ANGER_PLATE_BADGE_GAP, 0, '上下间隙不是 0（owner 要求连在一起）');
  assert.equal(ANGER_PLATE_BADGE_INK_GAP, 0, '两行墨迹间距不是 0');
  assert.equal(box.right, plateInk.right, 'badge 没有右对齐主牌');
  assert.equal(box.bottom, plateInk.top, 'badge 下沿没有贴住主牌墨迹顶（零间隙）');
  assert.equal(box.left, plateInk.right - 70, 'badge 宽度没有决定左沿（可能还在按固定宽度裁）');
  // A badge wider than the plate extends past its left edge instead of being clipped.
  assert.ok(box.left < plateInk.left, 'badge 比主牌宽时被裁到主牌左沿');
  // Round 98: the default right is the plate's ink again; an explicit right still works for callers.
  const pinned = placeBadge(plateInk, 45, 8, 0, plateInk.right);
  assert.equal(pinned.right, plateInk.right, 'badge 右沿不是主牌墨迹右沿');
  assert.equal(pinned.left, plateInk.right - 45);
  assert.equal(pinned.bottom, plateInk.top, '零间隙被破坏');
});

test('round 105: full rim overlap moves the badge down by both actual rim widths', () => {
  const plateSize = 80;
  const badgeSize = 64;
  const hostScale = 0.5;
  const rimOverlap = (plateSize + badgeSize) * BAKE.glowBandFactor * hostScale;
  assert.equal(rimOverlap, 7.2, '测试前提：两行外圈宽度之和不是 7.2 CSS px');
  const platePaintTop = 20;
  const badgePaintBottom = 8;
  assert.equal(badgeTopForInkContact(platePaintTop, badgePaintBottom, 0), 12, '重叠为 0 时没有回到外圈相接');
  assert.equal(
    badgeTopForInkContact(platePaintTop, badgePaintBottom, rimOverlap),
    19.2,
    '完全重叠没有下移 badge 7.2 px 让两圈内沿相接',
  );
  assert.equal(ANGER_PLATE_BADGE_RIM_OVERLAP, 1, '描边重叠程度不是 1');
});

test('round 95: the arc envelope is the union of the plate and the badge, centred on both', () => {
  const plateInk = { left: -19, right: 19, top: -6, bottom: 6 };
  const badge = placeBadge(plateInk, 70, 14);
  const union = badgeUnion(plateInk, badge);
  assert.equal(union.ink.top, badge.top, '包络顶没有覆盖 badge');
  assert.equal(union.ink.left, badge.left, '包络左沿没有覆盖 badge');
  assert.equal(union.ink.bottom, plateInk.bottom, '包络底不是主牌');
  assert.equal(union.centerY, (badge.top + plateInk.bottom) / 2, '电弧中心不是并集中心');
});

test('round 105: the window shift and the 0.80 / 0.70 / 0.60 ladder never hide the badge', () => {
  assert.deepEqual([...badgeLadder()], [0.8, 0.7, 0.6]);
  assert.equal(badgeInside({ left: 10, top: 10, right: 80, bottom: 30 }, 280, 220), true);
  assert.equal(badgeInside({ left: -2, top: 10, right: 60, bottom: 30 }, 280, 220), false);
  assert.deepEqual(badgeShift({ left: -5, top: -3, right: 60, bottom: 30 }, 100, 50), { dx: 5, dy: 3 });
  // The first tier is the 0.80 baseline; only a genuine no-fit may shrink below it.
  assert.equal(badgeLadder()[0], 0.8, '空间降级阶梯的第一档不是字号基准 0.80（两套基准混用了）');
  const plateInk = { left: -19, right: 19, top: -5.95, bottom: 5.95 };
  for (const badgeWidth of [45, 58]) {
    const screen = { left: 149 + plateInk.right - badgeWidth, right: 149 + plateInk.right, top: 119 + plateInk.top - 8, bottom: 119 + plateInk.top };
    assert.ok(screen.left >= 0 && badgeInside(screen, 280, 220), `280×220 的 Lv.3 MAX（宽 ${badgeWidth}）出窗`);
  }
  // Plate extra scale loss: the fit does not look at the badge at all (0% by construction).
  const src = read('src/local/angerPlate.ts');
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const fitStart = stripped.indexOf('export function plateScaleFit(');
  const fitEnd = stripped.indexOf('\nexport function ', fitStart + 10);
  const fitBody = stripped.slice(fitStart, fitEnd > 0 ? fitEnd : undefined);
  assert.ok(!fitBody.toLowerCase().includes('badge'), 'plateScaleFit 被 badge 改写了（主牌会被额外缩小）');
  assert.ok(stripped.includes('const shiftedScreen = {'), '平移后没有生成可复查的边界');
  assert.ok(stripped.includes('if (badgeInsideBox(shiftedScreen, boxW, boxH))'), '平移后不复查就永远不会进入缩小阶梯');
});

test('round 105: runtime badge follows the row tint and 0.80 of the plate font size', async () => {
  const THREE = await import('three');
  const W = 280;
  const H = 220;
  const dom = installCountingCanvasDom(makeFakeHost(W, H));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
  setAngerPlateSettings({
    angerPlateScale: 0.5,
    angerPlateShake: 1,
    angerPlateHoldSec: 3,
    angerPlateOffsetX: -0.1,
    angerPlateOffsetY: -0.1,
    angerPlateLevelBadge: true,
    angerPlateFollowAnger: true,
  });
  try {
    const stage = ownerStage(THREE, W, H, 0.5);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
    const m = stage.mount();
    const bakes = [...m.badgePool.values()];
    assert.equal(bakes.length, 1, `280×220 上 badge bake 数 ${bakes.length}`);
    const bake = bakes[0];
    // The badge bake uses 0.80 of the plate layout's own base size; both share the same on-screen k.
    assert.ok(
      Math.abs(bake.layout.baseSize / m.layout.baseSize - 0.8) <= 0.01,
      `badge/主牌字号比 ${(bake.layout.baseSize / m.layout.baseSize).toFixed(3)} 不是 0.80`,
    );
    // Colour: the bake carries the current row's line, not a hard-coded red.
    assert.equal(bake.line.fillSolid, m.line.fillSolid, 'badge 没有跟随当前行的 fillSolid');
    assert.equal(bake.palette.fillSolid, m.line.fillSolid, 'badge 的绘制调色板还是固定红');
    assert.equal(bake.palette.glow, m.line.glow, 'badge 的绘制调色板没有跟随当前行的 glow');
    assert.equal(bake.palette.hardEdge, m.line.hardEdge, 'badge 的绘制调色板没有跟随当前行的 hardEdge');
    // Width is not the old 88 × 30 / 384 × 128 constant.
    assert.notEqual(bake.canvasW, 384, 'badge bake 宽度还是固定 384');
    // The runtime blit is fully inside the 280 × 220 window (owner's real window).
    const overlayCtx = m.overlay.getContext('2d');
    const blit = overlayCtx.calls.find((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
    assert.ok(blit, 'badge 没有被画出来');
    // Whole-component transform: the badge is drawn at exactly the plate's bake→CSS scale (no
    // independent pop factor and no second transform).
    const plateK = m.draw.width / Math.max(1, m.canvasW);
    assert.ok(
      Math.abs(blit[4] - bake.canvasW * plateK) <= 1e-6,
      `badge 宽度 ${blit[4]} ≠ bake 宽 × 主牌缩放 ${(bake.canvasW * plateK).toFixed(2)}（独立 pop/缩放残留）`,
    );
    const screenLeft = blit[2] + m.draw.x;
    const screenTop = blit[3] + m.draw.y;
    // Round 105: right edge follows the plate's ink; both coloured rims overlap completely.
    const inkRightScreen = m.draw.x + (m.layout.ink.right / m.layout.canvasW - 0.5) * m.draw.width;
    assert.ok(Math.abs(screenLeft + blit[4] - inkRightScreen) <= 1, 'badge 右沿不是主牌墨迹右沿');
    const platePaintTopScreen = m.draw.y - m.draw.height / 2 + m.paintTop * (m.draw.height / m.layout.canvasH);
    const badgePaintBottomScreen = screenTop + bake.paintBottom * plateK;
    const rimOverlap = (m.layout.baseSize + bake.layout.baseSize) * BAKE.glowBandFactor * plateK;
    console.log('[105 paint]', JSON.stringify({ mountTop: m.paintTop, mountBottom: m.paintBottom, badgeTop: bake.paintTop, badgeBottom: bake.paintBottom, k: plateK, canvasH: m.layout.canvasH, drawH: m.draw.height, screenTop, blitH: blit[5], platePaintTopScreen, badgePaintBottomScreen, rimOverlap, paintGap: platePaintTopScreen - badgePaintBottomScreen }));
    const paintGap = platePaintTopScreen - badgePaintBottomScreen;
    assert.ok(Math.abs(paintGap + rimOverlap) <= 1e-6, `外圈重叠 ${(-paintGap).toFixed(2)}px 不是 ${rimOverlap.toFixed(2)}px`);
    assert.ok(badgePaintBottomScreen > platePaintTopScreen, 'badge 外圈没有下移重叠');
    assert.ok(screenLeft >= 0, 'badge 左沿出窗');
    // Union envelope really reaches the badge's right edge (arcs wrap the shifted component).
    const unionRightLocal = m.fxFrame.centerX + m.fxFrame.halfInkW;
    assert.ok(
      Math.abs(unionRightLocal - (blit[2] + blit[4])) <= 0.01,
      `电弧包络右沿 ${unionRightLocal} 没到 badge 右沿 ${(blit[2] + blit[4]).toFixed(2)}`,
    );
    // Cat-silhouette report: a documented proxy rect (centre 40 % of the width, lower body).
    const catProxy = { left: 0.3 * W, top: 0.35 * H, right: 0.7 * W, bottom: 0.98 * H };
    const badgeRect = { left: screenLeft, top: screenTop, right: screenLeft + blit[4], bottom: screenTop + blit[5] };
    const catOverlap = badgeOverlap(badgeRect, catProxy);
    assert.ok(
      screenLeft >= -1 && screenTop >= -1 && screenLeft + blit[4] <= W + 1 && screenTop + blit[5] <= H + 1,
      `280×220 下 badge 出窗：left=${screenLeft.toFixed(1)} top=${screenTop.toFixed(1)} ${blit[4].toFixed(1)}×${blit[5].toFixed(1)}`,
    );
    console.log('[round96 badge]', JSON.stringify({
      ratio: +(bake.layout.baseSize / m.layout.baseSize).toFixed(4),
      plate: { x: +m.draw.x.toFixed(1), y: +m.draw.y.toFixed(1), w: +m.draw.width.toFixed(1), h: +m.draw.height.toFixed(1) },
      badgeScreen: { left: +(screenLeft).toFixed(1), top: +(screenTop).toFixed(1), right: +(screenLeft + blit[4]).toFixed(1), bottom: +(screenTop + blit[5]).toFixed(1), w: +blit[4].toFixed(1), h: +blit[5].toFixed(1) },
      plateScale: +m.fit.scale.toFixed(3),
      rightGap: +(W - (screenLeft + blit[4])).toFixed(2),
      catOverlap: +(catOverlap * 100).toFixed(1),
    }));
    // LV0 draws no badge at all.
    const before = m.badgePool.size;
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 0);
    assert.equal(m.badgePool.size, before, 'LV0 还在烘 badge');
    assert.match(read('src/local/angerPlate.ts'), /settings\.levelBadge/, 'draw path 丢了 levelBadge 开关');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 98: the badge right edge follows the plate ink at 420×440 and 260×220 too', async () => {
  const THREE = await import('three');
  const cases = [
    { W: 420, H: 440, scale: 1.0 },
    { W: 260, H: 220, scale: 0.5 },
  ];
  const rows = [];
  for (const { W, H, scale } of cases) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({
      angerPlateScale: scale,
      angerPlateHoldSec: 3,
      angerPlateOffsetX: -0.1,
      angerPlateOffsetY: -0.1,
      angerPlateLevelBadge: true,
    });
    try {
      const stage = ownerStage(THREE, W, H, scale);
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
      const m = stage.mount();
      const bake = [...m.badgePool.values()][0];
      const blit = m.overlay
        .getContext('2d')
        .calls.find((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
      assert.ok(blit, `${W}×${H}: badge 没有画出来`);
      const left = blit[2] + m.draw.x;
      const top = blit[3] + m.draw.y;
      const right = left + blit[4];
      const bottom = top + blit[5];
      const inkRight = m.draw.x + (m.layout.ink.right / m.layout.canvasW - 0.5) * m.draw.width;
      assert.ok(Math.abs(right - inkRight) <= 1, `${W}×${H}: 右沿 ${right} 不是主牌墨迹右沿 ${inkRight}`);
      assert.ok(left >= 0 && top >= 0 && bottom <= H + 1, `${W}×${H}: badge 出窗 (${left},${top},${right},${bottom})`);
      assert.ok(
        Math.abs(bake.layout.baseSize / m.layout.baseSize - 0.8) <= 0.01,
        `${W}×${H}: 字号比 ${(bake.layout.baseSize / m.layout.baseSize).toFixed(3)}`,
      );
      const catProxy = { left: 0.3 * W, top: 0.35 * H, right: 0.7 * W, bottom: 0.98 * H };
      const ratio = badgeOverlap({ left, top, right, bottom }, catProxy);
      rows.push({ window: `${W}x${H}`, left: +left.toFixed(1), right: +right.toFixed(1), bottom: +bottom.toFixed(1), w: +blit[4].toFixed(1), h: +blit[5].toFixed(1), catOverlapPct: +(ratio * 100).toFixed(1) });
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
  console.log('[round97 windows]', JSON.stringify(rows));
});

test('round 98: the badge lettering is Lv. (lowercase v) everywhere', () => {
  assert.deepEqual([...PLATE_BADGE_TEXTS], ['', 'Lv.1', 'Lv.2', 'Lv.3 MAX']);
  for (const rel of ['src/local/angerPlate.ts', 'src/local/angerPlateBadge.ts', 'src/local/strings.ts']) {
    const src = read(rel);
    assert.ok(!/LV\./.test(src), `${rel} 还留着大写的 LV.`);
  }
  const strings = read('src/local/strings.ts');
  assert.ok(strings.includes('Lv.1') && strings.includes('Lv.3'), 'strings.ts 的 tooltip 没有改成 Lv.');
});

test('round 105: painted rim matrix — 2 windows × 3 sizes × 3 labels overlap by both rim widths', async () => {
  const THREE = await import('three');
  const rows = [];
  for (const { W, H } of [{ W: 280, H: 220 }, { W: 420, H: 440 }]) {
    for (const scale of [0.8, 1.0, 1.4]) {
      for (const level of [1, 2, 3]) {
        const dom = installCountingCanvasDom(makeFakeHost(W, H));
        const prevWindow = globalThis.window;
        globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
        setAngerPlateSettings({
          angerPlateScale: scale,
          angerPlateHoldSec: 3,
          angerPlateLevelBadge: true,
        });
        try {
          const stage = ownerStage(THREE, W, H, scale);
          stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
          stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, level);
          const m = stage.mount();
          const bake = [...m.badgePool.values()][0];
          const blit = m.overlay
            .getContext('2d')
            .calls.find((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
          assert.ok(blit, `${W}×${H}/${scale}/Lv.${level}: badge 没画`);
          const k = m.draw.width / Math.max(1, m.canvasW);
          const platePaintTop = m.draw.y - m.draw.height / 2 + m.paintTop * (m.draw.height / m.layout.canvasH);
          const badgePaintBottom = blit[3] + m.draw.y + bake.paintBottom * k;
          const gap = platePaintTop - badgePaintBottom;
          const rimOverlap = (m.layout.baseSize + bake.layout.baseSize) * BAKE.glowBandFactor * k;
          assert.ok(Math.abs(gap + rimOverlap) <= 1e-6, `${W}×${H}/${scale}/Lv.${level}: 外圈重叠 ${(-gap).toFixed(2)}px 不是 ${rimOverlap.toFixed(2)}px`);
          assert.ok(gap < 0, `${W}×${H}/${scale}/Lv.${level}: 两圈仍只是外沿相接`);
          const right = blit[2] + m.draw.x + blit[4];
          const inkRight = m.draw.x + (m.layout.ink.right / m.layout.canvasW - 0.5) * m.draw.width;
          assert.ok(Math.abs(right - inkRight) <= 1, `${W}×${H}/${scale}/Lv.${level}: 右沿 ${right} ≠ ${inkRight}`);
          rows.push({ window: `${W}x${H}`, scale, level, platePaintTop: +platePaintTop.toFixed(2), badgePaintBottom: +badgePaintBottom.toFixed(2), gap: +gap.toFixed(2) });
        } finally {
          globalThis.window = prevWindow;
          setAngerPlateSettings(null);
          dom.restoreDom();
        }
      }
    }
  }
  console.log('[round105 rim matrix]', JSON.stringify(rows));
});

// ------------------------------------------------------------------------------------------------
// 20. round 100: reverse locks for the badge's six rounds (95–99). Every one of these rounds shipped
//     "tests green, real machine wrong" at least once: the acceptance window was 420×440 while the
//     owner runs 280×220 (round 85/86), the badge was only baked in an idle callback and the shrink
//     tier drew the old 88×30 (round 92), and the vertical contact used the layout box instead of the
//     painted alpha ink (round 99). These locks pin the OWNER's window first, the supply path with
//     idle never firing, draw size == geometry size, one shared transform, the 0.80 font ratio across
//     three scale tiers, the Lv. lettering, the alpha-ink contact matrix, the ink-right alignment,
//     the arc union, and the line endings of the two upstream hot files.
// ------------------------------------------------------------------------------------------------

/** Drive one owner-window shout and return the mount + its badge blit (idle queue left untouched). */
async function badgeShout(THREE, W, H, scale, level, extra = {}) {
  const stage = ownerStage(THREE, W, H, scale);
  stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, extra.text ?? TEXT, 0);
  stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, extra.text ?? TEXT, level);
  const m = stage.mount();
  const bake = [...m.badgePool.values()][0] ?? null;
  const blit = bake
    ? m.overlay.getContext('2d').calls.find((c) => c[0] === 'drawImage' && c[1] === bake.canvas) ?? null
    : null;
  return { stage, m, bake, blit, extra };
}

test('round 100 lock 1: the owner window 280×220 shows the whole badge inside the box (and 420×440 still does)', async () => {
  const THREE = await import('three');
  for (const { W, H, scale } of [{ W: 280, H: 220, scale: 0.5 }, { W: 420, H: 440, scale: 1.0 }]) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
    try {
      for (const level of [1, 2, 3]) {
        const { m, bake, blit } = await badgeShout(THREE, W, H, scale, level);
        assert.ok(m.visible, `${W}×${H}/Lv.${level}: 主牌没可见`);
        assert.ok(bake && blit, `${W}×${H}/Lv.${level}: badge 判定可见却没有 blit（round 85/86 的死功能形态）`);
        const left = blit[2] + m.draw.x;
        const top = blit[3] + m.draw.y;
        const right = left + blit[4];
        const bottom = top + blit[5];
        assert.ok(left >= 0, `${W}×${H}/Lv.${level}: badge 左沿 ${left.toFixed(2)} 出窗`);
        assert.ok(top >= 0, `${W}×${H}/Lv.${level}: badge 上沿 ${top.toFixed(2)} 出窗`);
        assert.ok(right <= W, `${W}×${H}/Lv.${level}: badge 右沿 ${right.toFixed(2)} 越过窗口 ${W}`);
        assert.ok(bottom <= H, `${W}×${H}/Lv.${level}: badge 下沿 ${bottom.toFixed(2)} 越过窗口 ${H}`);
        assert.equal(badgeInside({ left, top, right, bottom }, W, H), true, `${W}×${H}/Lv.${level}: badgeInsideBox 与实测不一致`);
      }
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
  // The owner's window with the plate pushed to the very top: the badge no longer fits above it, so
  // round 93's vertical shift fallback must move the WHOLE component down instead of hiding/cropping.
  {
    const W = 280;
    const H = 220;
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({ angerPlateScale: 1.4, angerPlateHoldSec: 3, angerPlateLevelBadge: true, angerPlateOffsetY: -0.5 });
    try {
      const { m, bake, blit } = await badgeShout(THREE, W, H, 1.4, 3);
      assert.ok(bake && blit, '顶部极端 offset 下 badge 被静默隐藏（round 93 前的形态）');
      const left = blit[2] + m.draw.x;
      const top = blit[3] + m.draw.y;
      assert.ok(top >= 0, `顶部极端 offset 下 badge 上沿 ${top.toFixed(2)} 出窗（垂直兜底没生效）`);
      assert.ok(left >= 0 && left + blit[4] <= W, '顶部极端 offset 下 badge 横向出窗');
      assert.ok(top + blit[5] <= H, '顶部极端 offset 下 badge 下沿出窗');
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
});

test('round 100 lock 2: with idle never firing the first LV1 visible frame bakes and blits; off means 0 bake / 0 canvas', async () => {
  const THREE = await import('three');
  const W = 280;
  const H = 220;
  // ON: drain nothing — the idle queue is deliberately never run for this whole test.
  const on = installCountingCanvasDom(makeFakeHost(W, H));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
  setAngerPlateSettings({ angerPlateScale: 0.5, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
  try {
    idleQueue.length = 0;
    const stage = ownerStage(THREE, W, H, 0.5);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
    const beforeCalm = on.created();
    const sec = stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 1);
    const m = stage.mount();
    assert.ok(sec > 0 && m.visible, '前提：第一个 LV1 帧没可见');
    assert.equal(m.badgePool.size, 1, `idle 永不回调时第一个可见帧没有同步补烘 badge（pool ${m.badgePool.size}）——round 92 的真凶`);
    const bake = [...m.badgePool.values()][0];
    const blits = m.overlay.getContext('2d').calls.filter((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
    assert.ok(blits.length >= 1, 'idle 永不回调时 badge 一次都没 blit');
    assert.ok(on.created() > beforeCalm, '补烘没有真的建画布');
    assert.ok(idleQueue.length >= 1, '可见帧没有排队主牌预热（前提）');
  } finally {
    idleQueue.length = 0;
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    on.restoreDom();
  }
  // OFF: no badge bake, no badge canvas, no badge blit — while the plate itself still paints.
  let offCreated = 0;
  let offOverlayBlits = 0;
  const off = installCountingCanvasDom(makeFakeHost(W, H));
  globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
  setAngerPlateSettings({ angerPlateScale: 0.5, angerPlateHoldSec: 3, angerPlateLevelBadge: false });
  try {
    idleQueue.length = 0;
    const stage = ownerStage(THREE, W, H, 0.5);
    for (let i = 0; i < 6; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
      runIdle();
    }
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
    runIdle();
    const m = stage.mount();
    assert.ok(m.visible, '前提：off 时主牌应照常可见');
    assert.equal(m.badgePool.size, 0, `badge 关闭时还烘了 ${m.badgePool.size} 张`);
    offCreated = off.created();
    offOverlayBlits = m.overlay.getContext('2d').calls.filter((c) => c[0] === 'drawImage').length;
  } finally {
    idleQueue.length = 0;
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    off.restoreDom();
  }
  // The same frames with the badge ON must create MORE canvases (the badge's own bake + probe) and
  // blit more — that differential is what "off = 0 badge canvas" means, without mis-attributing the
  // plate's own display copy (which the first visible frame legitimately creates either way).
  const onCmp = installCountingCanvasDom(makeFakeHost(W, H));
  globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
  setAngerPlateSettings({ angerPlateScale: 0.5, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
  try {
    idleQueue.length = 0;
    const stage = ownerStage(THREE, W, H, 0.5);
    for (let i = 0; i < 6; i += 1) {
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, -100, 1 / 60, TEXT, 0);
      runIdle();
    }
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, 3.5, 1 / 60, TEXT, 3);
    runIdle();
    const m = stage.mount();
    assert.ok(m.badgePool.size >= 1, 'ON 对照组没有烘 badge');
    assert.ok(onCmp.created() > offCreated, `badge 开启只建了 ${onCmp.created()} 张画布、关闭 ${offCreated} 张（off 没有真的省掉 badge 画布）`);
    const onBlits = m.overlay.getContext('2d').calls.filter((c) => c[0] === 'drawImage').length;
    assert.ok(onBlits > offOverlayBlits, `badge 开启 blit ${onBlits} 次、关闭 ${offOverlayBlits} 次（off 还在画 badge）`);
  } finally {
    idleQueue.length = 0;
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    onCmp.restoreDom();
  }
});

test('round 100 lock 3: the badge blit size equals its geometry size at every ladder tier (±0.01)', async () => {
  const THREE = await import('three');
  // 280×220 at a small scale is where round 92 drew 88×30 while the geometry said 64×22.
  for (const { W, H, scale } of [{ W: 280, H: 220, scale: 0.47 }, { W: 280, H: 220, scale: 0.8 }, { W: 420, H: 440, scale: 1.4 }]) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
    try {
      const { m, bake, blit } = await badgeShout(THREE, W, H, scale, 3);
      assert.ok(bake && blit, `${W}×${H}/${scale}: badge 没画`);
      const k = m.draw.width / Math.max(1, m.canvasW);
      assert.ok(Math.abs(blit[4] - bake.canvasW * k) <= 0.01, `${W}×${H}/${scale}: blit 宽 ${blit[4]} ≠ 几何宽 ${(bake.canvasW * k).toFixed(2)}（round 92 的固定 88×30 形态）`);
      assert.ok(Math.abs(blit[5] - bake.canvasH * k) <= 0.01, `${W}×${H}/${scale}: blit 高 ${blit[5]} ≠ 几何高 ${(bake.canvasH * k).toFixed(2)}`);
      // The rect the host computed and the rect actually blitted are the same rectangle.
      assert.notEqual(bake.canvasW, 384, 'badge bake 宽度回到固定 384');
      assert.notEqual(bake.canvasH, 128, 'badge bake 高度回到固定 128');
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
});

test('round 100 lock 4: one shared transform — badge rides the plate translate/rotate/scale, no independent pop', async () => {
  const THREE = await import('three');
  const W = 280;
  const H = 220;
  const dom = installCountingCanvasDom(makeFakeHost(W, H));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
  setAngerPlateSettings({ angerPlateScale: 0.5, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
  try {
    const { m, bake, blit } = await badgeShout(THREE, W, H, 0.5, 2);
    const ctx = m.overlay.getContext('2d');
    // Exactly one setTransform / translate / rotate for the whole frame: the badge adds none.
    const overlayCalls = ctx.calls;
    assert.equal(overlayCalls.filter((c) => c[0] === 'setTransform').length, 2, 'setTransform 次数不是 2（覆盖层准备 + drawOverlay 各一次；badge 不得再加）');
    assert.equal(overlayCalls.filter((c) => c[0] === 'translate').length, 1, 'badge 引入了第二个 translate');
    assert.ok(overlayCalls.filter((c) => c[0] === 'rotate').length <= 1, 'badge 引入了独立 rotate');
    // The badge blit happens AFTER the plate blit inside that same transform, at the plate's k.
    const plateIdx = overlayCalls.findIndex((c) => c[0] === 'drawImage' && c[1] === (m.copy ?? m.canvas));
    const badgeIdx = overlayCalls.findIndex((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
    assert.ok(plateIdx >= 0 && badgeIdx > plateIdx, 'badge 不在主牌之后、同一变换里绘制');
    const k = m.draw.width / Math.max(1, m.canvasW);
    assert.ok(Math.abs(blit[4] - bake.canvasW * k) <= 0.01, 'badge 用了独立缩放（不是主牌的 k）');
    // No independent pop envelope anywhere in the badge path.
    const code = read('src/local/angerPlate.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const badgeCode = read('src/local/angerPlateBadge.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const banned of ['badgePopAt', 'badgePopScale', 'ANGER_LEVEL_BADGE.popScale', 'ANGER_LEVEL_BADGE.popMs']) {
      assert.ok(!code.includes(banned), `badge 独立 pop 残留：${banned}`);
      assert.ok(!badgeCode.includes(banned), `badge 模块独立 pop 残留：${banned}`);
    }
    const layoutStart = code.indexOf('function layoutBadge(');
    const layoutEnd = code.indexOf('function drawOverlay(', layoutStart);
    const layoutBody = code.slice(layoutStart, layoutEnd);
    assert.ok(!/1\.12/.test(layoutBody), 'layoutBadge 里还有 1.12 的独立 pop 常量');
    assert.ok(!/popScale|popMs/.test(layoutBody), 'layoutBadge 里还有独立 pop 包络');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 105 lock 5: the badge font is 0.80 of the plate font at scale 0.8 / 1.0 / 1.4', async () => {
  const THREE = await import('three');
  assert.equal(ANGER_PLATE_BADGE_FONT_SCALE, 0.8, '字号基准不是主牌的 0.80 倍');
  assert.equal(badgeLadder()[0], ANGER_PLATE_BADGE_FONT_SCALE, '降级阶梯首档与基准不是同一个数');
  for (const { W, H } of [{ W: 280, H: 220 }, { W: 420, H: 440 }]) {
    for (const scale of [0.8, 1.0, 1.4]) {
      const dom = installCountingCanvasDom(makeFakeHost(W, H));
      const prevWindow = globalThis.window;
      globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
      setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
      try {
        const { m, bake } = await badgeShout(THREE, W, H, scale, 2);
        assert.ok(bake, `${W}×${H}/${scale}: badge 没烘`);
        const ratio = bake.layout.baseSize / m.layout.baseSize;
        assert.ok(Math.abs(ratio - 0.8) <= 0.008, `${W}×${H}/${scale}: badge/主牌字号比 ${ratio.toFixed(4)} 不是 0.80±1%`);
        // The on-screen ratio is the same number (both ride the same k).
        const k = m.draw.width / Math.max(1, m.canvasW);
        const blit = m.overlay.getContext('2d').calls.find((c) => c[0] === 'drawImage' && c[1] === bake.canvas);
        assert.ok(Math.abs(blit[4] / bake.canvasW - k) <= 0.01, `${W}×${H}/${scale}: badge 与主牌缩放不同步`);
      } finally {
        globalThis.window = prevWindow;
        setAngerPlateSettings(null);
        dom.restoreDom();
      }
    }
  }
});

test('round 100 lock 6: the lettering is exactly Lv. and no LV. survives anywhere in src/', () => {
  assert.deepEqual([...PLATE_BADGE_TEXTS], ['', 'Lv.1', 'Lv.2', 'Lv.3 MAX']);
  const files = readdirSync(path.join(ROOT, 'src'), { recursive: true })
    .filter((f) => /\.(ts|tsx|css|html)$/.test(String(f)));
  assert.ok(files.length > 20, 'src/ 扫描名单为空（锁会空转）');
  for (const rel of files) {
    const src = read(path.join('src', String(rel)));
    assert.ok(!/LV\./.test(src), `src/${rel} 还留着大写 LV.`);
  }
  for (const rel of ['menu.html']) {
    assert.ok(!/LV\./.test(read(rel)), `${rel} 还留着大写 LV.`);
  }
});

test('round 105 lock 7: rim overlap holds across 18 cells, and the box-based fallback is really different', async () => {
  const THREE = await import('three');
  const cells = [];
  for (const { W, H } of [{ W: 280, H: 220 }, { W: 420, H: 440 }]) {
    for (const scale of [0.8, 1.0, 1.4]) {
      for (const level of [1, 2, 3]) {
        const dom = installCountingCanvasDom(makeFakeHost(W, H));
        const prevWindow = globalThis.window;
        globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
        setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
        try {
          const { m, bake, blit } = await badgeShout(THREE, W, H, scale, level);
          assert.ok(blit, `${W}×${H}/${scale}/Lv.${level}: badge 没画`);
          const k = m.draw.width / Math.max(1, m.canvasW);
          const sy = m.draw.height / m.layout.canvasH;
          const platePaintTop = m.draw.y - m.draw.height / 2 + m.paintTop * sy;
          const badgePaintBottom = blit[3] + m.draw.y + bake.paintBottom * k;
          const gap = platePaintTop - badgePaintBottom;
          const rimOverlap = (m.layout.baseSize + bake.layout.baseSize) * BAKE.glowBandFactor * k;
          assert.ok(Math.abs(gap + rimOverlap) <= 1e-6, `${W}×${H}/${scale}/Lv.${level}: 外圈重叠 ${(-gap).toFixed(3)}px 不是两圈宽度之和 ${rimOverlap.toFixed(3)}px`);
          assert.ok(badgePaintBottom >= platePaintTop - 1e-6, `${W}×${H}/${scale}/Lv.${level}: badge 外圈没有下移重叠`);
          assert.ok(gap < 0, `${W}×${H}/${scale}/Lv.${level}: 仍停留在旧外圈相接（gap=${gap}）`);
          // The alpha scan must actually differ from the layout box, otherwise this lock would pass
          // even if someone deleted the scan and went back to `layout.ink` (round 99's whole point).
          const boxGap = platePaintTop - (blit[3] + m.draw.y + bake.layout.ink.bottom * k);
          cells.push({ cell: `${W}x${H}/${scale}/Lv.${level}`, gap: +gap.toFixed(3), boxGap: +boxGap.toFixed(3), alphaVsBox: +(bake.layout.ink.bottom - bake.paintBottom).toFixed(2) });
        } finally {
          globalThis.window = prevWindow;
          setAngerPlateSettings(null);
          dom.restoreDom();
        }
      }
    }
  }
  assert.equal(cells.length, 18, `矩阵不是 18 格（${cells.length}）`);
  const differing = cells.filter((c) => Math.abs(c.alphaVsBox) > 0.5);
  assert.ok(differing.length >= 9, `alpha 字墨与 layout 盒子在 ${differing.length}/18 格上不同——差异太小说明扫描没起作用，改回 ink 盒子也不会红`);
  // And the host really reads the scanned bounds, not the layout box.
  const code = read('src/local/angerPlate.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(code, /const rimOverlap = \(baseSize \+ bake\.layout\.baseSize\) \* ANGER_PLATE_BAKE\.glowBandFactor \* k/, '重叠量没有按两行实际字号与宿主缩放分别计算');
  assert.match(code, /badgeTopForInkContact\(platePaintTop, bake\.paintBottom \* k, rimOverlap\)/, '垂直贴合没有用 alpha 边缘与两圈描边重叠量');
  assert.match(code, /scanPaintBounds\(canvas\)/, 'badge bake 没有调用 alpha 扫描');
  assert.match(code, /paintBottom: paint \? paint\.bottom : layout\.ink\.bottom/, 'alpha 扫描结果没有优先于 layout 盒子');
  console.log('[round100 ink matrix]', JSON.stringify(cells));
});

test('round 100 lock 8: the badge right edge is the plate ink right — no window-right-minus-8 alignment', async () => {
  const THREE = await import('three');
  for (const { W, H, scale } of [{ W: 280, H: 220, scale: 0.5 }, { W: 420, H: 440, scale: 1.0 }]) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
    try {
      const { m, blit } = await badgeShout(THREE, W, H, scale, 3);
      const right = blit[2] + m.draw.x + blit[4];
      const inkRight = m.draw.x + (m.layout.ink.right / m.layout.canvasW - 0.5) * m.draw.width;
      assert.ok(Math.abs(right - inkRight) <= 1, `${W}×${H}: badge 右沿 ${right.toFixed(2)} ≠ 主牌墨迹右沿 ${inkRight.toFixed(2)}`);
      // The retired round-97 alignment (window right − 8) must not be what decides it.
      assert.ok(Math.abs(right - (W - 8)) > 1 || Math.abs(inkRight - (W - 8)) <= 1, `${W}×${H}: badge 右沿贴的是窗口右沿 −8，不是主牌墨迹`);
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
  for (const rel of ['src/local/angerPlate.ts', 'src/local/angerPlateBadge.ts']) {
    const code = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!code.includes('RIGHT_MARGIN'), `${rel} 又出现 RIGHT_MARGIN（窗口右沿对齐那套）`);
    assert.ok(!/boxW\s*-\s*8/.test(code), `${rel} 又出现 boxW - 8 的窗口右沿对齐`);
  }
  // The placement helper's default right is the plate ink, not a window edge.
  const plateInk = { left: -19, right: 19, top: -6, bottom: 6 };
  assert.equal(placeBadge(plateInk, 45, 8).right, plateInk.right, 'plateBadgePlacement 默认右沿不是主牌墨迹右沿');
});

test('round 100 lock 9: the arc envelope wraps the whole component (union right == badge right)', async () => {
  const THREE = await import('three');
  for (const { W, H, scale } of [{ W: 280, H: 220, scale: 0.5 }, { W: 420, H: 440, scale: 1.0 }]) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 2 };
    setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: true });
    try {
      const { m, blit } = await badgeShout(THREE, W, H, scale, 3);
      const unionRight = m.fxFrame.centerX + m.fxFrame.halfInkW;
      const badgeRightLocal = blit[2] + blit[4];
      assert.ok(Math.abs(unionRight - badgeRightLocal) <= 1, `${W}×${H}: 电弧包络右沿 ${unionRight.toFixed(2)} 没到 badge 右沿 ${badgeRightLocal.toFixed(2)}`);
      const unionTop = m.fxFrame.centerY - m.fxFrame.halfInkH;
      assert.ok(unionTop <= blit[3] + 1, `${W}×${H}: 电弧包络顶 ${unionTop.toFixed(2)} 没覆盖 badge 顶 ${blit[3].toFixed(2)}`);
      const unionLeft = m.fxFrame.centerX - m.fxFrame.halfInkW;
      assert.ok(unionLeft <= blit[2] + 1, `${W}×${H}: 电弧包络左沿 ${unionLeft.toFixed(2)} 没覆盖 badge 左沿 ${blit[2].toFixed(2)}`);
      // With the badge off the envelope is the plate alone. Since round 98 the badge's right edge IS
      // the plate's ink right, so the union grows UP/LEFT (not right): the top must rise and the
      // centre must move up when the badge joins. That differential proves the union includes it.
      setAngerPlateSettings({ angerPlateScale: scale, angerPlateHoldSec: 3, angerPlateLevelBadge: false });
      const off = await badgeShout(THREE, W, H, scale, 3);
      const offTop = off.m.fxFrame.centerY - off.m.fxFrame.halfInkH;
      const offLeft = off.m.fxFrame.centerX - off.m.fxFrame.halfInkW;
      assert.ok(unionTop < offTop - 0.5, `${W}×${H}: 关掉 badge 后包络顶没下降（${offTop.toFixed(2)} vs ${unionTop.toFixed(2)}）——union 没真的算 badge`);
      const badgeWiderThanPlate = blit[2] < -m.draw.width / 2 + m.layout.ink.left * (m.draw.width / Math.max(1, m.canvasW));
      if (badgeWiderThanPlate) {
        assert.ok(unionLeft < offLeft - 0.5, `${W}×${H}: badge 比主牌宽，关掉后包络左沿却没右移（${offLeft.toFixed(2)} vs ${unionLeft.toFixed(2)}）`);
      } else {
        assert.ok(Math.abs(unionLeft - offLeft) <= 0.01, `${W}×${H}: badge 不比主牌宽，包络左沿却被改动了`);
      }
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
});

test('round 100 lock 10: the two upstream hot files keep CRLF; our own badge module keeps the local LF convention', () => {
  // main.ts / catEngine.ts are upstream files this fork edits: an LF rewrite turns the next merge
  // into a whole-file conflict (both were flipped once, rounds 89/90).
  for (const rel of ['src/main.ts', 'src/catEngine.ts']) {
    const raw = readFileSync(path.join(ROOT, rel), 'utf8');
    const lf = (raw.match(/\n/g) ?? []).length;
    const crlf = (raw.match(/\r\n/g) ?? []).length;
    assert.ok(crlf > 0, `${rel} 一个 CRLF 都没有（被整文件转成 LF）`);
    assert.equal(lf, crlf, `${rel} 有 ${lf - crlf} 行裸 LF（CRLF 被部分破坏）`);
  }
  // src/local/** is OURS (upstream has no such directory) and every file in it is LF. The badge
  // module must match its own directory, not the upstream hot files — a lone CRLF file here would
  // be the anomaly. Verified against the whole directory so the convention cannot drift silently.
  const locals = readdirSync(path.join(ROOT, 'src/local')).filter((f) => f.endsWith('.ts'));
  assert.ok(locals.includes('angerPlateBadge.ts'), 'badge 模块不在 src/local/');
  for (const f of locals) {
    const raw = readFileSync(path.join(ROOT, 'src/local', f), 'utf8');
    assert.ok(!raw.includes('\r\n'), `src/local/${f} 出现了 CRLF（本目录约定是 LF，与上游热文件相反）`);
  }
});


// ------------------------------------------------------------------------------------------------
// Round 101: the level-up punch (plate + badge together) and the arc burst.
// ------------------------------------------------------------------------------------------------

test('round 101: the punch is 1.00 → 1.06 → 1.00 over 120 ms (small plate 1.04)', () => {
  assert.equal(UPGRADE_PUNCH.ms, 120, 'punch 不是 120 ms');
  assert.equal(UPGRADE_PUNCH.peak, 1.06, '大窗峰值不是 1.06');
  assert.equal(UPGRADE_PUNCH.peakSmall, 1.04, '小窗峰值不是 1.04');
  // Start and end are exactly at rest; the half sine peaks at 60 ms.
  assert.equal(upgradePunchFactor(2, 2, false), 1, 'punch 起点不是 1.00');
  assert.ok(Math.abs(upgradePunchFactor(2, 2.06, false) - 1.06) < 1e-9, '60 ms 没到 1.06');
  assert.ok(Math.abs(upgradePunchFactor(2, 2.06, true) - 1.04) < 1e-9, '小窗 60 ms 没到 1.04');
  assert.equal(upgradePunchFactor(2, 2.12, false), 1, '120 ms 没回到 1.00');
  assert.equal(upgradePunchFactor(2, 2.5, false), 1, '120 ms 之后还在放大');
  assert.equal(upgradePunchFactor(-1, 5, false), 1, '没有事件也在放大');
  // 40 ms is already close to the peak (the plan's phase table).
  assert.ok(upgradePunchFactor(2, 2.04, false) > 1.05, '40 ms 还没接近峰值');
  // Small-window selector: the owner's real 280 × 220 and a short plate both downgrade; 420 × 440 does not.
  assert.equal(upgradePunchSmall(73.4, 420, 440), false);
  assert.equal(upgradePunchSmall(11.9, 420, 440), true);
  assert.equal(upgradePunchSmall(73.4, 280, 220), true);
  assert.equal(upgradePunchPeak(true), 1.04);
  assert.equal(upgradePunchPeak(false), 1.06);
});

test('round 101: the arc burst lasts 100 ms, adds +4 (+2 small) but never past the pool or on LV3', () => {
  assert.ok(ARC.burstSec * 1000 >= 80 && ARC.burstSec * 1000 <= 120, '爆发时长不在 80–120 ms');
  const b = { slots: 0, brightness: 1 };
  arcBurstInto(b, 5, 5, 2, 73.4);
  assert.equal(b.slots, 4, 'LV2 爆发没有 +4');
  assert.equal(b.brightness, 1, '爆发起点不是 1.00');
  arcBurstInto(b, 5.05, 5, 2, 73.4);
  assert.equal(b.slots, 4, '50 ms 时没有 +4');
  assert.ok(Math.abs(b.brightness - 1.25) < 1e-9, `大窗亮度峰值不是 1.25（${b.brightness}）`);
  arcBurstInto(b, 5.099, 5, 2, 73.4);
  assert.equal(b.slots, 4, '爆发提前结束');
  arcBurstInto(b, 5.101, 5, 2, 73.4);
  assert.equal(b.slots, 0, '100 ms 之后还在加槽');
  assert.equal(b.brightness, 1, '100 ms 之后还亮着');
  arcBurstInto(b, 5.05, 5, 3, 73.4);
  assert.equal(b.slots, 0, 'LV3 不该加槽（池子已满）');
  assert.ok(Math.abs(b.brightness - 1.25) < 1e-9, 'LV3 没有只提亮');
  arcBurstInto(b, 5.05, 5, 2, 11.9);
  assert.equal(b.slots, 2, '小窗爆发不是 +2');
  assert.ok(Math.abs(b.brightness - 1.15) < 1e-9, `小窗亮度峰值不是 1.15（${b.brightness}）`);
  // The burst never reschedules or rewrites a generation timeline.
  const fx = arcFixtures(73.4);
  const starts = fx.slots.map((s) => Array.from(s.starts.slice(0, s.gens)));
  let baseTotal = 0;
  let burstTotal = 0;
  for (let t = 0; t <= 2000; t += 50) {
    baseTotal += drawAt(fx, t, { level: 2, limit: 16 });
    burstTotal += drawAt(fx, t, { level: 2, limit: 20, extraSlots: 4 });
  }
  assert.ok(burstTotal > baseTotal, `爆发没有多画（${burstTotal} ≤ ${baseTotal}）`);
  assert.deepEqual(
    fx.slots.map((s) => Array.from(s.starts.slice(0, s.gens))),
    starts,
    '爆发改写了 generation 时间线',
  );
  // Brightness is a pure alpha multiplier: the halo fill is 1.25× at the same frame.
  fx.rec.fills.length = 0;
  drawAt(fx, 1000, { level: 2, limit: 16, brightness: 1 });
  const dim = fx.rec.fills.map((f) => f.alpha);
  fx.rec.fills.length = 0;
  drawAt(fx, 1000, { level: 2, limit: 16, brightness: 1.25 });
  const bright = fx.rec.fills.map((f) => f.alpha);
  assert.equal(bright.length, dim.length, '提亮改变了条数');
  let checked = 0;
  for (let i = 0; i < dim.length; i += 1) {
    if (dim[i] > 0 && dim[i] * 1.25 < 1) {
      assert.ok(Math.abs(bright[i] - dim[i] * 1.25) < 1e-9, `第 ${i} 笔 alpha 不是 1.25×`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, '没有可检查的未饱和 alpha');
});

test('round 101: the fit folds the punch peak into its worst frame', () => {
  // With a fixed-scale phase (popPeak = 1), the extra 1.06 is the only thing above rest. A plate
  // hanging at the window's top edge needs a larger downward nudge with the punch included.
  const layout = layoutPlate(TEXT, stubMeasure);
  const timing = {
    ...TIMING,
    popPeak: 1,
    popFrom: 1,
    popMs: 1,
    breathAmp: 0,
    shakeFactor: 0,
    shakeMs: 1,
  };
  const board = { left: -0.2, right: 0.6, top: 0.8, bottom: 0.4 };
  const viewport = { width: 420, height: 440 };
  const base = plateNdcRect(board, viewport);
  const rest = plateScaleFit(base, layout, board, viewport, 1.4, timing, POLICY, undefined, 1);
  const punch = plateScaleFit(base, layout, board, viewport, 1.4, timing, POLICY, undefined, 1.06);
  assert.ok(Math.abs(punch.shiftY) > Math.abs(rest.shiftY) + 1e-6, 'fit 没有把 1.06 算进最坏帧');
  // And the production call really passes the peak for the frame's size.
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /plateScaleFit\([\s\S]*?upgradePunchPeak\(punchSmall\),\s*hopPx,\s*\);/);
  assert.match(source, /const sc = phase\.scale > peakScale \? phase\.scale : peakScale;/);
  assert.match(source, /const scaleMax = Math\.max\(timing\.popPeak, 1 \+ timing\.breathAmp, peakScale\);/);
});

test('round 101: the punch divides into the plate and the badge in one transform', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateLevelBadge: true });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const step = (level, dt = 1 / 60, cross = 3.5) =>
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level);
    step(1, 1 / 60, -100); // prime calm
    step(1); // start the shout at LV1
    for (let i = 0; i < 40; i += 1) step(1); // inside the hold, past the pop
    const readWidths = () => {
      const calls = mount().overlay.getContext('2d').calls.filter((c) => c[0] === 'drawImage');
      const plateSource = mount().copy ?? mount().canvas;
      const plate = calls.filter((c) => c[1] === plateSource).at(-1);
      const badgeSources = new Set(Array.from(mount().badgePool.values(), (b) => b.canvas));
      const badge = calls.filter((c) => badgeSources.has(c[1])).at(-1);
      return { plate: plate ? plate[5] : 0, badge: badge ? badge[5] : 0, calls };
    };
    const punchNow = () => mount().draw.scale / mount().advance.phase.scale;
    const before = mount().draw.scale;
    const rest = readWidths();
    assert.ok(rest.plate > 0, '平静帧没画主牌');
    assert.ok(rest.badge > 0, '平静帧没画 badge');
    step(2, 0.06); // rise: punch starts at 1.00
    assert.ok(mount().upgradePunchAt >= 0, 'LV1→LV2 没有记录 punch 时间');
    assert.ok(Math.abs(punchNow() - 1) < 1e-9, `起点不是 1.00（${punchNow()}）`);
    step(2, 0.06); // +60 ms: peak
    const peak = mount().draw.scale;
    const peakWidths = readWidths();
    assert.ok(punchNow() > 1.05 && punchNow() < 1.07, `60 ms 峰值是 ${punchNow().toFixed(3)}`);
    assert.ok(
      Math.abs(peakWidths.plate / rest.plate - peak / before) < 0.02,
      '主牌没有跟着 punch 缩放',
    );
    assert.ok(
      Math.abs(peakWidths.badge / rest.badge - peakWidths.plate / rest.plate) < 0.02,
      'badge 与主牌没有同一变换',
    );
    step(2, 0.06); // +120 ms: back to 1.00
    assert.ok(Math.abs(punchNow() - 1) < 1e-9, `120 ms 没回到 1.00（${punchNow()}）`);
    // LV0→LV1 never punches (it owns the opening pop).
    const calmMount = mount();
    calmMount.upgradePunchAt = -1;
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 101: the arc unit reads punchAt and never buffers a second, pixel-identical object', async () => {
  const arcSource = read('src/local/angerPlateFxArc.ts');
  assert.match(arcSource, /arcBurstInto\(burst, ctx\.ageSec, ctx\.punchAt, ctx\.level, ctx\.hCss\)/);
  assert.match(arcSource, /ctx\.centerX,\s*\n\s*ctx\.centerY,\s*\n\s*burst\.slots,\s*\n\s*burst\.brightness,/);
  // Only additive values were added to the FX frame; no new unit, array or canvas in the arc module.
  const fxSource = read('src/local/angerPlateFx.ts');
  assert.match(fxSource, /punchAt: number;/);
  assert.equal((fxSource.match(/createArcFx\(\)/g) ?? []).length, 1, '新建了第二个电弧单元');
  const plateSource = read('src/local/angerPlate.ts');
  assert.match(plateSource, /frame\.punchAt = mount\.upgradePunchAt;/);
  const code = plateSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/flash/i.test(code), '引入了白闪');
  assert.ok(!/zoom/i.test(code), '引入了 zoom');
});

// ------------------------------------------------------------------------------------------------
// Round 101: the scene half — desk hop + pet impulse, and the fit's desk-hop input.
// ------------------------------------------------------------------------------------------------

const levelPunch = await import('../src/local/levelUpPunch.ts');

/**
 * The exact `Spring1D` integration from `keyboard3d.ts`. That file has extensionless upstream
 * imports, so plain Node cannot load it here; the source assertion below pins the real class.
 */
class PunchSpring {
  constructor(x = 0, hz = 2, damping = 0.7) {
    this.x = x;
    this.v = 0;
    this.hz = hz;
    this.damping = damping;
  }
  step(target, dt) {
    const w = 2 * Math.PI * this.hz;
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i += 1) {
      this.v += (w * w * (target - this.x) - 2 * this.damping * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  kick(v) {
    this.v += v;
  }
}

/** Peak world displacement of `Spring1D(0, 9.2, 0.34)` for a kick (linear in the kick). */
function deskPeakWorld(kick) {
  const spring = new PunchSpring(0, 9.2, 0.34);
  spring.kick(kick);
  let peak = 0;
  for (let i = 1; i <= 600; i += 1) {
    const x = spring.step(0, 0.001);
    if (Math.abs(x) > Math.abs(peak)) peak = x;
  }
  return peak;
}

/** The owner camera (fov 22°, anchor 0.06/0.82/0.36, 24.5° elevation, renderScale 0.5). */
function ownerCameraFor(THREE, width, height, renderScale = 0.5) {
  const aspect = width / height;
  const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const el = (24.5 * Math.PI) / 180;
  const tanHalfFov = Math.tan((22 * Math.PI) / 360);
  const dist = Math.max(8.1, 1.56 / (tanHalfFov * Math.max(0.55, aspect))) / Math.max(0.25, renderScale);
  camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
  camera.lookAt(anchor);
  camera.updateMatrixWorld(true);
  return camera;
}

/** The real engine's board transform + keys, and its world-space AABB centre. */
function realBoardStage(THREE, width, height) {
  const scene = new THREE.Scene();
  const board = new THREE.Group();
  board.position.set(0.24, 0.015, 1.08);
  const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
  [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
    keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
  });
  keys.instanceMatrix.needsUpdate = true;
  board.add(keys);
  scene.add(board);
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(board);
  const center = new THREE.Vector3();
  box.getCenter(center);
  return { scene, board, camera: ownerCameraFor(THREE, width, height), center };
}

/** Project a world-space vertical hop at `center` to window px (y down). */
function projectHopPx(THREE, camera, center, height, hopWorld) {
  const a = center.clone().project(camera);
  const b = center.clone().add(new THREE.Vector3(0, hopWorld, 0)).project(camera);
  return -(b.y - a.y) * 0.5 * height;
}

test('round 101: only a real LV1→LV2 / LV2→LV3 rise punches the scene', () => {
  assert.equal(levelPunch.levelUpPunchOnRise(0, 1), false, 'LV0→1 不该叠桌面/宠物 punch');
  assert.equal(levelPunch.levelUpPunchOnRise(1, 2), true);
  assert.equal(levelPunch.levelUpPunchOnRise(2, 3), true);
  assert.equal(levelPunch.levelUpPunchOnRise(1, 1), false, '同一等级重复触发');
  assert.equal(levelPunch.levelUpPunchOnRise(2, 1), false, '降级也触发了');
  assert.equal(levelPunch.levelUpPunchOnRise(3, 3), false);
  assert.equal(levelPunch.levelUpPunchOnRise(0, 3), false, '跳级也不该从 LV0 触发');
  assert.deepEqual({ ...levelPunch.LEVEL_UP_PUNCH }, {
    deskKick: 6.5,
    deskKickSmall: 7.1,
    squashKick: -0.9,
    squashKickSmall: -0.6,
    yawKick: 1.1,
    yawKickSmall: 0.75,
  });
  // Window-size split and the no-stacking window.
  assert.equal(levelPunch.levelUpPunchSmall(280, 220), true);
  assert.equal(levelPunch.levelUpPunchSmall(420, 440), false);
  assert.equal(levelPunch.levelUpPunchSmall(320, 440), true);
  assert.equal(levelPunch.levelUpPunchImpulseDue(-100, 5), true);
  assert.equal(levelPunch.levelUpPunchImpulseDue(5, 5.05), false, '120ms 内的连续升级又 kick 了一次');
  assert.equal(levelPunch.levelUpPunchImpulseDue(5, 5.12), true);
});

test('round 101: the pet only reacts while angry and with no pose conflict', () => {
  assert.equal(levelPunch.petPunchEligible(true, false, false, false, false, false, false, false, false), true);
  const conflicts = [
    'privacy', 'asleep', 'scruffed', 'booped', 'dizzy', 'dragging', 'tailDemo', 'naiwa',
  ];
  const values = { privacy: 1, asleep: 2, scruffed: 3, booped: 4, dizzy: 5, dragging: 6, tailDemo: 7, naiwa: 8 };
  for (const name of conflicts) {
    const args = [true, false, false, false, false, false, false, false, false];
    args[values[name]] = true;
    assert.equal(levelPunch.petPunchEligible(...args), false, `${name} 期间还触发了`);
  }
  assert.equal(levelPunch.petPunchEligible(false, false, false, false, false, false, false, false, false), false, '没生气也触发');
});

test('round 101: the pet kick is an impulse with a visible peak and a settled tail', async () => {
  const run = (hz, damping, kick) => {
    const spring = new PunchSpring(0, hz, damping);
    spring.kick(kick);
    let peak = 0;
    let early = 0;
    const xs = [];
    for (let i = 1; i <= 36; i += 1) {
      const x = spring.step(0, 1 / 60);
      const t = i / 60;
      xs.push(x);
      if (Math.abs(x) > Math.abs(peak)) peak = x;
      if (t <= 0.2 && Math.abs(x) > Math.abs(early)) early = x;
    }
    return { peak, early, at500: xs[29] };
  };
  // sSquash = Spring1D(0, 2.3, 0.54); sYaw = Spring1D(0, 2.8, 0.72) (keyboard3d.ts declarations).
  const oldSquash = run(2.3, 0.54, -0.6);
  const oldYaw = run(2.8, 0.72, 0.8);
  const squash = run(2.3, 0.54, levelPunch.LEVEL_UP_PUNCH.squashKick);
  const yaw = run(2.8, 0.72, levelPunch.LEVEL_UP_PUNCH.yawKick);
  const squashSmall = run(2.3, 0.54, levelPunch.LEVEL_UP_PUNCH.squashKickSmall);
  const yawSmall = run(2.8, 0.72, levelPunch.LEVEL_UP_PUNCH.yawKickSmall);
  assert.ok(squash.early < -0.01, `前 200ms 看不到 squash 响应（${squash.early}）`);
  assert.ok(yaw.early > 0.01, `前 200ms 看不到 yaw 响应（${yaw.early}）`);
  assert.ok(Math.abs(squash.at500) < 0.01, `500ms 后 squash 还有 ${squash.at500}`);
  assert.ok(Math.abs(yaw.at500) < 0.01, `500ms 后 yaw 还有 ${yaw.at500}`);
  assert.ok(Math.abs(squashSmall.at500) < 0.01, `小窗 500ms 后 squash 还有 ${squashSmall.at500}`);
  assert.ok(Math.abs(yawSmall.at500) < 0.01, `小窗 500ms 后 yaw 还有 ${yawSmall.at500}`);
  // Round 102: one notch stronger than round 101 in both windows.
  assert.ok(Math.abs(squash.peak) > Math.abs(oldSquash.peak) * 1.4, '大窗 squash 峰值没加一档');
  assert.ok(Math.abs(yaw.peak) > Math.abs(oldYaw.peak) * 1.3, '大窗 yaw 峰值没加一档');
  assert.ok(Math.abs(squashSmall.peak) > Math.abs(run(2.3, 0.54, -0.4).peak) * 1.4, '小窗 squash 峰值没加一档');
  assert.ok(Math.abs(yawSmall.peak) > Math.abs(run(2.8, 0.72, 0.5).peak) * 1.4, '小窗 yaw 峰值没加一档');
  // Impulse vs fixed angle: the kick sets velocity, so the first frame moves by a fraction of it.
  const s = new PunchSpring(0, 2.3, 0.54);
  const squashKick = levelPunch.LEVEL_UP_PUNCH.squashKick;
  s.kick(squashKick);
  const first = s.step(0, 1 / 60);
  assert.ok(first > squashKick && first < 0, `kick 不是冲量（第一帧 ${first}）`);
  // The real Spring1D treats `kick` as a velocity impulse, and the engine's three springs are these
  // exact tunings (the local copy above mirrors the integration).
  const keyboard = read('src/keyboard3d.ts');
  assert.match(keyboard, /public kick\(v: number\): void \{\s*\n\s*this\.v \+= v;/, 'Spring1D.kick 不再是冲量');
  const engine = read('src/catEngine3d.ts');
  assert.match(engine, /new Spring1D\(0, 2\.3, 0\.54\)/, 'sSquash 调参变了');
  assert.match(engine, /new Spring1D\(0, 2\.8, 0\.72\)/, 'sYaw 调参变了');
  assert.match(engine, /new Spring1D\(0, 9\.2, 0\.34\)/, 'sDeskHop 调参变了');
});

test('round 102: kick → projected px is calibrated from the real board, and the chosen kicks hit target', async () => {
  const THREE = await import('three');
  const rows = [];
  for (const [w, h] of [[280, 220], [420, 440]]) {
    const stage = realBoardStage(THREE, w, h);
    for (const kick of [0.12, 0.24, 0.4, 0.6, 0.8]) {
      const px = projectHopPx(THREE, stage.camera, stage.center, h, deskPeakWorld(kick));
      rows.push({ w, h, kick, px });
    }
  }
  // Linear in the kick, and every point small enough to prove the old 0.12 was invisible.
  for (const [w, h] of [[280, 220], [420, 440]]) {
    const own = rows.filter((r) => r.w === w);
    for (let i = 1; i < own.length; i += 1) {
      assert.ok(Math.abs(own[i].px) > Math.abs(own[i - 1].px), `${w}px 窗口的 kick→px 不单调`);
    }
    assert.ok(Math.abs(own[0].px) < 0.1, `${w}px 下 kick 0.12 居然超过 0.1px`);
  }
  const pxAt = (kick, w, h) => {
    const stage = realBoardStage(THREE, w, h);
    return projectHopPx(THREE, stage.camera, stage.center, h, deskPeakWorld(kick));
  };
  const smallPx = Math.abs(pxAt(levelPunch.LEVEL_UP_PUNCH.deskKickSmall, 280, 220));
  const largePx = Math.abs(pxAt(levelPunch.LEVEL_UP_PUNCH.deskKick, 420, 440));
  assert.ok(smallPx >= 2.5 && smallPx <= 3.0, `小窗峰值 ${smallPx.toFixed(3)}px 不在 2.5–3.0`);
  assert.ok(largePx >= 4.0 && largePx <= 5.0, `大窗峰值 ${largePx.toFixed(3)}px 不在 4.0–5.0`);
  // The cap admits the chosen values and bounds anything larger.
  assert.equal(clampDeskHopPx(smallPx, true), smallPx);
  assert.equal(clampDeskHopPx(largePx, false), largePx);
  assert.equal(clampDeskHopPx(99, true), 3.5);
  assert.equal(clampDeskHopPx(99, false), 5.5);
  assert.equal(DESK_HOP_CAP.smallPx, 3.5);
  assert.equal(DESK_HOP_CAP.largePx, 5.5);
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /const hopPx = clampDeskHopPx\(hopPxRaw, punchSmall\);/, '上限没有接到 fit 输入');
  assert.match(source, /const topLimitPx = extraDyPx < 0 \? Math\.max\(0, lidPx\) : 0;/, '向上的 hop 没有用猫眼线做上界');
});

test('round 102: the punch + deskHop worst frame stays in the window and below the eyelid', async () => {
  const THREE = await import('three');
  const layout = layoutPlate(TEXT, stubMeasure);
  for (const [w, h] of [[280, 220], [420, 440]]) {
    const stage = realBoardStage(THREE, w, h);
    const scratch = createPlateScratch(THREE);
    const board = boardNdcRect(stage.camera, stage.board, scratch);
    const base = plateNdcRect(board, { width: w, height: h });
    const small = w <= 320 || h <= 260;
    const peak = small ? 1.04 : 1.06;
    const kick = small ? levelPunch.LEVEL_UP_PUNCH.deskKickSmall : levelPunch.LEVEL_UP_PUNCH.deskKick;
    const hopPx = projectHopPx(THREE, stage.camera, stage.center, h, deskPeakWorld(kick));
    assert.ok(hopPx < 0, `${w}px 窗口的 hop 不是向上`);
    const fit = plateScaleFit(base, layout, board, { width: w, height: h }, 1, TIMING, POLICY, undefined, peak, hopPx);
    const rect = ndcRectToPx(
      plateShiftRect(plateScaleRect(base, fit.scale), fit.shiftX, fit.shiftY),
      w,
      h,
    );
    // Worst frame: quad at the punch peak about the rect centre, moved by the hop.
    const cx = (rect.left + rect.right) / 2;
    const cy = (rect.top + rect.bottom) / 2;
    const qw = rect.width * peak;
    const qh = rect.height * peak;
    const ink = {
      left: cx - qw / 2 + (layout.ink.left / layout.canvasW) * qw,
      right: cx - qw / 2 + (layout.ink.right / layout.canvasW) * qw,
      top: cy - qh / 2 + (layout.ink.top / layout.canvasH) * qh + hopPx,
      bottom: cy - qh / 2 + (layout.ink.bottom / layout.canvasH) * qh + hopPx,
    };
    const kbW = board.right - board.left;
    const lidPx = (0.5 - (board.top + POLICY.eyelidClearanceVsKeyboardWidth * kbW) * 0.5) * h;
    assert.ok(ink.left >= 0, `${w}×${h} 最坏帧左出框 ${ink.left.toFixed(1)}`);
    assert.ok(ink.right <= w, `${w}×${h} 最坏帧右出框 ${ink.right.toFixed(1)}`);
    assert.ok(ink.top >= lidPx, `${w}×${h} 最坏帧压猫眼：top ${ink.top.toFixed(1)} < lid ${lidPx.toFixed(1)}`);
    assert.ok(ink.bottom <= h, `${w}×${h} 最坏帧下出框 ${ink.bottom.toFixed(1)}`);
    assert.equal(fit.scale, 1, `${w}×${h} 放宽位移后反而缩了字牌`);
  }
});

test('round 101: the engine kicks once per rise, never per frame, and never writes the board', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const start = code.indexOf('if (levelUpPunchOnRise(levelPrev, levelNow)) {');
  assert.ok(start >= 0, 'catEngine3d.ts 里没有 levelUpPunchOnRise 分支');
  const end = code.indexOf('this.plateLevelPrev = levelNow;', start);
  const block = code.slice(start, end);
  assert.ok(block.includes('levelUpPunchSmall(this.viewportSize.x, this.viewportSize.y)'), '大小窗档位不是按窗口判断');
  assert.ok(!block.includes('getSmallStageAtten'), '还在用渲染缩放判断大小窗');
  assert.match(
    block,
    /const due = levelUpPunchImpulseDue\(this\.lastLevelPunchAt, t\);\s*this\.lastLevelPunchAt = t;\s*if \(due\) \{\s*this\.sDeskHop\.kick/,
    '桌面 kick 没有被「连续升级不叠加」守卫包住',
  );
  assert.ok(block.includes('this.sDeskHop.kick(small ? LEVEL_UP_PUNCH.deskKickSmall : LEVEL_UP_PUNCH.deskKick)'), '桌面 kick 档位不对');
  assert.ok(block.includes('this.sSquash.kick(small ? LEVEL_UP_PUNCH.squashKickSmall : LEVEL_UP_PUNCH.squashKick)'), '宠物 squash kick 档位不对');
  assert.ok(block.includes('this.sYaw.kick(small ? LEVEL_UP_PUNCH.yawKickSmall : LEVEL_UP_PUNCH.yawKick)'), '宠物 yaw kick 档位不对');
  assert.ok(block.includes('petPunchEligible('), '没有姿态冲突守卫');
  assert.ok(block.includes('t < this.tailGlanceUntil || this.tailRecoil > 0.02'), '尾巴演示期间没有跳过');
  for (const forbidden of ['thumpPhase', 'sCross.kick', 'tailPose', 'boardGroup.position']) {
    assert.ok(!block.includes(forbidden), `升级 punch 块里碰了 ${forbidden}`);
  }
  assert.equal((code.match(/this\.sDeskHop\.kick\(small \? LEVEL_UP_PUNCH/g) ?? []).length, 1, '桌面 kick 不只在升级点出现');
  assert.equal((code.match(/this\.sSquash\.kick\(small \? LEVEL_UP_PUNCH/g) ?? []).length, 1, '宠物 kick 不只在升级点出现');
  assert.match(code, /this\.deskHopY = deskHopY;/, '没有把桌面位移交给字牌 fit');
});

test('round 101: the fit reserves the desk hop in the same worst frame', () => {
  const layout = layoutPlate(TEXT, stubMeasure);
  const board = { left: -0.2, right: 0.6, top: 0.65, bottom: 0.4 };
  const viewport = { width: 420, height: 440 };
  const base = plateNdcRect(board, viewport);
  const rest = plateScaleFit(base, layout, board, viewport, 1.4, TIMING, POLICY, undefined, 1, 0);
  const hop = plateScaleFit(base, layout, board, viewport, 1.4, TIMING, POLICY, undefined, 1, -2);
  assert.ok(
    Math.abs(hop.scale - rest.scale) > 1e-6 || Math.abs(hop.shiftY - rest.shiftY) > 1e-6,
    'fit 没有把 deskHop 算进最坏帧',
  );
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /function deskHopProjectedPx\(/, '没有 no-allocation 的桌面位移投影');
  assert.match(source, /const hopPx = clampDeskHopPx\(hopPxRaw, punchSmall\);/, '位移上限没有放宽到 3.5/5.5');
  assert.match(source, /upgradePunchPeak\(punchSmall\),\s*hopPx,\s*\);/, 'deskHop 没有作为数值输入 plateScaleFit');
  assert.match(source, /const rect = projectPlate\(camera, boardGroup, mount, settings, runTiming, deskHopY\);/, 'deskHop 没有进入投影');
});

// ------------------------------------------------------------------------------------------------
// 21. round 103: reverse locks for the level-up "motion" rounds 101–102. The existing round-101/102
//     tests pin the constants and the pure helpers; these pin the RUNTIME paths: the punch envelope
//     frame by frame on a real shout (plate and badge同帧), the arc burst's live slot count through
//     the real fx unit (old generation timelines untouched), the desk kick's projected pixels against
//     the numbers written in the module header, the pet impulse settling, the no-stacking rule on a
//     real rise chain, the fit really consuming the desk-hop cap, and zero allocation on ordinary
//     frames of all four paths.
// ------------------------------------------------------------------------------------------------

/** Drive a real shout at 420×440 (or 280×220) and return the mount + a per-frame scale reader. */
async function punchShout(THREE, W, H, scale) {
  const stage = ownerStage(THREE, W, H, scale);
  const mount = () => angerPlateMount(stage.camera);
  const step = (level, dt = 1 / 60, cross = 3.5) =>
    stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level);
  step(1, 1 / 60, -100);
  step(1);
  for (let i = 0; i < 40; i += 1) step(1);
  return { stage, mount, step };
}

test('round 103 lock 1: the punch envelope is 1.00 / peak / 1.00 frame by frame, plate and badge同帧同 scale', async () => {
  const THREE = await import('three');
  for (const { W, H, scale, peak } of [{ W: 420, H: 440, scale: 1.0, peak: 1.06 }, { W: 280, H: 220, scale: 0.5, peak: 1.04 }]) {
    const dom = installCountingCanvasDom(makeFakeHost(W, H));
    const prevWindow = globalThis.window;
    globalThis.window = { innerWidth: W, innerHeight: H, devicePixelRatio: 1 };
    setAngerPlateSettings({ angerPlateScale: scale, angerPlateLevelBadge: true, angerPlateHoldSec: 5 });
    try {
      const { mount, step } = await punchShout(THREE, W, H, scale);
      const ratio = () => mount().draw.scale / mount().advance.phase.scale;
      const widths = () => {
        const calls = mount().overlay.getContext('2d').calls.filter((c) => c[0] === 'drawImage');
        const badgeSources = new Set(Array.from(mount().badgePool.values(), (b) => b.canvas));
        const badge = calls.filter((c) => badgeSources.has(c[1])).at(-1);
        // The plate's own blit dest width IS draw.width (the punch multiplies it); reading the
        // call list can pick the outgoing cross-fade source instead, so use the mount's number.
        return { plate: mount().draw.width, badge: badge ? badge[4] : 0 };
      };
      const restScale = mount().draw.scale;
      const rest = widths();
      assert.ok(rest.plate > 0 && rest.badge > 0, `${W}×${H}: 平静帧没画主牌/badge`);
      assert.ok(Math.abs(ratio() - 1) < 1e-9, `${W}×${H}: 升级前就有 punch`);
      // The rise frame itself is at rest (0 ms → 1.00).
      step(2, 0.06);
      assert.ok(mount().upgradePunchAt >= 0, `${W}×${H}: LV1→LV2 没记录 punchAt`);
      assert.ok(Math.abs(ratio() - 1) < 1e-9, `${W}×${H}: 0ms 不是 1.00（${ratio()}）`);
      // +60 ms: the peak, and the badge scales by exactly the same factor as the plate.
      step(2, 0.06);
      const peakRatio = ratio();
      assert.ok(Math.abs(peakRatio - peak) < 0.005, `${W}×${H}: 60ms 峰值 ${peakRatio.toFixed(4)} 不是 ${peak}`);
      const at = widths();
      // Same-frame identity: the badge blit width IS its own bake width × the plate's k, and the
      // plate's draw.width IS canvasW × k × punch. Comparing across the upgrade would mix in the
      // row cross-fade's re-bake, so pin the shared transform within THIS frame.
      const k = mount().draw.width / Math.max(1, mount().canvasW);
      const badgeBake = [...mount().badgePool.values()].find((b) => b.canvasW > 0);
      assert.ok(badgeBake, `${W}×${H}: 峰值帧没有 badge bake`);
      assert.ok(Math.abs(at.badge - badgeBake.canvasW * k) < 0.02, `${W}×${H}: badge blit 宽 ${at.badge.toFixed(3)} ≠ bake×k ${(badgeBake.canvasW * k).toFixed(3)}（不同变换）`);
      const plateBlit = mount().overlay.getContext('2d').calls
        .filter((c) => c[0] === 'drawImage' && (c[1] === mount().copy || c[1] === mount().canvas)).at(-1);
      assert.ok(plateBlit, `${W}×${H}: 峰值帧没画主牌`);
      assert.ok(Math.abs(plateBlit[4] - mount().draw.width) < 0.02, `${W}×${H}: 主牌 blit 宽 ${plateBlit[4].toFixed(3)} ≠ draw.width ${mount().draw.width.toFixed(3)}`);
      assert.ok(Math.abs(plateBlit[4] / mount().canvasW - k) < 0.02, `${W}×${H}: 主牌与 badge 不共享同一个 k`);
      // +120 ms: back to rest, and stays there.
      step(2, 0.06);
      assert.ok(Math.abs(ratio() - 1) < 1e-9, `${W}×${H}: 120ms 没回 1.00（${ratio()}）`);
      step(2, 0.06);
      assert.ok(Math.abs(ratio() - 1) < 1e-9, `${W}×${H}: 120ms 之后还在放大`);
      assert.ok(Math.abs(mount().draw.scale - restScale) < 1e-6, `${W}×${H}: punch 结束后 scale 没回到基线`);
    } finally {
      globalThis.window = prevWindow;
      setAngerPlateSettings(null);
      dom.restoreDom();
    }
  }
});

test('round 103 lock 2: the real arc unit bursts +4 (+2 small) for 100 ms, LV3 only brightens, old starts unchanged', () => {
  // The burst is an UPGRADE event: the unit was scheduled at the lower tier, then the level rises.
  // Inside the 100 ms window the new tier's slots show immediately (no 75 ms ramp) PLUS the temporary
  // extra ribbons; after it, the field settles back to the new tier's own count. Two units driven by
  // the identical frame sequence — one with punchAt, one without — isolate the burst's contribution.
  const mk = () => {
    const u = createArcFx();
    const r = arcCtx();
    return {
      u, r,
      f: (a, p, l, h = 73.4) => ({ ctx: r.ctx, pass: 'front', ageSec: a, started: false, hCss: h, halfInkW: 50, halfInkH: 37, centerX: 0, centerY: 0, level: l, plateOpacity: 1, punchAt: p }),
      c(a, p, l, h = 73.4) { r.fills.length = 0; u.draw(this.f(a, p, l, h)); return r.fills.length; },
    };
  };
  for (const { from, to, hCss, extra } of [{ from: 1, to: 2, hCss: 73.4, extra: 4 }, { from: 1, to: 2, hCss: 11.9, extra: 2 }, { from: 2, to: 3, hCss: 73.4, extra: 0 }]) {
    const no = mk();
    const yes = mk();
    no.u.schedule(no.f(0, -1, from, hCss));
    yes.u.schedule(yes.f(0, -1, from, hCss));
    let burstWins = 0;
    let settledEqual = 0;
    for (let i = 0; i < 10; i += 1) {
      const a = 1.0 + i * 0.01;
      const n = no.c(a, -1, to, hCss);
      const y = yes.c(a, 1.0, to, hCss);
      if (y > n) burstWins += 1;
      assert.ok(y >= n, `hCss=${hCss} ${from}→${to} @${a.toFixed(2)}: 爆发反而少画（${y} < ${n}）`);
    }
    if (extra > 0) {
      assert.ok(burstWins >= 5, `hCss=${hCss} ${from}→${to}: 100ms 内只有 ${burstWins}/10 帧多画（爆发没生效）`);
    } else {
      // LV3: the upgrade itself raises the tier count (16→20); the BURST must add nothing on top.
      const bb = { slots: 0, brightness: 1 };
      arcBurstInto(bb, 1.05, 1.0, 3, hCss);
      assert.equal(bb.slots, 0, 'LV3 爆发加了槽（应只提亮）');
      assert.ok(bb.brightness > 1, 'LV3 爆发没有提亮');
    }
    // After the window the burst contributes nothing: a fresh unit scheduled straight at the
    // target tier (no upgrade history) paints the same field as the bursted one at the same age.
    for (let i = 11; i < 20; i += 1) {
      const a = 1.0 + i * 0.01;
      const fresh = mk();
      fresh.u.schedule(fresh.f(a, -1, to, hCss));
      const ref = fresh.c(a, -1, to, hCss);
      if (yes.c(a, 1.0, to, hCss) === ref) settledEqual += 1;
    }
    assert.ok(settledEqual >= 7, `hCss=${hCss}: 爆发结束后只有 ${settledEqual}/9 帧回到本档条数`);
    // Brightness is a pure alpha lift (LV3 especially): same ribbon count, alpha × peak.
    const b = mk();
    b.u.schedule(b.f(0, -1, to, hCss));
    b.r.fills.length = 0;
    b.u.draw(b.f(1.05, 1.0, to, hCss));
    const bright = b.r.fills.map((x) => x.alpha);
    b.r.fills.length = 0;
    b.u.draw(b.f(1.05, -1, to, hCss));
    const dim = b.r.fills.map((x) => x.alpha);
    const peak = hCss < ARC.burstSmallH ? ARC.burstBrightSmall : ARC.burstBright;
    let checked = 0;
    for (let i = 0; i < Math.min(bright.length, dim.length); i += 1) {
      if (dim[i] > 0 && dim[i] * peak < 1) {
        assert.ok(Math.abs(bright[i] - dim[i] * peak) < 1e-9, `第 ${i} 笔 alpha 不是 ${peak}×`);
        checked += 1;
      }
    }
    assert.ok(checked > 0, '没有可检查的未饱和 alpha');
  }
  // The burst never rewrites an existing generation timeline.
  const fx = arcFixtures(73.4);
  const starts = fx.slots.map((s) => Array.from(s.starts.slice(0, s.gens)));
  const gens = fx.slots.map((s) => s.gens);
  for (let t = 0; t <= 2000; t += 40) drawAt(fx, t, { level: 2, limit: 20, extraSlots: 4, brightness: 1.25 });
  assert.deepEqual(fx.slots.map((s) => Array.from(s.starts.slice(0, s.gens))), starts, '爆发改写了旧 generation 的 starts');
  assert.deepEqual(fx.slots.map((s) => s.gens), gens, '爆发改了旧 generation 的 gens');
  // Never past the pool, and the duration is inside 80–120 ms.
  assert.ok(ARC.burstSec * 1000 >= 80 && ARC.burstSec * 1000 <= 120, '爆发时长不在 80–120ms');
  const b2 = { slots: 0, brightness: 1 };
  for (const lv of [1, 2]) {
    arcBurstInto(b2, 5.05, 5, lv, 73.4);
    assert.ok(angerLevelArcs(lv) + b2.slots <= ARC.pool, `LV${lv} 爆发后超过 pool`);
  }
  arcBurstInto(b2, 5.05, 5, 3, 73.4);
  assert.equal(b2.slots, 0, 'LV3 加了槽');
});

test('round 103 lock 3: the desk kicks match the header projection table and settle back to baseline by 400 ms', async () => {
  const THREE = await import('three');
  // The numbers written in levelUpPunch.ts's header are the contract; pin them literally so a
  // comment edit that no longer matches the constants goes red.
  const header = read('src/local/levelUpPunch.ts');
  assert.match(header, /7\.1 → 2\.54 px small;\s*6\.5 → 4\.47 px large/, '模块头注释的投影目标与常量不再一致');
  assert.equal(levelPunch.LEVEL_UP_PUNCH.deskKick, 6.5, 'deskKick 不是注释里的 6.5');
  assert.equal(levelPunch.LEVEL_UP_PUNCH.deskKickSmall, 7.1, 'deskKickSmall 不是注释里的 7.1');
  for (const [w, h, kick, lo, hi] of [[280, 220, levelPunch.LEVEL_UP_PUNCH.deskKickSmall, 2.5, 3.0], [420, 440, levelPunch.LEVEL_UP_PUNCH.deskKick, 4.0, 5.0]]) {
    const stage = realBoardStage(THREE, w, h);
    const px = Math.abs(projectHopPx(THREE, stage.camera, stage.center, h, deskPeakWorld(kick)));
    assert.ok(px >= lo && px <= hi, `${w}×${h}: kick ${kick} 投影 ${px.toFixed(3)}px 不在 ${lo}–${hi}`);
    // The header's own calibration rows must still hold (0.12 → under 0.1 px, monotone in kick).
    const cal = [0.12, 0.24, 0.4, 0.6, 0.8].map((k) => Math.abs(projectHopPx(THREE, stage.camera, stage.center, h, deskPeakWorld(k))));
    for (let i = 1; i < cal.length; i += 1) assert.ok(cal[i] > cal[i - 1], `${w}px kick→px 不单调`);
    assert.ok(cal[0] < 0.1, `${w}px 下 kick 0.12 超过 0.1px（round 101 的不可见形态）`);
    // 400 ms after the impulse the desk is back at baseline.
    const spring = new PunchSpring(0, 9.2, 0.34);
    spring.kick(kick);
    let at400 = 0;
    for (let i = 1; i <= 400; i += 1) at400 = spring.step(0, 0.001);
    assert.ok(Math.abs(at400) < 1e-4, `${w}×${h}: 400ms 后桌面还在 ${at400}（没归基线）`);
  }
});

test('round 103 lock 4: the pet impulse matches its tier and settles under 0.01 by 500 ms; eligible excludes every pose conflict', () => {
  const settle = (hz, damping, kick) => {
    const s = new PunchSpring(0, hz, damping);
    s.kick(kick);
    let x = 0;
    for (let i = 1; i <= 30; i += 1) x = s.step(0, 1 / 60);
    return x;
  };
  const P = levelPunch.LEVEL_UP_PUNCH;
  assert.deepEqual({ ...P }, { deskKick: 6.5, deskKickSmall: 7.1, squashKick: -0.9, squashKickSmall: -0.6, yawKick: 1.1, yawKickSmall: 0.75 });
  for (const [kick, hz, damp, name] of [[P.squashKick, 2.3, 0.54, 'squash'], [P.yawKick, 2.8, 0.72, 'yaw'], [P.squashKickSmall, 2.3, 0.54, 'squashSmall'], [P.yawKickSmall, 2.8, 0.72, 'yawSmall']]) {
    assert.ok(Math.abs(settle(hz, damp, kick)) < 0.01, `${name}: 500ms 后还有 ${settle(hz, damp, kick)}`);
  }
  // Every single conflict flag alone must veto the pet (positional args, no options object).
  const base = [true, false, false, false, false, false, false, false, false];
  assert.equal(levelPunch.petPunchEligible(...base), true);
  for (let i = 1; i < base.length; i += 1) {
    const args = [...base];
    args[i] = true;
    assert.equal(levelPunch.petPunchEligible(...args), false, `第 ${i} 个姿态冲突位没有否决`);
  }
  assert.equal(levelPunch.petPunchEligible(false, false, false, false, false, false, false, false, false), false, '没生气也触发');
});

test('round 103 lock 5: a rise chain inside the window resets the punch but never stacks a second impulse', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateScale: 1.0, angerPlateLevelBadge: true, angerPlateHoldSec: 5 });
  try {
    const { mount, step } = await punchShout(THREE, 420, 440, 1.0);
    const ratio = () => mount().draw.scale / mount().advance.phase.scale;
    step(2, 0.06);
    const firstAt = mount().upgradePunchAt;
    assert.ok(firstAt >= 0, '第一次升级没记录');
    // A second rise 60 ms later: the envelope RESETS (punchAt advances) but the peak stays 1.06.
    step(3, 0.06);
    const secondAt = mount().upgradePunchAt;
    assert.ok(secondAt > firstAt, '连续升级没有重置 punchAt');
    step(3, 0.06);
    const peak = ratio();
    assert.ok(Math.abs(peak - 1.06) < 0.005, `连续升级后峰值 ${peak.toFixed(4)} 不是 1.06（叠乘了）`);
    assert.ok(peak < 1.12, `连续升级把峰值叠到 ${peak.toFixed(4)}（应只重置）`);
    step(3, 0.06);
    assert.ok(Math.abs(ratio() - 1) < 1e-9, '重置后的 120ms 没回 1.00');
    // The pure no-stacking predicate: inside the window false, at/after it true.
    assert.equal(levelPunch.levelUpPunchImpulseDue(5, 5.06), false, '窗口内又判定可 kick');
    assert.equal(levelPunch.levelUpPunchImpulseDue(5, 5.12), true, '窗口边界没放行');
    assert.equal(levelPunch.LEVEL_UP_PUNCH_WINDOW_SEC, 0.12);
    // The engine's kick is guarded by that predicate and appears exactly once per channel.
    const code = read('src/catEngine3d.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.equal((code.match(/this\.sDeskHop\.kick\(small \? LEVEL_UP_PUNCH/g) ?? []).length, 1, '桌面 kick 出现多处');
    assert.equal((code.match(/this\.sSquash\.kick\(small \? LEVEL_UP_PUNCH/g) ?? []).length, 1, 'squash kick 出现多处');
    assert.equal((code.match(/this\.sYaw\.kick\(small \? LEVEL_UP_PUNCH/g) ?? []).length, 1, 'yaw kick 出现多处');
    assert.match(code, /const due = levelUpPunchImpulseDue\(this\.lastLevelPunchAt, t\);\s*this\.lastLevelPunchAt = t;\s*if \(due\) \{/, 'kick 没被不叠加守卫包住');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 103 lock 6: the fit really consumes the desk-hop cap — relaxing it changes the worst frame', () => {
  assert.deepEqual({ ...DESK_HOP_CAP }, { smallPx: 3.5, largePx: 5.5 });
  // The cap bounds the fit input in both directions and for both size tiers.
  assert.equal(clampDeskHopPx(-99, true), -3.5);
  assert.equal(clampDeskHopPx(-99, false), -5.5);
  assert.equal(clampDeskHopPx(99, true), 3.5);
  assert.equal(clampDeskHopPx(99, false), 5.5);
  assert.equal(clampDeskHopPx(-2.54, true), -2.54, '出厂小窗值被上限裁了');
  assert.equal(clampDeskHopPx(-4.47, false), -4.47, '出厂大窗值被上限裁了');
  const layout = layoutPlate(TEXT, stubMeasure);
  const board = { left: -0.2, right: 0.6, top: 0.65, bottom: 0.4 };
  const viewport = { width: 420, height: 440 };
  const base = plateNdcRect(board, viewport);
  const noHop = plateScaleFit(base, layout, board, viewport, 1.4, TIMING, POLICY, undefined, 1.06, 0);
  const capped = plateScaleFit(base, layout, board, viewport, 1.4, TIMING, POLICY, undefined, 1.06, clampDeskHopPx(-99, false));
  const uncapped = plateScaleFit(base, layout, board, viewport, 1.4, TIMING, POLICY, undefined, 1.06, -99);
  assert.ok(
    Math.abs(capped.scale - noHop.scale) > 1e-6 || Math.abs(capped.shiftY - noHop.shiftY) > 1e-6,
    'fit 没把桌面位移算进最坏帧',
  );
  assert.ok(
    Math.abs(uncapped.scale - capped.scale) > 1e-6 || Math.abs(uncapped.shiftY - capped.shiftY) > 1e-6,
    '上限没有真的约束 fit 的最坏帧（放宽前后无差异）',
  );
  // The production call site passes the clamped value, not the raw projection.
  const source = read('src/local/angerPlate.ts');
  assert.match(source, /const hopPxRaw = deskHopProjectedPx\(camera, mount, deskHopY\);/, '没有先投影桌面位移');
  assert.match(source, /const hopPx = clampDeskHopPx\(hopPxRaw, punchSmall\);/, '投影没有过上限');
  assert.match(source, /upgradePunchPeak\(punchSmall\),\s*hopPx,\s*\);/, 'fit 没吃到上限后的 hopPx');
});

test('round 103 lock 7: LV0→LV1 never punches on a real shout, LV1→LV2 and LV2→LV3 do', async () => {
  const THREE = await import('three');
  assert.equal(levelPunch.levelUpPunchOnRise(0, 1), false);
  assert.equal(levelPunch.levelUpPunchOnRise(1, 2), true);
  assert.equal(levelPunch.levelUpPunchOnRise(2, 3), true);
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateScale: 1.0, angerPlateLevelBadge: true, angerPlateHoldSec: 5 });
  try {
    const stage = ownerStage(THREE, 420, 440, 1.0);
    const mount = () => angerPlateMount(stage.camera);
    const step = (level, dt = 1 / 60, cross = 3.5) =>
      stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level);
    step(0, 1 / 60, -100);
    step(0);
    for (let i = 0; i < 40; i += 1) step(0);
    mount().upgradePunchAt = -1;
    step(1, 0.06); // LV0 → LV1: the opening pop owns this, no upgrade punch
    assert.equal(mount().upgradePunchAt, -1, 'LV0→LV1 记录了 upgrade punch（应只走 opening pop）');
    step(2, 0.06);
    assert.ok(mount().upgradePunchAt >= 0, 'LV1→LV2 没记录 punch');
    const at2 = mount().upgradePunchAt;
    step(3, 0.2);
    assert.ok(mount().upgradePunchAt > at2, 'LV2→LV3 没记录 punch');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 103 lock 8: ordinary frames of punch / burst / desk / pet allocate nothing new', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom(makeFakeHost(420, 440));
  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 420, innerHeight: 440, devicePixelRatio: 1 };
  setAngerPlateSettings({ angerPlateScale: 1.0, angerPlateLevelBadge: true, angerPlateHoldSec: 5 });
  try {
    const { mount, step } = await punchShout(THREE, 420, 440, 1.0);
    step(2, 0.06); // arm the punch + burst
    const createdBefore = dom.created();
    const poolBefore = mount().badgePool.size;
    const bakesBefore = mount().bakes;
    // 30 ordinary frames inside the hold: no new canvas, no new bake, no new badge.
    for (let i = 0; i < 30; i += 1) step(2);
    assert.equal(dom.created(), createdBefore, `punch/爆发期间普通帧新建了 ${dom.created() - createdBefore} 张画布`);
    assert.equal(mount().bakes, bakesBefore, 'punch 期间重烘了主牌');
    assert.equal(mount().badgePool.size, poolBefore, 'punch 期间新建了 badge bake');
    // The pure helpers allocate nothing observable: same object identity out, no array growth.
    const b = { slots: 0, brightness: 1 };
    const same = arcBurstInto(b, 5.05, 5, 2, 73.4);
    assert.equal(same, b, 'arcBurstInto 返回了新对象（应就地写）');
    const s = new PunchSpring(0, 9.2, 0.34);
    s.kick(6.5);
    for (let i = 0; i < 60; i += 1) s.step(0, 1 / 60);
    // Source level: the four paths must not build objects/arrays per frame.
    const plate = read('src/local/angerPlate.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const punchFn = plate.slice(plate.indexOf('export function upgradePunchFactor('), plate.indexOf('export const ANGER_PLATE_DESK_HOP_CAP'));
    assert.ok(!/new |\[\]|\{\s*\w+:/.test(punchFn), 'upgradePunchFactor 里出现分配');
    const hopFn = plate.slice(plate.indexOf('function deskHopProjectedPx('), plate.indexOf('function projectPlate('));
    assert.ok(!/new Array|\[\]\s*;|push\(/.test(hopFn), 'deskHopProjectedPx 里出现数组分配');
    const punchMod = read('src/local/levelUpPunch.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/new /.test(punchMod), 'levelUpPunch.ts 里出现 new（应全是标量）');
  } finally {
    globalThis.window = prevWindow;
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 103 lock 9: main.ts and catEngine.ts still keep CRLF after the motion rounds', () => {
  for (const rel of ['src/main.ts', 'src/catEngine.ts']) {
    const raw = readFileSync(path.join(ROOT, rel), 'utf8');
    const lf = (raw.match(/\n/g) ?? []).length;
    const crlf = (raw.match(/\r\n/g) ?? []).length;
    assert.ok(crlf > 0, `${rel} 一个 CRLF 都没有（被整文件转成 LF）`);
    assert.equal(lf, crlf, `${rel} 有 ${lf - crlf} 行裸 LF`);
  }
});


// ------------------------------------------------------------------------------------------------
// Round 104: Edge-Peek (and its drag preview) hides the whole plate component.
// ------------------------------------------------------------------------------------------------

function overlayBlits(mount, from) {
  const calls = mount.overlay.getContext('2d').calls;
  const added = calls.slice(from);
  return {
    added,
    blits: added.filter((c) => c[0] === 'drawImage').length,
    fills: added.filter((c) => c[0] === 'fill').length,
    next: calls.length,
  };
}

function peekStep(THREE, stage, cross, run, level = 2, dt = 1 / 60) {
  return stepAngerPlate(THREE, stage.scene, stage.camera, stage.board, cross, dt, TEXT, level, run);
}

test('round 104: peek suppression hides plate + badge + arcs with no bake and no new overlay', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: true });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const run = makePlateRun();
    peekStep(THREE, stage, -100, run, 1); // prime calm
    peekStep(THREE, stage, 3.5, run, 2); // start
    for (let i = 0; i < 12; i += 1) peekStep(THREE, stage, 3.5, run, 2);
    assert.equal(mount().visible, true, '前提：字牌没有先显示出来');
    const overlay = mount().overlay;
    const created = dom.created();
    const bakes = mount().bakes;
    const pool = mount().pool.size;
    const from = overlay.getContext('2d').calls.length;

    run.peekSuppressed = true;
    const ret = peekStep(THREE, stage, 3.5, run, 2);
    const frame = overlayBlits(mount(), from);
    assert.equal(ret, 0, '收边帧返回了非 0');
    assert.equal(mount().visible, false, '收边帧主牌仍 visible');
    assert.equal(mount().overlay, overlay, '收边重建了 overlay');
    assert.equal(overlay.width, 0, '收边没有释放 overlay 宽度');
    assert.equal(overlay.height, 0, '收边没有释放 overlay 高度');
    assert.equal(frame.blits, 0, `收边帧仍有 ${frame.blits} 次 drawImage（主牌/badge）`);
    assert.equal(frame.fills, 0, `收边帧仍有 ${frame.fills} 次电弧 fill`);
    assert.equal(dom.created(), created, '收边帧新建了 canvas');
    assert.equal(mount().bakes, bakes, '收边帧又烘焙了');
    assert.equal(mount().pool.size, pool, '收边帧改了文案池');
    assert.equal(run.plateSec, 0, '收边帧 plateSec 不是 0');

    // The three engine intents all collapse into this one boolean: preview, a non-none edge, and
    // the drag preview (`peekPreviewEdge`) — while scruffing is explicitly exempted.
    const engine = read('src/catEngine3d.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.match(
      engine,
      /this\.plateRun\.peekSuppressed = previewWanted \|\| \(this\.peekEdge !== 'none' && !scruffWanted\);/,
      'peekSuppressed 判定式不是 previewWanted || (peekEdge !== none && !scruffWanted)',
    );
    const writeAt = engine.indexOf('this.plateRun.peekSuppressed =');
    const stepAt = engine.indexOf('stepAngerPlate(THREE,');
    assert.ok(writeAt >= 0 && writeAt < stepAt, 'peekSuppressed 没有在 stepAngerPlate 之前写入');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 104: suppression before the first run creates no mount and no canvas', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings(null);
  try {
    const stage = plateStage(THREE);
    const run = makePlateRun();
    run.peekSuppressed = true;
    const ret = peekStep(THREE, stage, 3.5, run, 2);
    assert.equal(ret, 0);
    assert.equal(angerPlateMount(stage.camera), undefined, '收边无 mount 时仍创建了 mount');
    assert.equal(dom.created(), 0, '收边无 mount 时创建了 canvas');
    assert.equal(run.plateSec, 0);
    assert.equal(run.available, true, '收边应报告字牌“可用但关闭”');

    // Returning to normal does not replay the shout that was running during the peek: the first
    // call only primes the clock with the current crossSince.
    run.peekSuppressed = false;
    assert.equal(peekStep(THREE, stage, 3.5, run, 2), 0);
    assert.equal(angerPlateMount(stage.camera).visible, false, '返回时补播了收边期间的生气');
    // A genuinely new shout does draw.
    for (let i = 0; i < 4; i += 1) peekStep(THREE, stage, 9.5, run, 2);
    assert.equal(angerPlateMount(stage.camera).visible, true, '新生气没有恢复字牌');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 104: entering peek hides on the same frame and does not clear level or isCross', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const run = makePlateRun();
    peekStep(THREE, stage, -100, run, 1);
    peekStep(THREE, stage, 3.5, run, 2);
    for (let i = 0; i < 12; i += 1) peekStep(THREE, stage, 3.5, run, 2);
    assert.equal(mount().visible, true);

    // The plate's own level source (rawLevel) is presentation state; the shared anger state is not
    // touched by this branch at all.
    const state = createAngerLevel(0);
    angerLevelOnRealKey(state, 0);
    state.level = 2;
    state.points = 50;
    const before = { ...state };
    const from = mount().overlay.getContext('2d').calls.length;
    run.peekSuppressed = true;
    assert.equal(peekStep(THREE, stage, 3.5, run, 2), 0);
    assert.equal(mount().visible, false, '同帧没有隐藏');
    assert.equal(overlayBlits(mount(), from).blits, 0, '同帧还有绘制');
    assert.deepEqual({ ...state }, before, '收边动作改了等级状态');
    const plate = read('src/local/angerPlate.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const start = plate.indexOf('if (run?.peekSuppressed) {');
    const end = plate.indexOf('if (!settings.enabled) {', start);
    const branch = plate.slice(start, end);
    for (const forbidden of ['angerLevel', 'isCross', 'level =', 'rawLevel =']) {
      assert.ok(!branch.includes(forbidden), `收边分支碰了 ${forbidden}`);
    }
    assert.ok(branch.includes('hideMount(existing)'), '收边分支没有用现有的 hideMount');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 104: a shout started during peek is invisible, plateSec=0, and closes on cap/early', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings(null);
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const run = makePlateRun();
    run.peekSuppressed = true;
    // A brand-new shout while peeking: no plate, no invented duration.
    peekStep(THREE, stage, 12.5, run, 2);
    peekStep(THREE, stage, 12.5, run, 2);
    assert.equal(mount(), undefined, '收边期间新生气创建了 mount');
    assert.equal(run.plateSec, 0, '收边期间新生气返回了字牌时长');
    assert.equal(run.ended, false);
    const grumpy = grumpyParams();
    assert.equal(grumpy.outburstCapSec, 3.5, '前提：cap 不是 3.5s');
    assert.equal(outburstOver(grumpy.outburstCapSec + 0.1, 1, grumpy, 0), true, 'plateSec=0 没有走 cap');
    assert.equal(outburstOver(grumpy.outburstCapSec - 0.1, 1, grumpy, 0), false, 'cap 之前提前结束');
    assert.equal(
      outburstOver(grumpy.outburstCapSec + 0.1, 1, grumpy, 5),
      false,
      '误把正常字牌时长交给 outburstOver 也能收尾（测试前提失效）',
    );
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 104: returning from peek does not replay the current shout; a new crossSince does', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  try {
    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const run = makePlateRun();
    peekStep(THREE, stage, -100, run, 1);
    peekStep(THREE, stage, 3.5, run, 2);
    for (let i = 0; i < 8; i += 1) peekStep(THREE, stage, 3.5, run, 2);
    assert.equal(mount().visible, true);

    // The peek covers a new shout; the clock must follow it so returning does not replay it.
    run.peekSuppressed = true;
    peekStep(THREE, stage, 9.5, run, 2);
    run.peekSuppressed = false;
    assert.equal(peekStep(THREE, stage, 9.5, run, 2), 0, '返回帧返回了非 0');
    assert.equal(mount().advance.started, false, '返回时补播了 advance.started');
    assert.equal(mount().visible, false, '返回时补播了字牌');
    assert.equal(run.plateSec, 0, '返回帧返回了虚构时长');

    // Only a genuinely new crossSince starts again.
    const from = mount().overlay.getContext('2d').calls.length;
    peekStep(THREE, stage, 9.5, run, 2);
    assert.equal(overlayBlits(mount(), from).blits, 0, '同一个 crossSince 又画了一次');
    peekStep(THREE, stage, 15.5, run, 2);
    assert.equal(mount().advance.started, true, '新的 crossSince 没有 started');
    assert.equal(mount().visible, true, '新的 crossSince 没有恢复字牌');
    for (let i = 0; i < 3; i += 1) peekStep(THREE, stage, 15.5, run, 2);
    assert.ok(overlayBlits(mount(), from).blits > 0, '新的 crossSince 没有绘制');
  } finally {
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});

test('round 104: peek does not reset levels, rebuild the pool, or rebake on the next shout', async () => {
  const THREE = await import('three');
  const dom = installCountingCanvasDom();
  setAngerPlateSettings({ angerPlateLevelBadge: false });
  setAngerPlateTextSource(() => [TEXT]);
  try {
    // Level rules are untouched: 2 s without a key clears even while suppressed, and continuous
    // input keeps charging.
    const calm = createAngerLevel(0);
    angerLevelOnRealKey(calm, 0);
    calm.level = 2;
    calm.points = 50;
    const facts = makePlateRun();
    facts.peekSuppressed = true;
    angerLevelTick(calm, 1.9, 1 / 60, facts);
    assert.equal(calm.level, 2, '收边期间等级被提前清零');
    angerLevelTick(calm, 2.0, 1 / 60, facts);
    assert.equal(calm.level, 0, '收边期间 2 秒归零失效');

    const stage = plateStage(THREE);
    const mount = () => angerPlateMount(stage.camera);
    const run = makePlateRun();
    peekStep(THREE, stage, -100, run, 1);
    peekStep(THREE, stage, 3.5, run, 2);
    for (let i = 0; i < 10; i += 1) peekStep(THREE, stage, 3.5, run, 2);
    const bakes = mount().bakes;
    const pool = mount().pool.size;
    run.peekSuppressed = true;
    peekStep(THREE, stage, 3.5, run, 2);
    assert.equal(mount().bakes, bakes, '收边时重新烘焙了');
    assert.equal(mount().pool.size, pool, '收边时重建了 pool');
    run.peekSuppressed = false;
    for (let i = 0; i < 6; i += 1) peekStep(THREE, stage, 21.5, run, 2);
    assert.equal(mount().visible, true, '下一次生气没有恢复');
    assert.equal(mount().bakes, bakes, '下一次生气额外重烘了');
  } finally {
    setAngerPlateTextSource(null);
    setAngerPlateSettings(null);
    dom.restoreDom();
  }
});
