import { damp, smoothstep01 } from './grumpy.ts';

export const PONDER = {
  idleAfterSec: 10, fadeInSec: 0.65, fadeOutSec: 0.25, holdMinSec: 20, holdMaxSec: 35, restSec: 15,
  rollRad: 0.209, pitchRad: -0.06, breathRad: 0.01, lidClose: 0.42, gazeX: 0.45, gazeY: 0.15, gazePeriodSec: 4.2, tailTapHz: 1.25,
} as const;

export interface PonderInputs { t: number; dt: number; idleSec: number; agentThinking: boolean; blocked: boolean }
export interface PonderPose { weight: number; roll: number; pitch: number; lidClose: number; gazeX: number; gazeY: number; tipTap: number; swayDamp: number; trigger: 'agent' | 'idle' | null }

const FADE_IN_RATE = 3 / PONDER.fadeInSec;
const FADE_OUT_RATE = 3 / PONDER.fadeOutSec;

export function ponderGazeX(t: number): number {
  const u = (((t / PONDER.gazePeriodSec) % 1) + 1) % 1;
  if (u < 0.55) return -1 + 2 * smoothstep01(u / 0.55);
  if (u < 0.7) return 1;
  return u < 0.85 ? 1 - 2 * smoothstep01((u - 0.7) / 0.15) : -1;
}

export const ponderTailTap = (t: number): number => Math.max(0, Math.sin(t * Math.PI * 2 * PONDER.tailTapHz)) ** 3;

export function createPonderStepper(random: () => number = Math.random): (inputs: PonderInputs) => PonderPose {
  let weight = 0, side = 1, trigger: PonderPose['trigger'] = null, poseSec = 0, holdSec: number = PONDER.holdMinSec, restLeftSec = 0;
  const drawHold = (): number => PONDER.holdMinSec + random() * (PONDER.holdMaxSec - PONDER.holdMinSec);

  return ({ t, dt, idleSec, agentThinking, blocked }) => {
    const idleReady = idleSec >= PONDER.idleAfterSec && restLeftSec <= 0;
    const want = !blocked && (agentThinking || idleReady);
    restLeftSec = Math.max(0, restLeftSec - dt);
    if (weight === 0 && trigger !== null) trigger = null;
    if (want && trigger === null) { trigger = agentThinking ? 'agent' : 'idle'; side = -side; poseSec = 0; holdSec = drawHold(); }
    if (agentThinking && trigger === 'idle') trigger = 'agent';
    else if (!agentThinking && trigger === 'agent') { trigger = 'idle'; poseSec = 0; holdSec = drawHold(); }
    if (trigger === 'idle') {
      poseSec += dt;
      if (poseSec >= holdSec) { restLeftSec = PONDER.restSec; trigger = null; }
    }
    const on = want && trigger !== null;
    weight = damp(weight, on ? 1 : 0, on ? FADE_IN_RATE : FADE_OUT_RATE, dt);
    if (!on && weight < 0.005) weight = 0;
    const w = weight;
    return {
      weight: w, roll: side * PONDER.rollRad * w + Math.sin(t * 0.9) * PONDER.breathRad * w,
      pitch: PONDER.pitchRad * w, lidClose: PONDER.lidClose * w,
      gazeX: ponderGazeX(t) * PONDER.gazeX, gazeY: PONDER.gazeY, tipTap: ponderTailTap(t) * w, swayDamp: 1 - 0.82 * w, trigger,
    };
  };
}
