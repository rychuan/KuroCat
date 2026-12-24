import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import * as THREE from 'three';
import { createServer } from 'vite';

const gradient = { addColorStop() {} };
function makeFakeContext(canvas) {
  const target = {
    canvas,
    fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', globalAlpha: 1,
    font: '16px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', shadowColor: 'transparent', shadowBlur: 0,
    imageSmoothingEnabled: true, imageSmoothingQuality: 'low',
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (value) => ({ width: String(value ?? '').length * 8 }),
  };
  return new Proxy(target, { get: (object, property) => property in object ? object[property] : () => {} });
}
const previousDocument = globalThis.document;
const previousPath2D = globalThis.Path2D;
globalThis.Path2D = class Path2DStub {};
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas');
    const canvas = { width: 0, height: 0, style: {}, isConnected: false };
    canvas.getContext = () => makeFakeContext(canvas);
    return canvas;
  },
  getElementById: () => null,
};

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(async () => {
  const { setAliceAssetProviderForTests } = await vite.ssrLoadModule('/src/local/aliceAssets.ts');
  setAliceAssetProviderForTests(null);
  await vite.close();
  globalThis.document = previousDocument;
  globalThis.Path2D = previousPath2D;
});

const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
const { createAliceBoard } = await vite.ssrLoadModule('/src/local/aliceBoard.ts');
const {
  AliceAssetStore,
  setAliceAssetProviderForTests,
} = await vite.ssrLoadModule('/src/local/aliceAssets.ts');
const { ALICE_KEY_DEFS, ALICE_MODEL_IDS, ALICE_TEXTURE_BY_ID } = await vite.ssrLoadModule('/src/local/aliceLayoutData.ts');
const { prepareAliceRuntime } = await vite.ssrLoadModule('/src/local/aliceRuntime.ts');
await prepareAliceRuntime();
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function model(box = [0.018, 0.012, 0.018]) {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(...box),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, emissive: '#000000' }),
  );
  mesh.name = 'keycap-mesh';
  root.add(mesh);
  return root;
}

function makeAssets() {
  const keycapModels = new Map(ALICE_MODEL_IDS.map((id) => [id, model()]));
  const textures = new Map(ALICE_KEY_DEFS.map((key) => {
    const texture = new THREE.Texture();
    texture.name = key.rawId;
    const uv = ALICE_TEXTURE_BY_ID.get(key.rawId).uv;
    texture.repeat.fromArray(uv.repeat);
    texture.offset.fromArray(uv.offset);
    texture.center.set(0, 0);
    texture.flipY = true;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    return [key.rawId, texture];
  }));
  const badges = new THREE.Group();
  badges.add(model([0.02, 0.002, 0.01]), model([0.01, 0.002, 0.01]));
  return { caseModel: model([0.4, 0.04, 0.2]), badgesModel: badges, keycapModels, textures };
}

function leaseFor(assets, onRelease = () => {}) {
  let released = false;
  return { assets, release() { if (!released) { released = true; onRelease(); } } };
}

function readyProvider(assets = makeAssets()) {
  const state = { retains: 0, loads: 0, releases: 0 };
  return {
    assets,
    state,
    retain() {
      state.retains += 1;
      return leaseFor(assets, () => { state.releases += 1; });
    },
    async load() {
      state.loads += 1;
      return leaseFor(assets, () => { state.releases += 1; });
    },
  };
}

function deskWith(provider, layout = 'alice') {
  setAliceAssetProviderForTests(provider);
  const scene = new THREE.Scene();
  const desk = new KeyboardAndMouse3D(scene);
  if (layout) desk.rebuildBoard(layout, 'viewer');
  scene.updateMatrixWorld(true);
  return { desk, scene };
}

function hit(desk, id) {
  const key = desk.getKeyById(id);
  const origin = desk.boardGroup.localToWorld(new THREE.Vector3(key.x, key.topY + 0.5, key.z));
  const direction = new THREE.Vector3(0, -1, 0).transformDirection(desk.boardGroup.matrixWorld);
  return desk.hitTestKey(new THREE.Raycaster(origin, direction));
}

test('Alice board: 68 real keys, badges, exact placement, native UV and real frame', () => {
  const provider = readyProvider();
  const { desk } = deskWith(provider);
  try {
    const board = desk.aliceBoard;
    assert.ok(board);
    assert.equal(desk.keys.size, 68);
    assert.equal(board.root.userData.keyCount, 68);
    assert.equal(board.root.userData.badgeCount, 2);
    assert.equal(board.root.parent, desk.boardGroup);
    assert.ok(Math.abs(desk.getBoardFrameLocal().width - 2.39) < 1e-6);
    assert.notEqual(desk.getBoardFrameLocal().height, 0.112);
    const esc = desk.getKeyById('esc');
    const escDef = ALICE_KEY_DEFS.find((key) => key.spec.id === 'esc');
    assert.equal(esc.object.position.x, escDef.placement.local_mm[0] / 1000);
    assert.equal(esc.object.position.z, escDef.placement.local_mm[2] / 1000);
    assert.equal(esc.object.parent.rotation.x, 0.127409);
    const w = desk.getKeyById('w');
    assert.ok(Math.abs(w.object.rotation.y - -12 * Math.PI / 180) < 1e-12);
    const base = esc.object.getObjectByName('keycap-mesh');
    const legend = esc.object.getObjectByName('alice-legend-esc');
    assert.equal(legend.geometry, base.geometry);
    assert.equal(legend.parent, base);
    assert.notEqual(legend.geometry.type, 'PlaneGeometry');
    assert.equal(legend.userData.nativeKeycapUv, true);
    const uv = ALICE_TEXTURE_BY_ID.get('0,0').uv;
    assert.deepEqual(legend.material.map.repeat.toArray(), uv.repeat);
    assert.deepEqual(legend.material.map.offset.toArray(), uv.offset);
    assert.equal(legend.material.map.flipY, true);
    assert.deepEqual(legend.material.map.center.toArray(), [0, 0]);
    assert.equal(legend.material.transparent, true);
    assert.equal(legend.material.map.minFilter, THREE.LinearFilter);
    assert.equal(legend.material.map.magFilter, THREE.LinearFilter);
    const caseMaterial = board.root.getObjectByName('alice-carnival-case').children[0].material;
    assert.equal(caseMaterial.emissiveIntensity, 0.25);
    assert.deepEqual(caseMaterial.emissive.toArray(), caseMaterial.color.toArray());
    assert.equal(caseMaterial.emissiveMap, caseMaterial.map);
    assert.deepEqual(esc.materials[0].emissive.toArray(), esc.materials[0].color.toArray());
    assert.equal(esc.materials[0].emissiveIntensity, 0.25);
  } finally {
    desk.dispose();
  }
});

test('Alice lighting: local shaders isolate the dedicated light layer from other scene objects', () => {
  const { desk } = deskWith(readyProvider());
  try {
    const board = desk.aliceBoard;
    const { key, fill, group } = board.lighting;
    assert.equal(key.intensity, 2.0);
    assert.equal(fill.intensity, 0.35);
    assert.equal(key.layers.mask, 1 << 31, 'Alice key light left its dedicated layer');
    assert.equal(fill.layers.mask, 1 << 31, 'Alice fill light left its dedicated layer');
    assert.equal(key.visible, false, 'real light nodes must not enter the global scene light list');
    assert.equal(fill.visible, false, 'real fill node must not enter the global scene light list');
    const aliceLayer = new THREE.Layers();
    aliceLayer.set(31);
    board.root.traverse((object) => {
      assert.ok(object.layers.test(aliceLayer), `${object.name || object.type} is not on the Alice layer`);
    });
    const other = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    assert.equal(other.layers.test(aliceLayer), false);
    assert.equal(other.material.userData.aliceLocalShading, undefined);
    const otherShader = { uniforms: {}, fragmentShader: '#include <opaque_fragment>' };
    other.material.onBeforeCompile(otherShader);
    assert.equal(otherShader.fragmentShader, '#include <opaque_fragment>');
    const aliceMaterial = desk.getKeyById('a').materials[0];
    assert.equal(aliceMaterial.userData.aliceLocalShading, true);
    const aliceShader = { uniforms: {}, fragmentShader: '#include <opaque_fragment>' };
    aliceMaterial.onBeforeCompile(aliceShader);
    assert.ok(aliceShader.fragmentShader.includes('aliceLocalIrradiance'));
    assert.ok(aliceShader.uniforms.aliceKeyDirection);
  } finally {
    desk.dispose();
  }
});

test('Alice lighting: removing the board disposes and detaches its light rig', () => {
  const { desk } = deskWith(readyProvider());
  const rig = desk.aliceBoard.lighting.group;
  try {
    desk.rebuildBoard('65', 'viewer');
    assert.equal(rig.userData.disposed, true, 'Alice light rig was not disposed');
    assert.equal(rig.parent, null, 'Alice light rig remains attached after board removal');
  } finally {
    desk.dispose();
  }
});

test('Alice board: mesh raycast distinguishes both Y and B; missing keys do not move paws', () => {
  const { desk } = deskWith(readyProvider());
  try {
    desk.scene?.updateMatrixWorld?.(true);
    desk.deskGroup.updateMatrixWorld(true);
    assert.equal(hit(desk, 'y').id, 'y');
    assert.equal(hit(desk, 'y_right').id, 'y_right');
    assert.equal(hit(desk, 'b').id, 'b');
    assert.equal(hit(desk, 'b_right').id, 'b_right');
    assert.equal(desk.resolveKey(0x70), null);
    assert.equal(desk.resolveKey(0x60), null);
    const f = desk.getKeyById('f');
    f.depth = 0.02;
    const expected = desk.keyTopWorld('f', new THREE.Vector3());
    const paw = desk.pawKeyTopWorld('f', -1, new THREE.Vector3());
    const tail = desk.tailKeyTopWorld('f', new THREE.Vector3());
    assert.ok(paw.distanceTo(expected) < 1e-6);
    assert.ok(tail.distanceTo(expected) < 1e-6);
  } finally {
    desk.dispose();
  }
});

test('Alice board: activeKeys depress and light only the target key', () => {
  const { desk } = deskWith(readyProvider());
  try {
    const a = desk.getKeyById('a');
    const w = desk.getKeyById('w');
    const aY = a.object.position.y;
    const wY = w.object.position.y;
    const wColor = w.materials[0].color.clone();
    assert.equal(a.materials[0].emissiveIntensity, 0.25);
    desk.setKeyDown('a', true);
    desk.update(0.05, false, false, 0, 0, false);
    for (let i = 0; i < 12; i += 1) desk.update(0.05, false, false, 0, 0, false);
    assert.ok(a.object.position.y < aY);
    assert.ok(a.glow > 0);
    assert.ok(a.materials[0].emissiveIntensity > 0.80, 'pressed key lost its original bright flash');
    assert.ok(a.materials[0].emissiveIntensity <= 0.82);
    assert.equal(w.object.position.y, wY);
    assert.deepEqual(w.materials[0].color.toArray(), wColor.toArray());
    desk.releaseAllKeys();
    for (let i = 0; i < 90; i += 1) desk.update(1 / 30, false, false, 0, 0, false);
    assert.equal(desk.activeKeys.size, 0);
    assert.equal(a.object.position.y, aY);
    assert.equal(a.materials[0].emissiveIntensity, 0.25);
  } finally {
    desk.dispose();
  }
});

test('Alice rebuild: ready cache is synchronous and the completion guard prevents duplicate builds', () => {
  const provider = readyProvider();
  const { desk } = deskWith(provider);
  try {
    const board = desk.aliceBoard;
    const root = board.root;
    assert.equal(provider.state.retains, 1);
    for (let i = 0; i < 4; i += 1) desk.rebuildBoard('alice', 'viewer');
    assert.ok(desk.aliceBoard === board, 'completion guard replaced the Alice board');
    assert.ok(board.root === root, 'completion guard replaced the Alice scene root');
    assert.equal(provider.state.retains, 1);
  } finally {
    desk.dispose();
  }
});

test('Alice rebuild: slow loading preserves the old board and stale requests cannot replace a newer layout', async () => {
  const assets = makeAssets();
  let resolveLoad;
  let releases = 0;
  let loads = 0;
  const provider = {
    retain: () => null,
    load: () => {
      loads += 1;
      return new Promise((resolve) => { resolveLoad = () => resolve(leaseFor(assets, () => { releases += 1; })); });
    },
  };
  const { desk } = deskWith(provider, null);
  const oldChildren = [...desk.boardGroup.children];
  const oldKey = desk.resolveKey(0x41);
  desk.rebuildBoard('alice', 'cat');
  desk.rebuildBoard('alice', 'viewer');
  assert.equal(loads, 1);
  assert.equal(desk.getLayoutId(), '65');
  assert.ok(desk.boardGroup.children.length === oldChildren.length && oldChildren.every((child, index) => desk.boardGroup.children[index] === child), 'old board children were replaced');
  assert.ok(desk.resolveKey(0x41) === oldKey, 'old input map was replaced');
  desk.rebuildBoard('98', 'cat');
  resolveLoad();
  await tick();
  assert.equal(desk.getLayoutId(), '98');
  assert.equal(desk.aliceBoard, null);
  assert.equal(releases, 1);
  desk.dispose();
});

test('Alice rebuild: timeout/failure keeps input and an explicit selection can retry', async () => {
  const ready = readyProvider();
  let attempts = 0;
  const provider = {
    retain: () => null,
    load: () => {
      attempts += 1;
      return attempts === 1 ? Promise.reject(new Error('Alice assets timed out after 5000 ms')) : ready.load();
    },
  };
  const { desk } = deskWith(provider, null);
  const oldChildren = [...desk.boardGroup.children];
  const oldKey = desk.resolveKey(0x41);
  desk.rebuildBoard('alice', 'cat');
  await tick();
  assert.equal(desk.getLayoutId(), '65');
  assert.ok(desk.boardGroup.children.length === oldChildren.length && oldChildren.every((child, index) => desk.boardGroup.children[index] === child), 'old board children were replaced');
  assert.ok(desk.resolveKey(0x41) === oldKey, 'old input map was replaced');
  desk.setKeyDown('a', true);
  assert.equal(oldKey.down, true);
  desk.rebuildBoard('alice', 'cat');
  await tick();
  assert.equal(attempts, 2);
  assert.equal(desk.getLayoutId(), 'alice');
  assert.equal(desk.keys.size, 68);
  desk.dispose();
});

test('Alice store: two cats share assets until the final lease releases every texture', async () => {
  const store = new AliceAssetStore({
    loadGlb: async (url) => url.includes('case.glb') ? model([0.4, 0.04, 0.2]) : url.includes('badges.glb') ? makeAssets().badgesModel : model(),
    loadTexture: async () => new THREE.Texture(),
  });
  const first = await store.load();
  const second = await store.load();
  const board1 = createAliceBoard(first, 'cat');
  const board2 = createAliceBoard(second, 'viewer');
  let textureDisposals = 0;
  for (const texture of first.assets.textures.values()) texture.addEventListener('dispose', () => { textureDisposals += 1; });
  board1.dispose();
  assert.equal(textureDisposals, 0);
  board2.updateKey('a', 0.01, 0.5);
  assert.equal(board2.keys.has('a'), true);
  board2.dispose();
  assert.equal(textureDisposals, 68);
});

test('Alice store: the five-second policy is injectable and rejects a stalled load', async () => {
  const store = new AliceAssetStore({
    timeoutMs: 5,
    loadGlb: () => new Promise(() => {}),
    loadTexture: () => new Promise(() => {}),
  });
  await assert.rejects(store.load(), /Alice assets timed out after 5 ms/);
});
