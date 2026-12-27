/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * Turns the raw "some process is running the output device" signal from
 * `src-tauri/src/local/media_activity.rs` into "the person is listening to something", so the cat
 * can wear its headphones while music or a video plays (upstream's `auto` only means game /
 * gamepad).
 *
 * Two timers do the work:
 *   - on-delay: a notification blip must not put the cans on, so playback has to last a while;
 *   - off-delay: pausing a video for a few seconds must not take them off again.
 *
 * Timers are injectable so this stays testable in milliseconds instead of seconds.
 */

export interface MediaGateOptions {
  /** Continuous output this long before the cat wears them. */
  onDelayMs?: number
  /** Silence this long before the cat takes them off. */
  offDelayMs?: number
  /** Called whenever the debounced answer flips. */
  onChange?: (active: boolean) => void
  timers?: {
    setTimeout?: (handler: () => void, ms: number) => unknown
    clearTimeout?: (handle: unknown) => void
  }
}

/** Upstream's notification sounds are well under a second; real playback lasts much longer. */
export const MEDIA_ON_DELAY_MS = 2_000

/** Long enough for a pause or a track change, short enough to feel responsive. */
export const MEDIA_OFF_DELAY_MS = 6_000

export interface MediaGate {
  /**
   * Raw device activity just changed. Returns the debounced answer after this call.
   * `immediate` skips the delay: it is for the startup pull, where "playing" means the sound was
   * already going before the app launched and so has already outlasted the on-delay.
   */
  setRaw(active: boolean, immediate?: boolean): boolean
  /** The debounced answer right now. */
  current(): boolean
  dispose(): void
}

export function createMediaGate(options: MediaGateOptions = {}): MediaGate {
  const onDelay = Math.max(0, options.onDelayMs ?? MEDIA_ON_DELAY_MS)
  const offDelay = Math.max(0, options.offDelayMs ?? MEDIA_OFF_DELAY_MS)
  const setTimeoutImpl =
    options.timers?.setTimeout ?? ((handler: () => void, ms: number) => setTimeout(handler, ms))
  const clearTimeoutImpl =
    options.timers?.clearTimeout ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  let raw = false
  let active = false
  let timer: unknown = null

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeoutImpl(timer)
      timer = null
    }
  }

  const settle = (): void => {
    timer = null
    if (raw === active) return
    active = raw
    options.onChange?.(active)
  }

  return {
    setRaw(next: boolean, immediate = false): boolean {
      raw = next
      if (immediate && raw !== active) {
        cancel()
        settle()
        return active
      }
      // The debounced answer already matches: nothing to wait for, and any pending deadline is
      // for a transition that no longer applies.
      if (raw === active) {
        cancel();
        return active;
      }
      // One deadline at a time: a long playback must not keep restarting its own timer, and the
      // handler re-reads `raw` so a late flip applies the current truth, not the armed one.
      if (timer === null) {
        timer = setTimeoutImpl(settle, raw ? onDelay : offDelay);
      }
      return active;
    },
    current(): boolean {
      return active
    },
    dispose(): void {
      cancel()
    }
  }
}
