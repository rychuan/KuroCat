import { listen } from '@tauri-apps/api/event';
import {
  ANGER_PLATE_HOLD_RANGE,
  ANGER_PLATE_SCALE_RANGE,
  clampAngerPlateHoldSec,
  clampAngerPlateOffset,
  clampAngerPlateScale,
  normalizeAngerPlateContent,
  type AngerPlateContentSettings,
} from './angerPlate';
import { initAngerPlateEditor, type AngerPlateEditor } from './angerPlateEditor';
import { ANGER_PLATE_EDITOR_COPY } from './angerPlateMenuCopy';
import { ANGER_PLATE_FIT_EVENT, type AngerPlateFitPayload } from './angerPlateWiring';
import {
  angerPlateClampedHint,
  angerPlateHint,
  angerPlateLabel,
  type AngerPlateHintKey,
  type AngerPlateLabelKey,
} from './strings';

export interface AngerPlateMenuSettings {
  angerPlateEnabled?: boolean;
  angerPlateArcsEnabled?: boolean;
  angerPlateLevelBadge?: boolean;
  angerPlateOffsetX?: number;
  angerPlateOffsetY?: number;
  angerPlateScale?: number;
  angerPlateHoldSec?: number;
  angerPlateContent?: AngerPlateContentSettings;
}

export interface AngerPlateMenuHost<S extends AngerPlateMenuSettings> {
  getSettings: () => S;
  setSettings: (settings: S) => void;
  updateSettings: (settings: S) => Promise<S>;
  applySettingsPatch: (patch: Partial<AngerPlateMenuSettings>) => void;
  nextSettingsPatchSeq: () => number;
  getSettingsPatchSeq: () => number;
  setContentInFlight: (active: boolean) => void;
  syncUI: () => void;
  setToggleSwitch: (id: string, on: boolean) => void;
  getLocale: () => string;
  inTauriMode: boolean;
  listenEvents: boolean;
}

export interface AngerPlateMenuHandle {
  sync: () => void;
}

export function attachAngerPlateMenu<S extends AngerPlateMenuSettings>(
  host: AngerPlateMenuHost<S>,
): AngerPlateMenuHandle {
  const scaleEl = document.getElementById('anger-plate-scale') as HTMLInputElement | null;
  const offsetXEl = document.getElementById('anger-plate-offset-x') as HTMLInputElement | null;
  const offsetYEl = document.getElementById('anger-plate-offset-y') as HTMLInputElement | null;
  const offsetResetEl = document.getElementById('anger-plate-offset-reset') as HTMLButtonElement | null;
  const offsetClampedEl = document.getElementById('anger-plate-offset-clamped');
  const scaleValueEl = document.getElementById('anger-plate-scale-value') as HTMLSpanElement | null;
  let fit: AngerPlateFitPayload | null = null;

  const fillLabels = (): void => {
    const settings = host.getSettings();
    const holdSec = clampAngerPlateHoldSec(settings.angerPlateHoldSec ?? ANGER_PLATE_HOLD_RANGE.default);
    document.querySelectorAll<HTMLElement>('[data-anger-plate-text]').forEach((el) => {
      const key = el.dataset.angerPlateText as AngerPlateLabelKey | undefined;
      if (key) el.textContent = angerPlateLabel(key);
    });
    document.querySelectorAll<HTMLElement>('[data-anger-plate-hint]').forEach((el) => {
      const key = el.dataset.angerPlateHint as AngerPlateHintKey | undefined;
      if (key) el.title = angerPlateHint(key, undefined, holdSec);
    });
    document.querySelectorAll<HTMLElement>('[data-anger-plate-title]').forEach((el) => {
      const key = el.dataset.angerPlateTitle as AngerPlateLabelKey | undefined;
      if (key) el.title = angerPlateLabel(key);
    });
    scaleEl?.setAttribute('aria-label', angerPlateLabel('scale'));
    offsetResetEl?.setAttribute('aria-label', angerPlateLabel('reset'));
  };

  const scaleText = (value: number): string => `${value.toFixed(2).replace(/(\.\d)0$/, '$1')}×`;

  const updateScaleVisual = (value: number): void => {
    const { min, max } = ANGER_PLATE_SCALE_RANGE;
    const fillPct = ((value - min) / (max - min)) * 100;
    if (scaleEl) scaleEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
    const measured = fit?.clamped && fit.requested === value ? fit : null;
    if (scaleValueEl) {
      scaleValueEl.textContent = scaleText(measured ? measured.scale : value);
      scaleValueEl.title = measured ? angerPlateClampedHint(measured.scale, measured.requested) : '';
      scaleValueEl.classList.toggle('is-muted', Boolean(measured));
    }
  };

  const updateOffsetVisual = (): void => {
    const settings = host.getSettings();
    const x = clampAngerPlateOffset(settings.angerPlateOffsetX ?? 0);
    const y = clampAngerPlateOffset(settings.angerPlateOffsetY ?? 0);
    if (offsetXEl && document.activeElement !== offsetXEl) offsetXEl.value = String(Math.round(x * 100));
    if (offsetYEl && document.activeElement !== offsetYEl) offsetYEl.value = String(Math.round(y * 100));
    const clamped = Boolean(fit?.offsetClamped);
    if (offsetClampedEl) {
      offsetClampedEl.classList.toggle('hidden', !clamped);
      if (clamped && fit) {
        const effX = Math.round(fit.effectiveOffsetX * 100);
        const effY = Math.round(fit.effectiveOffsetY * 100);
        offsetClampedEl.title = `实际位置 ${effX}% / ${effY}% KW`;
      } else if (typeof offsetClampedEl.removeAttribute === 'function') {
        offsetClampedEl.removeAttribute('title');
      }
    }
  };

  const saveContent = async (content: AngerPlateContentSettings): Promise<AngerPlateContentSettings | null> => {
    const previous = host.getSettings().angerPlateContent;
    host.setSettings({ ...host.getSettings(), angerPlateContent: content });
    if (!host.inTauriMode) return content;
    const seq = host.nextSettingsPatchSeq();
    host.setContentInFlight(true);
    try {
      const updated = await host.updateSettings(host.getSettings());
      if (seq !== host.getSettingsPatchSeq()) return content;
      host.setSettings(updated);
      host.syncUI();
      return normalizeAngerPlateContent(updated.angerPlateContent);
    } catch (err) {
      if (seq === host.getSettingsPatchSeq()) {
        host.setSettings({ ...host.getSettings(), angerPlateContent: previous });
        host.syncUI();
      }
      console.error('Failed to save anger plate content:', err);
      return null;
    } finally {
      host.setContentInFlight(false);
    }
  };

  const editor: AngerPlateEditor | null = initAngerPlateEditor({
    getContent: () => host.getSettings().angerPlateContent,
    getLocale: host.getLocale,
    saveContent,
    copy: ANGER_PLATE_EDITOR_COPY,
  });

  const sync = (): void => {
    const settings = host.getSettings();
    fillLabels();
    host.setToggleSwitch('sw-anger-plate', settings.angerPlateEnabled !== false);
    host.setToggleSwitch('sw-anger-plate-arcs', settings.angerPlateArcsEnabled !== false);
    host.setToggleSwitch('sw-anger-plate-level-badge', settings.angerPlateLevelBadge !== false);
    const scale = clampAngerPlateScale(settings.angerPlateScale ?? 1);
    if (scaleEl && document.activeElement !== scaleEl) scaleEl.value = String(scale);
    updateScaleVisual(scale);
    updateOffsetVisual();
    const hold = clampAngerPlateHoldSec(settings.angerPlateHoldSec ?? ANGER_PLATE_HOLD_RANGE.default);
    document.querySelectorAll<HTMLElement>('[data-angerhold]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.angerhold) === hold);
    });
    editor?.sync();
  };

  if (host.listenEvents) {
    if (scaleEl) {
      scaleEl.addEventListener('input', () => updateScaleVisual(clampAngerPlateScale(scaleEl.value)));
      scaleEl.addEventListener('change', () => {
        host.applySettingsPatch({ angerPlateScale: clampAngerPlateScale(scaleEl.value) });
      });
    }
    if (offsetXEl) {
      offsetXEl.addEventListener('input', () => {
        const n = Number(offsetXEl.value);
        if (Number.isFinite(n)) offsetXEl.value = String(Math.max(-50, Math.min(50, Math.round(n))));
      });
      offsetXEl.addEventListener('change', () => {
        host.applySettingsPatch({ angerPlateOffsetX: clampAngerPlateOffset(Number(offsetXEl.value) / 100) });
      });
    }
    if (offsetYEl) {
      offsetYEl.addEventListener('input', () => {
        const n = Number(offsetYEl.value);
        if (Number.isFinite(n)) offsetYEl.value = String(Math.max(-50, Math.min(50, Math.round(n))));
      });
      offsetYEl.addEventListener('change', () => {
        host.applySettingsPatch({ angerPlateOffsetY: clampAngerPlateOffset(Number(offsetYEl.value) / 100) });
      });
    }
    offsetResetEl?.addEventListener('click', () => {
      host.applySettingsPatch({ angerPlateOffsetX: 0, angerPlateOffsetY: 0 });
    });
    document.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>(
        '[data-action="toggle-anger-plate"],[data-action="toggle-anger-plate-arcs"],[data-action="toggle-anger-plate-level-badge"],[data-angerhold]',
      );
      if (!target) return;
      const hold = target.dataset.angerhold;
      if (hold === '2' || hold === '3' || hold === '5') {
        host.applySettingsPatch({ angerPlateHoldSec: clampAngerPlateHoldSec(Number(hold)) });
        return;
      }
      if (target.dataset.action === 'toggle-anger-plate') {
        host.applySettingsPatch({ angerPlateEnabled: host.getSettings().angerPlateEnabled === false });
      } else if (target.dataset.action === 'toggle-anger-plate-arcs') {
        host.applySettingsPatch({ angerPlateArcsEnabled: host.getSettings().angerPlateArcsEnabled === false });
      } else if (target.dataset.action === 'toggle-anger-plate-level-badge') {
        host.applySettingsPatch({ angerPlateLevelBadge: host.getSettings().angerPlateLevelBadge === false });
      }
    });
    void listen<AngerPlateFitPayload | null>(ANGER_PLATE_FIT_EVENT, (ev) => {
      fit = ev.payload ?? null;
      updateScaleVisual(clampAngerPlateScale(scaleEl?.value ?? host.getSettings().angerPlateScale ?? 1));
      updateOffsetVisual();
    });
  }

  sync();
  return { sync };
}
