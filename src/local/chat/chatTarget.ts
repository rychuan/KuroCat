import type { ChatBackend, ChatState, ConnState, StoredMessage } from './types.ts';

export type DraftTarget = Pick<ChatState, 'backend' | 'selectedBotId' | 'selectedSessionId' | 'identity'>;

export function targetKey(target: DraftTarget): string {
  if (target.backend === 'orca') return `orca|${target.selectedBotId ?? ''}|${target.selectedSessionId ?? ''}`;
  return `hermes|${target.identity.profile}|${target.identity.cwd}|${target.selectedSessionId ?? ''}`;
}

export function isInitialSessionAssignment(current: DraftTarget, next: DraftTarget, nextTargetKey: string): boolean {
  return current.backend === 'hermes'
    && !current.selectedSessionId
    && Boolean(next.selectedSessionId)
    && nextTargetKey === targetKey(current) + next.selectedSessionId;
}

export function shouldAcceptSnapshot(current: Pick<ChatState, 'generation' | 'revision'>, next: Pick<ChatState, 'generation' | 'revision'>): boolean {
  if (next.generation < current.generation) return false;
  return next.generation !== current.generation || next.revision >= current.revision;
}

export function isActiveConn(conn: ConnState): boolean {
  return conn === 'busy' || conn === 'working' || conn === 'waiting';
}

export function isLocalBusy(backend: ChatBackend, busy: boolean, canCancel: boolean): boolean {
  return busy && (backend !== 'orca' || canCancel);
}

export interface ExternalPollingInputs {
  visible: boolean;
  backend: ChatBackend;
  conn: ConnState;
  canCancel: boolean;
}

export function shouldPollExternalWorking({ visible, backend, conn, canCancel }: ExternalPollingInputs): boolean {
  return visible && backend === 'orca' && conn === 'working' && !canCancel;
}

export function usagePercent(used: number | null, size: number | null): number | null {
  if (used === null || size === null || size <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((used / size) * 100)));
}

export interface EscapeInputs {
  pathOpen: boolean;
  popoverOpen: boolean;
  armed: boolean;
  busy: boolean;
  hasDraft: boolean;
  hideArmed: boolean;
}
export type EscapeAction = 'path' | 'popover' | 'disarm' | 'busy' | 'arm-hide' | 'hide';
export function escapeAction(input: EscapeInputs): EscapeAction {
  if (input.pathOpen) return 'path';
  if (input.popoverOpen) return 'popover';
  if (input.armed) return 'disarm';
  if (input.busy) return 'busy';
  if (input.hasDraft && !input.hideArmed) return 'arm-hide';
  return 'hide';
}

export function latestUserText(messages: readonly StoredMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index].text;
  }
  return null;
}

export function sameMessages(left: readonly StoredMessage[], right: readonly StoredMessage[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((message, index) => {
    const other = right[index];
    return message.id === other.id && message.role === other.role && message.text === other.text
      && message.thought === other.thought && message.imageCount === other.imageCount
      && JSON.stringify(message.tools) === JSON.stringify(other.tools)
      && JSON.stringify(message.attachments) === JSON.stringify(other.attachments);
  });
}

export type TaskActivityStatus = 'running' | 'pending' | null;
export interface TaskActivityOptions {
  live: boolean;
  isLatestAssistant: boolean;
  conn: ConnState;
  backend?: ChatBackend;
}

export function assistantTaskStatus(message: Pick<StoredMessage, 'role' | 'text' | 'tools'>, options: TaskActivityOptions): TaskActivityStatus {
  if (message.role !== 'assistant') return null;
  if (message.tools.some((tool) => tool.status === 'pending')) return 'pending';
  if (message.tools.some((tool) => tool.status === 'running')) return 'running';
  if (!message.text.trim()) {
    const liveGap = options.live && (message.tools.length > 0 || options.backend === 'orca');
    const latestGap = options.isLatestAssistant && message.tools.length > 0 && (options.conn === 'working' || options.conn === 'busy');
    if (liveGap || latestGap) return 'running';
  }
  return null;
}

export function hasVisibleMessageContent(message: StoredMessage, options: TaskActivityOptions): boolean {
  if (message.role === 'user') return true;
  if (message.text.trim().length > 0 || Boolean(message.thought)) return true;
  if (options.live) return true;
  return assistantTaskStatus(message, options) !== null;
}
