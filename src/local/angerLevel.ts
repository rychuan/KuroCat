/**
 * Round 82: the plate's anger level is charged by **time spent typing**, not by key count.
 *
 * `points` starts at 0 and climbs while the person is typing; the threshold and the speed depend on
 * the current stage, exactly matching the owner's numbers:
 *
 *   | stage | target points | typing time | points / second |
 *   |-------|---------------|-------------|-----------------|
 *   | → LV1 | 20            | 1.0 s       | 20              |
 *   | → LV2 | 50            | +2.0 s      | 15              |
 *   | → LV3 | 100           | +3.0 s      | 50/3            |
 *
 * Round 84: the last stage is 3 s, not 5 s, so the three levels land at **1 / 3 / 6 s** of
 * continuous typing. `50/3` is written as an expression, not 16.67, so the 6 s boundary cannot drift
 * by float rounding.
 *
 * "Typing" is the old adjacency test: the gap between the last two real keys is ≤ `runGapSec`
 * (0.2 s). A slower gap (> 0.2 s) **freezes** the points — no gain, no loss. Round 83: stopping does
 * not clear the level by itself — the plate keeps its remaining hold, and the frame its fade ends is
 * the frame `points`/`level` clear (the owner's 「字牌消失后怒气不再生效」). While typing, the engine
 * tops the run's hold back up, so the plate stays on screen as long as the person keeps typing. The
 * fixed `resetSec` survives only as the fallback for when no plate can be followed (switch off,
 * privacy/sleep/scruff, no host, or no run on screen). Key frequency above the threshold does not
 * matter: 5 keys/s and 15 keys/s reach the same levels after the same seconds.
 *
 * The level is **independent of `annoy`**: it keeps charging while `isCross` and through the
 * cooldown. Privacy / sleep / scruff stop real keys from reaching this module, so the points simply
 * freeze (and the fallback clock still runs on real time). Nothing is persisted: a fresh process
 * starts at LV0.
 */

export const ANGER_LEVEL = {
  max: 3,
  /** Points needed for LV1 / LV2 / LV3 (index = level); LV0 is 0. */
  thresholds: [0, 20, 50, 100] as const,
  /** Points per second while typing at LV0 / LV1 / LV2; LV3 stops. 1 / 3 / 6 s cumulative. */
  rates: [20, 15, 50 / 3] as const,
  /** Adjacent keys at most this far apart count as typing; slower keys freeze the points. */
  runGapSec: 0.2,
  /** Fallback only (round 83): silence clears the level when no plate run can be followed. */
  resetSec: 2,
  /** Arc count per level (LV0 draws none; the small-plate cap of 12 lives in the draw). */
  counts: [0, 8, 12, 16] as const,
} as const;

/** Mutable state, one per engine. Never re-created per frame. */
export interface AngerLevelState {
  level: number;
  /** Accumulated anger points, 0…100. */
  points: number;
  /** Engine time of the last real (non-repeat, non-synthetic) key, or -Infinity at startup. */
  lastRealKeyAt: number;
}

export function createAngerLevel(lastRealKeyAt = Number.NEGATIVE_INFINITY): AngerLevelState {
  return { level: 0, points: 0, lastRealKeyAt };
}

/**
 * A real key at `now`. It only refreshes the typing clock (and the 2-second reset clock); the points
 * are gained per frame inside `angerLevelTick`, never per key.
 */
export function angerLevelOnRealKey(state: AngerLevelState, now: number): void {
  state.lastRealKeyAt = now;
}

/**
 * Round 83: what the plate says about itself this frame. The engine fills `typing` **before** stepping
 * the plate (the plate tops its hold up while that is true) and `stepAngerPlate` fills the three
 * outputs in place — one object per engine, never allocated per frame.
 *
 *   - `available` — the plate could run this frame (switch on, a host, a bake, not privacy/asleep/
 *     scruff). When it is false there is no 「字牌消失」 to follow, so the 2 s fallback rules.
 *   - `active`    — a plate run is on screen right now.
 *   - `ended`     — the run's fade ended on this frame; the level clears on the very same frame.
 */
export interface AngerPlateRunFacts {
  typing: boolean;
  available: boolean;
  active: boolean;
  ended: boolean;
}

/** True while the last real key is close enough to count as continuous typing. */
export function angerLevelTyping(state: AngerLevelState, now: number): boolean {
  return now - state.lastRealKeyAt <= ANGER_LEVEL.runGapSec;
}

/**
 * One frame: charge while typing, freeze on a slow key (> `runGapSec`), and clear the level.
 *
 * Round 83 replaced the fixed 2 s reset with **the plate's own disappearance**: while a run is on
 * screen, stopping does not clear anything — the plate walks its remaining hold and fade, and the
 * frame that ends the fade clears `points` and `level`. The 2 s clock survives only as the fallback
 * for when there is no plate to follow (switch off, privacy/asleep/scruff, no host, or no run on
 * screen at all), so the level cannot hang around as a zombie.
 *
 * Crossing a threshold snaps `points` to that threshold so the next stage starts from exactly
 * 20 / 50 / 100 (the owner's arithmetic does not carry a fraction).
 */
export function angerLevelTick(
  state: AngerLevelState,
  now: number,
  dt: number,
  plate: AngerPlateRunFacts | null = null,
): void {
  if (plate && plate.available) {
    if (plate.ended || (!plate.active && now - state.lastRealKeyAt >= ANGER_LEVEL.resetSec)) {
      state.level = 0;
      state.points = 0;
      return;
    }
  } else if (now - state.lastRealKeyAt >= ANGER_LEVEL.resetSec) {
    state.level = 0;
    state.points = 0;
    return;
  }
  if (state.level >= ANGER_LEVEL.max) return;
  if (now - state.lastRealKeyAt > ANGER_LEVEL.runGapSec) return; // freeze: no gain, no reset
  state.points += ANGER_LEVEL.rates[state.level] * Math.max(0, dt);
  const target = ANGER_LEVEL.thresholds[state.level + 1];
  if (state.points >= target - 1e-9) {
    state.level += 1;
    state.points = ANGER_LEVEL.thresholds[state.level];
  }
  if (state.level >= ANGER_LEVEL.max) state.points = ANGER_LEVEL.thresholds[ANGER_LEVEL.max];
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
