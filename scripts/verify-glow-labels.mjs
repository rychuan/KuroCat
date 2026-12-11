/**
 * Projects the four keyboard-glow plates onto the real 420x440 main window and prints the pixel
 * table the label placement was chosen from: top edge, bottom edge, on-screen height, the keyboard's
 * top edge and the cat's lower eye edge.
 *
 * It runs the real THREE, the real `KeyboardAndMouse3D` and the engine's own default framing (fov 22,
 * elevation 24.5 deg, renderScale 1.0, trackpad off), so the numbers are the ones the app shows.
 *
 * Deliberately NOT named `test-*.mjs`: it is a measuring instrument, not a gate. Run it by hand:
 *
 *   node scripts/verify-glow-labels.mjs
 */

import * as THREE from 'three';
import { createServer } from 'vite';

const W = 420;
const H = 440;
const FRAME = 1 / 60;

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});

// The texture bakers only need a 2d context; they never look at a WebGL surface.
function fakeCanvas2DContext() {
  const gradient = { addColorStop() {} };
  return new Proxy(
    {
      canvas: null,
      font: '16px sans-serif',
      measureText: (text) => ({ width: String(text ?? '').length * 14 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    },
    {
      get: (obj, prop) => (prop in obj ? obj[prop] : () => {}),
      set: (obj, prop, value) => {
        obj[prop] = value;
        return true;
      },
    },
  );
}
globalThis.document = {
  createElement: () => {
    const ctx = fakeCanvas2DContext();
    const canvas = { width: 0, height: 0, getContext: () => ctx };
    ctx.canvas = canvas;
    return canvas;
  },
};

const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
const { KuroCatEngine3D } = await vite.ssrLoadModule('/src/catEngine3d.ts');
const { createKeyboardGlowMount } = await vite.ssrLoadModule('/src/local/keyboardGlow.ts');

const CAM_ANCHOR = new THREE.Vector3(0.06, 0.82, 0.36);
const ELEV_DEG = 24.5;

/** catEngine3d.update(): the camera the app seats itself at with no orbit and no trackpad. */
function makeCamera(layoutId) {
  const aspect = W / H;
  const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
  const baseDist = { '108': 9.7, '98': 8.95, '65': 8.1 }[layoutId] ?? 8.1;
  const reqHalfW = { '108': 1.98, '98': 1.79, '65': 1.56 }[layoutId] ?? 1.56;
  const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect)));
  const el = (ELEV_DEG * Math.PI) / 180;
  camera.position.set(
    CAM_ANCHOR.x,
    CAM_ANCHOR.y + Math.sin(el) * dist,
    CAM_ANCHOR.z + Math.cos(el) * dist,
  );
  camera.lookAt(CAM_ANCHOR);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

function project(camera, point) {
  const v = point.clone().project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, ndcX: Math.abs(v.x), ndcY: Math.abs(v.y) };
}

/** The cat's lower eye edge, from the engine's own eye-patch geometry at its rest pose. */
function catEyeEdge(camera) {
  const outline = new THREE.CatmullRomCurve3(
    [
      [0.0, 0.0], [0.46, 0.006], [0.6, 0.06], [0.74, 0.19], [0.8, 0.43], [0.76, 0.67],
      [0.68, 0.91], [0.6, 1.12], [0.57, 1.32], [0.65, 1.5], [0.61, 1.69], [0.52, 1.87],
      [0.34, 1.948], [0.0, 1.98],
    ].map(([r, y]) => new THREE.Vector3(r, y, 0)),
    false,
    'centripetal',
  );
  const engine = Object.create(KuroCatEngine3D.prototype);
  engine.outlineSamplePts = outline.getSpacedPoints(360);
  engine.currentContour = { jawSquareness: 0 };

  // homePos, catRoot scale 0.9, HEAD_CY and the rest head pitch — catEngine3d's own numbers.
  const catRoot = new THREE.Group();
  catRoot.position.set(0.02, 0, -0.02);
  catRoot.scale.setScalar(0.9);
  const headMount = new THREE.Group();
  headMount.position.set(0, 1.56, 0);
  headMount.rotation.set(-0.04, 0, 0, 'YXZ');
  catRoot.add(headMount);
  for (const s of [-1, 1]) {
    headMount.add(new THREE.Mesh(engine.makeCurvedFacePatchGeo(s * 0.232, 0.105, 0.175, 0.16, 0.024, 20)));
  }
  catRoot.updateMatrixWorld(true);

  let bottom = -Infinity;
  let top = Infinity;
  catRoot.traverse((obj) => {
    if (!obj.isMesh) return;
    const attr = obj.geometry.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < attr.count; i += 1) {
      obj.localToWorld(v.fromBufferAttribute(attr, i));
      const p = project(camera, v);
      bottom = Math.max(bottom, p.y);
      top = Math.min(top, p.y);
    }
  });
  return { bottom, top };
}

/** The keyboard's screen top edge: the chassis' far top corner, and the keycap tops on that row. */
function keyboardTopEdge(camera, desk) {
  desk.boardGroup.updateMatrixWorld(true);
  const chassis = desk.boardGroup.children.find(
    (c) => c.isMesh && c.material?.vertexColors && !c.isInstancedMesh,
  );
  chassis.geometry.computeBoundingBox();
  const b = chassis.geometry.boundingBox;
  let top = Infinity;
  const v = new THREE.Vector3();
  for (const x of [b.min.x, b.max.x]) {
    for (const z of [b.min.z, b.max.z]) {
      for (const y of [b.max.y, desk.keyCapTopY()]) {
        chassis.localToWorld(v.set(x, y, z));
        top = Math.min(top, project(camera, v).y);
      }
    }
  }
  return top;
}

const LABELS = { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' };
// makeLabel's (w, h) per plate: the only thing that identifies a plate from the outside.
const PLATES = { '0.46x0.26': 'max', '0.3x0.16': 'menacing', '0.66x0.32': 'cry', '0.84x0.3': 'burst' };

function measure(layoutId) {
  const scene = new THREE.Scene();
  const desk = new KeyboardAndMouse3D(scene);
  desk.rebuildBoard(layoutId, 'cat', false);
  const camera = makeCamera(layoutId);
  const mount = createKeyboardGlowMount({ THREE, scene, camera, desk, labels: LABELS });

  const rects = new Map();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  let now = 0;
  for (let frame = 0; frame < 60 * 5; frame += 1) {
    now += FRAME;
    for (let k = 0; k < 10; k += 1) mount.noteKey(`k${frame % 7}`, now); // fast typing, then a burst
    mount.step(FRAME, now, 12, false);
    camera.updateMatrixWorld(true);
    for (const sprite of desk.boardGroup.children) {
      if (!sprite.isSprite || !sprite.visible || sprite.renderOrder !== 52) continue;
      const name = PLATES[`${Number(sprite.scale.x.toFixed(3))}x${Number(sprite.scale.y.toFixed(3))}`];
      if (!name) continue;
      // A sprite is a camera-facing quad centred on its position.
      right.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(sprite.scale.x / 2);
      up.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(sprite.scale.y / 2);
      const base = sprite.position.clone().applyMatrix4(desk.boardGroup.matrixWorld);
      const corners = [];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        corners.push(project(camera, base.clone().addScaledVector(right, sx).addScaledVector(up, sy)));
      }
      const top = Math.min(...corners.map((c) => c.y));
      const bottom = Math.max(...corners.map((c) => c.y));
      const prev = rects.get(name);
      rects.set(name, {
        // Union over the burst window, so the flicker and the slam cannot hide a violation.
        top: prev ? Math.min(prev.top, top) : top,
        bottom: prev ? Math.max(prev.bottom, bottom) : bottom,
        ndcX: Math.max(prev?.ndcX ?? 0, ...corners.map((c) => c.ndcX)),
        ndcY: Math.max(prev?.ndcY ?? 0, ...corners.map((c) => c.ndcY)),
        y: Number(sprite.position.y.toFixed(3)),
      });
    }
  }
  const result = {
    rects,
    kbTop: keyboardTopEdge(camera, desk),
    eyes: catEyeEdge(camera),
    boardW: desk.getBoardWidth(),
  };
  mount.dispose();
  return result;
}

const f = (v, n = 1) => v.toFixed(n).padStart(n + 5);
console.log(`KuroCat main window ${W}x${H}, fov 22, elevation ${ELEV_DEG}, renderScale 1.0, trackpad off\n`);
for (const layoutId of ['65', '108']) {
  const { rects, kbTop, eyes, boardW } = measure(layoutId);
  console.log(`=== ${layoutId}% layout (board width ${boardW.toFixed(3)}) ===`);
  console.log('plate      y     topPx   botPx   heightPx  |ndc.x|  |ndc.y|  clear-kbd  clear-face');
  for (const name of ['max', 'menacing', 'cry', 'burst']) {
    const r = rects.get(name);
    if (!r) {
      console.log(`${name.padEnd(9)} never reached the screen`);
      continue;
    }
    const clearKbd = r.bottom < kbTop;
    const clearFace = r.top >= eyes.bottom;
    console.log(
      `${name.padEnd(9)}${f(r.y, 3)}${f(r.top)}${f(r.bottom)}${f(r.bottom - r.top)}${f(r.ndcX, 3)}${f(
        r.ndcY,
        3,
      )}      ${clearKbd ? 'ok' : 'FAIL'}       ${clearFace ? 'ok' : 'FAIL'}`,
    );
  }
  console.log(`reference: keyboard top edge py ${kbTop.toFixed(1)}, cat lower eye edge py ${eyes.bottom.toFixed(1)}`);
  console.log('');
}

await vite.close();
