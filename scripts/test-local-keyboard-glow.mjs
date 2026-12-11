import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  KEYBOARD_GLOW,
  GLOW_ART,
  arcHeight,
  arcsForKey,
  burstNow,
  createGlowState,
  energyStep,
  gainPerSec,
  glowColor,
  glowControl,
  glowTintMix,
  keyboardGlowEnabled,
  labelQuadSize,
  noteKeyEnergy,
  popupTint,
  levelFor,
  requestForcedGlowBurst,
  resetGlowState,
  setForcedGlowLevel,
  setGlowTraceSink,
  shouldSuppress,
  stepGlowState,
  takeForcedGlowBurst,
} from '../src/local/keyboardGlow.ts';

/**
 * The keyboard glow's four beats, pinned without a browser: the module's pure layer is plain
 * arithmetic, so the numbers here are the same numbers the engine runs every frame.
 *
 * v14 retune: the climb is now `one keystroke's impulse + a sustained gain driven by the measured
 * rate`, instead of a ramp that only started biting above 4 cps behind a 5 cps gate. The reach-time
 * table below is the point of the change and is printed on every run.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const FRAME = 1 / 60;

/** Run the pure pipeline for `seconds` while `cps` keys per second are being typed. */
function typeFor(state, startSec, seconds, cps, opts = {}) {
  let now = startSec;
  const frames = Math.round(seconds / FRAME);
  let level = 0;
  for (let i = 0; i < frames; i += 1) {
    now += FRAME;
    state.lastKeySec = now; // still typing
    const frame = stepGlowState(state, now, cps, FRAME, { privacyMode: false, ...opts });
    level = frame.level;
  }
  return { now, level };
}

/**
 * Realistic typing: one keystroke every `1 / cps` seconds, fed through `noteKeyEnergy` exactly as
 * the mount does, with the engine's one-second window count handed to `stepGlowState`.
 *
 * `warm: false` models the episode starting with the very first key (the mount is created on that
 * key, so the idle gap is measured from there); `warm: true` models a hand that was already typing
 * before the effect came up, which is what the second key of a real burst always looks like.
 */
function simulateTyping(cps, seconds, { warm = false, seedState = null } = {}) {
  const state = seedState ?? createGlowState(0);
  state.lastKeySec = warm ? -100 : 0;
  const strokes = [];
  const reached = new Map();
  const levelAt = [];
  const gap = 1 / cps;
  let now = 0;
  let nextKey = gap;
  const frames = Math.round(seconds / FRAME);
  for (let i = 0; i < frames; i += 1) {
    now += FRAME;
    while (nextKey <= now + 1e-9) {
      noteKeyEnergy(state, nextKey);
      strokes.push(nextKey);
      nextKey += gap;
    }
    while (strokes.length > 0 && now - strokes[0] >= 1) strokes.shift();
    const frame = stepGlowState(state, now, strokes.length, FRAME, { privacyMode: false });
    levelAt.push([now, frame.level]);
    if (frame.level > 0 && !reached.has(frame.level)) reached.set(frame.level, now);
  }
  return { reached, levelAt, state, now };
}

test('the level thresholds sit where the brief put them', () => {
  assert.deepEqual([...KEYBOARD_GLOW.up], [0.1, 0.32, 0.8]);
  assert.deepEqual([...KEYBOARD_GLOW.down], [0.07, 0.25, 0.7]);
  // Rising from nothing, with a real typing burst behind it.
  assert.equal(levelFor(0.09, 0, 99, 10), 0);
  assert.equal(levelFor(0.1, 0, 99, 10), 1);
  assert.equal(levelFor(0.31, 1, 99, 10), 1);
  assert.equal(levelFor(0.32, 1, 99, 10), 2);
  assert.equal(levelFor(0.79, 2, 99, 10), 2);
  assert.equal(levelFor(0.8, 2, 99, 10), 3);
});

test('levels fall on lower thresholds than they rise on, so nothing strobes', () => {
  // L1 -> 0 only below 0.07, not below 0.10.
  assert.equal(levelFor(0.09, 1, 99, 10), 1);
  assert.equal(levelFor(0.06, 1, 99, 10), 0);
  // L2 -> 1 only below 0.25, not below 0.32.
  assert.equal(levelFor(0.30, 2, 99, 10), 2);
  assert.equal(levelFor(0.24, 2, 99, 10), 1);
  // L3 -> 2 only below 0.70, not below 0.80.
  assert.equal(levelFor(0.75, 3, 99, 10), 3);
  assert.equal(levelFor(0.69, 3, 99, 10), 2);
  // Exactly on the exit threshold still holds the level.
  assert.equal(levelFor(0.25, 2, 99, 10), 2);
});

test('a level is held for the minimum dwell before it can change again', () => {
  // Energy is already MAX-worthy, but the cat has only been at L1 for 0.1 s.
  assert.equal(levelFor(0.79, 1, 0.1, 10), 1);
  assert.equal(levelFor(0.79, 1, KEYBOARD_GLOW.dwellSec, 10), 2);
  assert.equal(KEYBOARD_GLOW.dwellSec, 0.22);
});

test('the ladder is climbed one beat at a time, never L1 straight to MAX', () => {
  // Energy is above every threshold and the dwell has expired: still only one step.
  assert.equal(levelFor(1, 0, 99, 12), 1);
  assert.equal(levelFor(1, 1, 99, 12), 2);
  assert.equal(levelFor(1, 2, 99, 12), 3);
});

test('one keystroke is exactly L1; a climb past it needs a measured rate', () => {
  // A single key is worth `up[0]`, so a lone tap lights one keycap for a beat.
  assert.equal(KEYBOARD_GLOW.keyImpulse, KEYBOARD_GLOW.up[0]);
  assert.equal(levelFor(0.7, 0, 99, 1), 1, 'slow typing cannot jump to MAX from nothing');
  assert.equal(levelFor(0.7, 1, 99, 1), 1, 'and it cannot leave L1 either');
  assert.equal(levelFor(0.7, 1, 99, KEYBOARD_GLOW.gateCps), 2);
});

test('energy rises with the measured rate, holds a beat, then bleeds off at the stated rate', () => {
  // The sustained climb is gainBase + gainCps·rate/cpsRef.
  assert.ok(Math.abs(gainPerSec(0) - KEYBOARD_GLOW.gainBase) < 1e-9);
  assert.ok(Math.abs(gainPerSec(8) - (KEYBOARD_GLOW.gainBase + KEYBOARD_GLOW.gainCps)) < 1e-9);
  const full = energyStep(0, 10, 0, 0.5);
  assert.ok(Math.abs(full - gainPerSec(10) * 0.5) < 1e-9);
  // Below the gate nothing accrues on its own.
  assert.equal(energyStep(0.2, 2.9, 0, 0.5), 0.2);
  // Within the quiet window after the last key, still nothing decays.
  assert.equal(energyStep(0.8, 0, KEYBOARD_GLOW.idleGraceSec, 0.5), 0.8);
  // Past it, decayPerSec.
  assert.ok(
    Math.abs(
      energyStep(0.8, 0, KEYBOARD_GLOW.idleGraceSec + 0.01, 1) - (0.8 - KEYBOARD_GLOW.decayPerSec),
    ) < 1e-9,
  );
  assert.equal(KEYBOARD_GLOW.decayPerSec, 0.42);
  assert.equal(KEYBOARD_GLOW.idleGraceSec, 0.7);
  // And it clamps at both ends.
  assert.equal(energyStep(1, 10, 0, 1), 1);
  assert.equal(energyStep(0.01, 0, 5, 1), 0);
});

test('one keystroke banks the impulse and its gap becomes the instant rate', () => {
  const state = createGlowState(0);
  state.lastKeySec = 0;
  noteKeyEnergy(state, 0.2);
  assert.equal(state.energy, KEYBOARD_GLOW.keyImpulse);
  assert.ok(Math.abs(state.keyRate - 5) < 1e-9, `keyRate ${state.keyRate}`);
  assert.equal(state.lastKeySec, 0.2);
  // A real pause means the hand stopped: the instant rate resets instead of going stale-fast.
  noteKeyEnergy(state, 1.5);
  assert.equal(state.keyRate, 0);
  assert.ok(Math.abs(state.energy - 2 * KEYBOARD_GLOW.keyImpulse) < 1e-9);
});

test('arcs start at L1, sparsely, and get denser and longer as the level climbs', () => {
  assert.equal(arcsForKey(0, 0), 0, 'no arcs at rest');
  // L1: some keys spark, not all.
  assert.equal(arcsForKey(1, 0), 1);
  assert.equal(arcsForKey(1, 0.99), 0);
  assert.ok(KEYBOARD_GLOW.arcChanceLevel1 > 0.25 && KEYBOARD_GLOW.arcChanceLevel1 < 0.75);
  // L2: every key; L3: two per key.
  assert.equal(arcsForKey(2, 0.99), 1);
  assert.equal(arcsForKey(3, 0.99), 2);
  // Longer as it climbs, and the pool can hold an L3 pair.
  assert.ok(arcHeight(1) < arcHeight(2) && arcHeight(2) < arcHeight(3));
  assert.ok(KEYBOARD_GLOW.maxArcs >= 2 * (arcsForKey(3, 0)));
});

test('the reach times hit the brief at 3 / 6 / 10 / 14 cps', () => {
  const want = {
    3: { limit: [0.6, 2.0, Infinity] },
    6: { limit: [0.3, 1.0, 2.5] },
    10: { limit: [0.2, 0.6, 1.2] },
    14: { limit: [0.2, 0.6, 1.2] },
  };
  const rows = [];
  for (const cps of [3, 6, 10, 14]) {
    for (const warm of [false, true]) {
      const { reached, levelAt } = simulateTyping(cps, 6, { warm });
      const t = (lvl) => (reached.has(lvl) ? reached.get(lvl) : null);
      rows.push(
        `${String(cps).padStart(2)} cps ${warm ? 'warm' : 'cold'}  ` +
          `L1=${(t(1) ?? NaN).toFixed(3)}s  L2=${(t(2) ?? NaN).toFixed(3)}s  L3=${(t(3) ?? NaN).toFixed(3)}s`,
      );
      // The ladder is always walked in order, one beat at a time.
      const order = [];
      for (const [, lvl] of levelAt) if (order[order.length - 1] !== lvl) order.push(lvl);
      assert.deepEqual(order.slice(0, 4), [0, 1, 2, 3], `${cps} cps ${warm ? 'warm' : 'cold'}: ${order}`);
      const limits = want[cps].limit;
      for (const [i, lvl] of [1, 2, 3].entries()) {
        const got = t(lvl);
        if (!Number.isFinite(limits[i])) continue;
        assert.ok(got !== null, `${cps} cps never reached L${lvl}`);
        assert.ok(
          got <= limits[i],
          `${cps} cps ${warm ? 'warm' : 'cold'} reached L${lvl} at ${got.toFixed(3)}s, budget ${limits[i]}s`,
        );
      }
    }
  }
  // Printed on every run: this is the number the report quotes.
  console.log('\n  keyboard glow — seconds from cold to each level, uniform typing\n    ' + rows.join('\n    ') + '\n');
});

test('a slow hunt-and-peck never climbs past L1, and a real burst still can', () => {
  // 2 cps for four seconds: the impulses pile up but the gate keeps the level at L1.
  const slow = simulateTyping(2, 4);
  assert.ok(slow.state.energy > 0.5, 'energy does build up');
  const levels = new Set(slow.levelAt.map(([, l]) => l));
  assert.ok(!levels.has(2) && !levels.has(3), `2 cps reached ${[...levels]}`);
  // Ten seconds of silence puts it all the way out.
  let now = slow.now;
  for (let i = 0; i < 60 * 10; i += 1) {
    now += FRAME;
    stepGlowState(slow.state, now, 0, FRAME, { privacyMode: false });
  }
  assert.equal(slow.state.energy, 0);
  assert.equal(slow.state.level, 0);
});

test('極限突破 fires once per MAX episode, after the hold, and then cools down', () => {
  const { state, now: typedAt } = simulateTyping(10, 3);
  assert.equal(state.level, 3, 'MAX is up');

  let now = typedAt;
  state.maxHoldSec = 0;
  state.burstFired = false;
  state.cooldownUntilSec = 0;
  let fired = 0;
  let elapsedInMax = 0;
  for (let i = 0; i < 60 * 3; i += 1) {
    now += FRAME;
    noteKeyEnergy(state, now);
    elapsedInMax += FRAME;
    const frame = stepGlowState(state, now, 10, FRAME, { privacyMode: false });
    if (frame.burst) fired += 1;
    if (elapsedInMax < KEYBOARD_GLOW.burstHoldSec && frame.burst) {
      assert.fail('極限突破 fired before MAX had held long enough');
    }
  }
  assert.equal(fired, 1, 'one 極限突破 per MAX episode, not one per frame');
  assert.equal(KEYBOARD_GLOW.burstHoldSec, 1.0);

  // Same episode, still holding MAX: the cooldown keeps it from firing again. (Two seconds only —
  // the cooldown is 10 s now, and the re-earn case below has to land inside it.)
  const before = fired;
  for (let i = 0; i < 60 * 2; i += 1) {
    now += FRAME;
    noteKeyEnergy(state, now);
    if (stepGlowState(state, now, 10, FRAME, { privacyMode: false }).burst) fired += 1;
  }
  assert.equal(fired, before, 'still one');

  // Drop out of MAX, then earn it again inside the cooldown: still nothing.
  state.lastKeySec = now;
  stepGlowState(state, now, 0, FRAME, { privacyMode: false });
  state.energy = 0;
  state.level = 0;
  state.levelSec = 0;
  const reHeld = [];
  for (let i = 0; i < 60 * 2; i += 1) {
    now += FRAME;
    noteKeyEnergy(state, now);
    reHeld.push(stepGlowState(state, now, 12, FRAME, { privacyMode: false }).burst);
  }
  assert.equal(reHeld.filter(Boolean).length, 0, 'the 10 s cooldown holds across episodes');
  assert.equal(KEYBOARD_GLOW.burstCooldownSec, 10);

  // Past the cooldown, a fresh MAX episode fires again.
  now += KEYBOARD_GLOW.burstCooldownSec;
  state.energy = 0;
  state.level = 0;
  state.levelSec = 0;
  state.lastKeySec = now;
  let late = 0;
  for (let i = 0; i < 60 * 5; i += 1) {
    now += FRAME;
    noteKeyEnergy(state, now);
    if (stepGlowState(state, now, 12, FRAME, { privacyMode: false }).burst) late += 1;
  }
  assert.equal(late, 1, 'one more after the cooldown ran out');
});

test('burstNow resets the episode counters when MAX drops', () => {
  const state = createGlowState(0);
  state.level = 3;
  state.maxHoldSec = KEYBOARD_GLOW.burstHoldSec;
  assert.equal(burstNow(state, 5, FRAME), true);
  assert.equal(state.burstFired, true);
  state.level = 2;
  assert.equal(burstNow(state, 6, FRAME), false);
  assert.equal(state.maxHoldSec, 0);
  assert.equal(state.burstFired, false);
  assert.equal(state.cooldownUntilSec, 5 + KEYBOARD_GLOW.burstCooldownSec);
});

test('privacy mode kills the glow in the same frame, with no fade', () => {
  assert.equal(shouldSuppress(true), true);
  assert.equal(shouldSuppress(false), false);
  assert.equal(shouldSuppress(false, false), true, 'the settings switch is the same answer');
  assert.equal(shouldSuppress(true, true), true);

  const state = createGlowState(0);
  let now = 0;
  for (let i = 0; i < 120; i += 1) {
    now += FRAME;
    noteKeyEnergy(state, now);
    stepGlowState(state, now, 10, FRAME, { privacyMode: false });
  }
  assert.ok(state.energy > 0.5);
  const frame = stepGlowState(state, now, 10, FRAME, { privacyMode: true });
  assert.equal(frame.level, 0);
  assert.equal(frame.burst, false);
  assert.equal(state.energy, 0, 'nothing left to fade out');
  assert.equal(state.level, 0);
  // The cooldown is not refunded by hiding.
  resetGlowState(state, now);
  assert.equal(state.energy, 0);
  assert.equal(state.keyRate, 0, 'the instant rate is forgotten too, or the first key back is stale');
});

test('the colours run cyan -> violet -> near-white', () => {
  assert.equal(glowColor(0), 0, 'no tint at rest');
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map((l) => glowColor(l));
  assert.equal(c1, 0x63e6ff);
  assert.equal(c2, 0x9d6bff);
  assert.equal(c3, 0xf2e9ff);
  const channels = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const [, , b1] = channels(c1);
  const [r2, , b2] = channels(c2);
  const [r3, g3, b3] = channels(c3);
  assert.ok(b1 > r2, 'L1 is blue-dominant, L2 leans violet');
  assert.ok(r2 > 0x63 && b2 > 0x80, 'L2 sits between cyan and white');
  assert.ok(r3 > c0 && g3 > 0xc0 && b3 > 0xe0, 'MAX is the whitest of the three');
  // Out of range still answers something sane.
  assert.equal(glowColor(-1), 0);
  assert.equal(glowColor(9), c3);
  // The key tint bites harder as the level climbs.
  assert.ok(glowTintMix(0) === 0 && glowTintMix(1) < glowTintMix(2) && glowTintMix(2) < glowTintMix(3));
});

test('the floating key label is tinted, but only at L2 and up, and only lightly', () => {
  assert.equal(popupTint(0), 0xffffff, 'no tint at rest');
  assert.equal(popupTint(1), 0xffffff, 'L1 leaves the label alone');
  const l2 = popupTint(2);
  const l3 = popupTint(3);
  const channels = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  // Still a pale card: every channel stays bright enough for the dark type on top.
  for (const v of [l2, l3]) {
    for (const c of channels(v)) assert.ok(c > 0xc0, `channel ${c.toString(16)} is too dark for the label`);
  }
  // And it does lean towards the level colour.
  const [, , b2] = channels(l2);
  const [r3] = channels(l3);
  assert.ok(b2 > r3, 'L2 stays cyan-leaning while MAX goes violet');
});

test('the effect keeps its caps and lifetimes in one constant table', () => {
  assert.equal(KEYBOARD_GLOW.maxKeyLights, 3);
  assert.equal(KEYBOARD_GLOW.maxArcs, 4);
  assert.equal(KEYBOARD_GLOW.arcVariants, 3);
  assert.equal(KEYBOARD_GLOW.arcLifeMinSec, 0.12, 'arcs live 120-200 ms');
  assert.equal(KEYBOARD_GLOW.arcLifeMaxSec, 0.2);
  assert.equal(KEYBOARD_GLOW.burstHoldSec, 1.0);
  assert.equal(KEYBOARD_GLOW.gateCps, 3);
});

test('the glow defaults on and the setting can still say off', () => {
  assert.equal(keyboardGlowEnabled(), true, 'default on');
  const config = read('src-tauri/src/config.rs');
  assert.match(config, /fn default_keyboard_glow\(\) -> bool \{\s*true\s*\}/);
  assert.match(config, /#\[serde\(default = "default_keyboard_glow"\)\]\s*pub keyboard_glow: bool/);
  assert.match(config, /keyboard_glow: default_keyboard_glow\(\)/);
});

test('the panels live in our strings module, not in locales/', () => {
  const strings = read('src/local/strings.ts');
  for (const label of [
    'LV.1',
    'LV.2',
    'LV.3 MAX!',
    'バチバチッ!!',
    'ゴゴゴッ!',
    'キィィィン!!',
    '極・限界突破!!',
  ]) {
    assert.ok(strings.includes(label), `src/local/strings.ts 里没有 ${label}`);
  }
  assert.match(strings, /export function keyboardGlowLabels\(/);
  assert.match(strings, /'zh-CN': \{\s*lv1:/, 'the table is keyed by locale');
  for (const rel of [
    'locales/zh-CN.json',
    'locales/en-US.json',
    'locales/ja-JP.json',
  ]) {
    const catalog = read(rel);
    assert.ok(!catalog.includes('キィイン'), `${rel} 不该有发光文案`);
  }
});

test('the keyboard tint is separate from the shared hitColor accent', () => {
  const keyboard = read('src/keyboard3d.ts');
  assert.match(keyboard, /private readonly glowTint = new THREE\.Color/);
  assert.match(keyboard, /public setGlowTint\(hex: number, mix: number\): void/);
  assert.match(keyboard, /if \(this\.glowTintMix > 0\) this\.tmpCol\.lerp\(this\.glowTint, this\.glowTintMix \* k\.glow\)/);
  // `hitColor` still feeds the wheel, the tablet and the gamepad: those lines must be untouched.
  assert.match(keyboard, /this\.wheelMat\.color\.set\('#555966'\)\.lerp\(this\.hitColor, this\.wheelGlow\)/);
  assert.match(keyboard, /syncDpad\(this\.gpDpadMeshes\.up, this\.gpBtnAnim\[6\]\)/);
  assert.equal(
    (keyboard.match(/setGlowTint/g) ?? []).length,
    1,
    'setGlowTint 只在 keyboard3d 里定义一次',
  );
});

test('both engine hookups are still there, and the marker budget did not grow', () => {
  const engine = read('src/catEngine3d.ts');
  assert.match(engine, /this\.keyboardGlow \?\?= ensureKeyboardGlow\(null, \{/);
  assert.match(engine, /this\.keyboardGlow\.noteKey\(k\.spec\.id, this\.elapsed\)/);
  assert.match(
    engine,
    /const glowLevel = this\.keyboardGlow \? this\.keyboardGlow\.step\(dt, t, cps, this\.privacyMode\) : 0/,
  );
  assert.match(engine, /if \(glowLevel >= 3\) this\.excite = Math\.max\(this\.excite, 0\.90\)/);
  assert.match(engine, /this\.keyboardGlow\?\.dispose\(\)/);
  assert.match(engine, /this\.keyboardGlow\?\.tintKeyPopup\(mat\)/, 'L2 tints the floating key label');
  assert.equal((engine.match(/LOCAL-FORK:/g) ?? []).length, 2, 'catEngine3d 的标记预算仍是 2');
  // The 2D engine is deliberately untouched by this feature.
  assert.ok(
    !read('src/catEngine.ts').includes('keyboardGlow'),
    'src/catEngine.ts 这轮一行都不该动',
  );
});

// ---------------------------------------------------------------------------------------------
// Mount-layer smoke test. The mount is the only part that touches THREE, and it cannot run in a
// browser here — so it runs against a stub namespace instead: that is enough to prove the pools are
// capped, the textures are baked once, the tint follows the level, privacy clears everything, and
// the camera jolt is always taken back out. Whether the sprites land on screen is a different
// question, answered with the real THREE in scripts/test-local-keyboard-glow-visibility.mjs.
// ---------------------------------------------------------------------------------------------

class FakeVector3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  setScalar(v) {
    return this.set(v, v, v);
  }
  copy(v) {
    return this.set(v.x, v.y, v.z);
  }
  clone() {
    return new FakeVector3(this.x, this.y, this.z);
  }
  sub(v) {
    return this.set(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  add(v) {
    return this.set(this.x + v.x, this.y + v.y, this.z + v.z);
  }
  addScaledVector(v, s) {
    return this.set(this.x + v.x * s, this.y + v.y * s, this.z + v.z * s);
  }
  lengthSq() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }
  distanceToSquared(v) {
    const dx = this.x - v.x;
    const dy = this.y - v.y;
    const dz = this.z - v.z;
    return dx * dx + dy * dy + dz * dz;
  }
}

class FakeObject3D {
  constructor() {
    this.position = new FakeVector3();
    this.scale = new FakeVector3(1, 1, 1);
    this.quaternion = { x: 0, y: 0, z: 0, w: 1 };
    this.rotation = { x: 0, y: 0, z: 0 };
    this.children = [];
    this.parent = null;
    this.visible = true;
    this.renderOrder = 0;
    this.name = '';
  }
  add(child) {
    if (child.parent && child.parent !== this) child.removeFromParent();
    this.children.push(child);
    child.parent = this;
    return this;
  }
  remove(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child.parent === this) child.parent = null;
    return this;
  }
  removeFromParent() {
    if (this.parent) this.parent.remove(this);
    return this;
  }
  worldToLocal(out) {
    return out;
  }
  updateMatrixWorld() {}
  getWorldDirection(out) {
    return out.set(0, 0, -1);
  }
}

class FakeMaterial {
  constructor(opts = {}) {
    Object.assign(this, opts);
    this.opacity = opts.opacity ?? 1;
    this.blending = opts.blending;
    this.map = opts.map ?? null;
    this.rotation = 0;
    this.color = {
      hex: 0xffffff,
      setHex(hex) {
        this.hex = hex;
        return this;
      },
    };
    this.disposed = false;
  }
  dispose() {
    this.disposed = true;
  }
}

class FakeSprite extends FakeObject3D {
  constructor(material) {
    super();
    this.material = material;
    this.isSprite = true;
  }
}

class FakeMesh extends FakeObject3D {
  constructor(geometry, material) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

function makeFakeThree() {
  const stats = { textures: 0 };
  const context2d = () => {
    const noop = () => {};
    return {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: '',
      lineJoin: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      shadowColor: '',
      shadowBlur: 0,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      setLineDash: noop,
      strokeText: noop,
      fillText: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
      measureText: (text) => ({ width: text.length * 40 }),
    };
  };
  const fakeDocument = {
    createElement: () => ({ width: 0, height: 0, getContext: () => context2d() }),
  };
  globalThis.document = globalThis.document ?? fakeDocument;
  const Three = {
    Vector3: FakeVector3,
    Sprite: FakeSprite,
    SpriteMaterial: FakeMaterial,
    Mesh: FakeMesh,
    PlaneGeometry: class {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      dispose() {}
    },
    MeshBasicMaterial: FakeMaterial,
    CanvasTexture: class {
      constructor(image) {
        this.image = image;
        stats.textures += 1;
        this.disposed = false;
      }
      dispose() {
        this.disposed = true;
      }
    },
    AdditiveBlending: 2,
    NormalBlending: 1,
    LinearFilter: 1006,
    SRGBColorSpace: 'srgb',
  };
  return { Three, stats };
}

function makeFakeDesk() {
  const boardGroup = new FakeObject3D();
  boardGroup.matrixWorld = {};
  const tints = [];
  return {
    boardGroup,
    tints,
    keyTopWorld(id, out = new FakeVector3()) {
      const i = id.length;
      return out.set((i % 5) * 0.1, 0.17, 0.02);
    },
    getBoardWidth: () => 2.4,
    keyCapTopY: () => 0.168,
    setGlowTint(hex, mix) {
      tints.push([hex, Number(mix.toFixed(4))]);
    },
  };
}

test('the mount caps its pools, bakes each texture exactly once, and traces the beats', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three, stats } = makeFakeThree();
  const desk = makeFakeDesk();
  const scene = new FakeObject3D();
  const camera = Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 });
  const lines = [];
  setGlowTraceSink((line) => lines.push(line));
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene,
    camera,
    desk,
    labels: {
      lv1: 'LV.1',
      lv2: 'LV.2',
      lv3: 'LV.3 MAX!',
      bachi: 'バチバチッ!!',
      gogo: 'ゴゴゴッ!',
      cry: 'キィィィン!!',
      burst: '極・限界突破!!',
      keys: ['K', 'J', 'F'],
    },
  });

  try {
    // Nothing is baked until the first keystroke is drawn.
    assert.equal(stats.textures, 0, 'no textures on construction');
    assert.equal(desk.boardGroup.children.length, 0, 'no objects on construction');

    let now = 0;
    const dt = FRAME;
    let level = 0;
    let sawFlash = 0;
    let maxVisible = 0;
    const tintByLevel = new Map();
    const arcsSeenAtLevel = new Set();
    for (let frame = 0; frame < 60 * 5; frame += 1) {
      now += dt;
      for (let k = 0; k < 10; k += 1) mount.noteKey(`k${frame % 7}`, now); // deep typing
      level = mount.step(dt, now, 12, false);
      if (!tintByLevel.has(level)) tintByLevel.set(level, desk.tints[desk.tints.length - 1]);
      // The flash is the one sprite parented to the scene rather than the board.
      for (const child of scene.children) if (child.visible) sawFlash = Math.max(sawFlash, child.material.opacity);
      maxVisible = Math.max(maxVisible, desk.boardGroup.children.filter((c) => c.visible).length);
      for (const child of desk.boardGroup.children) {
        if (child.name === 'kuroGlowArc' && child.visible && child.material.opacity > 0) {
          arcsSeenAtLevel.add(level);
          // Arcs are live at L1 too now, not only from L2.
          assert.ok(level >= 1, `an arc was alive at L${level}`);
        }
      }
    }

    assert.equal(level, 3, 'five seconds of fast typing reaches MAX');
    assert.ok(arcsSeenAtLevel.has(1), 'arcs start at L1');
    assert.ok(arcsSeenAtLevel.has(3), 'and they get denser at MAX');
    // Textures, baked once and reused: seven plates (LV.1, LV.2, LV.3 MAX!, バチバチ, ゴゴゴ,
    // キィィィン, 極・限界突破) + three arc variants + the key-light ring + two flame frames +
    // the purple panel + the L3 ring + the anger mark + three keycaps + two shard shapes + the
    // white flash sheet = 22. The arc variants are picked at random, so this counts the whole set
    // only because five seconds of fast typing draws dozens of arcs.
    assert.equal(stats.textures, 22, `baked ${stats.textures} textures, expected exactly 22`);
    // 3 key lights + 4 arcs + 6 shards + 7 plates + flame + ring + anger + 3 keycaps + 1 panel
    // = 27 objects, ever. Nothing is created after the first pass through the levels.
    assert.equal(
      desk.boardGroup.children.length,
      27,
      `boardGroup holds ${desk.boardGroup.children.length} objects, expected the full pool of 27`,
    );
    assert.ok(maxVisible >= 5, `at most ${maxVisible} panels were visible at once`);
    // The purple panel is a child of the board, and only one of it exists, under every plate.
    const washes = desk.boardGroup.children.filter((c) => c instanceof FakeMesh);
    assert.equal(washes.length, 1, 'exactly one key panel');
    assert.ok(washes[0].visible && washes[0].material.opacity > 0.5, 'MAX washes the board purple');
    for (const child of desk.boardGroup.children) {
      if (child.isSprite && child.visible) {
        assert.ok(
          child.renderOrder > washes[0].renderOrder,
          `${child.name} must draw after the wash (${child.renderOrder} > ${washes[0].renderOrder})`,
        );
        assert.equal(child.material.depthTest, false, `${child.name} must ignore depth`);
        assert.equal(child.material.depthWrite, false, `${child.name} must not write depth`);
      }
    }

    // The key tint follows the level ladder and never crosses into `hitColor`.
    assert.equal(tintByLevel.get(1)[0], glowColor(1));
    assert.equal(tintByLevel.get(2)[0], glowColor(2));
    assert.equal(tintByLevel.get(3)[0], glowColor(3));
    assert.ok(tintByLevel.get(1)[1] < tintByLevel.get(3)[1], 'MAX tints harder than L1');

    // 極限突破 fired once MAX had held 1 s: the white band actually lit the frame. It is a band,
    // not a blowout — the reference keeps the scene legible under it — so 0.55 of white is the
    // target and the assertion is on the envelope, not on a full-white frame.
    assert.ok(sawFlash > 0.4 && sawFlash < 0.7, `the 極限突破 flash peaked at ${sawFlash.toFixed(2)}`);

    // --- the trace: one line per transition, in the order a reviewer reads them ---------------
    assert.ok(lines.length > 0, 'the trace wrote nothing');
    for (const line of lines) {
      assert.match(
        line,
        /^t=\d+\.\d{3} event=\S+ level=\d energy=\d\.\d{3} cps=\d+\.\d( .*)?$/,
        `malformed trace line: ${line}`,
      );
    }
    const events = lines.join('\n');
    assert.match(events, /event=升到L1/, 'the trace never said L1');
    assert.match(events, /event=升到L2/, 'the trace never said L2');
    assert.match(events, /event=升到L3/, 'the trace never said L3');
    assert.match(events, /event=电弧池创建/, 'the arc pool was never reported');
    assert.match(events, /event=生成电弧/, 'an arc spawn was never reported');
    assert.match(events, /event=出现LV1字牌/, 'the LV.1 plate was never reported');
    assert.match(events, /event=出现LV2字牌/, 'the LV.2 plate was never reported');
    assert.match(events, /event=出现MAX字牌/, 'the MAX plate was never reported');
    assert.match(events, /event=出现バチバチ字牌/, 'the バチバチ plate was never reported');
    assert.match(events, /event=出现火焰/, 'the flame was never reported');
    assert.match(events, /event=出现紫面板/, 'the purple panel was never reported');
    assert.match(events, /event=出现L3圆环/, 'the L3 ring was never reported');
    assert.match(events, /event=出现怒气符号/, 'the anger mark was never reported');
    assert.match(events, /event=出现キィイン字牌/, 'the キィイン!! plate was never reported');
    assert.match(events, /event=出现極限突破字牌/, 'the 極限突破!! plate was never reported');
    assert.match(events, /event=出现ゴゴゴ字牌/, 'the ゴゴゴ plate was never reported');
    assert.match(events, /event=極限突破/, 'the 極限突破 beat was never reported');
    // Once-only events stay once: five seconds of typing is still one MAX plate line.
    assert.equal((events.match(/出现MAX字牌/g) ?? []).length, 1, 'the plate trace repeats');

    // Privacy mode clears everything in one frame and leaves no lit object behind.
    mount.step(dt, now, 12, true);
    for (const child of desk.boardGroup.children) {
      if (child.visible && child.material) assert.equal(child.material.opacity, 0, 'nothing left lit');
    }
    assert.deepEqual(desk.tints[desk.tints.length - 1], [0, 0], 'the key tint is cleared');
    assert.equal(mount.step(dt, now, 12, true), 0);
    // Suppression is a transition worth a line of its own: it is the one thing that explains an
    // empty screen while the owner is typing. Once per suppression, never once per frame.
    const suppressedLines = lines.filter((l) => l.includes('event=被抑制'));
    assert.equal(suppressedLines.length, 1, `privacy mode wrote ${suppressedLines.length} lines`);
    assert.match(suppressedLines[0], /privacy=true enabled=true/);
    assert.ok(
      scene.children.every((c) => !c.visible),
      'the white flash sheet is hidden too',
    );

    // Typing again later re-uses the same baked textures.
    const before = stats.textures;
    for (let frame = 0; frame < 60; frame += 1) {
      now += dt;
      mount.noteKey('k1', now);
      mount.step(dt, now, 12, false);
    }
    assert.equal(stats.textures, before, 'no re-baking after the first burst');

    mount.dispose();
    assert.equal(desk.boardGroup.children.length, 0, 'dispose detaches every sprite');
    assert.ok(
      [...desk.boardGroup.children].every((c) => c.parent === null),
      'nothing left parented',
    );
  } finally {
    setGlowTraceSink(null);
  }
});

test('the camera jolt is always taken back out, even when the engine re-seats the camera', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three } = makeFakeThree();
  setGlowTraceSink(() => {});
  const desk = makeFakeDesk();
  const camera = Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 });
  const FRAMING = { x: 0.06, y: 4.18, z: 7.74 };
  const reseat = () => camera.position.set(FRAMING.x, FRAMING.y, FRAMING.z);
  const drift = () =>
    Math.hypot(
      camera.position.x - FRAMING.x,
      camera.position.y - FRAMING.y,
      camera.position.z - FRAMING.z,
    );
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene: new FakeObject3D(),
    camera,
    desk,
    labels: {
      lv1: 'L1',
      lv2: 'L2',
      lv3: 'L3',
      bachi: 'BA',
      gogo: 'GO',
      cry: 'C',
      burst: 'B',
      keys: ['K', 'J', 'F'],
    },
  });
  try {
    let now = 0;
    const dt = FRAME;
    const stepOnce = () => {
      now += dt;
      for (let k = 0; k < 10; k += 1) mount.noteKey('k', now);
      mount.step(dt, now, 12, false);
    };

    // Type until 極限突破 fires: the first frame the camera moves is the jolt's first frame. The
    // engine re-seats the camera on every one of these frames, the way an orbit does.
    let joltStart = -1;
    let maxDuring = 0;
    for (let frame = 0; frame < 60 * 4 && joltStart < 0; frame += 1) {
      reseat();
      stepOnce();
      maxDuring = Math.max(maxDuring, drift());
      if (drift() > 1e-6) joltStart = frame;
    }
    assert.ok(joltStart >= 0, '極限突破 never jolted the camera');
    // The jolt is one offset *per axis* (`shakeOffset.set(dx, dy, 0)`, each up to `shakeAmp`), so
    // the distance from the framing point is at most the diagonal, `shakeAmp * √2`. Asserting the
    // straight amplitude against a diagonal distance made this test fail about one run in three,
    // depending only on `Math.random()`.
    assert.ok(
      maxDuring <= KEYBOARD_GLOW.shakeAmp * Math.SQRT2 + 1e-9,
      `the jolt reached ${maxDuring.toFixed(4)}, past its own ${KEYBOARD_GLOW.shakeAmp}×√2 bound`,
    );

    // One re-seat inside the jolt window — a layout switch, a finish change, a resize: the framing
    // key changes once, and the engine puts the camera back where its own maths wants it.
    now += dt;
    for (let k = 0; k < 10; k += 1) mount.noteKey('k', now);
    reseat();
    mount.step(dt, now, 12, false);

    // No more re-seats: run past the end of the jolt and well beyond it. Nothing of ours may be
    // left in `camera.position` — a single frame that forgets to take its offset back out shifts
    // the whole picture for good.
    for (let frame = 0; frame < 40; frame += 1) stepOnce();
    assert.ok(drift() < 1e-12, `the camera drifted ${drift().toExponential(2)} and stayed there`);

    // And with the engine re-seating every frame, on every frame the camera must be exactly where
    // the engine put it (plus, at most, this frame's own jolt).
    for (let frame = 0; frame < 20; frame += 1) {
      reseat();
      stepOnce();
      assert.ok(
        drift() <= KEYBOARD_GLOW.shakeAmp * Math.SQRT2 + 1e-9,
        `frame ${frame}: drift ${drift().toFixed(4)}`,
      );
    }
    mount.step(dt, now, 12, true); // privacy off-switch clears it all
    assert.ok(drift() < 1e-12, 'privacy mode left the camera shifted');
  } finally {
    mount.dispose();
    setGlowTraceSink(null);
  }
});

test('the idle path does no work at all', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three, stats } = makeFakeThree();
  const desk = makeFakeDesk();
  let traced = 0;
  setGlowTraceSink(() => {
    traced += 1;
  });
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene: new FakeObject3D(),
    camera: Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 }),
    desk,
    labels: {
      lv1: 'L1',
      lv2: 'L2',
      lv3: 'L3',
      bachi: 'BA',
      gogo: 'GO',
      cry: 'C',
      burst: 'B',
      keys: ['K', 'J', 'F'],
    },
  });
  try {
    const tintsBefore = desk.tints.length;
    let now = 0;
    for (let frame = 0; frame < 600; frame += 1) {
      now += FRAME;
      assert.equal(mount.step(FRAME, now, 0, false), 0);
    }
    assert.equal(stats.textures, 0, 'ten idle seconds bake nothing');
    assert.equal(desk.boardGroup.children.length, 0, 'ten idle seconds create no objects');
    assert.equal(desk.tints.length, tintsBefore, 'ten idle seconds write no tint');
    assert.equal(traced, 0, 'ten idle seconds write no trace');
  } finally {
    mount.dispose();
    setGlowTraceSink(null);
  }
});

test('a broken canvas switches the effect off instead of taking the render loop down', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three } = makeFakeThree();
  // A texture that throws is the realistic failure: a canvas that refuses a 2d context.
  Three.CanvasTexture = class {
    constructor() {
      throw new Error('canvas refused');
    }
  };
  const desk = makeFakeDesk();
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene: new FakeObject3D(),
    camera: Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 }),
    desk,
    labels: {
      lv1: 'L1',
      lv2: 'L2',
      lv3: 'L3',
      bachi: 'BA',
      gogo: 'GO',
      cry: 'C',
      burst: 'B',
      keys: ['K', 'J', 'F'],
    },
  });
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  setGlowTraceSink(() => {});
  try {
    let now = 0;
    for (let frame = 0; frame < 120; frame += 1) {
      now += FRAME;
      mount.noteKey('a', now);
      // Must never throw out of step(): the engine calls it from inside its update loop.
      assert.equal(mount.step(FRAME, now, 12, false), 0);
    }
    assert.equal(warnings.length, 1, 'it complains exactly once, not every frame');
    assert.match(warnings[0], /keyboardGlow/);
  } finally {
    console.warn = realWarn;
    setGlowTraceSink(null);
    mount.dispose();
  }
});

// ---------------------------------------------------------------------------------------------
// Task D of the 5.2.4-15 round: is MAX reachable by a real hand?
//
// Every reach-time table before this one typed at a *constant* rate, which no human does. This one
// types the way a person does — a burst of keys, a thinking pause, another burst — because a pause
// is what can take MAX away before it has held for `burstHoldSec`.
// ---------------------------------------------------------------------------------------------

/** Burst, pause, burst: `keysPerBurst` keys `gap` apart, then `pause` of nothing. */
function simulateBursts({ gap, keysPerBurst, pause, bursts, seconds }) {
  const state = createGlowState(0);
  state.lastKeySec = 0;
  const strokes = [];
  const schedule = [];
  for (let b = 0; b < bursts; b += 1) {
    const base = b * (keysPerBurst * gap + pause) + gap;
    for (let k = 0; k < keysPerBurst; k += 1) schedule.push(base + k * gap);
  }
  const reached = new Map();
  const burstsFired = [];
  const losses = [];
  const lastKeyAt = schedule[schedule.length - 1];
  let now = 0;
  let next = 0;
  let prevLevel = 0;
  let levelThreeSince = null;
  for (let i = 0; i < Math.round(seconds / FRAME); i += 1) {
    now += FRAME;
    while (next < schedule.length && schedule[next] <= now + 1e-9) {
      noteKeyEnergy(state, schedule[next]);
      strokes.push(schedule[next]);
      next += 1;
    }
    while (strokes.length > 0 && now - strokes[0] >= 1) strokes.shift();
    const frame = stepGlowState(state, now, strokes.length, FRAME, { privacyMode: false });
    if (frame.level > 0 && !reached.has(frame.level)) reached.set(frame.level, now);
    if (frame.burst) burstsFired.push(now);
    if (frame.level === 3 && prevLevel < 3) levelThreeSince = now;
    if (frame.level < 3 && prevLevel === 3) {
      // How long MAX actually held before the pause ate it (never, if 極限突破 got there first).
      // Only losses *during* the typing count: after the last key the bleed is the point.
      if (now <= lastKeyAt) losses.push(now - (levelThreeSince ?? now));
      levelThreeSince = null;
    }
    prevLevel = frame.level;
  }
  return { state, reached, burstsFired, losses, schedule };
}

test('a human burst-pause-burst rhythm reaches MAX in about a second, and MAX survives the pause', () => {
  const rows = [];
  // 0.12 s between keys is fast but ordinary for a burst; 0.25 s is a two-finger hunt. A 0.9 s
  // pause between bursts is the one that matters: `idleGraceSec` is 0.7 s, so the bleed starts
  // 0.7 s in and MAX only falls below `down[2]` (0.7) after ~1.4 s of silence.
  for (const [gap, pause] of [
    [0.12, 0.9],
    [0.15, 0.9],
    [0.18, 0.9],
    [0.2, 0.9],
    [0.25, 1.2],
    [0.12, 1.5],
  ]) {
    const r = simulateBursts({ gap, keysPerBurst: 20, pause, bursts: 3, seconds: 12 });
    const t = (lvl) => (r.reached.has(lvl) ? r.reached.get(lvl) : null);
    rows.push(
      `${(1 / gap).toFixed(1).padStart(4)} cps (${gap}s gap, ${pause}s pause)  ` +
        `L1=${(t(1) ?? NaN).toFixed(2)}s  L2=${(t(2) ?? NaN).toFixed(2)}s  L3=${(t(3) ?? NaN).toFixed(2)}s  ` +
        `極限突破=${r.burstsFired.length ? r.burstsFired[0].toFixed(2) + 's' : 'never'}  ` +
        `MAX lost after=${r.losses.length ? r.losses.map((s) => s.toFixed(2)).join('/') + 's' : 'never'}`,
    );
    // The ladder is reached, and it is reached inside a second and a half of typing.
    assert.ok(t(3) !== null, `${gap}s gap: MAX was never reached at all`);
    assert.ok(t(3) <= 1.5, `${gap}s gap: MAX took ${t(3).toFixed(2)}s, over the 1.5 s budget`);
    // And MAX held long enough for 極限突破 to fire on the first burst. (Two frames of slack: the
    // hold counter starts on the frame the level is set, so wall-clock time differs by one tick.)
    assert.equal(r.burstsFired.length, 1, `${gap}s gap: 極限突破 fired ${r.burstsFired.length} times`);
    assert.ok(
      r.burstsFired[0] - t(3) >= KEYBOARD_GLOW.burstHoldSec - 2 * FRAME,
      `${gap}s gap: 極限突破 fired ${(r.burstsFired[0] - t(3)).toFixed(2)}s after MAX, before the hold`,
    );
    // A 0.9 s pause must not take MAX away: the grace plus the bleed covers ~1.4 s of silence.
    if (pause <= 0.9) {
      assert.deepEqual(r.losses, [], `${gap}s gap: MAX fell at ${r.losses.join(', ')}s`);
    }
  }
  console.log(
    '\n  keyboard glow — a real hand: burst of 20 keys, pause, burst of 20 keys\n    ' +
      rows.join('\n    ') +
      '\n',
  );
});

test('a plate takes the shape of its texture, and shrinks rather than squashing', () => {
  // Free: the quad is exactly the texture's aspect at the requested height.
  for (const aspect of [1.38, 1.69, 1.84, 2.8, 3.6]) {
    const { w, h } = labelQuadSize(0.5, aspect);
    assert.ok(Math.abs(h - 0.5) < 1e-12, `aspect ${aspect}: height moved to ${h}`);
    assert.ok(Math.abs(w / h - aspect) < 1e-12, `aspect ${aspect}: quad is ${(w / h).toFixed(3)}`);
  }
  // Width-bound: the height gives way, the aspect does not. `極・限界突破!!` is ~5.7:1 in a real
  // Japanese font, so at a 1.2-unit budget it can only be 0.21 units tall — and it stays 5.7:1.
  const budget = 1.2;
  const extreme = labelQuadSize(0.5, 5.66, budget);
  assert.ok(extreme.w <= budget + 1e-12, `width ${extreme.w} over the ${budget} budget`);
  assert.ok(Math.abs(extreme.w / extreme.h - 5.66) < 1e-12, 'the aspect moved when it shrank');
  assert.ok(extreme.h < 0.5, 'the height did not give way');
  // The budget is quoted at the slam scale, so the *drawn* plate stays inside it.
  const slammed = labelQuadSize(0.5, 5.66, budget, 1.55);
  assert.ok(slammed.w * 1.55 <= budget + 1e-12, `${slammed.w * 1.55} over the slam budget`);
  // Nonsense in, sense out: a missing texture size must not produce NaN or Infinity.
  for (const bad of [0, -3, NaN, Infinity]) {
    const q = labelQuadSize(0.4, bad);
    assert.ok(Number.isFinite(q.w) && Number.isFinite(q.h) && q.h > 0 && q.w > 0, `aspect ${bad}`);
  }
  // The table itself: every plate carries its own cap height, its own width budget and its own
  // artwork, and none of them may exceed the frame's width at the app window.
  for (const [key, spec] of Object.entries(GLOW_ART.plate)) {
    assert.ok(spec.cap > 0 && spec.cap < 0.4, `${key}: cap ${spec.cap} is not a plate height`);
    assert.ok(spec.maxWidth > 0 && spec.maxWidth < 1.4, `${key}: budget ${spec.maxWidth} is unusable`);
    assert.ok(spec.outlineOfCap > 0.05 && spec.outlineOfCap < 0.2, `${key}: outline weight`);
    assert.ok(spec.glowOfCap > 0 && spec.glowOfCap < 0.5, `${key}: glow radius`);
  }
  // Five distinct pieces of art, not one plate recoloured: the references draw them differently.
  assert.notEqual(GLOW_ART.plate.bachi.outline, GLOW_ART.plate.lv2.outline);
  assert.notEqual(GLOW_ART.plate.cry.outline, GLOW_ART.plate.lv3.outline);
  assert.ok(Array.isArray(GLOW_ART.plate.cry.fill), 'the MAX cry is the gradient plate');
  assert.ok(GLOW_ART.plate.gogo.deepShadow, 'the ゴゴゴ plate keeps its second, deeper copy');
  assert.equal(KEYBOARD_GLOW.slamScale, 1.55);
});

test('the /tmp force switch pins a level, fires 極限突破 once, and lets go when removed', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { applyGlowForceValue, resetGlowDebugForTests, toForcedLevel } = await import(
    '../src/local/glowDebug.ts'
  );
  const { Three } = makeFakeThree();
  const desk = makeFakeDesk();
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene: new FakeObject3D(),
    camera: Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 }),
    desk,
    labels: {
      lv1: 'LV.1',
      lv2: 'LV.2',
      lv3: 'LV.3 MAX!',
      bachi: 'バチバチッ!!',
      gogo: 'ゴゴゴッ!',
      cry: 'キィィィン!!',
      burst: '極・限界突破!!',
      keys: ['K', 'J', 'F'],
    },
  });
  setGlowTraceSink(() => {});
  const plateVisible = (key) =>
    desk.boardGroup.children.some((c) => c.name === `kuroGlowPlate:${key}` && c.visible);
  try {
    // ---- the pure setters ----------------------------------------------------------------
    assert.equal(glowControl.forcedLevel, null, 'off by default');
    setForcedGlowLevel(2);
    assert.equal(glowControl.forcedLevel, 2);
    setForcedGlowLevel(9);
    assert.equal(glowControl.forcedLevel, 2, 'a level that does not exist is ignored');
    setForcedGlowLevel(null);
    assert.equal(glowControl.forcedLevel, null);

    // ---- the file's contents, as `applyGlowForceValue` reads them -------------------------
    applyGlowForceValue(0);
    assert.equal(glowControl.forcedLevel, 0);
    applyGlowForceValue(3);
    assert.equal(glowControl.forcedLevel, 3);
    applyGlowForceValue(null);
    assert.equal(glowControl.forcedLevel, null, 'a deleted file goes back to normal');
    applyGlowForceValue('burst\n');
    assert.equal(glowControl.forcedLevel, 3, 'burst pins MAX, so the jolt has a lit board');
    assert.equal(takeForcedGlowBurst(), true, 'burst asks for one slam');
    // The file still says `burst` on the next poll, and the one after that: the slam must not
    // repeat, or two polls a second would keep the plates on screen forever.
    applyGlowForceValue('burst\n');
    applyGlowForceValue('burst');
    assert.equal(takeForcedGlowBurst(), false, 'a repeated poll does not re-fire the slam');
    // Reading a number is the same as reading that number's string.
    assert.equal(toForcedLevel('2'), 2);
    assert.equal(toForcedLevel(2), 2);
    assert.equal(toForcedLevel(' 2\n'), 2);
    for (const nothing of [null, undefined, '', '\n', '4', '-1', 'bursty', 'two', NaN, true]) {
      assert.equal(toForcedLevel(nothing), null, `${String(nothing)} is not a level`);
    }
    // Nonsense lets go exactly like a removed file.
    applyGlowForceValue('nonsense');
    assert.equal(glowControl.forcedLevel, null, 'nonsense is not a level to stay pinned at');

    // ---- and what the mount does with it, with no typing at all --------------------------
    setForcedGlowLevel(0);
    let now = 0;
    now += FRAME;
    assert.equal(mount.step(FRAME, now, 0, false), 0, 'forced 0 is dark');
    assert.equal(plateVisible('max'), false);

    setForcedGlowLevel(2);
    for (let i = 0; i < 10; i += 1) {
      now += FRAME;
      assert.equal(mount.step(FRAME, now, 0, false), 2, 'forced L2 is pinned without a keystroke');
    }
    // L2 is its own set of panels: LV.2 plus the two sound effects, and nothing from MAX.
    assert.ok(plateVisible('lv2'), 'L2 shows LV.2');
    assert.ok(plateVisible('bachi'), 'L2 shows バチバチッ!!');
    assert.ok(plateVisible('gogo'), 'L2 shows ゴゴゴッ!');
    assert.equal(plateVisible('lv3'), false, 'L2 does not show the MAX card');
    assert.equal(plateVisible('cry'), false, 'L2 does not show キィィィン!!');
    assert.ok(!plateVisible('lv1'), 'and LV.1 is gone');
    assert.deepEqual(desk.tints[desk.tints.length - 1][0], glowColor(2), 'the key tint follows');

    setForcedGlowLevel(3);
    for (let i = 0; i < 10; i += 1) {
      now += FRAME;
      mount.step(FRAME, now, 0, false);
    }
    assert.ok(plateVisible('lv3'), 'forced L3 shows the MAX card');
    // Both MAX plates are *resident* for as long as MAX holds — the reference panels show them on
    // screen, not for a beat.
    assert.ok(plateVisible('cry'), 'and キィィィン!!');
    assert.ok(plateVisible('burst'), 'and 極・限界突破!!');
    assert.ok(plateVisible('ring') === false, 'the ring is a sprite, not a plate');
    const panel = desk.boardGroup.children.find((c) => c.name === 'kuroGlowPanel');
    assert.ok(panel && panel.visible && panel.material.opacity > 0, 'and the purple panel');
    const ringSprite = desk.boardGroup.children.find((c) => c.name === 'kuroGlowRing');
    assert.ok(ringSprite && ringSprite.visible, 'and the L3 ring');
    const angerSprite = desk.boardGroup.children.find((c) => c.name === 'kuroGlowAnger');
    assert.ok(angerSprite && angerSprite.visible, 'and the anger mark');
    const caps = desk.boardGroup.children.filter((c) => c.name.startsWith('kuroGlowKeycap:'));
    assert.equal(caps.length, 3, 'three floating keycaps');
    assert.ok(caps.every((c) => c.visible), 'all three are on screen');

    // A pinned MAX is not an earned MAX: it must sit there and *not* punch by itself, however long
    // it is left on (the earned rule would fire once a second, then every ten).
    // Let the pop-in finish before reading the size the punch has to beat.
    for (let i = 0; i < 30; i += 1) {
      now += FRAME;
      mount.step(FRAME, now, 0, false);
    }
    const cryScale = desk.boardGroup.children.find((c) => c.name === 'kuroGlowPlate:cry').scale.x;
    for (let i = 0; i < 60 * 3; i += 1) {
      now += FRAME;
      mount.step(FRAME, now, 0, false);
    }
    assert.ok(plateVisible('cry'), 'キィィィン!! stays on screen at MAX');
    assert.ok(Math.abs(cryScale - desk.boardGroup.children.find((c) => c.name === 'kuroGlowPlate:cry').scale.x) < 1e-9,
      'and nothing punched it by itself');

    // `burst` punches once: the plates swell, the flash sheet lights, and the plates stay.
    requestForcedGlowBurst();
    now += FRAME;
    mount.step(FRAME, now, 0, false);
    assert.equal(glowControl.forcedBurst, false, 'the request is consumed');
    const punched = desk.boardGroup.children.find((c) => c.name === 'kuroGlowPlate:cry');
    assert.ok(punched.scale.x > cryScale, `the punch swelled the plate (${punched.scale.x} vs ${cryScale})`);
    // Three seconds later the punch is over and nothing has punched again.
    for (let i = 0; i < 60 * 3; i += 1) {
      now += FRAME;
      mount.step(FRAME, now, 0, false);
    }
    assert.ok(plateVisible('cry'), 'the cry plate is still resident');
    assert.ok(Math.abs(punched.scale.x - cryScale) < 1e-6, 'and the punch is over');
    assert.ok(plateVisible('lv3'), 'and MAX is still pinned');

    // Removing the file hands control back to the ladder: no keys, so it bleeds out.
    setForcedGlowLevel(null);
    for (let i = 0; i < 60 * 4; i += 1) {
      now += FRAME;
      mount.step(FRAME, now, 0, false);
    }
    assert.equal(mount.step(FRAME, now, 0, false), 0, 'back to normal behaviour');
    assert.equal(plateVisible('lv3'), false, 'and the plate is gone');
  } finally {
    setForcedGlowLevel(null);
    resetGlowDebugForTests();
    setGlowTraceSink(null);
    mount.dispose();
  }
});
