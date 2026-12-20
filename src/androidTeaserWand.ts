import { getActiveLocale } from './i18n';
import { TeaserWandBT } from './teaserWandBT';
import { createNeutralTeaserWandPose, type TeaserWandPose3D } from './teaserWandPose';
import {
  createDefaultTeaserWandSnapshot,
  type TeaserWandMoodTier,
  type TeaserWandSnapshot,
  type TeaserWandTrajectoryKind,
  type TeaserWandVisualState,
} from './teaserWandTypes';
import { TeaserWandComicVfx } from './teaserWandVfx';

export type { TeaserWandPose3D, TeaserWandSnapshot, TeaserWandVisualState };

export interface AndroidTeaserWandCallbacks {
  onVisualsUpdate: (visuals: TeaserWandVisualState) => void;
  onCatOffsetUpdate?: (dxPx: number, dyPx: number) => void;
  onSnapshotChanged?: (snapshot: TeaserWandSnapshot) => void;
  onExitRequested?: (reason: TeaserWandSnapshot['exitReason'], snapshot: TeaserWandSnapshot) => void;
  onWallBonk?: () => void;
  onCatch?: () => void;
  onPounce?: () => void;
}

const MOOD_BADGE_ZH: Record<TeaserWandMoodTier, string> = {
  calm: '🟢冷静',
  heated: '🟡上头',
  grumpy: '🔴暴躁',
};

const MOOD_BADGE_EN: Record<TeaserWandMoodTier, string> = {
  calm: '🟢Calm',
  heated: '🟡Hyped',
  grumpy: '🔴Grumpy',
};

const TRAJ_ZH: Record<TeaserWandTrajectoryKind, string> = {
  parabola: '抛物线扑',
  curved_arc: '弧线绕扑',
  flat_dash: '贴地冲刺',
  overshoot: '过冲滑刹',
};

const TRAJ_EN: Record<TeaserWandTrajectoryKind, string> = {
  parabola: 'Pounce',
  curved_arc: 'Arc Leap',
  flat_dash: 'Dash',
  overshoot: 'Skid!',
};

const FEATHER_PALETTE = ['#fb923c', '#f43f5e', '#facc15', '#22d3ee'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isZhLocale(): boolean {
  return getActiveLocale().toLowerCase().startsWith('zh');
}

function makeInactiveVisuals(): TeaserWandVisualState {
  return {
    active: false,
    btState: 'watch',
    moodTier: 'calm',
    aloof: false,
    stalkMode: 'crouch_wiggle',
    stalkProgress: 0,
    creepStep: 0,
    maxCreepSteps: 0,
    trajectory: 'parabola',
    pounceProgress: 0,
    facing: 1,
    velX: 0,
    velY: 0,
    isDrifting: false,
    isSkidding: false,
    gazeX: 0,
    gazeYUp: 0,
  };
}

/**
 * Touch-friendly 3D/2D Teaser Wand controller for KuroCat Android WebView.
 * - Lazy-loaded only when activated; releases canvas bitmaps & VFX immediately on stop().
 * - Drives the full desktop `TeaserWandBT` + `TeaserWandComicVfx` + `TeaserWandVisualState`
 *   using direct touch/pointer drags on `#teaser-wand-canvas`.
 * - Strictly phase-accumulated feather & bob oscillators (never `elapsed * dynamicFreq`).
 */
export class AndroidTeaserWandController {
  private readonly canvas: HTMLCanvasElement;
  private readonly hudEl: HTMLElement;
  private readonly callbacks: AndroidTeaserWandCallbacks;
  private readonly vfx = new TeaserWandComicVfx();
  public readonly neutralPose: TeaserWandPose3D = createNeutralTeaserWandPose();

  private ctx: CanvasRenderingContext2D | null = null;
  private bt: TeaserWandBT | null = null;
  private active = false;
  private sleeping = false;
  private disposed = false;
  private hideHud = false;
  private snapshot: TeaserWandSnapshot = createDefaultTeaserWandSnapshot();

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private lastSnapshotEmitMs = 0;
  private lastHudKey = '';

  // Stage CSS dimensions & simulated cat center inside stage
  private stageW = 300;
  private stageH = 300;
  private catCenter = { x: 150, y: 165 };
  private prevCatCenter = { x: 150, y: 165 };
  private lastFacing: -1 | 1 = 1;

  // Touch / pointer wand handle + spring-physics feather tip
  private wandX = 215;
  private wandY = 95;
  private tipX = 215;
  private tipY = 128;
  private tipVx = 0;
  private tipVy = 0;
  private pointerActive = false;
  private activePointerId: number | null = null;
  private hasUserDragged = false;
  private hintAlpha = 1;
  private featherSwayPhase = 0;
  private idleBobPhase = 0;
  private bellRingPhase = 0;
  private bellRingAmp = 0;

  // HUD DOM refs
  private fullCardEl: HTMLDivElement | null = null;
  private miniChipEl: HTMLDivElement | null = null;
  private moodStateEl: HTMLSpanElement | null = null;
  private scoreEl: HTMLSpanElement | null = null;
  private bar1LabelEl: HTMLSpanElement | null = null;
  private bar1FillEl: HTMLDivElement | null = null;
  private angerFillEl: HTMLDivElement | null = null;
  private angerPctEl: HTMLSpanElement | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    hudEl: HTMLElement,
    callbacks: AndroidTeaserWandCallbacks,
  ) {
    this.canvas = canvas;
    this.hudEl = hudEl;
    this.callbacks = callbacks;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSnapshot(): TeaserWandSnapshot {
    return { ...this.snapshot, hideHud: this.hideHud };
  }

  public start(hideHud = false): void {
    if (this.disposed) return;
    if (this.active) {
      this.setHideHud(hideHud);
      return;
    }

    this.active = true;
    this.hideHud = Boolean(hideHud);
    this.snapshot = createDefaultTeaserWandSnapshot();
    this.snapshot.active = true;
    this.snapshot.hideHud = this.hideHud;
    this.hasUserDragged = false;
    this.hintAlpha = 1;
    this.pointerActive = false;
    this.activePointerId = null;
    this.lastFacing = 1;
    this.lastHudKey = '';
    this.featherSwayPhase = 0;
    this.idleBobPhase = 0;
    this.bellRingPhase = 0;
    this.bellRingAmp = 0;

    this.canvas.classList.remove('hidden');
    this.hudEl.classList.remove('hidden');
    this.ctx = this.canvas.getContext('2d');
    this.syncCanvasSize();

    this.catCenter = { x: this.stageW * 0.5, y: this.stageH * 0.56 };
    this.prevCatCenter = { ...this.catCenter };
    this.wandX = this.stageW * 0.72;
    this.wandY = this.stageH * 0.28;
    this.tipX = this.wandX;
    this.tipY = this.wandY + 30;
    this.tipVx = 0;
    this.tipVy = 0;

    const scale = clamp(Math.min(this.stageW, this.stageH) / 320, 0.55, 1.35);
    this.bt = new TeaserWandBT(
      { ...this.catCenter },
      {
        onStateChange: (_prev, next) => {
          if (next !== 'rage_quit') {
            this.syncSnapshotFromBT(true);
          }
        },
        onWatchModeChange: () => {
          this.syncSnapshotFromBT(true);
        },
        onPounceStart: () => {
          this.bellRingAmp = Math.min(1, this.bellRingAmp + 0.65);
          this.callbacks.onPounce?.();
          this.syncSnapshotFromBT(true);
        },
        onCatch: () => {
          this.bellRingAmp = 1;
          this.callbacks.onCatch?.();
          this.syncSnapshotFromBT(true);
        },
        onMiss: (_target, _delta, _dist, bb) => {
          if (bb.state !== 'rage_quit') {
            this.syncSnapshotFromBT(true);
          }
        },
        onWallBonk: () => {
          this.callbacks.onWallBonk?.();
          this.syncSnapshotFromBT(true);
        },
      },
      {
        wiggleTriggerThreshold: 0.11,
        hitRadiusPx: Math.round(52 * scale),
        maxJumpDistRefPx: Math.max(220, Math.round(Math.max(this.stageW, this.stageH) * 0.85)),
        highTargetDeltaY: -Math.round(32 * scale),
        pounceMinSec: 0.52,
        pounceMaxSec: 0.84,
        pounceFloorSec: 0.38,
      },
    );

    this.mountHud();
    this.vfx.mount();
    this.bindPointerEvents();
    this.syncSnapshotFromBT(true);

    this.lastFrameMs = performance.now();
    if (!this.sleeping) {
      this.scheduleNextFrame();
    }
  }

  public stop(reason: TeaserWandSnapshot['exitReason'] = 'manual'): void {
    if (!this.active) return;
    this.active = false;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.unbindPointerEvents();
    this.unmountHud();
    this.vfx.unmount();

    // Release backing bitmap immediately (0 MB RAM when idle)
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.classList.add('hidden');
    this.hudEl.classList.add('hidden');
    this.ctx = null;
    this.bt = null;
    this.pointerActive = false;
    this.activePointerId = null;

    this.snapshot = {
      ...this.snapshot,
      active: false,
      state: reason === 'rage_quit' ? 'rage_quit' : 'watch',
      exitReason: reason,
      hideHud: this.hideHud,
    };

    this.callbacks.onCatOffsetUpdate?.(0, 0);
    this.callbacks.onVisualsUpdate(makeInactiveVisuals());
    this.callbacks.onSnapshotChanged?.(this.getSnapshot());
    if (reason !== 'switch_mode') {
      this.callbacks.onExitRequested?.(reason, this.getSnapshot());
    }
  }

  public setHideHud(hide: boolean): void {
    this.hideHud = Boolean(hide);
    this.snapshot.hideHud = this.hideHud;
    this.applyHudVisibility();
    this.callbacks.onSnapshotChanged?.(this.getSnapshot());
  }

  public setExternalPointer(nx: number, ny: number, pressed: boolean): void {
    if (!this.active) return;
    const clampedX = clamp(Number.isFinite(nx) ? nx : 0.5, 0.04, 0.96);
    const clampedY = clamp(Number.isFinite(ny) ? ny : 0.35, 0.04, 0.92);
    this.wandX = clampedX * this.stageW;
    this.wandY = clampedY * this.stageH;
    this.pointerActive = Boolean(pressed);
    if (pressed) {
      this.hasUserDragged = true;
      this.bellRingAmp = Math.min(1, this.bellRingAmp + 0.16);
    }
  }

  public setDisplaySleeping(sleeping: boolean): void {
    const next = Boolean(sleeping);
    if (this.sleeping === next) return;
    this.sleeping = next;
    if (next) {
      if (this.rafId !== null) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (this.active && this.rafId === null) {
      this.lastFrameMs = performance.now();
      this.scheduleNextFrame();
    }
  }

  public resize(): void {
    if (!this.active) return;
    const prevW = Math.max(1, this.stageW);
    const prevH = Math.max(1, this.stageH);
    this.syncCanvasSize();
    const rx = this.stageW / prevW;
    const ry = this.stageH / prevH;
    this.catCenter.x = clamp(this.catCenter.x * rx, this.stageW * 0.22, this.stageW * 0.78);
    this.catCenter.y = clamp(this.catCenter.y * ry, this.stageH * 0.26, this.stageH * 0.76);
    this.wandX = clamp(this.wandX * rx, 12, Math.max(12, this.stageW - 12));
    this.wandY = clamp(this.wandY * ry, 12, Math.max(12, this.stageH - 12));
  }

  public refreshLocale(): void {
    if (!this.active) return;
    this.lastHudKey = '';
    this.updateHud();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop('switch_mode');
    this.disposed = true;
  }

  // ---- Pointer Events ----

  private readonly onPointerDown = (ev: PointerEvent): void => {
    if (!this.active) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.activePointerId = ev.pointerId;
    this.pointerActive = true;
    this.hasUserDragged = true;
    try {
      this.canvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore capture failures on older WebViews
    }
    this.updateWandFromClient(ev.clientX, ev.clientY);
    this.bellRingAmp = Math.min(1, this.bellRingAmp + 0.42);
  };

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (!this.active) return;
    if (this.activePointerId !== null && ev.pointerId !== this.activePointerId) return;
    if (!this.pointerActive && ev.pointerType === 'touch') return;
    ev.preventDefault();
    this.hasUserDragged = true;
    this.updateWandFromClient(ev.clientX, ev.clientY);
  };

  private readonly onPointerUp = (ev: PointerEvent): void => {
    if (this.activePointerId !== null && ev.pointerId !== this.activePointerId) return;
    this.pointerActive = false;
    this.activePointerId = null;
  };

  private updateWandFromClient(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || this.stageW);
    const h = Math.max(1, rect.height || this.stageH);
    const nx = clamp(clientX - rect.left, 10, w - 10);
    const ny = clamp(clientY - rect.top, 10, h - 10);
    const speed = Math.hypot(nx - this.wandX, ny - this.wandY);
    if (speed > 6) {
      this.bellRingAmp = Math.min(1, this.bellRingAmp + Math.min(0.28, speed * 0.01));
    }
    this.wandX = nx;
    this.wandY = ny;
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
  }

  private unbindPointerEvents(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
  }

  private syncCanvasSize(): { w: number; h: number; dpr: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth || 300));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight || 300));
    this.stageW = w;
    this.stageH = h;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    return { w, h, dpr };
  }

  // ---- Main Simulation & Feather Wand Render Loop ----

  private scheduleNextFrame(): void {
    if (!this.active || this.sleeping) return;
    this.rafId = window.requestAnimationFrame((now) => {
      this.rafId = null;
      this.tickFrame(now);
    });
  }

  private tickFrame(now: number): void {
    if (!this.active || !this.bt || this.sleeping) return;
    const dt = clamp((now - this.lastFrameMs) / 1000, 0.001, 0.05);
    this.lastFrameMs = now;

    // Update feather-wand spring tip (strictly phase-accumulated oscillations)
    this.idleBobPhase = (this.idleBobPhase + dt * 2.4) % (Math.PI * 2);
    const targetTipX = this.wandX + (this.hasUserDragged ? 0 : Math.sin(this.idleBobPhase) * 2.2);
    const targetTipY =
      this.wandY + 26 + (this.hasUserDragged ? 0 : Math.cos(this.idleBobPhase * 0.7) * 1.8);

    const kSpring = 115;
    const damping = 12.5;
    const ax = (targetTipX - this.tipX) * kSpring - this.tipVx * damping;
    const ay = (targetTipY - this.tipY) * kSpring - this.tipVy * damping + 16;
    this.tipVx += ax * dt;
    this.tipVy += ay * dt;
    this.tipX += this.tipVx * dt;
    this.tipY += this.tipVy * dt;

    const tipSpeed = Math.hypot(this.tipVx, this.tipVy);
    const swayFreq = 3.2 + Math.min(10, tipSpeed * 0.018);
    this.featherSwayPhase = (this.featherSwayPhase + dt * swayFreq) % (Math.PI * 2);
    this.bellRingPhase = (this.bellRingPhase + dt * 22.0) % (Math.PI * 2);
    this.bellRingAmp = Math.max(0, this.bellRingAmp - dt * 1.9);

    if (this.hasUserDragged && this.hintAlpha > 0) {
      this.hintAlpha = Math.max(0, this.hintAlpha - dt * 3.5);
    }

    // Feed feather tip coords into TeaserWandBT
    const bounds = {
      minX: this.stageW * 0.22,
      maxX: this.stageW * 0.78,
      minY: this.stageH * 0.28,
      maxY: this.stageH * 0.76,
    };

    const out = this.bt.tick(
      { x: this.tipX, y: this.tipY },
      { ...this.catCenter },
      dt,
      bounds,
    );

    if (out.shouldExitRageQuit) {
      this.stop('rage_quit');
      return;
    }

    if (out.desiredCatCenter) {
      this.catCenter.x = clamp(out.desiredCatCenter.x, bounds.minX, bounds.maxX);
      this.catCenter.y = clamp(out.desiredCatCenter.y, bounds.minY, bounds.maxY);
    } else if (this.bt.bb.state === 'watch') {
      // Gently drift cat back toward stage center when resting in watch
      const homeX = this.stageW * 0.5;
      const homeY = this.stageH * 0.56;
      const blend = 1 - Math.exp(-dt * 2.2);
      this.catCenter.x += (homeX - this.catCenter.x) * blend;
      this.catCenter.y += (homeY - this.catCenter.y) * blend;
    }

    const bb = this.bt.bb;
    const isAloof = bb.state === 'watch' && bb.watchMode === 'aloof';
    const rawGx = clamp((this.tipX - this.catCenter.x) / Math.max(95, this.stageW * 0.42), -1, 1);
    const rawGyUp = clamp((this.catCenter.y - this.tipY) / Math.max(85, this.stageH * 0.38), -1, 1);
    let gazeX = rawGx;
    let gazeYUp = rawGyUp;
    if (isAloof) {
      gazeX =
        Math.abs(rawGx) < 0.22
          ? rawGx >= 0
            ? -0.92
            : 0.92
          : clamp(-rawGx * 1.15, -1, 1);
      gazeYUp = clamp(-rawGyUp * 0.75, -0.75, 0.75);
    }

    const instVx = (this.catCenter.x - this.prevCatCenter.x) / dt;
    const instVy = (this.catCenter.y - this.prevCatCenter.y) / dt;
    this.prevCatCenter.x = this.catCenter.x;
    this.prevCatCenter.y = this.catCenter.y;

    const refSpeed = Math.max(260, Math.hypot(this.stageW, this.stageH) * 0.85);
    const velX = clamp(instVx / refSpeed, -1, 1);
    const velY = clamp(instVy / refSpeed, -1, 1);

    if (bb.state === 'pounce' || bb.state === 'chase') {
      if (Math.abs(instVx) > 28) {
        this.lastFacing = instVx >= 0 ? 1 : -1;
      }
    } else if (Math.abs(this.tipX - this.catCenter.x) > 12) {
      this.lastFacing = this.tipX >= this.catCenter.x ? 1 : -1;
    }

    const pounceProgress =
      bb.state === 'pounce'
        ? clamp(bb.pounceElapsed / Math.max(0.05, bb.pounceDuration), 0, 1)
        : 0;
    const isSkidding =
      bb.state === 'pounce' && bb.trajectory === 'overshoot' && pounceProgress > 0.58;

    let isDrifting = false;
    if (bb.state === 'chase') {
      const spd = Math.hypot(instVx, instVy);
      const toCx = this.tipX - this.catCenter.x;
      const toCy = this.tipY - this.catCenter.y;
      const toD = Math.hypot(toCx, toCy);
      if (spd > 120 && toD > 18) {
        const cosAng = (instVx * toCx + instVy * toCy) / (spd * toD);
        isDrifting = cosAng < 0.35;
      }
    }

    const visuals: TeaserWandVisualState = {
      active: true,
      btState: bb.state,
      moodTier: bb.moodTier,
      aloof: isAloof,
      stalkMode: bb.stalkMode,
      stalkProgress: bb.stalkProgress,
      creepStep: bb.creepStep,
      maxCreepSteps: bb.maxCreepSteps,
      trajectory: bb.trajectory,
      pounceProgress,
      facing: this.lastFacing,
      velX,
      velY,
      isDrifting,
      isSkidding,
      gazeX,
      gazeYUp,
    };

    // Subtle bounded leap offset on the stage canvas so pounces feel physical without clipping
    const maxShiftX = this.stageW * 0.22;
    const maxShiftY = this.stageH * 0.16;
    const shiftX = clamp((this.catCenter.x - this.stageW * 0.5) * 0.72, -maxShiftX, maxShiftX);
    const shiftY = clamp((this.catCenter.y - this.stageH * 0.56) * 0.65, -maxShiftY, maxShiftY);
    this.callbacks.onCatOffsetUpdate?.(shiftX, shiftY);

    this.vfx.step(visuals, dt);
    this.callbacks.onVisualsUpdate(visuals);
    this.drawFeatherWand();

    if (now - this.lastSnapshotEmitMs >= 140) {
      this.lastSnapshotEmitMs = now;
      this.syncSnapshotFromBT(false);
    }
    this.updateHud();
    this.scheduleNextFrame();
  }

  private drawFeatherWand(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h, dpr } = this.syncCanvasSize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Anchor the wand handle gently toward the lower-right corner
    const baseX = w + 18;
    const baseY = h + 16;
    const midX = (baseX + this.wandX) * 0.5 + clamp(this.tipVx * 0.025, -18, 18);
    const midY = (baseY + this.wandY) * 0.5 - 16;

    // 1) Slender flexible bamboo/champagne wand rod
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.26)';
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(baseX, baseY + 2);
    ctx.quadraticCurveTo(midX, midY + 2, this.wandX, this.wandY + 2);
    ctx.stroke();

    const rodGrad = ctx.createLinearGradient(baseX, baseY, this.wandX, this.wandY);
    rodGrad.addColorStop(0, '#92400e');
    rodGrad.addColorStop(0.55, '#f59e0b');
    rodGrad.addColorStop(1, '#fef08a');
    ctx.strokeStyle = rodGrad;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(baseX, baseY);
    ctx.quadraticCurveTo(midX, midY, this.wandX, this.wandY);
    ctx.stroke();

    // Small gold ferrule tip on rod
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(this.wandX, this.wandY, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // 2) Elastic string from rod tip to bell/feathers
    const strMidX = (this.wandX + this.tipX) * 0.5 + Math.sin(this.featherSwayPhase) * 4;
    const strMidY = (this.wandY + this.tipY) * 0.5 + 5;
    ctx.strokeStyle = 'rgba(255, 251, 235, 0.78)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(this.wandX, this.wandY);
    ctx.quadraticCurveTo(strMidX, strMidY, this.tipX, this.tipY);
    ctx.stroke();

    // 3) Layered colorful pheasant feathers + golden jingle bell
    const sway = Math.sin(this.featherSwayPhase) * 0.22;
    const velTilt = clamp(-this.tipVx * 0.0014, -0.55, 0.55);
    const baseRot = Math.PI * 0.5 + sway + velTilt;

    ctx.translate(this.tipX, this.tipY);

    // Subtle touch glow halo while finger is dragging
    if (this.pointerActive) {
      const halo = ctx.createRadialGradient(0, 4, 2, 0, 4, 24);
      halo.addColorStop(0, 'rgba(250, 204, 21, 0.36)');
      halo.addColorStop(1, 'rgba(250, 204, 21, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 4, 24, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4 fanned feathers
    const fanAngles = [-0.46, -0.16, 0.16, 0.46];
    for (let i = 0; i < fanAngles.length; i++) {
      ctx.save();
      const ang = baseRot + fanAngles[i] + Math.sin(this.featherSwayPhase + i * 0.7) * 0.08;
      ctx.rotate(ang);
      const len = i === 1 || i === 2 ? 19 : 15;
      const wid = i === 1 || i === 2 ? 5.2 : 4.2;
      ctx.fillStyle = FEATHER_PALETTE[i % FEATHER_PALETTE.length];
      ctx.beginPath();
      ctx.ellipse(len * 0.62, 0, len * 0.58, wid, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crisp feather quill highlight
      ctx.strokeStyle = 'rgba(255, 253, 240, 0.82)';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(2, 0);
      ctx.lineTo(len * 1.05, 0);
      ctx.stroke();
      ctx.restore();
    }

    // Golden jingle bell
    const bellShake = Math.sin(this.bellRingPhase) * this.bellRingAmp * 2.2;
    ctx.save();
    ctx.translate(bellShake, 0);
    const bellGrad = ctx.createRadialGradient(-1.5, -1.5, 1, 0, 0, 6);
    bellGrad.addColorStop(0, '#fef9c3');
    bellGrad.addColorStop(0.55, '#facc15');
    bellGrad.addColorStop(1, '#b45309');
    ctx.fillStyle = bellGrad;
    ctx.strokeStyle = 'rgba(120, 53, 15, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#451a03';
    ctx.beginPath();
    ctx.arc(0, 1.8, 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();

    // Gentle initial drag hint above feather tip until first touch
    if (this.hintAlpha > 0.02) {
      ctx.save();
      ctx.globalAlpha = this.hintAlpha * 0.92;
      const label = isZhLocale() ? '拖动羽毛逗猫' : 'Drag wand to play';
      ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
      const tw = ctx.measureText(label).width;
      const pw = tw + 16;
      const ph = 20;
      const px = clamp(this.tipX - pw * 0.5, 8, Math.max(8, w - pw - 8));
      const py = clamp(this.wandY - 28, 8, Math.max(8, h - ph - 8));
      ctx.fillStyle = 'rgba(15, 19, 28, 0.84)';
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect?.(px, py, pw, ph, 10);
      if (!ctx.roundRect) {
        ctx.rect(px, py, pw, ph);
      }
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fef08a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + pw * 0.5, py + ph * 0.5 + 0.5);
      ctx.restore();
    }
  }

  // ---- Snapshot Sync ----

  private syncSnapshotFromBT(emitHost: boolean): void {
    if (!this.bt) return;
    const bb = this.bt.bb;
    this.snapshot = {
      active: this.active && bb.state !== 'rage_quit',
      moodTier: bb.moodTier,
      state: bb.state,
      watchMode: bb.watchMode,
      stalkMode: bb.stalkMode,
      creepStep: bb.creepStep,
      maxCreepSteps: bb.maxCreepSteps,
      trajectory: bb.trajectory,
      comboStep: bb.comboStep,
      maxCombo: bb.maxCombo,
      anger: bb.anger,
      caution: bb.caution,
      stalkProgress: Math.round(bb.stalkProgress * 100) / 100,
      aloofBreakProgress: Math.round(bb.aloofBreakProgress * 100) / 100,
      chaseProgress: Math.round(bb.chaseProgress * 100) / 100,
      missStreak: bb.missStreak,
      catchCount: bb.catchCount,
      missCount: bb.missCount,
      wiggleScore: Math.round(bb.wiggleScore * 100) / 100,
      lastAngerDelta: bb.lastAngerDelta,
      lastJumpDist: bb.lastJumpDist,
      hideHud: this.hideHud,
    };
    if (emitHost) {
      this.callbacks.onSnapshotChanged?.(this.getSnapshot());
    }
  }

  // ---- Compact Touch HUD ----

  private mountHud(): void {
    this.hudEl.textContent = '';

    const fullCard = document.createElement('div');
    fullCard.className = 'kc-wand-hud-card';

    const topRow = document.createElement('div');
    topRow.className = 'kc-wand-hud-row';

    const moodState = document.createElement('span');
    moodState.className = 'kc-wand-mood-state';
    topRow.appendChild(moodState);

    const score = document.createElement('span');
    score.className = 'kc-wand-score';
    topRow.appendChild(score);

    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'kc-wand-icon-btn';
    hideBtn.textContent = '👁';
    hideBtn.title = isZhLocale() ? '隐藏面板' : 'Hide HUD';
    hideBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    hideBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.setHideHud(true);
    });
    topRow.appendChild(hideBtn);

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'kc-wand-exit-btn';
    exitBtn.textContent = '✕';
    exitBtn.title = isZhLocale() ? '退出逗猫棒' : 'Exit Teaser Wand';
    exitBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    exitBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.stop('manual');
    });
    topRow.appendChild(exitBtn);

    const meterRow = document.createElement('div');
    meterRow.className = 'kc-wand-meters';

    const bar1Wrap = document.createElement('div');
    bar1Wrap.className = 'kc-wand-meter';
    const bar1Label = document.createElement('span');
    bar1Label.className = 'kc-wand-meter-lbl';
    const bar1Track = document.createElement('div');
    bar1Track.className = 'kc-wand-meter-track';
    const bar1Fill = document.createElement('div');
    bar1Fill.className = 'kc-wand-meter-fill';
    bar1Track.appendChild(bar1Fill);
    bar1Wrap.append(bar1Label, bar1Track);

    const angerWrap = document.createElement('div');
    angerWrap.className = 'kc-wand-meter';
    const angerLabel = document.createElement('span');
    angerLabel.className = 'kc-wand-meter-lbl';
    angerLabel.textContent = isZhLocale() ? '怒气' : 'Rage';
    const angerTrack = document.createElement('div');
    angerTrack.className = 'kc-wand-meter-track';
    const angerFill = document.createElement('div');
    angerFill.className = 'kc-wand-meter-fill';
    angerTrack.appendChild(angerFill);
    const angerPct = document.createElement('span');
    angerPct.className = 'kc-wand-meter-pct';
    angerWrap.append(angerLabel, angerTrack, angerPct);

    meterRow.append(bar1Wrap, angerWrap);
    fullCard.append(topRow, meterRow);

    // Mini restore/exit chip shown when HUD is hidden so touch users are never stuck
    const miniChip = document.createElement('div');
    miniChip.className = 'kc-wand-mini-chip hidden';

    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.className = 'kc-wand-icon-btn';
    showBtn.textContent = '👁';
    showBtn.title = isZhLocale() ? '显示面板' : 'Show HUD';
    showBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    showBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.setHideHud(false);
    });

    const miniExit = document.createElement('button');
    miniExit.type = 'button';
    miniExit.className = 'kc-wand-exit-btn';
    miniExit.textContent = '✕';
    miniExit.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    miniExit.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.stop('manual');
    });

    miniChip.append(showBtn, miniExit);

    this.hudEl.append(fullCard, miniChip);
    this.fullCardEl = fullCard;
    this.miniChipEl = miniChip;
    this.moodStateEl = moodState;
    this.scoreEl = score;
    this.bar1LabelEl = bar1Label;
    this.bar1FillEl = bar1Fill;
    this.angerFillEl = angerFill;
    this.angerPctEl = angerPct;

    this.applyHudVisibility();
    this.updateHud();
  }

  private applyHudVisibility(): void {
    this.fullCardEl?.classList.toggle('hidden', this.hideHud);
    this.miniChipEl?.classList.toggle('hidden', !this.hideHud);
  }

  private updateHud(): void {
    if (!this.bt || this.hideHud) return;
    const bb = this.bt.bb;
    const zh = isZhLocale();
    const moodText =
      bb.anger >= 100
        ? zh
          ? '💢满怒'
          : '💢Max'
        : (zh ? MOOD_BADGE_ZH : MOOD_BADGE_EN)[bb.moodTier];

    let stateText = zh ? '观察中' : 'Watch';
    if (bb.state === 'watch') {
      stateText =
        bb.watchMode === 'aloof' ? (zh ? '高冷不理' : 'Aloof') : zh ? '专注盯梢' : 'Locked';
    } else if (bb.state === 'stalk') {
      stateText =
        bb.stalkMode === 'creep_ambush'
          ? zh
            ? `潜行 ${bb.creepStep}/${Math.max(1, bb.maxCreepSteps)}`
            : `Creep ${bb.creepStep}/${Math.max(1, bb.maxCreepSteps)}`
          : zh
            ? '飞机耳蓄力'
            : 'Wiggle!';
    } else if (bb.state === 'pounce') {
      stateText = (zh ? TRAJ_ZH : TRAJ_EN)[bb.trajectory];
    } else if (bb.state === 'chase') {
      stateText = zh ? '追着跑' : 'Chase';
    } else if (bb.state === 'bonk') {
      stateText = zh ? '💥撞墙！' : '💥Bonk!';
    } else if (bb.state === 'rebound') {
      stateText = zh ? '连扑蓄势' : 'Combo!';
    } else if (bb.state === 'catch') {
      stateText = zh ? '扑中！' : 'Caught!';
    } else if (bb.state === 'miss') {
      stateText = zh ? '扑空！' : 'Miss!';
    }

    const isAloof = bb.state === 'watch' && bb.watchMode === 'aloof';
    const isChase = bb.state === 'chase';
    const isBonk = bb.state === 'bonk';
    const bar1Label = isAloof
      ? zh
        ? '破功'
        : 'Coax'
      : isChase
        ? zh
          ? '追击'
          : 'Chase'
        : isBonk
          ? zh
            ? '缓神'
            : 'Stun'
          : zh
            ? '蓄力'
            : 'Charge';

    const bar1Raw = isAloof
      ? bb.aloofBreakProgress
      : isChase
        ? bb.chaseProgress
        : isBonk
          ? 1 - bb.bonkTimer / Math.max(0.1, bb.bonkDuration)
          : bb.stalkProgress;
    const bar1Pct = Math.round(clamp(bar1Raw, 0, 1) * 100);
    const bar1Color = isAloof
      ? '#74c0fc'
      : isBonk
        ? '#ff8787'
        : isChase || bb.state === 'pounce' || bb.state === 'rebound'
          ? '#ff9f43'
          : '#63e6be';

    const angerPct = Math.round(clamp(bb.anger, 0, 100));
    const angerColor = angerPct >= 75 ? '#ff6b6b' : angerPct >= 10 ? '#ffd166' : '#8ce99a';

    const hudKey = `${moodText}|${stateText}|${bb.catchCount}|${bb.missCount}|${bar1Label}|${bar1Pct}|${angerPct}`;
    if (hudKey === this.lastHudKey) return;
    this.lastHudKey = hudKey;

    if (this.moodStateEl) this.moodStateEl.textContent = `${moodText} · ${stateText}`;
    if (this.scoreEl) {
      this.scoreEl.textContent = zh
        ? `中${bb.catchCount} 空${bb.missCount}`
        : `${bb.catchCount}/${bb.missCount}`;
    }
    if (this.bar1LabelEl) this.bar1LabelEl.textContent = bar1Label;
    if (this.bar1FillEl) {
      this.bar1FillEl.style.width = `${bar1Pct}%`;
      this.bar1FillEl.style.backgroundColor = bar1Color;
    }
    if (this.angerFillEl) {
      this.angerFillEl.style.width = `${angerPct}%`;
      this.angerFillEl.style.backgroundColor = angerColor;
    }
    if (this.angerPctEl) {
      this.angerPctEl.textContent = `${angerPct}%`;
      this.angerPctEl.style.color = angerColor;
    }
  }

  private unmountHud(): void {
    this.hudEl.textContent = '';
    this.fullCardEl = null;
    this.miniChipEl = null;
    this.moodStateEl = null;
    this.scoreEl = null;
    this.bar1LabelEl = null;
    this.bar1FillEl = null;
    this.angerFillEl = null;
    this.angerPctEl = null;
  }
}
