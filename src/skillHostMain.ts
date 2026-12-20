import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { resolveCatNameTagEntry, type CatNameTagMap } from './catNameTag';
import {
  getSavedVisitNick,
  VISIT_STRANGER_PRESETS,
  type VisitFriendExchangeState,
} from './visit/visitTypes';
import {
  normalizeSkillBubbleAccent,
  SKILL_COOP_LOOPBACK_CHANNEL,
  SKILL_HUD_CHANNEL_NAME,
  type SkillHudBroadcastMessage,
} from './overheadStack';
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

const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const skillHudChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(SKILL_HUD_CHANNEL_NAME) : null;

const coopLoopbackChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(SKILL_COOP_LOOPBACK_CHANNEL) : null;

function broadcastSkillHud(msg: SkillHudBroadcastMessage): void {
  if (skillHudChannel) {
    try {
      skillHudChannel.postMessage(msg);
    } catch {
      // ignore closed channel
    }
    return;
  }
  if (isTauriRuntime) {
    void emitTo('main', 'kuro-skill-hud-msg', msg).catch(() => {});
  }
}

interface SkillWindowSpec {
  width?: number;
  height?: number;
  resizable?: boolean;
  mode?: 'panel' | 'interactive' | string;
}

interface SkillPackage {
  schemaVersion: number;
  id: string;
  code: string;
  version: string;
  apiVersion: number;
  minClientVersion: string;
  manifest: {
    id: string;
    code: string;
    name?: Record<string, string>;
    permissions?: string[];
    sourceUrl?: string;
    window?: SkillWindowSpec;
  };
  bundleHtml: string;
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

interface LoopbackPacket {
  kind: 'plugin' | 'mode-sync' | 'ping';
  fromRole: 'host' | 'guest';
  skillId: string;
  packet?: Record<string, unknown>;
  freeChatUnlocked?: boolean;
}

const STRICT_OFFLINE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";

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

const MAX_PLUGIN_PAYLOAD_BYTES = 4096;
const PLUGIN_RATE_PER_SEC = 20;
const PLUGIN_RATE_BURST = 40;

let lastPetReactAt = 0;
let lastPetSfxAt = 0;
let lastVfxAt = 0;
let lastSocialBubbleAt = 0;
let pluginTokens = PLUGIN_RATE_BURST;
let pluginTokenLastMs = performance.now();

const frameEl = document.getElementById('skill-frame') as HTMLIFrameElement;
const errorEl = document.getElementById('skill-error') as HTMLDivElement;
const errorMsgEl = document.getElementById('skill-error-msg') as HTMLParagraphElement;
const devBadgeEl = document.getElementById('sdb-badge') as HTMLSpanElement | null;
const devLabelEl = document.getElementById('sdb-label') as HTMLSpanElement | null;
const devReloadBtn = document.getElementById('sdb-reload') as HTMLButtonElement | null;
const devDualCoopBtn = document.getElementById('sdb-dual-coop') as HTMLButtonElement | null;
const devLoopbackModeBtn = document.getElementById('sdb-loopback-mode') as HTMLButtonElement | null;
const interactiveTitleEl = document.getElementById('sib-title') as HTMLSpanElement | null;
const interactiveReloadBtn = document.getElementById('sib-reload') as HTMLButtonElement | null;
const interactiveStopBtn = document.getElementById('sib-stop') as HTMLButtonElement | null;

const urlParams = new URLSearchParams(window.location.search);
const loopbackRoleParam = urlParams.get('loopbackRole');
const loopbackRole: 'host' | 'guest' | null =
  loopbackRoleParam === 'host' || loopbackRoleParam === 'guest' ? loopbackRoleParam : null;
const currentWindowLabel = loopbackRole === 'guest' ? 'skill-host-peer' : 'skill-host';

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
let loopbackFreeChatUnlocked = false;
let liveVisitRoom: SkillVisitRoomSnapshot | null = null;
let resolvedLocale = 'zh-CN';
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
  locale: 'zh-CN',
};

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

function getLocalizedSkillName(pkg: SkillPackage | null): string {
  if (!pkg) return 'KuroCat Skill';
  const nameMap = pkg.manifest?.name;
  if (nameMap && typeof nameMap === 'object') {
    return (
      nameMap[resolvedLocale] ||
      nameMap['zh-CN'] ||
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

const pendingVisitRoomResolvers: Array<(room: SkillVisitRoomSnapshot | null) => void> = [];

function resolvePendingVisitRoomWaiters(room: SkillVisitRoomSnapshot | null): void {
  if (pendingVisitRoomResolvers.length === 0) return;
  const waiters = pendingVisitRoomResolvers.splice(0, pendingVisitRoomResolvers.length);
  for (const fn of waiters) {
    try {
      fn(room);
    } catch {
      // ignore
    }
  }
}

function requestLiveVisitRoom(timeoutMs = 520): Promise<SkillVisitRoomSnapshot | null> {
  if (loopbackRole) return Promise.resolve(getEffectiveRoom());
  if ((!activePermissions.has('visit.coop') && !activePermissions.has('pet.meta')) || !activeSkillId || (!skillHudChannel && !isTauriRuntime)) {
    return Promise.resolve(liveVisitRoom);
  }
  return new Promise<SkillVisitRoomSnapshot | null>((resolve) => {
    let settled = false;
    const finish = (room: SkillVisitRoomSnapshot | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(room);
    };
    const timer = window.setTimeout(() => {
      const idx = pendingVisitRoomResolvers.indexOf(finish);
      if (idx >= 0) pendingVisitRoomResolvers.splice(idx, 1);
      finish(liveVisitRoom);
    }, timeoutMs);
    pendingVisitRoomResolvers.push(finish);
    broadcastSkillHud({ type: 'visit-state-req', skillId: activeSkillId });
  });
}

function getEffectiveRoom(): SkillVisitRoomSnapshot | null {
  if (loopbackRole) {
    return {
      roomId: `loopback-${activeSkillId || 'dev'}`,
      role: loopbackRole,
      peer:
        loopbackRole === 'host'
          ? { uid: 'DEV-GUEST', nick: '橘猫测试号 (Guest)', breed: 'orange-tabby' }
          : { uid: 'DEV-HOST', nick: '小黑猫房主 (Host)', breed: 'black' },
      freeChatUnlocked: loopbackFreeChatUnlocked,
      anonymous: !loopbackFreeChatUnlocked,
      friendState: loopbackFreeChatUnlocked ? 'friends' : 'none',
      loopback: true,
    };
  }
  return liveVisitRoom;
}

function showError(message: string): void {
  document.body.classList.remove('is-interactive', 'is-stage-overlay');
  frameEl.style.display = 'none';
  errorEl.classList.add('visible');
  errorMsgEl.textContent = message;
}

function clearError(): void {
  errorEl.classList.remove('visible');
  frameEl.style.display = 'block';
}

function updateHostChrome(): void {
  const isDev = activeSkillId.startsWith('dev:');
  const hasCoop = activePermissions.has('visit.coop');
  const title = getLocalizedSkillName(activePkg);

  document.body.classList.toggle('is-interactive', activeInteractiveMode);
  document.body.classList.toggle('is-stage-overlay', activeStageOverlayMode);
  document.body.classList.toggle('show-dev-bar', (isDev || Boolean(loopbackRole)) && !activeStageOverlayMode);

  if (interactiveTitleEl) {
    interactiveTitleEl.textContent = isDev ? `[DEV] ${title}` : title;
  }
  if (interactiveReloadBtn) {
    interactiveReloadBtn.style.display = isDev ? 'inline-block' : 'none';
  }
  if (devBadgeEl) {
    devBadgeEl.textContent = loopbackRole
      ? loopbackRole === 'host'
        ? 'LOOPBACK · HOST'
        : 'LOOPBACK · GUEST'
      : 'DEV';
  }
  if (devLabelEl) {
    devLabelEl.textContent = `${title} (${activeSkillId})`;
  }
  if (devReloadBtn) {
    devReloadBtn.style.display = isDev ? 'inline-block' : 'none';
  }
  if (devDualCoopBtn) {
    devDualCoopBtn.style.display = !loopbackRole && hasCoop ? 'inline-block' : 'none';
  }
  if (devLoopbackModeBtn) {
    devLoopbackModeBtn.style.display = loopbackRole ? 'inline-block' : 'none';
    devLoopbackModeBtn.textContent = loopbackFreeChatUnlocked
      ? '好友模式 (自由通信)'
      : '陌生人模式 (防私聊校验)';
    devLoopbackModeBtn.classList.toggle('active', loopbackFreeChatUnlocked);
  }
}

function releaseActiveRuntimeResources(reason = 'closed'): void {
  if (stageAcquired && activeSkillId) {
    stageAcquired = false;
    broadcastSkillHud({
      type: 'stage-release',
      skillId: activeSkillId,
      payload: { reason },
    });
  }
  if (activePermissions.has('pet.pose') && activeSkillId) {
    broadcastSkillHud({
      type: 'pose-clear',
      skillId: activeSkillId,
      payload: { reason },
    });
    if (activePermissions.has('visit.coop')) {
      broadcastSkillHud({
        type: 'peer-pose-clear',
        skillId: activeSkillId,
        payload: { reason },
      });
    }
  }
  if (rhythmActive && activeSkillId) {
    rhythmActive = false;
    broadcastSkillHud({
      type: 'rhythm-stop',
      skillId: activeSkillId,
      payload: { reason },
    });
  }
  if (activeStageOverlayMode) {
    void invoke('skill_stage_set_click_through', { ignore: false }).catch(() => {});
  }
  if (overlayPropActive) {
    overlayPropActive = false;
    void invoke('skill_overlay_clear_prop').catch(() => {});
  }
  if (coopSessionActive && activeSkillId) {
    coopSessionActive = false;
    sendPluginPacket({ t: 'v_plugin_exit', pluginId: activeSkillId, reason });
  }
}

async function stopInteractiveSkill(reason = 'escape'): Promise<void> {
  releaseActiveRuntimeResources(reason);
  await invoke('skills_close_window', { label: currentWindowLabel }).catch(() => {});
}

function sendPluginPacket(packet: Record<string, unknown>): void {
  if (!activeSkillId) return;
  if (loopbackRole) {
    coopLoopbackChannel?.postMessage({
      kind: 'plugin',
      fromRole: loopbackRole,
      skillId: activeSkillId,
      packet,
    } satisfies LoopbackPacket);
    return;
  }
  broadcastSkillHud({
    type: 'visit-plugin-send',
    skillId: activeSkillId,
    payload: packet,
  });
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
  const prelude = `${cspTag}\n${buildInjectedBridgeScript(nonce)}`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${prelude}`);
  }
  return `<!doctype html><html><head>${prelude}</head><body>${rawHtml}</body></html>`;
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

async function rasterizeCustomPropRgba(
  dataUrl: string,
  maxSide = 96,
): Promise<{ base64: string; width: number; height: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码自定义光标贴图'));
    el.src = dataUrl;
  });
  const natW = Math.max(1, img.naturalWidth || maxSide);
  const natH = Math.max(1, img.naturalHeight || maxSide);
  const ratio = Math.min(1, maxSide / Math.max(natW, natH));
  const w = Math.max(8, Math.min(128, Math.round(natW * ratio)));
  const h = Math.max(8, Math.min(128, Math.round(natH * ratio)));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('无法创建贴图光栅画布');
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < rgba.length; i += chunk) {
    bin += String.fromCharCode(...rgba.subarray(i, Math.min(i + chunk, rgba.length)));
  }
  return { base64: btoa(bin), width: w, height: h };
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

async function refreshPetMeta(): Promise<void> {
  try {
    const [settings, loc] = await Promise.all([
      invoke<Record<string, unknown>>('get_settings').catch(() => null),
      invoke<string>('get_resolved_locale').catch(() => 'zh-CN'),
    ]);
    if (typeof loc === 'string' && loc) {
      resolvedLocale = loc;
    }
    if (settings && typeof settings === 'object') {
      const curBreedId = String(settings.catBreed || 'black');
      const collarTag =
        resolveCatNameTagEntry(curBreedId, settings.catNameTags as CatNameTagMap | undefined).name?.trim() || '';
      const resolvedName = getSavedVisitNick(collarTag) || collarTag || '小黑猫';
      currentPetMeta = {
        breed: curBreedId,
        name: resolvedName,
        renderMode: String(settings.renderMode || '3d'),
        locale: resolvedLocale,
        ...(currentPetMeta.avatarDataUrl ? { avatarDataUrl: currentPetMeta.avatarDataUrl } : {}),
        ...(currentPetMeta.pawDataUrl ? { pawDataUrl: currentPetMeta.pawDataUrl } : {}),
      };
    }
  } catch {
    // ignore
  }
}

async function handleBridgeCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'ready':
      await refreshPetMeta();
      if ((activePermissions.has('visit.coop') || activePermissions.has('pet.meta')) && !loopbackRole && activeSkillId) {
        await requestLiveVisitRoom(520);
      }
      return {
        apiVersion: 3,
        locale: resolvedLocale,
        mode: activeStageOverlayMode ? 'stage-overlay' : activeInteractiveMode ? 'interactive' : 'panel',
        loopbackRole,
        skill: activePkg
          ? {
              id: activePkg.id,
              code: activePkg.code,
              version: activePkg.version,
              permissions: Array.from(activePermissions),
            }
          : null,
        petMeta: currentPetMeta,
        room: activePermissions.has('visit.coop') ? getEffectiveRoom() : null,
      };

    case 'pet.getMeta':
      requirePerm('pet.meta');
      await refreshPetMeta();
      return currentPetMeta;

    case 'pet.getMemory':
      requirePerm('pet.memory');
      return invoke('companion_get_snapshot', { catId: null });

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
      broadcastSkillHud({
        type: 'pet-react',
        skillId: activeSkillId,
        payload: { action, durationMs },
      });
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
      broadcastSkillHud({
        type: 'pet-sfx',
        skillId: activeSkillId,
        payload: { sound },
      });
      return { ok: true };
    }

    case 'pet.captureSnapshot': {
      requirePerm('pet.snapshot');
      const pose = typeof params.pose === 'string' ? params.pose : 'exhausted';
      const width = typeof params.width === 'number' ? params.width : 960;
      const height = typeof params.height === 'number' ? params.height : 640;
      return invoke<CatSnapshotReply>('skill_request_cat_snapshot', { pose, width, height });
    }

    case 'stage.acquire': {
      requirePerm('pet.stage');
      if (!activeSkillId) throw new Error('No active skill');
      stageAcquired = true;
      const restoreOnRelease = params.restoreOnRelease !== false;
      const hidePeripherals = Boolean(params.hidePeripherals);
      broadcastSkillHud({
        type: 'stage-acquire',
        skillId: activeSkillId,
        payload: {
          title: getLocalizedSkillName(activePkg),
          restoreOnRelease,
          hidePeripherals,
        },
      });
      return { ok: true };
    }

    case 'stage.release': {
      requirePerm('pet.stage');
      if (!activeSkillId) return { ok: true };
      stageAcquired = false;
      broadcastSkillHud({
        type: 'stage-release',
        skillId: activeSkillId,
        payload: { reason: 'skill_release' },
      });
      if (activePermissions.has('pet.pose')) {
        broadcastSkillHud({
          type: 'pose-clear',
          skillId: activeSkillId,
          payload: { reason: 'stage_release' },
        });
      }
      if (overlayPropActive) {
        overlayPropActive = false;
        await invoke('skill_overlay_clear_prop').catch(() => {});
      }
      return { ok: true };
    }

    case 'stage.getScreenState': {
      requirePerm('pet.stage');
      return invoke('skill_stage_get_screen_state');
    }

    case 'stage.moveTo': {
      requirePerm('pet.stage');
      if (!stageAcquired) {
        throw new Error('Stage not acquired. Call KuroSkill.stage.acquire() first.');
      }
      const x = Math.round(finiteOr(params.x, 0));
      const y = Math.round(finiteOr(params.y, 0));
      await invoke('skill_stage_move_window', { x, y });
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
      await invoke('skill_stage_set_overlay_bounds', { x, y, width, height });
      return { ok: true };
    }

    case 'stage.setClickThrough': {
      requirePerm('pet.stage');
      if (!activeStageOverlayMode) {
        throw new Error('stage.setClickThrough is only available in window.mode="stage-overlay".');
      }
      await invoke('skill_stage_set_click_through', { ignore: Boolean(params.ignore) });
      return { ok: true };
    }

    case 'pet.setLookAt': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const nx = clamp(finiteOr(params.nx, 0), -1, 1);
      const ny = clamp(finiteOr(params.ny, 0), -1, 1);
      broadcastSkillHud({
        type: 'pose-lookat',
        skillId: activeSkillId,
        payload: { nx, ny },
      });
      return { ok: true };
    }

    case 'pet.setFacing': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const dir = finiteOr(params.dir, 1) < 0 ? -1 : 1;
      broadcastSkillHud({
        type: 'pose-facing',
        skillId: activeSkillId,
        payload: { dir },
      });
      return { ok: true };
    }

    case 'pet.setPose': {
      requirePerm('pet.pose');
      if (!activeSkillId) throw new Error('No active skill');
      const channels = sanitizePoseChannels(params.channels);
      broadcastSkillHud({
        type: 'pose-set',
        skillId: activeSkillId,
        payload: { channels },
      });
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
      broadcastSkillHud({
        type: 'pose-motion',
        skillId: activeSkillId,
        payload: { preset, facing, progress, velX, velY, gazeX, gazeYUp, intensity },
      });
      return { ok: true };
    }

    case 'pet.clearPose': {
      requirePerm('pet.pose');
      if (!activeSkillId) return { ok: true };
      broadcastSkillHud({
        type: 'pose-clear',
        skillId: activeSkillId,
        payload: { reason: 'manual' },
      });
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
      const size = style === 'custom'
        ? clamp(rawSize > 4 ? rawSize / 48 : rawSize, 0.4, 2.2)
        : clamp(rawSize > 4 ? rawSize / 24 : rawSize, 0.5, 2.0);
      const physics =
        typeof params.physics === 'string' && (params.physics === 'rope' || params.physics === 'fixed')
          ? params.physics
          : undefined;
      const rod = typeof params.rod === 'boolean' ? params.rod : undefined;
      const rawTether = typeof params.tetherColor === 'string' ? params.tetherColor.trim() : '';
      const tetherColor = /^#[0-9a-fA-F]{6}$/.test(rawTether) ? rawTether : undefined;
      let spriteRgbaBase64: string | undefined;
      let spriteW: number | undefined;
      let spriteH: number | undefined;
      if (style === 'custom') {
        const cleanUrl = sanitizeCustomPropDataUrl(params.imageDataUrl);
        const raster = await rasterizeCustomPropRgba(cleanUrl, 96);
        spriteRgbaBase64 = raster.base64;
        spriteW = raster.width;
        spriteH = raster.height;
      }
      await invoke('skill_overlay_set_prop', {
        style,
        color,
        size,
        physics,
        rod,
        tetherColor,
        spriteRgbaBase64,
        spriteW,
        spriteH,
      });
      overlayPropActive = true;
      return { ok: true };
    }

    case 'overlay.clearCursorProp': {
      requirePerm('pet.overlay');
      overlayPropActive = false;
      await invoke('skill_overlay_clear_prop');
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
      broadcastSkillHud({
        type: 'overlay-vfx',
        skillId: activeSkillId,
        payload: { kind, x, y, color },
      });
      return { ok: true };
    }

    case 'rhythm.start': {
      requirePerm('pet.rhythm');
      if (!activeSkillId) throw new Error('No active skill');
      const lanes = params.lanes === 6 ? 6 : 4;
      const layout =
        lanes === 6
          ? 'sdfjkl'
          : params.layout === 'arrows'
            ? 'arrows'
            : 'dfjk';
      rhythmActive = true;
      broadcastSkillHud({
        type: 'rhythm-start',
        skillId: activeSkillId,
        payload: { lanes, layout },
      });
      return { ok: true, lanes, layout };
    }

    case 'rhythm.stop': {
      requirePerm('pet.rhythm');
      if (!activeSkillId) return { ok: true };
      rhythmActive = false;
      broadcastSkillHud({
        type: 'rhythm-stop',
        skillId: activeSkillId,
        payload: { reason: 'manual' },
      });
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
      const text = typeof params.text === 'string' ? params.text.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      if (presetId) {
        const valid = VISIT_STRANGER_PRESETS.some((p) => p.id === presetId);
        if (!valid) throw new Error(`Unsupported preset bubble id: ${presetId}`);
        lastSocialBubbleAt = now;
        if (!loopbackRole) {
          broadcastSkillHud({
            type: 'visit-social-action',
            skillId: activeSkillId,
            payload: { action: 'send-preset-bubble', presetId },
          });
        }
        return { ok: true };
      }
      if (!text) throw new Error('visit.sendBubble requires presetId or text');
      if (!room.freeChatUnlocked) {
        throw new Error('PLUGIN_STRANGER_TEXT_BLOCKED');
      }
      lastSocialBubbleAt = now;
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'visit-social-action',
          skillId: activeSkillId,
          payload: { action: 'send-bubble', text },
        });
      }
      return { ok: true };
    }

    case 'visit.requestFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'visit-social-action',
          skillId: activeSkillId,
          payload: { action: 'request-friend' },
        });
      }
      return { ok: true };
    }

    case 'visit.acceptFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'visit-social-action',
          skillId: activeSkillId,
          payload: { action: 'accept-friend' },
        });
      }
      return { ok: true };
    }

    case 'visit.declineFriend': {
      requirePerm('visit.coop');
      if (!activeSkillId) throw new Error('No active skill');
      const room = getEffectiveRoom();
      if (!room) throw new Error('NOT_IN_ROOM');
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'visit-social-action',
          skillId: activeSkillId,
          payload: { action: 'decline-friend' },
        });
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
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'peer-pose-set',
          skillId: activeSkillId,
          payload: { channels },
        });
      }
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
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'peer-pose-motion',
          skillId: activeSkillId,
          payload: {
            preset,
            facing: finiteOr(params.facing, 1) < 0 ? -1 : 1,
            progress: clamp(finiteOr(params.progress, 0.5), 0, 1),
            velX: clamp(finiteOr(params.velX, 0), -1, 1),
            velY: clamp(finiteOr(params.velY, 0), -1, 1),
            gazeX: clamp(finiteOr(params.gazeX, 0), -1, 1),
            gazeYUp: clamp(finiteOr(params.gazeYUp, 0), -1, 1),
          },
        });
      }
      return { ok: true };
    }

    case 'visit.clearPeerPose': {
      requirePerm('visit.coop');
      requirePerm('pet.pose');
      if (!activeSkillId) return { ok: true };
      if (!loopbackRole) {
        broadcastSkillHud({
          type: 'peer-pose-clear',
          skillId: activeSkillId,
          payload: { reason: 'manual' },
        });
      }
      return { ok: true };
    }

    case 'visit.getRoom': {
      requirePerm('visit.coop');
      if (!loopbackRole && activeSkillId) {
        return await requestLiveVisitRoom(320);
      }
      return getEffectiveRoom();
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
      const date = typeof params.date === 'string' && params.date ? params.date : null;
      return invoke('activity_get_day', { date });
    }

    case 'activity.getHistory': {
      requirePerm('activity.daily_stats');
      const limit = typeof params.days === 'number' ? params.days : 90;
      return invoke('activity_get_history', { limit });
    }

    case 'activity.getLiveState':
      requirePerm('activity.daily_stats');
      return invoke('activity_get_live_state');

    case 'system.getStatus':
      requirePerm('system.status');
      return invoke('skills_get_system_status');

    case 'reminder.set': {
      requirePerm('pet.reminder');
      if (!activeSkillId) throw new Error('No active skill');
      const rule = params.rule && typeof params.rule === 'object' ? params.rule : params;
      return invoke('skills_reminder_upsert', { id: activeSkillId, rule });
    }

    case 'reminder.list': {
      requirePerm('pet.reminder');
      if (!activeSkillId) return [];
      return invoke('skills_reminder_list', { id: activeSkillId });
    }

    case 'reminder.remove': {
      requirePerm('pet.reminder');
      if (!activeSkillId) return { ok: true };
      const ruleId = typeof params.ruleId === 'string' ? params.ruleId : '';
      await invoke('skills_reminder_remove', { id: activeSkillId, ruleId });
      return { ok: true };
    }

    case 'reminder.clear': {
      requirePerm('pet.reminder');
      if (!activeSkillId) return { ok: true };
      await invoke('skills_reminder_clear', { id: activeSkillId });
      return { ok: true };
    }

    case 'activity.clockOut':
      requirePerm('activity.daily_stats');
      return invoke('activity_clock_out');

    case 'activity.clearClockOut':
      requirePerm('activity.daily_stats');
      return invoke('activity_clear_clock_out');

    case 'activity.getWorkdayConfig':
      requirePerm('activity.daily_stats');
      return invoke('activity_get_workday_config');

    case 'activity.setWorkdayConfig':
      requirePerm('activity.daily_stats');
      return invoke('activity_set_workday_config', { config: params.config });

    case 'storage.get': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      return invoke('skills_storage_get', { id: activeSkillId, key });
    }

    case 'storage.set': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      return invoke('skills_storage_set', { id: activeSkillId, key, value: params.value ?? null });
    }

    case 'storage.remove': {
      requirePerm('storage.local');
      const key = typeof params.key === 'string' ? params.key : '';
      return invoke('skills_storage_set', { id: activeSkillId, key, value: null });
    }

    case 'storage.listKeys': {
      requirePerm('storage.local');
      return invoke('skills_storage_list_keys', { id: activeSkillId });
    }

    case 'file.pickText': {
      requirePerm('file.local');
      const title = typeof params.title === 'string' ? params.title : null;
      const extensions = Array.isArray(params.extensions)
        ? params.extensions.filter((x): x is string => typeof x === 'string')
        : null;
      return invoke('skill_pick_text_file', { title, extensions });
    }

    case 'file.saveText': {
      requirePerm('file.local');
      const title = typeof params.title === 'string' ? params.title : null;
      const defaultName = typeof params.defaultName === 'string' ? params.defaultName : null;
      const extensions = Array.isArray(params.extensions)
        ? params.extensions.filter((x): x is string => typeof x === 'string')
        : null;
      const content = typeof params.content === 'string' ? params.content : '';
      return invoke('skill_save_text_file', { title, defaultName, extensions, content });
    }

    case 'image.savePng': {
      requirePerm('image.export');
      const dataUrl = typeof params.dataUrl === 'string' ? params.dataUrl : '';
      const filename = typeof params.filename === 'string' ? params.filename : 'KuroCat-Report.png';
      const savedPath = await invoke<string>('skill_save_png', { dataUrl, filename });
      return { path: savedPath };
    }

    case 'image.copyPng': {
      requirePerm('image.export');
      const dataUrl = typeof params.dataUrl === 'string' ? params.dataUrl : '';
      await invoke('skill_copy_png', { dataUrl });
      return { ok: true };
    }

    case 'window.openSource':
      await invoke('skills_open_source_url', { id: activeSkillId });
      return { ok: true };

    case 'window.close':
      await stopInteractiveSkill('skill_close');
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
      saveCustomSkillDockSlot({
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
      });
      broadcastSkillHud({ type: 'dock-set', skillId: activeSkillId });
      return { ok: true };
    }

    case 'dock.clear': {
      if (!activeSkillId) return { ok: true };
      removeCustomSkillDockSlot(activeSkillId);
      broadcastSkillHud({ type: 'dock-clear', skillId: activeSkillId });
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
      broadcastSkillHud({
        type: 'bubble-show',
        skillId: activeSkillId,
        payload: { icon, title, sub, actionLabel, accent, ttlMs },
      });
      return { ok: true };
    }

    case 'bubble.dismiss': {
      if (!activeSkillId) return { ok: true };
      broadcastSkillHud({ type: 'bubble-dismiss', skillId: activeSkillId });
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

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== frameEl.contentWindow) return;
  const req = ev.data as HostBridgeRequest | null;
  if (!req || !req.__kuroSkill || req.nonce !== activeNonce) {
    return;
  }
  if (req.type === 'hostEscape') {
    if (activeInteractiveMode || activeStageOverlayMode) {
      void stopInteractiveSkill('escape');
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

window.addEventListener('keydown', (ev: KeyboardEvent) => {
  if (ev.key === 'Escape' && (activeInteractiveMode || activeStageOverlayMode || stageAcquired)) {
    ev.preventDefault();
    void stopInteractiveSkill('escape');
  }
});

window.addEventListener('beforeunload', () => {
  releaseActiveRuntimeResources('window_closed');
});

interactiveStopBtn?.addEventListener('click', () => {
  void stopInteractiveSkill('button');
});

async function reloadDevSkill(): Promise<void> {
  if (!activeSkillId.startsWith('dev:')) return;
  try {
    releaseActiveRuntimeResources('dev_reload');
    const pkg = await invoke<SkillPackage>('skills_reload_dev_package', { id: activeSkillId });
    applyLoadedPackage(pkg);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

devReloadBtn?.addEventListener('click', () => {
  void reloadDevSkill();
});

interactiveReloadBtn?.addEventListener('click', () => {
  void reloadDevSkill();
});

devDualCoopBtn?.addEventListener('click', () => {
  if (!activeSkillId) return;
  void invoke('skills_open_coop_dual_window', { id: activeSkillId }).catch((err) => {
    showError(err instanceof Error ? err.message : String(err));
  });
});

devLoopbackModeBtn?.addEventListener('click', () => {
  if (!loopbackRole) return;
  loopbackFreeChatUnlocked = !loopbackFreeChatUnlocked;
  updateHostChrome();
  const room = getEffectiveRoom();
  postToSkill({ type: 'event', event: 'visit:roomChanged', payload: room });
  coopLoopbackChannel?.postMessage({
    kind: 'mode-sync',
    fromRole: loopbackRole,
    skillId: activeSkillId,
    freeChatUnlocked: loopbackFreeChatUnlocked,
  } satisfies LoopbackPacket);
});

function applyLoadedPackage(pkg: SkillPackage): void {
  activePkg = pkg;
  activeSkillId = pkg.id;
  activePermissions = new Set<string>(
    Array.isArray(pkg.manifest?.permissions) ? pkg.manifest.permissions : [],
  );
  const winMode = pkg.manifest?.window?.mode || urlParams.get('mode') || 'panel';
  activeInteractiveMode = !loopbackRole && winMode === 'interactive';
  activeStageOverlayMode = !loopbackRole && winMode === 'stage-overlay';
  activeNonce = generateNonce();
  clearError();
  updateHostChrome();
  frameEl.srcdoc = injectSandboxPrelude(pkg.bundleHtml, activeNonce);
  if (activePermissions.has('visit.coop') && !loopbackRole) {
    broadcastSkillHud({ type: 'visit-state-req', skillId: activeSkillId });
  }
}

async function loadSkill(skillId: string, onlyIfChanged = false): Promise<void> {
  const cleanId = skillId.trim();
  if (!cleanId) {
    showError('未指定技能 ID');
    return;
  }
  clearError();
  try {
    await refreshPetMeta();
    const pkg = await invoke<SkillPackage>('skills_load_package', { id: cleanId });
    if (
      onlyIfChanged &&
      activePkg &&
      activePkg.id === pkg.id &&
      activePkg.version === pkg.version &&
      activePkg.bundleHtml === pkg.bundleHtml
    ) {
      if (activePermissions.has('visit.coop') && !loopbackRole) {
        broadcastSkillHud({ type: 'visit-state-req', skillId: pkg.id });
      }
      return;
    }
    if (activeSkillId) {
      releaseActiveRuntimeResources('skill_reloaded');
    }
    applyLoadedPackage(pkg);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

function handleSkillHudMessage(msg: SkillHudBroadcastMessage | null | undefined): void {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'dock-action' && msg.skillId === activeSkillId) {
    postToSkill({ type: 'event', event: 'dock-action', payload: msg.payload || {} });
    return;
  }
  if (msg.type === 'stage-force-released' && (!msg.skillId || msg.skillId === activeSkillId)) {
    const reason = typeof msg.payload?.reason === 'string' ? msg.payload.reason : 'force_released';
    stageAcquired = false;
    rhythmActive = false;
    if (overlayPropActive) {
      overlayPropActive = false;
      void invoke('skill_overlay_clear_prop').catch(() => {});
    }
    if (activePermissions.has('pet.stage')) {
      postToSkill({ type: 'event', event: 'stageReleased', payload: msg.payload || {} });
    }
    if (activeInteractiveMode || activeStageOverlayMode) {
      void stopInteractiveSkill(reason);
    }
    return;
  }
  if (msg.type === 'rhythm-lane' && activePermissions.has('pet.rhythm')) {
    if (!msg.skillId || msg.skillId === activeSkillId) {
      postToSkill({ type: 'event', event: 'rhythm:lane', payload: msg.payload || {} });
    }
    return;
  }
  if (msg.type === 'pet-event' && activePermissions.has('pet.events')) {
    const eventName = typeof msg.payload?.event === 'string' ? msg.payload.event : '';
    if (eventName) {
      postToSkill({ type: 'event', event: eventName, payload: msg.payload?.data ?? {} });
    }
    return;
  }
  if (msg.type === 'visit-state-push' && !loopbackRole && (activePermissions.has('visit.coop') || activePermissions.has('pet.meta'))) {
    if (msg.skillId && activeSkillId && msg.skillId !== activeSkillId) return;
    const selfMeta = msg.payload?.selfMeta as
      | { name?: unknown; breed?: unknown; avatarDataUrl?: unknown; pawDataUrl?: unknown }
      | undefined;
    let petMetaChanged = false;
    if (selfMeta && typeof selfMeta === 'object') {
      if (typeof selfMeta.name === 'string' && selfMeta.name.trim() && selfMeta.name.trim() !== currentPetMeta.name) {
        currentPetMeta.name = selfMeta.name.trim();
        petMetaChanged = true;
      }
      if (typeof selfMeta.breed === 'string' && selfMeta.breed.trim() && selfMeta.breed.trim() !== currentPetMeta.breed) {
        currentPetMeta.breed = selfMeta.breed.trim();
        petMetaChanged = true;
      }
      if (
        typeof selfMeta.avatarDataUrl === 'string' &&
        selfMeta.avatarDataUrl.startsWith('data:image/') &&
        selfMeta.avatarDataUrl !== currentPetMeta.avatarDataUrl
      ) {
        currentPetMeta.avatarDataUrl = selfMeta.avatarDataUrl;
        petMetaChanged = true;
      }
      const nextPawUrl =
        typeof selfMeta.pawDataUrl === 'string' && selfMeta.pawDataUrl.startsWith('data:image/')
          ? selfMeta.pawDataUrl
          : undefined;
      if (nextPawUrl !== currentPetMeta.pawDataUrl) {
        currentPetMeta.pawDataUrl = nextPawUrl;
        petMetaChanged = true;
      }
    }
    liveVisitRoom = activePermissions.has('visit.coop')
      ? ((msg.payload?.room as SkillVisitRoomSnapshot | null | undefined) ?? null)
      : null;
    if (!liveVisitRoom) {
      coopSessionActive = false;
    }
    resolvePendingVisitRoomWaiters(liveVisitRoom);
    if (petMetaChanged && activePermissions.has('pet.meta')) {
      postToSkill({ type: 'event', event: 'pet-changed', payload: currentPetMeta });
    }
    if (activePermissions.has('visit.coop')) {
      postToSkill({ type: 'event', event: 'visit:roomChanged', payload: liveVisitRoom });
    }
    return;
  }
  if (msg.type === 'visit-plugin-recv' && !loopbackRole && activePermissions.has('visit.coop')) {
    if (msg.payload && typeof msg.payload === 'object') {
      dispatchIncomingPluginPacket(msg.payload);
    }
    return;
  }
  if (msg.type === 'visit-plugin-error' && !loopbackRole && activePermissions.has('visit.coop')) {
    if (!msg.skillId || msg.skillId === activeSkillId) {
      postToSkill({ type: 'event', event: 'visit:error', payload: msg.payload || {} });
    }
  }
}

async function init(): Promise<void> {
  // Attach BroadcastChannel (or Tauri event fallback on Safari 13-15.3 / WebKitGTK 2.28)
  // BEFORE loading the skill so initial `visit-state-push` replies from the main window are never dropped.
  if (skillHudChannel) {
    skillHudChannel.onmessage = (ev: MessageEvent<SkillHudBroadcastMessage>) => {
      handleSkillHudMessage(ev.data);
    };
  } else if (isTauriRuntime) {
    await listen<SkillHudBroadcastMessage>(
      'kuro-skill-hud-msg',
      (ev) => {
        handleSkillHudMessage(ev.payload);
      },
      { target: currentWindowLabel },
    );
  }

  if (coopLoopbackChannel && loopbackRole) {
    coopLoopbackChannel.onmessage = (ev: MessageEvent<LoopbackPacket>) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.fromRole === loopbackRole) return;
      if (msg.skillId !== activeSkillId) return;
      if (msg.kind === 'mode-sync' && typeof msg.freeChatUnlocked === 'boolean') {
        loopbackFreeChatUnlocked = msg.freeChatUnlocked;
        updateHostChrome();
        postToSkill({ type: 'event', event: 'visit:roomChanged', payload: getEffectiveRoom() });
        return;
      }
      if (msg.kind === 'plugin' && msg.packet) {
        dispatchIncomingPluginPacket(msg.packet);
      }
    };
  }

  const initialId = urlParams.get('skill') || '';
  await loadSkill(initialId);

  await listen<string>(
    'kuro-skill-select',
    (ev) => {
      if (typeof ev.payload === 'string' && ev.payload) {
        const sameSkill = ev.payload === activeSkillId;
        void loadSkill(ev.payload, sameSkill);
      }
    },
    { target: currentWindowLabel },
  );

  await listen<Array<{ id?: string; version?: string }>>('kuro-skills-updated', (ev) => {
    if (!activeSkillId || !Array.isArray(ev.payload)) return;
    const hit = ev.payload.find((s) => s?.id === activeSkillId);
    if (hit) {
      void loadSkill(activeSkillId, true);
    }
  });

  await listen<unknown>(
    'kuro-activity-tick',
    (ev) => {
      if (activePermissions.has('activity.daily_stats')) {
        postToSkill({ type: 'event', event: 'activity-tick', payload: ev.payload });
      }
    },
    { target: currentWindowLabel },
  );

  let petChangeTimer: number | null = null;
  const notifyPetChanged = () => {
    if (!activePermissions.has('pet.snapshot') && !activePermissions.has('pet.meta')) return;
    if (petChangeTimer !== null) window.clearTimeout(petChangeTimer);
    petChangeTimer = window.setTimeout(() => {
      petChangeTimer = null;
      void refreshPetMeta().then(async () => {
        if (!loopbackRole && activeSkillId) {
          await requestLiveVisitRoom(420);
        }
        postToSkill({ type: 'event', event: 'pet-changed', payload: currentPetMeta });
      });
    }, 320);
  };

  await listen('kuro-settings', notifyPetChanged);
  await listen('kuro-wardrobe', notifyPetChanged);
}

void init();
