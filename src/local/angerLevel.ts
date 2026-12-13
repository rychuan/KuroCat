/**
 * Round 78 (batch 1): the plate's anger **level**, charged by real typing.
 *
 * Two channels fill one 0.45-energy step per level (the same energy the grumpy state machine already
 * uses, so the two stories agree):
 *
 *   - a mashing burst (the engine's own 3-keys-in-0.2-s test) adds **0.45** at once;
 *   - while `cps > 5`, every frame adds `(cps - 5) × 0.09 × dt`.
 *
 * Each full 0.45 raises the level by one, capped at 3, and any overflow carries into the next step.
 * Once LV3 is reached charge stops accumulating.
 *
 * The level is **independent of `annoy`**: it keeps charging while `isCross` (the outburst) and
 * through the cooldown, because it answers 「how hard has the person been hammering the keys」, not
 * 「is the cat angry right now」. The only way down is the **2-second rule**: `now − lastRealKeyAt >=
 * 2.0` drops straight to LV0 and empties the charge (not one level at a time). Every real key resets
 * that clock, even a key too slow to charge anything; synthetic/demo keys never reach this module.
 *
 * Privacy / sleep / scruff pause new charge but the 2-second reset is still checked against real
 * time by the caller. Nothing is persisted: a fresh process starts at LV0.
 */

export const ANGER_LEVEL = {
  max: 3,
  /** Energy one level costs, and one burst's reward. */
  step: 0.45,
  burstReward: 0.45,
  /** Typing-rate channel: above `cpsThreshold`, `(cps − threshold) × cpsRate` energy per second. */
  cpsThreshold: 5,
  cpsRate: 0.09,
  /** No real key for this long → LV0 immediately. */
  resetSec: 2,
  /** Arc count per level (LV0 draws none; the small-plate cap of 12 lives in the draw). */
  counts: [0, 8, 12, 16] as const,
} as const;

/** Mutable state, one per engine. Never re-created per frame. */
export interface AngerLevelState {
  level: number;
  charge: number;
  /** Engine time of the last real (non-repeat, non-synthetic) key, or -Infinity at startup. */
  lastRealKeyAt: number;
}

export function createAngerLevel(lastRealKeyAt = Number.NEGATIVE_INFINITY): AngerLevelState {
  return { level: 0, charge: 0, lastRealKeyAt };
}

const EPS = 1e-9;

/** Spend full steps: level up while charge ≥ step, capped; at LV3 charge is dropped. */
function levelUp(state: AngerLevelState): void {
  while (state.level < ANGER_LEVEL.max && state.charge >= ANGER_LEVEL.step - EPS) {
    state.charge -= ANGER_LEVEL.step;
    state.level += 1;
  }
  if (state.level >= ANGER_LEVEL.max) state.charge = 0;
}

/**
 * A real key at `now`. Always refreshes the 2-second clock; a mashing burst adds its reward.
 * Deliberately **not** gated on `isCross` — that is the whole point of the level model.
 */
export function angerLevelOnRealKey(state: AngerLevelState, now: number, burst: boolean): void {
  state.lastRealKeyAt = now;
  if (!burst || state.level >= ANGER_LEVEL.max) return;
  state.charge += ANGER_LEVEL.burstReward;
  levelUp(state);
}

/**
 * One frame: apply the 2-second reset, then the typing-rate charge (unless paused or already LV3).
 * `dt` is seconds; `cps` is the engine's keys-in-the-last-second count, the same one `annoy` uses.
 */
export function angerLevelTick(
  state: AngerLevelState,
  now: number,
  dt: number,
  cps: number,
  paused: boolean,
): void {
  if (now - state.lastRealKeyAt >= ANGER_LEVEL.resetSec) {
    state.level = 0;
    state.charge = 0;
    return;
  }
  if (paused || state.level >= ANGER_LEVEL.max) return;
  if (cps > ANGER_LEVEL.cpsThreshold) {
    state.charge += (cps - ANGER_LEVEL.cpsThreshold) * ANGER_LEVEL.cpsRate * Math.max(0, dt);
    levelUp(state);
  }
}

/** Arc count for a level, 0/8/12/16. */
export function angerLevelArcs(level: number): number {
  const l = Math.max(0, Math.min(ANGER_LEVEL.max, Math.round(level) || 0));
  return ANGER_LEVEL.counts[l];
}

/**
 * The shake tier a level asks for: LV0/LV1 → 低, LV2 → 中, LV3 → 高. LV0 is the neutral low tier
 * (`angerEffectiveLevel` returns 1 for the manual-low cap, so a real run never asks for "tier -1").
 */
export function angerLevelShakeTier(level: number): number {
  const l = Math.max(0, Math.min(ANGER_LEVEL.max, Math.round(level) || 0));
  return l >= 3 ? 2 : l >= 2 ? 1 : 0;
}

/**
 * The level a run is allowed to use: the live level, capped by the manual 「强度」 + 1 (manual low →
 * LV1, mid → LV2, high → LV3). With 「跟随怒气」 off the manual cap *is* the level, so the plate
 * behaves exactly like the fixed manual tier.
 */
export function angerEffectiveLevel(liveLevel: number, manualTier: number, followAnger: boolean): number {
  const manual = Math.max(0, Math.min(2, Math.round(manualTier) || 0));
  const cap = Math.min(ANGER_LEVEL.max, manual + 1);
  if (!followAnger) return cap;
  return Math.min(cap, Math.max(0, Math.round(liveLevel) || 0));
}

/**
 * One step of the arc-count ramp: on an upgrade, one additional slot becomes drawable every 75 ms
 * (the 60–90 ms band the owner asked for). Pure; the effect unit stores the returned float.
 */
export function angerLevelRampCount(shown: number, target: number, elapsedSec: number): number {
  if (target <= shown) return shown;
  return Math.min(target, shown + Math.max(0, elapsedSec) / 0.075);
}

/** One step of the reset fade: 0 → 1 over ~130 ms (100–160 ms band). */
export function angerLevelFadeStep(fade: number, elapsedSec: number): number {
  return Math.max(0, fade - Math.max(0, elapsedSec) / 0.13);
}

/**
 * One step of the shake-tier ramp: at most one tier per 150 ms (the 120–180 ms band), so a level
 * change moves the entrance jitter smoothly instead of snapping. `dt` is seconds.
 */
export function angerLevelShakeRamp(current: number, target: number, dt: number): number {
  const step = Math.max(0, dt) / 0.15;
  return current + Math.max(-step, Math.min(step, target - current));
}
