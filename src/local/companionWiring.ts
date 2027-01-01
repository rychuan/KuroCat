import { advanceGuardTs, bubbleTtlMs, shouldDropOutOfOrder, type PhaseClock } from './bubblePolicy'
import { decisionFeedback, decisionSessionKey, isDecisionEvent, type DecisionEventLike } from './decisionFeedback.ts'
import { playDecisionSound, playDecisionTone } from './decisionSound.ts'
import { decisionText } from './strings'
import { highFive } from './highFive.ts'
import { startle } from './startle.ts'

export interface LocalGuardState { lastTs: number }
export interface LocalGuardEventLike extends DecisionEventLike { ts?: number; text?: string }
export interface LocalGuardVerdict { drop: boolean; lastTs: number }

export function localGuardEvent(ev: LocalGuardEventLike, guard: LocalGuardState): LocalGuardVerdict {
  const now = Date.now()
  const status = typeof ev.status === 'string' ? ev.status.trim().toLowerCase() : ''
  if (ev.kind === 'plate') {
    const key = decisionSessionKey(ev)
    if (status === 'idle' || !ev.plateText) decisionFeedback.clearCustomPlate(key)
    else {
      decisionFeedback.setCustomPlate(key, ev.plateText, ev.plateTone, ev.ttlMs, now)
      if (ev.sound === true && decisionFeedback.claimExternalSound(now)) playDecisionTone()
    }
    return { drop: true, lastTs: guard.lastTs }
  }

  const evTs = typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : 0
  const drop = shouldDropOutOfOrder(evTs, guard.lastTs)
  if (!drop) highFive.noteAgentEvent(ev, Date.now());
  if (!drop && ev.status === 'error') startle.request('error');
  if (!drop) {
    decisionFeedback.recordDetail(ev, now)
    const key = decisionSessionKey(ev)
    if ((status === 'waiting' || status === 'blocked') && ev.plateText) decisionFeedback.setCustomPlate(key, ev.plateText, ev.plateTone, ev.ttlMs ?? 180_000, now)
    else if (ev.kind === 'status' && status && status !== 'waiting' && status !== 'blocked') decisionFeedback.clearCustomPlate(key)
    decisionFeedback.record(ev, now)
    if (isDecisionEvent(ev)) { ev.text = decisionText(); ev.sound = false }
  }
  return { drop, lastTs: advanceGuardTs(guard.lastTs, evTs) }
}

export interface LocalBubbleEntry { key: string; status: string; ttlTimer: number | null }
export interface LocalBubbleShownHost {
  readonly phaseClock: PhaseClock
  armTtl(entry: LocalBubbleEntry, ms: number): void
  scheduleRender(animate: boolean): void
}

export function localAfterBubbleShown(host: LocalBubbleShownHost, entry: LocalBubbleEntry, requestedMs: number, soundAllowed = true): void {
  host.phaseClock.enter(entry.key, entry.status, Date.now())
  host.armTtl(entry, bubbleTtlMs(entry.status, requestedMs))
  host.scheduleRender(false)
  playDecisionSound(entry.key, soundAllowed)
}
