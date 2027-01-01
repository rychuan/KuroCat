import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { parseMarkdown, renderMarkdown } from './markdown.ts';
import {
  ChatModel, IMAGE_LIMITS, attachmentFromDataUrl, chatCopy, imageRejection, statusLabel,
  type ChatEvent, type ConnState, type HermesChatState, type IdentityView, type ImageAttachment, type StoredMessage,
} from './types.ts';
import './agentChat.css';

const MAX_SIDE = 1600;
const FLASH_MS = 4000;
const ARM_MS = 3000;
const PICKER_HOLD_MS = 120000;

const copy = chatCopy(navigator.language || 'zh-CN');
const model = new ChatModel();
const view = {
  conn: 'connecting' as ConnState,
  identity: { botName: '', cwd: '', profile: '' } as IdentityView,
  hideOnBlur: true,
  supported: true,
  pending: [] as ImageAttachment[],
  armed: false,
  armTimer: 0,
  flashTimer: 0,
  hideSuppressedUntil: 0,
  lastHeight: 0,
  heightQueued: false,
};
const openThoughts = new Set<string>();

function must<T extends Element>(selector: string): T {
  return document.querySelector(selector) as T;
}

const root = must<HTMLElement>('#agent-chat-root');
const card = must<HTMLElement>('.kc-card');
const statusNode = must<HTMLElement>('.kc-status-label');
const newButton = must<HTMLButtonElement>('.kc-new');
const closeButton = must<HTMLButtonElement>('.kc-close');
const banner = must<HTMLElement>('.kc-banner');
const reconnectButton = must<HTMLButtonElement>('.kc-reconnect');
const drawer = must<HTMLElement>('.kc-drawer');
const scroll = must<HTMLElement>('.kc-scroll');
const permissionNode = must<HTMLElement>('.kc-permission');
const flashNode = must<HTMLElement>('.kc-flash');
const attachments = must<HTMLElement>('.kc-attachments');
const attachButton = must<HTMLButtonElement>('.kc-attach');
const fileInput = must<HTMLInputElement>('.kc-file');
const input = must<HTMLTextAreaElement>('.kc-input');
const sendButton = must<HTMLButtonElement>('.kc-send');
const hints = must<HTMLElement>('.kc-meta-hints');

function el(tag: string, className: string, text = ''): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function kbd(label: string): HTMLElement {
  return el('span', 'kc-kbd', label);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Screenshots wider than MAX_SIDE are re-encoded smaller so a large capture stays under the size limit. */
function shrink(attachment: ImageAttachment): Promise<ImageAttachment> {
  return new Promise((resolve) => {
    if (attachment.mimeType === 'image/gif') {
      resolve(attachment);
      return;
    }
    const image = new Image();
    image.onload = () => {
      const longest = Math.max(image.width, image.height);
      if (!image.width || !image.height || longest <= MAX_SIDE) {
        resolve(attachment);
        return;
      }
      const ratio = MAX_SIDE / longest;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * ratio);
      canvas.height = Math.round(image.height * ratio);
      const context = canvas.getContext('2d');
      if (!context) {
        resolve(attachment);
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(attachmentFromDataUrl(canvas.toDataURL('image/png')) ?? attachment);
    };
    image.onerror = () => resolve(attachment);
    image.src = `data:${attachment.mimeType};base64,${attachment.data}`;
  });
}

/** Mirrors `chat_window.rs`: the native window never grows past MAX_HEIGHT logical px. */
const MAX_HEIGHT = 520;
const DRAWER_MAX = 360;

/**
 * The height the window needs: every block outside the drawer at its natural size, plus the
 * conversation up to the room that is left below the window's cap. Measuring laid-out blocks
 * instead would report the shrunk drawer and the window could never grow.
 */
function measureHeight(): number {
  let fixed = 0;
  for (const block of Array.from(card.children)) {
    if (block !== drawer && !block.classList.contains('kc-drag-overlay')) fixed += block.getBoundingClientRect().height;
  }
  const room = Math.max(60, Math.min(DRAWER_MAX, MAX_HEIGHT - fixed));
  scroll.style.maxHeight = `${room}px`;
  const conversation = drawer.classList.contains('is-open') ? Math.min(scroll.scrollHeight + 1, room) : 0;
  return Math.ceil(fixed + conversation);
}

function scheduleHeight(): void {
  if (view.heightQueued) return;
  view.heightQueued = true;
  window.requestAnimationFrame(() => {
    view.heightQueued = false;
    const height = measureHeight();
    if (Math.abs(height - view.lastHeight) >= 1) {
      view.lastHeight = height;
      void invoke('local_chat_resize', { height }).catch(() => {});
    }
  });
}

function flash(text: string): void {
  flashNode.textContent = text;
  window.clearTimeout(view.flashTimer);
  view.flashTimer = window.setTimeout(() => {
    flashNode.textContent = '';
    scheduleHeight();
  }, FLASH_MS);
  scheduleHeight();
}

function updateComposer(): void {
  const busy = model.busy;
  sendButton.classList.toggle('is-stop', busy);
  sendButton.textContent = busy ? copy.stop : copy.send;
  const hasContent = input.value.trim().length > 0 || view.pending.length > 0;
  sendButton.disabled = !busy && (!hasContent || !view.supported);
}

function applyState(next: ConnState): void {
  view.conn = next;
  root.dataset.state = next;
  statusNode.textContent = statusLabel(next, view.identity, copy);
  banner.classList.toggle('is-hidden', next !== 'offline' && next !== 'error');
  updateComposer();
}

function copyCode(text: string, button: HTMLButtonElement): void {
  const done = (): void => {
    button.classList.add('is-copied');
    button.textContent = copy.copied;
    window.setTimeout(() => {
      button.classList.remove('is-copied');
      button.textContent = copy.copy;
    }, 1200);
  };
  const clipboard = navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') clipboard.writeText(text).then(done, done);
  else done();
}

function renderAssistant(row: HTMLElement, message: StoredMessage): void {
  const live = model.streamingId === message.id;
  if (message.thought) {
    const block = el('div', 'kc-thought' + (openThoughts.has(message.id) ? ' is-open' : ''));
    const toggle = el('button', 'kc-thought-toggle', `${copy.thought} · ${message.thought.length}`) as HTMLButtonElement;
    toggle.type = 'button';
    toggle.append(el('span', 'kc-thought-caret', '▸'));
    toggle.addEventListener('click', () => {
      if (openThoughts.has(message.id)) openThoughts.delete(message.id);
      else openThoughts.add(message.id);
      block.classList.toggle('is-open', openThoughts.has(message.id));
      scheduleHeight();
    });
    block.append(toggle, el('div', 'kc-thought-body', message.thought));
    row.appendChild(block);
  }
  if (message.tools.length) {
    const list = el('div', 'kc-tools');
    for (const tool of message.tools) {
      const pill = el('div', 'kc-tool');
      pill.dataset.status = tool.status;
      pill.title = tool.detail;
      pill.append(
        el('span', 'kc-tool-label', tool.detail ? `${tool.name} · ${tool.detail}` : tool.name),
        el('span', 'kc-tool-state', copy.toolStates[tool.status] ?? tool.status),
      );
      list.appendChild(pill);
    }
    row.appendChild(list);
  }
  if (message.text || live) {
    const body = el('div', 'kc-body');
    renderMarkdown(body, parseMarkdown(message.text), { caret: live, copyLabel: copy.copy, onCopy: copyCode });
    row.appendChild(body);
  }
}

function renderRow(message: StoredMessage): HTMLElement {
  const row = el('div', `kc-msg ${message.role === 'user' ? 'is-user' : 'is-assistant'}`);
  row.dataset.id = message.id;
  if (message.role === 'user') {
    const bubble = el('div', 'kc-msg-user' + (message.text ? '' : ' is-empty'), message.text);
    if (message.imageCount > 0) {
      const note = el('span', 'kc-image-note', copy.imagePlaceholder(message.imageCount));
      if (message.text) note.style.display = 'block';
      bubble.appendChild(note);
    }
    row.appendChild(bubble);
  } else {
    renderAssistant(row, message);
  }
  return row;
}

function scrollToBottom(): void {
  window.requestAnimationFrame(() => {
    scroll.scrollTop = scroll.scrollHeight;
  });
}

function renderMessages(): void {
  scroll.replaceChildren(...model.messages.map(renderRow));
  if (model.lastError) scroll.appendChild(el('p', 'kc-error', model.lastError));
  drawer.classList.toggle('is-open', model.messages.length > 0);
  permissionNode.textContent = model.permission ? copy.permissionFor(model.permission.title) : '';
  permissionNode.classList.toggle('is-hidden', model.permission === null);
  scrollToBottom();
  scheduleHeight();
}

function renderStream(): void {
  if (model.streamingId === null) {
    renderMessages();
    return;
  }
  const message = model.messages.find((candidate) => candidate.id === model.streamingId);
  if (!message) return;
  const fresh = renderRow(message);
  const existing = scroll.querySelector(`.kc-msg[data-id="${model.streamingId}"]`);
  if (existing) existing.replaceWith(fresh);
  else scroll.appendChild(fresh);
  scrollToBottom();
  scheduleHeight();
}

function renderAttachments(): void {
  attachments.classList.toggle('has-items', view.pending.length > 0);
  attachments.replaceChildren(...view.pending.map((item, index) => {
    const chip = el('div', 'kc-chip');
    const thumb = document.createElement('img');
    thumb.className = 'kc-thumb';
    thumb.alt = item.mimeType;
    thumb.src = `data:${item.mimeType};base64,${item.data}`;
    const meta = el('div', 'kc-chip-meta');
    meta.append(el('span', 'kc-chip-name', `image ${index + 1}`), el('span', 'kc-chip-size', formatBytes(Math.floor(item.data.length * 0.75))));
    const remove = el('button', 'kc-remove', '×') as HTMLButtonElement;
    remove.type = 'button';
    remove.title = copy.removeImage;
    remove.setAttribute('aria-label', copy.removeImage);
    remove.addEventListener('click', () => {
      view.pending.splice(index, 1);
      renderAttachments();
    });
    chip.append(thumb, meta, remove);
    return chip;
  }));
  updateComposer();
  scheduleHeight();
}

function autoResizeInput(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(92, Math.max(24, input.scrollHeight))}px`;
  scheduleHeight();
}

function applySnapshot(snapshot: HermesChatState): void {
  view.identity = snapshot.identity;
  view.hideOnBlur = snapshot.hideOnBlur;
  view.supported = snapshot.supported;
  model.load(snapshot.messages);
  if (!view.supported) {
    input.disabled = true;
    input.placeholder = copy.unsupported;
  }
  applyState(snapshot.state);
  renderMessages();
}

function hide(): void {
  void invoke('local_chat_hide').catch(() => {});
}

function maybeHideOnBlur(): void {
  const quiet = !model.busy && input.value.trim().length === 0 && view.pending.length === 0;
  if (view.hideOnBlur && quiet && Date.now() >= view.hideSuppressedUntil) hide();
}

async function send(): Promise<void> {
  if (model.busy) {
    void invoke('local_hermes_cancel').catch(() => {});
    return;
  }
  const text = input.value.trim();
  if ((!text && view.pending.length === 0) || !view.supported) return;
  const images = view.pending;
  input.value = '';
  autoResizeInput();
  try {
    await invoke('local_hermes_send', { text, images });
    view.pending = [];
    renderAttachments();
  } catch (error) {
    input.value = text;
    flash(`${copy.failed}：${String(error)}`);
  }
}

function disarm(): void {
  view.armed = false;
  window.clearTimeout(view.armTimer);
  newButton.classList.remove('is-armed');
  newButton.textContent = copy.newChat;
}

async function newSession(): Promise<void> {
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
  } catch (error) {
    flash(String(error));
  }
}

function loadFile(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== 'string') return;
    const base = attachmentFromDataUrl(reader.result);
    if (!base) {
      flash(copy.imageRejected.mime);
      return;
    }
    void shrink(base).then((attachment) => {
      if (view.pending.length >= IMAGE_LIMITS.maxImages) {
        flash(copy.imageRejected.count);
        return;
      }
      view.pending.push(attachment);
      renderAttachments();
    });
  };
  reader.readAsDataURL(file);
}

function handleFiles(files: FileList | File[] | null): void {
  for (const file of Array.from(files ?? [])) {
    const rejection = imageRejection(file, view.pending.length);
    if (rejection) {
      flash(copy.imageRejected[rejection]);
      return;
    }
    loadFile(file);
  }
}

function handleEvent(event: ChatEvent): void {
  const dirty = model.apply(event);
  if (event.type === 'status') applyState(event.state);
  if (event.type === 'done' && event.stopReason === 'cancelled') {
    const message = model.messages.find((candidate) => candidate.id === event.message.id);
    if (message && !message.text) message.text = copy.stopped;
  }
  if (dirty === 'messages') renderMessages();
  else if (dirty === 'stream') renderStream();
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
  if (images.length) {
    event.preventDefault();
    handleFiles(images);
  }
}

function applyStaticCopy(): void {
  input.placeholder = copy.placeholder;
  attachButton.title = copy.attachImage;
  attachButton.setAttribute('aria-label', copy.attachImage);
  closeButton.title = copy.close;
  closeButton.setAttribute('aria-label', copy.close);
  newButton.textContent = copy.newChat;
  newButton.title = copy.newChat;
  reconnectButton.textContent = copy.reconnect;
  must<HTMLElement>('.kc-banner-text').textContent = copy.offline;
  must<HTMLElement>('.kc-drag-overlay').textContent = copy.dropHere;
  hints.replaceChildren(
    kbd('Enter'), document.createTextNode(` ${copy.enterSend} · `),
    kbd('Shift+Enter'), document.createTextNode(` ${copy.shiftEnterNewline} · `),
    kbd('Esc'), document.createTextNode(` ${copy.escHide}`),
  );
  updateComposer();
}

function bindDom(): void {
  newButton.addEventListener('click', () => { void newSession(); });
  closeButton.addEventListener('click', hide);
  reconnectButton.addEventListener('click', () => { void invoke('local_hermes_connect').catch(() => {}); });
  sendButton.addEventListener('click', () => { void send(); });
  input.addEventListener('input', () => {
    autoResizeInput();
    updateComposer();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (view.armed) disarm();
    else hide();
  });
  attachButton.addEventListener('click', () => {
    view.hideSuppressedUntil = Date.now() + PICKER_HOLD_MS;
    fileInput.click();
  });
  window.addEventListener('focus', () => {
    window.setTimeout(() => { view.hideSuppressedUntil = 0; }, 300);
  });
  fileInput.addEventListener('change', () => {
    handleFiles(fileInput.files);
    fileInput.value = '';
  });
  document.addEventListener('paste', onPaste);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => scheduleHeight()).observe(card);
}

async function bindBackend(): Promise<void> {
  const listenQuiet = async <T>(name: string, handler: (payload: T) => void): Promise<void> => {
    try {
      await listen<T>(name, (event) => handler(event.payload));
    } catch {
      return;
    }
  };
  await listenQuiet<ChatEvent>('kuro-chat-event', handleEvent);
  await listenQuiet<boolean>('kuro-chat-focus', (focused) => {
    if (focused) window.setTimeout(() => input.focus(), 60);
    else maybeHideOnBlur();
  });
  await listenQuiet<null>('kuro-chat-shown', async () => {
    try {
      applySnapshot(await invoke<HermesChatState>('local_hermes_state'));
    } catch {
      return;
    }
    window.setTimeout(() => input.focus(), 60);
  });
  await listenQuiet<boolean>('kuro-privacy', (active) => {
    if (active) hide();
  });
  // Tauri owns file drops on the window and reports them as paths.
  await listenQuiet<null>('tauri://drag-enter', () => {
    view.hideSuppressedUntil = Date.now() + 1500;
    card.classList.add('is-dragover');
  });
  await listenQuiet<null>('tauri://drag-over', () => {
    view.hideSuppressedUntil = Date.now() + 1500;
  });
  await listenQuiet<null>('tauri://drag-leave', () => card.classList.remove('is-dragover'));
  await listenQuiet<{ paths?: string[] }>('tauri://drag-drop', async (payload) => {
    card.classList.remove('is-dragover');
    view.hideSuppressedUntil = 0;
    await addDroppedImages(payload?.paths ?? []);
  });
}

async function addDroppedImages(paths: string[]): Promise<void> {
  for (const path of paths) {
    if (view.pending.length >= IMAGE_LIMITS.maxImages) {
      flash(copy.imageRejected.count);
      break;
    }
    try {
      view.pending.push(await shrink(await invoke<ImageAttachment>('local_hermes_read_image', { path })));
    } catch {
      continue;
    }
  }
  renderAttachments();
}

async function start(): Promise<void> {
  applyStaticCopy();
  applyState('connecting');
  bindDom();
  try {
    applySnapshot(await invoke<HermesChatState>('local_hermes_state'));
  } catch (error) {
    applyState('error');
    flash(String(error));
  }
  await bindBackend();
}

void start();
