/**
 * Round 123: the hover scale grip on the keyboard's bottom-right corner.
 *
 * Pure half (plain Node, no DOM): `src/local/scaleGrip.ts`'s position / drag / show-matrix helpers.
 * Projection half: the real `KeyboardAndMouse3D` + the anger plate's `boardNdcRect` project the
 * keyboard for all four layouts × both orientations at the real 280×220 window and 420×440, and the
 * grip box is checked to sit just outside that projection while staying inside the window.
 *
 * `node --test scripts/test-local-scale-grip.mjs`
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const {
  SCALE_GRIP,
  baseSumForLayout,
  computeGripPosition,
  gripShouldShow,
  isScaleGripDragging,
  scaleFromDrag,
} = await import('../src/local/scaleGrip.ts');

const LAYOUTS = ['65', '98', '108', 'macbook'];
const HIT = SCALE_GRIP.hitPx;
const MARGIN = SCALE_GRIP.marginPx;

function expectedPosition(right, bottom, winW, winH) {
  return {
    left: Math.max(MARGIN, Math.min(right + MARGIN, winW - MARGIN - HIT)),
    top: Math.max(MARGIN, Math.min(bottom + MARGIN, winH - MARGIN - HIT)),
  };
}

test('round 123: grip position = keyboard bottom-right + 8, clamped inside the window', () => {
  // 2D projections at the owner's 280×220 window (one representative keyboard box per layout) and
  // the big 420×440 window. The 2D engine shrinks its keyboard with the window; these boxes are the
  // values its `getKeyboardClientBounds()` reports around the resting pose.
  const cases = [
    { id: '2d/65/280', right: 246, bottom: 187, winW: 280, winH: 220 },
    { id: '2d/98/280', right: 258, bottom: 191, winW: 280, winH: 220 },
    { id: '2d/108/280', right: 264, bottom: 195, winW: 280, winH: 220 },
    { id: '2d/macbook/280', right: 246, bottom: 187, winW: 280, winH: 220 },
    { id: '2d/65/420', right: 372, bottom: 372, winW: 420, winH: 440 },
    { id: '2d/98/420', right: 390, bottom: 380, winW: 420, winH: 440 },
    { id: '2d/108/420', right: 402, bottom: 386, winW: 420, winH: 440 },
  ];
  for (const c of cases) {
    const got = computeGripPosition({ right: c.right, bottom: c.bottom }, c.winW, c.winH);
    const want = expectedPosition(c.right, c.bottom, c.winW, c.winH);
    assert.deepEqual(got, want, `${c.id}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
    assert.ok(got.left >= MARGIN && got.top >= MARGIN, `${c.id} escaped the top/left margin`);
    assert.ok(got.left + HIT <= c.winW - MARGIN, `${c.id} escaped the right edge`);
    assert.ok(got.top + HIT <= c.winH - MARGIN, `${c.id} escaped the bottom edge`);
  }
});

test('round 123: a keyboard touching the edge pins the grip 8px inside, never outside', () => {
  const flush = computeGripPosition({ right: 280, bottom: 220 }, 280, 220);
  assert.deepEqual(flush, { left: 280 - MARGIN - HIT, top: 220 - MARGIN - HIT });
  const tiny = computeGripPosition({ right: 60, bottom: 50 }, 100, 100);
  assert.deepEqual(tiny, { left: 68, top: 58 });
  const corner = computeGripPosition({ right: -10, bottom: -10 }, 280, 220);
  assert.deepEqual(corner, { left: MARGIN, top: MARGIN }, 'negative projection still stays at 8px');
});

test('round 123: drag arithmetic is 1% granular, diagonal, and clamps to 0.20–2.00', () => {
  const sum = baseSumForLayout('65');
  assert.equal(sum, 420 + 440);
  assert.equal(baseSumForLayout('98'), 480 + 450);
  assert.equal(baseSumForLayout('108'), 540 + 456);
  assert.equal(baseSumForLayout('macbook'), 420 + 440);

  assert.equal(scaleFromDrag(1, 8.6, 0, sum), 1.01, '8.6px right = +1%');
  assert.equal(scaleFromDrag(1, 0, 8.6, sum), 1.01, '8.6px down = +1% (dx+dy)');
  assert.equal(scaleFromDrag(1, -17.2, 0, sum), 0.98, 'up = smaller');
  assert.equal(scaleFromDrag(1, 4.3, 4.3, sum), 1.01, 'diagonal halves the travel per axis');
  assert.equal(scaleFromDrag(1, 0.5, 0, sum), 1.0, 'sub-step movement does not jitter');
  assert.equal(scaleFromDrag(1, 1000, 0, sum), 2.0);
  assert.equal(scaleFromDrag(1, -1000, 0, sum), 0.2);
  assert.equal(scaleFromDrag(0.5, 86, 0, sum), 0.6, 'startScale is the drag origin');
  assert.equal(scaleFromDrag(2, 200, 0, sum), 2.0);
});

test('round 123: every exclusive mode hides the grip; dragging always keeps it', () => {
  const clear = {
    hovered: true,
    dragging: false,
    clickThroughLocked: false,
    dragInFlight: false,
    nativeDragActive: false,
    peekEdge: false,
    fishing: false,
    cafe: false,
    piano: false,
    treat: false,
    tailPicker: false,
    privacy: false,
    contextMenu: false,
  };
  assert.equal(gripShouldShow(clear), true);
  assert.equal(gripShouldShow({ ...clear, hovered: false }), false, 'no hover, no grip');
  const blockers = [
    'clickThroughLocked',
    'dragInFlight',
    'nativeDragActive',
    'peekEdge',
    'fishing',
    'cafe',
    'piano',
    'treat',
    'tailPicker',
    'privacy',
    'contextMenu',
  ];
  for (const flag of blockers) {
    assert.equal(gripShouldShow({ ...clear, [flag]: true }), false, `${flag} must hide the grip`);
    assert.equal(gripShouldShow({ ...clear, [flag]: true, dragging: true }), true, `${flag} cannot hide an in-flight drag`);
  }
  assert.equal(isScaleGripDragging(), false, 'not dragging before any pointerdown');
});

test('round 123: the canvas mousedown early-returns while the grip is dragging', () => {
  const main = read('src/main.ts');
  const marker = 'const handleCanvasMouseDown = async (e: MouseEvent) => {';
  const lines = main.split('\n').map((line) => line.replace(/\r$/, ''));
  const at = lines.findIndex((line) => line.includes(marker));
  assert.ok(at >= 0, 'handleCanvasMouseDown missing');
  const firstLine = lines.slice(at + 1).find((line) => line.trim() !== '')?.trim() ?? '';
  assert.equal(firstLine, 'if (isScaleGripDragging()) return;', `first statement is "${firstLine}"`);
  assert.ok(
    main.includes('attachScaleGrip({'),
    'main.ts does not call attachScaleGrip',
  );
  assert.equal((main.match(/attachScaleGrip\(/g) || []).length, 1, 'attachScaleGrip must be wired once');
  assert.ok(
    main.includes("void invoke('resize_window_scale_top_left', { scale: next })"),
    'grip commit does not call the top-left resize command',
  );
  assert.ok(
    main.includes("void invoke('set_scale_grip_hit_rect', { rect })"),
    'grip never reports its click-through hit box',
  );
  assert.ok(
    main.includes('if (isScaleGripDragging()) return;'),
    'isScaleGripDragging is not imported/used',
  );
});

test('round 123: double-click resets to 100% and commits exactly once', () => {
  const src = read('src/local/scaleGrip.ts');
  assert.ok(src.includes('options.preview(1)'), 'double-click does not preview 100%');
  assert.ok(src.includes("scheduleCommit(1, 0)"), 'double-click does not commit 100%');
  assert.ok(
    src.includes('cancelPendingCommit();') && src.includes('pendingCommit = scale;'),
    'debounce ledger missing (rapid drags could persist twice)',
  );
  const dispose = src.indexOf('dispose: () => {');
  assert.ok(dispose > 0 && src.slice(dispose).includes('cancelPendingCommit();'), 'dispose leaks a pending commit');
});

test('round 123: the 3D keyboard projection feeds the grip on 4 layouts × 2 orientations × 2 windows', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const prevDocument = globalThis.document;
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = class Path2DStub {
    constructor() {}
  };
  const gradient = { addColorStop() {} };
  const fakeContext = (canvas) => {
    const target = {
      canvas,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      font: '16px sans-serif',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      shadowColor: 'transparent',
      shadowBlur: 0,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'low',
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      measureText: (t) => ({ width: String(t ?? '').length * 8 }),
    };
    return new Proxy(target, { get: (obj, prop) => (prop in obj ? obj[prop] : () => {}) });
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { width: 0, height: 0, style: {}, isConnected: false };
      canvas.getContext = () => fakeContext(canvas);
      return canvas;
    },
    getElementById: () => null,
  };
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const rows = [];
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const { boardNdcRect, createPlateScratch, ndcRectToPx } = await vite.ssrLoadModule(
      '/src/local/angerPlate.ts',
    );
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const windows = [
      { width: 280, height: 220 },
      { width: 420, height: 440 },
    ];
    for (const layoutId of LAYOUTS) {
      for (const orientation of ['viewer', 'cat']) {
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        for (const viewport of windows) {
          const camera = defaultCamera(THREE, layoutId, viewport);
          const ndc = boardNdcRect(camera, desk.boardGroup, scratch);
          const px = ndcRectToPx(ndc, viewport.width, viewport.height);
          assert.ok(px.width > 20 && px.height > 8, `${layoutId}/${orientation}/${viewport.width} empty projection`);
          const right = px.left + px.width;
          const bottom = px.top + px.height;
          const grip = computeGripPosition({ right, bottom }, viewport.width, viewport.height);
          const want = expectedPosition(right, bottom, viewport.width, viewport.height);
          assert.deepEqual(grip, want, `${layoutId}/${orientation}/${viewport.width}: grip math`);
          assert.ok(grip.left >= MARGIN && grip.top >= MARGIN, `${layoutId}/${orientation} margin`);
          assert.ok(grip.left + HIT <= viewport.width - MARGIN, `${layoutId}/${orientation} right edge`);
          assert.ok(grip.top + HIT <= viewport.height - MARGIN, `${layoutId}/${orientation} bottom edge`);
          rows.push({
            layoutId,
            orientation,
            window: `${viewport.width}x${viewport.height}`,
            keyboard: [right.toFixed(1), bottom.toFixed(1)],
            grip,
          });
        }
      }
    }
    assert.equal(rows.length, LAYOUTS.length * 2 * 2);
  } finally {
    await vite.close();
    globalThis.document = prevDocument;
    globalThis.Path2D = prevPath2D;
  }
});

/** Same camera the 3D engine builds for a resting pet (`catEngine3d.ts`). */
function defaultCamera(THREE, layoutId, viewport) {
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const fov = 22;
  const aspect = viewport.width / viewport.height;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  const elevation = (24.5 * Math.PI) / 180;
  const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
  const reqHalfW = layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56;
  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect)));
  camera.position.set(anchor.x, anchor.y + Math.sin(elevation) * dist, anchor.z + Math.cos(elevation) * dist);
  camera.lookAt(anchor);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}
