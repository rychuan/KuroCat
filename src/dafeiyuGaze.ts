import {
  computeAnchoredScreenGaze,
  type ScreenGazeAnchorPoint,
} from './obsEyeAnchor';

export type DaFeiYuEyeGazeMode = 'screen' | 'window';

export interface DaFeiYuGazePoint {
  x: number;
  y: number;
}

export interface DaFeiYuPointerGazeInput {
  mode: DaFeiYuEyeGazeMode | undefined;
  eyeWorld: DaFeiYuGazePoint;
  bodyTilt: number;
  logicalW: number;
  logicalH: number;
  cursor: DaFeiYuGazePoint | null;
  cursorOverCat: boolean;
  screenGazeAnchor: ScreenGazeAnchorPoint | null;
  hasGlobalScreenCursor: boolean;
  globalMouseNX: number;
  globalMouseNY: number;
}

export const DA_FEIYU_GAZE_MAX_X = 4.6;
export const DA_FEIYU_GAZE_MAX_Y = 4.3;
export const DA_FEIYU_GAZE_DIVISOR_X = 21;
export const DA_FEIYU_GAZE_DIVISOR_Y = 29;

// Matches the local eye-contact halo used by the regular cats' 2D/3D gaze.
const LOCAL_GAZE_FULL_BLEND_DISTANCE = 0.38;
const LOCAL_GAZE_NO_BLEND_DISTANCE = 0.82;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Projects a world-space gaze target into DaFeiYu's native eye offset
 * (pixel-space movement inside the 224x278 sprite). This is the original
 * "look directly at the pointer" behaviour, kept unchanged for window mode.
 */
export function mapDaFeiYuLocalGaze(
  target: DaFeiYuGazePoint,
  eyeWorld: DaFeiYuGazePoint,
  bodyTilt: number,
): DaFeiYuGazePoint {
  const dx = target.x - eyeWorld.x;
  const dy = target.y - eyeWorld.y;
  const c = Math.cos(-bodyTilt);
  const s = Math.sin(-bodyTilt);
  const localDx = dx * c - dy * s;
  const localDy = dx * s + dy * c;
  return {
    x: clamp(localDx / DA_FEIYU_GAZE_DIVISOR_X, -DA_FEIYU_GAZE_MAX_X, DA_FEIYU_GAZE_MAX_X),
    y: clamp(localDy / DA_FEIYU_GAZE_DIVISOR_Y, -DA_FEIYU_GAZE_MAX_Y, DA_FEIYU_GAZE_MAX_Y),
  };
}

/**
 * Resolves DaFeiYu's pointer-driven eye offset.
 *
 * - `window`: original direct-local tracking from the fish to the mouse.
 * - `screen`: same natural-centered basis as the other cats. Far pointer
 *   positions are measured from screen center (or the OBS gaze anchor), while
 *   pointers close to / over the fish smoothly blend back to true local eye
 *   contact. If no global cursor or 2D embedding is available, tracking falls
 *   back to the local window basis so embedded previews keep working.
 */
export function resolveDaFeiYuPointerGaze(input: DaFeiYuPointerGazeInput): DaFeiYuGazePoint {
  const local = input.cursor
    ? mapDaFeiYuLocalGaze(input.cursor, input.eyeWorld, input.bodyTilt)
    : { x: 0, y: 0 };

  if (input.mode !== 'screen' || !input.hasGlobalScreenCursor) {
    return local;
  }

  let gx = 0;
  let gyDown = 0;
  if (input.screenGazeAnchor) {
    const anchored = computeAnchoredScreenGaze(
      input.globalMouseNX,
      input.globalMouseNY,
      input.screenGazeAnchor,
    );
    gx = anchored.gx;
    gyDown = anchored.gyDown;
  } else {
    const screenDx = clamp((input.globalMouseNX - 0.5) * 2, -1, 1);
    const screenDy = clamp((input.globalMouseNY - 0.5) * 2, -1, 1);
    gx = Math.tanh(screenDx * 1.15);
    // Match the 2D cats: keep upward gaze gentle so top-of-screen cursors do
    // not make the eyes roll back.
    gyDown = Math.tanh(screenDy * (screenDy < 0 ? 0.85 : 1.05));
  }

  const screen = {
    x: gx * DA_FEIYU_GAZE_MAX_X,
    y: gyDown * DA_FEIYU_GAZE_MAX_Y,
  };
  if (!input.cursor) return screen;

  const logicalW = Math.max(1, input.logicalW);
  const logicalH = Math.max(1, input.logicalH);
  const localDist = Math.hypot(
    (input.cursor.x - input.eyeWorld.x) / logicalW,
    (input.cursor.y - input.eyeWorld.y) / logicalH,
  );
  const localBlend = input.cursorOverCat
    ? 1
    : 1 - smoothstep(LOCAL_GAZE_FULL_BLEND_DISTANCE, LOCAL_GAZE_NO_BLEND_DISTANCE, localDist);
  if (localBlend <= 0) return screen;
  if (localBlend >= 1) return local;
  return {
    x: screen.x * (1 - localBlend) + local.x * localBlend,
    y: screen.y * (1 - localBlend) + local.y * localBlend,
  };
}
