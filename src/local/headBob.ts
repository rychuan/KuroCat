import { damp } from './grumpy.ts';

export const HEAD_BOB = {
  bpm: 104, fadeInRate: 2.8, fadeOutRate: 5.5, rollRad: 0.075, pitchRad: 0.048, yawRad: 0.04,
  earRad: 0.045, earLag: 0.35, tailRad: 0.18, arcOn: 0.55, arcOff: 0.45, resumeAfterTypingSec: 1.5, restWeight: 0.002,
} as const;

const BEAT_RAD_PER_SEC = (Math.PI * 2 * HEAD_BOB.bpm) / 60;

export interface HeadBobPose { weight: number; roll: number; pitch: number; yaw: number; ear: number; phase: number; arc: boolean }
export interface HeadBobInputs { dt: number; typing: boolean; blocked: boolean; thinking: boolean }
export interface HeadBobStepper { noteRaw(raw: boolean): void; noteActive(active: boolean): void; noteMode(auto: boolean): void; step(inputs: HeadBobInputs): HeadBobPose }

const REST: HeadBobPose = { weight: 0, roll: 0, pitch: 0, yaw: 0, ear: 0, phase: 0, arc: false };

export function createHeadBobStepper(): HeadBobStepper {
  let raw = false, active = false, auto = false, weight = 0, phase = 0, arc = false, sinceTypingSec = Infinity;
  return {
    noteRaw(next) { raw = next; },
    noteActive(next) { active = next; },
    noteMode(next) { auto = next; },
    step({ dt, typing, blocked, thinking }) {
      sinceTypingSec = typing ? 0 : sinceTypingSec + dt;
      const want = raw && active && auto && !blocked && !thinking && sinceTypingSec >= HEAD_BOB.resumeAfterTypingSec;
      weight = damp(weight, want ? 1 : 0, want ? HEAD_BOB.fadeInRate : HEAD_BOB.fadeOutRate, dt);
      if (weight < HEAD_BOB.restWeight) { weight = 0; arc = false; return REST; }
      phase = (phase + dt * BEAT_RAD_PER_SEC) % (Math.PI * 4);
      arc = blocked || thinking ? false : arc ? weight >= HEAD_BOB.arcOff : weight > HEAD_BOB.arcOn;
      const w = weight, half = Math.sin(phase * 0.5);
      return { weight: w, roll: half * HEAD_BOB.rollRad * w, pitch: Math.abs(half) * HEAD_BOB.pitchRad * w, yaw: half * HEAD_BOB.yawRad * w, ear: Math.sin(phase - HEAD_BOB.earLag) * HEAD_BOB.earRad * w, phase, arc };
    },
  };
}

export const headBob: HeadBobStepper = createHeadBobStepper();
