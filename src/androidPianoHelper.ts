import type { KuroCatEngine } from './catEngine';
import type { KuroCatEngine3D } from './catEngine3d';
import { getActiveLocale } from './i18n';
import {
  ClassicalPianoPerformance,
  getBuiltinPieceCatalog,
  type BuiltinPieceEntry,
  type ClassicalPieceId,
  type PianoAttireId,
  type PianoFinishId,
} from './piano/pianoAudio';
import {
  getLocalizedPieceComposer,
  getLocalizedPieceTitle,
  isBuiltinPieceId,
  setPianoRuntimeLocale,
} from './piano/pianoPieceI18n';

export type AndroidPianoMode = 'auto' | 'typing';

export interface AndroidPianoStartOptions {
  pieceId?: string;
  mode?: AndroidPianoMode | 'listen' | 'seamless' | 'free';
  attire?: PianoAttireId;
  finish?: PianoFinishId;
  autoPlay?: boolean;
}

export interface AndroidPianoSnapshot {
  active: boolean;
  stageKind: '3d' | '2d';
  pieceId: string;
  pieceTitle: string;
  composer: string;
  pieceIndex: number;
  catalogCount: number;
  mode: AndroidPianoMode;
  autoPlaying: boolean;
  attire: PianoAttireId;
  finish: PianoFinishId;
  notesPlayed: number;
  progress: number;
  privacyMode: boolean;
}

export interface AndroidPianoCallbacks {
  onExitRequested: () => void;
  onDragWindowRequested?: () => void;
  onSnapshotChanged?: (snapshot: AndroidPianoSnapshot) => void;
  isSoundMuted: () => boolean;
  getSoundVolume: () => number;
  isPrivacyActive: () => boolean;
  getCurrentBreedId: () => string;
}

interface PianoStageLike {
  start(): void;
  stop(handoffToExclusive?: boolean): void;
  dispose(): void;
  setPrivacyMode?(active: boolean): void;
  setPerformerMode?(mode: 'cat' | 'naiwa'): void;
  syncPerformerVisibility?(): void;
  setCameraPreset?(preset: 'front' | 'recital' | 'back', instant?: boolean): void;
  setDragWindowHandler?(fn: (() => void) | null): void;
}

interface PersistedAndroidPianoPrefs {
  pieceId?: ClassicalPieceId;
  mode?: AndroidPianoMode;
  attire?: PianoAttireId;
  finish?: PianoFinishId;
}

const PREFS_KEY = 'kurocat_android_piano_prefs_v1';
const ATTIRE_CYCLE: readonly PianoAttireId[] = ['white-tie', 'white-tux', 'chopin-cravat', 'none'];

function isZhLocale(): boolean {
  return getActiveLocale().toLowerCase().startsWith('zh');
}

function normalizeAndroidPianoMode(raw: unknown): AndroidPianoMode {
  if (raw === 'typing' || raw === 'seamless' || raw === 'free' || raw === 'tap') {
    return 'typing';
  }
  return 'auto';
}

function normalizeAttire(raw: unknown): PianoAttireId {
  if (raw === 'white-tux' || raw === 'chopin-cravat' || raw === 'none') return raw;
  return 'white-tie';
}

function normalizeFinish(raw: unknown): PianoFinishId {
  return raw === 'walnut' ? 'walnut' : 'ebony';
}

function loadPrefs(): PersistedAndroidPianoPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedAndroidPianoPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs: PersistedAndroidPianoPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

/**
 * Lazy-loaded, touch-friendly 3D/2D Classical Grand Piano controller for KuroCat Android WebView.
 * - Dynamically imports `PianoStage3D` only in 3D mode and `PianoStage2D` only in 2D mode
 *   so 2D Android sessions never pull Three.js or extra VRAM.
 * - Supports `auto` (concert recital autoplay) and `typing` (touch/typing step-advance).
 * - Cleans up Web Audio voices, score caches, and Three.js resources completely on `dispose()`.
 */
export class AndroidPianoController {
  private readonly hudEl: HTMLElement;
  private readonly callbacks: AndroidPianoCallbacks;
  private readonly catalog: BuiltinPieceEntry[];
  private readonly perf: ClassicalPianoPerformance;

  private stage: PianoStageLike | null = null;
  private stageKind: '3d' | '2d' = '2d';
  private stageCanvas: HTMLCanvasElement | null = null;

  private active = false;
  private disposed = false;
  private sleeping = false;
  private privacyMode = false;
  private androidMode: AndroidPianoMode = 'auto';
  private currentPieceId: ClassicalPieceId = 'fur-elise';
  private mountSeq = 0;

  private lastEmitMs = 0;
  private lastTapNoteMs = 0;
  private lastHudKey = '';
  private resumeAutoAfterPrivacy = false;

  // Compact HUD DOM refs
  private titleTxtEl: HTMLSpanElement | null = null;
  private titleFillEl: HTMLSpanElement | null = null;
  private playBtnEl: HTMLButtonElement | null = null;
  private modeBtnEl: HTMLButtonElement | null = null;
  private attireBtnEl: HTMLButtonElement | null = null;
  private finishBtnEl: HTMLButtonElement | null = null;

  constructor(hudEl: HTMLElement, callbacks: AndroidPianoCallbacks) {
    this.hudEl = hudEl;
    this.callbacks = callbacks;
    this.catalog = getBuiltinPieceCatalog();

    const prefs = loadPrefs();
    if (prefs.pieceId && isBuiltinPieceId(prefs.pieceId)) {
      this.currentPieceId = prefs.pieceId;
    } else if (this.catalog.length > 0) {
      this.currentPieceId = this.catalog[0].id;
    }
    this.androidMode = normalizeAndroidPianoMode(prefs.mode ?? 'auto');

    this.perf = new ClassicalPianoPerformance(() => {
      this.updateHud();
      this.emitState(false);
    });
    this.perf.setAttire(normalizeAttire(prefs.attire ?? 'white-tie'));
    this.perf.setFinish(normalizeFinish(prefs.finish ?? 'ebony'));
    this.perf.onPieceLoaded = () => {
      this.updateHud();
      this.emitState(true);
    };
    this.perf.onPieceEnded = () => {
      if (!this.active || this.disposed) return false;
      if (this.androidMode === 'auto') {
        this.selectRelativePiece(1);
        return true;
      }
      return false;
    };
  }

  public isActive(): boolean {
    return this.active;
  }

  public getStageKind(): '3d' | '2d' {
    return this.stageKind;
  }

  public getSnapshot(): AndroidPianoSnapshot {
    const loc = setPianoRuntimeLocale(getActiveLocale());
    const idx = Math.max(
      0,
      this.catalog.findIndex((p) => p.id === this.currentPieceId),
    );
    const title = getLocalizedPieceTitle(this.currentPieceId, this.perf.piece.title, loc);
    const composer = getLocalizedPieceComposer(this.currentPieceId, this.perf.piece.composer, loc);
    return {
      active: this.active,
      stageKind: this.stageKind,
      pieceId: this.currentPieceId,
      pieceTitle: title,
      composer,
      pieceIndex: idx,
      catalogCount: this.catalog.length,
      mode: this.androidMode,
      autoPlaying: this.androidMode === 'auto' && this.perf.catAutoPlaying && !this.privacyMode,
      attire: this.perf.attire,
      finish: this.perf.finish,
      notesPlayed: this.perf.notesPlayed,
      progress: Math.round(Math.max(0, Math.min(1, this.perf.sheetProgress)) * 1000) / 1000,
      privacyMode: this.privacyMode,
    };
  }

  public async mountAndStart(
    target:
      | { kind: '3d'; engine: KuroCatEngine3D; canvas: HTMLCanvasElement }
      | { kind: '2d'; engine: KuroCatEngine; canvas: HTMLCanvasElement },
    opts?: AndroidPianoStartOptions,
  ): Promise<boolean> {
    if (this.disposed) return false;
    const seq = ++this.mountSeq;

    // Tear down any previous stage cleanly before mounting a fresh one
    this.teardownStageOnly();

    if (opts) {
      if (opts.pieceId && isBuiltinPieceId(opts.pieceId)) {
        this.currentPieceId = opts.pieceId;
      }
      if (opts.mode !== undefined) {
        this.androidMode = normalizeAndroidPianoMode(opts.mode);
      }
      if (opts.attire !== undefined) {
        this.perf.setAttire(normalizeAttire(opts.attire));
      }
      if (opts.finish !== undefined) {
        this.perf.setFinish(normalizeFinish(opts.finish));
      }
    }

    let createdStage: PianoStageLike | null = null;
    try {
      if (target.kind === '3d') {
        const { PianoStage3D } = await import('./piano/pianoStage3d');
        if (this.disposed || seq !== this.mountSeq || target.engine.isContextLost()) {
          return false;
        }
        const s3d = new PianoStage3D(target.engine, target.canvas, this.perf);
        s3d.setPerformerMode(this.callbacks.getCurrentBreedId() === 'naiwa' ? 'naiwa' : 'cat');
        s3d.setCameraPreset('recital', true);
        createdStage = s3d;
      } else {
        const { PianoStage2D } = await import('./piano/pianoStage2d');
        if (this.disposed || seq !== this.mountSeq) {
          return false;
        }
        createdStage = new PianoStage2D(target.engine, target.canvas, this.perf);
      }
    } catch (err) {
      console.error('[KuroCat-Android-Piano] stage mount failed:', err);
      return false;
    }

    if (!createdStage || this.disposed || seq !== this.mountSeq) {
      createdStage?.dispose();
      return false;
    }

    this.stage = createdStage;
    this.stageKind = target.kind;
    this.stageCanvas = target.canvas;
    this.active = true;
    this.privacyMode = this.callbacks.isPrivacyActive();

    this.stage.setDragWindowHandler?.(() => {
      this.callbacks.onDragWindowRequested?.();
    });
    this.stage.setPrivacyMode?.(this.privacyMode);
    this.syncAudioSettings();

    // Load active piece lazily from single score pack
    setPianoRuntimeLocale(getActiveLocale());
    void this.perf.loadPiece(this.currentPieceId);
    this.applyModeToPerf(opts?.autoPlay);

    this.stage.start();
    this.bindStageTouchCapture();
    this.mountHud();
    this.hudEl.classList.remove('hidden');

    if (this.sleeping || this.privacyMode) {
      this.perf.stopScheduler();
    } else {
      this.perf.startScheduler();
      this.perf.synth.tryAutoUnlock();
    }

    this.persistPrefs();
    this.updateHud();
    this.emitState(true);
    return true;
  }

  public stop(): void {
    this.mountSeq += 1;
    const wasActive = this.active;
    this.active = false;
    this.resumeAutoAfterPrivacy = false;

    this.perf.stopScheduler();
    this.perf.synth.allNotesOff(0.06);
    this.perf.synth.stopVocalStem(0.04);

    this.teardownStageOnly();
    this.unmountHud();
    this.hudEl.classList.add('hidden');

    if (wasActive) {
      this.emitState(true);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.perf.dispose();
  }

  public syncAudioSettings(): void {
    const muted = this.callbacks.isSoundMuted();
    const vol = Math.max(0, Math.min(1, this.callbacks.getSoundVolume()));
    this.perf.synth.setMuted(muted);
    this.perf.synth.setVolume(vol * 0.86);
  }

  public setPrivacyMode(active: boolean): void {
    const next = Boolean(active);
    if (this.privacyMode === next) return;
    this.privacyMode = next;
    this.stage?.setPrivacyMode?.(next);
    if (next) {
      this.resumeAutoAfterPrivacy = this.androidMode === 'auto' && this.perf.catAutoPlaying;
      this.perf.stopScheduler();
      this.perf.synth.allNotesOff(0.05);
      this.perf.synth.stopVocalStem(0.03);
    } else if (this.active && !this.sleeping) {
      if (this.resumeAutoAfterPrivacy && this.androidMode === 'auto') {
        this.perf.catAutoPlaying = true;
      }
      this.resumeAutoAfterPrivacy = false;
      this.perf.startScheduler();
    }
    this.updateHud();
    this.emitState(true);
  }

  public setDisplaySleeping(sleeping: boolean): void {
    const next = Boolean(sleeping);
    if (this.sleeping === next) return;
    this.sleeping = next;
    if (next) {
      this.perf.stopScheduler();
      this.perf.synth.allNotesOff(0.06);
      this.perf.synth.stopVocalStem(0.03);
    } else if (this.active && !this.privacyMode) {
      this.perf.startScheduler();
    }
  }

  public syncBreed(breedId: string): void {
    if (!this.active || !this.stage) return;
    this.stage.setPerformerMode?.(breedId === 'naiwa' ? 'naiwa' : 'cat');
    this.stage.syncPerformerVisibility?.();
  }

  public refreshLocale(): void {
    setPianoRuntimeLocale(getActiveLocale());
    this.lastHudKey = '';
    this.updateHud();
    if (this.active) {
      this.emitState(true);
    }
  }

  /** Called from Android typing bursts / key presses when Piano Mode is active. */
  public onTypingInput(count = 1): void {
    if (!this.active || this.privacyMode || this.sleeping) return;
    if (this.androidMode !== 'typing') return;
    const steps = Math.max(1, Math.min(3, Math.round(count)));
    this.perf.synth.unlock();
    this.perf.lastPlayerInputAt = performance.now();
    for (let i = 0; i < steps; i++) {
      this.perf.advanceScoreStep('player', 1.04, false);
    }
    this.updateHud();
    this.emitState(false);
  }

  /** Unified action dispatcher exposed via `window.KuroAndroid.pianoAction(action, value)`. */
  public handleAction(action: string, value?: string): void {
    if (!this.active && action !== 'setPrivacy') return;
    const cmd = (action || '').trim();
    switch (cmd) {
      case 'prev':
        this.selectRelativePiece(-1);
        break;
      case 'next':
        this.selectRelativePiece(1);
        break;
      case 'togglePlay':
        if (this.privacyMode) break;
        this.perf.synth.unlock();
        if (this.androidMode !== 'auto') {
          this.androidMode = 'auto';
          this.perf.setMode('listen');
          this.perf.catAutoPlaying = true;
          this.persistPrefs();
        } else {
          this.perf.toggleAutoPlay();
        }
        this.updateHud();
        this.emitState(true);
        break;
      case 'setMode': {
        const nextMode = value
          ? normalizeAndroidPianoMode(value)
          : this.androidMode === 'auto'
            ? 'typing'
            : 'auto';
        this.androidMode = nextMode;
        this.applyModeToPerf(nextMode === 'auto');
        this.persistPrefs();
        this.updateHud();
        this.emitState(true);
        break;
      }
      case 'setAttire': {
        let nextAttire: PianoAttireId;
        if (
          value === 'white-tie' ||
          value === 'white-tux' ||
          value === 'chopin-cravat' ||
          value === 'none'
        ) {
          nextAttire = value;
        } else {
          const curIdx = ATTIRE_CYCLE.indexOf(this.perf.attire);
          nextAttire = ATTIRE_CYCLE[(curIdx + 1) % ATTIRE_CYCLE.length];
        }
        this.perf.setAttire(nextAttire);
        this.persistPrefs();
        this.updateHud();
        this.emitState(true);
        break;
      }
      case 'setFinish': {
        const nextFinish: PianoFinishId =
          value === 'ebony' || value === 'walnut'
            ? value
            : this.perf.finish === 'ebony'
              ? 'walnut'
              : 'ebony';
        this.perf.setFinish(nextFinish);
        this.persistPrefs();
        this.updateHud();
        this.emitState(true);
        break;
      }
      case 'setPrivacy': {
        const nextPriv = value === 'true' || value === '1';
        this.setPrivacyMode(nextPriv);
        break;
      }
      case 'selectPiece': {
        if (value && isBuiltinPieceId(value)) {
          this.selectPiece(value);
        }
        break;
      }
      case 'tapNote': {
        this.triggerTapNote();
        break;
      }
      default:
        break;
    }
  }

  public unlockAudio(): void {
    if (!this.active || this.privacyMode) return;
    this.perf.synth.unlock();
  }

  public triggerTapNote(): void {
    if (!this.active || this.privacyMode || this.sleeping) return;
    const now = performance.now();
    if (now - this.lastTapNoteMs < 32) return;
    this.lastTapNoteMs = now;
    this.perf.synth.unlock();
    this.perf.lastPlayerInputAt = now;
    this.perf.advanceScoreStep('player', 1.05, false);
    this.updateHud();
    this.emitState(false);
  }

  // ---- Internal Helpers ----

  private applyModeToPerf(autoPlayOverride?: boolean): void {
    if (this.androidMode === 'auto') {
      this.perf.setMode('listen');
      this.perf.catAutoPlaying = autoPlayOverride !== undefined ? Boolean(autoPlayOverride) : true;
    } else {
      // Use 'seamless' with catAutoPlaying=false so 2D keys stay sleek (no desktop A/S/D labels)
      // while each tap or typing burst cleanly advances one classical score step.
      this.perf.setMode('seamless');
      this.perf.catAutoPlaying = false;
      this.perf.synth.allNotesOff(0.08);
    }
  }

  private selectPiece(id: ClassicalPieceId): void {
    this.currentPieceId = id;
    this.perf.synth.unlock();
    void this.perf.loadPiece(id);
    if (this.androidMode === 'auto' && !this.privacyMode) {
      this.perf.catAutoPlaying = true;
    }
    this.persistPrefs();
    this.lastHudKey = '';
    this.updateHud();
    this.emitState(true);
  }

  private selectRelativePiece(delta: number): void {
    if (this.catalog.length === 0) return;
    const curIdx = Math.max(
      0,
      this.catalog.findIndex((p) => p.id === this.currentPieceId),
    );
    const nextIdx = (curIdx + delta + this.catalog.length) % this.catalog.length;
    this.selectPiece(this.catalog[nextIdx].id);
  }

  private persistPrefs(): void {
    savePrefs({
      pieceId: this.currentPieceId,
      mode: this.androidMode,
      attire: this.perf.attire,
      finish: this.perf.finish,
    });
  }

  private readonly onStagePointerDownCapture = (ev: PointerEvent): void => {
    if (!this.active || this.privacyMode) return;
    this.perf.synth.unlock();
    if (this.androidMode === 'typing') {
      ev.stopImmediatePropagation();
      this.triggerTapNote();
    }
  };

  private bindStageTouchCapture(): void {
    if (!this.stageCanvas) return;
    this.stageCanvas.addEventListener('pointerdown', this.onStagePointerDownCapture, {
      capture: true,
    });
  }

  private unbindStageTouchCapture(): void {
    if (!this.stageCanvas) return;
    this.stageCanvas.removeEventListener('pointerdown', this.onStagePointerDownCapture, {
      capture: true,
    });
  }

  private teardownStageOnly(): void {
    this.unbindStageTouchCapture();
    if (this.stage) {
      try {
        this.stage.stop(false);
        this.stage.dispose();
      } catch {
        // ignore stage dispose errors
      }
      this.stage = null;
    }
    this.stageCanvas = null;
  }

  private emitState(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastEmitMs < 240) return;
    this.lastEmitMs = now;
    this.callbacks.onSnapshotChanged?.(this.getSnapshot());
  }

  // ---- Compact Touch HUD ----

  private mountHud(): void {
    this.hudEl.textContent = '';

    const wrap = document.createElement('div');
    wrap.className = 'kc-piano-hud-inner';

    // Row 1: Prev | Title+Progress | Next | Exit
    const row1 = document.createElement('div');
    row1.className = 'kc-piano-hud-row';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'kc-piano-btn kc-piano-step-btn';
    prevBtn.textContent = '‹';
    prevBtn.setAttribute('aria-label', 'Previous Piece');
    prevBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    prevBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('prev');
    });

    const titlePill = document.createElement('button');
    titlePill.type = 'button';
    titlePill.className = 'kc-piano-title-pill';
    const titleFill = document.createElement('span');
    titleFill.className = 'kc-piano-title-fill';
    const titleTxt = document.createElement('span');
    titleTxt.className = 'kc-piano-title-txt';
    titlePill.append(titleFill, titleTxt);
    titlePill.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    titlePill.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (this.androidMode === 'typing') {
        this.triggerTapNote();
      } else {
        this.handleAction('togglePlay');
      }
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'kc-piano-btn kc-piano-step-btn';
    nextBtn.textContent = '›';
    nextBtn.setAttribute('aria-label', 'Next Piece');
    nextBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    nextBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('next');
    });

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'kc-piano-btn kc-piano-exit-btn';
    exitBtn.textContent = '✕';
    exitBtn.setAttribute('aria-label', 'Exit Piano');
    exitBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    exitBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.callbacks.onExitRequested();
    });

    row1.append(prevBtn, titlePill, nextBtn, exitBtn);

    // Row 2: Drag Handle | Play/Pause | Auto/Tap | Attire | Finish
    const row2 = document.createElement('div');
    row2.className = 'kc-piano-hud-row kc-piano-hud-controls';

    const dragBtn = document.createElement('button');
    dragBtn.type = 'button';
    dragBtn.className = 'kc-piano-btn kc-piano-drag-btn';
    dragBtn.textContent = '⠿';
    dragBtn.setAttribute('aria-label', 'Drag');
    dragBtn.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      this.callbacks.onDragWindowRequested?.();
    });

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'kc-piano-btn kc-piano-play-btn';
    playBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    playBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('togglePlay');
    });

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'kc-piano-btn kc-piano-mode-btn';
    modeBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    modeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('setMode');
    });

    const attireBtn = document.createElement('button');
    attireBtn.type = 'button';
    attireBtn.className = 'kc-piano-btn';
    attireBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    attireBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('setAttire');
    });

    const finishBtn = document.createElement('button');
    finishBtn.type = 'button';
    finishBtn.className = 'kc-piano-btn';
    finishBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    finishBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.handleAction('setFinish');
    });

    row2.append(dragBtn, playBtn, modeBtn, attireBtn, finishBtn);
    wrap.append(row1, row2);
    this.hudEl.appendChild(wrap);

    this.titleTxtEl = titleTxt;
    this.titleFillEl = titleFill;
    this.playBtnEl = playBtn;
    this.modeBtnEl = modeBtn;
    this.attireBtnEl = attireBtn;
    this.finishBtnEl = finishBtn;
    this.lastHudKey = '';
  }

  private updateHud(): void {
    if (!this.active || !this.titleTxtEl) return;
    const zh = isZhLocale();
    const loc = setPianoRuntimeLocale(getActiveLocale());
    const title = getLocalizedPieceTitle(this.currentPieceId, this.perf.piece.title, loc);
    const pct = Math.round(Math.max(0, Math.min(1, this.perf.sheetProgress)) * 100);
    const playing = this.androidMode === 'auto' && this.perf.catAutoPlaying && !this.privacyMode;

    const modeLabel =
      this.androidMode === 'auto' ? (zh ? '自动' : 'Auto') : zh ? '点弹' : 'Tap';
    const attireLabel =
      this.perf.attire === 'white-tie'
        ? zh
          ? '🎩燕尾'
          : '🎩Tail'
        : this.perf.attire === 'white-tux'
          ? zh
            ? '🤍白礼'
            : '🤍Tux'
          : this.perf.attire === 'chopin-cravat'
            ? zh
              ? '🎀领巾'
              : '🎀Silk'
            : zh
              ? '🐱素颜'
              : '🐱Bare';
    const finishLabel =
      this.perf.finish === 'walnut' ? (zh ? '🪵胡桃' : '🪵Wood') : zh ? '🎹漆黑' : '🎹Ebony';

    const key = `${title}|${pct}|${playing ? 1 : 0}|${modeLabel}|${attireLabel}|${finishLabel}`;
    if (key === this.lastHudKey) return;
    this.lastHudKey = key;

    this.titleTxtEl.textContent = `♪ ${title}`;
    if (this.titleFillEl) this.titleFillEl.style.width = `${pct}%`;
    if (this.playBtnEl) {
      this.playBtnEl.textContent = playing ? '⏸' : '▶';
      this.playBtnEl.classList.toggle('is-active', playing);
    }
    if (this.modeBtnEl) {
      this.modeBtnEl.textContent = modeLabel;
      this.modeBtnEl.classList.toggle('is-active', this.androidMode === 'typing');
    }
    if (this.attireBtnEl) this.attireBtnEl.textContent = attireLabel;
    if (this.finishBtnEl) this.finishBtnEl.textContent = finishLabel;
  }

  private unmountHud(): void {
    this.hudEl.textContent = '';
    this.titleTxtEl = null;
    this.titleFillEl = null;
    this.playBtnEl = null;
    this.modeBtnEl = null;
    this.attireBtnEl = null;
    this.finishBtnEl = null;
  }
}
