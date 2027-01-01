export interface MediaGateOptions {
  onDelayMs?: number
  offDelayMs?: number
  onChange?: (active: boolean) => void
  timers?: { setTimeout?: (handler: () => void, ms: number) => unknown; clearTimeout?: (handle: unknown) => void }
}

export const MEDIA_ON_DELAY_MS = 2_000
export const MEDIA_OFF_DELAY_MS = 6_000

export interface MediaGate { setRaw(active: boolean, immediate?: boolean): boolean; current(): boolean; dispose(): void }

export function createMediaGate(options: MediaGateOptions = {}): MediaGate {
  const onDelay = Math.max(0, options.onDelayMs ?? MEDIA_ON_DELAY_MS)
  const offDelay = Math.max(0, options.offDelayMs ?? MEDIA_OFF_DELAY_MS)
  const setTimer = options.timers?.setTimeout ?? ((h: () => void, ms: number) => setTimeout(h, ms))
  const clearTimer = options.timers?.clearTimeout ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))

  let raw = false, active = false, timer: unknown = null
  const cancel = (): void => { if (timer !== null) { clearTimer(timer); timer = null } }
  const settle = (): void => { timer = null; if (raw !== active) { active = raw; options.onChange?.(active) } }

  return {
    setRaw(next: boolean, immediate = false): boolean {
      raw = next
      if (immediate && raw !== active) { cancel(); settle(); return active }
      if (raw === active) { cancel(); return active }
      if (timer === null) timer = setTimer(settle, raw ? onDelay : offDelay)
      return active
    },
    current: () => active,
    dispose: cancel,
  }
}
