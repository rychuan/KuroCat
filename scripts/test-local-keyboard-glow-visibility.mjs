/**
 * Are the arcs and the four JoJo plates actually ON SCREEN?
 *
 * The previous round proved only that the mount *creates* objects: it ran against a stub THREE,
 * which knows nothing about matrices, a frustum or pixels. "Created" is not "visible". This test
 * runs the same mount against the real `three`, on the real `KeyboardAndMouse3D` geometry, with a
 * camera placed exactly the way `CatEngine3D.update()` places it, and then projects every element:
 *
 *   - the projected centre must sit inside |x| < 0.95, |y| < 0.95 and z between the near and far
 *     planes, so nothing is behind the camera or clipped away;
 *   - the projected *extent* must stay inside the frame (|x| + halfWidth <= 1), so nothing is half
 *     off the edge;
 *   - the on-screen size must clear a floor, so "in frame" cannot mean "three pixels wide".
 *
 * Two layouts (65 and 108: `boardW` 2.39 vs 2.91, and every plate is placed as a fraction of it)
 * times three viewports: the app's own window, the 900x640 the brief measures pixels against, and
 * the narrowest window the engine ever draws — `getSmallStageAtten()` returns 1 down to 220 px of
 * effective width and floors out at 150 px, so 150 is the small end.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createServer } from 'vite';

// ---------------------------------------------------------------------------------------------
// The webview bits the mount needs: a canvas that hands back a 2d context for texture baking.
// THREE itself is real — that is the whole point.
// ---------------------------------------------------------------------------------------------

const noop = () => {};
function context2d() {
  return new Proxy(
    {
      measureText: (text) => ({ width: String(text).length * 20 }),
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
    },
    {
      get: (o, k) => (k in o ? o[k] : noop),
      set: (o, k, v) => {
        o[k] = v;
        return true;
      },
    },
  );
}
globalThis.document = {
  createElement() {
    return { width: 0, height: 0, style: {}, getContext: () => context2d() };
  },
  createElementNS() {
    return this.createElement('canvas');
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  documentElement: { style: {}, classList: { add: noop, remove: noop } },
  body: { style: {}, appendChild: noop, classList: { add: noop, remove: noop } },
  readyState: 'complete',
  fonts: { ready: Promise.resolve(), addEventListener: noop },
};
globalThis.window = {
  devicePixelRatio: 1,
  addEventListener: noop,
  removeEventListener: noop,
  localStorage: { getItem: () => null, setItem: noop },
  matchMedia: () => ({ matches: false, addEventListener: noop }),
};
globalThis.localStorage = globalThis.window.localStorage;
try {
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN', languages: ['zh-CN'] },
    configurable: true,
  });
} catch {
  // Node 22 exposes a getter-only navigator; the glow does not need it.
}
globalThis.location = { search: '', href: 'http://localhost/' };

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
// `three` is externalised by vite's SSR loader, so this is the same module instance the engine's
// own imports resolve to — `instanceof THREE.Object3D` in here is the real thing.
const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
const { createKeyboardGlowMount, setGlowTraceSink } = await vite.ssrLoadModule(
  '/src/local/keyboardGlow.ts',
);
test.after(async () => {
  await vite.close();
});
setGlowTraceSink(() => {});

// ---------------------------------------------------------------------------------------------
// The engine's camera, reproduced from CatEngine3D.update() — same anchor, same fov, same base
// distance, same aspect fit, same default orbit (azimuth 0°, elevation 24.5°), renderScale 1.
// ---------------------------------------------------------------------------------------------

const CAM_ANCHOR = new THREE.Vector3(0.06, 0.82, 0.36);
const FOV = 22;
const ORBIT_ELEVATION_DEG = 24.5;
const FRAME = 1 / 60;

function engineCamera(aspect, layoutId) {
  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.1, 100);
  const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
  const reqHalfW = layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56;
  const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
  // Exactly the engine's own expression, including its 0.55 aspect floor.
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect)));
  const az = 0;
  const el = (ORBIT_ELEVATION_DEG * Math.PI) / 180;
  camera.position.set(
    CAM_ANCHOR.x + Math.sin(az) * Math.cos(el) * dist,
    CAM_ANCHOR.y + Math.sin(el) * dist,
    CAM_ANCHOR.z + Math.cos(az) * Math.cos(el) * dist,
  );
  camera.lookAt(CAM_ANCHOR);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

const VIEWPORTS = [
  { name: 'main 420x440', w: 420, h: 440 },
  { name: 'ref 900x640', w: 900, h: 640 },
  { name: 'small 150x157', w: 150, h: 157 },
];
const LAYOUTS = ['65', '108'];
const KEYS = {
  65: ['esc', '1', 'a', 'space', 'l', 'l'],
  // 108 has a numpad, so the extreme keys are the number pad's, not the letter block's.
  108: ['esc', '1', 'a', 'space', 'l', 'np_ent', 'np_0', 'np_dot', 'np_ent'],
};

function makeScene(layoutId, viewport) {
  const aspect = viewport.w / Math.max(1, viewport.h);
  const scene = new THREE.Scene();
  const desk = new KeyboardAndMouse3D(scene);
  desk.rebuildBoard(layoutId, 'cat', false);
  const camera = engineCamera(aspect, layoutId);
  scene.add(camera);
  const mount = createKeyboardGlowMount({
    THREE,
    scene,
    camera,
    desk: {
      boardGroup: desk.boardGroup,
      keyTopWorld: (id, out) => desk.keyTopWorld(id, out),
      getBoardWidth: () => desk.getBoardWidth(),
      keyCapTopY: () => desk.keyCapTopY(),
      setGlowTint: () => {},
    },
    labels: { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  });
  return { scene, desk, camera, mount };
}

/**
 * A sprite is billboarded in the shader: its world matrix carries position and scale only, so
 * projecting four corners would be wrong. The screen rectangle comes from the scale and the depth.
 */
function billboard(camera, sprite, viewportH) {
  sprite.updateWorldMatrix(true, false);
  const world = new THREE.Vector3().setFromMatrixPosition(sprite.matrixWorld);
  const view = world.clone().applyMatrix4(camera.matrixWorldInverse);
  const depth = -view.z;
  const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
  const halfH = sprite.scale.y / 2 / (tanHalf * depth);
  const halfW = sprite.scale.x / 2 / (tanHalf * depth * camera.aspect);
  const centre = world.clone().project(camera);
  const pxH = (sprite.scale.y / (2 * tanHalf * depth)) * viewportH;
  return { centre, halfW, halfH, pxH, depth };
}

/** The four corners of a flat quad (a Mesh) in world space, projected. */
function quadNdc(camera, mesh, halfW, halfD) {
  mesh.updateWorldMatrix(true, false);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sz]) =>
    new THREE.Vector3(sx * halfW, 0, sz * halfD).applyMatrix4(mesh.matrixWorld).project(camera),
  );
}

const spritesBy = (desk, name) => desk.boardGroup.children.filter((c) => c.name === name);

/**
 * Drive the mount until 極限突破 has fired, collecting every element that ever showed up: each of
 * the four arc slots, the four plates, the wash and the white flash.
 *
 * For each sprite the sample kept is the one whose projected centre is closest to the frame edge —
 * that is the one that would fail first, so the assertions run against the worst case rather than a
 * lucky frame.
 */
function collectElements(layoutId, viewport) {
  const { scene, desk, camera, mount } = makeScene(layoutId, viewport);
  const boardW = desk.getBoardWidth();
  const keys = KEYS[layoutId];
  const arcs = new Map();
  const plates = new Map();
  let wash = null;
  let flash = null;
  let now = 0;
  let capTopWorld = 0;

  for (let frame = 0; frame < 60 * 8; frame += 1) {
    now += FRAME;
    mount.noteKey(keys[frame % keys.length], now);
    mount.step(FRAME, now, 14, false);
    scene.updateMatrixWorld(true);

    for (const child of desk.boardGroup.children) {
      if (!child.visible || !child.material || child.material.opacity <= 0.02) continue;
      if (child.name === 'kuroGlowArc') {
        const slot = spritesBy(desk, 'kuroGlowArc').indexOf(child);
        const b = billboard(camera, child, viewport.h);
        capTopWorld = Math.max(capTopWorld, desk.keyTopWorld(keys[frame % keys.length], new THREE.Vector3()).y);
        const prev = arcs.get(slot);
        if (!prev || Math.max(Math.abs(b.centre.x), Math.abs(b.centre.y)) > prev.edge) {
          arcs.set(slot, {
            ...b,
            edge: Math.max(Math.abs(b.centre.x), Math.abs(b.centre.y)),
            key: keys[frame % keys.length],
            worldY: new THREE.Vector3().setFromMatrixPosition(child.matrixWorld).y,
          });
        }
      } else if (child.name.startsWith('kuroGlowPlate:')) {
        const key = child.name.slice('kuroGlowPlate:'.length);
        const prev = plates.get(key);
        if (!prev || child.material.opacity > prev.opacity) {
          plates.set(key, {
            ...billboard(camera, child, viewport.h),
            opacity: child.material.opacity,
            renderOrder: child.renderOrder,
          });
        }
      } else if (child.name === 'kuroGlowWash') {
        wash = {
          corners: quadNdc(camera, child, (boardW * 1.04) / 2, (boardW * 0.42) / 2),
          renderOrder: child.renderOrder,
        };
      }
    }
    for (const child of scene.children) {
      if (child.name !== 'kuroGlowFlash' || !child.visible) continue;
      flash = billboard(camera, child, viewport.h);
    }
  }

  // Where the keycap plane ends horizontally — the wash has to cover at least this much.
  const boardEdge = (sign) => {
    desk.boardGroup.updateWorldMatrix(true, false);
    return new THREE.Vector3(sign * (boardW / 2), desk.keyCapTopY(), 0)
      .applyMatrix4(desk.boardGroup.matrixWorld)
      .project(camera);
  };

  return { arcs, plates, wash, flash, camera, boardW, desk, scene, mount, boardEdge, capTopWorld };
}

const NDC_LIMIT = 0.95;
const FRAME_LIMIT = 1.0;

function checkCentre(label, b) {
  const { centre } = b;
  assert.ok(
    Number.isFinite(centre.x) && Number.isFinite(centre.y) && Number.isFinite(centre.z),
    `${label}: not projectable`,
  );
  assert.ok(Math.abs(centre.x) < NDC_LIMIT, `${label}: NDC x ${centre.x.toFixed(3)} is off screen`);
  assert.ok(Math.abs(centre.y) < NDC_LIMIT, `${label}: NDC y ${centre.y.toFixed(3)} is off screen`);
  assert.ok(centre.z > -1 && centre.z < 1, `${label}: NDC z ${centre.z.toFixed(3)} is outside the near/far planes`);
  // And the whole billboard, not just its centre, has to be inside the frame.
  assert.ok(
    Math.abs(centre.x) + b.halfW <= FRAME_LIMIT,
    `${label}: clipped horizontally (${(Math.abs(centre.x) + b.halfW).toFixed(3)} > 1)`,
  );
  assert.ok(
    Math.abs(centre.y) + b.halfH <= FRAME_LIMIT,
    `${label}: clipped vertically (${(Math.abs(centre.y) + b.halfH).toFixed(3)} > 1)`,
  );
}

test('every arc, plate, wash and flash lands inside the frame at a readable size', () => {
  const report = [];
  for (const layoutId of LAYOUTS) {
    for (const viewport of VIEWPORTS) {
      const { arcs, plates, wash, flash, boardW, boardEdge, capTopWorld } = collectElements(
        layoutId,
        viewport,
      );
      const tag = `${layoutId} · ${viewport.name}`;

      // --- the arc pool: every slot that ever lit up, at its worst position ---------------------
      assert.equal(arcs.size, 4, `${tag}: only ${arcs.size} of the 4 arc slots ever drew`);
      for (const [slot, b] of [...arcs.entries()].sort((a, c) => a[0] - c[0])) {
        checkCentre(`${tag} arc#${slot + 1}`, b);
        // An arc has to stand clear of the keycap tops, or the board would hide its feet.
        assert.ok(
          b.worldY > capTopWorld - 0.02,
          `${tag} arc#${slot + 1} sits at world y ${b.worldY.toFixed(3)}, not above the keycaps`,
        );
        assert.ok(
          b.pxH > 0.03 * viewport.h,
          `${tag} arc#${slot + 1} is only ${b.pxH.toFixed(1)}px tall in a ${viewport.h}px frame`,
        );
        report.push(
          `${tag.padEnd(21)} arc#${slot + 1}  ndc=(${b.centre.x.toFixed(2)},${b.centre.y.toFixed(2)},${b.centre.z.toFixed(3)})  h=${b.pxH.toFixed(1)}px  key=${b.key}`,
        );
      }

      // --- the four plates ---------------------------------------------------------------------
      for (const key of ['max', 'cry', 'burst', 'menacing']) {
        const b = plates.get(key);
        assert.ok(b, `${tag}: the ${key} plate never appeared`);
        checkCentre(`${tag} plate ${key}`, b);
        assert.ok(
          b.pxH >= 0.05 * viewport.h,
          `${tag} plate ${key} is only ${b.pxH.toFixed(1)}px tall in a ${viewport.h}px frame`,
        );
        report.push(
          `${tag.padEnd(21)} ${key.padEnd(8)} ndc=(${b.centre.x.toFixed(2)},${b.centre.y.toFixed(2)},${b.centre.z.toFixed(3)})  h=${b.pxH.toFixed(1)}px  order=${b.renderOrder}`,
        );
      }

      // The brief's own pixel budget: a plate is at least 40 px tall at 900x640.
      if (viewport.w === 900 && viewport.h === 640) {
        for (const key of ['max', 'cry', 'burst', 'menacing']) {
          assert.ok(
            plates.get(key).pxH >= 40,
            `${tag} plate ${key} is ${plates.get(key).pxH.toFixed(1)}px, under the 40px budget`,
          );
        }
      }

      // --- the wash ----------------------------------------------------------------------------
      // Held to the frame (`<= 1`), not to 0.95, on purpose: the engine fits the *keyboard* to the
      // frame, so at the app's aspect the board's own edge already sits at NDC 0.998 and a wash
      // that covers it cannot be narrower. What matters is that it is inside, and that it covers
      // the whole keycap row — both asserted here.
      assert.ok(wash, `${tag}: the board wash never drew`);
      for (const [i, corner] of wash.corners.entries()) {
        assert.ok(Math.abs(corner.x) <= FRAME_LIMIT, `${tag}: wash corner ${i} x ${corner.x.toFixed(3)} is off screen`);
        assert.ok(Math.abs(corner.y) <= FRAME_LIMIT, `${tag}: wash corner ${i} y ${corner.y.toFixed(3)} is off screen`);
        assert.ok(corner.z > -1 && corner.z < 1, `${tag}: wash corner ${i} z ${corner.z.toFixed(3)}`);
      }
      const washXs = wash.corners.map((c) => c.x);
      const left = boardEdge(-1);
      const right = boardEdge(1);
      assert.ok(
        Math.min(...washXs) <= Math.min(left.x, right.x) + 1e-6,
        `${tag}: the wash stops before the left end of the keycaps (${Math.min(...washXs).toFixed(2)} vs ${Math.min(left.x, right.x).toFixed(2)})`,
      );
      assert.ok(
        Math.max(...washXs) >= Math.max(left.x, right.x) - 1e-6,
        `${tag}: the wash stops before the right end of the keycaps (${Math.max(...washXs).toFixed(2)} vs ${Math.max(left.x, right.x).toFixed(2)})`,
      );

      // --- the 極限突破 white flash -------------------------------------------------------------
      assert.ok(flash, `${tag}: the 極限突破 white flash never drew`);
      assert.ok(Math.abs(flash.centre.x) < 0.05 && Math.abs(flash.centre.y) < 0.05, `${tag}: the flash is not centred`);
      assert.ok(flash.halfW >= 1 && flash.halfH >= 1, `${tag}: the flash does not cover the frame`);

      report.push(
        `${tag.padEnd(21)} wash     x[${washXs.map((x) => x.toFixed(2)).join(', ')}]  covers keycaps  order=${wash.renderOrder}  boardW=${boardW.toFixed(2)}`,
      );
      report.push(
        `${tag.padEnd(21)} flash    ndc=(${flash.centre.x.toFixed(2)},${flash.centre.y.toFixed(2)})  covers +-${flash.halfW.toFixed(2)}x${flash.halfH.toFixed(2)}`,
      );
    }
  }
  console.log(
    '\n  keyboard glow — projected with real THREE + the real keyboard + the engine camera\n    ' +
      report.join('\n    ') +
      '\n',
  );
});

test('nothing the glow draws can be eaten by the board, the cat or the wash', () => {
  for (const layoutId of LAYOUTS) {
    const { desk, mount } = makeScene(layoutId, VIEWPORTS[1]);
    // Create the whole family: arcs, plates, wash and flash all exist after one 極限突破.
    let now = 0;
    for (let frame = 0; frame < 60 * 8; frame += 1) {
      now += FRAME;
      mount.noteKey(KEYS[layoutId][frame % KEYS[layoutId].length], now);
      mount.step(FRAME, now, 14, false);
    }
    let sprites = 0;
    for (const child of desk.boardGroup.children) {
      if (!child.isSprite) continue;
      sprites += 1;
      assert.equal(child.material.depthTest, false, `${child.name} must ignore the depth buffer`);
      assert.equal(child.material.depthWrite, false, `${child.name} must not write depth`);
      assert.ok(child.renderOrder > 12, `${child.name} (${child.renderOrder}) must draw after the wash (12)`);
    }
    assert.ok(sprites > 0, 'no sprites were created at all');
  }
});

/**
 * The extreme of the engine's own framing: it fits the frustum for an aspect of at least 0.55, so a
 * window narrower than that (150x440 here) draws the keyboard itself outside the frame. That is an
 * upstream framing limit, not the glow's: documented here so nobody reads it as a glow regression.
 */
test('below the engine aspect floor the whole keyboard overflows, glow included', () => {
  const { desk, camera } = makeScene('65', { w: 150, h: 440 });
  desk.boardGroup.updateWorldMatrix(true, false);
  const edge = new THREE.Vector3((desk.getBoardWidth() / 2), desk.keyCapTopY(), 0)
    .applyMatrix4(desk.boardGroup.matrixWorld)
    .project(camera);
  assert.ok(edge.x > 1, `the keyboard's own edge is at NDC ${edge.x.toFixed(2)} in a 150x440 window`);
});
