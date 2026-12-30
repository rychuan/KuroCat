/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The few aggregate hooks `agentCompanion.ts` keeps. Each one folds what used to be several
 * adjacent marked call sites in that file into a single call, so re-inserting this fork's bubble
 * work after an upstream merge is four markers instead of ten — and none of the *rules* ever live
 * in the upstream file.
 *
 * The two hooks are deliberately the only indirection layer: both take the caller as a small
 * structural host, so the companion class keeps its own state and this module stays testable
 * without a DOM.
 *
 * See LOCAL_FORK.md and `scripts/test-local-bubble-policy.mjs`.
 */

import { advanceGuardTs, bubbleTtlMs, shouldDropOutOfOrder, type PhaseClock } from './bubblePolicy'
import {
  decisionFeedback,
  decisionSessionKey,
  isDecisionEvent,
  type DecisionEventLike,
} from './decisionFeedback.ts'
import { playDecisionSound, playDecisionTone } from './decisionSound.ts'
import { decisionText } from './strings'
import { highFive } from './highFive.ts'
import { startle } from './startle.ts'

/** What the companion's per-session event guard looks like from here. */
export interface LocalGuardState {
  /** Newest event timestamp this session has applied, `0` before the first one. */
  lastTs: number
}

/** What we read off one incoming event. */
export interface LocalGuardEventLike extends DecisionEventLike {
  ts?: number
  text?: string
}

export interface LocalGuardVerdict {
  /** True when applying this event would move the session backwards: drop it. */
  drop: boolean
  /**
   * The guard's timestamp *after* this event. The caller commits it once it has decided to apply
   * the event (and after its own duplicate checks), so a dropped arrival never reopens the window
   * on behalf of an event it refused.
   */
  lastTs: number
}

/**
 * The out-of-order rule: which arrivals to drop, and where the guard ends up.
 *
 * Kept as one call because the two halves are the same decision — `shouldDropOutOfOrder` reads
 * the window and `advanceGuardTs` moves it forward monotonically — and because upstream's version
 * of these lines compared raw timestamps and assigned them in two separate places.
 */
export function localGuardEvent(ev: LocalGuardEventLike, guard: LocalGuardState): LocalGuardVerdict {
  const now = Date.now()
  if (ev.kind === 'plate') {
    const key = decisionSessionKey(ev)
    const status = typeof ev.status === 'string' ? ev.status.trim().toLowerCase() : ''
    if (status === 'idle' || !ev.plateText) {
      decisionFeedback.clearCustomPlate(key)
    } else {
      decisionFeedback.setCustomPlate(key, ev.plateText, ev.plateTone, ev.ttlMs, now)
      if (ev.sound === true && decisionFeedback.claimExternalSound(now)) {
        playDecisionTone()
      }
    }
    return { drop: true, lastTs: guard.lastTs }
  }

  const evTs = typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : 0
  const drop = shouldDropOutOfOrder(evTs, guard.lastTs)
  // Every applied event also feeds the celebration clock: a task that took real work and then
  // finished is what `highFive` waits for.
  if (!drop) highFive.noteAgentEvent(ev, Date.now());
  // A reported error startles the cat. When that is accepted, the startle takes the place of the
  // angry face the companion asks the engine for right after this (see `triggerCrossDemo`).
  if (!drop && ev.status === 'error') startle.request('error');
  if (!drop) {
    decisionFeedback.recordDetail(ev, now)
    const key = decisionSessionKey(ev)
    const status = typeof ev.status === 'string' ? ev.status.trim().toLowerCase() : ''
    if ((status === 'waiting' || status === 'blocked') && ev.plateText) {
      decisionFeedback.setCustomPlate(key, ev.plateText, ev.plateTone, ev.ttlMs ?? 180_000, now)
    } else if (ev.kind === 'status' && status && status !== 'waiting' && status !== 'blocked') {
      decisionFeedback.clearCustomPlate(key)
    }
  }
  if (!drop && isDecisionEvent(ev)) {
    decisionFeedback.record(ev, now)
    ev.text = decisionText()
    ev.sound = false
  } else if (!drop) {
    decisionFeedback.record(ev, now)
  }
  return {
    drop,
    lastTs: advanceGuardTs(guard.lastTs, evTs),
  }
}

/** A session bubble, as far as its lifetime is concerned. */
export interface LocalBubbleEntry {
  key: string
  status: string
  /** Pending expiry timer, or `null` when none is armed. */
  ttlTimer: number | null
}

/** The parts of the companion controller `localAfterBubbleShown` drives. */
export interface LocalBubbleShownHost {
  /** When each session entered the state it is in now, for the `2m` age label. */
  readonly phaseClock: PhaseClock
  /** Arms (or re-arms) the bubble's expiry timer. */
  armTtl(entry: LocalBubbleEntry, ms: number): void
  /** Asks for one coalesced render instead of a synchronous one. */
  scheduleRender(animate: boolean): void
}

/**
 * Everything that has to happen the moment a bubble is created or updated.
 *
 * Upstream did the last two of these inline (`this.armTtl(entry, ttlMs); this.renderGroupedBubbles(false);`),
 * and this fork adds the phase clock in front of them, so the three are one hook:
 *
 *   1. start the `2m` clock (a re-report of the same state does not restart it),
 *   2. arm the expiry timer, where a pinned `waiting`/`blocked` pill never expires,
 *   3. render once per frame instead of once per event.
 *
 * The TTL rule lives here rather than in `armTtl` so the whole lifetime policy is in `src/local/`;
 * `armTtl` is handed a final number and only owns the timer.
 */
export function localAfterBubbleShown(
  host: LocalBubbleShownHost,
  entry: LocalBubbleEntry,
  requestedMs: number,
  soundAllowed = true,
): void {
  host.phaseClock.enter(entry.key, entry.status, Date.now())
  host.armTtl(entry, bubbleTtlMs(entry.status, requestedMs))
  host.scheduleRender(false)
  playDecisionSound(entry.key, soundAllowed)
}
