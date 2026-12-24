// Round 121: the 3D paw/tail must tap the real key top for every key, on every layout.
//
// The desk clamps a typing target to the current layout's true key span (f/j hand split, full
// row depth). This suite drives the real `KeyboardAndMouse3D` (Vite SSR + a fake canvas) and
// walks all four layouts, asserting each key's paw/tail target equals `keyTopWorld` minus the
// same press drop — i.e. nothing is silently clamped onto a different key.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const { reachKeyTopLocal } = await import('../src/local/pawReach.ts');

const gradient = { addColorStop() {} };
function makeFakeContext(canvas) {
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

function installFakeDom() {
  const prevDocument = globalThis.document;
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = class Path2DStub {
    constructor() {}
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { width: 0, height: 0, style: {}, isConnected: false };
      canvas.getContext = () => makeFakeContext(canvas);
      return canvas;
    },
    getElementById: () => null,
  };
  return () => {
    globalThis.document = prevDocument;
    globalThis.Path2D = prevPath2D;
  };
}

async function loadDesk(KeyboardAndMouse3D, scene, layoutId = '65', orientation = 'cat') {
  const desk = new KeyboardAndMouse3D(scene);
  desk.rebuildBoard(layoutId, orientation, false);
  scene.updateMatrixWorld(true);
  return desk;
}

const LAYOUTS = ['65', '98', '108', 'macbook'];

test('round 121: every key is reachable by its own paw on all four layouts', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const rows = [];
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    for (const orientation of ['viewer', 'cat']) {
      for (const layoutId of LAYOUTS) {
        const scene = new THREE.Scene();
        const desk = new KeyboardAndMouse3D(scene);
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        const keys = [...desk.keys.values()];
        const split = desk.getPawSplitX();
        const reach = desk.getPawReach();
        const f = desk.getKeyById('f');
        const j = desk.getKeyById('j');
        assert.ok(f && j, `${layoutId}/${orientation} 缺少 f/j`);
        assert.ok(Math.abs(split - (f.x + j.x) * 0.5) < 1e-9, `${layoutId}/${orientation} splitX 不是 f/j 中点`);
        for (const k of keys) {
          assert.ok(k.x >= reach.minX - 1e-9 && k.x <= reach.maxX + 1e-9, `${layoutId}/${orientation} ${k.spec.id} x 超出 reach`);
          assert.ok(k.z >= reach.minZ - 1e-9 && k.z <= reach.maxZ + 1e-9, `${layoutId}/${orientation} ${k.spec.id} z 超出 reach`);
        }
        let worst = 0;
        for (const k of keys) {
          k.depth = 0.031;
          const expected = desk.keyTopWorld(k.spec.id, new THREE.Vector3());
          const side = k.x < split ? -1 : 1;
          const got = desk.pawKeyTopWorld(k.spec.id, side, new THREE.Vector3());
          const d = Math.max(
            Math.abs(got.x - expected.x),
            Math.abs(got.y - expected.y),
            Math.abs(got.z - expected.z),
          );
          worst = Math.max(worst, d);
          assert.ok(d <= 1e-4, `${layoutId}/${orientation} ${k.spec.id} 爪目标偏离键顶 ${d}`);
          // Facing the cat mirrors every key, so f sits left in viewer and right in cat.
          if (k.spec.id === 'f') assert.equal(side, orientation === 'cat' ? 1 : -1, `${layoutId}/${orientation} f 手别错误`);
          if (k.spec.id === 'j') assert.equal(side, orientation === 'cat' ? -1 : 1, `${layoutId}/${orientation} j 手别错误`);
        }
        rows.push({ layoutId, orientation, split, f: f.x, j: j.x, reach, keys: keys.length, worst });
      }
    }
    for (const row of rows) {
      assert.ok(row.worst <= 1e-4, `${row.layoutId} 最坏偏差 ${row.worst}`);
    }
  } finally {
    await vite.close();
    restoreDom();
  }
});

test('round 121: the tail lands on every key top too, including far right / front rows', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    for (const orientation of ['viewer', 'cat']) {
      for (const layoutId of LAYOUTS) {
        const scene = new THREE.Scene();
        const desk = new KeyboardAndMouse3D(scene);
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        for (const k of desk.keys.values()) {
          k.depth = 0.018;
          const expected = desk.keyTopWorld(k.spec.id, new THREE.Vector3());
          const got = desk.tailKeyTopWorld(k.spec.id, new THREE.Vector3());
          const d = Math.max(
            Math.abs(got.x - expected.x),
            Math.abs(got.y - expected.y),
            Math.abs(got.z - expected.z),
          );
          assert.ok(d <= 1e-4, `${layoutId}/${orientation} 尾巴 ${k.spec.id} 偏离键顶 ${d}`);
        }
      }
    }
  } finally {
    await vite.close();
    restoreDom();
  }
});

test('round 122: either paw can reach any key — a mousing right paw taps left-half keys', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    for (const orientation of ['viewer', 'cat']) {
      for (const layoutId of LAYOUTS) {
        const scene = new THREE.Scene();
        const desk = new KeyboardAndMouse3D(scene);
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        const split = desk.getPawSplitX();
        const keys = [...desk.keys.values()];
        const leftKeys = keys.filter((k) => k.x < split);
        const rightKeys = keys.filter((k) => k.x > split);
        assert.ok(leftKeys.length > 0 && rightKeys.length > 0, `${layoutId}/${orientation} 半边键为空`);
        const check = (k, side) => {
          k.depth = 0.031;
          const expected = desk.keyTopWorld(k.spec.id, new THREE.Vector3());
          const got = desk.pawKeyTopWorld(k.spec.id, side, new THREE.Vector3());
          const d = Math.max(
            Math.abs(got.x - expected.x),
            Math.abs(got.y - expected.y),
            Math.abs(got.z - expected.z),
          );
          assert.ok(
            d <= 1e-4,
            `${layoutId}/${orientation} ${side > 0 ? '右' : '左'}爪按 ${k.spec.id} 偏离键顶 ${d}`,
          );
        };
        for (const k of leftKeys) check(k, 1);
        for (const k of rightKeys) check(k, -1);
        if (orientation === 'viewer' && layoutId === '65') {
          for (const id of ['q', 'a', 'esc']) {
            const k = desk.getKeyById(id);
            assert.ok(k && k.x < split, `65/${orientation} ${id} 不在左半`);
            check(k, 1);
          }
        }
        const byX = [...leftKeys].sort((a, b) => a.x - b.x);
        check(byX[0], 1);
        check(byX[byX.length - 1], 1);
        const rightByX = [...rightKeys].sort((a, b) => b.x - a.x);
        check(rightByX[0], -1);
        check(rightByX[rightByX.length - 1], -1);
      }
    }
  } finally {
    await vite.close();
    restoreDom();
  }
});

test('round 121: unknown ids stay inside the board frame instead of floating in space', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const restoreDom = installFakeDom();
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    for (const layoutId of LAYOUTS) {
      const scene = new THREE.Scene();
      const desk = await loadDesk(KeyboardAndMouse3D, scene, layoutId);
      const reach = desk.getPawReach();
      const halfW = desk.boardWidth * 0.5;
      const halfD = desk.boardD * 0.5;
      const inv = new THREE.Matrix4().copy(desk.boardGroup.matrixWorld).invert();
      for (const point of [
        desk.pawKeyTopWorld('__missing__', -1, new THREE.Vector3()),
        desk.pawKeyTopWorld('__missing__', 1, new THREE.Vector3()),
        desk.tailKeyTopWorld('__missing__', new THREE.Vector3()),
      ]) {
        const local = point.clone().applyMatrix4(inv);
        assert.ok(local.x >= reach.minX - 1e-6 && local.x <= reach.maxX + 1e-6, `${layoutId} 假 id x 悬空`);
        assert.ok(local.z >= reach.minZ - 1e-6 && local.z <= reach.maxZ + 1e-6, `${layoutId} 假 id z 悬空`);
        assert.ok(Math.abs(local.x) <= halfW && Math.abs(local.z) <= halfD, `${layoutId} 假 id 越出外框`);
      }
    }
  } finally {
    await vite.close();
    restoreDom();
  }
});

test('round 121: catEngine3d picks paws through the desk split, no private 0.05', () => {
  const engine = read('src/catEngine3d.ts');
  assert.ok(engine.includes('const splitX = this.desk.getPawSplitX() + (this.coTypeShiftCurr || 0) - (this.coTypeBoardOffsetX || 0);'), '没有用 desk.getPawSplitX() 并叠加 co-type 偏移');
  assert.ok(!engine.includes('let splitX = 0.05;'), '还留着写死的 splitX = 0.05');
  const desk = read('src/keyboard3d.ts');
  assert.ok(!desk.includes('boardMaxPawZ'), 'boardMaxPawZ 仍在');
  assert.ok(!desk.includes('pawSide < 0 ? -1.10 : -0.42'), '旧左右爪 X 窗口仍在');
  assert.ok(!desk.includes('Math.min(k.z, this.boardMaxPawZ)'), '旧 Z 钳制仍在');
  assert.ok(!desk.includes('pawSide < 0 ? this.pawReachMinX : this.pawSplitX'), '右爪仍被分界线夹住');
  assert.ok(desk.includes('computePawReach(this.keys.values()'), 'reach 计算没有下沉到 pawReach.ts');
  assert.ok((desk.match(/reachKeyTopLocal\(k,/g) ?? []).length === 2, '爪/尾巴没有共用 reachKeyTopLocal');
  const local = read('src/local/pawReach.ts');
  assert.ok(local.includes('export function computePawReach('));
  assert.ok(local.includes('export function reachKeyTopLocal('));
  assert.ok(!desk.includes('const wasClamped ='), 'keyboard3d.ts 还残留目标钳制算术');
});

test('Alice: a real key top overrides the legacy boardH/capH formula, including press depth', () => {
  const reach = { minX: -1, maxX: 1, minZ: -0.5, maxZ: 0.5 };
  const oldKey = { x: 0.2, z: 0.1, depth: 0.02 };
  const realKey = { ...oldKey, topY: 0.237 };
  assert.ok(Math.abs(reachKeyTopLocal(oldKey, 0, reach, 0.115, 0.056).y - 0.159) < 1e-9);
  assert.ok(Math.abs(reachKeyTopLocal(realKey, 0, reach, 0.115, 0.056).y - 0.217) < 1e-9);
  const clamped = reachKeyTopLocal({ ...realKey, x: 4 }, 0, reach, 0.115, 0.056);
  assert.ok(Math.abs(clamped.y - 0.224) < 1e-9, 'clamped paws retain 65% of the real-key press drop');
});
