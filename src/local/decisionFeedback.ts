export const DECISION_TTL_MS = 1_800_000;
export const DECISION_SOUND_THROTTLE_MS = 1_200;

export interface DecisionEventLike {
  kind?: string;
  status?: string;
  reason?: string;
  session?: string;
  source?: string;
  sound?: boolean;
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

export class DecisionFeedback {
  private readonly sessions = new Map<string, DecisionSession>();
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

  active(now: number): boolean {
    this.prune(now);
    return this.sessions.size > 0;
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

  clear(): void {
    this.sessions.clear();
    this.lastSoundAt = Number.NEGATIVE_INFINITY;
  }

  private prune(now: number): void {
    for (const [key, session] of this.sessions) {
      if (now - session.lastSeen > DECISION_TTL_MS) this.sessions.delete(key);
    }
  }
}

export const decisionFeedback = new DecisionFeedback();
