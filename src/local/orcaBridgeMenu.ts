import { invoke } from '@tauri-apps/api/core';
import { orcaBridgeLabel, orcaBridgeMenuCopy, type OrcaBridgeMenuCopy } from './strings';

export type OrcaBridgeAvailability = 'ready' | 'plugin_unavailable' | 'cli_missing' | 'status_unsupported' | 'error';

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
}

type Issue = { title: string; body: string; tone: 'warn' | 'error' } | null;

const READ_INTERVAL_MS = 10_000;

function issueFor(status: OrcaBridgeStatus, copy: OrcaBridgeMenuCopy): Issue {
  switch (status.availability) {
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

function render(elements: MenuElements, status: OrcaBridgeStatus): void {
  const copy = orcaBridgeMenuCopy();
  const unavailable = status.availability !== 'ready';
  const issue = unavailable ? issueFor(status, copy) : versionIssue(status, copy);
  elements.control.dataset.state = issue ? status.message || status.availability : 'ready';
  elements.state.textContent = issue?.title ?? copy.connected;
  elements.state.classList.toggle('is-warn', issue?.tone === 'warn');
  elements.state.classList.toggle('is-error', issue?.tone === 'error');
  elements.version.textContent = versionText(status);
  elements.scope.textContent = !unavailable && status.scope
    ? copy.scopes[status.scope]
    : copy.unavailable;
  elements.focus.textContent = !unavailable
    ? status.focusedWorkspace ?? status.focusedWorkspaceId ?? copy.noFocus
    : copy.unavailable;
  elements.message.hidden = !issue;
  elements.message.textContent = issue?.body ?? '';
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

function mount(): MenuElements | null {
  const existing = document.getElementById('orca-bridge-control');
  if (existing) {
    return {
      control: existing,
      state: document.getElementById('orca-bridge-state')!,
      version: document.getElementById('orca-bridge-version')!,
      scope: document.getElementById('orca-bridge-scope')!,
      focus: document.getElementById('orca-bridge-focus')!,
      message: document.getElementById('orca-bridge-message')!,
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
  const message = makeElement('p', 'orca-bridge-message', 'orca-bridge-message');
  message.hidden = true;
  control.appendChild(message);
  host.insertBefore(control, row.nextSibling);
  return { control, state, version: version.value, scope: scope.value, focus: focus.value, message };
}

export function createOrcaBridgeMenu(deps: {
  invoke: (command: string) => Promise<OrcaBridgeStatus>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let lastReadAt: number | null = null;
  let inFlight: Promise<void> | null = null;

  return {
    sync(orcaHint: HTMLElement | null): Promise<void> | null {
      if (orcaHint && !orcaHint.classList.contains('copied')) {
        orcaHint.textContent = orcaBridgeLabel();
      }
      const elements = mount();
      if (!elements) return null;
      if (inFlight) return inFlight;
      const startedAt = now();
      if (lastReadAt !== null && startedAt - lastReadAt < READ_INTERVAL_MS) return null;
      lastReadAt = startedAt;
      inFlight = (async () => {
        try {
          render(elements, await deps.invoke('local_orca_bridge_status'));
        } catch {
          render(elements, {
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
  };
}

const defaultMenu = createOrcaBridgeMenu({
  invoke: (command) => invoke<OrcaBridgeStatus>(command),
});

export function syncOrcaBridgeMenu(orcaHint: HTMLElement | null): void {
  void defaultMenu.sync(orcaHint);
}
