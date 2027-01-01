import { createMediaGate } from './media'
import { headBob } from './headBob.ts'

export interface MediaHeadphonesOptions {
  getAuto(): boolean
  apply(wear: boolean): void
  publish(active: boolean): void
  getMode?(): 'auto' | 'on' | 'off'
}
export interface MediaHeadphonesHandle { dispose(): void }

const MEDIA_EVENT = 'kuro-media-active'

export async function attachMediaHeadphones(options: MediaHeadphonesOptions): Promise<MediaHeadphonesHandle> {
  const isAuto = (): boolean => (options.getMode ? options.getMode() === 'auto' : Boolean(options.getAuto()))
  const gate = createMediaGate({
    onChange: (active) => {
      options.publish(active)
      headBob.noteActive(active)
      headBob.noteMode(isAuto())
      options.apply(options.getAuto())
    },
  })
  const modeWatch = setInterval(() => headBob.noteMode(isAuto()), 1_000)
  headBob.noteMode(isAuto())

  let unlisten: (() => void) | null = null
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlisten = await listen<{ active?: boolean }>(MEDIA_EVENT, (ev) => {
      gate.setRaw(Boolean(ev.payload?.active))
      headBob.noteRaw(Boolean(ev.payload?.active))
    })
  } catch { /* non-Tauri */ }

  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const now = await invoke<boolean>('local_media_active').catch(() => false)
    gate.setRaw(Boolean(now), true)
    headBob.noteRaw(Boolean(now))
  } catch { /* non-Tauri */ }

  return {
    dispose(): void {
      clearInterval(modeWatch)
      gate.dispose()
      unlisten?.()
      unlisten = null
    },
  }
}
