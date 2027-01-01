export const DECISION_TTL_MS = 1_800_000;
export const DECISION_SOUND_THROTTLE_MS = 1_200;
export const DEFAULT_CUSTOM_PLATE_TTL_MS = 15_000;
export const ASK_PLATE_KEY = '__ask__';

export type PlateTone = 'decision' | 'success' | 'warn' | 'error';
export interface ActivePlateSpec { key: string; text: string; tone: PlateTone }
export interface SessionApprovalDetail { sessionKey: string; detail: string; tool?: string; source?: string; updatedAt: number }
export interface DecisionEventLike {
  kind?: string; status?: string; reason?: string; session?: string; source?: string; sound?: boolean;
  tool?: string; detail?: string; plateText?: string; plateTone?: string; ttlMs?: number;
}
export interface AskPlateSource { plateText?: string; source?: string; question?: string; timeoutMs?: number }

const TONE_MAP: Record<string, PlateTone> = { success: 'success', ok: 'success', pass: 'success', green: 'success', warn: 'warn', warning: 'warn', amber: 'warn', error: 'error', danger: 'error', red: 'error' };
export const normalizePlateTone = (raw: unknown): PlateTone => (typeof raw === 'string' ? TONE_MAP[raw.trim().toLowerCase()] : undefined) ?? 'decision';

export function sanitizePlateLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? [...text].slice(0, 16).join('') : null;
}

export function deriveAskPlateText(prompt: AskPlateSource): string {
  const explicit = sanitizePlateLabel(prompt.plateText);
  if (explicit) return explicit;
  const parts = (typeof prompt.source === 'string' ? prompt.source.trim() : '').split('·').map((s) => s.trim()).filter(Boolean);
  const tool = parts.length >= 2 ? parts[parts.length - 1] : '';
  return tool && [...tool].length <= 8 ? `${tool}?` : '?';
}

export const isDecisionEvent = (ev: DecisionEventLike): boolean =>
  ev.kind === 'status' && typeof ev.status === 'string' && ev.status.toLowerCase() === 'waiting' && typeof ev.reason === 'string' && ev.reason.trim().toLowerCase() === 'decision';

export const decisionSessionKey = (ev: DecisionEventLike): string => (ev.session || ev.source || 'AI').trim() || 'AI';

interface DecisionSession { lastSeen: number; originalSound?: boolean; soundPlayedAt: number | null }
interface CustomPlateEntry { key: string; text: string; tone: PlateTone; updatedAt: number; expiresAt: number }

export class DecisionFeedback {
  private readonly sessions = new Map<string, DecisionSession>();
  private readonly customPlates = new Map<string, CustomPlateEntry>();
  private readonly details = new Map<string, SessionApprovalDetail>();
  private lastSoundAt = Number.NEGATIVE_INFINITY;

  record(ev: DecisionEventLike, now: number): boolean {
    const key = decisionSessionKey(ev);
    if (!isDecisionEvent(ev)) { this.sessions.delete(key); return false; }
    const prev = this.sessions.get(key);
    this.sessions.set(key, { lastSeen: now, originalSound: !prev || ev.sound !== undefined ? ev.sound : prev.originalSound, soundPlayedAt: prev?.soundPlayedAt ?? null });
    this.prune(now); return true;
  }

  setCustomPlate(key: string, text: string, tone: unknown = 'decision', ttlMs = DEFAULT_CUSTOM_PLATE_TTL_MS, now = Date.now()): boolean {
    const cleanKey = key.trim() || 'mcp-plate', cleanText = sanitizePlateLabel(text);
    if (!cleanText) { this.customPlates.delete(cleanKey); return false; }
    const clampedTtl = Math.max(1_000, Math.min(300_000, Math.round(Number(ttlMs) || DEFAULT_CUSTOM_PLATE_TTL_MS)));
    this.customPlates.set(cleanKey, { key: cleanKey, text: cleanText, tone: normalizePlateTone(tone), updatedAt: now, expiresAt: now + clampedTtl });
    this.prune(now); return true;
  }

  clearCustomPlate(key: string): void { const k = key.trim(); if (k) this.customPlates.delete(k); }

  setAskPlate(prompt: AskPlateSource, now = Date.now()): string {
    const label = deriveAskPlateText(prompt);
    this.setCustomPlate(ASK_PLATE_KEY, label, 'decision', Math.max(5_000, Math.min(300_000, Math.round(Number(prompt.timeoutMs) || 60_000))), now);
    return label;
  }

  clearAskPlate(): void { this.customPlates.delete(ASK_PLATE_KEY); }

  recordDetail(ev: DecisionEventLike, now = Date.now()): void {
    if (ev.kind !== 'status') return;
    const key = decisionSessionKey(ev), status = typeof ev.status === 'string' ? ev.status.trim().toLowerCase() : '';
    if (status === 'waiting' || status === 'blocked') {
      const detail = typeof ev.detail === 'string' ? ev.detail.trim() : '';
      if (detail) this.details.set(key, {
        sessionKey: key, detail, updatedAt: now,
        tool: typeof ev.tool === 'string' && ev.tool.trim() ? ev.tool.trim() : undefined,
        source: typeof ev.source === 'string' && ev.source.trim() ? ev.source.trim() : undefined,
      });
    } else if (status) this.details.delete(key);
    this.prune(now);
  }

  detailOf(key: string, now = Date.now()): SessionApprovalDetail | null {
    this.prune(now);
    const k = key.trim();
    return k ? this.details.get(k) ?? null : null;
  }

  clearDetail(key: string): void { this.details.delete(key.trim()); }

  activePlate(now: number): ActivePlateSpec | null {
    this.prune(now);
    const ask = this.customPlates.get(ASK_PLATE_KEY);
    if (ask) return { key: ask.key, text: ask.text, tone: ask.tone };
    let newest: CustomPlateEntry | null = null;
    for (const e of this.customPlates.values()) if (!newest || e.updatedAt >= newest.updatedAt) newest = e;
    if (newest) return { key: newest.key, text: newest.text, tone: newest.tone };
    return this.sessions.size > 0 ? { key: 'decision', text: '?', tone: 'decision' } : null;
  }

  active(now: number): boolean { return this.activePlate(now) !== null; }
  isActive(key: string, now: number): boolean { this.prune(now); return this.sessions.has(key); }

  claimSound(key: string, now: number): boolean {
    const s = this.sessions.get(key);
    if (!s || now - s.lastSeen > DECISION_TTL_MS || s.originalSound === false || s.soundPlayedAt !== null || now - this.lastSoundAt < DECISION_SOUND_THROTTLE_MS) return false;
    s.soundPlayedAt = now; this.lastSoundAt = now; return true;
  }

  claimExternalSound(now: number): boolean {
    if (now - this.lastSoundAt < DECISION_SOUND_THROTTLE_MS) return false;
    this.lastSoundAt = now; return true;
  }

  clear(): void { this.sessions.clear(); this.customPlates.clear(); this.details.clear(); this.lastSoundAt = Number.NEGATIVE_INFINITY; }

  private prune(now: number): void {
    for (const [k, s] of this.sessions) if (now - s.lastSeen > DECISION_TTL_MS) this.sessions.delete(k);
    for (const [k, p] of this.customPlates) if (now >= p.expiresAt) this.customPlates.delete(k);
    for (const [k, d] of this.details) if (now - d.updatedAt > DECISION_TTL_MS) this.details.delete(k);
  }
}

export const decisionFeedback = new DecisionFeedback();
