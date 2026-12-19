import assert from 'node:assert/strict';
import test from 'node:test';

const gradient = { addColorStop() {} };
function fakeContext(canvas) {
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
}

function installDom() {
  const previousDocument = globalThis.document;
  const previousPath = globalThis.Path2D;
  const previousRect = globalThis.DOMRect;
  globalThis.Path2D = class Path2DStub {};
  globalThis.DOMRect = class DOMRectStub {
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x;
      this.y = y;
      this.left = x;
      this.top = y;
      this.width = width;
      this.height = height;
      this.right = x + width;
      this.bottom = y + height;
    }
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { width: 0, height: 0, style: {} };
      canvas.getContext = () => fakeContext(canvas);
      return canvas;
    },
    getElementById: () => null,
  };
  return () => {
    globalThis.document = previousDocument;
    globalThis.Path2D = previousPath;
    globalThis.DOMRect = previousRect;
  };
}

function camera(THREE, width = 420, height = 440) {
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const fov = 22;
  const aspect = width / height;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  const elevation = (24.5 * Math.PI) / 180;
  const distance = Math.max(8.1, 1.56 / (Math.tan((fov * Math.PI) / 360) * Math.max(0.55, aspect)));
  camera.position.set(anchor.x, anchor.y + Math.sin(elevation) * distance, anchor.z + Math.cos(elevation) * distance);
  camera.lookAt(anchor);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

test('keyboardBounds pure functions reproduce the 65@100% board and front face exactly', async () => {
  const restore = installDom();
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const { projectKeyboardClientBounds, projectKeyboardFrontBezelClientBounds } = await import(
      '../src/local/keyboardBounds.ts'
    );
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    desk.rebuildBoard('65', 'viewer', false);
    scene.updateMatrixWorld(true);
    const rect = { left: 10, top: 20, width: 420, height: 440 };
    const full = projectKeyboardClientBounds(desk.getBoardFrameLocal(), desk.boardGroup, camera(THREE), rect, new THREE.Vector3());
    const front = projectKeyboardFrontBezelClientBounds(
      desk.getBoardFrameLocal(),
      desk.boardGroup,
      true,
      camera(THREE),
      rect,
      new THREE.Vector3(),
    );
    const expectedFull = { left: 67.7422645171844, top: 331.3121483290776, width: 354.42118538361774, height: 95.55210534592578 };
    const expectedFront = { left: 67.92790134324073, top: 404.4890865299101, width: 353.98618880228383, height: 22.375167145093315 };
    for (const [key, value] of Object.entries(expectedFull)) assert.ok(Math.abs(full[key] - value) < 1e-8, `full.${key}`);
    for (const [key, value] of Object.entries(expectedFront)) assert.ok(Math.abs(front[key] - value) < 1e-8, `front.${key}`);
    assert.equal(front.bottom, full.bottom, 'front face must be the bottom slab, not the key deck');

    const zero = projectKeyboardClientBounds(desk.getBoardFrameLocal(), desk.boardGroup, camera(THREE), { left: 0, top: 0, width: 0, height: 0 }, new THREE.Vector3());
    assert.deepEqual([zero.left, zero.top, zero.width, zero.height], [0, 0, 0, 0]);
    desk.boardGroup.visible = false;
    assert.equal(
      projectKeyboardFrontBezelClientBounds(desk.getBoardFrameLocal(), desk.boardGroup, true, camera(THREE), rect, new THREE.Vector3()),
      null,
    );
    assert.equal(
      projectKeyboardFrontBezelClientBounds({ width: 0, depth: 0, height: 0 }, desk.boardGroup, true, camera(THREE), rect, new THREE.Vector3()),
      null,
    );
  } finally {
    await vite.close();
    restore();
  }
});
