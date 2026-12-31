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
 * actually mattered — and the backstop that eventually retires one nobody refreshed is
 * `PINNED_TTL_MS` below.
 */
export const PINNED_STATUSES = ['waiting', 'blocked'] as const

export function isPinnedStatus(status: string | undefined | null): boolean {
  const s = String(status ?? '').toLowerCase()
  return (PINNED_STATUSES as readonly string[]).includes(s)
}

/**
 * How long a pinned bubble survives one silent stretch. Every re-report of the same state re-arms
 * it, so a question that is still on screen in Orca keeps the pill; what this bounds is the case
 * where the events simply stop.
 *
 * It is deliberately the same number as the bridge's `PINNED_SAFETY_TTL_MS`
 * (`orca-plugin/kurocat-bridge/src/kurocat.ts`): that is the promise already written down on the
 * producer's side, and the pet must not outlive it. Two independent facts make this the right
 * value rather than something shorter. First, every un-pin path we have depends on memory that a
 * worker reload wipes — the bridge's `tracked`/`lastState`, its armed `scheduleExpiry` timer, and
 * `deactivate()`'s targeted clears — so a pin one process made and another process inherited has
 * no owner at all; only this timer can retire it. Second, the pet cannot tell a stale pin from a
 * permission prompt still waiting for a person: expiring too eagerly throws away "等你确认操作",
 * which is the one bubble that actually mattered. 30 minutes is a lost signal nobody relies on and
 * a stale pill nobody has to live with (`item 44`, 2026-12-10).
 */
export const PINNED_TTL_MS = 1_800_000

/**
 * Largest delay `setTimeout` accepts. No bubble lifetime may ever be this: a timer armed for it is
 * a bubble that never comes down (a pinned pill used to sit here for ~24.8 days), which is exactly
 * the bug `PINNED_TTL_MS` fixes — the value stays as the ceiling a lifetime must stay strictly
 * under, and `scripts/test-local-bubble-policy.mjs` locks that.
 */
export const MAX_TIMER_MS = 2_147_483_647

export function bubbleTtlMs(status: string | undefined | null, requested: number): number {
  if (isPinnedStatus(status)) return PINNED_TTL_MS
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

/**
 * Does a pill in this state earn an age label (`2m`)?
 *
 * Only the two states where an agent is actually busy: `done`/`error` are snapshots of a moment,
 * and a `waiting`/`blocked` pill is pinned for a person to act on, so "how long" there reads as
 * nagging instead of information. Takes a status or a tone — they are the same words.
 */
export function wantsElapsedLabel(phase: string | undefined | null): boolean {
  const s = String(phase ?? '').toLowerCase()
  return s === 'working' || s === 'thinking'
}

/** Any session in the set that would show an age label right now? */
export function hasRunningStatus(entries: Iterable<{ status?: string | null }>): boolean {
  for (const entry of entries) {
    if (wantsElapsedLabel(entry.status)) return true
  }
  return false
}

/** The pill text, with its age appended while the turn is long enough to say so. */
export function bubbleText(
  text: string,
  phase: string | undefined | null,
  startedAt: number,
  now: number
): string {
  if (!wantsElapsedLabel(phase)) return text
  return withElapsed(text, startedAt, now)
}

/**
 * A session that has been silent this long is not "still in the same state": its next event starts
 * a new turn. Orca re-reports a live agent about once a second, so five minutes of silence means
 * the pill went away in between and a fresh `working` must not inherit the old age.
 */
export const PHASE_CLOCK_MAX_GAP_MS = 5 * 60_000

/** How many sessions the clock remembers before it drops the oldest. */
export const PHASE_CLOCK_MAX_SESSIONS = 64

/**
 * When each session first entered the state it is in now.
 *
 * The age on a pill has to be the age of the *turn*, not of the latest event: Orca re-reports
 * `working` about once a second, so timing from the last event would always show `0s`.
 */
export class PhaseClock {
  private readonly phases = new Map<
    string,
    { phase: string; startedAt: number; lastSeen: number }
  >()

  /** Records one event and answers "when did this state begin?". */
  public enter(key: string, phase: string, now: number): number {
    const prev = this.phases.get(key)
    if (
      prev &&
      prev.phase === phase &&
      now >= prev.lastSeen &&
      now - prev.lastSeen <= PHASE_CLOCK_MAX_GAP_MS
    ) {
      prev.lastSeen = now
      return prev.startedAt
    }
    if (!prev && this.phases.size >= PHASE_CLOCK_MAX_SESSIONS) {
      // Make room by forgetting the session seen longest ago. The first one inserted is not
      // necessarily it: an early session that is still busy would lose its `2m` clock.
      let stalest: string | undefined
      for (const [key, entry] of this.phases) {
        if (stalest === undefined || entry.lastSeen < (this.phases.get(stalest)?.lastSeen ?? Infinity)) {
          stalest = key
        }
      }
      if (stalest !== undefined) this.phases.delete(stalest)
    }
    this.phases.set(key, { phase, startedAt: now, lastSeen: now })
    return now
  }

  /** Start of this session's current state, or `0` when it is not tracked. */
  public startedAt(key: string): number {
    return this.phases.get(key)?.startedAt ?? 0
  }

  public get tracked(): number {
    return this.phases.size
  }
}

/**
 * Re-renders once a second while something on screen actually needs it.
 *
 * A timer per event would repaint the stack constantly; a timer that fires regardless would do
 * that on an idle machine too. This one wakes up on a slow beat, asks the caller whether anything
 * is worth refreshing, and only then lets the caller's diff-render run.
 */
export function createPhaseTicker(
  isWanted: () => boolean,
  onTick: () => void,
  intervalMs = 1_000
): { stop: () => void } {
  let handle: ReturnType<typeof setTimeout> | null = null
  const arm = (): void => {
    handle = setTimeout(() => {
      handle = null
      try {
        if (isWanted()) onTick()
      } finally {
        arm()
      }
    }, Math.max(100, Math.round(intervalMs)))
    ;(handle as unknown as { unref?: () => void }).unref?.()
  }
  arm()
  return {
    stop(): void {
      if (handle !== null) clearTimeout(handle)
      handle = null
    },
  }
}

/**
 * Copy for the case Orca models with one state and two agents.
 *
 * `agent.status.changed` describes the *pane*, and a pane's state includes whatever its sub-agents
 * are doing: a main agent that handed work to a sub-agent still shows `working` at the top level
 * while `mainAgent.state` says `waiting`. Only the disagreement is signal — when the two agree the
 * ordinary sentence is right — so this stays purely cosmetic: tone, priority and the pill's
 * lifetime are decided elsewhere and are never touched here.
 */
export const SUB_AGENT_HINT = '主 agent 等待子 agent…'

/** The mirror case: the pane needs a person while the main agent is still working. */
export const SUB_AGENT_NEEDS_YOU_HINT = '子 agent 等你确认…'

const BUSY_PHASES = ['working', 'thinking']
const PARKED_PHASES = ['waiting', 'blocked']

function phaseKey(value: string | undefined | null): string {
  return String(value ?? '').trim().toLowerCase()
}

/**
 * What the pill should say instead of the default sentence, or `''` when the two states agree.
 *
 * `state` is Orca's top-level state (already mapped to a KuroCat status — the words match) and
 * `mainAgentState` is Orca's own `mainAgent.state` passed through untouched.
 */
export function phaseHint(
  state: string | undefined | null,
  mainAgentState: string | undefined | null
): string {
  const top = phaseKey(state)
  const main = phaseKey(mainAgentState)
  if (!top || !main || top === main) return ''
  if (BUSY_PHASES.includes(top) && PARKED_PHASES.includes(main)) return SUB_AGENT_HINT
  if (PARKED_PHASES.includes(top) && BUSY_PHASES.includes(main)) return SUB_AGENT_NEEDS_YOU_HINT
  return ''
}

/** The hint when there is one, otherwise the sentence the caller would have used. */
export function phaseHintText(
  state: string | undefined | null,
  mainAgentState: string | undefined | null,
  base: string
): string {
  return phaseHint(state, mainAgentState) || base
}

/**
 * On-screen priority for a pill, lower wins.
 *
 * A machine with eight concurrent agents is normal, so the four visible slots go to whoever needs
 * a person first: `blocked`/`waiting` (Orca's "needs you") outrank a failed turn, which outranks
 * active work, and a finished turn never displaces anyone — `done` only appears while a slot is
 * free. Kept here rather than in `agentCompanion.ts` so folding, which has to pick the tone of a
 * `+N` pill, reads the same table the ranking does.
 */
export const BUBBLE_TONE_PRIORITY: Record<string, number> = {
  waiting: 0,
  error: 1,
  working: 2,
  thinking: 2,
  done: 3,
  info: 3,
}

export function bubbleTonePriority(tone: string | undefined | null): number {
  const key = String(tone ?? '')
  return BUBBLE_TONE_PRIORITY[key] ?? BUBBLE_TONE_PRIORITY.info
}

/** How many pills one workspace may show before the rest fold into a single `+N` pill. */
export const MAX_PILLS_PER_WORKSPACE = 3

/** Marks the group key of a folded pill, which is not a tone/label/text/meta group. */
export const FOLD_PILL_MARK = '\u0000fold\u0000'

/** One pill: what the renderer needs to draw it and what the hit test needs to rank it. */
export interface BubblePill {
  groupKey: string
  label: string
  text: string
  meta: string
  tone: string
  count: number
  priority: number
  seq: number
  /** The workspace this pill belongs to; folding groups by it. */
  workspace: string
  /** `waiting`/`blocked` — a pill that needs a person never folds away. */
  pinned: boolean
  /** The session a click should raise. */
  sessionKey?: string
  /** When the state behind this pill began, for the age label. */
  startedAt?: number
}

/** Group key for the `+N` pill of one workspace. */
export function foldPillKey(workspace: string): string {
  return `${FOLD_PILL_MARK}${workspace}`
}

/**
 * Turns the ranked pills into the ones that actually get a slot.
 *
 * A workspace with more than `perWorkspace` pills keeps its three most urgent and shows the rest
 * as one `+N` pill, which takes the tone (and therefore the colour and the icon) of the most urgent
 * pill it stands for. Two invariants matter: a pinned pill (`waiting`/`blocked`) is never folded
 * away — it is the one thing a person has to act on — and the stack still never exceeds `cap`.
 *
 * The input must already be ranked by `priority`/`seq`, because "the three most urgent" and the
 * tone of the `+N` pill are read off that order.
 */
export function selectVisiblePills(
  pills: readonly BubblePill[],
  perWorkspace: number = MAX_PILLS_PER_WORKSPACE,
  cap: number = 4
): BubblePill[] {
  const { shown, folded } = foldWorkspaceGroups(pills, perWorkspace)
  const candidates = shown.slice()
  for (const [workspace, members] of folded) {
    if (members.length === 0) continue
    const lead = members[0]
    candidates.push({
      groupKey: foldPillKey(workspace),
      label: workspace,
      // The count is the whole message, so it does not also ride in the `×N` prefix.
      text: `+${members.length}`,
      meta: '',
      tone: lead.tone,
      count: 1,
      priority: Math.min(...members.map((m) => m.priority)),
      seq: Math.max(...members.map((m) => m.seq)),
      workspace,
      pinned: false,
      sessionKey: lead.sessionKey,
      startedAt: 0,
    })
  }
  candidates.sort((a, b) => a.priority - b.priority || b.seq - a.seq)
  return candidates.slice(0, Math.max(0, Math.floor(cap)))
}
