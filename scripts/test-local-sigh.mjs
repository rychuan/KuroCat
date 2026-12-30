import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIGH, createSighStepper, sighLid, sighSlump } from '../src/local/sigh.ts';

// The "sigh": the cat lets its breath out when a long, brisk stretch of typing ends. What earns
// it, when it starts and how it gives way are decided in src/local/sigh.ts and checked here on a
// simulated clock, in seconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `叹气丢了：${what}`;

const DT = 1 / 60;

/** A stepper with a clock the test moves: `keys` presses keys at a rate, `advance` runs frames. */
function rig() {
  const stepper = createSighStepper();
  let t = 0;
  let kicks = 0;
  let pose = stepper.step({ t, dt: DT, typing: false, blocked: false, celebrationDue: false });
  return {
    stepper,
    /** Types for `seconds` at `perSec` keys a second. */
    type(seconds, perSec) {
      const keys = Math.round(seconds * perSec);
      const from = t;
      for (let i = 1; i <= keys; i += 1) {
        t = from + (i / keys) * seconds;
        stepper.noteKey(t);
        pose = stepper.step({ t, dt: DT, typing: true, blocked: false, celebrationDue: false });
      }
      return keys;
    },
    /** Runs `seconds` of frames without typing. */
    quiet(seconds, inputs = {}, each) {
      const frames = Math.round(seconds / DT);
      for (let i = 0; i < frames; i += 1) {
        t += DT;
        pose = stepper.step({ t, dt: DT, typing: false, blocked: false, celebrationDue: false, ...inputs });
        if (pose.active) kicks += 1;
        if (each) each(pose);
      }
      return pose;
    },
    /** How many frames the sigh was active; reading it resets the count. */
    takeActive() {
      const n = kicks;
      kicks = 0;
      return n * DT;
    },
  };
}

const BRISK = 3;

test('the numbers are the ones the design promised', () => {
  assert.equal(SIGH.durationSec, 3.2);
  assert.equal(SIGH.slumpEndSec, 0.85);
  assert.equal(SIGH.slumpHoldEndSec, 2.35);
  assert.equal(SIGH.cooldownSec, 45);
  assert.equal(SIGH.minActiveSec, 30);
  assert.equal(SIGH.minKeys, 60);
  assert.equal(SIGH.gapSec, 2.5);
  assert.equal(SIGH.pauseSec, 0.9);
  assert.equal(SIGH.celebrationWaitSec, 1.3);
  assert.equal(SIGH.exitSec, 0.25);
  assert.equal(SIGH.squash, 0.08);
  assert.equal(SIGH.lid, 0.68);
});

test('half a minute of brisk typing, then a pause of 0.9 seconds, is a sigh', () => {
  const r = rig();
  r.type(31, BRISK);
  const before = r.quiet(0.85);
  assert.equal(before.active, false, lost('停手不到 0.9 秒就叹气了'));
  const after = r.quiet(0.1);
  assert.equal(after.active, true, lost('停手 0.9 秒后没有叹气'));
  assert.ok(after.squash > 0, 'the body starts sinking');
});

test('too short a stretch, or too few keys, earns no sigh', () => {
  const short = rig();
  short.type(29, BRISK);
  assert.equal(short.quiet(2).active, false, lost('打字不到 30 秒就叹气了'));
  // Long enough in time (well over 30 s), so only the number of keys can refuse it.
  const slow = rig();
  const keys = slow.type(34, 0.6);
  assert.ok(keys >= 15 && keys < 60, `the slow stretch should be well under 60 keys, got ${keys}`);
  assert.equal(slow.quiet(2).active, false, lost('慢悠悠地敲了几下也叹气了'));
  // The boundary is the time from the first key to the last one. The pause that follows is not
  // typing, so it does not count towards it (tightened in the audit of local/5.2.9-6).
  for (const [span, expected, name] of [[29.9, false, '29.9'], [30, true, '30.0']]) {
    const stepper = createSighStepper();
    let t = 0;
    for (let i = 0; i < 60; i += 1) {
      t = (i / 59) * span;
      stepper.noteKey(t);
    }
    let sighed = false;
    for (let i = 0; i < 120; i += 1) {
      t += DT;
      if (stepper.step({ t, dt: DT, typing: false, blocked: false, celebrationDue: false }).active) sighed = true;
    }
    assert.equal(sighed, expected, lost(`按键跨度 ${name} 秒${expected ? '没有' : '却'}叹气了`));
  }
});

test('a pause longer than a gap splits the stretch, and an old stretch is not sighed later', () => {
  const r = rig();
  r.type(15, BRISK);
  r.quiet(2.6);
  r.type(15, BRISK);
  assert.equal(r.quiet(3).active, false, lost('中间断档的两段打字被拼成了一段'));
  // A stretch that could not be sighed when the person stopped is dropped, not sighed a minute later.
  const late = rig();
  late.type(30, BRISK);
  late.quiet(2, { blocked: true });
  assert.equal(late.quiet(3).active, false, lost('过时的打字段在之后又叹了一次气'));
});

test('typing that resumes right after a judged pause is a new stretch in its own right', () => {
  // Found in the audit of local/5.2.9-6: once a stretch had been judged, typing resumed inside
  // one gap left the next stretch without a start time, and no later stretch ever earned a sigh.
  const r = rig();
  r.type(31, BRISK);
  // A pause long enough to be judged, but refused: the celebration takes this one.
  r.quiet(1.2, { celebrationDue: true });
  r.type(31, BRISK);
  assert.equal(r.quiet(1).active, true, lost('紧接着继续打的那一段永远不能叹气'));
});

test('when the celebration a pause was owed to is dropped, the pause is sighed after all', () => {
  // Found in the audit of local/5.3.1-2: the sigh was judged at 0.9 s and gave way to a
  // celebration that is only decided at 1.2 s. When that was dropped (say, the pointer crossed the
  // window), neither played.
  const dropped = rig();
  dropped.type(31, BRISK);
  assert.equal(dropped.quiet(1, { celebrationDue: true }).active, false, 'the sigh did not wait for the celebration');
  // The celebration does not play: the streak is spent and nothing is blocking.
  assert.equal(dropped.quiet(0.4).active, true, lost('击掌被丢弃后，这次停手既不击掌也不叹气'));
  // When the celebration does play, the sigh stays out of its way.
  const played = rig();
  played.type(31, BRISK);
  played.quiet(1, { celebrationDue: true });
  played.quiet(1, { blocked: true });
  let sighed = false;
  played.quiet(4, {}, (pose) => {
    if (pose.active) sighed = true;
  });
  assert.equal(sighed, false, lost('击掌播放时叹气也跟着播放了'));
});

test('nothing is sighed twice inside 45 seconds', () => {
  const r = rig();
  r.type(31, BRISK);
  assert.ok(r.quiet(5).active === false, 'the first sigh has run its course');
  r.type(31, BRISK);
  assert.equal(r.quiet(2).active, false, lost('45 秒冷却期内又叹气了'));
  r.quiet(20);
  r.type(31, BRISK);
  assert.equal(r.quiet(1).active, true, lost('冷却期过后不再叹气'));
});

test('a stretch that will be celebrated is left to the celebration', () => {
  const r = rig();
  r.type(31, BRISK);
  assert.equal(r.quiet(1, { celebrationDue: true }).active, false, lost('该击掌的那一次停手叹了气'));
});

test('a new key, privacy mode or any other outranking state sits the cat back up within 0.25 seconds', () => {
  for (const [inputs, name] of [
    [{ typing: true }, 'a new key'],
    [{ blocked: true }, 'privacyMode'],
  ]) {
    const r = rig();
    r.type(31, BRISK);
    r.quiet(1.6);
    const mid = r.quiet(0.9);
    assert.equal(mid.active, true, `${name}: the sigh never started`);
    assert.ok(mid.squash > 0.07, `${name}: the body never sank (${mid.squash})`);
    const just = r.quiet(DT, inputs);
    assert.equal(just.active, false, `${name}: still sighing`);
    assert.ok(just.squash > 0.05, `${name}: the body snapped back up instead of easing (${just.squash})`);
    const after = r.quiet(SIGH.exitSec, inputs);
    assert.ok(after.squash < 0.002, `${name}: after 0.25 s the body is still sunk by ${after.squash}`);
    let resumed = false;
    r.quiet(3, {}, (pose) => {
      if (pose.active) resumed = true;
    });
    assert.equal(resumed, false, `${name}: the sigh resumed`);
  }
});

test('the slump sinks in, holds for 1.5 seconds with a faint breath, and comes back up slowly', () => {
  assert.equal(sighSlump(0), 0);
  assert.ok(sighSlump(0.4) > 0.7, 'sinking is quick at first');
  for (let s = SIGH.slumpEndSec; s < SIGH.slumpHoldEndSec; s += 0.01) {
    const v = sighSlump(s);
    assert.ok(v >= 0.94 && v <= 1.06, `the slump does not hold at ${s}s: ${v}`);
  }
  assert.ok(sighSlump(1.0) !== sighSlump(1.5), 'there is a faint breath during the hold');
  assert.ok(sighSlump(2.6) < 0.9 && sighSlump(2.6) > 0.2, 'the way back up is slow');
  assert.equal(sighSlump(SIGH.durationSec), 0);
  let most = 0;
  for (let i = 0; i <= 3200; i += 1) most = Math.max(most, SIGH.squash * sighSlump(i / 1000));
  assert.ok(most <= 0.085 && most > 0.08, `the body sinks by ${most}`);
});

test('the eyes close to a slit and open again before the cat sits up', () => {
  assert.equal(sighLid(0), 0);
  assert.ok(Math.abs(sighLid(0.4) - SIGH.lid) < 1e-9, 'held at a slit');
  let peak = 0;
  for (let i = 0; i <= 1000; i += 1) peak = Math.max(peak, sighLid(i / 1000));
  assert.ok(Math.abs(peak - SIGH.lid) < 1e-9, `the lids peak at ${peak}`);
  assert.ok(sighLid(0.7) > 0 && sighLid(0.7) < SIGH.lid, 'opening on the way');
  assert.equal(sighLid(0.92), 0);
  // The eyes are open again while the body is still coming back up.
  assert.ok(sighSlump(0.92 * SIGH.durationSec) > 0.1, 'the body is not up yet at u = 0.92');
});

test('the engine computes the sigh in the shared marked block and applies it', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('sighState.step({').length - 1, 1, lost('引擎没有恰好一次叹气计算'));
  assert.equal(code.split('this.sSquash.step(targetSquash + sigh.squash, dt)').length - 1, 1, lost('身体没有下塌'));
  assert.equal(code.split('targetPitch += sigh.pitch').length - 1, 1, lost('头部没有前倾'));
  assert.equal(code.split('sigh.lid,').length - 1, 1, lost('眼睛没有半闭'));
  assert.equal(code.split('targetGazeY += sigh.gazeY').length - 1, 1, lost('视线没有垂落'));
  assert.equal(code.split('* ponder.swayDamp * sigh.tailDamp').length - 1, 1, lost('尾巴没有贴平'));
  assert.ok(code.includes('sighState.noteKey(this.elapsed);'), lost('按键处理没有统计击键'));
  const marker = engine.indexOf('// LOCAL-FORK: the fork\'s five short reactions');
  const stepAt = engine.indexOf('sighState.step({');
  assert.ok(marker >= 0 && stepAt > marker && stepAt - marker < 2_800, lost('叹气的计算不在本地标记块里'));
  // Typing and the two reactions end it, and a stretch that will be celebrated is handed over.
  assert.match(code, /blocked: outranked \|\| t - this\.lastKey < 0\.65 \|\| highFive\.active \|\| startle\.active,\s*celebrationDue: highFiveState\.streakSeconds\(\) >= HIGH_FIVE\.streakSec/, lost('叹气没有为打字、击掌和惊吓让位'));
});
