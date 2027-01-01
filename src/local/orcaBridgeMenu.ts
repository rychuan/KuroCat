import { invoke } from '@tauri-apps/api/core';
import { orcaBridgeLabel, orcaBridgeMenuCopy, type OrcaBridgeMenuCopy } from './strings';

export type OrcaBridgeAvailability = 'ready' | 'not_loaded' | 'plugin_unavailable' | 'cli_missing' | 'status_unsupported' | 'error';

export interface OrcaBridgeStatus {
  availability: OrcaBridgeAvailability; embeddedVersion: string; installedVersion: string | null; runningVersion: string | null;
  scope: 'focused' | 'all' | null; focusedWorkspace: string | null; focusedWorkspaceId: string | null; message: string;
}

interface MenuElements {
  control: HTMLElement; state: HTMLElement; title: HTMLElement; focus: HTMLElement; message: HTMLElement;
  scopeButtons: HTMLButtonElement[]; installButton: HTMLButtonElement;
  confirmBox: HTMLElement; confirmTitle: HTMLElement; confirmBody: HTMLElement; confirmPermissions: HTMLElement; confirmButton: HTMLButtonElement;
}

type Issue = { title: string; body: string; tone: 'warn' | 'error' } | null;
const READ_INTERVAL_MS = 10_000;

const versionIssue = (s: OrcaBridgeStatus, c: OrcaBridgeMenuCopy): Issue =>
  s.message === 'restart_cat' ? { title: c.restartTitle, body: c.restartBody, tone: 'warn' }
  : s.message === 'reload_bridge' ? { title: c.reloadTitle, body: c.reloadBody, tone: 'warn' } : null;

function issueFor(s: OrcaBridgeStatus, c: OrcaBridgeMenuCopy): Issue {
  switch (s.availability) {
    case 'not_loaded': return { title: c.notLoadedTitle, body: c.notLoadedBody, tone: 'warn' };
    case 'cli_missing': return { title: c.cliMissingTitle, body: c.cliMissingBody, tone: 'error' };
    case 'plugin_unavailable': return { title: c.unloadedTitle, body: c.unloadedBody, tone: 'warn' };
    case 'status_unsupported': return s.message === 'restart_cat' ? { title: c.restartTitle, body: c.restartBody, tone: 'warn' } : { title: c.reloadTitle, body: c.reloadBody, tone: 'warn' };
    case 'error': return { title: c.errorTitle, body: c.errorBody, tone: 'error' };
    default: return null;
  }
}

const versionText = (s: OrcaBridgeStatus): string => {
  const v = s.runningVersion || s.installedVersion;
  return v && v !== s.embeddedVersion ? `${v} → ${s.embeddedVersion}` : v || s.embeddedVersion;
};

function render(el: MenuElements, status: OrcaBridgeStatus, busy = false): void {
  const copy = orcaBridgeMenuCopy(), unavailable = status.availability !== 'ready';
  const issue = unavailable ? issueFor(status, copy) : versionIssue(status, copy);
  el.control.dataset.state = busy ? 'switching' : issue ? status.message || status.availability : 'ready';
  el.state.textContent = busy ? copy.switchBusy : issue?.title ?? copy.connected;
  el.state.classList.toggle('is-warn', busy || issue?.tone === 'warn');
  el.state.classList.toggle('is-error', !busy && issue?.tone === 'error');
  const titleVer = !unavailable && (status.runningVersion || status.installedVersion) ? versionText(status) : null;
  el.title.textContent = titleVer ? `${orcaBridgeLabel()}（${titleVer}）` : orcaBridgeLabel();
  el.focus.textContent = !unavailable ? status.focusedWorkspace ?? status.focusedWorkspaceId ?? copy.noFocus : copy.unavailable;
  for (const btn of el.scopeButtons) {
    btn.disabled = unavailable || busy;
    const active = !unavailable && btn.dataset.scope === status.scope;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  el.installButton.hidden = status.availability !== 'not_loaded';
  el.installButton.disabled = false;
  el.confirmBox.hidden = true;
  el.confirmButton.disabled = false;
  el.message.hidden = busy || !issue;
  el.message.textContent = busy ? '' : issue?.body ?? '';
}

function renderError(el: MenuElements, title: string, body: string, restoreInstall = false): void {
  el.control.dataset.state = 'error';
  el.state.textContent = title;
  el.state.classList.toggle('is-warn', false);
  el.state.classList.toggle('is-error', true);
  el.message.hidden = false;
  el.message.textContent = body;
  if (restoreInstall) { el.installButton.hidden = false; el.installButton.disabled = false; el.confirmBox.hidden = true; }
}

function renderInstallConfirm(el: MenuElements, busy: boolean): void {
  const c = orcaBridgeMenuCopy();
  el.control.dataset.state = busy ? 'installing' : 'confirming';
  el.state.textContent = busy ? c.installWorking : c.installConfirmTitle;
  el.state.classList.toggle('is-warn', true);
  el.state.classList.toggle('is-error', false);
  el.installButton.hidden = true; el.installButton.disabled = true; el.confirmBox.hidden = false;
  el.confirmTitle.textContent = busy ? c.installWorking : c.installConfirmTitle;
  el.confirmBody.textContent = c.installConfirmBody;
  el.confirmButton.textContent = busy ? c.installWorking : c.installConfirmAction;
  el.confirmButton.disabled = busy;
  el.message.hidden = true; el.message.textContent = '';
}

function makeEl(tag: string, id: string, className: string, text = ''): HTMLElement {
  const el = document.createElement(tag);
  el.id = id; el.className = className; el.textContent = text;
  return el;
}

function mount(onScope: (scope: 'focused' | 'all') => void, onInstall: () => void): MenuElements | null {
  const existing = document.getElementById('orca-bridge-control');
  if (existing) {
    const byId = (id: string) => document.getElementById(id)!;
    return {
      control: existing, state: byId('orca-bridge-state'), title: byId('orca-bridge-title'), focus: byId('orca-bridge-focus'), message: byId('orca-bridge-message'),
      scopeButtons: (['focused', 'all'] as const).map((s) => byId(`orca-bridge-scope-${s}`) as HTMLButtonElement),
      installButton: byId('orca-bridge-install') as HTMLButtonElement, confirmBox: byId('orca-bridge-confirm'),
      confirmTitle: byId('orca-bridge-confirm-title'), confirmBody: byId('orca-bridge-confirm-body'),
      confirmPermissions: byId('orca-bridge-permissions'), confirmButton: byId('orca-bridge-confirm-action') as HTMLButtonElement,
    };
  }
  const row = document.getElementById('btn-copy-orca')?.parentElement, host = row?.parentElement;
  if (!row || !host) return null;
  const copy = orcaBridgeMenuCopy();
  const control = makeEl('section', 'orca-bridge-control', 'orca-bridge-card');
  control.setAttribute('aria-live', 'polite');
  const head = makeEl('div', '', 'orca-bridge-head');
  const title = makeEl('span', 'orca-bridge-title', 'orca-bridge-name', orcaBridgeLabel());
  const state = makeEl('span', 'orca-bridge-state', 'orca-bridge-state');
  head.append(title, state);
  const grid = makeEl('div', '', 'orca-bridge-grid');
  const focusItem = makeEl('div', '', 'orca-bridge-item');
  focusItem.classList.add('is-wide');
  const focus = makeEl('span', 'orca-bridge-focus', 'orca-bridge-value', '…');
  focusItem.append(makeEl('span', '', 'orca-bridge-key', copy.focusLabel), focus);
  grid.append(focusItem);
  const scopeRow = makeEl('div', '', 'orca-bridge-scope-row');
  const segments = makeEl('div', '', 'orca-bridge-segments');
  segments.setAttribute('role', 'group'); segments.setAttribute('aria-label', copy.switchLabel);
  const scopeButtons = (['focused', 'all'] as const).map((scope) => {
    const btn = makeEl('button', `orca-bridge-scope-${scope}`, 'orca-bridge-segment', copy.scopes[scope]) as HTMLButtonElement;
    btn.type = 'button'; btn.disabled = true; btn.dataset.scope = scope;
    btn.addEventListener('click', () => onScope(scope));
    segments.appendChild(btn);
    return btn;
  });
  scopeRow.append(makeEl('span', '', 'orca-bridge-scope-label', copy.switchLabel), segments);
  const message = makeEl('p', 'orca-bridge-message', 'orca-bridge-message'); message.hidden = true;
  const installButton = makeEl('button', 'orca-bridge-install', 'orca-bridge-install', copy.installButton) as HTMLButtonElement;
  installButton.type = 'button'; installButton.hidden = true; installButton.addEventListener('click', onInstall);
  const confirmBox = makeEl('div', 'orca-bridge-confirm', 'orca-bridge-confirm'); confirmBox.hidden = true;
  const confirmTitle = makeEl('div', 'orca-bridge-confirm-title', 'orca-bridge-confirm-title');
  const confirmBody = makeEl('p', 'orca-bridge-confirm-body', 'orca-bridge-confirm-body');
  const confirmPermissions = makeEl('div', 'orca-bridge-permissions', 'orca-bridge-permissions');
  for (const p of [copy.permissions.agent, copy.permissions.workspace, copy.permissions.settings]) confirmPermissions.appendChild(makeEl('span', '', 'orca-bridge-permission', p));
  const confirmButton = makeEl('button', 'orca-bridge-confirm-action', 'orca-bridge-confirm-action', copy.installConfirmAction) as HTMLButtonElement;
  confirmButton.type = 'button'; confirmButton.addEventListener('click', onInstall);
  confirmBox.append(confirmTitle, confirmBody, confirmPermissions, confirmButton);
  control.append(head, grid, scopeRow, message, installButton, confirmBox);
  host.insertBefore(control, row.nextSibling);
  control.appendChild(document.getElementById('btn-copy-orca') as HTMLButtonElement);
  const copyHint = document.getElementById('orca-copy-hint');
  if (copyHint && !copyHint.classList.contains('copied')) copyHint.textContent = copy.copyButton;
  return { control, state, title, focus, message, scopeButtons, installButton, confirmBox, confirmTitle, confirmBody, confirmPermissions, confirmButton };
}

export function createOrcaBridgeMenu(deps: { invoke: (command: string, args?: { mode: 'focused' | 'all' }) => Promise<OrcaBridgeStatus>; now?: () => number }) {
  const now = deps.now ?? Date.now;
  let lastReadAt: number | null = null, confirmUntil: number | null = null, currentStatus: OrcaBridgeStatus | null = null;
  let inFlight: Promise<void> | null = null, switchInFlight: Promise<void> | null = null, installInFlight: Promise<void> | null = null;
  const onScope = (scope: 'focused' | 'all') => { void switchScope(scope); };
  const onInstall = () => { void installBridge(); };
  const showCurrent = (status: OrcaBridgeStatus) => {
    const el = mount(onScope, onInstall);
    if (!el) return;
    confirmUntil = null; currentStatus = status; render(el, status, switchInFlight !== null);
  };
  const showInstallFail = (previous: OrcaBridgeStatus) => {
    showCurrent(previous);
    const cur = mount(onScope, onInstall), c = orcaBridgeMenuCopy();
    if (cur) renderError(cur, c.installFailedTitle, c.installFailedBody, true);
  };

  function installBridge(): Promise<void> | null {
    if (installInFlight) return installInFlight;
    if (!currentStatus || currentStatus.availability !== 'not_loaded') return null;
    const el = mount(onScope, onInstall);
    if (!el) return null;
    const at = now();
    if (confirmUntil === null || at >= confirmUntil) {
      confirmUntil = at + 3_000; render(el, currentStatus); renderInstallConfirm(el, false); return null;
    }
    confirmUntil = null;
    const previous = currentStatus;
    render(el, previous); renderInstallConfirm(el, true);
    return (installInFlight = (async () => {
      try {
        const status = await deps.invoke('local_orca_bridge_install');
        installInFlight = null;
        status.availability === 'error' ? showInstallFail(previous) : showCurrent(status);
      } catch { installInFlight = null; showInstallFail(previous); }
      finally { installInFlight = null; }
    })());
  }

  function switchScope(scope: 'focused' | 'all'): Promise<void> | null {
    if (switchInFlight) return switchInFlight;
    if (installInFlight || inFlight || !currentStatus || currentStatus.availability !== 'ready') return null;
    const previous = currentStatus, el = mount(onScope, onInstall);
    if (!el) return null;
    render(el, previous, true);
    return (switchInFlight = (async () => {
      try { const status = await deps.invoke('local_orca_bridge_set_scope', { mode: scope }); switchInFlight = null; showCurrent(status); }
      catch {
        switchInFlight = null;
        const cur = mount(onScope, onInstall), c = orcaBridgeMenuCopy();
        if (cur) { render(cur, previous); renderError(cur, c.switchFailedTitle, c.switchFailedBody); }
      } finally { switchInFlight = null; }
    })());
  }

  return {
    sync(orcaHint: HTMLElement | null): Promise<void> | null {
      if (orcaHint && !orcaHint.classList.contains('copied')) orcaHint.textContent = orcaBridgeMenuCopy().copyButton;
      const el = mount(onScope, onInstall);
      if (!el) return null;
      if (switchInFlight || installInFlight || inFlight) return switchInFlight ?? installInFlight ?? inFlight;
      const startedAt = now();
      if (confirmUntil !== null && startedAt >= confirmUntil && currentStatus) { confirmUntil = null; render(el, currentStatus); }
      if (lastReadAt !== null && startedAt - lastReadAt < READ_INTERVAL_MS) return null;
      lastReadAt = startedAt;
      return (inFlight = (async () => {
        try { showCurrent(await deps.invoke('local_orca_bridge_status')); }
        catch { showCurrent({ availability: 'error', embeddedVersion: '…', installedVersion: null, runningVersion: null, scope: null, focusedWorkspace: null, focusedWorkspaceId: null, message: 'request_failed' }); }
        finally { inFlight = null; }
      })());
    },
    currentStatus: () => currentStatus,
  };
}

const defaultMenu = createOrcaBridgeMenu({ invoke: (command, args) => invoke<OrcaBridgeStatus>(command, args) });
export const syncOrcaBridgeMenu = (orcaHint: HTMLElement | null): void => { void defaultMenu.sync(orcaHint); };
export const currentOrcaBridgeMenuStatus = (): OrcaBridgeStatus | null => defaultMenu.currentStatus();
