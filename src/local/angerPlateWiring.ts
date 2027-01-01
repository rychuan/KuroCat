import { onAngerPlateFit, setAngerPlateSettings, type AngerPlateSettings } from './angerPlate';

export interface AngerPlateFitPayload {
  scale: number;
  requested: number;
  clamped: boolean;
  offsetX: number;
  offsetY: number;
  effectiveOffsetX: number;
  effectiveOffsetY: number;
  offsetClamped: boolean;
}

export const ANGER_PLATE_FIT_EVENT = 'kuro-anger-plate-fit';

export interface AngerPlateSettingsPayload {
  angerPlateEnabled?: unknown;
  angerPlateArcsEnabled?: unknown;
  angerPlateFollowAnger?: unknown;
  angerPlateLevelBadge?: unknown;
  angerPlateOffsetX?: unknown;
  angerPlateOffsetY?: unknown;
  angerPlateScale?: unknown;
  angerPlateShake?: unknown;
  angerPlateHoldSec?: unknown;
  angerPlateContent?: unknown;
}

export interface AngerPlateSettingsHandle { dispose(): void; }

export async function attachAngerPlateSettings(): Promise<AngerPlateSettingsHandle> {
  const apply = (raw: unknown): AngerPlateSettings => setAngerPlateSettings((raw ?? {}) as AngerPlateSettingsPayload);
  let unlisten: (() => void) | null = null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    unlisten = await listen<unknown>('kuro-settings', (ev) => { apply(ev.payload); });
  } catch { /* non-Tauri */ }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    apply(await invoke<unknown>('get_settings'));
  } catch { /* non-Tauri */ }

  let reported: AngerPlateFitPayload | null = null;
  const report = (fit: AngerPlateFitPayload | null): void => {
    reported = fit;
    void import('@tauri-apps/api/event').then(({ emit }) => emit(ANGER_PLATE_FIT_EVENT, fit)).catch(() => {});
  };
  onAngerPlateFit((fit) => report({
    scale: fit.scale, requested: fit.requested, clamped: fit.clamped,
    offsetX: fit.offsetX, offsetY: fit.offsetY,
    effectiveOffsetX: fit.effectiveOffsetX, effectiveOffsetY: fit.effectiveOffsetY,
    offsetClamped: fit.offsetClamped,
  }));
  const onResize = (): void => { if (reported) report(null); };
  globalThis.window?.addEventListener('resize', onResize);

  return {
    dispose(): void {
      unlisten?.();
      unlisten = null;
      globalThis.window?.removeEventListener('resize', onResize);
      onAngerPlateFit(null);
    },
  };
}
