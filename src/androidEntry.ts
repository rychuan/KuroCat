import type { KuroCatEngine } from './catEngine';
import type { CollarColorId, KuroCatEngine3D } from './catEngine3d';
import { buildNameTagConfigForCat, type CatNameTagMap } from './catNameTag';
import type { DesktopFishingController } from './fishingDesktop';
import type { DesktopFishingController2D } from './fishingDesktop2d';
import type { DesktopCafeController } from './catCafeDesktop';
import type { AndroidVisitGuestController, AndroidVisitRoomPayload } from './androidVisitGuest';
import type { AndroidTeaserWandController, TeaserWandSnapshot } from './androidTeaserWand';
import type {
  AndroidPianoController,
  AndroidPianoSnapshot,
  AndroidPianoStartOptions,
} from './androidPianoHelper';
import type { TeaserWandPose3D } from './teaserWandPose';
import type { TeaserWandBTState, TeaserWandVisualState } from './teaserWandTypes';
import type { TeaserWandComicVfx } from './teaserWandVfx';
import {
  AndroidWardrobeRenderer,
  buildAndroidVisitHostAppearance,
  buildEffectiveLoadout,
  clearAndroidWardrobeCaches,
  fetchCachedCommunitySpec,
  fetchCachedSkinPackage,
  getOpen3DSpecFromPackage,
  getSprite2DSpecFromPackage,
  hasAnyActiveAccessory,
  hasAnyCustomParts,
  isAndroidSkinFeline,
  isOpenPlazaCharacter,
  loadWardrobeAccessoriesModule,
  loadWardrobeParts2DModule,
  type AndroidActiveAccessoriesPayload,
  type AndroidWardrobeBridgePayload,
  type AndroidWardrobeSkinMeta,
} from './androidWardrobeHelper';
import type { CatSkinConfig } from './catSkins';
import type { AccessorySlot, PlazaAdoptPackage } from './wardrobeTypes';
import {
  cloneFishingSnapshot,
  consumeFishingTreatOnSnapshot,
  hasFishingTreatStock,
  loadFishingSnapshot,
  mergeFishingSnapshots,
  normalizeFishingRuleMode,
  normalizeFishingSnapshot,
  recordTypingKeyOnSnapshot,
  saveFishingSnapshot,
  type DesktopFishingCallbacks,
  type DesktopFishingLike,
  type FishingPlayMode,
  type FishingRuleMode,
  type FishingSnapshot,
} from './fishingTypes';
import { getActiveLocale, onLocaleLoaded, setActiveLocale, t } from './i18n';
import {
  loadKnittingPersisted,
  mergeKnittingPersisted,
  normalizeKnittingPersisted,
  saveKnittingPersisted,
  type KnittingPersistedState,
} from './knittingState';
import { DEFAULT_TAIL_KEY_IDS, type KeyboardOrientation, type TailKeyMode } from './tailKeyTypes';
import type { GamepadInputState } from './gamepadTypes';
import { BUILTIN_WEB_CATS } from './builtinCats';
import { isNonCatBreedId } from './catSkins';
import { catAudio } from './audio';
import {
  getKeyboardLayout,
  normalizeKeyboardLayout,
  resolveKeyByVk,
  type KeyboardLayoutId,
} from './keyboardLayout';
import type { TreatFlavor, TreatStatusSnapshot } from './treatTypes';

function normalizeTreatFlavor(raw: unknown): TreatFlavor {
  if (
    raw === 'chicken' ||
    raw === 'salmon' ||
    raw === 'lobster' ||
    raw === 'bonito' ||
    raw === 'tuna'
  ) {
    return raw;
  }
  return 'chicken';
}

type RenderMode = '2d' | '3d' | '3d-flat';
type ToggleAutoMode = 'auto' | 'on' | 'off';
type AndroidHostRole = 'preview' | 'overlay';

interface AndroidSettingsPayload {
  catBreed?: string;
  renderMode?: RenderMode;
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  language?: string;
  resolvedLocale?: string;
  laoWuHandover?: boolean;
  keyboardLayout?: KeyboardLayoutId;
  keyboardOrientation?: KeyboardOrientation;
  opacity?: number;
  showKeyBubbles?: boolean;
  soundEnabled?: boolean;
  idlePurrEnabled?: boolean;
  typingSoundEnabled?: boolean;
  soundVolume?: number;
  soundMuted?: boolean;
  audioMuted?: boolean;
  privacyMode?: boolean;
  headphones?: boolean;
  tabletMode?: 'on' | 'off';
  gamepadMode?: ToggleAutoMode;
  tailKeyMode?: TailKeyMode;
  fpsCap?: number;
  showMouse?: boolean;
  treatFlavor?: TreatFlavor;
  hostRole?: AndroidHostRole;
  countTypingKeys?: boolean;
  companionNightLamp?: boolean;
  fishingState?: Partial<FishingSnapshot>;
  knittingState?: Partial<KnittingPersistedState>;
  wardrobe?: AndroidWardrobeBridgePayload;
}

const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
let canvas3d = document.getElementById('pet-canvas-3d') as HTMLCanvasElement;
const petStageEl = document.getElementById('pet-stage') as HTMLDivElement | null;
const visitHostLayerEl = document.getElementById('visit-host-layer') as HTMLDivElement | null;
const fishingHudCanvasEl = document.getElementById('fishing-hud-canvas') as HTMLCanvasElement | null;
const fishingTopBarEl = document.getElementById('fishing-top-bar') as HTMLElement | null;
const fishingCrownChoiceEl = document.getElementById('fishing-crown-choice') as HTMLElement | null;
const cafeHudCanvasEl = document.getElementById('cafe-hud-canvas') as HTMLCanvasElement | null;
const cafeTopBarEl = document.getElementById('cafe-top-bar') as HTMLElement | null;
const teaserWandCanvasEl = document.getElementById('teaser-wand-canvas') as HTMLCanvasElement | null;
const teaserWandHudEl = document.getElementById('teaser-wand-hud') as HTMLDivElement | null;
const pianoTopBarEl = document.getElementById('piano-top-bar') as HTMLDivElement | null;
const skillDockPillEl = document.getElementById('skill-dock-pill') as HTMLDivElement | null;
const skillOverheadBubbleEl = document.getElementById('skill-overhead-bubble') as HTMLDivElement | null;
const visitGuestLayerEl = document.getElementById('visit-guest-layer') as HTMLDivElement | null;
let visitGuestCanvasEl = document.getElementById('visit-guest-canvas') as HTMLCanvasElement | null;
const visitGuestBubbleEl = document.getElementById('visit-guest-bubble') as HTMLDivElement | null;
const visitHostBubbleEl = document.getElementById('visit-host-bubble') as HTMLDivElement | null;
const companionLampCloseEl = document.getElementById('companion-lamp-close') as HTMLButtonElement | null;
const santaHatBubbleEl = document.getElementById('santa-hat-bubble') as HTMLDivElement | null;
const santaHatBubbleTextEl = document.getElementById('santa-hat-bubble-text') as HTMLSpanElement | null;
const btnSantaHatBubbleCloseEl = document.getElementById(
  'btn-santa-hat-bubble-close',
) as HTMLButtonElement | null;

let engine: KuroCatEngine | null = null;
let loading2dPromise: Promise<KuroCatEngine | null> | null = null;
let engine3d: KuroCatEngine3D | null = null;
let loading3dPromise: Promise<void> | null = null;
let webgl3dUnavailable = false;
let active3d = false;
let canvas3dDirty = false;
let dispose2dTimer: number | null = null;
let dispose3dTimer: number | null = null;
let initialSettingsReceived = false;
let memoryTrimmedOffscreen = false;
let displaySleeping = false;

const IDLE_2D_DISPOSE_MS = 12_000;
const IDLE_3D_DISPOSE_MS = 8_000;

// Natural alternating left/right home-row + occasional space/enter/backspace VKs
// used when Android Accessibility reports IME text-change deltas without physical keycodes.
const LEFT_HAND_VKS = [0x41, 0x53, 0x44, 0x46, 0x47, 0x51, 0x57, 0x45, 0x52, 0x54, 0x5a, 0x58, 0x43, 0x56];
const RIGHT_HAND_VKS = [0x48, 0x4a, 0x4b, 0x4c, 0x59, 0x55, 0x49, 0x4f, 0x50, 0x42, 0x4e, 0x4d];
const TAIL_TAILSLAP_VKS = [0x0d, 0x08, 0x20];

let burstStep = 0;
let petResetTimer: number | null = null;
let petAnimRaf: number | null = null;
let lastBreedId: string | null = null;
let lastLayout: KeyboardLayoutId | null = null;
let lastOrient: KeyboardOrientation | null = null;
let lastTailKeyMode: TailKeyMode | null = null;
let currentRenderMode: RenderMode = '2d';
let currentCollar: CollarColorId = 'none';
let currentLanguage: string | undefined;
let currentResolvedLocale: string | undefined;
let currentCatNameTags: CatNameTagMap | undefined;
let currentLaoWuHandover = true;
let currentTailKeyMode: TailKeyMode = 'smart';
let currentHeadphones = false;
let currentTabletOn = false;
let currentGamepadMode: ToggleAutoMode = 'auto';
let liveGamepadActive = false;
let currentShowMouse = true;
let currentFpsCap = 0;
let currentPrivacyMode = false;
let currentShowBubbles = true;
let currentSoundEnabled = true;
let currentIdlePurrEnabled = false;
let currentSoundVolume = 1.0;
let currentAudioMuted = false;
let currentHostRole: AndroidHostRole = 'preview';
let currentCountTypingKeys = true;
let currentTreatFlavor: TreatFlavor = 'chicken';
let treatActive = false;
let suppressTreatEndSync = false;
let treatSessionId = 0;
let lastTreatFedCount2d = 0;
let lastTreatFedCount3d = 0;
let previewPettingActive = false;
let previewTouchStartedInTreat = false;
let currentSkin: CatSkinConfig = BUILTIN_WEB_CATS[0];
let currentCompanionNightLamp = true;
let androidNightLampLit = false;

// ---- Skins Plaza / Wardrobe State ----
const wardrobeRenderer = new AndroidWardrobeRenderer();
let activeWardrobeMeta: AndroidWardrobeSkinMeta | null = null;
let activeWardrobePkg: PlazaAdoptPackage | null = null;
let activeBridgeAccessories: AndroidActiveAccessoriesPayload | null = null;
let activeWardrobePackageUrl: string | null = null;
let wardrobeFetchSeq = 0;
let lastPushedAppearanceJson = '';

// ---- 3D Cat Café State & Lazy Controller ----
let cafeModeActive = false;
let cafePendingStart = false;
let cafeController: DesktopCafeController | null = null;
let cafeControllerEngine: KuroCatEngine3D | null = null;
let cafeLoadingPromise: Promise<DesktopCafeController | null> | null = null;

// ---- 3D/2D Teaser Wand State & Lazy Controller ----
let teaserWandActive = false;
let teaserWandController: AndroidTeaserWandController | null = null;
let teaserWandLoadingPromise: Promise<AndroidTeaserWandController | null> | null = null;
let teaserWandInitSeq = 0;

// ---- 3D/2D Classical Piano State & Lazy Controller ----
let pianoModeActive = false;
let pianoPendingStart = false;
let pianoPendingOpts: AndroidPianoStartOptions | undefined;
let pianoController: AndroidPianoController | null = null;
let pianoLoadingPromise: Promise<AndroidPianoController | null> | null = null;
let pianoControllerKind: '3d' | '2d' | null = null;
let pianoControllerEngine: KuroCatEngine3D | KuroCatEngine | null = null;
let suppressPianoHostSync = false;

// ---- Edge-Peek State ----
let currentEdgePeek: 'none' | 'left' | 'right' = 'none';

// ---- Skill Dock, Overhead Skill Bubble, Skill Stage Bridge & VFX State ----
type SkillAccent = 'violet' | 'sky' | 'amber' | 'lime' | 'rose';

interface AndroidSkillDockQuickAction {
  id: string;
  label: string;
  reaction?: string;
  sfx?: string;
}

interface AndroidSkillBubbleState {
  skillId: string;
  icon: string;
  title: string;
  sub: string;
  actionLabel: string;
  accent: SkillAccent;
  ttlMs: number;
  remainingMs: number;
  sticky: boolean;
}

interface AndroidSkillDockState {
  skillId: string;
  icon: string;
  valueText: string;
  unitText: string;
  badgeText: string;
  accent: SkillAccent;
  progress?: number;
  countdownTo?: number;
  countdownTotalMs?: number;
  onFinish: 'clear' | 'keep';
  onFinishBubble?: Partial<AndroidSkillBubbleState>;
  quickAction?: AndroidSkillDockQuickAction;
}

let activeSkillDock: AndroidSkillDockState | null = null;
let skillDockTimer: number | null = null;
let activeSkillBubble: AndroidSkillBubbleState | null = null;
let skillBubbleTimer: number | null = null;

const SKILL_POSE_WATCHDOG_MS = 600;
let activeSkillStageId: string | null = null;
let skillStageHiddenPeripherals = false;
let skillPoseActive = false;
let skillPoseWatchdogTimer: number | null = null;
let skillFacing: -1 | 1 = 1;
let skillGazeX = 0;
let skillGazeYUp = 0;
let skillMotionState: TeaserWandVisualState | null = null;
let skillVfxInstance: TeaserWandComicVfx | null = null;
let skillVfxLoadingPromise: Promise<TeaserWandComicVfx | null> | null = null;
let skillVfxRafId: number | null = null;
let skillVfxLastTs = 0;
let lastSkillReactAt = 0;
let lastSkillSfxAt = 0;

// ---- Online Visit Multiplayer Side-by-Side Guest State ----
let visitRoomActive = false;
let visitGuestController: AndroidVisitGuestController | null = null;
let visitGuestLoadingPromise: Promise<AndroidVisitGuestController | null> | null = null;
let pendingVisitRoomPayload: AndroidVisitRoomPayload | null = null;
let pendingVisitRelays: Array<Record<string, unknown>> = [];
let visitInitSeq = 0;

const NIGHT_LAMP_DISMISSED_UNTIL_KEY = 'kurocat_night_lamp_dismissed_until_v1';

// ---- 3D & 2D Sailboat Fishing State & Zero-Leak Controller Management ----
let fishingSnapshot: FishingSnapshot = loadFishingSnapshot();
let fishingController: DesktopFishingLike | null = null;
let fishingControllerKind: '3d' | '2d' | null = null;
let fishingControllerEngine: KuroCatEngine3D | KuroCatEngine | null = null;
let fishingLoading3dPromise: Promise<DesktopFishingController | null> | null = null;
let fishingLoading2dPromise: Promise<DesktopFishingController2D | null> | null = null;
let fishingPendingStart = false;
let fishingPersistTimer: number | null = null;
let suppressFishingHostSync = false;
let initialFishingSyncedFromHost = false;
let fishingHydrated = false;

// ---- Rest-Time 1.5h Santa Hat Knitting & One-Time Red-Heart Unlock Bubble ----
let knittingState: KnittingPersistedState = loadKnittingPersisted();
let lastKnittingHostSyncMs = 0;
let initialKnittingSyncedFromHost = false;
let knittingHydrated = false;

function shouldUseGamepadNow(): boolean {
  if (currentGamepadMode === 'on') return true;
  if (currentGamepadMode === 'off') return false;
  return liveGamepadActive;
}

function normalizeCollar(raw: unknown): CollarColorId {
  return raw === 'red' || raw === 'blue' || raw === 'pink' || raw === 'green' ? raw : 'none';
}

function normalizeRenderMode(raw: unknown): RenderMode {
  return raw === '3d' || raw === '3d-flat' ? raw : '2d';
}

function wants3DNow(): boolean {
  if (webgl3dUnavailable) return false;
  if (cafeModeActive || cafePendingStart) return true;
  if (currentSkin.id === 'dafeiyu') return false;
  if (currentSkin.id === 'naiwa') return true;
  const kind = activeWardrobePkg?.characterKind || activeWardrobeMeta?.characterKind;
  if (kind === 'sprite_2d' || Boolean(activeWardrobePkg?.sprite2d)) return false;
  if (kind === 'procedural_3d' || kind === 'glb_3d' || Boolean(activeWardrobePkg?.procedural3d) || Boolean(activeWardrobePkg?.glb3d)) {
    return true;
  }
  return currentRenderMode !== '2d';
}

function getActiveEngine(): KuroCatEngine | KuroCatEngine3D | null {
  return active3d && engine3d ? engine3d : engine;
}

function getActiveCanvas(): HTMLCanvasElement {
  return active3d && engine3d ? canvas3d : canvas;
}

function normalizedToClientPoint(nx: number, ny: number): { clientX: number; clientY: number } {
  const target = getActiveCanvas();
  const rect = target.getBoundingClientRect();
  const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
  const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
  return {
    clientX: rect.left + clampedX * (rect.width || target.clientWidth || 1),
    clientY: rect.top + clampedY * (rect.height || target.clientHeight || 1),
  };
}

interface KuroAndroidHostBridge {
  onTreatEnded?: () => void;
  onTreatEndedWithSession?: (sessionId: number) => void;
  onTreatSyncActive?: (active: boolean, sessionId: number) => void;
  getFishingStateJson?: () => string;
  onFishingStateChanged?: (json: string) => void;
  onFishingDragRequested?: () => void;
  onInteractiveDragRequested?: () => void;
  onCafeStateChanged?: (active: boolean) => void;
  onVisitHostAppearance?: (json: string) => void;
  onVisitGuestTap?: (zone: string) => void;
  getKnittingStateJson?: () => string;
  onKnittingStateChanged?: (json: string) => void;
  onSantaBubbleVisible?: (visible: boolean) => void;
  onMemoryTrimHint?: () => void;
  onOpenSkillRequested?: (skillId: string) => void;
  onSkillDockAction?: (skillId: string, actionId: string) => void;
  onSkillSnapshotResult?: (reqId: string, dataUrl: string) => void;
  onFishCaught?: (json: string) => void;
  onTeaserWandStateChanged?: (json: string) => void;
  onPianoStateChanged?: (json: string) => void;
}

function getAndroidHost(): KuroAndroidHostBridge | undefined {
  return (window as unknown as { KuroAndroidHost?: KuroAndroidHostBridge }).KuroAndroidHost;
}

function hasStrictFishingProgressGain(
  merged: FishingSnapshot,
  baseline: FishingSnapshot,
): boolean {
  return (
    merged.caughtCount > baseline.caughtCount ||
    merged.perfectCount > baseline.perfectCount ||
    merged.typingTotalKeys > baseline.typingTotalKeys ||
    (merged.crownUnlocked && !baseline.crownUnlocked) ||
    (merged.goldRodUnlocked && !baseline.goldRodUnlocked) ||
    (merged.diamondCrownUnlocked && !baseline.diamondCrownUnlocked) ||
    (merged.diamondRodUnlocked && !baseline.diamondRodUnlocked) ||
    (merged.twinCrownUnlocked && !baseline.twinCrownUnlocked) ||
    merged.dexCounts.drumstick > baseline.dexCounts.drumstick ||
    merged.dexCounts.salmon > baseline.dexCounts.salmon ||
    merged.dexCounts.lobster > baseline.dexCounts.lobster ||
    merged.dexCounts.crown > baseline.dexCounts.crown ||
    merged.dexCounts.diamond_crown > baseline.dexCounts.diamond_crown ||
    merged.dexCounts.twin_bond_crown > baseline.dexCounts.twin_bond_crown
  );
}

function hasStrictKnittingProgressGain(
  merged: KnittingPersistedState,
  baseline: KnittingPersistedState,
): boolean {
  return (
    merged.totalSeconds > baseline.totalSeconds + 0.01 ||
    merged.scarfSeconds > baseline.scarfSeconds + 0.01 ||
    merged.sessionsCount > baseline.sessionsCount ||
    (merged.santaHatUnlocked && !baseline.santaHatUnlocked) ||
    (merged.santaHatBubbleDismissed && !baseline.santaHatBubbleDismissed) ||
    (merged.christmasScarfUnlocked && !baseline.christmasScarfUnlocked) ||
    (merged.christmasScarfBubbleDismissed && !baseline.christmasScarfBubbleDismissed)
  );
}

function hydrateProgressFromHostSync(): void {
  const host = getAndroidHost();
  if (!host) {
    fishingHydrated = true;
    knittingHydrated = true;
    return;
  }
  if (typeof host.getFishingStateJson === 'function') {
    try {
      const rawFishing = host.getFishingStateJson();
      if (rawFishing) {
        const parsed = JSON.parse(rawFishing) as Partial<FishingSnapshot>;
        const hostNorm = normalizeFishingSnapshot(parsed);
        const merged = mergeFishingSnapshots(fishingSnapshot, hostNorm);
        merged.active = false;
        fishingSnapshot = merged;
        fishingHydrated = true;
        saveFishingSnapshot(fishingSnapshot);
        if (hasStrictFishingProgressGain(fishingSnapshot, hostNorm)) {
          notifyHostFishingState(fishingSnapshot);
        }
      }
    } catch {
      // Fall back to setSettings() host hydration
    }
  }
  if (typeof host.getKnittingStateJson === 'function') {
    try {
      const rawKnitting = host.getKnittingStateJson();
      if (rawKnitting) {
        const parsed = JSON.parse(rawKnitting) as Partial<KnittingPersistedState>;
        const hostNorm = normalizeKnittingPersisted(parsed);
        knittingState = mergeKnittingPersisted(knittingState, hostNorm);
        knittingHydrated = true;
        saveKnittingPersisted(knittingState);
        if (hasStrictKnittingProgressGain(knittingState, hostNorm)) {
          notifyHostKnittingState(knittingState);
        }
      }
    } catch {
      // Fall back to setSettings() host hydration
    }
  }
}

function notifyHostMemoryTrimHint(): void {
  try {
    getAndroidHost()?.onMemoryTrimHint?.();
  } catch {
    // optional host bridge
  }
}

function notifyHostTreatEnded(sessionId?: number): void {
  try {
    const host = getAndroidHost();
    if (!host) return;
    if (typeof host.onTreatEndedWithSession === 'function' && typeof sessionId === 'number') {
      host.onTreatEndedWithSession(sessionId);
    } else {
      host.onTreatEnded?.();
    }
  } catch {
    // optional host bridge
  }
}

function notifyHostTreatSyncActive(active: boolean, sessionId?: number): void {
  try {
    const host = getAndroidHost();
    if (!host) return;
    if (typeof host.onTreatSyncActive === 'function') {
      host.onTreatSyncActive(
        Boolean(active),
        typeof sessionId === 'number' ? sessionId : treatSessionId,
      );
    }
  } catch {
    // optional host bridge
  }
}

function notifyHostFishingState(snap: FishingSnapshot): void {
  try {
    const host = getAndroidHost();
    if (!host || typeof host.onFishingStateChanged !== 'function') return;
    host.onFishingStateChanged(JSON.stringify(snap));
  } catch {
    // optional host bridge
  }
}

function syncFishingSnapshotToHost(immediate = false): void {
  if (getAndroidHost() && !fishingHydrated) return;
  const payload = cloneFishingSnapshot(fishingSnapshot);
  if (immediate) {
    if (fishingPersistTimer !== null) {
      window.clearTimeout(fishingPersistTimer);
      fishingPersistTimer = null;
    }
    saveFishingSnapshot(payload);
    notifyHostFishingState(payload);
  } else if (fishingPersistTimer === null) {
    fishingPersistTimer = window.setTimeout(() => {
      fishingPersistTimer = null;
      const latest = cloneFishingSnapshot(fishingSnapshot);
      saveFishingSnapshot(latest);
      notifyHostFishingState(latest);
    }, 450);
  }
}

function applyCrownVisibilityToEngines(): void {
  const showTwin = Boolean(
    fishingSnapshot.twinCrownUnlocked && fishingSnapshot.wearTwinCrown,
  );
  const showDiamond = Boolean(
    !showTwin && fishingSnapshot.diamondCrownUnlocked && fishingSnapshot.wearDiamondCrown,
  );
  const showGold = Boolean(
    !showTwin && !showDiamond && fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown,
  );
  const visible = showTwin || showDiamond || showGold;
  const variant: 'gold' | 'diamond' | 'twin' = showTwin
    ? 'twin'
    : showDiamond
      ? 'diamond'
      : 'gold';
  engine3d?.setCrownVisible(visible, variant);
  engine?.setCrownVisible(visible, variant);
}

function isSantaHatActive(): boolean {
  const crownActive = Boolean(
    (fishingSnapshot.twinCrownUnlocked && fishingSnapshot.wearTwinCrown) ||
      (fishingSnapshot.diamondCrownUnlocked && fishingSnapshot.wearDiamondCrown) ||
      (fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown),
  );
  return Boolean(knittingState.santaHatUnlocked && knittingState.wearSantaHat && !crownActive);
}

function isChristmasScarfActive(): boolean {
  return Boolean(
    knittingState.christmasScarfUnlocked &&
      knittingState.wearChristmasScarf &&
      !isNonCatBreedId(currentSkin?.id),
  );
}

function notifyHostKnittingState(state: KnittingPersistedState): void {
  try {
    const host = getAndroidHost();
    if (!host || typeof host.onKnittingStateChanged !== 'function') return;
    host.onKnittingStateChanged(JSON.stringify(normalizeKnittingPersisted(state)));
  } catch {
    // optional host bridge
  }
}

function syncKnittingStateToHost(force = false): void {
  if (getAndroidHost() && !knittingHydrated) return;
  const now = performance.now();
  if (!force && now - lastKnittingHostSyncMs < 15_000) return;
  lastKnittingHostSyncMs = now;
  const clean = normalizeKnittingPersisted(knittingState);
  knittingState = clean;
  saveKnittingPersisted(clean);
  notifyHostKnittingState(clean);
}

function getActiveKnittingUnlockBubbleKind(): 'hat' | 'scarf' | null {
  if (
    currentPrivacyMode ||
    treatActive ||
    fishingSnapshot.active ||
    cafeModeActive ||
    pianoModeActive ||
    teaserWandActive ||
    visitRoomActive ||
    currentEdgePeek !== 'none'
  ) {
    return null;
  }
  if (knittingState.santaHatUnlocked && !knittingState.santaHatBubbleDismissed) return 'hat';
  if (knittingState.christmasScarfUnlocked && !knittingState.christmasScarfBubbleDismissed) {
    return 'scarf';
  }
  return null;
}

function syncSantaHatBubbleUI(): void {
  if (!santaHatBubbleEl) return;
  const kind = getActiveKnittingUnlockBubbleKind();
  if (santaHatBubbleTextEl) {
    santaHatBubbleTextEl.textContent =
      kind === 'scarf' ? t('knitting.scarf_unlock_bubble') : t('knitting.unlock_bubble');
  }
  if (btnSantaHatBubbleCloseEl) {
    btnSantaHatBubbleCloseEl.setAttribute('aria-label', t('knitting.close_title'));
    btnSantaHatBubbleCloseEl.title = t('knitting.close_title');
  }
  const show = kind !== null;
  const wasHidden = santaHatBubbleEl.classList.contains('hidden');
  santaHatBubbleEl.classList.toggle('hidden', !show);
  if (show !== !wasHidden) {
    try {
      getAndroidHost()?.onSantaBubbleVisible?.(show);
    } catch {
      // optional host bridge
    }
  }
}

function dismissSantaHatBubble(): void {
  const kind = getActiveKnittingUnlockBubbleKind();
  if (kind === 'scarf') {
    if (knittingState.christmasScarfBubbleDismissed) {
      syncSantaHatBubbleUI();
      return;
    }
    knittingState = { ...knittingState, christmasScarfBubbleDismissed: true };
    engine3d?.setKnittingState({ christmasScarfBubbleDismissed: true });
    syncKnittingStateToHost(true);
    syncSantaHatBubbleUI();
    return;
  }
  if (knittingState.santaHatBubbleDismissed) {
    syncSantaHatBubbleUI();
    return;
  }
  knittingState = { ...knittingState, santaHatBubbleDismissed: true };
  engine3d?.setKnittingState({ santaHatBubbleDismissed: true });
  syncKnittingStateToHost(true);
  syncSantaHatBubbleUI();
}

function applySantaHatVisibilityToEngines(animate = false): void {
  if (engine3d) {
    if (animate) {
      engine3d.setSantaHatVisible(isSantaHatActive(), true);
    } else {
      engine3d.setKnittingState(knittingState);
    }
  }
  engine?.setSantaHatVisible(isSantaHatActive());
  engine?.setChristmasScarfVisible(isChristmasScarfActive());
  syncSantaHatBubbleUI();
}

function mergeExternalKnittingState(raw: Partial<KnittingPersistedState> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const next = mergeKnittingPersisted(knittingState, raw);
  const prevWear = knittingState.wearSantaHat;
  const prevUnlocked = knittingState.santaHatUnlocked;
  knittingState = next;
  knittingHydrated = true;
  saveKnittingPersisted(next);
  if (
    next.wearSantaHat &&
    next.santaHatUnlocked &&
    (fishingSnapshot.wearCrown || fishingSnapshot.wearDiamondCrown || fishingSnapshot.wearTwinCrown)
  ) {
    fishingSnapshot.wearCrown = false;
    fishingSnapshot.wearDiamondCrown = false;
    fishingSnapshot.wearTwinCrown = false;
    applyCrownVisibilityToEngines();
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    syncFishingSnapshotToHost(true);
  }
  applySantaHatVisibilityToEngines(
    next.santaHatUnlocked === prevUnlocked && next.wearSantaHat !== prevWear,
  );
}

if (btnSantaHatBubbleCloseEl) {
  const onSantaClose = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    dismissSantaHatBubble();
  };
  btnSantaHatBubbleCloseEl.addEventListener('pointerdown', onSantaClose);
  btnSantaHatBubbleCloseEl.addEventListener('click', onSantaClose);
}

function mergeExternalFishingSnapshot(raw: Partial<FishingSnapshot> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const keepActive = Boolean(fishingController?.isActive() || fishingSnapshot.active);
  const hasFullProgressFields =
    'dexCounts' in raw ||
    'caughtCount' in raw ||
    'crownUnlocked' in raw ||
    'goldRodUnlocked' in raw ||
    'diamondCrownUnlocked' in raw ||
    'diamondRodUnlocked' in raw ||
    'twinCrownUnlocked' in raw ||
    'treatBag' in raw ||
    'typingTotalKeys' in raw;
  const incoming = hasFullProgressFields
    ? normalizeFishingSnapshot(raw)
    : normalizeFishingSnapshot({
        ...fishingSnapshot,
        ...raw,
        ingredients: {
          ...fishingSnapshot.ingredients,
          ...(raw.ingredients || {}),
        },
        treatBag: {
          ...fishingSnapshot.treatBag,
          ...(raw.treatBag || {}),
        },
        dexCounts: {
          ...fishingSnapshot.dexCounts,
          ...(raw.dexCounts || {}),
        },
      });
  const merged = mergeFishingSnapshots(fishingSnapshot, incoming);
  merged.active = keepActive;
  fishingSnapshot = merged;
  fishingHydrated = true;
  saveFishingSnapshot(fishingSnapshot);
  if (
    knittingHydrated &&
    ((fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown) ||
      (fishingSnapshot.diamondCrownUnlocked && fishingSnapshot.wearDiamondCrown) ||
      (fishingSnapshot.twinCrownUnlocked && fishingSnapshot.wearTwinCrown)) &&
    knittingState.wearSantaHat
  ) {
    knittingState = { ...knittingState, wearSantaHat: false };
    syncKnittingStateToHost(true);
    applySantaHatVisibilityToEngines(false);
  }
  applyCrownVisibilityToEngines();
  fishingController?.applySnapshotFromStore(fishingSnapshot);
}

hydrateProgressFromHostSync();

function onAndroidTreatFinished(flavor?: string): void {
  consumeFishingTreatOnSnapshot(fishingSnapshot, flavor ?? currentTreatFlavor);
  fishingSnapshot.luckyCastsLeft = 3;
  fishingController?.applySnapshotFromStore(fishingSnapshot);
  fishingController?.onTreatFeedingFinished(true);
  syncFishingSnapshotToHost(true);
}

function stopTreatEnginesSilently(): void {
  suppressTreatEndSync = true;
  try {
    engine?.stopTreatMode();
    engine3d?.stopTreatMode();
  } finally {
    suppressTreatEndSync = false;
  }
}

function getNextNightLamp1800Ts(nowMs = Date.now()): number {
  const next = new Date(nowMs);
  next.setHours(18, 0, 0, 0);
  if (next.getTime() <= nowMs) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime();
}

function isNightLampDismissedToday(): boolean {
  try {
    const raw = localStorage.getItem(NIGHT_LAMP_DISMISSED_UNTIL_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until) || until <= Date.now()) {
      localStorage.removeItem(NIGHT_LAMP_DISMISSED_UNTIL_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function shouldShowAndroidNightLamp(): boolean {
  if (!currentCompanionNightLamp) return false;
  if (
    currentPrivacyMode ||
    treatActive ||
    fishingSnapshot.active ||
    fishingController?.isActive() ||
    cafeModeActive ||
    pianoModeActive ||
    teaserWandActive ||
    currentEdgePeek !== 'none'
  ) {
    return false;
  }
  if (isNonCatBreedId(currentSkin.id) || isOpenPlazaCharacter(activeWardrobePkg, activeWardrobeMeta)) {
    return false;
  }
  const hour = new Date().getHours();
  if (hour < 18 && hour >= 6) return false;
  if (isNightLampDismissedToday()) return false;
  return true;
}

function positionAndroidNightLampClosePill(): boolean {
  if (!companionLampCloseEl || !petStageEl || !androidNightLampLit) return false;
  const activeEngine = getActiveEngine();
  if (!activeEngine) return false;
  const pt = activeEngine.getNightLampTopClientPoint();
  if (!pt) return false;
  const stageRect = petStageEl.getBoundingClientRect();
  if (stageRect.width < 10 || stageRect.height < 10) return false;
  const relX = Math.max(42, Math.min(stageRect.width - 42, pt.x - stageRect.left));
  const relY = Math.max(28, Math.min(stageRect.height - 6, pt.y - stageRect.top - 6));
  companionLampCloseEl.style.left = `${Math.round(relX)}px`;
  companionLampCloseEl.style.top = `${Math.round(relY)}px`;
  const offLabel = t('companion.lamp_close_btn');
  companionLampCloseEl.textContent =
    offLabel && offLabel !== 'companion.lamp_close_btn' ? `× ${offLabel}` : '× 关灯';
  return true;
}

function syncAndroidNightLamp(animate = false): void {
  const next = shouldShowAndroidNightLamp();
  const changed = next !== androidNightLampLit;
  androidNightLampLit = next;
  engine?.setNightLampActive(next, animate && changed && !active3d);
  engine3d?.setNightLampActive(next, animate && changed && active3d);
  if (!next) {
    companionLampCloseEl?.classList.add('hidden');
  } else if (positionAndroidNightLampClosePill()) {
    companionLampCloseEl?.classList.remove('hidden');
  }
}

function dismissAndroidNightLampUntilTomorrow(): void {
  try {
    localStorage.setItem(NIGHT_LAMP_DISMISSED_UNTIL_KEY, String(getNextNightLamp1800Ts()));
  } catch {
    // ignore storage failures
  }
  companionLampCloseEl?.classList.add('hidden');
  syncAndroidNightLamp(true);
}

if (companionLampCloseEl) {
  const onLampOff = (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
    dismissAndroidNightLampUntilTomorrow();
  };
  companionLampCloseEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  companionLampCloseEl.addEventListener('click', onLampOff);
}

if (typeof window !== 'undefined') {
  window.setInterval(() => {
    syncAndroidNightLamp(true);
  }, 30_000);
}

function handleTreatUpdate(source: '2d' | '3d', st: TreatStatusSnapshot): void {
  if (source === '2d' && st.fedCount > lastTreatFedCount2d) {
    lastTreatFedCount2d = st.fedCount;
    if (!st.autoDemo) {
      onAndroidTreatFinished(st.flavor);
    }
  } else if (source === '3d' && st.fedCount > lastTreatFedCount3d) {
    lastTreatFedCount3d = st.fedCount;
    if (!st.autoDemo) {
      onAndroidTreatFinished(st.flavor);
    }
  }

  if (suppressTreatEndSync) return;
  const isActiveSource = source === '3d' ? Boolean(active3d && engine3d) : !(active3d && engine3d);
  if (!isActiveSource) return;
  if (!st.active && treatActive) {
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
  }
}

function buildFishingCallbacks(): DesktopFishingCallbacks {
  return {
    onSnapshotChange(nextSnap) {
      const merged = mergeFishingSnapshots(fishingSnapshot, nextSnap);
      merged.active = Boolean(nextSnap.active);
      fishingSnapshot = merged;
      if (!suppressFishingHostSync) {
        syncFishingSnapshotToHost(true);
      }
    },
    onStartTreatFeeding(flavor) {
      stopFishingAndroid();
      if (currentSkin.id !== 'dafeiyu') {
        bridge.startTreat(flavor);
      }
    },
    onExitRequested() {
      stopFishingAndroid();
    },
    onWearCrownChange(wear) {
      const visible = Boolean(fishingSnapshot.crownUnlocked && wear);
      fishingSnapshot.wearCrown = visible;
      if (visible) {
        fishingSnapshot.wearDiamondCrown = false;
        fishingSnapshot.wearTwinCrown = false;
      }
      if (visible && knittingState.wearSantaHat) {
        knittingState = { ...knittingState, wearSantaHat: false };
        syncKnittingStateToHost(true);
        applySantaHatVisibilityToEngines(false);
      }
      applyCrownVisibilityToEngines();
      syncFishingSnapshotToHost(true);
    },
    onWearDiamondCrownChange(wear) {
      const visible = Boolean(fishingSnapshot.diamondCrownUnlocked && wear);
      fishingSnapshot.wearDiamondCrown = visible;
      if (visible) {
        fishingSnapshot.wearCrown = false;
        fishingSnapshot.wearTwinCrown = false;
      }
      if (visible && knittingState.wearSantaHat) {
        knittingState = { ...knittingState, wearSantaHat: false };
        syncKnittingStateToHost(true);
        applySantaHatVisibilityToEngines(false);
      }
      applyCrownVisibilityToEngines();
      syncFishingSnapshotToHost(true);
    },
    onWearTwinCrownChange(wear) {
      const visible = Boolean(fishingSnapshot.twinCrownUnlocked && wear);
      fishingSnapshot.wearTwinCrown = visible;
      if (visible) {
        fishingSnapshot.wearCrown = false;
        fishingSnapshot.wearDiamondCrown = false;
      }
      if (visible && knittingState.wearSantaHat) {
        knittingState = { ...knittingState, wearSantaHat: false };
        syncKnittingStateToHost(true);
        applySantaHatVisibilityToEngines(false);
      }
      applyCrownVisibilityToEngines();
      syncFishingSnapshotToHost(true);
    },
    onDragWindowRequested() {
      if (currentHostRole !== 'overlay') return;
      try {
        const host = getAndroidHost();
        if (typeof host?.onInteractiveDragRequested === 'function') {
          host.onInteractiveDragRequested();
        } else {
          host?.onFishingDragRequested?.();
        }
      } catch {
        // optional host bridge
      }
    },
    onLiveFishCaught(ev) {
      try {
        getAndroidHost()?.onFishCaught?.(JSON.stringify(ev));
      } catch {
        // optional host bridge
      }
    },
    isSoundMuted() {
      return currentAudioMuted || !currentSoundEnabled;
    },
    getSoundVolume() {
      return currentSoundVolume;
    },
  };
}

// ---- 3D Cat Café Mode (Lazy-Loaded) ----

function notifyHostCafeState(active: boolean): void {
  try {
    getAndroidHost()?.onCafeStateChanged?.(Boolean(active));
  } catch {
    // optional host bridge
  }
}

function disposeCafeController(): void {
  const wasActive = cafeModeActive;
  if (cafeController) {
    try {
      cafeController.dispose();
    } catch {
      // ignore dispose errors
    }
    cafeController = null;
    cafeControllerEngine = null;
  }
  cafeModeActive = false;
  cafePendingStart = false;
  if (!fishingSnapshot.active) {
    engine3d?.setExternalRenderHook(null);
  }
  if (wasActive) {
    notifyHostCafeState(false);
    notifyHostMemoryTrimHint();
  }
}

function stopCafeAndroid(): void {
  const wasActive = cafeModeActive || Boolean(cafeController?.isActive());
  cafePendingStart = false;
  if (cafeController?.isActive()) {
    cafeController.stop();
  }
  cafeModeActive = false;
  if (!fishingSnapshot.active && !pianoModeActive) {
    engine3d?.setExternalRenderHook(null);
  }
  if (wasActive) {
    notifyHostCafeState(false);
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
    if (currentRenderMode === '2d' && active3d) {
      activateRenderEngine();
    }
  }
}

async function ensureCafeController(): Promise<DesktopCafeController | null> {
  if (!engine3d || !cafeHudCanvasEl || !cafeTopBarEl) return null;
  if (cafeController && cafeControllerEngine === engine3d) {
    return cafeController;
  }
  if (cafeController) {
    disposeCafeController();
  }
  if (!cafeLoadingPromise) {
    const targetEngine = engine3d;
    cafeLoadingPromise = import('./catCafeDesktop')
      .then(({ DesktopCafeController: CafeCtor }) => {
        if (!engine3d || engine3d !== targetEngine || engine3d.isContextLost()) {
          return null;
        }
        const ctrl = new CafeCtor(engine3d, cafeHudCanvasEl, cafeTopBarEl, {
          onExitRequested: () => stopCafeAndroid(),
          onDragWindowRequested: () => {
            if (currentHostRole !== 'overlay') return;
            try {
              const host = getAndroidHost();
              if (typeof host?.onInteractiveDragRequested === 'function') {
                host.onInteractiveDragRequested();
              } else {
                host?.onFishingDragRequested?.();
              }
            } catch {
              // optional host bridge
            }
          },
          isSoundMuted: () => currentAudioMuted || !currentSoundEnabled,
          getSoundVolume: () => currentSoundVolume,
          isPrivacyActive: () => currentPrivacyMode,
        });
        // Bind touch pointerdown on Café drag pill so dragging works smoothly on Android touchscreens
        const dragBtn = cafeTopBarEl.querySelector('.kc-cafe-drag-btn');
        if (dragBtn) {
          dragBtn.addEventListener('pointerdown', (ev) => {
            ev.stopPropagation();
            if (currentHostRole !== 'overlay') return;
            try {
              const host = getAndroidHost();
              if (typeof host?.onInteractiveDragRequested === 'function') {
                host.onInteractiveDragRequested();
              } else {
                host?.onFishingDragRequested?.();
              }
            } catch {
              // optional host bridge
            }
          });
        }
        cafeController = ctrl;
        cafeControllerEngine = engine3d;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load 3D cafe module:', err);
        return null;
      })
      .finally(() => {
        cafeLoadingPromise = null;
      });
  }
  return await cafeLoadingPromise;
}

function isCafeUnsupportedNow(): boolean {
  return currentSkin.id === 'dafeiyu' || isOpenPlazaCharacter(activeWardrobePkg, activeWardrobeMeta);
}

async function startCafeAndroid(): Promise<void> {
  if (currentPrivacyMode || memoryTrimmedOffscreen || webgl3dUnavailable || isCafeUnsupportedNow()) {
    cafePendingStart = false;
    notifyHostCafeState(false);
    return;
  }
  cancelPetBurst();
  engine3d?.cancelHandover();
  if (cafeModeActive) {
    stopCafeAndroid();
  }
  if (treatActive) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
  }
  if (fishingSnapshot.active || fishingController?.isActive()) {
    stopFishingAndroid();
  }
  if (pianoModeActive || pianoController?.isActive()) {
    stopPianoAndroid();
  }
  if (teaserWandActive || teaserWandController?.isActive()) {
    stopTeaserWandAndroid('switch_mode');
  }
  if (activeSkillStageId || skillPoseActive) {
    forceReleaseSkillStageAndroid();
  }
  applyEdgePeek('none');
  if (!engine3d || !active3d) {
    cafePendingStart = true;
    activateRenderEngine();
    return;
  }
  const ctrl = await ensureCafeController();
  if (!ctrl || !engine3d || !active3d || currentPrivacyMode || memoryTrimmedOffscreen || isCafeUnsupportedNow()) {
    cafePendingStart = false;
    notifyHostCafeState(false);
    return;
  }
  cafePendingStart = false;
  cafeModeActive = true;
  ctrl.syncAudioSettings();
  ctrl.start();
  syncAndroidNightLamp(false);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
  notifyHostCafeState(true);
}

// ---- Edge-Peek Support ----

function normalizeEdgePeek(raw: unknown): 'none' | 'left' | 'right' {
  return raw === 'left' || raw === 'right' ? raw : 'none';
}

function applyEdgePeek(side: 'none' | 'left' | 'right'): void {
  const next = normalizeEdgePeek(side);
  currentEdgePeek = next;
  engine3d?.setPeekEdge(next);
  engine?.setPeekEdge(next);
  syncAndroidNightLamp(false);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
}

function applyEdgePeekPreview(side: 'none' | 'left' | 'right'): void {
  const next = normalizeEdgePeek(side);
  engine3d?.setPeekPreview(next);
  engine?.setPeekPreview(next);
}

// ---- 3D/2D Teaser Wand Mode (Lazy-Loaded) ----

function notifyHostTeaserWandState(snap: TeaserWandSnapshot): void {
  try {
    getAndroidHost()?.onTeaserWandStateChanged?.(JSON.stringify(snap));
  } catch {
    // optional host bridge
  }
}

function resetTeaserWandCanvasOffset(): void {
  canvas.style.transform = '';
  canvas3d.style.transform = '';
}

function stopTeaserWandAndroid(reason: TeaserWandSnapshot['exitReason'] = 'manual'): void {
  teaserWandInitSeq += 1;
  const wasActive = teaserWandActive || Boolean(teaserWandController?.isActive());
  teaserWandActive = false;
  if (teaserWandController?.isActive()) {
    teaserWandController.stop(reason);
  }
  resetTeaserWandCanvasOffset();
  engine3d?.setDeskPeripheralsHidden(false);
  engine?.setDeskPeripheralsHidden(false);
  if (wasActive) {
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
    notifyHostMemoryTrimHint();
  }
}

function disposeTeaserWandController(): void {
  stopTeaserWandAndroid('switch_mode');
  if (teaserWandController) {
    teaserWandController.dispose();
    teaserWandController = null;
  }
}

async function startTeaserWandAndroid(hideHud = false): Promise<void> {
  if (currentPrivacyMode || memoryTrimmedOffscreen || !teaserWandCanvasEl || !teaserWandHudEl) {
    return;
  }
  if (teaserWandActive && teaserWandController?.isActive()) {
    teaserWandController.setHideHud(Boolean(hideHud));
    return;
  }

  cancelPetBurst();
  engine3d?.cancelHandover();
  applyEdgePeek('none');
  if (treatActive) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
  }
  if (fishingSnapshot.active || fishingController?.isActive()) {
    stopFishingAndroid();
  }
  if (cafeModeActive || cafeController?.isActive()) {
    stopCafeAndroid();
  }
  if (pianoModeActive || pianoController?.isActive()) {
    stopPianoAndroid();
  }
  if (activeSkillStageId || skillPoseActive) {
    forceReleaseSkillStageAndroid();
  }

  const seq = ++teaserWandInitSeq;
  if (!teaserWandController) {
    if (!teaserWandLoadingPromise) {
      teaserWandLoadingPromise = import('./androidTeaserWand')
        .then(({ AndroidTeaserWandController: WandCtor }) => {
          if (!teaserWandCanvasEl || !teaserWandHudEl) return null;
          const ctrl = new WandCtor(teaserWandCanvasEl, teaserWandHudEl, {
            onVisualsUpdate: (visuals) => {
              engine3d?.setTeaserWandVisuals(visuals);
              engine?.setTeaserWandVisuals(visuals);
            },
            onCatOffsetUpdate: (dx, dy) => {
              const tf = Math.abs(dx) < 0.2 && Math.abs(dy) < 0.2
                ? ''
                : `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
              if (active3d && engine3d) {
                canvas3d.style.transform = tf;
                canvas.style.transform = '';
              } else {
                canvas.style.transform = tf;
                canvas3d.style.transform = '';
              }
            },
            onSnapshotChanged: (snap) => {
              notifyHostTeaserWandState(snap);
            },
            onExitRequested: () => {
              teaserWandActive = false;
              resetTeaserWandCanvasOffset();
              engine3d?.setDeskPeripheralsHidden(false);
              engine?.setDeskPeripheralsHidden(false);
              syncAndroidNightLamp(false);
              syncSantaHatBubbleUI();
              syncSkillOverlayVisibility();
              notifyHostMemoryTrimHint();
            },
            onWallBonk: () => {
              if (!currentPrivacyMode) {
                catAudio.playBoopSneeze();
                if (active3d && engine3d) engine3d.triggerBoopDemo();
                else engine?.triggerBoopDemo();
              }
            },
            onCatch: () => {
              if (!currentPrivacyMode) {
                catAudio.playAgentNotice('done');
              }
            },
            onPounce: () => {
              if (!currentPrivacyMode) {
                catAudio.playSoftLand();
              }
            },
          });
          ctrl.setDisplaySleeping(displaySleeping);
          teaserWandController = ctrl;
          return ctrl;
        })
        .catch((err) => {
          console.error('[KuroCat-Android] failed to load Teaser Wand module:', err);
          return null;
        })
        .finally(() => {
          teaserWandLoadingPromise = null;
        });
    }
    await teaserWandLoadingPromise;
  }

  if (seq !== teaserWandInitSeq || !teaserWandController || currentPrivacyMode || memoryTrimmedOffscreen) {
    return;
  }

  teaserWandActive = true;
  engine3d?.setDeskPeripheralsHidden(true);
  engine?.setDeskPeripheralsHidden(true);
  teaserWandController.setDisplaySleeping(displaySleeping);
  teaserWandController.start(Boolean(hideHud));
  syncAndroidNightLamp(false);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
}

// ---- 3D/2D Classical Grand Piano Mode (Lazy-Loaded) ----

function notifyHostPianoState(snap: AndroidPianoSnapshot): void {
  if (suppressPianoHostSync) return;
  try {
    getAndroidHost()?.onPianoStateChanged?.(JSON.stringify(snap));
  } catch {
    // optional host bridge
  }
}

function disposePianoController(handoff = false): void {
  const prevKind = pianoControllerKind;
  const wasActive = pianoModeActive || Boolean(pianoController?.isActive());
  if (pianoController) {
    suppressPianoHostSync = handoff;
    try {
      if (handoff) {
        pianoController.stop();
      } else {
        pianoController.dispose();
      }
    } catch {
      // ignore dispose errors
    } finally {
      suppressPianoHostSync = false;
    }
    if (!handoff) {
      pianoController = null;
    }
    pianoControllerKind = null;
    pianoControllerEngine = null;
  }
  if (prevKind === '3d' || prevKind === null) {
    if (!fishingSnapshot.active && !cafeModeActive) {
      engine3d?.setExternalRenderHook(null);
    }
  }
  if (prevKind === '2d' || prevKind === null) {
    if (!fishingSnapshot.active) {
      engine?.setFishing2DHook(null);
    }
  }
  if (handoff) {
    pianoPendingStart = true;
    return;
  }
  pianoPendingStart = false;
  pianoPendingOpts = undefined;
  pianoModeActive = false;
  if (wasActive) {
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
    notifyHostMemoryTrimHint();
  }
}

function stopPianoAndroid(): void {
  disposePianoController(false);
}

async function ensurePianoController(): Promise<AndroidPianoController | null> {
  if (!pianoTopBarEl) return null;
  if (pianoController) return pianoController;
  if (!pianoLoadingPromise) {
    pianoLoadingPromise = import('./androidPianoHelper')
      .then(({ AndroidPianoController: PianoCtor }) => {
        if (!pianoTopBarEl) return null;
        const ctrl = new PianoCtor(pianoTopBarEl, {
          onExitRequested: () => stopPianoAndroid(),
          onDragWindowRequested: () => {
            if (currentHostRole !== 'overlay') return;
            try {
              const host = getAndroidHost();
              if (typeof host?.onInteractiveDragRequested === 'function') {
                host.onInteractiveDragRequested();
              } else {
                host?.onFishingDragRequested?.();
              }
            } catch {
              // optional host bridge
            }
          },
          onSnapshotChanged: (snap) => {
            notifyHostPianoState(snap);
          },
          isSoundMuted: () => currentAudioMuted || !currentSoundEnabled,
          getSoundVolume: () => currentSoundVolume,
          isPrivacyActive: () => currentPrivacyMode,
          getCurrentBreedId: () => currentSkin.id,
        });
        ctrl.setDisplaySleeping(displaySleeping);
        pianoController = ctrl;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load Piano module:', err);
        return null;
      })
      .finally(() => {
        pianoLoadingPromise = null;
      });
  }
  return await pianoLoadingPromise;
}

async function startPianoAndroid(opts?: AndroidPianoStartOptions): Promise<void> {
  if (memoryTrimmedOffscreen || !pianoTopBarEl) {
    pianoPendingStart = false;
    return;
  }

  cancelPetBurst();
  engine3d?.cancelHandover();
  applyEdgePeek('none');
  if (treatActive) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
  }
  if (fishingSnapshot.active || fishingController?.isActive()) {
    stopFishingAndroid();
  }
  if (cafeModeActive || cafeController?.isActive()) {
    stopCafeAndroid();
  }
  if (teaserWandActive || teaserWandController?.isActive()) {
    stopTeaserWandAndroid('switch_mode');
  }
  if (activeSkillStageId || skillPoseActive) {
    forceReleaseSkillStageAndroid();
  }

  const use3d = wants3DNow();
  if (use3d) {
    if (!engine3d || !active3d) {
      pianoPendingStart = true;
      pianoPendingOpts = opts;
      activateRenderEngine();
      return;
    }
    const ctrl = await ensurePianoController();
    if (!ctrl || !engine3d || !active3d || memoryTrimmedOffscreen) {
      pianoPendingStart = false;
      return;
    }
    pianoPendingStart = false;
    pianoPendingOpts = undefined;
    const ok = await ctrl.mountAndStart({ kind: '3d', engine: engine3d, canvas: canvas3d }, opts);
    if (!ok) return;
    pianoModeActive = true;
    pianoControllerKind = '3d';
    pianoControllerEngine = engine3d;
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
    return;
  }

  if (active3d || !engine) {
    pianoPendingStart = true;
    pianoPendingOpts = opts;
    activateRenderEngine();
    const loaded = await ensureEngine2D();
    if (!loaded || wants3DNow() || memoryTrimmedOffscreen) {
      pianoPendingStart = false;
      return;
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    syncEngine2DState();
    if (!displaySleeping) {
      loaded.start();
    }
  }

  const ctrl = await ensurePianoController();
  if (!ctrl || !engine || active3d || memoryTrimmedOffscreen) {
    pianoPendingStart = false;
    return;
  }
  pianoPendingStart = false;
  pianoPendingOpts = undefined;
  const ok = await ctrl.mountAndStart({ kind: '2d', engine, canvas }, opts);
  if (!ok) return;
  pianoModeActive = true;
  pianoControllerKind = '2d';
  pianoControllerEngine = engine;
  syncAndroidNightLamp(false);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
}

// ---- Skill Dock, Overhead Skill Bubble, Stage Bridge, VFX & Snapshot Capture ----

function normalizeSkillAccent(raw: unknown): SkillAccent {
  if (raw === 'sky' || raw === 'amber' || raw === 'lime' || raw === 'rose') return raw;
  return 'violet';
}

function formatSkillCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(Number.isFinite(remainingMs) ? remainingMs / 1000 : 0));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = m < 10 ? `0${m}` : String(m);
  const ss = s < 10 ? `0${s}` : String(s);
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function isSkillDockSuppressed(): boolean {
  return Boolean(
    currentPrivacyMode ||
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive ||
      treatActive ||
      currentEdgePeek !== 'none',
  );
}

function requestOpenSkill(skillId: string): void {
  const clean = (skillId || '').trim();
  if (!clean) return;
  try {
    getAndroidHost()?.onOpenSkillRequested?.(clean);
  } catch {
    // optional host bridge
  }
}

function stopSkillDockTimer(): void {
  if (skillDockTimer !== null) {
    window.clearInterval(skillDockTimer);
    skillDockTimer = null;
  }
}

function renderSkillDockPill(): void {
  if (!skillDockPillEl) return;
  if (!activeSkillDock || isSkillDockSuppressed()) {
    skillDockPillEl.classList.add('hidden');
    return;
  }

  const slot = activeSkillDock;
  let valueText = slot.valueText;
  let progress = slot.progress;

  if (typeof slot.countdownTo === 'number' && Number.isFinite(slot.countdownTo)) {
    const rem = slot.countdownTo - Date.now();
    valueText = formatSkillCountdown(Math.max(0, rem));
    if (typeof slot.countdownTotalMs === 'number' && slot.countdownTotalMs > 0) {
      progress = Math.max(0, Math.min(1, 1 - Math.max(0, rem) / slot.countdownTotalMs));
    }
  }

  skillDockPillEl.dataset.accent = slot.accent;
  skillDockPillEl.textContent = '';

  const mainEl = document.createElement('div');
  mainEl.className = 'kc-sd-main';
  mainEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  mainEl.addEventListener('click', (ev) => {
    ev.stopPropagation();
    requestOpenSkill(slot.skillId);
  });

  if (slot.icon) {
    const ico = document.createElement('span');
    ico.className = 'kc-sd-ico';
    ico.textContent = slot.icon;
    mainEl.appendChild(ico);
  }
  const valEl = document.createElement('span');
  valEl.className = 'kc-sd-val';
  valEl.textContent = valueText;
  mainEl.appendChild(valEl);

  if (slot.unitText) {
    const unitEl = document.createElement('span');
    unitEl.className = 'kc-sd-unit';
    unitEl.textContent = slot.unitText;
    mainEl.appendChild(unitEl);
  }
  if (slot.badgeText) {
    const badgeEl = document.createElement('span');
    badgeEl.className = 'kc-sd-badge';
    badgeEl.textContent = slot.badgeText;
    mainEl.appendChild(badgeEl);
  }

  skillDockPillEl.appendChild(mainEl);

  if (slot.quickAction) {
    const qa = slot.quickAction;
    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'kc-sd-act';
    actBtn.textContent = qa.label;
    actBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    actBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      triggerSkillDockQuickAction();
    });
    skillDockPillEl.appendChild(actBtn);
  }

  if (typeof progress === 'number' && Number.isFinite(progress)) {
    const track = document.createElement('div');
    track.className = 'kc-sd-prog';
    const fill = document.createElement('div');
    fill.className = 'kc-sd-prog-fill';
    fill.style.width = `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`;
    track.appendChild(fill);
    skillDockPillEl.appendChild(track);
  }

  skillDockPillEl.classList.remove('hidden');
}

function triggerSkillDockQuickAction(): void {
  const slot = activeSkillDock;
  if (!slot || !slot.quickAction) return;
  const qa = slot.quickAction;
  if (qa.reaction) triggerSkillReactionAndroid(qa.reaction);
  if (qa.sfx) playSkillSfxAndroid(qa.sfx);
  try {
    const host = getAndroidHost();
    if (typeof host?.onSkillDockAction === 'function') {
      host.onSkillDockAction(slot.skillId, qa.id);
    } else if (!qa.reaction && !qa.sfx) {
      requestOpenSkill(slot.skillId);
    }
  } catch {
    // optional host bridge
  }
}

function tickSkillDockCountdown(): void {
  const slot = activeSkillDock;
  if (!slot || typeof slot.countdownTo !== 'number') {
    stopSkillDockTimer();
    return;
  }
  const rem = slot.countdownTo - Date.now();
  if (rem <= 0) {
    stopSkillDockTimer();
    const finishBubble = slot.onFinishBubble;
    const skillId = slot.skillId;
    if (slot.onFinish === 'keep') {
      slot.valueText = '00:00';
      slot.countdownTo = undefined;
      slot.progress = 1;
      renderSkillDockPill();
    } else {
      clearSkillDockAndroid();
    }
    if (finishBubble && finishBubble.title) {
      showSkillOverheadBubbleAndroid({
        skillId,
        icon: finishBubble.icon || '✨',
        title: finishBubble.title,
        sub: finishBubble.sub || '',
        actionLabel: finishBubble.actionLabel || '',
        accent: finishBubble.accent || slot.accent,
        ttlMs: finishBubble.ttlMs || 12_000,
      });
    }
    return;
  }
  renderSkillDockPill();
}

function setSkillDockAndroid(skillId: string, p: Record<string, unknown>): void {
  stopSkillDockTimer();
  const countdownToRaw = typeof p.countdownTo === 'number' && Number.isFinite(p.countdownTo)
    ? Math.round(p.countdownTo)
    : undefined;
  const now = Date.now();
  const countdownTotalMs =
    countdownToRaw && countdownToRaw > now
      ? typeof p.totalMs === 'number' && p.totalMs > 0
        ? p.totalMs
        : typeof p.startedAt === 'number' && p.startedAt < countdownToRaw
          ? countdownToRaw - p.startedAt
          : countdownToRaw - now
      : undefined;

  const rawQa = p.quickAction && typeof p.quickAction === 'object'
    ? (p.quickAction as Record<string, unknown>)
    : null;
  const quickAction: AndroidSkillDockQuickAction | undefined =
    rawQa && typeof rawQa.label === 'string' && rawQa.label.trim()
      ? {
          id: String(rawQa.id || rawQa.actionId || 'action').slice(0, 32),
          label: rawQa.label.trim().slice(0, 12),
          reaction: typeof rawQa.reaction === 'string' ? rawQa.reaction : undefined,
          sfx: typeof rawQa.sfx === 'string' ? rawQa.sfx : undefined,
        }
      : undefined;

  const rawFb = p.onFinishBubble && typeof p.onFinishBubble === 'object'
    ? (p.onFinishBubble as Record<string, unknown>)
    : null;
  const onFinishBubble =
    rawFb && typeof (rawFb.title ?? rawFb.text) === 'string'
      ? {
          icon: typeof rawFb.icon === 'string' ? rawFb.icon.slice(0, 6) : '✨',
          title: String(rawFb.title ?? rawFb.text).trim().slice(0, 72),
          sub: typeof rawFb.sub === 'string' ? rawFb.sub.trim().slice(0, 84) : '',
          actionLabel: typeof rawFb.actionLabel === 'string' ? rawFb.actionLabel.trim().slice(0, 18) : '',
          accent: normalizeSkillAccent(rawFb.accent),
          ttlMs: typeof rawFb.ttlMs === 'number' ? rawFb.ttlMs : 12_000,
        }
      : undefined;

  const rawVal = p.value ?? p.valueText ?? p.label ?? p.title ?? '';
  activeSkillDock = {
    skillId: skillId || String(p.skillId || ''),
    icon: typeof p.icon === 'string' ? p.icon.trim().slice(0, 6) : '✨',
    valueText: String(rawVal).trim().slice(0, 32) || (countdownToRaw ? formatSkillCountdown(countdownToRaw - now) : ''),
    unitText: String(p.unit ?? p.unitText ?? '').trim().slice(0, 12),
    badgeText: String(p.badge ?? p.badgeText ?? '').trim().slice(0, 14),
    accent: normalizeSkillAccent(p.accent),
    progress:
      typeof p.progress === 'number' && Number.isFinite(p.progress)
        ? Math.max(0, Math.min(1, p.progress))
        : undefined,
    countdownTo: countdownToRaw,
    countdownTotalMs,
    onFinish: p.onFinish === 'keep' ? 'keep' : 'clear',
    onFinishBubble,
    quickAction,
  };

  renderSkillDockPill();
  if (countdownToRaw) {
    skillDockTimer = window.setInterval(tickSkillDockCountdown, 500);
  }
}

function clearSkillDockAndroid(skillId?: string): void {
  if (skillId && activeSkillDock && activeSkillDock.skillId && activeSkillDock.skillId !== skillId) {
    return;
  }
  stopSkillDockTimer();
  activeSkillDock = null;
  renderSkillDockPill();
}

function stopSkillBubbleTimer(): void {
  if (skillBubbleTimer !== null) {
    window.clearInterval(skillBubbleTimer);
    skillBubbleTimer = null;
  }
}

function renderSkillOverheadBubble(): void {
  if (!skillOverheadBubbleEl) return;
  if (!activeSkillBubble || currentPrivacyMode) {
    skillOverheadBubbleEl.classList.add('hidden');
    return;
  }
  const b = activeSkillBubble;
  skillOverheadBubbleEl.dataset.accent = b.accent;
  skillOverheadBubbleEl.textContent = '';

  const ico = document.createElement('span');
  ico.className = 'kc-sb-ico';
  ico.textContent = b.icon || '✨';
  skillOverheadBubbleEl.appendChild(ico);

  const body = document.createElement('div');
  body.className = 'kc-sb-body';
  const titleEl = document.createElement('span');
  titleEl.className = 'kc-sb-title';
  titleEl.textContent = b.title;
  body.appendChild(titleEl);
  if (b.sub) {
    const subEl = document.createElement('span');
    subEl.className = 'kc-sb-sub';
    subEl.textContent = b.sub;
    body.appendChild(subEl);
  }
  skillOverheadBubbleEl.appendChild(body);

  if (b.actionLabel) {
    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'kc-sb-act';
    actBtn.textContent = b.actionLabel;
    actBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    actBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const targetId = b.skillId;
      dismissSkillOverheadBubbleAndroid();
      requestOpenSkill(targetId);
    });
    skillOverheadBubbleEl.appendChild(actBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kc-sb-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Dismiss');
  closeBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  closeBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    dismissSkillOverheadBubbleAndroid();
  });
  skillOverheadBubbleEl.appendChild(closeBtn);

  const ttlTrack = document.createElement('div');
  ttlTrack.className = 'kc-sb-ttl';
  const ttlFill = document.createElement('div');
  ttlFill.className = 'kc-sb-ttl-fill';
  const pct = b.sticky ? 100 : Math.max(0, Math.min(100, (b.remainingMs / Math.max(1, b.ttlMs)) * 100));
  ttlFill.style.width = `${pct}%`;
  ttlTrack.appendChild(ttlFill);
  skillOverheadBubbleEl.appendChild(ttlTrack);

  skillOverheadBubbleEl.onclick = (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('button')) return;
    ev.stopPropagation();
    const targetId = b.skillId;
    dismissSkillOverheadBubbleAndroid();
    requestOpenSkill(targetId);
  };
  skillOverheadBubbleEl.onpointerdown = (ev) => ev.stopPropagation();

  skillOverheadBubbleEl.classList.remove('hidden');
}

function showSkillOverheadBubbleAndroid(input: {
  skillId?: string;
  icon?: string;
  title?: string;
  sub?: string;
  actionLabel?: string;
  accent?: unknown;
  ttlMs?: number;
  sticky?: boolean;
}): void {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 72);
  if (!title) return;
  stopSkillBubbleTimer();
  const ttlMs = Math.max(2000, Math.min(60_000, Math.round(input.ttlMs ?? 12_000)));
  activeSkillBubble = {
    skillId: String(input.skillId || '').trim().slice(0, 64),
    icon: String(input.icon || '✨').trim().slice(0, 6) || '✨',
    title,
    sub: String(input.sub || '').replace(/\s+/g, ' ').trim().slice(0, 84),
    actionLabel: String(input.actionLabel || '').trim().slice(0, 18),
    accent: normalizeSkillAccent(input.accent),
    ttlMs,
    remainingMs: ttlMs,
    sticky: Boolean(input.sticky),
  };
  renderSkillOverheadBubble();
  if (!activeSkillBubble.sticky) {
    skillBubbleTimer = window.setInterval(() => {
      if (!activeSkillBubble || currentPrivacyMode) return;
      activeSkillBubble.remainingMs -= 120;
      const fill = skillOverheadBubbleEl?.querySelector<HTMLElement>('.kc-sb-ttl-fill');
      if (fill) {
        fill.style.width = `${Math.max(0, (activeSkillBubble.remainingMs / Math.max(1, activeSkillBubble.ttlMs)) * 100)}%`;
      }
      if (activeSkillBubble.remainingMs <= 0) {
        dismissSkillOverheadBubbleAndroid();
      }
    }, 120);
  }
}

function dismissSkillOverheadBubbleAndroid(skillId?: string): void {
  if (skillId && activeSkillBubble && activeSkillBubble.skillId && activeSkillBubble.skillId !== skillId) {
    return;
  }
  stopSkillBubbleTimer();
  activeSkillBubble = null;
  renderSkillOverheadBubble();
}

function syncSkillOverlayVisibility(): void {
  renderSkillDockPill();
  renderSkillOverheadBubble();
}

function triggerSkillReactionAndroid(actionRaw: string, durationMs = 2400): void {
  if (
    currentPrivacyMode ||
    fishingSnapshot.active ||
    cafeModeActive ||
    pianoModeActive ||
    teaserWandActive ||
    treatActive
  ) {
    return;
  }
  const now = performance.now();
  if (now - lastSkillReactAt < 420) return;
  lastSkillReactAt = now;

  const action = actionRaw.trim().toLowerCase();
  const dur = Math.max(800, Math.min(6000, Math.round(durationMs)));
  const use3d = Boolean(active3d && engine3d);

  switch (action) {
    case 'happy':
      if (use3d) engine3d!.triggerHappyDemo(dur / 1000);
      else engine?.triggerHappyDemo(dur);
      break;
    case 'celebrate':
    case 'cheer':
    case 'bounce':
    case 'jump':
      if (use3d) engine3d!.triggerCheerDemo();
      else engine?.triggerCheerDemo();
      break;
    case 'wave':
      if (use3d) engine3d!.triggerWaveDemo();
      else engine?.triggerWaveDemo();
      break;
    case 'surprised':
    case 'curious':
      if (use3d) engine3d!.triggerCuriousDemo(dur / 1000);
      else engine?.triggerCuriousDemo(dur);
      break;
    case 'sleep':
      if (use3d) engine3d!.triggerSleepDemo();
      else engine?.triggerSleepDemo();
      break;
    case 'sleepy':
    case 'doze':
      if (use3d) engine3d!.triggerDozeDemo();
      else engine?.triggerDozeDemo();
      break;
    case 'yawn':
      if (use3d) engine3d!.triggerYawnDemo();
      else engine?.triggerYawnDemo();
      break;
    case 'stretch':
      if (use3d) engine3d!.triggerStretchDemo();
      else engine?.triggerStretchDemo();
      break;
    case 'groom':
      if (use3d) engine3d!.triggerGroomDemo();
      else engine?.triggerGroomDemo();
      break;
    case 'knead':
      if (use3d) engine3d!.triggerKneadDemo();
      else engine?.triggerKneadDemo();
      break;
    case 'slow_blink':
      if (use3d) engine3d!.triggerSlowBlinkDemo();
      else engine?.triggerSlowBlinkDemo();
      break;
    case 'pet':
    case 'chin_scratch':
      if (use3d) engine3d!.triggerChinScratchDemo(dur / 1000);
      else engine?.triggerChinScratchDemo(dur);
      break;
    case 'boop':
      if (use3d) engine3d!.triggerBoopDemo();
      else engine?.triggerBoopDemo();
      break;
    case 'angry':
    case 'cross':
      if (use3d) engine3d!.triggerCrossDemo();
      else engine?.triggerCrossDemo();
      break;
    case 'poke':
    case 'tail_poke':
      if (use3d) engine3d!.triggerTailPokeDemo();
      else engine?.triggerTailPokeDemo();
      break;
    case 'tail_pat':
      if (use3d) engine3d!.triggerTailPatDemo();
      else engine?.triggerTailPatDemo();
      break;
    case 'purr':
      if (isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta)) {
        if (use3d) engine3d!.triggerSoftPurr(dur / 1000);
        else engine?.triggerSoftPurr(dur);
      }
      break;
    case 'wake':
      if (use3d) engine3d!.triggerWakeDemo();
      else engine?.triggerWakeDemo();
      break;
    case 'dizzy':
      if (use3d) engine3d!.triggerDizzyDemo(dur / 1000);
      else engine?.triggerDizzyDemo(dur);
      break;
    case 'scruff':
      if (use3d) engine3d!.triggerScruffDemo(dur / 1000);
      else engine?.triggerScruffDemo(dur);
      break;
    case 'tap':
      tapVk(0x41, 0, 95);
      break;
    default:
      if (use3d) engine3d!.triggerHappyDemo(dur / 1000);
      else engine?.triggerHappyDemo(dur);
      break;
  }
}

function playSkillSfxAndroid(soundRaw: string): void {
  if (currentPrivacyMode) return;
  const now = performance.now();
  if (now - lastSkillSfxAt < 260) return;
  lastSkillSfxAt = now;

  const sound = soundRaw.trim().toLowerCase();
  switch (sound) {
    case 'happy':
    case 'chime':
    case 'done':
    case 'bell':
    case 'success':
      catAudio.playAgentNotice('done');
      break;
    case 'notice':
    case 'waiting':
    case 'ping':
      catAudio.playAgentNotice('waiting');
      break;
    case 'alert':
    case 'error':
    case 'warn':
      catAudio.playAgentNotice('error');
      break;
    case 'sneeze':
    case 'boop':
      catAudio.playBoopSneeze();
      break;
    case 'meow':
      catAudio.playTailFlick(false);
      break;
    case 'purr':
      if (isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta)) {
        if (active3d && engine3d) engine3d.triggerSoftPurr(1.8);
        else engine?.triggerSoftPurr(1800);
      }
      break;
    case 'land':
    case 'thump':
    case 'bounce':
      catAudio.playSoftLand();
      break;
    case 'dizzy':
      catAudio.playDizzy();
      break;
    case 'click':
    case 'tap':
    case 'pop':
      catAudio.playLampPullClick(true);
      break;
    case 'lick':
    case 'treat':
      catAudio.playTreatLick();
      break;
    case 'swat':
      catAudio.playTreatSwat();
      break;
    case 'finish':
    case 'celebrate':
      catAudio.playTreatFinish();
      break;
    default:
      catAudio.playAgentNotice('done');
      break;
  }
}

const SKILL_MOTION_PRESETS: Record<
  string,
  { btState: TeaserWandBTState; aloof?: boolean; stalkMode?: 'crouch_wiggle' | 'creep_ambush'; isSkidding?: boolean }
> = {
  watch: { btState: 'watch' },
  stalk: { btState: 'stalk', stalkMode: 'crouch_wiggle' },
  creep: { btState: 'stalk', stalkMode: 'creep_ambush' },
  pounce: { btState: 'pounce' },
  chase: { btState: 'chase' },
  skid: { btState: 'pounce', isSkidding: true },
  bonk: { btState: 'bonk' },
  catch: { btState: 'catch' },
  celebrate: { btState: 'catch' },
  idle: { btState: 'watch', aloof: true },
};

function clearSkillPoseWatchdog(): void {
  if (skillPoseWatchdogTimer !== null) {
    window.clearTimeout(skillPoseWatchdogTimer);
    skillPoseWatchdogTimer = null;
  }
}

function bumpSkillPoseWatchdog(): void {
  clearSkillPoseWatchdog();
  skillPoseWatchdogTimer = window.setTimeout(() => {
    skillPoseWatchdogTimer = null;
    clearSkillPoseAndroid();
  }, SKILL_POSE_WATCHDOG_MS);
}

function applySkillVisualStateAndroid(): void {
  const base: TeaserWandVisualState = skillMotionState
    ? {
        ...skillMotionState,
        facing: skillFacing,
        gazeX: skillGazeX,
        gazeYUp: skillGazeYUp,
      }
    : {
        active: true,
        btState: 'watch',
        moodTier: 'calm',
        aloof: false,
        stalkMode: 'crouch_wiggle',
        stalkProgress: 0,
        creepStep: 0,
        maxCreepSteps: 3,
        trajectory: 'parabola',
        pounceProgress: 0,
        facing: skillFacing,
        velX: 0,
        velY: 0,
        isDrifting: false,
        isSkidding: false,
        gazeX: skillGazeX,
        gazeYUp: skillGazeYUp,
      };
  skillMotionState = base;
  engine3d?.setTeaserWandVisuals(base);
  engine?.setTeaserWandVisuals(base);
}

function clearSkillPoseAndroid(): void {
  clearSkillPoseWatchdog();
  const hadPose = skillPoseActive || skillMotionState !== null;
  skillPoseActive = false;
  skillMotionState = null;
  engine3d?.setSkillPoseOverride(null);
  engine?.setSkillPoseOverride(null);
  if (!hadPose || teaserWandActive) return;
  const inactive: TeaserWandVisualState = {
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
  engine3d?.setTeaserWandVisuals(inactive);
  engine?.setTeaserWandVisuals(inactive);
}

function stopSkillVfxAndroid(): void {
  if (skillVfxRafId !== null) {
    window.cancelAnimationFrame(skillVfxRafId);
    skillVfxRafId = null;
  }
  skillVfxInstance?.unmount();
}

function forceReleaseSkillStageAndroid(): void {
  activeSkillStageId = null;
  if (skillStageHiddenPeripherals) {
    skillStageHiddenPeripherals = false;
    if (!teaserWandActive) {
      engine3d?.setDeskPeripheralsHidden(false);
      engine?.setDeskPeripheralsHidden(false);
    }
  }
  clearSkillPoseAndroid();
  visitGuestController?.clearSkillPoseOverride();
  stopSkillVfxAndroid();
}

async function ensureSkillVfx(): Promise<TeaserWandComicVfx | null> {
  if (skillVfxInstance) return skillVfxInstance;
  if (!skillVfxLoadingPromise) {
    skillVfxLoadingPromise = import('./teaserWandVfx')
      .then(({ TeaserWandComicVfx: VfxCtor }) => {
        skillVfxInstance = new VfxCtor();
        return skillVfxInstance;
      })
      .catch(() => null)
      .finally(() => {
        skillVfxLoadingPromise = null;
      });
  }
  return await skillVfxLoadingPromise;
}

function spawnSkillVfxAndroid(p: Record<string, unknown>): void {
  if (currentPrivacyMode) return;
  const kind = String(p.kind || p.vfx || 'sparkle').trim().toLowerCase();
  const x = typeof p.x === 'number' && Number.isFinite(p.x) ? Math.max(0.05, Math.min(0.95, p.x)) : 0.5;
  const y = typeof p.y === 'number' && Number.isFinite(p.y) ? Math.max(0.05, Math.min(0.95, p.y)) : 0.42;
  const color = typeof p.color === 'string' && p.color.trim() ? p.color.trim() : '';

  void ensureSkillVfx().then((vfx) => {
    if (!vfx || currentPrivacyMode) return;
    if (kind === 'confetti') {
      vfx.spawnCustomBurst('star', Math.max(0.1, x - 0.08), y, color || '#f43f5e');
      vfx.spawnCustomBurst('star', x, Math.max(0.1, y - 0.05), '#facc15');
      vfx.spawnCustomBurst('heart', Math.min(0.9, x + 0.08), y, '#38bdf8');
    } else if (kind === 'music') {
      vfx.spawnCustomBurst('star', x, y, color || '#c084fc');
      vfx.spawnCustomBurst('heart', Math.min(0.9, x + 0.05), Math.max(0.1, y - 0.04), '#fde047');
    } else if (kind === 'paw') {
      vfx.spawnCustomBurst('dust', x, y, '#fff7ed');
      vfx.spawnCustomBurst('heart', x, Math.max(0.1, y - 0.05), color || '#fb7185');
    } else if (kind === 'sparkle') {
      vfx.spawnCustomBurst('star', x, y, color || '#fde047');
    } else {
      vfx.spawnCustomBurst(kind, x, y, color || (kind === 'heart' ? '#fb7185' : '#fde047'));
    }

    if (skillVfxRafId === null) {
      skillVfxLastTs = performance.now();
      const tick = (ts: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (ts - skillVfxLastTs) / 1000));
        skillVfxLastTs = ts;
        const alive = vfx.stepStandalone(dt);
        if (alive) {
          skillVfxRafId = window.requestAnimationFrame(tick);
        } else {
          skillVfxRafId = null;
          vfx.unmount();
        }
      };
      skillVfxRafId = window.requestAnimationFrame(tick);
    }
  });
}

function handleSkillCommandAndroid(cmdOrJson: string | Record<string, unknown>): void {
  let raw: Record<string, unknown>;
  try {
    raw =
      typeof cmdOrJson === 'string'
        ? (JSON.parse(cmdOrJson) as Record<string, unknown>)
        : cmdOrJson;
  } catch (err) {
    console.error('KuroAndroid.handleSkillCommand JSON error', err);
    return;
  }
  if (!raw || typeof raw !== 'object') return;

  const type = String(raw.type || raw.cmd || raw.command || '').trim();
  const nested =
    raw.payload && typeof raw.payload === 'object'
      ? (raw.payload as Record<string, unknown>)
      : null;
  const p: Record<string, unknown> = nested ? { ...raw, ...nested } : raw;
  const skillId = String(raw.skillId || nested?.skillId || '').trim();

  switch (type) {
    case 'react':
    case 'pet-react': {
      const action = String(p.action || p.reaction || p.kind || 'happy');
      const dur = typeof p.durationMs === 'number' ? p.durationMs : 2400;
      triggerSkillReactionAndroid(action, dur);
      const bubbleText =
        typeof p.bubble === 'string'
          ? p.bubble
          : typeof p.text === 'string'
            ? p.text
            : typeof p.message === 'string'
              ? p.message
              : '';
      if (bubbleText.trim()) {
        showSkillOverheadBubbleAndroid({
          skillId,
          icon: typeof p.icon === 'string' ? p.icon : '✨',
          title: bubbleText,
          sub: typeof p.sub === 'string' ? p.sub : '',
          accent: p.accent,
          ttlMs: typeof p.ttlMs === 'number' ? p.ttlMs : 4500,
        });
      }
      break;
    }
    case 'playSfx':
    case 'play-sfx':
    case 'pet-sfx':
    case 'sfx': {
      const sound = String(p.sound || p.sfx || p.kind || p.name || 'notice');
      playSkillSfxAndroid(sound);
      break;
    }
    case 'stage-acquire': {
      if (currentPrivacyMode) return;
      if (fishingSnapshot.active || fishingController?.isActive()) stopFishingAndroid();
      if (cafeModeActive || cafeController?.isActive()) stopCafeAndroid();
      if (pianoModeActive || pianoController?.isActive()) stopPianoAndroid();
      if (teaserWandActive || teaserWandController?.isActive()) stopTeaserWandAndroid('switch_mode');
      if (treatActive) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
      }
      applyEdgePeek('none');
      activeSkillStageId = skillId || 'skill';
      if (p.hidePeripherals) {
        skillStageHiddenPeripherals = true;
        engine3d?.setDeskPeripheralsHidden(true);
        engine?.setDeskPeripheralsHidden(true);
      }
      break;
    }
    case 'stage-release': {
      if (skillId && activeSkillStageId && activeSkillStageId !== skillId) return;
      forceReleaseSkillStageAndroid();
      break;
    }
    case 'pose-set': {
      if (currentPrivacyMode || teaserWandActive) return;
      skillPoseActive = true;
      const rawChannels =
        p.channels && typeof p.channels === 'object'
          ? (p.channels as Record<string, unknown>)
          : p;
      const channels: Record<string, number | boolean> = {};
      for (const [k, v] of Object.entries(rawChannels)) {
        if (typeof v === 'number' || typeof v === 'boolean') {
          channels[k] = v;
        }
      }
      if (!skillMotionState) {
        applySkillVisualStateAndroid();
      }
      engine3d?.setSkillPoseOverride({ weight: 1, ...(channels as Partial<TeaserWandPose3D>) });
      engine?.setSkillPoseOverride({ weight: 1, ...channels });
      bumpSkillPoseWatchdog();
      break;
    }
    case 'pose-lookat': {
      if (currentPrivacyMode || teaserWandActive) return;
      skillPoseActive = true;
      const nxRaw = typeof p.nx === 'number' ? p.nx : typeof p.x === 'number' ? p.x : 0;
      const nyRaw = typeof p.ny === 'number' ? p.ny : typeof p.y === 'number' ? p.y : 0;
      skillGazeX = Math.max(-1, Math.min(1, nxRaw));
      skillGazeYUp = Math.max(-1, Math.min(1, nyRaw));
      applySkillVisualStateAndroid();
      bumpSkillPoseWatchdog();
      break;
    }
    case 'pose-facing': {
      if (currentPrivacyMode || teaserWandActive) return;
      skillPoseActive = true;
      const dirRaw = typeof p.dir === 'number' ? p.dir : typeof p.facing === 'number' ? p.facing : 1;
      skillFacing = dirRaw < 0 ? -1 : 1;
      applySkillVisualStateAndroid();
      bumpSkillPoseWatchdog();
      break;
    }
    case 'pose-motion': {
      if (currentPrivacyMode || teaserWandActive) return;
      skillPoseActive = true;
      const preset = typeof p.preset === 'string' ? p.preset : 'watch';
      const mapped = SKILL_MOTION_PRESETS[preset] || SKILL_MOTION_PRESETS.watch;
      if (typeof p.facing === 'number') skillFacing = p.facing < 0 ? -1 : 1;
      if (typeof p.gazeX === 'number') skillGazeX = Math.max(-1, Math.min(1, p.gazeX));
      if (typeof p.gazeYUp === 'number') skillGazeYUp = Math.max(-1, Math.min(1, p.gazeYUp));
      const progress = typeof p.progress === 'number' ? Math.max(0, Math.min(1, p.progress)) : 0.5;
      const velX = typeof p.velX === 'number' ? Math.max(-1, Math.min(1, p.velX)) : 0;
      const velY = typeof p.velY === 'number' ? Math.max(-1, Math.min(1, p.velY)) : 0;
      skillMotionState = {
        active: true,
        btState: mapped.btState,
        moodTier:
          preset === 'bonk' ? 'grumpy' : preset === 'pounce' || preset === 'chase' ? 'heated' : 'calm',
        aloof: Boolean(mapped.aloof),
        stalkMode: mapped.stalkMode || 'crouch_wiggle',
        stalkProgress: progress,
        creepStep: Math.floor(progress * 3),
        maxCreepSteps: 3,
        trajectory: 'parabola',
        pounceProgress: progress,
        facing: skillFacing,
        velX,
        velY,
        isDrifting: Math.abs(velX) > 0.72,
        isSkidding: Boolean(mapped.isSkidding),
        gazeX: skillGazeX,
        gazeYUp: skillGazeYUp,
      };
      engine3d?.setSkillPoseOverride(null);
      engine3d?.setTeaserWandVisuals(skillMotionState);
      engine?.setSkillPoseOverride(null);
      engine?.setTeaserWandVisuals(skillMotionState);
      bumpSkillPoseWatchdog();
      break;
    }
    case 'pose-clear': {
      clearSkillPoseAndroid();
      break;
    }
    case 'vfx':
    case 'overlay-vfx': {
      spawnSkillVfxAndroid(p);
      break;
    }
    case 'dock-set': {
      setSkillDockAndroid(skillId, p);
      break;
    }
    case 'dock-clear': {
      clearSkillDockAndroid(skillId || undefined);
      break;
    }
    case 'bubble-show': {
      showSkillOverheadBubbleAndroid({
        skillId,
        icon: typeof p.icon === 'string' ? p.icon : '✨',
        title: typeof p.title === 'string' ? p.title : typeof p.text === 'string' ? p.text : '',
        sub: typeof p.sub === 'string' ? p.sub : '',
        actionLabel: typeof p.actionLabel === 'string' ? p.actionLabel : '',
        accent: p.accent,
        ttlMs: typeof p.ttlMs === 'number' ? p.ttlMs : 12_000,
        sticky: Boolean(p.sticky),
      });
      break;
    }
    case 'bubble-dismiss': {
      dismissSkillOverheadBubbleAndroid(skillId || undefined);
      break;
    }
    case 'peer-pose':
    case 'peer-pose-set': {
      if (currentPrivacyMode) return;
      const rawCh =
        p.channels && typeof p.channels === 'object'
          ? (p.channels as Record<string, unknown>)
          : null;
      if (!rawCh) {
        visitGuestController?.clearSkillPoseOverride();
        return;
      }
      const ch: Record<string, number | boolean> = {};
      for (const [k, v] of Object.entries(rawCh)) {
        if (typeof v === 'number' || typeof v === 'boolean') ch[k] = v;
      }
      visitGuestController?.setSkillPoseOverride(ch);
      break;
    }
    case 'peer-motion':
    case 'peer-pose-motion': {
      if (currentPrivacyMode) return;
      visitGuestController?.playSkillMotion(p);
      break;
    }
    case 'peer-pose-clear': {
      visitGuestController?.clearSkillPoseOverride();
      break;
    }
    default:
      break;
  }
}

function captureSelfSnapshotDataUrl(
  rawPose: string,
  width: number,
  height: number,
): string {
  try {
    if (rawPose === 'head') {
      if (active3d && engine3d) {
        return (
          engine3d.captureHeadPortraitDataUrl() ||
          engine3d.capturePoseDataUrl('current', 480, 480) ||
          ''
        );
      }
      if (engine) {
        return (
          engine.captureCharacterFrameNoDeskDataUrl?.() ||
          engine.capturePoseDataUrl('current') ||
          ''
        );
      }
      return '';
    }
    const pose: 'exhausted' | 'sleep' | 'happy' | 'current' =
      rawPose === 'tired' || rawPose === 'exhausted'
        ? 'exhausted'
        : rawPose === 'sleep' || rawPose === 'happy'
          ? rawPose
          : 'current';
    if (active3d && engine3d) {
      return engine3d.capturePoseDataUrl(pose, width, height) || '';
    }
    if (engine) {
      return engine.capturePoseDataUrl(pose) || '';
    }
  } catch {
    // ignore capture errors
  }
  return '';
}

function composeSideBySideSnapshots(leftUrl: string, rightUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const loadImg = (src: string) =>
      new Promise<HTMLImageElement | null>((res) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = () => res(null);
        img.src = src;
      });
    void Promise.all([loadImg(leftUrl), loadImg(rightUrl)]).then(([a, b]) => {
      if (!a || !b) {
        resolve(leftUrl || rightUrl || '');
        return;
      }
      try {
        const targetH = Math.max(240, Math.min(640, Math.max(a.naturalHeight, b.naturalHeight)));
        const aW = Math.max(1, Math.round((a.naturalWidth / Math.max(1, a.naturalHeight)) * targetH));
        const bW = Math.max(1, Math.round((b.naturalWidth / Math.max(1, b.naturalHeight)) * targetH));
        const gap = 12;
        const out = document.createElement('canvas');
        out.width = aW + bW + gap;
        out.height = targetH;
        const ctx = out.getContext('2d');
        if (!ctx) {
          resolve(leftUrl);
          return;
        }
        ctx.drawImage(a, 0, 0, aW, targetH);
        ctx.drawImage(b, aW + gap, 0, bW, targetH);
        resolve(out.toDataURL('image/png'));
      } catch {
        resolve(leftUrl);
      }
    });
  });
}

function deliverSkillSnapshotResult(reqId: string, dataUrl: string): void {
  try {
    getAndroidHost()?.onSkillSnapshotResult?.(String(reqId), dataUrl || '');
  } catch {
    // optional host bridge
  }
}

function captureSkillSnapshotAndroid(
  reqId: string,
  optionsOrJson?: string | Record<string, unknown>,
): void {
  let opts: Record<string, unknown> = {};
  if (typeof optionsOrJson === 'string' && optionsOrJson.trim()) {
    try {
      const parsed = JSON.parse(optionsOrJson);
      if (parsed && typeof parsed === 'object') opts = parsed as Record<string, unknown>;
    } catch {
      // ignore invalid JSON options
    }
  } else if (optionsOrJson && typeof optionsOrJson === 'object') {
    opts = optionsOrJson;
  }

  const rawPose = typeof opts.pose === 'string' ? opts.pose.trim().toLowerCase() : 'current';
  const target = opts.target === 'peer' ? 'peer' : 'self';
  const includePeer = Boolean(opts.includePeer);
  const width =
    typeof opts.width === 'number' && Number.isFinite(opts.width) ? opts.width : 640;
  const height =
    typeof opts.height === 'number' && Number.isFinite(opts.height) ? opts.height : 480;

  if (target === 'peer') {
    const peerPose: 'head' | 'current' | 'tired' | 'exhausted' | 'sleep' | 'happy' =
      rawPose === 'head' ||
      rawPose === 'tired' ||
      rawPose === 'exhausted' ||
      rawPose === 'sleep' ||
      rawPose === 'happy'
        ? rawPose
        : 'head';
    const dataUrl = visitGuestController?.capturePeerHeadDataUrl(peerPose) || '';
    deliverSkillSnapshotResult(reqId, dataUrl);
    return;
  }

  const selfUrl = captureSelfSnapshotDataUrl(rawPose, width, height);
  if (includePeer && visitRoomActive && visitGuestController) {
    const peerUrl = visitGuestController.capturePeerHeadDataUrl(
      rawPose === 'head' ? 'head' : 'current',
    );
    if (selfUrl && peerUrl) {
      void composeSideBySideSnapshots(selfUrl, peerUrl).then((combined) => {
        deliverSkillSnapshotResult(reqId, combined || selfUrl);
      });
      return;
    }
  }
  deliverSkillSnapshotResult(reqId, selfUrl);
}

// ---- Skins Plaza Wardrobe Loadout & Visit Host Appearance Sync ----

function getActiveCrownVariantForSync(): 'gold' | 'diamond' | 'twin' {
  if (fishingSnapshot.twinCrownUnlocked && fishingSnapshot.wearTwinCrown) return 'twin';
  if (fishingSnapshot.diamondCrownUnlocked && fishingSnapshot.wearDiamondCrown) return 'diamond';
  return 'gold';
}

function isAnyCrownVisibleForSync(): boolean {
  return Boolean(
    (fishingSnapshot.twinCrownUnlocked && fishingSnapshot.wearTwinCrown) ||
      (fishingSnapshot.diamondCrownUnlocked && fishingSnapshot.wearDiamondCrown) ||
      (fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown),
  );
}

function getEffectiveAndroidLoadout() {
  return buildEffectiveLoadout(activeWardrobePkg, activeBridgeAccessories, {
    headset: currentHeadphones && !isNonCatBreedId(currentSkin.id),
    suppressHeadTop: isAnyCrownVisibleForSync() || isSantaHatActive(),
    breedId: currentSkin.id,
  });
}

function pushHostAppearanceToNative(force = false): void {
  const host = getAndroidHost();
  if (!host || typeof host.onVisitHostAppearance !== 'function') return;
  try {
    const app = buildAndroidVisitHostAppearance({
      skin: currentSkin,
      activePkg: activeWardrobePkg,
      activeMeta: activeWardrobeMeta,
      collar: isNonCatBreedId(currentSkin.id) ? 'none' : currentCollar,
      nameTag: buildCurrentNameTagConfig(),
      santaHat: isSantaHatActive(),
      christmasScarf: isChristmasScarfActive(),
      crownVisible: isAnyCrownVisibleForSync(),
      crownVariant: getActiveCrownVariantForSync(),
      renderMode: currentRenderMode,
      loadout: getEffectiveAndroidLoadout(),
      bridgeAcc: activeBridgeAccessories,
    });
    const json = JSON.stringify(app);
    if (!force && json === lastPushedAppearanceJson) return;
    lastPushedAppearanceJson = json;
    host.onVisitHostAppearance(json);
  } catch {
    // ignore bridge errors
  }
}

function hydrateWardrobeAssetsFromBridge(wardrobe?: AndroidWardrobeBridgePayload): void {
  if (!wardrobe) return;
  activeWardrobeMeta = wardrobe.activeSkinMeta ?? null;
  activeBridgeAccessories = wardrobe.activeAccessories ?? null;
  const pkgUrl = wardrobe.activeSkinPackageUrl || null;
  const seq = ++wardrobeFetchSeq;

  const promises: Array<Promise<unknown>> = [];

  if (pkgUrl) {
    const ver = activeWardrobeMeta?.importedAt ?? 0;
    if (pkgUrl !== activeWardrobePackageUrl || !activeWardrobePkg || activeWardrobePkg.id !== activeWardrobeMeta?.id) {
      activeWardrobePackageUrl = pkgUrl;
      promises.push(
        fetchCachedSkinPackage(pkgUrl, ver).then((pkg) => {
          if (seq !== wardrobeFetchSeq) return;
          activeWardrobePkg = pkg;
          if (pkg?.skin) {
            currentSkin = pkg.skin;
          }
        }),
      );
    }
  } else {
    activeWardrobePackageUrl = null;
    activeWardrobePkg = null;
  }

  const commEntries = activeBridgeAccessories?.communitySlotEntries;
  if (commEntries) {
    const slots: AccessorySlot[] = ['headTop', 'face', 'neck'];
    for (let i = 0; i < slots.length; i++) {
      const entry = commEntries[slots[i]];
      if (entry && entry.specUrl) {
        promises.push(fetchCachedCommunitySpec(entry.specUrl));
      }
    }
  }

  if (promises.length > 0) {
    void Promise.all(promises).then(() => {
      if (seq !== wardrobeFetchSeq) return;
      const loadout = getEffectiveAndroidLoadout();
      const needs2dParts = Boolean(
        activeWardrobePkg &&
          (hasAnyCustomParts(activeWardrobePkg.customParts2D) ||
            hasAnyCustomParts(activeWardrobePkg.customParts3D) ||
            Boolean(currentSkin.rightEyeColorTop)),
      );
      const needs2dAcc = hasAnyActiveAccessory(loadout) || Boolean(loadout.headset && needs2dParts);
      const modLoads: Array<Promise<unknown>> = [];
      if (needs2dParts) modLoads.push(loadWardrobeParts2DModule());
      if (needs2dAcc) modLoads.push(loadWardrobeAccessoriesModule());
      const finish = () => {
        if (seq !== wardrobeFetchSeq) return;
        activateRenderEngine();
        if (active3d && engine3d) {
          syncEngine3DState();
        } else if (engine) {
          syncEngine2DState();
        }
        pushHostAppearanceToNative(true);
      };
      if (modLoads.length > 0) {
        void Promise.all(modLoads).then(finish);
      } else {
        finish();
      }
    });
  } else {
    const loadout = getEffectiveAndroidLoadout();
    if (hasAnyActiveAccessory(loadout)) {
      void loadWardrobeAccessoriesModule().then(() => {
        if (active3d && engine3d) syncEngine3DState();
        else if (engine) syncEngine2DState();
        pushHostAppearanceToNative();
      });
    }
  }
}

// ---- Online Visit Multiplayer Side-by-Side Guest Lifecycle ----

function replaceVisitGuestCanvas(): HTMLCanvasElement | null {
  if (!visitGuestCanvasEl) return null;
  const old = visitGuestCanvasEl;
  const fresh = document.createElement('canvas');
  fresh.id = 'visit-guest-canvas';
  fresh.className = old.className;
  fresh.style.opacity = old.style.opacity;
  old.replaceWith(fresh);
  visitGuestCanvasEl = fresh;
  return fresh;
}

function leaveVisitRoomAndroid(): void {
  visitInitSeq += 1;
  visitRoomActive = false;
  pendingVisitRoomPayload = null;
  pendingVisitRelays = [];
  document.body.classList.remove('visit-room-active');
  if (visitGuestController) {
    visitGuestController.dispose();
    visitGuestController = null;
    replaceVisitGuestCanvas();
    notifyHostMemoryTrimHint();
  }
  visitGuestLayerEl?.classList.add('hidden');
  visitGuestBubbleEl?.classList.add('hidden');
  visitHostBubbleEl?.classList.add('hidden');
  if (active3d && engine3d) engine3d.resize();
  else engine?.resize();
  if (androidNightLampLit) positionAndroidNightLampClosePill();
  window.requestAnimationFrame(() => {
    if (active3d && engine3d) engine3d.resize();
    else engine?.resize();
    if (androidNightLampLit) positionAndroidNightLampClosePill();
  });
  syncSantaHatBubbleUI();
}

async function enterVisitRoomAndroid(room: AndroidVisitRoomPayload): Promise<void> {
  if (memoryTrimmedOffscreen || !visitGuestLayerEl || !visitGuestCanvasEl) return;
  if (cafeModeActive) stopCafeAndroid();
  if (fishingSnapshot.active || fishingController?.isActive()) stopFishingAndroid();
  if (pianoModeActive || pianoController?.isActive()) stopPianoAndroid();
  if (teaserWandActive || teaserWandController?.isActive()) stopTeaserWandAndroid('switch_mode');
  applyEdgePeek('none');

  visitRoomActive = true;
  pendingVisitRoomPayload = room;
  document.body.classList.add('visit-room-active');
  visitGuestLayerEl.classList.remove('hidden');
  if (active3d && engine3d) engine3d.resize();
  else engine?.resize();
  if (androidNightLampLit) positionAndroidNightLampClosePill();
  window.requestAnimationFrame(() => {
    if (active3d && engine3d) engine3d.resize();
    else engine?.resize();
    if (androidNightLampLit) positionAndroidNightLampClosePill();
  });
  syncSantaHatBubbleUI();

  if (visitGuestController) {
    visitGuestController.syncRoom(room);
    pushHostAppearanceToNative(true);
    return;
  }

  if (!visitGuestLoadingPromise) {
    const seq = ++visitInitSeq;
    visitGuestLoadingPromise = import('./androidVisitGuest')
      .then(async ({ AndroidVisitGuestController: GuestCtor }) => {
        if (!visitRoomActive || seq !== visitInitSeq || !visitGuestLayerEl || !visitGuestCanvasEl) {
          return null;
        }
        const ctrl = new GuestCtor(
          visitGuestLayerEl,
          visitGuestCanvasEl,
          visitGuestBubbleEl,
          visitHostBubbleEl,
          {
            onHostPetted: () => {
              triggerPetBurst();
            },
            onHostBooped: () => {
              if (active3d && engine3d) engine3d.triggerBoopDemo();
              else triggerPetBurst();
            },
            onHostTailPoked: () => {
              if (active3d && engine3d) engine3d.triggerTailPokeDemo();
              else triggerPetBurst();
            },
            onHostTreated: () => {
              triggerPetBurst();
            },
          },
        );
        ctrl.setDisplaySleeping(displaySleeping);
        await ctrl.init(pendingVisitRoomPayload || room);
        if (!visitRoomActive || seq !== visitInitSeq) {
          ctrl.dispose();
          return null;
        }
        visitGuestController = ctrl;
        if (pendingVisitRoomPayload && pendingVisitRoomPayload !== room) {
          ctrl.syncRoom(pendingVisitRoomPayload);
        }
        const queued = pendingVisitRelays;
        pendingVisitRelays = [];
        for (let i = 0; i < queued.length; i++) {
          ctrl.handleRelay(queued[i]);
        }
        pushHostAppearanceToNative(true);
        window.requestAnimationFrame(() => {
          if (visitRoomActive && visitGuestController === ctrl) {
            ctrl.resize();
          }
        });
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load Visit guest renderer:', err);
        return null;
      })
      .finally(() => {
        visitGuestLoadingPromise = null;
      });
  }
  await visitGuestLoadingPromise;
}

function disposeFishingController(handoff = false): void {
  const prevKind = fishingControllerKind;
  const wasActive = Boolean(fishingController?.isActive() || fishingSnapshot.active);
  if (fishingController) {
    suppressFishingHostSync = handoff;
    try {
      fishingController.dispose();
    } catch {
      // ignore dispose errors
    } finally {
      suppressFishingHostSync = false;
    }
    fishingController = null;
    fishingControllerKind = null;
    fishingControllerEngine = null;
  }
  if (prevKind === '3d' || prevKind === null) {
    engine3d?.setExternalRenderHook(null);
    if (prevKind === '3d') {
      engine3d?.onExternalResourcesDisposed();
    }
    canvas3d.classList.remove('fishing-mode');
  }
  if (prevKind === '2d' || prevKind === null) {
    engine?.setFishing2DHook(null);
    canvas.classList.remove('fishing-mode');
  }
  if (handoff) {
    fishingPendingStart = true;
    return;
  }
  fishingPendingStart = false;
  if (wasActive || fishingSnapshot.active) {
    fishingSnapshot.active = false;
    syncFishingSnapshotToHost(true);
  }
  syncSantaHatBubbleUI();
  if (prevKind !== null) {
    notifyHostMemoryTrimHint();
  }
}

function stopFishingAndroid(): void {
  disposeFishingController(false);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
}

async function ensureFishingController3D(): Promise<DesktopFishingController | null> {
  if (!engine3d || !fishingHudCanvasEl || !fishingTopBarEl || !fishingCrownChoiceEl) {
    return null;
  }
  if (fishingController && fishingControllerKind === '3d' && fishingControllerEngine === engine3d) {
    return fishingController as DesktopFishingController;
  }
  if (fishingController) {
    disposeFishingController(false);
  }
  if (!fishingLoading3dPromise) {
    const targetEngine = engine3d;
    fishingLoading3dPromise = import('./fishingDesktop')
      .then(({ DesktopFishingController: Fishing3DCtor }) => {
        if (!engine3d || engine3d !== targetEngine || engine3d.isContextLost()) {
          return null;
        }
        const ctrl = new Fishing3DCtor(
          engine3d,
          fishingHudCanvasEl,
          fishingTopBarEl,
          fishingCrownChoiceEl,
          cloneFishingSnapshot(fishingSnapshot),
          buildFishingCallbacks(),
        );
        fishingController = ctrl;
        fishingControllerKind = '3d';
        fishingControllerEngine = engine3d;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load 3D fishing module:', err);
        return null;
      })
      .finally(() => {
        fishingLoading3dPromise = null;
      });
  }
  return await fishingLoading3dPromise;
}

async function ensureFishingController2D(): Promise<DesktopFishingController2D | null> {
  if (!engine || !fishingHudCanvasEl || !fishingTopBarEl || !fishingCrownChoiceEl) {
    return null;
  }
  if (fishingController && fishingControllerKind === '2d' && fishingControllerEngine === engine) {
    return fishingController as DesktopFishingController2D;
  }
  if (fishingController) {
    disposeFishingController(false);
  }
  if (!fishingLoading2dPromise) {
    const targetEngine = engine;
    fishingLoading2dPromise = import('./fishingDesktop2d')
      .then(({ DesktopFishingController2D: Fishing2DCtor }) => {
        if (!engine || engine !== targetEngine) {
          return null;
        }
        const ctrl = new Fishing2DCtor(
          engine,
          fishingHudCanvasEl,
          fishingTopBarEl,
          fishingCrownChoiceEl,
          cloneFishingSnapshot(fishingSnapshot),
          buildFishingCallbacks(),
        );
        fishingController = ctrl;
        fishingControllerKind = '2d';
        fishingControllerEngine = engine;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load 2D fishing module:', err);
        return null;
      })
      .finally(() => {
        fishingLoading2dPromise = null;
      });
  }
  return await fishingLoading2dPromise;
}

async function startFishingAndroid(): Promise<void> {
  if (currentPrivacyMode || memoryTrimmedOffscreen) {
    fishingPendingStart = false;
    if (fishingSnapshot.active) {
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
    }
    syncSantaHatBubbleUI();
    return;
  }
  cancelPetBurst();
  engine3d?.cancelHandover();
  if (cafeModeActive) {
    stopCafeAndroid();
  }
  if (pianoModeActive || pianoController?.isActive()) {
    stopPianoAndroid();
  }
  if (teaserWandActive || teaserWandController?.isActive()) {
    stopTeaserWandAndroid('switch_mode');
  }
  if (activeSkillStageId || skillPoseActive) {
    forceReleaseSkillStageAndroid();
  }
  applyEdgePeek('none');
  if (treatActive) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
  }

  const use3d = wants3DNow();
  if (use3d) {
    if (!engine3d || !active3d) {
      fishingPendingStart = true;
      activateRenderEngine();
      return;
    }
    const ctrl = await ensureFishingController3D();
    if (!ctrl || !engine3d || !active3d || currentPrivacyMode || memoryTrimmedOffscreen) {
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
      syncSantaHatBubbleUI();
      return;
    }
    ctrl.applySnapshotFromStore(fishingSnapshot);
    applyCrownVisibilityToEngines();
    engine3d.setExternalRenderHook((dt) => {
      ctrl.stepFrame(dt);
    });
    canvas3d.classList.add('fishing-mode');
    ctrl.start();
    fishingSnapshot = cloneFishingSnapshot(ctrl.getSnapshot());
    fishingSnapshot.active = true;
    syncAndroidNightLamp(false);
    syncFishingSnapshotToHost(true);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
    return;
  }

  if (active3d || !engine) {
    fishingPendingStart = true;
    activateRenderEngine();
    const loaded = await ensureEngine2D();
    if (!loaded || wants3DNow() || currentPrivacyMode || memoryTrimmedOffscreen) {
      fishingPendingStart = false;
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
      syncSantaHatBubbleUI();
      return;
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    syncEngine2DState();
    if (!displaySleeping) {
      loaded.start();
    }
  }
  const ctrl2d = await ensureFishingController2D();
  if (!ctrl2d || !engine || active3d || currentPrivacyMode || memoryTrimmedOffscreen) {
    fishingSnapshot.active = false;
    syncFishingSnapshotToHost(true);
    syncSantaHatBubbleUI();
    return;
  }
  fishingPendingStart = false;
  ctrl2d.applySnapshotFromStore(fishingSnapshot);
  applyCrownVisibilityToEngines();
  canvas.classList.add('fishing-mode');
  ctrl2d.start();
  fishingSnapshot = cloneFishingSnapshot(ctrl2d.getSnapshot());
  fishingSnapshot.active = true;
  syncAndroidNightLamp(false);
  syncFishingSnapshotToHost(true);
  syncSantaHatBubbleUI();
  syncSkillOverlayVisibility();
}

function recordAndroidTypingKeys(
  count: number,
  vk?: number,
  repeat = false,
  kind: 'key' | 'mouse' = 'key',
): void {
  if (
    !currentCountTypingKeys ||
    fishingSnapshot.ruleMode !== 'focus' ||
    !fishingSnapshot.typingCountEnabled
  ) {
    return;
  }
  const prevProgress = fishingSnapshot.typingProgress;
  const prevTotal = fishingSnapshot.typingTotalKeys;
  const gained = recordTypingKeyOnSnapshot(fishingSnapshot, {
    vk,
    repeat,
    privacyActive: currentPrivacyMode,
    count,
    kind,
  });
  if (gained > 0) {
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    fishingController?.notifyEarnedCast(gained);
    syncFishingSnapshotToHost(true);
  } else if (
    fishingSnapshot.typingProgress !== prevProgress ||
    fishingSnapshot.typingTotalKeys !== prevTotal
  ) {
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    syncFishingSnapshotToHost(false);
  }
}

function setDisplaySleeping(sleeping: boolean): void {
  const next = Boolean(sleeping);
  const needsEngineWake =
    !next &&
    (memoryTrimmedOffscreen ||
      (!engine && !engine3d) ||
      Boolean(active3d && engine3d && engine3d.isContextLost()));
  if (displaySleeping === next && !needsEngineWake) return;
  displaySleeping = next;
  if (!next) {
    memoryTrimmedOffscreen = false;
  }
  fishingController?.onDisplaySleep?.(next);
  teaserWandController?.setDisplaySleeping(next);
  pianoController?.setDisplaySleeping(next);
  visitGuestController?.setDisplaySleeping(next);
  engine?.setDisplaySleeping(next);
  engine3d?.setDisplaySleeping(next);
  if (needsEngineWake) {
    if (engine3d && engine3d.isContextLost()) {
      disposeEngine3D();
    }
    activateRenderEngine();
    window.requestAnimationFrame(() => {
      if (!displaySleeping && !memoryTrimmedOffscreen) {
        if (active3d && engine3d) engine3d.resize();
        else engine?.resize();
        visitGuestController?.resize();
      }
    });
  } else if (active3d && engine3d) {
    if (next) {
      engine3d.stop();
    } else if (wants3DNow() && !memoryTrimmedOffscreen) {
      engine3d.start();
    }
  }
  if (!next) {
    catAudio.onSystemResume();
  }
}

function buildCurrentNameTagConfig() {
  return buildNameTagConfigForCat({
    catId: currentSkin.id,
    customCatName: currentSkin.name,
    builtin: currentSkin.builtin !== false,
    collarColor: currentCollar,
    catNameTags: currentCatNameTags,
    locale: getActiveLocale(),
  });
}

function replaceCanvas3d(): HTMLCanvasElement {
  const old = canvas3d;
  const fresh = document.createElement('canvas');
  fresh.id = 'pet-canvas-3d';
  fresh.className = old.className;
  fresh.style.opacity = old.style.opacity;
  old.replaceWith(fresh);
  canvas3d = fresh;
  canvas3dDirty = false;
  return fresh;
}

function cancelPending3dDispose(): void {
  if (dispose3dTimer !== null) {
    window.clearTimeout(dispose3dTimer);
    dispose3dTimer = null;
  }
}

function disposeEngine3D(): void {
  cancelPending3dDispose();
  if (fishingControllerKind === '3d') {
    disposeFishingController(false);
  }
  if (pianoControllerKind === '3d') {
    disposePianoController(false);
  }
  if (cafeController) {
    disposeCafeController();
  }
  wardrobeRenderer.dispose3D();
  if (!engine3d) return;
  const old = engine3d;
  engine3d = null;
  active3d = false;
  lastTreatFedCount3d = 0;
  old.onDeepSleep = null;
  old.onTreatUpdate = null;
  old.onKnittingChange = null;
  old.dispose();
  replaceCanvas3d();
  canvas3d.classList.add('hidden');
}

function schedule3dDisposeIf2D(): void {
  cancelPending3dDispose();
  if (!engine3d || active3d || wants3DNow()) return;
  dispose3dTimer = window.setTimeout(() => {
    dispose3dTimer = null;
    if (engine3d && !active3d && !wants3DNow()) {
      disposeEngine3D();
      notifyHostMemoryTrimHint();
    }
  }, IDLE_3D_DISPOSE_MS);
}

function cancelPending2dDispose(): void {
  if (dispose2dTimer !== null) {
    window.clearTimeout(dispose2dTimer);
    dispose2dTimer = null;
  }
}

function disposeEngine2D(): void {
  cancelPending2dDispose();
  if (fishingControllerKind === '2d') {
    disposeFishingController(false);
  }
  if (pianoControllerKind === '2d') {
    disposePianoController(false);
  }
  if (!engine) return;
  const old = engine;
  engine = null;
  lastTreatFedCount2d = 0;
  old.onDeepSleep = null;
  old.onTreatUpdate = null;
  old.stop();
  old.releaseCachedResources();
  canvas.width = 1;
  canvas.height = 1;
  canvas.classList.add('hidden');
}

function schedule2dDisposeIf3D(): void {
  cancelPending2dDispose();
  if (!engine || !active3d || !wants3DNow()) return;
  dispose2dTimer = window.setTimeout(() => {
    dispose2dTimer = null;
    if (engine && active3d && wants3DNow()) {
      disposeEngine2D();
      notifyHostMemoryTrimHint();
    }
  }, IDLE_2D_DISPOSE_MS);
}

function syncEngine2DState(): void {
  if (!engine) return;
  engine.setRenderScale(1.0);
  engine.syncPrivacyLabel();
  engine.setCatAppearance(currentSkin.id, currentSkin);
  const spriteSpec = getSprite2DSpecFromPackage(activeWardrobePkg);
  engine.setPlazaSprite2D(spriteSpec);
  const isOpenChar = isOpenPlazaCharacter(activeWardrobePkg, activeWardrobeMeta);
  const nonCatOrOpen = isNonCatBreedId(currentSkin.id) || isOpenChar;
  engine.setPurrAllowed(isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta));
  engine.setNameTag(nonCatOrOpen ? { enabled: false, name: '' } : buildCurrentNameTagConfig());
  applyCrownVisibilityToEngines();
  engine.setSantaHatVisible(!nonCatOrOpen && isSantaHatActive());
  engine.setChristmasScarfVisible(!nonCatOrOpen && isChristmasScarfActive());
  engine.setKeyboardConfig(lastLayout ?? '65', lastOrient ?? 'cat');
  engine.showKeyBubbles = currentShowBubbles;
  engine.setPrivacyMode(currentPrivacyMode);
  engine.setHeadphones(currentHeadphones && !nonCatOrOpen);
  engine.setTabletActive(currentTabletOn && !nonCatOrOpen);
  engine.setGamepadActive(shouldUseGamepadNow());
  engine.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
  engine.setFpsCap(
    currentFpsCap === 30 ? 30 : currentFpsCap === 60 ? 60 : currentFpsCap === 999 ? 999 : 0,
  );
  engine.setMouseVisible(currentShowMouse);
  engine.setPeekEdge(currentEdgePeek);
  engine.setDisplaySleeping(displaySleeping);
  engine.onNightLampReady = () => {
    if (androidNightLampLit && positionAndroidNightLampClosePill()) {
      companionLampCloseEl?.classList.remove('hidden');
    }
  };
  syncAndroidNightLamp(false);
  engine.resize();
}

function ensureEngine2D(): Promise<KuroCatEngine | null> {
  if (engine) return Promise.resolve(engine);
  if (loading2dPromise) return loading2dPromise;
  loading2dPromise = import('./catEngine')
    .then(({ KuroCatEngine: Engine2DCtor }) => {
      loading2dPromise = null;
      if (engine) return engine;
      if (memoryTrimmedOffscreen || (wants3DNow() && engine3d)) return null;
      const created = new Engine2DCtor(canvas, { embedded: true, allowDeepSleepFreeze: true });
      lastTreatFedCount2d = 0;
      created.onTreatUpdate = (st) => handleTreatUpdate('2d', st);
      created.onDeepSleep = () => {
        notifyHostMemoryTrimHint();
      };
      wardrobeRenderer.attach2DHooks(created, canvas, () => ({
        skin: currentSkin,
        activePkg: activeWardrobePkg,
        loadout: getEffectiveAndroidLoadout(),
      }));
      engine = created;
      syncEngine2DState();
      return engine;
    })
    .catch((err) => {
      loading2dPromise = null;
      console.error('Android 2D chunk load failed:', err);
      return null;
    });
  return loading2dPromise;
}

function syncEngine3DState(prevSkinForHandover?: CatSkinConfig): void {
  if (!engine3d) return;
  const style = currentRenderMode === '3d-flat' ? '2d' : '3d';
  engine3d.setRenderStyle(style);
  const isOpenChar = isOpenPlazaCharacter(activeWardrobePkg, activeWardrobeMeta);
  const nonCatOrOpen = isNonCatBreedId(currentSkin.id) || isOpenChar;
  engine3d.setPurrAllowed(isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta));
  if (
    prevSkinForHandover &&
    prevSkinForHandover.id !== currentSkin.id &&
    currentLaoWuHandover &&
    style === '3d' &&
    !fishingSnapshot.active &&
    !cafeModeActive &&
    !nonCatOrOpen &&
    !isNonCatBreedId(prevSkinForHandover.id)
  ) {
    engine3d.transitionToSkin(currentSkin, prevSkinForHandover);
  } else {
    engine3d.setCatSkin(currentSkin);
  }
  const loadout = getEffectiveAndroidLoadout();
  wardrobeRenderer.sync3D(engine3d, currentSkin, activeWardrobePkg, loadout);
  const hasNeckAcc = Boolean(loadout.neck || loadout.communitySlotAccessories?.neck);
  const hasScarf = !nonCatOrOpen && isChristmasScarfActive();
  engine3d.setCollar(nonCatOrOpen || hasNeckAcc || hasScarf ? 'none' : currentCollar);
  engine3d.setNameTag(
    nonCatOrOpen || hasScarf
      ? { enabled: false, name: '' }
      : hasNeckAcc
        ? { ...buildCurrentNameTagConfig(), pendantOnly: true, collarEnabled: false, withBell: false }
        : buildCurrentNameTagConfig(),
  );
  applyCrownVisibilityToEngines();
  engine3d.setKnittingState(knittingState);
  engine3d.setKeyboardConfig(lastLayout ?? '65', lastOrient ?? 'cat', false);
  engine3d.showKeyBubbles = currentShowBubbles;
  engine3d.setPrivacyMode(currentPrivacyMode);
  engine3d.setHeadphones(currentHeadphones && !nonCatOrOpen);
  engine3d.setTabletActive(currentTabletOn && !nonCatOrOpen);
  engine3d.setGamepadActive(shouldUseGamepadNow());
  engine3d.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
  engine3d.setFpsCap(
    currentFpsCap === 30 ? 30 : currentFpsCap === 60 ? 60 : currentFpsCap === 999 ? 999 : 0,
  );
  engine3d.setPeekEdge(currentEdgePeek);
  engine3d.setDisplaySleeping(displaySleeping);
  engine3d.resize();
}

function activateRenderEngine(prevSkinForHandover?: typeof currentSkin): void {
  memoryTrimmedOffscreen = false;
  if (treatActive && (currentPrivacyMode || isNonCatBreedId(currentSkin.id))) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
    syncSantaHatBubbleUI();
  }

  const want3d = wants3DNow();
  if (want3d) {
    const handoffFrom2d = fishingSnapshot.active && fishingControllerKind === '2d';
    if (handoffFrom2d) {
      disposeFishingController(true);
    }
    const pianoHandoffFrom2d = pianoModeActive && pianoControllerKind === '2d';
    if (pianoHandoffFrom2d) {
      disposePianoController(true);
    }
    cancelPending3dDispose();
    if (engine3d && engine3d.isContextLost()) {
      disposeEngine3D();
    }
    if (!engine3d) {
      if (!loading3dPromise) {
        loading3dPromise = import('./catEngine3d')
          .then(({ KuroCatEngine3D: Engine3DCtor }) => {
            loading3dPromise = null;
            if (webgl3dUnavailable || memoryTrimmedOffscreen || !wants3DNow()) return;
            try {
              if (canvas3dDirty) {
                replaceCanvas3d();
              }
              canvas3dDirty = true;
              // Use embedded: false so 3D engine enables 10-min progressive 0-FPS deep sleep on mobile too!
              engine3d = new Engine3DCtor(canvas3d, { embedded: false });
              lastTreatFedCount3d = 0;
              engine3d.setRenderScale(1.0);
              engine3d.setDisplaySleeping(displaySleeping);
              engine3d.onTreatUpdate = (st) => handleTreatUpdate('3d', st);
              engine3d.onNightLampReady = () => {
                if (androidNightLampLit && positionAndroidNightLampClosePill()) {
                  companionLampCloseEl?.classList.remove('hidden');
                }
              };
              engine3d.onDeepSleep = () => {
                notifyHostMemoryTrimHint();
              };
              engine3d.setKnittingState(knittingState);
              engine3d.onKnittingChange = (snap, reason) => {
                knittingState = mergeKnittingPersisted(knittingState, snap);
                syncKnittingStateToHost(reason !== 'progress');
                if (reason === 'unlocked' || reason === 'hat' || reason === 'scarf') {
                  if (
                    knittingState.wearSantaHat &&
                    (fishingSnapshot.wearCrown ||
                      fishingSnapshot.wearDiamondCrown ||
                      fishingSnapshot.wearTwinCrown)
                  ) {
                    fishingSnapshot.wearCrown = false;
                    fishingSnapshot.wearDiamondCrown = false;
                    fishingSnapshot.wearTwinCrown = false;
                    applyCrownVisibilityToEngines();
                    fishingController?.applySnapshotFromStore(fishingSnapshot);
                    syncFishingSnapshotToHost(true);
                  }
                  engine?.setSantaHatVisible(isSantaHatActive());
                  engine?.setChristmasScarfVisible(isChristmasScarfActive());
                  syncSantaHatBubbleUI();
                }
              };
              syncEngine3DState();
              activateRenderEngine();
            } catch (err) {
              console.warn('Android 3D WebGL unavailable, falling back to 2D:', err);
              webgl3dUnavailable = true;
              engine3d = null;
              replaceCanvas3d();
              activateRenderEngine();
            }
          })
          .catch((err) => {
            loading3dPromise = null;
            console.warn('Android 3D chunk load failed, falling back to 2D:', err);
            webgl3dUnavailable = true;
            activateRenderEngine();
          });
      }
      if (treatActive && engine) {
        const st2d = engine.getTreatStatus();
        if (st2d.active && st2d.flavor !== currentTreatFlavor) {
          engine.setTreatFlavor(currentTreatFlavor);
        }
      }
      return;
    }

    const was3d = active3d;
    const switched = !was3d;
    if (switched && engine) {
      suppressTreatEndSync = true;
      try {
        engine.stopTreatMode();
      } finally {
        suppressTreatEndSync = false;
      }
    }
    active3d = true;
    if (engine) {
      engine.stop();
      engine.releaseCachedResources();
    }
    canvas.classList.add('hidden');
    if (canvas.width > 1 || canvas.height > 1) {
      canvas.width = 1;
      canvas.height = 1;
    }
    canvas3d.classList.remove('hidden');
    syncEngine3DState(was3d ? prevSkinForHandover : undefined);
    if (!displaySleeping) {
      engine3d.start();
    }
    schedule2dDisposeIf3D();
    if (treatActive) {
      const st = engine3d.getTreatStatus();
      if (switched || !st.active) {
        suppressTreatEndSync = true;
        try {
          engine3d.startTreatMode(currentTreatFlavor);
        } finally {
          suppressTreatEndSync = false;
        }
      } else if (st.flavor !== currentTreatFlavor) {
        engine3d.setTreatFlavor(currentTreatFlavor);
      }
    }
    if (fishingPendingStart) {
      fishingPendingStart = false;
      void startFishingAndroid();
    }
    if (cafePendingStart) {
      cafePendingStart = false;
      void startCafeAndroid();
    }
    if (pianoPendingStart) {
      pianoPendingStart = false;
      const pendingOpts = pianoPendingOpts;
      pianoPendingOpts = undefined;
      void startPianoAndroid(pendingOpts);
    }
  } else {
    const handoffFrom3d = fishingSnapshot.active && fishingControllerKind === '3d';
    if (handoffFrom3d) {
      disposeFishingController(true);
    }
    const pianoHandoffFrom3d = pianoModeActive && pianoControllerKind === '3d';
    if (pianoHandoffFrom3d) {
      disposePianoController(true);
    }
    cancelPending2dDispose();
    const was3d = active3d;
    const switched = was3d;
    if (switched) {
      suppressTreatEndSync = true;
      try {
        engine3d?.stopTreatMode();
      } finally {
        suppressTreatEndSync = false;
      }
    }
    active3d = false;
    if (engine3d) {
      engine3d.stop();
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    if (!engine) {
      void ensureEngine2D().then((loaded) => {
        if (!loaded || memoryTrimmedOffscreen || wants3DNow()) return;
        activateRenderEngine();
      });
      schedule3dDisposeIf2D();
      return;
    }
    engine.resize();
    if (!displaySleeping) {
      engine.start();
    }
    schedule3dDisposeIf2D();
    if (treatActive) {
      const st = engine.getTreatStatus();
      if (switched || !st.active) {
        suppressTreatEndSync = true;
        try {
          engine.startTreatMode(currentTreatFlavor);
        } finally {
          suppressTreatEndSync = false;
        }
      } else if (st.flavor !== currentTreatFlavor) {
        engine.setTreatFlavor(currentTreatFlavor);
      }
    }
    if (fishingPendingStart) {
      fishingPendingStart = false;
      void startFishingAndroid();
    }
    if (pianoPendingStart) {
      pianoPendingStart = false;
      const pendingOpts = pianoPendingOpts;
      pianoPendingOpts = undefined;
      void startPianoAndroid(pendingOpts);
    }
  }
  syncAndroidNightLamp(false);
}

function computeKeySoundPan(vk: number): number {
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(lastLayout ?? '65');
  const spec = resolveKeyByVk(vk, kbLayout);
  if (!spec) return 0;
  const layout = getKeyboardLayout(kbLayout);
  const centerU = spec.uStart + spec.uWidth * 0.5;
  const normX = Math.max(0, Math.min(1, centerU / layout.totalUnits));
  return (normX * 2 - 1) * 0.35;
}

function tapVk(vk: number, delayMs: number, holdMs = 82, fromDirectClick = false): void {
  const fire = () => {
    if (!currentPrivacyMode) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyDown(vk, false, fromDirectClick);
    else engine?.onKeyDown(vk, false, fromDirectClick);
    window.setTimeout(() => {
      if (!currentPrivacyMode) {
        catAudio.playKeyUp(vk, computeKeySoundPan(vk));
      }
      if (active3d && engine3d) engine3d.onKeyUp(vk);
      engine?.onKeyUp(vk);
    }, holdMs);
  };
  if (delayMs <= 0) fire();
  else window.setTimeout(fire, delayMs);
}

onLocaleLoaded(() => {
  engine3d?.syncPrivacyLabel();
  engine?.syncPrivacyLabel();
  syncSantaHatBubbleUI();
  if (fishingController?.isActive()) {
    fishingController.refreshLocale?.();
    fishingController.applySnapshotFromStore(fishingSnapshot);
  }
  teaserWandController?.refreshLocale();
  pianoController?.refreshLocale();
});

function applySettings(payload: AndroidSettingsPayload): void {
  if (!payload || typeof payload !== 'object') return;
  initialSettingsReceived = true;
  if (payload.hostRole === 'preview' || payload.hostRole === 'overlay') {
    currentHostRole = payload.hostRole;
    document.body.classList.toggle('kuro-preview-mode', currentHostRole === 'preview');
  }
  if (typeof payload.countTypingKeys === 'boolean') {
    currentCountTypingKeys = payload.countTypingKeys;
  }
  if (payload.language !== undefined) {
    currentLanguage = payload.language;
  }
  if (payload.resolvedLocale !== undefined) {
    currentResolvedLocale = payload.resolvedLocale;
  }
  setActiveLocale(currentLanguage, currentResolvedLocale);
  engine3d?.syncPrivacyLabel();
  engine?.syncPrivacyLabel();
  if (payload.catNameTags !== undefined) {
    currentCatNameTags = payload.catNameTags;
  }
  if (
    !initialFishingSyncedFromHost &&
    payload.fishingState &&
    typeof payload.fishingState === 'object'
  ) {
    initialFishingSyncedFromHost = true;
    const hostBaseline = normalizeFishingSnapshot(payload.fishingState);
    mergeExternalFishingSnapshot(payload.fishingState);
    if (hasStrictFishingProgressGain(fishingSnapshot, hostBaseline)) {
      notifyHostFishingState(fishingSnapshot);
    }
  }
  if (
    !initialKnittingSyncedFromHost &&
    payload.knittingState &&
    typeof payload.knittingState === 'object'
  ) {
    initialKnittingSyncedFromHost = true;
    const hostBaseline = normalizeKnittingPersisted(payload.knittingState);
    mergeExternalKnittingState(payload.knittingState);
    if (hasStrictKnittingProgressGain(knittingState, hostBaseline)) {
      notifyHostKnittingState(knittingState);
    }
  }
  syncSantaHatBubbleUI();

  const prevSkin = currentSkin;
  if (payload.wardrobe !== undefined) {
    hydrateWardrobeAssetsFromBridge(payload.wardrobe);
  }
  const breedId = payload.catBreed || lastBreedId || 'black';
  const builtinSkin = BUILTIN_WEB_CATS.find((c) => c.id === breedId);
  const skin: CatSkinConfig =
    builtinSkin ??
    (activeWardrobePkg && activeWardrobePkg.id === breedId && activeWardrobePkg.skin
      ? activeWardrobePkg.skin
      : activeWardrobeMeta && activeWardrobeMeta.id === breedId
        ? { ...BUILTIN_WEB_CATS[0], id: breedId, name: activeWardrobeMeta.name || breedId }
        : BUILTIN_WEB_CATS[0]);
  currentSkin = skin;
  let needsResize = false;

  if (payload.renderMode !== undefined) {
    const nextMode = normalizeRenderMode(payload.renderMode);
    if (nextMode !== currentRenderMode) {
      currentRenderMode = nextMode;
      if (nextMode !== '2d') webgl3dUnavailable = false;
    }
  }
  if (payload.collarColor !== undefined) {
    currentCollar = normalizeCollar(payload.collarColor);
  }
  if (typeof payload.laoWuHandover === 'boolean') {
    currentLaoWuHandover = payload.laoWuHandover;
  }
  if (payload.treatFlavor !== undefined) {
    currentTreatFlavor = normalizeTreatFlavor(payload.treatFlavor);
  }

  if (skin.id !== lastBreedId) {
    engine?.setCatAppearance(skin.id, skin);
    lastBreedId = skin.id;
    needsResize = true;
  }
  if (typeof payload.companionNightLamp === 'boolean') {
    currentCompanionNightLamp = payload.companionNightLamp;
  }

  const nameTagCfg = buildCurrentNameTagConfig();
  engine?.setNameTag(nameTagCfg);
  applyCrownVisibilityToEngines();

  const layout: KeyboardLayoutId =
    payload.keyboardLayout !== undefined
      ? normalizeKeyboardLayout(payload.keyboardLayout)
      : (lastLayout ?? '65');
  const orient: KeyboardOrientation =
    payload.keyboardOrientation === 'viewer'
      ? 'viewer'
      : payload.keyboardOrientation === 'cat'
        ? 'cat'
        : (lastOrient ?? 'cat');
  if (layout !== lastLayout || orient !== lastOrient) {
    engine?.setKeyboardConfig(layout, orient);
    lastLayout = layout;
    lastOrient = orient;
    needsResize = true;
  }

  if (typeof payload.opacity === 'number' && Number.isFinite(payload.opacity)) {
    const clampedOpacity = Math.max(0.2, Math.min(1.0, payload.opacity));
    const opacityStr = clampedOpacity >= 0.999 ? '' : String(clampedOpacity);
    canvas.style.opacity = opacityStr;
    canvas3d.style.opacity = opacityStr;
    if (visitGuestCanvasEl) {
      visitGuestCanvasEl.style.opacity = opacityStr;
    }
  }
  if (typeof payload.showKeyBubbles === 'boolean') {
    currentShowBubbles = payload.showKeyBubbles;
    if (engine) engine.showKeyBubbles = currentShowBubbles;
  }
  if (typeof payload.soundVolume === 'number' && Number.isFinite(payload.soundVolume)) {
    currentSoundVolume = Math.max(0, Math.min(1, payload.soundVolume));
    catAudio.setMasterVolume(currentSoundVolume);
  }
  if (typeof payload.soundMuted === 'boolean' || typeof payload.audioMuted === 'boolean') {
    currentAudioMuted = Boolean(payload.soundMuted) || Boolean(payload.audioMuted);
    catAudio.setMuted(currentAudioMuted);
  }
  if (typeof payload.soundEnabled === 'boolean') {
    currentSoundEnabled = payload.soundEnabled;
    catAudio.setEnabled(payload.soundEnabled);
  }
  if (typeof payload.idlePurrEnabled === 'boolean') {
    currentIdlePurrEnabled = payload.idlePurrEnabled;
    catAudio.setIdlePurrEnabled(currentIdlePurrEnabled);
  }
  if (typeof payload.typingSoundEnabled === 'boolean') {
    catAudio.setTypingSoundEnabled(payload.typingSoundEnabled);
  }
  cafeController?.syncAudioSettings();
  pianoController?.syncAudioSettings();
  if (typeof payload.privacyMode === 'boolean' && payload.privacyMode !== currentPrivacyMode) {
    currentPrivacyMode = payload.privacyMode;
    engine?.setPrivacyMode(currentPrivacyMode);
    pianoController?.setPrivacyMode(currentPrivacyMode);
    if (currentPrivacyMode) {
      if (
        treatActive ||
        Boolean(engine?.getTreatStatus().active) ||
        Boolean(engine3d?.getTreatStatus().active)
      ) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
      }
      if (fishingSnapshot.active || fishingController?.isActive()) {
        stopFishingAndroid();
      }
      if (cafeModeActive || cafeController?.isActive()) {
        stopCafeAndroid();
      }
      if (teaserWandActive || teaserWandController?.isActive()) {
        stopTeaserWandAndroid('privacy');
      }
      if (activeSkillStageId || skillPoseActive) {
        forceReleaseSkillStageAndroid();
      }
    }
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
  }
  if (cafeModeActive && isCafeUnsupportedNow()) {
    stopCafeAndroid();
  }
  const feline = isAndroidSkinFeline(skin.id, activeWardrobePkg, activeWardrobeMeta);
  if (typeof payload.headphones === 'boolean') {
    currentHeadphones = payload.headphones;
  }
  engine?.setHeadphones(currentHeadphones && feline);

  if (payload.tabletMode !== undefined) {
    currentTabletOn = payload.tabletMode === 'on';
  }
  engine?.setTabletActive(currentTabletOn && feline);

  if (payload.gamepadMode !== undefined) {
    currentGamepadMode =
      payload.gamepadMode === 'on' || payload.gamepadMode === 'off' ? payload.gamepadMode : 'auto';
  }
  engine?.setGamepadActive(shouldUseGamepadNow());

  if (payload.tailKeyMode !== undefined) {
    const mode: TailKeyMode =
      payload.tailKeyMode === 'custom' ||
      payload.tailKeyMode === 'edge' ||
      payload.tailKeyMode === 'off'
        ? payload.tailKeyMode
        : 'smart';
    currentTailKeyMode = mode;
    if (mode !== lastTailKeyMode) {
      engine?.setTailKeyConfig(mode, DEFAULT_TAIL_KEY_IDS);
      lastTailKeyMode = mode;
    }
  } else if (lastTailKeyMode === null) {
    engine?.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
    lastTailKeyMode = currentTailKeyMode;
  }

  if (payload.fpsCap !== undefined) {
    currentFpsCap =
      payload.fpsCap === 30
        ? 30
        : payload.fpsCap === 60
          ? 60
          : payload.fpsCap === 999
            ? 999
            : 0;
    engine?.setFpsCap(currentFpsCap);
    engine3d?.setFpsCap(currentFpsCap);
  }

  if (typeof payload.showMouse === 'boolean' && payload.showMouse !== currentShowMouse) {
    currentShowMouse = payload.showMouse;
    engine?.setMouseVisible(currentShowMouse);
    needsResize = true;
  }

  activateRenderEngine(prevSkin);
  if (needsResize && !active3d) {
    engine?.resize();
  }
  pianoController?.syncBreed(currentSkin.id);
  pushHostAppearanceToNative();
}

function cancelPetBurst(): void {
  const hadActive = petAnimRaf !== null || petResetTimer !== null;
  if (petAnimRaf !== null) {
    cancelAnimationFrame(petAnimRaf);
    petAnimRaf = null;
  }
  if (petResetTimer !== null) {
    window.clearTimeout(petResetTimer);
    petResetTimer = null;
  }
  if (hadActive) {
    if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
    else engine?.onWindowCursor(-1, -1, false, 'touch');
  }
}

function triggerPetBurst(): void {
  if (
    fishingSnapshot.active ||
    fishingController?.isActive() ||
    cafeModeActive ||
    pianoModeActive ||
    teaserWandActive
  ) {
    return;
  }
  if (petAnimRaf !== null) {
    cancelAnimationFrame(petAnimRaf);
    petAnimRaf = null;
  }
  if (petResetTimer !== null) {
    window.clearTimeout(petResetTimer);
    petResetTimer = null;
  }
  const start = performance.now();
  const duration = 680;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    const wave = Math.sin(t * Math.PI * 4.0) * 0.14;
    if (active3d && engine3d) engine3d.onWindowCursor(0.48 + wave, 0.36, true);
    else engine?.onWindowCursor(0.48 + wave, 0.36, true, 'touch');
    if (t < 1) {
      petAnimRaf = requestAnimationFrame(step);
    } else {
      petAnimRaf = null;
      petResetTimer = window.setTimeout(() => {
        petResetTimer = null;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }, 320);
    }
  };
  petAnimRaf = requestAnimationFrame(step);
}

const bridge = {
  setSettings(payloadOrJson: AndroidSettingsPayload | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as AndroidSettingsPayload)
          : payloadOrJson;
      applySettings(data);
    } catch (e) {
      console.error('KuroAndroid.setSettings error', e);
    }
  },

  setLocale(language?: string, resolvedLocale?: string): void {
    if (language !== undefined) currentLanguage = language;
    if (resolvedLocale !== undefined) currentResolvedLocale = resolvedLocale;
    setActiveLocale(currentLanguage, currentResolvedLocale);
    engine3d?.syncPrivacyLabel();
    engine?.syncPrivacyLabel();
    syncSantaHatBubbleUI();
    if (fishingController?.isActive()) {
      fishingController.refreshLocale?.();
      fishingController.applySnapshotFromStore(fishingSnapshot);
    }
    teaserWandController?.refreshLocale();
    pianoController?.refreshLocale();
  },

  setDisplaySleeping(sleeping: boolean): void {
    setDisplaySleeping(sleeping);
  },

  startFishing(): void {
    void startFishingAndroid();
  },

  stopFishing(): void {
    stopFishingAndroid();
  },

  startCafe(): void {
    void startCafeAndroid();
  },

  stopCafe(): void {
    stopCafeAndroid();
  },

  setTeaserWandActive(active: boolean, hideHud?: boolean): void {
    if (active) {
      void startTeaserWandAndroid(Boolean(hideHud));
    } else {
      stopTeaserWandAndroid('manual');
    }
  },

  setPianoActive(active: boolean, optsOrJson?: string | AndroidPianoStartOptions): void {
    if (!active) {
      stopPianoAndroid();
      return;
    }
    let opts: AndroidPianoStartOptions | undefined;
    if (typeof optsOrJson === 'string' && optsOrJson.trim()) {
      try {
        opts = JSON.parse(optsOrJson) as AndroidPianoStartOptions;
      } catch (e) {
        console.error('KuroAndroid.setPianoActive opts JSON error', e);
      }
    } else if (optsOrJson && typeof optsOrJson === 'object') {
      opts = optsOrJson;
    }
    void startPianoAndroid(opts);
  },

  pianoAction(action: string, value?: string): void {
    pianoController?.handleAction(action, value);
  },

  handleSkillCommand(cmdOrJson: string | Record<string, unknown>): void {
    handleSkillCommandAndroid(cmdOrJson);
  },

  captureSkillSnapshot(reqId: string, optionsOrJson?: string | Record<string, unknown>): void {
    captureSkillSnapshotAndroid(reqId, optionsOrJson);
  },

  setEdgePeek(side: 'none' | 'left' | 'right'): void {
    applyEdgePeek(side);
  },

  setEdgePeekPreview(side: 'none' | 'left' | 'right'): void {
    applyEdgePeekPreview(side);
  },

  setVisitRoom(active: boolean, roomPayloadOrJson?: AndroidVisitRoomPayload | string | null): void {
    if (!active) {
      leaveVisitRoomAndroid();
      return;
    }
    try {
      const room: AndroidVisitRoomPayload =
        typeof roomPayloadOrJson === 'string'
          ? (JSON.parse(roomPayloadOrJson) as AndroidVisitRoomPayload)
          : (roomPayloadOrJson ?? {});
      void enterVisitRoomAndroid(room);
    } catch (e) {
      console.error('KuroAndroid.setVisitRoom error', e);
    }
  },

  onVisitRelay(msgOrJson: Record<string, unknown> | string): void {
    try {
      const msg =
        typeof msgOrJson === 'string'
          ? (JSON.parse(msgOrJson) as Record<string, unknown>)
          : msgOrJson;
      if (!msg || typeof msg !== 'object') return;
      if (visitGuestController) {
        visitGuestController.handleRelay(msg);
      } else if (visitRoomActive) {
        pendingVisitRelays.push(msg);
        if (pendingVisitRelays.length > 48) {
          pendingVisitRelays.shift();
        }
      }
    } catch (e) {
      console.error('KuroAndroid.onVisitRelay error', e);
    }
  },

  getHostAppearanceJson(): string {
    try {
      return JSON.stringify(
        buildAndroidVisitHostAppearance({
          skin: currentSkin,
          activePkg: activeWardrobePkg,
          activeMeta: activeWardrobeMeta,
          collar: isNonCatBreedId(currentSkin.id) ? 'none' : currentCollar,
          nameTag: buildCurrentNameTagConfig(),
          santaHat: isSantaHatActive(),
          christmasScarf: isChristmasScarfActive(),
          crownVisible: isAnyCrownVisibleForSync(),
          crownVariant: getActiveCrownVariantForSync(),
          renderMode: currentRenderMode,
          loadout: getEffectiveAndroidLoadout(),
          bridgeAcc: activeBridgeAccessories,
        }),
      );
    } catch {
      return '{}';
    }
  },

  setFishingRuleMode(mode: string): void {
    const next: FishingRuleMode = normalizeFishingRuleMode(mode);
    fishingSnapshot.ruleMode = next;
    fishingSnapshot.typingCountEnabled = next === 'focus';
    fishingController?.setRuleMode(next);
    syncFishingSnapshotToHost(true);
  },

  setFishingPlayMode(mode: string): void {
    const next: FishingPlayMode = mode === 'manual' ? 'manual' : 'companion';
    fishingSnapshot.playMode = next;
    fishingController?.setPlayMode(next);
    syncFishingSnapshotToHost(true);
  },

  setFishingTypingCount(enabled: boolean): void {
    this.setFishingRuleMode(enabled ? 'focus' : 'casual');
  },

  setWearCrown(wear: boolean): void {
    if (!fishingSnapshot.crownUnlocked) return;
    const next = Boolean(wear);
    fishingSnapshot.wearCrown = next;
    if (next) {
      fishingSnapshot.wearDiamondCrown = false;
      fishingSnapshot.wearTwinCrown = false;
    }
    if (next && knittingState.wearSantaHat) {
      knittingState = { ...knittingState, wearSantaHat: false };
      syncKnittingStateToHost(true);
      applySantaHatVisibilityToEngines(false);
    }
    applyCrownVisibilityToEngines();
    if (fishingController) {
      fishingController.setWearCrown(next);
    } else {
      syncFishingSnapshotToHost(true);
    }
    pushHostAppearanceToNative();
  },

  setWearDiamondCrown(wear: boolean): void {
    if (!fishingSnapshot.diamondCrownUnlocked) return;
    const next = Boolean(wear);
    fishingSnapshot.wearDiamondCrown = next;
    if (next) {
      fishingSnapshot.wearCrown = false;
      fishingSnapshot.wearTwinCrown = false;
    }
    if (next && knittingState.wearSantaHat) {
      knittingState = { ...knittingState, wearSantaHat: false };
      syncKnittingStateToHost(true);
      applySantaHatVisibilityToEngines(false);
    }
    applyCrownVisibilityToEngines();
    if (fishingController?.setWearDiamondCrown) {
      fishingController.setWearDiamondCrown(next);
    } else {
      syncFishingSnapshotToHost(true);
    }
    pushHostAppearanceToNative();
  },

  setWearTwinCrown(wear: boolean): void {
    if (!fishingSnapshot.twinCrownUnlocked) return;
    const next = Boolean(wear);
    fishingSnapshot.wearTwinCrown = next;
    if (next) {
      fishingSnapshot.wearCrown = false;
      fishingSnapshot.wearDiamondCrown = false;
    }
    if (next && knittingState.wearSantaHat) {
      knittingState = { ...knittingState, wearSantaHat: false };
      syncKnittingStateToHost(true);
      applySantaHatVisibilityToEngines(false);
    }
    applyCrownVisibilityToEngines();
    if (fishingController?.setWearTwinCrown) {
      fishingController.setWearTwinCrown(next);
    } else {
      syncFishingSnapshotToHost(true);
    }
    pushHostAppearanceToNative();
  },

  setWearSantaHat(wear: boolean): void {
    if (!knittingState.santaHatUnlocked) return;
    const next = Boolean(wear);
    knittingState = { ...knittingState, wearSantaHat: next };
    if (
      next &&
      (fishingSnapshot.wearCrown || fishingSnapshot.wearDiamondCrown || fishingSnapshot.wearTwinCrown)
    ) {
      fishingSnapshot.wearCrown = false;
      fishingSnapshot.wearDiamondCrown = false;
      fishingSnapshot.wearTwinCrown = false;
      applyCrownVisibilityToEngines();
      fishingController?.applySnapshotFromStore(fishingSnapshot);
      syncFishingSnapshotToHost(true);
    }
    syncKnittingStateToHost(true);
    applySantaHatVisibilityToEngines(true);
    pushHostAppearanceToNative();
  },

  setWearChristmasScarf(wear: boolean): void {
    if (!knittingState.christmasScarfUnlocked) return;
    const next = Boolean(wear);
    knittingState = { ...knittingState, wearChristmasScarf: next };
    syncKnittingStateToHost(true);
    if (engine3d) {
      engine3d.setChristmasScarfVisible(isChristmasScarfActive(), true);
    }
    engine?.setChristmasScarfVisible(isChristmasScarfActive());
    syncSantaHatBubbleUI();
    pushHostAppearanceToNative();
  },

  syncKnittingState(payloadOrJson: Partial<KnittingPersistedState> | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as Partial<KnittingPersistedState>)
          : payloadOrJson;
      mergeExternalKnittingState(data);
    } catch (e) {
      console.error('KuroAndroid.syncKnittingState error', e);
    }
  },

  dismissSantaHatBubble(): void {
    dismissSantaHatBubble();
  },

  getKnittingStateJson(): string {
    return JSON.stringify(normalizeKnittingPersisted(knittingState));
  },

  setUseGoldRod(use: boolean): void {
    if (!fishingSnapshot.goldRodUnlocked) return;
    const next = Boolean(use);
    fishingSnapshot.useGoldRod = next;
    if (next) fishingSnapshot.useDiamondRod = false;
    fishingController?.setUseGoldRod(next);
    syncFishingSnapshotToHost(true);
  },

  setUseDiamondRod(use: boolean): void {
    if (!fishingSnapshot.diamondRodUnlocked) return;
    const next = Boolean(use);
    fishingSnapshot.useDiamondRod = next;
    if (next) fishingSnapshot.useGoldRod = false;
    fishingController?.setUseDiamondRod?.(next);
    syncFishingSnapshotToHost(true);
  },

  syncFishingState(payloadOrJson: Partial<FishingSnapshot> | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as Partial<FishingSnapshot>)
          : payloadOrJson;
      mergeExternalFishingSnapshot(data);
    } catch (e) {
      console.error('KuroAndroid.syncFishingState error', e);
    }
  },

  getFishingStateJson(): string {
    return JSON.stringify(cloneFishingSnapshot(fishingSnapshot));
  },

  onTrimMemory(severe = false): void {
    if (severe) {
      memoryTrimmedOffscreen = true;
      cancelPetBurst();
      if (treatActive) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
        syncSantaHatBubbleUI();
      }
      if (fishingController || fishingSnapshot.active) {
        stopFishingAndroid();
      }
      if (cafeController || cafeModeActive) {
        disposeCafeController();
      }
      if (pianoController || pianoModeActive) {
        disposePianoController(false);
      }
      if (teaserWandController || teaserWandActive) {
        disposeTeaserWandController();
      }
      if (activeSkillStageId || skillPoseActive || skillVfxInstance) {
        forceReleaseSkillStageAndroid();
      }
      if (visitGuestController || visitRoomActive) {
        leaveVisitRoomAndroid();
      }
      clearAndroidWardrobeCaches();
      disposeEngine3D();
      disposeEngine2D();
      return;
    }
    if (!fishingSnapshot.active && fishingController) {
      disposeFishingController(false);
    }
    if (!cafeModeActive && cafeController) {
      disposeCafeController();
    }
    if (!pianoModeActive && pianoController) {
      disposePianoController(false);
    }
    if (!teaserWandActive && teaserWandController) {
      disposeTeaserWandController();
    }
    if (active3d) {
      disposeEngine2D();
      engine3d?.releaseCachedResources();
    } else {
      disposeEngine3D();
      engine?.releaseCachedResources();
    }
  },

  onTypingBurst(count = 1, kind: 'char' | 'delete' | 'enter' | 'space' = 'char'): void {
    if (currentPrivacyMode) {
      if (active3d && engine3d) engine3d.onPrivacyTyping();
      else engine?.onPrivacyTyping();
      return;
    }
    const taps = Math.max(1, Math.min(4, Math.round(count)));
    recordAndroidTypingKeys(taps);
    if (cafeModeActive) {
      cafeController?.onTypingActivity();
      return;
    }
    if (pianoModeActive) {
      pianoController?.onTypingInput(taps);
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive() || teaserWandActive) {
      return;
    }
    for (let i = 0; i < taps; i++) {
      let vk: number;
      if (kind === 'delete') {
        vk = 0x08;
      } else if (kind === 'enter') {
        vk = 0x0d;
      } else if (kind === 'space') {
        vk = 0x20;
      } else {
        burstStep++;
        if (currentTailKeyMode !== 'off' && burstStep % 7 === 0) {
          vk = TAIL_TAILSLAP_VKS[burstStep % TAIL_TAILSLAP_VKS.length];
        } else if (burstStep % 2 === 0) {
          vk = LEFT_HAND_VKS[(burstStep * 3) % LEFT_HAND_VKS.length];
        } else {
          vk = RIGHT_HAND_VKS[(burstStep * 5) % RIGHT_HAND_VKS.length];
        }
      }
      tapVk(vk, i * 52, 78);
    }
  },

  onKeyDown(vk: number, repeat = false): void {
    const isRepeat = Boolean(repeat);
    if (currentPrivacyMode) {
      if (!isRepeat) {
        if (active3d && engine3d) engine3d.onPrivacyTyping();
        else engine?.onPrivacyTyping();
      }
      return;
    }
    recordAndroidTypingKeys(1, vk, isRepeat);
    if (cafeModeActive) {
      if (!isRepeat) cafeController?.onTypingActivity();
      return;
    }
    if (pianoModeActive) {
      if (!isRepeat) pianoController?.onTypingInput(1);
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive() || teaserWandActive) {
      return;
    }
    if (!isRepeat) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyDown(vk, isRepeat);
    else engine?.onKeyDown(vk, isRepeat);
  },

  onKeyUp(vk: number): void {
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    if (!currentPrivacyMode) {
      catAudio.playKeyUp(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyUp(vk);
    engine?.onKeyUp(vk);
  },

  onScreenTap(nx = 0.5, ny = 0.5, rightBtn = false): void {
    if (!currentPrivacyMode) {
      recordAndroidTypingKeys(1, undefined, false, 'mouse');
    }
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    if (!currentShowMouse) return;
    if (currentPrivacyMode) {
      if (active3d && engine3d) engine3d.onPrivacyTyping();
      else engine?.onPrivacyTyping();
      return;
    }
    const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
    const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
    const btn = rightBtn ? 'right' : 'left';
    if (active3d && engine3d) {
      engine3d.onGlobalMouseMove(clampedX, clampedY);
      catAudio.playMouseDown(btn);
      engine3d.onMouseDown(btn);
      window.setTimeout(() => {
        if (!currentPrivacyMode) catAudio.playMouseUp(btn);
        engine3d?.onMouseUp(btn);
      }, 95);
    } else if (engine) {
      engine.onGlobalMouseMove(clampedX, clampedY);
      catAudio.playMouseDown(btn);
      engine.onMouseDown(btn);
      window.setTimeout(() => {
        if (!currentPrivacyMode) catAudio.playMouseUp(btn);
        engine?.onMouseUp(btn);
      }, 95);
    }
  },

  onGamepadState(payloadOrJson: (GamepadInputState & { active?: boolean }) | string): void {
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    try {
      const p =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as GamepadInputState & { active?: boolean })
          : payloadOrJson;
      if (!p) return;
      const nextLive = Boolean(p.active);
      if (nextLive !== liveGamepadActive) {
        liveGamepadActive = nextLive;
        const useGp = shouldUseGamepadNow();
        engine?.setGamepadActive(useGp);
        engine3d?.setGamepadActive(useGp);
      }
      if (shouldUseGamepadNow()) {
        if (active3d && engine3d) engine3d.onGamepadState(p);
        else engine?.onGamepadState(p);
      }
    } catch (e) {
      console.error('KuroAndroid.onGamepadState error', e);
    }
  },

  startTreat(flavor?: string, sessionId?: number): void {
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      treatSessionId = sessionId;
    }
    const nextFlavor = normalizeTreatFlavor(flavor ?? currentTreatFlavor);
    if (
      currentPrivacyMode ||
      !isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta) ||
      !hasFishingTreatStock(fishingSnapshot, nextFlavor)
    ) {
      stopTreatEnginesSilently();
      treatActive = false;
      notifyHostTreatEnded(treatSessionId);
      syncSantaHatBubbleUI();
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive()) {
      stopFishingAndroid();
    }
    if (cafeModeActive || cafeController?.isActive()) {
      stopCafeAndroid();
    }
    if (pianoModeActive || pianoController?.isActive()) {
      stopPianoAndroid();
    }
    if (teaserWandActive || teaserWandController?.isActive()) {
      stopTeaserWandAndroid('switch_mode');
    }
    if (activeSkillStageId || skillPoseActive) {
      forceReleaseSkillStageAndroid();
    }
    applyEdgePeek('none');
    cancelPetBurst();
    currentTreatFlavor = nextFlavor;
    suppressTreatEndSync = true;
    try {
      treatActive = true;
      if (active3d && engine3d) {
        engine?.stopTreatMode();
        engine3d.startTreatMode(currentTreatFlavor);
      } else if (engine) {
        engine3d?.stopTreatMode();
        engine.startTreatMode(currentTreatFlavor);
      }
    } finally {
      suppressTreatEndSync = false;
    }
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
  },

  stopTreat(sessionId?: number): void {
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      treatSessionId = sessionId;
    }
    treatActive = false;
    stopTreatEnginesSilently();
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
  },

  setTreatPointer(nx: number, ny: number, pressed = true): void {
    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    if (!treatActive) {
      if (activeEngine.getTreatStatus().active) {
        treatActive = true;
        notifyHostTreatSyncActive(true, treatSessionId);
        syncSantaHatBubbleUI();
      } else {
        return;
      }
    }
    const { clientX, clientY } = normalizedToClientPoint(nx, ny);
    activeEngine.setTreatPointer(clientX, clientY, Boolean(pressed));
  },

  onPreviewTouch(
    phase: 'down' | 'move' | 'up' | 'cancel',
    nx: number,
    ny: number,
    rubbing = false,
    isTap = false,
  ): void {
    if (teaserWandActive && teaserWandController?.isActive()) {
      teaserWandController.setExternalPointer(nx, ny, phase === 'down' || phase === 'move');
      return;
    }
    if (pianoModeActive && pianoController?.isActive()) {
      if (phase === 'down') {
        pianoController.unlockAudio();
      } else if (phase === 'up' && isTap && pianoController.getSnapshot().mode === 'typing') {
        pianoController.triggerTapNote();
      }
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive() || cafeModeActive) return;
    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    const engineTreatActive = activeEngine.getTreatStatus().active;
    if (!treatActive && engineTreatActive) {
      treatActive = true;
      notifyHostTreatSyncActive(true, treatSessionId);
      syncSantaHatBubbleUI();
    } else if (treatActive && !engineTreatActive) {
      treatActive = false;
      notifyHostTreatEnded(treatSessionId);
      syncSantaHatBubbleUI();
    }

    if (phase === 'down') {
      previewTouchStartedInTreat = treatActive;
      previewPettingActive = false;
    }

    if (treatActive) {
      if (previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }
      const { clientX, clientY } = normalizedToClientPoint(nx, ny);
      activeEngine.setTreatPointer(clientX, clientY, phase === 'down' || phase === 'move');
      if (phase === 'up' || phase === 'cancel') {
        previewTouchStartedInTreat = false;
      }
      return;
    }

    if (phase === 'down') {
      return;
    }
    if (phase === 'move') {
      if (rubbing) {
        const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
        const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
        if (visitRoomActive && clampedX >= 0.52) return;
        const hostNx = visitRoomActive ? Math.min(1, clampedX / 0.56) : clampedX;
        previewPettingActive = true;
        if (active3d && engine3d) engine3d.onWindowCursor(hostNx, clampedY, true);
        else engine?.onWindowCursor(hostNx, clampedY, true, 'touch');
      }
      return;
    }
    if (phase === 'up') {
      const startedInTreat = previewTouchStartedInTreat;
      previewTouchStartedInTreat = false;
      if (rubbing || previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      } else if (isTap && !startedInTreat) {
        bridge.tapAt(nx, ny);
      }
      return;
    }
    if (phase === 'cancel') {
      previewTouchStartedInTreat = false;
      if (rubbing || previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }
    }
  },

  setPrivacyMode(active: boolean): void {
    currentPrivacyMode = Boolean(active);
    engine?.setPrivacyMode(currentPrivacyMode);
    engine3d?.setPrivacyMode(currentPrivacyMode);
    pianoController?.setPrivacyMode(currentPrivacyMode);
    if (currentPrivacyMode) {
      if (
        treatActive ||
        Boolean(engine?.getTreatStatus().active) ||
        Boolean(engine3d?.getTreatStatus().active)
      ) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
      }
      if (fishingSnapshot.active || fishingController?.isActive()) {
        stopFishingAndroid();
      }
      if (cafeModeActive || cafeController?.isActive()) {
        stopCafeAndroid();
      }
      if (teaserWandActive || teaserWandController?.isActive()) {
        stopTeaserWandAndroid('privacy');
      }
      if (activeSkillStageId || skillPoseActive) {
        forceReleaseSkillStageAndroid();
      }
    }
    syncAndroidNightLamp(false);
    syncSantaHatBubbleUI();
    syncSkillOverlayVisibility();
  },

  onPrivacyTyping(): void {
    if (active3d && engine3d) engine3d.onPrivacyTyping();
    else engine?.onPrivacyTyping();
  },

  tapAt(nx: number, ny: number): void {
    if (teaserWandActive) return;
    if (pianoModeActive) {
      if (pianoController?.getSnapshot().mode === 'typing') {
        pianoController.triggerTapNote();
      } else {
        pianoController?.unlockAudio();
      }
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive() || cafeModeActive) return;
    const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
    const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;

    // Right half belongs to the visiting guest cat during Online Visit multiplayer
    if (visitRoomActive && visitGuestController && clampedX >= 0.52) {
      const guestNx = Math.max(0, Math.min(1, (clampedX - 0.52) / 0.48));
      const action = visitGuestController.handleGuestTap(guestNx, clampedY);
      try {
        getAndroidHost()?.onVisitGuestTap?.(action);
      } catch {
        // optional host bridge
      }
      return;
    }

    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    const target = active3d && engine3d ? canvas3d : canvas;
    const rect = target.getBoundingClientRect();
    const stageW = window.innerWidth || rect.width || target.clientWidth || 1;
    const stageH = window.innerHeight || rect.height || target.clientHeight || 1;
    const clientX = clampedX * stageW;
    const clientY = clampedY * stageH;

    // Tapping Overhead Skill Bubble (close × or open skill)
    if (
      skillOverheadBubbleEl &&
      !skillOverheadBubbleEl.classList.contains('hidden') &&
      activeSkillBubble
    ) {
      const sbr = skillOverheadBubbleEl.getBoundingClientRect();
      const pad = 6;
      if (
        clientX >= sbr.left - pad &&
        clientX <= sbr.right + pad &&
        clientY >= sbr.top - pad &&
        clientY <= sbr.bottom + pad
      ) {
        const closeEl = skillOverheadBubbleEl.querySelector<HTMLElement>('.kc-sb-close');
        if (closeEl) {
          const cr = closeEl.getBoundingClientRect();
          if (
            clientX >= cr.left - 8 &&
            clientX <= cr.right + 8 &&
            clientY >= cr.top - 8 &&
            clientY <= cr.bottom + 8
          ) {
            dismissSkillOverheadBubbleAndroid();
            return;
          }
        }
        const targetId = activeSkillBubble.skillId;
        dismissSkillOverheadBubbleAndroid();
        requestOpenSkill(targetId);
        return;
      }
    }

    // Tapping Skill Dock Pill (quick action or open skill)
    if (
      skillDockPillEl &&
      !skillDockPillEl.classList.contains('hidden') &&
      activeSkillDock
    ) {
      const sdr = skillDockPillEl.getBoundingClientRect();
      const pad = 6;
      if (
        clientX >= sdr.left - pad &&
        clientX <= sdr.right + pad &&
        clientY >= sdr.top - pad &&
        clientY <= sdr.bottom + pad
      ) {
        const qaEl = skillDockPillEl.querySelector<HTMLElement>('.kc-sd-act');
        if (qaEl) {
          const qr = qaEl.getBoundingClientRect();
          if (
            clientX >= qr.left - 6 &&
            clientX <= qr.right + 6 &&
            clientY >= qr.top - 6 &&
            clientY <= qr.bottom + 6
          ) {
            triggerSkillDockQuickAction();
            return;
          }
        }
        requestOpenSkill(activeSkillDock.skillId);
        return;
      }
    }

    // Tapping × (with generous touch slop) on the one-time Santa Hat bubble dismisses it immediately
    if (
      santaHatBubbleEl &&
      !santaHatBubbleEl.classList.contains('hidden') &&
      btnSantaHatBubbleCloseEl
    ) {
      const br = btnSantaHatBubbleCloseEl.getBoundingClientRect();
      const pad = 10;
      if (
        clientX >= br.left - pad &&
        clientX <= br.right + pad &&
        clientY >= br.top - pad &&
        clientY <= br.bottom + pad
      ) {
        dismissSantaHatBubble();
        return;
      }
    }

    // Tapping the Vintage Night Lamp or its × pill dismisses the lamp until tomorrow 18:00
    if (androidNightLampLit && activeEngine.hitTestNightLampAtClientPoint(clientX, clientY)) {
      dismissAndroidNightLampUntilTomorrow();
      return;
    }

    // Tapping the fish name tag calls the cat by name (same as desktop)
    if (
      !currentPrivacyMode &&
      !treatActive &&
      currentCollar !== 'none' &&
      isAndroidSkinFeline(currentSkin.id, activeWardrobePkg, activeWardrobeMeta)
    ) {
      if (activeEngine.hitTestNameTagAtClientPoint(clientX, clientY)) {
        cancelPetBurst();
        activeEngine.callCatByName();
        return;
      }
    }

    // Direct clickable keyboard on Android (pure visual + audio animation, never injects OS text!)
    if (!currentPrivacyMode && !treatActive && !shouldUseGamepadNow()) {
      const keyHit = activeEngine.hitTestKeyAtClientPoint(clientX, clientY);
      if (keyHit && keyHit.vkCodes.length > 0) {
        cancelPetBurst();
        tapVk(keyHit.vkCodes[0], 0, 115, true);
        return;
      }
    }

    const zone = activeEngine.onCatTapAtClientPoint(clientX, clientY);
    if (currentSkin.id !== 'naiwa' && (zone === 'head' || zone === null || currentSkin.id === 'dafeiyu')) {
      triggerPetBurst();
    } else {
      cancelPetBurst();
    }
  },

  setDragging(dragging: boolean, velX = 0): void {
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    const isDragging = Boolean(dragging);
    if (isDragging) {
      cancelPetBurst();
    }
    const vx = Number.isFinite(velX) ? velX : 0;
    if (active3d && engine3d) engine3d.setDragging(isDragging, vx);
    else engine?.setDragging(isDragging, vx);
  },

  updateDragVelocity(velX: number, velY = 0): void {
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    const vx = Number.isFinite(velX) ? velX : 0;
    const vy = Number.isFinite(velY) ? velY : 0;
    if (active3d && engine3d) engine3d.updateDragVelocity(vx, vy);
    else engine?.updateDragVelocity(vx, vy);
  },

  petHead(): void {
    triggerPetBurst();
  },

  petMove(relX: number, relY: number, active: boolean): void {
    if (
      fishingSnapshot.active ||
      fishingController?.isActive() ||
      cafeModeActive ||
      pianoModeActive ||
      teaserWandActive
    ) {
      return;
    }
    if (active3d && engine3d) engine3d.onWindowCursor(relX, relY, Boolean(active));
    else engine?.onWindowCursor(relX, relY, Boolean(active), 'touch');
  },

  resize(): void {
    if (active3d && engine3d) engine3d.resize();
    else engine?.resize();
    visitGuestController?.resize();
    teaserWandController?.resize();
    if (androidNightLampLit && positionAndroidNightLampClosePill()) {
      companionLampCloseEl?.classList.remove('hidden');
    }
  },
};

(window as unknown as {
  KuroAndroid: typeof bridge;
  __kuroSetDisplaySleeping?: (sleeping: boolean) => void;
}).KuroAndroid = bridge;
(window as unknown as {
  __kuroSetDisplaySleeping?: (sleeping: boolean) => void;
}).__kuroSetDisplaySleeping = setDisplaySleeping;

const ro = new ResizeObserver(() => {
  if (active3d && engine3d) engine3d.resize();
  else engine?.resize();
  visitGuestController?.resize();
  teaserWandController?.resize();
  if (androidNightLampLit && positionAndroidNightLampClosePill()) {
    companionLampCloseEl?.classList.remove('hidden');
  }
});
ro.observe(document.documentElement);
if (visitHostLayerEl) ro.observe(visitHostLayerEl);

// Standalone browser fallback: if native Android never pushes setSettings() within 900ms,
// bootstrap the default 2D engine so opening android-web.html directly still previews the cat.
window.setTimeout(() => {
  if (!initialSettingsReceived && !engine && !engine3d && !memoryTrimmedOffscreen) {
    activateRenderEngine();
  }
}, 900);
