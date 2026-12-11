/**
 * LOCAL FORK — continuous-typing keyboard glow (3D engine only; the 2D engine is untouched).
 *
 * The owner's reference is three JoJo panels (LV.1 / LV.2 / LV.3 MAX). They are three separate
 * pieces of comic art, not one plate recoloured, so each plate below is drawn as its own bitmap:
 *
 *   | plate                | when     | fill                    | outline           | shadow / glow            |
 *   | -------------------- | -------- | ----------------------- | ----------------- | ------------------------ |
 *   | `LV.1`/`LV.2`/`LV.3 MAX!` | every level | white              | near-black maroon | red drop copy, magenta glow |
 *   | `バチバチッ!!`          | L2       | white                   | deep purple       | purple copy, purple glow |
 *   | `ゴゴゴッ!`             | L2       | white                   | purple            | two purple copies        |
 *   | `キィィィン!!`          | L3       | orange→yellow gradient  | white             | magenta glow, orange copy |
 *   | `極・限界突破!!`        | L3       | white                   | near-black violet | violet glow, deep copy   |
 *
 * Everything above the plates — the flame body, the purple key panel, the long arcs, the L3 ring,
 * the shards, the anger mark and the floating keycaps — is baked the same way: on a canvas, once,
 * and then drawn as a billboard. Nothing here re-bakes a texture per frame and nothing allocates in
 * `step()`; a frame with nothing to show returns before it touches an object.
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
 * Where the art lands on screen is measured, not guessed:
 * `scripts/test-local-keyboard-glow-visibility.mjs` runs the real mount on the real
 * `KeyboardAndMouse3D` with the engine's own camera and projects every element, and
 * `scripts/trace-keyboard-glow.mjs` writes the transition trace to `/tmp/kurocat-keyboard-glow.log`.
 *
 * `hitColor` is left alone: that accent is shared with the mouse wheel, the tablet and the gamepad.
 *
 * See LOCAL_FORK.md.
 */

import type * as THREE from 'three';

/**
 * The timings and the energy ladder. Every tunable the *behaviour* has lives here; the *art* has its
 * own table below (`GLOW_ART`), because art numbers are read against a reference image and these are
 * read against a stopwatch.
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
  /** Arc thickness in board units: L1 thin, then thicker as the level climbs. */
  arcBaseH: 0.2,
  arcGrowH: 0.06,
  /** Lifetimes in seconds. */
  keyLightSec: 0.34,
  arcLifeMinSec: 0.12,
  arcLifeMaxSec: 0.2,
  /** Plates pop in over this long, and fade back out over the same beat. */
  plateFadeSec: 0.18,
  flashSec: 0.07,
  shakeSec: 0.22,
  burstPlateSec: 1.05,
  cryPlateSec: 0.9,
  /** World units of camera jolt at 極限突破 — "轻微", per the brief. */
  shakeAmp: 0.018,
  /** Key tint per level: none, cyan, violet, near-white. */
  colors: [0x000000, 0x63e6ff, 0x9d6bff, 0xf2e9ff],
  /** Bigger than life for one beat on 極限突破 — the manga "punch". */
  slamScale: 1.55,
} as const;

/**
 * The art table. Every number was measured off the owner's three reference panels and then
 * converted to board-local units at the app's own 420x440 window, so the values below *are* the
 * reference's geometry: the projection test asserts that these land within 3% of where the panels
 * put them.
 *
 * Two anchors are worth knowing before editing:
 *
 *   - x/y are board-local at the plate plane (`z = 0.34`). `pxPerUnit` records how many of the
 *     window's pixels one board unit is worth *there* at 420x440, which is what turns a measured
 *     "the cap is 19 px tall" into `cap: 0.124`;
 *   - `cap` is the height of the *white fill* (the glyph itself), not of the sprite: the sprite is
 *     taller, because it also carries the outline, the drop copy and the glow padding.
 *
 * Changing the window size or the board layout moves these; the projection test catches that.
 */
export const GLOW_ART = {
  /** Bake at this multiple of the on-screen size. Below 2.5 the outline softens, which is what the
   *  owner saw as "字糊" in the previous round. */
  bakeScale: 2.8,
  /** Heavy italic, Japanese first: the panels are katakana set in a Japanese comic face. */
  fonts:
    '"Hiragino Sans", "Hiragino Kaku Gothic StdN", "Hiragino Kaku Gothic ProN", "Yu Gothic", ' +
    '"Hiragino Sans W8", system-ui, sans-serif',
  /** Cap height of the baked face, as a fraction of the font size. Used to size the canvas. */
  capOfEm: 0.72,
  /** px per board unit at 420x440, per plane. Measured, not assumed — see the header. */
  pxPerUnit: { plate: 157, flame: 140, ring: 154.5, anger: 171.7, keycap: 153.9 },

  /** The five-plate wardrobe. `cap` is in board units; `maxWidth` is a hard width budget. */
  plate: {
    lv1: {
      level: 1,
      cap: 0.1,
      cx: -1.0175,
      cy: 1.0635,
      tiltDeg: -8,
      fill: '#FFFFFF',
      outline: '#26060E',
      outlineOfCap: 0.1,
      shadow: '#E0192B',
      shadowOfCap: 0.06,
      glow: '#F0ABFC',
      glowOfCap: 0.26,
      glowPasses: 1,
      maxWidth: 0.62,
    },
    lv2: {
      level: 2,
      cap: 0.107,
      cx: -0.9714,
      cy: 1.0842,
      tiltDeg: -8,
      fill: '#FFFFFF',
      outline: '#26060E',
      outlineOfCap: 0.1,
      shadow: '#E0192B',
      shadowOfCap: 0.06,
      glow: '#F0ABFC',
      glowOfCap: 0.26,
      glowPasses: 1,
      maxWidth: 0.7,
    },
    lv3: {
      level: 3,
      cap: 0.124,
      cx: -0.7329,
      cy: 1.341,
      tiltDeg: -4,
      fill: '#FFF6D5',
      outline: '#26060E',
      outlineOfCap: 0.1,
      shadow: '#E0192B',
      shadowOfCap: 0.06,
      glow: '#F0ABFC',
      glowOfCap: 0.24,
      glowPasses: 1,
      maxWidth: 0.84,
    },
    bachi: {
      level: 2,
      cap: 0.118,
      cx: 0.3171,
      cy: 1.3988,
      tiltDeg: -8,
      fill: '#FFFFFF',
      outline: '#3B0764',
      outlineOfCap: 0.1,
      shadow: '#6B21A8',
      shadowOfCap: 0.05,
      glow: '#7E22CE',
      glowOfCap: 0.3,
      glowPasses: 2,
      maxWidth: 0.96,
    },
    gogo: {
      level: 2,
      cap: 0.126,
      cx: 0.4187,
      cy: 1.1755,
      tiltDeg: -8,
      fill: '#FFFFFF',
      outline: '#4C1D95',
      outlineOfCap: 0.1,
      shadow: '#6B21A8',
      shadowOfCap: 0.05,
      deepShadow: '#2E1065',
      deepShadowOfCap: 0.1,
      glow: '#7E22CE',
      glowOfCap: 0.28,
      glowPasses: 2,
      maxWidth: 0.72,
    },
    cry: {
      level: 3,
      cap: 0.129,
      cx: -0.0053,
      cy: 1.7323,
      tiltDeg: -7,
      fill: ['#FFF6D5', '#FFC845', '#F5822B'] as [string, string, string],
      outline: '#FFFFFF',
      outlineOfCap: 0.11,
      shadow: '#F472B6',
      shadowOfCap: 0.05,
      glow: '#E879F9',
      glowOfCap: 0.34,
      glowPasses: 2,
      maxWidth: 1.02,
    },
    burst: {
      level: 3,
      cap: 0.129,
      cx: 0.5011,
      cy: 1.4597,
      tiltDeg: -6,
      fill: '#FFFFFF',
      outline: '#1B0433',
      outlineOfCap: 0.12,
      shadow: '#4C1D95',
      shadowOfCap: 0.05,
      deepShadow: '#2E1065',
      deepShadowOfCap: 0.09,
      glow: '#A855F7',
      glowOfCap: 0.32,
      glowPasses: 2,
      maxWidth: 1.2,
    },
  } as Record<
    'lv1' | 'lv2' | 'lv3' | 'bachi' | 'gogo' | 'cry' | 'burst',
    {
      level: number;
      cap: number;
      cx: number;
      cy: number;
      tiltDeg: number;
      fill: string | [string, string, string];
      outline: string;
      outlineOfCap: number;
      shadow: string;
      shadowOfCap: number;
      deepShadow?: string;
      deepShadowOfCap?: number;
      glow: string;
      glowOfCap: number;
      glowPasses: number;
      maxWidth: number;
    }
  >,

  /**
   * The flame: one wide low body with seven rounded licks, a white rim and a magenta halo. It is
   * baked once (two variants, alternated slowly) and never re-baked: the size and the brightness
   * are what follow the level.
   */
  flame: {
    variants: 2,
    /** Ink centre x, and the base line the body sits on (the keyboard's rear edge at x = -0.37,
     *  which is not the same board y as the keyboard's centre line — perspective). */
    cx: -0.3709,
    baseY: 0.2917,
    /** Body width/height in board units, L1 → L3. These are the *ink*'s sizes: the canvas has a
     *  little slack above the tallest lick and none under the feet, so the sprite is a touch
     *  taller than this. */
    w: [2.143, 2.357, 2.571] as [number, number, number],
    h: [0.339, 0.456, 0.566] as [number, number, number],
    /** How much of the baked canvas the ink fills, top to bottom (and where its feet sit). */
    inkHeightFrac: 0.9,
    footFrac: 0.97,
    bottom: '#4C1D95',
    middle: '#A855F7',
    top: '#EC4899',
    rim: '#FFFFFF',
    halo: '#EC4899',
    /** Rounded licks along the top edge. */
    spikes: 7,
    /** Swap the two baked frames this often — a flicker, not a frame loop. */
    variantSec: 0.14,
    /** Breathing and jitter: +-3% and <=1.5 px at 420x440. */
    breathe: 0.03,
    breatheSec: 1.1,
    jitter: 0.011,
  },

  /** The translucent purple panel over the left/centre of the keyboard, level by level. */
  panel: {
    /** Centre x as a fraction of the board width, and the panel's own width. */
    cxOfBoard: -0.19,
    wOfBoard: 0.62,
    dOfBoard: 0.44,
    opacity: [0.42, 0.6, 0.78] as [number, number, number],
    base: '#6D28D9',
    light: '#F5D0FE',
    accent: '#EF4444',
  },

  /** The long thin arcs that cross the whole board, and how far past its ends they reach. */
  arc: {
    ofBoard: [1.0, 1.18, 1.32] as [number, number, number],
    core: '#FFFFFF',
    halo: '#F472B6',
    /** Arc height as a fraction of the board width, whatever `arcHeight()` says. */
    thickness: 0.075,
  },

  /** The L3 ring: one big dashed ellipse around the keyboard, drifting so the arcs travel. */
  ring: {
    cx: -0.111,
    cy: 0.9696,
    w: 2.278,
    h: 1.709,
    color: '#E879F9',
    spinDegPerSec: 9,
    opacity: 0.8,
  },

  /** L3 shards: small coloured chips flicked up off the keycaps. */
  shard: {
    count: 6,
    lifeMinSec: 0.7,
    lifeMaxSec: 1.05,
    size: 0.075,
    rise: 1.1,
    colors: [0x22D3EE, 0xFDE047, 0xEC4899] as [number, number, number],
  },

  /** The comics anger mark (💢), above the cat's head from L1 on. */
  anger: {
    cx: -0.704,
    cy: 2.5886,
    size: 0.198,
    pulseSec: 1.6,
    color: '#EF4444',
    edge: '#7F1D1D',
  },

  /** How hard 極限突破 punches the plates. Small on purpose: `極・限界突破!!` already ends a hair
   *  inside the frame, so a bigger scale would push it out of the window for the punch's beat. */
  punchScale: 1.08,

  /** The three floating keycaps at MAX. */
  keycap: {
    letters: ['K', 'J', 'F'] as [string, string, string],
    cx: [-0.3737, -0.1987, 0.1786] as [number, number, number],
    cy: [0.8799, 0.884, 0.8939] as [number, number, number],
    size: 0.169,
  },
} as const;

/** Which plates a level shows. Index order is `PLATE_KEYS`; a bitmask keeps `step` allocation-free. */
const PLATE_KEYS = ['lv1', 'lv2', 'lv3', 'bachi', 'gogo', 'cry', 'burst'] as const;
const PLATE_MASK = [0, 1 << 0, (1 << 1) | (1 << 3) | (1 << 4), (1 << 2) | (1 << 5) | (1 << 6)];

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
 * font produces (a full-width glyph is 1 em, so `極・限界突破!!` bakes to about 6:1) and checks that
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

/** Arc thickness in board units — thin at L1, heavier at L2, heaviest at L3. */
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
  /** Y of the keycap tops in board-local space — where the panel and the shards live. */
  keyCapTopY(): number;
  /** Level-driven keycap tint, deliberately separate from the shared `hitColor` accent. */
  setGlowTint(hex: number, mix: number): void;
}

/**
 * The plate strings, read by the locale-aware getter in `src/local/strings.ts`: three `LV` plates
 * (one per level), two sound effects, the MAX cry, the move name, and the floating keycaps.
 */
export interface KeyboardGlowLabels {
  lv1: string;
  lv2: string;
  lv3: string;
  bachi: string;
  gogo: string;
  cry: string;
  burst: string;
  keys: string[];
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

/** A baked plate: the texture plus the geometry the sprite needs to land where the reference does. */
interface PlateBake {
  tex: THREE.CanvasTexture;
  /** Sprite size in board units. */
  quadW: number;
  quadH: number;
  /** Where the *ink* sits inside the sprite, as fractions from the top-left. */
  inkCx: number;
  inkCy: number;
  /** Cap height the bake resolved to, in board units (the width budget may shrink it). */
  cap: number;
}

interface PlateSlot {
  sprite: THREE.Sprite;
  bake: PlateBake;
  /** 0 = hidden, 1 = fully in; the pop rides on this. */
  prog: number;
  punch: number;
  tilt: number;
}

interface ShardSlot {
  sprite: THREE.Sprite;
  life: number;
  max: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  size: number;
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
  const labels = ctx.labels;
  const art = GLOW_ART;
  attachKeyboardGlowSetting();

  const state = createGlowState(0);

  // The /tmp trace and the `/tmp/kurocat-glow-force` switch, both no-ops outside Tauri.
  void import('./glowDebug.ts').then((m) => m.installGlowDebug()).catch(() => {});

  // ---- lazily baked resources: nothing exists until the first typed key -----------------------
  const bakes = new Map<string, THREE.CanvasTexture>();
  const keyLights: PooledSprite[] = [];
  const arcs: PooledSprite[] = [];
  const shards: ShardSlot[] = [];
  const plateSlots: Array<PlateSlot | null> = [null, null, null, null, null, null, null];
  let flame: THREE.Sprite | null = null;
  let flameBakes: [PlateBake, PlateBake] | null = null;
  let ring: THREE.Sprite | null = null;
  let anger: THREE.Sprite | null = null;
  let keycapSprites: THREE.Sprite[] = [];
  let panel: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  let flash: THREE.Sprite | null = null;
  let shardTextures: THREE.CanvasTexture[] | null = null;

  let visible = false;
  let broken = false;
  let suppressed = false;
  let shakeLeft = 0;
  let flashLeft = 0;
  /** Seconds left on the 極限突破 punch the plates do. */
  let punchLeft = 0;
  let flameVariant = 0;
  let flameVariantSec = 0;
  let flamePhase = 0;
  let ringSpin = 0;
  let levelBloom = 0;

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
  /** Fire a line the first time only — "字牌首次出现", the arc pool, and so on. */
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

  // ---- sprites -------------------------------------------------------------------------------

  const bake = (key: string, make: () => THREE.CanvasTexture): THREE.CanvasTexture => {
    const hit = bakes.get(key);
    if (hit) return hit;
    const made = make();
    bakes.set(key, made);
    return made;
  };

  /**
   * One billboard, invisible until something turns it on. The blending is a choice, not a default:
   * a plate is comic art with a black outline in it, so adding it to the scene would erase exactly
   * the line that makes it read; the arcs, the ring and the flash *are* light, so those add.
   */
  const addSprite = (
    tex: THREE.Texture,
    order: number,
    blending: 'add' | 'normal' = 'add',
  ): THREE.Sprite => {
    const mat = new T.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: blending === 'add' ? T.AdditiveBlending : T.NormalBlending,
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

  const recycle = (
    pool: PooledSprite[],
    cap: number,
    tex: THREE.Texture,
    make: (s: THREE.Sprite) => PooledSprite,
  ): PooledSprite => {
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

  // ---- plates --------------------------------------------------------------------------------

  const plateIndex = (key: (typeof PLATE_KEYS)[number]): number => PLATE_KEYS.indexOf(key);

  const plateText = (key: (typeof PLATE_KEYS)[number]): string => {
    switch (key) {
      case 'lv1':
        return labels.lv1;
      case 'lv2':
        return labels.lv2;
      case 'lv3':
        return labels.lv3;
      case 'bachi':
        return labels.bachi;
      case 'gogo':
        return labels.gogo;
      case 'cry':
        return labels.cry;
      default:
        return labels.burst;
    }
  };

  /**
   * Build one plate: bake it, size its quad from the texture's own aspect, and offset the sprite so
   * the *ink* — not the padded canvas — lands on the reference point. Without that offset every
   * plate sits low and left of where the panel puts it, because the glow padding is not symmetric.
   */
  const ensurePlate = (index: number): PlateSlot => {
    const key = PLATE_KEYS[index];
    const existing = plateSlots[index];
    if (existing) return existing;
    const spec = art.plate[key];
    const tex = bake(`plate:${key}`, () => bakePlateTexture(T, plateText(key), spec, art));
    const image = tex.image as { width?: number; height?: number } | undefined;
    const texW = Number(image?.width ?? 0) || 1;
    const texH = Number(image?.height ?? 0) || 1;
    // The canvas is baked from the cap height, so the quad is the canvas, one bake scale down.
    // The canvas is `bakeScale` times the size the plate is drawn at, so this is the sprite's own
    // height in board units.
    const quadH0 = texH / (art.pxPerUnit.plate * art.bakeScale);
    const quad = labelQuadSize(quadH0, texW / texH, spec.maxWidth, 1);
    if (quad.h < quadH0 - 1e-6) traceOnce(`clamp:${key}`, '字牌宽到被预算压小', ` ${key}`);
    const bakeInfo: PlateBake = {
      tex,
      quadW: quad.w,
      quadH: quad.h,
      inkCx: 0.5,
      inkCy: 0.5,
      cap: spec.cap * (quad.h / quadH0),
    };
    // The ink centre inside the canvas, read back from the bake (the padding is not symmetric).
    const meta = (tex as unknown as { userData?: { inkCx?: number; inkCy?: number } }).userData;
    if (meta && typeof meta.inkCx === 'number') bakeInfo.inkCx = meta.inkCx;
    if (meta && typeof meta.inkCy === 'number') bakeInfo.inkCy = meta.inkCy;
    const sprite = addSprite(tex, 52, 'normal');
    sprite.name = `kuroGlowPlate:${key}`;
    const tilt = (-spec.tiltDeg * Math.PI) / 180;
    sprite.material.rotation = tilt;
    // Where the ink sits inside the sprite, then rotated into the sprite's own frame.
    const lx = (bakeInfo.inkCx - 0.5) * bakeInfo.quadW;
    const ly = (0.5 - bakeInfo.inkCy) * bakeInfo.quadH;
    const cos = Math.cos(tilt);
    const sin = Math.sin(tilt);
    sprite.position.set(spec.cx - (lx * cos - ly * sin), spec.cy - (lx * sin + ly * cos), 0.34);
    sprite.scale.set(bakeInfo.quadW, bakeInfo.quadH, 1);
    anchorToBoard(sprite);
    const slot: PlateSlot = { sprite, bake: bakeInfo, prog: 0, punch: 0, tilt };
    plateSlots[index] = slot;
    return slot;
  };

  // ---- flame, panel, ring, shards, anger, keycaps --------------------------------------------

  const ensureFlame = (): THREE.Sprite => {
    if (flame) return flame;
    const b1 = bakePlateInfo('flame0', () => bakeFlameTexture(T, 0, art));
    const b2 = bakePlateInfo('flame1', () => bakeFlameTexture(T, 1, art));
    flameBakes = [b1, b2];
    flame = addSprite(b1.tex, 24, 'normal');
    flame.name = 'kuroGlowFlame';
    // The flame is drawn behind the plates but in front of the board's own purple panel.
    flame.position.set(art.flame.cx, art.flame.baseY, -0.25);
    anchorToBoard(flame);
    return flame;
  };

  /** A bake that is only a texture plus the ink geometry the flame needs (same shape as a plate). */
  const bakePlateInfo = (key: string, make: () => THREE.CanvasTexture): PlateBake => {
    const tex = bake(key, make);
    const image = tex.image as { width?: number; height?: number } | undefined;
    const texW = Number(image?.width ?? 0) || 1;
    const texH = Number(image?.height ?? 0) || 1;
    const info: PlateBake = { tex, quadW: texW, quadH: texH, inkCx: 0.5, inkCy: 0.5, cap: 0 };
    const meta = (tex as unknown as { userData?: { inkCx?: number; inkCy?: number } }).userData;
    if (meta && typeof meta.inkCx === 'number') info.inkCx = meta.inkCx;
    if (meta && typeof meta.inkCy === 'number') info.inkCy = meta.inkCy;
    return info;
  };

  const ensurePanel = (): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> => {
    if (panel) return panel;
    const boardW = desk.getBoardWidth();
    const geo = new T.PlaneGeometry(boardW * art.panel.wOfBoard, boardW * art.panel.dOfBoard);
    const mat = new T.MeshBasicMaterial({
      map: bake('panel', () => bakePanelTexture(T, art)),
      transparent: true,
      depthWrite: false,
      blending: T.NormalBlending,
      opacity: 0,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.name = 'kuroGlowPanel';
    mesh.rotation.x = -Math.PI / 2;
    // Just above the tallest keycap, whatever the layout and finish are.
    mesh.position.set(boardW * art.panel.cxOfBoard, desk.keyCapTopY() + 0.005, 0.02);
    mesh.visible = false;
    mesh.renderOrder = 12;
    anchorToBoard(mesh);
    panel = mesh;
    return mesh;
  };

  const ensureRing = (): THREE.Sprite => {
    if (ring) return ring;
    const b = bakePlateInfo('ring', () => bakeRingTexture(T, art));
    ring = addSprite(b.tex, 16, 'normal');
    ring.name = 'kuroGlowRing';
    ring.position.set(art.ring.cx, art.ring.cy, 0.4);
    ring.scale.set(art.ring.w, art.ring.h, 1);
    anchorToBoard(ring);
    return ring;
  };

  const ensureAnger = (): THREE.Sprite => {
    if (anger) return anger;
    const b = bakePlateInfo('anger', () => bakeAngerTexture(T, art));
    anger = addSprite(b.tex, 54, 'normal');
    anger.name = 'kuroGlowAnger';
    anger.position.set(art.anger.cx, art.anger.cy, 0.3);
    anger.scale.set(art.anger.size, art.anger.size, 1);
    anchorToBoard(anger);
    return anger;
  };

  const ensureKeycaps = (): THREE.Sprite[] => {
    if (keycapSprites.length > 0) return keycapSprites;
    for (let i = 0; i < art.keycap.letters.length; i += 1) {
      const letter = art.keycap.letters[i] ?? labels.keys[i] ?? 'K';
      const b = bakePlateInfo(`key:${letter}`, () => bakeKeycapTexture(T, letter, art));
      const sprite = addSprite(b.tex, 40, 'normal');
      sprite.name = `kuroGlowKeycap:${letter}`;
      sprite.position.set(art.keycap.cx[i] ?? 0, art.keycap.cy[i] ?? 0, 0.35);
      sprite.scale.set(art.keycap.size, art.keycap.size, 1);
      anchorToBoard(sprite);
      keycapSprites.push(sprite);
    }
    return keycapSprites;
  };

  const ensureFlash = (): THREE.Sprite => {
    if (flash) return flash;
    flash = addSprite(bake('white', () => bakeSolidTexture(T)), 60);
    flash.name = 'kuroGlowFlash';
    flash.position.set(0, 0, 0);
    scene.add(flash);
    return flash;
  };

  // ---- spawners ------------------------------------------------------------------------------

  const spawnKeyLight = (keyId: string, level: number): void => {
    const ringTex = bake('ring.light', () => bakeKeyLightTexture(T));
    const slot = recycle(keyLights, KEYBOARD_GLOW.maxKeyLights, ringTex, (sprite) => {
      sprite.name = 'kuroGlowKeyLight';
      return { sprite, life: 0, max: KEYBOARD_GLOW.keyLightSec, baseW: 0.08, baseH: 0.08, baseY: 0 };
    });
    // ~2.3 keycap widths across, so the ring spills past the cap instead of hiding under it.
    const keyW = Math.max(0.16, desk.getBoardWidth() * 0.1);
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

  /**
   * One long thin arc across the whole board: a white core inside a magenta halo, thrown past both
   * ends of the keyboard from L2 on. It lives 120–200 ms and then goes back to the pool.
   */
  const spawnArc = (keyId: string, level: number, index: number): void => {
    const variant = Math.floor(Math.random() * KEYBOARD_GLOW.arcVariants) % KEYBOARD_GLOW.arcVariants;
    const arcTex = bake(`arc${variant}`, () => bakeArcTexture(T, variant, art));
    const poolEmpty = arcs.length === 0;
    const slot = recycle(arcs, KEYBOARD_GLOW.maxArcs, arcTex, (sprite) => {
      sprite.name = 'kuroGlowArc';
      return { sprite, life: 0, max: KEYBOARD_GLOW.arcLifeMaxSec, baseW: 0.2, baseH: 0.3, baseY: 0 };
    });
    if (poolEmpty) traceOnce('arc-pool', '电弧池创建');
    slot.sprite.material.map = arcTex;
    const boardW = desk.getBoardWidth();
    const k = Math.min(2, Math.max(0, level - 1));
    // The bolt reaches the board's full width at L1 and hangs off both ends at L2/L3.
    slot.baseW = boardW * art.arc.ofBoard[k];
    slot.baseH = art.arc.thickness * boardW;
    keyTopLocal(keyId, tmpLocal);
    // The second arc of a pair rides above the first, and slightly to one side.
    slot.baseY = tmpLocal.y + art.arc.thickness * boardW * (0.35 + 0.45 * index);
    const spread = index > 0 ? (Math.random() - 0.5) * boardW * 0.18 : 0;
    slot.sprite.position.set(tmpLocal.x * 0.25 + spread, slot.baseY, tmpLocal.z + (Math.random() - 0.5) * 0.1);
    slot.sprite.scale.set(slot.baseW, slot.baseH, 1);
    slot.sprite.material.rotation = (Math.random() - 0.5) * 0.16;
    slot.sprite.material.opacity = 0.95;
    slot.sprite.visible = true;
    slot.max =
      KEYBOARD_GLOW.arcLifeMinSec +
      Math.random() * (KEYBOARD_GLOW.arcLifeMaxSec - KEYBOARD_GLOW.arcLifeMinSec);
    slot.life = slot.max;
    trace('生成电弧', ` slot=${arcs.indexOf(slot) + 1} w=${slot.baseW.toFixed(2)}`);
  };

  const spawnShard = (burst: boolean): void => {
    if (!shardTextures) shardTextures = bakeShardTextures(T);
    const textures = shardTextures;
    const slotIndex = shards.length % art.shard.count;
    let slot: ShardSlot;
    if (shards.length < art.shard.count) {
      const shape = textures[slotIndex % textures.length];
      const sprite = addSprite(shape, 44, 'normal');
      sprite.name = 'kuroGlowShard';
      anchorToBoard(sprite);
      slot = { sprite, life: 0, max: 1, vx: 0, vy: 0, vz: 0, spin: 0, size: art.shard.size };
      shards.push(slot);
    } else {
      slot = shards[slotIndex];
      // Same pool, alternating the two shapes so a burst does not look like one repeated chip.
      slot.sprite.material.map = textures[slotIndex % textures.length];
    }
    const boardW = desk.getBoardWidth();
    const capY = desk.keyCapTopY();
    slot.size = art.shard.size * (0.6 + Math.random() * 0.7);
    slot.max = art.shard.lifeMinSec + Math.random() * (art.shard.lifeMaxSec - art.shard.lifeMinSec);
    slot.life = slot.max;
    slot.vx = (Math.random() - 0.5) * boardW * 0.35;
    slot.vz = (Math.random() - 0.5) * boardW * 0.2;
    slot.vy = art.shard.rise * (burst ? 1.5 : 1) * (0.6 + Math.random() * 0.8);
    slot.spin = (Math.random() - 0.5) * 9;
    slot.sprite.position.set(
      (Math.random() - 0.5) * boardW * 0.8,
      capY + 0.02 + Math.random() * 0.06,
      (Math.random() - 0.5) * boardW * 0.3,
    );
    slot.sprite.scale.set(slot.size, slot.size, 1);
    slot.sprite.material.color.setHex(art.shard.colors[slotIndex % art.shard.colors.length]);
    slot.sprite.material.rotation = Math.random() * Math.PI;
    slot.sprite.material.opacity = 0.95;
    slot.sprite.visible = true;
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
    sheet.material.opacity = 0.55 * envelope;
    sheet.visible = true;
    if (flashLeft <= 0) {
      sheet.visible = false;
      sheet.material.opacity = 0;
    }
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
    for (let i = 0; i < shards.length; i += 1) {
      const slot = shards[i];
      slot.life = 0;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
    for (let i = 0; i < plateSlots.length; i += 1) {
      const slot = plateSlots[i];
      if (!slot) continue;
      slot.prog = 0;
      slot.punch = 0;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
    for (let i = 0; i < 3; i += 1) {
      const sprite = i === 0 ? flame : i === 1 ? ring : anger;
      if (!sprite) continue;
      sprite.visible = false;
      sprite.material.opacity = 0;
    }
    for (let i = 0; i < keycapSprites.length; i += 1) {
      keycapSprites[i].visible = false;
      keycapSprites[i].material.opacity = 0;
    }
    if (panel) {
      panel.visible = false;
      panel.material.opacity = 0;
    }
    if (flash) {
      flash.visible = false;
      flash.material.opacity = 0;
    }
    flashLeft = 0;
    punchLeft = 0;
    shakeLeft = 0;
    levelBloom = 0;
    applyShake(0, 0);
    desk.setGlowTint(0, 0);
    visible = false;
  };

  const reattachAll = (): void => {
    for (const pool of [keyLights, arcs]) {
      for (let i = 0; i < pool.length; i += 1) if (pool[i].sprite.parent !== boardGroup) boardGroup.add(pool[i].sprite);
    }
    for (let i = 0; i < shards.length; i += 1) {
      if (shards[i].sprite.parent !== boardGroup) boardGroup.add(shards[i].sprite);
    }
    for (let i = 0; i < plateSlots.length; i += 1) {
      const slot = plateSlots[i];
      if (slot && slot.sprite.parent !== boardGroup) boardGroup.add(slot.sprite);
    }
    for (let i = 0; i < 3; i += 1) {
      const sprite = i === 0 ? flame : i === 1 ? ring : anger;
      if (sprite && sprite.parent !== boardGroup) boardGroup.add(sprite);
    }
    for (let i = 0; i < keycapSprites.length; i += 1) {
      if (keycapSprites[i].parent !== boardGroup) boardGroup.add(keycapSprites[i]);
    }
    if (panel && panel.parent !== boardGroup) boardGroup.add(panel);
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
      // Arcs start at L1 (sparse, short) and get denser and longer at L2/L3.
      const howMany = arcsForKey(level, Math.random());
      for (let i = 0; i < howMany; i += 1) spawnArc(keyId, level, i);
      if (level >= 3 && Math.random() < 0.55) spawnShard(false);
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
    // produced, and everything downstream — key tint, arcs, plates, flame, panel — follows `level`,
    // so one override here is the whole feature. Removing the file answers `null` and the ladder
    // takes over on the next frame.
    if (glowControl.forcedLevel !== null) {
      level = glowControl.forcedLevel;
      state.level = level;
      state.energy = FORCED_ENERGIES[level];
      state.levelSec = KEYBOARD_GLOW.dwellSec;
      // A pinned level is not an earned one: the MAX-hold rule does not accumulate while the switch
      // is on, so `echo 3` gives a steady MAX with no jolt every ten seconds, and `echo burst` is
      // the only thing that punches. Without this the switch would keep firing 極限突破 on its own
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

    // ---- L1 light rings under the pressed keys ------------------------------------------------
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

    // ---- the long arcs ------------------------------------------------------------------------
    for (let i = 0; i < arcs.length; i += 1) {
      const slot = arcs[i];
      if (slot.life <= 0) {
        if (slot.sprite.visible) slot.sprite.visible = false;
        continue;
      }
      slot.life = Math.max(0, slot.life - dt);
      const u = 1 - slot.life / slot.max;
      slot.sprite.material.opacity = 0.95 * (1 - u * u);
      slot.sprite.scale.set(slot.baseW * (1 + 0.06 * u), slot.baseH * (1 + 0.06 * u), 1);
      if (slot.life <= 0) slot.sprite.visible = false;
    }

    // ---- the flame: one bake, breathing and shaking, brighter with the level -------------------
    if (level > 0) {
      const sprite = ensureFlame();
      const bakesNow = flameBakes!;
      flameVariantSec += dt;
      if (flameVariantSec >= art.flame.variantSec) {
        flameVariantSec = 0;
        flameVariant = (flameVariant + 1) % art.flame.variants;
        sprite.material.map = bakesNow[flameVariant].tex;
      }
      const k = Math.min(2, level - 1);
      // Ease towards the level's size so a level change blooms instead of jumping.
      levelBloom += (k - levelBloom) * Math.min(1, dt * 6);
      const blob = Math.max(0, Math.min(2, levelBloom));
      const w = art.flame.w[0] + (art.flame.w[2] - art.flame.w[0]) * (blob / 2);
      const h = art.flame.h[0] + (art.flame.h[2] - art.flame.h[0]) * (blob / 2);
      flamePhase += dt;
      const breathe = 1 + art.flame.breathe * Math.sin((flamePhase / art.flame.breatheSec) * Math.PI * 2);
      const jx = (Math.random() - 0.5) * 2 * art.flame.jitter;
      const jy = (Math.random() - 0.5) * 2 * art.flame.jitter;
      // `h` is the ink's height; the sprite is taller by the canvas slack above and below it.
      const spriteH = h / art.flame.inkHeightFrac;
      sprite.scale.set(w * breathe, spriteH * breathe, 1);
      // The body's feet stay on the keyboard's rear edge; the flame grows upwards from there.
      sprite.position.set(
        art.flame.cx + jx,
        art.flame.baseY + spriteH * breathe * (art.flame.footFrac - 0.5) + jy,
        -0.25,
      );
      // Nearly opaque on purpose: the reference flame is a solid graphic with a hard white rim,
      // and a half-transparent one washes the rim out to grey.
      sprite.material.opacity = 0.93 + 0.02 * k;
      sprite.visible = true;
      traceOnce('flame', '出现火焰');
    } else if (flame && flame.visible) {
      flame.material.opacity = Math.max(0, flame.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec);
      if (flame.material.opacity <= 0) flame.visible = false;
    }

    // ---- the purple key panel, deeper with the level ------------------------------------------
    if (level > 0) {
      const mesh = ensurePanel();
      const want = art.panel.opacity[Math.min(2, level - 1)];
      mesh.visible = true;
      mesh.material.opacity = Math.min(want, mesh.material.opacity + dt * 3.2);
      traceOnce('panel', '出现紫面板');
    } else if (panel && panel.visible) {
      panel.material.opacity = Math.max(0, panel.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec);
      if (panel.material.opacity <= 0) panel.visible = false;
    }

    // ---- L3 ring ------------------------------------------------------------------------------
    if (level >= 3) {
      const sprite = ensureRing();
      ringSpin += art.ring.spinDegPerSec * dt;
      sprite.material.rotation = (ringSpin * Math.PI) / 180;
      sprite.material.opacity = Math.min(art.ring.opacity, sprite.material.opacity + dt * 2.4);
      sprite.visible = true;
      traceOnce('ring', '出现L3圆环');
    } else if (ring && ring.visible) {
      ring.material.opacity = Math.max(0, ring.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec);
      if (ring.material.opacity <= 0) ring.visible = false;
    }

    // ---- the anger mark: from L1 on, and it keeps beating while the hand is moving -------------
    if (level > 0) {
      const sprite = ensureAnger();
      const pulse = 1 + 0.05 * Math.sin((nowSec / art.anger.pulseSec) * Math.PI * 2);
      sprite.scale.set(art.anger.size * pulse, art.anger.size * pulse, 1);
      sprite.material.opacity = Math.min(1, sprite.material.opacity + dt * 5);
      sprite.visible = true;
      traceOnce('anger', '出现怒气符号');
    } else if (anger && anger.visible) {
      anger.material.opacity = Math.max(0, anger.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec);
      if (anger.material.opacity <= 0) anger.visible = false;
    }

    // ---- L3 floating keycaps ------------------------------------------------------------------
    if (level >= 3) {
      const caps = ensureKeycaps();
      for (let i = 0; i < caps.length; i += 1) {
        const bob = Math.sin(nowSec * 1.6 + i * 1.1) * 0.012;
        caps[i].position.y = (art.keycap.cy[i] ?? 0) + bob;
        caps[i].material.opacity = Math.min(1, caps[i].material.opacity + dt * 4);
        caps[i].visible = true;
        traceOnce(`key:${i}`, '出现键帽浮字', ` ${art.keycap.letters[i]}`);
      }
    } else {
      for (let i = 0; i < keycapSprites.length; i += 1) {
        const sprite = keycapSprites[i];
        if (!sprite.visible) continue;
        sprite.material.opacity = Math.max(0, sprite.material.opacity - dt / KEYBOARD_GLOW.plateFadeSec);
        if (sprite.material.opacity <= 0) sprite.visible = false;
      }
    }

    // ---- 極限突破: one punch, one white band, one jolt, a shower of shards ---------------------
    if (burst) {
      punchLeft = KEYBOARD_GLOW.burstPlateSec;
      shakeLeft = KEYBOARD_GLOW.shakeSec;
      flashLeft = KEYBOARD_GLOW.flashSec;
      for (let i = 0; i < plateSlots.length; i += 1) {
        const slot = plateSlots[i];
        if (slot && slot.prog > 0) slot.punch = 1;
      }
      for (let i = 0; i < 4; i += 1) spawnShard(true);
      traceOnce('plate-cry', '出现キィイン字牌');
      traceOnce('plate-burst', '出现極限突破字牌');
      trace('極限突破');
    }

    // ---- the plates: pop in over plateFadeSec, hold, fade back out ----------------------------
    const mask = level > 0 ? PLATE_MASK[Math.min(3, level)] : 0;
    const fadeStep = dt / KEYBOARD_GLOW.plateFadeSec;
    for (let i = 0; i < PLATE_KEYS.length; i += 1) {
      const on = (mask & (1 << i)) !== 0;
      const slot = plateSlots[i];
      if (!on && !slot) continue;
      const live = slot ?? ensurePlate(i);
      if (on) {
        const first = live.prog <= 0;
        live.prog = Math.min(1, live.prog + fadeStep);
        const ease = 1 - (1 - live.prog) * (1 - live.prog);
        // Pop in: a little bigger than life for the first beat, then settle.
        const pop = 1 + 0.18 * (1 - ease);
        const punch = live.punch > 0 ? 1 + (art.punchScale - 1) * live.punch : 1;
        live.sprite.scale.set(live.bake.quadW * pop * punch, live.bake.quadH * pop * punch, 1);
        live.sprite.material.opacity = ease;
        live.sprite.visible = true;
        if (first) traceOnce(`plate:${PLATE_KEYS[i]}`, plateTraceEvent(i), ` ${PLATE_KEYS[i]}`);
      } else if (live.prog > 0) {
        live.prog = Math.max(0, live.prog - fadeStep);
        const ease = live.prog * live.prog;
        live.sprite.material.opacity = ease;
        live.sprite.scale.set(
          live.bake.quadW * (1 + 0.1 * (1 - ease)),
          live.bake.quadH * (1 + 0.1 * (1 - ease)),
          1,
        );
        if (live.prog <= 0) live.sprite.visible = false;
      }
      if (live.punch > 0) live.punch = Math.max(0, live.punch - dt / KEYBOARD_GLOW.burstPlateSec);
    }

    // ---- the shards ---------------------------------------------------------------------------
    for (let i = 0; i < shards.length; i += 1) {
      const slot = shards[i];
      if (slot.life <= 0) {
        if (slot.sprite.visible) slot.sprite.visible = false;
        continue;
      }
      slot.life = Math.max(0, slot.life - dt);
      const u = 1 - slot.life / slot.max;
      slot.sprite.position.x += slot.vx * dt;
      slot.sprite.position.y += slot.vy * dt;
      slot.sprite.position.z += slot.vz * dt;
      // A touch of drag, so they drift up and hang instead of shooting off.
      slot.vy *= 1 - Math.min(1, dt * 1.4);
      slot.sprite.material.rotation += slot.spin * dt;
      const s = slot.size * (1 - 0.35 * u);
      slot.sprite.scale.set(s, s, 1);
      slot.sprite.material.opacity = 0.95 * (1 - u * u);
      if (slot.life <= 0) slot.sprite.visible = false;
    }


    // The jolt first, the flash second: the sheet is placed along the camera's own axis, so it has
    // to read the position the renderer is about to use, not last frame's.
    applyShake(dt, level);
    applyFlash(dt);

    let shardsLive = false;
    for (let i = 0; i < shards.length; i += 1) if (shards[i].life > 0) shardsLive = true;
    visible =
      level > 0 ||
      shardsLive ||
      liveCount(keyLights) > 0 ||
      liveCount(arcs) > 0 ||
      flashLeft > 0 ||
      shakeLeft > 0 ||
      punchLeft > 0;
    if (!visible) resetVisuals();
    return level;
  };

  /** The trace event name for a plate — kept stable so the log reads like the brief. */
  function plateTraceEvent(index: number): string {
    switch (PLATE_KEYS[index]) {
      case 'lv1':
        return '出现LV1字牌';
      case 'lv2':
        return '出现LV2字牌';
      case 'lv3':
        return '出现MAX字牌';
      case 'bachi':
        return '出现バチバチ字牌';
      case 'gogo':
        return '出现ゴゴゴ字牌';
      case 'cry':
        return '出现キィイン字牌';
      default:
        return '出现極限突破字牌';
    }
  }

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
    for (let i = 0; i < shards.length; i += 1) {
      shards[i].sprite.removeFromParent();
      shards[i].sprite.material.map = null;
      shards[i].sprite.material.dispose();
    }
    shards.length = 0;
    if (shardTextures) {
      for (const tex of shardTextures) disposeCanvasTexture(tex);
      shardTextures = null;
    }
    for (let i = 0; i < plateSlots.length; i += 1) {
      const slot = plateSlots[i];
      if (!slot) continue;
      slot.sprite.removeFromParent();
      slot.sprite.material.dispose();
      plateSlots[i] = null;
    }
    for (const sprite of [flame, ring, anger]) {
      if (!sprite) continue;
      sprite.removeFromParent();
      sprite.material.dispose();
    }
    flame = null;
    ring = null;
    anger = null;
    flameBakes = null;
    for (let i = 0; i < keycapSprites.length; i += 1) {
      keycapSprites[i].removeFromParent();
      keycapSprites[i].material.dispose();
    }
    keycapSprites = [];
    if (flash) {
      flash.removeFromParent();
      flash.material.dispose();
      flash = null;
    }
    if (panel) {
      panel.removeFromParent();
      panel.geometry.dispose();
      panel.material.dispose();
      panel = null;
    }
    for (const tex of bakes.values()) disposeCanvasTexture(tex);
    bakes.clear();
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
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const c = canvas.getContext('2d');
  if (!c) throw new Error('keyboardGlow: 2d canvas context unavailable');
  return [canvas, c];
}

/** Deterministic per-variant noise, so a given variant looks the same every time. */
function makeRng(seed: number): () => number {
  let s = (seed + 1) * 0x9e3779b1;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

/** Linear filter, no mipmaps, sRGB: the three settings that keep an upscaled bake crisp. */
function finishTexture(T: typeof import('three'), canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  tex.minFilter = T.LinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

type PlateArt = (typeof GLOW_ART)['plate'][keyof (typeof GLOW_ART)['plate']];

/**
 * One plate, drawn as a bitmap — never as a material effect.
 *
 * The order is the brief's: outer glow, then the solid drop copy, then the outline, then the fill.
 * The canvas is the *ink* plus its padding, and the ink's centre inside it is written back onto the
 * texture as `userData.inkCx/inkCy`, because the glow padding is not symmetric: without that the
 * plate sits a few pixels off the point the reference put it on.
 */
function bakePlateTexture(
  T: typeof import('three'),
  text: string,
  spec: PlateArt,
  art: typeof GLOW_ART,
): THREE.CanvasTexture {
  // Bake at `bakeScale` times the size the plate is drawn at in the app window.
  const capPx = Math.max(12, spec.cap * art.pxPerUnit.plate * art.bakeScale);
  const fontPx = capPx / art.capOfEm;
  const font = `900 italic ${fontPx.toFixed(2)}px ${art.fonts}`;
  const probe = newCanvas(1, 1)[1];
  probe.font = font;
  const textW = Math.max(1, probe.measureText(text).width);

  const outlineW = capPx * spec.outlineOfCap;
  const shadowStep = capPx * spec.shadowOfCap;
  const deepStep = capPx * (spec.deepShadowOfCap ?? 0);
  const glowPx = capPx * spec.glowOfCap;
  const padX = Math.ceil(glowPx * 1.1 + outlineW * 1.6 + 3);
  const padY = padX;
  const stepX = Math.max(shadowStep, deepStep);
  const width = Math.ceil(textW + outlineW * 2 + stepX + padX * 2);
  const height = Math.ceil(capPx * 1.24 + outlineW * 2 + stepX * 0.9 + padY * 2);
  const [canvas, g] = newCanvas(width, height);
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.lineJoin = 'round';
  g.lineCap = 'round';

  const cx = padX + outlineW + textW / 2;
  const capTop = padY + outlineW + capPx * 0.14;
  const baseline = capTop + capPx;

  // 1) outer glow: the text stroked in the glow colour, blurred, twice for the brighter plates.
  g.shadowColor = spec.glow;
  g.shadowBlur = glowPx;
  g.strokeStyle = spec.glow;
  g.lineWidth = outlineW * 1.15;
  for (let pass = 0; pass < spec.glowPasses; pass += 1) g.strokeText(text, cx, baseline);
  g.shadowBlur = 0;

  // 2) the solid drop copies, deepest first so the shallower one lands on top of it.
  if (spec.deepShadow && deepStep > 0) {
    g.fillStyle = spec.deepShadow;
    g.strokeStyle = spec.deepShadow;
    g.lineWidth = outlineW * 1.35;
    g.fillText(text, cx + deepStep * 1.4, baseline + deepStep * 1.6);
    g.strokeText(text, cx + deepStep * 1.4, baseline + deepStep * 1.6);
  }
  if (spec.shadow && shadowStep > 0) {
    g.fillStyle = spec.shadow;
    g.strokeStyle = spec.shadow;
    g.lineWidth = outlineW * 1.2;
    g.fillText(text, cx + shadowStep, baseline + shadowStep * 1.15);
    g.strokeText(text, cx + shadowStep, baseline + shadowStep * 1.15);
  }

  // 3) the outline, then 4) the fill.
  g.lineWidth = outlineW;
  g.strokeStyle = spec.outline;
  g.strokeText(text, cx, baseline);
  if (Array.isArray(spec.fill)) {
    const grad = g.createLinearGradient(0, capTop, 0, baseline);
    grad.addColorStop(0, spec.fill[0]);
    grad.addColorStop(0.5, spec.fill[1]);
    grad.addColorStop(1, spec.fill[2]);
    g.fillStyle = grad;
  } else {
    g.fillStyle = spec.fill;
  }
  g.fillText(text, cx, baseline);

  const inkTop = padY;
  const inkBottom = baseline + outlineW;
  const tex = finishTexture(T, canvas);
  // The ink box, as fractions from the top-left: what the sprite uses to sit where the panel put
  // the type rather than where the padding happens to fall, and what the projection test reads back
  // to report the *visible* size instead of the padded quad's.
  (tex as unknown as { userData: Record<string, number> }).userData = {
    inkCx: cx / width,
    inkCy: (inkTop + inkBottom) / 2 / height,
    inkWFrac: (textW + outlineW * 2) / width,
    inkHFrac: (inkBottom - inkTop) / height,
  };
  return tex;
}

/** The key light ring under a pressed key: a soft ring of level light spilling past the cap. */
function bakeKeyLightTexture(T: typeof import('three')): THREE.CanvasTexture {
  const size = 128;
  const [canvas, g] = newCanvas(size, size);
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0, 'rgba(255,255,255,0.10)');
  grad.addColorStop(0.42, 'rgba(232,121,249,0.30)');
  grad.addColorStop(0.62, 'rgba(168,85,247,0.55)');
  grad.addColorStop(0.78, 'rgba(168,85,247,0.12)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  g.fill();
  return finishTexture(T, canvas);
}

/**
 * The long arc: a thin white core inside a magenta halo, drawn as one bolt that runs the width of
 * the keyboard. Three variants, so two arcs on screen at once never look identical.
 */
function bakeArcTexture(
  T: typeof import('three'),
  variant: number,
  art: typeof GLOW_ART,
): THREE.CanvasTexture {
  const w = 512;
  const h = 96;
  const [canvas, g] = newCanvas(w, h);
  const rng = makeRng(variant * 97 + 13);
  g.lineCap = 'round';
  g.lineJoin = 'round';

  const steps = 16;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    xs.push(u * w);
    // A gentle wave with a jitter, so it reads as lightning rather than as a scribble.
    ys.push(h / 2 + Math.sin(u * Math.PI * (1.6 + rng())) * h * 0.16 + (rng() - 0.5) * h * 0.22);
  }

  const stroke = (width: number, colour: string, blur: number): void => {
    g.beginPath();
    g.moveTo(xs[0] ?? 0, ys[0] ?? h / 2);
    for (let i = 1; i < xs.length; i += 1) g.lineTo(xs[i] ?? 0, ys[i] ?? h / 2);
    g.lineWidth = width;
    g.strokeStyle = colour;
    if (blur > 0) {
      g.shadowColor = colour;
      g.shadowBlur = blur;
    }
    g.stroke();
    g.shadowBlur = 0;
  };
  stroke(h * 0.16, 'rgba(236,72,153,0.55)', h * 0.3);
  stroke(h * 0.09, 'rgba(244,114,182,0.8)', h * 0.16);
  stroke(h * 0.03, '#FFFFFF', 0);
  return finishTexture(T, canvas);
}

/**
 * The flame: one wide, low body of fire with seven rounded licks on top, a white rim and a magenta
 * halo. Baked twice (two variants) and alternated slowly — a flicker, not a frame loop.
 */
function bakeFlameTexture(
  T: typeof import('three'),
  variant: number,
  art: typeof GLOW_ART,
): THREE.CanvasTexture {
  // The canvas is the *ink* plus a hair of slack: the ink fills `inkHeightFrac` of it, so the
  // sprite's own height means what the art table says. Six-to-one is the L1 ink's own aspect.
  const w = 640;
  const h = 120;
  const [canvas, g] = newCanvas(w, h);
  const rng = makeRng(variant * 313 + 29);
  const licks = art.flame.spikes;
  // The dense body sits at the bottom; the licks rise off its top edge and are what makes the
  // silhouette read as fire rather than as a purple band.
  // A thin dense body with tall, clearly separated licks: the reference lets the black silhouette
  // show through between the flames, and a fat continuous band does not.
  const bodyTop = h * 0.68;
  const feet = h * 0.97;
  const belly = h * 0.09;
  const centres: number[] = [];
  const heights: number[] = [];
  const widths: number[] = [];
  for (let i = 0; i < licks; i += 1) {
    centres.push(w * (0.09 + (i / (licks - 1)) * 0.82) + (rng() - 0.5) * w * 0.04);
    // Tall in the middle, shorter at the shoulders: the reference flame has one dominant lick.
    const centreBias = 1 - Math.abs(i / (licks - 1) - 0.42) * 1.1;
    // Wider than they are tall, so the tips read as rounded licks instead of as a sawtooth crown.
    heights.push(h * (0.16 + 0.34 * Math.max(0.2, centreBias)) * (0.85 + rng() * 0.35));
    widths.push(w * (0.075 + rng() * 0.035));
  }

  const samples = 128;
  const up: Array<[number, number]> = [];
  const down: Array<[number, number]> = [];
  for (let i = 0; i <= samples; i += 1) {
    const u = i / samples;
    const x = u * w;
    // The body tapers to nothing at both ends, so the flame reads as one wide lick of fire with
    // wisps at its shoulders rather than as a rectangle.
    const taper = Math.pow(Math.sin(Math.PI * u), 0.45);
    let bump = 0;
    for (let s = 0; s < licks; s += 1) {
      const dx = Math.abs(x - (centres[s] ?? 0)) / (widths[s] ?? 1);
      if (dx < 1) bump = Math.max(bump, (heights[s] ?? 0) * Math.cos((dx * Math.PI) / 2) ** 2);
    }
    // Rounded tips come free from the cos^2 profile above — no saw edges anywhere in here.
    up.push([x, bodyTop - bump * taper]);
    down.push([x, feet - belly * (1 - taper)]);
  }

  const path = (): void => {
    g.beginPath();
    g.moveTo(up[0]?.[0] ?? 0, up[0]?.[1] ?? 0);
    for (let i = 1; i < up.length; i += 1) g.lineTo(up[i][0], up[i][1]);
    for (let i = down.length - 1; i >= 0; i -= 1) g.lineTo(down[i][0], down[i][1]);
    g.closePath();
  };

  // 1) the magenta halo, twice, so it reads outside the silhouette.
  g.shadowColor = art.flame.halo;
  g.shadowBlur = h * 0.24;
  g.fillStyle = art.flame.halo;
  path();
  g.fill();
  g.fill();
  g.shadowBlur = 0;

  // 2) the body: deep purple at the feet, violet through the middle, magenta at the tips.
  const grad = g.createLinearGradient(0, h * 0.02, 0, feet);
  grad.addColorStop(0, art.flame.top);
  grad.addColorStop(0.3, art.flame.top);
  grad.addColorStop(0.62, art.flame.middle);
  grad.addColorStop(1, art.flame.bottom);
  g.fillStyle = grad;
  path();
  g.fill();

  // 3) a bright inner band just above the feet — the ref's flame is hottest where it meets the
  //    keyboard.
  const hot = g.createLinearGradient(0, feet - h * 0.3, 0, feet);
  hot.addColorStop(0, 'rgba(255,247,255,0)');
  hot.addColorStop(1, 'rgba(255,247,255,0.5)');
  g.fillStyle = hot;
  path();
  g.fill();

  // 4) the white rim: the loudest line in the reference.
  g.lineWidth = h * 0.055;
  g.strokeStyle = art.flame.rim;
  g.stroke();
  return finishTexture(T, canvas);
}

/**
 * The translucent purple panel over the left/centre of the keyboard: a violet wash, a few bright
 * horizontal streaks, and one red band, exactly the three things the reference panel shows.
 */
function bakePanelTexture(T: typeof import('three'), art: typeof GLOW_ART): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const [canvas, g] = newCanvas(w, h);
  const base = g.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, 'rgba(139,92,246,0.62)');
  base.addColorStop(0.55, 'rgba(109,40,217,0.72)');
  base.addColorStop(1, 'rgba(76,29,149,0.8)');
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);

  // Four bright streaks running across the board.
  for (let i = 0; i < 4; i += 1) {
    const y = h * (0.16 + i * 0.2) + (i % 2 === 0 ? 4 : -3);
    const streak = g.createLinearGradient(0, y - h * 0.02, 0, y + h * 0.05);
    streak.addColorStop(0, 'rgba(245,208,254,0)');
    streak.addColorStop(0.45, 'rgba(245,208,254,0.55)');
    streak.addColorStop(1, 'rgba(245,208,254,0)');
    g.fillStyle = streak;
    g.fillRect(0, y - h * 0.02, w, h * 0.07);
  }

  // One red band, low and left: the reference has exactly one.
  g.fillStyle = 'rgba(239,68,68,0.55)';
  g.fillRect(w * 0.02, h * 0.62, w * 0.5, h * 0.1);

  // Soft edges: a wash that stops on a hard rectangle reads as a pasted sheet, not as light on the
  // keys. `destination-in` keeps what is already drawn and multiplies its alpha by the mask below.
  const maskX = g.createLinearGradient(0, 0, w, 0);
  maskX.addColorStop(0, 'rgba(0,0,0,1)');
  maskX.addColorStop(0.72, 'rgba(0,0,0,0.85)');
  maskX.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalCompositeOperation = 'destination-in';
  g.fillStyle = maskX;
  g.fillRect(0, 0, w, h);
  const maskY = g.createLinearGradient(0, 0, 0, h);
  maskY.addColorStop(0, 'rgba(0,0,0,0)');
  maskY.addColorStop(0.12, 'rgba(0,0,0,1)');
  maskY.addColorStop(0.82, 'rgba(0,0,0,1)');
  maskY.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = maskY;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';
  return finishTexture(T, canvas);
}

/**
 * The MAX ring: one big dashed magenta ellipse around the keyboard. The bright segments travel
 * because the sprite is rotated slowly, not because the texture changes.
 */
function bakeRingTexture(T: typeof import('three'), art: typeof GLOW_ART): THREE.CanvasTexture {
  const w = 512;
  const h = 384;
  const [canvas, g] = newCanvas(w, h);
  const rx = w * 0.46;
  const ry = h * 0.44;
  const ellipse = (): void => {
    g.beginPath();
    g.ellipse(w / 2, h / 2, rx, ry, 0, 0, Math.PI * 2);
  };
  g.lineCap = 'round';
  // A soft haze under the line, then the dashed line itself, then three bright arcs on top.
  g.shadowColor = art.ring.color;
  g.shadowBlur = h * 0.05;
  g.strokeStyle = 'rgba(232,121,249,0.38)';
  g.lineWidth = h * 0.02;
  ellipse();
  g.stroke();
  g.shadowBlur = 0;

  g.setLineDash([26, 34]);
  g.strokeStyle = 'rgba(240,171,252,0.8)';
  g.lineWidth = h * 0.011;
  ellipse();
  g.stroke();
  g.setLineDash([]);

  // Three brighter segments, the "arcs running along the ring".
  for (let i = 0; i < 3; i += 1) {
    const start = (i / 3) * Math.PI * 2 + 0.4;
    g.beginPath();
    g.ellipse(w / 2, h / 2, rx, ry, 0, start, start + 0.42);
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.lineWidth = h * 0.018;
    g.shadowColor = 'rgba(236,72,153,0.95)';
    g.shadowBlur = h * 0.03;
    g.stroke();
    g.shadowBlur = 0;
  }
  return finishTexture(T, canvas);
}

/** The comic anger mark: four fat red petals around an empty centre, dark-rimmed. */
function bakeAngerTexture(T: typeof import('three'), art: typeof GLOW_ART): THREE.CanvasTexture {
  const size = 256;
  const [canvas, g] = newCanvas(size, size);
  const c = size / 2;
  g.lineCap = 'round';
  // Four fat lobes with clear gaps between them — the 💢 mark, not a dotted circle (which is what
  // four near-full-length arcs came out as in the first pass).
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    for (const [radius, width, colour] of [
      [size * 0.3, size * 0.22, art.anger.edge],
      [size * 0.3, size * 0.15, art.anger.color],
    ] as Array<[number, number, string]>) {
      g.beginPath();
      g.ellipse(c, c, radius, radius, 0, a - 0.28, a + 0.28);
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.lineCap = 'round';
      g.stroke();
    }
  }
  return finishTexture(T, canvas);
}

/** A white keycap with a black letter — tinted by the sprite material, so one bake per letter. */
function bakeKeycapTexture(
  T: typeof import('three'),
  letter: string,
  art: typeof GLOW_ART,
): THREE.CanvasTexture {
  const size = 128;
  const [canvas, g] = newCanvas(size, size);
  const inset = size * 0.06;
  const r = size * 0.12;
  const roundRect = (x: number, y: number, w: number, h: number, radius: number): void => {
    g.beginPath();
    g.moveTo(x + radius, y);
    g.lineTo(x + w - radius, y);
    g.quadraticCurveTo(x + w, y, x + w, y + radius);
    g.lineTo(x + w, y + h - radius);
    g.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    g.lineTo(x + radius, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - radius);
    g.lineTo(x, y + radius);
    g.quadraticCurveTo(x, y, x + radius, y);
    g.closePath();
  };
  // The cap: a black rim, a white face.
  roundRect(inset, inset, size - inset * 2, size - inset * 2, r);
  g.fillStyle = '#16161A';
  g.fill();
  roundRect(inset + size * 0.045, inset + size * 0.045, size - inset * 2 - size * 0.09, size - inset * 2 - size * 0.09, r * 0.8);
  g.fillStyle = '#FCFAFF';
  g.fill();
  g.fillStyle = '#16161A';
  g.font = `700 ${size * 0.44}px ${art.fonts}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(letter, size / 2, size * 0.54);
  return finishTexture(T, canvas);
}

/** The two white chip shapes the L3 shards use; the material colour supplies the hue. */
function bakeShardTextures(T: typeof import('three')): THREE.CanvasTexture[] {
  const size = 64;
  const square = newCanvas(size, size);
  square[1].fillStyle = '#FFFFFF';
  square[1].fillRect(size * 0.18, size * 0.18, size * 0.64, size * 0.64);
  const triangle = newCanvas(size, size);
  triangle[1].fillStyle = '#FFFFFF';
  triangle[1].beginPath();
  triangle[1].moveTo(size * 0.5, size * 0.14);
  triangle[1].lineTo(size * 0.88, size * 0.84);
  triangle[1].lineTo(size * 0.12, size * 0.84);
  triangle[1].closePath();
  triangle[1].fill();
  return [finishTexture(T, square[0]), finishTexture(T, triangle[0])];
}

function bakeSolidTexture(T: typeof import('three')): THREE.CanvasTexture {
  const [canvas, g] = newCanvas(8, 8);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 8, 8);
  return finishTexture(T, canvas);
}
