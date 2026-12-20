import {
  VISIT_STRANGER_PRESETS,
  type VisitFriendExchangeState,
} from './visit/visitTypes';
import {
  evaluateDockLiveRate,
  formatDockCountdown,
  removeCustomSkillDockSlot,
  sanitizeCountdownTo,
  sanitizeDockFinishBubble,
  sanitizeDockLiveRate,
  sanitizeDockNextSlot,
  sanitizeDockProgress,
  sanitizeDockQuickAction,
  saveCustomSkillDockSlot,
} from './skillDockPrefs';

type SkillBubbleAccent = 'violet' | 'sky' | 'amber' | 'lime' | 'rose';
const VALID_BUBBLE_ACCENTS = new Set<SkillBubbleAccent>(['violet', 'sky', 'amber', 'lime', 'rose']);

function normalizeSkillBubbleAccent(raw: unknown): SkillBubbleAccent {
  if (typeof raw === 'string' && VALID_BUBBLE_ACCENTS.has(raw as SkillBubbleAccent)) {
    return raw as SkillBubbleAccent;
  }
  return 'violet';
}

interface KuroSkillAndroidBridge {
  loadSkillPackage(skillId: string): string;
  storageGet(skillId: string, key: string): string;
  storageSet(skillId: string, key: string, valJson: string): string;
  storageListKeys(skillId: string): string;
  activityGetDay(date: string): string;
  activityGetHistory(limit: number): string;
  activityGetLiveState(): string;
  activityClockOut(): string;
  activityClearClockOut(): string;
  activityGetWorkdayConfig(): string;
  activitySetWorkdayConfig(cfgJson: string): string;
  systemGetStatus(): string;
  reminderUpsert(skillId: string, ruleJson: string): string;
  reminderList(skillId: string): string;
  reminderRemove(skillId: string, ruleId: string): string;
  reminderClear(skillId: string): string;
  petGetMeta(): string;
  petGetMemory(): string;
  petCommand(cmdJson: string): string;
  petCaptureSnapshotAsync(reqId: string, optionsJson: string): void;
  getStageScreenState(): string;
  imageSavePng(dataUrl: string, filename: string): string;
  imageCopyPng(dataUrl: string): string;
  fileSaveText(defaultName: string, content: string): string;
  openSourceUrl(skillId: string): void;
  closeWindow(): void;
  visitGetRoom(): string;
  visitSendPacket(packetJson: string): string;
  visitSendBubble(optsJson: string): string;
  visitFriendAction(action: string): string;
  getLocale?(): string;
}

declare global {
  interface Window {
    KuroSkillAndroid?: KuroSkillAndroidBridge;
    __kuroAndroidSnapshotResult?: (reqId: string | number, ok: boolean, dataUrlOrError: string) => void;
    __kuroAndroidSkillEvent?: (eventJson: string | Record<string, unknown>) => void;
    __kuroAndroidLoadSkill?: (skillId: string) => void;
    __kuroAndroidBeforeClose?: () => void;
  }
}

interface SkillWindowSpec {
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  resizable?: boolean;
  mode?: 'panel' | 'interactive' | 'stage-overlay' | string;
}

interface SkillManifest {
  id?: string;
  code?: string;
  name?: Record<string, string>;
  permissions?: string[];
  sourceUrl?: string;
  iconSvg?: string;
  icon_svg?: string;
  window?: SkillWindowSpec;
}

interface SkillPackage {
  schemaVersion: number;
  id: string;
  code: string;
  version: string;
  apiVersion: number;
  minClientVersion: string;
  manifest: SkillManifest;
  bundleHtml: string;
  iconSvg?: string;
  window?: SkillWindowSpec;
}

interface CatSnapshotReply {
  dataUrl: string;
  mode: string;
  breed: string;
}

interface HostBridgeRequest {
  __kuroSkill?: boolean;
  nonce?: string;
  type?: string;
  reqId?: number;
  method?: string;
  params?: Record<string, unknown>;
}

interface SkillVisitRoomSnapshot {
  roomId: string;
  role: 'host' | 'guest';
  self?: {
    uid: string;
    nick: string;
    breed: string;
    avatarDataUrl?: string;
    pawDataUrl?: string;
  };
  peer: {
    uid: string;
    nick: string;
    breed: string;
    avatarDataUrl?: string;
    pawDataUrl?: string;
  };
  freeChatUnlocked: boolean;
  anonymous: boolean;
  friendState?: VisitFriendExchangeState;
  loopback?: boolean;
  autoJoined?: boolean;
  inviting?: boolean;
}

const STRICT_OFFLINE_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none';";

const ALLOWED_PET_REACTIONS = new Set([
  'happy',
  'cheer',
  'wave',
  'curious',
  'doze',
  'yawn',
  'stretch',
  'groom',
  'knead',
  'slow_blink',
  'chin_scratch',
  'tail_pat',
  'purr',
  'wake',
]);

const ALLOWED_PET_SFX = new Set([
  'chime',
  'notice',
  'alert',
  'sneeze',
  'meow',
  'purr',
  'land',
  'click',
]);

const ALLOWED_OVERLAY_STYLES = new Set(['laser', 'feather', 'butterfly', 'yarn', 'fish', 'custom']);
const MAX_CUSTOM_PROP_DATAURL_LEN = 96_000;
const ALLOWED_VFX_KINDS = new Set([
  'spark',
  'sweat',
  'exclamation',
  'question',
  'dust',
  'bonk',
  'heart',
  'star',
]);
const ALLOWED_MOTION_PRESETS = new Set([
  'watch',
  'stalk',
  'creep',
  'pounce',
  'chase',
  'skid',
  'bonk',
  'catch',
  'celebrate',
  'idle',
]);

const ALLOWED_TEXT_EXTENSIONS = new Set(['txt', 'md', 'json', 'csv', 'tsv', 'yaml', 'yml', 'lrc']);
const MAX_SKILL_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PLUGIN_PAYLOAD_BYTES = 4096;
const PLUGIN_RATE_PER_SEC = 20;
const PLUGIN_RATE_BURST = 40;
const SNAPSHOT_TIMEOUT_MS = 12_000;

let lastPetReactAt = 0;
let lastPetSfxAt = 0;
let lastVfxAt = 0;
let lastSocialBubbleAt = 0;
let pluginTokens = PLUGIN_RATE_BURST;
let pluginTokenLastMs = performance.now();

const stageEl = document.getElementById('skill-stage') as HTMLElement;
const frameWrapEl = document.getElementById('skill-frame-wrap') as HTMLDivElement;
const frameEl = document.getElementById('skill-frame') as HTMLIFrameElement;
const loadingEl = document.getElementById('skill-loading') as HTMLDivElement;
const loadingTextEl = document.getElementById('ksh-loading-text') as HTMLSpanElement;
const errorEl = document.getElementById('skill-error') as HTMLDivElement;
const errorTitleEl = document.getElementById('skill-error-title') as HTMLHeadingElement;
const errorMsgEl = document.getElementById('skill-error-msg') as HTMLParagraphElement;
const errorRetryBtn = document.getElementById('skill-error-retry') as HTMLButtonElement;
const iconWrapEl = document.getElementById('ksh-icon-wrap') as HTMLDivElement;
const titleEl = document.getElementById('ksh-title') as HTMLSpanElement;
const versionEl = document.getElementById('ksh-version') as HTMLSpanElement;
const sourceBtn = document.getElementById('ksh-btn-source') as HTMLButtonElement;
const closeBtn = document.getElementById('ksh-btn-close') as HTMLButtonElement;
const filePickerEl = document.getElementById('ksh-file-picker') as HTMLInputElement;

const urlParams = new URLSearchParams(window.location.search);

let activeSkillId = '';
let activePermissions = new Set<string>();
let activeNonce = '';
let activePkg: SkillPackage | null = null;
let activeInteractiveMode = false;
let activeStageOverlayMode = false;
let stageAcquired = false;
let overlayPropActive = false;
let rhythmActive = false;
let coopSessionActive = false;
let liveVisitRoom: SkillVisitRoomSnapshot | null = null;
let resolvedLocale =
  typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'zh-CN';
let currentPetMeta: {
  breed: string;
  name: string;
  renderMode: string;
  locale: string;
  avatarDataUrl?: string;
  pawDataUrl?: string;
} = {
  breed: 'black',
  name: '小黑猫',
  renderMode: '3d',
  locale: resolvedLocale,
};

let snapshotReqSeq = 0;
const pendingSnapshots = new Map<
  string,
  {
    resolve: (reply: CatSnapshotReply) => void;
    reject: (err: Error) => void;
    timer: number;
  }
>();

function getAndroidBridge(): KuroSkillAndroidBridge | null {
  return typeof window !== 'undefined' && window.KuroSkillAndroid ? window.KuroSkillAndroid : null;
}

function isEnLocale(): boolean {
  return !resolvedLocale.toLowerCase().startsWith('zh');
}

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function parseJsonSafe<T = unknown>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}

function unwrapBridgeJson(raw: string | null | undefined, fallback: unknown = null): unknown {
  const parsed = parseJsonSafe<unknown>(raw, fallback);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    if (rec.ok === false) {
      throw new Error(typeof rec.error === 'string' && rec.error ? rec.error : 'Android host error');
    }
    if (rec.ok === true) {
      if ('result' in rec) return rec.result;
      if ('data' in rec) return rec.data;
    }
  }
  return parsed;
}

function getLocalizedSkillName(pkg: SkillPackage | null): string {
  if (!pkg) return 'KuroCat Skill';
  const nameMap = pkg.manifest?.name;
  if (nameMap && typeof nameMap === 'object') {
    return (
      nameMap[resolvedLocale] ||
      nameMap['zh-CN'] ||
      nameMap['en-US'] ||
      nameMap['en'] ||
      Object.values(nameMap)[0] ||
      pkg.id
    );
  }
  return pkg.id;
}

function isSafeStrangerToken(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (s.length > 32) return false;
  const lower = s.toLowerCase();
  if (lower.includes('://') || lower.includes('http') || lower.includes('www.') || lower.includes('@')) {
    return false;
  }
  let digitCount = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = ch.charCodeAt(0);
    const isAlphaNum =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122);
    if (code >= 48 && code <= 57) digitCount++;
    if (!isAlphaNum && ch !== '_' && ch !== '-' && ch !== ':' && ch !== '.') {
      return false;
    }
  }
  return digitCount < 6;
}

function strangerPayloadContainsFreeText(val: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (typeof val === 'string') {
    return !isSafeStrangerToken(val);
  }
  if (Array.isArray(val)) {
    if (val.length > 256) return true;
    return val.some((item) => strangerPayloadContainsFreeText(item, depth + 1));
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length > 64) return true;
    for (const [k, v] of entries) {
      if (!isSafeStrangerToken(k)) return true;
      if (strangerPayloadContainsFreeText(v, depth + 1)) return true;
    }
  }
  return false;
}

function consumePluginToken(): boolean {
  const now = performance.now();
  const dtSec = Math.max(0, (now - pluginTokenLastMs) / 1000);
  pluginTokenLastMs = now;
  pluginTokens = Math.min(PLUGIN_RATE_BURST, pluginTokens + dtSec * PLUGIN_RATE_PER_SEC);
  if (pluginTokens < 1) {
    return false;
  }
  pluginTokens -= 1;
  return true;
}

function requirePerm(perm: string): void {
  if (!activePermissions.has(perm)) {
    throw new Error(`Permission denied: ${perm}`);
  }
}

function postToSkill(payload: Record<string, unknown>): void {
  if (!frameEl.contentWindow || !activeNonce) return;
  frameEl.contentWindow.postMessage(
    {
      __kuroSkillHost: true,
      nonce: activeNonce,
      ...payload,
    },
    '*',
  );
}

function sendPetCommand(cmd: Record<string, unknown>): unknown {
  const bridge = getAndroidBridge();
  if (!bridge) return { ok: true };
  try {
    return unwrapBridgeJson(bridge.petCommand(JSON.stringify(cmd)), { ok: true });
  } catch (err) {
    console.warn('[android-skill-host] petCommand error:', err);
    return { ok: false };
  }
}

function sanitizeCustomPropDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('custom 光标挂件需要 imageDataUrl');
  const s = raw.trim();
  if (s.length === 0 || s.length > MAX_CUSTOM_PROP_DATAURL_LEN) {
    throw new Error('custom 光标挂件 imageDataUrl 超过 64KB 限制');
  }
  const lower = s.toLowerCase();
  const isPng = lower.startsWith('data:image/png;base64,');
  const isWebp = lower.startsWith('data:image/webp;base64,');
  const isSvg = lower.startsWith('data:image/svg+xml');
  if (!isPng && !isWebp && !isSvg) {
    throw new Error('custom 光标挂件仅支持 PNG / WebP / SVG data URL');
  }
  if (isSvg) {
    let decoded = s;
    const commaIdx = s.indexOf(',');
    if (commaIdx > 0) {
      const body = s.slice(commaIdx + 1);
      try {
        decoded = lower.slice(0, commaIdx).includes(';base64') ? atob(body) : decodeURIComponent(body);
      } catch {
        throw new Error('custom SVG 编码无效');
      }
    }
    if (
      /<script\b/i.test(decoded) ||
      /<foreignObject\b/i.test(decoded) ||
      /\bon[a-z]+\s*=/i.test(decoded) ||
      /(?:href|src)\s*=\s*["']\s*(?:https?:|javascript:)/i.test(decoded) ||
      /url\(\s*["']?\s*https?:/i.test(decoded)
    ) {
      throw new Error('custom SVG 包含不安全元素或外链');
    }
  }
  return s;
}

function sanitizePoseChannels(raw: unknown): Record<string, number | boolean> {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, number | boolean> = {};
  const clampMap: Record<string, [number, number]> = {
    weight: [0, 1],
    bendX: [-0.6, 0.6],
    bendZ: [-0.6, 0.6],
    squash: [-0.45, 0.45],
    bellySwell: [-0.3, 0.4],
    torsoStretchY: [-0.42, 0.52],
    torsoRumpLift: [-0.2, 0.72],
    torsoSlim: [-0.2, 0.3],
    rumpWiggleX: [-0.45, 0.45],
    rootOffsetX: [-0.45, 0.45],
    rootOffsetY: [-0.42, 0.65],
    rootScale: [0.85, 1.18],
    rootPitch: [-1.1, 1.25],
    rootYaw: [-1.2, 1.2],
    rootRoll: [-0.7, 0.7],
    headPitch: [-1.15, 0.9],
    airplaneEars: [0, 1],
    earPerk: [-0.35, 0.45],
    tailX: [-0.75, 0.75],
    tailY: [-0.55, 0.75],
    tailZ: [-0.6, 0.6],
    tailUpright: [0, 1],
    tailMirror: [0, 1],
    forearmFlat: [0, 1],
    pawLX: [-0.7, 0.5],
    pawLY: [-0.2, 0.85],
    pawLZ: [0.1, 0.95],
    pawRX: [-0.5, 0.7],
    pawRY: [-0.2, 0.85],
    pawRZ: [0.1, 0.95],
    hindLiftL: [0, 0.45],
    hindLiftR: [0, 0.45],
    hindStrideL: [-0.35, 0.35],
    hindStrideR: [-0.35, 0.35],
    catchHappy: [0, 1],
  };
  for (const [k, [lo, hi]] of Object.entries(clampMap)) {
    if (typeof src[k] === 'number' && Number.isFinite(src[k])) {
      out[k] = clamp(src[k] as number, lo, hi);
    }
  }
  if (typeof src.pawActive === 'boolean') {
    out.pawActive = src.pawActive;
  }
  return out;
}

function refreshPetMeta(): void {
  const bridge = getAndroidBridge();
  if (!bridge) return;
  try {
    if (typeof bridge.getLocale === 'function') {
      const loc = bridge.getLocale();
      if (typeof loc === 'string' && loc.trim()) {
        resolvedLocale = loc.trim();
      }
    }
  } catch {
    // ignore
  }
  try {
    const raw = parseJsonSafe<Record<string, unknown> | null>(bridge.petGetMeta(), null);
    const metaObj =
      raw && typeof raw === 'object' && 'meta' in raw && raw.meta && typeof raw.meta === 'object'
        ? (raw.meta as Record<string, unknown>)
        : raw && typeof raw === 'object' && 'data' in raw && raw.data && typeof raw.data === 'object'
          ? (raw.data as Record<string, unknown>)
          : raw;
    if (metaObj && typeof metaObj === 'object') {
      if (typeof metaObj.locale === 'string' && metaObj.locale.trim()) {
        resolvedLocale = metaObj.locale.trim();
      }
      const nextBreed =
        typeof metaObj.breed === 'string' && metaObj.breed.trim()
          ? metaObj.breed.trim()
          : currentPetMeta.breed;
      const nextName =
        typeof metaObj.name === 'string' && metaObj.name.trim()
          ? metaObj.name.trim()
          : currentPetMeta.name;
      const nextMode =
        typeof metaObj.renderMode === 'string' && metaObj.renderMode.trim()
          ? metaObj.renderMode.trim()
          : currentPetMeta.renderMode;
      const nextAvatar =
        typeof metaObj.avatarDataUrl === 'string' && metaObj.avatarDataUrl.startsWith('data:image/')
          ? metaObj.avatarDataUrl
          : currentPetMeta.avatarDataUrl;
      const nextPaw =
        typeof metaObj.pawDataUrl === 'string' && metaObj.pawDataUrl.startsWith('data:image/')
          ? metaObj.pawDataUrl
          : currentPetMeta.pawDataUrl;
      currentPetMeta = {
        breed: nextBreed,
        name: nextName,
        renderMode: nextMode,
        locale: resolvedLocale,
        ...(nextAvatar ? { avatarDataUrl: nextAvatar } : {}),
        ...(nextPaw ? { pawDataUrl: nextPaw } : {}),
      };
    }
  } catch {
    // ignore
  }
}

function normalizeVisitRoom(raw: unknown): SkillVisitRoomSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let obj = raw as Record<string, unknown>;
  if (obj.ok === false) return null;
  if ('room' in obj) {
    if (!obj.room || typeof obj.room !== 'object') return null;
    obj = obj.room as Record<string, unknown>;
  } else if ('data' in obj && obj.data && typeof obj.data === 'object') {
    obj = obj.data as Record<string, unknown>;
  }
  if (typeof obj.roomId !== 'string' || !obj.roomId) return null;
  return obj as unknown as SkillVisitRoomSnapshot;
}

function refreshVisitRoom(): SkillVisitRoomSnapshot | null {
  const bridge = getAndroidBridge();
  if (!bridge) return liveVisitRoom;
  try {
    const parsed = parseJsonSafe<unknown>(bridge.visitGetRoom(), null);
    liveVisitRoom = normalizeVisitRoom(parsed);
    if (!liveVisitRoom) {
      coopSessionActive = false;
    }
  } catch {
    // keep cached room
  }
  return liveVisitRoom;
}

function getEffectiveRoom(): SkillVisitRoomSnapshot | null {
  if (!liveVisitRoom) {
    refreshVisitRoom();
  }
  return liveVisitRoom;
}

function renderSkillIcon(pkg: SkillPackage | null): void {
  iconWrapEl.textContent = '';
  const rawSvg = (
    pkg?.manifest?.iconSvg ||
    pkg?.manifest?.icon_svg ||
    pkg?.iconSvg ||
    ''
  ).trim();
  if (rawSvg && /^<svg[\s>]/i.test(rawSvg) && !/<script\b/i.test(rawSvg) && !/\bon[a-z]+\s*=/i.test(rawSvg)) {
    // Replace currentColor so SVG renders brightly inside an <img> data URL on dark header.
    const tinted = rawSvg.replace(/currentColor/gi, '#e9d5ff');
    const img = document.createElement('img');
    img.className = 'ksh-icon-img';
    img.alt = '';
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(tinted)}`;
    iconWrapEl.appendChild(img);
    return;
  }
  iconWrapEl.textContent = '✨';
}

function updateHostChrome(): void {
  const en = isEnLocale();
  const title = getLocalizedSkillName(activePkg);
  document.title = title;
  titleEl.textContent = title;
  renderSkillIcon(activePkg);

  const ver = activePkg?.version?.trim() || '';
  if (ver) {
    versionEl.textContent = ver.startsWith('v') ? ver : `v${ver}`;
    versionEl.classList.remove('hidden');
  } else {
    versionEl.classList.add('hidden');
  }

  const hasSource = Boolean(activeSkillId && (activePkg?.manifest?.sourceUrl || activePkg?.code));
  sourceBtn.classList.toggle('hidden', !hasSource);
  sourceBtn.textContent = en ? 'Source ↗' : '源码 ↗';
  closeBtn.setAttribute('aria-label', en ? 'Close skill' : '关闭技能');
  loadingTextEl.textContent = en ? 'Loading skill…' : '正在加载技能…';
  errorTitleEl.textContent = en ? 'Unable to load skill' : '无法加载技能';
  errorRetryBtn.textContent = en ? 'Retry' : '重试';
}

function showLoading(show: boolean): void {
  loadingEl.classList.toggle('hidden', !show);
}

function showError(message: string): void {
  showLoading(false);
  frameWrapEl.style.display = 'none';
  errorEl.classList.add('visible');
  errorMsgEl.textContent = message;
}

function clearError(): void {
  errorEl.classList.remove('visible');
  frameWrapEl.style.display = 'block';
}

function fitIframeToViewport(): void {
  const availW = Math.max(1, stageEl.clientWidth);
  const availH = Math.max(1, stageEl.clientHeight);
  const winSpec = activePkg?.manifest?.window || activePkg?.window;
  const specW = typeof winSpec?.width === 'number' && Number.isFinite(winSpec.width) && winSpec.width > 0
    ? winSpec.width
    : 0;
  const specH = typeof winSpec?.height === 'number' && Number.isFinite(winSpec.height) && winSpec.height > 0
    ? winSpec.height
    : 0;

  if (!specW || specW <= availW) {
    stageEl.classList.remove('allow-scroll');
    frameWrapEl.style.width = '100%';
    frameWrapEl.style.height = '100%';
    frameEl.style.width = '100%';
    frameEl.style.height = '100%';
    frameEl.style.transform = 'none';
    return;
  }

  // Fit desktop-width skill cleanly into mobile viewport (360–430dp phones & landscape tablets).
  const rawScaleX = availW / specW;
  let scale = rawScaleX;
  const isLandscapeBoard = specH > 0 && specW >= specH;
  if (isLandscapeBoard && availH / rawScaleX < specH) {
    scale = Math.min(rawScaleX, availH / specH);
  }

  const MIN_TOUCH_SCALE = 0.38;
  const clampedScale = Math.max(MIN_TOUCH_SCALE, Math.min(1, scale));
  const needsScroll = rawScaleX < MIN_TOUCH_SCALE;
  stageEl.classList.toggle('allow-scroll', needsScroll);

  const logicalW = Math.ceil(specW);
  const logicalH = Math.max(
    Math.ceil(availH / clampedScale),
    isLandscapeBoard && specH > 0 ? Math.ceil(specH) : 0,
  );
  const visualW = Math.round(logicalW * clampedScale);
  const visualH = Math.round(logicalH * clampedScale);

  frameWrapEl.style.width = `${Math.max(availW, visualW)}px`;
  frameWrapEl.style.height = `${Math.max(availH, visualH)}px`;
  frameEl.style.width = `${logicalW}px`;
  frameEl.style.height = `${logicalH}px`;

  const offsetX = visualW < availW ? Math.floor((availW - visualW) / 2) : 0;
  frameEl.style.transform = `translate3d(${offsetX}px, 0, 0) scale(${clampedScale.toFixed(4)})`;
}

function sendPluginPacket(packet: Record<string, unknown>): void {
  if (!activeSkillId) return;
  const bridge = getAndroidBridge();
  if (!bridge) return;
  const res = unwrapBridgeJson(bridge.visitSendPacket(JSON.stringify(packet)), { ok: true });
  void res;
}

function releaseActiveRuntimeResources(reason = 'closed'): void {
  if (stageAcquired && activeSkillId) {
    stageAcquired = false;
    sendPetCommand({ type: 'stage-release', skillId: activeSkillId, reason });
  }
  if (activePermissions.has('pet.pose') && activeSkillId) {
    sendPetCommand({ type: 'pose-clear', skillId: activeSkillId, reason });
    if (activePermissions.has('visit.coop')) {
      sendPetCommand({ type: 'peer-pose-clear', skillId: activeSkillId, reason });
    }
  }
  if (rhythmActive && activeSkillId) {
    rhythmActive = false;
    sendPetCommand({ type: 'rhythm-stop', skillId: activeSkillId, reason });
  }
  if (activeStageOverlayMode) {
    sendPetCommand({ type: 'stage-click-through', skillId: activeSkillId, ignore: false });
  }
  if (overlayPropActive) {
    overlayPropActive = false;
    sendPetCommand({ type: 'overlay-clear-prop', skillId: activeSkillId });
  }
  if (coopSessionActive && activeSkillId) {
    coopSessionActive = false;
    try {
      sendPluginPacket({ t: 'v_plugin_exit', pluginId: activeSkillId, reason });
    } catch {
      // ignore if room already closed
    }
  }
}

function closeHostWindow(reason = 'close'): void {
  releaseActiveRuntimeResources(reason);
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      bridge.closeWindow();
      return;
    } catch {
      // fallback
    }
  }
  window.close();
}

function buildInjectedBridgeScript(nonce: string): string {
  return `<script>
(function () {
  var NONCE = ${JSON.stringify(nonce)};
  var nextId = 1;
  var pending = {};
  var listeners = {};
  function callHost(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({
        __kuroSkill: true,
        nonce: NONCE,
        reqId: id,
        method: method,
        params: params || {}
      }, '*');
    });
  }
  function addListener(event, fn) {
    if (typeof fn !== 'function') return function () {};
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(fn);
    return function () {
      var arr = listeners[event];
      if (!arr) return;
      var idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    };
  }
  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || !msg.__kuroSkillHost || msg.nonce !== NONCE) return;
    if (msg.type === 'response') {
      var entry = pending[msg.reqId];
      if (!entry) return;
      delete pending[msg.reqId];
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || 'Host error'));
    } else if (msg.type === 'event') {
      var list = listeners[msg.event];
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          try { list[i](msg.payload); } catch (e) {}
        }
      }
    }
  });
  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      window.parent.postMessage({
        __kuroSkill: true,
        nonce: NONCE,
        type: 'hostEscape'
      }, '*');
    }
  });
  window.KuroSkill = Object.freeze({
    apiVersion: 3,
    ready: function () { return callHost('ready'); },
    on: addListener,
    activity: Object.freeze({
      getDay: function (date) { return callHost('activity.getDay', { date: date || null }); },
      getHistory: function (days) { return callHost('activity.getHistory', { days: days || 90 }); },
      getLiveState: function () { return callHost('activity.getLiveState'); },
      clockOut: function () { return callHost('activity.clockOut'); },
      clearClockOut: function () { return callHost('activity.clearClockOut'); },
      getWorkdayConfig: function () { return callHost('activity.getWorkdayConfig'); },
      setWorkdayConfig: function (config) { return callHost('activity.setWorkdayConfig', { config: config }); }
    }),
    pet: Object.freeze({
      getMeta: function () { return callHost('pet.getMeta'); },
      getMemory: function () { return callHost('pet.getMemory'); },
      captureSnapshot: function (opts) { return callHost('pet.captureSnapshot', opts || {}); },
      react: function (action, opts) { return callHost('pet.react', Object.assign({ action: action }, opts || {})); },
      playSfx: function (sound) { return callHost('pet.playSfx', { sound: sound }); },
      setLookAt: function (nx, ny) { return callHost('pet.setLookAt', { nx: nx, ny: ny }); },
      setFacing: function (dir) { return callHost('pet.setFacing', { dir: dir }); },
      setPose: function (channels) { return callHost('pet.setPose', { channels: channels || {} }); },
      playMotion: function (preset, opts) { return callHost('pet.playMotion', Object.assign({ preset: preset }, opts || {})); },
      clearPose: function () { return callHost('pet.clearPose'); },
      on: function (event, fn) { return addListener(event, fn); }
    }),
    stage: Object.freeze({
      acquire: function (opts) { return callHost('stage.acquire', opts || {}); },
      release: function () { return callHost('stage.release'); },
      getScreenState: function () { return callHost('stage.getScreenState'); },
      moveTo: function (x, y) { return callHost('stage.moveTo', { x: x, y: y }); },
      setOverlayBounds: function (bounds) { return callHost('stage.setOverlayBounds', bounds || {}); },
      setClickThrough: function (ignore) { return callHost('stage.setClickThrough', { ignore: Boolean(ignore) }); }
    }),
    overlay: Object.freeze({
      setCursorProp: function (opts) { return callHost('overlay.setCursorProp', opts || {}); },
      clearCursorProp: function () { return callHost('overlay.clearCursorProp'); },
      spawnVfx: function (opts) { return callHost('overlay.spawnVfx', opts || {}); }
    }),
    rhythm: Object.freeze({
      start: function (opts) { return callHost('rhythm.start', opts || {}); },
      stop: function () { return callHost('rhythm.stop'); },
      onLane: function (fn) { return addListener('rhythm:lane', fn); }
    }),
    visit: Object.freeze({
      getRoom: function () { return callHost('visit.getRoom'); },
      invite: function (meta) { return callHost('visit.invite', { meta: meta || {} }); },
      acceptInvite: function () { return callHost('visit.acceptInvite'); },
      declineInvite: function () { return callHost('visit.declineInvite'); },
      cancelInvite: function () { return callHost('visit.cancelInvite'); },
      send: function (payload) { return callHost('visit.send', { payload: payload }); },
      exit: function (reason) { return callHost('visit.exit', { reason: reason || 'exit' }); },
      getPresets: function () { return callHost('visit.getPresets'); },
      sendBubble: function (opts) { return callHost('visit.sendBubble', opts || {}); },
      requestFriend: function () { return callHost('visit.requestFriend'); },
      acceptFriend: function () { return callHost('visit.acceptFriend'); },
      declineFriend: function () { return callHost('visit.declineFriend'); },
      setPeerPose: function (channels) { return callHost('visit.setPeerPose', { channels: channels || null }); },
      playPeerMotion: function (preset, opts) { return callHost('visit.playPeerMotion', Object.assign({ preset: preset }, opts || {})); },
      clearPeerPose: function () { return callHost('visit.clearPeerPose'); },
      on: function (event, fn) { return addListener('visit:' + event, fn); }
    }),
    system: Object.freeze({
      getStatus: function () { return callHost('system.getStatus'); }
    }),
    reminder: Object.freeze({
      set: function (rule) { return callHost('reminder.set', { rule: rule }); },
      list: function () { return callHost('reminder.list'); },
      remove: function (ruleId) { return callHost('reminder.remove', { ruleId: ruleId }); },
      clear: function () { return callHost('reminder.clear'); }
    }),
    storage: Object.freeze({
      get: function (key) { return callHost('storage.get', { key: key }); },
      set: function (key, value) { return callHost('storage.set', { key: key, value: value }); },
      remove: function (key) { return callHost('storage.remove', { key: key }); },
      listKeys: function () { return callHost('storage.listKeys'); }
    }),
    file: Object.freeze({
      pickText: function (opts) { return callHost('file.pickText', opts || {}); },
      saveText: function (opts) { return callHost('file.saveText', opts || {}); }
    }),
    image: Object.freeze({
      savePng: function (dataUrl, filename) { return callHost('image.savePng', { dataUrl: dataUrl, filename: filename }); },
      copyPng: function (dataUrl) { return callHost('image.copyPng', { dataUrl: dataUrl }); }
    }),
    window: Object.freeze({
      openSource: function () { return callHost('window.openSource'); },
      close: function () { return callHost('window.close'); }
    }),
    dock: Object.freeze({
      supportsCountdown: true,
      supportsProgress: true,
      supportsQuickAction: true,
      supportsLiveRate: true,
      set: function (opts) { return callHost('dock.set', opts || {}); },
      clear: function () { return callHost('dock.clear'); }
    }),
    bubble: Object.freeze({
      show: function (opts) { return callHost('bubble.show', opts || {}); },
      dismiss: function () { return callHost('bubble.dismiss'); }
    })
  });
})();
</script>`;
}

function injectSandboxPrelude(rawHtml: string, nonce: string): string {
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${STRICT_OFFLINE_CSP}">`;
  const touchStyle = `<style>button,[role="button"],a,input,select{-webkit-tap-highlight-color:transparent;touch-action:manipulation;}</style>`;
  const prelude = `${cspTag}\n${touchStyle}\n${buildInjectedBridgeScript(nonce)}`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${prelude}`);
  }
  return `<!doctype html><html><head>${prelude}</head><body>${rawHtml}</body></html>`;
}

function readFileAsTextCompat(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsText(file, 'utf-8');
  });
}

function pickTextFileViaInput(
  extensions: string[] | null,
): Promise<{ cancelled: false; name: string; content: string; bytes: number } | null> {
  const safeExts: string[] = [];
  if (extensions && extensions.length > 0) {
    for (const raw of extensions) {
      const norm = raw.trim().replace(/^\./, '').toLowerCase();
      if (ALLOWED_TEXT_EXTENSIONS.has(norm) && !safeExts.includes(norm)) {
        safeExts.push(norm);
      }
    }
  }
  const exts = safeExts.length > 0 ? safeExts : ['txt', 'json', 'md', 'csv'];

  return new Promise((resolve, reject) => {
    let settled = false;
    let focusTimer: number | null = null;

    const cleanup = () => {
      if (focusTimer !== null) {
        window.clearTimeout(focusTimer);
        focusTimer = null;
      }
      filePickerEl.removeEventListener('change', onChange);
      filePickerEl.removeEventListener('cancel', onCancel);
      window.removeEventListener('focus', onWindowFocus);
    };

    const finishNull = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    };

    const onCancel = () => finishNull();

    const onWindowFocus = () => {
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        if (!settled && (!filePickerEl.files || filePickerEl.files.length === 0)) {
          finishNull();
        }
      }, 650);
    };

    const onChange = () => {
      if (settled) return;
      const file = filePickerEl.files && filePickerEl.files[0];
      if (!file) {
        finishNull();
        return;
      }
      settled = true;
      cleanup();
      if (file.size > MAX_SKILL_TEXT_FILE_BYTES) {
        reject(new Error('File exceeds 2 MB limit'));
        return;
      }
      const extMatch = /\.([a-z0-9]+)$/i.exec(file.name);
      const pickedExt = extMatch ? extMatch[1].toLowerCase() : '';
      if (pickedExt && !ALLOWED_TEXT_EXTENSIONS.has(pickedExt)) {
        reject(new Error(`Unsupported text file extension: .${pickedExt}`));
        return;
      }
      void readFileAsTextCompat(file)
        .then((content) => {
          const bytes = new TextEncoder().encode(content).length;
          if (bytes > MAX_SKILL_TEXT_FILE_BYTES) {
            reject(new Error('File exceeds 2 MB limit'));
            return;
          }
          resolve({
            cancelled: false,
            name: file.name,
            content,
            bytes,
          });
        })
        .catch((err) => {
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    };

    filePickerEl.value = '';
    filePickerEl.accept = `${exts.map((e) => `.${e}`).join(',')},text/plain`;
    filePickerEl.addEventListener('change', onChange);
    filePickerEl.addEventListener('cancel', onCancel);
    window.addEventListener('focus', onWindowFocus);

    try {
      filePickerEl.click();
    } catch {
      finishNull();
    }
  });
}

function requestAndroidCatSnapshot(pose: string, width: number, height: number): Promise<CatSnapshotReply> {
  const bridge = getAndroidBridge();
  if (!bridge) {
    return Promise.reject(new Error('Android snapshot bridge unavailable'));
  }
  const reqId = `snap_${++snapshotReqSeq}_${Date.now()}`;
  return new Promise<CatSnapshotReply>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      if (pendingSnapshots.delete(reqId)) {
        reject(new Error('Snapshot timed out'));
      }
    }, SNAPSHOT_TIMEOUT_MS);
    pendingSnapshots.set(reqId, { resolve, reject, timer });
    try {
      bridge.petCaptureSnapshotAsync(reqId, JSON.stringify({ pose, width, height }));
    } catch (err) {
      pendingSnapshots.delete(reqId);
      window.clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function fallbackStorageKey(skillId: string, key: string): string {
  return `kuro_android_skill_store:${skillId}:${key}`;
}

async function handleBridgeCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  const bridge = getAndroidBridge();

  switch (method) {
    case 'ready':
      showLoading(false);
      refreshPetMeta();
      if (activePermissions.has('visit.coop') && activeSkillId) {
        refreshVisitRoom();
      }
      updateHostChrome();
      return {
        apiVersion: 3,
        locale: resolvedLocale,
        mode: activeStageOverlayMode ? 'stage-overlay' : activeInteractiveMode ? 'interactive' : 'panel',
        loopbackRole: null,
        platform: 'android',
        skill: activePkg
          ? {
              id: activePkg.id,
              code: activePkg.code,
              version: activePkg.version,
              permissions: Array.from(activePermissions),
            }
          : null,
        petMeta: currentPetMeta,
        room: activePermissions.has('visit.coop') ? liveVisitRoom : null,
      };

    case 'pet.getMeta':
      requirePerm('pet.meta');
      refreshPetMeta();
      return currentPetMeta;

    case 'pet.getMemory':
      requirePerm('pet.memory');
      if (!bridge) return {};
      return unwrapBridgeJson(bridge.petGetMemory(), {});

    case 'pet.react': {
      requirePerm('pet.react');
      if (!activeSkillId) throw new Error('No active skill');
      const action = typeof params.action === 'string' ? params.action.trim().toLowerCase() : '';
      if (!ALLOWED_PET_REACTIONS.has(action)) {
        throw new Error(`Unsupported pet reaction: ${action}`);
      }
      const now = performance.now();
      if (now - lastPetReactAt < 1200) {
        return { ok: false, throttled: true };
      }
      lastPetReactAt = now;
      const durationMs =
        typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
          ? Math.max(800, Math.min(6000, Math.round(params.durationMs)))
          : 2400;
      sendPetCommand({ type: 'pet-react', skillId: activeSkillId, action, durationMs });
      return { ok: true };
    }

    case 'pet.playSfx': {
      requirePerm('pet.react');
      if (!activeSkillId) throw new Error('No active skill');
      const sound = typeof params.sound === 'string' ? params.sound.trim().toLowerCase() : '';
      if (!ALLOWED_PET_SFX.has(sound)) {
        throw new Error(`Unsupported pet sfx: ${sound}`);
      }
      const now = performance.now();
      if (now - lastPetSfxAt < 800) {
        return { ok: false, throttled: true };
      }
      lastPetSfxAt = now;
      sendPetCommand({ type: 'pet-sfx', skillId: activeSkillId, sound });
      return { ok: true };
    }

    case 'pet.captureSnapshot': {
      requirePerm('pet.snapshot');
      const pose = typeof params.pose === 'string' ? params.pose : 'exhausted';
      const width = clamp(Math.round(finiteOr(params.width, 960)), 320, 1440);
      const height = clamp(Math.round(finiteOr(params.height, 640)), 240, 1080);
      return requestAndroidCatSnapshot(pose, width, height);
    }

    case 'stage.acquire': {
      requirePerm('pet.stage');
      if (!activeSkillId) throw new Error('No active skill');
      stageAcquired = true;
      const restoreOnRelease = params.restoreOnRelease !== false;
      const hidePeripherals = Boolean(params.hidePeripherals);
      sendPetCommand({
        type: 'stage-acquire',
        skillId: activeSkillId,
        title: getLocalizedSkillName(activePkg),
        restoreOnRelease,
        hidePeripherals,
      });
      return { ok: true };
    }

    case 'stage.release': {
      requirePerm('pet.stage');
      if (!activeSkillId) return { ok: true };
      stageAcquired = false;
      sendPetCommand({ type: 'stage-release', skillId: activeSkillId, reason: 'skill_release' });
      if (activePermissions.has('pet.pose')) {
        sendPetCommand({ type: 'pose-clear', skillId: activeSkillId, reason: 'stage_release' });
      }
      if (overlayPropActive) {
        overlayPropActive = false;
        sendPetCommand({ type: 'overlay-clear-prop', skillId: activeSkillId });
      }
      return { ok: true };
    }

    case 'stage.getScreenState': {
      requirePerm('pet.stage');
      if (!bridge) {
        return {
          screenWidth: window.screen?.width || window.innerWidth,
          screenHeight: window.screen?.height || window.innerHeight,
          scaleFactor: window.devicePixelRatio || 1,
          winX: 0,
          winY: 0,
          winWidth: window.innerWidth,
          winHeight: window.innerHeight,
        };
      }
      return unwrapBridgeJson(bridge.getStageScreenState(), null);
    }

    case 'stage.moveTo': {
      requirePerm('pet.stage');
      if (!stageAcquired) {
        throw new Error('Stage not acquired. Call KuroSkill.stage.acquire() first.');
      }
      const x = Math.round(finiteOr(params.x, 0));
      const y = Math.round(finiteOr(params.y, 0));
      sendPetCommand({ type: 'stage-move-to', skillId: activeSkillId, x, y });
      return { ok: true };
    }

    case 'stage.setOverlayBounds': {
      requirePerm('pet.stage');
      if (!activeStageOverlayMode) {
        throw new Error('stage.setOverlayBounds is only available in window.mode="stage-overlay".');
      }
      const x = Math.round(finiteOr(params.x, 0));
      const y = Math.round(finiteOr(params.y, 0));
      const width = clamp(finiteOr(params.width, 520), 200, 1280);
      const height = clamp(finiteOr(params.height, 420), 140, 900);
      sendPetCommand({ type: 'stage-overlay-bounds', skillId: activeSkillId, x, y, width, height });
      return { ok: true };
    }

    case 'stage.setClickThrough': {
      requirePerm('pet.stage');
      if (!activeStageOverlayMode) {
        throw new Error('stage.setClickThrough is only available in window.mode="stage-overlay".');
      }
      sendPetCommand({ type: 'stage-click-through', skillId: activeSkillId, ignore: Boolean(params.ignore) });
      return { ok: true };
    }

    case 'pet.setLookAt': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const nx = clamp(finiteOr(params.nx, 0), -1, 1);
      const ny = clamp(finiteOr(params.ny, 0), -1, 1);
      sendPetCommand({ type: 'pose-lookat', skillId: activeSkillId, nx, ny });
      return { ok: true };
    }

    case 'pet.setFacing': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const dir = finiteOr(params.dir, 1) < 0 ? -1 : 1;
      sendPetCommand({ type: 'pose-facing', skillId: activeSkillId, dir });
      return { ok: true };
    }

    case 'pet.setPose': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const channels = sanitizePoseChannels(params.channels);
      sendPetCommand({ type: 'pose-set', skillId: activeSkillId, channels });
      return { ok: true };
    }

    case 'pet.playMotion': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const preset = typeof params.preset === 'string' ? params.preset.trim().toLowerCase() : 'watch';
      if (!ALLOWED_MOTION_PRESETS.has(preset)) {
        throw new Error(`Unsupported motion preset: ${preset}`);
      }
      const facing = finiteOr(params.facing, 1) < 0 ? -1 : 1;
      const progress = clamp(finiteOr(params.progress, 0.5), 0, 1);
      const velX = clamp(finiteOr(params.velX, 0), -1, 1);
      const velY = clamp(finiteOr(params.velY, 0), -1, 1);
      const gazeX = clamp(finiteOr(params.gazeX, 0), -1, 1);
      const gazeYUp = clamp(finiteOr(params.gazeYUp, 0), -1, 1);
      const intensity = clamp(finiteOr(params.intensity, 1), 0.1, 1.5);
      sendPetCommand({
        type: 'pose-motion',
        skillId: activeSkillId,
        preset,
        facing,
        progress,
        velX,
        velY,
        gazeX,
        gazeYUp,
        intensity,
      });
      return { ok: true };
    }

    case 'pet.clearPose': {
      requirePerm('pet.pose');
      if (!activeSkillId) return { ok: true };
      sendPetCommand({ type: 'pose-clear', skillId: activeSkillId, reason: 'manual' });
      return { ok: true };
    }

    case 'overlay.setCursorProp': {
      requirePerm('pet.overlay');
      const style = typeof params.style === 'string' ? params.style.trim().toLowerCase() : 'laser';
      if (!ALLOWED_OVERLAY_STYLES.has(style)) {
        throw new Error(`Unsupported cursor prop style: ${style}`);
      }
      const rawColor = typeof params.color === 'string' ? params.color.trim() : '#ff2e63';
      const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '#ff2e63';
      const rawSize = finiteOr(params.size, style === 'custom' ? 1.0 : 26);
      const size =
        style === 'custom'
          ? clamp(rawSize > 4 ? rawSize / 48 : rawSize, 0.4, 2.2)
          : clamp(rawSize > 4 ? rawSize / 24 : rawSize, 0.5, 2.0);
      const physics =
        typeof params.physics === 'string' && (params.physics === 'rope' || params.physics === 'fixed')
          ? params.physics
          : undefined;
      const rod = typeof params.rod === 'boolean' ? params.rod : undefined;
      const rawTether = typeof params.tetherColor === 'string' ? params.tetherColor.trim() : '';
      const tetherColor = /^#[0-9a-fA-F]{6}$/.test(rawTether) ? rawTether : undefined;
      const imageDataUrl = style === 'custom' ? sanitizeCustomPropDataUrl(params.imageDataUrl) : undefined;
      sendPetCommand({
        type: 'overlay-set-prop',
        skillId: activeSkillId,
        style,
        color,
        size,
        physics,
        rod,
        tetherColor,
        imageDataUrl,
      });
      overlayPropActive = true;
      return { ok: true };
    }

    case 'overlay.clearCursorProp': {
      requirePerm('pet.overlay');
      overlayPropActive = false;
      sendPetCommand({ type: 'overlay-clear-prop', skillId: activeSkillId });
      return { ok: true };
    }

    case 'overlay.spawnVfx': {
      requirePerm('pet.overlay');
      if (!activeSkillId) throw new Error('No active skill');
      const now = performance.now();
      if (now - lastVfxAt < 80) {
        return { ok: false, throttled: true };
      }
      lastVfxAt = now;
      const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : 'spark';
      if (!ALLOWED_VFX_KINDS.has(kind)) {
        throw new Error(`Unsupported VFX kind: ${kind}`);
      }
      const x = clamp(finiteOr(params.x, 0.5), 0.05, 0.95);
      const y = clamp(finiteOr(params.y, 0.45), 0.05, 0.95);
      const color =
        typeof params.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(params.color.trim())
          ? params.color.trim()
          : '#ff4d6d';
      sendPetCommand({ type: 'overlay-vfx', skillId: activeSkillId, kind, x, y, color });
      return { ok: true };
    }

    case 'rhythm.start': {
      requirePerm('pet.rhythm');
      if (!activeSkillId) throw new Error('No active skill');
      const lanes = params.lanes === 6 ? 6 : 4;
      const layout =
        lanes === 6 ? 'sdfjkl' : params.layout === 'arrows' ? 'arrows' : 'dfjk';
      rhythmActive = true;
      sendPetCommand({ type: 'rhythm-start', skillId: activeSkillId, lanes, layout });
      return { ok: true, lanes, layout };
    }

    case 'rhythm.stop': {
      requirePerm('pet.rhythm');
      if (!activeSkillId) return { ok: true };
      rhythmActive = false;
      sendPetCommand({ type: 'rhythm-stop', skillId: activeSkillId, reason: 'manual' });
      return { ok: true };
    }

    case 'visit.getPresets': {
      requirePerm('visit.coop');
      return VISIT_STRANGER_PRESETS.map((p) => ({
        id: p.id,
        emoji: p.emoji,
        shortLabel: p.shortLabel,
        text: p.text,
      }));
    }

    case 'visit.sendBubble': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      const now = performance.now();
      if (now - lastSocialBubbleAt < 1200) {
        return { ok: false, throttled: true };
      }
      const presetId = typeof params.presetId === 'string' ? params.presetId.trim() : '';
      const text =
        typeof params.text === 'string' ? params.text.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      if (presetId) {
        const valid = VISIT_STRANGER_PRESETS.some((p) => p.id === presetId);
        if (!valid) throw new Error(`Unsupported preset bubble id: ${presetId}`);
        lastSocialBubbleAt = now;
        if (bridge) {
          unwrapBridgeJson(bridge.visitSendBubble(JSON.stringify({ presetId })), { ok: true });
        }
        return { ok: true };
      }
      if (!text) throw new Error('visit.sendBubble requires presetId or text');
      if (!room.freeChatUnlocked) {
        throw new Error('PLUGIN_STRANGER_TEXT_BLOCKED');
      }
      lastSocialBubbleAt = now;
      if (bridge) {
        unwrapBridgeJson(bridge.visitSendBubble(JSON.stringify({ text })), { ok: true });
      }
      return { ok: true };
    }

    case 'visit.requestFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (bridge) {
        unwrapBridgeJson(bridge.visitFriendAction('request'), { ok: true });
      }
      return { ok: true };
    }

    case 'visit.acceptFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (bridge) {
        unwrapBridgeJson(bridge.visitFriendAction('accept'), { ok: true });
      }
      return { ok: true };
    }

    case 'visit.declineFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (bridge) {
        unwrapBridgeJson(bridge.visitFriendAction('decline'), { ok: true });
      }
      return { ok: true };
    }

    case 'visit.setPeerPose': {
      requirePerm('visit.coop');
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) return { ok: false, reason: 'NOT_IN_ROOM' };
      const channels = params.channels ? sanitizePoseChannels(params.channels) : null;
      sendPetCommand({ type: 'peer-pose-set', skillId: activeSkillId, channels });
      return { ok: true };
    }

    case 'visit.playPeerMotion': {
      requirePerm('visit.coop');
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) return { ok: false, reason: 'NOT_IN_ROOM' };
      const preset = typeof params.preset === 'string' ? params.preset.trim().toLowerCase() : 'watch';
      if (!ALLOWED_MOTION_PRESETS.has(preset)) {
        throw new Error(`Unsupported motion preset: ${preset}`);
      }
      sendPetCommand({
        type: 'peer-pose-motion',
        skillId: activeSkillId,
        preset,
        facing: finiteOr(params.facing, 1) < 0 ? -1 : 1,
        progress: clamp(finiteOr(params.progress, 0.5), 0, 1),
        velX: clamp(finiteOr(params.velX, 0), -1, 1),
        velY: clamp(finiteOr(params.velY, 0), -1, 1),
        gazeX: clamp(finiteOr(params.gazeX, 0), -1, 1),
        gazeYUp: clamp(finiteOr(params.gazeYUp, 0), -1, 1),
      });
      return { ok: true };
    }

    case 'visit.clearPeerPose': {
      requirePerm('visit.coop');
      requirePerm('pet.pose');
      if (!activeSkillId) return { ok: true };
      sendPetCommand({ type: 'peer-pose-clear', skillId: activeSkillId, reason: 'manual' });
      return { ok: true };
    }

    case 'visit.getRoom': {
      requirePerm('visit.coop');
      return refreshVisitRoom();
    }

    case 'visit.invite': {
      requirePerm('visit.coop');
      if (!activeSkillId || !activePkg) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (!consumePluginToken()) throw new Error('PLUGIN_RATE_LIMIT');
      const meta = params.meta && typeof params.meta === 'object' ? params.meta : {};
      const metaJson = JSON.stringify(meta);
      if (typeof metaJson !== 'string') {
        throw new Error('PLUGIN_PAYLOAD_INVALID');
      }
      if (new TextEncoder().encode(metaJson).length > 2048) {
        throw new Error('PLUGIN_PAYLOAD_TOO_LARGE');
      }
      const cleanMeta = JSON.parse(metaJson);
      if (!room.freeChatUnlocked && strangerPayloadContainsFreeText(cleanMeta)) {
        throw new Error('PLUGIN_STRANGER_TEXT_BLOCKED');
      }
      coopSessionActive = true;
      sendPluginPacket({
        t: 'v_plugin_invite',
        pluginId: activeSkillId,
        skillCode: activePkg.code || '',
        skillName: getLocalizedSkillName(activePkg).slice(0, 48),
        version: activePkg.version || '1.0.0',
        meta: cleanMeta,
      });
      return { ok: true };
    }

    case 'visit.acceptInvite': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      coopSessionActive = true;
      sendPluginPacket({
        t: 'v_plugin_invite_reply',
        pluginId: activeSkillId,
        accept: true,
      });
      return { ok: true };
    }

    case 'visit.declineInvite': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      sendPluginPacket({
        t: 'v_plugin_invite_reply',
        pluginId: activeSkillId,
        accept: false,
      });
      return { ok: true };
    }

    case 'visit.cancelInvite': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      sendPluginPacket({
        t: 'v_plugin_invite_cancel',
        pluginId: activeSkillId,
      });
      return { ok: true };
    }

    case 'visit.send': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (!consumePluginToken()) throw new Error('PLUGIN_RATE_LIMIT');
      const payload = params.payload ?? {};
      const jsonStr = JSON.stringify(payload);
      if (typeof jsonStr !== 'string') {
        throw new Error('PLUGIN_PAYLOAD_INVALID');
      }
      const byteLen = new TextEncoder().encode(jsonStr).length;
      if (byteLen > MAX_PLUGIN_PAYLOAD_BYTES) {
        throw new Error('PLUGIN_PAYLOAD_TOO_LARGE');
      }
      const cleanPayload = JSON.parse(jsonStr);
      if (!room.freeChatUnlocked && strangerPayloadContainsFreeText(cleanPayload)) {
        throw new Error('PLUGIN_STRANGER_TEXT_BLOCKED');
      }
      coopSessionActive = true;
      sendPluginPacket({
        t: 'v_plugin_msg',
        pluginId: activeSkillId,
        payload: cleanPayload,
      });
      return { ok: true, bytes: byteLen };
    }

    case 'visit.exit': {
      requirePerm('visit.coop');
      if (!activeSkillId) return { ok: true };
      const room = getEffectiveRoom();
      coopSessionActive = false;
      if (room) {
        const reason = typeof params.reason === 'string' ? params.reason.slice(0, 32) : 'exit';
        sendPluginPacket({
          t: 'v_plugin_exit',
          pluginId: activeSkillId,
          reason: isSafeStrangerToken(reason) ? reason : 'exit',
        });
      }
      return { ok: true };
    }

    case 'activity.getDay': {
      requirePerm('activity.daily_stats');
      const date = typeof params.date === 'string' ? params.date : '';
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activityGetDay(date), null);
    }

    case 'activity.getHistory': {
      requirePerm('activity.daily_stats');
      const limit = Math.max(1, Math.min(365, Math.round(finiteOr(params.days, 90))));
      if (!bridge) return [];
      return unwrapBridgeJson(bridge.activityGetHistory(limit), []);
    }

    case 'activity.getLiveState':
      requirePerm('activity.daily_stats');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activityGetLiveState(), null);

    case 'activity.clockOut':
      requirePerm('activity.daily_stats');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activityClockOut(), null);

    case 'activity.clearClockOut':
      requirePerm('activity.daily_stats');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activityClearClockOut(), null);

    case 'activity.getWorkdayConfig':
      requirePerm('activity.daily_stats');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activityGetWorkdayConfig(), null);

    case 'activity.setWorkdayConfig':
      requirePerm('activity.daily_stats');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.activitySetWorkdayConfig(JSON.stringify(params.config ?? {})), null);

    case 'system.getStatus':
      requirePerm('system.status');
      if (!bridge) return null;
      return unwrapBridgeJson(bridge.systemGetStatus(), null);

    case 'reminder.set': {
      requirePerm('pet.reminder');
      if (!activeSkillId) throw new Error('No active skill');
      const rule = params.rule && typeof params.rule === 'object' ? params.rule : params;
      if (!bridge) return rule;
      const parsed = unwrapBridgeJson(bridge.reminderUpsert(activeSkillId, JSON.stringify(rule)), rule);
      if (parsed && typeof parsed === 'object' && 'rule' in (parsed as Record<string, unknown>)) {
        return (parsed as Record<string, unknown>).rule;
      }
      return parsed;
    }

    case 'reminder.list': {
      requirePerm('pet.reminder');
      if (!activeSkillId || !bridge) return [];
      const parsed = unwrapBridgeJson(bridge.reminderList(activeSkillId), []);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).rules)) {
        return (parsed as Record<string, unknown>).rules;
      }
      return [];
    }

    case 'reminder.remove': {
      requirePerm('pet.reminder');
      if (!activeSkillId) return { ok: true };
      const ruleId = typeof params.ruleId === 'string' ? params.ruleId : '';
      if (bridge) {
        unwrapBridgeJson(bridge.reminderRemove(activeSkillId, ruleId), { ok: true });
      }
      return { ok: true };
    }

    case 'reminder.clear': {
      requirePerm('pet.reminder');
      if (!activeSkillId) return { ok: true };
      if (bridge) {
        unwrapBridgeJson(bridge.reminderClear(activeSkillId), { ok: true });
      }
      return { ok: true };
    }

    case 'storage.get': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      if (!bridge) {
        try {
          const raw = window.localStorage.getItem(fallbackStorageKey(activeSkillId, key));
          return raw !== null ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      }
      return parseJsonSafe<unknown>(bridge.storageGet(activeSkillId, key), null);
    }

    case 'storage.set': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      const valJson = JSON.stringify(params.value ?? null);
      if (!bridge) {
        try {
          if (params.value === null || params.value === undefined) {
            window.localStorage.removeItem(fallbackStorageKey(activeSkillId, key));
          } else {
            window.localStorage.setItem(fallbackStorageKey(activeSkillId, key), valJson);
          }
        } catch {
          // ignore
        }
        return null;
      }
      unwrapBridgeJson(bridge.storageSet(activeSkillId, key, valJson), null);
      return null;
    }

    case 'storage.remove': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      if (!bridge) {
        try {
          window.localStorage.removeItem(fallbackStorageKey(activeSkillId, key));
        } catch {
          // ignore
        }
        return null;
      }
      unwrapBridgeJson(bridge.storageSet(activeSkillId, key, 'null'), null);
      return null;
    }

    case 'storage.listKeys': {
      requirePerm('storage.local');
      if (!bridge) {
        const prefix = fallbackStorageKey(activeSkillId, '');
        const keys: string[] = [];
        try {
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && k.startsWith(prefix)) {
              keys.push(k.slice(prefix.length));
            }
          }
        } catch {
          // ignore
        }
        return keys;
      }
      const parsed = unwrapBridgeJson(bridge.storageListKeys(activeSkillId), []);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).keys)) {
        return (parsed as Record<string, unknown>).keys;
      }
      return [];
    }

    case 'file.pickText': {
      requirePerm('file.local');
      const extensions = Array.isArray(params.extensions)
        ? params.extensions.filter((x): x is string => typeof x === 'string')
        : null;
      return pickTextFileViaInput(extensions);
    }

    case 'file.saveText': {
      requirePerm('file.local');
      const defaultName =
        typeof params.defaultName === 'string' && params.defaultName.trim()
          ? params.defaultName.trim()
          : 'kurocat-note.txt';
      const content = typeof params.content === 'string' ? params.content : '';
      const bytes = new TextEncoder().encode(content).length;
      if (!bridge) {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = defaultName;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        return { cancelled: false, name: defaultName, bytes };
      }
      const parsed = unwrapBridgeJson(bridge.fileSaveText(defaultName, content), null);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        if (rec.cancelled === true) return { cancelled: true };
        return {
          cancelled: false,
          name: typeof rec.name === 'string' ? rec.name : defaultName,
          ...(typeof rec.path === 'string' ? { path: rec.path } : {}),
          bytes: typeof rec.bytes === 'number' ? rec.bytes : bytes,
        };
      }
      return { cancelled: false, name: defaultName, bytes };
    }

    case 'image.savePng': {
      requirePerm('image.export');
      const dataUrl = typeof params.dataUrl === 'string' ? params.dataUrl : '';
      const filename =
        typeof params.filename === 'string' && params.filename.trim()
          ? params.filename.trim()
          : 'KuroCat-Report.png';
      if (!bridge) {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        a.click();
        return { path: filename };
      }
      const parsed = unwrapBridgeJson(bridge.imageSavePng(dataUrl, filename), null);
      if (typeof parsed === 'string') {
        return { path: parsed };
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const path =
          (typeof rec.path === 'string' && rec.path) ||
          (typeof rec.uri === 'string' && rec.uri) ||
          (typeof rec.filePath === 'string' && rec.filePath) ||
          filename;
        return { path };
      }
      return { path: filename };
    }

    case 'image.copyPng': {
      requirePerm('image.export');
      const dataUrl = typeof params.dataUrl === 'string' ? params.dataUrl : '';
      if (bridge) {
        unwrapBridgeJson(bridge.imageCopyPng(dataUrl), { ok: true });
      }
      return { ok: true };
    }

    case 'window.openSource':
      if (bridge && activeSkillId) {
        bridge.openSourceUrl(activeSkillId);
      } else if (activePkg?.manifest?.sourceUrl) {
        window.open(activePkg.manifest.sourceUrl, '_blank', 'noopener,noreferrer');
      }
      return { ok: true };

    case 'window.close':
      closeHostWindow('skill_close');
      return { ok: true };

    case 'dock.set': {
      if (!activeSkillId) throw new Error('No active skill');
      const now = Date.now();
      const countdownTo = sanitizeCountdownTo(params.countdownTo, now);
      const liveRate = sanitizeDockLiveRate(params.liveRate, now);
      const liveEval = liveRate ? evaluateDockLiveRate(liveRate, now) : null;
      const rawValueText =
        typeof params.value === 'string'
          ? params.value.trim().slice(0, 24)
          : typeof params.valueText === 'string'
            ? params.valueText.trim().slice(0, 24)
            : '';
      const valueText =
        rawValueText ||
        (liveEval ? liveEval.text : '') ||
        (countdownTo ? formatDockCountdown(Math.max(0, countdownTo - now)) : '');
      if (!valueText) {
        throw new Error('dock.set requires a non-empty value, countdownTo, or liveRate');
      }
      const accentRaw = params.accent;
      const accent: 'violet' | 'lime' | 'amber' =
        accentRaw === 'lime' || accentRaw === 'amber' ? accentRaw : 'violet';
      const unitText =
        typeof params.unit === 'string'
          ? params.unit.trim().slice(0, 10)
          : typeof params.unitText === 'string'
            ? params.unitText.trim().slice(0, 10)
            : undefined;
      const badgeText =
        typeof params.badge === 'string'
          ? params.badge.trim().slice(0, 12)
          : typeof params.badgeText === 'string'
            ? params.badgeText.trim().slice(0, 12)
            : undefined;
      const tooltip =
        typeof params.tooltip === 'string' ? params.tooltip.trim().slice(0, 96) : undefined;
      const progress = sanitizeDockProgress(params.progress) ?? liveEval?.progress;
      const quickAction = sanitizeDockQuickAction(params.quickAction);
      const onFinishBubble = sanitizeDockFinishBubble(params.onFinishBubble);
      let onFinish: 'clear' | 'keep' | undefined;
      let onFinishNext = sanitizeDockNextSlot(params.onFinishNext, now);
      if (params.onFinish === 'keep') {
        onFinish = 'keep';
      } else if (params.onFinish === 'clear') {
        onFinish = 'clear';
      } else if (!onFinishNext && params.onFinish && typeof params.onFinish === 'object') {
        onFinishNext = sanitizeDockNextSlot(params.onFinish, now);
      }
      const slot = {
        skillId: activeSkillId,
        accent,
        valueText,
        unitText: unitText || undefined,
        badgeText: badgeText || undefined,
        tooltip: tooltip || undefined,
        progress,
        quickAction,
        countdownTo,
        liveRate,
        onFinish,
        onFinishBubble,
        onFinishNext,
        updatedAt: now,
      };
      saveCustomSkillDockSlot(slot);
      sendPetCommand({ type: 'dock-set', skillId: activeSkillId, slot });
      return { ok: true };
    }

    case 'dock.clear': {
      if (!activeSkillId) return { ok: true };
      removeCustomSkillDockSlot(activeSkillId);
      sendPetCommand({ type: 'dock-clear', skillId: activeSkillId });
      return { ok: true };
    }

    case 'bubble.show': {
      if (!activeSkillId) throw new Error('No active skill');
      const title =
        typeof params.title === 'string'
          ? params.title.replace(/\s+/g, ' ').trim().slice(0, 72)
          : typeof params.text === 'string'
            ? params.text.replace(/\s+/g, ' ').trim().slice(0, 72)
            : '';
      if (!title) throw new Error('bubble.show requires title');
      const sub =
        typeof params.sub === 'string' ? params.sub.replace(/\s+/g, ' ').trim().slice(0, 84) : '';
      const icon = typeof params.icon === 'string' ? params.icon.trim().slice(0, 6) : '✨';
      const actionLabel =
        typeof params.actionLabel === 'string' ? params.actionLabel.trim().slice(0, 18) : '';
      const accent = normalizeSkillBubbleAccent(params.accent);
      const ttlMs =
        typeof params.ttlMs === 'number' && Number.isFinite(params.ttlMs)
          ? Math.max(2500, Math.min(60_000, Math.round(params.ttlMs)))
          : 12_000;
      sendPetCommand({
        type: 'bubble-show',
        skillId: activeSkillId,
        icon,
        title,
        sub,
        actionLabel,
        accent,
        ttlMs,
      });
      return { ok: true };
    }

    case 'bubble.dismiss': {
      if (!activeSkillId) return { ok: true };
      sendPetCommand({ type: 'bubble-dismiss', skillId: activeSkillId });
      return { ok: true };
    }

    default:
      throw new Error(`Unsupported method: ${method}`);
  }
}

function dispatchIncomingPluginPacket(packet: Record<string, unknown>): void {
  if (!activePermissions.has('visit.coop') || !activeSkillId) return;
  const pid = typeof packet.pluginId === 'string' ? packet.pluginId : '';
  if (pid && pid !== activeSkillId) return;
  const t = typeof packet.t === 'string' ? packet.t : '';
  if (t === 'v_plugin_invite') {
    postToSkill({ type: 'event', event: 'visit:invite', payload: packet });
  } else if (t === 'v_plugin_invite_reply') {
    if (packet.accept) coopSessionActive = true;
    postToSkill({ type: 'event', event: 'visit:inviteReply', payload: packet });
  } else if (t === 'v_plugin_invite_cancel') {
    postToSkill({ type: 'event', event: 'visit:inviteCancel', payload: packet });
  } else if (t === 'v_plugin_msg') {
    if (!getEffectiveRoom()?.freeChatUnlocked && strangerPayloadContainsFreeText(packet.payload)) {
      return;
    }
    postToSkill({ type: 'event', event: 'visit:msg', payload: packet.payload ?? {} });
  } else if (t === 'v_plugin_exit') {
    coopSessionActive = false;
    postToSkill({ type: 'event', event: 'visit:exit', payload: packet });
  }
}

function handleAndroidSkillEvent(rawEvent: string | Record<string, unknown>): void {
  const ev =
    typeof rawEvent === 'string'
      ? parseJsonSafe<Record<string, unknown> | null>(rawEvent, null)
      : rawEvent && typeof rawEvent === 'object'
        ? rawEvent
        : null;
  if (!ev) return;

  const evType = typeof ev.type === 'string' ? ev.type.trim() : '';

  if (evType === 'plugin_packet' || evType === 'visit-plugin-recv') {
    const packet =
      ev.packet && typeof ev.packet === 'object'
        ? (ev.packet as Record<string, unknown>)
        : ev.payload && typeof ev.payload === 'object'
          ? (ev.payload as Record<string, unknown>)
          : ev;
    dispatchIncomingPluginPacket(packet);
    return;
  }

  if (evType === 'room_changed' || evType === 'visit-room-changed') {
    const rawSelfMeta = ev.selfMeta as Record<string, unknown> | undefined;
    if (rawSelfMeta && typeof rawSelfMeta === 'object') {
      if (typeof rawSelfMeta.name === 'string' && rawSelfMeta.name.trim()) {
        currentPetMeta.name = rawSelfMeta.name.trim();
      }
      if (typeof rawSelfMeta.breed === 'string' && rawSelfMeta.breed.trim()) {
        currentPetMeta.breed = rawSelfMeta.breed.trim();
      }
      if (typeof rawSelfMeta.avatarDataUrl === 'string' && rawSelfMeta.avatarDataUrl.startsWith('data:image/')) {
        currentPetMeta.avatarDataUrl = rawSelfMeta.avatarDataUrl;
      }
      if (typeof rawSelfMeta.pawDataUrl === 'string' && rawSelfMeta.pawDataUrl.startsWith('data:image/')) {
        currentPetMeta.pawDataUrl = rawSelfMeta.pawDataUrl;
      }
      if (activePermissions.has('pet.meta')) {
        postToSkill({ type: 'event', event: 'pet-changed', payload: currentPetMeta });
      }
    }
    const rawRoom = 'room' in ev ? ev.room : 'payload' in ev ? ev.payload : null;
    liveVisitRoom = normalizeVisitRoom(rawRoom);
    if (!liveVisitRoom) {
      coopSessionActive = false;
    }
    if (activePermissions.has('visit.coop')) {
      postToSkill({ type: 'event', event: 'visit:roomChanged', payload: liveVisitRoom });
      postToSkill({ type: 'event', event: 'visit:roomChange', payload: liveVisitRoom });
    }
    return;
  }

  if (evType === 'activity_pulse' || evType === 'activity_tick' || evType === 'activity-tick') {
    const payload =
      ev.payload && typeof ev.payload === 'object'
        ? (ev.payload as Record<string, unknown>)
        : ev.data && typeof ev.data === 'object'
          ? (ev.data as Record<string, unknown>)
          : ev;
    if (activePermissions.has('activity.daily_stats')) {
      postToSkill({ type: 'event', event: 'activity:pulse', payload });
      postToSkill({ type: 'event', event: 'activity-tick', payload });
    }
    if (activePermissions.has('pet.events')) {
      const zoneRaw = typeof payload.zone === 'number' ? payload.zone : Math.floor(Math.random() * 4);
      const zone = Math.max(0, Math.min(3, Math.floor(zoneRaw))) as 0 | 1 | 2 | 3;
      const hand = payload.hand === 'L' || payload.hand === 'R' ? payload.hand : zone < 2 ? 'L' : 'R';
      const ts = typeof payload.ts === 'number' ? payload.ts : Date.now();
      const typingPayload = { ...payload, hand, zone, ts };
      postToSkill({ type: 'event', event: 'pet:typing', payload: typingPayload });
      postToSkill({ type: 'event', event: 'keyPulse', payload: typingPayload });
    }
    return;
  }

  if (evType === 'hud_event') {
    const targetSkill = typeof ev.skillId === 'string' ? ev.skillId : '';
    if (targetSkill && activeSkillId && targetSkill !== activeSkillId) return;
    const payload =
      ev.payload && typeof ev.payload === 'object'
        ? (ev.payload as Record<string, unknown>)
        : ev;
    const kind = typeof ev.kind === 'string' ? ev.kind : typeof ev.event === 'string' ? ev.event : '';
    if (kind === 'bubble' || kind === 'bubble:action' || kind === 'bubble-action') {
      postToSkill({ type: 'event', event: 'bubble:action', payload });
      postToSkill({ type: 'event', event: 'bubble-action', payload });
      return;
    }
    if (kind === 'dock' || kind === 'dock:action' || kind === 'dock-action' || !kind) {
      postToSkill({ type: 'event', event: 'dock:action', payload });
      postToSkill({ type: 'event', event: 'dock-action', payload });
      return;
    }
    postToSkill({ type: 'event', event: kind, payload });
    return;
  }

  if (evType === 'pet_event' && activePermissions.has('pet.events')) {
    const eventName = typeof ev.event === 'string' ? ev.event : '';
    if (eventName) {
      postToSkill({ type: 'event', event: eventName, payload: ev.data ?? ev.payload ?? {} });
    }
    return;
  }

  if (evType === 'pet_changed' || evType === 'pet-changed') {
    refreshPetMeta();
    if (activePermissions.has('pet.meta') || activePermissions.has('pet.snapshot')) {
      postToSkill({ type: 'event', event: 'pet-changed', payload: currentPetMeta });
    }
    return;
  }

  if (evType === 'rhythm_lane' && activePermissions.has('pet.rhythm')) {
    postToSkill({ type: 'event', event: 'rhythm:lane', payload: ev.payload ?? ev });
    return;
  }

  if (evType === 'visit_error' && activePermissions.has('visit.coop')) {
    postToSkill({ type: 'event', event: 'visit:error', payload: ev.payload ?? ev });
    return;
  }

  if (evType === 'stage_released') {
    stageAcquired = false;
    rhythmActive = false;
    overlayPropActive = false;
    if (activePermissions.has('pet.stage')) {
      postToSkill({ type: 'event', event: 'stageReleased', payload: ev.payload ?? {} });
    }
  }
}

function normalizeLoadedPackage(raw: unknown): SkillPackage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid skill package payload');
  }
  const rec = raw as Record<string, unknown>;
  const rawManifest =
    typeof rec.manifest === 'string'
      ? parseJsonSafe<SkillManifest>(rec.manifest, {})
      : rec.manifest && typeof rec.manifest === 'object'
        ? (rec.manifest as SkillManifest)
        : {};
  const bundleHtml =
    typeof rec.bundleHtml === 'string'
      ? rec.bundleHtml
      : typeof rec.bundle_html === 'string'
        ? rec.bundle_html
        : '';
  if (!bundleHtml.trim()) {
    throw new Error('Skill package has empty bundleHtml');
  }
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : rawManifest.id || '';
  if (!id) {
    throw new Error('Skill package is missing id');
  }
  const topPermissions = Array.isArray(rec.permissions) ? (rec.permissions as string[]) : undefined;
  if (!Array.isArray(rawManifest.permissions) && topPermissions) {
    rawManifest.permissions = topPermissions;
  }
  return {
    schemaVersion: typeof rec.schemaVersion === 'number' ? rec.schemaVersion : 1,
    id,
    code: typeof rec.code === 'string' ? rec.code : rawManifest.code || '',
    version: typeof rec.version === 'string' ? rec.version : '1.0.0',
    apiVersion: typeof rec.apiVersion === 'number' ? rec.apiVersion : 3,
    minClientVersion: typeof rec.minClientVersion === 'string' ? rec.minClientVersion : '5.2.3',
    manifest: rawManifest,
    bundleHtml,
    iconSvg:
      typeof rec.iconSvg === 'string'
        ? rec.iconSvg
        : typeof rec.icon_svg === 'string'
          ? rec.icon_svg
          : rawManifest.iconSvg || rawManifest.icon_svg,
    window:
      rec.window && typeof rec.window === 'object'
        ? (rec.window as SkillWindowSpec)
        : rawManifest.window,
  };
}

function applyLoadedPackage(pkg: SkillPackage): void {
  activePkg = pkg;
  activeSkillId = pkg.id;
  activePermissions = new Set<string>(
    Array.isArray(pkg.manifest?.permissions) ? pkg.manifest.permissions : [],
  );
  const winMode = pkg.manifest?.window?.mode || pkg.window?.mode || urlParams.get('mode') || 'panel';
  activeInteractiveMode = winMode === 'interactive';
  activeStageOverlayMode = winMode === 'stage-overlay';
  activeNonce = generateNonce();

  clearError();
  showLoading(true);
  updateHostChrome();
  fitIframeToViewport();

  if (activePermissions.has('visit.coop')) {
    refreshVisitRoom();
  }

  frameEl.srcdoc = injectSandboxPrelude(pkg.bundleHtml, activeNonce);
}

function loadSkill(skillId: string): void {
  const cleanId = skillId.trim();
  if (!cleanId) {
    showError(isEnLocale() ? 'Missing skill ID' : '未指定技能 ID');
    return;
  }

  clearError();
  showLoading(true);
  refreshPetMeta();

  const bridge = getAndroidBridge();
  if (!bridge) {
    showError(
      isEnLocale()
        ? 'KuroSkillAndroid native bridge is unavailable in this environment.'
        : '当前环境未检测到 KuroSkillAndroid 原生桥接接口。',
    );
    return;
  }

  try {
    const raw = bridge.loadSkillPackage(cleanId);
    const parsed = parseJsonSafe<{ ok?: boolean; pkg?: unknown; error?: string } | null>(raw, null);
    if (!parsed) {
      throw new Error(isEnLocale() ? 'Failed to parse skill package response' : '解析技能包数据失败');
    }
    if (parsed.ok === false) {
      throw new Error(parsed.error || (isEnLocale() ? 'Failed to load skill package' : '技能包加载失败'));
    }
    const pkg = normalizeLoadedPackage(parsed.pkg ?? parsed);
    if (activeSkillId) {
      releaseActiveRuntimeResources('skill_reloaded');
    }
    applyLoadedPackage(pkg);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

// Bridge callbacks invoked from Kotlin (`KuroSkillActivity.kt`)
window.__kuroAndroidSnapshotResult = (reqId: string | number, ok: boolean, dataUrlOrError: string) => {
  const key = String(reqId);
  const entry = pendingSnapshots.get(key);
  if (!entry) return;
  pendingSnapshots.delete(key);
  window.clearTimeout(entry.timer);

  if (!ok) {
    entry.reject(new Error(dataUrlOrError || 'Snapshot failed'));
    return;
  }
  const payload = typeof dataUrlOrError === 'string' ? dataUrlOrError.trim() : '';
  if (payload.startsWith('{')) {
    const parsed = parseJsonSafe<Partial<CatSnapshotReply> | null>(payload, null);
    if (parsed && typeof parsed.dataUrl === 'string') {
      entry.resolve({
        dataUrl: parsed.dataUrl,
        mode: typeof parsed.mode === 'string' ? parsed.mode : currentPetMeta.renderMode || '3d',
        breed: typeof parsed.breed === 'string' ? parsed.breed : currentPetMeta.breed || 'black',
      });
      return;
    }
  }
  entry.resolve({
    dataUrl: payload,
    mode: currentPetMeta.renderMode || '3d',
    breed: currentPetMeta.breed || 'black',
  });
};

window.__kuroAndroidSkillEvent = (eventJson: string | Record<string, unknown>) => {
  handleAndroidSkillEvent(eventJson);
};

window.__kuroAndroidLoadSkill = (skillId: string) => {
  loadSkill(skillId);
};

window.__kuroAndroidBeforeClose = () => {
  releaseActiveRuntimeResources('activity_closed');
};

// Host message pump from sandboxed iframe
window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== frameEl.contentWindow) return;
  const req = ev.data as HostBridgeRequest | null;
  if (!req || !req.__kuroSkill || req.nonce !== activeNonce) {
    return;
  }
  if (req.type === 'hostEscape') {
    if (activeInteractiveMode || activeStageOverlayMode || stageAcquired) {
      closeHostWindow('escape');
    }
    return;
  }
  if (typeof req.reqId !== 'number') {
    return;
  }
  const reqId = req.reqId;
  const method = String(req.method || '');
  const params = (
    req.params && typeof req.params === 'object' ? req.params : {}
  ) as Record<string, unknown>;

  void handleBridgeCall(method, params)
    .then((result) => {
      postToSkill({ type: 'response', reqId, ok: true, result });
    })
    .catch((err) => {
      postToSkill({
        type: 'response',
        reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
});

frameEl.addEventListener('load', () => {
  if (activePkg) {
    showLoading(false);
    fitIframeToViewport();
  }
});

sourceBtn.addEventListener('click', () => {
  if (!activeSkillId) return;
  const bridge = getAndroidBridge();
  if (bridge) {
    bridge.openSourceUrl(activeSkillId);
  } else if (activePkg?.manifest?.sourceUrl) {
    window.open(activePkg.manifest.sourceUrl, '_blank', 'noopener,noreferrer');
  }
});

closeBtn.addEventListener('click', () => {
  closeHostWindow('button');
});

errorRetryBtn.addEventListener('click', () => {
  const retryId =
    activeSkillId || urlParams.get('skillId') || urlParams.get('skill') || urlParams.get('id') || '';
  loadSkill(retryId);
});

window.addEventListener('keydown', (ev: KeyboardEvent) => {
  if (ev.key === 'Escape' && (activeInteractiveMode || activeStageOverlayMode || stageAcquired)) {
    ev.preventDefault();
    closeHostWindow('escape');
  }
});

window.addEventListener('resize', () => fitIframeToViewport());
window.addEventListener('orientationchange', () => {
  window.setTimeout(fitIframeToViewport, 80);
});
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => fitIframeToViewport());
  ro.observe(stageEl);
}

window.addEventListener('beforeunload', () => {
  releaseActiveRuntimeResources('window_closed');
});
window.addEventListener('pagehide', () => {
  releaseActiveRuntimeResources('page_hidden');
});

function init(): void {
  refreshPetMeta();
  updateHostChrome();
  const initialId = urlParams.get('skillId') || urlParams.get('skill') || urlParams.get('id') || '';
  if (initialId) {
    loadSkill(initialId);
  } else {
    showError(isEnLocale() ? 'Missing skill ID' : '未指定技能 ID');
  }
}

init();
