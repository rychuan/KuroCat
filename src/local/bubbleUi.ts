import { decisionFeedback, type SessionApprovalDetail } from './decisionFeedback.ts'

export const JUMP_KEY_ATTR = 'jumpKey'
const FEEDBACK_MS = 1_200
const POPOVER_HIDE_DELAY_MS = 180

type Rect4 = [number, number, number, number]
interface DOMRectLike { left: number; top: number; width: number; height: number }

export function bubbleTooltipText(input: {
  label?: string | null; text?: string | null; meta?: string | null; count?: number | null; detail?: string | null
}): string {
  const label = (input.label ?? '').trim()
  const text = (input.text ?? '').trim()
  const meta = (input.meta ?? '').trim()
  const detail = (input.detail ?? '').trim()
  const count = Math.max(1, Math.floor(Number(input.count) || 1))
  const lines = [label && text && !text.startsWith(label) ? `${label} · ${text}` : text || label]
  if (count > 1) lines.push(`共 ${count} 个会话`)
  if (detail) lines.push(detail)
  if (meta) lines.push(meta)
  return lines.filter(Boolean).join('\n')
}

export function jumpTargetOf(dataset: Record<string, string | undefined> | null | undefined): { sessionKey: string; tip: string } | null {
  const sessionKey = String(dataset?.[JUMP_KEY_ATTR] ?? '').trim()
  return sessionKey ? { sessionKey, tip: String(dataset?.tip ?? '').trim() } : null
}

export function stackHitRect(
  host: { getBoundingClientRect(): DOMRectLike } | null | undefined,
  stage: { getBoundingClientRect(): DOMRectLike } | null | undefined,
): Rect4 | null {
  const box = host?.getBoundingClientRect()
  const frame = stage?.getBoundingClientRect()
  if (!box || !(box.width > 0) || !(box.height > 0) || !frame || !(frame.width > 0) || !(frame.height > 0)) return null
  const rect: Rect4 = [(box.left - frame.left) / frame.width, (box.top - frame.top) / frame.height, box.width / frame.width, box.height / frame.height]
  return rect.every(Number.isFinite) ? rect : null
}

export function unionNormalizedRects(a: Rect4 | null, b: Rect4 | null): Rect4 | null {
  if (!a) return b
  if (!b) return a
  const left = Math.min(a[0], b[0]), top = Math.min(a[1], b[1])
  return [left, top, Math.max(a[0] + a[2], b[0] + b[2]) - left, Math.max(a[1] + a[3], b[1] + b[3]) - top]
}

const hasTauri = (): boolean => {
  const w = globalThis as { __TAURI_INTERNALS__?: unknown; isTauri?: unknown }
  return Boolean(w.__TAURI_INTERNALS__ || w.isTauri)
}

async function callTauri<T>(command: string, args: Record<string, unknown>): Promise<T | null> {
  if (!hasTauri()) return null
  try { return (await (await import('@tauri-apps/api/core')).invoke(command, args)) as T } catch { return null }
}

const stageElement = (): HTMLElement | null => (globalThis as { document?: Document }).document?.getElementById('pet-stage') ?? null

let lastReportedRect: Rect4 | null | undefined
let reportRaf: number | null = null
let activePopoverEl: HTMLElement | null = null
let activePopoverHost: HTMLElement | null = null
let activePopoverSession: string | null = null
let hidePopoverTimer: ReturnType<typeof setTimeout> | null = null

export function reportBubbleHitRect(host: HTMLElement | null | undefined): void {
  if (activePopoverSession && host && !stackHasSession(host, activePopoverSession)) hideApprovalPopover()
  if (!host || !hasTauri()) return
  const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
  if (typeof raf !== 'function') { pushBubbleHitRect(host); return }
  if (reportRaf !== null) return
  reportRaf = raf(() => { reportRaf = null; pushBubbleHitRect(host) })
}

function pushBubbleHitRect(host: HTMLElement): void {
  const stage = stageElement()
  const hostRect = host.classList?.contains('hidden') ? null : stackHitRect(host, stage)
  const popRect = activePopoverEl && !activePopoverEl.classList.contains('hidden') ? stackHitRect(activePopoverEl, stage) : null
  const rect = unionNormalizedRects(hostRect, popRect)
  if (lastReportedRect === rect || (rect && lastReportedRect && rect.every((v, i) => Math.abs(v - lastReportedRect![i]) < 0.001))) return
  lastReportedRect = rect
  void callTauri('set_bubble_hit_rect', { rect: rect ? Array.from(rect) : null })
}

function stackHasSession(host: HTMLElement, session: string): boolean {
  const pills: unknown = (host as { children?: unknown }).children
  return !Array.isArray(pills) || pills.some((p) => (p as { dataset?: Record<string, string | undefined> } | null)?.dataset?.[JUMP_KEY_ATTR] === session)
}

function cancelPopoverHide(): void {
  if (hidePopoverTimer !== null) { clearTimeout(hidePopoverTimer); hidePopoverTimer = null }
}

export function hideApprovalPopover(): void {
  cancelPopoverHide()
  activePopoverEl?.remove()
  activePopoverEl = null
  activePopoverSession = null
  const host = activePopoverHost
  activePopoverHost = null
  if (host) reportBubbleHitRect(host)
}

function schedulePopoverHide(): void {
  cancelPopoverHide()
  hidePopoverTimer = setTimeout(() => { hidePopoverTimer = null; hideApprovalPopover() }, POPOVER_HIDE_DELAY_MS)
}

async function copyText(text: string): Promise<boolean> {
  try {
    const wt = (globalThis as { navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } } }).navigator?.clipboard?.writeText
    if (wt) { await wt(text); return true }
  } catch { /* ignore */ }
  return false
}

function positionPopover(popover: HTMLElement, anchor: HTMLElement): void {
  const win = globalThis.window
  const vw = Math.max(220, win?.innerWidth || 320), vh = Math.max(180, win?.innerHeight || 320)
  const rect = anchor.getBoundingClientRect()
  const maxW = Math.min(268, Math.max(180, vw - 16))
  popover.style.maxWidth = `${maxW}px`
  const pr = popover.getBoundingClientRect()
  const popW = pr.width > 0 ? pr.width : maxW, popH = pr.height > 0 ? pr.height : 96
  const left = Math.max(8, Math.min(vw - popW - 8, rect.left + rect.width / 2 - popW / 2))
  let top = rect.bottom + 6
  if (top + popH > vh - 8) top = rect.top - popH - 6 >= 8 ? rect.top - popH - 6 : Math.max(8, vh - popH - 8)
  popover.style.left = `${Math.round(left)}px`
  popover.style.top = `${Math.round(top)}px`
}

const canJumpSession = (k: string): boolean => k.startsWith('term_') || k.startsWith('structured-agent-session') || k.startsWith('structworker_')

const mkEl = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const el = doc.createElement(tag)
  el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

export function showApprovalPopover(host: HTMLElement, pill: HTMLElement, approval: SessionApprovalDetail): HTMLElement | null {
  const doc = (globalThis as { document?: Document }).document
  if (!doc?.body) return null
  cancelPopoverHide()
  if (activePopoverEl && activePopoverSession === approval.sessionKey) {
    positionPopover(activePopoverEl, pill); reportBubbleHitRect(host); return activePopoverEl
  }
  activePopoverEl?.remove()
  activePopoverEl = null

  const popover = mkEl(doc, 'div', 'local-approval-popover')
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', '待审批内容')
  const head = mkEl(doc, 'div', 'local-approval-head')
  const titleParts = [approval.source, approval.tool].filter(Boolean)
  head.appendChild(mkEl(doc, 'span', 'local-approval-badge', titleParts.length > 0 ? `⏳ ${titleParts.join(' · ')}` : '⏳ 待确认内容'))
  const actions = mkEl(doc, 'div', 'local-approval-actions')
  if (canJumpSession(approval.sessionKey)) {
    const jumpBtn = mkEl(doc, 'button', 'local-approval-btn is-primary', '↗ 跳转终端')
    jumpBtn.type = 'button'
    jumpBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      void callTauri<string>('local_orca_jump', { sessionKey: approval.sessionKey, tip: approval.detail }).then((o) => {
        flashPillFeedback(pill, o); hideApprovalPopover()
      })
    })
    actions.appendChild(jumpBtn)
  }
  const copyBtn = mkEl(doc, 'button', 'local-approval-btn', '📋 复制')
  copyBtn.type = 'button'
  copyBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    void copyText(approval.detail).then((ok) => {
      copyBtn.textContent = ok ? '✓ 已复制' : '已选中'
      setTimeout(() => { if (copyBtn.parentNode) copyBtn.textContent = '📋 复制' }, 1_000)
    })
  })
  actions.appendChild(copyBtn)
  popover.append(head, mkEl(doc, 'div', 'local-approval-detail', approval.detail), actions)

  const stopProp = (ev: Event) => ev.stopPropagation()
  popover.addEventListener('mousedown', stopProp)
  popover.addEventListener('pointerdown', stopProp)
  popover.addEventListener('mouseenter', cancelPopoverHide)
  popover.addEventListener('mouseleave', schedulePopoverHide)
  doc.body.appendChild(popover)
  activePopoverEl = popover; activePopoverHost = host; activePopoverSession = approval.sessionKey
  positionPopover(popover, pill); reportBubbleHitRect(host)
  return popover
}

const attached = new WeakSet<HTMLElement>()

export function attachBubbleStack(host: HTMLElement | null | undefined): void {
  if (!host || attached.has(host)) return
  attached.add(host)
  if (typeof host.addEventListener === 'function') {
    host.addEventListener('click', (event) => { void handleBubbleClick(event) })
    host.addEventListener('mouseover', (event) => { handleBubbleHover(host, event) })
    host.addEventListener('mouseout', (event) => {
      const related = (event as MouseEvent).relatedTarget as Node | null
      if (related && (host.contains(related) || activePopoverEl?.contains(related))) return
      schedulePopoverHide()
    })
  }
  const doc = (globalThis as { document?: Document }).document
  doc?.addEventListener?.('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape' && activePopoverEl) hideApprovalPopover()
  })
  const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
  if (typeof Observer === 'function') {
    try { new Observer(() => reportBubbleHitRect(host)).observe(host) } catch { /* ignore */ }
  }
  reportBubbleHitRect(host)
}

const pillOf = (event: Event): HTMLElement | null =>
  (event.target as (HTMLElement & { closest?: (sel: string) => HTMLElement | null }) | null)?.closest?.('.agent-bubble') ?? null

function handleBubbleHover(host: HTMLElement, event: Event): void {
  const pill = pillOf(event)
  if (!pill) return
  const sessionKey = String(pill.dataset?.[JUMP_KEY_ATTR] ?? '').trim()
  if (!sessionKey) { schedulePopoverHide(); return }
  const approval = decisionFeedback.detailOf(sessionKey)
  if (!approval) { if (activePopoverSession && activePopoverSession !== sessionKey) hideApprovalPopover(); return }
  showApprovalPopover(host, pill, approval)
}

async function handleBubbleClick(event: Event): Promise<void> {
  const pill = pillOf(event)
  const jump = pill ? jumpTargetOf(pill.dataset as Record<string, string | undefined>) : null
  if (!pill || !jump) return
  flashPillFeedback(pill, await callTauri<string>('local_orca_jump', { sessionKey: jump.sessionKey, tip: pill.title || jump.tip }))
}

function flashPillFeedback(pill: HTMLElement, outcome: string | null): void {
  if (!outcome || outcome === 'none' || !pill.dataset) return
  pill.dataset.jumpFeedback = outcome === 'jumped' ? 'jumped' : outcome === 'copied' ? 'copied' : 'none'
  const set = (globalThis as { setTimeout?: (cb: () => void, ms: number) => unknown }).setTimeout
  if (typeof set === 'function') set(() => { if (pill.dataset) delete pill.dataset.jumpFeedback }, FEEDBACK_MS)
}
