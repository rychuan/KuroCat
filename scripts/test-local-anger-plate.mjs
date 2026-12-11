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
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const module_ = await import('../src/local/angerPlate.ts');
const {
  ANGER_PLATE_BAKE: BAKE,
  ANGER_PLATE_PALETTE: PALETTE,
  ANGER_PLATE_POLICY: POLICY,
  ANGER_PLATE_TIMING: TIMING,
  advancePlate,
  boardNdcRect,
  createPlateClock,
  createPlateScratch,
  drawPlate,
  inkRectPx,
  layoutPlate,
  mixHex,
  ndcRectToPx,
  plateFont,
  plateLocalQuad,
  plateNdcRect,
  platePhase,
  plateStale,
  stepAngerPlate,
} = module_;

const TEXT = '極・限界突破!!';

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
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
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

test('anger plate: every glyph gets its own size within ±18 %', () => {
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
  // The wobble must actually be used, not a 1.0 no-op.
  const spread = layout.glyphs.map((g) => g.size / layout.baseSize);
  assert.ok(Math.max(...spread) - Math.min(...spread) > 0.15, '逐字字号没有波动');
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

test('anger plate: overlapping advances are tighter than the glyphs are wide', () => {
  const layout = layoutPlate(TEXT, stubMeasure);
  const sum = layout.glyphs.reduce((a, g) => a + g.w, 0);
  assert.equal(layout.naturalW, sum);
  assert.ok(layout.totalW < layout.naturalW, '字距没有收紧');
  assert.ok(
    Math.abs(layout.totalW - sum * (1 - BAKE.overlap)) < 1e-6,
    `重叠后总宽应为 84 %，实得 ${(layout.totalW / sum).toFixed(4)}`,
  );
});

test('anger plate: per-glyph rotation stays inside ±(6 + 2.1)°', () => {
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
  assert.equal(layout.skewDeg, -9);
  assert.equal(layout.canvasW, 560);
  assert.equal(layout.canvasH, 200);
  assert.ok(layout.baseSize <= BAKE.baseSizeMax && layout.baseSize >= BAKE.baseSizeMin);
  // dy = sin(i·1.5π)·size·0.07 + cos(i·0.93π+1.1)·size·0.031, per the prototype's wave=14 %/freq=1.5
  for (const [i, g] of layout.glyphs.entries()) {
    const phase = i * 1.5 * Math.PI;
    const expected = Math.sin(phase) * g.size * 0.07 + Math.cos(phase * 0.62 + 1.1) * g.size * 0.031;
    assert.ok(Math.abs(g.dy - expected) < 0.02 * g.size, `第 ${i} 字基线偏移 ${g.dy.toFixed(2)} ≠ ${expected.toFixed(2)}`);
  }
  // The whole string has to fit, glow and extrusion included.
  assert.ok(layout.ink.left >= 0 && layout.ink.right <= layout.canvasW, '字幅装不进画布');
  assert.ok(layout.ink.top >= 0 && layout.ink.bottom <= layout.canvasH, '字高装不进画布');
});

test('anger plate: a bake is reproducible — same text and seed, same drawing', () => {
  const a = layoutPlate(TEXT, stubMeasure, BAKE, 424242);
  const b = layoutPlate(TEXT, stubMeasure, BAKE, 424242);
  assert.deepEqual(a, b);
  const c = layoutPlate(TEXT, stubMeasure, BAKE, 424243);
  assert.notDeepEqual(a.glyphs.map((g) => g.rot), c.glyphs.map((g) => g.rot));
});

// ------------------------------------------------------------------------------------------------
// 2. painting
// ------------------------------------------------------------------------------------------------

test('anger plate: the six layers are painted in order, with the jittered outline done 3 times', () => {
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
    const strokes = calls.filter((c) => c[0] === 'strokeText');
    const fills = calls.filter((c) => c[0] === 'fillText');
    // glow ×2 + extrusion ×9 + outline ×3 + inner line ×1
    assert.equal(strokes.length, 2 + BAKE.extrudeSteps + BAKE.strokePasses + 1, `第 ${i} 字的描边次数不对`);
    // extrusion ×9 + gradient fill ×1 + highlight ×1
    assert.equal(fills.length, BAKE.extrudeSteps + 2, `第 ${i} 字的填充次数不对`);

    // 1) glow first, on the stroke only, blurred to ≈0.24 × size.
    assert.equal(strokes[0][4], PALETTE.glow);
    assert.ok(Math.abs(strokes[0][6] - 0.24 * size) < 0.02 * size, '外发光半径不是 0.24×字号');

    // 2) extrusion next: a 9-step `#160628 → #3B0764` ramp climbing down-right.
    const extrusion = strokes.slice(2, 2 + BAKE.extrudeSteps);
    // Far copy first (darkest), nearest last — the ramp runs #160628 → #3B0764 towards the glyph.
    assert.equal(extrusion[0][4], mixHex(PALETTE.extrudeFrom, PALETTE.extrudeTo, 0));
    assert.equal(extrusion.at(-1)[4], mixHex(PALETTE.extrudeFrom, PALETTE.extrudeTo, 1 - 1 / BAKE.extrudeSteps));
    // Painted far copy first: the offset shrinks towards the glyph, and every copy is down-right of it.
    const offsets = extrusion.map((c) => [c[2], c[3]]);
    for (const [dx, dy] of offsets) assert.ok(dx > 0 && dy > 0 && dx === dy, '挤出没有向右下走');
    for (let k = 1; k < offsets.length; k += 1) {
      assert.ok(offsets[k][0] < offsets[k - 1][0], '挤出步长没有逐级收窄');
    }
    assert.ok(Math.abs(offsets.at(-1)[0] - BAKE.extrudeStepFactor * size) < 1e-9, '挤出步长不是 0.0076×字号');

    // 3) the three outline passes: same navy, different width, different offset each time.
    const outline = strokes.slice(2 + BAKE.extrudeSteps, 2 + BAKE.extrudeSteps + BAKE.strokePasses);
    assert.equal(new Set(outline.map((c) => c[4])).size, 1);
    assert.equal(outline[0][4], PALETTE.edge);
    assert.ok(new Set(outline.map((c) => c[5].toFixed(3))).size > 1, '三遍描边的线宽没有抖动');
    assert.ok(new Set(outline.map((c) => `${c[2].toFixed(2)},${c[3].toFixed(2)}`)).size > 1, '三遍描边没有位移抖动');
    for (const c of outline) {
      assert.ok(Math.abs(c[2]) <= 0.0163 * size + 1e-9, '描边抖动超过 ±1.5px@92');
      assert.ok(Math.abs(c[5] - BAKE.strokeWidthFactor * size) <= 0.15 * BAKE.strokeWidthFactor * size + 1e-9);
    }

    // 4) the inner purple line, thinner than the outline.
    assert.equal(strokes.at(-1)[4], PALETTE.edgeInner);
    assert.ok(strokes.at(-1)[5] < outline[0][5]);

    // 5) the gradient: four stops, top lilac → white → pale violet → purple.
    const stops = calls.filter((c) => c[0] === 'addColorStop').map((c) => [c[1], c[2]]);
    assert.deepEqual(stops, [
      [0, PALETTE.fillTop],
      [0.42, PALETTE.fillMid],
      [0.78, PALETTE.fillLower],
      [1, PALETTE.fillBottom],
    ]);

    // 6) the white highlight, at 0.32 alpha, nudged up-left.
    const highlight = fills.at(-1);
    assert.equal(highlight[4], '#FFFFFF');
    assert.equal(highlight[5], 0.32);
    assert.ok(highlight[3] < 0, '高光没有往上偏');
  }
});

test('anger plate: font string is the chosen Hiragino stack', () => {
  assert.equal(plateFont(92).startsWith('italic 900 92px "Hiragino Sans"'), true);
  assert.equal(plateFont(92).includes('"PingFang SC"'), true);
});

// ------------------------------------------------------------------------------------------------
// 3. lifecycle
// ------------------------------------------------------------------------------------------------

test('anger plate: pop in (0.6 → 1.06 → 1) over 180 ms, hold 1.4 s, fade 260 ms', () => {
  assert.equal(platePhase(-1).visible, false);
  assert.equal(platePhase(0).visible, true);
  assert.equal(platePhase(0).scale, TIMING.popFrom);
  assert.equal(platePhase(0).opacity, 0);

  const mid = platePhase(0.09);
  assert.ok(mid.scale > TIMING.popFrom && mid.scale <= TIMING.popPeak, `弹入中段 scale=${mid.scale}`);
  const overshoot = platePhase(0.18 * 0.7);
  assert.ok(Math.abs(overshoot.scale - TIMING.popPeak) < 1e-6, `回弹峰值 scale=${overshoot.scale}`);

  const settled = platePhase(0.181);
  assert.ok(Math.abs(settled.scale - 1) < 1e-6 && settled.opacity === 1);

  const hold = platePhase(0.9);
  assert.deepEqual([hold.visible, hold.scale, hold.opacity], [true, 1, 1]);

  const fading = platePhase((TIMING.popMs + TIMING.holdMs + TIMING.fadeMs * 0.5) / 1000);
  assert.ok(fading.visible && fading.opacity > 0 && fading.opacity < 1, '淡出段应半透明');
  assert.equal(platePhase((TIMING.popMs + TIMING.holdMs + TIMING.fadeMs) / 1000).visible, false);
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

  // 2 s of frames on the same outburst: no second trigger, and it ends hidden.
  let visibleFrames = 0;
  let retriggers = 0;
  for (let i = 0; i < 120; i += 1) {
    const step = advancePlate(clock, dt, 12.5);
    if (step.started) retriggers += 1;
    if (step.phase.visible) visibleFrames += 1;
  }
  assert.equal(retriggers, 0, '同一次生气里重播了');
  assert.ok(visibleFrames > 90 && visibleFrames < 120, `可见帧数 ${visibleFrames}`);
  assert.equal(clock.age, -1);

  // A later outburst (crossSince moved) shows it again.
  assert.equal(advancePlate(clock, dt, 30.25).started, true);
});

test('anger plate: nothing new until the cat gets angry again after hiding', () => {
  const clock = createPlateClock();
  advancePlate(clock, 0, 5);
  advancePlate(clock, 0, 6); // start
  for (let i = 0; i < 200; i += 1) advancePlate(clock, 1 / 60, 6);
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
  const board = { left: -0.5, right: 0.5, top: -0.1, bottom: -0.4 };
  const aspect = 420 / 440;
  const rect = plateNdcRect(board, aspect);
  assert.equal(rect.width, 1.0 * POLICY.widthFactor);
  assert.ok(Math.abs(rect.right - (board.right + POLICY.rightMarginNdc)) < 1e-9);
  assert.ok(Math.abs(rect.top - (board.top + POLICY.upFactor * 1.0)) < 1e-9);
  assert.ok(Math.abs(rect.height - (rect.width * aspect * BAKE.canvasH) / BAKE.canvasW) < 1e-12);
  // NDC y points up: "above the keyboard" means the plate's bottom edge has the larger y.
  assert.ok(rect.bottom > board.top, '字牌应整个在键盘顶沿之上');
});

test('anger plate: never off screen, whatever the board does', () => {
  for (const board of [
    { left: 0.2, right: 0.99, top: 0.9, bottom: 0.4 },
    { left: -0.99, right: -0.2, top: 0.5, bottom: 0.1 },
    { left: -0.1, right: 0.1, top: 0.98, bottom: 0.9 },
  ]) {
    const rect = plateNdcRect(board, 420 / 440);
    assert.ok(rect.left >= -POLICY.viewportInset - 1e-9 && rect.right <= POLICY.viewportInset + 1e-9);
    assert.ok(rect.bottom >= -POLICY.viewportInset - 1e-9 && rect.top <= POLICY.viewportInset + 1e-9);
    assert.equal(rect.width, (board.right - board.left) * POLICY.widthFactor);
  }
});

// ------------------------------------------------------------------------------------------------
// 5. the mount: lazy bake, one texture per shout, topmost in the scene, self-hiding
// ------------------------------------------------------------------------------------------------

test('anger plate: the mount bakes on the first outburst only, stays topmost, and hides itself', async () => {
  const THREE = await import('three');
  const restoreDom = installFakeCanvasDom();
  const realPerformance = globalThis.performance;
  const clock = { now: 1000 };
  try {
    globalThis.performance = { now: () => clock.now };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, CANVAS_W / CANVAS_H, 0.1, 100);
    camera.position.set(0.06, 4.31, 8.01);
    camera.lookAt(new THREE.Vector3(0.06, 0.82, 0.36));

    // A stand-in keyboard: one instanced mesh whose instances span a board-shaped box.
    const board = new THREE.Group();
    const keys = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.05, 0.14), new THREE.MeshBasicMaterial(), 4);
    [[-1.1, 0.7], [-1.1, 1.5], [1.1, 0.7], [1.1, 1.5]].forEach(([x, z], i) => {
      keys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.1, z));
    });
    keys.instanceMatrix.needsUpdate = true;
    board.add(keys);
    scene.add(board);
    scene.updateMatrixWorld(true);

    const plateOf = () =>
      scene.children.find((o) => o.isMesh && o.material && o.material.map && o.material.map.image?.width === BAKE.canvasW);

    // Calm: no texture, no mesh, no bake.
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    stepAngerPlate(THREE, scene, camera, board, -100, 1 / 60, TEXT);
    assert.equal(plateOf(), undefined, '不生气时就建好了字牌');

    // Anger starts: the plate appears, on top, with the sampled-at-2.7x texture.
    stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    const mesh = plateOf();
    assert.ok(mesh, '生气时没有出现字牌');
    assert.equal(mesh.visible, true);
    assert.equal(mesh.renderOrder, POLICY.renderOrder);
    assert.ok(POLICY.renderOrder > 150, 'renderOrder 没压过引擎里最高的 150（键盘点击标记）');
    assert.equal(mesh.material.depthTest, false);
    assert.equal(mesh.material.depthWrite, false);
    assert.equal(mesh.material.transparent, true);
    assert.equal(mesh.material.map.generateMipmaps, false);
    assert.equal(mesh.material.map.minFilter, THREE.LinearFilter);
    assert.equal(mesh.material.map.magFilter, THREE.LinearFilter);
    assert.equal(mesh.material.map.colorSpace, THREE.SRGBColorSpace);
    assert.equal(mesh.material.map.image.width, BAKE.canvasW);
    assert.equal(mesh.material.map.image.height, BAKE.canvasH);
    assert.ok(mesh.scale.x > 0 && mesh.scale.y > 0);

    // Held for the whole 1.84 s, then gone.
    for (let i = 0; i < 60; i += 1) stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(mesh.visible, true);
    assert.equal(mesh.material.opacity, 1);
    for (let i = 0; i < 60; i += 1) stepAngerPlate(THREE, scene, camera, board, 3.5, 1 / 60, TEXT);
    assert.equal(mesh.visible, false, '停留结束后没有淡出');

    // The next outburst reuses the same bake.
    const texture = mesh.material.map;
    stepAngerPlate(THREE, scene, camera, board, 9.25, 1 / 60, TEXT);
    assert.equal(mesh.visible, true);
    assert.equal(mesh.material.map, texture, '第二次生气重新烘焙了纹理');
    assert.equal(scene.children.filter((o) => o.isMesh && o.material?.map?.image?.width === BAKE.canvasW).length, 1);

    // Privacy / sleep / scruff: the grumpy block stops calling step, and the render hook takes the
    // stranded plate off screen.
    mesh.onBeforeRender();
    assert.equal(mesh.visible, true, '正常的 16 ms 帧间隔不该把它藏起来');
    clock.now += 600;
    mesh.onBeforeRender();
    assert.equal(mesh.visible, false, '失去驱动的字牌没有自己消失');
  } finally {
    globalThis.performance = realPerformance;
    restoreDom();
  }
});

// ------------------------------------------------------------------------------------------------
// 6. projection: real three + real KeyboardAndMouse3D at the engine's default camera
// ------------------------------------------------------------------------------------------------

const CANVAS_W = 420;
const CANVAS_H = 440;

function makeFakeCanvas2DContext() {
  const gradient = { addColorStop() {} };
  const target = {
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
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (t) => ({ width: String(t ?? '').length * 14 }),
  };
  return new Proxy(target, { get: (obj, prop) => (prop in obj ? obj[prop] : () => {}) });
}

function installFakeCanvasDom() {
  const prev = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const ctx = makeFakeCanvas2DContext();
      const canvas = { width: 0, height: 0, getContext: () => ctx };
      ctx.canvas = canvas;
      return canvas;
    },
  };
  return () => {
    globalThis.document = prev;
  };
}

/**
 * The engine's default camera, copied from `KuroCatEngine3D.update` step 1: fov 22, anchor
 * `(0.06, 0.82, 0.36)`, elevation 24.5°, azimuth 0, no render scale, no tablet, no trackpad.
 * `reqHalfW`/`baseDist` are the 65/98/108 table from the same place.
 */
function engineDefaultCamera(THREE, layoutId) {
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const fov = 22;
  const aspect = CANVAS_W / CANVAS_H;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  const el = (24.5 * Math.PI) / 180;
  const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
  const reqHalfW = layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56;
  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect)));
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

const projections = [];

test('anger plate: projection table at 420×440, layouts 65 and 108', async () => {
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

    for (const layoutId of ['65', '108']) {
      desk.rebuildBoard(layoutId, 'cat', false);
      scene.updateMatrixWorld(true);
      const camera = engineDefaultCamera(THREE, layoutId);

      const boardNdc = boardNdcRect(camera, desk.boardGroup, scratch);
      assert.ok(boardNdc.right > boardNdc.left && boardNdc.top > boardNdc.bottom);

      const boardPx = ndcRectToPx(boardNdc, CANVAS_W, CANVAS_H);
      const quad = ndcRectToPx(plateNdcRect(boardNdc, camera.aspect), CANVAS_W, CANVAS_H);
      const ink = inkRectPx(layoutModel, quad);

      const eye = eyeLowerLidWorld(THREE).project(camera);
      const eyeBottomPx = (0.5 - eye.y * 0.5) * CANVAS_H;

      const kbWidthPx = boardPx.right - boardPx.left;
      const row = {
        layoutId,
        keyboard: {
          left: boardPx.left,
          right: boardPx.right,
          top: boardPx.top,
          bottom: boardPx.bottom,
          width: kbWidthPx,
        },
        eyeBottomPx,
        quad,
        ink,
        screenHeight: quad.height,
        bakeScale: BAKE.canvasH / quad.height,
        clearOfEyes: quad.top - eyeBottomPx,
        clearOfKeyboard: boardPx.top - quad.bottom,
      };
      projections.push(row);

      // Fully on screen (the window is 420×440 and nothing may be cropped).
      assert.ok(quad.left >= 0 && quad.right <= CANVAS_W, `${layoutId}: 左/右沿出画 ${JSON.stringify(quad)}`);
      assert.ok(quad.top >= 0 && quad.bottom <= CANVAS_H, `${layoutId}: 上/下沿出画 ${JSON.stringify(quad)}`);
      assert.ok(ink.left >= 0 && ink.right <= CANVAS_W && ink.top >= 0 && ink.bottom <= CANVAS_H);

      // Width is 0.62 of the keyboard's.
      assert.ok(
        Math.abs(quad.width - kbWidthPx * POLICY.widthFactor) < 0.5,
        `${layoutId}: 宽度 ${quad.width.toFixed(1)} ≠ 0.62×${kbWidthPx.toFixed(1)}`,
      );
      // Right edge a hair past the keyboard's, never inside it.
      assert.ok(quad.right > boardPx.right, `${layoutId}: 右沿没压到键盘右沿`);
      assert.ok(quad.right - boardPx.right < 8, `${layoutId}: 右沿余量过大`);

      // Height stays in the 60–80 px band the bake resolution was chosen for.
      assert.ok(quad.height >= 60 && quad.height <= 80, `${layoutId}: 显示高度 ${quad.height.toFixed(1)}px`);
      assert.ok(row.bakeScale >= 2.5, `${layoutId}: 烘焙只有 ${row.bakeScale.toFixed(2)}×`);

      // The quad really does land on that NDC rect once the mount puts it in front of the camera:
      // build it in camera space, push it through the camera, and read the corners back.
      const quad3d = plateLocalQuad(camera, plateNdcRect(boardNdc, camera.aspect));
      const seen = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
        new THREE.Vector3(
          quad3d.x + (sx * quad3d.widthUnits) / 2,
          quad3d.y + (sy * quad3d.heightUnits) / 2,
          -POLICY.distance,
        )
          .applyMatrix4(camera.matrixWorld)
          .project(camera),
      );
      const rectNdc = plateNdcRect(boardNdc, camera.aspect);
      const got = {
        left: Math.min(...seen.map((v) => v.x)),
        right: Math.max(...seen.map((v) => v.x)),
        top: Math.max(...seen.map((v) => v.y)),
        bottom: Math.min(...seen.map((v) => v.y)),
      };
      for (const key of ['left', 'right', 'top', 'bottom']) {
        assert.ok(
          Math.abs(got[key] - rectNdc[key]) < 1e-6,
          `${layoutId}: 相机局部四边形投影回来对不上 ${key}（${got[key]} ≠ ${rectNdc[key]}）`,
        );
      }

      // Above the keyboard, below the cat's eyes — no cover-up on either side.
      assert.ok(row.clearOfKeyboard > 8, `${layoutId}: 下沿贴到键盘顶沿（${row.clearOfKeyboard.toFixed(1)}px）`);
      assert.ok(row.clearOfEyes > 8, `${layoutId}: 上沿压到猫眼下沿（${row.clearOfEyes.toFixed(1)}px）`);
    }

    // `viewer` is the orientation the owner actually runs (`settings.keyboardOrientation`): it
    // mirrors the keycaps instead of facing them. The plate hangs off the board's extents, so it
    // must land in exactly the same place.
    for (const row of projections) {
      desk.rebuildBoard(row.layoutId, 'viewer', false);
      scene.updateMatrixWorld(true);
      const camera = engineDefaultCamera(THREE, row.layoutId);
      const boardNdc = boardNdcRect(camera, desk.boardGroup, scratch);
      const quad = ndcRectToPx(plateNdcRect(boardNdc, camera.aspect), CANVAS_W, CANVAS_H);
      for (const key of ['left', 'right', 'top', 'bottom']) {
        assert.ok(
          Math.abs(quad[key] - row.quad[key]) < 0.01,
          `${row.layoutId}/viewer: 键盘朝向改变了字牌位置（${key}: ${quad[key].toFixed(2)} ≠ ${row.quad[key].toFixed(2)}）`,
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
      `\n[${row.layoutId}] 键盘 left=${row.keyboard.left.toFixed(1)} right=${row.keyboard.right.toFixed(1)}` +
        ` top=${row.keyboard.top.toFixed(1)} bottom=${row.keyboard.bottom.toFixed(1)} width=${row.keyboard.width.toFixed(1)}` +
        `\n    字牌 quad: left=${row.quad.left.toFixed(1)} right=${row.quad.right.toFixed(1)}` +
        ` top=${row.quad.top.toFixed(1)} bottom=${row.quad.bottom.toFixed(1)}` +
        ` w=${row.quad.width.toFixed(1)} h=${row.screenHeight.toFixed(1)}` +
        `\n    字牌 ink : left=${row.ink.left.toFixed(1)} right=${row.ink.right.toFixed(1)}` +
        ` top=${row.ink.top.toFixed(1)} bottom=${row.ink.bottom.toFixed(1)}` +
        ` w=${row.ink.width.toFixed(1)} h=${row.ink.height.toFixed(1)}` +
        `\n    猫眼下沿=${row.eyeBottomPx.toFixed(1)}  距猫眼=${row.clearOfEyes.toFixed(1)}` +
        `  距键盘顶沿=${row.clearOfKeyboard.toFixed(1)}  烘焙比=${row.bakeScale.toFixed(2)}×`,
    );
  }
});
