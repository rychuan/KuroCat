/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * "Head bob": while the cat wears its headphones because music is playing, it sways its head gently
 * to a slow beat, its ears follow with a small lag, its eyes close in a happy arc and its tail
 * keeps the same rhythm.
 *
 * The point of the whole thing is what happens on pause. The headphones come off six seconds after
 * the music stops (`media.ts` waits, so that a pause between tracks does not make them blink), but
 * the sway follows the *raw* playback signal, which drops within about 1.5 s. So the cat keeps its
 * headphones on and sits still, and starts swaying again when the music returns.
 *
 * Everything here is free of DOM and Three.js. `mediaWiring.ts` reports the two signals; the 3D
 * engine calls `step` once per frame and applies what comes back.
 */

/** Every number the sway uses, in one place. */
export const HEAD_BOB = {
  /** Beats per minute of the imagined, unhurried song. */
  bpm: 104,
  /** The sway comes in softly and settles a little faster. Rates are per second. */
  fadeInRate: 2.8,
  fadeOutRate: 5.5,
  rollRad: 0.075,
  pitchRad: 0.048,
  yawRad: 0.04,
  earRad: 0.045,
  /** The ears follow the head this far behind, in radians of the beat. */
  earLag: 0.35,
  tailRad: 0.18,
  /** The eyes close in a happy arc above the first weight and open again below the second. */
  arcOn: 0.55,
  arcOff: 0.45,
  /** After the person stops typing, the sway waits this long before coming back. */
  resumeAfterTypingSec: 1.5,
  /** Below this weight the sway is invisible and its beat stops advancing. */
  restWeight: 0.002,
} as const;

const BEAT_RAD_PER_SEC = (Math.PI * 2 * HEAD_BOB.bpm) / 60;

export interface HeadBobPose {
  /** 0..1, smoothed. */
  weight: number;
  /** Radians to add to the head's roll, pitch and yaw. Pitch is 0 or positive: a small nod down. */
  roll: number;
  pitch: number;
  yaw: number;
  /** The ears' extra perk, in radians, lagging behind the head. */
  ear: number;
  /** The beat, in radians, for anything that wants to keep the same rhythm. */
  phase: number;
  /** True while the eyes are closed in a happy arc. */
  arc: boolean;
}

const REST: HeadBobPose = { weight: 0, roll: 0, pitch: 0, yaw: 0, ear: 0, phase: 0, arc: false };

export interface HeadBobInputs {
  dt: number;
  /** The person is typing right now. */
  typing: boolean;
  /** Any other state that outranks the sway (privacy, sleep, the mouse being used, a held gamepad, ...). */
  blocked: boolean;
  /** An agent is thinking: the ponder pose wins over the sway. */
  thinking: boolean;
}

export interface HeadBobStepper {
  /** Reports the raw signal: true while audio is actually being produced. */
  noteRaw(raw: boolean): void;
  /** Reports the debounced answer that puts the headphones on and takes them off six seconds later. */
  noteActive(active: boolean): void;
  /**
   * Reports whether the headphones are on `auto`. False while they are set to `on` or `off` by
   * hand: a cat that wears them because it was told to has nothing to sway to.
   */
  noteMode(auto: boolean): void;
  step(inputs: HeadBobInputs): HeadBobPose;
}

export function createHeadBobStepper(): HeadBobStepper {
  let raw = false;
  let active = false;
  let auto = false;
  let weight = 0;
  let phase = 0;
  let arc = false;
  // Large at first, so a cat that has never been typed at does not wait to start swaying.
  let sinceTypingSec = Infinity;

  return {
    noteRaw(next) {
      raw = next;
    },

    noteActive(next) {
      active = next;
    },

    noteMode(next) {
      auto = next;
    },

    step({ dt, typing, blocked, thinking }: HeadBobInputs): HeadBobPose {
      if (typing) sinceTypingSec = 0;
      else sinceTypingSec += dt;

      // Typing needs no condition of its own: `sinceTypingSec` is zero while the person types.
      const want = raw && active && auto && !blocked && !thinking && sinceTypingSec >= HEAD_BOB.resumeAfterTypingSec;
      weight += ((want ? 1 : 0) - weight) * (1 - Math.exp(-(want ? HEAD_BOB.fadeInRate : HEAD_BOB.fadeOutRate) * dt));
      if (weight < HEAD_BOB.restWeight) {
        weight = 0;
        arc = false;
        return REST;
      }

      // The beat advances only while there is something to move: it never jumps when the sway returns.
      phase = (phase + dt * BEAT_RAD_PER_SEC) % (Math.PI * 4);

      // With hysteresis, so the eyes do not flicker at the threshold. Anything that outranks the
      // sway opens them at once, so it never hides the eyes of a startle or a celebration; an
      // ordinary pause lets them open in their own time, on the way down.
      if (blocked || thinking) arc = false;
      else arc = arc ? weight >= HEAD_BOB.arcOff : weight > HEAD_BOB.arcOn;

      const w = weight;
      return {
        weight: w,
        roll: Math.sin(phase * 0.5) * HEAD_BOB.rollRad * w,
        pitch: Math.abs(Math.sin(phase * 0.5)) * HEAD_BOB.pitchRad * w,
        yaw: Math.sin(phase * 0.5) * HEAD_BOB.yawRad * w,
        ear: Math.sin(phase - HEAD_BOB.earLag) * HEAD_BOB.earRad * w,
        phase,
        arc,
      };
    },
  };
}

/** The one instance the page shares: `mediaWiring.ts` reports to it, the engine reads from it. */
export const headBob: HeadBobStepper = createHeadBobStepper();
