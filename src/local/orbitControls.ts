import type { OrbitDeltaSync } from './orbitSync.ts';

export const ORBIT_INPUT = { dragThresholdPx: 6, degreesPerPxX: 0.35, degreesPerPxY: 0.25, obsSyncIntervalMs: 50 } as const;
export const ORBIT_LIMITS = { minAzimuthDeg: -165, maxAzimuthDeg: 165, minElevationDeg: 6, maxElevationDeg: 58 } as const;
export const ORBIT_DIRECTION = { horizontal: -1, vertical: -1 } as const;

export interface OrbitAvailability { is3d: boolean; privacy: boolean; scruffing: boolean; windowDragging: boolean; menuOpen: boolean; edgePeek: boolean; exclusiveMode: boolean; }
export interface OrbitEngine { addOrbitDelta(dAzDeg: number, dElDeg: number): void; resetOrbit(): void; hitTestCatZoneAtClientPoint?(clientX: number, clientY: number): unknown; }
export interface OrbitControlsOptions {
  getCanvas(): HTMLCanvasElement | null; getEngine(): OrbitEngine | null; getState(): OrbitAvailability;
  openMenu(clientX: number, clientY: number): void; sync: Pick<OrbitDeltaSync, 'push' | 'finish'>; eventTarget?: Window;
}
export interface OrbitControlsHandle { dispose(): void; }

interface RightGesture { pointerId: number; engine: OrbitEngine; canvas: HTMLCanvasElement; startX: number; startY: number; lastX: number; lastY: number; active: boolean; }

export const canStartOrbit = (s: OrbitAvailability): boolean =>
  s.is3d && !s.privacy && !s.scruffing && !s.windowDragging && !s.menuOpen && !s.edgePeek && !s.exclusiveMode;

export const orbitDragExceeded = (startX: number, startY: number, x: number, y: number, thresholdPx = ORBIT_INPUT.dragThresholdPx): boolean =>
  Math.hypot(x - startX, y - startY) >= thresholdPx;

export const orbitDeltaForDrag = (dx: number, dy: number): { dAzDeg: number; dElDeg: number } => ({
  dAzDeg: ORBIT_DIRECTION.horizontal * dx * ORBIT_INPUT.degreesPerPxX,
  dElDeg: ORBIT_DIRECTION.vertical * -dy * ORBIT_INPUT.degreesPerPxY,
});

export const clampOrbitAngles = (azimuthDeg: number, elevationDeg: number): { azimuthDeg: number; elevationDeg: number } => ({
  azimuthDeg: Math.max(ORBIT_LIMITS.minAzimuthDeg, Math.min(ORBIT_LIMITS.maxAzimuthDeg, azimuthDeg)),
  elevationDeg: Math.max(ORBIT_LIMITS.minElevationDeg, Math.min(ORBIT_LIMITS.maxElevationDeg, elevationDeg)),
});

export function resetOrbitView(engine: OrbitEngine): void { engine.resetOrbit(); }

export function attachOrbitControls(options: OrbitControlsOptions): OrbitControlsHandle {
  const target = options.eventTarget ?? window;
  let gesture: RightGesture | null = null, suppressNextContextMenu = false;

  const releaseCapture = (g: RightGesture): void => {
    try { if (g.canvas.hasPointerCapture(g.pointerId)) g.canvas.releasePointerCapture(g.pointerId); } catch { /* ignore */ }
  };
  const cancel = (pointerId?: number): void => {
    if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return;
    const finished = gesture; gesture = null; suppressNextContextMenu = true;
    if (finished.active) options.sync.finish();
    releaseCapture(finished);
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 2) return;
    suppressNextContextMenu = false;
    const canvas = options.getCanvas(), engine = options.getEngine();
    if (!canvas || !engine || e.target !== canvas || !canStartOrbit(options.getState())) return;
    if (engine.hitTestCatZoneAtClientPoint && !engine.hitTestCatZoneAtClientPoint(e.clientX, e.clientY)) return;
    if (gesture) cancel();
    gesture = { pointerId: e.pointerId, engine, canvas, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, active: false };
    try { canvas.setPointerCapture(e.pointerId); } catch { gesture = null; return; }
    e.preventDefault(); e.stopPropagation();
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const g = gesture;
    if (!g.active && orbitDragExceeded(g.startX, g.startY, e.clientX, e.clientY)) g.active = true;
    if (g.active) {
      const d = orbitDeltaForDrag(e.clientX - g.lastX, e.clientY - g.lastY);
      if (d.dAzDeg !== 0 || d.dElDeg !== 0) { g.engine.addOrbitDelta(d.dAzDeg, d.dElDeg); options.sync.push(d.dAzDeg, d.dElDeg); }
      e.preventDefault(); e.stopPropagation();
    }
    g.lastX = e.clientX; g.lastY = e.clientY;
  };
  const onPointerUp = (e: PointerEvent): void => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const finished = gesture; gesture = null; suppressNextContextMenu = true;
    if (finished.active) options.sync.finish(); else options.openMenu(e.clientX, e.clientY);
    releaseCapture(finished); e.preventDefault(); e.stopPropagation();
  };
  const onContextMenu = (e: MouseEvent): void => {
    const canvas = options.getCanvas();
    if (!canvas || e.target !== canvas || (!gesture && !suppressNextContextMenu)) return;
    if (!gesture) suppressNextContextMenu = false;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  const onCancelEvent = (e: PointerEvent): void => cancel(e.pointerId);
  const onBlur = (): void => cancel();

  const listeners = [
    ['pointerdown', onPointerDown, true], ['pointermove', onPointerMove, true], ['pointerup', onPointerUp, true],
    ['pointercancel', onCancelEvent, true], ['lostpointercapture', onCancelEvent, true], ['contextmenu', onContextMenu, true], ['blur', onBlur, false],
  ] as const;
  for (const [ev, fn, cap] of listeners) target.addEventListener(ev, fn as EventListener, cap);
  return { dispose() { cancel(); for (const [ev, fn, cap] of listeners) target.removeEventListener(ev, fn as EventListener, cap); } };
}
