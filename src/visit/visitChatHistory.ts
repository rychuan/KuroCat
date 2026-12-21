import { invoke } from '@tauri-apps/api/core';

export type VisitChatDirection = 'self' | 'peer';
export type VisitChatKind = 'bubble' | 'note';

export interface VisitChatRecord {
  id: string;
  dir: VisitChatDirection;
  kind: VisitChatKind;
  text: string;
  ts: number;
  senderNick: string;
  gift?: string;
}

export interface VisitChatHistoryListResult {
  enabled: boolean;
  records: VisitChatRecord[];
  peerCounts: Record<string, number>;
}

export interface VisitChatHistoryUpdatedEvent {
  peerUid?: string | null;
  enabled: boolean;
}

export const VISIT_CHAT_HISTORY_UPDATED_EVENT = 'kuro-visit-chat-history-updated';
export const VISIT_CHAT_MAX_PER_PEER = 200;
const VISIT_CHAT_MAX_PEERS = 80;
const VISIT_CHAT_MAX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const FALLBACK_STORAGE_KEY = 'kurocat_visit_chat_history_v1';

interface FallbackStore {
  version: number;
  enabled: boolean;
  peers: Record<string, VisitChatRecord[]>;
}

let recordIdSeq = 0;

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
}

export function createVisitChatRecordId(): string {
  recordIdSeq = (recordIdSeq + 1) % 10000;
  return `vc-${Date.now().toString(36)}-${recordIdSeq.toString(36)}`;
}

export function formatVisitChatTime(ts: number, nowMs = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const now = new Date(nowMs);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return hhmm;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${hhmm}`;
  }
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
}

function readFallbackStore(): FallbackStore {
  try {
    const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return { version: 1, enabled: true, peers: {} };
    const parsed = JSON.parse(raw) as Partial<FallbackStore>;
    const peers: Record<string, VisitChatRecord[]> = {};
    const cutoff = Date.now() - VISIT_CHAT_MAX_RETENTION_MS;
    if (parsed.peers && typeof parsed.peers === 'object') {
      for (const [uid, list] of Object.entries(parsed.peers)) {
        if (!Array.isArray(list)) continue;
        const clean = list
          .filter((r): r is VisitChatRecord => Boolean(r && typeof r.text === 'string' && r.text.trim()))
          .filter((r) => !Number.isFinite(r.ts) || r.ts >= cutoff)
          .slice(-VISIT_CHAT_MAX_PER_PEER);
        if (clean.length > 0) peers[uid] = clean;
      }
    }
    return {
      version: 1,
      enabled: parsed.enabled !== false,
      peers,
    };
  } catch {
    return { version: 1, enabled: true, peers: {} };
  }
}

function writeFallbackStore(store: FallbackStore): void {
  try {
    const entries = Object.entries(store.peers);
    if (entries.length > VISIT_CHAT_MAX_PEERS) {
      entries.sort((a, b) => {
        const la = a[1][a[1].length - 1]?.ts ?? 0;
        const lb = b[1][b[1].length - 1]?.ts ?? 0;
        return lb - la;
      });
      store.peers = Object.fromEntries(entries.slice(0, VISIT_CHAT_MAX_PEERS));
    }
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors in web preview
  }
}

export async function listVisitChatHistory(peerUid?: string | null): Promise<VisitChatHistoryListResult> {
  const cleanUid = peerUid?.trim() || null;
  if (isTauriRuntime()) {
    try {
      const res = await invoke<VisitChatHistoryListResult>('visit_chat_history_list', {
        peerUid: cleanUid,
      });
      return {
        enabled: res?.enabled !== false,
        records: Array.isArray(res?.records) ? res.records : [],
        peerCounts: res?.peerCounts && typeof res.peerCounts === 'object' ? res.peerCounts : {},
      };
    } catch {
      return { enabled: true, records: [], peerCounts: {} };
    }
  }
  const store = readFallbackStore();
  const peerCounts: Record<string, number> = {};
  for (const [uid, recs] of Object.entries(store.peers)) {
    peerCounts[uid] = recs.length;
  }
  return {
    enabled: store.enabled,
    records: cleanUid ? [...(store.peers[cleanUid] ?? [])] : [],
    peerCounts,
  };
}

export async function appendVisitChatRecord(
  peerUid: string,
  record: VisitChatRecord,
): Promise<VisitChatRecord | null> {
  const uid = peerUid.trim();
  if (!uid || !record.text.trim()) return null;
  if (isTauriRuntime()) {
    try {
      return await invoke<VisitChatRecord | null>('visit_chat_history_append', {
        peerUid: uid,
        record,
      });
    } catch {
      return null;
    }
  }
  const store = readFallbackStore();
  if (!store.enabled) return null;
  const list = store.peers[uid] ?? [];
  if (list.some((r) => r.id === record.id)) return record;
  list.push(record);
  store.peers[uid] = list.slice(-VISIT_CHAT_MAX_PER_PEER);
  writeFallbackStore(store);
  return record;
}

export async function appendVisitChatBatch(peerUid: string, records: VisitChatRecord[]): Promise<number> {
  const uid = peerUid.trim();
  if (!uid || records.length === 0) return 0;
  if (isTauriRuntime()) {
    try {
      return await invoke<number>('visit_chat_history_append_batch', {
        peerUid: uid,
        records,
      });
    } catch {
      return 0;
    }
  }
  const store = readFallbackStore();
  if (!store.enabled) return 0;
  const list = store.peers[uid] ?? [];
  let added = 0;
  for (const rec of records) {
    if (!rec.text.trim() || list.some((r) => r.id === rec.id)) continue;
    list.push(rec);
    added += 1;
  }
  if (added > 0) {
    store.peers[uid] = list.slice(-VISIT_CHAT_MAX_PER_PEER);
    writeFallbackStore(store);
  }
  return added;
}

export async function updateVisitChatRecordText(
  peerUid: string,
  recordId: string,
  text: string,
): Promise<boolean> {
  const uid = peerUid.trim();
  const cleanText = text.trim();
  if (!uid || !recordId || !cleanText) return false;
  if (isTauriRuntime()) {
    try {
      return await invoke<boolean>('visit_chat_history_update_text', {
        peerUid: uid,
        recordId,
        text: cleanText,
      });
    } catch {
      return false;
    }
  }
  const store = readFallbackStore();
  const list = store.peers[uid];
  if (!list) return false;
  const target = [...list].reverse().find((r) => r.id === recordId);
  if (!target || target.text === cleanText) return false;
  target.text = cleanText;
  writeFallbackStore(store);
  return true;
}

export async function clearVisitChatHistory(peerUid?: string | null): Promise<void> {
  const cleanUid = peerUid?.trim() || null;
  if (isTauriRuntime()) {
    try {
      await invoke<void>('visit_chat_history_clear', { peerUid: cleanUid });
    } catch {
      // ignore
    }
    return;
  }
  const store = readFallbackStore();
  if (cleanUid) {
    delete store.peers[cleanUid];
  } else {
    store.peers = {};
  }
  writeFallbackStore(store);
}

export async function setVisitChatHistoryEnabled(enabled: boolean): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      return await invoke<boolean>('visit_chat_history_set_enabled', { enabled });
    } catch {
      return enabled;
    }
  }
  const store = readFallbackStore();
  store.enabled = enabled;
  writeFallbackStore(store);
  return enabled;
}
