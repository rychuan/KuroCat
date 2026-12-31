import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HIGH_FIVE,
  createHighFiveStepper,
  highFiveLift,
  highFivePose,
  highFiveTailSwing,
  highFiveTap,
} from '../src/local/highFive.ts';

// The "high five" celebration. The rules for when it starts, how long it lasts and how it lets go
// live in src/local/highFive.ts and are checked here on a simulated clock, in seconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `完工击掌丢了：${what}`;

const DT = 1 / 60;

/** Drives a stepper frame by frame, keeping the clock between calls. */
function driver(stepper) {
  let t = 0;
  let pose = null;
  /** Advances `seconds`; `inputs` may be an object or a function of the time. */
  const advance = (seconds, inputs = {}, each) => {
    const frames = Math.round(seconds / DT);
    for (let i = 0; i < frames; i += 1) {
      t += DT;
      const next = typeof inputs === 'function' ? inputs(t) : inputs;
      pose = stepper.step({ t, dt: DT, typing: false, blocked: false, ...next });
      if (each) each(pose, t);
    }
    return pose;
  };
  return { advance, get pose() { return pose; }, get t() { return t; } };
}

/** A task that starts and finishes after `taskSec`. */
function finishTask(stepper, taskSec, status = 'done', session = 's1', at = 0) {
  stepper.noteAgentEvent({ status: 'working', session }, at);
  stepper.noteAgentEvent({ status, session }, at + taskSec);
}

test('the numbers are the ones the design promised', () => {
  assert.equal(HIGH_FIVE.durationSec, 1.8);
  assert.equal(HIGH_FIVE.cooldownSec, 12);
  assert.equal(HIGH_FIVE.minTaskSec, 3);
  assert.equal(HIGH_FIVE.streakSec, 180);
  assert.equal(HIGH_FIVE.streakGapSec, 8);
  assert.equal(HIGH_FIVE.pauseSec, 1.2);
  assert.equal(HIGH_FIVE.exitSec, 0.18);
  assert.equal(HIGH_FIVE.rollRad, -0.14);
  assert.equal(HIGH_FIVE.blush, 0.55);
  assert.equal(HIGH_FIVE.tailSwings, 2);
  assert.equal(HIGH_FIVE.maxTrackedSessions, 64);
});

test('a task that took real work is celebrated when it finishes', () => {
  const stepper = createHighFiveStepper();
  finishTask(stepper, 40);
  const pose = driver(stepper).advance(0.5);
  assert.ok(pose.active && pose.lift > 0.5, lost('完工 0.5 秒后右爪没有举起来'));
});

test('a task that was too short, failed or was abandoned is not celebrated', () => {
  for (const [taskSec, status, name] of [
    [2.9, 'done', 'too short'],
    [30, 'error', 'failed'],
    [30, 'idle', 'abandoned'],
    [30, 'gone', 'gone'],
  ]) {
    const stepper = createHighFiveStepper();
    finishTask(stepper, taskSec, status);
    const pose = driver(stepper).advance(0.5);
    assert.equal(pose.active, false, `${name}: ${status} after ${taskSec}s should not be celebrated`);
    assert.equal(pose.lift, 0);
  }
  // A "done" with no known start is not a finished task either.
  const orphan = createHighFiveStepper();
  orphan.noteAgentEvent({ status: 'done', session: 'x' }, 0);
  assert.equal(driver(orphan).advance(0.5).active, false);
});

test('exactly three seconds of work is enough, one frame less is not', () => {
  const short = createHighFiveStepper();
  finishTask(short, 2.99);
  assert.equal(driver(short).advance(0.5).active, false);
  const exact = createHighFiveStepper();
  finishTask(exact, 3);
  assert.equal(driver(exact).advance(0.5).active, true);
});

test('two finishes close together celebrate once', () => {
  // Tasks a and b both started when the clock did; a finishes at 30 s, b at 31 s.
  const stepper = createHighFiveStepper();
  stepper.noteAgentEvent({ status: 'working', session: 'a' }, 0);
  stepper.noteAgentEvent({ status: 'working', session: 'b' }, 0);
  const d = driver(stepper);
  // Nothing to celebrate yet.
  assert.equal(d.advance(29.8).active, false);
  stepper.noteAgentEvent({ status: 'done', session: 'a' }, d.t);
  let activeSec = 0;
  const countActive = (pose) => {
    if (pose.active) activeSec += DT;
  };
  assert.equal(d.advance(0.4, {}, countActive).active, true, 'the first finish is celebrated');
  // One second into it the second task finishes.
  stepper.noteAgentEvent({ status: 'done', session: 'b' }, d.t);
  d.advance(12, {}, countActive);
  // With the cooldown the first celebration simply runs its 1.8 s and that is all.
  assert.ok(activeSec < 2.2 && activeSec > 1.6, lost(`两次完工后右爪一共举了 ${activeSec} 秒`));
  // Thirteen seconds after the first finish a third task finishes: celebrated again.
  stepper.noteAgentEvent({ status: 'working', session: 'c' }, 2);
  stepper.noteAgentEvent({ status: 'done', session: 'c' }, d.t);
  assert.ok(d.t >= 42, `the clock should be past the cooldown by now, it is at ${d.t}`);
  assert.equal(d.advance(0.4).active, true, lost('冷却期过后不再庆祝'));
});

test('a typing streak of three minutes, then a short pause, is celebrated once', () => {
  const typing = { typing: true };
  // 179 s of typing, then a pause: nothing.
  const short = driver(createHighFiveStepper());
  short.advance(179, typing);
  assert.equal(short.advance(2).active, false, lost('打字不到 180 秒就庆祝了'));
  // A full streak, then the pause.
  const d = driver(createHighFiveStepper());
  d.advance(180.2, typing);
  assert.equal(d.advance(1.1).active, false, lost('停手不到 1.2 秒就庆祝了'));
  assert.equal(d.advance(0.3).active, true, lost('停手 1.2 秒后没有庆祝'));
  // The streak is spent: staying idle does not celebrate a second time.
  let starts = 0;
  let was = true;
  d.advance(40, {}, (pose) => {
    if (pose.active && !was) starts += 1;
    was = pose.active;
  });
  assert.equal(starts, 0, lost('同一段打字被庆祝了两次'));
});

test('a long pause throws the typing streak away, a short one does not', () => {
  const typing = { typing: true };
  const thrown = driver(createHighFiveStepper());
  thrown.advance(120, typing);
  thrown.advance(9, {});
  thrown.advance(70, typing);
  assert.equal(thrown.advance(1.5).active, false, '189 s with a 9 s pause in the middle is not a streak');
  // ...and a streak with only short pauses in it does celebrate.
  const kept = driver(createHighFiveStepper());
  kept.advance(120, typing);
  kept.advance(5, {});
  kept.advance(61, typing);
  assert.equal(kept.advance(1.5).active, true, lost('一次短停顿不应清零'));
});

test('the paw is up for about 1.8 seconds and never longer', () => {
  const stepper = createHighFiveStepper();
  finishTask(stepper, 30);
  let activeSec = 0;
  let liftAbove = 0;
  driver(stepper).advance(5, {}, (pose) => {
    if (pose.active) activeSec += DT;
    if (pose.lift > 0.01) liftAbove += DT;
  });
  assert.ok(Math.abs(activeSec - HIGH_FIVE.durationSec) < 0.05, `active for ${activeSec}s`);
  assert.ok(liftAbove < HIGH_FIVE.durationSec + HIGH_FIVE.exitSec + 0.1, `the paw was up for ${liftAbove}s`);
});

test('a blocking state brings the paw down within 0.18 seconds', () => {
  for (const name of ['privacyMode', 'asleep', 'typingActive', 'isCross', 'scruff', 'mousing', 'duoPose']) {
    const stepper = createHighFiveStepper();
    finishTask(stepper, 30);
    // Play to u = 0.3, then block. The engine folds every one of these into its `blocked` flag.
    const d = driver(stepper);
    const before = d.advance(HIGH_FIVE.durationSec * 0.3);
    assert.ok(before.lift > 0.9, `${name}: the paw never went up (${before.lift})`);
    // It is over at once, but the paw takes the short drop rather than snapping down.
    const justBlocked = d.advance(DT, { blocked: true });
    assert.equal(justBlocked.active, false, `${name}: still playing while blocked`);
    assert.ok(justBlocked.lift > 0.5, `${name}: the paw snapped down instead of lowering (${justBlocked.lift})`);
    const after = d.advance(HIGH_FIVE.exitSec, { blocked: true });
    assert.ok(after.lift < 0.01, `${name}: after 0.18 s the paw is still at ${after.lift}`);
    // ...and it does not come back when the block lifts.
    assert.equal(d.advance(1).active, false, `${name}: the celebration resumed`);
  }
});

test('a finish that arrives while blocked is dropped, not saved', () => {
  const stepper = createHighFiveStepper();
  finishTask(stepper, 30);
  const d = driver(stepper);
  d.advance(1, { blocked: true });
  assert.equal(d.advance(1).active, false, lost('被挡下的庆祝在之后又冒出来'));
});

test('the paw reaches the screen once, around a third of the way in', () => {
  let peak = 0;
  let peakAt = -1;
  for (let i = 0; i <= 1000; i += 1) {
    const u = i / 1000;
    const tap = highFiveTap(u);
    if (tap > peak) {
      peak = tap;
      peakAt = u;
    }
  }
  assert.ok(peak > 0.99, `the reach peaks at ${peak}`);
  assert.ok(Math.abs(peakAt - 0.35) < 0.01, `the reach peaks at u=${peakAt}`);
  assert.equal(highFiveTap(0), 0);
  assert.equal(highFiveTap(0.5), 0);
  // And the engine is told exactly once, on that frame.
  const stepper = createHighFiveStepper();
  finishTask(stepper, 30);
  let kicks = 0;
  driver(stepper).advance(3, {}, (pose) => {
    if (pose.kick) kicks += 1;
  });
  assert.equal(kicks, 1, lost(`身体回弹触发了 ${kicks} 次`));
});

test('the tail swings exactly twice inside its window', () => {
  // Two full cycles opened on a swing to one side: four crossings inside the window.
  let crossings = 0;
  let prev = 0;
  for (let i = 0; i <= 5000; i += 1) {
    const u = i / 5000;
    const s = Math.sign(highFiveTailSwing(u));
    if (s !== 0 && prev !== 0 && s !== prev) crossings += 1;
    if (s !== 0) prev = s;
  }
  assert.equal(crossings, 4, `the swing crossed zero ${crossings} times`);
  assert.equal(highFiveTailSwing(0.1), 0);
  assert.equal(highFiveTailSwing(0.9), 0);
  let peak = 0;
  for (let i = 0; i <= 2000; i += 1) peak = Math.max(peak, Math.abs(highFiveTailSwing(i / 2000)));
  assert.ok(peak > 0.2 && peak <= HIGH_FIVE.tailSwingRad + 1e-9, `the swing peaked at ${peak}`);
});

test('sessions that never report an end do not pile up', () => {
  // Found in the audit of local/5.3.1-2: a start was remembered for every session that reported
  // one, and a session that never reported an end stayed in the map for the life of the process.
  const stepper = createHighFiveStepper();
  for (let i = 0; i < 200; i += 1) stepper.noteAgentEvent({ status: 'working', session: `s${i}` }, 0);
  assert.equal(stepper.trackedSessions(), HIGH_FIVE.maxTrackedSessions, 'the map grew past its cap');
  // A finished task is dropped from the map as before.
  stepper.noteAgentEvent({ status: 'done', session: 's199' }, 40_000);
  assert.equal(stepper.trackedSessions(), HIGH_FIVE.maxTrackedSessions - 1, 'a finished session was not forgotten');
});

test('the paw lifts with a small overshoot, holds, and settles back', () => {
  assert.equal(highFiveLift(0), 0);
  assert.equal(highFiveLift(1), 0);
  assert.equal(highFiveLift(0.3), 1);
  assert.equal(highFiveLift(0.6), 1);
  assert.ok(Math.max(...Array.from({ length: 200 }, (_, i) => highFiveLift((i / 200) * 0.16))) > 1.05, 'no overshoot on the way up');
  assert.ok(highFiveLift(0.8) < 0.9 && highFiveLift(0.8) > 0.1);
});

test('eyes, blush and head follow the same celebration', () => {
  assert.equal(highFivePose(0.4).arc, 1);
  assert.equal(highFivePose(0.05).arc, 0);
  assert.equal(highFivePose(0.95).arc, 0);
  assert.ok(Math.abs(highFivePose(0.9).blush - HIGH_FIVE.blush) < 1e-9, 'the blush peaks at the end of its ramp');
  const mid = highFivePose(0.4).blush;
  assert.ok(mid > 0 && mid < HIGH_FIVE.blush, `the blush climbs: ${mid} at u = 0.4`);
  assert.equal(highFivePose(0.05).blush, 0);
  assert.equal(highFivePose(0.4).roll, HIGH_FIVE.rollRad);
  const nod = highFivePose(HIGH_FIVE.nodAt).pitch - HIGH_FIVE.pitchRad;
  assert.ok(Math.abs(nod - HIGH_FIVE.nodRad) < 1e-9, `the nod adds ${nod}`);
  assert.ok(highFivePose(0.3).tailLift > 0.9, `the tail is not up yet: ${highFivePose(0.3).tailLift}`);
  assert.ok(highFivePose(0.95).tailLift < 0.05, 'the tail did not come back down');
});

test('the engine computes the celebration once per frame and applies it in the five places', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('highFiveState.step({').length - 1, 1, lost('引擎没有恰好一次击掌计算'));
  assert.ok(code.includes('targetWave = Math.max(targetWave, highFive.lift)'), lost('击掌没有驱动挥爪'));
  assert.match(code, /0\.36 \+ highFive\.tap \* 0\.28/, lost('右爪没有朝镜头前探'));
  assert.equal(code.split('highFive.arc > 0.5').length - 1, 1, lost('没有点亮弯眼'));
  assert.equal(code.split('Math.max(this.blushMat.opacity, highFive.blush)').length - 1, 1, lost('没有点亮腮红'));
  assert.equal(code.split('targetRoll += highFive.roll').length - 1, 1, lost('头部没有配合歪头'));
  assert.equal(code.split('+ highFive.tailLift').length - 1, 1, lost('尾巴没有竖起'));
  assert.equal(code.split('highFive.tailSwing * 0.14').length - 1, 1, lost('尾巴没有摇晃'));
  // The calculation sits in the local marked block it shares with the startle, ahead of the wave's smoothing.
  const marker = engine.indexOf('// LOCAL-FORK: the fork\'s five short reactions');
  const stepInEngine = engine.indexOf('highFiveState.step({');
  const smooth = code.indexOf('this.waveAmt += (targetWave - this.waveAmt)');
  assert.ok(marker >= 0 && stepInEngine > marker && stepInEngine - marker < 2_400, lost('击掌的计算不在本地标记块里'));
  assert.ok(code.indexOf('targetWave = Math.max(targetWave, highFive.lift)') < smooth, lost('击掌在挥爪幅度更新之后才计算，右爪会晚一帧或不动'));
  // The states that refuse it are listed once, in `outranked`, by the engine's own names.
  const listAt = code.indexOf('const outranked =');
  assert.ok(listAt > 0, lost('找不到列出高优先级状态的 outranked'));
  const list = code.slice(listAt, code.indexOf(';', listAt));
  for (const gate of [
    'isNaiwa',
    'this.privacyMode',
    'this.asleep',
    'this.isMousing()',
    'this.desk.isGamepadActive()',
    'this.isCross',
    'scruffWanted',
    'this.treatActive',
    'this.knittingActive',
    'this.teaserWandVisualActive',
    'dizzyActive',
    'boopActive',
    'peekWanted',
    'this.externalRenderHook',
    'this.duoPose',
  ]) {
    assert.ok(list.includes(gate), lost(`门禁里没有 ${gate}`));
  }
  // Typing ends a celebration: it is on the celebration's own line, not in the shared list.
  assert.match(code, /highFiveState\.step\(\{[^\n]*blocked: t - this\.lastKey < 0\.65 \|\| outranked \}\)/, lost('打字不再打断完工击掌'));
});

test('every applied agent event feeds the celebration clock', () => {
  const wiring = read('src/local/companionWiring.ts');
  assert.ok(wiring.includes('if (!drop) highFive.noteAgentEvent(ev, Date.now());'), lost('事件层没有把 Agent 事件报给击掌'));
});
