import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STARTLE,
  createStartleStepper,
  startleEarFold,
  startleEyeShock,
  startleHeadPitch,
  startlePupilScale,
  startleTailTremor,
} from '../src/local/startle.ts';

// The "startle" reaction. When it starts, how long it lasts and what it looks like are decided in
// src/local/startle.ts and checked here on a clock the test moves by hand, in seconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `惊吓丢了：${what}`;

const DT = 1 / 60;

/** A stepper on a hand-moved clock. `advance` moves the clock and runs one frame. */
function rig() {
  let now = 100;
  const stepper = createStartleStepper(() => now);
  let kicks = 0;
  let pose = stepper.step(DT, false);
  return {
    stepper,
    at: (sec) => {
      now = 100 + sec;
    },
    /** Runs `seconds` of frames, moving the clock with them. */
    advance(seconds, blocked = false, each) {
      const frames = Math.round(seconds / DT);
      for (let i = 0; i < frames; i += 1) {
        now += DT;
        pose = stepper.step(DT, blocked);
        if (pose.kick) kicks += 1;
        if (each) each(pose);
      }
      return pose;
    },
    get kicks() {
      return kicks;
    },
  };
}

test('the numbers are the ones the design promised', () => {
  assert.equal(STARTLE.durationSec, 0.85);
  assert.equal(STARTLE.cooldownSec, 5);
  assert.equal(STARTLE.backspaceCount, 6);
  assert.equal(STARTLE.backspaceWindowSec, 1.2);
  assert.equal(STARTLE.squashKick, -0.72);
  assert.equal(STARTLE.pupilShrink, 0.42);
  assert.equal(STARTLE.handoverSec, 0.25);
});

test('an agent error startles, and takes the place of the angry face exactly once', () => {
  const r = rig();
  assert.equal(r.stepper.request('error'), 'accepted');
  // The companion asks for the angry face right after the event; the startle answers for it once.
  assert.equal(r.stepper.takeErrorHandover(), true, lost('报错的惊吓没有接管生气'));
  assert.equal(r.stepper.takeErrorHandover(), false, 'a second ask would swallow an unrelated angry face');
  r.advance(0.05);
  assert.equal(r.kicks, 1, lost(`身体弹起了 ${r.kicks} 次`));
});

test('an error that nobody asked an angry face for does not swallow a later one', () => {
  // Found in the audit of local/5.3.1-2: while the person types, the companion asks no engine for
  // an angry face, and the 2D engine never does. The handover used to wait forever for one.
  const r = rig();
  r.stepper.request('error');
  r.advance(0.5);
  assert.equal(r.stepper.takeErrorHandover(), false, lost('过了很久的生气表情还被报错那次的惊吓接管'));
  // A new error is handed over again, within its short window.
  r.at(10);
  r.stepper.request('error');
  assert.equal(r.stepper.takeErrorHandover(), true, 'a fresh error takes over the face asked right after it');
});

test('a backspace burst is six presses inside 1.2 seconds, and then starts over', () => {
  const r = rig();
  for (let i = 0; i < 5; i += 1) {
    r.advance(0.1);
    assert.equal(r.stepper.noteBackspace(), 'counting', lost('第 6 次之前就惊吓了'));
  }
  r.advance(0.1);
  assert.equal(r.stepper.noteBackspace(), 'accepted', lost('1.2 秒内第 6 次退格没有惊吓'));
  // The burst is spent: one more press does it not again.
  assert.equal(r.stepper.noteBackspace(), 'counting');
});

test('backspaces spread over more than 1.2 seconds never add up', () => {
  const r = rig();
  for (let i = 0; i < 12; i += 1) {
    assert.equal(r.stepper.noteBackspace(), 'counting');
    r.advance(0.25);
  }
  assert.equal(r.kicks, 0, lost('间隔 0.25 秒的退格也算成了连按'));
});

test('nothing startles twice inside five seconds', () => {
  const r = rig();
  r.stepper.request('error');
  assert.equal(r.stepper.takeErrorHandover(), true);
  r.advance(1.5);
  assert.equal(r.stepper.request('error'), 'cooldown', lost('冷却期内的第二次报错又惊吓了'));
  assert.equal(r.stepper.takeErrorHandover(), false, 'a refused error must not swallow the angry face');
  // After the burst was spent, a fresh one inside the cooldown is refused as well.
  for (let i = 0; i < 6; i += 1) r.stepper.noteBackspace();
  r.advance(0.01);
  assert.equal(r.kicks, 1, lost('冷却期内的退格连按又惊吓了'));
  // Five seconds after the first.
  r.advance(3.6);
  assert.equal(r.stepper.request('error'), 'accepted', lost('冷却期过后不再惊吓'));
});

test('a blocked state refuses the startle, and the angry face is left to the caller', () => {
  for (const name of ['privacyMode', 'scruff', 'treat', 'teaserWand', 'dizzy', 'duoPose', 'naiwa']) {
    const r = rig();
    r.advance(0.05, true);
    assert.equal(r.stepper.request('error'), 'blocked', `${name}: the startle was accepted while blocked`);
    assert.equal(r.stepper.takeErrorHandover(), false, `${name}: a refused error swallowed the angry face`);
    for (let i = 0; i < 6; i += 1) r.stepper.noteBackspace();
    r.advance(0.05, true);
    assert.equal(r.kicks, 0, `${name}: the body sprang while blocked`);
  }
});

test('the startle lasts 0.85 seconds and is over after that', () => {
  const r = rig();
  r.stepper.request('backspace');
  let activeSec = 0;
  r.advance(2, false, (pose) => {
    if (pose.active) activeSec += DT;
  });
  assert.ok(Math.abs(activeSec - STARTLE.durationSec) < 0.03, `active for ${activeSec}s`);
  const end = r.advance(1);
  assert.equal(end.active, false);
  assert.equal(end.earFold, 0);
});

test('the ears flatten fast, stay down, and come back slowly', () => {
  assert.equal(startleEarFold(0), 0);
  assert.ok(startleEarFold(0.06) > 0.7, 'halfway through the fast part the ears are mostly down');
  for (let u = 0.12; u <= 0.45; u += 0.01) assert.equal(startleEarFold(u), 1, `ears are not fully down at u=${u}`);
  assert.ok(startleEarFold(0.7) < 0.7 && startleEarFold(0.7) > 0.4, `the ears come back gradually: ${startleEarFold(0.7)}`);
  assert.ok(startleEarFold(0.9) < 0.1, 'and are nearly back up before the end');
  assert.ok(startleEarFold(0.8) < startleEarFold(0.6), 'coming back is monotone');
  assert.equal(startleEarFold(1), 0);
});

test('the eyes open wide at once and the pupils shrink to 58%, never smaller', () => {
  assert.ok(startleEyeShock(0.05) > 0.8, 'the shock is almost immediate');
  assert.equal(startleEyeShock(0.3), 1);
  assert.ok(Math.abs(startlePupilScale(0.3) - 0.58) < 1e-9);
  let smallest = 1;
  for (let i = 0; i <= 1000; i += 1) smallest = Math.min(smallest, startlePupilScale(i / 1000));
  assert.ok(smallest > 0.5 && smallest < 0.65, `the pupils shrink to ${smallest}`);
  assert.equal(startlePupilScale(1), 1);
});

test('the chin lifts a little and settles, the tail trembles only while shocked', () => {
  assert.ok(Math.abs(startleHeadPitch(0.2) - STARTLE.headRad) < 1e-9);
  assert.equal(startleHeadPitch(1), 0);
  assert.ok(Math.abs(startleHeadPitch(0.7) - STARTLE.headRad / 2) < 0.01, 'halfway back');
  assert.notEqual(startleTailTremor(0.2, 0.17), 0);
  assert.equal(startleTailTremor(0.5, 0.425), 0);
  let peak = 0;
  for (let i = 0; i < 200; i += 1) peak = Math.max(peak, Math.abs(startleTailTremor(0.2, i * 0.001)));
  assert.ok(Math.abs(peak - STARTLE.tailTremor) < 0.005, `the tremor peaks at ${peak}`);
});

test('the engine computes the startle in the shared marked block and applies it', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('startleState.step(dt, outranked)').length - 1, 1, lost('引擎没有恰好一次惊吓计算'));
  assert.ok(code.includes('if (startle.kick) this.sSquash.kick(STARTLE.squashKick);'), lost('身体没有向上弹起'));
  assert.equal(code.split('duoAirplane, startle.earFold').length - 1, 1, lost('耳朵没有压成飞机耳'));
  assert.equal(code.split('startle.eyeShock * 0.08').length - 1, 1, lost('眼眶没有横向放大'));
  assert.equal(code.split('startle.eyeShock * 0.16').length - 1, 1, lost('眼眶没有纵向放大'));
  assert.equal(code.split('* startle.pupil *').length - 1, 1, lost('瞳孔没有缩小'));
  assert.equal(code.split('startle.eyeShock > 0.5').length - 1, 1, lost('惊吓时没有压过常规眨眼'));
  assert.equal(code.split('targetPitch += startle.headPitch').length - 1, 1, lost('头部没有微仰'));
  assert.equal(code.split('pt.x += startle.tailTremor * w').length - 1, 1, lost('尾巴没有颤抖'));
  // Both reactions are computed from the one marked block.
  const marker = engine.indexOf('// LOCAL-FORK: the fork\'s five short reactions');
  const stepAt = engine.indexOf('startleState.step(dt, outranked)');
  assert.ok(marker >= 0 && stepAt > marker && stepAt - marker < 2_800, lost('惊吓的计算不在本地标记块里'));
  // Typing is not among the states that refuse it.
  const block = engine.slice(marker, stepAt);
  assert.ok(!/const outranked =(?:(?!;).)*lastKey/.test(block), lost('打字被算成了拒绝惊吓的状态'));
  assert.match(block, /highFiveState\.step\(\{[^\n]*blocked: t - this\.lastKey < 0\.65 \|\| outranked \}\)/, lost('打字不再打断完工击掌'));
  // The angry face yields to it, and the key handler counts backspaces.
  const cross = code.indexOf('public triggerCrossDemo(): void {');
  const handover = code.indexOf('if (startleState.takeErrorHandover()) {', cross);
  assert.ok(handover >= 0 && handover - cross < 200, lost('报错时的生气没有被惊吓取代'));
  // The early return must still wake the cat: the startle is about to move the body.
  const handoverBlock = code.slice(handover, code.indexOf('return;', handover));
  assert.ok(handoverBlock.includes('this.wake(\'gentle\')'), lost('报错走接管路径时没有唤醒猫'));
  assert.ok(code.includes('if (vk === 0x08) startleState.noteBackspace();'), lost('按键处理没有统计退格'));
});

test('an agent error is reported to the startle from the event layer', () => {
  const wiring = read('src/local/companionWiring.ts');
  assert.ok(wiring.includes("if (!drop && ev.status === 'error') startle.request('error');"), lost('事件层没有把报错报给惊吓'));
});
