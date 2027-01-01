import { clamp01 } from './grumpy.ts';

export const STARTLE = {
  durationSec: 0.85, cooldownSec: 5, backspaceCount: 6, backspaceWindowSec: 1.2, squashKick: -0.72,
  earUpEnd: 0.12, earHoldEnd: 0.45, eyeUpEnd: 0.1, eyeHoldEnd: 0.55, irisWide: 0.08, irisTall: 0.16,
  pupilShrink: 0.42, headRad: -0.1, headEnd: 0.35, tailEnd: 0.45, tailTremorHz: 28, tailTremor: 0.06, handoverSec: 0.25,
} as const;

const easeOutCubic = (x: number): number => 1 - (1 - clamp01(x)) ** 3;
const easeInOutQuad = (x: number): number => { const c = clamp01(x); return c < 0.5 ? 2 * c * c : 1 - (-2 * c + 2) ** 2 / 2; };

function upHoldDown(u: number, upEnd: number, holdEnd: number): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < upEnd) return easeOutCubic(u / upEnd);
  return u < holdEnd ? 1 : 1 - easeInOutQuad((u - holdEnd) / (1 - holdEnd));
}

export const startleEarFold = (u: number): number => upHoldDown(u, STARTLE.earUpEnd, STARTLE.earHoldEnd);
export const startleEyeShock = (u: number): number => upHoldDown(u, STARTLE.eyeUpEnd, STARTLE.eyeHoldEnd);
export const startleHeadPitch = (u: number): number => (u <= 0 || u >= 1 ? 0 : STARTLE.headRad * (1 - easeInOutQuad((u - STARTLE.headEnd) / (1 - STARTLE.headEnd))));
export const startleTailTremor = (u: number, secondsIn: number): number => (u <= 0 || u >= STARTLE.tailEnd ? 0 : Math.sin(secondsIn * Math.PI * 2 * STARTLE.tailTremorHz) * STARTLE.tailTremor);
export const startlePupilScale = (u: number): number => 1 - STARTLE.pupilShrink * startleEyeShock(u);

export interface StartlePose { kick: boolean; earFold: number; eyeShock: number; pupil: number; headPitch: number; tailTremor: number; active: boolean }
export type StartleReason = 'error' | 'backspace';
export interface StartleStepper {
  request(reason: StartleReason): 'accepted' | 'cooldown' | 'blocked';
  noteBackspace(): 'accepted' | 'cooldown' | 'blocked' | 'counting';
  takeErrorHandover(): boolean;
  step(dt: number, blocked: boolean): StartlePose;
}

const REST: StartlePose = { kick: false, earFold: 0, eyeShock: 0, pupil: 1, headPitch: 0, tailTremor: 0, active: false };
const nowSec = (): number => performance.now() / 1000;

export function createStartleStepper(clock: () => number = nowSec): StartleStepper {
  let lastAt = -Infinity, startedAt = NaN, elapsedSec = 0, pending: StartleReason | null = null, errorHandoverAt = NaN, blocked = false;
  const backspaces: number[] = [];

  const ask = (reason: StartleReason): 'accepted' | 'cooldown' | 'blocked' => {
    if (clock() - lastAt < STARTLE.cooldownSec) return 'cooldown';
    if (blocked) return 'blocked';
    lastAt = clock(); pending = reason; return 'accepted';
  };

  return {
    request(reason) {
      const answer = ask(reason);
      if (reason === 'error' && answer === 'accepted') errorHandoverAt = clock();
      return answer;
    },
    noteBackspace() {
      const t = clock();
      backspaces.push(t);
      while (backspaces.length > 0 && t - backspaces[0] > STARTLE.backspaceWindowSec) backspaces.shift();
      if (backspaces.length < STARTLE.backspaceCount) return 'counting';
      backspaces.length = 0;
      return ask('backspace');
    },
    takeErrorHandover() {
      const at = errorHandoverAt;
      errorHandoverAt = NaN;
      return Number.isFinite(at) && clock() - at <= STARTLE.handoverSec;
    },
    step(dt, blockedNow) {
      blocked = blockedNow;
      if (pending !== null) {
        startedAt = clock(); elapsedSec = 0; pending = null;
        return { kick: true, earFold: startleEarFold(0), eyeShock: startleEyeShock(0), pupil: startlePupilScale(0), headPitch: 0, tailTremor: 0, active: true };
      }
      if (!Number.isFinite(startedAt)) return REST;
      elapsedSec += dt;
      const u = elapsedSec / STARTLE.durationSec;
      if (u >= 1) { startedAt = NaN; return REST; }
      return { kick: false, earFold: startleEarFold(u), eyeShock: startleEyeShock(u), pupil: startlePupilScale(u), headPitch: startleHeadPitch(u), tailTremor: startleTailTremor(u, elapsedSec), active: true };
    },
  };
}

export const startle: StartleStepper = createStartleStepper();
