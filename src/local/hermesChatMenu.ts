import { invoke } from '@tauri-apps/api/core';
import { hermesChatMenuCopy } from './strings';

export interface HermesChatChoice { id: string; name: string }

export interface HermesChatIdentity { botName: string; cwd: string; profile: string }

export type HermesChatAvailability = 'unsupported' | 'cli_missing' | 'idle' | 'connecting' | 'ready' | 'busy' | 'offline';

export interface HermesChatStatus {
  supported: boolean; availability: HermesChatAvailability; message: string; identity: HermesChatIdentity;
  bots: HermesChatChoice[]; profiles: HermesChatChoice[]; askEnabled: boolean; hideOnBlur: boolean; general: boolean; messageCount: number;
}

/** The identity select offers the general assistant, every Hermes bot and a custom folder. */
export const CUSTOM_IDENTITY = '__custom__';

interface MenuElements {
  control: HTMLElement; state: HTMLElement; identity: HTMLSelectElement; custom: HTMLElement; path: HTMLInputElement; apply: HTMLButtonElement;
  profile: HTMLSelectElement; blurSwitch: HTMLButtonElement; message: HTMLElement; open: HTMLButtonElement;
}

interface Handlers { identity: () => void; custom: () => void; profile: () => void; blur: () => void; open: () => void }

const READ_INTERVAL_MS = 10_000;
const UNAVAILABLE: HermesChatStatus = {
  supported: false, availability: 'unsupported', message: '', identity: { botName: '', cwd: '', profile: 'default' },
  bots: [], profiles: [], askEnabled: false, hideOnBlur: true, general: true, messageCount: 0,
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
  const wanted = entries.some((entry) => entry.value === selected) ? selected : entries[0].value;
  select.replaceChildren(...entries.map((entry) => option(entry.value, entry.text)));
  select.value = wanted;
}

/** Which identity option the stored working directory maps to. */
export function identitySelection(status: HermesChatStatus): string {
  if (status.general) return '';
  return status.bots.some((bot) => bot.id === status.identity.cwd) ? status.identity.cwd : CUSTOM_IDENTITY;
}

export function menuMessage(status: HermesChatStatus): string {
  const copy = hermesChatMenuCopy();
  if (!status.supported) return copy.unsupportedBody;
  if (status.availability === 'cli_missing') return copy.cliMissingBody;
  if (status.availability === 'busy') return copy.busyBody;
  if (!status.askEnabled) return copy.askOffBody;
  return status.message;
}

function mount(handlers: Handlers): MenuElements | null {
  const existing = document.getElementById('hermes-chat-control');
  if (existing) {
    const byId = (id: string) => document.getElementById(id)!;
    return {
      control: existing, state: byId('hermes-chat-state'), identity: byId('hermes-chat-identity') as HTMLSelectElement,
      custom: byId('hermes-chat-custom'), path: byId('hermes-chat-path') as HTMLInputElement, apply: byId('hermes-chat-apply') as HTMLButtonElement,
      profile: byId('hermes-chat-profile') as HTMLSelectElement, blurSwitch: byId('sw-hermes-chat-blur') as HTMLButtonElement,
      message: byId('hermes-chat-message'), open: byId('hermes-chat-open') as HTMLButtonElement,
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
  const state = makeEl('span', 'hermes-chat-state', '…');
  state.id = 'hermes-chat-state';
  head.append(makeEl('span', 'hermes-chat-name', copy.title), state);
  const grid = makeEl('div', 'hermes-chat-grid');
  const identity = makeEl('select', 'hermes-chat-select') as HTMLSelectElement;
  identity.id = 'hermes-chat-identity';
  identity.addEventListener('change', handlers.identity);
  const identityItem = makeEl('label', 'hermes-chat-item');
  identityItem.append(makeEl('span', 'hermes-chat-key', copy.identityLabel), identity);
  const profile = makeEl('select', 'hermes-chat-select') as HTMLSelectElement;
  profile.id = 'hermes-chat-profile';
  profile.addEventListener('change', handlers.profile);
  const profileItem = makeEl('label', 'hermes-chat-item');
  profileItem.append(makeEl('span', 'hermes-chat-key', copy.profileLabel), profile);
  grid.append(identityItem, profileItem);
  const custom = makeEl('div', 'hermes-chat-custom');
  custom.id = 'hermes-chat-custom';
  const path = makeEl('input', 'nametag-input hermes-chat-path') as HTMLInputElement;
  path.id = 'hermes-chat-path';
  path.type = 'text';
  path.placeholder = copy.customPlaceholder;
  path.setAttribute('aria-label', copy.customIdentity);
  path.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    handlers.custom();
  });
  const apply = makeEl('button', 'inline-wardrobe-mini-btn hermes-chat-apply', copy.apply) as HTMLButtonElement;
  apply.id = 'hermes-chat-apply';
  apply.type = 'button';
  apply.addEventListener('click', handlers.custom);
  custom.hidden = true;
  custom.append(path, apply);
  const blurSwitch = makeEl('button', 'toggle-row hermes-chat-toggle') as HTMLButtonElement;
  blurSwitch.id = 'sw-hermes-chat-blur';
  blurSwitch.type = 'button';
  blurSwitch.setAttribute('role', 'switch');
  blurSwitch.addEventListener('click', handlers.blur);
  const track = makeEl('span', 'toggle-track');
  track.setAttribute('aria-hidden', 'true');
  track.appendChild(makeEl('span', 'toggle-thumb'));
  blurSwitch.append(makeEl('span', 'toggle-label', copy.hideOnBlur), track);
  const message = makeEl('p', 'hermes-chat-message');
  message.id = 'hermes-chat-message';
  message.hidden = true;
  const open = makeEl('button', 'mcp-copy-btn hermes-chat-open', copy.open) as HTMLButtonElement;
  open.id = 'hermes-chat-open';
  open.type = 'button';
  open.addEventListener('click', handlers.open);
  control.append(head, grid, custom, blurSwitch, message, open, makeEl('p', 'hermes-chat-tip', copy.tip));
  body.insertBefore(control, anchor.nextSibling);
  return { control, state, identity, custom, path, apply, profile, blurSwitch, message, open };
}

export function renderHermesChatMenu(el: MenuElements, status: HermesChatStatus, selectionOverride = ''): void {
  const copy = hermesChatMenuCopy();
  const available = status.supported && status.availability !== 'cli_missing';
  const busy = status.availability === 'busy';
  const selection = selectionOverride || identitySelection(status);
  el.control.dataset.state = status.availability;
  el.state.textContent = status.availability === 'cli_missing' ? copy.states.cliMissing : copy.states[status.availability];
  el.state.classList.toggle('is-warn', busy || status.availability === 'connecting' || status.availability === 'offline');
  el.state.classList.toggle('is-error', status.availability === 'cli_missing' || status.availability === 'unsupported');
  fillSelect(
    el.identity,
    [{ value: '', text: copy.generalIdentity }, ...status.bots.map((bot) => ({ value: bot.id, text: bot.name })), { value: CUSTOM_IDENTITY, text: copy.customIdentity }],
    selection,
  );
  el.custom.hidden = selection !== CUSTOM_IDENTITY;
  if (selection === CUSTOM_IDENTITY && document.activeElement !== el.path) el.path.value = status.identity.cwd;
  fillSelect(
    el.profile,
    [{ value: '', text: copy.profileDefault }, ...status.profiles.map((profile) => ({ value: profile.id, text: profile.name }))],
    status.identity.profile === 'default' ? '' : status.identity.profile,
  );
  el.blurSwitch.setAttribute('aria-checked', String(status.hideOnBlur));
  el.blurSwitch.classList.toggle('is-on', status.hideOnBlur);
  const disabled = !available || busy;
  el.identity.disabled = disabled;
  el.profile.disabled = disabled || status.profiles.length === 0;
  el.path.disabled = disabled;
  el.apply.disabled = disabled;
  el.blurSwitch.disabled = !status.supported;
  el.open.disabled = !available;
  const text = menuMessage(status);
  el.message.hidden = !text;
  el.message.textContent = text;
  el.message.classList.toggle('is-error', Boolean(status.message));
}

export function createHermesChatMenu(deps: {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<HermesChatStatus>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let elements: MenuElements | null = null;
  let lastReadAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  let current: HermesChatStatus | null = null;
  // Choosing "custom folder" must survive the redraw until the folder is applied.
  let customDraft = false;
  const el = (): MenuElements | null =>
    (elements ??= mount({
      identity: () => {
        if (!elements) return;
        if (elements.identity.value === CUSTOM_IDENTITY) {
          customDraft = true;
          if (current) renderHermesChatMenu(elements, current, CUSTOM_IDENTITY);
          return;
        }
        customDraft = false;
        void apply('local_hermes_set_cwd', { cwd: elements.identity.value || null });
      },
      custom: () => { if (elements) void apply('local_hermes_set_cwd', { cwd: elements.path.value.trim() || null }); },
      profile: () => { if (elements) void apply('local_hermes_set_profile', { profile: elements.profile.value || null }); },
      blur: () => { void apply('local_hermes_set_hide_on_blur', { enabled: !(current?.hideOnBlur ?? true) }); },
      open: () => { void deps.invoke('local_chat_toggle').catch(() => {}); },
    }));
  const show = (status: HermesChatStatus): void => {
    current = status;
    customDraft = false;
    const mounted = el();
    if (mounted) renderHermesChatMenu(mounted, status);
  };
  const apply = async (command: string, args: Record<string, unknown>): Promise<void> => {
    try {
      show(await deps.invoke(command, args));
    } catch (error) {
      if (current) {
        current = { ...current, message: `${hermesChatMenuCopy().failedTitle}：${String(error)}` };
        const mounted = el();
        if (mounted) renderHermesChatMenu(mounted, current, customDraft ? CUSTOM_IDENTITY : '');
      }
    }
  };
  return {
    sync(): Promise<void> | null {
      if (!el()) return null;
      if (inFlight) return inFlight;
      const at = now();
      if (lastReadAt !== null && at - lastReadAt < READ_INTERVAL_MS) return null;
      lastReadAt = at;
      return (inFlight = (async () => {
        try {
          show(await deps.invoke('local_hermes_status'));
        } catch (error) {
          show({ ...UNAVAILABLE, supported: true, availability: 'offline', message: String(error) });
        } finally {
          inFlight = null;
        }
      })());
    },
  };
}

const defaultMenu = createHermesChatMenu({ invoke: (command, args) => invoke<HermesChatStatus>(command, args) });
export const syncHermesChatMenu = (): void => { void defaultMenu.sync(); };
