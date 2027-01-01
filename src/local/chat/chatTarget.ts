import type { ChatBackend, ChatState, StoredMessage } from './types.ts';

export type DraftTarget = Pick<ChatState, 'backend' | 'selectedBotId' | 'selectedSessionId' | 'identity'>;

export function targetKey(target: DraftTarget): string {
  if (target.backend === 'orca') return `orca|${target.selectedBotId ?? ''}|${target.selectedSessionId ?? ''}`;
  return `hermes|${target.identity.profile}|${target.identity.cwd}`;
}

export function shouldAcceptSnapshot(current: Pick<ChatState, 'generation' | 'revision'>, next: Pick<ChatState, 'generation' | 'revision'>): boolean {
  if (next.generation < current.generation) return false;
  return next.generation !== current.generation || next.revision >= current.revision;
}

export function isLocalBusy(backend: ChatBackend, busy: boolean, canCancel: boolean): boolean {
  return busy && (backend !== 'orca' || canCancel);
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
