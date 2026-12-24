import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  ALICE_ASSET_TIMEOUT_MS,
  ALICE_LEGEND_ATLAS_HEIGHT,
  ALICE_LEGEND_ATLAS_WIDTH,
  ALICE_LEGEND_TEXTURE_SCALE,
  AliceAssetStore,
  createAliceLegendAtlas,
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
    texture.image = { width: 100, height: 50 };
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
  const badgeA = model([0.02, 0.002, 0.01]);
  const badgeB = model([0.01, 0.002, 0.01]);
  badgeB.children[0].material = badgeA.children[0].material;
  badges.add(badgeA, badgeB);
  return { caseModel: model([0.4, 0.04, 0.2]), badgesModel: badges, keycapModels, textures, legendAtlas: createAliceLegendAtlas(textures) };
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
    const esc = board.keys.get('esc');
    const escDef = ALICE_KEY_DEFS.find((key) => key.spec.id === 'esc');
    assert.equal(esc.object.position.x, escDef.placement.local_mm[0] / 1000);
    assert.equal(esc.object.position.z, escDef.placement.local_mm[2] / 1000);
    assert.equal(esc.object.parent.rotation.x, 0.127409);
    const w = board.keys.get('w');
    assert.ok(Math.abs(w.object.rotation.y - -12 * Math.PI / 180) < 1e-12);
    const base = esc.batch;
    assert.ok(base?.isInstancedMesh, 'Alice keycap is not instanced');
    assert.equal(board.root.userData.instancedKeyGroups, 14);
    assert.ok(!board.root.getObjectByName('alice-legend-esc'), 'standalone legend overlay returned');
    assert.equal(esc.materials[0].userData.aliceLegendInMaterial, true);
    assert.equal(esc.materials[0].userData.aliceInstanced, true);
    const legendShader = { uniforms: {}, vertexShader: '#include <uv_vertex>', fragmentShader: '#include <color_fragment>\n#include <emissivemap_fragment>\n#include <opaque_fragment>' };
    esc.materials[0].onBeforeCompile(legendShader);
    assert.ok(legendShader.vertexShader.includes('aliceLegendTransform.xy * uv'));
    assert.ok(legendShader.fragmentShader.includes('aliceLegendSample'));
    assert.ok(legendShader.fragmentShader.includes('vAliceGlow * 0.65'));
    assert.ok(legendShader.fragmentShader.includes('vAliceGlow * 0.9'));
    const legendMap = legendShader.uniforms.aliceLegendMap.value;
    assert.equal(legendMap, desk.aliceBoard.keys.get('esc').batch.material.userData.aliceLegendTexture);
    assert.equal(legendMap.flipY, true);
    assert.equal(legendShader.uniforms.aliceLegendRepeat, undefined);
    assert.equal(legendShader.uniforms.aliceLegendOffset, undefined);
    const transform = base.geometry.getAttribute('aliceLegendTransform');
    const expected = makeAssets().legendAtlas.transforms.get('0,0');
    const actualTransform = [transform.getX(esc.instanceId), transform.getY(esc.instanceId), transform.getZ(esc.instanceId), transform.getW(esc.instanceId)];
    for (let i = 0; i < expected.length; i += 1) assert.ok(Math.abs(actualTransform[i] - expected[i]) < 1e-7);
    const color = base.geometry.getAttribute('aliceBaseColor');
    const expectedColor = new THREE.Color(ALICE_KEY_DEFS.find((key) => key.spec.id === 'esc').placement.color);
    const actualColor = [color.getX(esc.instanceId), color.getY(esc.instanceId), color.getZ(esc.instanceId)];
    const expectedRgb = expectedColor.toArray();
    for (let i = 0; i < 3; i += 1) assert.ok(Math.abs(actualColor[i] - expectedRgb[i]) < 1e-7);
    const caseMaterial = board.root.getObjectByName('alice-carnival-case').children[0].material;
    assert.equal(caseMaterial.emissiveIntensity, 0.25);
    assert.deepEqual(caseMaterial.emissive.toArray(), caseMaterial.color.toArray());
    assert.equal(caseMaterial.emissiveMap, caseMaterial.map);
    assert.equal(base.geometry.getAttribute('aliceGlow').getX(esc.instanceId), 0);
  } finally {
    desk.dispose();
  }
});

test('Alice performance: fixed shell geometry merges by source material', () => {
  const { desk } = deskWith(readyProvider());
  try {
    const shell = desk.aliceBoard.root.getObjectByName('alice-carnival-case');
    let meshCount = 0;
    shell.traverse((object) => { if (object.isMesh) meshCount += 1; });
    assert.equal(shell.userData.sourceMeshCount, 3);
    assert.equal(meshCount, shell.userData.mergedMeshCount);
    assert.ok(meshCount < shell.userData.sourceMeshCount, 'shell merge was removed');
    assert.ok(meshCount <= shell.userData.sourceMaterialCount, 'merged shell exceeds its material count');
  } finally {
    desk.dispose();
  }
});

test('Alice performance: every installed material disables transmission without mutating shared assets', () => {
  const assets = makeAssets();
  const glass = model([0.2, 0.01, 0.1]);
  const source = new THREE.MeshPhysicalMaterial({
    name: 'Tempered glass | polished faces',
    color: new THREE.Color(0.95, 0.988, 0.99),
    roughness: 0.045,
    metalness: 0,
    transmission: 1,
    opacity: 1,
  });
  glass.children[0].material = source;
  assets.caseModel.add(glass);
  const { desk } = deskWith(readyProvider(assets));
  try {
    desk.aliceBoard.root.traverse((object) => {
      if (!object.isMesh) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        assert.ok((material.transmission ?? 0) <= 0, `${material.name || object.name} still uses transmission`);
      }
    });
    const installed = [];
    desk.aliceBoard.root.getObjectByName('alice-carnival-case').traverse((object) => {
      if (object.isMesh && object.material.name === source.name) installed.push(object.material);
    });
    assert.ok(installed.length > 0);
    assert.equal(installed[0].transparent, true);
    assert.equal(installed[0].opacity, 0.28);
    assert.equal(installed[0].roughness, 0.045);
    assert.deepEqual(installed[0].color.toArray(), source.color.toArray());
    assert.equal(source.transmission, 1, 'shared source material was mutated');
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
    const aliceShader = { uniforms: {}, vertexShader: '#include <uv_vertex>', fragmentShader: '#include <opaque_fragment>' };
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
    for (const key of desk.keys.values()) {
      assert.equal(hit(desk, key.spec.id).id, key.spec.id, `wrong mesh hit for ${key.spec.id}`);
    }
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

test('Alice performance: hit testing reuses results, updates allocate nothing, and geometry stays shared', () => {
  const { desk } = deskWith(readyProvider());
  try {
    const board = desk.aliceBoard;
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0));
    const intersectObjects = raycaster.intersectObjects;
    const targets = [];
    raycaster.intersectObjects = function (objects, recursive, target) {
      targets.push(target);
      return intersectObjects.call(this, objects, recursive, target);
    };
    board.hitTest(raycaster);
    board.hitTest(raycaster);
    assert.ok(targets[0] instanceof Array);
    assert.equal(targets[0], targets[1], 'hit-test result array was reallocated');
    const q = board.keys.get('q');
    const w = board.keys.get('w');
    assert.equal(q.batch, w.batch, 'same keycap shape no longer shares an InstancedMesh');
    assert.notEqual(q.instanceId, w.instanceId);
    assert.equal(q.batch.geometry, w.batch.geometry);
    const groups = new Set([...board.keys.values()].map((key) => key.batch));
    assert.equal(groups.size, 14, 'keycaps are not grouped into the fourteen shapes');
    assert.ok([...groups].every((mesh) => mesh.isInstancedMesh));
    assert.equal([...groups].reduce((sum, mesh) => sum + mesh.count, 0), 68);
    const source = readFileSync(new URL('../src/local/aliceBoard.ts', import.meta.url), 'utf8');
    const hitStart = source.indexOf('      hitTest(raycaster) {');
    const updateStart = source.indexOf('      updateKey(id, depth, glow) {');
    const disposeStart = source.indexOf('      dispose() {', updateStart);
    assert.ok(hitStart >= 0 && updateStart > hitStart && disposeStart > updateStart);
    assert.ok(!/\bnew\s/.test(source.slice(hitStart, updateStart)), 'hitTest creates temporary objects');
    assert.ok(!/\bnew\s/.test(source.slice(updateStart, disposeStart)), 'updateKey creates temporary objects');
  } finally {
    desk.dispose();
  }
});

test('Alice board: activeKeys depress and light only the target instance', () => {
  const { desk } = deskWith(readyProvider());
  try {
    const a = desk.aliceBoard.keys.get('a');
    const s = desk.aliceBoard.keys.get('s');
    const aState = desk.getKeyById('a');
    assert.equal(a.batch, s.batch, 'test neighbor must share the same shape batch');
    const aY = a.object.position.y;
    const sY = s.object.position.y;
    const beforeMatrices = a.batch.instanceMatrix.array.slice();
    const beforeGlows = a.batch.geometry.getAttribute('aliceGlow').array.slice();
    desk.setKeyDown('a', true);
    desk.update(0.05, false, false, 0, 0, false);
    for (let i = 0; i < 12; i += 1) desk.update(0.05, false, false, 0, 0, false);
    const glows = a.batch.geometry.getAttribute('aliceGlow');
    assert.ok(a.object.position.y < aY);
    assert.ok(aState.glow > 0);
    assert.ok(glows.getX(a.instanceId) > 0.99, 'pressed instance lost its bright flash');
    assert.ok(glows.getX(a.instanceId) <= 1);
    assert.equal(s.object.position.y, sY);
    for (let i = 0; i < beforeGlows.length; i += 1) {
      if (i !== a.instanceId) assert.equal(glows.array[i], beforeGlows[i], `neighbor glow changed at ${i}`);
    }
    const matrices = a.batch.instanceMatrix.array;
    for (let i = 0; i < matrices.length; i += 1) {
      if (Math.floor(i / 16) !== a.instanceId) assert.equal(matrices[i], beforeMatrices[i], `neighbor matrix changed at ${i}`);
    }
    desk.releaseAllKeys();
    for (let i = 0; i < 90; i += 1) desk.update(1 / 30, false, false, 0, 0, false);
    assert.equal(desk.activeKeys.size, 0);
    assert.equal(a.object.position.y, aY);
    assert.deepEqual(a.batch.instanceMatrix.array, beforeMatrices);
    assert.deepEqual(glows.array, beforeGlows);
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
      return attempts === 1 ? Promise.reject(new Error('Alice assets timed out after 8000 ms')) : ready.load();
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

test('Alice performance: one bounded legend atlas preserves every original UV transform', async () => {
  const store = new AliceAssetStore({
    loadGlb: async (url) => url.includes('case.glb') ? model([0.4, 0.04, 0.2]) : url.includes('badges.glb') ? makeAssets().badgesModel : model(),
    loadTexture: async () => {
      const texture = new THREE.Texture();
      texture.image = { width: 400, height: 200 };
      return texture;
    },
  });
  const lease = await store.load();
  const texture = lease.assets.textures.get('0,0');
  assert.equal(ALICE_LEGEND_TEXTURE_SCALE, 0.25);
  assert.equal(texture.image.width, 100, 'legend width was not downscaled');
  assert.equal(texture.image.height, 50, 'legend height was not downscaled');
  assert.equal(texture.generateMipmaps, true);
  assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(texture.magFilter, THREE.LinearFilter);
  const atlas = lease.assets.legendAtlas;
  assert.equal(atlas.texture.image.width, ALICE_LEGEND_ATLAS_WIDTH);
  assert.equal(atlas.texture.image.height, ALICE_LEGEND_ATLAS_HEIGHT);
  assert.ok(atlas.bytesWithMipmaps <= 16 * 1024 * 1024, 'atlas exceeds the 16 MB budget');
  assert.equal(atlas.rects.size, 68);
  assert.equal(atlas.transforms.size, 68);
  assert.equal(atlas.texture.generateMipmaps, true);
  assert.equal(atlas.texture.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(atlas.texture.anisotropy, 8);
  for (const key of ALICE_KEY_DEFS) {
    const rect = atlas.rects.get(key.rawId);
    const transform = atlas.transforms.get(key.rawId);
    const uv = ALICE_TEXTURE_BY_ID.get(key.rawId).uv;
    for (const point of [[0, 0], [0.25, 0.75], [1, 1]]) {
      const sourceX = uv.repeat[0] * point[0] + uv.offset[0];
      const sourceY = uv.repeat[1] * point[1] + uv.offset[1];
      const expectedX = (rect.x + sourceX * rect.width) / ALICE_LEGEND_ATLAS_WIDTH;
      const expectedY = 1 - (rect.y + rect.height) / ALICE_LEGEND_ATLAS_HEIGHT + sourceY * rect.height / ALICE_LEGEND_ATLAS_HEIGHT;
      const actualX = transform[0] * point[0] + transform[2];
      const actualY = transform[1] * point[1] + transform[3];
      assert.ok(Math.abs(actualX - expectedX) < 1e-12, `${key.rawId} atlas X mismatch at ${point}`);
      assert.ok(Math.abs(actualY - expectedY) < 1e-12, `${key.rawId} atlas Y mismatch at ${point}`);
    }
  }
  lease.release();
});

test('Alice store: two cats share assets until the final lease releases every texture', async () => {
  const store = new AliceAssetStore({
    loadGlb: async (url) => url.includes('case.glb') ? model([0.4, 0.04, 0.2]) : url.includes('badges.glb') ? makeAssets().badgesModel : model(),
    loadTexture: async () => {
      const texture = new THREE.Texture();
      texture.image = { width: 100, height: 50 };
      return texture;
    },
  });
  const first = await store.load();
  const second = await store.load();
  const board1 = createAliceBoard(first, 'cat');
  const board2 = createAliceBoard(second, 'viewer');
  let textureDisposals = 0;
  let atlasDisposals = 0;
  for (const texture of first.assets.textures.values()) texture.addEventListener('dispose', () => { textureDisposals += 1; });
  first.assets.legendAtlas.texture.addEventListener('dispose', () => { atlasDisposals += 1; });
  board1.dispose();
  assert.equal(textureDisposals, 0);
  assert.equal(atlasDisposals, 0);
  board2.updateKey('a', 0.01, 0.5);
  assert.equal(board2.keys.has('a'), true);
  board2.dispose();
  assert.equal(textureDisposals, 68);
  assert.equal(atlasDisposals, 1);
});

test('Alice store: the eight-second policy is injectable and rejects a stalled load', async () => {
  assert.equal(ALICE_ASSET_TIMEOUT_MS, 8000);
  const store = new AliceAssetStore({
    timeoutMs: 5,
    loadGlb: () => new Promise(() => {}),
    loadTexture: () => new Promise(() => {}),
  });
  await assert.rejects(store.load(), /Alice assets timed out after 5 ms/);
});
