/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "Cursor peek": the alert, curious pose of a cat that has spotted something moving. After a while
 * without typing, when the pointer travels a long way near the edges of the pet window, the cat
 * leans forward a little, raises its head, turns it toward the pointer, pricks its ears forward
 * and locks its eyes on it with tiny quick corrections.
 *
 * Upstream already glances at the pointer when it comes near, out of mild curiosity, and already
 * leans toward it while the mouse is held. This is the other feeling: stillness and attention.
 *
 * The pointer's position is the window-relative pair the engine already keeps, in 0..1 from the
 * window's top-left corner. It is not the position on the screen: outside the pet window there is
 * nothing to follow, and the pose ends by itself.
 *
 * Everything here is free of DOM and Three.js. The engine calls `step` once per frame with the
 * pointer's last position and applies what comes back.
 */

/** Every number the pose uses, in one place. */
export const CURSOR_PEEK = {
  /** The person has to have been away from the keyboard this long. */
  idleAfterSec: 12,
  /** How close to the window's edge the pointer has to be, on either axis. */
  edge: 0.14,
  /** The travel is measured over this long, and has to be at least this far. */
  travelWindowSec: 1,
  minTravel: 0.45,
  /** A single step longer than this is a jump (the pointer re-entering the window elsewhere), not a sweep. */
  travelMaxStep: 0.3,
  /** Once locked, the pose survives the pointer standing still this long. */
  holdStillSec: 1.8,
  /** After it ends, this long has to pass before it can start again. */
  cooldownSec: 6,
  fadeInRate: 4.5,
  fadeOutRate: 6.5,
  leanRad: 0.1,
  pitchRad: -0.11,
  yawRad: 0.36,
  yawMax: 0.18,
  rollRad: 0.14,
  rollMax: 0.07,
  earRad: 0.14,
  gazeXMax: 0.92,
  gazeYRad: 1.8,
  gazeYLift: 0.18,
  gazeYMin: -0.75,
  gazeYMax: 0.85,
  /** Tiny quick corrections of the eyes, as fractions of their range. */
  saccade: { ax: 0.022, bx: 0.012, ay: 0.018, fa: 19, fb: 31, fy: 23 },
  irisWide: 0.05,
} as const;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export interface CursorPeekPose {
  /** 0..1, smoothed. */
  weight: number;
  lean: number;
  pitch: number;
  yaw: number;
  roll: number;
  ear: number;
  /**
   * Where the eyes look, in the engine's gaze units, including the small corrections. Not scaled
   * by `weight`: the engine blends these with the weight itself, once.
   */
  gazeX: number;
  gazeY: number;
  /** To add to the eye's width and height, as a share. */
  iris: number;
  /** True while the cat is locked on the pointer. */
  locked: boolean;
}

const REST: CursorPeekPose = { weight: 0, lean: 0, pitch: 0, yaw: 0, roll: 0, ear: 0, gazeX: 0, gazeY: 0, iris: 0, locked: false };

export interface CursorPeekInputs {
  /** Engine time, seconds. */
  t: number;
  dt: number;
  /** The pointer's last position in the window, 0..1 from its top-left corner. */
  x: number;
  y: number;
  /** Seconds since the last key. */
  idleSec: number;
  /** Any state that outranks the pose (typing, the mouse button held, a held gamepad, the window peeking at a screen edge, ...). */
  blocked: boolean;
}

/** Where the eyes look for a pointer at (`x`, `y`), without the small corrections. */
export function cursorPeekGaze(x: number, y: number): { x: number; y: number } {
  return {
    x: clamp((x - 0.5) * 2, -CURSOR_PEEK.gazeXMax, CURSOR_PEEK.gazeXMax),
    y: clamp((0.5 - y) * CURSOR_PEEK.gazeYRad + CURSOR_PEEK.gazeYLift, CURSOR_PEEK.gazeYMin, CURSOR_PEEK.gazeYMax),
  };
}

/** The eyes' small quick corrections at time `t`, scaled by `w`. */
export function cursorPeekSaccade(t: number, w: number): { x: number; y: number } {
  const s = CURSOR_PEEK.saccade;
  return {
    x: (Math.sin(t * s.fa) * s.ax + Math.sin(t * s.fb) * s.bx) * w,
    y: Math.cos(t * s.fy) * s.ay * w,
  };
}

/** Whether a pointer at (`x`, `y`) is in the edge band. */
export function cursorPeekAtEdge(x: number, y: number): boolean {
  const e = CURSOR_PEEK.edge;
  return x <= e || x >= 1 - e || y <= e || y >= 1 - e;
}

export function createCursorPeekStepper(): (inputs: CursorPeekInputs) => CursorPeekPose {
  let lastX = NaN;
  let lastY = NaN;
  let lastMoveAt = -Infinity;
  // Steps of the pointer still inside the one-second window, oldest first; `travelFrom` is where
  // the live ones start. Expired steps are dropped in place, so an idle frame allocates nothing.
  let travel: { t: number; d: number }[] = [];
  let travelFrom = 0;
  let travelled = 0;
  let locked = false;
  let cooledUntil = -Infinity;
  let weight = 0;

  return ({ t, dt, x, y, idleSec, blocked }: CursorPeekInputs): CursorPeekPose => {
    // The pointer's travel: every step it takes is kept for one second and then forgotten.
    if (Number.isFinite(lastX)) {
      const d = Math.hypot(x - lastX, y - lastY);
      if (d > 0.0005 && d <= CURSOR_PEEK.travelMaxStep) {
        travel.push({ t, d });
        travelled += d;
        lastMoveAt = t;
      }
    }
    lastX = x;
    lastY = y;
    while (travelFrom < travel.length && t - travel[travelFrom].t > CURSOR_PEEK.travelWindowSec) {
      travelled -= travel[travelFrom].d;
      travelFrom += 1;
    }
    // Reclaim the array once the dead steps outnumber the live ones, instead of on every frame.
    if (travelFrom > 64 && travelFrom * 2 > travel.length) {
      travel = travel.slice(travelFrom);
      travelFrom = 0;
    }

    const idleEnough = idleSec >= CURSOR_PEEK.idleAfterSec;
    if (!locked) {
      // It takes all of it: no typing for a while, the pointer near an edge, and moving a long way.
      if (
        idleEnough &&
        !blocked &&
        t >= cooledUntil &&
        cursorPeekAtEdge(x, y) &&
        travelled >= CURSOR_PEEK.minTravel
      ) {
        locked = true;
      }
    } else if (
      !idleEnough ||
      blocked ||
      t - lastMoveAt >= CURSOR_PEEK.holdStillSec
    ) {
      // It ends when the pointer has been still for a while, or the person starts typing, or
      // something more important happens. Then it rests before it can begin again.
      locked = false;
      cooledUntil = t + CURSOR_PEEK.cooldownSec;
    }

    const want = locked && !blocked;
    weight += ((want ? 1 : 0) - weight) * (1 - Math.exp(-(want ? CURSOR_PEEK.fadeInRate : CURSOR_PEEK.fadeOutRate) * dt));
    if (weight < 0.005) {
      weight = 0;
      return REST;
    }

    const w = weight;
    const gaze = cursorPeekGaze(x, y);
    const saccade = cursorPeekSaccade(t, w);
    return {
      weight: w,
      lean: CURSOR_PEEK.leanRad * w,
      pitch: CURSOR_PEEK.pitchRad * w,
      yaw: clamp((x - 0.5) * CURSOR_PEEK.yawRad, -CURSOR_PEEK.yawMax, CURSOR_PEEK.yawMax) * w,
      roll: clamp((x - 0.5) * -CURSOR_PEEK.rollRad, -CURSOR_PEEK.rollMax, CURSOR_PEEK.rollMax) * w,
      ear: CURSOR_PEEK.earRad * w,
      gazeX: gaze.x + saccade.x,
      gazeY: gaze.y + saccade.y,
      iris: CURSOR_PEEK.irisWide * w,
      locked,
    };
  };
}

/** The one instance the engine drives. */
export const cursorPeek: (inputs: CursorPeekInputs) => CursorPeekPose = createCursorPeekStepper();
