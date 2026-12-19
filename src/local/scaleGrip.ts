/**
 * Persistent green expand icon embedded in the keyboard's bottom-right corner.
 *
 * The fixed 32×32 CSS px hit area straddles the corner and stays claimed whenever no exclusive
 * mode is active, so native click-through never depends on a hover event it cannot receive.
 * Dragging keeps the v2 native top-left preview queue and single settings commit; cancellation
 * restores the start scale without saving. Other platforms do not attach the grip.
 */

export const SCALE_GRIP = {
  hitPx: 32,
  iconPx: 18,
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

export function computeGripPosition(
  bounds: Pick<GripBounds, 'right' | 'bottom'>,
  winW: number,
  winH: number,
  hitPx = SCALE_GRIP.hitPx,
): GripPoint {
  const maxLeft = Math.max(0, winW - hitPx);
  const maxTop = Math.max(0, winH - hitPx);
  return {
    left: clamp(bounds.right - hitPx / 2, 0, maxLeft),
    top: clamp(bounds.bottom - hitPx / 2, 0, maxTop),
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

export function gripShouldShow(state: GripShowState): boolean {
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
  /** False while any exclusive mode owns the pointer. */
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

  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('class', 'local-scale-grip-icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '2');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');
  for (const d of ['M15 3h6v6', 'm21 3-7 7', 'm3 21 7-7', 'M9 21H3v-6']) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    icon.appendChild(path);
  }
  root.append(icon);
  document.body.appendChild(root);

  let activePointer: number | null = null;
  let startX = 0;
  let startY = 0;
  let heartbeat: number | null = null;
  let stageObserver: ResizeObserver | null = null;
  let lastReported: [number, number, number, number] | null | undefined = undefined;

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

  const pushHitRect = (claim: boolean): void => {
    const report = options.reportHitRect;
    if (!report) return;
    let rect: [number, number, number, number] | null = null;
    if (claim) {
      const box = root.getBoundingClientRect();
      const frame = document.getElementById('pet-stage')?.getBoundingClientRect();
      if (frame && frame.width > 0 && frame.height > 0 && box.width > 0 && box.height > 0) {
        const left = clamp(box.left, 0, window.innerWidth);
        const top = clamp(box.top, 0, window.innerHeight);
        const right = clamp(box.right, 0, window.innerWidth);
        const bottom = clamp(box.bottom, 0, window.innerHeight);
        if (right > left && bottom > top) {
          rect = [
            (left - frame.left) / frame.width,
            (top - frame.top) / frame.height,
            (right - left) / frame.width,
            (bottom - top) / frame.height,
          ];
        }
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

  const syncAria = (scale?: number): void => {
    const raw = scale ?? session.scale() ?? options.getScale();
    const value = Number.isFinite(raw) ? raw : 1;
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
    const visible = canShow && point !== null;
    applyVisible(visible);
    if (visible) syncAria();
    pushHitRect(visible);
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

  const session = createGripSession({
    canShow: safeCanShow,
    getScale: options.getScale,
    getBaseSize: options.getBaseSize,
    preview: options.preview,
    commit: options.commit,
    setSliderDragging: options.setSliderDragging,
    onScale: (scale) => {
      syncAria(scale);
      scheduleRefresh();
    },
    onActive: (active) => {
      draggingFlag = active;
      refresh();
    },
  });

  const cancelAndRefresh = (): void => {
    void session.cancel().then(() => refresh());
  };

  const onWindowBlur = (): void => cancelAndRefresh();
  const onWindowResize = (): void => scheduleRefresh();
  const onContextMenu = (): void => cancelAndRefresh();

  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !session.active()) return;
    e.preventDefault();
    e.stopPropagation();
    cancelAndRefresh();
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

  const endPointer = (): void => {
    const pointerId = activePointer;
    activePointer = null;
    if (pointerId !== null) {
      try {
        root.releasePointerCapture(pointerId);
      } catch {
        // Already released / never captured.
      }
    }
  };

  const onGripPointerUp = (): void => {
    if (!session.active()) return;
    endPointer();
    void session.finish().then(() => scheduleRefresh());
  };

  const onGripPointerCancel = (): void => {
    endPointer();
    cancelAndRefresh();
  };

  const onLostPointerCapture = (): void => {
    // `pointerup`/`pointercancel` release the capture themselves after the session has ended;
    // only a genuinely lost capture while still dragging is a cancel.
    if (!session.active()) return;
    cancelAndRefresh();
  };

  const onGripDoubleClick = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (session.active()) return;
    void (async () => {
      await options.preview(1);
      await options.commit(1);
      options.setSliderDragging(false);
      syncAria(1);
      scheduleRefresh();
    })();
  };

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

  const stage = document.getElementById('pet-stage');
  if (stage && typeof ResizeObserver === 'function') {
    stageObserver = new ResizeObserver(() => scheduleRefresh());
    stageObserver.observe(stage);
  }

  heartbeat = window.setInterval(() => refresh(), 1000);

  refresh();

  return {
    refresh,
    dispose: () => {
      if (heartbeat !== null) window.clearInterval(heartbeat);
      stageObserver?.disconnect();
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', onEscape, true);
      session.dispose();
      draggingFlag = false;
      options.setSliderDragging(false);
      pushHitRect(false);
      root.remove();
    },
  };
}
