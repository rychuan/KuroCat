/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The DOM half of our bubble work: the hover tooltip and the click-to-jump handler.
 *
 * The pill is one 8.5px nowrap line (`local/overrides.css`), so a long sentence is clipped by
 * CSS and there is no way to read it. Upstream's stack is also `pointer-events: none` end to
 * end: it never wanted to be interactive. We keep upstream's rule untouched and hand the mouse
 * back to the pill alone from our own stylesheet, then wire the two behaviours here.
 *
 * Nothing in `agentCompanion.ts` binds events; it only sets `title` + `dataset.jumpKey` on the
 * pill it just rendered. All listeners live here, on the host element, so an upstream rewrite of
 * the render loop cannot leave dangling handlers behind.
 *
 * Kept free of static Tauri imports so `scripts/test-local-bubble-features.mjs` can load the
 * pure helpers under Node; the `invoke` bridge is imported lazily inside the click handler.
 */

/** Attribute the render loop stamps on a pill with the Orca session it belongs to. */
export const JUMP_KEY_ATTR = 'jumpKey'

/** How long the pill keeps its "jumped/copied" ring after a click, in ms. */
const FEEDBACK_MS = 1_200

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
}): string {
  const label = (input.label ?? '').trim()
  const text = (input.text ?? '').trim()
  const meta = (input.meta ?? '').trim()
  const count = Math.max(1, Math.floor(Number(input.count) || 1))
  const headline = label && text && !text.startsWith(label) ? `${label} · ${text}` : text || label
  const lines = [headline]
  if (count > 1) lines.push(`共 ${count} 个会话`)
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
 *
 * Reported so the window can stop being click-through over the pills and only over them: the cat
 * keeps its own silhouette rects, and every pixel outside the stack's box is untouched. `null`
 * means "nobody should catch the mouse here", which is what a hidden or empty stack reports — and
 * also what a stack with no usable stage reports.
 *
 * The stage is not optional detail. Normalizing against a missing stage used to fall back to
 * `left/top = 0, width/height = 1`, which hands out **pixels** where the native side expects 0..1;
 * `sanitize_rect` clamps those into a box the cursor (normalized) can never be inside, so the pill
 * looked clickable and swallowed nothing — the window stayed click-through (2026-12-10 audit, F4).
 * A frame we cannot measure is a frame we do not report: same answer as a hidden stack, and the
 * `host` half already worked this way.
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

/**
 * Tells the native hit-test loop where the pills are.
 *
 * Called on every layout change (`main.ts`) and whenever the stack resizes, so the region the
 * window claims the mouse for is never stale — a stale rect would either eat desktop clicks or
 * make a visible pill unclickable. Repeated identical rects are dropped before they cross the IPC
 * boundary.
 */
export function reportBubbleHitRect(host: HTMLElement | null | undefined): void {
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
  const hidden = host.classList?.contains('hidden') ?? false
  const rect = hidden ? null : stackHitRect(host, stageElement())
  const same =
    lastReportedRect === rect ||
    (Array.isArray(rect) &&
      Array.isArray(lastReportedRect) &&
      rect.every((value, index) => Math.abs(value - (lastReportedRect as number[])[index]) < 0.001))
  if (same) return
  lastReportedRect = rect
  void callTauri('set_bubble_hit_rect', { rect: rect ? Array.from(rect) : null })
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
