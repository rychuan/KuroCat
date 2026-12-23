import type { OrbitDeltaSync } from './orbitSync.ts';

export const ORBIT_INPUT = {
  dragThresholdPx: 6,
  degreesPerPxX: 0.35,
  degreesPerPxY: 0.25,
  obsSyncIntervalMs: 50,
} as const;

export const ORBIT_LIMITS = {
  minAzimuthDeg: -165,
  maxAzimuthDeg: 165,
  minElevationDeg: 6,
  maxElevationDeg: 58,
} as const;

// Owner, 2026-12-23: the camera turns in the same direction as the mouse on both axes.
export const ORBIT_DIRECTION = {
  horizontal: -1,
  vertical: -1,
} as const;

export interface OrbitAvailability {
  is3d: boolean;
  privacy: boolean;
  scruffing: boolean;
  windowDragging: boolean;
  menuOpen: boolean;
  edgePeek: boolean;
  exclusiveMode: boolean;
}

export interface OrbitEngine {
  addOrbitDelta(dAzDeg: number, dElDeg: number): void;
  resetOrbit(): void;
  hitTestCatZoneAtClientPoint?(clientX: number, clientY: number): unknown;
}

export function canStartOrbit(state: OrbitAvailability): boolean {
  return (
    state.is3d &&
    !state.privacy &&
    !state.scruffing &&
    !state.windowDragging &&
    !state.menuOpen &&
    !state.edgePeek &&
    !state.exclusiveMode
  );
}

export function orbitDragExceeded(
  startX: number,
  startY: number,
  x: number,
  y: number,
  thresholdPx = ORBIT_INPUT.dragThresholdPx,
): boolean {
  return Math.hypot(x - startX, y - startY) >= thresholdPx;
}

export function orbitDeltaForDrag(dx: number, dy: number): { dAzDeg: number; dElDeg: number } {
  return {
    dAzDeg: ORBIT_DIRECTION.horizontal * dx * ORBIT_INPUT.degreesPerPxX,
    dElDeg: ORBIT_DIRECTION.vertical * -dy * ORBIT_INPUT.degreesPerPxY,
  };
}

export function clampOrbitAngles(azimuthDeg: number, elevationDeg: number): { azimuthDeg: number; elevationDeg: number } {
  return {
    azimuthDeg: Math.max(ORBIT_LIMITS.minAzimuthDeg, Math.min(ORBIT_LIMITS.maxAzimuthDeg, azimuthDeg)),
    elevationDeg: Math.max(ORBIT_LIMITS.minElevationDeg, Math.min(ORBIT_LIMITS.maxElevationDeg, elevationDeg)),
  };
}

export function resetOrbitView(engine: OrbitEngine): void {
  engine.resetOrbit();
}

export interface OrbitControlsOptions {
  getCanvas(): HTMLCanvasElement | null;
  getEngine(): OrbitEngine | null;
  getState(): OrbitAvailability;
  openMenu(clientX: number, clientY: number): void;
  sync: Pick<OrbitDeltaSync, 'push' | 'finish'>;
  eventTarget?: Window;
}

export interface OrbitControlsHandle {
  dispose(): void;
}

interface RightGesture {
  pointerId: number;
  engine: OrbitEngine;
  canvas: HTMLCanvasElement;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
}

export function attachOrbitControls(options: OrbitControlsOptions): OrbitControlsHandle {
  const target = options.eventTarget ?? window;
  let gesture: RightGesture | null = null;
  let suppressNextContextMenu = false;

  const releaseCapture = (finished: RightGesture): void => {
    try {
      if (finished.canvas.hasPointerCapture(finished.pointerId)) {
        finished.canvas.releasePointerCapture(finished.pointerId);
      }
    } catch {
      // The browser may already have dropped capture on blur/cancel.
    }
  };

  const cancel = (pointerId?: number): void => {
    if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return;
    const finished = gesture;
    gesture = null;
    suppressNextContextMenu = true;
    if (finished.active) options.sync.finish();
    releaseCapture(finished);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 2) return;
    suppressNextContextMenu = false;
    const canvas = options.getCanvas();
    const engine = options.getEngine();
    if (!canvas || !engine || event.target !== canvas || !canStartOrbit(options.getState())) return;
    if (engine.hitTestCatZoneAtClientPoint && !engine.hitTestCatZoneAtClientPoint(event.clientX, event.clientY)) return;
    if (gesture) cancel();
    gesture = {
      pointerId: event.pointerId,
      engine,
      canvas,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
    };
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      gesture = null;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const current = gesture;
    if (!current.active && orbitDragExceeded(current.startX, current.startY, event.clientX, event.clientY)) {
      current.active = true;
    }
    if (current.active) {
      const delta = orbitDeltaForDrag(event.clientX - current.lastX, event.clientY - current.lastY);
      if (delta.dAzDeg !== 0 || delta.dElDeg !== 0) {
        current.engine.addOrbitDelta(delta.dAzDeg, delta.dElDeg);
        options.sync.push(delta.dAzDeg, delta.dElDeg);
      }
      event.preventDefault();
      event.stopPropagation();
    }
    current.lastX = event.clientX;
    current.lastY = event.clientY;
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const finished = gesture;
    gesture = null;
    suppressNextContextMenu = true;
    if (finished.active) options.sync.finish();
    else options.openMenu(event.clientX, event.clientY);
    releaseCapture(finished);
    event.preventDefault();
    event.stopPropagation();
  };

  const onContextMenu = (event: MouseEvent): void => {
    const canvas = options.getCanvas();
    if (!canvas || event.target !== canvas) return;
    if (!gesture && !suppressNextContextMenu) return;
    if (!gesture) suppressNextContextMenu = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onPointerCancel = (event: PointerEvent): void => cancel(event.pointerId);
  const onLostPointerCapture = (event: PointerEvent): void => cancel(event.pointerId);
  const onBlur = (): void => cancel();

  target.addEventListener('pointerdown', onPointerDown, true);
  target.addEventListener('pointermove', onPointerMove, true);
  target.addEventListener('pointerup', onPointerUp, true);
  target.addEventListener('pointercancel', onPointerCancel, true);
  target.addEventListener('lostpointercapture', onLostPointerCapture, true);
  target.addEventListener('contextmenu', onContextMenu, true);
  target.addEventListener('blur', onBlur);

  return {
    dispose(): void {
      cancel();
      target.removeEventListener('pointerdown', onPointerDown, true);
      target.removeEventListener('pointermove', onPointerMove, true);
      target.removeEventListener('pointerup', onPointerUp, true);
      target.removeEventListener('pointercancel', onPointerCancel, true);
      target.removeEventListener('lostpointercapture', onLostPointerCapture, true);
      target.removeEventListener('contextmenu', onContextMenu, true);
      target.removeEventListener('blur', onBlur);
    },
  };
}
