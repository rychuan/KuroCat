/**
 * Round 78 (batch 1): the plate's anger **level**, charged by real typing.
 *
 * **One burst, one charge.** A "burst" is three real keys whose **adjacent gaps** each stay ≤
 * `runGapSec` (0.2 s). A gap **above** the threshold but below the 2-second reset **freezes** the
 * run: the counter neither grows nor clears, so slowing down only stops progress. Only two seconds
 * without any key clears it. When the third key lands the model charges **0.45 once**, then sets
 * `runKeys = 0` so the 4th and 5th keys of the same mash do **not** charge again. The rhythm is
 * exactly 3 / 6 / 9 keys → LV1 / LV2 / LV3 for every qualifying interval (50–190 ms).
 *
 * There is no continuous CPS channel for the level: sustained typing is not a burst, and `annoy`'s own
 * CPS energy (`(cps − 5) × 0.09`/s) is untouched and unrelated. Each full 0.45 raises the level by
 * one, capped at 3; LV3 stops charging.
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
  /** Adjacent keys at most this far apart count toward the run; slower keys freeze it. */
  runGapSec: 0.2,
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
  /** Keys in the current burst run; reset to 0 on every burst. */
  runKeys: number;
}

export function createAngerLevel(lastRealKeyAt = Number.NEGATIVE_INFINITY): AngerLevelState {
  return { level: 0, charge: 0, lastRealKeyAt, runKeys: 0 };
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
 * A real key at `now`. Always refreshes the 2-second clock. The run counter charges exactly once per
 * three keys: keys 3, 6, 9 … raise the level; 4, 5, 7, 8 do nothing. Deliberately **not** gated on
 * `isCross` — that is the whole point of the level model.
 */
export function angerLevelOnRealKey(state: AngerLevelState, now: number): void {
  // Judge the run by the gap between *adjacent* keys. A gap above `runGapSec` but below the 2 s
  // reset **freezes** the counter (no increment, no clear); only the 2 s reset clears it.
  const gap = now - state.lastRealKeyAt;
  state.lastRealKeyAt = now;
  if (!Number.isFinite(gap) || gap >= ANGER_LEVEL.resetSec) {
    state.runKeys = 1; // first key ever, or the first key after the 2 s reset
  } else if (gap <= ANGER_LEVEL.runGapSec) {
    state.runKeys += 1;
  }
  if (state.runKeys < 3) return;
  // Third key of this run: one burst, then zero the counter so the 4th/5th cannot re-charge.
  state.runKeys = 0;
  if (state.level >= ANGER_LEVEL.max) return;
  state.charge += ANGER_LEVEL.burstReward;
  levelUp(state);
}

/**
 * One frame: only the 2-second reset lives here now. Charging is exclusively key-driven (and the
 * engine ignores real keys during privacy/sleep/scruff, so those pause charging by construction).
 */
export function angerLevelTick(state: AngerLevelState, now: number): void {
  if (now - state.lastRealKeyAt >= ANGER_LEVEL.resetSec) {
    state.level = 0;
    state.charge = 0;
    state.runKeys = 0;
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
