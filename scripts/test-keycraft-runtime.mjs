// Round 113: Keycraft Alice-68 runtime mapping, renderer wiring and plate fit.
//
//   node --test scripts/test-keycraft-runtime.mjs

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  ALICE_VK,
  KEYCRAFT_UNIT,
  aliceKeyId,
  aliceVk,
  keycraftLayoutCenter,
  keycraftPlacementLocal,
} from '../src/local/keycraftLayout.ts';
import {
  ANGER_PLATE_TIMING,
  ANGER_PLATE_POLICY,
  boardNdcRect,
  createPlateScratch,
  layoutPlate,
  plateNdcRect,
  plateScaleFit,
  plateScaleRect,
  plateShiftRect,
  ndcRectToPx,
} from '../src/local/angerPlate.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const manifest = JSON.parse(read('src/assets/keycraft/manifest.json'));

test('round 113: Alice 68 placements map to VKs and ids by placement id', () => {
  assert.equal(manifest.placements.length, 68);
  for (const p of manifest.placements) {
    assert.equal(typeof aliceVk(p.key), 'number', `${p.id} ${p.key} 没有 VK`);
    assert.ok(aliceKeyId(p.key).length > 0, `${p.id} 没有 key id`);
  }
  // Repeated names still have unique placements; B / Y / SPACE are not keys.
  const b = manifest.placements.filter((p) => p.key === 'B');
  assert.ok(b.length >= 2 && b[0].id !== b[1].id, 'B 的 placement 不唯一');
  const spaces = manifest.placements.filter((p) => p.key === 'SPACE');
  assert.ok(spaces.length >= 2 && spaces[0].id !== spaces[1].id, 'SPACE 的 placement 不唯一');
  assert.equal(new Set(manifest.placements.map((p) => p.id)).size, 68);
  assert.equal(ALICE_VK.SPACE, 0x20);
  assert.equal(ALICE_VK.ESC, 0x1b);
});

test('round 113: placement world math stays inside the Alice footprint', () => {
  const c = keycraftLayoutCenter(manifest.placements);
  assert.ok(Math.abs(c.width - manifest.layoutUnits.width) < 1e-6);
  assert.ok(Math.abs(c.height - manifest.layoutUnits.height) < 1e-6);
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of manifest.placements) {
    const w = keycraftPlacementLocal(p, c.x, c.y);
    assert.ok(Math.abs(w.yaw) <= (12 * Math.PI) / 180 + 1e-9, `${p.id} 角度超过 ±12°`);
    minX = Math.min(minX, w.x);
    maxX = Math.max(maxX, w.x);
  }
  assert.ok(maxX - minX <= c.width * KEYCRAFT_UNIT + 1e-6, '世界宽度超出布局');
});

test('round 113: the renderer clones 68 keys, shares one atlas and never uses 382 objects', () => {
  const code = strip(read('src/local/keycraftKeyboard.ts'));
  assert.ok(code.includes('placements.length !== 68'), '没有 68 placement 守卫');
  assert.ok(code.includes('source.clone(true)'), '没有复用模型克隆');
  assert.ok(code.includes('mat.map = null'), '没有去掉压黑键帽的底色贴图');
  assert.ok(code.includes('new Set(placements.map((p) => p.model))'), '没有按模型去重');
  assert.equal((code.match(/new THREE\.CanvasTexture\(/g) ?? []).length, 1, '字符 atlas 不是一张');
  assert.equal((code.match(/document\.createElement\('canvas'\)/g) ?? []).length, 1, 'canvas 不是一次');
  assert.ok(code.includes('intersectObjects(this.hitMeshes'), '命中不是 raycast');
  assert.ok(code.includes('keycraftVk'), 'mesh 上没有 VK');
  assert.ok(code.includes('key.root.position.y = down ?'), '按下没有下沉被按键');
  assert.ok(!code.includes('scene.objects'), '渲染用到了 382 objects');

  const engine = strip(read('src/catEngine3d.ts'));
  assert.ok(engine.includes('createKeycraftKeyboard(this.desk.boardGroup)'), '引擎没有加载模型');
  assert.ok(engine.includes('this.keycraft.hitTestAt('), '引擎命中没有走 keycraft');
  const attachStart = engine.indexOf('private async attachKeycraftKeyboard(');
  assert.ok(attachStart >= 0, '没有 attachKeycraftKeyboard');
  const attach = engine.slice(attachStart, engine.indexOf('\n  }', attachStart));
  assert.ok(attach.includes('catch {'), '加载失败没有 catch');
  assert.ok(attach.includes('this.keycraft = null;'), '加载失败没有回退');
  assert.ok(attach.includes('this.desk.onKeyVisual ='), '没有接按下动画');
});

test('round 113: Alice-68 fits the plate inside 280×220 and 420×440', () => {
  const c = keycraftLayoutCenter(manifest.placements);
  const boardW = c.width * KEYCRAFT_UNIT;
  const boardD = c.height * KEYCRAFT_UNIT;
  const stub = (ch, size) => (ch.charCodeAt(0) < 0x2000 ? size * 0.6 : size * 0.98);
  const boardLayout = layoutPlate('極・限界突破!!', stub);
  const scratch = createPlateScratch(THREE);

  for (const [w, h] of [[280, 220], [420, 440]]) {
    const aspect = w / h;
    const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
    const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
    const el = (24.5 * Math.PI) / 180;
    const tan = Math.tan((22 * Math.PI) / 360);
    const dist = Math.max(8.1, 1.56 / (tan * Math.max(0.55, aspect))) / 0.5;
    camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
    camera.lookAt(anchor);
    camera.updateMatrixWorld(true);

    const scene = new THREE.Scene();
    const boardGroup = new THREE.Group();
    boardGroup.position.set(0.24, 0.015, 1.08);
    boardGroup.rotation.set(0.06, -0.042, 0);
    const proxy = new THREE.Mesh(
      new THREE.BoxGeometry(boardW, 0.2, boardD),
      new THREE.MeshBasicMaterial(),
    );
    proxy.position.y = 0.1;
    boardGroup.add(proxy);
    scene.add(boardGroup);
    scene.updateMatrixWorld(true);

    const board = boardNdcRect(camera, boardGroup, scratch);
    // Alice-68 is ~19.55u wide; the old 65% board (~15u) would project noticeably narrower.
    assert.ok(
      board.right - board.left > (w <= 320 ? 0.55 : 0.75),
      `${w}×${h} 键盘投影宽度 ${(board.right - board.left).toFixed(3)} 不像 Alice-68`,
    );
    const base = plateNdcRect(board, camera.aspect);
    const peak = w <= 320 || h <= 260 ? 1.04 : 1.06;
    const fit = plateScaleFit(base, boardLayout, board, { width: w, height: h }, 1, ANGER_PLATE_TIMING, ANGER_PLATE_POLICY, undefined, peak, 0);
    const rect = ndcRectToPx(
      plateShiftRect(plateScaleRect(base, fit.scale), fit.shiftX, fit.shiftY),
      w,
      h,
    );
    const cx = (rect.left + rect.right) / 2;
    const cy = (rect.top + rect.bottom) / 2;
    const qw = rect.width * peak;
    const qh = rect.height * peak;
    const ink = {
      left: cx - qw / 2 + (boardLayout.ink.left / boardLayout.canvasW) * qw,
      right: cx - qw / 2 + (boardLayout.ink.right / boardLayout.canvasW) * qw,
      top: cy - qh / 2 + (boardLayout.ink.top / boardLayout.canvasH) * qh,
      bottom: cy - qh / 2 + (boardLayout.ink.bottom / boardLayout.canvasH) * qh,
    };
    const kbW = board.right - board.left;
    const lidPx = (0.5 - (board.top + ANGER_PLATE_POLICY.eyelidClearanceVsKeyboardWidth * kbW) * 0.5) * h;
    assert.ok(ink.left >= 0, `${w}×${h} 左出框 ${ink.left.toFixed(1)}`);
    assert.ok(ink.right <= w, `${w}×${h} 右出框 ${ink.right.toFixed(1)}`);
    assert.ok(ink.top >= lidPx, `${w}×${h} 压猫眼线 ${ink.top.toFixed(1)} < ${lidPx.toFixed(1)}`);
    assert.ok(ink.bottom <= h, `${w}×${h} 下出框 ${ink.bottom.toFixed(1)}`);
    assert.equal(fit.scale, 1, `${w}×${h} 主牌被额外缩小`);
  }
});
