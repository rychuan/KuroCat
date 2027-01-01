/**
 * Anger plate level model: typing duration charges LV1/LV2/LV3 at T / T+2 / T+5 s.
 */

export const ANGER_LEVEL = {
  max: 3,
  thresholds: [0, 20, 50, 100] as const,
  rates: [20, 15, 50 / 3] as const,
  runGapSec: 0.2,
  resetSec: 2,
  counts: [0, 12, 16, 20] as const,
} as const;

export const ANGER_LEVEL_TAIL_RESET_SEC = 6;
export const ANGER_LEVEL_CHARGE_TIERS = [2, 3, 5] as const;
let chargeSec = 3;

export function setAngerLevelChargeSec(sec: number): void {
  const n = Number(sec);
  chargeSec = ANGER_LEVEL_CHARGE_TIERS.includes(n as (typeof ANGER_LEVEL_CHARGE_TIERS)[number]) ? n : 3;
}

export const angerLevelChargeSec = (): number => chargeSec;

export interface AngerLevelState {
  level: number;
  points: number;
  lastRealKeyAt: number;
  lastTailPokeAt: number;
}

export interface AngerPlateRunFacts {
  typing: boolean;
  silentSec: number;
  plateSec: number;
  available: boolean;
  active: boolean;
  ended: boolean;
  peekSuppressed: boolean;
}

export interface AngerLevelTail { pokes: number; }

export const createAngerLevel = (lastRealKeyAt = -Infinity): AngerLevelState => ({
  level: 0, points: 0, lastRealKeyAt, lastTailPokeAt: -Infinity,
});
export const createAngerLevelTail = (): AngerLevelTail => ({ pokes: 0 });
const isTail = (state: AngerLevelState): boolean => state.lastTailPokeAt === state.lastRealKeyAt;
const clearLevel = (state: AngerLevelState): void => { state.level = 0; state.points = 0; };
const clampLvl = (level: number): number => Math.max(0, Math.min(ANGER_LEVEL.max, Math.round(level) || 0));

export function angerLevelOnRealKey(state: AngerLevelState, now: number, residualSec = ANGER_LEVEL.resetSec): void {
  if (now - state.lastRealKeyAt >= residualSec) clearLevel(state);
  state.lastRealKeyAt = now;
  state.lastTailPokeAt = -Infinity;
}

export const angerLevelTyping = (state: AngerLevelState, now: number): boolean =>
  now - state.lastRealKeyAt <= ANGER_LEVEL.runGapSec;

export function angerLevelRaiseLevel(state: AngerLevelState): boolean {
  if (state.level >= ANGER_LEVEL.max) return false;
  state.level += 1;
  state.points = ANGER_LEVEL.thresholds[state.level];
  return true;
}

export function angerLevelTailPoke(
  state: AngerLevelState,
  tail: AngerLevelTail,
  now: number,
  residualSec = ANGER_LEVEL.resetSec,
): boolean {
  const wasTail = isTail(state);
  const resetSec = wasTail ? ANGER_LEVEL_TAIL_RESET_SEC : residualSec;
  if (!wasTail || now - state.lastRealKeyAt >= resetSec) tail.pokes = 0;
  if (now - state.lastRealKeyAt >= resetSec) clearLevel(state);
  state.lastRealKeyAt = now;
  state.lastTailPokeAt = now;
  if (++tail.pokes < 3) return false;
  tail.pokes = 0;
  return angerLevelRaiseLevel(state);
}

export function angerLevelTailSync(
  state: AngerLevelState,
  tail: AngerLevelTail,
  now: number,
  residualSec = ANGER_LEVEL.resetSec,
): void {
  const wasTail = isTail(state);
  if (!wasTail || now - state.lastRealKeyAt >= (wasTail ? ANGER_LEVEL_TAIL_RESET_SEC : residualSec)) tail.pokes = 0;
}

export const angerLevelWantsOutburst = (
  levelNow: number,
  levelPrev: number,
  isCross: boolean,
  eligible: boolean,
): boolean => eligible && !isCross && Math.round(levelNow) >= 1 && Math.round(levelPrev) < 1;

export function angerLevelTick(
  state: AngerLevelState,
  now: number,
  dt: number,
  plate: AngerPlateRunFacts | null = null,
): void {
  const tailActive = isTail(state);
  const residual = tailActive ? ANGER_LEVEL_TAIL_RESET_SEC : plate && plate.active ? chargeSec : ANGER_LEVEL.resetSec;
  if (now - state.lastRealKeyAt >= residual) { clearLevel(state); return; }
  if (plate?.available && plate.ended && !tailActive) { clearLevel(state); return; }
  if (state.level >= ANGER_LEVEL.max || now - state.lastRealKeyAt > ANGER_LEVEL.runGapSec) return;
  const rate = state.level === 0 ? ANGER_LEVEL.rates[0] / chargeSec : ANGER_LEVEL.rates[state.level];
  state.points += rate * Math.max(0, dt);
  if (state.points >= ANGER_LEVEL.thresholds[state.level + 1] - 1e-9) {
    state.level += 1;
    state.points = ANGER_LEVEL.thresholds[state.level];
  }
  if (state.level >= ANGER_LEVEL.max) state.points = ANGER_LEVEL.thresholds[ANGER_LEVEL.max];
}

export const angerLevelArcs = (level: number): number => ANGER_LEVEL.counts[clampLvl(level)];
export const angerLevelShakeTier = (level: number): number => { const l = clampLvl(level); return l >= 3 ? 2 : l >= 2 ? 1 : 0; };
export const angerEffectiveLevel = (liveLevel: number, _manualTier?: number, _followAnger?: boolean): number => clampLvl(liveLevel);
export const angerLevelRampCount = (shown: number, target: number, elapsedSec: number): number =>
  target <= shown ? shown : Math.min(target, shown + Math.max(0, elapsedSec) / 0.075);
export const angerLevelFadeStep = (fade: number, elapsedSec: number): number =>
  Math.max(0, fade - Math.max(0, elapsedSec) / 0.13);
export const angerLevelShakeRamp = (current: number, target: number, dt: number): number => {
  const step = Math.max(0, dt) / 0.15;
  return current + Math.max(-step, Math.min(step, target - current));
};
