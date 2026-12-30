/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "Ponder": the quiet pose of a cat watching the screen with you — a small head tilt, half-closed
 * lids, eyes sweeping along like they are reading a line of code, and the tail tip tapping the desk.
 *
 * Upstream has two neighbours and neither covers this: `curious` is a momentary head tilt and
 * `setThinkingMode` is the chin-rest pose an agent's thinking state asks for. Ponder is the
 * restrained, longer-lived version, and it also arrives when nobody is working and the person has
 * simply stopped at the screen for a while.
 *
 * Everything here is pure: no DOM, no Three.js. The 3D engine feeds one `PonderInputs` per frame
 * and applies the numbers it gets back (see the LOCAL-FORK block in `catEngine3d.ts`).
 */

/** Every number the pose uses, in one place. */
export const PONDER = {
  /** No keyboard, mouse or gamepad input for this long lets the pose begin. */
  idleAfterSec: 10,
  /** Seconds to reach essentially full weight when the pose begins. */
  fadeInSec: 0.65,
  /** Seconds to let go when something more important happens. */
  fadeOutSec: 0.25,
  /** An idle-triggered pose lasts a random length inside this range, then rests. */
  holdMinSec: 20,
  holdMaxSec: 35,
  /** After a rest is earned, the idle trigger stays off this long. */
  restSec: 15,
  /** Head tilt, alternating sides from one pose to the next. */
  rollRad: 0.209,
  /** A slight lift of the chin toward the screen. */
  pitchRad: -0.06,
  /** Breathing sway added on top of the tilt, in radians. */
  breathRad: 0.01,
  /** Half-lidded: how far the upper lid comes down at full weight. */
  lidClose: 0.42,
  /** How far the eyes sweep to each side, and where they rest vertically. */
  gazeX: 0.45,
  gazeY: 0.15,
  /** One read-line / end-of-line / return / settle cycle. */
  gazePeriodSec: 4.2,
  /** Tail tip taps per second. */
  tailTapHz: 1.25,
} as const;

export interface PonderInputs {
  /** Engine time, seconds. */
  t: number;
  dt: number;
  /** Seconds since the last real keyboard, mouse or gamepad input. */
  idleSec: number;
  /** The agent companion reports a `thinking` state. */
  agentThinking: boolean;
  /** Any state that outranks the pose is active (privacy, sleep, typing, being held, ...). */
  blocked: boolean;
}

export interface PonderPose {
  /** 0..1, smoothed. */
  weight: number;
  /** Radians to add to the head's roll; positive tilts one way, negative the other. */
  roll: number;
  /** Radians to add to the head's pitch. */
  pitch: number;
  /** 0..1, to be combined with the other lid closers by maximum. */
  lidClose: number;
  /** -1..1, in the engine's gaze units. */
  gazeX: number;
  gazeY: number;
  /** 0..1, the tail tip's tap: zero for most of each beat, a short lift in between. */
  tipTap: number;
  /** Multiplier for the tail's usual sway: 1 is undamped. */
  swayDamp: number;
  /** Why the pose is on right now: an agent thinking, or the person watching quietly. */
  trigger: 'agent' | 'idle' | null;
}

/** 0..1 smoothstep, clamped outside its range. */
function smoothstep01(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
}

/** One full weight needs about three time constants; this is the rate that gets there in `sec`. */
const rateFor = (sec: number): number => 3 / sec;
const FADE_IN_RATE = rateFor(PONDER.fadeInSec);
const FADE_OUT_RATE = rateFor(PONDER.fadeOutSec);

/**
 * Where the eyes look along one line-reading cycle: a slow sweep left to right, a pause at the end
 * of the line, a quick return, a shorter pause before the next line. Returns -1..1, to be scaled.
 */
export function ponderGazeX(t: number): number {
  const u = (((t / PONDER.gazePeriodSec) % 1) + 1) % 1;
  if (u < 0.55) return -1 + 2 * smoothstep01(u / 0.55);
  if (u < 0.7) return 1;
  if (u < 0.85) return 1 - 2 * smoothstep01((u - 0.7) / 0.15);
  return -1;
}

/** The tail tip's tap in 0..1: a short lift once per beat, flat the rest of the time. */
export function ponderTailTap(t: number): number {
  return Math.max(0, Math.sin(t * Math.PI * 2 * PONDER.tailTapHz)) ** 3;
}

/**
 * Creates the per-frame stepper. It owns the pose's memory (weight, tilt side, how long this pose
 * has lasted and how long the rest still runs), so one engine holds one stepper.
 */
export function createPonderStepper(random: () => number = Math.random): (inputs: PonderInputs) => PonderPose {
  let weight = 0;
  let side = 1;
  let trigger: PonderPose['trigger'] = null;
  let poseSec = 0;
  let holdSec: number = PONDER.holdMinSec;
  let restLeftSec = 0;

  return ({ t, dt, idleSec, agentThinking, blocked }: PonderInputs): PonderPose => {
    const idleReady = idleSec >= PONDER.idleAfterSec && restLeftSec <= 0;
    const want = !blocked && (agentThinking || idleReady);
    const nextTrigger = agentThinking ? 'agent' : idleReady ? 'idle' : null;

    restLeftSec = Math.max(0, restLeftSec - dt);
    if (weight === 0 && trigger !== null) trigger = null;

    const drawHold = (): number => PONDER.holdMinSec + random() * (PONDER.holdMaxSec - PONDER.holdMinSec);
    if (want && trigger === null) {
      trigger = nextTrigger;
      side = -side;
      poseSec = 0;
      holdSec = drawHold();
    }

    // Thinking outranks the idle clock: it holds the pose without a time limit, and hands it back
    // to the idle clock (a fresh draw) when it stops.
    if (agentThinking && trigger === 'idle') trigger = 'agent';
    if (!agentThinking && trigger === 'agent') {
      trigger = 'idle';
      poseSec = 0;
      holdSec = drawHold();
    }

    // An idle pose rests once it has lasted its draw; a thinking agent keeps it for as long as it thinks.
    if (trigger === 'idle') {
      poseSec += dt;
      if (poseSec >= holdSec) {
        restLeftSec = PONDER.restSec;
        trigger = null;
      }
    }

    const on = want && trigger !== null;
    weight += ((on ? 1 : 0) - weight) * (1 - Math.exp(-(on ? FADE_IN_RATE : FADE_OUT_RATE) * dt));
    // Below half a percent the pose is invisible (about a tenth of a degree of tilt): call it gone.
    if (!on && weight < 0.005) weight = 0;

    const w = weight;
    return {
      weight: w,
      roll: side * PONDER.rollRad * w + Math.sin(t * 0.9) * PONDER.breathRad * w,
      pitch: PONDER.pitchRad * w,
      lidClose: PONDER.lidClose * w,
      // Not scaled by the weight: the engine blends these with the weight itself, once.
      gazeX: ponderGazeX(t) * PONDER.gazeX,
      gazeY: PONDER.gazeY,
      tipTap: ponderTailTap(t) * w,
      swayDamp: 1 - 0.82 * w,
      trigger,
    };
  };
}
