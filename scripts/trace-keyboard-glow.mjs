/**
 * Write the keyboard glow's trace to /tmp/kurocat-keyboard-glow.log.
 *
 * `src/local/keyboardGlow.ts` traces every transition (a level change, an arc, a plate's first
 * appearance, the 極限突破) through a sink it never hard-codes. In the packaged app the default sink
 * is the console, because a Tauri webview has no filesystem. This driver hands it a file sink
 * instead and runs the *same mount*, on the real THREE and the real keyboard, through five seconds
 * of ordinary typing — so the log below is the exact output the app produces, line for line.
 *
 *   node scripts/trace-keyboard-glow.mjs [cps] [seconds]
 *
 * Then read it:
 *
 *   cat /tmp/kurocat-keyboard-glow.log
 *   grep -E '升到L|生成电弧|出现MAX字牌' /tmp/kurocat-keyboard-glow.log
 */

import { appendFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { createServer } from 'vite';

const LOG_PATH = '/tmp/kurocat-keyboard-glow.log';
const cps = Number(process.argv[2] ?? 6);
const seconds = Number(process.argv[3] ?? 5);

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
} catch {}
globalThis.location = { search: '', href: 'http://localhost/' };

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
const { createKeyboardGlowMount, setGlowTraceSink } = await vite.ssrLoadModule(
  '/src/local/keyboardGlow.ts',
);

// The engine's camera, the same expressions as CatEngine3D.update() at layout '65'.
const camera = new THREE.PerspectiveCamera(22, 420 / 440, 0.1, 100);
const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
const dist = Math.max(8.1, 1.56 / (Math.tan((22 * Math.PI) / 360) * Math.max(0.55, 420 / 440)));
const el = (24.5 * Math.PI) / 180;
camera.position.set(anchor.x, anchor.y + Math.sin(el) * dist, anchor.z + Math.cos(el) * dist);
camera.lookAt(anchor);
camera.updateMatrixWorld(true);
camera.updateProjectionMatrix();

const scene = new THREE.Scene();
const desk = new KeyboardAndMouse3D(scene);
desk.rebuildBoard('65', 'cat', false);
scene.add(camera);

let lines = 0;
writeFileSync(LOG_PATH, '');
setGlowTraceSink((line) => {
  lines += 1;
  appendFileSync(LOG_PATH, `${line}\n`);
});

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
  labels: {
      lv1: 'LV.1',
      lv2: 'LV.2',
      lv3: 'LV.3 MAX!',
      bachi: 'バチバチッ!!',
      gogo: 'ゴゴゴッ!',
      cry: 'キィィィン!!',
      burst: '極・限界突破!!',
      keys: ['K', 'J', 'F'],
    },
});

// Ordinary typing: one key every 1/cps seconds, an even spread of the letter block.
const KEYS = ['a', 's', 'd', 'f', 'j', 'k', 'l', 'space', 'e', 'r', 't', 'y'];
const FRAME = 1 / 60;
const gap = 1 / cps;
const strokes = [];
let now = 0;
let nextKey = gap;
let index = 0;
for (let i = 0; i < Math.round(seconds / FRAME); i += 1) {
  now += FRAME;
  while (nextKey <= now + 1e-9) {
    const id = KEYS[index % KEYS.length];
    index += 1;
    mount.noteKey(id, nextKey);
    strokes.push(nextKey);
    nextKey += gap;
  }
  while (strokes.length > 0 && now - strokes[0] >= 1) strokes.shift();
  mount.step(FRAME, now, strokes.length, false);
}
setGlowTraceSink(null);
mount.dispose();
await vite.close();

const kinds = [
  ['升到L1', '升到 L1'],
  ['升到L2', '升到 L2'],
  ['升到L3', '升到 L3'],
  ['电弧池创建', '电弧池创建'],
  ['生成电弧', '生成电弧'],
  ['出现MAX字牌', '出现 MAX 字牌'],
  ['出现キィイン字牌', '出现 キィイン!! 字牌'],
  ['出现極限突破字牌', '出现 極限突破!! 字牌'],
  ['出现ゴゴゴ字牌', '出现 ゴゴゴ… 字牌'],
  ['極限突破', '極限突破触发'],
];
const text = (await import('node:fs')).readFileSync(LOG_PATH, 'utf8');
console.log(`${LOG_PATH}: ${lines} 行 (${cps} cps, ${seconds}s)`);
for (const [needle, label] of kinds) {
  const n = text.split(needle).length - 1;
  console.log(`  ${n > 0 ? '✓' : '·'} ${label.padEnd(20)} ${n} 行`);
}
