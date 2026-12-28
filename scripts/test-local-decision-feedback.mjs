import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.textContent = '';
    this.id = '';
    this.title = '';
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
      remove: (...names) => names.forEach((name) => this._classes.delete(name)),
      contains: (name) => this._classes.has(name),
      toggle: (name, force) => {
        if (force) this._classes.add(name);
        else this._classes.delete(name);
      },
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  appendChild(child) {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  setAttribute(name, value) { this[name] = String(value); }
  getBoundingClientRect() { return this.rect ?? { left: 0, top: 0, width: 0, height: 0 }; }
  walk(out = []) {
    for (const child of this.children) {
      out.push(child);
      child.walk(out);
    }
    return out;
  }
  querySelectorAll(selector) {
    const cls = selector.replace(/^\./, '');
    return this.walk().filter((element) => element._classes.has(cls));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

class FakeContext {
  constructor() { this.ops = []; }
  scale(...args) { this.ops.push(['scale', ...args]); }
  setTransform(...args) { this.ops.push(['setTransform', ...args]); }
  clearRect(...args) { this.ops.push(['clearRect', ...args]); }
  translate(...args) { this.ops.push(['translate', ...args]); }
  rotate(...args) { this.ops.push(['rotate', ...args]); }
  drawImage(...args) { this.ops.push(['drawImage', ...args]); }
  strokeText(...args) { this.ops.push(['strokeText', this.strokeStyle, this.lineWidth, ...args]); }
  fillText(...args) { this.ops.push(['fillText', this.fillStyle, ...args]); }
  beginPath() { this.ops.push(['beginPath']); }
  moveTo(...args) { this.ops.push(['moveTo', ...args]); }
  lineTo(...args) { this.ops.push(['lineTo', ...args]); }
  stroke() { this.ops.push(['stroke', this.strokeStyle, this.lineWidth]); }
}

class FakeCanvas extends FakeEl {
  constructor() {
    super('canvas');
    this.width = 0;
    this.height = 0;
    this.ctx = new FakeContext();
  }
  getContext(kind) { return kind === '2d' ? this.ctx : null; }
}

const body = new FakeEl('body');
const createdCanvases = [];
globalThis.HTMLElement = FakeEl;
globalThis.document = {
  body,
  documentElement: new FakeEl('html'),
  hidden: false,
  createElement: (tag) => {
    if (tag === 'canvas') {
      const canvas = new FakeCanvas();
      createdCanvases.push(canvas);
      return canvas;
    }
    return new FakeEl(tag);
  },
  getElementById: (id) => [body, ...body.walk()].find((element) => element.id === id) ?? null,
};

const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
let nextTimer = 1;
const staleTimers = new Map();
globalThis.setTimeout = (fn, ms, ...args) => {
  if (ms === 400) {
    const id = nextTimer++;
    staleTimers.set(id, () => fn(...args));
    return id;
  }
  const handle = nativeSetTimeout(fn, ms, ...args);
  handle.unref?.();
  return handle;
};
globalThis.clearTimeout = (id) => {
  staleTimers.delete(id);
  nativeClearTimeout(id);
};
globalThis.window = {
  document: globalThis.document,
  devicePixelRatio: 1,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
};

const vite = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const i18n = await vite.ssrLoadModule('/src/i18n.ts');
i18n.setActiveLocale('zh-CN');
const { decisionFeedback, isDecisionEvent, DecisionFeedback } = await vite.ssrLoadModule('/src/local/decisionFeedback.ts');
const { questionPlatePhase, stepQuestionPlate, QUESTION_PLATE } = await vite.ssrLoadModule('/src/local/questionPlate.ts');
const { catAudio } = await vite.ssrLoadModule('/src/audio.ts');
const { AgentCompanionController } = await vite.ssrLoadModule('/src/agentCompanion.ts');
const THREE = await import('three');

let now = 1_000_000;
const realDateNow = Date.now;
Date.now = () => now;
after(() => { Date.now = realDateNow; });
let soundVolume = 1;
catAudio.getExternalSfxVolume = () => soundVolume;

const audioContexts = [];
const frequencies = [];
class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.destination = {};
    audioContexts.push(this);
  }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
  createGain() {
    return {
      gain: {
        value: 1,
        setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
      },
      connect() {}, disconnect() {},
    };
  }
  createOscillator() {
    return {
      frequency: { setValueAtTime: (value) => frequencies.push(value) },
      connect() {}, start() {}, stop() {},
    };
  }
}

function decisionEvent(extra = {}) {
  return { kind: 'status', status: 'waiting', reason: 'decision', session: 'decision-1', ts: 1, ...extra };
}

test('only waiting + reason decision is accepted, and session state clears on ordinary events', () => {
  assert.equal(isDecisionEvent(decisionEvent()), true);
  assert.equal(isDecisionEvent(decisionEvent({ reason: '  DeCiSiOn  ' })), true);
  assert.equal(isDecisionEvent(decisionEvent({ reason: 'permission' })), false);
  assert.equal(isDecisionEvent(decisionEvent({ status: 'working' })), false);
  assert.equal(isDecisionEvent(decisionEvent({ reason: undefined })), false);

  const feedback = new DecisionFeedback();
  assert.equal(feedback.record(decisionEvent(), 1_000), true);
  assert.equal(feedback.active(1_001), true);
  feedback.record(decisionEvent({ session: 'decision-2' }), 1_002);
  assert.equal(feedback.active(1_003), true, 'multiple sessions share one visual demand');
  feedback.record(decisionEvent({ session: 'decision-1', reason: undefined, status: 'done' }), 1_004);
  assert.equal(feedback.isActive('decision-1', 1_004), false);
  assert.equal(feedback.isActive('decision-2', 1_004), true);
  assert.equal(feedback.active(1_002 + 1_800_001), false, 'stale decisions expire');
});

test('question plate phase is a 220ms entrance and a 180ms exit', () => {
  assert.equal(questionPlatePhase(0).opacity, 0);
  assert.equal(questionPlatePhase(110).visible, true);
  assert.equal(questionPlatePhase(220).opacity, 1);
  assert.equal(questionPlatePhase(220).scale, 1);
  assert.equal(questionPlatePhase(500, 90).opacity, 0.5);
  assert.equal(questionPlatePhase(500, 180).visible, false);
  assert.equal(QUESTION_PLATE.ice, '#8be9ff');
  assert.equal(QUESTION_PLATE.accent, '#4cc9ff');
});

function makeController() {
  const host = new FakeEl('div');
  host.classList.add('agent-bubble-host');
  const notices = [];
  const curious = [];
  const controller = new AgentCompanionController({
    bubbleEl: host,
    getTarget: () => ({ triggerCuriousDemo: (duration) => curious.push(duration) }),
    is3DTarget: () => true,
    allowSound: () => true,
    isTypingBlocked: () => false,
    onLayoutChange: () => {},
  });
  controller.playNoticeThrottled = (kind) => notices.push(kind);
  return { host, controller, notices, curious };
}

function visibleText(host) {
  return host.children
    .filter((element) => !element.classList.contains('leaving'))
    .map((element) => element.querySelector('.agent-bubble-text')?.textContent ?? '');
}

test('ordinary waiting keeps its text, curious pose and original sound, with no plate or new audio', () => {
  decisionFeedback.clear();
  audioContexts.length = 0;
  frequencies.length = 0;
  globalThis.window.AudioContext = FakeAudioContext;
  const { host, controller, notices, curious } = makeController();
  const ev = { kind: 'status', status: 'waiting', session: 'ordinary', ts: 1 };
  controller.handleEvent(ev);
  controller.flushBubbleRender();
  assert.equal(ev.text, undefined);
  assert.equal(ev.sound, undefined);
  assert.deepEqual(visibleText(host), ['⏳ ordinary · 等你确认操作']);
  assert.deepEqual(notices, ['waiting']);
  assert.deepEqual(curious, [4.2]);
  assert.equal(audioContexts.length, 0);
  assert.equal(document.getElementById('kuro-question-plate-pet-canvas-3d'), null);
});

test('a decision keeps curious pose but swaps copy and sound, once per session with shared throttle', () => {
  decisionFeedback.clear();
  audioContexts.length = 0;
  frequencies.length = 0;
  globalThis.window.AudioContext = FakeAudioContext;
  const { host, controller, notices, curious } = makeController();
  const ev = decisionEvent();
  controller.handleEvent(ev);
  controller.flushBubbleRender();
  assert.equal(ev.text, '需要你做决定');
  assert.equal(ev.sound, false, 'the ordinary waiting sound is suppressed');
  assert.deepEqual(visibleText(host), ['⏳ decision-1 · 需要你做决定']);
  assert.deepEqual(notices, [], 'the original waiting notice never plays');
  assert.deepEqual(curious, [4.2]);
  assert.equal(audioContexts.length, 1);
  assert.deepEqual(frequencies, [523.25, 783.99]);

  controller.handleEvent(decisionEvent({ session: 'decision-2', ts: 2 }));
  assert.equal(audioContexts.length, 1, 'another session shares the 1.2s throttle');
  now += 1_300;
  controller.handleEvent(decisionEvent({ ts: 3 }));
  assert.equal(audioContexts.length, 1, 'a renewal does not replay the sound');
});

test('privacy suppresses the decision sound and zero volume creates no AudioContext', () => {
  decisionFeedback.clear();
  audioContexts.length = 0;
  const { controller } = makeController();
  controller.setPrivacyMode(true);
  controller.handleEvent(decisionEvent());
  assert.equal(audioContexts.length, 0, 'privacy mode cannot play the new sound');

  controller.setPrivacyMode(false);
  decisionFeedback.clear();
  soundVolume = 0;
  controller.handleEvent(decisionEvent({ session: 'zero-volume' }));
  assert.equal(audioContexts.length, 0, 'zero volume must not construct audio');
  soundVolume = 1;
});

function questionStage(hostId = 'pet-canvas-3d') {
  body.children = [];
  createdCanvases.length = 0;
  staleTimers.clear();
  const host = new FakeCanvas();
  host.id = hostId;
  host.rect = { left: 0, top: 0, width: 420, height: 440 };
  body.appendChild(host);
  const camera = new THREE.PerspectiveCamera(45, 420 / 440, 0.1, 100);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);
  const board = new THREE.Group();
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2, 0.1, 1),
    new THREE.MeshBasicMaterial(),
    1,
  );
  mesh.position.set(0, 0, -3);
  board.add(mesh);
  board.updateMatrixWorld(true);
  return { host, camera, board };
}

test('3D paints one ice-blue question, reuses it on renewal, and fades on decision end', () => {
  decisionFeedback.clear();
  const { camera, board } = questionStage();
  decisionFeedback.record(decisionEvent(), now);
  assert.equal(stepQuestionPlate(THREE, camera, board, now), true);
  const overlay = document.getElementById('kuro-question-plate-pet-canvas-3d');
  assert.ok(overlay, 'the 3D host gets an overlay');
  assert.ok(Math.abs(Number.parseFloat(overlay.style.width) - 82) < 0.01);
  assert.ok(Math.abs(Number.parseFloat(overlay.style.height) - 88) < 0.01);
  const bake = createdCanvases[0];
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'strokeText' && op[1] === '#8be9ff'));
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'strokeText' && op[1] === '#142033'));
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'fillText' && op[1] === '#ffffff'));
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'stroke' && op[1] === '#4cc9ff'));

  now += 30_000;
  decisionFeedback.record(decisionEvent(), now);
  stepQuestionPlate(THREE, camera, board, now);
  assert.equal(document.getElementById(overlay.id), overlay, 'renewal does not replay or replace the plate');
  decisionFeedback.record(decisionEvent({ reason: undefined, status: 'done' }), now);
  stepQuestionPlate(THREE, camera, board, now);
  now += 179;
  stepQuestionPlate(THREE, camera, board, now);
  assert.equal(document.getElementById(overlay.id), overlay);
  now += 1;
  stepQuestionPlate(THREE, camera, board, now);
  assert.equal(document.getElementById(overlay.id), null, 'the plate is gone after 180ms');
});

test('privacy/sleep/scruff stale path hides the overlay after 400ms', () => {
  decisionFeedback.clear();
  const { camera, board } = questionStage();
  decisionFeedback.record(decisionEvent(), now);
  stepQuestionPlate(THREE, camera, board, now);
  const id = 'kuro-question-plate-pet-canvas-3d';
  assert.ok(document.getElementById(id));
  const stale = [...staleTimers.values()].at(-1);
  assert.ok(stale, 'a visible question arms the stale guard');
  now += 400;
  stale();
  assert.equal(document.getElementById(id), null, 'a guarded-out engine leaves no stale question');
});

test('2D creates no canvas and OBS uses its own matching overlay', () => {
  decisionFeedback.clear();
  const { camera, board } = questionStage('obs-canvas-3d');
  decisionFeedback.record(decisionEvent({ session: 'obs' }), now);
  stepQuestionPlate(THREE, camera, board, now);
  assert.ok(document.getElementById('kuro-question-plate-obs-canvas-3d'));

  body.children = [];
  createdCanvases.length = 0;
  const twoDeeCamera = new THREE.PerspectiveCamera();
  decisionFeedback.record(decisionEvent({ session: '2d' }), now);
  assert.equal(stepQuestionPlate(THREE, twoDeeCamera, board, now), false);
  assert.equal(createdCanvases.length, 0, '2D has no 3D host and creates no canvas');
});

test('the wrapper and guards keep markers and the 2D engine untouched', () => {
  const anger = read('src/local/angerPlate.ts');
  assert.match(anger, /stepQuestionPlate\(THREE_, camera, boardGroup\)/);
  const engine = read('src/catEngine3d.ts');
  assert.match(engine, /!this\.privacyMode && !this\.asleep && !scruffWanted/);
  assert.equal((read('src/agentCompanion.ts').match(/LOCAL-FORK:/g) ?? []).length, 4);
  assert.equal((read('src/catEngine.ts').match(/LOCAL-FORK:/g) ?? []).length, 2);
  // grumpy numbers, the anger-plate block, the ponder pose, and the high five.
  assert.equal((engine.match(/LOCAL-FORK:/g) ?? []).length, 4);
});
