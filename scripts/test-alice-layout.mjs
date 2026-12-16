import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createServer } from 'vite';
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
const manifest = JSON.parse(read('src/assets/keycraft/manifest.json'));
const loaderCall = 'createKeycraftKeyboard(this.desk.boardGroup)';
const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
  plugins: [{
    name: 'alice-loader-test-double',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/catEngine3d.ts')) return null;
      assert.ok(code.includes(loaderCall), '测试桩找不到 Keycraft 加载调用点');
      return code.replace(loaderCall, 'globalThis.__aliceCreateKeycraft(this.desk.boardGroup)');
    },
  }],
});
after(async () => {
  delete globalThis.__aliceCreateKeycraft;
  await vite.close();
});

const { KEYBOARD_LAYOUTS, getKeyboardLayout, resolveKeyByVk } = await vite.ssrLoadModule('/src/keyboardLayout.ts');
const { ALICE_KEYS, ALICE_TOTAL_UNITS } = await vite.ssrLoadModule('/src/local/keycraftKeys.ts');
const { KEYCRAFT_UNIT, atlasCellUv, keycraftDecalSize } = await vite.ssrLoadModule('/src/local/keycraftLayout.ts');

function fakeCanvasDom() {
  const previous = globalThis.document;
  const previousPath2D = globalThis.Path2D;
  globalThis.Path2D = class {};
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const gradient = { addColorStop() {} };
      const target = {
        canvas: null,
        font: '16px sans-serif',
        measureText: (text) => ({ width: String(text ?? '').length * 10 }),
        createLinearGradient: () => gradient,
        createRadialGradient: () => gradient,
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      };
      const ctx = new Proxy(target, {
        get(object, property) {
          if (property in object) return object[property];
          return () => {};
        },
      });
      const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
      ctx.canvas = canvas;
      return canvas;
    },
  };
  return () => {
    globalThis.document = previous;
    globalThis.Path2D = previousPath2D;
  };
}

function cameraFor(w, h) {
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
}

function legacyBoardNdcRect(camera, boardGroup, scratch) {
  camera.updateMatrixWorld();
  const box = scratch.box.makeEmpty();
  boardGroup.updateWorldMatrix(true, true);
  for (const child of boardGroup.children) {
    if (child.isInstancedMesh) box.expandByObject(child);
  }
  if (box.isEmpty()) box.setFromObject(boardGroup);
  let left = Infinity;
  let right = -Infinity;
  let top = -Infinity;
  let bottom = Infinity;
  let i = 0;
  for (let a = 0; a < 2; a += 1) {
    scratch.axis[0] = a === 0 ? box.min.x : box.max.x;
    for (let b = 0; b < 2; b += 1) {
      scratch.axis[1] = b === 0 ? box.min.y : box.max.y;
      for (let c = 0; c < 2; c += 1) {
        const v = scratch.corners[i++];
        v.set(scratch.axis[0], scratch.axis[1], c === 0 ? box.min.z : box.max.z).project(camera);
        left = Math.min(left, v.x);
        right = Math.max(right, v.x);
        top = Math.max(top, v.y);
        bottom = Math.min(bottom, v.y);
      }
    }
  }
  return { left, right, top, bottom };
}

function instancedBox(name, width, height, depth) {
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshBasicMaterial(),
    1,
  );
  mesh.name = name;
  mesh.setMatrixAt(0, new THREE.Matrix4());
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function fakeKeyboard(boardGroup) {
  const group = new THREE.Group();
  group.name = 'keycraft-alice68';
  group.add(instancedBox('alice-keycaps', 2.25, 0.1, 0.75));
  const chassis = new THREE.Group();
  chassis.name = 'keycraft-chassis';
  boardGroup.add(group);
  boardGroup.parent?.add(chassis);
  const specById = new Map(ALICE_KEYS.map((spec) => [spec.id, spec]));
  const keyboard = {
    group,
    chassis,
    entries: manifest.placements.map((p, index) => ({
      spec: specById.get(p.id),
      x: (index % 17) * 0.1,
      z: Math.floor(index / 17) * 0.1,
      scaleX: p.w * KEYCRAFT_UNIT,
      scaleZ: p.h * KEYCRAFT_UNIT,
      depth: 0.05,
    })),
    boardWidth: 2.39,
    disposeCount: 0,
    setKeyDown() {},
    dispose() {
      this.disposeCount += 1;
      group.removeFromParent();
      chassis.removeFromParent();
    },
  };
  return keyboard;
}

function engineWithDesk(KuroCatEngine3D, desk) {
  return Object.assign(Object.create(KuroCatEngine3D.prototype), {
    desk,
    keycraft: null,
    keycraftToken: 0,
    paws: { L: { keyId: null }, R: { keyId: null } },
    tailTap: { keyId: null },
    wakeRendering() {},
    syncDeskFloorShadows() {},
  });
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('round 115: the old four layouts are unchanged; Alice is the 5th', () => {
  const ids = Object.keys(KEYBOARD_LAYOUTS).sort();
  assert.deepEqual(ids, ['108', '65', '98', 'alice', 'macbook']);
  const snap = {
    '65': [15, 5, 63],
    '98': [19.5, 6.25, 98],
    '108': [22.7, 6.25, 108],
    macbook: [15, 6, 78],
  };
  for (const [id, [units, rows, keys]] of Object.entries(snap)) {
    const layout = KEYBOARD_LAYOUTS[id];
    assert.equal(layout.totalUnits, units, `${id} units 变了`);
    assert.equal(layout.totalRows, rows, `${id} rows 变了`);
    assert.equal(layout.keys.length, keys, `${id} keys 变了`);
  }
  assert.equal(KEYBOARD_LAYOUTS.alice.keys.length, 68);
  assert.equal(KEYBOARD_LAYOUTS.alice.totalRows, 5);
  assert.ok(Math.abs(KEYBOARD_LAYOUTS.alice.totalUnits - ALICE_TOTAL_UNITS) < 1e-6);
});

test('round 115: Alice key ids exactly equal manifest placement ids', () => {
  assert.deepEqual(
    ALICE_KEYS.map((key) => key.id).sort(),
    manifest.placements.map((placement) => placement.id).sort(),
  );
  assert.equal(new Set(ALICE_KEYS.map((key) => key.id)).size, 68);
  const modelIds = new Set(manifest.models.map((model) => model.id));
  for (const placement of manifest.placements) assert.ok(modelIds.has(placement.modelId), `${placement.id} modelId 不在 models`);
  const angles = new Set(ALICE_KEYS.map((key) => key.angle ?? 0));
  for (const angle of angles) assert.ok([-12, 0, 12].includes(angle));
  assert.ok(ALICE_KEYS.some((key) => key.pcb === 'left'));
  assert.ok(ALICE_KEYS.some((key) => key.pcb === 'right'));
  assert.equal(resolveKeyByVk(0x20, 'alice')?.label, 'SPACE');
  assert.equal(resolveKeyByVk(0x5a, 'alice')?.label, 'Z');
  assert.equal(resolveKeyByVk(0x70, 'alice'), null);
  assert.ok(resolveKeyByVk(0x70, '65'));
});

test('round 115: local CSS/2D drawing and lazy 3D wiring stay at their call sites', () => {
  const twoD = strip(read('src/catEngine.ts'));
  assert.ok(twoD.includes("if (this.keyboardLayout === 'alice')"));
  assert.ok(twoD.includes('drawAliceKeyboard2D(ctx,'));
  assert.ok(!twoD.includes('private drawAliceKeyboard('));
  const local2d = strip(read('src/local/keycraft2d.ts'));
  assert.ok(local2d.includes('ALICE_FILLS[key.id]'));
  assert.ok(local2d.includes('key.angle'));
  assert.ok(!strip(read('src/style.css')).includes('.seg-control.seg-5'));
  assert.ok(read('src/local/menu-overrides.css').includes('#sys-input-acc .seg-control.seg-5'));

  const threeD = read('src/local/keycraftKeyboard.ts');
  assert.ok(threeD.includes('new THREE.InstancedMesh('));
  assert.ok(threeD.includes('createKeycapMaterial(material)'));
  assert.ok(threeD.includes('new THREE.MeshBasicMaterial('));
  assert.ok(threeD.includes('MeshoptDecoder'));
  assert.ok(threeD.includes('.setMeshoptDecoder(MeshoptDecoder)'));
  assert.ok(threeD.includes('await MeshoptDecoder.ready'));
  assert.ok(threeD.includes('createKeycraftChassis(boardGroup, loader, boardWidth)'));
  assert.ok(threeD.includes('missingLegends'));
  assert.ok(threeD.includes('hitTestAt('));
  const chassis = read('src/local/keycraftChassis.ts');
  assert.ok(chassis.includes('boardGroup.parent.add(chassis)'));
  assert.ok(!chassis.includes('boardGroup.add(chassis)'));
  assert.ok(!chassis.includes('new THREE.BoxGeometry('));
  assert.ok(chassis.includes('if (part?.replacesGeometry)'));
  assert.ok(chassis.includes('prepareMaterials(main.scene, manifest.chassis.parts)'));
  assert.ok(chassis.includes('prepareMaterials(badges.scene, [])'));

  const engine = strip(read('src/catEngine3d.ts'));
  assert.ok(engine.includes("if (layout !== 'alice') return;"));
  assert.ok(engine.includes(loaderCall));
  assert.ok(engine.includes('this.desk.onKeyVisual ='));
  assert.ok(engine.includes('this.desk.setKeycraftEntries('));
  assert.ok(engine.includes('this.keycraft.hitTestAt('));
  assert.ok(engine.includes('getKeyById(hit.id)'));
  assert.ok(engine.includes('catch {'));
  assert.ok(engine.includes('this.detachKeycraft();'));
  assert.ok(engine.includes('this.keycraft.dispose();'));
  const keyboard3d = strip(read('src/keyboard3d.ts'));
  assert.doesNotMatch(keyboard3d, /(?:this\.)?(?:sideInstanced|topInstanced)\.visible\s*=/);
});

test('round 115: real old-layout boardGroups exactly match the pre-Alice projection', async () => {
  const restore = fakeCanvasDom();
  let desk;
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const scene = new THREE.Scene();
    desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const camera = cameraFor(420, 440);
    for (const layout of ['65', '98', '108', 'macbook']) {
      desk.rebuildBoard(layout, 'cat', false);
      desk.sideInstanced.name = 'sideInstanced';
      desk.topInstanced.name = 'topInstanced';
      for (const child of desk.boardGroup.children) {
        if (!child.isInstancedMesh) child.visible = false;
      }
      assert.deepEqual(
        desk.boardGroup.children.filter((child) => child.isInstancedMesh && child.visible).map((child) => child.name).sort(),
        ['sideInstanced', 'topInstanced'],
      );
      scene.updateMatrixWorld(true);
      assert.deepEqual(
        boardNdcRect(camera, desk.boardGroup, scratch),
        legacyBoardNdcRect(camera, desk.boardGroup, scratch),
        `${layout} 投影不再逐值等于 9ad1cc6`,
      );
    }
  } finally {
    desk?.dispose();
    restore();
  }
});

test('round 115: Alice projection contains keycaps only, never hidden inner/outer chassis', () => {
  const scratch = createPlateScratch(THREE);
  const camera = cameraFor(420, 440);
  const measure = (shells) => {
    const scene = new THREE.Scene();
    const board = new THREE.Group();
    board.position.set(0.24, 0.015, 1.08);
    board.rotation.set(0.06, -0.042, 0);
    const alice = new THREE.Group();
    alice.name = 'keycraft-alice68';
    alice.add(instancedBox('alice-keycaps', ALICE_TOTAL_UNITS * KEYCRAFT_UNIT, 0.1, 5.658913386 * KEYCRAFT_UNIT));
    if (shells) {
      const inner = new THREE.Mesh(new THREE.BoxGeometry(20, 4, 20), new THREE.MeshBasicMaterial());
      inner.visible = false;
      board.add(inner);
      const outer = new THREE.Mesh(new THREE.BoxGeometry(30, 5, 30), new THREE.MeshBasicMaterial());
      outer.visible = false;
      board.add(outer);
    }
    board.add(alice);
    scene.add(board);
    scene.updateMatrixWorld(true);
    return boardNdcRect(camera, board, scratch);
  };
  assert.deepEqual(measure(true), measure(false));
});

test('round 116: Alice final plate draw differs from a real instanced 65 by at most 5%', () => {
  const scratch = createPlateScratch(THREE);
  for (const [w, h] of [[280, 220], [420, 440]]) {
    const camera = cameraFor(w, h);
    const measure = (boardW, boardD) => {
      const scene = new THREE.Scene();
      const board = new THREE.Group();
      board.position.set(0.24, 0.015, 1.08);
      board.rotation.set(0.06, -0.042, 0);
      board.add(instancedBox('sideInstanced', boardW, 0.1, boardD));
      board.add(instancedBox('topInstanced', boardW, 0.1, boardD));
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(boardW + 0.5, 0.2, boardD + 0.5), new THREE.MeshBasicMaterial());
      chassis.visible = false;
      board.add(chassis);
      scene.add(board);
      scene.updateMatrixWorld(true);
      const rect = boardNdcRect(camera, board, scratch);
      const base = plateNdcRect(rect, camera.aspect);
      const fit = plateScaleFit(base, null, rect, { width: w, height: h }, 1, ANGER_PLATE_TIMING, ANGER_PLATE_POLICY);
      return { width: base.width * fit.scale, height: base.height * fit.scale };
    };
    const old65 = measure(15 * 0.15, 5 * 0.15);
    const alice = measure(ALICE_TOTAL_UNITS * KEYCRAFT_UNIT, 5.658913386 * KEYCRAFT_UNIT);
    const widthDelta = Math.abs(alice.width - old65.width) / old65.width;
    const heightDelta = Math.abs(alice.height - old65.height) / old65.height;
    assert.ok(widthDelta <= 0.05, `${w}×${h} 字牌宽度差 ${(widthDelta * 100).toFixed(3)}%`);
    assert.ok(heightDelta <= 0.05, `${w}×${h} 字牌高度差 ${(heightDelta * 100).toFixed(3)}%`);
  }
});

test('round 115: repeated Alice settings load once; switching to 65 clears every Alice hook', async () => {
  const restore = fakeCanvasDom();
  let desk;
  const pending = [];
  const created = [];
  let loads = 0;
  globalThis.__aliceCreateKeycraft = (boardGroup) => {
    loads += 1;
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    pending.push(resolve);
    return promise.then(() => {
      const keyboard = fakeKeyboard(boardGroup);
      created.push(keyboard);
      return keyboard;
    });
  };
  try {
    const [{ KeyboardAndMouse3D }, { KuroCatEngine3D }] = await Promise.all([
      vite.ssrLoadModule('/src/keyboard3d.ts'),
      vite.ssrLoadModule('/src/catEngine3d.ts'),
    ]);
    desk = new KeyboardAndMouse3D(new THREE.Scene());
    const engine = engineWithDesk(KuroCatEngine3D, desk);
    engine.setKeyboardConfig('alice', 'cat');
    assert.equal(loads, 1);
    pending.shift()();
    await settle();
    const keyboard = engine.keycraft;
    assert.ok(keyboard);
    engine.setKeyboardConfig('alice', 'viewer');
    engine.setKeyboardConfig('alice', 'cat');
    assert.equal(loads, 1, 'alice → alice 重新加载了模型/字符图');
    assert.equal(engine.keycraft, keyboard);
    assert.equal(keyboard.disposeCount, 0);
    assert.equal(keyboard.group.parent, desk.boardGroup);

    engine.setKeyboardConfig('65', 'cat');
    assert.equal(keyboard.disposeCount, 1);
    assert.equal(engine.keycraft, null);
    assert.equal(desk.onKeyVisual, null);
    assert.deepEqual([...desk.keys.keys()].sort(), getKeyboardLayout('65').keys.map((key) => key.id).sort());
    assert.equal(desk.getKeyById('esc').spec, getKeyboardLayout('65').keys.find((key) => key.id === 'esc'));
    assert.equal(keyboard.group.parent, null);
    assert.equal(keyboard.chassis.parent, null);
  } finally {
    desk?.dispose();
    restore();
    delete globalThis.__aliceCreateKeycraft;
  }
});

test('round 115: a late Alice load is disposed without hiding the restored 65 board', async () => {
  const restore = fakeCanvasDom();
  let desk;
  let resolveLoad;
  const created = [];
  globalThis.__aliceCreateKeycraft = (boardGroup) => new Promise((resolve) => {
    resolveLoad = () => {
      const keyboard = fakeKeyboard(boardGroup);
      created.push(keyboard);
      resolve(keyboard);
    };
  });
  try {
    const [{ KeyboardAndMouse3D }, { KuroCatEngine3D }] = await Promise.all([
      vite.ssrLoadModule('/src/keyboard3d.ts'),
      vite.ssrLoadModule('/src/catEngine3d.ts'),
    ]);
    desk = new KeyboardAndMouse3D(new THREE.Scene());
    const engine = engineWithDesk(KuroCatEngine3D, desk);
    engine.setKeyboardConfig('alice', 'cat');
    engine.setKeyboardConfig('65', 'cat');
    const before = desk.boardGroup.children.map((child) => [child, child.visible]);
    resolveLoad();
    await settle();
    assert.equal(created.length, 1);
    assert.equal(created[0].disposeCount, 1);
    assert.equal(created[0].group.parent, null);
    assert.deepEqual(desk.boardGroup.children.map((child) => [child, child.visible]), before);
    assert.deepEqual([...desk.keys.keys()].sort(), getKeyboardLayout('65').keys.map((key) => key.id).sort());
    assert.equal(desk.onKeyVisual, null);
  } finally {
    desk?.dispose();
    restore();
    delete globalThis.__aliceCreateKeycraft;
  }
});

test('round 115: Keycraft dispose releases chassis and atlas resources', async () => {
  const { KeycraftKeyboard } = await vite.ssrLoadModule('/src/local/keycraftKeyboard.ts');
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const chassis = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 2), new THREE.MeshStandardMaterial());
  chassis.add(base);
  scene.add(group, chassis);
  const atlasTexture = new THREE.CanvasTexture({ width: 1, height: 1 });
  const atlasMaterial = new THREE.MeshBasicMaterial({ map: atlasTexture });
  const chassisTexture = new THREE.Texture();
  base.material.map = chassisTexture;
  const disposed = { geometry: 0, material: 0, texture: 0, atlasMaterial: 0, atlasTexture: 0 };
  base.geometry.dispose = () => { disposed.geometry += 1; };
  base.material.dispose = () => { disposed.material += 1; };
  chassisTexture.dispose = () => { disposed.texture += 1; };
  atlasMaterial.dispose = () => { disposed.atlasMaterial += 1; };
  atlasTexture.dispose = () => { disposed.atlasTexture += 1; };
  const keyboard = new KeycraftKeyboard(group, chassis, [], [], [], atlasTexture, atlasMaterial, 0, 0, 4);
  keyboard.dispose();
  assert.deepEqual(disposed, { geometry: 1, material: 1, texture: 1, atlasMaterial: 1, atlasTexture: 1 });
  assert.equal(group.parent, null);
  assert.equal(chassis.parent, null);
  const engineSource = strip(read('src/catEngine3d.ts'));
  const disposeStart = engineSource.indexOf('public dispose(): void');
  const disposeEnd = engineSource.indexOf('private readonly renderFrame', disposeStart);
  assert.ok(engineSource.slice(disposeStart, disposeEnd).includes('this.detachKeycraft();'));
});

test('round 115: atlas UV region and target decal have the same aspect ratio', () => {
  for (const placement of [manifest.placements.find((p) => p.w === 1), manifest.placements.find((p) => p.w > 2.5)]) {
    const decal = keycraftDecalSize(placement);
    const uv = atlasCellUv(0, 8, 128, 1024, 1024, decal.width / decal.height, 8);
    const uvAspect = ((uv.u1 - uv.u0) * 1024) / ((uv.v1 - uv.v0) * 1024);
    const decalAspect = decal.width / decal.height;
    assert.ok(Math.abs(uvAspect - decalAspect) / decalAspect <= 0.02, `${placement.id}: UV ${uvAspect} != decal ${decalAspect}`);
  }
  const source = strip(read('src/local/keycraftKeyboard.ts'));
  assert.ok(source.includes('keycraftDecalSize(p)'));
  assert.ok(source.includes('new THREE.PlaneGeometry(decalSize.width, decalSize.height)'));
  assert.ok(source.includes('holder.position.set(local.x, 0, local.z)'));
});

test('round 116: keycaps are unlit, keep instance fill, and bake normal-based shading', async () => {
  const { applyKeycapVertexShade, createKeycapMaterial } = await vite.ssrLoadModule('/src/local/keycraftKeyboard.ts');
  const material = createKeycapMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff }));
  assert.equal(material.type, 'MeshBasicMaterial');
  assert.equal(material.vertexColors, true);
  assert.equal(material.toneMapped, false);
  assert.equal(material.color.getHex(), 0xffffff, '实例色之前不能再乘黑色');
  const geometry = new THREE.BoxGeometry();
  applyKeycapVertexShade(geometry);
  const normals = geometry.getAttribute('normal');
  const colors = geometry.getAttribute('color');
  assert.ok(colors, '没有烘焙顶点明暗');
  for (let i = 0; i < normals.count; i += 1) {
    const expected = 0.8 + 0.2 * Math.abs(normals.getY(i));
    assert.ok(Math.abs(colors.getX(i) - expected) < 1e-6);
    assert.equal(colors.getX(i), colors.getY(i));
    assert.equal(colors.getY(i), colors.getZ(i));
  }
  material.dispose();
  geometry.dispose();
});

test('round 116: chassis materials use linear RGB and configurable node mapping', async () => {
  const { keycraftNodeKey, keycraftUnlitMaterial } = await vite.ssrLoadModule('/src/local/keycraftChassis.ts');
  assert.equal(
    keycraftNodeKey('Front | lower wing.001'),
    keycraftNodeKey('carnival_alice_Front___lower_wing_001'),
  );
  const part = manifest.chassis.parts[0];
  const steel = part.materials['Carnival | steel'];
  const replaced = keycraftUnlitMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff }), steel);
  assert.equal(replaced.type, 'MeshBasicMaterial');
  assert.equal(replaced.toneMapped, false);
  assert.equal(replaced.map, null);
  replaced.color.toArray().forEach((channel, index) => {
    assert.ok(Math.abs(channel - steel.linearRgb[index]) < 1e-6);
  });
  const texture = new THREE.Texture();
  const inherited = keycraftUnlitMaterial(
    new THREE.MeshStandardMaterial({ map: texture }),
    part.materials['Matrix PVD 石洗银 r1'],
  );
  assert.equal(inherited.map, texture, 'inherit 材质不能丢掉石洗贴图');
  replaced.dispose();
  inherited.dispose();
  texture.dispose();
});
