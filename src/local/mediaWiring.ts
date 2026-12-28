/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * One hook for the whole "is audio playing → put the headphones on" pipeline, so `main.ts` keeps
 * two markers instead of four:
 *
 *   subscribe to `kuro-media-active`  →  pull the current answer once  →  debounce (2 s / 6 s)
 *
 * The debounce itself is `media.ts`; this module only has to get the raw signal in, in the order
 * that cannot lose a transition: subscribe first, then pull, because the native poller only emits
 * changes and would otherwise report nothing for music that was already playing at launch.
 *
 * `@tauri-apps/api` is imported lazily inside the function, so importing `src/local` never pulls
 * the Tauri bridge into a Node test or the OBS browser source.
 */

import { createMediaGate } from './media'
import { headBob } from './headBob.ts'

export interface MediaHeadphonesOptions {
  /** Would the cat wear them right now? Asked again after every debounced flip. */
  getAuto(): boolean
  /** Put them on, or take them off (engines + bubble layout). */
  apply(wear: boolean): void
  /**
   * Publishes the debounced flag before `getAuto` is asked again, so the caller's own state (the
   * variable `getAuto` reads) is already up to date when it answers.
   */
  publish(active: boolean): void
  /**
   * The headphone mode as the person set it. Only `auto` means "because music is playing": `getAuto`
   * is also true when the headphones are simply set to `on`, and a cat told to wear them does not
   * sway. Optional, so an older caller still works; then `auto` is taken from `getAuto`.
   */
  getMode?(): 'auto' | 'on' | 'off'
}

export interface MediaHeadphonesHandle {
  /** Stops the timer and drops the event listener. */
  dispose(): void
}

/** The event the native poller emits, one frame per transition. */
const MEDIA_EVENT = 'kuro-media-active'

/**
 * Wires playback to the headphones and returns a handle that tears both halves down.
 *
 * Resolves once the listener is in place and the startup pull has been answered — that is what
 * lets the caller await it inside its boot `Promise.all`, exactly where the raw `listen(...)`
 * used to sit.
 */
export async function attachMediaHeadphones(
  options: MediaHeadphonesOptions,
): Promise<MediaHeadphonesHandle> {
  const gate = createMediaGate({
    onChange: (active) => {
      options.publish(active)
      // The debounced answer is one of the two signals the head sway follows (src/local/headBob.ts);
      // the raw one is the other. Together they let the sway stop as soon as the music pauses,
      // while the headphones stay on for their six seconds.
      headBob.noteActive(active)
      headBob.noteMode(isAuto())
      options.apply(options.getAuto())
    },
  })

  const isAuto = (): boolean => (options.getMode ? options.getMode() === 'auto' : Boolean(options.getAuto()))
  // The playback signal only arrives while the mode is `auto` (the native poller reads nothing
  // otherwise), so a change of mode mid-song would leave the sway's last answer standing. The
  // mode is therefore re-read on its own, about once a second.
  const modeWatch = setInterval(() => headBob.noteMode(isAuto()), 1_000)
  headBob.noteMode(isAuto())

  let unlisten: (() => void) | null = null
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlisten = await listen<{ active?: boolean }>(MEDIA_EVENT, (ev) => {
      gate.setRaw(Boolean(ev.payload?.active))
      headBob.noteRaw(Boolean(ev.payload?.active))
    })
  } catch {
    // No Tauri bridge (or an older backend): the gate simply never sees a signal.
  }

  // The poller only emits transitions, so pull the current answer once: music already playing at
  // launch would otherwise never reach the gate at all. It has been playing since before the app
  // started, so it skips the on-delay.
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const now = await invoke<boolean>('local_media_active').catch(() => false)
    gate.setRaw(Boolean(now), true)
    headBob.noteRaw(Boolean(now))
  } catch {
    // older backend or non-Tauri
  }

  return {
    dispose(): void {
      clearInterval(modeWatch)
      gate.dispose()
      unlisten?.()
      unlisten = null
    },
  }
}
