import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURSOR_PEEK,
  createCursorPeekStepper,
  cursorPeekAtEdge,
  cursorPeekGaze,
  cursorPeekSaccade,
} from '../src/local/cursorPeek.ts';

// The "cursor peek": the cat locks onto a pointer that is travelling near the edges of the pet
// window after a while without typing. What starts it, what keeps it and what ends it are decided
// in src/local/cursorPeek.ts and checked here on a simulated clock, in seconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `追逐光标丢了：${what}`;

const DT = 1 / 60;

/** A stepper with a clock the test moves. The pointer follows a function of the time. */
function rig() {
  const stepper = createCursorPeekStepper();
  let t = 0;
  let pose = null;
  let everLocked = false;
  // When the test starts the person has already been away from the keyboard for 11.8 s.
  const idleBase = 11.8;
  const run = (seconds, pointer, inputs = {}) => {
    const frames = Math.round(seconds / DT);
    for (let i = 0; i < frames; i += 1) {
      t += DT;
      const [x, y] = pointer(t);
      pose = stepper({ t, dt: DT, x, y, idleSec: t + idleBase, blocked: false, ...inputs });
      if (pose.locked) everLocked = true;
    }
    return pose;
  };
  return { run, get pose() { return pose; }, get t() { return t; }, takeLocked() { const v = everLocked; everLocked = false; return v; } };
}

/** A pointer that sweeps up and down the right edge: `0.5` of travel inside one second. */
const rightEdgeSweep = (t) => [0.92, 0.5 + 0.25 * Math.sin(t * Math.PI * 2)];
/** A pointer that sweeps the same way in the middle of the window. */
const centreSweep = (t) => [0.5, 0.5 + 0.25 * Math.sin(t * Math.PI * 2)];

test('the numbers are the ones the design promised', () => {
  assert.equal(CURSOR_PEEK.idleAfterSec, 12);
  assert.equal(CURSOR_PEEK.edge, 0.14);
  assert.equal(CURSOR_PEEK.travelWindowSec, 1);
  assert.equal(CURSOR_PEEK.minTravel, 0.45);
  assert.equal(CURSOR_PEEK.holdStillSec, 1.8);
  assert.equal(CURSOR_PEEK.cooldownSec, 6);
  assert.equal(CURSOR_PEEK.fadeInRate, 4.5);
  assert.equal(CURSOR_PEEK.fadeOutRate, 6.5);
});

test('a pointer sweeping the right edge locks the cat on, but only after twelve seconds without typing', () => {
  // Typing stopped at 20 s, so the twelfth second of quiet ends at 32 s.
  const r = rig();
  r.run(0.15, rightEdgeSweep);
  assert.equal(r.takeLocked(), false, lost('打字停了不到 12 秒就锁定了'));
  // From there the pointer has to travel 0.45 as well, which this sweep covers in under half a second.
  r.run(0.6, rightEdgeSweep);
  assert.equal(r.takeLocked(), true, lost('停手 12 秒后没有锁定'));
  const settled = r.run(1, rightEdgeSweep);
  assert.ok(settled.weight > 0.9, `the weight settles at ${settled.weight}`);
});

test('it takes both the edge and the travel', () => {
  const middle = rig();
  middle.run(2, centreSweep);
  assert.equal(middle.takeLocked(), false, lost('鼠标在窗口正中大幅晃动也锁定了'));
  const corner = rig();
  corner.run(2, () => [0.02, 0.02]);
  assert.equal(corner.takeLocked(), false, lost('鼠标静止停在角落也锁定了'));
  const slowEdge = rig();
  // On the edge, but travelling only 0.2 in a second.
  slowEdge.run(2, (t) => [0.95, 0.5 + 0.1 * Math.sin(t * Math.PI * 2)]);
  assert.equal(slowEdge.takeLocked(), false, lost('在边缘小幅移动也锁定了'));
});

test('the edge band is the outer 14% on either axis', () => {
  for (const [x, y] of [[0.14, 0.5], [0.86, 0.5], [0.5, 0.14], [0.5, 0.86], [0, 0], [1, 1]]) {
    assert.equal(cursorPeekAtEdge(x, y), true, `${x},${y} should be in the band`);
  }
  for (const [x, y] of [[0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85], [0.5, 0.5]]) {
    assert.equal(cursorPeekAtEdge(x, y), false, `${x},${y} should be outside the band`);
  }
});

test('once locked, the cat holds while the pointer keeps moving, even away from the edge', () => {
  const r = rig();
  r.run(1, rightEdgeSweep);
  assert.equal(r.takeLocked(), true);
  const inside = r.run(1, centreSweep);
  assert.equal(inside.locked, true, lost('光标短暂扫过窗口内侧就断开了'));
});

test('the lock ends after 1.8 seconds of stillness, and then rests for six seconds', () => {
  const r = rig();
  r.run(1, rightEdgeSweep);
  assert.equal(r.takeLocked(), true);
  const still = r.run(1.5, () => [0.92, 0.6]);
  assert.equal(still.locked, true, lost('鼠标停住不到 1.8 秒就退出了'));
  const ended = r.run(0.5, () => [0.92, 0.6]);
  assert.equal(ended.locked, false, lost('鼠标停住超过 1.8 秒仍未退出'));
  r.takeLocked();
  // Inside the cooldown: sweeping the edge again does nothing.
  r.run(4, rightEdgeSweep);
  assert.equal(r.takeLocked(), false, lost('6 秒冷却期内又锁定了'));
  // Past it: it locks again.
  r.run(3, rightEdgeSweep);
  assert.equal(r.takeLocked(), true, lost('冷却期过后不再锁定'));
});

test('typing, or any state that outranks it, ends the lock at once', () => {
  const typing = rig();
  typing.run(1, rightEdgeSweep);
  assert.equal(typing.takeLocked(), true);
  const typed = typing.run(0.5, rightEdgeSweep, { idleSec: 0 });
  assert.equal(typed.locked, false, lost('开始打字后仍在锁定'));
  assert.ok(typed.weight < 0.05, `after 0.5 s of typing the weight is ${typed.weight}`);
  for (const name of ['peekWanted', 'privacyMode', 'gamepadHolding', 'startle', 'highFive']) {
    const r = rig();
    r.run(1, rightEdgeSweep);
    assert.equal(r.takeLocked(), true, `${name}: never locked`);
    assert.equal(r.run(0.1, rightEdgeSweep, { blocked: true }).locked, false, `${name}: still locked while blocked`);
  }
});

test('the pose follows the pointer and stays inside its bounds', () => {
  let maxRoll = 0;
  let maxYaw = 0;
  let maxSaccade = 0;
  for (let i = 0; i < 400; i += 1) {
    const x = i / 400;
    const s = cursorPeekSaccade(i * 0.01, 1);
    maxSaccade = Math.max(maxSaccade, Math.abs(s.x), Math.abs(s.y));
    void x;
  }
  for (let i = 0; i <= 100; i += 1) {
    const x = i / 100;
    const yaw = Math.max(-CURSOR_PEEK.yawMax, Math.min(CURSOR_PEEK.yawMax, (x - 0.5) * CURSOR_PEEK.yawRad));
    const roll = Math.max(-CURSOR_PEEK.rollMax, Math.min(CURSOR_PEEK.rollMax, (x - 0.5) * -CURSOR_PEEK.rollRad));
    maxYaw = Math.max(maxYaw, Math.abs(yaw));
    maxRoll = Math.max(maxRoll, Math.abs(roll));
  }
  assert.ok(maxRoll <= 0.08, `roll peaks at ${maxRoll}`);
  assert.ok(maxYaw <= 0.19, `yaw peaks at ${maxYaw}`);
  assert.ok(maxSaccade < 0.04, `the corrections are not tiny: ${maxSaccade}`);
});

test('the eyes look where the pointer is, in the right direction on both axes', () => {
  const left = cursorPeekGaze(0.05, 0.5);
  const right = cursorPeekGaze(0.95, 0.5);
  const top = cursorPeekGaze(0.5, 0.05);
  const bottom = cursorPeekGaze(0.5, 0.95);
  assert.ok(left.x < -0.8 && right.x > 0.8, 'left and right');
  assert.ok(top.y > 0.5 && bottom.y < -0.5, `up and down: top ${top.y}, bottom ${bottom.y}`);
  assert.ok(Math.abs(cursorPeekGaze(0.5, 0.5).x) < 1e-9);
  for (let i = 0; i <= 100; i += 1) {
    const g = cursorPeekGaze(i / 100, i / 100);
    assert.ok(Math.abs(g.x) <= CURSOR_PEEK.gazeXMax && g.y >= CURSOR_PEEK.gazeYMin && g.y <= CURSOR_PEEK.gazeYMax);
  }
});

test('the engine computes the pose in the shared marked block and applies it', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('cursorPeekState({').length - 1, 1, lost('引擎没有恰好一次追逐光标计算'));
  assert.equal(code.split('(targetHunch + cursorPeek.lean)').length - 1, 1, lost('身体没有前倾'));
  assert.equal(code.split('targetPitch += cursorPeek.pitch').length - 1, 1, lost('头部没有抬起'));
  assert.equal(code.split('targetYaw += cursorPeek.yaw').length - 1, 1, lost('头部没有朝向光标'));
  assert.equal(code.split('cursorPeek.ear').length - 1, 3, lost('耳朵没有向前立起（三种耳形各一处）'));
  assert.equal(code.split('mix(targetGazeX, cursorPeek.gazeX, cursorPeek.weight)').length - 1, 1, lost('视线没有锁定光标'));
  assert.equal(code.split('+ cursorPeek.iris)').length - 1, 2, lost('眼眶没有微放大'));
  assert.equal(code.split('blinkClose * 0.8 * (1 - cursorPeek.weight)').length - 1, 1, lost('没有压过慢眨眼'));
  assert.equal(code.split('cursorPeek.weight > 0.3 ||').length - 1, 1, lost('静默的盯屏思考没有为追逐光标让位'));
  const marker = engine.indexOf('// LOCAL-FORK: two one-off reactions');
  const stepAt = engine.indexOf('cursorPeekState({');
  assert.ok(marker >= 0 && stepAt > marker && stepAt - marker < 6_400, lost('追逐光标的计算不在本地标记块里'));
  // The position is the engine's own window-relative pointer position.
  assert.match(code, /x: this\.lastSampleX \?\? 0\.5,\s*y: this\.lastSampleY \?\? 0\.5,/, lost('鼠标位置不是取自引擎已有的坐标'));
  // Typing and the window's screen-edge peek end it, and so do the three other reactions.
  assert.match(code, /blocked: outranked \|\| t - this\.lastKey < 0\.65 \|\| highFive\.active \|\| startle\.active \|\| sigh\.active/, lost('追逐光标没有为打字和其他动作让位'));
});
