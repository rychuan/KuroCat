/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * One hook for the anger plate's three menu settings, so every window that owns a 3D scene keeps
 * **one line** and the plate module keeps its own state:
 *
 *   subscribe to `kuro-settings`  →  pull the current settings once  →  `setAngerPlateSettings`
 *
 * Why a hook and not a setter on the engine: `stepAngerPlate` is called from inside the grumpy block
 * of `catEngine3d.ts`, one line that is deliberately the plate's *only* footprint in an upstream hot
 * file (`LOCAL_FORK.md` #23). Threading three settings through that call would mean a new argument,
 * a new public setter on the engine and a new marker block; instead the plate reads
 * `angerPlateSettings()` and this module is what fills it in.
 *
 * Why it has to be attached twice: the pet window and the OBS overlay are separate JS contexts, each
 * with its own copy of this module and its own `KuroCatEngine3D`. `main.ts` attaches it inside its
 * existing boot list; `obsMain.ts` attaches it next to its own `kuro-settings` listener.
 *
 * The subscribe-then-pull order is the same one `mediaWiring.ts` uses and for the same reason: the
 * event only fires on a change, so a plate setting saved in a previous run would otherwise never
 * reach this context.
 *
 * `@tauri-apps/api` is imported lazily inside the function, so importing `src/local` never pulls the
 * Tauri bridge into a Node test or the OBS browser source.
 *
 * Round 33 added the one thing that flows the *other* way: the pet window measures what the size slider
 * actually got (`plateScaleFit`), and `ANGER_PLATE_FIT_EVENT` carries that answer to the menu.
 */

import { onAngerPlateFit, setAngerPlateSettings, type AngerPlateSettings } from './angerPlate'

/** What one visible frame measured for the size slider, as the menu reads it. */
export interface AngerPlateFitPayload {
  scale: number
  requested: number
  clamped: boolean
  /** Round 66: the position offsets, in keyboard-width units (requested vs what the window allowed). */
  offsetX: number
  offsetY: number
  effectiveOffsetX: number
  effectiveOffsetY: number
  offsetClamped: boolean
}

/** The event the measured size travels on; `null` means 「the last answer is no longer valid」. */
export const ANGER_PLATE_FIT_EVENT = 'kuro-anger-plate-fit'

/** The `kuro-settings` payload's four fields, in the camelCase the Rust side serializes. */
export interface AngerPlateSettingsPayload {
  angerPlateEnabled?: unknown
  angerPlateArcsEnabled?: unknown
  angerPlateFollowAnger?: unknown
  angerPlateLevelBadge?: unknown
  angerPlateOffsetX?: unknown
  angerPlateOffsetY?: unknown
  angerPlateScale?: unknown
  angerPlateShake?: unknown
  angerPlateHoldSec?: unknown
  /** Round 41: the per-locale content override block (`linesByLocale`). */
  angerPlateContent?: unknown
}

export interface AngerPlateSettingsHandle {
  /** Drops the event listener. The settings already applied stay applied. */
  dispose(): void
}

/** The event the settings live on (the same one every window already listens to). */
const SETTINGS_EVENT = 'kuro-settings'

/**
 * Wires the three `angerPlate*` settings into `src/local/angerPlate.ts`.
 *
 * Resolves once the listener is in place and the startup pull has been answered, so the caller can
 * `await` it inside its boot `Promise.all` exactly where a raw `listen(...)` would have sat.
 */
export async function attachAngerPlateSettings(): Promise<AngerPlateSettingsHandle> {
  const apply = (raw: unknown): AngerPlateSettings =>
    setAngerPlateSettings((raw ?? {}) as AngerPlateSettingsPayload)

  let unlisten: (() => void) | null = null
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlisten = await listen<unknown>(SETTINGS_EVENT, (ev) => {
      apply(ev.payload)
    })
  } catch {
    // No Tauri bridge (or an older backend): the plate keeps its defaults.
  }

  // The event only carries *changes*, so pull the current answer once: a size the owner set in a
  // previous run would otherwise never reach this window.
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    apply(await invoke<unknown>('get_settings'))
  } catch {
    // older backend or non-Tauri
  }

  // Round 33: what the size slider actually got. The clamp is only ever measured here, in this
  // window's engine context, on a visible frame — so each new answer is relayed to the menu, which
  // shows the size that is really on screen instead of the one the thumb points at. `fit` is the
  // plate module's scratch object, so the three numbers are copied out before anything async runs.
  let reported: AngerPlateFitPayload | null = null
  const report = (fit: AngerPlateFitPayload | null): void => {
    reported = fit
    void import('@tauri-apps/api/event')
      .then(({ emit }) => emit(ANGER_PLATE_FIT_EVENT, fit))
      .catch(() => {
        // No Tauri bridge (the OBS browser source, a Node test): the menu is not listening anyway.
      })
  }
  onAngerPlateFit((fit) =>
    report({
      scale: fit.scale,
      requested: fit.requested,
      clamped: fit.clamped,
      offsetX: fit.offsetX,
      offsetY: fit.offsetY,
      effectiveOffsetX: fit.effectiveOffsetX,
      effectiveOffsetY: fit.effectiveOffsetY,
      offsetClamped: fit.offsetClamped,
    }),
  )
  // A measurement belongs to the window size it was taken at. Resizing makes it stale until the
  // next outburst, and a stale 「最多 1.25×」 is a wrong sentence, so it is withdrawn.
  const onResize = (): void => {
    if (reported) report(null)
  }
  globalThis.window?.addEventListener('resize', onResize)

  return {
    dispose(): void {
      unlisten?.()
      unlisten = null
      globalThis.window?.removeEventListener('resize', onResize)
      onAngerPlateFit(null)
    },
  }
}
