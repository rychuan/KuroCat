export const SCALE_GRIP = { minHitHeightPx: 14, minScale: 0.2, maxScale: 2.0, step: 0.01 } as const;

export const baseSizeForLayout = (layout: string | undefined | null): { width: number; height: number } =>
  layout === '98' ? { width: 480, height: 450 } : layout === '108' ? { width: 540, height: 456 } : { width: 420, height: 440 };

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export interface GripBounds { left: number; top: number; right: number; bottom: number; width: number; height: number; }

export function computeGripRect(bounds: GripBounds, winW: number, winH: number): GripBounds {
  const extra = Math.max(0, SCALE_GRIP.minHitHeightPx - bounds.height);
  const left = clamp(bounds.left, 0, winW), top = clamp(bounds.top, 0, winH);
  const right = clamp(bounds.right, 0, winW), bottom = clamp(bounds.bottom + extra, 0, winH);
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export function scaleFromDrag(startScale: number, dx: number, dy: number, baseW: number, baseH: number): number {
  const raw = startScale + (dx * baseW + dy * baseH) / Math.max(1, baseW * baseW + baseH * baseH);
  return clamp(Number((Math.round(raw / SCALE_GRIP.step) * SCALE_GRIP.step).toFixed(2)), SCALE_GRIP.minScale, SCALE_GRIP.maxScale);
}

let draggingFlag = false;
export const isScaleGripDragging = (): boolean => draggingFlag;

export interface PreviewQueue {
  push: (scale: number) => void;
  settle: (scale: number, finalize?: boolean) => Promise<void>;
  hasPending: () => boolean;
  hasInFlight: () => boolean;
  dispose: () => void;
}

function defaultSchedule(cb: () => void): void {
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  if (typeof raf === 'function') raf(cb);
  else setTimeout(cb, 16);
}

export function createLatestPreviewQueue(
  send: (scale: number, finalize?: boolean) => Promise<void>,
  schedule: (cb: () => void) => void = defaultSchedule,
): PreviewQueue {
  let latest: { scale: number; finalize: boolean } | null = null;
  let inFlight: Promise<void> | null = null, scheduled = false, settling = false, disposed = false;

  const flush = (): void => {
    scheduled = false;
    if (disposed || inFlight !== null || latest === null) return;
    const value = latest; latest = null;
    inFlight = Promise.resolve(send(value.scale, value.finalize)).catch(() => {}).finally(() => {
      inFlight = null;
      if (!disposed && !settling && latest !== null && !scheduled) { scheduled = true; schedule(flush); }
    });
  };

  return {
    push(scale) {
      latest = { scale, finalize: false };
      if (!scheduled && inFlight === null) { scheduled = true; schedule(flush); }
    },
    async settle(scale, finalize = false) {
      settling = true; latest = { scale, finalize };
      try {
        while (inFlight !== null) await inFlight;
        scheduled = false;
        const value = latest; latest = null;
        if (value !== null && !disposed) await Promise.resolve(send(value.scale, value.finalize)).catch(() => {});
      } finally { settling = false; }
    },
    hasPending: () => latest !== null,
    hasInFlight: () => inFlight !== null,
    dispose() { disposed = true; latest = null; },
  };
}

export interface GripSessionHost {
  canShow: () => boolean; getScale: () => number; getBaseSize: () => { width: number; height: number };
  preview: (scale: number, finalize?: boolean) => Promise<void>; commit: (scale: number) => Promise<void>;
  setSliderDragging: (active: boolean) => void; schedule?: (cb: () => void) => void;
  onScale?: (scale: number) => void; onActive?: (active: boolean) => void;
}
export interface GripSession {
  start: () => boolean; move: (dx: number, dy: number) => number | null;
  finish: () => Promise<void>; cancel: () => Promise<void>;
  active: () => boolean; scale: () => number | null; startScale: () => number | null; dispose: () => void;
}

export function createGripSession(host: GripSessionHost): GripSession {
  const queue = createLatestPreviewQueue(host.preview, host.schedule ?? defaultSchedule);
  let active = false, dirty = false, startValue = 1, lastValue = 1;
  const end = (): void => { host.setSliderDragging(false); host.onActive?.(false); };

  return {
    start() {
      if (active || !host.canShow()) return false;
      active = true; dirty = false;
      startValue = Number.isFinite(host.getScale()) ? host.getScale() : 1; lastValue = startValue;
      host.setSliderDragging(true); host.onActive?.(true); host.onScale?.(lastValue);
      return true;
    },
    move(dx, dy) {
      if (!active) return null;
      const { width, height } = host.getBaseSize();
      dirty = true; lastValue = scaleFromDrag(startValue, dx, dy, width, height);
      host.onScale?.(lastValue); queue.push(lastValue);
      return lastValue;
    },
    async finish() {
      if (!active) return;
      active = false;
      try {
        if (Math.abs(lastValue - startValue) > 1e-9) { await queue.settle(lastValue); await host.commit(lastValue); }
        else if (dirty) await queue.settle(startValue, true);
      } finally { end(); }
    },
    async cancel() {
      if (!active) return;
      active = false;
      try { if (dirty) await queue.settle(startValue, true); } finally { end(); }
    },
    active: () => active,
    scale: () => (active ? lastValue : null),
    startScale: () => (active ? startValue : null),
    dispose() { active = false; queue.dispose(); },
  };
}

export interface ScaleGripOptions {
  enabled: boolean; getBounds: () => GripBounds | null; getScale: () => number;
  getBaseSize: () => { width: number; height: number }; canShow: () => boolean;
  preview: (scale: number, finalize?: boolean) => Promise<void>; commit: (scale: number) => Promise<void>;
  setSliderDragging: (active: boolean) => void;
  reportHitRect?: (rect: [number, number, number, number] | null) => void;
  openContextMenu: (clientX: number, clientY: number) => void;
}
export interface ScaleGripHandle { dispose: () => void; refresh: () => void; }
const NOOP_HANDLE: ScaleGripHandle = { refresh: () => {}, dispose: () => {} };

export function attachScaleGrip(options: ScaleGripOptions): ScaleGripHandle {
  if (!options.enabled || typeof document === 'undefined') return NOOP_HANDLE;

  const root = document.createElement('div');
  root.className = 'local-scale-grip';
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-label', 'Scale');
  root.setAttribute('aria-valuemin', String(Math.round(SCALE_GRIP.minScale * 100)));
  root.setAttribute('aria-valuemax', String(Math.round(SCALE_GRIP.maxScale * 100)));
  document.body.appendChild(root);

  let activePointer: number | null = null, startX = 0, startY = 0, refreshScheduled = false;
  let stageObserver: ResizeObserver | null = null;
  let lastReported: [number, number, number, number] | null | undefined = undefined;

  const safeCanShow = (): boolean => { try { return options.canShow(); } catch { return false; } };
  const readBounds = (): GripBounds | null => {
    try {
      const b = options.getBounds();
      return b && Object.values(b).every(Number.isFinite) && b.width > 0 && b.height > 0 ? b : null;
    } catch { return null; }
  };

  const position = (): GripBounds | null => {
    const bounds = readBounds();
    if (!bounds) return null;
    const r = computeGripRect(bounds, window.innerWidth, window.innerHeight);
    if (!(r.width > 0) || !(r.height > 0)) return null;
    root.style.left = `${r.left}px`; root.style.top = `${r.top}px`;
    root.style.width = `${r.width}px`; root.style.height = `${r.height}px`;
    return r;
  };

  const pushHitRect = (claim: boolean): void => {
    const report = options.reportHitRect;
    if (!report) return;
    let rect: [number, number, number, number] | null = null;
    if (claim) {
      const box = root.getBoundingClientRect();
      const frame = document.getElementById('pet-stage')?.getBoundingClientRect();
      if (frame && frame.width > 0 && frame.height > 0 && box.width > 0 && box.height > 0) {
        const left = clamp(box.left, 0, window.innerWidth), top = clamp(box.top, 0, window.innerHeight);
        const right = clamp(box.right, 0, window.innerWidth), bottom = clamp(box.bottom, 0, window.innerHeight);
        if (right > left && bottom > top) rect = [(left - frame.left) / frame.width, (top - frame.top) / frame.height, (right - left) / frame.width, (bottom - top) / frame.height];
      }
    }
    if (lastReported === rect || (Array.isArray(rect) && Array.isArray(lastReported) && rect.every((v, i) => Math.abs(v - lastReported![i]) < 0.001))) return;
    lastReported = rect; report(rect);
  };

  const syncAria = (scale?: number): void => {
    const raw = scale ?? session.scale() ?? options.getScale();
    root.setAttribute('aria-valuenow', String(Math.round((Number.isFinite(raw) ? raw : 1) * 100)));
  };

  const refresh = (): void => {
    const canShow = safeCanShow();
    if (!canShow && session.active()) void session.cancel().then(() => scheduleRefresh());
    const visible = canShow && position() !== null;
    root.classList.toggle('is-visible', visible);
    if (visible) syncAria();
    pushHitRect(visible);
  };

  const scheduleRefresh = (): void => {
    if (refreshScheduled) return;
    refreshScheduled = true;
    defaultSchedule(() => { refreshScheduled = false; refresh(); });
  };

  const session = createGripSession({
    canShow: safeCanShow, getScale: options.getScale, getBaseSize: options.getBaseSize,
    preview: options.preview, commit: options.commit, setSliderDragging: options.setSliderDragging,
    onScale: (scale) => { syncAria(scale); scheduleRefresh(); },
    onActive: (active) => { draggingFlag = active; refresh(); },
  });

  const cancelAndRefresh = (): void => { void session.cancel().then(() => refresh()); };
  const endPointer = (): void => {
    const id = activePointer; activePointer = null;
    if (id !== null) try { root.releasePointerCapture(id); } catch { /* ignore */ }
  };

  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !session.active()) return;
    e.preventDefault(); e.stopPropagation(); cancelAndRefresh();
  };
  const onGripPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !safeCanShow()) return;
    e.preventDefault(); e.stopPropagation();
    if (!session.start()) return;
    activePointer = e.pointerId; startX = e.clientX; startY = e.clientY;
    try { root.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  };
  const onGripPointerMove = (e: PointerEvent): void => {
    if (!session.active() || (activePointer !== null && e.pointerId !== activePointer)) return;
    e.preventDefault(); e.stopPropagation(); session.move(e.clientX - startX, e.clientY - startY);
  };
  const onGripPointerUp = (): void => { if (session.active()) { endPointer(); void session.finish().then(() => scheduleRefresh()); } };
  const onGripPointerCancel = (): void => { endPointer(); cancelAndRefresh(); };
  const onLostPointerCapture = (): void => { if (session.active()) cancelAndRefresh(); };
  const onGripContextMenu = (e: MouseEvent): void => {
    e.preventDefault(); e.stopPropagation();
    if (safeCanShow()) options.openContextMenu(e.clientX, e.clientY);
  };
  const onGripDoubleClick = (e: MouseEvent): void => {
    e.preventDefault(); e.stopPropagation();
    if (session.active()) return;
    void (async () => {
      try { await options.preview(1); await options.commit(1); syncAria(1); }
      catch { syncAria(); }
      finally { options.setSliderDragging(false); scheduleRefresh(); }
    })();
  };

  const winListeners = [
    ['blur', cancelAndRefresh, false],
    ['resize', scheduleRefresh, false],
    ['contextmenu', cancelAndRefresh, true],
    ['keydown', onEscape, true],
  ] as const;
  for (const [ev, fn, cap] of winListeners) window.addEventListener(ev, fn as EventListener, cap);
  root.addEventListener('pointerdown', onGripPointerDown);
  root.addEventListener('pointermove', onGripPointerMove);
  root.addEventListener('pointerup', onGripPointerUp);
  root.addEventListener('pointercancel', onGripPointerCancel);
  root.addEventListener('lostpointercapture', onLostPointerCapture);
  root.addEventListener('contextmenu', onGripContextMenu);
  root.addEventListener('dblclick', onGripDoubleClick);

  const stage = document.getElementById('pet-stage');
  if (stage && typeof ResizeObserver === 'function') {
    stageObserver = new ResizeObserver(() => scheduleRefresh());
    stageObserver.observe(stage);
  }
  const heartbeat = window.setInterval(() => refresh(), 1000);
  refresh();

  return {
    refresh,
    dispose: () => {
      window.clearInterval(heartbeat);
      stageObserver?.disconnect();
      for (const [ev, fn, cap] of winListeners) window.removeEventListener(ev, fn as EventListener, cap);
      session.dispose(); draggingFlag = false; options.setSliderDragging(false); pushHitRect(false); root.remove();
    },
  };
}
