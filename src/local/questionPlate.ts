import type * as THREE from 'three';
import {
  ANGER_PLATE_BAKE,
  ANGER_PLATE_OVERLAY,
  ANGER_PLATE_POLICY,
  boardNdcRect,
  createPlateScratch,
  ndcRectToPx,
  plateFont,
  plateNdcRect,
} from './angerPlate.ts';
import { decisionFeedback } from './decisionFeedback.ts';

export const QUESTION_PLATE = {
  width: 82,
  height: 88,
  popMs: 220,
  fadeMs: 180,
  staleMs: 400,
  ink: '#ffffff',
  edge: '#142033',
  ice: '#8be9ff',
  accent: '#4cc9ff',
} as const;

type ThreeApi = Parameters<typeof createPlateScratch>[0];

interface QuestionMount {
  overlay: HTMLCanvasElement | null;
  bake: HTMLCanvasElement | null;
  visible: boolean;
  startedAt: number;
  fadingAt: number | null;
  lastStepAt: number;
  staleTimer: ReturnType<typeof setTimeout> | null;
  scratch: ReturnType<typeof createPlateScratch> | null;
}

/** Built on first paint: `angerPlate.ts` imports this module, so its constants are not ready at load time. */
type QuestionLayout = { policy: Parameters<typeof plateNdcRect>[2]; bake: Parameters<typeof plateNdcRect>[3] };
let questionLayout: QuestionLayout | null = null;
function layoutFor(): QuestionLayout {
  return (questionLayout ??= {
    policy: {
      ...ANGER_PLATE_POLICY,
      widthVsViewportHeight: QUESTION_PLATE.width / 440,
      upFactor: 0.48,
      rightMarginNdc: 0.005,
      viewportInset: 0.99,
    },
    bake: { ...ANGER_PLATE_BAKE, canvasW: QUESTION_PLATE.width, canvasH: QUESTION_PLATE.height },
  });
}

const MOUNTS = new WeakMap<THREE.PerspectiveCamera, QuestionMount>();

export function questionPlatePhase(ageMs: number, fadeMs: number | null = null) {
  const age = Math.max(0, ageMs);
  const pop = Math.min(1, age / QUESTION_PLATE.popMs);
  const fade = fadeMs === null ? 0 : Math.min(1, Math.max(0, fadeMs) / QUESTION_PLATE.fadeMs);
  const scale = age < 140
    ? 0.62 + 0.54 * Math.min(1, age / 140)
    : age < QUESTION_PLATE.popMs
      ? 1.16 - 0.16 * ((age - 140) / (QUESTION_PLATE.popMs - 140))
      : 1;
  return {
    visible: fade < 1,
    opacity: pop * (1 - fade),
    scale,
    rotationDeg: age < QUESTION_PLATE.popMs ? -5 + 7 * pop : 0,
    translateY: age < QUESTION_PLATE.popMs ? 12 * (1 - pop) : Math.sin(age / 1_800 * Math.PI * 2) * 2,
  };
}

function hostCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  for (const id of ANGER_PLATE_OVERLAY.hostIds) {
    const host = document.getElementById(id);
    if (host) return host as HTMLCanvasElement;
  }
  return null;
}

function hideMount(mount: QuestionMount): void {
  mount.visible = false;
  mount.startedAt = 0;
  mount.fadingAt = null;
  if (mount.staleTimer !== null) {
    clearTimeout(mount.staleTimer);
    mount.staleTimer = null;
  }
  mount.overlay?.remove();
  mount.overlay = null;
}

function armStale(mount: QuestionMount): void {
  if (mount.staleTimer !== null) clearTimeout(mount.staleTimer);
  mount.staleTimer = setTimeout(() => {
    mount.staleTimer = null;
    if (Date.now() - mount.lastStepAt >= QUESTION_PLATE.staleMs) hideMount(mount);
  }, QUESTION_PLATE.staleMs);
}

function bakeQuestion(mount: QuestionMount): HTMLCanvasElement | null {
  if (mount.bake) return mount.bake;
  const canvas = document.createElement('canvas');
  const scale = 4;
  canvas.width = QUESTION_PLATE.width * scale;
  canvas.height = QUESTION_PLATE.height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.font = plateFont(76);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = QUESTION_PLATE.ice;
  ctx.lineWidth = 14;
  ctx.strokeText('?', 41, 75);
  ctx.strokeStyle = QUESTION_PLATE.edge;
  ctx.lineWidth = 8;
  ctx.strokeText('?', 41, 75);
  ctx.fillStyle = QUESTION_PLATE.ink;
  ctx.fillText('?', 41, 75);
  ctx.strokeStyle = QUESTION_PLATE.accent;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(58, 82);
  ctx.lineTo(70, 78);
  ctx.stroke();
  mount.bake = canvas;
  return canvas;
}

function paint(mount: QuestionMount, camera: THREE.PerspectiveCamera, boardGroup: THREE.Object3D, scratch: Parameters<typeof boardNdcRect>[2], now: number): boolean {
  const host = hostCanvas();
  if (!host) {
    hideMount(mount);
    return false;
  }
  const phase = questionPlatePhase(now - mount.startedAt, mount.fadingAt === null ? null : now - mount.fadingAt);
  if (!phase.visible) {
    hideMount(mount);
    return false;
  }
  const box = host.getBoundingClientRect();
  if (box.width < 4 || box.height < 4) {
    hideMount(mount);
    return false;
  }
  const board = boardNdcRect(camera, boardGroup, scratch);
  const layout = layoutFor();
  const ndc = plateNdcRect(board, { width: box.width, height: box.height }, layout.policy, layout.bake);
  const rect = ndcRectToPx(ndc, box.width, box.height);
  const dpr = Math.max(1, Math.min(4, globalThis.window?.devicePixelRatio || 1));
  const bake = bakeQuestion(mount);
  if (!bake) return false;
  if (!mount.overlay) {
    mount.overlay = document.createElement('canvas');
    mount.overlay.id = `kuro-question-plate-${host.id}`;
    mount.overlay.setAttribute('aria-hidden', 'true');
    mount.overlay.style.position = 'fixed';
    mount.overlay.style.pointerEvents = 'none';
    mount.overlay.style.zIndex = String(ANGER_PLATE_OVERLAY.zIndex);
    document.body.appendChild(mount.overlay);
  }
  const overlay = mount.overlay;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (overlay.width !== width || overlay.height !== height) {
    overlay.width = width;
    overlay.height = height;
  }
  overlay.style.left = `${box.left + rect.left}px`;
  overlay.style.top = `${box.top + rect.top}px`;
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
  const ctx = overlay.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.translate(rect.width / 2, rect.height / 2 + phase.translateY);
  ctx.rotate(phase.rotationDeg * Math.PI / 180);
  ctx.scale(phase.scale, phase.scale);
  ctx.globalAlpha = phase.opacity;
  ctx.drawImage(bake, -rect.width / 2, -rect.height / 2, rect.width, rect.height);
  mount.visible = true;
  mount.lastStepAt = now;
  armStale(mount);
  return true;
}

export function stepQuestionPlate(
  THREE_: ThreeApi,
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  now = Date.now(),
): boolean {
  let mount = MOUNTS.get(camera);
  if (!decisionFeedback.active(now)) {
    if (!mount) return false;
    if (mount.visible && mount.fadingAt === null) mount.fadingAt = now;
    if (!mount.visible) return false;
  } else {
    if (!mount) {
      mount = {
        overlay: null,
        bake: null,
        visible: false,
        startedAt: now,
        fadingAt: null,
        lastStepAt: now,
        staleTimer: null,
        scratch: null,
      };
      MOUNTS.set(camera, mount);
    } else if (mount.fadingAt !== null) {
      mount.fadingAt = null;
    }
    if (!mount.visible) mount.startedAt = now;
  }
  mount.scratch ??= createPlateScratch(THREE_);
  return paint(mount, camera, boardGroup, mount.scratch, now);
}
