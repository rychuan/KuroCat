import { invoke } from '@tauri-apps/api/core';
import { orcaBridgeLabel, orcaBridgeMenuCopy, type OrcaBridgeMenuCopy } from './strings';

export type OrcaBridgeAvailability = 'ready' | 'not_loaded' | 'plugin_unavailable' | 'cli_missing' | 'status_unsupported' | 'error';

export interface OrcaBridgeStatus {
  availability: OrcaBridgeAvailability;
  embeddedVersion: string;
  installedVersion: string | null;
  runningVersion: string | null;
  scope: 'focused' | 'all' | null;
  focusedWorkspace: string | null;
  focusedWorkspaceId: string | null;
  message: string;
}

interface MenuElements {
  control: HTMLElement;
  state: HTMLElement;
  version: HTMLElement;
  scope: HTMLElement;
  focus: HTMLElement;
  message: HTMLElement;
  scopeButtons: HTMLButtonElement[];
  installButton: HTMLButtonElement;
  confirmBox: HTMLElement;
  confirmTitle: HTMLElement;
  confirmBody: HTMLElement;
  confirmPermissions: HTMLElement;
  confirmButton: HTMLButtonElement;
}

type Issue = { title: string; body: string; tone: 'warn' | 'error' } | null;

const READ_INTERVAL_MS = 10_000;

function issueFor(status: OrcaBridgeStatus, copy: OrcaBridgeMenuCopy): Issue {
  switch (status.availability) {
    case 'not_loaded':
      return { title: copy.notLoadedTitle, body: copy.notLoadedBody, tone: 'warn' };
    case 'cli_missing':
      return { title: copy.cliMissingTitle, body: copy.cliMissingBody, tone: 'error' };
    case 'plugin_unavailable':
      return { title: copy.unloadedTitle, body: copy.unloadedBody, tone: 'warn' };
    case 'status_unsupported':
      return status.message === 'restart_cat'
        ? { title: copy.restartTitle, body: copy.restartBody, tone: 'warn' }
        : { title: copy.reloadTitle, body: copy.reloadBody, tone: 'warn' };
    case 'error':
      return { title: copy.errorTitle, body: copy.errorBody, tone: 'error' };
    default:
      return null;
  }
}

function versionIssue(status: OrcaBridgeStatus, copy: OrcaBridgeMenuCopy): Issue {
  if (status.message === 'restart_cat') {
    return { title: copy.restartTitle, body: copy.restartBody, tone: 'warn' };
  }
  if (status.message === 'reload_bridge') {
    return { title: copy.reloadTitle, body: copy.reloadBody, tone: 'warn' };
  }
  return null;
}

function versionText(status: OrcaBridgeStatus): string {
  if (status.runningVersion) {
    return status.runningVersion === status.embeddedVersion
      ? status.runningVersion
      : `${status.runningVersion} → ${status.embeddedVersion}`;
  }
  if (status.installedVersion) {
    return status.installedVersion === status.embeddedVersion
      ? status.installedVersion
      : `${status.installedVersion} → ${status.embeddedVersion}`;
  }
  return status.embeddedVersion;
}

function render(elements: MenuElements, status: OrcaBridgeStatus, busy = false): void {
  const copy = orcaBridgeMenuCopy();
  const unavailable = status.availability !== 'ready';
  const issue = unavailable ? issueFor(status, copy) : versionIssue(status, copy);
  elements.control.dataset.state = busy ? 'switching' : issue ? status.message || status.availability : 'ready';
  elements.state.textContent = busy ? copy.switchBusy : issue?.title ?? copy.connected;
  elements.state.classList.toggle('is-warn', busy || issue?.tone === 'warn');
  elements.state.classList.toggle('is-error', !busy && issue?.tone === 'error');
  elements.version.textContent = versionText(status);
  elements.scope.textContent = !unavailable && status.scope
    ? copy.scopes[status.scope]
    : copy.unavailable;
  elements.focus.textContent = !unavailable
    ? status.focusedWorkspace ?? status.focusedWorkspaceId ?? copy.noFocus
    : copy.unavailable;
  for (const button of elements.scopeButtons) {
    button.disabled = unavailable || busy;
    const active = !unavailable && button.dataset.scope === status.scope;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  elements.installButton.hidden = status.availability !== 'not_loaded';
  elements.installButton.disabled = false;
  elements.confirmBox.hidden = true;
  elements.confirmButton.disabled = false;
  elements.message.hidden = busy || !issue;
  elements.message.textContent = busy ? '' : issue?.body ?? '';
}

function renderSwitchError(elements: MenuElements): void {
  const copy = orcaBridgeMenuCopy();
  elements.control.dataset.state = 'error';
  elements.state.textContent = copy.switchFailedTitle;
  elements.state.classList.toggle('is-warn', false);
  elements.state.classList.toggle('is-error', true);
  elements.message.hidden = false;
  elements.message.textContent = copy.switchFailedBody;
}

function renderInstallError(elements: MenuElements): void {
  const copy = orcaBridgeMenuCopy();
  elements.control.dataset.state = 'error';
  elements.state.textContent = copy.installFailedTitle;
  elements.state.classList.toggle('is-warn', false);
  elements.state.classList.toggle('is-error', true);
  elements.message.hidden = false;
  elements.message.textContent = copy.installFailedBody;
  elements.installButton.hidden = false;
  elements.installButton.disabled = false;
  elements.confirmBox.hidden = true;
}

function renderInstallConfirm(elements: MenuElements, busy: boolean): void {
  const copy = orcaBridgeMenuCopy();
  elements.control.dataset.state = busy ? 'installing' : 'confirming';
  elements.state.textContent = busy ? copy.installWorking : copy.installConfirmTitle;
  elements.state.classList.toggle('is-warn', true);
  elements.state.classList.toggle('is-error', false);
  elements.installButton.hidden = true;
  elements.installButton.disabled = true;
  elements.confirmBox.hidden = false;
  elements.confirmTitle.textContent = busy ? copy.installWorking : copy.installConfirmTitle;
  elements.confirmBody.textContent = copy.installConfirmBody;
  elements.confirmButton.textContent = busy ? copy.installWorking : copy.installConfirmAction;
  elements.confirmButton.disabled = busy;
  elements.message.hidden = true;
  elements.message.textContent = '';
}

function makeElement(tag: string, id: string, className: string, text = ''): HTMLElement {
  const element = document.createElement(tag);
  element.id = id;
  element.className = className;
  element.textContent = text;
  return element;
}

function makeField(id: string, label: string): { item: HTMLElement; value: HTMLElement } {
  const item = makeElement('div', '', 'orca-bridge-item');
  item.appendChild(makeElement('span', '', 'orca-bridge-key', label));
  const value = makeElement('span', id, 'orca-bridge-value', '…');
  item.appendChild(value);
  return { item, value };
}

function mount(onScope: (scope: 'focused' | 'all') => void, onInstall: () => void): MenuElements | null {
  const existing = document.getElementById('orca-bridge-control');
  if (existing) {
    return {
      control: existing,
      state: document.getElementById('orca-bridge-state')!,
      version: document.getElementById('orca-bridge-version')!,
      scope: document.getElementById('orca-bridge-scope')!,
      focus: document.getElementById('orca-bridge-focus')!,
      message: document.getElementById('orca-bridge-message')!,
      scopeButtons: (['focused', 'all'] as const).map(
        (scope) => document.getElementById(`orca-bridge-scope-${scope}`) as HTMLButtonElement,
      ),
      installButton: document.getElementById('orca-bridge-install') as HTMLButtonElement,
      confirmBox: document.getElementById('orca-bridge-confirm')!,
      confirmTitle: document.getElementById('orca-bridge-confirm-title')!,
      confirmBody: document.getElementById('orca-bridge-confirm-body')!,
      confirmPermissions: document.getElementById('orca-bridge-permissions')!,
      confirmButton: document.getElementById('orca-bridge-confirm-action') as HTMLButtonElement,
    };
  }
  const row = document.getElementById('btn-copy-orca')?.parentElement;
  const host = row?.parentElement;
  if (!row || !host) return null;
  const copy = orcaBridgeMenuCopy();
  const control = makeElement('section', 'orca-bridge-control', 'orca-bridge-card');
  control.setAttribute('aria-live', 'polite');
  const head = makeElement('div', '', 'orca-bridge-head');
  head.appendChild(makeElement('span', '', 'orca-bridge-name', orcaBridgeLabel()));
  const state = makeElement('span', 'orca-bridge-state', 'orca-bridge-state');
  head.appendChild(state);
  control.appendChild(head);
  const grid = makeElement('div', '', 'orca-bridge-grid');
  const version = makeField('orca-bridge-version', copy.versionLabel);
  const scope = makeField('orca-bridge-scope', copy.scopeLabel);
  const focus = makeField('orca-bridge-focus', copy.focusLabel);
  focus.item.classList.add('is-wide');
  grid.append(version.item, scope.item, focus.item);
  control.appendChild(grid);
  const scopeRow = makeElement('div', '', 'orca-bridge-scope-row');
  scopeRow.appendChild(makeElement('span', '', 'orca-bridge-scope-label', copy.switchLabel));
  const segments = makeElement('div', '', 'orca-bridge-segments');
  segments.setAttribute('role', 'group');
  segments.setAttribute('aria-label', copy.switchLabel);
  const scopeButtons = (['focused', 'all'] as const).map((scope) => {
    const button = makeElement(
      'button',
      `orca-bridge-scope-${scope}`,
      'orca-bridge-segment',
      copy.scopes[scope],
    ) as HTMLButtonElement;
    button.type = 'button';
    button.disabled = true;
    button.dataset.scope = scope;
    button.addEventListener('click', () => onScope(scope));
    segments.appendChild(button);
    return button;
  });
  scopeRow.appendChild(segments);
  control.appendChild(scopeRow);
  const message = makeElement('p', 'orca-bridge-message', 'orca-bridge-message');
  message.hidden = true;
  control.appendChild(message);
  const installButton = makeElement(
    'button', 'orca-bridge-install', 'orca-bridge-install', copy.installButton,
  ) as HTMLButtonElement;
  installButton.type = 'button';
  installButton.hidden = true;
  installButton.addEventListener('click', onInstall);
  control.appendChild(installButton);
  const confirmBox = makeElement('div', 'orca-bridge-confirm', 'orca-bridge-confirm');
  confirmBox.hidden = true;
  const confirmTitle = makeElement('div', 'orca-bridge-confirm-title', 'orca-bridge-confirm-title');
  const confirmBody = makeElement('p', 'orca-bridge-confirm-body', 'orca-bridge-confirm-body');
  const confirmPermissions = makeElement('div', 'orca-bridge-permissions', 'orca-bridge-permissions');
  for (const permission of [copy.permissions.agent, copy.permissions.workspace, copy.permissions.settings]) {
    confirmPermissions.appendChild(makeElement('span', '', 'orca-bridge-permission', permission));
  }
  const confirmButton = makeElement(
    'button', 'orca-bridge-confirm-action', 'orca-bridge-confirm-action', copy.installConfirmAction,
  ) as HTMLButtonElement;
  confirmButton.type = 'button';
  confirmButton.addEventListener('click', onInstall);
  confirmBox.append(confirmTitle, confirmBody, confirmPermissions, confirmButton);
  control.appendChild(confirmBox);
  host.insertBefore(control, row.nextSibling);
  const copyButton = document.getElementById('btn-copy-orca') as HTMLButtonElement;
  control.appendChild(copyButton);
  const copyHint = document.getElementById('orca-copy-hint');
  if (copyHint && !copyHint.classList.contains('copied')) copyHint.textContent = copy.copyButton;
  return {
    control, state, version: version.value, scope: scope.value, focus: focus.value, message,
    scopeButtons, installButton, confirmBox, confirmTitle, confirmBody, confirmPermissions, confirmButton,
  };
}

export function createOrcaBridgeMenu(deps: {
  invoke: (command: string, args?: { mode: 'focused' | 'all' }) => Promise<OrcaBridgeStatus>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let lastReadAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  let switchInFlight: Promise<void> | null = null;
  let installInFlight: Promise<void> | null = null;
  let confirmUntil: number | null = null;
  let currentStatus: OrcaBridgeStatus | null = null;

  const onScope = (scope: 'focused' | 'all'): void => {
    void switchScope(scope);
  };
  const onInstall = (): void => {
    void installBridge();
  };
  const showCurrent = (status: OrcaBridgeStatus): void => {
    const elements = mount(onScope, onInstall);
    if (!elements) return;
    confirmUntil = null;
    currentStatus = status;
    render(elements, status, switchInFlight !== null);
  };

  function installBridge(): Promise<void> | null {
    if (installInFlight) return installInFlight;
    if (!currentStatus || currentStatus.availability !== 'not_loaded') return null;
    const elements = mount(onScope, onInstall);
    if (!elements) return null;
    const at = now();
    if (confirmUntil === null || at >= confirmUntil) {
      confirmUntil = at + 3_000;
      render(elements, currentStatus);
      renderInstallConfirm(elements, false);
      return null;
    }
    confirmUntil = null;
    const previous = currentStatus;
    render(elements, previous);
    renderInstallConfirm(elements, true);
    installInFlight = (async () => {
      try {
        const status = await deps.invoke('local_orca_bridge_install');
        installInFlight = null;
        if (status.availability === 'error') {
          showCurrent(previous);
          const current = mount(onScope, onInstall);
          if (current) renderInstallError(current);
        } else {
          showCurrent(status);
        }
      } catch {
        installInFlight = null;
        showCurrent(previous);
        const current = mount(onScope, onInstall);
        if (current) renderInstallError(current);
      } finally {
        installInFlight = null;
      }
    })();
    return installInFlight;
  }

  function switchScope(scope: 'focused' | 'all'): Promise<void> | null {
    if (switchInFlight) return switchInFlight;
    if (installInFlight || inFlight || !currentStatus || currentStatus.availability !== 'ready') return null;
    const previous = currentStatus;
    const elements = mount(onScope, onInstall);
    if (!elements) return null;
    render(elements, previous, true);
    switchInFlight = (async () => {
      try {
        const status = await deps.invoke('local_orca_bridge_set_scope', { mode: scope });
        switchInFlight = null;
        showCurrent(status);
      } catch {
        switchInFlight = null;
        const current = mount(onScope, onInstall);
        if (current) {
          render(current, previous);
          renderSwitchError(current);
        }
      } finally {
        switchInFlight = null;
      }
    })();
    return switchInFlight;
  }

  return {
    sync(orcaHint: HTMLElement | null): Promise<void> | null {
      if (orcaHint && !orcaHint.classList.contains('copied')) {
        orcaHint.textContent = orcaBridgeMenuCopy().copyButton;
      }
      const elements = mount(onScope, onInstall);
      if (!elements) return null;
      if (switchInFlight) return switchInFlight;
      if (installInFlight) return installInFlight;
      if (inFlight) return inFlight;
      const startedAt = now();
      if (confirmUntil !== null && startedAt >= confirmUntil && currentStatus) {
        confirmUntil = null;
        render(elements, currentStatus);
      }
      if (lastReadAt !== null && startedAt - lastReadAt < READ_INTERVAL_MS) return null;
      lastReadAt = startedAt;
      inFlight = (async () => {
        try {
          showCurrent(await deps.invoke('local_orca_bridge_status'));
        } catch {
          showCurrent({
            availability: 'error',
            embeddedVersion: '…',
            installedVersion: null,
            runningVersion: null,
            scope: null,
            focusedWorkspace: null,
            focusedWorkspaceId: null,
            message: 'request_failed',
          });
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    },
    currentStatus: () => currentStatus,
  };
}

const defaultMenu = createOrcaBridgeMenu({
  invoke: (command, args) => invoke<OrcaBridgeStatus>(command, args),
});

export function syncOrcaBridgeMenu(orcaHint: HTMLElement | null): void {
  void defaultMenu.sync(orcaHint);
}

export function currentOrcaBridgeMenuStatus(): OrcaBridgeStatus | null {
  return defaultMenu.currentStatus();
}
