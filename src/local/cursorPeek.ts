import { clamp, damp } from './grumpy.ts';

export const CURSOR_PEEK = {
  idleAfterSec: 12, edge: 0.14, travelWindowSec: 1, minTravel: 0.45, travelMaxStep: 0.3, holdStillSec: 1.8, cooldownSec: 6,
  fadeInRate: 4.5, fadeOutRate: 6.5, leanRad: 0.1, pitchRad: -0.11, yawRad: 0.36, yawMax: 0.18, rollRad: 0.14, rollMax: 0.07,
  earRad: 0.14, gazeXMax: 0.92, gazeYRad: 1.8, gazeYLift: 0.18, gazeYMin: -0.75, gazeYMax: 0.85,
  saccade: { ax: 0.022, bx: 0.012, ay: 0.018, fa: 19, fb: 31, fy: 23 }, irisWide: 0.05,
} as const;

export interface CursorPeekPose { weight: number; lean: number; pitch: number; yaw: number; roll: number; ear: number; gazeX: number; gazeY: number; iris: number; locked: boolean }
export interface CursorPeekInputs { t: number; dt: number; x: number; y: number; idleSec: number; blocked: boolean }

const REST: CursorPeekPose = { weight: 0, lean: 0, pitch: 0, yaw: 0, roll: 0, ear: 0, gazeX: 0, gazeY: 0, iris: 0, locked: false };

export const cursorPeekGaze = (x: number, y: number): { x: number; y: number } => ({
  x: clamp((x - 0.5) * 2, -CURSOR_PEEK.gazeXMax, CURSOR_PEEK.gazeXMax),
  y: clamp((0.5 - y) * CURSOR_PEEK.gazeYRad + CURSOR_PEEK.gazeYLift, CURSOR_PEEK.gazeYMin, CURSOR_PEEK.gazeYMax),
});

export function cursorPeekSaccade(t: number, w: number): { x: number; y: number } {
  const s = CURSOR_PEEK.saccade;
  return { x: (Math.sin(t * s.fa) * s.ax + Math.sin(t * s.fb) * s.bx) * w, y: Math.cos(t * s.fy) * s.ay * w };
}

export const cursorPeekAtEdge = (x: number, y: number): boolean => x <= CURSOR_PEEK.edge || x >= 1 - CURSOR_PEEK.edge || y <= CURSOR_PEEK.edge || y >= 1 - CURSOR_PEEK.edge;

export function createCursorPeekStepper(): (inputs: CursorPeekInputs) => CursorPeekPose {
  let lastX = NaN, lastY = NaN, lastMoveAt = -Infinity, travel: { t: number; d: number }[] = [], travelFrom = 0, travelled = 0, locked = false, cooledUntil = -Infinity, weight = 0;

  return ({ t, dt, x, y, idleSec, blocked }) => {
    if (Number.isFinite(lastX)) {
      const d = Math.hypot(x - lastX, y - lastY);
      if (d > 0.0005 && d <= CURSOR_PEEK.travelMaxStep) { travel.push({ t, d }); travelled += d; lastMoveAt = t; }
    }
    lastX = x; lastY = y;
    while (travelFrom < travel.length && t - travel[travelFrom].t > CURSOR_PEEK.travelWindowSec) { travelled -= travel[travelFrom].d; travelFrom += 1; }
    if (travelFrom > 64 && travelFrom * 2 > travel.length) { travel = travel.slice(travelFrom); travelFrom = 0; }

    const idleEnough = idleSec >= CURSOR_PEEK.idleAfterSec;
    if (!locked) {
      if (idleEnough && !blocked && t >= cooledUntil && cursorPeekAtEdge(x, y) && travelled >= CURSOR_PEEK.minTravel) locked = true;
    } else if (!idleEnough || blocked || t - lastMoveAt >= CURSOR_PEEK.holdStillSec) {
      locked = false; cooledUntil = t + CURSOR_PEEK.cooldownSec;
    }
    const want = locked && !blocked;
    weight = damp(weight, want ? 1 : 0, want ? CURSOR_PEEK.fadeInRate : CURSOR_PEEK.fadeOutRate, dt);
    if (weight < 0.005) { weight = 0; return REST; }
    const w = weight, gaze = cursorPeekGaze(x, y), saccade = cursorPeekSaccade(t, w);
    return {
      weight: w, lean: CURSOR_PEEK.leanRad * w, pitch: CURSOR_PEEK.pitchRad * w,
      yaw: clamp((x - 0.5) * CURSOR_PEEK.yawRad, -CURSOR_PEEK.yawMax, CURSOR_PEEK.yawMax) * w,
      roll: clamp((x - 0.5) * -CURSOR_PEEK.rollRad, -CURSOR_PEEK.rollMax, CURSOR_PEEK.rollMax) * w,
      ear: CURSOR_PEEK.earRad * w, gazeX: gaze.x + saccade.x, gazeY: gaze.y + saccade.y, iris: CURSOR_PEEK.irisWide * w, locked,
    };
  };
}

export const cursorPeek: (inputs: CursorPeekInputs) => CursorPeekPose = createCursorPeekStepper();
