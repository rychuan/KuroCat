/**
 * LOCAL FORK CUSTOMIZATIONS — the single door into `src/local/`.
 *
 * Every file under this directory is ours; upstream has no reason to look here, so an upstream
 * merge never touches them. Hot upstream files (`src/main.ts`, `src/agentCompanion.ts`,
 * `src/catEngine.ts`, …) therefore import from `'./local'` and nothing else in here: one import
 * line to re-insert after a merge instead of five, and the module paths stay free to move.
 *
 * What is re-exported is what an outside file actually calls — not every symbol in here. The
 * barrel is deliberately shallow (no side effects, no top-level Tauri import) so the pure
 * helpers stay loadable from Node in `scripts/test-*.mjs`.
 *
 * See LOCAL_FORK.md for the merge rules.
 */

// Bubble rules: out-of-order tolerance, render coalescing, age labels, workspace folding.
export {
  advanceGuardTs,
  bubbleText,
  bubbleTonePriority,
  bubbleTtlMs,
  createCoalescer,
  createPhaseTicker,
  elapsedLabel,
  foldWorkspaceGroups,
  hasRunningStatus,
  isPinnedStatus,
  MAX_PILLS_PER_WORKSPACE,
  phaseHint,
  phaseHintText,
  PhaseClock,
  selectVisiblePills,
  shouldDropOutOfOrder,
  withElapsed,
  type BubblePill,
} from './bubblePolicy';
export { computeAgentBubbleStackLayout } from './bubbleLayout';
export type { AgentBubbleStackLayout, AgentBubbleStackLayoutInput } from './bubbleLayout';
export { bubbleOrderChanged, bubblePillView, collectBubblePills, selectBubbleEvictionKey } from './bubbleRender';
export type { BubblePillView, CompanionBubble } from './bubbleRender';

// The DOM half: hover tooltip, click-to-jump, the native hit rect.
export {
  attachBubbleStack,
  bubbleTooltipText,
  reportBubbleHitRect,
} from './bubbleUi';

// Media debounce: 2 s before wearing the headphones, 6 s of silence before taking them off.
export { createMediaGate, MEDIA_OFF_DELAY_MS, MEDIA_ON_DELAY_MS } from './media';
export type { MediaGate } from './media';

// Strings this fork adds on top of `locales/*.json`.
export {
  angerPlateClampedHint,
  angerPlateEditorColorError,
  angerPlateEditorCountError,
  angerPlateEditorLabel,
  angerPlateEditorLine,
  angerPlateEditorRestoreConfirm,
  angerPlateEditorSaveFailed,
  angerPlateEditorSaved,
  angerPlateEditorSource,
  angerPlateEditorTextError,
  angerPlateHint,
  angerPlateLabel,
  angerPlateText,
  aliceLayoutLabel,
  headphoneAutoLabel,
  orcaBridgeLabel,
} from './strings';
export type { AngerPlateEditorLabelKey, AngerPlateHintKey, AngerPlateLabelKey } from './strings';

// Round 42: the content editor's draft model and DOM controller.
export {
  draftForLocale,
  initAngerPlateEditor,
  mergeLocaleDraft,
  restoredAngerPlateContent,
  validateAngerPlateDraft,
} from './angerPlateEditor';
export type {
  AngerPlateDraftIssue,
  AngerPlateEditor,
  AngerPlateEditorCopy,
  AngerPlateEditorOptions,
} from './angerPlateEditor';
export { ANGER_PLATE_EDITOR_COPY } from './angerPlateMenuCopy';

// The anger plate: per-glyph typography, its lifecycle, and the lazy billboard mount.
export {
  advancePlate,
  ANGER_PLATE_BAKE,
  ANGER_PLATE_DEFAULT_SETTINGS,
  ANGER_PLATE_HOLD_RANGE,
  ANGER_PLATE_HOLD_TIMINGS,
  ANGER_PLATE_PALETTE,
  ANGER_PLATE_POLICY,
  ANGER_PLATE_OFFSET_RANGE,
  ANGER_PLATE_SCALE_RANGE,
  ANGER_PLATE_SHAKE_TIERS,
  ANGER_PLATE_TIMING,
  angerPlateHoldSecs,
  angerPlateSettings,
  angerPlateTiming,
  clampAngerPlateHoldSec,
  clampAngerPlateOffset,
  clampAngerPlateScale,
  clampAngerPlateShake,
  createPlateClock,
  drawPlate,
  inkRectPx,
  layoutPlate,
  mixHex,
  ndcRectToPx,
  normalizeAngerPlateContent,
  normalizeAngerPlateSettings,
  plateFont,
  plateNdcRect,
  platePhase,
  plateScaleFit,
  plateScaleRect,
  plateShiftRect,
  plateStale,
  setAngerPlateSettings,
  stepAngerPlate,
} from './angerPlate';
export {
  ANGER_LEVEL,
  angerEffectiveLevel,
  angerLevelArcs,
  angerLevelOnRealKey,
  angerLevelShakeTier,
  angerLevelTick,
  angerLevelTyping,
  angerLevelWantsOutburst,
  angerLevelTailPoke,
  angerLevelTailSync,
  angerLevelRaiseLevel,
  createAngerLevelTail,
  createAngerLevel,
} from './angerLevel';
export type { AngerLevelState } from './angerLevel';
export type { AngerLevelTail } from './angerLevel';
export type { AngerPlateRunFacts } from './angerLevel';
export type {
  AngerPlateBakeParams,
  AngerPlateContentSettings,
  AngerPlateSettings,
  AngerPlateTiming,
  NdcRect,
  PlateAdvance,
  PlateBox,
  PlateClock,
  PlateGlyph,
  PlateLayout,
  PlatePaintContext,
  PlatePhase,
  PlateScaleFit,
} from './angerPlate';

// Anger tuning for both cat engines.
export { angerPerSecond, grumpyParams, isMashingBurst, outburstOver } from './grumpy';

// Round 101: the level-up punch's scene half (desk hop + pet impulse).
export {
  LEVEL_UP_PUNCH,
  LEVEL_UP_PUNCH_WINDOW_SEC,
  levelUpPunchImpulseDue,
  levelUpPunchOnRise,
  levelUpPunchSmall,
  petPunchEligible,
} from './levelUpPunch';

export { projectKeyboardClientBounds, projectKeyboardFrontBezelClientBounds } from './keyboardBounds';
export type { BoardFrame, CanvasClientRect } from './keyboardBounds';
export { computePawReach, reachKeyTopLocal } from './pawReach';
export type { PawReach, ReachKey } from './pawReach';
export { attachAngerPlateMenu } from './angerPlateMenu';
export type { AngerPlateMenuHandle, AngerPlateMenuHost, AngerPlateMenuSettings } from './angerPlateMenu';
export { copyOrcaBridgeSetup } from './orcaBridgeSetup';
export { syncOrcaBridgeMenu } from './orcaBridgeMenu';
export { bellyTapEligible3d, triggerBellyPeek3d } from './bellyPeek3d';
export type { BellyPeek3dHost, BellyTapEligibility } from './bellyPeek3d';
export { attachBellyPeekRequest } from './bellyPeekWiring';
export type { BellyPeekTarget, BellyPeekWiringOptions } from './bellyPeekWiring';

// Round 105: double-click the belly to Edge-Peek.
export { BELLY_TAP, BellyTapTracker, bellyDblclickSuppressed, bellyPeekEdge, resolveBellyPeekEdge } from './bellyTap';
export type { BellyTapZone } from './bellyTap';

// Transparent scale surface over the keyboard's front bezel.
export {
  attachScaleGrip,
  baseSizeForLayout,
  computeGripRect,
  createGripSession,
  createLatestPreviewQueue,
  isScaleGripDragging,
  SCALE_GRIP,
  scaleFromDrag,
} from './scaleGrip';
export type {
  GripBounds,
  GripSession,
  GripSessionHost,
  PreviewQueue,
  ScaleGripHandle,
  ScaleGripOptions,
} from './scaleGrip';

// Wiring: the few aggregate hooks the upstream hot files keep as call sites.
export { localAfterBubbleShown, localGuardEvent } from './companionWiring';
export type { LocalBubbleEntry, LocalBubbleShownHost } from './companionWiring';
export { attachMediaHeadphones } from './mediaWiring';
export type { MediaHeadphonesHandle, MediaHeadphonesOptions } from './mediaWiring';
export { ANGER_PLATE_FIT_EVENT, attachAngerPlateSettings, type AngerPlateFitPayload } from './angerPlateWiring';
export type { AngerPlateSettingsHandle, AngerPlateSettingsPayload } from './angerPlateWiring';

export { attachSceneServices } from './sceneServices';
export type { SceneServicesOptions } from './sceneServices';
export { attachSceneMenu, attachOrbitResetMenu } from './sceneMenu';
export { applyOrbitInteraction } from './orbitSync';
export {
  ORBIT_INPUT,
  ORBIT_LIMITS,
  canStartOrbit,
  clampOrbitAngles,
  orbitDeltaForDrag,
  orbitDragExceeded,
  resetOrbitView,
} from './orbitControls';
export type { OrbitAvailability, OrbitEngine } from './orbitControls';

export {
  ALICE_KEY_BY_ID,
  ALICE_KEY_BY_RAW_ID,
  ALICE_KEY_DEFS,
  ALICE_LAYOUT,
  ALICE_MODEL_IDS,
  ALICE_REGIONS,
  ALICE_TEXTURE_BY_ID,
} from './aliceLayoutData';
export type { AliceKeyDef, AlicePlacementKey } from './aliceLayoutData';
export { createAliceBoard, loadAliceAssets, prepareAliceRuntime, retainAliceAssets } from './aliceRuntime';
export type { AliceAssetLease, AliceAssetProvider, AliceAssets, AliceAssetStoreOptions } from './aliceAssets';
export type { AliceBoard } from './aliceBoard';
export { attachAliceLayoutMenu, ensureAliceLayoutButtons } from './aliceLayoutMenu';
export type { AliceLayoutMenuHandle } from './aliceLayoutMenu';
export { PONDER, createPonderStepper, ponderGazeX, ponderTailTap } from './ponder';
export { HIGH_FIVE, highFive, highFiveLift, highFiveTap, highFiveTailSwing, highFivePose } from './highFive';
export type { HighFiveAgentEvent, HighFiveInputs, HighFivePose, HighFiveStepper } from './highFive';
export { STARTLE, startle, startleEarFold, startleEyeShock, startleHeadPitch, startlePupilScale, startleTailTremor } from './startle';
export type { StartlePose, StartleReason, StartleStepper } from './startle';
export { HEAD_BOB, createHeadBobStepper, headBob } from './headBob';
export type { HeadBobInputs, HeadBobPose, HeadBobSignals, HeadBobStepper } from './headBob';
export { SIGH, sigh, sighLid, sighSlump } from './sigh';
export type { SighInputs, SighPose, SighStepper } from './sigh';
export { CURSOR_PEEK, createCursorPeekStepper, cursorPeek, cursorPeekAtEdge, cursorPeekGaze, cursorPeekSaccade } from './cursorPeek';
export type { CursorPeekInputs, CursorPeekPose } from './cursorPeek';
export type { PonderInputs, PonderPose } from './ponder';
