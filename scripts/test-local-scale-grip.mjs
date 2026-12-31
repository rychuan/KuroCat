/**
 * Scale grip v6: full-width bezel dragging, native-fallback exclusion, and a 14px minimum band.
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
  computeGripRect,
  createGripSession,
  createLatestPreviewQueue,
  isScaleGripDragging,
  scaleFromDrag,
} = await import('../src/local/scaleGrip.ts');

const LAYOUTS = ['65', '98', '108', 'macbook'];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('scale grip v6: full-width front bezel expands downward without covering more keys', () => {
  const band = { left: 80, top: 390, right: 350, bottom: 399, width: 270, height: 9 };
  assert.deepEqual(computeGripRect(band, 420, 440), { ...band, bottom: 404, height: 14 });
  assert.deepEqual(
    computeGripRect({ left: 10, top: 20, right: 110, bottom: 22, width: 100, height: 2 }, 200, 100),
    { left: 10, top: 20, right: 110, bottom: 34, width: 100, height: 14 },
  );
  assert.equal(SCALE_GRIP.minHitHeightPx, 14);
  assert.deepEqual(
    computeGripRect({ left: 10, top: 90, right: 90, bottom: 94, width: 80, height: 4 }, 100, 100),
    { left: 10, top: 90, right: 90, bottom: 100, width: 80, height: 10 },
    'window bottom clamps expansion instead of pushing the band back into keys',
  );
  assert.deepEqual(
    computeGripRect({ left: -10, top: 420, right: 500, bottom: 450, width: 510, height: 30 }, 420, 440),
    { left: 0, top: 420, right: 420, bottom: 440, width: 420, height: 20 },
  );
  assert.deepEqual(
    computeGripRect({ left: -30, top: -20, right: -10, bottom: -5, width: 20, height: 15 }, 420, 440),
    { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
  );
});

test('scale grip v6: drag uses the window-diagonal projection, 1% steps, 0.20–2.00', () => {
  const { width: bw, height: bh } = baseSizeForLayout('65');
  assert.equal(bw, 420);
  assert.equal(bh, 440);
  assert.deepEqual(baseSizeForLayout('98'), { width: 480, height: 450 });
  assert.deepEqual(baseSizeForLayout('108'), { width: 540, height: 456 });
  assert.deepEqual(baseSizeForLayout('macbook'), { width: 420, height: 440 });
  assert.deepEqual(baseSizeForLayout('alice'), { width: 420, height: 440 });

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

test('scale grip v6: the preview queue is single-flight and keeps only the latest scale', async () => {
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

test('scale grip v6: pointerup awaits the final preview, then commits once', async () => {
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

test('scale grip v6: cancel restores the start scale through previews, never commits', async () => {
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

test('scale grip v6: a click without movement writes nothing', async () => {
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
          const width = (Number.parseFloat(el.style.width) || 0) + (offset.width ?? 0);
          const height = (Number.parseFloat(el.style.height) || 0) + (offset.height ?? 0);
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
  const menus = [];
  const state = { canShow: true, scale: 1 };
  const options = {
    enabled: true,
    getBounds: () => ({ left: 80, top: 390, right: 350, bottom: 399, width: 270, height: 9 }),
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
    openContextMenu: (x, y) => menus.push([x, y]),
    ...overrides,
  };
  return { options, reports, commits, previews, menus, state };
}

async function assertGripMatchesBezel(bezel, viewport, stageFrame) {
  await withFakeDom(async (dom) => {
    dom.window.innerWidth = viewport.width;
    dom.window.innerHeight = viewport.height;
    const frame = stageFrame ?? { left: 0, top: 0, width: viewport.width, height: viewport.height };
    dom.setStageFrame(frame);
    const { options, reports } = gripOptions({ getBounds: () => bezel });
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    const expected = computeGripRect(bezel, viewport.width, viewport.height);
    assert.equal(root.style.left, `${expected.left}px`);
    assert.equal(root.style.top, `${expected.top}px`);
    assert.equal(root.style.width, `${expected.width}px`);
    assert.equal(root.style.height, `${expected.height}px`);
    assert.equal(root.children.length, 0);
    const actual = reports[0];
    const wanted = [
      (expected.left - frame.left) / frame.width,
      (expected.top - frame.top) / frame.height,
      expected.width / frame.width,
      expected.height / frame.height,
    ];
    assert.ok(actual, 'front bezel must be claimed');
    actual.forEach((value, index) => assert.ok(Math.abs(value - wanted[index]) < 1e-9));
    handle.dispose();
  });
}

test('scale grip v6: non-macOS never attaches (no DOM, no listeners, no hit rect)', async () => {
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

test('scale grip v6: initially visible and claimed without pointermove; blockers release it', async () => {
  await withFakeDom(async (dom) => {
    const { options, reports, state } = gripOptions();
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    assert.ok(root, 'grip element created');
    assert.equal(root.classList.contains('is-visible'), true, 'visible on attach');
    const claimed = reports[0];
    assert.ok(claimed, 'the first report claims the box without any pointer event');
    assert.ok(Math.abs(claimed[0] - 80 / 420) < 1e-9);
    assert.ok(Math.abs(claimed[1] - 390 / 440) < 1e-9);
    assert.ok(Math.abs(claimed[2] * 420 - 270) < 1e-9, 'claim spans the whole bezel');
    assert.ok(Math.abs(claimed[3] * 440 - 14) < 1e-9, 'claim meets the minimum height');
    assert.equal(root.style.width, '270px');
    assert.equal(root.style.height, '14px');
    assert.equal(root.attrs['aria-valuenow'], '100', 'ARIA value remains available');
    assert.equal(root.children.length, 0, 'transparent surface has no visible child');
    assert.equal(dom.created.some((el) => el.tag === 'svg'), false);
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

test('scale grip v6: stage ResizeObserver refreshes projection and normalized hit rect immediately', async () => {
  await withFakeDom(async (dom) => {
    let bounds = { left: 80, top: 390, right: 350, bottom: 399, width: 270, height: 9 };
    const { options, reports } = gripOptions({ getBounds: () => bounds });
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');
    assert.equal(dom.resizeObservers.length, 1);
    assert.equal(dom.resizeObservers[0].target, dom.stage);
    assert.equal(dom.intervals.length, 1, '1s heartbeat remains as a fallback');

    bounds = { left: 70, top: 385, right: 345, bottom: 395, width: 275, height: 10 };
    dom.setStageFrame({ left: 20, top: 40, width: 400, height: 400 });
    root.rectOffset = { left: 6, top: 8 };
    dom.resizeObservers[0].callback();
    const styleRect = computeGripRect(bounds, 420, 440);
    assert.equal(root.style.left, '70px');
    assert.equal(root.style.top, '385px');
    assert.equal(root.style.width, '275px');
    assert.equal(root.style.height, '14px');
    const actualBox = root.getBoundingClientRect();
    assert.equal(actualBox.left, styleRect.left + 6, 'deliberately differs from the style rect');
    assert.equal(actualBox.top, styleRect.top + 8);
    const rect = reports.at(-1);
    const expected = [
      (actualBox.left - 20) / 400,
      (actualBox.top - 40) / 400,
      actualBox.width / 400,
      actualBox.height / 400,
    ];
    rect.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9));

    bounds = { left: 100, top: 390, right: 470, bottom: 400, width: 370, height: 10 };
    dom.window.innerWidth = 500;
    dom.window.dispatch('resize');
    assert.equal(root.style.left, '100px', 'window resize refreshes without hover');
    assert.ok(reports.at(-1));
    handle.dispose();
    assert.equal(dom.resizeObservers[0].disconnected, true);
  });
});

test('scale grip v6: cancel paths restore without saving and keep the persistent claim', async () => {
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

test('scale grip v6: right-click / blocked press start nothing; click and double-click semantics', async () => {
  await withFakeDom(async (dom) => {
    const { options, commits, previews, menus, state } = gripOptions();
    const handle = attachScaleGrip(options);
    const root = dom.created.find((el) => el.attrs.role === 'slider');

    root.dispatch('pointerdown', { button: 2, pointerId: 3, clientX: 300, clientY: 300 });
    assert.equal(isScaleGripDragging(), false, 'right-click never drags');

    state.canShow = false;
    root.dispatch('pointerdown', { button: 0, pointerId: 4, clientX: 300, clientY: 300 });
    assert.equal(isScaleGripDragging(), false, 'blocked press never drags');
    state.canShow = true;

    root.dispatch('contextmenu', { clientX: 111, clientY: 222 });
    assert.deepEqual(menus, [[111, 222]], 'right-click reaches the existing settings menu');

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
    assert.equal(isScaleGripDragging(), false, 'the grip is still mid-drag after a double-click reset');

    // A reset the host refuses: nothing is committed, the grip is not left mid-drag, and no
    // rejection is left unhandled (found in the audit of local/5.3.1-2).
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const refused = gripOptions();
      refused.options.preview = async () => {
        throw new Error('resize refused');
      };
      const refusedHandle = attachScaleGrip(refused.options);
      const refusedRoot = dom.created.filter((el) => el.attrs.role === 'slider').at(-1);
      refusedRoot.dispatch('dblclick', {});
      await tick();
      await tick();
      await tick();
      assert.deepEqual(refused.commits, [], 'a refused reset must not commit');
      assert.equal(isScaleGripDragging(), false, 'a refused reset left the grip mid-drag');
      refusedHandle.dispose();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, [], 'a refused reset left an unhandled rejection');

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

test('scale grip v6: transparent bezel surface, real element hit rect, and right-click forwarding', () => {
  const grip = read('src/local/scaleGrip.ts');
  const css = read('src/local/overrides.css');
  const main = read('src/main.ts');
  const rootBlock = css.match(/(?:^|\n)\.local-scale-grip \{([\s\S]*?)\}/)?.[1] ?? '';
  assert.ok(rootBlock.includes('background: transparent'));
  assert.ok(!rootBlock.includes('color:') && !rootBlock.includes('filter:') && !rootBlock.includes('backdrop-filter'));
  assert.ok(!rootBlock.includes('border-radius') && !rootBlock.includes('transition'));
  assert.ok(!css.includes('local-scale-grip-icon') && !css.includes('local-scale-grip-label'));
  assert.ok(!grip.includes('createElementNS') && !grip.includes('textContent') && !grip.includes('innerHTML'));
  assert.ok(!grip.includes('computeGripPosition') && !grip.includes('SCALE_GRIP.hitPx'));
  assert.ok(!grip.includes('gripShouldShow') && !read('src/local/index.ts').includes('gripShouldShow'));
  assert.ok(!grip.includes('hovered') && !grip.includes('hideTimer') && !grip.includes('fadeMs'));
  assert.ok(!grip.includes("window.addEventListener('pointermove'"));
  assert.ok(grip.includes('new ResizeObserver'), 'stage resize observer is required');
  assert.ok(grip.includes('Math.max(0, SCALE_GRIP.minHitHeightPx - bounds.height)'), 'downward expansion is required');
  assert.ok(grip.includes('root.getBoundingClientRect()'), 'native rect must measure the actual element');
  assert.ok(grip.includes('root.addEventListener(\'contextmenu\', onGripContextMenu)'));
  assert.ok(grip.includes('options.openContextMenu(e.clientX, e.clientY)'));
  assert.ok(main.includes('openContextMenu: (x, y) => openContextMenu(x, y)'));
  assert.ok(main.includes('getKeyboardFrontBezelClientBounds'));
  assert.ok(read('src/catEngine.ts').includes('public getKeyboardFrontBezelClientBounds(): DOMRect | null'));
  const engine3d = read('src/catEngine3d.ts');
  const keyboardBounds = read('src/local/keyboardBounds.ts');
  assert.ok(engine3d.includes('public getKeyboardFrontBezelClientBounds(): DOMRect | null'));
  assert.ok(engine3d.includes('projectKeyboardClientBounds(') && engine3d.includes('projectKeyboardFrontBezelClientBounds('));
  assert.ok(keyboardBounds.includes('export function projectKeyboardClientBounds('));
  assert.ok(keyboardBounds.includes('export function projectKeyboardFrontBezelClientBounds('));
  assert.ok(!engine3d.includes('const projectFace ='), 'catEngine3d 还残留前唇投影实现');
});

test('scale grip v6: source contracts — one commit chain, no 3D preview scale, no dedicated save', () => {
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
  const macFallback = lib.slice(lib.indexOf('// macOS unfocused first-click drag'), lib.indexOf('let state_changed', lib.indexOf('// macOS unfocused first-click drag')));
  assert.ok(
    macFallback.includes('|| local::scale_grip::cursor_over(rx, ry)'),
    'macOS native pet-drag fallback must exclude the scale surface',
  );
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
    resizeBlocks.some((block) => block.includes('refreshNightLampOverlayAndHitRect') || block.includes('syncNightLampHitRectToBackend')),
    'resize must refresh lamp hit rect',
  );
  assert.ok(
    resizeBlocks.some((block) => block.includes('engine3d?.resize()')),
    'resize must resize the engines',
  );
  assert.ok(main.includes("listen<AppSettings>('kuro-settings'"), 'settings event subscription missing');
});

test('scale grip v6: 2D and 3D hit rects equal every real front bezel band', async () => {
  const THREE = await import('three');
  const { createServer } = await import('vite');
  const prevDocument = globalThis.document;
  const prevPath2D = globalThis.Path2D;
  const prevDOMRect = globalThis.DOMRect;
  globalThis.Path2D = class Path2DStub {
    constructor() {}
  };
  globalThis.DOMRect = class DOMRectStub {
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x;
      this.y = y;
      this.left = x;
      this.top = y;
      this.width = width;
      this.height = height;
      this.right = x + width;
      this.bottom = y + height;
    }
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
    const { KuroCatEngine3D } = await vite.ssrLoadModule('/src/catEngine3d.ts');
    const { KuroCatEngine } = await vite.ssrLoadModule('/src/catEngine.ts');
    const { boardNdcRect, createPlateScratch } = await vite.ssrLoadModule('/src/local/angerPlate.ts');
    const scene = new THREE.Scene();
    const desk = new KeyboardAndMouse3D(scene);
    const scratch = createPlateScratch(THREE);
    const measurements = [];

    for (const layoutId of LAYOUTS) {
      const base = baseSizeForLayout(layoutId);
      const viewports = [
        { width: 280, height: 220 },
        ...[0.2, 0.35, 0.5, 1, 2].map((scale) => ({
          width: Math.max(100, Math.round(base.width * scale)),
          height: Math.max(100, Math.round(base.height * scale)),
          scale,
        })),
      ];
      for (const orientation of ['viewer', 'cat']) {
        desk.rebuildBoard(layoutId, orientation, false);
        scene.updateMatrixWorld(true);
        for (const viewport of viewports) {
          const camera = defaultCamera(THREE, layoutId, viewport);
          const canvas3d = {
            getBoundingClientRect: () => ({
              left: 0,
              top: 0,
              right: viewport.width,
              bottom: viewport.height,
              width: viewport.width,
              height: viewport.height,
            }),
          };
          const engine3d = Object.assign(Object.create(KuroCatEngine3D.prototype), {
            canvas: canvas3d,
            desk,
            camera,
            tmpV2: new THREE.Vector3(),
          });
          const full3d = engine3d.getKeyboardClientBounds();
          const bezel3d = engine3d.getKeyboardFrontBezelClientBounds();
          assert.ok(bezel3d, `3D ${layoutId}/${orientation}/${viewport.width} missing bezel`);
          assert.ok(bezel3d.width > full3d.width * 0.75, '3D band must span the keyboard width');
          assert.ok(bezel3d.height < full3d.height * 0.65, '3D band must not include the key deck');
          assert.ok(bezel3d.bottom >= full3d.bottom - full3d.height * 0.35, '3D band is the front face');
          let bottomKeyFrontY = -Infinity;
          for (const k of desk.keys.values()) {
            const p = new THREE.Vector3(k.x, desk.boardH + desk.capH, k.z + k.scaleZ * 0.5)
              .applyMatrix4(desk.boardGroup.matrixWorld)
              .project(camera);
            bottomKeyFrontY = Math.max(bottomKeyFrontY, (-p.y * 0.5 + 0.5) * viewport.height);
          }
          const hit3d = computeGripRect(bezel3d, viewport.width, viewport.height);
          assert.ok(bottomKeyFrontY - hit3d.top <= 2, `3D overlaps bottom keys by ${bottomKeyFrontY - hit3d.top}px`);
          assert.equal(hit3d.top, Math.max(0, bezel3d.top), '3D never expands upward into keycaps');
          assert.ok(hit3d.bottom >= bezel3d.bottom && hit3d.height >= bezel3d.height);
          assert.equal(
            hit3d.width,
            Math.max(0, Math.min(bezel3d.right, viewport.width) - Math.max(bezel3d.left, 0)),
            '3D keeps full bezel width',
          );
          await assertGripMatchesBezel(bezel3d, viewport);

          const logical = layoutId === '108'
            ? { x: 290, y: 356, width: 398, height: 96, tilt: 2.4 }
            : layoutId === '98'
              ? { x: 254, y: 355, width: 342, height: 96, tilt: 2.8 }
              : { x: 214, y: 353, width: 266, height: layoutId === 'macbook' ? 88 : 74, tilt: 3.4 };
          const canvas2d = {
            width: viewport.width,
            height: viewport.height,
            clientWidth: viewport.width,
            clientHeight: viewport.height,
            parentElement: { clientWidth: viewport.width, clientHeight: viewport.height },
            getBoundingClientRect: () => ({
              left: 0,
              top: 0,
              right: viewport.width,
              bottom: viewport.height,
              width: viewport.width,
              height: viewport.height,
            }),
          };
          const engine2d = Object.assign(Object.create(KuroCatEngine.prototype), {
            canvas: canvas2d,
            embedded: false,
            renderScale: 1,
            logicalW: base.width,
            logicalH: base.height,
            keyboardLayout: layoutId,
            keyboardOrientation: orientation,
            kbCenterX: logical.x,
            kbCenterY: logical.y,
            kbWidth: logical.width,
            kbHeight: logical.height,
            kbTiltRad: (logical.tilt * Math.PI) / 180,
            kbBounce: 0,
            deskHopY: 0,
            gamepadActive: false,
          });
          const full2d = engine2d.getKeyboardClientBounds();
          const bezel2d = engine2d.getKeyboardFrontBezelClientBounds();
          assert.ok(bezel2d, `2D ${layoutId}/${orientation}/${viewport.width} missing bezel`);
          assert.ok(bezel2d.width > full2d.width * 0.75, '2D band must span the keyboard width');
          assert.ok(bezel2d.height < full2d.height * 0.65, '2D band must not include the key deck');
          assert.ok(bezel2d.bottom >= full2d.bottom - full2d.height * 0.35, '2D band is the front lip');
          const hit2d = computeGripRect(bezel2d, viewport.width, viewport.height);
          assert.equal(hit2d.top, Math.max(0, bezel2d.top), '2D never expands upward into keycaps');
          assert.ok(hit2d.bottom >= bezel2d.bottom && hit2d.height >= bezel2d.height);
          assert.equal(
            hit2d.width,
            Math.max(0, Math.min(bezel2d.right, viewport.width) - Math.max(bezel2d.left, 0)),
            '2D keeps full bezel width',
          );
          await assertGripMatchesBezel(bezel2d, viewport);
          if (layoutId === '65' && orientation === 'viewer' && [0.2, 0.35, 0.5, 1].includes(viewport.scale)) {
            if (viewport.scale === 1) {
              await assertGripMatchesBezel(bezel2d, viewport, {
                left: 20,
                top: 30,
                width: viewport.width - 20,
                height: viewport.height - 30,
              });
            }
            measurements.push({
              layoutId,
              scale: viewport.scale,
              viewport: { width: viewport.width, height: viewport.height },
              bezel2d,
              bezel3d,
              hit2d,
              hit3d,
              bottomKeyFrontY,
              keyOverlap3d: Math.max(0, bottomKeyFrontY - hit3d.top),
              full2d,
              full3d,
            });
          }
        }
      }
    }
    assert.equal(measurements.length, 4);
    console.log('front bezel hits 65@20/35/50/100%', JSON.stringify(measurements));

    desk.rebuildBoard('65', 'cat', false);
    scene.updateMatrixWorld(true);
    const small = { width: 420, height: 440 };
    const large = { width: 630, height: 660 };
    const ndcSmall = boardNdcRect(defaultCamera(THREE, '65', small), desk.boardGroup, scratch);
    const ndcLarge = boardNdcRect(defaultCamera(THREE, '65', large), desk.boardGroup, scratch);
    for (const key of ['left', 'right', 'top', 'bottom']) {
      assert.ok(Math.abs(ndcSmall[key] - ndcLarge[key]) < 1e-9, `${key} NDC moved`);
    }

    const engine2d = Object.assign(Object.create(KuroCatEngine.prototype), { gamepadActive: true });
    assert.equal(engine2d.getKeyboardFrontBezelClientBounds(), null);
    desk.boardGroup.visible = false;
    const engine3d = Object.assign(Object.create(KuroCatEngine3D.prototype), {
      canvas: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 440 }),
      },
      desk,
    });
    assert.equal(engine3d.getKeyboardFrontBezelClientBounds(), null);
  } finally {
    await vite.close();
    globalThis.document = prevDocument;
    globalThis.Path2D = prevPath2D;
    globalThis.DOMRect = prevDOMRect;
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
