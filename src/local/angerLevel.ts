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
 * tops the run's hold back up, so the plate stays on screen as long as the person keeps typing.
 * Round 87 (owner's new rule): **two seconds without a real key clears the level** and tells the
 * plate to cut its remaining hold and fade out early; the fade-end clear survives as the fallback
 * for a run that ends for another reason. Round 105 gives tail clicks a separate 6 s activity window;
 * any real key immediately restores the 2 s keyboard rule. The same rise into LV1 (1 s of typing) is
 * outburst — see `angerLevelWantsOutburst`. Key frequency above the threshold does not matter:
 * 5 keys/s and 15 keys/s reach the same levels after the same seconds.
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
  /**
   * Points per second at LV1 / LV2; LV3 stops. Round 94: the LV0 rate is `rates[0] / chargeSec`, so
   * 「蓄力时长」 T decides only LV1 (`T` s), while LV1→LV2 is always +2 s and LV2→LV3 always +3 s
   * (`50 / 3` points/s for the last stage). Plan-14's fixed `10` would make it +5 s; the owner's
   * final table is T / T+2 / T+5.
   */
  rates: [20, 15, 50 / 3] as const,
  /** Adjacent keys at most this far apart count as typing; slower keys freeze the points. */
  runGapSec: 0.2,
  /** No plate on screen: no real key for this long clears the level (the fallback). */
  resetSec: 2,
  /** Arc count per level (LV0 draws none). Round 94: 12 / 16 / 20. */
  counts: [0, 12, 16, 20] as const,
} as const;

export const ANGER_LEVEL_TAIL_RESET_SEC = 6;

/**
 * Round 94: 「蓄力时长」 in seconds (2 / 3 / 5). It is the LV1 threshold, the stop-residual length and
 * the rate divisor; set from the plate settings (`setAngerPlateSettings`) through
 * `setAngerLevelChargeSec`.
 */
export const ANGER_LEVEL_CHARGE_TIERS = [2, 3, 5] as const;
let chargeSec = 3;

export function setAngerLevelChargeSec(sec: number): void {
  const n = Number(sec);
  chargeSec = ANGER_LEVEL_CHARGE_TIERS.includes(n as (typeof ANGER_LEVEL_CHARGE_TIERS)[number]) ? n : 3;
}

export function angerLevelChargeSec(): number {
  return chargeSec;
}

/** Mutable state, one per engine. Never re-created per frame. */
export interface AngerLevelState {
  level: number;
  /** Accumulated anger points, 0…100. */
  points: number;
  /** Engine time of the last real key or tail click, or -Infinity at startup. */
  lastRealKeyAt: number;
  /** Equal to `lastRealKeyAt` when the latest activity was a tail click; otherwise -Infinity. */
  lastTailPokeAt: number;
}

export function createAngerLevel(lastRealKeyAt = Number.NEGATIVE_INFINITY): AngerLevelState {
  return { level: 0, points: 0, lastRealKeyAt, lastTailPokeAt: Number.NEGATIVE_INFINITY };
}

/**
 * A real key at `now`. It only refreshes the typing clock (and the 2-second reset clock); the points
 * are gained per frame inside `angerLevelTick`, never per key.
 */
export function angerLevelOnRealKey(
  state: AngerLevelState,
  now: number,
  /** Round 94: with a plate on screen the residual is the charge time (T), otherwise 2 s. */
  residualSec = ANGER_LEVEL.resetSec,
): void {
  // Round 87: a key arriving after the pause starts from zero even if no frame happened to tick
  // inside the pause — the pause is over, and stale points must not carry across it.
  if (now - state.lastRealKeyAt >= residualSec) {
    state.level = 0;
    state.points = 0;
  }
  state.lastRealKeyAt = now;
  state.lastTailPokeAt = Number.NEGATIVE_INFINITY;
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
  /** Round 87: seconds since the last real key; the plate cuts its hold early at `resetSec`. */
  silentSec: number;
  /**
   * Round 89: the run's own end, in seconds, as this frame plans it — `pop + hold + holdBonus + fade`
   * while visible, the **real elapsed age** on the fade-end frame, 0 when no plate is in play. The
   * engine hands this single scalar to `outburstOver`, so the cat stops being angry on the frame the
   * plate actually disappears instead of on the theoretical (or skipped) hold.
   */
  plateSec: number;
  available: boolean;
  active: boolean;
  ended: boolean;
  /**
   * Round 104: Edge-Peek (or its drag preview) wants the whole plate component hidden this frame.
   * The engine writes the intent; `stepAngerPlate` ends an on-screen run before creating a mount,
   * keeps the run's clock in step and reports `plateSec = 0`, so the shout closes on the no-plate
   * cap/early rules and nothing is replayed on return.
   */
  peekSuppressed: boolean;
}

/** True while the last real key is close enough to count as continuous typing. */
export function angerLevelTyping(state: AngerLevelState, now: number): boolean {
  return now - state.lastRealKeyAt <= ANGER_LEVEL.runGapSec;
}

/**
 * Round 88/105: every third tail click raises one level. Tail progress has its own 6 s activity
 * window, while `angerLevelOnRealKey` immediately returns the shared clock to the keyboard's rules.
 */
export interface AngerLevelTail {
  pokes: number;
}

export function createAngerLevelTail(): AngerLevelTail {
  return { pokes: 0 };
}

/** Raise one whole level (LV3 caps). Returns whether a level was actually added. */
export function angerLevelRaiseLevel(state: AngerLevelState): boolean {
  if (state.level >= ANGER_LEVEL.max) return false;
  state.level += 1;
  state.points = ANGER_LEVEL.thresholds[state.level];
  return true;
}

/** One tail click; the third click raises one level and returns true. */
export function angerLevelTailPoke(
  state: AngerLevelState,
  tail: AngerLevelTail,
  now: number,
  residualSec = ANGER_LEVEL.resetSec,
): boolean {
  const wasTail = state.lastTailPokeAt === state.lastRealKeyAt;
  const resetSec = wasTail ? ANGER_LEVEL_TAIL_RESET_SEC : residualSec;
  if (!wasTail || now - state.lastRealKeyAt >= resetSec) tail.pokes = 0;
  if (now - state.lastRealKeyAt >= resetSec) {
    state.level = 0;
    state.points = 0;
  }
  state.lastRealKeyAt = now;
  state.lastTailPokeAt = now;
  tail.pokes += 1;
  if (tail.pokes < 3) return false;
  tail.pokes = 0;
  return angerLevelRaiseLevel(state);
}

/** Clear tail progress on its 6 s boundary, or immediately when typing takes over the clock. */
export function angerLevelTailSync(
  state: AngerLevelState,
  tail: AngerLevelTail,
  now: number,
  residualSec = ANGER_LEVEL.resetSec,
): void {
  const wasTail = state.lastTailPokeAt === state.lastRealKeyAt;
  if (!wasTail || now - state.lastRealKeyAt >= (wasTail ? ANGER_LEVEL_TAIL_RESET_SEC : residualSec)) {
    tail.pokes = 0;
  }
}

/**
 * Round 87: should this frame start an outburst? Only a **rise** into LV1 does — one second of
 * continuous typing — never mashing (three keys in 0.2 s leave the level at 0) and never while one is
 * already running. `eligible` is the engine's privacy/sleep/scruff gate. Cooldown is deliberately
 * **not** an input: the level's own 2 s-silence reset is the throttle, so the old 5 s cooldown cannot
 * block the first bang after a stop.
 */
export function angerLevelWantsOutburst(
  levelNow: number,
  levelPrev: number,
  isCross: boolean,
  eligible: boolean,
): boolean {
  return eligible && !isCross && Math.round(levelNow) >= 1 && Math.round(levelPrev) < 1;
}

/**
 * One frame: charge while typing, freeze on a slow key (> `runGapSec`), and clear the level.
 *
 * Round 87 (owner): **two seconds without a real key clears the level unconditionally**, even with a
 * plate run on screen, and the plate cuts its hold on the same frame. Round 105 substitutes a 6 s
 * window only while the latest activity is a tail click; a real key returns to this rule immediately.
 * The round-83 fade-end clear remains as the fallback for a keyboard run that ends on its own. The
 * 2 s silence is also the throttle for the level-driven outburst (`angerLevelWantsOutburst`), which
 * is why no cooldown is needed there.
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
  // A real key keeps the old T/2 s residual; a tail click owns the longer 6 s activity window.
  const tailActive = state.lastTailPokeAt === state.lastRealKeyAt;
  const residual = tailActive ? ANGER_LEVEL_TAIL_RESET_SEC : plate && plate.active ? chargeSec : ANGER_LEVEL.resetSec;
  if (now - state.lastRealKeyAt >= residual) {
    state.level = 0;
    state.points = 0;
    return;
  }
  if (plate && plate.available) {
    if (plate.ended && !tailActive) {
      state.level = 0;
      state.points = 0;
      return;
    }
  }
  if (state.level >= ANGER_LEVEL.max) return;
  if (now - state.lastRealKeyAt > ANGER_LEVEL.runGapSec) return; // freeze: no gain, no reset
  const rate = state.level === 0 ? ANGER_LEVEL.rates[0] / chargeSec : ANGER_LEVEL.rates[state.level];
  state.points += rate * Math.max(0, dt);
  const target = ANGER_LEVEL.thresholds[state.level + 1];
  if (state.points >= target - 1e-9) {
    state.level += 1;
    state.points = ANGER_LEVEL.thresholds[state.level];
  }
  if (state.level >= ANGER_LEVEL.max) state.points = ANGER_LEVEL.thresholds[ANGER_LEVEL.max];
}

/** Arc count for a level, 0/12/16/20. */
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
 * The level a run uses: the live level, clamped to 0…3. Round 94 removed the old manual cap
 * (`min(level, manual + 1)`) and the 「跟随怒气」 off branch entirely — the hidden settings are
 * compatibility-only and no longer limit anything.
 */
export function angerEffectiveLevel(liveLevel: number, _manualTier?: number, _followAnger?: boolean): number {
  return Math.max(0, Math.min(ANGER_LEVEL.max, Math.round(liveLevel) || 0));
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
