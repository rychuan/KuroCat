/**
 * LOCAL FORK — continuous-typing keyboard glow (3D engine only; the 2D engine is untouched).
 *
 * The owner's reference is a JoJo panel: a purple keyboard, white arcs, `LV.3 MAX!`, `キィイン!!`,
 * `極・限界突破!!`. Four beats, in this order, driven by how fast the user is typing:
 *
 *   1. L1 key glow  — the pressed keycap takes the level colour, a ring of light spills around it,
 *                     and the first sparse arcs start here too (short ones, roughly every other key)
 *   2. L2 arcs      — branching lightning sprites over the keys, 120–200 ms each, one per key and
 *                     longer than at L1
 *   3. L3 MAX       — the whole board washes purple, a `LV.3 MAX!` plate appears at once, the arcs
 *                     double up and get longer again, the cat perks up
 *   4. 極限突破      — once MAX has held 1 s: two plates slam down, one white frame, a small jolt
 *
 * `hitColor` is left alone: that accent is shared with the mouse wheel, the tablet and the gamepad,
 * so the glow keeps its own tint and hands it to the keyboard separately.
 *
 * Two layers, on purpose:
 *
 *   - the pure layer (`noteKeyEnergy`, `energyStep`, `levelFor`, `arcsForKey`, `glowColor`,
 *     `shouldSuppress`, `stepGlowState`, `burstNow`) is plain arithmetic with no THREE import and no
 *     `./strings` import, so `scripts/test-local-keyboard-glow.mjs` can load this file in plain Node;
 *   - the mount layer below is the only place that talks to THREE, and it receives the THREE
 *     namespace through `ctx.THREE` instead of importing it: pulling `src/local` into the menu
 *     window or the OBS browser source must not drag `three` along.
 *
 * Whether the sprites actually land inside the camera's frustum is a question a stub THREE cannot
 * answer, so `scripts/test-local-keyboard-glow-visibility.mjs` runs the real mount on the real
 * `KeyboardAndMouse3D` with a real `PerspectiveCamera` at the engine's own framing and projects
 * every element; `scripts/trace-keyboard-glow.mjs` writes the transition trace to
 * `/tmp/kurocat-keyboard-glow.log`.
 *
 * Perf contract: one `step()` per existing render frame, no rAF, no allocation in the hot path,
 * every texture baked once on first use and reused, and a step with nothing to show returns before
 * it touches anything.
 *
 * See LOCAL_FORK.md.
 */

import type * as THREE from 'three';

/**
 * Every tunable lives here; nothing below repeats a number.
 *
 * v14 retune ("随手打字就会亮"): the old table needed ~10 cps before the ramp bit at all and
 * `cpsGateLevel1: 5` locked out a hand typing at 4 cps, so in normal use the level sat at 0 and
 * neither the arcs (L2) nor a plate (L3) could ever appear. The climb is now
 *
 *     energy' = keyImpulse (per real keystroke) + (gainBase + gainCps·rate/cpsRef) · dt
 *
 * with `rate = max(engine window cps, 1/last key gap)` — the gap term is what makes the first
 * keystroke of a burst count, instead of waiting for a one-second average to fill up.
 */
export const KEYBOARD_GLOW = {
  /** Energy added by one real keystroke. One key is exactly L1 (see `up[0]`). */
  keyImpulse: 0.1,
  /** Sustained climb, energy per second at zero and per `cpsRef` keys per second. */
  gainBase: 0.03,
  gainCps: 0.85,
  cpsRef: 8,
  /** A gap longer than this means the hand stopped, so the instant rate resets to zero. */
  rateGapMaxSec: 0.6,
  /** L2 and up need a measured rate; one stray key may light L1 but never MAX. */
  gateCps: 3,
  /** Energy lost per second once the user has been quiet for `idleGraceSec`. */
  decayPerSec: 0.42,
  idleGraceSec: 0.7,
  /** Enter thresholds for L1 / L2 / L3 and the lower exit thresholds — hysteresis. */
  up: [0.1, 0.32, 0.8],
  down: [0.07, 0.25, 0.7],
  /** A level is held this long before another change may be taken. */
  dwellSec: 0.22,
  /** MAX must hold this long before 極限突破 fires; the move then cools down this long. */
  burstHoldSec: 1.0,
  burstCooldownSec: 10,
  /** Same-screen caps. */
  maxKeyLights: 3,
  maxArcs: 4,
  arcVariants: 3,
  /** Arcs start at L1, sparsely: that share of L1 keystrokes gets one. */
  arcChanceLevel1: 0.45,
  /** Arc height in board units: L1 short, then longer at L2 and L3. */
  arcBaseH: 0.2,
  arcGrowH: 0.06,
  /** Lifetimes in seconds. */
  keyLightSec: 0.34,
  arcLifeMinSec: 0.12,
  arcLifeMaxSec: 0.2,
  plateFadeSec: 0.14,
  flashSec: 0.07,
  shakeSec: 0.22,
  burstPlateSec: 1.05,
  cryPlateSec: 0.9,
  /** World units of camera jolt at 極限突破 — "轻微", per the brief. */
  shakeAmp: 0.018,
  /** Key tint per level: none, cyan, violet, near-white. */
  colors: [0x000000, 0x63e6ff, 0x9d6bff, 0xf2e9ff],

  /**
   * Plate heights, as a fraction of `getBoardWidth()` — so both layouts read the same size on the
   * owner's 420×440 window (the 108 board is fitted further from the camera, and a fixed world
   * height came out a third smaller there).
   *
   * The width is never chosen: it is `h · textureAspect`, so the type keeps the shape it was baked
   * with. v15 raised the heights because the old 0.26-unit MAX plate came out 38.6 px tall at
   * 420×440 — technically on screen, unreadable in practice.
   */
  plateHOfBoard: { max: 0.195, cry: 0.18, burst: 0.172, menacing: 0.142 },
  /**
   * Width budget for a plate, as a fraction of the board, measured at the *slam* scale (so the
   * widest frame of 極限突破 still fits). A plate whose texture aspect would exceed the budget is
   * scaled down uniformly, never squashed: `極・限界突破!!` bakes to about 5.7:1 in a real Japanese
   * font, and stretching that into a 2.8:1 quad is exactly the bug this replaces.
   */
  plateWidthBudgetOfBoard: 0.92,
  /** Bigger than life on the way in, then settled — the manga "slam". */
  slamScale: 1.55,
} as const;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

// ---------------------------------------------------------------------------------------------
// Pure layer — no THREE, no DOM. Unit-tested in scripts/test-local-keyboard-glow.mjs
// ---------------------------------------------------------------------------------------------

/** What the engine owns and hands back every frame. */
export interface GlowState {
  energy: number;
  level: number;
  /** Seconds spent at `level` — the dwell timer. */
  levelSec: number;
  /** Engine time of the last real keystroke. */
  lastKeySec: number;
  /** Keys per second inferred from the last inter-key gap (0 after a real pause). */
  keyRate: number;
  /** Seconds MAX has been held in this episode. */
  maxHoldSec: number;
  /** 極限突破 already fired while MAX has been held this time. */
  burstFired: boolean;
  /** No second 極限突破 before this engine time. */
  cooldownUntilSec: number;
}

export function createGlowState(nowSec = 0): GlowState {
  return {
    energy: 0,
    level: 0,
    // Start out owing nothing: the dwell timer only protects a level that has just been reached, so
    // the very first beat is not delayed by `dwellSec`.
    levelSec: KEYBOARD_GLOW.dwellSec,
    lastKeySec: nowSec,
    keyRate: 0,
    maxHoldSec: 0,
    burstFired: false,
    cooldownUntilSec: 0,
  };
}

/** Forget the episode but keep the cooldown, so hiding the pet cannot hand out a free 極限突破. */
export function resetGlowState(state: GlowState, nowSec: number): void {
  state.energy = 0;
  state.level = 0;
  state.levelSec = KEYBOARD_GLOW.dwellSec;
  state.lastKeySec = nowSec;
  state.keyRate = 0;
  state.maxHoldSec = 0;
  state.burstFired = false;
}

/** Sustained climb at a measured rate: `gainBase` plus `gainCps` per `cpsRef` keys per second. */
export function gainPerSec(rate: number): number {
  const r = rate > 0 ? rate : 0;
  return KEYBOARD_GLOW.gainBase + (KEYBOARD_GLOW.gainCps * r) / KEYBOARD_GLOW.cpsRef;
}

/**
 * One real keystroke: refresh the instant rate from the gap that just ended, and bank the impulse.
 *
 * The gap is the honest measure of "how fast is this hand moving right now" — a one-second count
 * cannot know anything until a whole second has filled up, which is why the old thresholds felt
 * unreachable while the keys were already flying.
 */
export function noteKeyEnergy(state: GlowState, nowSec: number): void {
  const gap = nowSec - state.lastKeySec;
  if (gap > 0 && gap <= KEYBOARD_GLOW.rateGapMaxSec) state.keyRate = 1 / gap;
  else if (gap > KEYBOARD_GLOW.rateGapMaxSec) state.keyRate = 0;
  state.energy = clamp01(state.energy + KEYBOARD_GLOW.keyImpulse);
  state.lastKeySec = nowSec;
}

/**
 * One energy tick: rises while the hand is measurably moving, holds through `idleGraceSec` after
 * the last key, then bleeds off at `decayPerSec` until it reaches zero.
 */
export function energyStep(energy: number, rate: number, idleSec: number, dt: number): number {
  if (!(dt > 0)) return clamp01(energy);
  if (idleSec > KEYBOARD_GLOW.idleGraceSec) {
    return clamp01(energy - KEYBOARD_GLOW.decayPerSec * dt);
  }
  // Below the gate nothing accumulates on its own: the impulses of a slow hunt-and-peck never add
  // up to a MAX the typist did not earn. Idle decay above still applies.
  if (rate < KEYBOARD_GLOW.gateCps) return clamp01(energy);
  return clamp01(energy + gainPerSec(rate) * dt);
}

/**
 * The level this energy earns right now.
 *
 * Rising uses `up`, falling uses `down`, so a level resting on its threshold cannot strobe; a level
 * that just changed is held for `dwellSec`; L1 is one keystroke's worth of energy, while L2 and up
 * additionally need the hand to be measurably moving (`gateCps`).
 */
export function levelFor(
  energy: number,
  prevLevel: number,
  dwellSec = Number.POSITIVE_INFINITY,
  rate = Number.POSITIVE_INFINITY,
): number {
  if (energy <= 0) return 0;
  let wanted = 0;
  for (let k = 1; k <= 3; k += 1) {
    const threshold = prevLevel < k ? KEYBOARD_GLOW.up[k - 1] : KEYBOARD_GLOW.down[k - 1];
    if (energy >= threshold) wanted = k;
  }
  // A single stray key may light L1 (it is one keycap and one ring for a third of a second), but a
  // climb past L1 has to be earned by a rate the window or the last gap can see.
  if (wanted > 1 && rate < KEYBOARD_GLOW.gateCps) wanted = Math.max(1, Math.min(wanted, prevLevel));
  // One beat at a time: a very fast hand can cross two thresholds inside one dwell window, and the
  // ladder must still be seen to pass through L2 rather than skipping straight to MAX.
  if (wanted > prevLevel + 1) wanted = prevLevel + 1;
  if (wanted !== prevLevel && dwellSec < KEYBOARD_GLOW.dwellSec) return prevLevel;
  return wanted;
}

/**
 * The quad a plate is drawn on: the texture's own aspect, scaled to a height, shrunk to a width
 * budget when the aspect is extreme enough that the height alone would leave the frame.
 *
 * Pure on purpose — `scripts/test-local-keyboard-glow.mjs` feeds it the aspects a real Japanese
 * font produces (a full-width glyph is 1 em, so `極・限界突破!!` bakes to ~5.7:1) and checks that
 * the quad never squashes and never exceeds its budget.
 */
export function labelQuadSize(
  wantH: number,
  texAspect: number,
  widthBudget = Number.POSITIVE_INFINITY,
  slamScale: number = KEYBOARD_GLOW.slamScale,
): { w: number; h: number } {
  const aspect = Number.isFinite(texAspect) && texAspect > 0 ? texAspect : 1;
  // The budget covers the biggest frame the plate is ever drawn at, so divide it back out.
  const budget =
    Number.isFinite(widthBudget) && widthBudget > 0
      ? widthBudget / (Number.isFinite(slamScale) && slamScale > 0 ? slamScale : 1)
      : Number.POSITIVE_INFINITY;
  const h = Math.min(Math.max(0, wantH), budget / aspect);
  return { w: h * aspect, h };
}

/** How many arcs one keystroke draws at a level: none, maybe one at L1, then one, then two. */
export function arcsForKey(level: number, rnd: number): number {
  if (level <= 0) return 0;
  if (level === 1) return rnd < KEYBOARD_GLOW.arcChanceLevel1 ? 1 : 0;
  if (level === 2) return 1;
  return 2;
}

/** Arc height in board units — short at L1, longer at L2, longest at L3. */
export function arcHeight(level: number): number {
  const k = Math.min(2, Math.max(0, level - 1));
  return KEYBOARD_GLOW.arcBaseH + KEYBOARD_GLOW.arcGrowH * k;
}

/** Key-tint colour for a level (0 = no tint). */
export function glowColor(level: number): number {
  const idx = Math.max(0, Math.min(3, Math.floor(level)));
  return KEYBOARD_GLOW.colors[idx];
}

/**
 * Tint for the floating key label (`spawnKeyPopup`), as a *light* blend of the level colour: the
 * label sheet is a pale card with dark type, so a full-strength violet would swallow the letter.
 */
export function popupTint(level: number): number {
  if (level < 2) return 0xffffff;
  const base = glowColor(level);
  const k = 0.35; // how much of the level colour the white card takes
  const mix = (channel: number): number => Math.round(255 * (1 - k) + channel * k);
  const r = mix((base >> 16) & 0xff);
  const g = mix((base >> 8) & 0xff);
  const b = mix(base & 0xff);
  return (r << 16) | (g << 8) | b;
}

/** How hard the key tint bites per level — L1 is a hint, MAX is unmistakable. */
export function glowTintMix(level: number): number {
  if (level <= 0) return 0;
  if (level === 1) return 0.34;
  if (level === 2) return 0.58;
  return 0.8;
}

/**
 * Privacy mode means a password is being typed: the glow is off, at once, no fade. The settings
 * switch is the same answer for another reason. One predicate so the two cannot drift apart.
 */
export function shouldSuppress(privacyMode: boolean, enabled = true): boolean {
  return privacyMode || !enabled;
}

/**
 * 極限突破 gate: fires once per MAX episode, only after MAX has held `maxHoldSec`, and never before
 * the cooldown has run out. Mutates the counters it owns; answers whether to fire this frame.
 */
export function burstNow(state: GlowState, nowSec: number, dt: number): boolean {
  if (state.level < 3) {
    state.maxHoldSec = 0;
    state.burstFired = false;
    return false;
  }
  state.maxHoldSec += dt > 0 ? dt : 0;
  if (state.burstFired || state.maxHoldSec < KEYBOARD_GLOW.burstHoldSec) return false;
  if (nowSec < state.cooldownUntilSec) return false;
  state.burstFired = true;
  state.cooldownUntilSec = nowSec + KEYBOARD_GLOW.burstCooldownSec;
  return true;
}

export interface GlowFrame {
  level: number;
  burst: boolean;
  /** The rate the climb actually used this frame — `max(window cps, last key gap)`. */
  rate: number;
}

/**
 * The whole pure pipeline for one frame: energy, level (with dwell), then the 極限突破 decision.
 * The mount layer only draws what this says.
 */
export function stepGlowState(
  state: GlowState,
  nowSec: number,
  cps: number,
  dt: number,
  opts: { privacyMode: boolean; enabled?: boolean },
): GlowFrame {
  if (shouldSuppress(opts.privacyMode, opts.enabled ?? true)) {
    resetGlowState(state, nowSec);
    return { level: 0, burst: false, rate: 0 };
  }

  const idleSec = Math.max(0, nowSec - state.lastKeySec);
  // The engine's one-second window is the sustained signal; the last key gap is the instant one.
  // Whichever says "faster" is what the hand is doing, and the faster one is what the eye reads.
  const rate = Math.max(cps, state.keyRate);
  state.energy = energyStep(state.energy, rate, idleSec, dt);

  // The gate reads the instant rate when there is one: the one-second window is quantised, so a
  // steady 2 cps hand can read 3 on the frame a key falls off the end of it, and a quantisation
  // wobble must not buy a level. With no instant rate (first key of a burst) the window answers.
  const gateRate = state.keyRate > 0 ? state.keyRate : cps;

  const prev = state.level;
  const next = levelFor(state.energy, prev, state.levelSec, gateRate);
  if (next !== prev) {
    state.level = next;
    state.levelSec = 0;
    if (next < 3) {
      state.maxHoldSec = 0;
      state.burstFired = false;
    }
  } else if (dt > 0) {
    state.levelSec += dt;
  }

  return { level: state.level, burst: burstNow(state, nowSec, dt), rate };
}

// ---------------------------------------------------------------------------------------------
// The settings switch. Read from the `kuro-settings` event (and pulled once) so no upstream hot
// file needs a line for it. `@tauri-apps/api` is imported lazily, like mediaWiring.ts, so importing
// `src/local` stays safe in Node and in the OBS browser source.
// ---------------------------------------------------------------------------------------------

let keyboardGlowOn = true;
let glowSettingSubscribed = false;

/** Is the keyboard glow allowed right now? Default true, matching `config.rs`. */
export function keyboardGlowEnabled(): boolean {
  return keyboardGlowOn;
}

/** Subscribe once, lazily: `keyboardGlow: false` in settings turns the whole effect off. */
export function attachKeyboardGlowSetting(): void {
  if (glowSettingSubscribed) return;
  glowSettingSubscribed = true;
  void (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      await listen<{ keyboardGlow?: boolean }>('kuro-settings', (ev) => {
        keyboardGlowOn = ev.payload?.keyboardGlow !== false;
      });
      const { invoke } = await import('@tauri-apps/api/core');
      const current = await invoke<{ keyboardGlow?: boolean }>('get_settings');
      keyboardGlowOn = current?.keyboardGlow !== false;
    } catch {
      // Not inside Tauri (Node tests, a plain browser): the default stays on.
    }
  })();
}

// ---------------------------------------------------------------------------------------------
// Trace. Default on, cheap, and disposable: it only ever runs on a transition (a level change, an
// arc, a plate's first appearance, the 極限突破), never per frame, and it builds no objects in the
// hot path. The sink is injectable so a driver script can point it at
// /tmp/kurocat-keyboard-glow.log; the default just writes to the console (the packaged app's
// webview has no filesystem, so that is where the running app's copy lands).
// ---------------------------------------------------------------------------------------------

export type GlowTraceSink = (line: string) => void;

// ---------------------------------------------------------------------------------------------
// The debug knobs (`src/local/glowDebug.ts` writes them over the Tauri bridge). They live here
// rather than in their own module because this file has to stay loadable in plain Node for
// `scripts/test-local-keyboard-glow.mjs`: it has no runtime import besides the type-only `three`,
// and Node's type stripping does not resolve an extensionless relative specifier.
// ---------------------------------------------------------------------------------------------

/** All of them default to "off", so importing this module can never change what the app draws. */
export const glowControl = {
  /** `0`–`3` pins the level; `null` = the energy ladder decides, as always. */
  forcedLevel: null as number | null,
  /** Set by `burst` in the force file, consumed by the next frame. */
  forcedBurst: false,
  /** Second destination for a trace line (the packaged app's `/tmp` log); `null` when unset. */
  traceFile: null as ((line: string) => void) | null,
};

/** Pin the level, or `null` to go back to the energy ladder. Out-of-range input is ignored. */
export function setForcedGlowLevel(level: number | null): void {
  if (level === null) {
    glowControl.forcedLevel = null;
    glowControl.forcedBurst = false;
    return;
  }
  if (!Number.isFinite(level)) return;
  const whole = Math.round(level);
  if (whole < 0 || whole > 3) return;
  glowControl.forcedLevel = whole;
}

/** Ask for one 極限突破 on the next frame. */
export function requestForcedGlowBurst(): void {
  glowControl.forcedBurst = true;
}

/** Take the pending burst, if any — one caller, one frame, once. */
export function takeForcedGlowBurst(): boolean {
  if (!glowControl.forcedBurst) return false;
  glowControl.forcedBurst = false;
  return true;
}

/** Install (or clear) the `/tmp` trace destination. */
export function setGlowTraceFile(sink: ((line: string) => void) | null): void {
  glowControl.traceFile = sink;
}

const defaultTraceSink: GlowTraceSink = (line) => {
  try {
    if (typeof console !== 'undefined' && typeof console.log === 'function') console.log(line);
  } catch {
    // A missing console must never cost a frame.
  }
  // The packaged app's copy on disk, installed by `src/local/glowDebug.ts`. It is read here rather
  // than captured so a sink installed after the first line still receives the next one.
  try {
    glowControl.traceFile?.(line);
  } catch {
    // A broken log must never cost a frame either.
  }
};

let traceSink: GlowTraceSink = defaultTraceSink;

/** Install a sink (a driver that appends to /tmp), or pass `null` to go back to the console. */
export function setGlowTraceSink(sink: GlowTraceSink | null): void {
  traceSink = sink ?? defaultTraceSink;
}

// ---------------------------------------------------------------------------------------------
// Mount layer — the only THREE code in this module.
// ---------------------------------------------------------------------------------------------

/** The sliver of `KeyboardAndMouse3D` the glow needs (structural, so this file does not import it). */
export interface KeyboardGlowDesk {
  readonly boardGroup: THREE.Object3D;
  keyTopWorld(id: string, out?: THREE.Vector3): THREE.Vector3;
  getBoardWidth(): number;
  /** Y of the keycap tops in board-local space — where the MAX wash lies. */
  keyCapTopY(): number;
  /** Level-driven keycap tint, deliberately separate from the shared `hitColor` accent. */
  setGlowTint(hex: number, mix: number): void;
}

/** The four JoJo strings, read by the locale-aware getter in `src/local/strings.ts`. */
export interface KeyboardGlowLabels {
  max: string;
  cry: string;
  burst: string;
  menacing: string;
}

export interface KeyboardGlowContext {
  /** Injected so `three` never enters this module's import graph. */
  THREE: typeof import('three');
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  desk: KeyboardGlowDesk;
  labels: KeyboardGlowLabels;
}

export interface KeyboardGlowMount {
  /** Feed one real keystroke (never a repeat, never a synthetic one). */
  noteKey(keyId: string, nowSec: number): void;
  /** Tint a key-label sprite for the current level; a no-op below L2. */
  tintKeyPopup(material: { color: { setHex(hex: number): unknown } }): void;
  /** One frame. Returns the level so the engine can perk the cat up at MAX. */
  step(dt: number, nowSec: number, cps: number, privacyMode: boolean): number;
  readonly level: number;
  readonly energy: number;
  dispose(): void;
}

export function ensureKeyboardGlow(
  existing: KeyboardGlowMount | null,
  ctx: KeyboardGlowContext,
): KeyboardGlowMount {
  return existing ?? createKeyboardGlowMount(ctx);
}

interface PooledSprite {
  sprite: THREE.Sprite;
  life: number;
  max: number;
  /** Natural size in board-local units; scale animations multiply this, never themselves. */
  baseW: number;
  baseH: number;
  baseY: number;
}

/** Slot factories for `recycle`; module-level so a keystroke allocates nothing. */
function makeKeyLightSlot(sprite: THREE.Sprite): PooledSprite {
  sprite.name = 'kuroGlowKeyLight';
  return {
    sprite,
    life: 0,
    max: KEYBOARD_GLOW.keyLightSec,
    baseW: 0.08,
    baseH: 0.08,
    baseY: 0,
  };
}

function makeArcSlot(sprite: THREE.Sprite): PooledSprite {
  sprite.name = 'kuroGlowArc';
  return {
    sprite,
    life: 0,
    max: KEYBOARD_GLOW.arcLifeMaxSec,
    baseW: 0.2,
    baseH: 0.3,
    baseY: 0,
  };
}

interface LabelSlot {
  sprite: THREE.Sprite;
  baseW: number;
  baseH: number;
  baseY: number;
}

const PENDING_SLOTS = 3;

/**
 * The energy the meter shows while a level is forced. Mid-band on purpose, so a forced frame looks
 * exactly like an earned one: 0.20 reads as L1, 0.55 as L2, 0.95 as MAX.
 */
const FORCED_ENERGIES = [0, 0.2, 0.55, 0.95];

export function createKeyboardGlowMount(ctx: KeyboardGlowContext): KeyboardGlowMount {
  const T = ctx.THREE;
  const scene = ctx.scene;
  const camera = ctx.camera;
  const desk = ctx.desk;
  const boardGroup = desk.boardGroup;
  attachKeyboardGlowSetting();

  const state = createGlowState(0);

  // The /tmp trace and the `/tmp/kurocat-glow-force` switch, both no-ops outside Tauri.
  void import('./glowDebug.ts').then((m) => m.installGlowDebug()).catch(() => {});

  // ---- lazily baked resources: nothing exists until the first typed key -----------------------
  let textures: Map<string, THREE.CanvasTexture> | null = null;
  const keyLights: PooledSprite[] = [];
  const arcs: PooledSprite[] = [];
  let maxPlate: LabelSlot | null = null;
  let menacing: LabelSlot | null = null;
  let cryPlate: LabelSlot | null = null;
  let burstPlate: LabelSlot | null = null;
  let boardWash: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  let flash: THREE.Sprite | null = null;

  let visible = false;
  let broken = false;
  let suppressed = false;
  let shakeLeft = 0;
  let flashLeft = 0;
  let cryLeft = 0;
  let burstLeft = 0;
  let menacingUntil = 0;
  let menacingNextSec = 0;

  // ---- scratch (no per-frame allocation) ------------------------------------------------------
  const tmpWorld = new T.Vector3();
  const tmpLocal = new T.Vector3();
  const shakeOffset = new T.Vector3();
  const shakeBase = new T.Vector3();
  const shakeExpect = new T.Vector3();
  const forward = new T.Vector3();

  // ---- trace scratch: only ever touched on a transition ---------------------------------------
  const traced = new Set<string>();
  let traceT = 0;
  let traceLevel = 0;
  let traceEnergy = 0;
  let traceCps = 0;
  const trace = (event: string, note = ''): void => {
    traceSink(
      `t=${traceT.toFixed(3)} event=${event} level=${traceLevel} energy=${traceEnergy.toFixed(3)} cps=${traceCps.toFixed(1)}${note}`,
    );
  };
  /** Fire a line the first time only — "四块字牌首次出现", the arc pool, and so on. */
  const traceOnce = (key: string, event: string, note = ''): void => {
    if (traced.has(key)) return;
    traced.add(key);
    trace(event, note);
  };

  // ---- pending keystrokes: a fixed 3-slot ring, so typing never allocates ---------------------
  const pendingIds: string[] = ['', '', ''];
  const pendingTimes = [0, 0, 0];
  let pendingCount = 0;
  let pendingHead = 0;

  const anchorToBoard = (obj: THREE.Object3D): void => {
    // A layout rebuild empties `boardGroup`, so put the object back if that ever happened.
    if (obj.parent !== boardGroup) boardGroup.add(obj);
  };

  const liveCount = (pool: PooledSprite[]): number => {
    let n = 0;
    for (let i = 0; i < pool.length; i += 1) if (pool[i].life > 0) n += 1;
    return n;
  };

  const ensureTextures = (): Map<string, THREE.CanvasTexture> => {
    if (textures) return textures;
    const made = new Map<string, THREE.CanvasTexture>();
    for (let v = 0; v < KEYBOARD_GLOW.arcVariants; v += 1) made.set(`arc${v}`, bakeArcTexture(T, v));
    made.set('ring', bakeRingTexture(T));
    made.set('wash', bakeWashTexture(T));
    made.set('white', bakeSolidTexture(T));
    made.set('max', bakeLabelTexture(T, ctx.labels.max, 'max'));
    made.set('cry', bakeLabelTexture(T, ctx.labels.cry, 'cry'));
    made.set('burst', bakeLabelTexture(T, ctx.labels.burst, 'burst'));
    made.set('menacing', bakeLabelTexture(T, ctx.labels.menacing, 'menacing'));
    textures = made;
    return made;
  };

  /**
   * A baked label's own `canvas.width / canvas.height`, remembered on first use.
   *
   * The type width depends on the string and the font, so the only honest source for it is the
   * canvas the text was baked into. A plate is then built from this instead of from a hard-coded
   * pair, which is what squashed it before.
   */
  const labelAspectCache = new Map<string, number>();
  const labelTextureAspect = (key: string): number => {
    const cached = labelAspectCache.get(key);
    if (cached !== undefined) return cached;
    const image = ensureTextures().get(key)?.image as { width?: number; height?: number } | undefined;
    const w = Number(image?.width ?? 0);
    const h = Number(image?.height ?? 0);
    const aspect = w > 0 && h > 0 ? w / h : 2.8; // 2.8 = the old fixed quad, a safe shape
    labelAspectCache.set(key, aspect);
    return aspect;
  };

  const addSprite = (tex: THREE.Texture, order: number): THREE.Sprite => {
    const mat = new T.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity: 0,
    });
    const sprite = new T.Sprite(mat);
    sprite.visible = false;
    sprite.renderOrder = order;
    return sprite;
  };

  /** Board-local position of a keycap top (no allocation; `keyTopWorld` refreshes the matrix). */
  const keyTopLocal = (keyId: string, out: THREE.Vector3): THREE.Vector3 => {
    desk.keyTopWorld(keyId, tmpWorld);
    out.copy(tmpWorld);
    boardGroup.worldToLocal(out);
    return out;
  };

  const recycle = (pool: PooledSprite[], cap: number, tex: THREE.Texture, make: (s: THREE.Sprite) => PooledSprite): PooledSprite => {
    for (let i = 0; i < cap; i += 1) {
      if (!pool[i]) {
        const sprite = addSprite(tex, 46);
        anchorToBoard(sprite);
        pool[i] = make(sprite);
      }
      if (pool[i].life <= 0) return pool[i];
    }
    let oldest = pool[0];
    for (let i = 1; i < cap; i += 1) if (pool[i].life < oldest.life) oldest = pool[i];
    return oldest;
  };

  const spawnKeyLight = (keyId: string, level: number): void => {
    const ring = ensureTextures().get('ring')!;
    const slot = recycle(keyLights, KEYBOARD_GLOW.maxKeyLights, ring, makeKeyLightSlot);
    // ~2.3 keycap widths across, so the ring spills past the cap instead of hiding under it.
    const keyW = Math.max(0.16, desk.getBoardWidth() * 0.10);
    slot.baseW = keyW * (1.35 + 0.25 * Math.min(2, Math.max(0, level - 1)));
    slot.baseH = slot.baseW;
    keyTopLocal(keyId, tmpLocal);
    slot.baseY = tmpLocal.y;
    slot.sprite.position.set(tmpLocal.x, tmpLocal.y, tmpLocal.z);
    slot.sprite.scale.set(slot.baseW, slot.baseH, 1);
    slot.sprite.material.opacity = 0.9;
    slot.sprite.visible = true;
    slot.max = KEYBOARD_GLOW.keyLightSec;
    slot.life = slot.max;
  };

  const spawnArc = (keyId: string, level: number, index: number): void => {
    const variant = Math.floor(Math.random() * KEYBOARD_GLOW.arcVariants) % KEYBOARD_GLOW.arcVariants;
    const tex = ensureTextures().get(`arc${variant}`)!;
    const poolEmpty = arcs.length === 0;
    const slot = recycle(arcs, KEYBOARD_GLOW.maxArcs, tex, makeArcSlot);
    if (poolEmpty) traceOnce('arc-pool', '电弧池创建');
    slot.sprite.material.map = tex;
    // L1 arcs are short; L2 and L3 arcs are longer, and L3 draws two of them per key.
    const height = arcHeight(level);
    slot.baseH = height;
    slot.baseW = height * 0.5;
    keyTopLocal(keyId, tmpLocal);
    // The second arc of a pair is nudged sideways so the two do not sit on top of each other.
    const spread = index > 0 ? (Math.random() - 0.5) * 0.5 : 0;
    slot.baseY = tmpLocal.y + height * 0.42;
    slot.sprite.position.set(tmpLocal.x + spread * height, slot.baseY, tmpLocal.z);
    slot.sprite.scale.set(slot.baseW, slot.baseH, 1);
    slot.sprite.material.rotation = (Math.random() - 0.5) * 0.55;
    slot.sprite.material.opacity = 0.95;
    slot.sprite.visible = true;
    // 120–200 ms per the brief.
    slot.max =
      KEYBOARD_GLOW.arcLifeMinSec +
      Math.random() * (KEYBOARD_GLOW.arcLifeMaxSec - KEYBOARD_GLOW.arcLifeMinSec);
    slot.life = slot.max;
    trace('生成电弧', ` slot=${arcs.indexOf(slot) + 1} h=${height.toFixed(2)}`);
  };

  const makeLabel = (key: string, wantH: number, x: number, y: number): LabelSlot => {
    const sprite = addSprite(ensureTextures().get(key)!, 52);
    sprite.name = `kuroGlowPlate:${key}`;
    sprite.position.set(x, y, 0.34);
    // The quad takes the *texture's* aspect and scales uniformly: a fixed w/h pair squashes the
    // type, which is what made the plates look like they had been squeezed 50% sideways.
    const { w, h } = labelQuadSize(
      wantH,
      labelTextureAspect(key),
      desk.getBoardWidth() * KEYBOARD_GLOW.plateWidthBudgetOfBoard,
    );
    sprite.scale.set(w, h, 1);
    anchorToBoard(sprite);
    return { sprite, baseW: w, baseH: h, baseY: y };
  };

  const ensureMaxPlate = (): LabelSlot => {
    if (!maxPlate) {
      const boardW = desk.getBoardWidth();
      // Nudged inwards from 0.30·boardW: the plate is wider now, and its right edge has to stay
      // clear of the frame at the slam scale.
      maxPlate = makeLabel('max', KEYBOARD_GLOW.plateHOfBoard.max * boardW, boardW * 0.24, 0.34);
    }
    return maxPlate;
  };

  const ensureMenacing = (): LabelSlot => {
    if (!menacing) {
      const boardW = desk.getBoardWidth();
      menacing = makeLabel(
        'menacing',
        KEYBOARD_GLOW.plateHOfBoard.menacing * boardW,
        -boardW * 0.23,
        0.35,
      );
    }
    return menacing;
  };

  const ensureCry = (): LabelSlot => {
    if (!cryPlate) {
      cryPlate = makeLabel(
        'cry',
        KEYBOARD_GLOW.plateHOfBoard.cry * desk.getBoardWidth(),
        0,
        0.55,
      );
    }
    return cryPlate;
  };

  const ensureBurst = (): LabelSlot => {
    if (!burstPlate) {
      burstPlate = makeLabel(
        'burst',
        KEYBOARD_GLOW.plateHOfBoard.burst * desk.getBoardWidth(),
        0.05,
        0.34,
      );
    }
    return burstPlate;
  };

  const ensureWash = (): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> => {
    if (boardWash) return boardWash;
    const boardW = desk.getBoardWidth();
    const geo = new T.PlaneGeometry(boardW * 1.04, boardW * 0.42);
    const mat = new T.MeshBasicMaterial({
      map: ensureTextures().get('wash')!,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity: 0,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.name = 'kuroGlowWash';
    mesh.rotation.x = -Math.PI / 2;
    // Just above the tallest keycap, whatever the layout and finish are.
    mesh.position.set(0, desk.keyCapTopY() + 0.006, 0.02);
    mesh.visible = false;
    // 12 is far below every plate (52) and every arc (46), so the additive layer can never paint
    // over them; and because they all depthTest:false, nothing in the scene can eat them either.
    mesh.renderOrder = 12;
    anchorToBoard(mesh);
    boardWash = mesh;
    return mesh;
  };

  const ensureFlash = (): THREE.Sprite => {
    if (flash) return flash;
    flash = addSprite(ensureTextures().get('white')!, 60);
    flash.name = 'kuroGlowFlash';
    flash.position.set(0, 0, 0);
    scene.add(flash);
    return flash;
  };

  // ---- camera jolt: translate only, and every frame starts by taking our previous offset back
  // out. The engine re-seats `camera.position` (framing + lookAt) whenever its framing key changes
  // — which includes every frame of an orbit — so "subtract what I added" is not safe on its own:
  // on a re-seat frame our offset is already gone and subtracting would shift the view for good.
  // So we only undo when the camera is still exactly where we left it.
  const restoreShake = (): void => {
    if (shakeOffset.lengthSq() === 0) return;
    shakeExpect.copy(shakeBase).add(shakeOffset);
    if (camera.position.distanceToSquared(shakeExpect) < 1e-12) camera.position.copy(shakeBase);
    // Otherwise the engine re-seated the camera this frame and none of our offset survives: leave
    // its framing alone. Either way nothing of ours is in `camera.position` after this line.
    shakeOffset.set(0, 0, 0);
  };

  const applyShake = (dt: number, level: number): void => {
    restoreShake();
    if (shakeLeft <= 0 || level < 3) {
      shakeLeft = 0;
      return;
    }
    shakeLeft = Math.max(0, shakeLeft - dt);
    const k = shakeLeft / KEYBOARD_GLOW.shakeSec;
    shakeBase.copy(camera.position);
    shakeOffset.set(
      (Math.random() - 0.5) * 2 * KEYBOARD_GLOW.shakeAmp * k,
      (Math.random() - 0.5) * 2 * KEYBOARD_GLOW.shakeAmp * k,
      0,
    );
    camera.position.add(shakeOffset);
  };

  const applyFlash = (dt: number): void => {
    if (flashLeft <= 0) return;
    const sheet = ensureFlash();
    // The trigger frame is the white one: read the envelope before this frame's decay.
    const envelope = flashLeft / KEYBOARD_GLOW.flashSec;
    flashLeft = Math.max(0, flashLeft - dt);
    // Refresh the camera's world matrix: the engine re-seats position and lookAt without rebuilding
    // it, and a stale matrix would put the sheet a frame behind an orbit. Four frames per burst.
    camera.updateMatrixWorld();
    camera.getWorldDirection(forward);
    sheet.position.copy(camera.position).addScaledVector(forward, 0.7);
    const halfH = Math.tan((camera.fov * Math.PI) / 360) * 0.7 * 1.2;
    sheet.scale.set(halfH * 2 * Math.max(1, camera.aspect), halfH * 2, 1);
    sheet.material.opacity = 0.88 * envelope;
    sheet.visible = true;
    if (flashLeft <= 0) {
      sheet.visible = false;
      sheet.material.opacity = 0;
    }
  };

  const animateSlam = (slot: LabelSlot | null, dt: number, left: number, life: number): void => {
    if (!slot) return;
    if (left <= 0) {
      if (slot.sprite.visible) slot.sprite.visible = false;
      return;
    }
    const u = 1 - left / life;
    const land = Math.min(1, u / 0.16);
    const fade = u > 0.72 ? 1 - (u - 0.72) / 0.28 : 1;
    slot.sprite.position.y = slot.baseY + (1 - land) * 0.22;
    const s = KEYBOARD_GLOW.slamScale - (KEYBOARD_GLOW.slamScale - 1) * land;
    slot.sprite.scale.set(slot.baseW * s, slot.baseH * s, 1);
    slot.sprite.material.opacity = Math.max(0, fade);
    slot.sprite.visible = fade > 0.01;
  };

  /** Bring every visual back to "off". Cheap, and only called on a transition. */
  const resetVisuals = (): void => {
    for (let i = 0; i < keyLights.length; i += 1) {
      const slot = keyLights[i];
      slot.life = 0;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
    for (let i = 0; i < arcs.length; i += 1) {
      const slot = arcs[i];
      slot.life = 0;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
    for (const slot of [maxPlate, menacing, cryPlate, burstPlate]) {
      if (!slot) continue;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
    if (boardWash) {
      boardWash.visible = false;
      boardWash.material.opacity = 0;
    }
    if (flash) {
      flash.visible = false;
      flash.material.opacity = 0;
    }
    flashLeft = 0;
    cryLeft = 0;
    burstLeft = 0;
    shakeLeft = 0;
    menacingUntil = 0;
    applyShake(0, 0);
    desk.setGlowTint(0, 0);
    visible = false;
  };

  const reattachAll = (): void => {
    for (const pool of [keyLights, arcs]) {
      for (let i = 0; i < pool.length; i += 1) if (pool[i].sprite.parent !== boardGroup) boardGroup.add(pool[i].sprite);
    }
    for (const slot of [maxPlate, menacing, cryPlate, burstPlate]) {
      if (slot && slot.sprite.parent !== boardGroup) boardGroup.add(slot.sprite);
    }
    if (boardWash && boardWash.parent !== boardGroup) boardGroup.add(boardWash);
  };

  const drainPending = (nowSec: number, level: number): void => {
    while (pendingCount > 0) {
      const keyId = pendingIds[pendingHead];
      const at = pendingTimes[pendingHead];
      pendingIds[pendingHead] = '';
      pendingHead = (pendingHead + 1) % PENDING_SLOTS;
      pendingCount -= 1;
      if (!keyId) continue;
      if (nowSec - at > 0.25) continue; // a key queued before a stall, not worth drawing now
      spawnKeyLight(keyId, level);
      // Arcs start at L1 (sparse, short) and get denser and longer at L2/L3. Previously they were
      // L2-only, which — with the old thresholds — meant they were never reached at all.
      const howMany = arcsForKey(level, Math.random());
      for (let i = 0; i < howMany; i += 1) spawnArc(keyId, level, i);
    }
  };

  const stepInner = (dt: number, nowSec: number, cps: number, privacyMode: boolean): number => {
    const enabled = keyboardGlowEnabled();
    if (shouldSuppress(privacyMode, enabled)) {
      // Told once per suppression, not once per frame: this is the line that explains an empty
      // screen while the owner is typing, so it has to be in the log.
      if (!suppressed) {
        suppressed = true;
        traceT = nowSec;
        traceLevel = state.level;
        traceEnergy = state.energy;
        traceCps = 0;
        trace('被抑制', ` privacy=${privacyMode} enabled=${enabled}`);
      }
      if (visible) resetVisuals();
      resetGlowState(state, nowSec);
      pendingCount = 0;
      pendingHead = 0;
      return 0;
    }
    suppressed = false;

    const prevLevelForTrace = state.level;
    const frame = stepGlowState(state, nowSec, cps, dt, { privacyMode: false, enabled: true });
    let level = frame.level;
    let burst = frame.burst;

    // The `/tmp/kurocat-glow-force` switch (see glowDebug.ts). It pins the level the energy ladder
    // produced, and everything downstream — key tint, arcs, plates, wash, jolt — follows `level`,
    // so one override here is the whole feature. Removing the file answers `null` and the ladder
    // takes over on the next frame.
    if (glowControl.forcedLevel !== null) {
      level = glowControl.forcedLevel;
      state.level = level;
      state.energy = FORCED_ENERGIES[level];
      state.levelSec = KEYBOARD_GLOW.dwellSec;
      // A pinned level is not an earned one: the MAX-hold rule does not accumulate while the switch
      // is on, so `echo 3` gives a steady MAX with no jolt every ten seconds, and `echo burst` is
      // the only thing that slams. Without this the switch would keep firing 極限突破 on its own
      // cooldown, which is not what "触发一次" means.
      state.maxHoldSec = 0;
      state.burstFired = false;
      burst = takeForcedGlowBurst();
    }

    // Trace scratch: the line writers read these, so no per-frame string work happens.
    traceT = nowSec;
    traceLevel = level;
    traceEnergy = state.energy;
    traceCps = frame.rate;
    if (level !== prevLevelForTrace) {
      if (level > prevLevelForTrace) trace(`升到L${level}`, glowControl.forcedLevel !== null ? ' forced=1' : '');
      else trace(`降回L${level}`, glowControl.forcedLevel !== null ? ' forced=1' : '');
    }

    // Nothing to draw and nothing on screen: the zero-cost path (no objects, no writes).
    if (level === 0 && pendingCount === 0 && !visible) return 0;

    // A layout or finish change rebuilds `boardGroup` from scratch; put our sprites back if that
    // happened while the glow was live (cheap: only runs on frames that draw something).
    reattachAll();
    drainPending(nowSec, level);

    // Level-driven key tint; the keyboard keeps `hitColor` for everything else.
    desk.setGlowTint(glowColor(level), glowTintMix(level));

    // L1 light rings under the pressed keys.
    for (let i = 0; i < keyLights.length; i += 1) {
      const slot = keyLights[i];
      if (slot.life <= 0) {
        if (slot.sprite.visible) slot.sprite.visible = false;
        continue;
      }
      slot.life = Math.max(0, slot.life - dt);
      const u = 1 - slot.life / slot.max;
      const grow = 1 + 0.45 * u;
      slot.sprite.scale.set(slot.baseW * grow, slot.baseH * grow, 1);
      slot.sprite.material.opacity = 0.9 * (1 - u) * (1 - u);
      if (slot.life <= 0) slot.sprite.visible = false;
    }

    // L2 arcs (the pool is the same-screen cap).
    for (let i = 0; i < arcs.length; i += 1) {
      const slot = arcs[i];
      if (slot.life <= 0) {
        if (slot.sprite.visible) slot.sprite.visible = false;
        continue;
      }
      slot.life = Math.max(0, slot.life - dt);
      const u = 1 - slot.life / slot.max;
      slot.sprite.material.opacity = 0.95 * (1 - u * u);
      slot.sprite.scale.set(slot.baseW * (1 + 0.18 * u), slot.baseH * (1 + 0.18 * u), 1);
      if (slot.life <= 0) slot.sprite.visible = false;
    }

    // L3: the whole board takes the violet wash, the plate fades in, ゴゴゴ… flickers beside it.
    if (level >= 3) {
      const plate = ensureMaxPlate();
      plate.sprite.visible = true;
      plate.sprite.material.opacity = Math.min(1, plate.sprite.material.opacity + dt / KEYBOARD_GLOW.plateFadeSec);
      traceOnce('plate-max', '出现MAX字牌');
      const wash = ensureWash();
      wash.visible = true;
      wash.material.opacity = Math.min(0.85, wash.material.opacity + (dt / KEYBOARD_GLOW.plateFadeSec) * 0.85);
      if (nowSec >= menacingNextSec) {
        menacingNextSec = nowSec + 0.45;
        menacingUntil = nowSec + 0.4;
        const tag = ensureMenacing();
        tag.sprite.position.set(
          -desk.getBoardWidth() * 0.26 + (Math.random() - 0.5) * 0.05,
          tag.baseY + Math.random() * 0.05,
          0.34,
        );
      }
      if (nowSec < menacingUntil) {
        const tag = ensureMenacing();
        tag.sprite.visible = true;
        tag.sprite.material.opacity = 0.6;
        traceOnce('plate-menacing', '出现ゴゴゴ字牌');
      } else if (menacing && menacing.sprite.visible) {
        menacing.sprite.visible = false;
      }
    } else {
      for (const slot of [maxPlate, menacing]) {
        if (!slot || !slot.sprite.visible) continue;
        slot.sprite.material.opacity = Math.max(
          0,
          slot.sprite.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec,
        );
        if (slot.sprite.material.opacity <= 0) slot.sprite.visible = false;
      }
      if (boardWash && boardWash.visible) {
        boardWash.material.opacity = Math.max(
          0,
          boardWash.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec,
        );
        if (boardWash.material.opacity <= 0) boardWash.visible = false;
      }
      menacingUntil = 0;
    }

    // 極限突破: both plates slam down, one white frame, a small jolt.
    if (burst) {
      ensureCry().sprite.visible = true;
      ensureBurst().sprite.visible = true;
      cryLeft = KEYBOARD_GLOW.cryPlateSec;
      burstLeft = KEYBOARD_GLOW.burstPlateSec;
      shakeLeft = KEYBOARD_GLOW.shakeSec;
      flashLeft = KEYBOARD_GLOW.flashSec;
      traceOnce('plate-cry', '出现キィイン字牌');
      traceOnce('plate-burst', '出现極限突破字牌');
      trace('極限突破');
    }
    animateSlam(cryPlate, dt, cryLeft, KEYBOARD_GLOW.cryPlateSec);
    animateSlam(burstPlate, dt, burstLeft, KEYBOARD_GLOW.burstPlateSec);
    if (cryLeft > 0) cryLeft = Math.max(0, cryLeft - dt);
    if (burstLeft > 0) burstLeft = Math.max(0, burstLeft - dt);

    // The jolt first, the flash second: the sheet is placed along the camera's own axis, so it has
    // to read the position the renderer is about to use, not last frame's.
    applyShake(dt, level);
    applyFlash(dt);

    visible =
      level > 0 ||
      liveCount(keyLights) > 0 ||
      liveCount(arcs) > 0 ||
      cryLeft > 0 ||
      burstLeft > 0 ||
      flashLeft > 0 ||
      shakeLeft > 0;
    if (!visible) resetVisuals();
    return level;
  };

  /**
   * A decoration must never take the pet's render loop down with it. Anything thrown while drawing
   * (a canvas that refuses a 2d context, a driver that dislikes one of the textures) switches the
   * effect off for the rest of the session instead of propagating into `update()`.
   */
  const step = (dt: number, nowSec: number, cps: number, privacyMode: boolean): number => {
    if (broken) return 0;
    try {
      return stepInner(dt, nowSec, cps, privacyMode);
    } catch (err) {
      broken = true;
      try {
        resetVisuals();
      } catch {
        // Fall through: it is already broken, and the caller only needs a number back.
      }
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[keyboardGlow] disabled after an error:', err);
      }
      return 0;
    }
  };

  const dispose = (): void => {
    resetVisuals();
    for (const pool of [keyLights, arcs]) {
      for (let i = 0; i < pool.length; i += 1) {
        const slot = pool[i];
        slot.sprite.removeFromParent();
        slot.sprite.material.map = null;
        slot.sprite.material.dispose();
      }
      pool.length = 0;
    }
    for (const slot of [maxPlate, menacing, cryPlate, burstPlate]) {
      if (!slot) continue;
      slot.sprite.removeFromParent();
      slot.sprite.material.dispose();
    }
    maxPlate = null;
    menacing = null;
    cryPlate = null;
    burstPlate = null;
    if (flash) {
      flash.removeFromParent();
      flash.material.dispose();
      flash = null;
    }
    if (boardWash) {
      boardWash.removeFromParent();
      boardWash.geometry.dispose();
      boardWash.material.dispose();
      boardWash = null;
    }
    if (textures) {
      for (const tex of textures.values()) disposeCanvasTexture(tex);
      textures.clear();
      textures = null;
    }
    desk.setGlowTint(0, 0);
  };

  return {
    noteKey(keyId: string, nowSec: number): void {
      if (!keyboardGlowOn) return;
      // Bank the impulse and refresh the instant rate from the gap that just ended; this also moves
      // the idle clock the decay reads, or the ramp would have nothing to be idle from.
      noteKeyEnergy(state, nowSec);
      const slot = (pendingHead + pendingCount) % PENDING_SLOTS;
      pendingIds[slot] = keyId;
      pendingTimes[slot] = nowSec;
      if (pendingCount < PENDING_SLOTS) pendingCount += 1;
      else pendingHead = (pendingHead + 1) % PENDING_SLOTS;
    },
    tintKeyPopup(material: { color: { setHex(hex: number): unknown } }): void {
      if (state.level < 2) return;
      material.color.setHex(popupTint(state.level));
    },
    step,
    get level(): number {
      return state.level;
    },
    get energy(): number {
      return state.energy;
    },
    dispose,
  };
}

// ---------------------------------------------------------------------------------------------
// Texture baking — once per mount, then reused until dispose.
// ---------------------------------------------------------------------------------------------

function disposeCanvasTexture(tex: THREE.CanvasTexture): void {
  const img = tex.image as HTMLCanvasElement | undefined;
  if (img && typeof img.width === 'number' && typeof img.height === 'number') {
    img.width = 1;
    img.height = 1;
  }
  tex.dispose();
}

function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext('2d');
  if (!c) throw new Error('keyboardGlow: 2d canvas context unavailable');
  return [canvas, c];
}

/** Deterministic per-variant noise, so a given arc variant looks the same every time. */
function makeRng(seed: number): () => number {
  let s = (seed + 1) * 0x9e3779b1;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function bakeArcTexture(T: typeof import('three'), variant: number): THREE.CanvasTexture {
  const w = 96;
  const h = 192;
  const [canvas, g] = newCanvas(w, h);
  const rng = makeRng(variant * 97 + 13);
  g.lineCap = 'round';
  g.lineJoin = 'round';

  const bolt = (x0: number, y0: number, x1: number, y1: number, width: number, depth: number): void => {
    const steps = 7;
    g.beginPath();
    g.moveTo(x0, y0);
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      const jitter = (rng() - 0.5) * w * 0.3 * (1 - Math.abs(u - 0.5));
      const px = x0 + (x1 - x0) * u + jitter;
      const py = y0 + (y1 - y0) * u;
      xs.push(px);
      ys.push(py);
      g.lineTo(px, py);
    }
    g.lineWidth = width;
    g.strokeStyle = 'rgba(126, 214, 255, 0.85)';
    g.shadowColor = 'rgba(120, 170, 255, 0.95)';
    g.shadowBlur = 16;
    g.stroke();
    g.shadowBlur = 0;
    g.lineWidth = Math.max(1, width * 0.42);
    g.strokeStyle = 'rgba(255, 255, 255, 0.96)';
    g.stroke();
    if (depth <= 0 || xs.length === 0) return;
    const pick = Math.floor(xs.length * (0.35 + rng() * 0.4));
    const bx = xs[Math.min(xs.length - 1, pick)];
    const by = ys[Math.min(ys.length - 1, pick)];
    const dir = rng() < 0.5 ? -1 : 1;
    bolt(bx, by, bx + dir * (w * 0.34), by - h * 0.22, width * 0.6, depth - 1);
  };

  bolt(w * 0.5, h * 0.98, w * 0.5 + (rng() - 0.5) * w * 0.2, h * 0.05, 7, 2);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function bakeRingTexture(T: typeof import('three')): THREE.CanvasTexture {
  const size = 128;
  const [canvas, g] = newCanvas(size, size);
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0, 'rgba(255,255,255,0.10)');
  grad.addColorStop(0.42, 'rgba(190,220,255,0.30)');
  grad.addColorStop(0.62, 'rgba(150,205,255,0.55)');
  grad.addColorStop(0.78, 'rgba(120,180,255,0.12)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  g.fill();
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function bakeWashTexture(T: typeof import('three')): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const [canvas, g] = newCanvas(w, h);
  const grad = g.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w * 0.52);
  grad.addColorStop(0, 'rgba(190,150,255,0.85)');
  grad.addColorStop(0.45, 'rgba(150,105,255,0.45)');
  grad.addColorStop(0.8, 'rgba(105,70,220,0.12)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function bakeSolidTexture(T: typeof import('three')): THREE.CanvasTexture {
  const [canvas, g] = newCanvas(8, 8);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 8, 8);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

const LABEL_FONTS =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Segoe UI", system-ui, sans-serif';

/** JoJo plate: heavy italic type, dark outline, coloured bloom. Baked once per label. */
function bakeLabelTexture(
  T: typeof import('three'),
  text: string,
  kind: 'max' | 'cry' | 'burst' | 'menacing',
): THREE.CanvasTexture {
  const height = kind === 'menacing' ? 96 : 128;
  const fontSize = kind === 'menacing' ? 60 : kind === 'max' ? 76 : 88;
  const probe = newCanvas(1, 1)[1];
  const font = `900 italic ${fontSize}px ${LABEL_FONTS}`;
  probe.font = font;
  const textW = Math.ceil(probe.measureText(text).width);
  const width = Math.max(96, textW + 56);
  const [canvas, g] = newCanvas(width, height);
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.shadowColor = kind === 'max' ? 'rgba(168,110,255,0.95)' : 'rgba(120,220,255,0.95)';
  g.shadowBlur = 22;
  g.lineWidth = 14;
  g.strokeStyle = 'rgba(28,14,52,0.95)';
  g.strokeText(text, width / 2, height / 2 + 2);
  g.shadowBlur = 10;
  g.fillStyle = '#ffffff';
  g.fillText(text, width / 2, height / 2 + 2);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}
