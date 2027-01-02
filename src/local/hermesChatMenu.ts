import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { hermesChatMenuCopy } from './strings';
import { isLocalBusy } from './chat/chatTarget';
import type { ChatBackend, OrcaBot, OrcaChat } from './chat/types';

export interface HermesChatChoice { id: string; name: string }
export interface HermesChatIdentity { botName: string; cwd: string; profile: string }
export type HermesChatAvailability = 'unsupported' | 'cli_missing' | 'idle' | 'connecting' | 'ready' | 'busy' | 'offline' | 'error';

export interface HermesChatStatus {
  backend: ChatBackend;
  supported: boolean; availability: HermesChatAvailability; message: string; identity: HermesChatIdentity;
  bots: OrcaBot[]; profiles: HermesChatChoice[]; askEnabled: boolean; hideOnBlur: boolean; general: boolean; messageCount: number;
  hotkey?: string; chats: OrcaChat[]; selectedBotId: string | null; selectedSessionId: string | null; canCancel: boolean;
}

export const CUSTOM_IDENTITY = '__custom__';

interface MenuElements {
  control: HTMLElement; title: HTMLElement; refresh: HTMLButtonElement; state: HTMLElement;
  backendKey: HTMLElement; backend: HTMLSelectElement;
  identityKey: HTMLElement; identity: HTMLSelectElement; identitySummary: HTMLElement; custom: HTMLElement; path: HTMLInputElement; apply: HTMLButtonElement;
  profileItem: HTMLElement; profileKey: HTMLElement; profile: HTMLSelectElement; profileSummary: HTMLElement;
  hotkeyKey: HTMLElement; hotkeyInput: HTMLInputElement; hotkeyApply: HTMLButtonElement;
  blurLabel: HTMLElement; blurSwitch: HTMLButtonElement; message: HTMLElement; openOrca: HTMLButtonElement; open: HTMLButtonElement; tip: HTMLElement;
}

interface Handlers {
  refresh: () => void; backend: () => void; identity: () => void; custom: () => void; profile: () => void;
  hotkey: () => void; blur: () => void; openOrca: () => void; open: () => void;
}

const READ_INTERVAL_MS = 10_000;
const UNAVAILABLE: HermesChatStatus = {
  backend: 'hermes', supported: false, availability: 'unsupported', message: '', identity: { botName: '', cwd: '', profile: 'default' },
  bots: [], profiles: [], askEnabled: false, hideOnBlur: true, general: true, messageCount: 0, hotkey: '', chats: [], selectedBotId: null, selectedSessionId: null, canCancel: false,
};

function makeEl(tag: string, className: string, text = ''): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}

function option(value: string, text: string): HTMLOptionElement {
  const el = document.createElement('option');
  el.value = value;
  el.textContent = text;
  return el;
}

function fillSelect(select: HTMLSelectElement, entries: Array<{ value: string; text: string }>, selected: string): void {
  const wanted = entries.some((entry) => entry.value === selected) ? selected : (entries[0]?.value ?? '');
  select.replaceChildren(...entries.map((entry) => option(entry.value, entry.text)));
  select.value = wanted;
}

export function identitySelection(status: HermesChatStatus): string {
  if (status.backend === 'orca') return status.selectedBotId ?? '';
  return status.general ? '' : CUSTOM_IDENTITY;
}

export function menuMessage(status: HermesChatStatus): string {
  const copy = hermesChatMenuCopy();
  if (!status.supported) return copy.unsupportedBody;
  if (status.availability === 'cli_missing') return copy.cliMissingBody;
  if (status.availability === 'busy') return copy.busyBody;
  if (status.message) return status.message;
  if (status.backend === 'hermes' && !status.askEnabled) return copy.askOffBody;
  return '';
}

function mount(handlers: Handlers): MenuElements | null {
  let existing = document.getElementById('hermes-chat-control');
  if (existing && !document.getElementById('hermes-chat-backend')) {
    existing.remove();
    existing = null;
  }
  if (existing) {
    const byId = (id: string) => document.getElementById(id)!;
    return {
      control: existing,
      title: byId('hermes-chat-title'), refresh: byId('hermes-chat-refresh') as HTMLButtonElement, state: byId('hermes-chat-state'),
      backendKey: byId('hermes-chat-backend-key'), backend: byId('hermes-chat-backend') as HTMLSelectElement,
      identityKey: byId('hermes-chat-identity-key'), identity: byId('hermes-chat-identity') as HTMLSelectElement, identitySummary: byId('hermes-chat-identity-summary'),
      custom: byId('hermes-chat-custom'), path: byId('hermes-chat-path') as HTMLInputElement, apply: byId('hermes-chat-apply') as HTMLButtonElement,
      profileItem: byId('hermes-chat-profile-item'), profileKey: byId('hermes-chat-profile-key'), profile: byId('hermes-chat-profile') as HTMLSelectElement, profileSummary: byId('hermes-chat-profile-summary'),
      hotkeyKey: byId('hermes-chat-hotkey-key'), hotkeyInput: byId('hermes-chat-hotkey-input') as HTMLInputElement,
      hotkeyApply: byId('hermes-chat-hotkey-apply') as HTMLButtonElement,
      blurLabel: byId('hermes-chat-blur-label'), blurSwitch: byId('sw-hermes-chat-blur') as HTMLButtonElement,
      message: byId('hermes-chat-message'), openOrca: byId('hermes-chat-open-orca') as HTMLButtonElement,
      open: byId('hermes-chat-open') as HTMLButtonElement, tip: byId('hermes-chat-tip'),
    };
  }
  const anchor = document.getElementById('mcp-card-body');
  const body = anchor?.parentElement;
  if (!body || !anchor) return null;
  const copy = hermesChatMenuCopy();
  const control = makeEl('section', 'hermes-chat-card');
  control.id = 'hermes-chat-control';
  control.setAttribute('aria-live', 'polite');
  const head = makeEl('div', 'hermes-chat-head');
  const title = makeEl('span', 'hermes-chat-name', copy.title);
  title.id = 'hermes-chat-title';
  const headActions = makeEl('div', 'hermes-chat-head-actions');
  const refresh = makeEl('button', 'inline-wardrobe-mini-btn hermes-chat-refresh', copy.refresh) as HTMLButtonElement;
  refresh.id = 'hermes-chat-refresh'; refresh.type = 'button'; refresh.addEventListener('click', handlers.refresh);
  const state = makeEl('span', 'hermes-chat-state', '…'); state.id = 'hermes-chat-state';
  headActions.append(refresh, state); head.append(title, headActions);
  const grid = makeEl('div', 'hermes-chat-grid');
  const backendKey = makeEl('span', 'hermes-chat-key', copy.toolLabel); backendKey.id = 'hermes-chat-backend-key';
  const backend = makeEl('select', 'hermes-chat-select') as HTMLSelectElement;
  backend.id = 'hermes-chat-backend'; backend.addEventListener('change', handlers.backend);
  const backendItem = makeEl('label', 'hermes-chat-item'); backendItem.append(backendKey, backend);
  const identityKey = makeEl('span', 'hermes-chat-key', copy.identityLabel); identityKey.id = 'hermes-chat-identity-key';
  const identity = makeEl('select', 'hermes-chat-select') as HTMLSelectElement;
  identity.id = 'hermes-chat-identity'; identity.addEventListener('change', handlers.identity);
  const identitySummary = makeEl('output', 'hermes-chat-target-summary'); identitySummary.id = 'hermes-chat-identity-summary';
  const identityItem = makeEl('label', 'hermes-chat-item'); identityItem.append(identityKey, identity, identitySummary);
  const profileKey = makeEl('span', 'hermes-chat-key', copy.profileLabel); profileKey.id = 'hermes-chat-profile-key';
  const profile = makeEl('select', 'hermes-chat-select') as HTMLSelectElement;
  profile.id = 'hermes-chat-profile'; profile.addEventListener('change', handlers.profile);
  const profileSummary = makeEl('output', 'hermes-chat-target-summary'); profileSummary.id = 'hermes-chat-profile-summary';
  const profileItem = makeEl('label', 'hermes-chat-item'); profileItem.id = 'hermes-chat-profile-item'; profileItem.append(profileKey, profile, profileSummary);
  grid.append(backendItem, identityItem, profileItem);
  const custom = makeEl('div', 'hermes-chat-custom'); custom.id = 'hermes-chat-custom';
  const path = makeEl('input', 'nametag-input hermes-chat-path') as HTMLInputElement;
  path.id = 'hermes-chat-path'; path.type = 'text'; path.placeholder = copy.customPlaceholder; path.setAttribute('aria-label', copy.customIdentity);
  path.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); handlers.custom(); } });
  const apply = makeEl('button', 'inline-wardrobe-mini-btn hermes-chat-apply', copy.apply) as HTMLButtonElement;
  apply.id = 'hermes-chat-apply'; apply.type = 'button'; apply.addEventListener('click', handlers.custom);
  custom.hidden = true; custom.append(path, apply);
  const hotkeyWrap = makeEl('div', 'hermes-chat-hotkey');
  const hotkeyKey = makeEl('span', 'hermes-chat-key', copy.hotkeyLabel); hotkeyKey.id = 'hermes-chat-hotkey-key';
  const hotkeyRow = makeEl('div', 'hermes-chat-hotkey-row');
  const hotkeyInput = makeEl('input', 'nametag-input hermes-chat-path') as HTMLInputElement;
  hotkeyInput.id = 'hermes-chat-hotkey-input'; hotkeyInput.type = 'text'; hotkeyInput.placeholder = copy.hotkeyPlaceholder; hotkeyInput.setAttribute('aria-label', copy.hotkeyLabel);
  hotkeyInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); handlers.hotkey(); } });
  const hotkeyApply = makeEl('button', 'inline-wardrobe-mini-btn hermes-chat-apply', copy.hotkeyApply) as HTMLButtonElement;
  hotkeyApply.id = 'hermes-chat-hotkey-apply'; hotkeyApply.type = 'button'; hotkeyApply.addEventListener('click', handlers.hotkey);
  hotkeyRow.append(hotkeyInput, hotkeyApply); hotkeyWrap.append(hotkeyKey, hotkeyRow);
  const blurSwitch = makeEl('button', 'toggle-row hermes-chat-toggle') as HTMLButtonElement;
  blurSwitch.id = 'sw-hermes-chat-blur'; blurSwitch.type = 'button'; blurSwitch.setAttribute('role', 'switch'); blurSwitch.addEventListener('click', handlers.blur);
  const blurLabel = makeEl('span', 'toggle-label', copy.hideOnBlur); blurLabel.id = 'hermes-chat-blur-label';
  const track = makeEl('span', 'toggle-track'); track.setAttribute('aria-hidden', 'true'); track.appendChild(makeEl('span', 'toggle-thumb'));
  blurSwitch.append(blurLabel, track);
  const message = makeEl('p', 'hermes-chat-message'); message.id = 'hermes-chat-message'; message.hidden = true;
  const openOrca = makeEl('button', 'mcp-copy-btn hermes-chat-open-orca', copy.openInOrca) as HTMLButtonElement;
  openOrca.id = 'hermes-chat-open-orca'; openOrca.type = 'button'; openOrca.addEventListener('click', handlers.openOrca);
  const open = makeEl('button', 'mcp-copy-btn hermes-chat-open', copy.open) as HTMLButtonElement;
  open.id = 'hermes-chat-open'; open.type = 'button'; open.addEventListener('click', handlers.open);
  const tip = makeEl('p', 'hermes-chat-tip', copy.tip); tip.id = 'hermes-chat-tip';
  control.append(head, grid, custom, hotkeyWrap, blurSwitch, message, openOrca, open, tip);
  body.insertBefore(control, anchor.nextSibling);
  return { control, title, refresh, state, backendKey, backend, identityKey, identity, identitySummary, custom, path, apply, profileItem, profileKey, profile, profileSummary, hotkeyKey, hotkeyInput, hotkeyApply, blurLabel, blurSwitch, message, openOrca, open, tip };
}

export function renderHermesChatMenu(el: MenuElements, status: HermesChatStatus, selectionOverride = ''): void {
  const copy = hermesChatMenuCopy();
  const orca = status.backend === 'orca';
  const available = status.supported && status.availability !== 'cli_missing';
  const busy = status.availability === 'busy';
  const localBusy = isLocalBusy(status.backend, busy, status.canCancel);
  const selection = selectionOverride || identitySelection(status);
  el.title.textContent = copy.title; el.refresh.textContent = copy.refresh;
  el.backendKey.textContent = copy.toolLabel;
  el.identityKey.textContent = orca ? copy.botLabel : copy.identityLabel;
  el.profileKey.textContent = orca ? copy.chatLabel : copy.profileLabel;
  el.path.placeholder = copy.customPlaceholder; el.path.setAttribute('aria-label', copy.customIdentity);
  el.apply.textContent = copy.apply; el.hotkeyKey.textContent = copy.hotkeyLabel;
  el.hotkeyInput.placeholder = copy.hotkeyPlaceholder; el.hotkeyInput.setAttribute('aria-label', copy.hotkeyLabel);
  el.hotkeyApply.textContent = copy.hotkeyApply; el.blurLabel.textContent = copy.hideOnBlur;
  el.open.textContent = copy.open; el.openOrca.textContent = copy.openInOrca; el.tip.textContent = copy.tip;
  el.control.dataset.state = status.availability; el.control.dataset.backend = status.backend;
  el.state.textContent = status.availability === 'cli_missing' ? copy.states.cliMissing : (copy.states[status.availability] ?? status.availability);
  el.state.classList.toggle('is-warn', busy || status.availability === 'connecting' || status.availability === 'offline');
  el.state.classList.toggle('is-error', status.availability === 'cli_missing' || status.availability === 'unsupported' || status.availability === 'error');
  fillSelect(el.backend, [{ value: 'hermes', text: copy.hermesTool }, { value: 'orca', text: copy.orcaTool }], status.backend);
  fillSelect(el.identity, orca
    ? [...status.bots.map((bot) => ({ value: bot.id, text: `${bot.name} · [${bot.agent}]${bot.paused ? ` · ${copy.paused}` : ''}` })), ...(!status.bots.length ? [{ value: '', text: copy.noBots }] : [])]
    : [{ value: '', text: copy.generalIdentity }, { value: CUSTOM_IDENTITY, text: copy.customIdentity }], selection);
  el.custom.hidden = orca || selection !== CUSTOM_IDENTITY;
  if (!orca && selection === CUSTOM_IDENTITY && document.activeElement !== el.path) el.path.value = status.identity.cwd;
  if (document.activeElement !== el.hotkeyInput) el.hotkeyInput.value = status.hotkey ?? '';
  fillSelect(el.profile, orca
    ? [...status.chats.map((chat) => ({ value: chat.id, text: chat.title })), ...(!status.chats.length ? [{ value: '', text: copy.noChats }] : [])]
    : [{ value: '', text: copy.profileDefault }, ...status.profiles.map((profile) => ({ value: profile.id, text: profile.name }))],
  orca ? (status.selectedSessionId ?? '') : (status.identity.profile === 'default' ? '' : status.identity.profile));
  const bot = status.bots.find((item) => item.id === status.selectedBotId) ?? null;
  const chat = status.chats.find((item) => item.id === status.selectedSessionId) ?? null;
  el.identity.hidden = orca;
  el.identitySummary.hidden = !orca;
  el.profile.hidden = orca;
  el.profileSummary.hidden = !orca;
  el.identitySummary.textContent = bot ? `${bot.name} · [${bot.agent}]${bot.paused ? ` · ${copy.paused}` : ''}` : copy.noBots;
  el.profileSummary.textContent = chat?.title ?? copy.noChats;
  el.blurSwitch.setAttribute('aria-checked', String(status.hideOnBlur)); el.blurSwitch.classList.toggle('is-on', status.hideOnBlur);
  const disabled = !available || localBusy;
  el.backend.disabled = disabled; el.identity.disabled = disabled;
  el.profile.disabled = disabled || (orca ? status.chats.length === 0 : status.profiles.length === 0);
  el.path.disabled = disabled; el.apply.disabled = disabled;
  el.hotkeyInput.disabled = !status.supported; el.hotkeyApply.disabled = !status.supported; el.blurSwitch.disabled = !status.supported;
  el.open.disabled = !status.supported; el.openOrca.hidden = !orca; el.openOrca.disabled = !status.selectedSessionId;
  const text = menuMessage(status); el.message.hidden = !text; el.message.textContent = text; el.message.classList.toggle('is-error', Boolean(status.message));
}

export function createHermesChatMenu(deps: {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let elements: MenuElements | null = null;
  let lastReadAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  let current: HermesChatStatus | null = null;
  let listening = false;
  let customDraft = false;
  const readStatus = async (): Promise<HermesChatStatus> => await deps.invoke('local_hermes_status') as HermesChatStatus;
  const el = (): MenuElements | null => (elements ??= mount({
    refresh: () => {
      if (current?.backend === 'orca') void apply('local_orca_refresh', {});
      else void api.sync(true);
    },
    backend: () => { if (elements) void apply('local_chat_select_backend', { backend: elements.backend.value }); },
    identity: () => {
      if (!elements || !current) return;
      if (current.backend === 'orca') { void apply('local_orca_select_bot', { botId: elements.identity.value }); return; }
      if (elements.identity.value === CUSTOM_IDENTITY) {
        customDraft = true;
        renderHermesChatMenu(elements, current, CUSTOM_IDENTITY);
        return;
      }
      customDraft = false;
      void apply('local_hermes_set_cwd', { cwd: null });
    },
    custom: () => { if (elements) void apply('local_hermes_set_cwd', { cwd: elements.path.value.trim() || null }); },
    profile: () => {
      if (!elements || !current) return;
      void apply(current.backend === 'orca' ? 'local_orca_select_chat' : 'local_hermes_set_profile', current.backend === 'orca' ? { sessionId: elements.profile.value } : { profile: elements.profile.value || null });
    },
    hotkey: () => { if (elements) void apply('local_hermes_set_hotkey', { hotkey: elements.hotkeyInput.value.trim() }); },
    blur: () => { void apply('local_hermes_set_hide_on_blur', { enabled: !(current?.hideOnBlur ?? true) }); },
    openOrca: () => { void apply('local_orca_open', {}); },
    open: () => { void deps.invoke('local_chat_toggle').catch(() => {}); },
  }));
  const show = (status: HermesChatStatus): void => {
    current = status; customDraft = false;
    const mounted = el();
    if (mounted) renderHermesChatMenu(mounted, status);
  };
  const apply = async (command: string, args: Record<string, unknown>): Promise<void> => {
    try {
      await deps.invoke(command, args);
      show(await readStatus());
    } catch (error) {
      if (current) {
        current = { ...current, message: `${hermesChatMenuCopy().failedTitle}：${String(error)}` };
        const mounted = el();
        if (mounted) renderHermesChatMenu(mounted, current, customDraft ? CUSTOM_IDENTITY : '');
      }
    }
  };
  const ensureListener = (): void => {
    if (listening) return;
    listening = true;
    try {
      void listen<HermesChatStatus>('kuro-hermes-status', (event) => { if (event.payload) show(event.payload); }).catch(() => { listening = false; });
    } catch { listening = false; }
  };
  const api = {
    sync(force = false): Promise<void> | null {
      const mounted = el();
      if (!mounted) return null;
      ensureListener();
      if (current && !force) renderHermesChatMenu(mounted, current, customDraft ? CUSTOM_IDENTITY : '');
      if (inFlight) return inFlight;
      const at = now();
      if (!force && lastReadAt !== null && at - lastReadAt < READ_INTERVAL_MS) return null;
      lastReadAt = at;
      return (inFlight = (async () => {
        try { show(await readStatus()); }
        catch (error) { show({ ...UNAVAILABLE, supported: true, availability: 'offline', message: String(error) }); }
        finally { inFlight = null; }
      })());
    },
  };
  return api;
}

const defaultMenu = createHermesChatMenu({ invoke: (command, args) => invoke(command, args) });
export const syncHermesChatMenu = (): void => { void defaultMenu.sync(); };
