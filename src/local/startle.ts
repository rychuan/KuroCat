/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "Startle": the reaction to something going suddenly wrong — an agent reporting an error, or the
 * person hammering the backspace key. For 0.85 seconds the body springs upward, both ears flatten
 * into airplane ears, the eyes open wide with the pupils shrunk to small dots, the chin lifts a
 * little and the tail trembles.
 *
 * Upstream's answer to an agent error is the same cross, angry face it shows when the cat is
 * annoyed by too much petting. A startle is a different feeling and reads as one at a glance.
 *
 * Everything here is free of DOM and Three.js. Events and key presses arrive between frames; the
 * engine calls `step` once per frame and applies what comes back.
 */

/** Every number the startle uses, in one place. */
export const STARTLE = {
  /** Length of the whole startle, in seconds. */
  durationSec: 0.85,
  /** At least this long between two startles. */
  cooldownSec: 5,
  /** This many backspace presses inside the window is one startle. */
  backspaceCount: 6,
  backspaceWindowSec: 1.2,
  /** The body's spring: negative stretches upward. */
  squashKick: -0.72,
  /** The ears flatten quickly, stay down long enough to be read, then come back slowly. */
  earUpEnd: 0.12,
  earHoldEnd: 0.45,
  /** The eyes open wide at once and relax again more slowly. */
  eyeUpEnd: 0.1,
  eyeHoldEnd: 0.55,
  irisWide: 0.08,
  irisTall: 0.16,
  /** At the peak the pupils shrink to this much less of their size. */
  pupilShrink: 0.42,
  /** A small lift of the chin, in radians, easing back over the rest. */
  headRad: -0.1,
  headEnd: 0.35,
  /** The tail trembles for this part of the startle. */
  tailEnd: 0.45,
  tailTremorHz: 28,
  tailTremor: 0.06,
  /** How long an accepted error may stand in for the angry face asked for right after it. */
  handoverSec: 0.25,
} as const;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

const easeOutCubic = (x: number): number => 1 - (1 - clamp01(x)) ** 3;

const easeInOutQuad = (x: number): number => {
  const c = clamp01(x);
  return c < 0.5 ? 2 * c * c : 1 - (-2 * c + 2) ** 2 / 2;
};

/** Up quickly to 1 by `upEnd`, held until `holdEnd`, then back to 0 by the end. */
function upHoldDown(u: number, upEnd: number, holdEnd: number): number {
  if (u <= 0) return 0;
  if (u < upEnd) return easeOutCubic(u / upEnd);
  if (u < holdEnd) return 1;
  if (u >= 1) return 0;
  return 1 - easeInOutQuad((u - holdEnd) / (1 - holdEnd));
}

/** How far the ears are flattened, 0..1. */
export function startleEarFold(u: number): number {
  return upHoldDown(u, STARTLE.earUpEnd, STARTLE.earHoldEnd);
}

/** How shocked the eyes are, 0..1. */
export function startleEyeShock(u: number): number {
  return upHoldDown(u, STARTLE.eyeUpEnd, STARTLE.eyeHoldEnd);
}

/** The chin's lift, in radians: out by `headEnd`, then smoothly back. */
export function startleHeadPitch(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  return STARTLE.headRad * (1 - easeInOutQuad((u - STARTLE.headEnd) / (1 - STARTLE.headEnd)));
}

/** The tail's tremble while it is still shocked; zero before and after. */
export function startleTailTremor(u: number, secondsIn: number): number {
  if (u <= 0 || u >= STARTLE.tailEnd) return 0;
  return Math.sin(secondsIn * Math.PI * 2 * STARTLE.tailTremorHz) * STARTLE.tailTremor;
}

/** The factor the pupils are scaled by: 1 normally, `1 - pupilShrink` at the peak. */
export function startlePupilScale(u: number): number {
  return 1 - STARTLE.pupilShrink * startleEyeShock(u);
}

export interface StartlePose {
  /** True on the one frame the startle begins, when the body should spring. */
  kick: boolean;
  earFold: number;
  eyeShock: number;
  /** Multiplies the pupil radius. */
  pupil: number;
  headPitch: number;
  tailTremor: number;
  active: boolean;
}

export type StartleReason = 'error' | 'backspace';

export interface StartleStepper {
  /**
   * Asks for a startle. An error that would be shown as an angry face is handed over to the
   * startle only when this returns `'accepted'`; on a cooldown or while blocked, the caller keeps
   * whatever it was going to do.
   */
  request(reason: StartleReason): 'accepted' | 'cooldown' | 'blocked';
  /** Counts one backspace press. */
  noteBackspace(): 'accepted' | 'cooldown' | 'blocked' | 'counting';
  /** True once for each accepted error that took over from the angry face. */
  takeErrorHandover(): boolean;
  /** Called once per engine frame. `blocked` is the state at that frame. */
  step(dt: number, blocked: boolean): StartlePose;
}

const REST: StartlePose = { kick: false, earFold: 0, eyeShock: 0, pupil: 1, headPitch: 0, tailTremor: 0, active: false };

const nowSec = (): number => performance.now() / 1000;

/** Creates the stepper the event layer, the key handler and the engine share. */
export function createStartleStepper(clock: () => number = nowSec): StartleStepper {
  let lastAt = -Infinity;
  let startedAt = NaN;
  let elapsedSec = 0;
  let pending: StartleReason | null = null;
  let errorHandoverAt = NaN;
  let blocked = false;
  const backspaces: number[] = [];

  const ask = (reason: StartleReason): 'accepted' | 'cooldown' | 'blocked' => {
    if (clock() - lastAt < STARTLE.cooldownSec) return 'cooldown';
    if (blocked) return 'blocked';
    lastAt = clock();
    pending = reason;
    return 'accepted';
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
      // The burst is spent: holding the key does not chain one startle into the next.
      backspaces.length = 0;
      return ask('backspace');
    },

    takeErrorHandover() {
      // Only the angry face the companion asks for right after the error belongs to this startle.
      // Nobody asks when the person is typing or the pet is paused for privacy, and the 2D engine
      // never asks; there the handover must lapse, or it would swallow some later, unrelated
      // angry face (found in the audit of local/5.3.1-2).
      const at = errorHandoverAt;
      errorHandoverAt = NaN;
      return Number.isFinite(at) && clock() - at <= STARTLE.handoverSec;
    },

    step(dt, blockedNow) {
      blocked = blockedNow;
      if (pending !== null) {
        startedAt = clock();
        elapsedSec = 0;
        pending = null;
        const u = 0;
        return { kick: true, earFold: startleEarFold(u), eyeShock: startleEyeShock(u), pupil: startlePupilScale(u), headPitch: 0, tailTremor: 0, active: true };
      }
      if (!Number.isFinite(startedAt)) return REST;
      elapsedSec += dt;
      const u = elapsedSec / STARTLE.durationSec;
      if (u >= 1) {
        startedAt = NaN;
        return REST;
      }
      return {
        kick: false,
        earFold: startleEarFold(u),
        eyeShock: startleEyeShock(u),
        pupil: startlePupilScale(u),
        headPitch: startleHeadPitch(u),
        tailTremor: startleTailTremor(u, elapsedSec),
        active: true,
      };
    },
  };
}

/** The one instance the page shares. */
export const startle: StartleStepper = createStartleStepper();
