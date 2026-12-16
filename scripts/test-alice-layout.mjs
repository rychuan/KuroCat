// Round 114: Alice as the 5th layout without touching the old four.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { KEYBOARD_LAYOUTS, getKeyboardLayout, resolveKeyByVk } from '../src/keyboardLayout.ts';
import { ALICE_KEYS, ALICE_TOTAL_UNITS } from '../src/local/keycraftKeys.ts';
import { KEYCRAFT_UNIT } from '../src/local/keycraftLayout.ts';
import {
  ANGER_PLATE_POLICY,
  ANGER_PLATE_TIMING,
  boardNdcRect,
  createPlateScratch,
  plateNdcRect,
  plateScaleFit,
} from '../src/local/angerPlate.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('round 114: the old four layouts are unchanged; Alice is the 5th', () => {
  const ids = Object.keys(KEYBOARD_LAYOUTS).sort();
  assert.deepEqual(ids, ['108', '65', '98', 'alice', 'macbook']);
  const snap = {
    '65': [15, 5, 63],
    '98': [19.5, 6.25, 98],
    '108': [22.7, 6.25, 108],
    macbook: [15, 6, 78],
  };
  for (const [id, [units, rows, keys]] of Object.entries(snap)) {
    const l = KEYBOARD_LAYOUTS[id];
    assert.equal(l.totalUnits, units, `${id} units 变了`);
    assert.equal(l.totalRows, rows, `${id} rows 变了`);
    assert.equal(l.keys.length, keys, `${id} keys 变了`);
  }
  assert.equal(KEYBOARD_LAYOUTS.alice.keys.length, 68);
  assert.equal(KEYBOARD_LAYOUTS.alice.totalRows, 5);
  assert.ok(Math.abs(KEYBOARD_LAYOUTS.alice.totalUnits - ALICE_TOTAL_UNITS) < 1e-6);
});

test('round 114: Alice keys are placement ids, with angles and PCB halves', () => {
  assert.equal(ALICE_KEYS.length, 68);
  assert.equal(new Set(ALICE_KEYS.map((k) => k.id)).size, 68, 'Alice key id 不唯一');
  const angles = new Set(ALICE_KEYS.map((k) => k.angle ?? 0));
  for (const a of angles) assert.ok([-12, 0, 12].includes(a), `角度 ${a} 不是 ±12`);
  assert.ok(ALICE_KEYS.some((k) => k.pcb === 'left'), '没有左半 PCB');
  assert.ok(ALICE_KEYS.some((k) => k.pcb === 'right'), '没有右半 PCB');
  assert.equal(getKeyboardLayout('alice').keys.length, 68);
  assert.equal(resolveKeyByVk(0x20, 'alice')?.label, 'SPACE');
  assert.equal(resolveKeyByVk(0x5a, 'alice')?.label, 'Z');
  // Alice must not fall back to another layout (F1 is absent from Alice-68).
  assert.equal(resolveKeyByVk(0x70, 'alice'), null);
  assert.ok(resolveKeyByVk(0x70, '65'));
});

test('round 114: 2D and 3D only switch to Alice on demand, chassis stays out of projection', () => {
  const twoD = strip(read('src/catEngine.ts'));
  assert.ok(twoD.includes("if (this.keyboardLayout === 'alice')"), '2D 没有 alice 分支');
  assert.ok(twoD.includes('private drawAliceKeyboard('), '没有简化 Alice 2D');
  assert.ok(twoD.includes('ALICE_FILLS[key.id]'), '2D 没有逐键 fill');
  assert.ok(twoD.includes('key.angle'), '2D 没有用 placement 角度');

  // Raw source: its Vite glob strings contain `/*`, which a naïve comment stripper would eat.
  const threeD = read('src/local/keycraftKeyboard.ts');
  assert.ok(threeD.includes('new THREE.InstancedMesh('), '不是 InstancedMesh');
  assert.ok(threeD.includes('boardGroup.parent.add(chassis)'), '外壳没有放在 boardGroup 外');
  assert.ok(!threeD.includes('boardGroup.add(chassis)'), '外壳进了 boardGroup');
  assert.ok(threeD.includes('missingLegends'), '缺字没有记录');
  assert.ok(threeD.includes('mat.map = null') || threeD.includes('clone.map = null'), '没有去掉压色贴图');
  assert.ok(threeD.includes('hitTestAt('), '没有 raycast 命中');

  const engine = strip(read('src/catEngine3d.ts'));
  assert.ok(engine.includes("if (layout !== 'alice') return;"), '非 alice 也会加载 Keycraft');
  assert.ok(engine.includes('createKeycraftKeyboard(this.desk.boardGroup)'), '没有按需加载');
  assert.ok(engine.includes('this.desk.onKeyVisual ='), '没有按下同源');
  assert.ok(engine.includes('this.desk.setKeycraftEntries('), '没有把 Alice placement 交给 paw/hit');
  assert.ok(engine.includes('this.keycraft.hitTestAt('), '命中没有走 raycast');
  assert.ok(engine.includes('getKeyById(hit.id)'), '命中没有回同一个 placement');
  assert.ok(engine.includes('catch {'), '加载失败没有 fallback');
  assert.ok(engine.includes('this.detachKeycraft();'), '切布局没有卸载');
  assert.ok(engine.includes('this.keycraft.dispose();'), '卸载没有释放实例');
});

test('round 114: Alice plate size stays within 10% of 65 at both windows', () => {
  const scratch = createPlateScratch(THREE);
  const cameraFor = (w, h) => {
    const aspect = w / h;
    const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
    const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
    const el = (24.5 * Math.PI) / 180;
    const tan = Math.tan((22 * Math.PI) / 360);
    const dist = Math.max(8.1, 1.56 / (tan * Math.max(0.55, aspect))) / 0.5;
    camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
    camera.lookAt(anchor);
    camera.updateMatrixWorld(true);
    return camera;
  };
  for (const [w, h] of [[280, 220], [420, 440]]) {
    const camera = cameraFor(w, h);
    const measure = (boardW, boardD) => {
      const scene = new THREE.Scene();
      const bg = new THREE.Group();
      bg.position.set(0.24, 0.015, 1.08);
      bg.rotation.set(0.06, -0.042, 0);
      const proxy = new THREE.Mesh(
        new THREE.BoxGeometry(boardW, 0.2, boardD),
        new THREE.MeshBasicMaterial(),
      );
      proxy.position.y = 0.1;
      bg.add(proxy);
      scene.add(bg);
      scene.updateMatrixWorld(true);
      const board = boardNdcRect(camera, bg, scratch);
      const base = plateNdcRect(board, camera.aspect);
      const fit = plateScaleFit(base, null, board, { width: w, height: h }, 1, ANGER_PLATE_TIMING, ANGER_PLATE_POLICY);
      return { width: base.width * fit.scale, height: base.height * fit.scale };
    };
    const old65 = measure(15 * 0.15, 5 * 0.15);
    const alice = measure(ALICE_TOTAL_UNITS * KEYCRAFT_UNIT, 5.658913386 * KEYCRAFT_UNIT);
    const dw = Math.abs(alice.width - old65.width) / old65.width;
    const dh = Math.abs(alice.height - old65.height) / old65.height;
    assert.ok(dw <= 0.1, `${w}×${h} 字牌宽度差 ${(dw * 100).toFixed(1)}% > 10%`);
    assert.ok(dh <= 0.1, `${w}×${h} 字牌高度差 ${(dh * 100).toFixed(1)}% > 10%`);
  }
});
