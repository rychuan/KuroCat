/**
 * The hover scale grip: a small glass handle pinned to the keyboard's bottom-right corner that
 * resizes the pet by dragging. Owner's spec (2026-12-18, plan B):
 *
 *   - 24×24 CSS px hit area (fixed px — it must NOT shrink with `scale`), ~14 px resize glyph;
 *   - shown only while the pointer is inside the pet window and no exclusive mode is active,
 *     fading out 600 ms after the pointer leaves; hidden during window drags / Edge-Peek /
 *     fishing / cafe / piano / treat / tail picker / privacy / context menu / click-through lock;
 *   - drag anchors the window TOP-LEFT (Rust `resize_window_scale_top_left`) and previews with
 *     `engine.setRenderScale` at 1 % granularity, 0.20–2.00;
 *   - double-click resets to 100 %.
 *
 * Pure helpers (`computeGripPosition`, `scaleFromDrag`, `gripShouldShow`, `baseSumForLayout`)
 * have no DOM/Tauri dependency so `scripts/test-local-scale-grip.mjs` can load them in plain Node.
 * `attachScaleGrip` owns the DOM and its listeners; the one wiring call lives in `main.ts`.
 */

export const SCALE_GRIP = {
  hitPx: 24,
  marginPx: 8,
  fadeMs: 600,
  minScale: 0.2,
  maxScale: 2.0,
  step: 0.01,
  commitDelayMs: 220,
} as const;

/** Base window width+height per layout (Rust `base_dimensions`); dragging 1 px = 1/baseSum scale. */
export function baseSumForLayout(layout: string | undefined | null): number {
  switch (layout) {
    case '98':
      return 480 + 450;
    case '108':
      return 540 + 456;
    default:
      return 420 + 440;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export interface GripBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface GripPoint {
  left: number;
  top: number;
}

/**
 * `keyboard.right + 8`, `keyboard.bottom + 8`, then clamped so the whole 24×24 hit area stays
 * inside the window with an 8 px margin on every edge.
 */
export function computeGripPosition(
  bounds: Pick<GripBounds, 'right' | 'bottom'>,
  winW: number,
  winH: number,
  hitPx = SCALE_GRIP.hitPx,
  marginPx = SCALE_GRIP.marginPx,
): GripPoint {
  const maxLeft = Math.max(marginPx, winW - marginPx - hitPx);
  const maxTop = Math.max(marginPx, winH - marginPx - hitPx);
  return {
    left: clamp(bounds.right + marginPx, marginPx, maxLeft),
    top: clamp(bounds.bottom + marginPx, marginPx, maxTop),
  };
}

/** 1 % granularity, clamped to 0.20–2.00. `dx + dy` doubles the diagonal feel of the drag. */
export function scaleFromDrag(
  startScale: number,
  dx: number,
  dy: number,
  baseSum: number,
): number {
  const raw = startScale + (dx + dy) / Math.max(1, baseSum);
  const stepped = Math.round(raw / SCALE_GRIP.step) * SCALE_GRIP.step;
  return clamp(Number(stepped.toFixed(2)), SCALE_GRIP.minScale, SCALE_GRIP.maxScale);
}

export interface GripShowState {
  hovered: boolean;
  dragging: boolean;
  clickThroughLocked: boolean;
  dragInFlight: boolean;
  nativeDragActive: boolean;
  peekEdge: boolean;
  fishing: boolean;
  cafe: boolean;
  piano: boolean;
  treat: boolean;
  tailPicker: boolean;
  privacy: boolean;
  contextMenu: boolean;
}

/**
 * Dragging always wins (the pointer may leave the window mid-drag); otherwise the grip needs a
 * hover and every exclusive mode clear.
 */
export function gripShouldShow(state: GripShowState): boolean {
  if (state.dragging) return true;
  if (!state.hovered) return false;
  return !(
    state.clickThroughLocked ||
    state.dragInFlight ||
    state.nativeDragActive ||
    state.peekEdge ||
    state.fishing ||
    state.cafe ||
    state.piano ||
    state.treat ||
    state.tailPicker ||
    state.privacy ||
    state.contextMenu
  );
}

let draggingFlag = false;

/** `main.ts`'s canvas mousedown checks this first so the grip never leaks a tap/drag to the pet. */
export function isScaleGripDragging(): boolean {
  return draggingFlag;
}

export interface ScaleGripOptions {
  /** Current keyboard projection in CSS px, or null while the engine has no usable canvas. */
  getBounds: () => GripBounds | null;
  getScale: () => number;
  getBaseSum: () => number;
  /** Every exclusive mode except hover (which this module owns). */
  canShow: () => boolean;
  /** Live preview while dragging — same call the settings slider uses. */
  preview: (scale: number) => void;
  /** Persist + native resize once the drag/double-click settles. */
  commit: (scale: number) => void;
  /**
   * Pet-stage-normalized grip box for the native click-through hit test (same units as the agent
   * pill stack). Without it the window is click-through just outside the keyboard and the grip
   * would never receive `pointerdown`.
   */
  reportHitRect?: (rect: [number, number, number, number] | null) => void;
}

export interface ScaleGripHandle {
  dispose: () => void;
  /** Recompute position immediately (window resize / engine swap). */
  refresh: () => void;
}

export function attachScaleGrip(options: ScaleGripOptions): ScaleGripHandle {
  const root = document.createElement('div');
  root.className = 'local-scale-grip';
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-label', 'Scale');
  root.setAttribute('aria-valuemin', String(Math.round(SCALE_GRIP.minScale * 100)));
  root.setAttribute('aria-valuemax', String(Math.round(SCALE_GRIP.maxScale * 100)));

  const icon = document.createElement('span');
  icon.className = 'local-scale-grip-icon';
  const label = document.createElement('span');
  label.className = 'local-scale-grip-label';
  root.append(icon, label);
  document.body.appendChild(root);

  let hovered = false;
  let dragging = false;
  let activePointer: number | null = null;
  let startScale = 1;
  let startX = 0;
  let startY = 0;
  let lastScale = 1;
  let hideTimer: number | null = null;
  let commitTimer: number | null = null;
  let pendingCommit: number | null = null;
  let lastReported: [number, number, number, number] | null | undefined = undefined;

  /**
   * The window is click-through everywhere the cat isn't. The grip lives just outside the
   * keyboard, so it must claim its own 24×24 box (in `#pet-stage` fractions, the same frame the
   * agent pills use) or the very first `pointerdown` would fall through to the desktop.
   */
  const pushHitRect = (point: GripPoint, claimable: boolean): void => {
    const report = options.reportHitRect;
    if (!report) return;
    let rect: [number, number, number, number] | null = null;
    if (claimable) {
      const stage = document.getElementById('pet-stage');
      const frame = stage?.getBoundingClientRect();
      if (frame && frame.width > 0 && frame.height > 0) {
        rect = [
          (point.left - frame.left) / frame.width,
          (point.top - frame.top) / frame.height,
          SCALE_GRIP.hitPx / frame.width,
          SCALE_GRIP.hitPx / frame.height,
        ];
      }
    }
    const same =
      lastReported === rect ||
      (Array.isArray(rect) &&
        Array.isArray(lastReported) &&
        rect.every((value, index) => Math.abs(value - (lastReported as number[])[index]) < 0.001));
    if (same) return;
    lastReported = rect;
    report(rect);
  };

  const percentText = (scale: number): string => `${Math.round(scale * 100)}%`;

  const readBounds = (): GripBounds | null => {
    let bounds: GripBounds | null = null;
    try {
      bounds = options.getBounds();
    } catch {
      return null;
    }
    if (!bounds || !(bounds.width > 4) || !(bounds.height > 4)) return null;
    return bounds;
  };

  const position = (): GripPoint | null => {
    const bounds = readBounds();
    if (!bounds) return null;
    const point = computeGripPosition(bounds, window.innerWidth, window.innerHeight);
    root.style.left = `${point.left}px`;
    root.style.top = `${point.top}px`;
    return point;
  };

  const syncLabel = (): void => {
    const scale = Number.isFinite(options.getScale()) ? options.getScale() : 1;
    label.textContent = percentText(scale);
    root.setAttribute('aria-valuenow', String(Math.round(scale * 100)));
  };

  const applyVisible = (visible: boolean): void => {
    root.classList.toggle('is-visible', visible);
  };

  const refresh = (): void => {
    const point = position();
    if (!point) {
      applyVisible(false);
      pushHitRect({ left: 0, top: 0 }, false);
      return;
    }
    let blocked = false;
    try {
      blocked = !options.canShow();
    } catch {
      blocked = true;
    }
    const state: GripShowState = {
      hovered,
      dragging,
      clickThroughLocked: false,
      dragInFlight: false,
      nativeDragActive: false,
      peekEdge: false,
      fishing: false,
      cafe: false,
      piano: false,
      treat: false,
      tailPicker: false,
      privacy: false,
      contextMenu: false,
    };
    // `blocked` already collapses every exclusive mode; keep `gripShouldShow` the single truth for
    // hover/drag while letting the host veto the whole thing.
    const show = blocked ? dragging : gripShouldShow(state);
    applyVisible(show);
    if (show) syncLabel();
    // Claim the box whenever the grip *could* appear, so the click-through window lets the first
    // hover land on it; release it the moment an exclusive mode makes the grip unavailable.
    pushHitRect(point, !blocked || dragging);
  };

  const clearHideTimer = (): void => {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const scheduleHide = (): void => {
    clearHideTimer();
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (dragging || hovered) return;
      refresh();
    }, SCALE_GRIP.fadeMs);
  };

  const cancelPendingCommit = (): void => {
    if (commitTimer !== null) {
      window.clearTimeout(commitTimer);
      commitTimer = null;
    }
    pendingCommit = null;
  };

  const scheduleCommit = (scale: number, delay: number = SCALE_GRIP.commitDelayMs): void => {
    pendingCommit = scale;
    if (commitTimer !== null) window.clearTimeout(commitTimer);
    commitTimer = window.setTimeout(() => {
      commitTimer = null;
      const next = pendingCommit;
      pendingCommit = null;
      if (next !== null) options.commit(next);
    }, delay);
  };

  const enterHover = (): void => {
    if (hovered) return;
    hovered = true;
    clearHideTimer();
    refresh();
  };

  const leaveHover = (): void => {
    if (dragging || !hovered) return;
    hovered = false;
    scheduleHide();
  };

  const onPointerMove = (): void => {
    if (dragging) return;
    enterHover();
    // The keyboard projection can shift with window size / cat animation; keep the handle glued.
    refresh();
  };

  const onPointerLeave = (): void => {
    leaveHover();
  };

  const onWindowBlur = (): void => {
    if (dragging) return;
    hovered = false;
    refresh();
  };

  const onWindowResize = (): void => {
    if (hovered || dragging) refresh();
  };

  const onContextMenu = (): void => {
    // The right-click menu (side window or inline fallback) hides the grip immediately.
    hovered = false;
    if (!dragging) refresh();
  };

  const onGripPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (dragging) return;
    dragging = true;
    draggingFlag = true;
    activePointer = e.pointerId;
    startScale = Number.isFinite(options.getScale()) ? options.getScale() : 1;
    startX = e.clientX;
    startY = e.clientY;
    lastScale = startScale;
    clearHideTimer();
    cancelPendingCommit();
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture is best-effort (e.g. synthetic events in tests).
    }
    refresh();
  };

  const onGripPointerMove = (e: PointerEvent): void => {
    if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
    e.preventDefault();
    e.stopPropagation();
    const next = scaleFromDrag(startScale, e.clientX - startX, e.clientY - startY, options.getBaseSum());
    if (next === lastScale) return;
    lastScale = next;
    options.preview(next);
    label.textContent = percentText(next);
    root.setAttribute('aria-valuenow', String(Math.round(next * 100)));
    position();
  };

  const finishDrag = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    draggingFlag = false;
    const pointerId = activePointer;
    activePointer = null;
    if (pointerId !== null) {
      try {
        root.releasePointerCapture(pointerId);
      } catch {
        // Already released / never captured.
      }
    }
    const insideWindow =
      e.clientX >= 0 &&
      e.clientY >= 0 &&
      e.clientX <= window.innerWidth &&
      e.clientY <= window.innerHeight;
    hovered = insideWindow;
    refresh();
    if (!insideWindow) scheduleHide();
    scheduleCommit(lastScale);
  };

  const onGripDoubleClick = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    cancelPendingCommit();
    lastScale = 1;
    options.preview(1);
    label.textContent = percentText(1);
    root.setAttribute('aria-valuenow', '100');
    scheduleCommit(1, 0);
  };

  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  document.documentElement.addEventListener('mouseleave', onPointerLeave);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('contextmenu', onContextMenu, true);
  root.addEventListener('pointerdown', onGripPointerDown);
  root.addEventListener('pointermove', onGripPointerMove);
  root.addEventListener('pointerup', finishDrag);
  root.addEventListener('pointercancel', finishDrag);
  root.addEventListener('dblclick', onGripDoubleClick);

  // The engine can appear after `attachScaleGrip` and modes toggle without any pointer event; a
  // 1 s heartbeat keeps the click-through claim and the position from going stale. `refresh`
  // dedupes the IPC report, so an untouched grip sends nothing.
  const heartbeat = window.setInterval(refresh, 1000);

  refresh();

  return {
    refresh,
    dispose: () => {
      window.clearInterval(heartbeat);
      cancelPendingCommit();
      clearHideTimer();
      window.removeEventListener('pointermove', onPointerMove, { capture: true });
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      document.documentElement.removeEventListener('mouseleave', onPointerLeave);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('contextmenu', onContextMenu, true);
      root.remove();
      dragging = false;
      draggingFlag = false;
      hovered = false;
    },
  };
}
