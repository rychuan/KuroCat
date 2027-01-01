export const OUT_OF_ORDER_TOLERANCE_MS = 2_000
export const PINNED_STATUSES = ['waiting', 'blocked'] as const
export const PINNED_TTL_MS = 1_800_000
export const MAX_TIMER_MS = 2_147_483_647
export const PHASE_CLOCK_MAX_GAP_MS = 5 * 60_000
export const PHASE_CLOCK_MAX_SESSIONS = 64
export const SUB_AGENT_HINT = '主 agent 等待子 agent…'
export const SUB_AGENT_NEEDS_YOU_HINT = '子 agent 等你确认…'
export const MAX_PILLS_PER_WORKSPACE = 3
export const FOLD_PILL_MARK = '\u0000fold\u0000'
export const BUBBLE_TONE_PRIORITY: Record<string, number> = { waiting: 0, error: 1, working: 2, thinking: 2, done: 3, info: 3 }

const BUSY_PHASES = ['working', 'thinking']
const PARKED_PHASES = ['waiting', 'blocked']
const phaseKey = (v: string | undefined | null): string => String(v ?? '').trim().toLowerCase()

export const shouldDropOutOfOrder = (evTs: number, lastTs: number, toleranceMs = OUT_OF_ORDER_TOLERANCE_MS): boolean =>
  evTs > 0 && lastTs > 0 && evTs < lastTs - Math.max(0, toleranceMs)

export const advanceGuardTs = (lastTs: number, evTs: number): number => (evTs > 0 && evTs > lastTs ? evTs : lastTs)
export const isPinnedStatus = (status: string | undefined | null): boolean => (PINNED_STATUSES as readonly string[]).includes(phaseKey(status))
export const bubbleTtlMs = (status: string | undefined | null, requested: number): number =>
  isPinnedStatus(status) ? PINNED_TTL_MS : Math.max(600, Math.min(300_000, requested))

export function elapsedLabel(startedAt: number, now: number): string {
  if (!(startedAt > 0) || !(now > startedAt)) return ''
  const minutes = Math.floor((now - startedAt) / 60_000)
  if (minutes < 1) return ''
  if (minutes < 60) return `${minutes}m`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)}h${rest === 0 ? '' : `${String(rest).padStart(2, '0')}m`}`
}

export function withElapsed(text: string, startedAt: number, now: number): string {
  const label = elapsedLabel(startedAt, now)
  return label ? `${text} · ${label}` : text
}

export function foldWorkspaceGroups<T extends { workspace?: string; pinned?: boolean }>(
  groups: readonly T[],
  perWorkspace: number,
): { shown: T[]; folded: Map<string, T[]> } {
  const shown: T[] = [], folded = new Map<string, T[]>(), seen = new Map<string, number>()
  for (const group of groups) {
    const workspace = group.workspace?.trim() || ''
    if (!workspace || group.pinned || perWorkspace <= 0) { shown.push(group); continue }
    const count = (seen.get(workspace) ?? 0) + 1
    seen.set(workspace, count)
    if (count <= perWorkspace) shown.push(group)
    else { const b = folded.get(workspace) ?? []; b.push(group); folded.set(workspace, b) }
  }
  return { shown, folded }
}

export function createCoalescer(flush: () => void): { schedule: () => void; cancel: () => void } {
  let scheduled = false, handle: number | null = null
  const run = (): void => { scheduled = false; handle = null; flush() }
  return {
    schedule(): void {
      if (scheduled) return
      scheduled = true
      const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
      handle = typeof raf === 'function' ? raf(run) : (setTimeout(run, 16) as unknown as number)
    },
    cancel(): void {
      if (!scheduled) return
      scheduled = false
      const cancelRaf = (globalThis as { cancelAnimationFrame?: (h: number) => void }).cancelAnimationFrame
      if (handle !== null) typeof cancelRaf === 'function' ? cancelRaf(handle) : clearTimeout(handle)
      handle = null
    },
  }
}

export const wantsElapsedLabel = (phase: string | undefined | null): boolean => BUSY_PHASES.includes(phaseKey(phase))
export function hasRunningStatus(entries: Iterable<{ status?: string | null }>): boolean {
  for (const e of entries) if (wantsElapsedLabel(e.status)) return true
  return false
}
export const bubbleText = (text: string, phase: string | undefined | null, startedAt: number, now: number): string =>
  wantsElapsedLabel(phase) ? withElapsed(text, startedAt, now) : text

export class PhaseClock {
  private readonly phases = new Map<string, { phase: string; startedAt: number; lastSeen: number }>()
  public enter(key: string, phase: string, now: number): number {
    const prev = this.phases.get(key)
    if (prev && prev.phase === phase && now >= prev.lastSeen && now - prev.lastSeen <= PHASE_CLOCK_MAX_GAP_MS) {
      prev.lastSeen = now
      return prev.startedAt
    }
    if (!prev && this.phases.size >= PHASE_CLOCK_MAX_SESSIONS) {
      let stalest: string | undefined, oldest = Infinity
      for (const [k, entry] of this.phases) if (entry.lastSeen < oldest) { oldest = entry.lastSeen; stalest = k }
      if (stalest !== undefined) this.phases.delete(stalest)
    }
    this.phases.set(key, { phase, startedAt: now, lastSeen: now })
    return now
  }
  public startedAt(key: string): number { return this.phases.get(key)?.startedAt ?? 0 }
  public get tracked(): number { return this.phases.size }
}

export function createPhaseTicker(isWanted: () => boolean, onTick: () => void, intervalMs = 1_000): { stop: () => void } {
  let handle: ReturnType<typeof setTimeout> | null = null
  const ms = Math.max(100, Math.round(intervalMs))
  const arm = (): void => {
    handle = setTimeout(() => { handle = null; try { if (isWanted()) onTick() } finally { arm() } }, ms)
    ;(handle as unknown as { unref?: () => void }).unref?.()
  }
  arm()
  return { stop(): void { if (handle !== null) clearTimeout(handle); handle = null } }
}

export function phaseHint(state: string | undefined | null, mainAgentState: string | undefined | null): string {
  const top = phaseKey(state), main = phaseKey(mainAgentState)
  if (!top || !main || top === main) return ''
  if (BUSY_PHASES.includes(top) && PARKED_PHASES.includes(main)) return SUB_AGENT_HINT
  if (PARKED_PHASES.includes(top) && BUSY_PHASES.includes(main)) return SUB_AGENT_NEEDS_YOU_HINT
  return ''
}

export const phaseHintText = (state: string | undefined | null, mainAgentState: string | undefined | null, base: string): string =>
  phaseHint(state, mainAgentState) || base

export const bubbleTonePriority = (tone: string | undefined | null): number =>
  BUBBLE_TONE_PRIORITY[String(tone ?? '')] ?? BUBBLE_TONE_PRIORITY.info

export interface BubblePill {
  groupKey: string; label: string; text: string; meta: string; tone: string; count: number
  priority: number; seq: number; workspace: string; pinned: boolean; sessionKey?: string; startedAt?: number
}

export const foldPillKey = (workspace: string): string => `${FOLD_PILL_MARK}${workspace}`

export function selectVisiblePills(pills: readonly BubblePill[], perWorkspace = MAX_PILLS_PER_WORKSPACE, cap = 4): BubblePill[] {
  const { shown, folded } = foldWorkspaceGroups(pills, perWorkspace)
  const candidates = shown.slice()
  for (const [workspace, members] of folded) {
    if (members.length === 0) continue
    const lead = members[0]
    candidates.push({
      groupKey: foldPillKey(workspace), label: workspace, text: `+${members.length}`, meta: '', tone: lead.tone, count: 1,
      priority: Math.min(...members.map((m) => m.priority)), seq: Math.max(...members.map((m) => m.seq)),
      workspace, pinned: false, sessionKey: lead.sessionKey, startedAt: 0,
    })
  }
  candidates.sort((a, b) => a.priority - b.priority || b.seq - a.seq)
  return candidates.slice(0, Math.max(0, Math.floor(cap)))
}
