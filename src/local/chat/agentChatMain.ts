import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { parseMarkdown, renderMarkdown } from './markdown.ts';
import { FollowController, FrameCoalescer } from './scrollFollow.ts';
import {
  ChatModel, FILE_LIMIT, IMAGE_LIMITS, INLINE_FILE_BYTES, attachmentFromDataUrl, chatCopy, formatBytes,
  imageRejection, isBinaryFile, shortCwd, statusLabel,
  type ChatEvent, type ChatWindowConfig, type ConnState, type FileDescriptor,
  type HermesChatState, type HermesModeChoice, type HermesModelChoice, type HermesSessionControls,
  type IdentityView, type ImageAttachment, type OrcaBot, type PendingAttachment, type StoredAttachment, type StoredMessage,
} from './types.ts';
import { assistantTaskStatus, escapeAction, hasVisibleMessageContent, isActiveConn, isInitialSessionAssignment, isLocalBusy, latestUserText, sameMessages, shouldAcceptSnapshot, shouldPollExternalWorking, targetKey, usagePercent } from './chatTarget.ts';
import './agentChat.css';

type ChatResizeDirection = 'North' | 'South' | 'East' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';

const MAX_SIDE = 1600;
const FLASH_MS = 4000;
const ARM_MS = 3000;
const AUTO_MAX_HEIGHT = 520;
const COMPACT_HEIGHT = 132;
const POPOVER_HEIGHT = 340;
const DRAWER_MAX = 360;

let copy = chatCopy(navigator.language || 'zh-CN');
const model = new ChatModel();
const emptyControls = (): HermesSessionControls => ({ currentModelId: '', availableModels: [], currentModeId: '', availableModes: [], configOptions: [], source: 'cached' });
const view = {
  backend: 'hermes' as 'hermes' | 'orca',
  generation: 0,
  revision: 0,
  conn: 'connecting' as ConnState,
  identity: { botName: '', cwd: '', profile: '' } as IdentityView,
  bots: [] as OrcaBot[],
  chats: [] as HermesChatState['chats'],
  selectedBotId: null as string | null,
  selectedSessionId: null as string | null,
  canCancel: false,
  notice: null as HermesChatState['notice'],
  general: true,
  hotkey: '',
  hideOnBlur: true,
  supported: true,
  controls: emptyControls(),
  window: { width: 408, heightMode: 'auto', height: null } as ChatWindowConfig,
  recentModels: [] as string[],
  recentCwds: [] as string[],
  recentSessions: [] as HermesChatState['recentSessions'],
  pending: [] as PendingAttachment[],
  armed: false,
  armTimer: 0,
  flashTimer: 0,
  hideSuppressedUntil: 0,
  nativePickerOpen: false,
  lastHeight: 0,
  heightQueued: false,
  resizing: false,
  visible: false,
  externalPollTimer: 0,
  externalPollInFlight: false,
  externalPollFailures: 0,
  followResetPending: false,
  hideArmed: false,
  hideArmTimer: 0,
  switching: '' as '' | 'model' | 'mode' | 'cwd' | 'backend' | 'bot' | 'chat' | 'refresh',
};
const drafts = new Map<string, { text: string; pending: PendingAttachment[] }>();
const submittedDrafts = new Map<string, { text: string; pending: PendingAttachment[] }>();
const imageCache = new Map<string, ImageAttachment>();
const imageLoads = new Map<string, Promise<ImageAttachment>>();
const follow = new FollowController();
const streamCoalescer = new FrameCoalescer();
const openThoughts = new Set<string>();
let popover: HTMLElement | null = null;
let popoverTrigger: HTMLButtonElement | null = null;
let popoverExpanded = false;
let popoverFrame = 0;
let activeResizeFinish: (() => void) | null = null;

function must<T extends Element>(selector: string): T { return document.querySelector(selector) as T; }
const root = must<HTMLElement>('#agent-chat-root');
const card = must<HTMLElement>('.kc-card');
const header = must<HTMLElement>('.kc-header');
const statusNode = must<HTMLElement>('.kc-status-label');
const backendButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.kc-backend-option'));
const hermesTarget = must<HTMLElement>('.kc-hermes-target');
const recentSessionButton = must<HTMLButtonElement>('.kc-recent-session');
const hermesRefreshButton = must<HTMLButtonElement>('.kc-hermes-refresh');
const orcaRefreshButton = must<HTMLButtonElement>('.kc-orca-refresh');
const orcaTargets = must<HTMLElement>('.kc-orca-targets');
const botSelect = must<HTMLButtonElement>('.kc-bot-select');
const chatSelect = must<HTMLButtonElement>('.kc-chat-select');
const openOrcaButton = must<HTMLButtonElement>('.kc-open-orca');
const newButton = must<HTMLButtonElement>('.kc-new');
const pinButton = must<HTMLButtonElement>('.kc-pin');
const closeButton = must<HTMLButtonElement>('.kc-close');
const banner = must<HTMLElement>('.kc-banner');
const reconnectButton = must<HTMLButtonElement>('.kc-reconnect');
const drawer = must<HTMLElement>('.kc-drawer');
const scroll = must<HTMLElement>('.kc-scroll');
const permissionNode = must<HTMLElement>('.kc-permission');
const flashNode = must<HTMLElement>('.kc-flash');
const flashText = must<HTMLElement>('.kc-flash-text');
const newContentButton = must<HTMLButtonElement>('.kc-new-content');
const pathPopover = must<HTMLElement>('.kc-path-popover');
const pathValue = must<HTMLElement>('.kc-path-value');
const lightbox = must<HTMLElement>('.kc-lightbox');
const lightboxImage = must<HTMLImageElement>('.kc-lightbox-image');
const lightboxCaption = must<HTMLElement>('.kc-lightbox-caption');
const attachments = must<HTMLElement>('.kc-attachments');
const attachButton = must<HTMLButtonElement>('.kc-attach');
const modeButton = must<HTMLButtonElement>('.kc-mode');
const cwdButton = must<HTMLButtonElement>('.kc-cwd');
const modelButton = must<HTMLButtonElement>('.kc-model');
const input = must<HTMLTextAreaElement>('.kc-input');
const sendButton = must<HTMLButtonElement>('.kc-send');

function el(tag: string, className: string, text = ''): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function isBusy(): boolean { return model.busy || ['busy', 'working', 'waiting'].includes(view.conn); }
function isLocallyBusy(): boolean { return isLocalBusy(view.backend, isBusy(), view.canCancel); }
function currentModel(): HermesModelChoice | null { return view.controls.availableModels.find((item) => item.id === view.controls.currentModelId) ?? null; }
function currentMode(): HermesModeChoice | null { return view.controls.availableModes.find((item) => item.id === view.controls.currentModeId) ?? null; }

function shrink(attachment: ImageAttachment): Promise<ImageAttachment> {
  return new Promise((resolve) => {
    if (attachment.mimeType === 'image/gif') { resolve(attachment); return; }
    const image = new Image();
    image.onload = () => {
      const longest = Math.max(image.width, image.height);
      const originalBytes = Math.floor(attachment.data.length * 0.75);
      const sized = { ...attachment, width: image.width, height: image.height };
      if (!image.width || !image.height || (longest <= MAX_SIDE && originalBytes <= IMAGE_LIMITS.maxBytes)) { resolve(sized); return; }
      const ratio = longest > MAX_SIDE ? MAX_SIDE / longest : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * ratio));
      canvas.height = Math.max(1, Math.round(image.height * ratio));
      const context = canvas.getContext('2d');
      if (!context) { resolve(sized); return; }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const outMime = attachment.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
      const candidate = attachmentFromDataUrl(canvas.toDataURL(outMime, 0.88));
      if (candidate && (candidate.data.length < attachment.data.length || originalBytes > IMAGE_LIMITS.maxBytes)) {
        resolve({ ...sized, ...candidate, size: Math.floor(candidate.data.length * 0.75) });
      } else resolve(sized);
    };
    image.onerror = () => resolve(attachment);
    image.src = `data:${attachment.mimeType};base64,${attachment.data}`;
  });
}

function measureHeight(): number {
  let fixed = 0;
  for (const block of Array.from(card.children)) {
    if (block !== drawer && !block.classList.contains('kc-drag-overlay') && !block.classList.contains('kc-resize')) fixed += block.getBoundingClientRect().height;
  }
  const room = Math.max(60, Math.min(DRAWER_MAX, AUTO_MAX_HEIGHT - fixed));
  scroll.style.maxHeight = `${room}px`;
  const conversation = drawer.classList.contains('is-open') ? Math.min(scroll.scrollHeight + 1, room) : 0;
  return Math.min(AUTO_MAX_HEIGHT, Math.max(COMPACT_HEIGHT, Math.ceil(fixed + conversation)));
}

function scheduleHeight(): void {
  if (view.heightQueued || view.window.heightMode !== 'auto' || view.resizing || popoverExpanded) return;
  view.heightQueued = true;
  window.requestAnimationFrame(() => {
    view.heightQueued = false;
    if (view.window.heightMode !== 'auto' || view.resizing || popoverExpanded) return;
    const height = measureHeight();
    if (Math.abs(height - view.lastHeight) >= 1) {
      view.lastHeight = height;
      void invoke('local_chat_resize', { height }).catch(() => {});
    }
    positionPopover();
  });
}

function hideFlash(): void {
  window.clearTimeout(view.flashTimer);
  flashNode.classList.add('is-hidden');
  scheduleHeight();
}

function flash(text: string): void {
  flashText.textContent = text;
  flashNode.classList.remove('is-hidden');
  window.clearTimeout(view.flashTimer);
  view.flashTimer = window.setTimeout(hideFlash, FLASH_MS);
  scheduleHeight();
}

function renderPinState(): void {
  const pinned = !view.hideOnBlur;
  root.dataset.pinned = String(pinned);
  pinButton.classList.toggle('is-pinned', pinned);
  pinButton.setAttribute('aria-pressed', String(pinned));
  const label = pinned ? copy.unpin : copy.pin;
  pinButton.title = label;
  pinButton.setAttribute('aria-label', label);
}

function updateCwdWidth(): void {
  const width = window.innerWidth;
  root.style.setProperty('--cwd-width', width <= 340 ? '72px' : width <= 450 ? '96px' : '120px');
}

function selectedBot(): OrcaBot | null { return view.bots.find((bot) => bot.id === view.selectedBotId) ?? null; }

function setTargetSummary(button: HTMLButtonElement, label: string, meta: string, paused = false, running = true): void {
  const labelNode = button.querySelector<HTMLElement>('.kc-target-label');
  const metaNode = button.querySelector<HTMLElement>('.kc-target-meta');
  const dot = button.querySelector<HTMLElement>('.kc-run-dot');
  if (labelNode) labelNode.textContent = label;
  if (metaNode) metaNode.textContent = paused ? copy.paused : meta;
  dot?.classList.toggle('is-paused', paused);
  dot?.classList.toggle('is-idle', !running && !paused);
  button.title = paused ? `${label} · ${copy.paused}` : meta ? `${label} · ${meta}` : label;
  button.setAttribute('aria-label', button.title);
}

function renderTargetSummary(): void {
  const bot = selectedBot();
  const chat = view.chats.find((item) => item.id === view.selectedSessionId) ?? null;
  const recent = view.recentSessions.find((item) => item.current) ?? view.recentSessions[0] ?? null;
  setTargetSummary(botSelect, bot?.name ?? copy.noBots, bot?.agent ?? copy.selectBot, Boolean(bot?.paused), Boolean(chat?.lastTurnState === 'working'));
  setTargetSummary(chatSelect, chat?.title ?? copy.noChats, chat?.lastTurnState === 'working' ? copy.states.working : copy.selectChat, false, chat?.lastTurnState === 'working');
  setTargetSummary(recentSessionButton, recent?.title ?? copy.newChat, recent?.current ? copy.currentSession : copy.archivedSession, false, Boolean(recent?.current));
}

function updateComposer(): void {
  const busy = isBusy();
  const localBusy = isLocallyBusy();
  const switching = view.switching !== '';
  const orca = view.backend === 'orca';
  const canStop = busy && (!orca || view.canCancel);
  sendButton.classList.toggle('is-stop', canStop);
  sendButton.textContent = canStop ? '■' : '↑';
  sendButton.title = canStop ? copy.stop : (busy ? copy.externalBusy : copy.send);
  sendButton.setAttribute('aria-label', sendButton.title);
  const hasContent = input.value.trim().length > 0 || view.pending.length > 0;
  const noTarget = orca && (!view.selectedSessionId || selectedBot()?.paused);
  sendButton.disabled = busy ? !canStop : (!hasContent || !view.supported || Boolean(noTarget));
  attachButton.disabled = busy || !view.supported;
  for (const remove of attachments.querySelectorAll<HTMLButtonElement>('.kc-remove')) remove.disabled = busy;
  for (const button of backendButtons) {
    button.disabled = localBusy || switching || !view.supported;
    button.setAttribute('aria-pressed', String(button.dataset.backend === view.backend));
    button.classList.toggle('is-active', button.dataset.backend === view.backend);
  }
  botSelect.disabled = localBusy || switching || !view.supported;
  chatSelect.disabled = localBusy || switching || !view.supported || !view.selectedSessionId;
  recentSessionButton.disabled = localBusy || switching || !view.supported || !view.recentSessions.length;
  openOrcaButton.disabled = !view.selectedSessionId;
  newButton.disabled = switching || (!orca && busy);
  newButton.hidden = orca;
  newButton.textContent = view.armed ? copy.confirmClear : copy.newChat;
  newButton.title = copy.newChat;
  newButton.classList.toggle('is-armed', !orca && view.armed);
  orcaTargets.hidden = !orca;
  hermesTarget.hidden = orca;
  orcaRefreshButton.disabled = switching;
  hermesRefreshButton.disabled = switching || busy;
  root.dataset.backend = view.backend;
  renderTargetSummary();
  for (const button of [modelButton, modeButton, cwdButton]) button.classList.toggle('is-hidden', orca);
  modelButton.disabled = busy || switching || !view.supported;
  modeButton.disabled = busy || switching || !view.supported || view.controls.source !== 'live';
  cwdButton.disabled = busy || switching || !view.supported;
  const busyTitle = busy ? copy.busySwitch : '';
  modelButton.title = busyTitle || (currentModel() ? `${currentModel()?.provider}: ${view.controls.currentModelId}` : copy.chooseModel);
  modeButton.title = busyTitle || `${copy.approval} · ${copy.sensitiveNote}`;
  cwdButton.title = busyTitle || view.identity.cwd;
  for (const button of [modelButton, modeButton, cwdButton]) button.setAttribute('aria-label', button.title);
  modelButton.setAttribute('aria-busy', String(view.switching === 'model'));
  const name = view.switching === 'model' ? copy.switching : currentModel()?.name ?? copy.modelUnknown;
  must<HTMLElement>('.kc-model-name').textContent = view.controls.source !== 'live' && currentModel() ? `${name} · ${copy.cachedControls}` : name;
  const modeId = view.controls.currentModeId || 'default';
  modeButton.dataset.mode = modeId;
  const modeName = copy.modeNames[modeId] ?? currentMode()?.name ?? modeId;
  must<HTMLElement>('.kc-mode-mark').textContent = modeId === 'accept_edits' ? '✓' : modeId === 'dont_ask' ? '↯' : '';
  if (!busy) {
    const detail = copy.modeDetails[modeId] ?? currentMode()?.description ?? '';
    modeButton.title = `${copy.approval}：${modeName} · ${detail} · ${copy.sensitiveNote}`;
    modeButton.setAttribute('aria-label', modeButton.title);
  }
  must<HTMLElement>('.kc-cwd-label').textContent = shortCwd(view.identity, view.general);
  root.dataset.heightMode = view.window.heightMode;
  if (view.window.heightMode === 'manual') scroll.style.maxHeight = 'none';
  updateCwdWidth();
}

function syncExternalPolling(): void {
  const wanted = shouldPollExternalWorking({ visible: view.visible, backend: view.backend, conn: view.conn, canCancel: view.canCancel });
  if (!wanted) {
    window.clearInterval(view.externalPollTimer);
    view.externalPollTimer = 0;
    return;
  }
  if (view.externalPollTimer) return;
  view.externalPollTimer = window.setInterval(() => { void pollExternalWorking(); }, 3000);
}

async function pollExternalWorking(): Promise<void> {
  if (view.externalPollInFlight || !shouldPollExternalWorking({ visible: view.visible, backend: view.backend, conn: view.conn, canCancel: view.canCancel })) return;
  view.externalPollInFlight = true;
  try {
    applySnapshot(await invoke<HermesChatState>('local_orca_poll'));
    view.externalPollFailures = 0;
  } catch {
    view.externalPollFailures += 1;
    if (view.externalPollFailures >= 3) {
      view.externalPollFailures = 0;
      try { applySnapshot(await invoke<HermesChatState>('local_orca_refresh')); } catch { /* The next visible working cycle can retry. */ }
    }
  } finally {
    view.externalPollInFlight = false;
    syncExternalPolling();
  }
}

function applyState(next: ConnState): void {
  view.conn = next;
  root.dataset.state = next;
  statusNode.textContent = copy.states[next];
  statusNode.title = statusLabel(next, view.identity, copy);
  const notice = view.notice;
  banner.classList.toggle('is-hidden', next !== 'offline' && next !== 'error' && !notice);
  must<HTMLElement>('.kc-banner-text').textContent = notice?.message ?? (view.backend === 'orca' ? copy.orcaOffline : copy.offline);
  reconnectButton.textContent = view.backend === 'orca' ? copy.refreshChats : copy.reconnect;
  reconnectButton.classList.toggle('is-hidden', next !== 'offline' && next !== 'error');
  updateComposer();
  syncExternalPolling();
}

function renderInfo(): void {
  const usage = must<HTMLElement>('.kc-usage');
  const { used, size } = model.info;
  const percent = usagePercent(used, size);
  usage.classList.toggle('is-hidden', percent === null);
  usage.classList.toggle('is-warn', percent !== null && percent >= 80);
  usage.textContent = percent === null ? '' : `${percent}%`;
  usage.title = percent === null || used === null || size === null ? '' : copy.usageTitle(used, size);
}

function copyCode(text: string, button: HTMLButtonElement): void {
  const done = (): void => {
    button.classList.add('is-copied');
    button.textContent = copy.copied;
    window.setTimeout(() => { button.classList.remove('is-copied'); button.textContent = copy.copy; }, 1200);
  };
  const clipboard = navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') clipboard.writeText(text).then(done, () => flash(copy.copyFailed));
  else flash(copy.copyFailed);
}

function latestAssistantId(): string | null {
  for (let index = model.messages.length - 1; index >= 0; index -= 1) {
    if (model.messages[index].role === 'assistant') return model.messages[index].id;
  }
  return null;
}

function renderAssistant(row: HTMLElement, message: StoredMessage): void {
  const live = model.streamingId === message.id;
  if (message.text.trim()) {
    const copyButton = el('button', 'kc-copy-message', copy.copy) as HTMLButtonElement;
    copyButton.type = 'button';
    copyButton.title = copy.copy;
    copyButton.setAttribute('aria-label', copy.copy);
    copyButton.addEventListener('click', () => copyCode(message.text, copyButton));
    row.appendChild(copyButton);
  }
  if (message.thought) {
    const block = el('div', `kc-thought${openThoughts.has(message.id) ? ' is-open' : ''}`);
    const toggle = el('button', 'kc-thought-toggle', `${copy.thought} · ${message.thought.length}`) as HTMLButtonElement;
    toggle.type = 'button';
    toggle.append(el('span', 'kc-thought-caret', '▸'));
    toggle.addEventListener('click', () => {
      if (openThoughts.has(message.id)) openThoughts.delete(message.id); else openThoughts.add(message.id);
      block.classList.toggle('is-open', openThoughts.has(message.id));
      scheduleHeight();
    });
    block.append(toggle, el('div', 'kc-thought-body', message.thought));
    row.appendChild(block);
  }
  const taskStatus = assistantTaskStatus(message, { live, isLatestAssistant: message.id === latestAssistantId(), conn: view.conn, backend: view.backend });
  if (taskStatus) {
    const status = el('div', 'kc-task-status');
    status.dataset.status = taskStatus;
    status.append(el('span', 'kc-task-dot'), el('span', 'kc-task-text', copy.taskStatuses[taskStatus]));
    row.appendChild(status);
  }
  if (message.text || (live && !taskStatus)) {
    const body = el('div', 'kc-body');
    renderMarkdown(body, parseMarkdown(message.text), { caret: live, copyLabel: copy.copy, onCopy: copyCode, onPath: openPathActions });
    row.appendChild(body);
  }
}

function storedAttachmentRow(item: StoredAttachment): HTMLElement {
  if (item.kind === 'image' && item.path) {
    const path = item.path;
    const button = el('button', 'kc-history-thumb', '▧') as HTMLButtonElement;
    button.type = 'button';
    button.title = item.name;
    button.setAttribute('aria-label', item.name);
    button.addEventListener('click', () => { void openLightbox({ mimeType: '', data: '', name: item.name, path }); });
    void loadImage(path).then((image) => {
      const thumb = document.createElement('img');
      thumb.alt = item.name;
      thumb.src = `data:${image.mimeType};base64,${image.data}`;
      button.replaceChildren(thumb);
    }).catch(() => {
      button.textContent = '⚠';
      button.title = `${copy.imageUnavailable} · ${item.name}`;
    });
    return button;
  }
  const row = el('div', 'kc-message-file');
  row.title = item.path || item.name;
  row.append(el('span', '', item.kind === 'image' ? '▧' : `[${item.extension || 'FILE'}]`), el('span', '', `${item.name}${item.size ? ` · ${formatBytes(item.size)}` : ''}`));
  return row;
}

function renderRow(message: StoredMessage): HTMLElement {
  const row = el('div', `kc-msg ${message.role === 'user' ? 'is-user' : 'is-assistant'}`);
  row.dataset.id = message.id;
  if (message.role === 'user') {
    const legacyImages = message.attachments.length ? 0 : message.imageCount;
    const empty = !message.text && legacyImages === 0 && message.attachments.length === 0;
    const bubble = el('div', `kc-msg-user${empty ? ' is-empty' : ''}`, message.text);
    if (legacyImages > 0) bubble.appendChild(el('span', 'kc-image-note', copy.imagePlaceholder(legacyImages)));
    if (message.attachments.length) {
      const list = el('div', 'kc-message-files');
      for (const item of message.attachments) list.appendChild(storedAttachmentRow(item));
      bubble.appendChild(list);
    }
    row.appendChild(bubble);
  } else renderAssistant(row, message);
  return row;
}

function renderNewContent(): void {
  newContentButton.classList.toggle('is-hidden', follow.isFollowing);
  newContentButton.textContent = copy.newContent(follow.unreadCount);
  newContentButton.setAttribute('aria-label', copy.newContent(follow.unreadCount));
}
function scrollToBottom(): void {
  follow.followBottom();
  renderNewContent();
  window.requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
}
function renderPermission(): void {
  must<HTMLElement>('.kc-permission-text').textContent = model.permission ? copy.permissionFor(model.permission.title) : '';
  permissionNode.classList.toggle('is-hidden', model.permission === null);
  const allow = must<HTMLButtonElement>('.kc-permission-allow');
  const deny = must<HTMLButtonElement>('.kc-permission-deny');
  allow.textContent = copy.allow;
  deny.textContent = copy.deny;
  allow.disabled = !model.permission || model.permission.askId === null;
  deny.disabled = !model.permission || model.permission.askId === null;
  scheduleHeight();
}
function renderMessages(): void {
  if (view.followResetPending) follow.followBottom();
  view.followResetPending = false;
  const oldTop = scroll.scrollTop;
  const wasFollowing = follow.isFollowing;
  const latestId = latestAssistantId();
  const visible = model.messages.filter((message) => hasVisibleMessageContent(message, {
    live: model.streamingId === message.id,
    isLatestAssistant: message.id === latestId,
    conn: view.conn,
    backend: view.backend,
  }));
  scroll.replaceChildren(...visible.map(renderRow));
  if (model.lastError) scroll.appendChild(el('p', 'kc-error', model.lastError));
  drawer.classList.toggle('is-open', visible.length > 0 || Boolean(model.lastError));
  renderPermission();
  if (wasFollowing) scrollToBottom();
  else {
    scroll.scrollTop = oldTop;
    renderNewContent();
  }
  scheduleHeight();
}
function renderStreamFrame(): void {
  if (model.streamingId === null) { renderMessages(); return; }
  const message = model.messages.find((candidate) => candidate.id === model.streamingId);
  if (!message) return;
  const oldTop = scroll.scrollTop;
  const wasFollowing = follow.isFollowing;
  const fresh = renderRow(message);
  const existing = scroll.querySelector(`.kc-msg[data-id="${model.streamingId}"]`);
  if (existing) existing.replaceWith(fresh); else scroll.appendChild(fresh);
  if (wasFollowing) scrollToBottom();
  else {
    scroll.scrollTop = oldTop;
    renderNewContent();
  }
  scheduleHeight();
}
function renderStream(): void {
  streamCoalescer.schedule((callback) => window.requestAnimationFrame(callback), renderStreamFrame);
}

function attachmentWarning(item: PendingAttachment): string {
  if (view.backend === 'orca') return copy.pathOnly;
  if (item.kind === 'image') return '';
  const warnings = [];
  if (item.size > INLINE_FILE_BYTES) warnings.push(copy.largeFile);
  if (isBinaryFile(item)) warnings.push(copy.binaryFile);
  return warnings.join(' · ');
}

function renderAttachments(): void {
  attachments.classList.toggle('has-items', view.pending.length > 0);
  attachments.replaceChildren(...view.pending.map((item, index) => {
    const warning = attachmentWarning(item);
    const chip = el('div', `kc-chip${warning ? ' is-large' : ''}`);
    chip.title = item.path || item.name;
    if (item.kind === 'image') {
      const button = el('button', 'kc-thumb-button') as HTMLButtonElement;
      button.type = 'button';
      button.title = item.name;
      const thumb = document.createElement('img');
      thumb.className = 'kc-thumb';
      thumb.alt = item.name;
      thumb.src = `data:${item.mimeType};base64,${item.data}`;
      button.appendChild(thumb);
      button.addEventListener('click', () => { void openLightbox(item); });
      chip.appendChild(button);
    } else chip.appendChild(el('div', 'kc-ext', item.extension || 'FILE'));
    const meta = el('div', 'kc-chip-meta');
    const dimensions = item.kind === 'image' && item.width && item.height ? `${item.width}×${item.height} · ` : '';
    meta.append(el('span', 'kc-chip-name', item.name), el('span', `kc-chip-size${warning ? ' kc-chip-warning' : ''}`, `${dimensions}${formatBytes(item.size)}${warning ? ` · ${warning}` : ''}`));
    const remove = el('button', 'kc-remove', '×') as HTMLButtonElement;
    remove.type = 'button';
    remove.title = `${copy.removeAttachment} ${item.name}`;
    remove.setAttribute('aria-label', remove.title);
    remove.disabled = isBusy();
    remove.addEventListener('click', () => { view.pending.splice(index, 1); renderAttachments(); });
    chip.append(meta, remove);
    return chip;
  }));
  updateComposer();
  scheduleHeight();
}

function autoResizeInput(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(92, Math.max(32, input.scrollHeight))}px`;
  scheduleHeight();
}

function applySnapshot(snapshot: HermesChatState): void {
  if (!shouldAcceptSnapshot(view, snapshot)) return;
  const previousTarget = targetKey(view);
  const nextTarget = targetKey(snapshot);
  let targetChanged = previousTarget !== nextTarget;
  if (targetChanged && isInitialSessionAssignment(view, snapshot, nextTarget)) {
    targetChanged = false;
    const draft = drafts.get(previousTarget);
    if (draft) {
      drafts.set(nextTarget, draft);
      drafts.delete(previousTarget);
    }
    const submitted = submittedDrafts.get(previousTarget);
    if (submitted) {
      submittedDrafts.set(nextTarget, submitted);
      submittedDrafts.delete(previousTarget);
    }
  }
  if (targetChanged) {
    closeLightbox();
    drafts.set(previousTarget, { text: input.value, pending: view.pending.map((item) => ({ ...item })) });
  }
  const messagesChanged = !sameMessages(model.messages, snapshot.messages);
  const streamingChanged = model.streamingId !== (snapshot.streamingId ?? null);
  const activityChanged = isActiveConn(view.conn) !== isActiveConn(snapshot.state);
  if (snapshot.locale) copy = chatCopy(snapshot.locale);
  view.backend = snapshot.backend;
  view.generation = snapshot.generation;
  view.revision = snapshot.revision;
  view.identity = snapshot.identity;
  view.bots = snapshot.bots ?? [];
  view.chats = snapshot.chats ?? [];
  view.selectedBotId = snapshot.selectedBotId ?? null;
  view.selectedSessionId = snapshot.selectedSessionId ?? null;
  view.canCancel = snapshot.canCancel ?? false;
  view.notice = snapshot.notice ?? null;
  view.general = snapshot.general ?? !snapshot.identity.botName;
  view.hotkey = snapshot.hotkey ?? '';
  view.hideOnBlur = snapshot.hideOnBlur;
  view.supported = snapshot.supported;
  view.controls = snapshot.controls ?? emptyControls();
  view.window = snapshot.window ?? { width: 408, heightMode: 'auto', height: null };
  view.recentModels = snapshot.recentModels ?? [];
  view.recentCwds = snapshot.recentCwds ?? [];
  view.recentSessions = snapshot.recentSessions ?? [];
  if (targetChanged) {
    const draft = drafts.get(nextTarget);
    input.value = draft?.text ?? '';
    view.pending = draft?.pending ?? [];
    model.info = { title: null, used: null, size: null };
    autoResizeInput();
  }
  model.load(snapshot.messages, snapshot.streamingId ?? null, snapshot.permission ?? null);
  applyStaticCopy();
  input.disabled = !view.supported;
  if (!view.supported) input.placeholder = copy.unsupported;
  if (targetChanged || messagesChanged || streamingChanged || activityChanged) view.lastHeight = 0;
  renderPinState();
  applyState(snapshot.state);
  view.followResetPending = targetChanged;
  // Polling Replace snapshots must not destroy a text selection or reset scroll without new content.
  if (targetChanged || messagesChanged || streamingChanged || activityChanged) renderMessages();
  else renderPermission();
  if (targetChanged) renderAttachments();
  else updateComposer();
}

function hide(): void {
  view.visible = false;
  view.hideArmed = false;
  if (view.hideArmTimer) window.clearTimeout(view.hideArmTimer);
  syncExternalPolling();
  void invoke('local_chat_hide').catch(() => {});
}
function maybeHideOnBlur(): void {
  const quiet = !isBusy() && input.value.trim().length === 0 && view.pending.length === 0;
  if (view.hideOnBlur && quiet && !view.nativePickerOpen && !popover && Date.now() >= view.hideSuppressedUntil) hide();
}

async function send(): Promise<void> {
  if (isBusy()) {
    if (view.backend !== 'orca' || view.canCancel) void invoke('local_hermes_cancel').catch(() => {});
    return;
  }
  const text = input.value.trim();
  if ((!text && view.pending.length === 0) || !view.supported) return;
  const sentTarget = targetKey(view);
  const draftText = input.value;
  const draftAttachments = view.pending.map((item) => ({ ...item }));
  const images = view.pending.filter((item) => item.kind === 'image').map((item) => ({
    mimeType: item.mimeType, data: item.data, name: item.name, size: item.size, path: item.path, width: item.width, height: item.height,
  }));
  const files = view.pending.filter((item) => item.kind === 'file').map((item) => ({
    name: item.name, extension: item.extension, size: item.size, mimeType: item.mimeType, path: item.path, uri: item.uri,
  }));
  input.value = '';
  view.pending = [];
  autoResizeInput();
  renderAttachments();
  try {
    await invoke('local_hermes_send', { text, images, files });
    submittedDrafts.set(sentTarget, { text: draftText, pending: draftAttachments });
    follow.followBottom();
  } catch (error) {
    input.value = draftText;
    view.pending = draftAttachments;
    autoResizeInput();
    renderAttachments();
    flash(`${copy.failed}：${String(error)}`);
  }
}

async function answerPermission(index: 0 | 1): Promise<void> {
  const askId = model.permission?.askId;
  if (askId === null || askId === undefined) return;
  const allow = must<HTMLButtonElement>('.kc-permission-allow');
  const deny = must<HTMLButtonElement>('.kc-permission-deny');
  allow.disabled = true;
  deny.disabled = true;
  try { await invoke('local_hermes_answer_permission', { askId, index }); }
  catch (error) { flash(`${copy.answerPermissionFailed}：${String(error)}`); }
  finally { renderPermission(); }
}

function closePathActions(): void {
  pathPopover.classList.add('is-hidden');
  scheduleHeight();
}

async function openPathActions(path: string): Promise<void> {
  closePopover();
  try {
    const info = await invoke<{ path: string }>('local_chat_inspect_path', { path });
    pathValue.textContent = info.path;
    pathPopover.dataset.path = info.path;
    pathPopover.classList.remove('is-hidden');
    scheduleHeight();
  } catch (error) {
    flash(`${copy.pathUnavailable}：${String(error)}`);
  }
}

function closeLightbox(): void {
  lightbox.classList.add('is-hidden');
  lightboxImage.removeAttribute('src');
  lightboxCaption.textContent = '';
}

function loadImage(path: string): Promise<ImageAttachment> {
  const cached = imageCache.get(path);
  if (cached) return Promise.resolve(cached);
  const existing = imageLoads.get(path);
  if (existing) return existing;
  const loading = invoke<ImageAttachment>('local_hermes_read_image', { path }).then((image) => {
    imageCache.set(path, image);
    if (imageCache.size > 16) {
      const oldest = imageCache.keys().next().value;
      if (oldest) imageCache.delete(oldest);
    }
    imageLoads.delete(path);
    return image;
  }).catch((error) => {
    imageLoads.delete(path);
    throw error;
  });
  imageLoads.set(path, loading);
  return loading;
}

async function openLightbox(attachment: ImageAttachment): Promise<void> {
  closePopover();
  lightboxImage.removeAttribute('src');
  lightboxCaption.textContent = attachment.name ?? 'image';
  lightbox.classList.remove('is-hidden');
  try {
    const image = attachment.data ? attachment : await loadImage(attachment.path ?? '');
    lightboxImage.src = `data:${image.mimeType};base64,${image.data}`;
    lightboxImage.alt = attachment.name ?? 'image';
  } catch (error) {
    closeLightbox();
    flash(`${copy.imageUnavailable}：${String(error)}`);
  }
}

function recallSubmittedDraft(): void {
  const cached = submittedDrafts.get(targetKey(view));
  if (cached) {
    input.value = cached.text;
    view.pending = cached.pending.map((item) => ({ ...item }));
  } else {
    const latest = latestUserText(model.messages);
    if (latest === null) return;
    input.value = latest;
    view.pending = [];
  }
  autoResizeInput();
  renderAttachments();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function disarm(): void {
  view.armed = false;
  window.clearTimeout(view.armTimer);
  newButton.classList.remove('is-armed');
  newButton.textContent = copy.newChat;
}

async function newSession(): Promise<void> {
  if (view.backend === 'orca') { await refreshOrca(); return; }
  if (model.messages.length === 0) return;
  if (!view.armed) {
    view.armed = true;
    newButton.classList.add('is-armed');
    newButton.textContent = copy.confirmClear;
    view.armTimer = window.setTimeout(disarm, ARM_MS);
    return;
  }
  disarm();
  try {
    applySnapshot(await invoke<HermesChatState>('local_hermes_new_session'));
    window.setTimeout(() => input.focus(), 60);
  } catch (error) { flash(String(error)); }
}

async function selectBackend(backend: 'hermes' | 'orca'): Promise<void> {
  if (view.switching || isLocallyBusy() || backend === view.backend) return;
  closeLightbox();
  closePopover();
  view.switching = 'backend';
  updateComposer();
  try {
    applySnapshot(await invoke<HermesChatState>('local_chat_select_backend', { backend }));
    if (backend === 'hermes') await prepare();
  } catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

async function selectBot(botId: string): Promise<void> {
  if (view.switching || isLocallyBusy() || botId === view.selectedBotId) return;
  closePopover();
  view.switching = 'bot';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_orca_select_bot', { botId })); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

async function selectChat(sessionId: string): Promise<void> {
  if (view.switching || isLocallyBusy() || sessionId === view.selectedSessionId) return;
  closePopover();
  view.switching = 'chat';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_orca_select_chat', { sessionId })); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

async function refreshOrca(): Promise<void> {
  if (view.switching) return;
  view.switching = 'refresh';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_orca_refresh')); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

async function selectRecentSession(sessionId: string): Promise<void> {
  if (view.switching || isLocallyBusy() || sessionId === view.selectedSessionId) { closePopover(); return; }
  closePopover();
  view.switching = 'chat';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_hermes_select_session', { sessionId })); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

type TargetPopoverKind = 'bot' | 'chat' | 'recent';
interface TargetChoice { id: string; name: string; detail: string; current: boolean; paused: boolean; running: boolean; choose: () => void }

function openTargetPopover(kind: TargetPopoverKind): void {
  const trigger = kind === 'bot' ? botSelect : kind === 'chat' ? chatSelect : recentSessionButton;
  if (trigger.disabled) return;
  if (popoverTrigger === trigger) { closePopover(); return; }
  const entries: TargetChoice[] = kind === 'bot'
    ? view.bots.map((bot) => ({ id: bot.id, name: bot.name, detail: `${bot.agent} · ${bot.chatCount} chats`, current: bot.id === view.selectedBotId, paused: bot.paused, running: bot.id === view.selectedBotId && view.chats.some((chat) => chat.lastTurnState === 'working'), choose: () => { void selectBot(bot.id); } }))
    : kind === 'chat'
      ? view.chats.map((chat) => ({ id: chat.id, name: chat.title, detail: chat.lastTurnState === 'working' ? copy.states.working : copy.states.ready, current: chat.id === view.selectedSessionId, paused: false, running: chat.lastTurnState === 'working', choose: () => { void selectChat(chat.id); } }))
      : view.recentSessions.map((session) => ({ id: session.id, name: session.title, detail: `${session.current ? copy.currentSession : copy.archivedSession} · ${new Date(session.updatedAt).toLocaleDateString()}`, current: session.current, paused: false, running: session.current && isBusy(), choose: () => { void selectRecentSession(session.id); } }));
  const panel = el('section', 'kc-popover kc-target-popover');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', kind === 'recent' ? copy.recentSessions : kind === 'bot' ? copy.selectBot : copy.selectChat);
  const search = el('input', 'kc-search') as HTMLInputElement;
  search.type = 'search';
  search.placeholder = copy.searchTargets;
  search.setAttribute('aria-label', copy.searchTargets);
  const caption = el('div', 'kc-popover-current', kind === 'recent' ? copy.recentSessions : kind === 'bot' ? copy.selectBot : copy.selectChat);
  const list = el('div', 'kc-popover-list');
  const renderList = (): void => {
    const query = search.value.trim().toLowerCase();
    const matches = entries.filter((entry) => `${entry.name} ${entry.detail}`.toLowerCase().includes(query));
    if (!matches.length) { list.replaceChildren(el('div', 'kc-empty', kind === 'bot' ? copy.noBots : copy.noChats)); return; }
    list.replaceChildren(...matches.map((entry) => {
      const button = choiceButton(entry.name, entry.detail, entry.current, entry.choose);
      button.classList.toggle('is-paused', entry.paused);
      const mark = button.querySelector<HTMLElement>('.kc-choice-check');
      if (mark) mark.textContent = entry.paused ? 'Ⅱ' : entry.current ? '✓' : entry.running ? '●' : '';
      return button;
    }));
  };
  search.addEventListener('input', renderList);
  renderList();
  panel.append(search, caption, list);
  bindChoiceKeyboard(panel, search);
  mountPopover(panel, trigger);
  window.setTimeout(() => search.focus(), 0);
}

function openBotPopover(): void { openTargetPopover('bot'); }
function openChatPopover(): void { openTargetPopover('chat'); }
function openRecentSessionPopover(): void { openTargetPopover('recent'); }

function addPending(item: PendingAttachment): boolean {
  const images = view.pending.filter((entry) => entry.kind === 'image').length;
  const files = view.pending.length - images;
  if (item.kind === 'image' && images >= IMAGE_LIMITS.maxImages) { flash(copy.imageRejected.count); return false; }
  if (item.kind === 'file' && files >= FILE_LIMIT) { flash(copy.fileCount); return false; }
  if (item.path && view.pending.some((entry) => entry.path === item.path)) { flash(copy.duplicateAttachment); return false; }
  if (item.kind === 'image' && item.size > IMAGE_LIMITS.maxBytes) { flash(copy.imageRejected.size); return false; }
  view.pending.push(item);
  return true;
}

async function addDescriptor(descriptor: FileDescriptor): Promise<void> {
  if ((IMAGE_LIMITS.mimes as readonly string[]).includes(descriptor.mimeType)) {
    const base = await invoke<ImageAttachment>('local_hermes_read_image', { path: descriptor.path });
    const image = await shrink({ ...base, name: descriptor.name, path: descriptor.path, size: Math.floor(base.data.length * 0.75) });
    addPending({ kind: 'image', extension: descriptor.extension, name: descriptor.name, size: Math.floor(image.data.length * 0.75), ...image });
  } else addPending({ kind: 'file', ...descriptor });
}

async function addPaths(paths: string[]): Promise<void> {
  if (!paths.length || isBusy()) return;
  try {
    const descriptors = await invoke<FileDescriptor[]>('local_hermes_describe_files', { paths });
    for (const descriptor of descriptors) await addDescriptor(descriptor);
    renderAttachments();
  } catch (error) {
    const text = String(error);
    flash(/folder dropped|is a directory/i.test(text) ? copy.folderDrop : text);
  }
}

function readPastedImage(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== 'string') return;
    const base = attachmentFromDataUrl(reader.result);
    if (!base) { flash(copy.imageRejected.mime); return; }
    void shrink({ ...base, name: file.name, size: file.size }).then((image) => {
      addPending({ kind: 'image', extension: file.name.split('.').pop() ?? 'png', name: file.name, size: Math.floor(image.data.length * 0.75), ...image });
      renderAttachments();
    });
  };
  reader.readAsDataURL(file);
}

function handlePastedFiles(files: File[]): void {
  let planned = view.pending.filter((item) => item.kind === 'image').length;
  for (const file of files) {
    const rejection = imageRejection(file, planned);
    if (rejection) { flash(copy.imageRejected[rejection]); continue; }
    planned += 1;
    readPastedImage(file);
  }
}

function handleEvent(event: ChatEvent): void {
  if (event.type === 'replace') { applySnapshot(event.snapshot); return; }
  if (event.type === 'notice') {
    view.notice = event.notice;
    applyState(view.conn);
    return;
  }
  if (event.type === 'restoreDraft') {
    const rolledBack = model.rollback(event.rollbackIds ?? []);
    input.value = event.text;
    view.pending = [
      ...event.images.map((image) => ({ ...image, kind: 'image' as const, name: image.name ?? 'image', size: image.size ?? Math.floor(image.data.length * 0.75), extension: (image.name ?? '').split('.').pop() || image.mimeType.split('/')[1] || 'png' })),
      ...event.files.map((file) => ({ ...file, kind: 'file' as const })),
    ];
    autoResizeInput();
    renderAttachments();
    if (rolledBack) renderMessages();
    flash(`${copy.failed}：${event.message}`);
    return;
  }
  const dirty = model.apply(event);
  const wasActive = isActiveConn(view.conn);
  if (event.type === 'turn') follow.followBottom();
  if (dirty === 'stream') follow.onNewContent();
  if (event.type === 'status') applyState(event.state);
  const statusActivityChanged = event.type === 'status' && wasActive !== isActiveConn(view.conn);
  if (event.type === 'done' && (event.stopReason === 'cancelled' || event.stopReason === 'detached')) {
    const message = model.messages.find((candidate) => candidate.id === event.message.id);
    if (message && !message.text) message.text = event.stopReason === 'detached' ? copy.stoppedWaiting : copy.stopped;
  }
  if (dirty === 'messages' || statusActivityChanged) renderMessages();
  else if (dirty === 'stream') renderStream();
  else if (dirty === 'permission') renderPermission();
  else if (dirty === 'info') renderInfo();
  updateComposer();
}

function onPaste(event: ClipboardEvent): void {
  const items = event.clipboardData?.items;
  if (!items) return;
  const images: File[] = [];
  for (const item of Array.from(items)) {
    if (!item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file) images.push(file);
  }
  if (images.length) { event.preventDefault(); handlePastedFiles(images); }
}

function positionPopover(): void {
  if (!popover || !popoverTrigger) return;
  const rect = popoverTrigger.getBoundingClientRect();
  const width = Math.min(popover.classList.contains('kc-model-popover') ? 360 : 304, window.innerWidth - 16);
  const maxHeight = Math.min(popover.classList.contains('kc-model-popover') ? 320 : 280, window.innerHeight - 16);
  popover.style.width = `${Math.max(160, width)}px`;
  popover.style.maxHeight = `${Math.max(112, maxHeight)}px`;
  const left = Math.min(window.innerWidth - popover.offsetWidth - 8, Math.max(8, rect.right - popover.offsetWidth));
  const height = popover.offsetHeight;
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, rect.top - height - 8));
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function queuePopoverPosition(): void {
  if (popoverFrame) return;
  popoverFrame = window.requestAnimationFrame(() => { popoverFrame = 0; positionPopover(); });
}

function closePopover(restoreHeight = true): void {
  if (popover) popover.remove();
  if (popoverTrigger) popoverTrigger.setAttribute('aria-expanded', 'false');
  popover = null;
  popoverTrigger = null;
  if (popoverExpanded) {
    popoverExpanded = false;
    root.classList.remove('is-popover-expanded');
    view.lastHeight = 0;
    if (restoreHeight) scheduleHeight();
  }
}

async function expandForPopover(trigger: HTMLButtonElement): Promise<void> {
  const expandable = trigger === modelButton || trigger === cwdButton || trigger === recentSessionButton || trigger === botSelect || trigger === chatSelect;
  if (view.window.heightMode === 'auto' && window.innerHeight < POPOVER_HEIGHT && expandable) {
    popoverExpanded = true;
    root.classList.add('is-popover-expanded');
    try { await invoke('local_chat_popover_height', { height: POPOVER_HEIGHT }); } catch { /* Chrome stub may not resize. */ }
  }
}

function mountPopover(node: HTMLElement, trigger: HTMLButtonElement): void {
  const needsExpansion = trigger === modelButton || trigger === cwdButton || trigger === recentSessionButton || trigger === botSelect || trigger === chatSelect;
  closePopover(popoverExpanded && !needsExpansion);
  popover = node;
  popoverTrigger = trigger;
  document.body.appendChild(node);
  trigger.setAttribute('aria-expanded', 'true');
  void expandForPopover(trigger).then(positionPopover);
  positionPopover();
}

function choiceButton(name: string, detail: string, current: boolean, onChoose: () => void): HTMLButtonElement {
  const choice = el('button', `kc-choice${current ? ' is-current' : ''}`) as HTMLButtonElement;
  choice.type = 'button';
  const main = el('span', 'kc-choice-main');
  main.append(el('span', 'kc-choice-name', name), el('span', 'kc-choice-detail', detail));
  choice.append(main, el('span', 'kc-choice-check', current ? '✓' : ''));
  choice.title = detail;
  choice.addEventListener('click', onChoose);
  return choice;
}

async function selectModel(modelId: string): Promise<void> {
  if (view.switching || isBusy() || modelId === view.controls.currentModelId) { closePopover(); return; }
  closePopover();
  view.switching = 'model';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_hermes_set_model', { modelId })); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

function bindChoiceKeyboard(panel: HTMLElement, search?: HTMLInputElement): void {
  const target = search ?? panel;
  target.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const choices = Array.from(panel.querySelectorAll<HTMLButtonElement>('.kc-choice:not(:disabled)')).filter((choice) => choice.offsetParent !== null);
    if (!choices.length) return;
    event.preventDefault();
    let index = choices.findIndex((choice) => choice.classList.contains('is-highlighted'));
    if (event.key === 'Enter') {
      (choices[index >= 0 ? index : 0] as HTMLButtonElement).click();
      return;
    }
    index = event.key === 'ArrowDown' ? (index + 1 + choices.length) % choices.length : (index - 1 + choices.length) % choices.length;
    choices.forEach((choice, choiceIndex) => choice.classList.toggle('is-highlighted', choiceIndex === index));
    choices[index].scrollIntoView({ block: 'nearest' });
  });
}

function openModelPopover(): void {
  if (modelButton.disabled) return;
  if (popoverTrigger === modelButton) { closePopover(); return; }
  if (view.controls.source !== 'live') { void prepare(); return; }
  const panel = el('section', 'kc-popover kc-model-popover');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', copy.chooseModel);
  const search = el('input', 'kc-search') as HTMLInputElement;
  search.type = 'search';
  search.placeholder = copy.searchModels;
  search.setAttribute('aria-label', copy.searchModels);
  const current = currentModel();
  const currentLine = el('div', 'kc-popover-current', `${copy.currentModel}：${current ? `${current.provider} · ${current.name}` : copy.modelUnknown}`);
  const recentLabel = el('div', 'kc-menu-section', copy.recentModels);
  const recent = el('div', 'kc-popover-recent');
  const recentModels = view.recentModels.map((id) => view.controls.availableModels.find((item) => item.id === id)).filter((item): item is HermesModelChoice => Boolean(item)).filter((item) => item.id !== view.controls.currentModelId).slice(0, 3);
  if (!recentModels.length) recentLabel.style.display = 'none';
  for (const item of recentModels) recent.appendChild(choiceButton(item.name, item.id, false, () => { void selectModel(item.id); }));
  const list = el('div', 'kc-popover-list');
  const collapsed = new Set(view.controls.availableModels.map((item) => item.provider).filter((provider) => provider !== current?.provider));
  const renderList = (): void => {
    const query = search.value.trim().toLowerCase();
    const matches = view.controls.availableModels.filter((item) => `${item.name} ${item.provider} ${item.id}`.toLowerCase().includes(query));
    if (!matches.length) { list.replaceChildren(el('div', 'kc-empty', copy.noModels)); return; }
    const groups = new Map<string, HermesModelChoice[]>();
    for (const item of matches) {
      if (!groups.has(item.provider)) groups.set(item.provider, []);
      groups.get(item.provider)?.push(item);
    }
    const nodes: HTMLElement[] = [];
    for (const [provider, entries] of groups) {
      const isCollapsed = !query && collapsed.has(provider);
      const heading = el('button', 'kc-provider', `${provider} · ${entries.length}`) as HTMLButtonElement;
      heading.type = 'button';
      heading.append(el('span', '', isCollapsed ? '▸' : '▾'));
      heading.setAttribute('aria-expanded', String(!isCollapsed));
      heading.addEventListener('click', () => {
        if (collapsed.has(provider)) collapsed.delete(provider); else collapsed.add(provider);
        renderList();
      });
      nodes.push(heading);
      if (!isCollapsed) for (const item of entries) nodes.push(choiceButton(item.name, item.id, item.id === view.controls.currentModelId, () => { void selectModel(item.id); }));
    }
    list.replaceChildren(...nodes);
  };
  search.addEventListener('input', renderList);
  renderList();
  panel.append(search, currentLine, recentLabel, recent, list);
  bindChoiceKeyboard(panel, search);
  mountPopover(panel, modelButton);
  window.setTimeout(() => search.focus(), 0);
}

async function selectMode(modeId: string): Promise<void> {
  if (view.switching || isBusy() || modeId === view.controls.currentModeId) { closePopover(); return; }
  closePopover();
  view.switching = 'mode';
  updateComposer();
  try { applySnapshot(await invoke<HermesChatState>('local_hermes_set_mode', { modeId })); }
  catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

function openModePopover(): void {
  if (modeButton.disabled) return;
  if (popoverTrigger === modeButton) { closePopover(); return; }
  const panel = el('section', 'kc-popover');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', copy.approval);
  panel.appendChild(el('div', 'kc-menu-section', `${copy.approval} · ${copy.sensitiveNote}`));
  const list = el('div', 'kc-popover-list');
  for (const mode of view.controls.availableModes) {
    const name = copy.modeNames[mode.id] ?? mode.name;
    const detail = `${copy.modeDetails[mode.id] ?? mode.description} · ${copy.sensitiveNote}`;
    list.appendChild(choiceButton(name, detail, mode.id === view.controls.currentModeId, () => { void selectMode(mode.id); }));
  }
  panel.appendChild(list);
  bindChoiceKeyboard(panel);
  mountPopover(panel, modeButton);
}

async function setCwd(cwd: string | null): Promise<void> {
  if (view.switching || isBusy()) return;
  closePopover();
  view.switching = 'cwd';
  updateComposer();
  try {
    await invoke('local_hermes_set_cwd', { cwd });
    applySnapshot(await invoke<HermesChatState>('local_hermes_state'));
  } catch (error) { flash(`${copy.failed}：${String(error)}`); }
  finally { view.switching = ''; updateComposer(); }
}

async function pickDirectory(): Promise<void> {
  closePopover();
  view.nativePickerOpen = true;
  try {
    const selected = await invoke<string | null>('local_chat_pick_directory', { initialDirectory: view.identity.cwd });
    if (selected) await setCwd(selected);
  } catch (error) { flash(String(error)); }
  finally { view.nativePickerOpen = false; }
}

function openCwdPopover(): void {
  if (cwdButton.disabled) return;
  if (popoverTrigger === cwdButton) { closePopover(); return; }
  const panel = el('section', 'kc-popover');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', copy.directory);
  const list = el('div', 'kc-popover-list');
  const addSection = (title: string): void => { list.appendChild(el('div', 'kc-menu-section', title)); };
  const addChoice = (name: string, path: string | null, detail: string): void => {
    const isCurrent = path === null ? view.general : (!view.general && path === view.identity.cwd);
    list.appendChild(choiceButton(name, detail, isCurrent, () => { void setCwd(path); }));
  };
  addSection(copy.generalIdentity);
  addChoice('~', null, copy.generalIdentity);
  const recent = view.recentCwds.filter((cwd) => cwd !== view.identity.cwd).slice(0, 5);
  if (recent.length) {
    addSection(copy.recentDirectories);
    for (const cwd of recent) addChoice(shortCwd({ botName: '', cwd, profile: '' }, false), cwd, cwd);
  }
  addSection(copy.customIdentity);
  list.appendChild(choiceButton(copy.selectDirectory, view.identity.cwd, false, () => { void pickDirectory(); }));
  panel.appendChild(list);
  bindChoiceKeyboard(panel);
  mountPopover(panel, cwdButton);
}

async function pickFiles(): Promise<void> {
  if (attachButton.disabled || view.nativePickerOpen) return;
  view.nativePickerOpen = true;
  attachButton.setAttribute('aria-expanded', 'true');
  try {
    const paths = await invoke<string[]>('local_chat_pick_files', { initialDirectory: view.identity.cwd || view.recentCwds[0] || null });
    await addPaths(paths ?? []);
  } catch (error) { flash(String(error)); }
  finally {
    view.nativePickerOpen = false;
    attachButton.setAttribute('aria-expanded', 'false');
  }
}

function applyStaticCopy(): void {
  header.title = copy.dragHint;
  input.placeholder = view.backend === 'orca' ? copy.orcaPlaceholder : copy.placeholder;
  input.setAttribute('aria-label', input.placeholder);
  for (const button of backendButtons) button.title = 'Hermes / Orca';
  recentSessionButton.title = copy.recentSessions;
  hermesRefreshButton.title = copy.reconnect;
  orcaRefreshButton.title = copy.refreshChats;
  botSelect.title = copy.selectBot;
  chatSelect.title = copy.selectChat;
  openOrcaButton.title = copy.openInOrca;
  openOrcaButton.setAttribute('aria-label', copy.openInOrca);
  attachButton.title = copy.attachFiles;
  attachButton.setAttribute('aria-label', copy.attachFiles);
  closeButton.title = copy.close;
  closeButton.setAttribute('aria-label', copy.close);
  if (!view.armed) newButton.textContent = copy.newChat;
  newButton.title = copy.newChat;
  reconnectButton.textContent = view.backend === 'orca' ? copy.refreshChats : copy.reconnect;
  must<HTMLElement>('.kc-banner-text').textContent = copy.offline;
  must<HTMLElement>('.kc-drag-overlay').textContent = view.backend === 'orca' ? copy.orcaDrop : copy.dropHere;
  must<HTMLButtonElement>('.kc-path-reveal').textContent = copy.revealInFinder;
  must<HTMLButtonElement>('.kc-path-copy').textContent = copy.copyPath;
  renderPinState();
  renderInfo();
  updateComposer();
}

function togglePin(): void {
  const previous = view.hideOnBlur;
  view.hideOnBlur = !previous;
  renderPinState();
  void invoke('local_hermes_set_hide_on_blur', { enabled: view.hideOnBlur }).catch((error) => {
    view.hideOnBlur = previous;
    renderPinState();
    flash(`${copy.failed}：${String(error)}`);
  });
}

async function prepare(): Promise<void> {
  applyState('connecting');
  try { applySnapshot(await invoke<HermesChatState>('local_hermes_prepare')); }
  catch (error) { applyState('offline'); flash(String(error)); }
}

async function resetSize(): Promise<void> {
  activeResizeFinish?.();
  activeResizeFinish = null;
  view.resizing = false;
  root.classList.remove('is-resizing');
  closePopover();
  try { await invoke('local_chat_reset_size'); } catch { return; }
  view.window = { width: 408, heightMode: 'auto', height: null };
  view.lastHeight = 0;
  root.dataset.heightMode = 'auto';
  scheduleHeight();
  flash(copy.resetSize);
}

function isHeaderInteractive(target: EventTarget | null): boolean {
  return Boolean((target as Element | null)?.closest('button, select, input, textarea, a, option, .kc-resize'));
}

function bindDom(): void {
  scroll.addEventListener('scroll', () => {
    follow.onScroll(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight);
    renderNewContent();
  }, { passive: true });
  newContentButton.addEventListener('click', scrollToBottom);
  flashNode.addEventListener('mouseenter', () => window.clearTimeout(view.flashTimer));
  flashNode.addEventListener('mouseleave', () => {
    window.clearTimeout(view.flashTimer);
    if (!flashNode.classList.contains('is-hidden')) view.flashTimer = window.setTimeout(hideFlash, FLASH_MS);
  });
  must<HTMLButtonElement>('.kc-flash-close').addEventListener('click', hideFlash);
  must<HTMLButtonElement>('.kc-permission-allow').addEventListener('click', () => { void answerPermission(1); });
  must<HTMLButtonElement>('.kc-permission-deny').addEventListener('click', () => { void answerPermission(0); });
  must<HTMLButtonElement>('.kc-path-close').addEventListener('click', closePathActions);
  must<HTMLButtonElement>('.kc-lightbox-close').addEventListener('click', closeLightbox);
  lightbox.addEventListener('click', (event) => { if (event.target === lightbox) closeLightbox(); });
  must<HTMLButtonElement>('.kc-path-reveal').addEventListener('click', () => {
    const path = pathPopover.dataset.path;
    if (path) void invoke('local_chat_reveal_path', { path }).catch((error) => flash(String(error)));
  });
  must<HTMLButtonElement>('.kc-path-copy').addEventListener('click', (event) => {
    const path = pathPopover.dataset.path;
    if (path) copyCode(path, event.currentTarget as HTMLButtonElement);
  });
  header.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || isHeaderInteractive(event.target)) return;
    event.preventDefault();
    view.hideSuppressedUntil = Date.now() + 400;
    void getCurrentWindow().startDragging().catch(() => {});
  });
  header.addEventListener('dblclick', (event) => {
    if (isHeaderInteractive(event.target)) return;
    void resetSize();
  });
  for (const button of backendButtons) button.addEventListener('click', () => { void selectBackend(button.dataset.backend as 'hermes' | 'orca'); });
  recentSessionButton.addEventListener('click', openRecentSessionPopover);
  hermesRefreshButton.addEventListener('click', () => { void prepare(); });
  orcaRefreshButton.addEventListener('click', () => { void refreshOrca(); });
  botSelect.addEventListener('click', openBotPopover);
  chatSelect.addEventListener('click', openChatPopover);
  openOrcaButton.addEventListener('click', () => { void invoke('local_orca_open').catch((error) => flash(String(error))); });
  newButton.addEventListener('click', () => { void newSession(); });
  pinButton.addEventListener('click', togglePin);
  closeButton.addEventListener('click', hide);
  reconnectButton.addEventListener('click', () => { void prepare(); });
  sendButton.addEventListener('click', () => { void send(); });
  attachButton.addEventListener('click', () => { void pickFiles(); });
  modelButton.addEventListener('click', openModelPopover);
  modeButton.addEventListener('click', openModePopover);
  cwdButton.addEventListener('click', openCwdPopover);
  input.addEventListener('input', () => { autoResizeInput(); updateComposer(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' && !event.isComposing && event.keyCode !== 229 && !isBusy() && !input.value && input.selectionStart === 0 && view.pending.length === 0) {
      event.preventDefault();
      recallSubmittedDraft();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); }
  });
  document.addEventListener('keydown', (event) => {
    if (event.metaKey && event.key.toLowerCase() === 'k' && !event.isComposing) {
      event.preventDefault();
      if (view.backend === 'hermes') {
        if (modelButton.disabled) flash(copy.busySwitch);
        else openModelPopover();
      }
      return;
    }
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    if (!lightbox.classList.contains('is-hidden')) { closeLightbox(); return; }
    const action = escapeAction({
      pathOpen: !pathPopover.classList.contains('is-hidden'),
      popoverOpen: Boolean(popover),
      armed: view.armed,
      busy: isBusy(),
      hasDraft: Boolean(input.value.trim() || view.pending.length),
      hideArmed: view.hideArmed,
    });
    if (action === 'path') { closePathActions(); return; }
    if (action === 'popover') {
      const trigger = popoverTrigger;
      closePopover();
      trigger?.focus();
      return;
    }
    if (action === 'disarm') { disarm(); return; }
    if (action === 'busy') { flash(copy.escBusy); return; }
    if (action === 'arm-hide') {
      view.hideArmed = true;
      window.clearTimeout(view.hideArmTimer);
      view.hideArmTimer = window.setTimeout(() => { view.hideArmed = false; }, ARM_MS);
      flash(copy.escDraft);
      return;
    }
    hide();
  });
  document.addEventListener('pointerdown', (event) => {
    const target = event.target as Node;
    if (!pathPopover.classList.contains('is-hidden') && !pathPopover.contains(target) && !(target as Element).closest?.('.kc-path')) closePathActions();
    if (!popover || popover.contains(target) || popoverTrigger?.contains(target)) return;
    closePopover();
  });
  document.addEventListener('scroll', queuePopoverPosition, true);
  window.addEventListener('resize', () => { updateCwdWidth(); queuePopoverPosition(); });
  document.addEventListener('paste', onPaste);
  for (const handle of document.querySelectorAll<HTMLElement>('.kc-resize')) {
    handle.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      activeResizeFinish?.();
      const direction = handle.dataset.direction as ChatResizeDirection;
      view.resizing = true;
      root.classList.add('is-resizing');
      if (direction !== 'East' && direction !== 'West') {
        view.window.heightMode = 'manual';
        root.dataset.heightMode = 'manual';
        scroll.style.maxHeight = 'none';
      }
      let finished = false;
      let idleTimer = 0;
      const cleanup = (): void => {
        window.clearTimeout(idleTimer);
        for (const type of ['mouseup', 'pointerup', 'mousemove', 'blur'] as const) window.removeEventListener(type, finish);
        window.removeEventListener('resize', onWindowResize);
      };
      const finish = (): void => {
        if (finished) return;
        finished = true;
        cleanup();
        if (activeResizeFinish === finish) activeResizeFinish = null;
        view.resizing = false;
        root.classList.remove('is-resizing');
        view.lastHeight = 0;
        scheduleHeight();
      };
      const onWindowResize = (): void => {
        window.clearTimeout(idleTimer);
        idleTimer = window.setTimeout(finish, 180);
      };
      activeResizeFinish = finish;
      for (const type of ['mouseup', 'pointerup', 'mousemove', 'blur'] as const) window.addEventListener(type, finish, { once: true });
      window.addEventListener('resize', onWindowResize);
      onWindowResize();
      void getCurrentWindow().startResizeDragging(direction).catch(() => finish());
    });
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => scheduleHeight()).observe(card);
}

async function bindBackend(): Promise<void> {
  const listenQuiet = async <T>(name: string, handler: (payload: T) => void): Promise<void> => {
    try { await listen<T>(name, (event) => handler(event.payload)); } catch { return; }
  };
  await listenQuiet<ChatEvent>('kuro-chat-event', handleEvent);
  await listenQuiet<HermesChatState>('kuro-chat-state', applySnapshot);
  await listenQuiet<ChatWindowConfig>('kuro-chat-window', (config) => {
    view.window = config;
    root.dataset.heightMode = config.heightMode;
    if (config.heightMode === 'manual') scroll.style.maxHeight = 'none';
    updateComposer();
    scheduleHeight();
  });
  await listenQuiet<boolean>('kuro-chat-focus', (focused) => {
    if (focused) window.setTimeout(() => input.focus(), 60); else maybeHideOnBlur();
  });
  await listenQuiet<null>('kuro-chat-shown', async () => {
    view.visible = true;
    view.lastHeight = 0;
    try { applySnapshot(await invoke<HermesChatState>('local_hermes_state')); } catch { return; }
    window.setTimeout(() => input.focus(), 60);
    void prepare();
  });
  await listenQuiet<null>('kuro-chat-hidden', () => {
    view.visible = false;
    syncExternalPolling();
  });
  await listenQuiet<boolean>('kuro-privacy', (active) => { if (active) hide(); });
  await listenQuiet<null>('tauri://drag-enter', () => { view.hideSuppressedUntil = Date.now() + 1500; card.classList.add('is-dragover'); });
  await listenQuiet<null>('tauri://drag-over', () => { view.hideSuppressedUntil = Date.now() + 1500; });
  await listenQuiet<null>('tauri://drag-leave', () => card.classList.remove('is-dragover'));
  await listenQuiet<{ paths?: string[] }>('tauri://drag-drop', async (payload) => {
    card.classList.remove('is-dragover');
    view.hideSuppressedUntil = 0;
    await addPaths(payload?.paths ?? []);
  });
}

async function start(): Promise<void> {
  applyStaticCopy();
  applyState('connecting');
  bindDom();
  try { applySnapshot(await invoke<HermesChatState>('local_hermes_state')); }
  catch (error) { applyState('error'); flash(String(error)); }
  await bindBackend();
}

void start();
