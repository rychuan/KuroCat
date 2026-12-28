import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Node's native TypeScript loader needs the extension for extensionless imports.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier)) {
      const parentDir = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : repoRoot;
      const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
      if (fs.existsSync(tsCandidate)) {
        return { shortCircuit: true, url: pathToFileURL(tsCandidate).href };
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  DA_FEIYU_GAZE_MAX_X,
  DA_FEIYU_GAZE_MAX_Y,
  mapDaFeiYuLocalGaze,
  resolveDaFeiYuPointerGaze,
} = await import('../src/dafeiyuGaze.ts');
const {
  DA_FEIYU_NEUTRAL_BLINK_EYE_RECTS,
  DA_FEIYU_NEUTRAL_BLINK_FEATHER,
  daFeiYuNeutralBlinkMaskWeight,
} = await import('../src/dafeiyuBlink.ts');
const { computeAnchoredScreenGaze } = await import('../src/obsEyeAnchor.ts');

const EYE = { x: 190, y: 248 };
const baseInput = {
  mode: 'screen',
  eyeWorld: EYE,
  bodyTilt: 0,
  logicalW: 420,
  logicalH: 440,
  cursor: null,
  cursorOverCat: false,
  screenGazeAnchor: null,
  hasGlobalScreenCursor: true,
  globalMouseNX: 0.5,
  globalMouseNY: 0.5,
};

test('DaFeiYu window mode keeps the original direct-local eye projection', () => {
  assert.deepEqual(mapDaFeiYuLocalGaze({ x: EYE.x + 42, y: EYE.y - 58 }, EYE, 0), {
    x: 2,
    y: -2,
  });
  assert.deepEqual(mapDaFeiYuLocalGaze({ x: EYE.x + 1000, y: EYE.y - 1000 }, EYE, 0), {
    x: DA_FEIYU_GAZE_MAX_X,
    y: -DA_FEIYU_GAZE_MAX_Y,
  });

  // Rotation into the tilted body-local frame is preserved.
  const rotated = mapDaFeiYuLocalGaze({ x: EYE.x + 100, y: EYE.y }, EYE, Math.PI / 2);
  assert.ok(Math.abs(rotated.x) < 1e-12);
  assert.ok(Math.abs(rotated.y - -100 / 29) < 1e-12);

  const direct = resolveDaFeiYuPointerGaze({
    ...baseInput,
    mode: 'window',
    cursor: { x: EYE.x + 42, y: EYE.y - 58 },
    globalMouseNX: 0.99,
    globalMouseNY: 0.01,
  });
  assert.deepEqual(direct, { x: 2, y: -2 });
});

test('DaFeiYu screen mode centers a corner-parked fish instead of pinning eyes to a corner', () => {
  // Fish parked bottom-right of the screen; cursor is at screen center, far away.
  const farTopLeftCursor = { x: EYE.x - 300, y: EYE.y - 300 };
  const centered = resolveDaFeiYuPointerGaze({
    ...baseInput,
    cursor: farTopLeftCursor,
    globalMouseNX: 0.5,
    globalMouseNY: 0.5,
  });
  assert.ok(Math.abs(centered.x) < 1e-12);
  assert.ok(Math.abs(centered.y) < 1e-12);

  // The original direct mode would stare at the extreme bottom-left corner.
  const direct = resolveDaFeiYuPointerGaze({
    ...baseInput,
    mode: 'window',
    cursor: farTopLeftCursor,
  });
  assert.equal(direct.x, -DA_FEIYU_GAZE_MAX_X);
  assert.equal(direct.y, -DA_FEIYU_GAZE_MAX_Y);
});

test('DaFeiYu screen mode blends to true local eye contact near and over the fish', () => {
  const nearCursor = { x: EYE.x + 10.5, y: EYE.y + 5.8 };
  const nearLocal = mapDaFeiYuLocalGaze(nearCursor, EYE, 0);
  const near = resolveDaFeiYuPointerGaze({
    ...baseInput,
    cursor: nearCursor,
    globalMouseNX: 0.02,
    globalMouseNY: 0.98,
  });
  assert.deepEqual(near, nearLocal);

  const fartherCursor = { x: EYE.x + 200, y: EYE.y + 200 };
  const over = resolveDaFeiYuPointerGaze({
    ...baseInput,
    cursor: fartherCursor,
    cursorOverCat: true,
    globalMouseNX: 0.02,
    globalMouseNY: 0.98,
  });
  assert.deepEqual(over, mapDaFeiYuLocalGaze(fartherCursor, EYE, 0));
});

test('DaFeiYu screen mode smooths between screen-centered and local gaze', () => {
  const midCursor = { x: EYE.x + 0.6 * 420, y: EYE.y }; // normalized halo distance = 0.6
  const input = {
    ...baseInput,
    cursor: midCursor,
    globalMouseNX: 0.1,
    globalMouseNY: 0.5,
  };
  const local = mapDaFeiYuLocalGaze(midCursor, EYE, 0);
  const screen = resolveDaFeiYuPointerGaze({ ...input, cursor: null });
  const blended = resolveDaFeiYuPointerGaze(input);
  assert.ok(screen.x < 0 && local.x > 0);
  // At distance 0.6, smoothstep is exactly 0.5, so localBlend is 0.5.
  assert.ok(Math.abs(blended.x - (screen.x + local.x) / 2) < 1e-12);
  assert.ok(Math.abs(blended.y - (screen.y + local.y) / 2) < 1e-12);

  const atFull = resolveDaFeiYuPointerGaze({
    ...input,
    cursor: { x: EYE.x + 0.38 * 420, y: EYE.y },
  });
  assert.ok(atFull.x > 4);
  const atNone = resolveDaFeiYuPointerGaze({
    ...input,
    cursor: { x: EYE.x + 0.82 * 420, y: EYE.y },
  });
  assert.ok(atNone.x < 0);
});

test('DaFeiYu screen mode works from global cursor data and stays safe without it', () => {
  const right = resolveDaFeiYuPointerGaze({ ...baseInput, globalMouseNX: 0.9, globalMouseNY: 0.5 });
  const left = resolveDaFeiYuPointerGaze({ ...baseInput, globalMouseNX: 0.1, globalMouseNY: 0.5 });
  assert.ok(right.x > 3 && right.y === 0);
  assert.ok(left.x < -3 && left.y === 0);
  assert.ok(Math.abs(left.x + right.x) < 1e-12);

  const up = resolveDaFeiYuPointerGaze({ ...baseInput, globalMouseNX: 0.5, globalMouseNY: 0.1 });
  const down = resolveDaFeiYuPointerGaze({ ...baseInput, globalMouseNX: 0.5, globalMouseNY: 0.9 });
  assert.ok(up.y < -2 && down.y > 2);
  assert.ok(Math.abs(up.y) < down.y, 'upward gaze should stay gentler than downward gaze');
  assert.ok(Math.abs(up.x) < 1e-12 && Math.abs(down.x) < 1e-12);

  // Embedded previews carry only window-local cursor coordinates.
  const cursor = { x: EYE.x + 21, y: EYE.y - 29 };
  const fallback = resolveDaFeiYuPointerGaze({
    ...baseInput,
    cursor,
    hasGlobalScreenCursor: false,
    globalMouseNX: 0.9,
  });
  assert.deepEqual(fallback, mapDaFeiYuLocalGaze(cursor, EYE, 0));
});

test('DaFeiYu screen mode honors the OBS / Live anchored screen basis', () => {
  const anchor = { x: 0.14, y: 0.82 }; // bottom-left overlay: screen center is up-right
  const expected = computeAnchoredScreenGaze(0.5, 0.5, anchor);
  const gaze = resolveDaFeiYuPointerGaze({
    ...baseInput,
    screenGazeAnchor: anchor,
    globalMouseNX: 0.5,
    globalMouseNY: 0.5,
  });
  assert.ok(Math.abs(gaze.x - expected.gx * DA_FEIYU_GAZE_MAX_X) < 1e-12);
  assert.ok(Math.abs(gaze.y - expected.gyDown * DA_FEIYU_GAZE_MAX_Y) < 1e-12);
  assert.ok(gaze.x > 0 && gaze.y < 0);
});

test('DaFeiYu live eyes stay fully opaque near centre (no ghosted double iris)', () => {
  const rendererSource = fs.readFileSync(new URL('../src/dafeiyuRenderer.ts', import.meta.url), 'utf8');
  // Regression guard for the old gazeMag / 0.55 opacity fade that left the original
  // open eyes visible beneath a translucent procedural eye overlay near screen centre.
  assert.doesNotMatch(rendererSource, /gazeMag\s*\/\s*0\.55/);
  assert.doesNotMatch(rendererSource, /ctx\.globalAlpha\s*=\s*alpha\s*;/);
});

test('DaFeiYu neutral blink takes only closed eyelids, never the smile or blush mask', () => {
  assert.equal(DA_FEIYU_NEUTRAL_BLINK_FEATHER, 3);
  assert.equal(DA_FEIYU_NEUTRAL_BLINK_EYE_RECTS.length, 2);
  // Sample points inside both eye patches are taken from the closed-lid art.
  assert.equal(daFeiYuNeutralBlinkMaskWeight(84, 136), 1);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(136, 136), 1);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(62, 120), 1);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(158, 151), 1);
  // Mouth, chin and blush below the eyes stay 100% from idle art (neutral mouth).
  assert.equal(daFeiYuNeutralBlinkMaskWeight(112, 158), 0);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(90, 156), 0);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(140, 156), 0);
  // Nose bridge/gap between the eyes is not touched either.
  assert.equal(daFeiYuNeutralBlinkMaskWeight(112, 136), 0);
  // The feather is limited to a soft 3px fringe, then returns to untouched idle pixels.
  const edge = daFeiYuNeutralBlinkMaskWeight(61, 120);
  assert.ok(edge > 0 && edge < 1);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(59, 120), 0);
  assert.equal(daFeiYuNeutralBlinkMaskWeight(80, 117), 0);
});
