import { bubbleText, bubbleTonePriority, isPinnedStatus, type BubblePill } from './bubblePolicy'
import { bubbleTooltipText } from './bubbleUi'
import { decisionFeedback } from './decisionFeedback.ts'

export interface CompanionBubble { key: string; label: string; text: string; meta: string; tone: string; status: string; seq: number }
export interface BubblePillView { formatted: string; tooltip: string; jumpKey?: string }

const TONE_ICONS: Record<string, string> = { working: '💻', thinking: '🧠', waiting: '⏳', done: '✅', error: '❌' }

export function selectBubbleEvictionKey(entries: Iterable<CompanionBubble>, keepKey: string): string | null {
  let victim: CompanionBubble | null = null, victimRank = 0
  for (const entry of entries) {
    if (entry.key === keepKey) continue
    const rank = bubbleTonePriority(entry.tone)
    if (!victim || rank > victimRank || (rank === victimRank && entry.seq < victim.seq)) { victim = entry; victimRank = rank }
  }
  return victim?.key ?? null
}

export function collectBubblePills(entries: Iterable<CompanionBubble>, startedAt: (key: string) => number): BubblePill[] {
  const groups = new Map<string, BubblePill>()
  for (const b of entries) {
    const groupKey = `${b.tone}\0${b.label}\0${b.text}\0${b.meta}`, priority = bubbleTonePriority(b.tone)
    const prev = groups.get(groupKey)
    if (prev) { prev.count += 1; prev.priority = Math.min(prev.priority, priority); prev.seq = Math.max(prev.seq, b.seq); continue }
    groups.set(groupKey, { groupKey, label: b.label, text: b.text, meta: b.meta, tone: b.tone, count: 1, priority, seq: b.seq, workspace: b.label, pinned: isPinnedStatus(b.status), sessionKey: b.key, startedAt: startedAt(b.key) })
  }
  return Array.from(groups.values()).sort((a, b) => a.priority - b.priority || b.seq - a.seq)
}

export function bubblePillView(pill: BubblePill, now: number): BubblePillView {
  const icon = TONE_ICONS[pill.tone] ?? '🐾'
  const hasLabel = Boolean(pill.label && pill.label !== 'AI' && pill.label !== 'MCP')
  const shownText = bubbleText(pill.text, pill.tone, pill.startedAt ?? 0, now)
  const formatted = hasLabel
    ? `${icon} ${pill.label}${pill.count > 1 ? ` ×${pill.count}` : ''} · ${shownText}`
    : `${icon} ${pill.count > 1 ? `×${pill.count} ` : ''}${shownText}`
  const approval = pill.sessionKey ? decisionFeedback.detailOf(pill.sessionKey, now) : null
  return {
    formatted,
    tooltip: bubbleTooltipText({ label: pill.label, text: shownText, meta: pill.meta, count: pill.count, detail: approval?.detail }),
    jumpKey: pill.sessionKey,
  }
}

export function bubbleOrderChanged<T>(ordered: readonly T[], settled: readonly T[]): boolean {
  for (let i = 0; i < ordered.length; i += 1) if (settled[i] !== ordered[i]) return true
  return false
}
