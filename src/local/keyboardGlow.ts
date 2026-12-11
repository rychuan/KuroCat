/**
 * LOCAL FORK — continuous-typing keyboard glow (3D engine only; the 2D engine is untouched).
 *
 * The owner's reference is a JoJo panel: a purple keyboard, white arcs, `LV.3 MAX!`, `キィイン!!`,
 * `極・限界突破!!`. Four beats, in this order, driven by how fast the user is typing:
 *
 *   1. L1 key glow  — the pressed keycap takes the level colour, a ring of light spills around it
 *   2. L2 arcs      — branching lightning sprites over the keys, 120–200 ms each, three at a time
 *   3. L3 MAX       — the whole board washes purple, a `LV.3 MAX!` plate appears, the cat perks up
 *   4. 極限突破      — once MAX has held 1.5 s: two plates slam down, a fan of arcs, a small jolt
 *
 * `hitColor` is left alone: that accent is shared with the mouse wheel, the tablet and the gamepad,
 * so the glow keeps its own tint and hands it to the keyboard separately.
 *
 * Two layers, on purpose:
 *
 *   - the pure layer (`energyStep`, `levelFor`, `glowColor`, `shouldSuppress`, `stepGlowState`,
 *     `burstNow`) is plain arithmetic with no THREE import and no `./strings` import, so
 *     `scripts/test-local-keyboard-glow.mjs` can load this file in plain Node;
 *   - the mount layer below is the only place that talks to THREE, and it receives the THREE
 *     namespace through `ctx.THREE` instead of importing it: pulling `src/local` into the menu
 *     window or the OBS browser source must not drag `three` along.
 *
 * Perf contract: one `step()` per existing render frame, no rAF, no allocation in the hot path,
 * every texture baked once on first use and reused, and a step with nothing to show returns before
 * it touches anything.
 *
 * See LOCAL_FORK.md.
 */

import type * as THREE from 'three';

/** Every tunable lives here; nothing below repeats a number. */
export const KEYBOARD_GLOW = {
  /** Below `cpsRampFrom` the ramp does not bite; above `cpsRampTo` it is at full speed. */
  cpsRampFrom: 4,
  cpsRampTo: 10,
  /** L1 additionally needs this many keys per second, so one slow tap lights nothing. */
  cpsGateLevel1: 5,
  /** Energy gained per second at a full ramp. */
  risePerSec: 1.55,
  /** Energy lost per second once the user has been quiet for `decayAfterIdleSec`. */
  decayPerSec: 0.55,
  decayAfterIdleSec: 0.4,
  /** Enter thresholds for L1 / L2 / L3 and the lower exit thresholds — hysteresis. */
  up: [0.15, 0.45, 0.98],
  down: [0.11, 0.36, 0.9],
  /** A level is held this long before another change may be taken. */
  minDwellSec: 0.3,
  /** MAX must hold this long before 極限突破 fires; the move then cools down this long. */
  maxHoldSec: 1.5,
  burstCooldownSec: 20,
  /** Same-screen caps. */
  maxKeyLights: 3,
  maxArcs: 3,
  /**
   * 極限突破's own fan of bolts, for that one frame only: the normal cap above stays 3, this is the
   * temporary same-screen ceiling the burst frame is allowed to reach.
   */
  burstArcs: 8,
  burstArcMin: 5,
  burstArcMax: 7,
  arcVariants: 3,
  /** Lifetimes in seconds. */
  keyLightSec: 0.4,
  arcLifeMinSec: 0.12,
  arcLifeMaxSec: 0.2,
  plateFadeSec: 0.22,
  shakeSec: 0.22,
  burstPlateSec: 1.05,
  cryPlateSec: 0.9,
  /** World units of camera jolt at 極限突破 — "轻微", per the brief. */
  shakeAmp: 0.018,
  /** Key tint per level: none, cyan, violet, near-white. */
  colors: [0x000000, 0x63e6ff, 0x9d6bff, 0xf2e9ff],
  /**
   * The pressed-key ring. `keyLightBase` is its nominal diameter in board-local world units — it was
   * 0.08 and the owner asked for a slightly wider, brighter spill, so the mount widens the existing
   * ring formula by `keyLightBase / 0.08` (= 1.25) instead of hard-coding a second number.
   */
  keyLightBase: 0.1,
  keyLightOpacity: 1,

  /**
   * The flame aura that wraps the whole keyboard (`ensureFlame` below). Everything here is in
   * board-local world units unless the comment says otherwise, and every ratio is multiplied by the
   * board's own width/depth, so it follows 65 %, 98 % and 108 % layouts without a second table.
   */
  flame: {
    /** Plane width = board width × this. The brief's floor is 1.15; the 420×440 frame caps it. */
    widthRatio: 1.18,
    /** Height above the board's far edge, per level, × board width: L1 ~0.10, L2 ~0.16, L3 ~0.22. */
    heightRatio: [0.1, 0.16, 0.22],
    /** The front strip's depth (the "收边" below the board's near edge), per level, × board width. */
    tailRatio: [0.035, 0.05, 0.062],
    /** Whole-layer opacity per level: a thin wash at L1, unmistakable at MAX. */
    opacity: [0.35, 0.55, 0.75],
    /**
     * L3 stacks one more, fainter copy of the same plane (same baked texture, never a new one). It
     * is stretched in Y only: at 108 % the 420×440 frame has no horizontal room left, and the width
     * test in `scripts/verify-glow-flame.mjs` is the one that keeps it inside |ndc.x| <= 0.98.
     */
    haloScaleY: 1.16,
    haloOpacity: 0.22,
    /**
     * Distance between the keycap tops and the flame's bottom edge, in world units (~4 px at the
     * default framing). It keeps the bright core line off the key faces.
     */
    gap: 0.028,
    /** 6–10 upward tongues, tips deliberately uneven (`tongueJitter` = spread of the tip heights). */
    tongues: 8,
    tongueJitter: 0.42,
    /** How much of the plane's height the near-white inner core line takes, 0..1. */
    coreRatio: 0.18,
    /** Whole-layer breathing: ±`breathAmp` of the scale, `breathRate` rad/s. */
    breathAmp: 0.03,
    breathRate: 2.6,
    /** Position jitter, world units: 0.010 ≈ 1.5 px at the 420×440 default framing. */
    jitterWorld: 0.01,
    /** Two baked frames, swapped this often (seconds) for a flicker; nothing is ever re-baked. */
    frameFlipSec: 0.14,
    /** Layer colours, outermost first: deep purple, then red/purple tongues, then the near-white core. */
    colors: {
      outer: 0x4c1d95,
      red: [0xe11d48, 0xf43f5e],
      purple: 0xa855f7,
      core: 0xfde68a,
      coreHot: 0xfff7ed,
    },
    /** Baked texture size in pixels; the aspect is the L3 plane's (1.26 × 0.22). */
    texWidth: 640,
    texHeight: 112,
    /** Tongue geometry as fractions of the texture, so the red/purple split is measurable. */
    redHalfWidth: [0.046, 0.058],
    redTip: [0.68, 0.97],
    purpleHalfWidth: [0.032, 0.042],
    purpleTip: [0.5, 0.78],
    /** Soft second copy of each tongue, `this × base` wide, at `alpha` — the flame's soft edge. */
    softGrow: 1.42,
    softAlpha: 0.34,
    /**
     * The aura's centre sits this far left of the board's, as a fraction of the board width
     * (0.05 × board ≈ 17 px at 65 %, ≈ 16 px at 108 %). The keyboard is drawn right of the frame
     * centre (boardGroup.x 0.24 vs the camera anchor 0.06), so a left bias lets the left side of the
     * aura show while its right end still runs into the window edge.
     */
    centreShift: 0.05,
    /**
     * Horizontal fade at the baked texture's left and right ends, as `[x, alpha]` stops of a
     * destination-in mask. The plane is wider than the window (see `widthRatio`): this is what
     * keeps the cut at the window border invisible instead of a hard straight edge.
     */
    edgeMask: [[0.0, 0.0], [0.08, 0.05], [0.13, 0.5], [0.19, 0.9], [0.25, 1.0]],
  },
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
    // the very first beat is not delayed by `minDwellSec`.
    levelSec: KEYBOARD_GLOW.minDwellSec,
    lastKeySec: nowSec,
    maxHoldSec: 0,
    burstFired: false,
    cooldownUntilSec: 0,
  };
}

/** Forget the episode but keep the cooldown, so hiding the pet cannot hand out a free 極限突破. */
export function resetGlowState(state: GlowState, nowSec: number): void {
  state.energy = 0;
  state.level = 0;
  state.levelSec = KEYBOARD_GLOW.minDwellSec;
  state.lastKeySec = nowSec;
  state.maxHoldSec = 0;
  state.burstFired = false;
}

/**
 * One energy tick: rises while typing is fast enough, holds for `decayAfterIdleSec` after the last
 * key, then bleeds off at `decayPerSec` until it reaches zero.
 */
export function energyStep(energy: number, cps: number, idleSec: number, dt: number): number {
  if (!(dt > 0)) return clamp01(energy);
  if (idleSec > KEYBOARD_GLOW.decayAfterIdleSec) {
    return clamp01(energy - KEYBOARD_GLOW.decayPerSec * dt);
  }
  const ramp = clamp01(
    (cps - KEYBOARD_GLOW.cpsRampFrom) / (KEYBOARD_GLOW.cpsRampTo - KEYBOARD_GLOW.cpsRampFrom),
  );
  if (ramp <= 0) return clamp01(energy);
  return clamp01(energy + KEYBOARD_GLOW.risePerSec * ramp * dt);
}

/**
 * The level this energy earns right now.
 *
 * Rising uses `up`, falling uses `down`, so a level resting on its threshold cannot strobe; a level
 * that just changed is held for `minDwellSec`; and entering L1 also needs a real typing burst.
 */
export function levelFor(
  energy: number,
  prevLevel: number,
  dwellSec = Number.POSITIVE_INFINITY,
  cps = Number.POSITIVE_INFINITY,
): number {
  if (energy <= 0) return 0;
  let wanted = 0;
  for (let k = 1; k <= 3; k += 1) {
    const threshold = prevLevel < k ? KEYBOARD_GLOW.up[k - 1] : KEYBOARD_GLOW.down[k - 1];
    if (energy >= threshold) wanted = k;
  }
  if (wanted === 1 && prevLevel < 1 && cps < KEYBOARD_GLOW.cpsGateLevel1) wanted = 0;
  if (wanted !== prevLevel && dwellSec < KEYBOARD_GLOW.minDwellSec) return prevLevel;
  return wanted;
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
  if (state.burstFired || state.maxHoldSec < KEYBOARD_GLOW.maxHoldSec) return false;
  if (nowSec < state.cooldownUntilSec) return false;
  state.burstFired = true;
  state.cooldownUntilSec = nowSec + KEYBOARD_GLOW.burstCooldownSec;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Flame aura — geometry and colour plan, still pure. The baker and the mount below only draw what
// these functions say, which is what makes the red-area share a measured number and not a claim.
// ---------------------------------------------------------------------------------------------

/** One upward tongue of the mid layer, in fractions of the baked texture. */
export interface FlameTongue {
  /** Centre of the base, 0..1 of the texture width. */
  cx: number;
  /** Half the base width, 0..1 of the texture width. */
  half: number;
  /** Tip height, 0..1 of the texture height (1 = reaches the top edge). */
  tip: number;
  /** How far the tip drifts sideways, 0..1 of the texture width (signed). */
  lean: number;
  /** Which mid-layer colour: the red bands or the violet ones between them. */
  kind: 'red' | 'purple';
}

/**
 * 6–10 tongues, red- and violet-bodied, alternating so no two violets touch. Index order is the
 * order they are drawn, and two frames get different tips, which is the whole of the "flicker".
 */
export function flameTonguePlan(frame: number): FlameTongue[] {
  const f = KEYBOARD_GLOW.flame;
  const rng = makeRng(frame * 131 + 7);
  // Red where the pattern says red; the violet tongues are the gaps between the red ones.
  const kinds: Array<'red' | 'purple'> = ['red', 'purple', 'red', 'purple', 'red', 'purple', 'red', 'red'];
  const n = f.tongues;
  const slot = 1 / n;
  const plan: FlameTongue[] = [];
  for (let i = 0; i < n; i += 1) {
    const kind = kinds[i % kinds.length];
    const red = kind === 'red';
    const halfLo = red ? f.redHalfWidth[0] : f.purpleHalfWidth[0];
    const halfHi = red ? f.redHalfWidth[1] : f.purpleHalfWidth[1];
    const tipLo = red ? f.redTip[0] : f.purpleTip[0];
    const tipHi = red ? f.redTip[1] : f.purpleTip[1];
    // Tips are uneven on purpose: a regular sawtooth reads as a graphic, not as fire.
    const jitterTip = (rng() - 0.5) * f.tongueJitter;
    plan.push({
      cx: slot * (i + 0.5) + (rng() - 0.5) * slot * 0.34,
      half: halfLo + rng() * (halfHi - halfLo),
      tip: clamp01(tipLo + rng() * (tipHi - tipLo) + jitterTip),
      lean: (rng() - 0.5) * slot * 0.5,
      kind,
    });
  }
  return plan;
}

/**
 * A tongue's silhouette as a closed polygon in 0..1 texture coordinates (y = 0 at the top edge, 1 at
 * the keyboard edge). `grow` widens it for the soft copy drawn behind the sharp one.
 */
export function flameTonguePolygon(t: FlameTongue, grow = 1): Array<[number, number]> {
  const half = t.half * grow;
  const tipY = 1 - t.tip;
  const steps = 6;
  const side = (sign: number): Array<[number, number]> => {
    const pts: Array<[number, number]> = [];
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      const taper = Math.pow(1 - u, 0.72);
      const wobble = Math.sin(u * Math.PI * 1.7 + t.cx * 9 + (sign > 0 ? 1.1 : 0)) * half * 0.14 * (1 - u);
      pts.push([t.cx + sign * half * taper + t.lean * u * u + wobble, 1 - (1 - tipY) * u]);
    }
    return pts;
  };
  const left = side(-1);
  const right = side(1).reverse();
  return [[t.cx - half, 1], ...left, ...right, [t.cx + half, 1]];
}

/** Shoelace area of a closed polygon, in 0..1 × 0..1 texture units. */
function polygonArea(pts: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    sum += x0 * y1 - x1 * y0;
  }
  return Math.abs(sum) / 2;
}

/**
 * How much of the flame plane each colour actually covers, as a fraction of the whole plane (0..1).
 * Counts the soft copy of every tongue, because that is what the baker paints; `plane` is 1 by
 * definition (the outer violet layer fills it). The brief asks for `red` ≥ 0.20.
 */
export function flameCoverage(plan: FlameTongue[]): { red: number; purple: number; plane: number } {
  const grow = KEYBOARD_GLOW.flame.softGrow;
  let red = 0;
  let purple = 0;
  for (const t of plan) {
    // The sharp polygon plus the soft one behind it. The soft copy is the same colour and only wider
    // in x, so its area is exactly `softGrow` × the sharp one's.
    const area = polygonArea(flameTonguePolygon(t)) * (1 + grow);
    if (t.kind === 'red') red += area;
    else purple += area;
  }
  return { red, purple, plane: 1 };
}

/** Whole-layer opacity for a level (L1..L3). */
export function flameOpacityFor(level: number): number {
  const idx = Math.max(0, Math.min(2, Math.floor(level) - 1));
  return level <= 0 ? 0 : KEYBOARD_GLOW.flame.opacity[idx];
}

/** Plane width in board-local world units. */
export function flameWidthFor(boardW: number): number {
  return boardW * KEYBOARD_GLOW.flame.widthRatio;
}

/** Height above the board's far edge, in board-local world units. */
export function flameHeightFor(level: number, boardW: number): number {
  const idx = Math.max(0, Math.min(2, Math.floor(level) - 1));
  return boardW * KEYBOARD_GLOW.flame.heightRatio[idx];
}

/** Depth of the front 收边 strip, in board-local world units. */
export function flameTailFor(level: number, boardW: number): number {
  const idx = Math.max(0, Math.min(2, Math.floor(level) - 1));
  return boardW * KEYBOARD_GLOW.flame.tailRatio[idx];
}

/** Which of the two baked frames a plane shows right now. `plane` staggers them by half a flip. */
export function flameFrameIndex(nowSec: number, plane = 0): number {
  const t = nowSec + plane * (KEYBOARD_GLOW.flame.frameFlipSec * 0.5);
  return Math.floor(t / KEYBOARD_GLOW.flame.frameFlipSec) % 2;
}

/** Whole-layer breathing: 1 ± breathAmp, nothing more. */
export function flameBreath(nowSec: number): number {
  return 1 + KEYBOARD_GLOW.flame.breathAmp * Math.sin(nowSec * KEYBOARD_GLOW.flame.breathRate);
}

/** Position jitter for `axis` 0 = x, 1 = y; |result| ≤ jitterWorld (≈ 1.5 px). */
export function flameJitter(nowSec: number, axis: number): number {
  const a =
    Math.sin(nowSec * 11.3 + axis * 2.1) * 0.6 + Math.sin(nowSec * 17.7 + axis * 4.7 + 1.3) * 0.4;
  return a * KEYBOARD_GLOW.flame.jitterWorld;
}

export interface GlowFrame {
  level: number;
  burst: boolean;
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
    return { level: 0, burst: false };
  }

  const idleSec = Math.max(0, nowSec - state.lastKeySec);
  state.energy = energyStep(state.energy, cps, idleSec, dt);

  const prev = state.level;
  const next = levelFor(state.energy, prev, state.levelSec, cps);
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

  return { level: state.level, burst: burstNow(state, nowSec, dt) };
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
// Mount layer — the only THREE code in this module.
// ---------------------------------------------------------------------------------------------

/** The sliver of `KeyboardAndMouse3D` the glow needs (structural, so this file does not import it). */
export interface KeyboardGlowDesk {
  readonly boardGroup: THREE.Object3D;
  keyTopWorld(id: string, out?: THREE.Vector3): THREE.Vector3;
  getBoardWidth(): number;
  /** Depth of the board (front to back): the flame aura stands on its far edge and ends on its near one. */
  getBoardDepth(): number;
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
  return {
    sprite,
    life: 0,
    max: KEYBOARD_GLOW.keyLightSec,
    baseW: KEYBOARD_GLOW.keyLightBase,
    baseH: KEYBOARD_GLOW.keyLightBase,
    baseY: 0,
  };
}

function makeArcSlot(sprite: THREE.Sprite): PooledSprite {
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

/** The flame aura: one standing plane on the board's far edge, one strip on its near edge. */
type FlameMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

interface FlameLayer {
  back: FlameMesh;
  front: FlameMesh;
  /** L3's extra, fainter copy of `back`; created the first time MAX is reached, never before. */
  halo: FlameMesh | null;
}

const PENDING_SLOTS = 3;

export function createKeyboardGlowMount(ctx: KeyboardGlowContext): KeyboardGlowMount {
  const T = ctx.THREE;
  const scene = ctx.scene;
  const camera = ctx.camera;
  const desk = ctx.desk;
  const boardGroup = desk.boardGroup;
  attachKeyboardGlowSetting();

  const state = createGlowState(0);

  // ---- lazily baked resources: nothing exists until the first typed key -----------------------
  let textures: Map<string, THREE.CanvasTexture> | null = null;
  const keyLights: PooledSprite[] = [];
  const arcs: PooledSprite[] = [];
  let maxPlate: LabelSlot | null = null;
  let menacing: LabelSlot | null = null;
  let cryPlate: LabelSlot | null = null;
  let burstPlate: LabelSlot | null = null;
  let boardWash: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  let flame: FlameLayer | null = null;
  /** Current whole-layer opacity; it follows the level's target so a level change is a fade. */
  let flameOpacity = 0;
  /** Which baked frame each plane showed last, so `material.map` is only written on a flip. */
  let flameFrame0 = -1;
  let flameFrame1 = -1;

  let visible = false;
  let broken = false;
  let shakeLeft = 0;
  let cryLeft = 0;
  let burstLeft = 0;
  let menacingUntil = 0;
  let menacingNextSec = 0;

  // ---- scratch (no per-frame allocation) ------------------------------------------------------
  const tmpWorld = new T.Vector3();
  const tmpLocal = new T.Vector3();
  const shakeOffset = new T.Vector3();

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
    // The flame aura's two frames: baked once, then swapped. Never re-baked, never a third.
    made.set('flame0', bakeFlameTexture(T, 0));
    made.set('flame1', bakeFlameTexture(T, 1));
    made.set('max', bakeLabelTexture(T, ctx.labels.max, 'max'));
    made.set('cry', bakeLabelTexture(T, ctx.labels.cry, 'cry'));
    made.set('burst', bakeLabelTexture(T, ctx.labels.burst, 'burst'));
    made.set('menacing', bakeLabelTexture(T, ctx.labels.menacing, 'menacing'));
    textures = made;
    return made;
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

  /**
   * Reuse a dead slot from the pool, or the oldest one once `cap` of them are live. `cap` is the
   * same-screen limit: keystrokes pass `maxArcs`, the 極限突破 fan passes `burstArcs` for its one
   * frame, so the normal cap stays 3 while that fan may reach 8.
   */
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

  const arcLife = (): number =>
    KEYBOARD_GLOW.arcLifeMinSec +
    Math.random() * (KEYBOARD_GLOW.arcLifeMaxSec - KEYBOARD_GLOW.arcLifeMinSec);

  /** Arm one bolted slot in place. 120–200 ms per the brief, whatever placed it. */
  const armArc = (
    slot: PooledSprite,
    tex: THREE.Texture,
    x: number,
    y: number,
    z: number,
    height: number,
    spread: number,
    rotation: number,
  ): void => {
    slot.sprite.material.map = tex;
    slot.baseH = height;
    slot.baseW = height * 0.5 * spread;
    slot.baseY = y + height * 0.42;
    slot.sprite.position.set(x, slot.baseY, z);
    slot.sprite.scale.set(slot.baseW, slot.baseH, 1);
    slot.sprite.material.rotation = rotation;
    slot.sprite.material.opacity = 0.95;
    slot.sprite.visible = true;
    slot.max = arcLife();
    slot.life = slot.max;
  };

  const spawnKeyLight = (keyId: string, level: number): void => {
    const ring = ensureTextures().get('ring')!;
    const slot = recycle(keyLights, KEYBOARD_GLOW.maxKeyLights, ring, makeKeyLightSlot);
    // ~2.3 keycap widths across, so the ring spills past the cap instead of hiding under it.
    const keyW = Math.max(0.16, desk.getBoardWidth() * 0.10);
    // The pressed-key ring: the owner's "适度放大变亮" — the old 0.08 base widened to `keyLightBase`.
    const widen = KEYBOARD_GLOW.keyLightBase / 0.08;
    slot.baseW = keyW * widen * (1.35 + 0.25 * Math.min(2, Math.max(0, level - 1)));
    slot.baseH = slot.baseW;
    keyTopLocal(keyId, tmpLocal);
    slot.baseY = tmpLocal.y;
    slot.sprite.position.set(tmpLocal.x, tmpLocal.y, tmpLocal.z);
    slot.sprite.scale.set(slot.baseW, slot.baseH, 1);
    slot.sprite.material.opacity = KEYBOARD_GLOW.keyLightOpacity;
    slot.sprite.visible = true;
    slot.max = KEYBOARD_GLOW.keyLightSec;
    slot.life = slot.max;
  };

  const spawnArc = (keyId: string, level: number): void => {
    const variant = Math.floor(Math.random() * KEYBOARD_GLOW.arcVariants) % KEYBOARD_GLOW.arcVariants;
    const tex = ensureTextures().get(`arc${variant}`)!;
    const slot = recycle(arcs, KEYBOARD_GLOW.maxArcs, tex, makeArcSlot);
    const height = 0.30 + 0.05 * Math.min(2, Math.max(0, level - 2));
    keyTopLocal(keyId, tmpLocal);
    armArc(slot, tex, tmpLocal.x, tmpLocal.y, tmpLocal.z, height, 1, (Math.random() - 0.5) * 0.55);
  };

  /**
   * 極限突破's own fan: 5–7 short bolts spread across the whole board, thrown on the burst frame so
   * the shake, the plates and the arcs land together. Same 120–200 ms lifetimes as the keystroke
   * arcs, and it may use the whole `burstArcs` slice of the pool for that frame only.
   */
  const spawnBurstArcs = (): void => {
    const boardW = desk.getBoardWidth();
    const span = boardW * 0.84;
    const baseY = desk.keyCapTopY();
    const count =
      KEYBOARD_GLOW.burstArcMin +
      Math.floor(Math.random() * (KEYBOARD_GLOW.burstArcMax - KEYBOARD_GLOW.burstArcMin + 1));
    for (let i = 0; i < count; i += 1) {
      const variant = Math.floor(Math.random() * KEYBOARD_GLOW.arcVariants) % KEYBOARD_GLOW.arcVariants;
      const tex = ensureTextures().get(`arc${variant}`)!;
      const slot = recycle(arcs, KEYBOARD_GLOW.burstArcs, tex, makeArcSlot);
      const u = count > 1 ? i / (count - 1) : 0.5;
      armArc(
        slot,
        tex,
        (u - 0.5) * span + (Math.random() - 0.5) * boardW * 0.05,
        baseY,
        0.02,
        0.44,
        1.24,
        (Math.random() - 0.5) * 1.1,
      );
    }
  };

  const makeLabel = (key: string, w: number, h: number, x: number, y: number): LabelSlot => {
    const sprite = addSprite(ensureTextures().get(key)!, 52);
    sprite.position.set(x, y, 0.34);
    sprite.scale.set(w, h, 1);
    anchorToBoard(sprite);
    return { sprite, baseW: w, baseH: h, baseY: y };
  };

  const ensureMaxPlate = (): LabelSlot => {
    if (!maxPlate) {
      const boardW = desk.getBoardWidth();
      maxPlate = makeLabel('max', 0.46, 0.26, boardW * 0.30, 0.93);
    }
    return maxPlate;
  };

  const ensureMenacing = (): LabelSlot => {
    if (!menacing) {
      const boardW = desk.getBoardWidth();
      menacing = makeLabel('menacing', 0.3, 0.16, -boardW * 0.26, 0.83);
    }
    return menacing;
  };

  const ensureCry = (): LabelSlot => {
    if (!cryPlate) cryPlate = makeLabel('cry', 0.66, 0.32, 0, 0.94);
    return cryPlate;
  };

  const ensureBurst = (): LabelSlot => {
    if (!burstPlate) burstPlate = makeLabel('burst', 0.84, 0.30, 0.06, 0.93);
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
    mesh.rotation.x = -Math.PI / 2;
    // Just above the tallest keycap, whatever the layout and finish are.
    mesh.position.set(0, desk.keyCapTopY() + 0.006, 0.02);
    mesh.visible = false;
    mesh.renderOrder = 12;
    anchorToBoard(mesh);
    boardWash = mesh;
    return mesh;
  };

  // ---- the flame aura: two additive planes that wrap the board's rim ---------------------------
  const makeFlameMesh = (layer: 'back' | 'front' | 'halo', order: number): FlameMesh => {
    const geo = new T.PlaneGeometry(1, 1);
    const mat = new T.MeshBasicMaterial({
      map: ensureTextures().get('flame0')!,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity: 0,
      side: T.DoubleSide,
    });
    const mesh = new T.Mesh(geo, mat);
    // `userData` is how `scripts/verify-glow-flame.mjs` finds these three and only these three.
    mesh.userData.flameLayer = layer;
    mesh.visible = false;
    mesh.renderOrder = order;
    anchorToBoard(mesh);
    return mesh;
  };

  const ensureFlame = (): FlameLayer => {
    if (flame) return flame;
    // A standing plane on the board's far edge, facing the camera: the tongues rise above it.
    const back = makeFlameMesh('back', 10);
    const front = makeFlameMesh('front', 10);
    // Laid flat on the desk in front of the board. `rotation.z = PI` is what turns the baked tips
    // outward (toward the viewer, i.e. downward on screen) while the plane still faces up.
    front.rotation.set(-Math.PI / 2, 0, Math.PI);
    flame = { back, front, halo: null };
    return flame;
  };

  /** L3's wider, fainter copy — the same baked texture, one more mesh, created on first MAX. */
  const ensureFlameHalo = (): FlameMesh => {
    const layer = ensureFlame();
    if (layer.halo) return layer.halo;
    const halo = makeFlameMesh('halo', 8);
    layer.halo = halo;
    return halo;
  };

  /** Level 0 while something else (a dying key light) still keeps the frame alive: cut the aura. */
  const hideFlame = (): void => {
    if (!flame) return;
    for (const mesh of [flame.back, flame.front, flame.halo]) {
      if (!mesh) continue;
      mesh.visible = false;
      mesh.material.opacity = 0;
    }
    flameOpacity = 0;
  };

  /**
   * Lay the flame out for this level. Everything that changes per frame is a `scale`/`position`/
   * `opacity` write on an existing mesh: the textures were baked once, and `material.map` only moves
   * when the two-frame flicker flips.
   */
  const updateFlame = (nowSec: number, dt: number, level: number): void => {
    const layer = ensureFlame();
    const f = KEYBOARD_GLOW.flame;
    const boardW = desk.getBoardWidth();
    const boardD = desk.getBoardDepth();
    const width = flameWidthFor(boardW);
    const height = flameHeightFor(level, boardW);
    const tail = flameTailFor(level, boardW);
    const breath = flameBreath(nowSec);
    const jx = flameJitter(nowSec, 0);
    const jy = flameJitter(nowSec, 1);

    // A level change is a fade, not a jump: ~0.15 s to the new opacity.
    const target = flameOpacityFor(level);
    flameOpacity += (target - flameOpacity) * Math.min(1, dt > 0 ? dt / 0.15 : 1);
    if (flameOpacity < 0.0001) flameOpacity = 0;

    const w = width * breath;
    const h = height * breath;
    const eyeTopY = desk.keyCapTopY() + f.gap;
    // The aura is biased left of the board's own centre: see `flame.centreShift`.
    const cx = jx - boardW * f.centreShift;

    // Back: bottom edge `gap` above the keycap tops, standing on the far edge of the board.
    const back = layer.back;
    back.material.opacity = flameOpacity;
    back.scale.set(w, h, 1);
    back.position.set(cx, eyeTopY + h * 0.5 + jy, -boardD * 0.5 - 0.006);
    back.visible = flameOpacity > 0.004;

    // Front: the 收边 strip, on the desk just beyond the near edge, tips pointing at the viewer.
    const front = layer.front;
    front.material.opacity = flameOpacity * 0.85;
    front.scale.set(w, tail * breath, 1);
    front.position.set(cx, 0.004, boardD * 0.5 + 0.006 + (tail * breath) * 0.5 + jy);
    front.visible = front.material.opacity > 0.004;

    // Halo: only at MAX, and only in Y — the frame is already full at 108 %.
    if (level >= 3) {
      const halo = ensureFlameHalo();
      const hh = h * f.haloScaleY;
      halo.material.opacity = f.haloOpacity;
      halo.scale.set(w, hh, 1);
      halo.position.set(cx, eyeTopY + hh * 0.5 + jy, -boardD * 0.5 - 0.012);
      halo.visible = true;
    } else if (layer.halo && layer.halo.visible) {
      layer.halo.visible = false;
      layer.halo.material.opacity = 0;
    }

    // The two-frame flicker. Swapping `map` is the only per-flip work; a flip is 7 Hz at most.
    const frameIdx = flameFrameIndex(nowSec, 0);
    if (frameIdx !== flameFrame0) {
      flameFrame0 = frameIdx;
      back.material.map = ensureTextures().get(`flame${frameIdx}`)!;
    }
    const frontIdx = flameFrameIndex(nowSec, 1);
    if (frontIdx !== flameFrame1) {
      flameFrame1 = frontIdx;
      front.material.map = ensureTextures().get(`flame${frontIdx}`)!;
    }
  };

  // ---- camera jolt: translate only, undone next frame (the engine only re-seats the camera when
  // its framing key changes, so the offset has to be ours to remove).
  const applyShake = (dt: number, level: number): void => {
    if (shakeOffset.lengthSq() > 0) {
      camera.position.sub(shakeOffset);
      shakeOffset.set(0, 0, 0);
    }
    if (shakeLeft <= 0 || level < 3) {
      shakeLeft = 0;
      return;
    }
    shakeLeft = Math.max(0, shakeLeft - dt);
    const k = shakeLeft / KEYBOARD_GLOW.shakeSec;
    shakeOffset.set(
      (Math.random() - 0.5) * 2 * KEYBOARD_GLOW.shakeAmp * k,
      (Math.random() - 0.5) * 2 * KEYBOARD_GLOW.shakeAmp * k,
      0,
    );
    camera.position.add(shakeOffset);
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
    const s = 1.55 - 0.55 * land;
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
    if (flame) {
      for (const mesh of [flame.back, flame.front, flame.halo]) {
        if (!mesh) continue;
        mesh.visible = false;
        mesh.material.opacity = 0;
      }
      flameOpacity = 0;
      flameFrame0 = -1;
      flameFrame1 = -1;
    }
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
    if (flame) {
      for (const mesh of [flame.back, flame.front, flame.halo]) {
        if (mesh && mesh.parent !== boardGroup) boardGroup.add(mesh);
      }
    }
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
      if (level >= 2) spawnArc(keyId, level);
    }
  };

  const stepInner = (dt: number, nowSec: number, cps: number, privacyMode: boolean): number => {
    const enabled = keyboardGlowEnabled();
    if (shouldSuppress(privacyMode, enabled)) {
      if (visible) resetVisuals();
      resetGlowState(state, nowSec);
      pendingCount = 0;
      pendingHead = 0;
      return 0;
    }

    const frame = stepGlowState(state, nowSec, cps, dt, { privacyMode: false, enabled: true });
    const level = frame.level;

    // Nothing to draw and nothing on screen: the zero-cost path (no objects, no writes).
    if (level === 0 && pendingCount === 0 && !visible) return 0;

    // A layout or finish change rebuilds `boardGroup` from scratch; put our sprites back if that
    // happened while the glow was live (cheap: only runs on frames that draw something).
    reattachAll();
    drainPending(nowSec, level);

    // Level-driven key tint; the keyboard keeps `hitColor` for everything else.
    desk.setGlowTint(glowColor(level), glowTintMix(level));

    // The flame aura that wraps the whole board. Level 0 never reaches this line with work to do:
    // an idle keyboard returns above without touching any of it.
    if (level > 0) updateFlame(nowSec, dt, level);
    else hideFlame();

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

    // 極限突破: both plates slam down, a fan of arcs, a small jolt.
    if (frame.burst) {
      ensureCry().sprite.visible = true;
      ensureBurst().sprite.visible = true;
      cryLeft = KEYBOARD_GLOW.cryPlateSec;
      burstLeft = KEYBOARD_GLOW.burstPlateSec;
      shakeLeft = KEYBOARD_GLOW.shakeSec;
      // The third thing on that frame, next to the shake and the plates: bolts across the board.
      spawnBurstArcs();
    }
    animateSlam(cryPlate, dt, cryLeft, KEYBOARD_GLOW.cryPlateSec);
    animateSlam(burstPlate, dt, burstLeft, KEYBOARD_GLOW.burstPlateSec);
    if (cryLeft > 0) cryLeft = Math.max(0, cryLeft - dt);
    if (burstLeft > 0) burstLeft = Math.max(0, burstLeft - dt);

    applyShake(dt, level);

    visible =
      level > 0 ||
      liveCount(keyLights) > 0 ||
      liveCount(arcs) > 0 ||
      cryLeft > 0 ||
      burstLeft > 0 ||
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
    if (boardWash) {
      boardWash.removeFromParent();
      boardWash.geometry.dispose();
      boardWash.material.dispose();
      boardWash = null;
    }
    if (flame) {
      for (const mesh of [flame.back, flame.front, flame.halo]) {
        if (!mesh) continue;
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.material.map = null;
        mesh.material.dispose();
      }
      flame = null;
      flameOpacity = 0;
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
      // The idle clock the energy decay reads; without this the ramp has nothing to be idle from.
      state.lastKeySec = nowSec;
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

/** `#rrggbb` + alpha -> a canvas `rgba()` string. */
function rgbaOf(hex: number, alpha: number): string {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Fill one closed polygon given in 0..1 texture coordinates. */
function fillFlamePolygon(
  g: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
  w: number,
  h: number,
): void {
  if (pts.length === 0) return;
  g.beginPath();
  g.moveTo(pts[0][0] * w, pts[0][1] * h);
  for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i][0] * w, pts[i][1] * h);
  g.closePath();
  g.fill();
}

/**
 * The two-frame flame texture: three colour layers, painted with polygon fills and linear
 * gradients only — no per-pixel loop, no shadow blur, no ellipse — so the same drawing can be
 * replayed pixel for pixel by the software rasteriser in `scripts/verify-glow-flame.mjs` and the
 * colour areas reported there are measured, not estimated.
 *
 * Layer 1 (area) outer deep violet over the whole plane, alpha falling upward;
 * layer 2 (middle) 8 tongues, red and violet alternating, red wider and taller;
 * layer 3 (core)   the near-white line that hugs the keyboard edge.
 */
function bakeFlameTexture(T: typeof import('three'), frame: number): THREE.CanvasTexture {
  const f = KEYBOARD_GLOW.flame;
  const w = f.texWidth;
  const h = f.texHeight;
  const [canvas, g] = newCanvas(w, h);

  // 1) Outer halo: deepest violet, largest area, lowest alpha.
  const outer = g.createLinearGradient(0, h, 0, 0);
  outer.addColorStop(0, rgbaOf(f.colors.outer, 0.5));
  outer.addColorStop(0.34, rgbaOf(f.colors.outer, 0.33));
  outer.addColorStop(0.7, rgbaOf(f.colors.outer, 0.13));
  outer.addColorStop(1, rgbaOf(f.colors.outer, 0));
  g.fillStyle = outer;
  g.fillRect(0, 0, w, h);

  // 2) Mid layer: the tongues. Red and violet alternate, and the reds are wider and taller so the
  //    red occupies well over a fifth of the plane instead of being eaten by the violet.
  const plan = flameTonguePlan(frame);
  for (const t of plan) {
    const color =
      t.kind === 'red' ? f.colors.red[Math.round(t.cx * 12) % f.colors.red.length] : f.colors.purple;
    const tipY = h * (1 - t.tip);
    // A vertical gradient inside each tongue: solid at the base, gone at the tip.
    const grad = g.createLinearGradient(0, h, 0, tipY);
    grad.addColorStop(0, rgbaOf(color, 0.95));
    grad.addColorStop(0.4, rgbaOf(color, 0.66));
    grad.addColorStop(0.76, rgbaOf(color, 0.24));
    grad.addColorStop(1, rgbaOf(color, 0));
    g.fillStyle = grad;
    // The soft, wider copy behind, then the sharp one: the flame's edge, without a blur filter.
    const soft = g.createLinearGradient(0, h, 0, tipY);
    soft.addColorStop(0, rgbaOf(color, f.softAlpha));
    soft.addColorStop(0.55, rgbaOf(color, f.softAlpha * 0.55));
    soft.addColorStop(1, rgbaOf(color, 0));
    g.fillStyle = soft;
    fillFlamePolygon(g, flameTonguePolygon(t, f.softGrow), w, h);
    g.fillStyle = grad;
    fillFlamePolygon(g, flameTonguePolygon(t), w, h);
  }

  // 3) Inner core: the near-white line that sits on the keyboard's edge, `gap` above the key tops.
  const coreTop = h * (1 - f.coreRatio);
  const core: Array<[number, number]> = [[0, 1]];
  for (let i = 0; i <= 16; i += 1) {
    const u = i / 16;
    core.push([u, 1 - f.coreRatio - Math.sin(u * 7.2 + frame * 1.9) * f.coreRatio * 0.16]);
  }
  core.push([1, 1]);
  const coreGrad = g.createLinearGradient(0, h, 0, coreTop);
  coreGrad.addColorStop(0, rgbaOf(f.colors.coreHot, 0.92));
  coreGrad.addColorStop(0.4, rgbaOf(f.colors.core, 0.5));
  coreGrad.addColorStop(1, rgbaOf(f.colors.core, 0));
  g.fillStyle = coreGrad;
  fillFlamePolygon(g, core, w, h);

  // 4) Horizontal fade at both ends. `destination-in` multiplies what is already painted, so the
  //    plane can run wider than the window (see `widthRatio`) and still end in nothing rather than
  //    in a straight cut. Mirrored stops; the outer 8 % stays at or below alpha 0.05.
  const mask = g.createLinearGradient(0, 0, w, 0);
  for (const [x, a] of f.edgeMask) mask.addColorStop(x, rgbaOf(0x000000, a));
  for (let i = f.edgeMask.length - 1; i >= 0; i -= 1) {
    const [x, a] = f.edgeMask[i];
    if (x > 0) mask.addColorStop(1 - x, rgbaOf(0x000000, a));
  }
  g.globalCompositeOperation = 'destination-in';
  g.fillStyle = mask;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';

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
