/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "High five": the celebration when an agent finishes a real piece of work, or when a long stretch
 * of typing comes to an end. The right paw goes up for about 1.8 seconds, the eyes curve into
 * happy arcs, the cat blushes, the head tilts and the tail stands up and swings twice.
 *
 * Upstream already has a paw wave, but only as a random idle gesture with no meaning attached.
 * This module is the meaning and the timing: it decides *when* to celebrate and hands the 3D
 * engine the numbers for *how far along* the celebration is. The engine does the drawing and
 * rides its own wave to raise the paw (see the LOCAL-FORK block in `catEngine3d.ts`).
 *
 * Everything here is free of DOM and Three.js. The module keeps one piece of state on purpose:
 * events arrive from `agentCompanion.ts` and frames from the engine, on the same page, and this is
 * the one place they meet.
 */

/** Every number the celebration uses, in one place. */
export const HIGH_FIVE = {
  /** Length of the whole celebration, in seconds. */
  durationSec: 1.8,
  /** At least this long between two celebrations. */
  cooldownSec: 12,
  /** A task shorter than this is not worth celebrating. */
  minTaskSec: 3,
  /** Typing for this long, with no pause longer than `streakGapSec`, earns a celebration. */
  streakSec: 180,
  streakGapSec: 8,
  /** After the streak, the person has to stop for this long. */
  pauseSec: 1.2,
  /** How fast the paw comes down when something more important happens. */
  exitSec: 0.18,
  /** The paw's lift: up quickly, held, then lowered. */
  liftUpEnd: 0.16,
  liftDownStart: 0.65,
  /** The paw reaches toward the screen inside this part of the celebration. */
  tapStart: 0.22,
  tapEnd: 0.48,
  /** The single nod of the head, and the body's little bounce, at this moment. */
  nodAt: 0.35,
  nodWidth: 0.04,
  /** Head tilt while the paw is up, in radians (toward the raised paw's side). */
  rollRad: -0.14,
  pitchRad: -0.08,
  nodRad: 0.05,
  /** Blush opacity at its strongest. */
  blush: 0.55,
  blushRampStart: 0.1,
  blushRampEnd: 0.85,
  /** Happy eyes are on inside this part of the celebration. */
  arcStart: 0.08,
  arcEnd: 0.92,
  /** The tail stands up, and swings this many whole times, inside these parts. */
  tailLiftStart: 0.05,
  tailLiftEnd: 0.9,
  tailSwingStart: 0.15,
  tailSwingEnd: 0.78,
  tailSwings: 2,
  tailSwingRad: 0.42,
  /** Sessions whose start is remembered while they may still be working; the oldest are dropped past this. */
  maxTrackedSessions: 64,
} as const;

const mod1 = (x: number): number => ((x % 1) + 1) % 1;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const c = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return c * c * (3 - 2 * c);
}

/** 0 before `start`, 1 after `end`, a smooth climb in between. */
const ramp = (u: number, start: number, end: number): number => smoothstep(start, end, u);

function easeOutBack(x: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const c = Math.min(1, Math.max(0, x));
  return 1 + c3 * (c - 1) ** 3 + c1 * (c - 1) ** 2;
}

function easeInOutCubic(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

/** How high the paw is at normalised time `u` (0..1): a quick lift with a small overshoot, a hold, a settled lowering. */
export function highFiveLift(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < HIGH_FIVE.liftUpEnd) return easeOutBack(u / HIGH_FIVE.liftUpEnd);
  if (u < HIGH_FIVE.liftDownStart) return 1;
  return 1 - easeInOutCubic((u - HIGH_FIVE.liftDownStart) / (1 - HIGH_FIVE.liftDownStart));
}

/** The paw's reach toward the screen: one pulse, 0..1. */
export function highFiveTap(u: number): number {
  const { tapStart, tapEnd } = HIGH_FIVE;
  if (u <= tapStart || u >= tapEnd) return 0;
  return Math.sin(((u - tapStart) / (tapEnd - tapStart)) * Math.PI);
}

/** The tail's left-right swing at `u`: a whole number of cycles inside its window, faded by the lift.
 * Radians to add to the tail's angle; positive is one side, negative the other. */
export function highFiveTailSwing(u: number): number {
  const { tailSwingStart, tailSwingEnd, tailSwings } = HIGH_FIVE;
  if (u <= tailSwingStart || u >= tailSwingEnd) return 0;
  return (
    // A cosine, so the window opens on a swing to one side and closes on the other: four crossings.
    Math.cos(((u - tailSwingStart) / (tailSwingEnd - tailSwingStart)) * Math.PI * 2 * tailSwings) *
    HIGH_FIVE.tailSwingRad *
    ramp(u, HIGH_FIVE.tailLiftStart, 0.3) *
    (1 - ramp(u, 0.7, HIGH_FIVE.tailLiftEnd))
  );
}

export function highFiveTailLift(u: number): number {
  return ramp(u, HIGH_FIVE.tailLiftStart, 0.3) * (1 - ramp(u, 0.7, HIGH_FIVE.tailLiftEnd));
}

/** The body's numbers at normalised time `u`, before the celebration's own fade is applied. */
export function highFivePose(u: number): Omit<HighFivePose, 'fade' | 'active' | 'kick'> {
  return {
    lift: highFiveLift(u),
    tap: highFiveTap(u),
    arc: u > HIGH_FIVE.arcStart && u < HIGH_FIVE.arcEnd ? 1 : 0,
    blush: HIGH_FIVE.blush * ramp(u, HIGH_FIVE.blushRampStart, HIGH_FIVE.blushRampEnd) * (1 - ramp(u, 0.92, 1)),
    roll: HIGH_FIVE.rollRad * highFiveLift(u),
    pitch: HIGH_FIVE.pitchRad * highFiveLift(u) + HIGH_FIVE.nodRad * Math.exp(-(((u - HIGH_FIVE.nodAt) / HIGH_FIVE.nodWidth) ** 2)),
    tailSwing: highFiveTailSwing(u),
    tailLift: highFiveTailLift(u),
  };
}

export interface HighFivePose {
  /** 0..1, the paw's share of the wave (fed to the engine's wave amount). */
  lift: number;
  /** 0..1, one pulse of reach toward the screen. */
  tap: number;
  /** 1 while the eyes are happy arcs, else 0. */
  arc: number;
  /** Blush opacity, 0..0.55. */
  blush: number;
  roll: number;
  pitch: number;
  tailSwing: number;
  tailLift: number;
  /** 0..1, how much of the celebration is showing right now (1 while it plays, dropping when it lets go). */
  fade: number;
  active: boolean;
  /** True on the one frame the paw reaches the screen, when the body should give a little bounce. */
  kick: boolean;
}

export interface HighFiveInputs {
  /** Engine time, seconds. */
  t: number;
  dt: number;
  /** Whether the person is typing right now. */
  typing: boolean;
  /** Any state that outranks the celebration is active (privacy, sleep, being held, ...). */
  blocked: boolean;
}

/** The slice of an agent event the celebration looks at. */
export interface HighFiveAgentEvent {
  status?: string;
  /** Identifies the task; events of different tasks are timed separately. */
  session?: string;
}

export interface HighFiveStepper {
  /** Called by the event layer for every agent event that was applied. */
  noteAgentEvent(ev: HighFiveAgentEvent, now: number): void;
  /** Called once per engine frame. */
  step(inputs: HighFiveInputs): HighFivePose;
  /** How long the current stretch of typing has lasted, in seconds; 0 when there is none. */
  streakSeconds(): number;
  /** How many sessions currently have their start remembered. */
  trackedSessions(): number;
}

const IDLE_POSE: HighFivePose = { lift: 0, tap: 0, arc: 0, blush: 0, roll: 0, pitch: 0, tailSwing: 0, tailLift: 0, fade: 0, active: false, kick: false };
const WORKING = new Set(['working', 'thinking']);
/** States after which a task is over and its clock is no longer worth keeping. */
const OVER = new Set(['done', 'error', 'idle', 'gone', 'closed']);

/** Creates the stepper the engine and the event layer share. */
export function createHighFiveStepper(): HighFiveStepper {
  const startedAt = new Map<string, number>();
  let pending: 'agent' | 'streak' | null = null;
  let lastCelebratedAt = -Infinity;
  let startedAtPlay = NaN;
  /** Where the celebration was when it was interrupted: the pose holds there while it fades. */
  let heldU = 1;
  let kickDone = false;
  let fade = 0;
  let streakSec = 0;
  let lastTypingAt = -Infinity;

  // The cooldown is enforced where the celebration starts (in `step`, on the engine's clock), not
  // here: an event arrives with a wall-clock time, which is not comparable to it.
  const celebrate = (reason: 'agent' | 'streak'): void => {
    pending = reason;
  };

  return {
    streakSeconds(): number {
      return streakSec;
    },

    trackedSessions(): number {
      return startedAt.size;
    },

    noteAgentEvent(ev: HighFiveAgentEvent, now: number): void {
      const key = ev.session ?? '';
      const status = ev.status ?? '';
      if (WORKING.has(status)) {
        if (!startedAt.has(key)) {
          startedAt.set(key, now);
          // A session that reports a start and never an end would otherwise be remembered for good.
          if (startedAt.size > HIGH_FIVE.maxTrackedSessions) {
            const oldest = startedAt.keys().next();
            if (!oldest.done) startedAt.delete(oldest.value);
          }
        }
        return;
      }
      if (!OVER.has(status)) return;
      const begin = startedAt.get(key);
      startedAt.delete(key);
      // Only a finished task counts: a failed or abandoned one, or one too short to have been work, does not.
      if (status === 'done' && begin !== undefined && now - begin >= HIGH_FIVE.minTaskSec) {
        celebrate('agent');
      }
    },

    step({ t, dt, typing, blocked }: HighFiveInputs): HighFivePose {
      // The typing streak: typing time adds up, a long pause throws it away, and a short one after a
      // full streak is the moment the person is celebrated.
      if (typing) {
        if (t - lastTypingAt >= HIGH_FIVE.streakGapSec) streakSec = 0;
        streakSec += dt;
        lastTypingAt = t;
      } else if (streakSec > 0) {
        const idle = t - lastTypingAt;
        if (streakSec >= HIGH_FIVE.streakSec && idle >= HIGH_FIVE.pauseSec) {
          celebrate('streak');
          streakSec = 0;
        } else if (idle >= HIGH_FIVE.streakGapSec) {
          streakSec = 0;
        }
      }

      if (pending !== null) {
        // A celebration that cannot start now is dropped, not saved for later: celebrating a
        // finished task half a minute after it finished would be noise.
        if (!blocked && t - lastCelebratedAt >= HIGH_FIVE.cooldownSec) {
          startedAtPlay = t;
          lastCelebratedAt = t;
          kickDone = false;
          heldU = 1;
        }
        pending = null;
      }
      const live = Number.isFinite(startedAtPlay) && t - startedAtPlay < HIGH_FIVE.durationSec && !blocked;
      // Interrupted: it is over for good, and the paw lowers from where it was instead of snapping.
      if (blocked && Number.isFinite(startedAtPlay)) {
        heldU = Math.min(1, (t - startedAtPlay) / HIGH_FIVE.durationSec);
        startedAtPlay = NaN;
      }
      // In: effectively at once. Out: down to half a percent within `exitSec`.
      fade += ((live ? 1 : 0) - fade) * (1 - Math.exp(-(live ? 60 : Math.log(200) / HIGH_FIVE.exitSec) * dt));
      if (!live && fade < 0.004) {
        fade = 0;
        return IDLE_POSE;
      }

      const u = Number.isFinite(startedAtPlay) ? (t - startedAtPlay) / HIGH_FIVE.durationSec : heldU;
      const pose = highFivePose(u);
      const kick = !kickDone && u >= HIGH_FIVE.nodAt;
      if (kick) kickDone = true;
      // Everything fades together, so letting go takes one short, even drop rather than a snap.
      return {
        lift: pose.lift * fade,
        tap: pose.tap * fade,
        arc: pose.arc * fade,
        blush: pose.blush * fade,
        roll: pose.roll * fade,
        pitch: pose.pitch * fade,
        tailSwing: pose.tailSwing * fade,
        tailLift: pose.tailLift * fade,
        fade,
        active: live,
        kick: kick && live,
      };
    },
  };
};

/** The one instance the page shares: the event layer reports to it, the engine reads from it. */
export const highFive: HighFiveStepper = createHighFiveStepper();
