/**
 * The hover scale grip: a small glass handle pinned to the keyboard's bottom-right corner that
 * resizes the pet by dragging. v2 (plan-29, owner 2026-12-18):
 *
 *   - 24×24 CSS px hit area (fixed px — it must NOT shrink with `scale`), ~14 px resize glyph;
 *   - shown only while the pointer is inside the pet window and no exclusive mode is active,
 *     fading out 600 ms after the pointer leaves; hidden during window drags / Edge-Peek /
 *     fishing / cafe / piano / treat / tail picker / privacy / context menu / click-through lock;
 *   - drag previews the REAL native window (top-left anchored) through an rAF latest-wins queue:
 *     one IPC in flight, only the newest scale kept in between — never a backlog;
 *   - release awaits the final preview, then commits once through `applySettingsPatch`
 *     (the same update_settings chain as the settings slider, only with the top-left anchor);
 *   - pointercancel / lostpointercapture / blur / Esc restore the drag's start scale via the same
 *     preview path, without writing settings; a plain click (no scale change) writes nothing;
 *   - double-click previews 100 % and commits once;
 *   - macOS only: other platforms leave the grip hidden until an equivalent native path exists.
 *
 * Pure helpers have no DOM/Tauri dependency so `scripts/test-local-scale-grip.mjs` can load them in
 * plain Node: `computeGripPosition`, `scaleFromDrag`, `gripShouldShow`, `createLatestPreviewQueue`,
 * `createGripSession`, `baseSizeForLayout`.
 */

export const SCALE_GRIP = {
  hitPx: 24,
  marginPx: 8,
  fadeMs: 600,
  minScale: 0.2,
  maxScale: 2.0,
  step: 0.01,
} as const;

/** Base window width/height per layout (Rust `base_dimensions`). */
export function baseSizeForLayout(layout: string | undefined | null): { width: number; height: number } {
  switch (layout) {
    case '98':
      return { width: 480, height: 450 };
    case '108':
      return { width: 540, height: 456 };
    default:
      return { width: 420, height: 440 };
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

/**
 * Pointer travel → scale. `(dx·baseW + dy·baseH) / (baseW² + baseH²)` is the pointer's projection
 * on the window diagonal, so a horizontal-only drag no longer claims 1:1 on both axes. Result is
 * 1 % stepped and clamped to 0.20–2.00; `window_dimensions`' own minimum stays a display rule,
 * never a rewritten scale.
 */
export function scaleFromDrag(
  startScale: number,
  dx: number,
  dy: number,
  baseW: number,
  baseH: number,
): number {
  const denom = Math.max(1, baseW * baseW + baseH * baseH);
  const raw = startScale + (dx * baseW + dy * baseH) / denom;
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
 * Visibility rule (v2): an exclusive mode always wins — during a drag it cancels the session in
 * `attachScaleGrip`, so `dragging` must NOT override blockers. Visible = (hovered or dragging)
 * and every blocker clear.
 */
export function gripShouldShow(state: GripShowState): boolean {
  if (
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
  ) {
    return false;
  }
  return state.hovered || state.dragging;
}

let draggingFlag = false;

/** `main.ts`'s canvas mousedown checks this first so the grip never leaks a tap/drag to the pet. */
export function isScaleGripDragging(): boolean {
  return draggingFlag;
}

export interface PreviewQueue {
  /** Queue the newest scale; at most one send is in flight and only the latest is kept. */
  push: (scale: number) => void;
  /**
   * Await in-flight work, then send `scale` and await it (drop any older pending value).
   * `finalize` closes a preview-only session (cancel / click rollback) in the native layer.
   */
  settle: (scale: number, finalize?: boolean) => Promise<void>;
  hasPending: () => boolean;
  hasInFlight: () => boolean;
  dispose: () => void;
}

/**
 * rAF-throttled latest-wins preview queue. `schedule` is injectable so tests can drive frames
 * deterministically; production passes `requestAnimationFrame`.
 */
export function createLatestPreviewQueue(
  send: (scale: number, finalize?: boolean) => Promise<void>,
  schedule: (cb: () => void) => void = defaultSchedule,
): PreviewQueue {
  let latest: { scale: number; finalize: boolean } | null = null;
  let inFlight: Promise<void> | null = null;
  let scheduled = false;
  let settling = false;
  let disposed = false;

  const flush = (): void => {
    scheduled = false;
    if (disposed || inFlight !== null || latest === null) return;
    const value = latest;
    latest = null;
    inFlight = Promise.resolve(send(value.scale, value.finalize))
      .catch(() => {})
      .finally(() => {
        inFlight = null;
        if (!disposed && !settling && latest !== null && !scheduled) {
          scheduled = true;
          schedule(flush);
        }
      });
  };

  return {
    push(scale) {
      latest = { scale, finalize: false };
      if (!scheduled && inFlight === null) {
        scheduled = true;
        schedule(flush);
      }
    },
    async settle(scale, finalize = false) {
      settling = true;
      latest = { scale, finalize };
      try {
        while (inFlight !== null) {
          const current = inFlight;
          await current;
        }
        scheduled = false;
        const value = latest;
        latest = null;
        if (value !== null && !disposed) {
          await Promise.resolve(send(value.scale, value.finalize)).catch(() => {});
        }
      } finally {
        settling = false;
      }
    },
    hasPending: () => latest !== null,
    hasInFlight: () => inFlight !== null,
    dispose() {
      disposed = true;
      latest = null;
    },
  };
}

function defaultSchedule(cb: () => void): void {
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  if (typeof raf === 'function') raf(cb);
  else setTimeout(cb, 16);
}

export interface GripSessionHost {
  canShow: () => boolean;
  getScale: () => number;
  getBaseSize: () => { width: number; height: number };
  preview: (scale: number, finalize?: boolean) => Promise<void>;
  commit: (scale: number) => Promise<void>;
  setSliderDragging: (active: boolean) => void;
  schedule?: (cb: () => void) => void;
  onScale?: (scale: number) => void;
  onActive?: (active: boolean) => void;
}

export interface GripSession {
  /** Pointerdown after the `canShow` re-check; false means "do not start". */
  start: () => boolean;
  /** Pointer travel since the session start; returns the session's current scale. */
  move: (dx: number, dy: number) => number | null;
  /** Pointerup: restore-or-commit once, after the final preview settles. */
  finish: () => Promise<void>;
  /** Cancel: restore the start scale through the preview path, never commit. */
  cancel: () => Promise<void>;
  active: () => boolean;
  scale: () => number | null;
  startScale: () => number | null;
  dispose: () => void;
}

/**
 * One drag session, independent of the DOM. `finish` and `cancel` are idempotent and keep the
 * preview queue's single-flight guarantee: `finish` awaits the in-flight preview, sends the final
 * scale, and only then commits.
 */
export function createGripSession(host: GripSessionHost): GripSession {
  const queue = createLatestPreviewQueue(host.preview, host.schedule ?? defaultSchedule);
  let active = false;
  let dirty = false;
  let startValue = 1;
  let lastValue = 1;

  return {
    start() {
      if (active) return false;
      if (!host.canShow()) return false;
      active = true;
      dirty = false;
      startValue = Number.isFinite(host.getScale()) ? host.getScale() : 1;
      lastValue = startValue;
      host.setSliderDragging(true);
      host.onActive?.(true);
      host.onScale?.(lastValue);
      return true;
    },
    move(dx, dy) {
      if (!active) return null;
      const { width, height } = host.getBaseSize();
      dirty = true;
      lastValue = scaleFromDrag(startValue, dx, dy, width, height);
      host.onScale?.(lastValue);
      queue.push(lastValue);
      return lastValue;
    },
    async finish() {
      if (!active) return;
      active = false;
      const changed = Math.abs(lastValue - startValue) > 1e-9;
      try {
        if (changed) {
          await queue.settle(lastValue);
          await host.commit(lastValue);
        } else if (dirty) {
          // Tapped and dragged but came back to the start: close the preview session.
          await queue.settle(startValue, true);
        }
      } finally {
        host.setSliderDragging(false);
        host.onActive?.(false);
      }
    },
    async cancel() {
      if (!active) return;
      active = false;
      try {
        if (dirty) await queue.settle(startValue, true);
      } finally {
        host.setSliderDragging(false);
        host.onActive?.(false);
      }
    },
    active: () => active,
    scale: () => (active ? lastValue : null),
    startScale: () => (active ? startValue : null),
    dispose() {
      active = false;
      queue.dispose();
    },
  };
}

export interface ScaleGripOptions {
  /** macOS only (plan-29 P0). False = no DOM, no listeners, no hit rect. */
  enabled: boolean;
  /** Current keyboard projection in CSS px, or null while the engine has no usable canvas. */
  getBounds: () => GripBounds | null;
  getScale: () => number;
  getBaseSize: () => { width: number; height: number };
  /** Every exclusive mode except hover (which this module owns). */
  canShow: () => boolean;
  /** Real-window preview with the top-left anchor; no settings writes. */
  preview: (scale: number, finalize?: boolean) => Promise<void>;
  /** The normal settings commit (applySettingsPatch + update_settings) with the top-left anchor. */
  commit: (scale: number) => Promise<void>;
  /** Keeps `syncMenuUI` from writing the old scale back during the drag. */
  setSliderDragging: (active: boolean) => void;
  /** Pet-stage-normalized grip box for the native click-through hit test. */
  reportHitRect?: (rect: [number, number, number, number] | null) => void;
}

export interface ScaleGripHandle {
  dispose: () => void;
  /** Recompute position immediately (window resize / engine swap). */
  refresh: () => void;
}

const NOOP_HANDLE: ScaleGripHandle = { refresh: () => {}, dispose: () => {} };

export function attachScaleGrip(options: ScaleGripOptions): ScaleGripHandle {
  // Windows/Linux: no equivalent native path yet, so the grip must not exist at all (no DOM, no
  // hit rect, no listeners).
  if (!options.enabled) return NOOP_HANDLE;
  if (typeof document === 'undefined') return NOOP_HANDLE;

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
  /** Opacity-visible: true from hover until the 600 ms fade ends (or during a drag). */
  let shown = false;
  let activePointer: number | null = null;
  let startX = 0;
  let startY = 0;
  let hideTimer: number | null = null;
  let heartbeat: number | null = null;
  let lastReported: [number, number, number, number] | null | undefined = undefined;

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

  const pushHitRect = (point: GripPoint | null, claim: boolean): void => {
    const report = options.reportHitRect;
    if (!report) return;
    let rect: [number, number, number, number] | null = null;
    if (point && claim) {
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

  const syncLabel = (scale?: number): void => {
    const raw = scale ?? session.scale() ?? options.getScale();
    const value = Number.isFinite(raw) ? raw : 1;
    label.textContent = percentText(value);
    root.setAttribute('aria-valuenow', String(Math.round(value * 100)));
  };

  const applyVisible = (visible: boolean): void => {
    root.classList.toggle('is-visible', visible);
  };

  let refreshScheduled = false;
  const refresh = (): void => {
    const point = position();
    const canShow = safeCanShow();
    if (!canShow && session.active()) {
      void session.cancel().then(() => scheduleRefresh());
    }
    const visible = canShow && (shown || session.active());
    applyVisible(visible);
    if (visible) syncLabel();
    pushHitRect(point, visible);
  };

  /** Position must be read after the native resize lands, i.e. on the next frame. */
  const scheduleRefresh = (): void => {
    if (refreshScheduled) return;
    refreshScheduled = true;
    defaultSchedule(() => {
      refreshScheduled = false;
      refresh();
    });
  };

  const safeCanShow = (): boolean => {
    try {
      return options.canShow();
    } catch {
      return false;
    }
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
      if (draggingFlag || session.active()) return;
      hovered = false;
      shown = false;
      refresh();
    }, SCALE_GRIP.fadeMs);
  };

  const session = createGripSession({
    canShow: safeCanShow,
    getScale: options.getScale,
    getBaseSize: options.getBaseSize,
    preview: options.preview,
    commit: options.commit,
    setSliderDragging: options.setSliderDragging,
    onScale: (scale) => {
      syncLabel(scale);
      // The native resize changes the keyboard projection; re-read it on the next frame.
      scheduleRefresh();
    },
    onActive: (active) => {
      draggingFlag = active;
      if (active) {
        shown = true;
        hovered = true;
        clearHideTimer();
      }
      refresh();
    },
  });

  const enterHover = (): void => {
    if (hovered) return;
    hovered = true;
    shown = true;
    clearHideTimer();
    refresh();
  };

  const leaveHover = (): void => {
    if (draggingFlag) return;
    hovered = false;
    scheduleHide();
  };

  const onPointerMove = (): void => {
    if (draggingFlag) return;
    enterHover();
    refresh();
  };

  const onPointerLeave = (): void => {
    leaveHover();
  };

  const onWindowBlur = (): void => {
    cancelAndHide();
  };

  const onWindowResize = (): void => {
    if (hovered || draggingFlag) scheduleRefresh();
  };

  const onContextMenu = (): void => {
    // Right-click never starts a drag, and an in-flight drag is cancelled.
    hovered = false;
    void session.cancel().then(() => {
      shown = false;
      refresh();
    });
  };

  const cancelAndHide = (): void => {
    void session.cancel().then(() => {
      hovered = false;
      shown = false;
      clearHideTimer();
      refresh();
    });
  };

  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!session.active()) return;
    e.preventDefault();
    e.stopPropagation();
    cancelAndHide();
  };

  const onGripPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return; // right/middle click never resizes
    if (!safeCanShow()) return; // re-check the modes at press time
    e.preventDefault();
    e.stopPropagation();
    if (!session.start()) return;
    activePointer = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      // Best-effort (synthetic events may not support capture).
    }
  };

  const onGripPointerMove = (e: PointerEvent): void => {
    if (!session.active() || (activePointer !== null && e.pointerId !== activePointer)) return;
    e.preventDefault();
    e.stopPropagation();
    session.move(e.clientX - startX, e.clientY - startY);
  };

  const endPointer = (e: PointerEvent): void => {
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
    shown = insideWindow;
    if (!insideWindow) scheduleHide();
  };

  const onGripPointerUp = (e: PointerEvent): void => {
    if (!session.active()) return;
    endPointer(e);
    void session.finish().then(() => scheduleRefresh());
  };

  const onGripPointerCancel = (e: PointerEvent): void => {
    endPointer(e);
    cancelAndHide();
  };

  const onLostPointerCapture = (): void => {
    // `pointerup`/`pointercancel` release the capture themselves after the session has ended;
    // only a genuinely lost capture while still dragging is a cancel.
    if (!session.active()) return;
    cancelAndHide();
  };

  const onGripDoubleClick = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (session.active()) return;
    void (async () => {
      await options.preview(1);
      await options.commit(1);
      options.setSliderDragging(false);
      syncLabel(1);
      scheduleRefresh();
    })();
  };

  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  document.documentElement.addEventListener('mouseleave', onPointerLeave);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onEscape, true);
  root.addEventListener('pointerdown', onGripPointerDown);
  root.addEventListener('pointermove', onGripPointerMove);
  root.addEventListener('pointerup', onGripPointerUp);
  root.addEventListener('pointercancel', onGripPointerCancel);
  root.addEventListener('lostpointercapture', onLostPointerCapture);
  root.addEventListener('dblclick', onGripDoubleClick);

  // The engine can appear after attach and modes toggle without a pointer event; a 1 s heartbeat
  // keeps the projection and the click-through claim current. It never rewrites the label from
  // settings while a drag session is active (`syncLabel` reads the session first).
  heartbeat = window.setInterval(() => refresh(), 1000);

  refresh();

  return {
    refresh,
    dispose: () => {
      if (heartbeat !== null) window.clearInterval(heartbeat);
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      window.removeEventListener('pointermove', onPointerMove, { capture: true });
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      document.documentElement.removeEventListener('mouseleave', onPointerLeave);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', onEscape, true);
      session.dispose();
      draggingFlag = false;
      options.setSliderDragging(false);
      pushHitRect(null, false);
      root.remove();
    },
  };
}
