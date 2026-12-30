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
import { decisionFeedback, type ActivePlateSpec, type PlateTone } from './decisionFeedback.ts';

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

export const CUSTOM_PLATE_PALETTES: Record<
  PlateTone,
  { glow: string; accent: string; fill: string; edge: string; ink: string }
> = {
  decision: {
    glow: '#8be9ff',
    accent: '#4cc9ff',
    fill: '#162742',
    edge: '#142033',
    ink: '#ffffff',
  },
  success: {
    glow: '#86efac',
    accent: '#22c55e',
    fill: '#122f22',
    edge: '#0f241a',
    ink: '#ffffff',
  },
  warn: {
    glow: '#fde047',
    accent: '#f59e0b',
    fill: '#3a260a',
    edge: '#291a07',
    ink: '#ffffff',
  },
  error: {
    glow: '#fca5a5',
    accent: '#ef4444',
    fill: '#3d1318',
    edge: '#2a0d11',
    ink: '#ffffff',
  },
};

type ThreeApi = Parameters<typeof createPlateScratch>[0];

interface QuestionMount {
  overlay: HTMLCanvasElement | null;
  bake: HTMLCanvasElement | null;
  bakeKey: string;
  bakeW: number;
  bakeH: number;
  lastSpec: ActivePlateSpec | null;
  visible: boolean;
  startedAt: number;
  fadingAt: number | null;
  lastStepAt: number;
  staleTimer: ReturnType<typeof setTimeout> | null;
  scratch: ReturnType<typeof createPlateScratch> | null;
}

/** Built on first paint: `angerPlate.ts` imports this module, so its constants are not ready at load time. */
type QuestionLayout = { policy: Parameters<typeof plateNdcRect>[2]; bake: Parameters<typeof plateNdcRect>[3] };
function layoutFor(width: number, height: number): QuestionLayout {
  return {
    policy: {
      ...ANGER_PLATE_POLICY,
      widthVsViewportHeight: width / 440,
      upFactor: 0.48,
      rightMarginNdc: 0.005,
      viewportInset: 0.99,
    },
    bake: { ...ANGER_PLATE_BAKE, canvasW: width, canvasH: height },
  };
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
  mount.lastSpec = null;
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

function isDefaultQuestion(spec: ActivePlateSpec): boolean {
  return spec.text === '?' && spec.tone === 'decision';
}

function customPlateSize(text: string): { width: number; height: number; fontSize: number } {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 1.0 : 0.62;
  }
  const fontSize = units <= 3 ? 28 : units <= 5.5 ? 23 : units <= 8 ? 19 : 16;
  const width = Math.max(92, Math.min(188, Math.round(units * fontSize * 0.96 + 34)));
  const height = 66;
  return { width, height, fontSize };
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function bakePlate(mount: QuestionMount, spec: ActivePlateSpec): HTMLCanvasElement | null {
  const cacheKey = `${spec.tone}\0${spec.text}`;
  if (mount.bake && mount.bakeKey === cacheKey) return mount.bake;

  const scale = 4;
  if (isDefaultQuestion(spec)) {
    const canvas = document.createElement('canvas');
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
    mount.bakeKey = cacheKey;
    mount.bakeW = QUESTION_PLATE.width;
    mount.bakeH = QUESTION_PLATE.height;
    return canvas;
  }

  const palette = CUSTOM_PLATE_PALETTES[spec.tone] ?? CUSTOM_PLATE_PALETTES.decision;
  const { width, height, fontSize } = customPlateSize(spec.text);
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const padX = 7;
  const padTop = 7;
  const pillH = height - 20;
  const pillW = width - padX * 2;
  const radius = Math.round(pillH / 2);

  if (typeof ctx.quadraticCurveTo === 'function' && typeof ctx.closePath === 'function') {
    drawRoundedPill(ctx, padX, padTop, pillW, pillH, radius);
    ctx.strokeStyle = palette.glow;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.fillStyle = palette.fill;
    ctx.fill();
    ctx.strokeStyle = palette.edge;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  ctx.font = plateFont(fontSize);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textX = width / 2;
  const textY = padTop + pillH / 2 + 1;
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = 5;
  ctx.strokeText(spec.text, textX, textY);
  ctx.fillStyle = palette.ink;
  ctx.fillText(spec.text, textX, textY);

  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(width - 28, height - 6);
  ctx.lineTo(width - 14, height - 10);
  ctx.stroke();

  mount.bake = canvas;
  mount.bakeKey = cacheKey;
  mount.bakeW = width;
  mount.bakeH = height;
  return canvas;
}

function paint(
  mount: QuestionMount,
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  scratch: Parameters<typeof boardNdcRect>[2],
  spec: ActivePlateSpec,
  now: number,
): boolean {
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
  const bake = bakePlate(mount, spec);
  if (!bake) return false;
  const board = boardNdcRect(camera, boardGroup, scratch);
  const layout = layoutFor(mount.bakeW, mount.bakeH);
  const ndc = plateNdcRect(board, { width: box.width, height: box.height }, layout.policy, layout.bake);
  const rect = ndcRectToPx(ndc, box.width, box.height);
  const dpr = Math.max(1, Math.min(4, globalThis.window?.devicePixelRatio || 1));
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
  const spec = decisionFeedback.activePlate(now);
  if (!spec) {
    if (!mount) return false;
    if (mount.visible && mount.fadingAt === null) mount.fadingAt = now;
    if (!mount.visible || !mount.lastSpec) return false;
    mount.scratch ??= createPlateScratch(THREE_);
    return paint(mount, camera, boardGroup, mount.scratch, mount.lastSpec, now);
  }
  if (!mount) {
    mount = {
      overlay: null,
      bake: null,
      bakeKey: '',
      bakeW: QUESTION_PLATE.width,
      bakeH: QUESTION_PLATE.height,
      lastSpec: spec,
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
  mount.lastSpec = spec;
  mount.scratch ??= createPlateScratch(THREE_);
  return paint(mount, camera, boardGroup, mount.scratch, spec, now);
}
