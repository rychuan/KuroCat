import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEAD_BOB, createHeadBobStepper } from '../src/local/headBob.ts';

// The "head bob": the cat sways to the music while its headphones are on because of playback.
// When it starts, how it gives way, and what happens the moment the music pauses are decided in
// src/local/headBob.ts and checked here on a simulated clock, in seconds.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `晃脑丢了：${what}`;

const DT = 1 / 60;

/** A stepper that keeps state between calls, the way the engine uses it. */
function rig() {
  const stepper = createHeadBobStepper();
  /** Music through `auto`: playing right now, and the debounced answer agrees. */
  const listening = () => {
    stepper.noteMode(true);
    stepper.noteRaw(true);
    stepper.noteActive(true);
  };
  /** Runs `seconds` of frames and returns the last pose. */
  const advance = (seconds, inputs = {}, each) => {
    let pose = null;
    const frames = Math.round(seconds / DT);
    for (let i = 0; i < frames; i += 1) {
      pose = stepper.step({ dt: DT, typing: false, blocked: false, thinking: false, ...inputs });
      if (each) each(pose);
    }
    return pose;
  };
  return { stepper, listening, advance };
}

test('the numbers are the ones the design promised', () => {
  assert.equal(HEAD_BOB.bpm, 104);
  assert.equal(HEAD_BOB.fadeInRate, 2.8);
  assert.equal(HEAD_BOB.fadeOutRate, 5.5);
  assert.equal(HEAD_BOB.rollRad, 0.075);
  assert.equal(HEAD_BOB.arcOn, 0.55);
  assert.equal(HEAD_BOB.arcOff, 0.45);
  assert.equal(HEAD_BOB.resumeAfterTypingSec, 1.5);
});

test('music through auto brings the sway in softly to full weight', () => {
  const r = rig();
  r.listening();
  const early = r.advance(0.2);
  assert.ok(early.weight > 0.3 && early.weight < 0.8, `after 0.2 s the weight is ${early.weight}`);
  const settled = r.advance(4);
  assert.ok(Math.abs(settled.weight - 1) < 0.01, `after a while the weight is ${settled.weight}`);
});

test('a pause stops the sway at once, long before the headphones come off', () => {
  const r = rig();
  r.listening();
  r.advance(3);
  // The music pauses: the raw signal drops, the debounced answer stays true for six more seconds.
  r.stepper.noteRaw(false);
  const after = r.advance(0.65);
  assert.ok(after.weight < 0.05, lost(`音乐暂停 0.65 秒后还在晃，权重 ${after.weight}`));
  // Still "active": the headphones have not come off, and that alone must not keep the sway going.
  assert.equal(r.advance(2).weight, 0);
  // The music returns inside those six seconds: the sway comes back without a jump.
  r.stepper.noteRaw(true);
  const back = r.advance(0.1);
  assert.ok(back.weight > 0 && back.weight < 0.5, `it fades back in, got ${back.weight}`);
});

test('switching the headphones away from auto stops a sway that is already playing', () => {
  // Found in the audit of local/5.2.9-5: while the mode is not `auto` no playback signal
  // arrives, so without this the sway would keep its last answer and go on until the song ended.
  const r = rig();
  r.listening();
  assert.ok(r.advance(3).weight > 0.95);
  r.stepper.noteMode(false);
  const after = r.advance(0.65);
  assert.ok(after.weight < 0.05, lost(`耳机模式切走 0.65 秒后还在晃，权重 ${after.weight}`));
  assert.equal(after.arc, false);
  // Back on auto, with the music still playing, it returns.
  r.stepper.noteMode(true);
  r.stepper.noteRaw(true);
  r.stepper.noteActive(true);
  assert.ok(r.advance(1).weight > 0.5, lost('切回 auto 模式后没有恢复晃动'));
});

test('the sway needs auto: headphones set to on or off never sway', () => {
  for (const [raw, active, auto, name] of [
    [true, true, false, 'headphones on by hand'],
    [true, false, true, 'not debounced yet'],
    [false, true, true, 'paused'],
  ]) {
    const r = rig();
    r.stepper.noteMode(auto);
    r.stepper.noteRaw(raw);
    r.stepper.noteActive(active);
    assert.equal(r.advance(3).weight, 0, `${name}: the cat swayed`);
  }
});

test('typing pauses the sway, which comes back 1.5 seconds after the last key', () => {
  const r = rig();
  r.listening();
  r.advance(3);
  const typed = r.advance(0.5, { typing: true });
  assert.ok(typed.weight < 0.1, lost(`打字时还在晃，权重 ${typed.weight}`));
  const waiting = r.advance(1.2);
  assert.equal(waiting.weight, 0, lost('停手不到 1.5 秒就又开始晃了'));
  const back = r.advance(0.8);
  assert.ok(back.weight > 0, lost('停手 1.5 秒后没有恢复晃动'));
});

test('any other state that outranks it stops the sway, and so does a thinking agent', () => {
  for (const inputs of [
    { blocked: true },
    { thinking: true },
  ]) {
    const r = rig();
    r.listening();
    r.advance(3);
    const after = r.advance(0.65, inputs);
    assert.ok(after.weight < 0.05, `${JSON.stringify(inputs)}: still swaying at ${after.weight}`);
    assert.equal(after.arc, false, `${JSON.stringify(inputs)}: the eyes stayed closed`);
  }
});

test('the sway stays inside its bounds and its beat is slow', () => {
  const r = rig();
  r.listening();
  let maxRoll = 0;
  let maxPitch = 0;
  let maxYaw = 0;
  let minPitch = 0;
  let last = null;
  let turns = 0;
  r.advance(6, {}, (pose) => {
    maxRoll = Math.max(maxRoll, Math.abs(pose.roll));
    maxPitch = Math.max(maxPitch, pose.pitch);
    minPitch = Math.min(minPitch, pose.pitch);
    maxYaw = Math.max(maxYaw, Math.abs(pose.yaw));
    if (last && Math.sign(pose.roll) !== Math.sign(last.roll)) turns += 1;
    last = pose;
  });
  assert.ok(maxRoll <= 0.08 && maxRoll > 0.06, `roll peaks at ${maxRoll}`);
  assert.ok(minPitch >= 0 && maxPitch <= 0.055 && maxPitch > 0.04, `pitch goes from ${minPitch} to ${maxPitch}`);
  assert.ok(maxYaw <= 0.05, `yaw peaks at ${maxYaw}`);
  // The head swings left and right on the half beat: one full cycle at 104 BPM takes 1.15 s, with
  // two changes of side in it, so about ten in six seconds. A sway twenty times faster would be a tremor.
  assert.ok(turns >= 9 && turns <= 11, `the head changed sides ${turns} times in six seconds`);
});

test('the beat advances only while the sway moves, and never jumps when it returns', () => {
  const r = rig();
  r.listening();
  const beat = (Math.PI * 2 * HEAD_BOB.bpm) / 60;
  const frames = [];
  r.advance(3, {}, (pose) => frames.push(pose));
  r.stepper.noteRaw(false);
  r.advance(1, {}, (pose) => frames.push(pose));
  r.stepper.noteRaw(true);
  r.advance(0.3, {}, (pose) => frames.push(pose));

  let lastMoving = null;
  let restFrames = 0;
  let checked = 0;
  for (const pose of frames) {
    if (pose.weight === 0) {
      restFrames += 1;
      continue;
    }
    if (lastMoving && restFrames === 0) {
      const delta = (pose.phase - lastMoving.phase + Math.PI * 4) % (Math.PI * 4);
      assert.ok(Math.abs(delta - DT * beat) < 1e-6, `the beat moved by ${delta} in one frame, not ${DT * beat}`);
      checked += 1;
    } else if (lastMoving) {
      // Back from a rest: the first step is one frame's worth, not a jump to "now".
      const delta = (pose.phase - lastMoving.phase + Math.PI * 4) % (Math.PI * 4);
      assert.ok(Math.abs(delta - DT * beat) < 1e-6, `coming back the beat jumped by ${delta}`);
      checked += 1;
    }
    restFrames = 0;
    lastMoving = pose;
  }
  assert.ok(checked > 150, `only ${checked} frame steps were checked`);
});

test('the eyes close above 0.55 and open below 0.45, without flickering in between', () => {
  const r = rig();
  r.listening();
  let sawClosed = false;
  let sawOpenAboveOn = false;
  r.advance(4, {}, (pose) => {
    if (pose.arc) sawClosed = true;
    if (pose.weight > HEAD_BOB.arcOn && !pose.arc) sawOpenAboveOn = true;
  });
  assert.ok(sawClosed, 'the eyes never closed in a happy arc');
  assert.equal(sawOpenAboveOn, false, 'the eyes stayed open although the weight was above the closing point');
  // Fading out from full: the eyes stay closed through the band between the two thresholds.
  r.stepper.noteRaw(false);
  let flickered = false;
  let was = true;
  r.advance(1, {}, (pose) => {
    if (pose.arc !== was && pose.weight > HEAD_BOB.arcOff && pose.weight < HEAD_BOB.arcOn) flickered = true;
    was = pose.arc;
  });
  assert.equal(flickered, false, 'the eyes flickered inside the hysteresis band');
});

test('the engine computes the sway in the shared marked block and applies it', () => {
  const engine = read('src/catEngine3d.ts');
  const code = engine.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(code.split('headBobState.step({').length - 1, 1, lost('引擎没有恰好一次晃脑计算'));
  assert.equal(code.split('targetRoll += headBob.roll').length - 1, 1, lost('头部没有左右摇摆'));
  assert.equal(code.split('targetYaw += headBob.yaw').length - 1, 1, lost('头部没有轻微转头'));
  assert.equal(code.split('headBob.ear * 0.5').length - 1, 1, lost('耳朵没有跟随'));
  assert.equal(code.split('headBob.arc ||').length - 1, 1, lost('没有闭眼享受'));
  assert.equal(code.split('Math.sin(headBob.phase * 0.5 + i * 0.5)').length - 1, 1, lost('尾巴没有贴合节拍'));
  const marker = engine.indexOf('// LOCAL-FORK: the fork\'s five short reactions');
  const stepAt = engine.indexOf('headBobState.step({');
  assert.ok(marker >= 0 && stepAt > marker && stepAt - marker < 3_200, lost('晃脑的计算不在本地标记块里'));
  // Typing only pauses it: it is passed on its own, not through the shared list of refusing states.
  assert.match(code, /headBobState\.step\(\{\s*dt,\s*typing: t - this\.lastKey < 0\.65,\s*blocked: outranked \|\| highFive\.active \|\| startle\.active \|\| sigh\.active \|\| cursorPeek\.locked,\s*thinking: this\.agentThinking,?\s*\}\)/, lost('晃脑没有为击掌、惊吓、叹气或追逐光标让位'));
  // The sway is computed after those two, so it reads their state of this very frame.
  const bobAt = code.indexOf('headBobState.step({');
  assert.ok(code.indexOf('sighState.step({') < bobAt && code.indexOf('cursorPeekState({') < bobAt, lost('晃脑在叹气和追逐光标之前计算，读到的是上一帧的状态'));
  // The idle ponder yields to the sway.
  assert.match(code, /headBob\.weight > 0\.3 \|\|/, lost('静默的盯屏思考没有为晃脑让位'));
});

test('the media wiring passes both signals to the sway', () => {
  const wiring = read('src/local/mediaWiring.ts');
  assert.equal(wiring.split('headBob.noteRaw(').length - 1, 2, lost('原始播放信号没有透传给晃脑（事件与启动拉取各一次）'));
  assert.equal(wiring.split('headBob.noteActive(').length - 1, 1, lost('去抖后的状态没有透传给晃脑'));
  // The mode comes from the setting itself, not from "the headphones should be on": that is
  // also true when the mode is simply `on`.
  assert.ok(wiring.includes("options.getMode() === 'auto'"), lost('晃脑没有直接读取耳机模式'));
  assert.ok(wiring.includes('setInterval(() => headBob.noteMode(isAuto()), 1_000)'), lost('耳机模式切换后没有重新读取'));
  assert.ok(wiring.includes('clearInterval(modeWatch)'), lost('模式检查的定时器没有随监听一起清理'));
  assert.ok(read('src/main.ts').includes("getMode: () => settings.headphoneMode ?? 'off',"), lost('main.ts 没有把耳机模式告诉媒体监听'));
});
