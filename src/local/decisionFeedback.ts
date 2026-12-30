export const DECISION_TTL_MS = 1_800_000;
export const DECISION_SOUND_THROTTLE_MS = 1_200;
export const DEFAULT_CUSTOM_PLATE_TTL_MS = 15_000;
export const ASK_PLATE_KEY = '__ask__';

export type PlateTone = 'decision' | 'success' | 'warn' | 'error';

export interface ActivePlateSpec {
  key: string;
  text: string;
  tone: PlateTone;
}

export interface SessionApprovalDetail {
  sessionKey: string;
  detail: string;
  tool?: string;
  source?: string;
  updatedAt: number;
}

export interface DecisionEventLike {
  kind?: string;
  status?: string;
  reason?: string;
  session?: string;
  source?: string;
  sound?: boolean;
  tool?: string;
  detail?: string;
  plateText?: string;
  plateTone?: string;
  ttlMs?: number;
}

export interface AskPlateSource {
  plateText?: string;
  source?: string;
  question?: string;
  timeoutMs?: number;
}

export function normalizePlateTone(raw: unknown): PlateTone {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'success' || s === 'ok' || s === 'pass' || s === 'green') return 'success';
  if (s === 'warn' || s === 'warning' || s === 'amber') return 'warn';
  if (s === 'error' || s === 'danger' || s === 'red') return 'error';
  return 'decision';
}

export function sanitizePlateLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return [...text].slice(0, 16).join('');
}

export function deriveAskPlateText(prompt: AskPlateSource): string {
  const explicit = sanitizePlateLabel(prompt.plateText);
  if (explicit) return explicit;
  const src = typeof prompt.source === 'string' ? prompt.source.trim() : '';
  const parts = src.split('·').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const tool = parts[parts.length - 1];
    if (tool && [...tool].length <= 8) {
      return `${tool}?`;
    }
  }
  return '?';
}

export function isDecisionEvent(ev: DecisionEventLike): boolean {
  return ev.kind === 'status'
    && typeof ev.status === 'string'
    && ev.status.toLowerCase() === 'waiting'
    && typeof ev.reason === 'string'
    && ev.reason.trim().toLowerCase() === 'decision';
}

export function decisionSessionKey(ev: DecisionEventLike): string {
  return (ev.session || ev.source || 'AI').trim() || 'AI';
}

interface DecisionSession {
  lastSeen: number;
  originalSound?: boolean;
  soundPlayedAt: number | null;
}

interface CustomPlateEntry {
  key: string;
  text: string;
  tone: PlateTone;
  updatedAt: number;
  expiresAt: number;
}

export class DecisionFeedback {
  private readonly sessions = new Map<string, DecisionSession>();
  private readonly customPlates = new Map<string, CustomPlateEntry>();
  private readonly details = new Map<string, SessionApprovalDetail>();
  private lastSoundAt = Number.NEGATIVE_INFINITY;

  record(ev: DecisionEventLike, now: number): boolean {
    const key = decisionSessionKey(ev);
    if (!isDecisionEvent(ev)) {
      this.sessions.delete(key);
      return false;
    }
    const previous = this.sessions.get(key);
    this.sessions.set(key, {
      lastSeen: now,
      originalSound: !previous || ev.sound !== undefined ? ev.sound : previous.originalSound,
      soundPlayedAt: previous?.soundPlayedAt ?? null,
    });
    this.prune(now);
    return true;
  }

  setCustomPlate(
    key: string,
    text: string,
    tone: unknown = 'decision',
    ttlMs: number = DEFAULT_CUSTOM_PLATE_TTL_MS,
    now: number = Date.now(),
  ): boolean {
    const cleanKey = key.trim() || 'mcp-plate';
    const cleanText = sanitizePlateLabel(text);
    if (!cleanText) {
      this.customPlates.delete(cleanKey);
      return false;
    }
    const clampedTtl = Math.max(1_000, Math.min(300_000, Math.round(Number(ttlMs) || DEFAULT_CUSTOM_PLATE_TTL_MS)));
    this.customPlates.set(cleanKey, {
      key: cleanKey,
      text: cleanText,
      tone: normalizePlateTone(tone),
      updatedAt: now,
      expiresAt: now + clampedTtl,
    });
    this.prune(now);
    return true;
  }

  clearCustomPlate(key: string): void {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    this.customPlates.delete(cleanKey);
  }

  setAskPlate(prompt: AskPlateSource, now: number = Date.now()): string {
    const label = deriveAskPlateText(prompt);
    const ttlMs = Math.max(5_000, Math.min(300_000, Math.round(Number(prompt.timeoutMs) || 60_000)));
    this.setCustomPlate(ASK_PLATE_KEY, label, 'decision', ttlMs, now);
    return label;
  }

  clearAskPlate(): void {
    this.customPlates.delete(ASK_PLATE_KEY);
  }

  recordDetail(ev: DecisionEventLike, now: number = Date.now()): void {
    if (ev.kind !== 'status') return;
    const key = decisionSessionKey(ev);
    const status = typeof ev.status === 'string' ? ev.status.trim().toLowerCase() : '';
    if (status === 'waiting' || status === 'blocked') {
      const detail = typeof ev.detail === 'string' ? ev.detail.trim() : '';
      if (detail) {
        this.details.set(key, {
          sessionKey: key,
          detail,
          tool: typeof ev.tool === 'string' && ev.tool.trim() ? ev.tool.trim() : undefined,
          source: typeof ev.source === 'string' && ev.source.trim() ? ev.source.trim() : undefined,
          updatedAt: now,
        });
      }
    } else if (status) {
      this.details.delete(key);
    }
    this.prune(now);
  }

  detailOf(key: string, now: number = Date.now()): SessionApprovalDetail | null {
    this.prune(now);
    const cleanKey = key.trim();
    if (!cleanKey) return null;
    return this.details.get(cleanKey) ?? null;
  }

  clearDetail(key: string): void {
    this.details.delete(key.trim());
  }

  activePlate(now: number): ActivePlateSpec | null {
    this.prune(now);
    const ask = this.customPlates.get(ASK_PLATE_KEY);
    if (ask) {
      return { key: ask.key, text: ask.text, tone: ask.tone };
    }
    let newest: CustomPlateEntry | null = null;
    for (const entry of this.customPlates.values()) {
      if (!newest || entry.updatedAt >= newest.updatedAt) {
        newest = entry;
      }
    }
    if (newest) {
      return { key: newest.key, text: newest.text, tone: newest.tone };
    }
    if (this.sessions.size > 0) {
      return { key: 'decision', text: '?', tone: 'decision' };
    }
    return null;
  }

  active(now: number): boolean {
    return this.activePlate(now) !== null;
  }

  isActive(key: string, now: number): boolean {
    this.prune(now);
    return this.sessions.has(key);
  }

  claimSound(key: string, now: number): boolean {
    const session = this.sessions.get(key);
    if (!session || now - session.lastSeen > DECISION_TTL_MS || session.originalSound === false) {
      return false;
    }
    if (session.soundPlayedAt !== null || now - this.lastSoundAt < DECISION_SOUND_THROTTLE_MS) {
      return false;
    }
    session.soundPlayedAt = now;
    this.lastSoundAt = now;
    return true;
  }

  claimExternalSound(now: number): boolean {
    if (now - this.lastSoundAt < DECISION_SOUND_THROTTLE_MS) {
      return false;
    }
    this.lastSoundAt = now;
    return true;
  }

  clear(): void {
    this.sessions.clear();
    this.customPlates.clear();
    this.details.clear();
    this.lastSoundAt = Number.NEGATIVE_INFINITY;
  }

  private prune(now: number): void {
    for (const [key, session] of this.sessions) {
      if (now - session.lastSeen > DECISION_TTL_MS) this.sessions.delete(key);
    }
    for (const [key, plate] of this.customPlates) {
      if (now >= plate.expiresAt) this.customPlates.delete(key);
    }
    for (const [key, detail] of this.details) {
      if (now - detail.updatedAt > DECISION_TTL_MS) this.details.delete(key);
    }
  }
}

export const decisionFeedback = new DecisionFeedback();
