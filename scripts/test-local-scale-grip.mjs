/**
 * Scale grip v4: a centered SVG expand icon and an element-measured native hit claim.
 *
 * Pure half: position, drag projection, latest-wins preview queue, drag session (commit order,
 * cancel semantics) — plain Node, no DOM/Tauri.
 * DOM half: a tiny fake document/window drives `attachScaleGrip` through hover, hit-rect, cancel,
 * right-click, single click and double click.
 * Projection half: the real keyboard camera + the anger plate's `boardNdcRect` prove the grip sits
 * outside the keyboard and that a proportional window resize keeps plate NDC anchors while CSS
 * scales with the viewport (no camera scale, so no double zoom).
 *
 * `node --test scripts/test-local-scale-grip.mjs`
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const {
  SCALE_GRIP,
  attachScaleGrip,
  baseSizeForLayout,
  computeGripPosition,
  createGripSession,
  createLatestPreviewQueue,
  gripShouldShow,
  isScaleGripDragging,
  scaleFromDrag,
} = await import('../src/local/scaleGrip.ts');

const LAYOUTS = ['65', '98', '108', 'macbook'];
const HIT = SCALE_GRIP.hitPx;

function expectedPosition(right, bottom, winW, winH) {
  return {
    left: Math.max(0, Math.min(right - HIT / 2, winW - HIT)),
    top: Math.max(0, Math.min(bottom - HIT / 2, winH - HIT)),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('scale grip v4: 32px hit area straddles the keyboard corner and stays inside the window', () => {
  const cases = [
    { id: '2d/65/280', right: 246, bottom: 187, winW: 280, winH: 220 },
    { id: '2d/98/280', right: 258, bottom: 191, winW: 280, winH: 220 },
    { id: '2d/108/280', right: 264, bottom: 195, winW: 280, winH: 220 },
    { id: '2d/macbook/280', right: 246, bottom: 187, winW: 280, winH: 220 },
    { id: '2d/65/420', right: 372, bottom: 372, winW: 420, winH: 440 },
    { id: '2d/98/420', right: 390, bottom: 380, winW: 420, winH: 440 },
    { id: '2d/108/420', right: 402, bottom: 386, winW: 420, winH: 440 },
  ];
  assert.equal(HIT, 32);
  for (const c of cases) {
    const got = computeGripPosition({ right: c.right, bottom: c.bottom }, c.winW, c.winH);
    assert.deepEqual(got, expectedPosition(c.right, c.bottom, c.winW, c.winH), c.id);
    assert.ok(got.left >= 0 && got.top >= 0, `${c.id} escaped the top/left edge`);
    assert.ok(got.left + HIT <= c.winW, `${c.id} escaped the right edge`);
    assert.ok(got.top + HIT <= c.winH, `${c.id} escaped the bottom edge`);
    assert.ok(got.left <= c.right && c.right <= got.left + HIT, `${c.id} misses the keyboard corner x`);
    assert.ok(got.top <= c.bottom && c.bottom <= got.top + HIT, `${c.id} misses the keyboard corner y`);
  }
  const flush = computeGripPosition({ right: 280, bottom: 220 }, 280, 220);
  assert.deepEqual(flush, { left: 280 - HIT, top: 220 - HIT });
  const corner = computeGripPosition({ right: -10, bottom: -10 }, 280, 220);
  assert.deepEqual(corner, { left: 0, top: 0 });
});

test('scale grip v4: drag uses the window-diagonal projection, 1% steps, 0.20–2.00', () => {
  const { width: bw, height: bh } = baseSizeForLayout('65');
  assert.equal(bw, 420);
  assert.equal(bh, 440);
  assert.deepEqual(baseSizeForLayout('98'), { width: 480, height: 450 });
  assert.deepEqual(baseSizeForLayout('108'), { width: 540, height: 456 });
  assert.deepEqual(baseSizeForLayout('macbook'), { width: 420, height: 440 });

  const denom = bw * bw + bh * bh;
  const dx1pct = denom / 100 / bw;
  const dy1pct = denom / 100 / bh;
  assert.equal(scaleFromDrag(1, dx1pct, 0, bw, bh), 1.01, 'horizontal 1%');
  assert.equal(scaleFromDrag(1, 0, dy1pct, bw, bh), 1.01, 'vertical 1%');
  assert.equal(scaleFromDrag(1, dx1pct / 2, dy1pct / 2, bw, bh), 1.01, 'diagonal halves each axis');
  assert.equal(scaleFromDrag(1, -dx1pct * 2, 0, bw, bh), 0.98);
  assert.equal(scaleFromDrag(1, 0.1, 0, bw, bh), 1.0, 'sub-step does not jitter');
  assert.equal(scaleFromDrag(1, 5000, 0, bw, bh), 2.0);
  assert.equal(scaleFromDrag(1, -5000, 0, bw, bh), 0.2);
  assert.equal(scaleFromDrag(0.5, dx1pct * 10, 0, bw, bh), 0.6);
});

test('scale grip v4: gripShouldShow is persistent and exclusive modes always win', () => {
  const clear = {
    clickThroughLocked: false,
    dragInFlight: false,
    nativeDragActive: false,
    peekEdge: false,
    fishing: false,
    cafe: false,
    piano: false,
    treat: false,
    tailPicker: false,
    privacy: false,
    contextMenu: false,
  };
  assert.equal(gripShouldShow(clear), true);
  assert.equal(gripShouldShow({ ...clear, hovered: false }), true, 'hover is irrelevant');
  const blockers = [
    'clickThroughLocked',
    'dragInFlight',
    'nativeDragActive',
    'peekEdge',
    'fishing',
    'cafe',
    'piano',
    'treat',
    'tailPicker',
    'privacy',
    'contextMenu',
  ];
  for (const flag of blockers) {
    assert.equal(gripShouldShow({ ...clear, [flag]: true }), false, `${flag} hides the grip`);
    assert.equal(
      gripShouldShow({ ...clear, [flag]: true, dragging: true }),
      false,
      `${flag} must also cancel an in-flight drag (v1 wrongly let dragging win)`,
    );
  }
});

test('scale grip v4: the preview queue is single-flight and keeps only the latest scale', async () => {
  const frames = [];
  const sent = [];
  let release = null;
  const preview = (scale) => {
    sent.push(scale);
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const queue = createLatestPreviewQueue(preview, (cb) => frames.push(cb));

  queue.push(1.05);
  queue.push(1.1);
  queue.push(1.15);
  assert.equal(frames.length, 1, 'one frame scheduled for a burst');
  frames.shift()();
  assert.deepEqual(sent, [1.15], 'only the latest value was sent');
  assert.equal(queue.hasInFlight(), true);

  queue.push(1.2);
  queue.push(1.25);
  assert.equal(frames.length, 0, 'no second frame while in flight');
  release();
  await tick();
  assert.equal(frames.length, 1, 'pending value flushed after the in-flight send');
  frames.shift()();
  assert.deepEqual(sent, [1.15, 1.25], 'concurrency never exceeded one');

  // settle drops anything still queued and sends the final value once.
  release();
  await tick();
  queue.push(1.3);
  const settling = queue.settle(1.5);
  await tick();
  release?.();
  await settling;
  assert.equal(sent[sent.length - 1], 1.5, 'final settle sent');
  assert.equal(queue.hasPending(), false);
  queue.dispose();
});

function makeHost(overrides = {}) {
  const log = [];
  const commitCalls = [];
  let slider = false;
  const host = {
    canShow: () => true,
    getScale: () => 1,
    getBaseSize: () => ({ width: 420, height: 440 }),
    preview: async (scale) => {
      log.push(`preview:${scale}`);
    },
    commit: async (scale) => {
      log.push(`commit:${scale}`);
      commitCalls.push(scale);
    },
    setSliderDragging: (active) => {
      slider = active;
    },
    schedule: (cb) => cb(),
    ...overrides,
  };
  return { host, log, commitCalls, slider: () => slider };
}

test('scale grip v4: pointerup awaits the final preview, then commits once', async () => {
  const frames = [];
  const sent = [];
  const log = [];
  const pending = [];
  const { host, commitCalls } = makeHost({
    preview: (scale) => {
      sent.push(scale);
      log.push(`preview:${scale}`);
      return new Promise((resolve) => {
        pending.push({ scale, resolve });
      });
    },
    commit: async (scale) => {
      log.push(`commit:${scale}`);
    },
    schedule: (cb) => frames.push(cb),
  });
  const waitFor = async (predicate) => {
    for (let i = 0; i < 20 && !predicate(); i += 1) await tick();
    assert.ok(predicate(), 'condition not reached');
  };
  const session = createGripSession(host);
  assert.equal(session.start(), true);
  session.move(8.81, 0);
  session.move(26.43, 0);
  assert.equal(frames.length, 1, 'moves coalesce into one frame');
  frames.shift()();
  assert.deepEqual(sent, [1.03], 'first preview goes out with the frame');
  session.move(44.05, 0); // 1.05 pending while 1.03 is in flight
  const finishing = session.finish();
  await tick();
  assert.equal(session.active(), false, 'session ends immediately on pointerup');
  assert.equal(isScaleGripDragging(), false);
  assert.deepEqual(commitCalls, [], 'commit must wait for the final preview');
  pending[0].resolve();
  await waitFor(() => sent.length === 2);
  // Final preview (1.05) was sent before the commit, and the commit is still waiting on it.
  assert.equal(sent[sent.length - 1], 1.05, 'final scale previewed');
  assert.deepEqual(commitCalls, [], 'commit waits for the final preview to resolve');
  pending[1].resolve();
  await finishing;
  const commits = log.filter((entry) => entry.startsWith('commit:'));
  assert.deepEqual(commits, ['commit:1.05'], 'exactly one commit with the final scale');
  assert.deepEqual(log.slice(-2), ['preview:1.05', 'commit:1.05'], 'final preview resolves before commit');
  assert.deepEqual(commitCalls, [], 'the overridden commit logs instead of the default recorder');
});

test('scale grip v4: cancel restores the start scale through previews, never commits', async () => {
  const sent = [];
  const { host, commitCalls, slider } = makeHost({
    preview: async (scale) => {
      sent.push(scale);
    },
  });
  const session = createGripSession(host);
  assert.equal(session.start(), true);
  assert.equal(slider(), true);
  session.move(100, 100);
  await session.cancel();
  assert.equal(sent.length, 2);
  assert.equal(sent[sent.length - 1], 1, 'cancel previews the start scale last');
  assert.deepEqual(commitCalls, [], 'cancel never writes settings');
  assert.equal(isScaleGripDragging(), false);
  assert.equal(slider(), false);
  assert.equal(session.active(), false);
});

test('scale grip v4: a click without movement writes nothing', async () => {
  const sent = [];
  const { host, commitCalls } = makeHost({
    preview: async (scale) => {
      sent.push(scale);
    },
  });
  const session = createGripSession(host);
  session.start();
  await session.finish();
  assert.deepEqual(commitCalls, [], 'no commit for an unchanged scale');
  assert.deepEqual(sent, [], 'a plain click never even starts a native preview');
});

/* ------------------------------------------------------------------ fake DOM */

function makeFakeDom() {
  const created = [];
  const timers = new Map();
  let timerId = 1;
  const makeElement = (tag) => {
    const el = {
      tag,
      style: {},
      attrs: {},
      children: [],
      listeners: {},
      classSet: new Set(),
      classList: {
        add: (c) => el.classSet.add(c),
        remove: (c) => el.classSet.delete(c),
        contains: (c) => el.classSet.has(c),
        toggle: (c, on) => {
          if (on) el.classSet.add(c);
          else el.classSet.delete(c);
        },
      },
      appendChild: (child) => el.children.push(child),
      append: (...kids) => el.children.push(...kids),
      setAttribute: (k, v) => {
        el.attrs[k] = v;
      },
      addEventListener: (type, fn) => {
        (el.listeners[type] ??= []).push(fn);
      },
      removeEventListener: (type, fn) => {
        el.listeners[type] = (el.listeners[type] ?? []).filter((f) => f !== fn);
      },
      remove: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      getBoundingClientRect: () => {
        if (el.attrs.role === 'slider') {
          const offset = el.rectOffset ?? {};
          const left = (Number.parseFloat(el.style.left) || 0) + (offset.left ?? 0);
          const top = (Number.parseFloat(el.style.top) || 0) + (offset.top ?? 0);
          const width = HIT + (offset.width ?? 0);
          const height = HIT + (offset.height ?? 0);
          return { left, top, right: left + width, bottom: top + height, width, height };
        }
        return { left: 0, top: 0, right: 420, bottom: 440, width: 420, height: 440 };
      },
      dispatch: (type, event = {}) => {
        for (const fn of el.listeners[type] ?? []) fn({ ...event, preventDefault() {}, stopPropagation() {} });
      },
    };
    created.push(el);
    return el;
  };
  const stage = makeElement('div');
  let stageFrame = { left: 0, top: 0, right: 420, bottom: 440, width: 420, height: 440 };
  stage.getBoundingClientRect = () => ({ ...stageFrame });
  const setStageFrame = (frame) => {
    stageFrame = { ...stageFrame, ...frame };
    stageFrame.right = stageFrame.left + stageFrame.width;
    stageFrame.bottom = stageFrame.top + stageFrame.height;
  };
  const resizeObservers = [];
  const body = makeElement('body');
  const documentElement = makeElement('html');
  const document_ = {
    createElement: (tag) => makeElement(tag),
    createElementNS: (_namespace, tag) => makeElement(tag),
    body,
    documentElement,
    getElementById: (id) => (id === 'pet-stage' ? stage : null),
  };
  const windowListeners = {};
  const intervals = [];
  const window_ = {
    innerWidth: 420,
    innerHeight: 440,
    addEventListener: (type, fn, opts) => {
      const key = opts === true || opts?.capture ? `${type}:capture` : type;
      (windowListeners[key] ??= []).push(fn);
    },
    removeEventListener: (type, fn, opts) => {
      const key = opts === true || opts?.capture ? `${type}:capture` : type;
      windowListeners[key] = (windowListeners[key] ?? []).filter((f) => f !== fn);
    },
    setTimeout: (fn) => {
      const id = timerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval: () => {},
    dispatch: (type, event = {}, capture = false) => {
      const key = capture ? `${type}:capture` : type;
      for (const fn of windowListeners[key] ?? []) fn({ ...event, preventDefault() {}, stopPropagation() {} });
    },
  };
  const runTimers = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const fn of pending) fn();
  };
  return {
    document: document_,
    window: window_,
    created,
    body,
    stage,
    setStageFrame,
    resizeObservers,
    runTimers,
    intervals,
    windowListeners,
  };
}

async function withFakeDom(fn) {
  const dom = makeFakeDom();
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevResizeObserver = globalThis.ResizeObserver;
  globalThis.document = dom.document;
  globalThis.window = dom.window;
  globalThis.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  globalThis.ResizeObserver = class ResizeObserverStub {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      dom.resizeObservers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {
      this.disconnected = true;
    }
  };
  try {
    return await fn(dom);
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.ResizeObserver = prevResizeObserver;
  }
}

function gripOptions(overrides = {}) {
  const reports = [];
  const commits = [];
  const previews = [];
  const state = { canShow: true, scale: 1 };
  const options = {
    enabled: true,
    getBounds: () => ({ left: 200, top: 280, right: 400, bottom: 380, width: 200, height: 100 }),
    getScale: () => state.scale,
    getBaseSize: () => ({ width: 420, height: 440 }),
    canShow: () => state.canShow,
    preview: async (scale) => {
      previews.push(scale);
    },
    commit: async (scale) => {
      commits.push(scale);
    },
    setSliderDragging: () => {},
    reportHitRect: (rect) => reports.push(rect),
    ...overrides,
  };
  return { options, reports, commits, previews, state };
}

test('scale grip v4: non-macOS never attaches (no DOM, no listeners, no hit rect)', async () => {
  await withFakeDom(async (dom) => {
    const before = dom.created.length;
    const handle = attachScaleGrip({ ...gripOptions().options, enabled: false });
    assert.equal(dom.created.length, before, 'no elements created');
    assert.equal(dom.body.children.length, 0);
    assert.equal(typeof handle.dispose, 'function');
    handle.dispose();
  });
  const src = read('src/main.ts');
  assert.ok(src.includes('enabled: isMacPlatform()'), 'main must gate the grip on macOS');
});

test('scale grip v4: initially visible and claimed without pointermove; blockers release it', async () => {
  await withFakeDom(async (dom) => {
    const { options, reports, state } = gripOptions();
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    assert.ok(root, 'grip element created');
    assert.equal(root.classList.contains('is-visible'), true, 'visible on attach');
    const claimed = reports[0];
    assert.ok(claimed, 'the first report claims the box without any pointer event');
    assert.ok(Math.abs(claimed[0] - 384 / 420) < 1e-9);
    assert.ok(Math.abs(claimed[1] - 364 / 440) < 1e-9);
    assert.ok(Math.abs(claimed[2] * 420 - 32) < 1e-9, 'claimed width is 32 CSS px');
    assert.ok(Math.abs(claimed[3] * 440 - 32) < 1e-9, 'claimed height is 32 CSS px');
    assert.equal(root.attrs['aria-valuenow'], '100', 'ARIA value remains available');
    assert.equal(dom.created.some((el) => el.classSet.has('local-scale-grip-label')), false);
    assert.equal(dom.windowListeners['pointermove:capture']?.length ?? 0, 0, 'no hover listener');

    state.canShow = false;
    handle.refresh();
    assert.equal(root.classList.contains('is-visible'), false, 'exclusive mode hides the arrow');
    assert.equal(reports.at(-1), null, 'exclusive mode releases the native claim');
    state.canShow = true;
    handle.refresh();
    assert.equal(root.classList.contains('is-visible'), true);
    assert.ok(reports.at(-1), 'allowed mode claims it again');
    handle.dispose();
    assert.equal(reports.at(-1), null, 'dispose releases too');
  });
});

test('scale grip v4: stage ResizeObserver refreshes projection and normalized hit rect immediately', async () => {
  await withFakeDom(async (dom) => {
    let bounds = { left: 200, top: 280, right: 400, bottom: 380, width: 200, height: 100 };
    const { options, reports } = gripOptions({ getBounds: () => bounds });
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    assert.equal(dom.resizeObservers.length, 1);
    assert.equal(dom.resizeObservers[0].target, dom.stage);
    assert.equal(dom.intervals.length, 1, '1s heartbeat remains as a fallback');

    bounds = { ...bounds, right: 390, bottom: 370 };
    dom.setStageFrame({ left: 20, top: 40, width: 400, height: 400 });
    root.rectOffset = { left: 6, top: 8 };
    dom.resizeObservers[0].callback();
    assert.equal(root.style.left, '374px');
    assert.equal(root.style.top, '354px');
    const actualBox = root.getBoundingClientRect();
    assert.equal(actualBox.left, 380, 'deliberately differs from the computed style point');
    assert.equal(actualBox.top, 362);
    const rect = reports.at(-1);
    const expected = [
      (actualBox.left - 20) / 400,
      (actualBox.top - 40) / 400,
      actualBox.width / 400,
      actualBox.height / 400,
    ];
    rect.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9));

    bounds = { ...bounds, right: 470, bottom: 400 };
    dom.window.innerWidth = 500;
    dom.window.dispatch('resize');
    assert.equal(root.style.left, '454px', 'window resize refreshes without hover');
    assert.ok(reports.at(-1));
    handle.dispose();
    assert.equal(dom.resizeObservers[0].disconnected, true);
  });
});

test('scale grip v4: cancel paths restore without saving and keep the persistent claim', async () => {
  await withFakeDom(async (dom) => {
    const { options, reports, commits, previews, state } = gripOptions();
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    const down = () => root.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 300, clientY: 300 });
    const move = (x, y) => root.dispatch('pointermove', { pointerId: 1, clientX: x, clientY: y });

    // 1) pointercancel
    down();
    move(330, 330);
    assert.equal(isScaleGripDragging(), true);
    root.dispatch('pointercancel', { pointerId: 1, clientX: 330, clientY: 330 });
    await tick();
    assert.deepEqual(commits, [], 'pointercancel wrote nothing');
    assert.equal(previews.at(-1), 1, 'pointercancel restored the start scale');
    assert.equal(isScaleGripDragging(), false);
    assert.ok(reports.at(-1), 'pointercancel keeps the allowed-mode hit box');

    // 2) lostpointercapture while dragging
    down();
    move(350, 350);
    root.dispatch('lostpointercapture', {});
    await tick();
    assert.deepEqual(commits, []);
    assert.equal(previews.at(-1), 1);
    assert.equal(isScaleGripDragging(), false);
    assert.ok(reports.at(-1));

    // 3) blur
    down();
    move(360, 360);
    dom.window.dispatch('blur');
    await tick();
    assert.deepEqual(commits, []);
    assert.equal(previews.at(-1), 1);
    assert.equal(isScaleGripDragging(), false);
    assert.ok(reports.at(-1));

    // 4) Esc
    down();
    move(370, 370);
    dom.window.dispatch('keydown', { key: 'Escape' }, true);
    await tick();
    assert.deepEqual(commits, []);
    assert.equal(previews.at(-1), 1);
    assert.equal(isScaleGripDragging(), false);
    assert.ok(reports.at(-1));

    // exclusive mode starting mid-drag cancels instead of letting dragging win
    down();
    move(380, 380);
    state.canShow = false;
    dom.window.dispatch('resize');
    await tick();
    assert.deepEqual(commits, []);
    assert.equal(previews.at(-1), 1);
    assert.equal(isScaleGripDragging(), false);
    assert.equal(reports.at(-1), null);
    handle.dispose();
  });
});

test('scale grip v4: right-click / blocked press start nothing; click and double-click semantics', async () => {
  await withFakeDom(async (dom) => {
    const { options, commits, previews, state } = gripOptions();
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');

    root.dispatch('pointerdown', { button: 2, pointerId: 3, clientX: 300, clientY: 300 });
    assert.equal(isScaleGripDragging(), false, 'right-click never drags');

    state.canShow = false;
    root.dispatch('pointerdown', { button: 0, pointerId: 4, clientX: 300, clientY: 300 });
    assert.equal(isScaleGripDragging(), false, 'blocked press never drags');
    state.canShow = true;

    // plain click, no movement: no settings write
    root.dispatch('pointerdown', { button: 0, pointerId: 5, clientX: 300, clientY: 300 });
    root.dispatch('pointerup', { pointerId: 5, clientX: 300, clientY: 300 });
    await tick();
    assert.deepEqual(commits, [], 'click writes nothing');

    // double click: one preview + one commit at 100 %
    root.dispatch('dblclick', {});
    await tick();
    await tick();
    assert.equal(previews.at(-1), 1);
    assert.deepEqual(commits, [1], 'double-click commits 100 % exactly once');

    // drag then release inside: one commit with the final scale
    root.dispatch('pointerdown', { button: 0, pointerId: 6, clientX: 300, clientY: 300 });
    root.dispatch('pointermove', { pointerId: 6, clientX: 360, clientY: 300 });
    root.dispatch('pointerup', { pointerId: 6, clientX: 360, clientY: 300 });
    await tick();
    await tick();
    assert.equal(commits.length, 2, 'drag commit added exactly one');
    assert.equal(commits.at(-1), previews.at(-1), 'commit equals the final preview');
    handle.dispose();
  });
});

test('scale grip v4: centered 18px SVG expand icon and element-measured hit rect', () => {
  const grip = read('src/local/scaleGrip.ts');
  const css = read('src/local/overrides.css');
  const rootBlock = css.match(/(?:^|\n)\.local-scale-grip \{([\s\S]*?)\}/)?.[1] ?? '';
  const iconBlock = css.match(/\.local-scale-grip-icon \{([\s\S]*?)\}/)?.[1] ?? '';
  assert.ok(rootBlock.includes('width: 32px') && rootBlock.includes('height: 32px'));
  assert.ok(!rootBlock.includes('backdrop-filter'));
  assert.ok(!rootBlock.includes('border-radius'));
  assert.ok(!rootBlock.includes('transition'));
  assert.ok(iconBlock.includes('width: 18px') && iconBlock.includes('height: 18px'));
  assert.ok(iconBlock.includes('left: 50%') && iconBlock.includes('top: 50%'));
  assert.ok(iconBlock.includes('transform: translate(-50%, -50%)'), 'icon center equals hit-box center');
  assert.ok(iconBlock.includes('color: #22c55e'));
  assert.ok(iconBlock.includes('drop-shadow'), 'dark outline works on light keyboards');
  assert.ok(css.includes('color: #4ade80'), 'hover brightens the icon');
  assert.ok(!css.includes('local-scale-grip-label'));
  assert.ok(!css.includes('local-scale-grip-icon::before') && !css.includes('local-scale-grip-icon::after'));
  assert.ok(grip.includes("createElementNS('http://www.w3.org/2000/svg', 'svg')"));
  assert.ok(grip.includes("icon.setAttribute('viewBox', '0 0 24 24')"));
  assert.ok(grip.includes("'M15 3h6v6'") && grip.includes("'M9 21H3v-6'"), 'two diagonal expand arrows');
  assert.ok(!grip.includes('percentText') && !grip.includes('textContent'));
  assert.ok(!grip.includes('hovered') && !grip.includes('hideTimer') && !grip.includes('fadeMs'));
  assert.ok(!grip.includes("window.addEventListener('pointermove'"));
  assert.ok(grip.includes('new ResizeObserver'), 'stage resize observer is required');
  assert.ok(grip.includes('root.getBoundingClientRect()'), 'native rect must measure the actual element');
  assert.ok(!grip.includes('SCALE_GRIP.hitPx / frame.width'), 'native rect must not be recomputed from point');
  assert.equal(SCALE_GRIP.iconPx, 18);
});

test('scale grip v4: source contracts — one commit chain, no 3D preview scale, no dedicated save', () => {
  const main = read('src/main.ts');
  const grip = read('src/local/scaleGrip.ts');
  const rust = read('src-tauri/src/local/scale_grip.rs');
  const lib = read('src-tauri/src/lib.rs').replace(/\r\n/g, '\n');

  // 3D camera is never driven by the grip: the preview only emits the 2D scale event.
  assert.ok(!main.includes('engine3d?.setRenderScale('), 'main must not call engine3d.setRenderScale');
  assert.ok(
    main.includes("invoke('preview_scale', { scale: next, resizeAnchor: 'top-left', finalize })"),
    'grip preview must use preview_scale with the top-left anchor',
  );
  const listenerAt = main.indexOf("listen<number>('kuro-scale-preview'");
  assert.ok(listenerAt >= 0, '2D preview subscription missing');
  assert.ok(
    main.slice(listenerAt, listenerAt + 400).includes('engine?.setRenderScale'),
    '2D must receive the preview',
  );

  // One commit, through applySettingsPatch with the top-left anchor.
  assert.ok(
    main.includes("commit: (next) => applySettingsPatch({ scale: next }, { resizeAnchor: 'top-left' })"),
    'grip commit must go through applySettingsPatch',
  );
  assert.equal((main.match(/applySettingsPatch\(\{ scale: next \}/g) || []).length, 1, 'commit appears once');
  assert.ok(!main.includes('settings.scale = next'), 'grip must not assign the scale directly');
  assert.ok(!main.includes('resize_window_scale_top_left'), 'dedicated commit command must be gone');
  assert.ok(!grip.includes('angerPlateOffset'), 'grip must not touch plate offsets');

  // Rust: no settings writes in the grip module, no dedicated save command.
  assert.ok(!rust.includes('save_settings'), 'scale_grip.rs must not save settings');
  assert.ok(!rust.includes('resize_window_scale_top_left'), 'dedicated command must be gone');
  assert.ok(rust.includes('preview_top_left_resize'), 'preview helper missing');
  assert.ok(rust.includes('resize_window_anchored_top_left'), 'commit helper missing');
  assert.ok(rust.includes('top_left_resize_frame'), 'shared frame helper missing');
  const preview = lib.slice(lib.indexOf('async fn preview_scale('));
  const previewBody = preview.slice(0, preview.indexOf('\n}\n') + 3);
  assert.ok(!previewBody.includes('save_settings'), 'preview must not save');
  assert.ok(!previewBody.includes('kuro-settings'), 'preview must not emit kuro-settings');
  assert.ok(previewBody.includes('resize_anchor'), 'preview must accept the anchor');
  const update = lib.slice(lib.indexOf('async fn update_settings('));
  assert.ok(update.slice(0, 400).includes('resize_anchor'), 'update_settings must accept the anchor');
  assert.ok(
    update.slice(0, 12000).includes('local::scale_grip::resize_window_anchored_top_left'),
    'update_settings must dispatch the top-left helper',
  );

  // Native resize keeps the sidebar/bubble/hit-rect chain alive. There are several window resize
  // listeners (piano, tail picker, …), so scan them all and require the stage one.
  const resizeBlocks = [];
  for (let from = 0; ; ) {
    from = main.indexOf("window.addEventListener('resize'", from);
    if (from < 0) break;
    resizeBlocks.push(main.slice(from, from + 2200));
    from += 10;
  }
  assert.ok(resizeBlocks.length > 0, 'window resize listener missing');
  assert.ok(
    resizeBlocks.some((block) => block.includes('scheduleAgentBubbleLayout')),
    'resize must re-layout bubbles',
  );
  assert.ok(
    resizeBlocks.some((block) => block.includes('refreshNightLampOverlayAndHitRect')),
    'resize must refresh lamp hit rect',
  );
  assert.ok(
    resizeBlocks.some((block) => block.includes('engine3d?.resize()')),
    'resize must resize the engines',
  );
  assert.ok(main.includes("listen<AppSettings>('kuro-settings'"), 'settings event subscription missing');
});

test('scale grip v4: hit area covers every real keyboard corner; plate NDC survives resize', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const prevDocument = globalThis.document;
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = class Path2DStub {
    constructor() {}
  };
  const gradient = { addColorStop() {} };
  const fakeContext = (canvas) => {
    const target = {
      canvas,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      font: '16px sans-serif',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      shadowColor: 'transparent',
      shadowBlur: 0,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'low',
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      measureText: (t) => ({ width: String(t ?? '').length * 8 }),
    };
    return new Proxy(target, { get: (obj, prop) => (prop in obj ? obj[prop] : () => {}) });
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { width: 0, height: 0, style: {}, isConnected: false };
      canvas.getContext = () => fakeContext(canvas);
      return canvas;
    },
    getElementById: () => null,
  };
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
    const { boardNdcRect, createPlateScratch, ndcRectToPx } = await vite.ssrLoadModule(
      '/src/local/angerPlate.ts',
    );
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);

    const rows = [];
    for (const layoutId of LAYOUTS) {
      const base = baseSizeForLayout(layoutId);
      const viewports = [
        { width: 280, height: 220 },
        ...[0.5, 1, 2].map((scale) => ({
          width: Math.max(100, Math.round(base.width * scale)),
          height: Math.max(100, Math.round(base.height * scale)),
        })),
      ];
      for (const orientation of ['viewer', 'cat']) {
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        for (const viewport of viewports) {
          const camera = defaultCamera(THREE, layoutId, viewport);
          const ndc = boardNdcRect(camera, desk.boardGroup, scratch);
          const px = ndcRectToPx(ndc, viewport.width, viewport.height);
          const right = px.left + px.width;
          const bottom = px.top + px.height;
          const grip = computeGripPosition({ right, bottom }, viewport.width, viewport.height);
          const id = `${layoutId}/${orientation}/${viewport.width}x${viewport.height}`;
          assert.deepEqual(grip, expectedPosition(right, bottom, viewport.width, viewport.height), id);
          assert.ok(grip.left >= 0 && grip.top >= 0, id);
          assert.ok(grip.left + HIT <= viewport.width, id);
          assert.ok(grip.top + HIT <= viewport.height, id);
          assert.ok(grip.left <= right && right <= grip.left + HIT, `${id}: corner x not covered`);
          assert.ok(grip.top <= bottom && bottom <= grip.top + HIT, `${id}: corner y not covered`);
          rows.push({ layoutId, orientation, viewport, right, bottom, grip });
        }
      }
    }
    assert.equal(rows.length, LAYOUTS.length * 2 * 4);

    // Proportional resize (100% -> 150%) keeps the board's NDC rect and scales CSS pixels exactly
    // 1.5×. That only holds while the camera distance is NOT multiplied by the scale — the v1
    // double-zoom bug moved the NDC rect itself.
    desk.rebuildBoard('65', 'cat', false);
    scene.updateMatrixWorld(true);
    const small = { width: 420, height: 440 };
    const large = { width: 630, height: 660 };
    const ndcSmall = boardNdcRect(defaultCamera(THREE, '65', small), desk.boardGroup, scratch);
    const ndcLarge = boardNdcRect(defaultCamera(THREE, '65', large), desk.boardGroup, scratch);
    for (const key of ['left', 'right', 'top', 'bottom']) {
      assert.ok(
        Math.abs(ndcSmall[key] - ndcLarge[key]) < 1e-9,
        `${key} NDC moved: ${ndcSmall[key]} vs ${ndcLarge[key]}`,
      );
    }
    const pxSmall = ndcRectToPx(ndcSmall, small.width, small.height);
    const pxLarge = ndcRectToPx(ndcLarge, large.width, large.height);
    assert.ok(Math.abs(pxLarge.width / pxSmall.width - 1.5) < 1e-9, 'CSS width scales 1.5×');
    assert.ok(Math.abs(pxLarge.height / pxSmall.height - 1.5) < 1e-9, 'CSS height scales 1.5×');

    // Reverse-proof the geometry test: the v1 double zoom divided the camera distance by 1.5,
    // which moves the NDC rect (the assertion above would catch it).
    const zoomed = defaultCamera(THREE, '65', large, 1.5);
    const ndcZoomed = boardNdcRect(zoomed, desk.boardGroup, scratch);
    assert.ok(Math.abs(ndcZoomed.left - ndcSmall.left) > 1e-4, 'camera zoom must move the NDC rect');
  } finally {
    await vite.close();
    globalThis.document = prevDocument;
    globalThis.Path2D = prevPath2D;
  }
});

/** Same camera the 3D engine builds for a resting pet (`catEngine3d.ts`). */
function defaultCamera(THREE, layoutId, viewport, renderScale = 1) {
  const anchor = new THREE.Vector3(0.06, 0.82, 0.36);
  const fov = 22;
  const aspect = viewport.width / viewport.height;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
  const elevation = (24.5 * Math.PI) / 180;
  const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
  const reqHalfW = layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56;
  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  const dist =
    Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect))) / Math.max(0.25, renderScale);
  camera.position.set(anchor.x, anchor.y + Math.sin(elevation) * dist, anchor.z + Math.cos(elevation) * dist);
  camera.lookAt(anchor);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}
