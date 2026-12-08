/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * Policy that the AI companion bubbles need but upstream has no reason to own: out-of-order
 * tolerance, render coalescing, elapsed-time labels, pinning a bubble that needs a person, and
 * folding a busy workspace into one count. Keeping it here means an upstream rewrite of
 * `agentCompanion.ts` collides with at most a couple of one-line call sites instead of a hundred
 * lines of our logic. See LOCAL_FORK.md for the merge rules and
 * `scripts/test-local-bubble-policy.mjs` for the behaviour lock.
 */

/**
 * How far behind the newest event an arrival may be and still be applied.
 *
 * Orca stamps events with `receivedAt` while the bridge stamps its own `Date.now()`, so two
 * producers are never perfectly ordered. Dropping anything older than the last seen timestamp
 * lost real transitions over a millisecond of skew; two seconds of tolerance keeps the guard's
 * purpose (ignore a late duplicate) without dropping genuine news.
 */
export const OUT_OF_ORDER_TOLERANCE_MS = 2_000

/** Whether an event is so old that applying it would move a session backwards. */
export function shouldDropOutOfOrder(
  evTs: number,
  lastTs: number,
  toleranceMs: number = OUT_OF_ORDER_TOLERANCE_MS
): boolean {
  if (!(evTs > 0) || !(lastTs > 0)) return false
  return evTs < lastTs - Math.max(0, toleranceMs)
}

/** The guard timestamp to remember: never move backwards on a tolerated out-of-order arrival. */
export function advanceGuardTs(lastTs: number, evTs: number): number {
  if (!(evTs > 0)) return lastTs
  return evTs > lastTs ? evTs : lastTs
}

/**
 * States a person has to act on. They stay on screen until something replaces them instead of
 * expiring like a status ping, because a permission prompt nobody saw is the one bubble that
 * actually mattered.
 */
export const PINNED_STATUSES = ['waiting', 'blocked'] as const

export function isPinnedStatus(status: string | undefined | null): boolean {
  const s = String(status ?? '').toLowerCase()
  return (PINNED_STATUSES as readonly string[]).includes(s)
}

/**
 * Lifetime for a bubble. A pinned state gets `Number.POSITIVE_INFINITY` (rounded to the largest
 * delay a timer accepts) so the caller can arm one timer and forget about it.
 */
export const MAX_TIMER_MS = 2_147_483_647

export function bubbleTtlMs(status: string | undefined | null, requested: number): number {
  if (isPinnedStatus(status)) return MAX_TIMER_MS
  return Math.max(600, Math.min(300_000, requested))
}

/**
 * Compact age label for a long-running turn: `2m`, `1h05m`. Empty under a minute, because a
 * `3s` suffix is noise next to text that already says the tool is running.
 */
export function elapsedLabel(startedAt: number, now: number): string {
  if (!(startedAt > 0) || !(now > startedAt)) return ''
  const minutes = Math.floor((now - startedAt) / 60_000)
  if (minutes < 1) return ''
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h${String(rest).padStart(2, '0')}m`
}

/** Appends the age to a bubble text when the turn has been running long enough to say so. */
export function withElapsed(text: string, startedAt: number, now: number): string {
  const label = elapsedLabel(startedAt, now)
  if (!label) return text
  return `${text} · ${label}`
}

/**
 * How many pills one workspace may show before the rest fold into `+N`.
 *
 * `cap` stays the owner's four slots; this only groups them, so folding never shows more than
 * the cap and never hides a pinned state behind a count (a `waiting` agent keeps its own pill).
 */
export function foldWorkspaceGroups<
  T extends { workspace?: string; pinned?: boolean }
>(groups: readonly T[], perWorkspace: number): { shown: T[]; folded: Map<string, T[]> } {
  const shown: T[] = []
  const folded = new Map<string, T[]>()
  const seen = new Map<string, number>()
  for (const group of groups) {
    const workspace = group.workspace?.trim() || ''
    if (!workspace || group.pinned || perWorkspace <= 0) {
      shown.push(group)
      continue
    }
    const count = (seen.get(workspace) ?? 0) + 1
    seen.set(workspace, count)
    if (count <= perWorkspace) {
      shown.push(group)
    } else {
      const bucket = folded.get(workspace) ?? []
      bucket.push(group)
      folded.set(workspace, bucket)
    }
  }
  return { shown, folded }
}

/**
 * Coalesces calls inside one animation frame (or one timer tick where there is none).
 *
 * `agentCompanion.ts` re-rendered the whole stack once per event; four agents finishing together
 * meant four synchronous DOM sweeps in the same frame. One flush per frame keeps the work bounded
 * by frames instead of by events, and returns a cancel handle for teardown.
 */
export function createCoalescer(flush: () => void): { schedule: () => void; cancel: () => void } {
  let scheduled = false
  let handle: number | null = null
  const run = (): void => {
    scheduled = false
    handle = null
    flush()
  }
  return {
    schedule(): void {
      if (scheduled) return
      scheduled = true
      const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number })
        .requestAnimationFrame
      if (typeof raf === 'function') {
        handle = raf(run)
      } else {
        handle = setTimeout(run, 16) as unknown as number
      }
    },
    cancel(): void {
      if (!scheduled) return
      scheduled = false
      const cancelRaf = (globalThis as { cancelAnimationFrame?: (h: number) => void })
        .cancelAnimationFrame
      if (handle !== null && typeof cancelRaf === 'function') {
        cancelRaf(handle)
      } else if (handle !== null) {
        clearTimeout(handle)
      }
      handle = null
    }
  }
}
