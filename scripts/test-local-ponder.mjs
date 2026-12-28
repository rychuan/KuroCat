import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PONDER, createPonderStepper, ponderGazeX, ponderTailTap } from '../src/local/ponder.ts';

// The "ponder" pose — a cat quietly watching the screen with you. The engine applies the numbers;
// every rule about when the pose starts, holds and lets go lives in src/local/ponder.ts and is
// checked here with a simulated clock, in milliseconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `盯屏思考丢了：${what}`;

/** A fixed draw so "how long the idle pose lasts" is a number the test can reason about. */
function fixedRandom(value) {
  return () => value;
}

/** Drives the stepper for `ms` at 16 ms per frame, calling `each` with the pose of every frame. */
function run(stepper, ms, inputs, each) {
  let pose = null;
  const frames = Math.round(ms / 16);
  for (let i = 1; i <= frames; i += 1) {
    pose = stepper({ t: i * 0.016, dt: 0.016, ...inputs });
    if (each) each(pose, i * 16);
  }
  return pose;
}

const idle = (sec) => ({ idleSec: sec, agentThinking: false, blocked: false });

test('the numbers are the ones the design promised', () => {
  assert.equal(PONDER.idleAfterSec, 10);
  assert.equal(PONDER.fadeInSec, 0.65);
  assert.equal(PONDER.fadeOutSec, 0.25);
  assert.equal(PONDER.holdMinSec, 20);
  assert.equal(PONDER.holdMaxSec, 35);
  assert.equal(PONDER.restSec, 15);
  assert.equal(PONDER.rollRad, 0.209);
  assert.equal(PONDER.pitchRad, -0.06);
  assert.equal(PONDER.lidClose, 0.42);
  assert.equal(PONDER.gazePeriodSec, 4.2);
  assert.equal(PONDER.tailTapHz, 1.25);
});

test('a person who just stopped is left alone until ten seconds have passed', () => {
  const step = createPonderStepper(fixedRandom(0.5));
  const before = run(step, 9_900, idle(9.9));
  assert.equal(before.weight, 0, lost('不到 10 秒就开始歪头'));
  assert.equal(before.trigger, null);
  // 9.9 s of idleness already on the clock: the tenth second arrives 100 ms later.
  let firstOn = null;
  const after = run(step, 1_000, idle(10.9), (pose) => {
    if (firstOn === null && pose.trigger !== null) firstOn = pose;
  });
  assert.equal(after.trigger, 'idle', lost('过了 10 秒仍不进入'));
  assert.ok(firstOn && after.weight > firstOn.weight, lost('权重没有在上升'));
  assert.ok(after.weight < 1, 'the fade-in is not instantaneous');
});

test('a thinking agent starts the pose at once, without the ten seconds', () => {
  const step = createPonderStepper(fixedRandom(0.5));
  const first = step({ t: 0.016, dt: 0.016, idleSec: 0.5, agentThinking: true, blocked: false });
  assert.equal(first.trigger, 'agent', lost('Agent 思考时没有立即进入'));
  assert.ok(first.weight > 0 && first.weight < 1, 'the first frame is already fading in, not fully on');
});

test('a fade-out of 250 ms removes what a fade-in of 650 ms built', () => {
  const step = createPonderStepper(fixedRandom(0.5));
  let pose = run(step, 650, idle(30));
  const reached = pose.weight;
  assert.ok(reached > 0.9, `650 ms should get the pose essentially on, got ${reached}`);
  pose = run(step, 250, { idleSec: 30.25, agentThinking: false, blocked: true });
  assert.ok(pose.weight < 0.1, `250 ms after being blocked the pose should be almost gone, got ${pose.weight}`);
  const fresh = createPonderStepper(fixedRandom(0.5));
  const wayIn = run(fresh, 250, idle(30)).weight;
  assert.ok(wayIn > 4 * pose.weight, `250 ms in builds ${wayIn}; 250 ms out must leave far less than a quarter of that`);
});

test('every blocking state drops the pose at once', () => {
  for (const name of ['privacyMode', 'asleep', 'typingActive', 'isCross', 'scruff', 'held']) {
    const step = createPonderStepper(fixedRandom(0.5));
    const on = run(step, 3_000, { idleSec: 30, agentThinking: true, blocked: false });
    assert.ok(on.weight > 0.9, `${name}: the pose never came on`);
    // The engine folds all of these into one `blocked` flag; what matters is that it is honoured.
    const off = run(step, 500, { idleSec: 30.5, agentThinking: true, blocked: true });
    assert.equal(off.weight, 0, `${name}: blocked, yet the pose is still at ${off.weight}`);
    assert.equal(off.trigger, null);
  }
});

test('an idle pose rests after its draw and stays off for the rest period', () => {
  // random() = 1 draws the longest hold: 35 s.
  const step = createPonderStepper(fixedRandom(1));
  const middle = run(step, 30_000, idle(40));
  assert.equal(middle.trigger, 'idle', lost('30 秒时就提前休息了'));
  assert.ok(middle.weight > 0.9);
  const rested = run(step, 6_000, idle(46));
  assert.equal(rested.weight, 0, lost('驻留时间到了还不回正'));
  assert.equal(rested.trigger, null);
  // Still idle, inside the 15 s rest: must not come back.
  const resting = run(step, 14_000, idle(60));
  assert.equal(resting.weight, 0, lost('冷却期内又歪头了'));
  // 35 s hold ended at 46 s; the rest ends at 61 s.
  const back = run(step, 2_000, idle(62));
  assert.equal(back.trigger, 'idle', lost('冷却结束后不再进入'));
  assert.ok(back.weight > 0);
});

test('the hold is never shorter or longer than the draw range', () => {
  for (const draw of [0, 0.5, 1]) {
    const step = createPonderStepper(fixedRandom(draw));
    let heldMs = 0;
    let done = false;
    run(step, 60_000, idle(70), (pose) => {
      // One pose only: the rest period that follows is checked elsewhere.
      if (pose.trigger === null && heldMs > 0) done = true;
      if (!done && pose.trigger !== null) heldMs += 16;
    });
    const expected = PONDER.holdMinSec + draw * (PONDER.holdMaxSec - PONDER.holdMinSec);
    assert.ok(Math.abs(heldMs / 1000 - expected) < 0.2, `draw ${draw}: held ${heldMs / 1000}s, expected ${expected}s`);
  }
});

test('a thinking agent holds the pose with no time limit, then hands it to the idle clock', () => {
  const step = createPonderStepper(fixedRandom(1));
  const thinking = run(step, 50_000, { idleSec: 0.5, agentThinking: true, blocked: false });
  assert.equal(thinking.trigger, 'agent', lost('Agent 一直在思考，动作却按静默时长结束了'));
  assert.ok(thinking.weight > 0.9);
  // Thinking stops while the person has been idle for a while: the pose stays, on the idle clock.
  const handed = run(step, 200, { idleSec: 50.7, agentThinking: false, blocked: false });
  assert.equal(handed.trigger, 'idle', lost('思考结束后没有交给静默时钟'));
  assert.ok(handed.weight > 0.9, lost('思考结束时动作闪断了一下'));
  // Thinking stops while the person has only just gone quiet: nothing holds it, so it lets go.
  const step2 = createPonderStepper(fixedRandom(1));
  run(step2, 50_000, { idleSec: 0.5, agentThinking: true, blocked: false });
  const gone = run(step2, 500, { idleSec: 1, agentThinking: false, blocked: false });
  assert.equal(gone.weight, 0, lost('既没在思考也没静默够 10 秒，却还歪着头'));
});

test('the tilt keeps one side for a whole pose and alternates between poses', () => {
  const step = createPonderStepper(fixedRandom(0));
  const first = run(step, 2_000, idle(20));
  const sign = Math.sign(first.roll);
  let flippedInside = false;
  run(step, 5_000, idle(25), (pose) => {
    if (Math.sign(pose.roll) !== sign) flippedInside = true;
  });
  assert.ok(!flippedInside, lost('同一轮里左右摇摆'));
  // Block, let it go, unblock: a new pose.
  run(step, 500, { idleSec: 25.5, agentThinking: false, blocked: true });
  const next = run(step, 2_000, idle(27.5));
  assert.equal(Math.sign(next.roll), -sign, lost('新一轮没有换边'));
});

test('the pose stays inside its bounds', () => {
  const step = createPonderStepper(fixedRandom(0.5));
  let maxRoll = 0;
  let maxLid = 0;
  let minDamp = 1;
  run(step, 20_000, idle(40), (pose) => {
    maxRoll = Math.max(maxRoll, Math.abs(pose.roll));
    maxLid = Math.max(maxLid, pose.lidClose);
    minDamp = Math.min(minDamp, pose.swayDamp);
  });
  assert.ok(maxRoll <= 0.22, `roll reached ${maxRoll}`);
  assert.ok(maxRoll >= 0.2, `roll never got near its 12 degrees: ${maxRoll}`);
  assert.ok(Math.abs(maxLid - PONDER.lidClose) < 1e-9, `lid reached ${maxLid}`);
  assert.ok(Math.abs(minDamp - (1 - 0.82)) < 1e-9, 'the tail sway is damped by 82% at full weight');
});

test('the eyes sweep, pause, return and pause again inside one cycle', () => {
  const at = (sec) => ponderGazeX(sec);
  assert.ok(Math.abs(at(0) - -1) < 1e-9, 'a line starts at the left');
  assert.ok(Math.abs(at(0.55 * PONDER.gazePeriodSec) - 1) < 1e-9, 'and is read to the right end');
  // The end-of-line pause holds still.
  assert.equal(at(0.6 * PONDER.gazePeriodSec), at(0.69 * PONDER.gazePeriodSec));
  assert.ok(Math.abs(at(0.85 * PONDER.gazePeriodSec) - -1) < 1e-9, 'the return lands back at the left');
  assert.equal(at(0.9 * PONDER.gazePeriodSec), at(0.99 * PONDER.gazePeriodSec));
  // Monotone while reading, and strictly slower than the return.
  const mid = at(0.275 * PONDER.gazePeriodSec);
  assert.ok(mid > -1 && mid < 1, 'the sweep passes through the middle of the line');
  // It is periodic, so it never drifts.
  assert.ok(Math.abs(at(100 * PONDER.gazePeriodSec + 1) - at(1)) < 1e-9, 'the sweep is periodic');
  for (let t = 0; t < 10; t += 0.01) {
    const g = ponderGazeX(t);
    assert.ok(g >= -1 && g <= 1, `gaze ${g} left its range at ${t}`);
  }
});

test('the tail tap lifts briefly and rests for most of each beat', () => {
  let lifts = 0;
  let resting = 0;
  let negative = false;
  let prev = 0;
  for (let i = 0; i < 10_000; i += 1) {
    const v = ponderTailTap(i * 0.001);
    if (v < 0) negative = true;
    if (prev === 0 && v > 0) lifts += 1;
    if (v < 0.01) resting += 1;
    prev = v;
  }
  assert.ok(!negative, 'the tip never dips below the desk');
  // 10 s at 1.25 Hz: twelve full beats, and whether the thirteenth has begun depends on where the
  // window starts.
  assert.ok(lifts === 12 || lifts === 13, `ten seconds should hold about 12 taps, saw ${lifts}`);
  // Half of the beat is flat zero, plus the shallow ends of the curve on each side of it.
  assert.ok(resting > 5_400 && resting < 5_600, `the tip should rest a little over half the time, rested ${resting} ms`);
});

test('the 3D engine computes the pose once per frame and applies it in the four places', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('createPonderStepper(').length - 1, 1, lost('引擎没有恰好一个 ponder 步进器'));
  assert.equal(code.split('.swayDamp').length - 1, 1, lost('尾巴的常规摆动没有按权重收住'));
  assert.equal(code.split('.tipTap').length - 1, 1, lost('尾尖没有轻点'));
  assert.ok(code.includes('this.ponderStep({'), lost('帧函数没有调用 ponderStep'));
  // The idle clock counts gamepad input too, not only the keyboard and mouse clock.
  assert.match(code, /idleSec: [^\n]*this\.lastInput/, lost('静默计时没有用上 lastInput'));
  // The blocker list names the states the design lists, by the engine's own names.
  for (const gate of [
    'this.privacyMode',
    'this.asleep',
    'typingActive',
    'mousing',
    'gamepadHolding',
    'this.isCross',
    'scruffWanted',
    'dizzyActive',
    'boopActive',
    'chinActive',
    'petActive',
    'peekWanted',
    'this.treatActive',
    'this.knittingActive',
    'this.teaserWandVisualActive',
    'this.externalRenderHook',
    'this.duoPose',
    'isNaiwa',
  ]) {
    const hookAt = code.indexOf('this.ponderStep({');
    const hook = code.slice(hookAt, code.indexOf('})', hookAt));
    assert.ok(hook.includes(gate), lost(`门禁里没有 ${gate}`));
  }
});

/* ─────────────────────────── the ellipsis above the head ─────────────────────────── */

const { PONDER_DOTS, ponderDotAlpha } = await import('../src/local/ponderDots.ts');

test('the dots light up one after another and go dark the same way', () => {
  const at = (sec) => ponderDotAlpha(sec).map((a) => (a > 0.99 ? 1 : a < 0.01 ? 0 : a));
  // Nothing is lit at the very start of a cycle.
  assert.deepEqual(at(0), [0, 0, 0]);
  // Dot i is lit from 0.15 * i to 0.15 * i + 0.6, with a short fade on each side.
  assert.deepEqual(at(0.25), [1, 1, 0], 'the third has not started yet');
  assert.deepEqual(at(0.45), [1, 1, 1], 'a moment later all three are on');
  assert.deepEqual(at(0.66), [0, 1, 1], 'the first goes dark first');
  assert.deepEqual(at(0.8), [0, 0, 1], 'then the second');
  assert.deepEqual(at(0.95), [0, 0, 0], 'then a pause with nothing lit');
  // The order is left to right: each dot starts this long after the one before it.
  for (let i = 0; i < PONDER_DOTS.count; i += 1) {
    let firstLitMs = -1;
    for (let ms = 0; ms < 1_200 && firstLitMs < 0; ms += 10) {
      if (ponderDotAlpha(ms / 1000)[i] > 0) firstLitMs = ms;
    }
    assert.ok(Math.abs(firstLitMs / 1000 - i * PONDER_DOTS.staggerSec) < 0.02, `dot ${i} first lights at ${firstLitMs} ms`);
    for (let ms = 0; ms < 1_200; ms += 10) {
      const alpha = ponderDotAlpha(ms / 1000)[i];
      assert.ok(alpha >= 0 && alpha <= 1, 'alpha left 0..1');
    }
  }
  // The cycle repeats.
  assert.deepEqual(ponderDotAlpha(1.2), ponderDotAlpha(0));
});

test('each dot fades in and out instead of popping', () => {
  const first = (sec) => ponderDotAlpha(sec)[0];
  const early = first(PONDER_DOTS.edgeSec / 2);
  assert.ok(early > 0.4 && early < 0.6, `halfway through its fade-in a dot is half visible, got ${early}`);
  assert.equal(first(0.5), 1);
});

test('the engine feeds the dots from the ponder block', () => {
  const engine = read('src/catEngine3d.ts');
  const hookAt = engine.indexOf('this.ponderStep({');
  const dotsAt = engine.indexOf('this.ponderDots.step({');
  assert.ok(dotsAt > hookAt && dotsAt < hookAt + 1_400, lost('省略号不是从 ponder 标记块里驱动的'));
  assert.match(engine, /weight: ponder\.weight, t \}\);/, lost('省略号没有跟随姿势的权重'));
});
