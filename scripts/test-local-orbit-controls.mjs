import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ORBIT_INPUT,
  ORBIT_LIMITS,
  ORBIT_DIRECTION,
  attachOrbitControls,
  canStartOrbit,
  clampOrbitAngles,
  orbitDeltaForDrag,
  orbitDragExceeded,
  resetOrbitView,
} from '../src/local/orbitControls.ts';
import { applyOrbitInteraction, createOrbitDeltaSync } from '../src/local/orbitSync.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const allowed = () => ({
  is3d: true,
  privacy: false,
  scruffing: false,
  windowDragging: false,
  menuOpen: false,
  edgePeek: false,
  exclusiveMode: false,
});

class FakeEvent {
  constructor(type, props = {}) {
    this.type = type;
    Object.assign(this, props);
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.immediateStopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.immediateStopped = true; this.propagationStopped = true; }
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
    this.captured = new Set();
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((entry) => entry !== listener));
  }
  emit(type, props = {}) {
    const event = new FakeEvent(type, props);
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
      if (event.immediateStopped || event.propagationStopped) break;
    }
    return event;
  }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
}

function controlsHarness(overrides = {}) {
  const target = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const deltas = [];
  const sent = [];
  const menus = [];
  const state = allowed();
  const engine = {
    addOrbitDelta: (dAzDeg, dElDeg) => deltas.push([dAzDeg, dElDeg]),
    resetOrbit() {},
    hitTestCatZoneAtClientPoint: () => 'body',
  };
  let stateNow = state;
  const handle = attachOrbitControls({
    getCanvas: () => canvas,
    getEngine: () => engine,
    getState: () => stateNow,
    openMenu: (x, y) => menus.push([x, y]),
    sync: {
      push: (dAzDeg, dElDeg) => sent.push([dAzDeg, dElDeg]),
      finish: () => sent.push(['flush']),
    },
    eventTarget: target,
    ...overrides,
  });
  return {
    target,
    canvas,
    deltas,
    sent,
    menus,
    handle,
    engine,
    setState: (next) => { stateNow = { ...state, ...next }; },
    down: (props = {}) => target.emit('pointerdown', { target: canvas, pointerId: 1, button: 2, clientX: 100, clientY: 100, ...props }),
    move: (props = {}) => target.emit('pointermove', { target: canvas, pointerId: 1, button: 2, clientX: 100, clientY: 100, ...props }),
    up: (props = {}) => target.emit('pointerup', { target: canvas, pointerId: 1, button: 2, clientX: 100, clientY: 100, ...props }),
  };
}

test('orbit constants and pure math lock the owner-approved threshold, sensitivity and engine limits', () => {
  assert.deepEqual(ORBIT_INPUT, { dragThresholdPx: 6, degreesPerPxX: 0.35, degreesPerPxY: 0.25, obsSyncIntervalMs: 50 });
  assert.equal(orbitDragExceeded(10, 10, 12, 10), false);
  assert.equal(orbitDragExceeded(10, 10, 16, 10), true);
  assert.equal(orbitDragExceeded(0, 0, 3, 4), false);
  assert.deepEqual(orbitDeltaForDrag(20, 8), { dAzDeg: -7, dElDeg: 2 });
  assert.deepEqual(orbitDeltaForDrag(20, -8), { dAzDeg: -7, dElDeg: -2 });
  assert.deepEqual(ORBIT_DIRECTION, { horizontal: -1, vertical: -1 });
  assert.deepEqual(clampOrbitAngles(200, 80), { azimuthDeg: 165, elevationDeg: 58 });
  assert.deepEqual(clampOrbitAngles(-200, -5), { azimuthDeg: -165, elevationDeg: 6 });
  assert.deepEqual(ORBIT_LIMITS, { minAzimuthDeg: -165, maxAzimuthDeg: 165, minElevationDeg: 6, maxElevationDeg: 58 });
});

test('orbit availability allows sleep and plates but blocks privacy, drags, menu, peek, exclusive modes and 2D', () => {
  assert.equal(canStartOrbit({ ...allowed(), asleep: true, angerPlate: true, questionPlate: true }), true);
  for (const blocked of [
    { is3d: false },
    { privacy: true },
    { scruffing: true },
    { windowDragging: true },
    { menuOpen: true },
    { edgePeek: true },
    { exclusiveMode: true },
  ]) {
    assert.equal(canStartOrbit({ ...allowed(), ...blocked }), false, `不应允许：${JSON.stringify(blocked)}`);
  }
});

test('right short click delays and opens exactly one menu; a 2 px drag does not swallow it', () => {
  const h = controlsHarness();
  let originalMenu = 0;
  h.target.addEventListener('contextmenu', () => { originalMenu += 1; });
  h.down();
  h.target.emit('contextmenu', { target: h.canvas, clientX: 100, clientY: 100 });
  assert.equal(h.menus.length, 0, '菜单仍在右键按下时弹出');
  h.move({ clientX: 102, clientY: 100 });
  h.up({ clientX: 102, clientY: 100 });
  assert.equal(h.menus.length, 1, '拖动 2 像素不应吞掉菜单');
  assert.equal(originalMenu, 0, '原 contextmenu 入口重复打开菜单');
  h.target.emit('contextmenu', { target: h.canvas, clientX: 102, clientY: 100 });
  assert.equal(h.menus.length, 1, '短击打开了多次菜单');
  assert.deepEqual(h.deltas, []);
  h.handle.dispose();
});

test('right drag at least 6 px only orbits, pointer capture continues outside the cat, and release holds the view', () => {
  const h = controlsHarness();
  h.down();
  h.move({ clientX: 110, clientY: 104 });
  h.move({ target: new FakeEventTarget(), clientX: 120, clientY: 104 });
  assert.deepEqual(h.deltas, [[-3.5, 1], [-3.5, 0]]);
  h.up({ target: new FakeEventTarget(), clientX: 120, clientY: 104 });
  assert.equal(h.menus.length, 0, '右拖打开了菜单');
  assert.equal(h.sent.at(-1)[0], 'flush', '松手没有补发末次转动');
  assert.equal(h.canvas.captured.size, 0, '松手没有释放 pointer capture');
  h.move({ clientX: 160, clientY: 140 });
  assert.equal(h.deltas.length, 2, '松手后视角没有保持');
  h.handle.dispose();
});

test('privacy and blank canvas hits retain the original menu instead of starting orbit', () => {
  const h = controlsHarness();
  h.setState({ privacy: true });
  h.down();
  h.move({ clientX: 130, clientY: 100 });
  h.up({ clientX: 130, clientY: 100 });
  assert.deepEqual(h.deltas, [], '隐私模式下也能转动');
  assert.equal(h.menus.length, 0, '本地控制器接管了被禁止状态的菜单');
  h.setState({});
  h.engine.hitTestCatZoneAtClientPoint = () => null;
  h.down();
  h.move({ clientX: 130, clientY: 100 });
  assert.deepEqual(h.deltas, [], '空白区域也能转动');
  h.handle.dispose();
});

test('blur and pointercancel never open a menu or leave a captured pointer', () => {
  for (const cancelKind of ['blur', 'pointercancel']) {
    const h = controlsHarness();
    h.down();
    h.move({ clientX: 102, clientY: 100 });
    if (cancelKind === 'blur') h.target.emit('blur');
    else h.target.emit('pointercancel', { pointerId: 1 });
    h.up({ clientX: 102, clientY: 100 });
    assert.equal(h.menus.length, 0, `${cancelKind} 后打开了菜单`);
    assert.equal(h.canvas.captured.size, 0, `${cancelKind} 后仍捕获指针`);
    h.handle.dispose();
  }
});

test('left-button input stays untouched and cannot enter orbit or window movement', () => {
  const h = controlsHarness();
  let leftDowns = 0;
  h.target.addEventListener('pointerdown', (event) => {
    if (event.button === 0) leftDowns += 1;
  });
  const down = h.down({ button: 0 });
  h.move({ button: 0, clientX: 140, clientY: 140 });
  h.up({ button: 0, clientX: 140, clientY: 140 });
  assert.equal(leftDowns, 1, '左键原监听被本地控制器吞掉');
  assert.equal(down.defaultPrevented, false, '左键默认行为被改变');
  assert.deepEqual(h.deltas, []);
  assert.equal(h.menus.length, 0);
  assert.equal(h.canvas.captured.size, 0);
  const main = read('src/main.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(main, /const handleCanvasMouseDown = async \(e: MouseEvent\) => \{\s*if \(isScaleGripDragging\(\)\) return;\s*if \(e\.button !== 0\) return;/, '右键进入了左键移动/拎起逻辑');
  h.handle.dispose();
});

test('reset view calls resetOrbit exactly once and never resets the cat position', () => {
  let resets = 0;
  let positionResets = 0;
  const engine = {
    addOrbitDelta() {},
    resetOrbit: () => { resets += 1; },
    resetPosition: () => { positionResets += 1; },
  };
  resetOrbitView(engine);
  assert.equal(resets, 1, '恢复正面没有只调用一次 resetOrbit');
  assert.equal(positionResets, 0, '恢复正面同时复位了猫的位置');
});

test('OBS sync coalesces 50 ms bursts, flushes the final delta on release, and leaves no timer', () => {
  let nextTimer = 0;
  const jobs = new Map();
  const scheduler = {
    setTimeout(callback, delay) {
      assert.equal(delay, 50);
      const id = ++nextTimer;
      jobs.set(id, callback);
      return id;
    },
    clearTimeout(id) { jobs.delete(id); },
  };
  const sent = [];
  const sync = createOrbitDeltaSync((az, el) => sent.push([az, el]), 50, scheduler);
  sync.push(1, 2);
  sync.push(3, 4);
  assert.deepEqual(sent, [], '50ms 内没有合并');
  for (const [id, callback] of [...jobs]) { jobs.delete(id); callback(); }
  assert.deepEqual(sent, [[4, 6]], '50ms 合并结果错误');
  sync.push(2, -1);
  sync.finish();
  assert.deepEqual(sent.at(-1), [2, -1], '松手没有发送最后一份转动');
  assert.equal(jobs.size, 0, '松手后留下 OBS 定时器');
  sync.dispose();
  assert.equal(jobs.size, 0);
});

test('OBS apply handles deltas and reset only on its independent 3D engine; main transport excludes itself', () => {
  const calls = [];
  const engine = {
    addOrbitDelta: (az, el) => calls.push(['delta', az, el]),
    resetOrbit: () => calls.push(['reset']),
  };
  assert.equal(applyOrbitInteraction(engine, true, { kind: 'orbitDelta', dAzDeg: 2, dElDeg: -1 }), true);
  assert.equal(applyOrbitInteraction(engine, true, { kind: 'orbitReset' }), true);
  assert.equal(applyOrbitInteraction(engine, false, { kind: 'orbitReset' }), true);
  assert.equal(applyOrbitInteraction(engine, true, { kind: 'drag', active: true }), false);
  assert.deepEqual(calls, [['delta', 2, -1], ['reset']]);
  const syncSource = read('src/local/orbitSync.ts');
  assert.match(syncSource, /excludeMain: true/, '主窗口会接收并重复应用自己的 delta');
  assert.match(syncSource, /payload: \{ kind: 'orbitReset' \}[\s\S]*?excludeMain: false/, '菜单 reset 没有广播到主窗口和 OBS');
});

test('reset menu is dynamically inserted after render mode and one click invokes one reset', () => {
  const source = read('src/local/sceneMenu.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(source, /getElementById\('render-mode-row'\)/, '按钮没有以渲染模式行作锚点');
  assert.match(source, /insertBefore\(row, anchor\.nextSibling\)/, '按钮没有动态插入渲染模式之后');
  assert.match(source, /button\.addEventListener\('click', \(\) => \{\s*void reset\(\);\s*\}\)/, '一次点击没有只调用一次 reset');
  assert.doesNotMatch(read('menu.html'), /orbit-control|orbit-reset-view/, '菜单按钮写进了 menu.html');
});

test('wiring uses the existing scene hooks, OBS binds no mouse input, and menu.html stays untouched', () => {
  const main = read('src/main.ts');
  const obs = read('src/obsMain.ts');
  const menu = read('src/menuMain.ts');
  assert.match(main, /attachSceneServices\(\{\s*desktop:/);
  assert.match(obs, /attachSceneServices\(\),/);
  assert.doesNotMatch(obs, /attachOrbitControls|pointerdown.*orbit/, 'OBS 自己绑定了鼠标转动');
  assert.match(menu, /attachSceneMenu\(\{/);
  assert.doesNotMatch(read('menu.html'), /orbit-control|orbit-reset-view/, '菜单按钮写进了 menu.html');
  assert.equal((main.match(/LOCAL-FORK:/g) ?? []).length, 6);
});
