/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The DOM half of our bubble work: the hover tooltip, interactive approval preview popover,
 * and the click-to-jump handler.
 *
 * The pill is one 8.5px nowrap line (`local/overrides.css`), so a long sentence is clipped by
 * CSS and there is no way to read it. Upstream's stack is also `pointer-events: none` end to
 * end: it never wanted to be interactive. We keep upstream's rule untouched and hand the mouse
 * back to the pill alone from our own stylesheet, then wire the behaviours here.
 *
 * Nothing in `agentCompanion.ts` binds events; it only sets `title` + `dataset.jumpKey` on the
 * pill it just rendered. All listeners live here, on the host element, so an upstream rewrite of
 * the render loop cannot leave dangling handlers behind.
 *
 * Kept free of static Tauri imports so `scripts/test-local-bubble-features.mjs` can load the
 * pure helpers under Node; the `invoke` bridge is imported lazily inside the click handler.
 */

import { decisionFeedback, type SessionApprovalDetail } from './decisionFeedback.ts'

/** Attribute the render loop stamps on a pill with the Orca session it belongs to. */
export const JUMP_KEY_ATTR = 'jumpKey'

/** How long the pill keeps its "jumped/copied" ring after a click, in ms. */
const FEEDBACK_MS = 1_200

/** Grace window before closing the hover popover when the cursor leaves pill → card. */
const POPOVER_HIDE_DELAY_MS = 180

/**
 * The browser tooltip for one pill: the whole sentence, uncut.
 *
 * `title` is deliberate — a native tooltip costs no layout, cannot be clipped by the window and
 * cannot fight upstream's pill styling. The pill's own text is already truncated by CSS, so this
 * is the only place the reader can see all of it.
 */
export function bubbleTooltipText(input: {
  label?: string | null
  text?: string | null
  meta?: string | null
  count?: number | null
  detail?: string | null
}): string {
  const label = (input.label ?? '').trim()
  const text = (input.text ?? '').trim()
  const meta = (input.meta ?? '').trim()
  const detail = (input.detail ?? '').trim()
  const count = Math.max(1, Math.floor(Number(input.count) || 1))
  const headline = label && text && !text.startsWith(label) ? `${label} · ${text}` : text || label
  const lines = [headline]
  if (count > 1) lines.push(`共 ${count} 个会话`)
  if (detail) lines.push(detail)
  if (meta) lines.push(meta)
  return lines.filter(Boolean).join('\n')
}

/** What a click on this pill should do, or `null` when the pill names no session. */
export function jumpTargetOf(
  dataset: Record<string, string | undefined> | null | undefined
): { sessionKey: string; tip: string } | null {
  const sessionKey = String(dataset?.[JUMP_KEY_ATTR] ?? '').trim()
  if (!sessionKey) return null
  const tip = String(dataset?.tip ?? '').trim()
  return { sessionKey, tip }
}

/**
 * The pill stack's box in pet-stage-normalized coordinates (`0..1`), which is the frame the
 * native hit-test loop already works in (`rx`/`ry` in `lib.rs`).
 */
export function stackHitRect(
  host: { getBoundingClientRect(): DOMRectLike } | null | undefined,
  stage: { getBoundingClientRect(): DOMRectLike } | null | undefined
): [number, number, number, number] | null {
  const box = host?.getBoundingClientRect()
  if (!box || !(box.width > 0) || !(box.height > 0)) return null
  const frame = stage?.getBoundingClientRect()
  if (!frame || !(frame.width > 0) || !(frame.height > 0)) return null
  const rect: [number, number, number, number] = [
    (box.left - frame.left) / frame.width,
    (box.top - frame.top) / frame.height,
    box.width / frame.width,
    box.height / frame.height,
  ]
  for (const value of rect) {
    if (!Number.isFinite(value)) return null
  }
  return rect
}

/** Combines two normalized `[left, top, width, height]` rects into their bounding box. */
export function unionNormalizedRects(
  a: [number, number, number, number] | null,
  b: [number, number, number, number] | null,
): [number, number, number, number] | null {
  if (!a) return b
  if (!b) return a
  const left = Math.min(a[0], b[0])
  const top = Math.min(a[1], b[1])
  const right = Math.max(a[0] + a[2], b[0] + b[2])
  const bottom = Math.max(a[1] + a[3], b[1] + b[3])
  return [left, top, right - left, bottom - top]
}

interface DOMRectLike {
  left: number
  top: number
  width: number
  height: number
}

/** True in the desktop app; the OBS browser source has no Tauri bridge and must stay inert. */
function hasTauri(): boolean {
  const w = globalThis as { __TAURI_INTERNALS__?: unknown; isTauri?: unknown }
  return Boolean(w.__TAURI_INTERNALS__ || w.isTauri)
}

async function callTauri<T>(command: string, args: Record<string, unknown>): Promise<T | null> {
  if (!hasTauri()) return null
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return (await invoke(command, args)) as T
  } catch {
    return null
  }
}

/** The element the stack is positioned against; the whole viewport is a fine fallback. */
function stageElement(): HTMLElement | null {
  const doc = (globalThis as { document?: Document }).document
  return doc?.getElementById('pet-stage') ?? null
}

let lastReportedRect: [number, number, number, number] | null | undefined
let reportRaf: number | null = null
let activePopoverEl: HTMLElement | null = null
let activePopoverHost: HTMLElement | null = null
let activePopoverSession: string | null = null
let hidePopoverTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Tells the native hit-test loop where the pills (and any open approval preview card) are.
 */
export function reportBubbleHitRect(host: HTMLElement | null | undefined): void {
  // The popover belongs to one session's pill. A re-render that dropped that pill (the agent's
  // turn finished, the stack folded) produces no mouseout when the pointer did not move, so the
  // popover stayed on screen, over a command that was no longer pending, and kept its rectangle in
  // the window's click-through mask. It ends here, on the first report after the pill is gone.
  if (activePopoverSession && host && !stackHasSession(host, activePopoverSession)) hideApprovalPopover()
  if (!host || !hasTauri()) return
  const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number })
    .requestAnimationFrame
  if (typeof raf !== 'function') {
    pushBubbleHitRect(host)
    return
  }
  if (reportRaf !== null) return
  reportRaf = raf(() => {
    reportRaf = null
    pushBubbleHitRect(host)
  })
}

function pushBubbleHitRect(host: HTMLElement): void {
  const stage = stageElement()
  const hidden = host.classList?.contains('hidden') ?? false
  const hostRect = hidden ? null : stackHitRect(host, stage)
  const popRect =
    activePopoverEl && !activePopoverEl.classList.contains('hidden')
      ? stackHitRect(activePopoverEl, stage)
      : null
  const rect = unionNormalizedRects(hostRect, popRect)
  const same =
    lastReportedRect === rect ||
    (Array.isArray(rect) &&
      Array.isArray(lastReportedRect) &&
      rect.every((value, index) => Math.abs(value - (lastReportedRect as number[])[index]) < 0.001))
  if (same) return
  lastReportedRect = rect
  void callTauri('set_bubble_hit_rect', { rect: rect ? Array.from(rect) : null })
}

/** Whether the pill stack still shows a pill for `session` (a pill re-rendered for the same session counts). */
function stackHasSession(host: HTMLElement, session: string): boolean {
  const pills: unknown = (host as { children?: unknown }).children
  if (!Array.isArray(pills)) return true
  return pills.some(
    (pill) =>
      (pill as { dataset?: Record<string, string | undefined> } | null)?.dataset?.[JUMP_KEY_ATTR] === session,
  )
}

function cancelPopoverHide(): void {
  if (hidePopoverTimer !== null) {
    clearTimeout(hidePopoverTimer)
    hidePopoverTimer = null
  }
}

export function hideApprovalPopover(): void {
  cancelPopoverHide()
  if (activePopoverEl) {
    activePopoverEl.remove()
    activePopoverEl = null
  }
  activePopoverSession = null
  const host = activePopoverHost
  activePopoverHost = null
  if (host) reportBubbleHitRect(host)
}

function schedulePopoverHide(): void {
  cancelPopoverHide()
  hidePopoverTimer = setTimeout(() => {
    hidePopoverTimer = null
    hideApprovalPopover()
  }, POPOVER_HIDE_DELAY_MS)
}

async function copyText(text: string): Promise<boolean> {
  try {
    const nav = (globalThis as { navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } } }).navigator
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  return false
}

function positionPopover(popover: HTMLElement, anchor: HTMLElement): void {
  const win = globalThis.window
  const vw = Math.max(220, win?.innerWidth || 320)
  const vh = Math.max(180, win?.innerHeight || 320)
  const rect = anchor.getBoundingClientRect()
  const maxW = Math.min(268, Math.max(180, vw - 16))
  popover.style.maxWidth = `${maxW}px`
  const popRect = popover.getBoundingClientRect()
  const popW = popRect.width > 0 ? popRect.width : maxW
  const popH = popRect.height > 0 ? popRect.height : 96

  let left = rect.left + rect.width / 2 - popW / 2
  left = Math.max(8, Math.min(vw - popW - 8, left))

  let top = rect.bottom + 6
  if (top + popH > vh - 8 && rect.top - popH - 6 >= 8) {
    top = rect.top - popH - 6
  } else if (top + popH > vh - 8) {
    top = Math.max(8, vh - popH - 8)
  }

  popover.style.left = `${Math.round(left)}px`
  popover.style.top = `${Math.round(top)}px`
}

function canJumpSession(sessionKey: string): boolean {
  return (
    sessionKey.startsWith('term_') ||
    sessionKey.startsWith('structured-agent-session') ||
    sessionKey.startsWith('structworker_')
  )
}

export function showApprovalPopover(
  host: HTMLElement,
  pill: HTMLElement,
  approval: SessionApprovalDetail,
): HTMLElement | null {
  const doc = (globalThis as { document?: Document }).document
  if (!doc?.body) return null
  cancelPopoverHide()

  if (activePopoverEl && activePopoverSession === approval.sessionKey) {
    positionPopover(activePopoverEl, pill)
    reportBubbleHitRect(host)
    return activePopoverEl
  }

  if (activePopoverEl) {
    activePopoverEl.remove()
    activePopoverEl = null
  }

  const popover = doc.createElement('div')
  popover.className = 'local-approval-popover'
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', '待审批内容')

  const head = doc.createElement('div')
  head.className = 'local-approval-head'
  const badge = doc.createElement('span')
  badge.className = 'local-approval-badge'
  const titleParts = [approval.source, approval.tool].filter(Boolean)
  badge.textContent = titleParts.length > 0 ? `⏳ ${titleParts.join(' · ')}` : '⏳ 待确认内容'
  head.appendChild(badge)
  popover.appendChild(head)

  const body = doc.createElement('div')
  body.className = 'local-approval-detail'
  body.textContent = approval.detail
  popover.appendChild(body)

  const actions = doc.createElement('div')
  actions.className = 'local-approval-actions'

  if (canJumpSession(approval.sessionKey)) {
    const jumpBtn = doc.createElement('button')
    jumpBtn.type = 'button'
    jumpBtn.className = 'local-approval-btn is-primary'
    jumpBtn.textContent = '↗ 跳转终端'
    jumpBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      void callTauri<string>('local_orca_jump', {
        sessionKey: approval.sessionKey,
        tip: approval.detail,
      }).then((outcome) => {
        flashPillFeedback(pill, outcome)
        hideApprovalPopover()
      })
    })
    actions.appendChild(jumpBtn)
  }

  const copyBtn = doc.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'local-approval-btn'
  copyBtn.textContent = '📋 复制'
  copyBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    void copyText(approval.detail).then((ok) => {
      copyBtn.textContent = ok ? '✓ 已复制' : '已选中'
      setTimeout(() => {
        if (copyBtn.parentNode) copyBtn.textContent = '📋 复制'
      }, 1_000)
    })
  })
  actions.appendChild(copyBtn)

  popover.appendChild(actions)

  const stopProp = (ev: Event) => ev.stopPropagation()
  popover.addEventListener('mousedown', stopProp)
  popover.addEventListener('pointerdown', stopProp)
  popover.addEventListener('mouseenter', cancelPopoverHide)
  popover.addEventListener('mouseleave', schedulePopoverHide)

  doc.body.appendChild(popover)
  activePopoverEl = popover
  activePopoverHost = host
  activePopoverSession = approval.sessionKey
  positionPopover(popover, pill)
  reportBubbleHitRect(host)
  return popover
}

const attached = new WeakSet<HTMLElement>()

/**
 * Wires hover/click on the bubble stack, once per host element.
 *
 * The click is delegated from the host, so pills created, recycled or removed by the render loop
 * need no listener of their own and can never leak one.
 */
export function attachBubbleStack(host: HTMLElement | null | undefined): void {
  if (!host || attached.has(host)) return
  attached.add(host)
  if (typeof host.addEventListener === 'function') {
    host.addEventListener('click', (event) => {
      void handleBubbleClick(event)
    })
    host.addEventListener('mouseover', (event) => {
      handleBubbleHover(host, event)
    })
    host.addEventListener('mouseout', (event) => {
      const related = (event as MouseEvent).relatedTarget as Node | null
      if (related && (host.contains(related) || activePopoverEl?.contains(related))) return
      schedulePopoverHide()
    })
  }
  const doc = (globalThis as { document?: Document }).document
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Escape' && activePopoverEl) {
        hideApprovalPopover()
      }
    })
  }
  const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
  if (typeof Observer === 'function') {
    try {
      // The stack's box grows a pill at a time; the native rect has to follow without a resize.
      new Observer(() => reportBubbleHitRect(host)).observe(host)
    } catch {
      /* an unobservable host is not worth a broken boot */
    }
  }
  reportBubbleHitRect(host)
}

function handleBubbleHover(host: HTMLElement, event: Event): void {
  const target = event.target as (HTMLElement & { closest?: (sel: string) => HTMLElement | null }) | null
  const pill: HTMLElement | null = target?.closest?.('.agent-bubble') ?? null
  if (!pill) return
  const sessionKey = String(pill.dataset?.[JUMP_KEY_ATTR] ?? '').trim()
  if (!sessionKey) {
    schedulePopoverHide()
    return
  }
  const approval = decisionFeedback.detailOf(sessionKey)
  if (!approval) {
    if (activePopoverSession && activePopoverSession !== sessionKey) {
      hideApprovalPopover()
    }
    return
  }
  showApprovalPopover(host, pill, approval)
}

async function handleBubbleClick(event: Event): Promise<void> {
  const target = event.target as (HTMLElement & { closest?: (sel: string) => HTMLElement | null }) | null
  const pill: HTMLElement | null = target?.closest?.('.agent-bubble') ?? null
  if (!pill) return
  const jump = jumpTargetOf(pill.dataset as Record<string, string | undefined>)
  if (!jump) return
  const outcome = await callTauri<string>('local_orca_jump', {
    sessionKey: jump.sessionKey,
    tip: pill.title || jump.tip,
  })
  flashPillFeedback(pill, outcome)
}

/**
 * One short ring on the pill: `jumped` means Orca raised the session, `copied` means the session
 * could not be raised and its label went to the clipboard instead.
 */
function flashPillFeedback(pill: HTMLElement, outcome: string | null): void {
  if (!outcome || outcome === 'none' || !pill.dataset) return
  pill.dataset.jumpFeedback = outcome === 'jumped' ? 'jumped' : outcome === 'copied' ? 'copied' : 'none'
  const clear = (globalThis as { setTimeout?: (cb: () => void, ms: number) => unknown }).setTimeout
  if (typeof clear !== 'function') return
  clear(() => {
    if (pill.dataset) delete pill.dataset.jumpFeedback
  }, FEEDBACK_MS)
}
