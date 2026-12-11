import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  KEYBOARD_GLOW,
  burstNow,
  flameBreath,
  flameCoverage,
  flameFrameIndex,
  flameHeightFor,
  flameJitter,
  flameOpacityFor,
  flameTailFor,
  flameTonguePlan,
  flameTonguePolygon,
  flameWidthFor,
  createGlowState,
  energyStep,
  glowColor,
  glowTintMix,
  keyboardGlowEnabled,
  popupTint,
  levelFor,
  resetGlowState,
  shouldSuppress,
  stepGlowState,
} from '../src/local/keyboardGlow.ts';

/**
 * The keyboard glow's four beats, pinned without a browser: the module's pure layer is plain
 * arithmetic, so the numbers here are the same numbers the engine runs every frame.
 *
 * A merge that drops the engine's two call sites fails in these same tests (the text assertions at
 * the bottom look at the hookups); the behaviour of the beats themselves is pinned below.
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

test('the level thresholds sit where the brief put them', () => {
  assert.deepEqual([...KEYBOARD_GLOW.up], [0.15, 0.45, 0.98]);
  assert.deepEqual([...KEYBOARD_GLOW.down], [0.11, 0.36, 0.9]);
  // Rising from nothing, with a real typing burst behind it.
  assert.equal(levelFor(0.14, 0, 99, 10), 0);
  assert.equal(levelFor(0.15, 0, 99, 10), 1);
  assert.equal(levelFor(0.44, 1, 99, 10), 1);
  assert.equal(levelFor(0.45, 1, 99, 10), 2);
  assert.equal(levelFor(0.97, 2, 99, 10), 2);
  assert.equal(levelFor(0.98, 2, 99, 10), 3);
});

test('levels fall on lower thresholds than they rise on, so nothing strobes', () => {
  // L1 -> 0 only below 0.11, not below 0.15.
  assert.equal(levelFor(0.13, 1, 99, 10), 1);
  assert.equal(levelFor(0.10, 1, 99, 10), 0);
  // L2 -> 1 only below 0.36, not below 0.45.
  assert.equal(levelFor(0.40, 2, 99, 10), 2);
  assert.equal(levelFor(0.35, 2, 99, 10), 1);
  // L3 -> 2 only below 0.90, not below 0.98.
  assert.equal(levelFor(0.95, 3, 99, 10), 3);
  assert.equal(levelFor(0.89, 3, 99, 10), 2);
  // Exactly on the exit threshold still holds the level.
  assert.equal(levelFor(0.36, 2, 99, 10), 2);
});

test('a level is held for the minimum dwell before it can change again', () => {
  // Energy is already MAX-worthy, but the cat has only been at L1 for 0.1 s.
  assert.equal(levelFor(0.99, 1, 0.1, 10), 1);
  assert.equal(levelFor(0.99, 1, KEYBOARD_GLOW.minDwellSec, 10), 3);
  assert.equal(KEYBOARD_GLOW.minDwellSec, 0.3);
});

test('L1 needs a typing burst, not just leftover energy', () => {
  // Energy above the L1 threshold but only two keys per second: stays dark.
  assert.equal(levelFor(0.16, 0, 99, 4.9), 0);
  assert.equal(levelFor(0.16, 0, 99, KEYBOARD_GLOW.cpsGateLevel1), 1);
});

test('energy rises while typing, holds a beat, then bleeds off at the stated rate', () => {
  // Full ramp (10 cps) adds risePerSec per second.
  const full = energyStep(0, 10, 0, 0.5);
  assert.ok(Math.abs(full - KEYBOARD_GLOW.risePerSec * 0.5) < 1e-9);
  // Half ramp.
  assert.ok(Math.abs(energyStep(0, 7, 0, 0.5) - KEYBOARD_GLOW.risePerSec * 0.5 * 0.5) < 1e-9);
  // Below the ramp floor nothing accrues.
  assert.equal(energyStep(0.2, 4, 0, 0.5), 0.2);
  // Within the quiet window after the last key, still nothing decays.
  assert.equal(energyStep(0.8, 0, KEYBOARD_GLOW.decayAfterIdleSec, 0.5), 0.8);
  // Past it, ~0.55/s.
  assert.ok(
    Math.abs(energyStep(0.8, 0, KEYBOARD_GLOW.decayAfterIdleSec + 0.01, 1) - (0.8 - KEYBOARD_GLOW.decayPerSec)) < 1e-9,
  );
  assert.equal(KEYBOARD_GLOW.decayPerSec, 0.55);
  assert.equal(KEYBOARD_GLOW.decayAfterIdleSec, 0.4);
  // And it clamps at both ends.
  assert.equal(energyStep(1, 10, 0, 1), 1);
  assert.equal(energyStep(0.01, 0, 5, 1), 0);
});

test('the four beats arrive in order while typing fast', () => {
  const state = createGlowState(0);
  const seen = [];
  const reachedAt = new Map();
  let now = 0;
  for (let i = 0; i < 240; i += 1) {
    now += FRAME;
    state.lastKeySec = now;
    const frame = stepGlowState(state, now, 10, FRAME, { privacyMode: false });
    if (seen[seen.length - 1] !== frame.level) {
      seen.push(frame.level);
      reachedAt.set(frame.level, now);
    }
  }
  assert.deepEqual(seen, [0, 1, 2, 3], 'L1, then L2, then MAX — never skipping a beat');
  // The whole climb from cold to MAX is about 0.7 s of fast typing: 0.1 s to L1, then one
  // minimum dwell per level on top of it.
  const toMax = reachedAt.get(3);
  assert.ok(toMax > 0.5 && toMax < 1.0, `MAX arrived at ${toMax.toFixed(3)}s`);
  assert.ok(reachedAt.get(1) < 0.2, 'L1 comes almost at once');
});

test('極限突破 fires once per MAX episode, after the hold, and then cools down', () => {
  const state = createGlowState(0);
  const typed = typeFor(state, 0, 1.2, 10);
  assert.equal(typed.level, 3, 'MAX is up');

  // Keep MAX alive without firing yet: no burst before maxHoldSec.
  let now = typed.now;
  state.maxHoldSec = 0;
  state.burstFired = false;
  state.cooldownUntilSec = 0;
  let fired = 0;
  let elapsedInMax = 0;
  for (let i = 0; i < 60 * 3; i += 1) {
    now += FRAME;
    state.lastKeySec = now;
    elapsedInMax += FRAME;
    const frame = stepGlowState(state, now, 10, FRAME, { privacyMode: false });
    if (frame.burst) fired += 1;
    if (elapsedInMax < KEYBOARD_GLOW.maxHoldSec && frame.burst) {
      assert.fail('極限突破 fired before MAX had held long enough');
    }
  }
  assert.equal(fired, 1, 'one 極限突破 per MAX episode, not one per frame');

  // Same episode, still holding MAX: the cooldown keeps it from firing again.
  const before = fired;
  for (let i = 0; i < 60 * 5; i += 1) {
    now += FRAME;
    state.lastKeySec = now;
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
  for (let i = 0; i < 60 * 3; i += 1) {
    now += FRAME;
    state.lastKeySec = now;
    const frame = stepGlowState(state, now, 12, FRAME, { privacyMode: false });
    reHeld.push(frame.burst);
  }
  assert.equal(reHeld.filter(Boolean).length, 0, 'the 20 s cooldown holds across episodes');
  assert.equal(KEYBOARD_GLOW.burstCooldownSec, 20);

  // Past the cooldown, a fresh MAX episode fires again.
  now += KEYBOARD_GLOW.burstCooldownSec;
  state.energy = 0;
  state.level = 0;
  state.levelSec = 0;
  state.lastKeySec = now;
  let late = 0;
  for (let i = 0; i < 60 * 5; i += 1) {
    now += FRAME;
    state.lastKeySec = now;
    if (stepGlowState(state, now, 12, FRAME, { privacyMode: false }).burst) late += 1;
  }
  assert.equal(late, 1, 'one more after the cooldown ran out');
});

test('burstNow resets the episode counters when MAX drops', () => {
  const state = createGlowState(0);
  state.level = 3;
  state.maxHoldSec = KEYBOARD_GLOW.maxHoldSec;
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
    state.lastKeySec = now;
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
});

test('the flame aura keeps every tunable in the one table, inside the brief', () => {
  const f = KEYBOARD_GLOW.flame;
  assert.ok(f.widthRatio >= 1.15, 'the plane is at least 1.15 boards wide');
  assert.deepEqual([...f.heightRatio], [0.1, 0.16, 0.22], 'L1 ~0.10, L2 ~0.16, L3 ~0.22 of the board');
  assert.deepEqual([...f.opacity], [0.35, 0.55, 0.75], 'the level ladder the brief asked for');
  assert.ok(f.tongues >= 6 && f.tongues <= 10, `${f.tongues} tongues, the brief asks for 6-10`);
  assert.ok(f.tongueJitter > 0.2, 'the tips are uneven, not a sawtooth');
  assert.equal(f.colors.outer, 0x4c1d95, 'outermost is deep violet');
  assert.deepEqual([...f.colors.red], [0xe11d48, 0xf43f5e], 'the middle layer is red');
  assert.equal(f.colors.purple, 0xa855f7);
  assert.equal(f.colors.core, 0xfde68a);
  assert.equal(f.colors.coreHot, 0xfff7ed);
  // One baked frame per texture, two textures, and the flicker is only a swap of them.
  assert.equal(flameFrameIndex(0), 0);
  assert.equal(flameFrameIndex(f.frameFlipSec * 1.5), 1);
});

test('flame geometry scales with the board, and the opacity ladder is the level ladder', () => {
  assert.equal(flameWidthFor(2), 2 * KEYBOARD_GLOW.flame.widthRatio);
  assert.equal(flameHeightFor(3, 2), 2 * 0.22);
  assert.equal(flameTailFor(1, 2), 2 * KEYBOARD_GLOW.flame.tailRatio[0]);
  assert.ok(flameHeightFor(1, 2) < flameHeightFor(2, 2) && flameHeightFor(2, 2) < flameHeightFor(3, 2));
  assert.equal(flameOpacityFor(0), 0);
  assert.deepEqual([1, 2, 3].map(flameOpacityFor), [...KEYBOARD_GLOW.flame.opacity]);
  // Breathing is ±3 % and the jitter never passes 1.5 px worth of world units.
  for (let t = 0; t < 20; t += 0.137) {
    assert.ok(Math.abs(flameBreath(t) - 1) <= KEYBOARD_GLOW.flame.breathAmp + 1e-12);
    for (const axis of [0, 1]) {
      assert.ok(Math.abs(flameJitter(t, axis)) <= KEYBOARD_GLOW.flame.jitterWorld + 1e-12);
    }
  }
  assert.ok(KEYBOARD_GLOW.flame.breathAmp <= 0.03);
});

test('the red middle layer owns at least a fifth of the flame, and the ends fade to nothing', () => {
  for (const frame of [0, 1]) {
    const plan = flameTonguePlan(frame);
    assert.equal(plan.length, KEYBOARD_GLOW.flame.tongues);
    // No two violet tongues touch: the red alternates through the middle layer.
    const kinds = plan.map((t) => t.kind);
    for (let i = 1; i < kinds.length; i += 1) {
      assert.ok(!(kinds[i] === 'purple' && kinds[i - 1] === 'purple'), 'two violets side by side');
    }
    const cov = flameCoverage(plan);
    assert.ok(cov.red >= 0.2, `frame ${frame}: red covers ${(cov.red * 100).toFixed(1)} % of the plane`);
    assert.ok(cov.red > cov.purple, 'red is the wider of the two mid-layer colours');
    for (const t of plan) {
      assert.ok(t.tip > 0.4 && t.tip <= 1, 'a tongue reaches between 40 % and the top edge');
      // The silhouette really is a tongue: narrow at the base, taller than it is wide.
      const pts = flameTonguePolygon(t);
      const xs = pts.map((p) => p[0]);
      const width = Math.max(...xs) - Math.min(...xs);
      assert.ok(t.tip > width * 1.4, 'taller than wide');
    }
  }
  // The horizontal fade the window cut relies on: the outer 8 % of the texture stays at or below
  // alpha 0.05, so the plane can run past the frame without a visible straight edge.
  const mask = KEYBOARD_GLOW.flame.edgeMask;
  assert.equal(mask[0][0], 0);
  assert.equal(mask[0][1], 0, 'the texture ends at alpha 0');
  const atEight = mask.find(([x]) => Math.abs(x - 0.08) < 1e-9);
  assert.ok(atEight && atEight[1] <= 0.05, 'the outer 8 % stays under alpha 0.05');
  assert.ok(mask[mask.length - 1][1] === 1, 'the middle of the texture is untouched');
});

test('the pressed-key ring grew the way the owner asked', () => {
  assert.equal(KEYBOARD_GLOW.keyLightBase, 0.1, '0.08 -> 0.10');
  assert.equal(KEYBOARD_GLOW.keyLightSec, 0.4, '0.34 s -> 0.40 s');
  assert.equal(KEYBOARD_GLOW.maxKeyLights, 3, 'the same-screen cap is untouched');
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
  assert.equal(KEYBOARD_GLOW.maxArcs, 3);
  assert.equal(KEYBOARD_GLOW.arcVariants, 3);
  assert.equal(KEYBOARD_GLOW.arcLifeMinSec, 0.12, 'arcs live 120-200 ms');
  assert.equal(KEYBOARD_GLOW.arcLifeMaxSec, 0.2);
  assert.equal(KEYBOARD_GLOW.maxHoldSec, 1.5);
  assert.equal(KEYBOARD_GLOW.cpsGateLevel1, 5);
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
  for (const label of ['LV.3 MAX!', 'キィイン!!', '極・限界突破!!', 'ゴゴゴ…']) {
    assert.ok(strings.includes(label), `src/local/strings.ts 里没有 ${label}`);
  }
  assert.match(strings, /export function keyboardGlowLabels\(/);
  assert.match(strings, /'zh-CN': \{ max:/, 'the table is keyed by locale');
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
// capped, the textures are baked once, the tint follows the level, and privacy clears everything.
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
}

class FakeObject3D {
  constructor() {
    this.position = new FakeVector3();
    this.scale = new FakeVector3(1, 1, 1);
    this.quaternion = { x: 0, y: 0, z: 0, w: 1 };
    this.rotation = {
      x: 0,
      y: 0,
      z: 0,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
      },
    };
    this.children = [];
    this.parent = null;
    this.visible = true;
    this.renderOrder = 0;
    this.userData = {};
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
  const stats = { textures: 0, made: [] };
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
      closePath: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeText: noop,
      fillText: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
      globalCompositeOperation: 'source-over',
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
        stats.made.push(this);
        this.disposed = false;
      }
      dispose() {
        this.disposed = true;
      }
    },
    AdditiveBlending: 2,
    NormalBlending: 1,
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
    getBoardDepth: () => 0.9,
    keyCapTopY: () => 0.168,
    setGlowTint(hex, mix) {
      tints.push([hex, Number(mix.toFixed(4))]);
    },
  };
}

test('the mount caps its pools and bakes each texture exactly once', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three, stats } = makeFakeThree();
  const desk = makeFakeDesk();
  const scene = new FakeObject3D();
  const camera = Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 });
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene,
    camera,
    desk,
    labels: { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  });

  // Nothing is baked until the first keystroke is drawn.
  assert.equal(stats.textures, 0, 'no textures on construction');
  assert.equal(desk.boardGroup.children.length, 0, 'no objects on construction');

  // The three arc maps are the first three textures baked, so a live arc is a sprite using one.
  const arcMaps = new Set();
  const liveArcs = () =>
    desk.boardGroup.children.filter((c) => c.isSprite && c.visible && arcMaps.has(c.material.map)).length;
  const visiblePlates = () =>
    desk.boardGroup.children.filter((c) => c.renderOrder === 52 && c.visible).length;

  let now = 0;
  const dt = FRAME;
  let level = 0;
  let maxVisible = 0;
  let burstFrame = -1;
  let arcsAtBurst = 0;
  let arcsBeforeBurst = 0;
  let arcsEver = 0;
  const tintByLevel = new Map();
  for (let frame = 0; frame < 60 * 4; frame += 1) {
    now += dt;
    for (let k = 0; k < 10; k += 1) mount.noteKey(`k${frame % 7}`, now); // deep typing
    level = mount.step(dt, now, 12, false);
    if (!tintByLevel.has(level)) tintByLevel.set(level, desk.tints[desk.tints.length - 1]);
    for (const tex of stats.made.slice(0, 3)) arcMaps.add(tex);
    const arcsNow = liveArcs();
    arcsEver = Math.max(arcsEver, arcsNow);
    // cry and burst always land together, so a third visible plate is the 極限突破 frame.
    if (burstFrame < 0 && visiblePlates() >= 3) {
      burstFrame = frame;
      arcsAtBurst = arcsNow;
    } else if (burstFrame < 0) {
      arcsBeforeBurst = Math.max(arcsBeforeBurst, arcsNow);
    }
    maxVisible = Math.max(maxVisible, desk.boardGroup.children.filter((c) => c.visible).length);
  }

  assert.equal(level, 3, 'three seconds of fast typing reaches MAX');
  // Textures: three arc variants + ring + wash + four plates + the flame's two frames = 11,
  // baked once and never again (the flame alternates between its two, it does not re-bake).
  assert.equal(stats.textures, 11, `baked ${stats.textures} textures, expected exactly 11`);

  // 3 key lights + up to 8 arc slots (3 normal + the burst fan) + 4 plates + 1 wash
  // + 3 flame planes (back, front, MAX halo) = 19 at most.
  const arcSprites = desk.boardGroup.children.filter((c) => c.isSprite && arcMaps.has(c.material.map));
  assert.ok(
    arcSprites.length <= KEYBOARD_GLOW.burstArcs,
    `${arcSprites.length} arc sprites exist; the burst ceiling is ${KEYBOARD_GLOW.burstArcs}`,
  );
  assert.ok(
    desk.boardGroup.children.length <= 19,
    `boardGroup holds ${desk.boardGroup.children.length} objects, expected at most 19`,
  );
  // Typing alone never passes the normal cap; 極限突破 throws its fan past it, up to burstArcs.
  assert.ok(arcsBeforeBurst <= KEYBOARD_GLOW.maxArcs, `${arcsBeforeBurst} arcs on screen while merely typing`);
  assert.ok(burstFrame > 0, '極限突破 never fired');
  assert.ok(
    arcsAtBurst >= KEYBOARD_GLOW.burstArcMin && arcsAtBurst <= KEYBOARD_GLOW.burstArcs,
    `the 極限突破 frame threw ${arcsAtBurst} arcs`,
  );
  assert.ok(arcsEver <= KEYBOARD_GLOW.burstArcs, `${arcsEver} arcs at once, over the burst ceiling`);
  // 極限突破 really drew: both slam plates exist and several things were on screen at once.
  assert.ok(maxVisible >= 5, `at most ${maxVisible} panels were visible at once`);
  // The wash mesh is a child of the board, and only one of them exists (the flame planes are
  // meshes too, so they are told apart by their own marker).
  const meshes = desk.boardGroup.children.filter((c) => c instanceof FakeMesh);
  const washes = meshes.filter((c) => !c.userData.flameLayer);
  assert.equal(washes.length, 1, 'exactly one board wash');
  assert.ok(washes[0].visible && washes[0].material.opacity > 0.5, 'MAX lights the whole board');

  // The flame aura: two planes while typing, a third (the MAX halo) only at L3, all three on the
  // board and all three additive with a baked flame map.
  // Bake order in `ensureTextures`: arc0..2, ring, wash, flame0, flame1, then the four plates.
  const flameMaps = new Set(stats.made.slice(5, 7));
  const flameMeshes = meshes.filter((c) => c.userData.flameLayer);
  assert.deepEqual(
    flameMeshes.map((m) => m.userData.flameLayer).sort(),
    ['back', 'front', 'halo'],
    'the aura is the standing plane, the front strip and the MAX halo',
  );
  for (const mesh of flameMeshes) {
    assert.ok(mesh.visible, `${mesh.userData.flameLayer} is drawn at MAX`);
    assert.equal(mesh.material.blending, Three.AdditiveBlending, 'additive, never an opaque quad');
    assert.ok(flameMaps.has(mesh.material.map), 'every flame mesh uses one of the two baked frames');
  }
  assert.equal(flameMaps.size, 2, 'exactly two flame textures exist (one baked frame each)');
  // Scale breathing stays inside ±3 %, and the aura is wider than the keyboard.
  const back = flameMeshes.find((m) => m.userData.flameLayer === 'back');
  const worldW = desk.getBoardWidth() * KEYBOARD_GLOW.flame.widthRatio;
  assert.ok(back.scale.x >= worldW * 0.97 && back.scale.x <= worldW * 1.03, 'breathing is ±3 %');
  assert.ok(KEYBOARD_GLOW.flame.widthRatio >= 1.15, 'wider than the keyboard, per the brief');

  // The key tint follows the level ladder and never crosses into `hitColor`.
  assert.equal(tintByLevel.get(1)[0], glowColor(1));
  assert.equal(tintByLevel.get(2)[0], glowColor(2));
  assert.equal(tintByLevel.get(3)[0], glowColor(3));
  assert.ok(tintByLevel.get(1)[1] < tintByLevel.get(3)[1], 'MAX tints harder than L1');

  // Privacy mode clears everything in one frame and leaves no lit object behind.
  mount.step(dt, now, 12, true);
  for (const child of desk.boardGroup.children) {
    if (child.visible && child.material) assert.equal(child.material.opacity, 0, 'nothing left lit');
  }
  assert.deepEqual(desk.tints[desk.tints.length - 1], [0, 0], 'the key tint is cleared');
  assert.equal(mount.step(dt, now, 12, true), 0);
  // The white flash sheet used to live here; nothing of ours is parented to the scene any more.
  assert.equal(scene.children.length, 0, 'the glow draws through `boardGroup` only');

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
});

test('the idle path does no work at all', async () => {
  const { createKeyboardGlowMount } = await import('../src/local/keyboardGlow.ts');
  const { Three, stats } = makeFakeThree();
  const desk = makeFakeDesk();
  const mount = createKeyboardGlowMount({
    THREE: Three,
    scene: new FakeObject3D(),
    camera: Object.assign(new FakeObject3D(), { fov: 22, aspect: 1.4 }),
    desk,
    labels: { max: 'M', cry: 'C', burst: 'B', menacing: 'G' },
  });
  const tintsBefore = desk.tints.length;
  let now = 0;
  for (let frame = 0; frame < 600; frame += 1) {
    now += FRAME;
    assert.equal(mount.step(FRAME, now, 0, false), 0);
  }
  assert.equal(stats.textures, 0, 'ten idle seconds bake nothing');
  assert.equal(desk.boardGroup.children.length, 0, 'ten idle seconds create no objects');
  assert.equal(desk.tints.length, tintsBefore, 'ten idle seconds write no tint');
  mount.dispose();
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
    labels: { max: 'M', cry: 'C', burst: 'B', menacing: 'G' },
  });
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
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
  }
  mount.dispose();
});
