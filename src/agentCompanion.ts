import { catAudio } from './audio';
// LOCAL-FORK: our own bubble policy and DOM helpers (see LOCAL_FORK.md).
import { advanceGuardTs, bubbleText, bubbleTtlMs, createCoalescer, createPhaseTicker, hasRunningStatus, phaseHintText, PhaseClock, shouldDropOutOfOrder } from './localBubblePolicy'
import { bubbleTooltipText } from './localBubbleUi'
import { formatAgentUsageMeta, resolveDisplayLabel } from './agentCompanionLabel';
import { t } from './i18n';

function resolveCacheHitLabel(): string {
  const localized = t('agent.cache_hit');
  return localized && localized !== 'agent.cache_hit' ? localized : '缓存';
}

export type AgentStatusKind = 'working' | 'thinking' | 'waiting' | 'done' | 'error' | 'idle';
export type AgentActionKind =
  | 'happy'
  | 'pet'
  | 'wag'
  | 'angry'
  | 'boop'
  | 'chin'
  | 'dizzy'
  | 'curious'
  | 'think'
  | 'sleep'
  | 'wake'
  | 'tail_pat';

export interface AgentCompanionEvent {
  kind: 'status' | 'action' | 'bubble';
  status?: AgentStatusKind | string;
  action?: AgentActionKind | string;
  source?: string;
  /**
   * Optional session key for multi-session clients (e.g. concurrent Claude/Codex/DSH tasks).
   * Falls back to `source` when omitted, preserving single-session behavior.
   */
  session?: string;
  // LOCAL-FORK: Orca's own `mainAgent.state`, for the sub-agent copy (see localBubblePolicy.ts).
  /** `working` | `thinking` | `waiting` | `blocked` | `done` as Orca reports it for the main agent. */
  mainAgentState?: string;
  text?: string;
  tool?: string;
  autoType?: boolean;
  sound?: boolean;
  ttlMs?: number;
  ts?: number;
  cost?: number;
  currency?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface AgentCompanionTarget {
  onKeyDown(vk: number, repeat?: boolean, fromDirectClick?: boolean, synthetic?: boolean): void;
  onKeyUp(vk: number): void;
  triggerCuriousDemo(duration?: number): void;
  triggerCrossDemo(): void;
  triggerSleepDemo(): void;
  triggerHappyDemo?(duration?: number): void;
  triggerBoopDemo?(): void;
  triggerChinScratchDemo?(duration?: number): void;
  triggerDizzyDemo?(duration?: number): void;
  triggerWakeDemo?(): void;
  triggerTailPatDemo?(): void;
  setThinkingMode?(active: boolean): void;
}

// Full-keyboard coding key pools split by left/right paw for natural randomized alternation
const LEFT_CODING_VKS: readonly number[] = [
  // Home / core letters (weighted higher)
  0x41, 0x53, 0x44, 0x46, 0x47, 0x45, 0x52, 0x54, 0x43, 0x56,
  0x41, 0x53, 0x44, 0x46, 0x45, 0x52, 0x54,
  // Outer left letters & numbers
  0x51, 0x57, 0x5a, 0x58, 0x42,
  0x31, 0x32, 0x33, 0x34, 0x35,
];

const RIGHT_CODING_VKS: readonly number[] = [
  // Home / core letters (weighted higher)
  0x48, 0x4a, 0x4b, 0x4c, 0x49, 0x4f, 0x50, 0x55, 0x4e, 0x4d, 0x59,
  0x49, 0x4c, 0x4e, 0x4f, 0x50, 0x55,
  // Code punctuation & numbers (- = [ ] ; ' , . / 6-0)
  0xba, 0xbc, 0xbe, 0xbf, 0xdb, 0xdd, 0xde, 0xbd, 0xbb,
  0x36, 0x37, 0x38, 0x39, 0x30,
];

type BubbleTone = 'working' | 'thinking' | 'waiting' | 'done' | 'error' | 'info';

interface SessionBubble {
  key: string;
  label: string;
  text: string;
  meta: string;
  tone: BubbleTone;
  status: AgentStatusKind;
  autoType: boolean;
  /** Bumped on every status transition; ranks equal-priority sessions newest-first. */
  seq: number;
  ttlTimer: number | null;
}

interface SessionGuard {
  lastTs: number;
  doneAt: number;
}

export type AgentBubbleHeadwearTier = 'none' | 'crown' | 'hat' | 'tall';

/**
 * On-screen priority for a bubble, mirrored by {@link bubbleTonePriority}.
 *
 * A machine with eight concurrent agents is normal, so the four visible slots go to whoever
 * needs a person first: `blocked`/`waiting` (Orca's "needs you") outrank a failed turn, which
 * outranks active work, and a finished turn never displaces anyone — `done` only appears while
 * a slot is free. A red failure outranks work because noticing it is the whole point of the
 * tone, and it would otherwise never surface on a busy machine.
 */
const BUBBLE_PRIORITY: Record<BubbleTone, number> = {
  waiting: 0,
  error: 1,
  working: 2,
  thinking: 2,
  done: 3,
  info: 3,
};

function bubbleTonePriority(tone: BubbleTone): number {
  return BUBBLE_PRIORITY[tone] ?? BUBBLE_PRIORITY.info;
}

export interface AgentBubbleAnchorInput {
  stageHeight: number;
  peekEdge: 'none' | 'left' | 'right';
  is3D: boolean;
  keyboardLayout: string;
  headphonesOn: boolean;
  catBreed: string;
  /** Top-of-head accessory clearance tier (Golden Crown, Plaza hats, fishing straw hat, tall wizard/chef/halo hats). */
  headwear?: AgentBubbleHeadwearTier;
}

export interface AgentBubbleAnchorResult {
  /** Desired CSS `bottom` distance from the window bottom edge so the lowest bubble hugs right above the pet/hat. */
  desiredBottomPx: number;
  /** Space already available inside the un-extended pet stage above the bottom-most bubble anchor (can be negative for tall hats). */
  builtInHeadroomPx: number;
}

/**
 * Computes the vertical bottom-anchor for the upward-stacking agent bubble container.
 * - Normal mode: clears ears / Naiwa's tall standing silhouette / headphones / Golden Crown / Plaza hats with comfortable breathing room.
 * - Edge-peek mode (`left` / `right`): hugs just above the peeking head + any active headwear.
 * - When tall headwear reaches near the top of `#pet-stage`, `builtInHeadroomPx` may go negative so the native window
 *   transparently expands upward via `bubble_headroom` while keeping the pet anchored at the same screen bottom (#177).
 */
export function computeAgentBubbleAnchor(input: AgentBubbleAnchorInput): AgentBubbleAnchorResult {
  const stageH = Math.max(1, input.stageHeight);
  const topMargin = 6;
  const gapAbovePet = Math.max(7, Math.min(12, Math.round(stageH * 0.024)));
  const isDafeiyu = input.catBreed === 'dafeiyu';
  const isNaiwa = input.catBreed === 'naiwa';
  const layout = input.keyboardLayout;
  const headwear: AgentBubbleHeadwearTier = input.headwear ?? 'none';

  let headTopFrac: number;
  if (input.peekEdge === 'left' || input.peekEdge === 'right') {
    headTopFrac = isDafeiyu ? 0.285 : isNaiwa ? 0.235 : 0.268;
  } else if (isDafeiyu) {
    headTopFrac = layout === '108' ? 0.195 : layout === '98' ? 0.205 : 0.215;
  } else if (isNaiwa) {
    // Standing 3D Naiwa frog reaches noticeably higher than a seated cat
    headTopFrac = layout === '108' ? 0.166 : layout === '98' ? 0.142 : 0.118;
  } else if (input.is3D) {
    if (layout === '108') headTopFrac = input.headphonesOn ? 0.165 : 0.188;
    else if (layout === '98') headTopFrac = input.headphonesOn ? 0.142 : 0.164;
    else headTopFrac = input.headphonesOn ? 0.120 : 0.142;
  } else {
    if (layout === '108') headTopFrac = input.headphonesOn ? 0.105 : 0.135;
    else if (layout === '98') headTopFrac = input.headphonesOn ? 0.120 : 0.152;
    else headTopFrac = input.headphonesOn ? 0.136 : 0.172;
  }

  // Lift bubble cleanly above Golden Crown / Plaza hats / fishing straw hat so headwear is never obscured
  if (headwear === 'crown') {
    headTopFrac -= isNaiwa ? 0.078 : 0.074;
  } else if (headwear === 'hat') {
    headTopFrac -= isNaiwa ? 0.098 : 0.092;
  } else if (headwear === 'tall') {
    headTopFrac -= isNaiwa ? 0.145 : 0.140;
  }

  const rawAnchorTopPx = Math.round(stageH * headTopFrac) - gapAbovePet;
  return {
    desiredBottomPx: Math.max(0, Math.round(stageH - rawAnchorTopPx)),
    builtInHeadroomPx: rawAnchorTopPx - topMargin,
  };
}

export interface AgentBubbleStackLayoutInput {
  /** Where the bottom of the stack belongs, already lifted above the pet and its headwear. */
  anchor: AgentBubbleAnchorResult;
  /** Height of the whole `.agent-bubble-stack` container: every pill in the visible stack, plus 0 for an empty one. */
  stackHeightPx: number;
  /** True when at least one pill is on screen; an invisible stack keeps the anchor untouched. */
  visible: boolean;
  /** Height of the un-expanded pet stage the pet itself is drawn in. */
  stageHeight: number;
  /** Current window height, which already includes any bubble headroom the native window granted. */
  windowHeight: number;
  /** Headroom the native window has already added above the pet, in px. */
  appliedHeadroomPx?: number;
  /** Breathing room the top pill keeps from the window edge, in px. */
  topMarginPx?: number;
}

export interface AgentBubbleStackLayout {
  /** CSS `bottom` for the stack container. The pills grow upward from here, so this is the pill nearest the pet. */
  bottomPx: number;
  /** Transparent height the native window has to add above the pet so the *top* pill is not clipped. */
  headroomPx: number;
  /** True when the window could not fit the stack, which moved it down over the pet's headwear. */
  clamped: boolean;
}

/**
 * Turns the headwear-aware anchor plus the measured stack height into the two numbers the bubble
 * stack needs.
 *
 * Deliberately written against the *container* height, not a single pill: four concurrent agents
 * stack four pills upward from the same anchor, so both the window headroom and the "does it fit"
 * clamp have to account for the tallest stack, not the tallest bubble. The anchor itself already
 * carries the headwear lift ({@link computeAgentBubbleAnchor}), so a tall hat moves the whole
 * stack, and the pills pile up above the hat from there.
 */
export function computeAgentBubbleStackLayout(
  input: AgentBubbleStackLayoutInput,
): AgentBubbleStackLayout {
  const topMargin = Math.max(0, Math.round(input.topMarginPx ?? 6));
  const stackH = Math.max(0, input.stackHeightPx);
  const applied = Math.max(0, Math.round(input.appliedHeadroomPx ?? 0));
  const desired = Math.max(0, Math.round(input.anchor.desiredBottomPx));
  // The tallest the window can be right now: the base stage plus the apron already granted. The
  // stack must fit inside it, because `html, body { overflow: hidden }` clips anything above the
  // window instead of letting it hang out — so a stack that is too tall moves down over the pet
  // (`clamped`) rather than losing its top pill.
  const effectiveWinH = Math.max(input.stageHeight, input.windowHeight, input.stageHeight + applied);
  const maxSafeBottom = Math.max(0, Math.floor(effectiveWinH - stackH - topMargin));
  const bottomPx = input.visible ? Math.min(desired, maxSafeBottom) : desired;
  // `builtInHeadroomPx` can be negative (a tall hat reaches past the top of the base stage), which
  // is exactly when the whole stack lives in the expanded apron above it.
  const headroomPx = input.visible ? Math.max(0, Math.ceil(stackH - input.anchor.builtInHeadroomPx)) : 0;
  return { bottomPx, headroomPx, clamped: input.visible && bottomPx < desired };
}

export interface AgentCompanionOptions {
  bubbleEl: HTMLDivElement | null;
  getTarget: () => AgentCompanionTarget | null;
  is3DTarget: () => boolean;
  allowSound: () => boolean;
  /** Returns true when pet is busy in an exclusive activity (e.g. fishing / treat feeding) — keeps status bubble visible while pausing virtual typing & disruptive pet actions. */
  isTypingBlocked?: () => boolean;
  onLayoutChange?: () => void;
}

export class AgentCompanionController {
  private readonly bubbleEl: HTMLDivElement | null;
  private readonly getTarget: () => AgentCompanionTarget | null;
  private readonly is3DTarget: () => boolean;
  private readonly allowSound: () => boolean;
  private readonly isTypingBlocked?: () => boolean;
  private readonly onLayoutChange?: () => void;

  private activeStatus: AgentStatusKind = 'idle';
  private privacyPaused = false;
  /** Per-session live state; Map preserves insertion order for deterministic grouped stacking. */
  private readonly bubbles = new Map<string, SessionBubble>();
  /** One DOM pill per unique (tone, label, text) group so identical sessions merge cleanly (e.g. "Antigravity ×4 · ..."). */
  private readonly groupEls = new Map<string, HTMLDivElement>();
  /** Per-session ordering & post-done race guard (#128). */
  private readonly sessionGuards = new Map<string, SessionGuard>();
  /** Cap distinct on-screen bubble groups so multi-session stacks never clutter the pet. */
  private static readonly MAX_BUBBLES = 4;
  /** Cap tracked live sessions so identical sessions still count accurately up to ×12. */
  private static readonly MAX_SESSIONS = 12;
  private autoTyping = false;
  private thinkingActive = false;
  private thinkingDemoUntil = 0;
  private thinkingDemoTimer: number | null = null;
  private realUserInputResumeTimer: number | null = null;
  private lastThinkingTarget: AgentCompanionTarget | null = null;
  private realUserInputUntil = 0;
  private typeTimer: number | null = null;
  private releaseTimers = new Set<number>();
  private heldVirtualVks = new Set<number>();
  private burstRemaining = 0;
  private burstMinDelayMs = 75;
  private burstSpanDelayMs = 90;
  private lastHand: 'L' | 'R' = 'L';
  private lastVirtualVk = 0;
  private lastSoundAt = 0;
  /** Monotonic counter stamped on every bubble transition; see {@link SessionBubble.seq}. */
  private bubbleSeq = 0;

  constructor(opts: AgentCompanionOptions) {
    this.bubbleEl = opts.bubbleEl;
    this.getTarget = opts.getTarget;
    this.is3DTarget = opts.is3DTarget;
    this.allowSound = opts.allowSound;
    this.isTypingBlocked = opts.isTypingBlocked;
    this.onLayoutChange = opts.onLayoutChange;
  }

  /** Re-sync synthetic typing & thinking pose immediately when entering/leaving fishing, treat feeding, or switching render engines. */
  public syncExternalActivityState(): void {
    this.syncTyping();
    this.syncThinking();
  }

  public setPrivacyMode(active: boolean): void {
    const next = Boolean(active);
    if (this.privacyPaused === next) return;
    this.privacyPaused = next;
    if (this.privacyPaused) {
      this.releaseAllVirtualKeys();
      // Hide stack visually during password entry without wiping active session state (#128)
      this.bubbleEl?.classList.add('hidden');
      this.syncThinking();
    } else {
      if (this.bubbles.size > 0) {
        this.bubbleEl?.classList.remove('hidden');
      }
      this.syncTyping();
      this.syncThinking();
    }
    this.onLayoutChange?.();
  }

  /** Pause synthetic coding keystrokes and thinking pose briefly so the user's real keyboard/mouse always wins. */
  public notifyRealUserInput(): void {
    if (!this.autoTyping && !this.thinkingActive && !this.hasThinkingDemand()) return;
    // Slightly longer than 2D's 2200ms mouse hold so user mouse/keyboard input never fights auto-typing or thinking (#128, #250)
    this.realUserInputUntil = performance.now() + 2400;
    if (this.autoTyping) {
      this.releaseAllVirtualKeys();
    }
    this.syncThinking();
    this.armRealUserInputResumeTimer();
  }

  public handleEvent(ev: AgentCompanionEvent): void {
    if (!ev || typeof ev !== 'object') return;

    const sessionKey = (ev.session || ev.source || 'AI').trim() || 'AI';
    const displayLabel = resolveDisplayLabel(ev.session, ev.source, sessionKey);
    const nowPerf = performance.now();

    // Out-of-order protection (#128): drop older hook events delivered out-of-sequence by parallel processes
    let guard = this.sessionGuards.get(sessionKey);
    if (!guard) {
      guard = { lastTs: 0, doneAt: 0 };
      this.sessionGuards.set(sessionKey, guard);
      if (this.sessionGuards.size > 64) {
        const oldestKey = this.sessionGuards.keys().next().value as string | undefined;
        if (oldestKey && oldestKey !== sessionKey && !this.bubbles.has(oldestKey)) {
          this.sessionGuards.delete(oldestKey);
        }
      }
    }
    const evTs = typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : 0;
    // Orca stamps `receivedAt` while the bridge stamps its own clock, so two producers are never
    // perfectly ordered. Only a genuinely stale arrival is dropped; the rule lives in
    // localBubblePolicy.ts so an upstream rewrite of this file keeps it to one line.
    // LOCAL-FORK: drop only a genuinely stale arrival (see shouldDropOutOfOrder).
    if (shouldDropOutOfOrder(evTs, guard.lastTs)) {
      return;
    }

    const rawStatus = ev.kind === 'status' ? (ev.status || 'idle').toLowerCase() : '';
    // Drop late-arriving tool working events that race behind Stop / turn-end (#128)
    if (
      ev.kind === 'status' &&
      rawStatus === 'working' &&
      Boolean(ev.tool) &&
      guard.doneAt > 0 &&
      nowPerf - guard.doneAt < 1500
    ) {
      return;
    }
    if (evTs > 0) {
      guard.lastTs = advanceGuardTs(guard.lastTs, evTs);
    }

    const typingBlocked = Boolean(this.isTypingBlocked?.());
    const target = this.privacyPaused || typingBlocked ? null : this.getTarget();
    const is3d = this.is3DTarget();
    const ttl = Math.max(1200, Math.min(300_000, ev.ttlMs ?? 6500));
    const meta = formatAgentUsageMeta(ev, resolveCacheHitLabel());

    if (ev.kind === 'action' && ev.action) {
      this.activeStatus = 'idle';
      this.dispatchAction(ev.action, target, is3d);
      if (ev.text) {
        this.showBubble(sessionKey, displayLabel, ev.text, meta, 'info', 'idle', false, ttl);
      }
      if (!this.privacyPaused && ev.sound && this.allowSound()) {
        this.playNoticeThrottled(ev.action === 'angry' ? 'error' : 'done');
      }
      this.syncTyping();
      this.syncThinking();
      return;
    }

    if (ev.kind === 'bubble') {
      if (ev.text) {
        const existing = this.bubbles.get(sessionKey);
        this.showBubble(
          sessionKey,
          displayLabel,
          ev.text,
          meta,
          'info',
          existing?.status ?? 'idle',
          existing?.autoType ?? false,
          ttl,
        );
      } else {
        this.hideBubble(sessionKey);
      }
      this.syncTyping();
      this.syncThinking();
      return;
    }

    const status = (rawStatus || 'idle') as AgentStatusKind;
    this.activeStatus = status;
    this.cancelThinkingDemo();

    // LOCAL-FORK: Orca reports one state per pane and one per main agent; say which one is busy
    // (see phaseHint in localBubblePolicy.ts — copy only, never tone or priority).
    const hintText = (base: string): string => phaseHintText(status, ev.mainAgentState, base);

    switch (status) {
      case 'working': {
        guard.doneAt = 0;
        const wantAutoType = ev.autoType !== false;
        this.showBubble(
          sessionKey,
          displayLabel,
          hintText(ev.text || '写代码中…'),
          meta,
          'working',
          'working',
          wantAutoType,
          ev.ttlMs ?? 180_000,
        );
        break;
      }
      case 'thinking': {
        guard.doneAt = 0;
        const wantAutoType = Boolean(ev.autoType);
        // Continuous chin-rest thinking pose is driven via `syncThinking()` (`setThinkingMode(true)`),
        // rather than a short 2.6 s curious burst. Only gently wake engines lacking `setThinkingMode`.
        if (target && !target.setThinkingMode) {
          target.triggerWakeDemo?.();
        }
        this.showBubble(
          sessionKey,
          displayLabel,
          ev.text || '思考中…',
          meta,
          'thinking',
          'thinking',
          wantAutoType,
          ev.ttlMs ?? 180_000,
        );
        break;
      }
      case 'waiting': {
        guard.doneAt = 0;
        target?.triggerCuriousDemo(is3d ? 4.2 : 4200);
        this.showBubble(
          sessionKey,
          displayLabel,
          hintText(ev.text || '等你确认操作'),
          meta,
          'waiting',
          'waiting',
          false,
          ev.ttlMs ?? 180_000,
        );
        if (!this.privacyPaused && ev.sound !== false && this.allowSound()) {
          this.playNoticeThrottled('waiting');
        }
        break;
      }
      case 'done': {
        guard.doneAt = nowPerf;
        if (target?.triggerHappyDemo) {
          target.triggerHappyDemo(is3d ? 2.8 : 2800);
        } else {
          target?.triggerCuriousDemo(is3d ? 2.2 : 2200);
        }
        this.showBubble(
          sessionKey,
          displayLabel,
          ev.text || '任务完成！',
          meta,
          'done',
          'done',
          false,
          ev.ttlMs ?? 6_500,
        );
        if (!this.privacyPaused && ev.sound !== false && this.allowSound()) {
          this.playNoticeThrottled('done');
        }
        break;
      }
      case 'error': {
        target?.triggerCrossDemo();
        this.showBubble(
          sessionKey,
          displayLabel,
          ev.text || '任务出错了',
          meta,
          'error',
          'error',
          false,
          ev.ttlMs ?? 8_500,
        );
        if (!this.privacyPaused && ev.sound !== false && this.allowSound()) {
          this.playNoticeThrottled('error');
        }
        break;
      }
      default: {
        guard.doneAt = nowPerf;
        if (ev.text) {
          this.showBubble(sessionKey, displayLabel, ev.text, meta, 'info', 'idle', false, ev.ttlMs ?? 3_200);
        } else {
          this.hideBubble(sessionKey);
        }
        break;
      }
    }

    // Reconcile pet typing & thinking animations across all live sessions (OR logic; typing wins over thinking)
    this.syncTyping();
    this.syncThinking();
  }

  private dispatchAction(
    action: string,
    target: AgentCompanionTarget | null,
    is3d: boolean,
  ): void {
    const normalized = action.toLowerCase();
    if (normalized === 'think' || normalized === 'thinking') {
      if (!target) return;
      this.startThinkingDemo(3500);
      return;
    }
    const hadDemo = this.thinkingDemoUntil > 0 || this.thinkingDemoTimer !== null;
    this.cancelThinkingDemo();
    if (hadDemo) {
      this.syncThinking();
    }
    if (!target) return;
    switch (normalized) {
      case 'happy':
      case 'pet':
        if (target.triggerHappyDemo) {
          target.triggerHappyDemo(is3d ? 2.8 : 2800);
        } else {
          target.triggerCuriousDemo(is3d ? 2.4 : 2400);
        }
        break;
      case 'angry':
        target.triggerCrossDemo();
        break;
      case 'boop':
        target.triggerBoopDemo?.();
        break;
      case 'chin':
        if (target.triggerChinScratchDemo) {
          target.triggerChinScratchDemo(is3d ? 2.8 : 2800);
        } else if (target.triggerHappyDemo) {
          target.triggerHappyDemo(is3d ? 2.8 : 2800);
        }
        break;
      case 'dizzy':
        target.triggerDizzyDemo?.(is3d ? 3.8 : 3800);
        break;
      case 'curious':
        target.triggerCuriousDemo(is3d ? 3.5 : 3500);
        break;
      case 'sleep':
        target.triggerSleepDemo();
        break;
      case 'wake':
        if (target.triggerWakeDemo) {
          target.triggerWakeDemo();
        } else {
          target.triggerCuriousDemo(is3d ? 1.5 : 1500);
        }
        break;
      case 'tail_pat':
        if (target.triggerTailPatDemo) {
          target.triggerTailPatDemo();
        } else {
          target.onKeyDown(0x0d, false);
          window.setTimeout(() => target.onKeyUp(0x0d), 140);
        }
        break;
    }
  }

  private playNoticeThrottled(kind: 'done' | 'waiting' | 'error'): void {
    const now = performance.now();
    if (now - this.lastSoundAt < 1200) return;
    this.lastSoundAt = now;
    catAudio.playAgentNotice(kind);
  }

  private resetTypingBurst(): void {
    this.burstRemaining = 3 + Math.floor(Math.random() * 11);
    const speedRoll = Math.random();
    if (speedRoll < 0.35) {
      // Fast inspired coding flurry
      this.burstMinDelayMs = 68;
      this.burstSpanDelayMs = 62;
    } else if (speedRoll < 0.8) {
      // Steady natural typing cadence
      this.burstMinDelayMs = 80;
      this.burstSpanDelayMs = 82;
    } else {
      // Deliberate / careful editing cadence
      this.burstMinDelayMs = 135;
      this.burstSpanDelayMs = 95;
    }
  }

  private pickNextCodingVk(endOfBurst: boolean): number {
    if (endOfBurst && Math.random() < 0.32 && !this.heldVirtualVks.has(0x0d)) {
      this.lastVirtualVk = 0x0d;
      return 0x0d;
    }
    const actionRoll = Math.random();
    if (actionRoll < 0.08 && this.lastVirtualVk !== 0x20 && !this.heldVirtualVks.has(0x20)) {
      this.lastVirtualVk = 0x20;
      return 0x20;
    }
    if (actionRoll >= 0.08 && actionRoll < 0.115 && !this.heldVirtualVks.has(0x08)) {
      this.lastVirtualVk = 0x08;
      return 0x08;
    }
    const nextHand: 'L' | 'R' =
      Math.random() < 0.68 ? (this.lastHand === 'L' ? 'R' : 'L') : this.lastHand;
    const pool = nextHand === 'L' ? LEFT_CODING_VKS : RIGHT_CODING_VKS;
    const allowRepeat = Math.random() < 0.04;
    let chosen = pool[Math.floor(Math.random() * pool.length)];
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate = pool[Math.floor(Math.random() * pool.length)];
      if (!this.heldVirtualVks.has(candidate) && (allowRepeat || candidate !== this.lastVirtualVk)) {
        chosen = candidate;
        break;
      }
    }
    this.lastHand = nextHand;
    this.lastVirtualVk = chosen;
    return chosen;
  }

  private startAutoTyping(): void {
    if (this.autoTyping) return;
    this.autoTyping = true;
    this.lastHand = Math.random() < 0.5 ? 'L' : 'R';
    this.resetTypingBurst();
    this.scheduleNextVirtualKey(40 + Math.floor(Math.random() * 80));
  }

  private stopAutoTyping(): void {
    this.autoTyping = false;
    if (this.typeTimer !== null) {
      window.clearTimeout(this.typeTimer);
      this.typeTimer = null;
    }
    this.releaseAllVirtualKeys();
  }

  private releaseAllVirtualKeys(): void {
    for (const id of this.releaseTimers) {
      window.clearTimeout(id);
    }
    this.releaseTimers.clear();
    const target = this.getTarget();
    for (const vk of this.heldVirtualVks) {
      target?.onKeyUp(vk);
    }
    this.heldVirtualVks.clear();
  }

  private scheduleNextVirtualKey(delayMs: number): void {
    if (!this.autoTyping) return;
    if (this.typeTimer !== null) {
      window.clearTimeout(this.typeTimer);
    }
    this.typeTimer = window.setTimeout(() => {
      this.typeTimer = null;
      if (!this.autoTyping) return;

      const now = performance.now();
      if (this.privacyPaused || this.isTypingBlocked?.() || now < this.realUserInputUntil) {
        this.scheduleNextVirtualKey(260);
        return;
      }

      const endOfBurst = this.burstRemaining <= 1;
      const target = this.getTarget();
      if (target) {
        const vk = this.pickNextCodingVk(endOfBurst);
        target.onKeyDown(vk, false, false, true);
        this.heldVirtualVks.add(vk);
        const holdMs = 42 + Math.floor(Math.random() * 73);
        const rid = window.setTimeout(() => {
          this.releaseTimers.delete(rid);
          if (this.heldVirtualVks.delete(vk)) {
            this.getTarget()?.onKeyUp(vk);
          }
        }, holdMs);
        this.releaseTimers.add(rid);
      }

      this.burstRemaining -= 1;
      if (this.burstRemaining <= 0) {
        this.resetTypingBurst();
        const pauseMs =
          Math.random() < 0.16
            ? 950 + Math.floor(Math.random() * 800)
            : 200 + Math.floor(Math.random() * 580);
        this.scheduleNextVirtualKey(pauseMs);
      } else {
        this.scheduleNextVirtualKey(
          this.burstMinDelayMs + Math.floor(Math.random() * this.burstSpanDelayMs),
        );
      }
    }, delayMs);
  }

  /** Reconcile orphan DOM bubble nodes that are no longer tracked in `this.groupEls`. */
  private pruneOrphans(): boolean {
    const host = this.bubbleEl;
    if (!host) return false;
    let pruned = false;
    const live = new Set<HTMLElement>(this.groupEls.values());
    for (const el of Array.from(host.querySelectorAll<HTMLElement>('.agent-bubble'))) {
      if (!live.has(el) && !el.classList.contains('leaving')) {
        el.remove();
        pruned = true;
      }
    }
    return pruned;
  }

  private createBubbleEl(groupKey: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'agent-bubble';
    el.dataset.tone = 'info';
    el.dataset.session = groupKey;
    el.dataset.hasMeta = '0';
    const text = document.createElement('span');
    text.className = 'agent-bubble-text';
    const meta = document.createElement('span');
    meta.className = 'agent-bubble-meta hidden';
    el.append(text, meta);
    return el;
  }

  private enforceCap(keepKey: string): void {
    const max = AgentCompanionController.MAX_SESSIONS;
    while (this.bubbles.size > max) {
      // Evict by priority first (a finished turn goes before a blocked agent), then oldest.
      let victim: SessionBubble | null = null;
      for (const entry of this.bubbles.values()) {
        if (entry.key === keepKey) continue;
        if (!victim) {
          victim = entry;
          continue;
        }
        const rank = bubbleTonePriority(entry.tone);
        const victimRank = bubbleTonePriority(victim.tone);
        if (rank > victimRank || (rank === victimRank && entry.seq < victim.seq)) {
          victim = entry;
        }
      }
      if (!victim) break;
      this.removeBubble(victim.key, false);
    }
  }

  private armTtl(entry: SessionBubble, ms: number): void {
    if (entry.ttlTimer !== null) {
      window.clearTimeout(entry.ttlTimer);
      entry.ttlTimer = null;
    }
    // LOCAL-FORK: a pinned pill (an agent that needs a person) never expires.
    const ttl = bubbleTtlMs(entry.status, ms);
    entry.ttlTimer = window.setTimeout(() => {
      entry.ttlTimer = null;
      this.removeBubble(entry.key, true);
    }, ttl);
  }

  /** Pending removal animation flag for the coalesced render below. */
  private pendingRenderAnimate = false;

  private renderPending = false;

  /** One render per animation frame: several agents can land events in the same frame. */
  // LOCAL-FORK: one render per frame, plus a once-a-second beat while a pill is worth an age label.
  private readonly renderCoalescer = createCoalescer(() => {
    const animate = this.pendingRenderAnimate;
    this.pendingRenderAnimate = false;
    this.renderPending = false;
    this.renderGroupedBubbles(animate);
  });

  /** When each session entered the state it is in now, for the `2m` age on a long turn. */
  private readonly phaseClock = new PhaseClock();

  /**
   * A once-a-second beat that only redraws while some pill would show an age: an age label has to
   * advance without a repaint per event, and an idle pet must not tick at all.
   */
  private readonly phaseTicker = createPhaseTicker(
    () => hasRunningStatus(this.bubbles.values()),
    () => this.scheduleRender(false),
  );

  private scheduleRender(animate: boolean): void {
    this.pendingRenderAnimate = this.pendingRenderAnimate || animate;
    this.renderPending = true;
    this.renderCoalescer.schedule();
  }

  /**
   * Renders now if a frame is still pending. Callers that measure the stack (the headroom maths
   * in main.ts) must do this first, or they read last frame's heights.
   */
  public flushBubbleRender(): void {
    if (!this.renderPending) return;
    this.renderCoalescer.cancel();
    const animate = this.pendingRenderAnimate;
    this.pendingRenderAnimate = false;
    this.renderPending = false;
    this.renderGroupedBubbles(animate);
  }

  private renderGroupedBubbles(animateRemoved: boolean): void {
    const host = this.bubbleEl;
    if (!host) return;
    const orphansPruned = this.pruneOrphans();

    const groups = new Map<
      string,
      {
        groupKey: string;
        label: string;
        text: string;
        meta: string;
        tone: BubbleTone;
        count: number;
        priority: number;
        seq: number;
        /** The session a click on this pill should raise (see localBubbleUi.ts). */
        sessionKey: string;
        /** When the state behind this pill began, for the age label. */
        startedAt: number;
      }
    >();
    for (const b of this.bubbles.values()) {
      // Group by tone/label/text/meta (meta is the cost pill upstream added in 5.2.2) while
      // still tracking priority + seq so Orca's blocked/waiting sessions can outrank active work.
      const groupKey = `${b.tone}\0${b.label}\0${b.text}\0${b.meta}`;
      const priority = bubbleTonePriority(b.tone);
      const prev = groups.get(groupKey);
      if (prev) {
        prev.count += 1;
        prev.priority = Math.min(prev.priority, priority);
        prev.seq = Math.max(prev.seq, b.seq);
      } else {
        groups.set(groupKey, {
          groupKey,
          label: b.label,
          text: b.text,
          meta: b.meta,
          tone: b.tone,
          count: 1,
          priority,
          seq: b.seq,
          // LOCAL-FORK: the session to raise on click, and when its current state began.
          sessionKey: b.key,
          startedAt: this.phaseClock.startedAt(b.key),
        });
      }
    }

    // Priority抢位: `waiting`/`blocked` outrank active work, then newest transition, and a
    // finished turn only takes a slot nobody else wants.
    const ranked = Array.from(groups.values()).sort(
      (a, b) => a.priority - b.priority || b.seq - a.seq,
    );
    const activeList = ranked.slice(0, AgentCompanionController.MAX_BUBBLES);
    const activeKeys = new Set(activeList.map((g) => g.groupKey));

    const staleKeys: string[] = [];
    for (const gKey of this.groupEls.keys()) {
      if (!activeKeys.has(gKey)) staleKeys.push(gKey);
    }

    const recyclable: HTMLDivElement[] = [];
    let domMutated = false;

    if (staleKeys.length > 0) {
      if (animateRemoved) {
        for (const gKey of staleKeys) {
          const el = this.groupEls.get(gKey)!;
          this.groupEls.delete(gKey);
          el.classList.add('leaving');
          domMutated = true;
          window.setTimeout(() => {
            el.remove();
            this.onLayoutChange?.();
          }, 180);
        }
      } else {
        // Move stale pills into a DOM-ordered pool instead of destroying them so active status/text
        // updates reuse existing nodes in-place without replaying agentBubbleIn or churning DComp layers.
        const staleElSet = new Set<HTMLDivElement>();
        for (const gKey of staleKeys) {
          const el = this.groupEls.get(gKey)!;
          this.groupEls.delete(gKey);
          staleElSet.add(el);
        }
        for (const child of Array.from(host.children)) {
          if (staleElSet.has(child as HTMLDivElement)) {
            recyclable.push(child as HTMLDivElement);
            staleElSet.delete(child as HTMLDivElement);
          }
        }
        for (const el of staleElSet) {
          recyclable.push(el);
        }
      }
    }

    let contentChanged = false;
    for (const g of activeList) {
      let el = this.groupEls.get(g.groupKey);
      if (el) {
        if (el.classList.contains('leaving')) {
          el.classList.remove('leaving');
          contentChanged = true;
        }
      } else if (recyclable.length > 0) {
        el = recyclable.shift()!;
        el.dataset.session = g.groupKey;
        el.classList.remove('leaving');
        if (el.parentNode !== host) {
          host.appendChild(el);
          domMutated = true;
        }
        this.groupEls.set(g.groupKey, el);
        contentChanged = true;
      } else {
        el = this.createBubbleEl(g.groupKey);
        host.appendChild(el);
        this.groupEls.set(g.groupKey, el);
        domMutated = true;
      }

      const icon =
        g.tone === 'working'
          ? '💻'
          : g.tone === 'thinking'
            ? '🧠'
            : g.tone === 'waiting'
              ? '⏳'
              : g.tone === 'done'
                ? '✅'
                : g.tone === 'error'
                  ? '❌'
                  : '🐾';
      const hasLabel = Boolean(g.label && g.label !== 'AI' && g.label !== 'MCP');
      // LOCAL-FORK: the age of a long turn on the text, and the tooltip + jump handle stamped
      // below — those live in localBubblePolicy.ts / localBubbleUi.ts. The group key above stays
      // untouched, so `2m` advancing never re-groups the pills.
      const shownText = bubbleText(g.text, g.tone, g.startedAt, Date.now());
      const formatted = hasLabel
        ? `${icon} ${g.label}${g.count > 1 ? ` ×${g.count}` : ''} · ${shownText}`
        : `${icon} ${g.count > 1 ? `×${g.count} ` : ''}${shownText}`;

      if (el.dataset.tone !== g.tone) {
        el.dataset.tone = g.tone;
        contentChanged = true;
      }
      const textEl = el.querySelector('.agent-bubble-text') as HTMLSpanElement | null;
      if (textEl && textEl.textContent !== formatted) {
        textEl.textContent = formatted;
        contentChanged = true;
      }
      // The tooltip is where a clipped pill can be read in full; the jump handle is what a click uses.
      const tip = bubbleTooltipText({
        label: g.label,
        text: shownText,
        meta: g.meta,
        count: g.count,
      });
      if (el.title !== tip) el.title = tip;
      if (el.dataset.jumpKey !== g.sessionKey) el.dataset.jumpKey = g.sessionKey;
      const hasMetaVal = g.meta ? '1' : '0';
      if (el.dataset.hasMeta !== hasMetaVal) {
        el.dataset.hasMeta = hasMetaVal;
        contentChanged = true;
      }
      const metaEl = el.querySelector('.agent-bubble-meta') as HTMLSpanElement | null;
      if (metaEl) {
        if (g.meta) {
          if (metaEl.textContent !== g.meta) {
            metaEl.textContent = g.meta;
            contentChanged = true;
          }
          if (metaEl.classList.contains('hidden')) {
            metaEl.classList.remove('hidden');
            contentChanged = true;
          }
        } else {
          if (metaEl.textContent !== '') {
            metaEl.textContent = '';
            contentChanged = true;
          }
          if (!metaEl.classList.contains('hidden')) {
            metaEl.classList.add('hidden');
            contentChanged = true;
          }
        }
      }
    }

    for (const leftover of recyclable) {
      leftover.remove();
      domMutated = true;
    }

    // Keep the stack visually ordered by priority too: only reorder when the sequence really
    // changed, so a steady agent does not churn DComp layers every event.
    const orderedEls = activeList
      .map((g) => this.groupEls.get(g.groupKey))
      .filter((el): el is HTMLDivElement => Boolean(el));
    let orderChanged = false;
    const settled = Array.from(host.children).filter(
      (el): el is HTMLDivElement =>
        !(el as HTMLElement).classList.contains('leaving'),
    );
    for (let i = 0; i < orderedEls.length; i++) {
      if (settled[i] !== orderedEls[i]) {
        orderChanged = true;
        break;
      }
    }
    if (orderChanged) {
      for (const el of orderedEls) host.appendChild(el);
      domMutated = true;
    }

    const wasHidden = host.classList.contains('hidden');
    const shouldHide = this.bubbles.size === 0 || this.privacyPaused;
    if (shouldHide) {
      host.classList.add('hidden');
    } else {
      host.classList.remove('hidden');
    }
    const visibilityChanged = wasHidden !== shouldHide;

    if (orphansPruned || domMutated || contentChanged || visibilityChanged) {
      this.onLayoutChange?.();
    }
  }

  private showBubble(
    key: string,
    label: string,
    text: string,
    meta: string,
    tone: BubbleTone,
    status: AgentStatusKind,
    autoType: boolean,
    ttlMs: number,
  ): void {
    if (!this.bubbleEl) return;

    let entry = this.bubbles.get(key);
    if (!entry) {
      entry = {
        key,
        label,
        text,
        meta,
        tone,
        status,
        autoType,
        seq: ++this.bubbleSeq,
        ttlTimer: null,
      };
      this.bubbles.set(key, entry);
      this.enforceCap(key);
    } else {
      // Only a real transition refreshes recency, so a steady `working` agent that re-reports
      // every second cannot rotate the visible four on its own.
      if (entry.status !== status) {
        entry.seq = ++this.bubbleSeq;
      }
      entry.label = label;
      entry.text = text;
      entry.meta = meta;
      entry.tone = tone;
      entry.status = status;
      entry.autoType = autoType;
    }

    // LOCAL-FORK: remember when this session entered this state, so a long turn can say `2m`.
    this.phaseClock.enter(key, status, Date.now());
    this.armTtl(entry, ttlMs);
    this.scheduleRender(false);
  }

  private removeBubble(key: string, animate: boolean): void {
    const entry = this.bubbles.get(key);
    if (!entry) return;
    if (entry.ttlTimer !== null) {
      window.clearTimeout(entry.ttlTimer);
      entry.ttlTimer = null;
    }
    this.bubbles.delete(key);
    if (this.bubbles.size === 0) {
      this.activeStatus = 'idle';
    }
    this.syncTyping();
    this.syncThinking();
    this.scheduleRender(animate);
  }

  private hideBubble(key?: string): void {
    if (key) {
      this.removeBubble(key, true);
      return;
    }
    for (const entry of this.bubbles.values()) {
      if (entry.ttlTimer !== null) {
        window.clearTimeout(entry.ttlTimer);
        entry.ttlTimer = null;
      }
    }
    this.bubbles.clear();
    for (const el of this.groupEls.values()) {
      el.remove();
    }
    this.groupEls.clear();
    this.activeStatus = 'idle';
    this.cancelThinkingDemo();
    this.syncThinking();
    this.bubbleEl?.classList.add('hidden');
    this.onLayoutChange?.();
  }

  private hasThinkingSession(): boolean {
    for (const b of this.bubbles.values()) {
      if (b.status === 'thinking') {
        return true;
      }
    }
    return false;
  }

  private hasThinkingDemand(): boolean {
    return performance.now() < this.thinkingDemoUntil || this.hasThinkingSession();
  }

  private startThinkingDemo(durationMs = 3500): void {
    if (this.thinkingDemoTimer !== null) {
      window.clearTimeout(this.thinkingDemoTimer);
      this.thinkingDemoTimer = null;
    }
    this.thinkingDemoUntil = performance.now() + durationMs;
    this.thinkingDemoTimer = window.setTimeout(() => {
      this.thinkingDemoTimer = null;
      this.thinkingDemoUntil = 0;
      this.syncThinking();
    }, durationMs + 20);
    this.syncThinking();
  }

  private cancelThinkingDemo(): void {
    if (this.thinkingDemoTimer !== null) {
      window.clearTimeout(this.thinkingDemoTimer);
      this.thinkingDemoTimer = null;
    }
    this.thinkingDemoUntil = 0;
  }

  private armRealUserInputResumeTimer(): void {
    if (this.realUserInputResumeTimer !== null) {
      window.clearTimeout(this.realUserInputResumeTimer);
      this.realUserInputResumeTimer = null;
    }
    const remaining = Math.max(20, Math.ceil(this.realUserInputUntil - performance.now()) + 20);
    this.realUserInputResumeTimer = window.setTimeout(() => {
      this.realUserInputResumeTimer = null;
      this.syncThinking();
    }, remaining);
  }

  /** OR logic across live sessions: keep typing animation active as long as any session wants it. */
  private syncTyping(): void {
    if (this.privacyPaused || this.isTypingBlocked?.()) {
      this.stopAutoTyping();
      this.syncThinking();
      return;
    }
    let anyAutoTyping = false;
    for (const b of this.bubbles.values()) {
      if (b.autoType && (b.status === 'working' || b.status === 'thinking')) {
        anyAutoTyping = true;
        break;
      }
    }
    if (anyAutoTyping) {
      this.startAutoTyping();
    } else {
      this.stopAutoTyping();
    }
    this.syncThinking();
  }

  /**
   * Synchronizes the continuous chin-rest thinking pose across all live sessions.
   * Active only when not privacy-paused, not typing-blocked, not auto-typing, and not yielding to
   * recent real user input, while at least one session is in `thinking` (or a timed `think` demo is running).
   */
  private syncThinking(): void {
    const now = performance.now();
    const blocked =
      this.privacyPaused ||
      Boolean(this.isTypingBlocked?.()) ||
      this.autoTyping ||
      now < this.realUserInputUntil;
    const target = this.getTarget();
    const wantThinking =
      !blocked && target !== null && (now < this.thinkingDemoUntil || this.hasThinkingSession());

    if (this.lastThinkingTarget && this.lastThinkingTarget !== target) {
      if (this.thinkingActive) {
        this.lastThinkingTarget.setThinkingMode?.(false);
      }
      this.lastThinkingTarget = null;
      this.thinkingActive = false;
    }

    if (wantThinking === this.thinkingActive) {
      return;
    }
    this.thinkingActive = wantThinking;
    if (wantThinking) {
      this.lastThinkingTarget = target;
      target?.setThinkingMode?.(true);
    } else {
      (this.lastThinkingTarget ?? target)?.setThinkingMode?.(false);
      this.lastThinkingTarget = null;
    }
  }

  public getStatus(): AgentStatusKind {
    for (const b of this.bubbles.values()) {
      if (b.status === 'working') return 'working';
    }
    for (const b of this.bubbles.values()) {
      if (b.status === 'waiting') return 'waiting';
    }
    for (const b of this.bubbles.values()) {
      if (b.status === 'thinking') return 'thinking';
    }
    return this.activeStatus;
  }

  public getActiveSessionCount(): number {
    return this.bubbles.size;
  }

  public dispose(): void {
    this.cancelThinkingDemo();
    if (this.realUserInputResumeTimer !== null) {
      window.clearTimeout(this.realUserInputResumeTimer);
      this.realUserInputResumeTimer = null;
    }
    this.stopAutoTyping();
    this.hideBubble();
    this.syncThinking();
    this.sessionGuards.clear();
  }
}
