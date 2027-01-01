import { clamp01, smoothstep01 } from './grumpy.ts';

export const SIGH = {
  durationSec: 3.2, slumpEndSec: 0.85, slumpHoldEndSec: 2.35, cooldownSec: 45, minActiveSec: 30, minKeys: 60,
  gapSec: 2.5, pauseSec: 0.9, celebrationWaitSec: 1.3, exitSec: 0.25, squash: 0.08, pitchRad: 0.16, rollRad: 0.05,
  lid: 0.68, lidClosedU: 0.25, lidOpenStartU: 0.58, lidOpenEndU: 0.92, gazeY: -0.22, tailDamp: 0.7,
} as const;

const easeOutQuad = (x: number): number => 1 - (1 - clamp01(x)) ** 2;
const easeInOutCubic = (x: number): number => { const c = clamp01(x); return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2; };

export function sighSlump(seconds: number): number {
  if (seconds <= 0 || seconds >= SIGH.durationSec) return 0;
  if (seconds < SIGH.slumpEndSec) return easeOutQuad(seconds / SIGH.slumpEndSec);
  if (seconds < SIGH.slumpHoldEndSec) return 1 + Math.sin((seconds - SIGH.slumpEndSec) * 2.2) * 0.06;
  return 1 - easeInOutCubic((seconds - SIGH.slumpHoldEndSec) / (SIGH.durationSec - SIGH.slumpHoldEndSec));
}

export function sighLid(u: number): number {
  if (u <= 0 || u >= SIGH.lidOpenEndU) return 0;
  if (u < SIGH.lidClosedU) return SIGH.lid * smoothstep01(u / SIGH.lidClosedU);
  return u < SIGH.lidOpenStartU ? SIGH.lid : SIGH.lid * (1 - smoothstep01((u - SIGH.lidOpenStartU) / (SIGH.lidOpenEndU - SIGH.lidOpenStartU)));
}

export interface SighPose { active: boolean; weight: number; squash: number; pitch: number; roll: number; lid: number; gazeY: number; tailDamp: number }
export interface SighInputs { t: number; dt: number; typing: boolean; blocked: boolean; celebrationDue: boolean }
export interface SighStepper { noteKey(t: number): void; step(inputs: SighInputs): SighPose }

const REST: SighPose = { active: false, weight: 0, squash: 0, pitch: 0, roll: 0, lid: 0, gazeY: 0, tailDamp: 1 };
const EXIT_RATE = Math.log(200) / SIGH.exitSec;

export function createSighStepper(): SighStepper {
  let firstKeyAt = NaN, lastKeyAt = NaN, keys = 0, lastSighAt = -Infinity, startedAt = NaN, heldSec: number = SIGH.durationSec, weight = 0;

  return {
    noteKey(t) {
      if (!Number.isFinite(firstKeyAt) || t - lastKeyAt >= SIGH.gapSec) { keys = 0; firstKeyAt = t; }
      keys += 1; lastKeyAt = t;
    },
    step({ t, dt, typing, blocked, celebrationDue }) {
      if (Number.isFinite(lastKeyAt)) {
        const quiet = t - lastKeyAt;
        const earned = lastKeyAt - firstKeyAt >= SIGH.minActiveSec && keys >= SIGH.minKeys;
        if (quiet >= SIGH.pauseSec) {
          const wait = earned && celebrationDue && quiet < SIGH.celebrationWaitSec;
          if (!wait && earned && !typing && !blocked && !celebrationDue && t - lastSighAt >= SIGH.cooldownSec) {
            startedAt = t; lastSighAt = t; weight = 0; heldSec = SIGH.durationSec;
          }
          if (!wait) { firstKeyAt = NaN; keys = 0; }
        }
      }
      const live = Number.isFinite(startedAt) && t - startedAt < SIGH.durationSec;
      if ((blocked || typing) && Number.isFinite(startedAt)) { heldSec = t - startedAt; startedAt = NaN; }
      const on = live && !blocked && !typing;
      weight = on ? 1 : weight * Math.exp(-EXIT_RATE * dt);
      if (!on && weight < 0.005) { weight = 0; return REST; }
      const secondsIn = Number.isFinite(startedAt) ? t - startedAt : heldSec;
      const slump = sighSlump(secondsIn) * weight, slumpCap = Math.min(1, slump);
      return { active: on, weight, squash: SIGH.squash * slump, pitch: SIGH.pitchRad * slump, roll: SIGH.rollRad * slump, lid: sighLid(secondsIn / SIGH.durationSec) * weight, gazeY: SIGH.gazeY * slumpCap, tailDamp: 1 - SIGH.tailDamp * slumpCap };
    },
  };
}

export const sigh: SighStepper = createSighStepper();
