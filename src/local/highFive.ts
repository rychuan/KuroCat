import { clamp01, damp, smoothstep01 } from './grumpy.ts';

export const HIGH_FIVE = {
  durationSec: 1.8, cooldownSec: 12, minTaskSec: 3, streakSec: 180, streakGapSec: 8, pauseSec: 1.2, exitSec: 0.18,
  liftUpEnd: 0.16, liftDownStart: 0.65, tapStart: 0.22, tapEnd: 0.48, nodAt: 0.35, nodWidth: 0.04,
  rollRad: -0.14, pitchRad: -0.08, nodRad: 0.05, blush: 0.55, blushRampStart: 0.1, blushRampEnd: 0.85,
  arcStart: 0.08, arcEnd: 0.92, tailLiftStart: 0.05, tailLiftEnd: 0.9, tailSwingStart: 0.15, tailSwingEnd: 0.78,
  tailSwings: 2, tailSwingRad: 0.42, maxTrackedSessions: 64,
} as const;

const ramp = (u: number, s: number, e: number): number => smoothstep01((u - s) / (e - s));
const easeOutBack = (x: number): number => { const c1 = 1.70158, c = clamp01(x); return 1 + (c1 + 1) * (c - 1) ** 3 + c1 * (c - 1) ** 2; };
const easeInOutCubic = (x: number): number => { const c = clamp01(x); return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2; };

export function highFiveLift(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < HIGH_FIVE.liftUpEnd) return easeOutBack(u / HIGH_FIVE.liftUpEnd);
  return u < HIGH_FIVE.liftDownStart ? 1 : 1 - easeInOutCubic((u - HIGH_FIVE.liftDownStart) / (1 - HIGH_FIVE.liftDownStart));
}

export function highFiveTap(u: number): number {
  const { tapStart, tapEnd } = HIGH_FIVE;
  return u > tapStart && u < tapEnd ? Math.sin(((u - tapStart) / (tapEnd - tapStart)) * Math.PI) : 0;
}

export const highFiveTailLift = (u: number): number => ramp(u, HIGH_FIVE.tailLiftStart, 0.3) * (1 - ramp(u, 0.7, HIGH_FIVE.tailLiftEnd));

export function highFiveTailSwing(u: number): number {
  const { tailSwingStart, tailSwingEnd, tailSwings, tailSwingRad } = HIGH_FIVE;
  if (u <= tailSwingStart || u >= tailSwingEnd) return 0;
  return Math.cos(((u - tailSwingStart) / (tailSwingEnd - tailSwingStart)) * Math.PI * 2 * tailSwings) * tailSwingRad * highFiveTailLift(u);
}

export function highFivePose(u: number): Omit<HighFivePose, 'fade' | 'active' | 'kick'> {
  const lift = highFiveLift(u);
  return {
    lift,
    tap: highFiveTap(u),
    arc: u > HIGH_FIVE.arcStart && u < HIGH_FIVE.arcEnd ? 1 : 0,
    blush: HIGH_FIVE.blush * ramp(u, HIGH_FIVE.blushRampStart, HIGH_FIVE.blushRampEnd) * (1 - ramp(u, 0.92, 1)),
    roll: HIGH_FIVE.rollRad * lift,
    pitch: HIGH_FIVE.pitchRad * lift + HIGH_FIVE.nodRad * Math.exp(-(((u - HIGH_FIVE.nodAt) / HIGH_FIVE.nodWidth) ** 2)),
    tailSwing: highFiveTailSwing(u),
    tailLift: highFiveTailLift(u),
  };
}

export interface HighFivePose { lift: number; tap: number; arc: number; blush: number; roll: number; pitch: number; tailSwing: number; tailLift: number; fade: number; active: boolean; kick: boolean }
export interface HighFiveInputs { t: number; dt: number; typing: boolean; blocked: boolean }
export interface HighFiveAgentEvent { status?: string; session?: string }
export interface HighFiveStepper {
  noteAgentEvent(ev: HighFiveAgentEvent, now: number): void;
  step(inputs: HighFiveInputs): HighFivePose;
  streakSeconds(): number;
  trackedSessions(): number;
}

const IDLE_POSE: HighFivePose = { lift: 0, tap: 0, arc: 0, blush: 0, roll: 0, pitch: 0, tailSwing: 0, tailLift: 0, fade: 0, active: false, kick: false };
const WORKING = new Set(['working', 'thinking']);
const OVER = new Set(['done', 'error', 'idle', 'gone', 'closed']);
const EXIT_RATE = Math.log(200) / HIGH_FIVE.exitSec;

export function createHighFiveStepper(): HighFiveStepper {
  const startedAt = new Map<string, number>();
  let pending: 'agent' | 'streak' | null = null;
  let lastCelebratedAt = -Infinity, startedAtPlay = NaN, heldU = 1, kickDone = false, fade = 0, streakSec = 0, lastTypingAt = -Infinity;

  return {
    streakSeconds: () => streakSec,
    trackedSessions: () => startedAt.size,
    noteAgentEvent(ev, now) {
      const key = ev.session ?? '', status = ev.status ?? '';
      if (WORKING.has(status)) {
        if (!startedAt.has(key)) {
          startedAt.set(key, now);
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
      if (status === 'done' && begin !== undefined && now - begin >= HIGH_FIVE.minTaskSec) pending = 'agent';
    },
    step({ t, dt, typing, blocked }) {
      if (typing) {
        if (t - lastTypingAt >= HIGH_FIVE.streakGapSec) streakSec = 0;
        streakSec += dt; lastTypingAt = t;
      } else if (streakSec > 0) {
        const idle = t - lastTypingAt;
        if (streakSec >= HIGH_FIVE.streakSec && idle >= HIGH_FIVE.pauseSec) { pending = 'streak'; streakSec = 0; }
        else if (idle >= HIGH_FIVE.streakGapSec) streakSec = 0;
      }
      if (pending !== null) {
        if (!blocked && t - lastCelebratedAt >= HIGH_FIVE.cooldownSec) { startedAtPlay = t; lastCelebratedAt = t; kickDone = false; heldU = 1; }
        pending = null;
      }
      const live = Number.isFinite(startedAtPlay) && t - startedAtPlay < HIGH_FIVE.durationSec && !blocked;
      if (blocked && Number.isFinite(startedAtPlay)) { heldU = Math.min(1, (t - startedAtPlay) / HIGH_FIVE.durationSec); startedAtPlay = NaN; }
      fade = damp(fade, live ? 1 : 0, live ? 60 : EXIT_RATE, dt);
      if (!live && fade < 0.004) { fade = 0; return IDLE_POSE; }
      const u = Number.isFinite(startedAtPlay) ? (t - startedAtPlay) / HIGH_FIVE.durationSec : heldU;
      const pose = highFivePose(u);
      const kick = !kickDone && u >= HIGH_FIVE.nodAt;
      if (kick) kickDone = true;
      return { lift: pose.lift * fade, tap: pose.tap * fade, arc: pose.arc * fade, blush: pose.blush * fade, roll: pose.roll * fade, pitch: pose.pitch * fade, tailSwing: pose.tailSwing * fade, tailLift: pose.tailLift * fade, fade, active: live, kick: kick && live };
    },
  };
}

export const highFive: HighFiveStepper = createHighFiveStepper();
