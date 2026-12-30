/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "Sigh": when a long, brisk stretch of typing comes to an end, the cat lets its breath out. Over
 * about three seconds it sinks a little, closes its eyes to a slit, lowers its head toward the
 * keyboard and goes still for a moment, then opens its eyes and sits back up.
 *
 * Upstream has a yawn and a doze for after a long idle time, but neither has anything to do with
 * work that was just finished. This does: it needs half a minute of real typing, and it starts
 * when the person stops.
 *
 * Everything here is free of DOM and Three.js. The key handler reports each real key, the engine
 * calls `step` once per frame and applies what comes back.
 */

/** Every number the sigh uses, in one place. */
export const SIGH = {
  /** Length of the whole sigh, in seconds, and where its two pauses fall. */
  durationSec: 3.2,
  slumpEndSec: 0.85,
  slumpHoldEndSec: 2.35,
  /** At least this long between two sighs. */
  cooldownSec: 45,
  /** The stretch of typing that earns a sigh: this long, with this many keys. */
  minActiveSec: 30,
  minKeys: 60,
  /** A gap between two keys no longer than this still counts as the same stretch. */
  gapSec: 2.5,
  /** The sigh starts after the person has been quiet this long. */
  pauseSec: 0.9,
  /** When a celebration may be due on the same pause, the sigh waits until it has been decided. */
  celebrationWaitSec: 1.3,
  /** How fast the cat sits back up when something more important happens. */
  exitSec: 0.25,
  /** The body sinks by this share of its height. */
  squash: 0.08,
  pitchRad: 0.16,
  rollRad: 0.05,
  lid: 0.68,
  lidClosedU: 0.25,
  lidOpenStartU: 0.58,
  lidOpenEndU: 0.92,
  gazeY: -0.22,
  /** The tail's usual sway is damped by this share of the slump. */
  tailDamp: 0.7,
} as const;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

const easeOutQuad = (x: number): number => 1 - (1 - clamp01(x)) ** 2;

const easeInOutCubic = (x: number): number => {
  const c = clamp01(x);
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
};

const smooth = (x: number): number => {
  const c = clamp01(x);
  return c * c * (3 - 2 * c);
};

/**
 * How far the cat has slumped, 0..1 with a little breathing on top, `seconds` into the sigh. The
 * sinking is quick at first and soft at the end, the slump itself is held still, and the way back
 * up is slow.
 */
export function sighSlump(seconds: number): number {
  if (seconds <= 0 || seconds >= SIGH.durationSec) return 0;
  if (seconds < SIGH.slumpEndSec) return easeOutQuad(seconds / SIGH.slumpEndSec);
  if (seconds < SIGH.slumpHoldEndSec) return 1 + Math.sin((seconds - SIGH.slumpEndSec) * 2.2) * 0.06;
  return 1 - easeInOutCubic((seconds - SIGH.slumpHoldEndSec) / (SIGH.durationSec - SIGH.slumpHoldEndSec));
}

/** How far the lids are closed, 0..`lid`. They close on the way down and open again before the cat sits up. */
export function sighLid(u: number): number {
  if (u <= 0 || u >= SIGH.lidOpenEndU) return 0;
  if (u < SIGH.lidClosedU) return SIGH.lid * smooth(u / SIGH.lidClosedU);
  if (u < SIGH.lidOpenStartU) return SIGH.lid;
  return SIGH.lid * (1 - smooth((u - SIGH.lidOpenStartU) / (SIGH.lidOpenEndU - SIGH.lidOpenStartU)));
}

export interface SighPose {
  active: boolean;
  /** 0..1, how much of the sigh is showing right now. */
  weight: number;
  /** To add to the body's squash. At the strongest this is a little over 8%. */
  squash: number;
  pitch: number;
  roll: number;
  lid: number;
  gazeY: number;
  /** Multiplier for the tail's usual sway. */
  tailDamp: number;
}

const REST: SighPose = { active: false, weight: 0, squash: 0, pitch: 0, roll: 0, lid: 0, gazeY: 0, tailDamp: 1 };

export interface SighInputs {
  /** Engine time, seconds. */
  t: number;
  dt: number;
  /** The person is typing right now. */
  typing: boolean;
  /** Any other state that outranks the sigh (privacy, sleep, the mouse, a celebration, a startle, ...). */
  blocked: boolean;
  /** The stretch that just ended was long enough to be celebrated instead: the celebration wins. */
  celebrationDue: boolean;
}

export interface SighStepper {
  /** Reports one real key press. */
  noteKey(t: number): void;
  step(inputs: SighInputs): SighPose;
}

/** Creates the stepper the key handler and the engine share. */
export function createSighStepper(): SighStepper {
  let firstKeyAt = NaN;
  let lastKeyAt = NaN;
  let keys = 0;
  let lastSighAt = -Infinity;
  let startedAt = NaN;
  /** Where the sigh was when it was interrupted: the pose holds there while it fades. */
  let heldSec = SIGH.durationSec;
  let weight = 0;

  const clearStretch = (): void => {
    firstKeyAt = NaN;
    keys = 0;
  };

  return {
    noteKey(t) {
      // A new stretch begins when there was none (the last one has just been judged, and the
      // person went straight back to typing), or when the person was away for longer than a gap.
      if (!Number.isFinite(firstKeyAt) || t - lastKeyAt >= SIGH.gapSec) {
        keys = 0;
        firstKeyAt = t;
      }
      keys += 1;
      lastKeyAt = t;
    },

    step({ t, dt, typing, blocked, celebrationDue }: SighInputs): SighPose {
      if (Number.isFinite(lastKeyAt)) {
        const quiet = t - lastKeyAt;
        // The stretch runs from its first key to its last one: the pause that follows is not typing.
        const activeSec = lastKeyAt - firstKeyAt;
        const earned = activeSec >= SIGH.minActiveSec && keys >= SIGH.minKeys;
        if (quiet >= SIGH.pauseSec) {
          // A stretch is judged exactly once, when the person has been quiet for `pauseSec`: then
          // it either becomes a sigh, or it is dropped. Waiting longer must not make it qualify.
          // The one exception: a stretch long enough to be celebrated waits until the celebration
          // has been decided (at its own, later pause). The celebration wins when it plays; when it
          // is dropped, the sigh is still owed. Found in the audit of local/5.3.1-2.
          const waitingForCelebration = earned && celebrationDue && quiet < SIGH.celebrationWaitSec;
          if (!waitingForCelebration && earned && !typing && !blocked && !celebrationDue && t - lastSighAt >= SIGH.cooldownSec) {
            startedAt = t;
            lastSighAt = t;
            weight = 0;
            heldSec = SIGH.durationSec;
          }
          if (!waitingForCelebration) clearStretch();
        }
      }

      const live = Number.isFinite(startedAt) && t - startedAt < SIGH.durationSec;
      // Interrupted, by a new key as much as by anything that outranks it: it is over for good, and
      // the cat sits back up from where it was instead of snapping.
      if ((blocked || typing) && Number.isFinite(startedAt)) {
        heldSec = t - startedAt;
        startedAt = NaN;
      }
      const on = live && !blocked && !typing;
      weight = on ? 1 : weight * Math.exp(-(Math.log(200) / SIGH.exitSec) * dt);
      if (!on && weight < 0.005) {
        weight = 0;
        return REST;
      }

      const secondsIn = Number.isFinite(startedAt) ? t - startedAt : heldSec;
      const slump = sighSlump(secondsIn) * weight;
      const lid = sighLid(secondsIn / SIGH.durationSec) * weight;
      return {
        active: on,
        weight,
        squash: SIGH.squash * slump,
        pitch: SIGH.pitchRad * slump,
        roll: SIGH.rollRad * slump,
        lid,
        gazeY: SIGH.gazeY * Math.min(1, slump),
        tailDamp: 1 - SIGH.tailDamp * Math.min(1, slump),
      };
    },
  };
}

/** The one instance the page shares. */
export const sigh: SighStepper = createSighStepper();
