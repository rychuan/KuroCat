import {
  bubbleText,
  bubbleTonePriority,
  isPinnedStatus,
  type BubblePill,
} from './bubblePolicy'
import { bubbleTooltipText } from './bubbleUi'
import { decisionFeedback } from './decisionFeedback.ts'

export interface CompanionBubble {
  key: string
  label: string
  text: string
  meta: string
  tone: string
  status: string
  seq: number
}

export function selectBubbleEvictionKey(
  entries: Iterable<CompanionBubble>,
  keepKey: string,
): string | null {
  let victim: CompanionBubble | null = null
  for (const entry of entries) {
    if (entry.key === keepKey) continue
    if (!victim) {
      victim = entry
      continue
    }
    const rank = bubbleTonePriority(entry.tone)
    const victimRank = bubbleTonePriority(victim.tone)
    if (rank > victimRank || (rank === victimRank && entry.seq < victim.seq)) victim = entry
  }
  return victim?.key ?? null
}

export function collectBubblePills(
  entries: Iterable<CompanionBubble>,
  startedAt: (key: string) => number,
): BubblePill[] {
  const groups = new Map<string, BubblePill>()
  for (const bubble of entries) {
    const groupKey = `${bubble.tone}\0${bubble.label}\0${bubble.text}\0${bubble.meta}`
    const priority = bubbleTonePriority(bubble.tone)
    const previous = groups.get(groupKey)
    if (previous) {
      previous.count += 1
      previous.priority = Math.min(previous.priority, priority)
      previous.seq = Math.max(previous.seq, bubble.seq)
      continue
    }
    groups.set(groupKey, {
      groupKey,
      label: bubble.label,
      text: bubble.text,
      meta: bubble.meta,
      tone: bubble.tone,
      count: 1,
      priority,
      seq: bubble.seq,
      workspace: bubble.label,
      pinned: isPinnedStatus(bubble.status),
      sessionKey: bubble.key,
      startedAt: startedAt(bubble.key),
    })
  }
  return Array.from(groups.values()).sort((a, b) => a.priority - b.priority || b.seq - a.seq)
}

export interface BubblePillView {
  formatted: string
  tooltip: string
  jumpKey?: string
}

export function bubblePillView(pill: BubblePill, now: number): BubblePillView {
  const icon =
    pill.tone === 'working'
      ? '💻'
      : pill.tone === 'thinking'
        ? '🧠'
        : pill.tone === 'waiting'
          ? '⏳'
          : pill.tone === 'done'
            ? '✅'
            : pill.tone === 'error'
              ? '❌'
              : '🐾'
  const hasLabel = Boolean(pill.label && pill.label !== 'AI' && pill.label !== 'MCP')
  const shownText = bubbleText(pill.text, pill.tone, pill.startedAt ?? 0, now)
  const formatted = hasLabel
    ? `${icon} ${pill.label}${pill.count > 1 ? ` ×${pill.count}` : ''} · ${shownText}`
    : `${icon} ${pill.count > 1 ? `×${pill.count} ` : ''}${shownText}`
  const approval = pill.sessionKey ? decisionFeedback.detailOf(pill.sessionKey, now) : null
  return {
    formatted,
    tooltip: bubbleTooltipText({
      label: pill.label,
      text: shownText,
      meta: pill.meta,
      count: pill.count,
      detail: approval?.detail,
    }),
    jumpKey: pill.sessionKey,
  }
}

export function bubbleOrderChanged<T>(ordered: readonly T[], settled: readonly T[]): boolean {
  for (let i = 0; i < ordered.length; i += 1) {
    if (settled[i] !== ordered[i]) return true
  }
  return false
}
