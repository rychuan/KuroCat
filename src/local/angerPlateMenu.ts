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

export const ANGER_PLATE_MENU_MARKUP = `
<div class="anger-plate-block" id="anger-plate-block">
                <button class="toggle-row sub-toggle-row" data-action="toggle-anger-plate" type="button" role="switch" aria-checked="true" id="sw-anger-plate">
                  <span class="toggle-label-wrap">
                    <span class="toggle-label" data-anger-plate-text="title">愤怒字牌</span>
                  </span>
                  <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb"></span></span>
                </button>
                <div class="setting-row" id="anger-plate-scale-row">
                  <span class="setting-label" data-anger-plate-text="scale" data-anger-plate-hint="scale">尺寸</span>
                  <input
                    type="range"
                    class="scale-slider"
                    id="anger-plate-scale"
                    min="0.8"
                    max="1.4"
                    step="0.05"
                    value="1"
                  />
                  <span class="scale-value-btn" id="anger-plate-scale-value" aria-hidden="true">1.0×</span>
                </div>
                <div class="setting-row" id="anger-plate-hold-row">
                  <span class="setting-label" data-anger-plate-text="hold" data-anger-plate-hint="hold">蓄力时长</span>
                  <div class="seg-control seg-3" id="anger-plate-hold" role="group">
                    <button class="seg-btn" data-angerhold="2" type="button" data-anger-plate-text="s2">2s</button>
                    <button class="seg-btn active" data-angerhold="3" type="button" data-anger-plate-text="s3">3s</button>
                    <button class="seg-btn" data-angerhold="5" type="button" data-anger-plate-text="s5">5s</button>
                  </div>
                </div>
                <button class="toggle-row sub-toggle-row" data-action="toggle-anger-plate-arcs" type="button" role="switch" aria-checked="true" id="sw-anger-plate-arcs">
                  <span class="toggle-label-wrap">
                    <span class="toggle-label" data-anger-plate-text="arcs">电弧</span>
                  </span>
                  <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb"></span></span>
                </button>
                <button class="toggle-row sub-toggle-row" data-action="toggle-anger-plate-level-badge" type="button" role="switch" aria-checked="true" id="sw-anger-plate-level-badge">
                  <span class="toggle-label-wrap">
                    <span class="toggle-label" data-anger-plate-text="badge">LV 字牌</span>
                  </span>
                  <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb"></span></span>
                </button>
                <div
                  class="setting-row anger-plate-offset-row"
                  id="anger-plate-offset-row"
                  data-anger-plate-title="offsetUnit"
                  title="单位：% 键盘宽（1.0 = 一个键盘宽）"
                ><span class="setting-label" data-anger-plate-text="position">位置</span><span class="anger-plate-offset-controls"
                  ><span class="anger-plate-offset-axis" aria-hidden="true">x:</span><input
                    class="nametag-input anger-plate-offset-input"
                    id="anger-plate-offset-x"
                    type="number"
                    min="-50"
                    max="50"
                    step="1"
                    inputmode="numeric"
                    aria-label="X"
                    data-anger-plate-offset="x"
                  /><span class="anger-plate-offset-axis" aria-hidden="true">y:</span><input
                    class="nametag-input anger-plate-offset-input"
                    id="anger-plate-offset-y"
                    type="number"
                    min="-50"
                    max="50"
                    step="1"
                    inputmode="numeric"
                    aria-label="Y"
                    data-anger-plate-offset="y"
                  /><button
                    class="inline-wardrobe-mini-btn anger-plate-icon-btn"
                    id="anger-plate-offset-reset"
                    type="button"
                    data-anger-plate-title="reset"
                    title="重置"
                  >↺</button><span
                    class="anger-plate-offset-clamped hidden"
                    id="anger-plate-offset-clamped"
                    data-anger-plate-text="clamped"
                  >已限制</span></span></div>
                <!--
                  Round 42/50: the content editor. Explicit-save drafts; every row is one line of text
                  plus a five-preset colour chooser (the six-colour model stays in settings.json).
                  Round 50 removed the title/source lines (the fallback-catalogue hint is now the
                  block's tooltip), turned the row numbers into ①…⑧ (\`data-anger-plate-symbols\`),
                  and collapsed the actions into one icon row. The row markup lives in the <template>
                  below so a lock test can count the preset chips here; the six native colour inputs
                  are gone from the UI. \`data-min-lines\`/\`data-max-lines\` are the contract the buttons
                  enforce (3–8). All copy comes from \`src/local/strings.ts\`.
                -->
                <div class="anger-plate-content" id="anger-plate-content-editor">
                  <div class="anger-plate-lines" id="anger-plate-lines" data-anger-plate-symbols="①②③④⑤⑥⑦⑧"></div>
                  <div class="anger-plate-content-actions" id="anger-plate-content-actions">
                    <button
                      class="inline-wardrobe-mini-btn anger-plate-icon-btn"
                      id="anger-plate-add-line"
                      data-action="add-anger-plate-line"
                      data-min-lines="3"
                      data-max-lines="8"
                      type="button"
                    ></button>
                    <button
                      class="inline-wardrobe-mini-btn anger-plate-icon-btn"
                      id="anger-plate-save-content"
                      data-action="save-anger-plate-content"
                      type="button"
                    ></button>
                    <button
                      class="inline-wardrobe-mini-btn anger-plate-icon-btn"
                      id="anger-plate-restore-content"
                      data-action="restore-anger-plate-content"
                      type="button"
                    ></button>
                    <span class="anger-plate-content-dirty hidden" id="anger-plate-content-dirty"></span>
                    <span class="anger-plate-content-message hidden" id="anger-plate-content-message"></span>
                  </div>
                </div>
                <template id="anger-plate-line-template">
                  <div class="anger-plate-line" data-anger-plate-line>
                    <div class="anger-plate-line-main">
                      <span class="anger-plate-line-index" data-anger-plate-line-index></span>
                      <input
                        class="nametag-input anger-plate-line-input"
                        type="text"
                        data-anger-plate-field="text"
                        autocomplete="off"
                        spellcheck="false"
                      />
                      <span class="anger-plate-line-count" data-anger-plate-count></span>
                      <button
                        class="plate-preset-chip"
                        type="button"
                        data-action="toggle-anger-plate-presets"
                        aria-haspopup="listbox"
                        aria-expanded="false"
                      ></button>
                      <button
                        class="anger-plate-line-remove"
                        type="button"
                        data-action="remove-anger-plate-line"
                        data-min-lines="3"
                      ><span aria-hidden="true">❌</span></button>
                    </div>
                    <p class="anger-plate-line-error hidden" data-anger-plate-line-error></p>
                  </div>
                </template>
                <template id="anger-plate-preset-list-template">
                  <div
                    class="anger-plate-preset-list hidden"
                    role="listbox"
                    data-anger-plate-preset-list
                  >
                    <div class="anger-plate-preset-option" role="option" aria-selected="false" data-anger-plate-preset="0"><span class="anger-plate-preset-dot"></span><span class="anger-plate-preset-text"></span></div>
                    <div class="anger-plate-preset-option" role="option" aria-selected="false" data-anger-plate-preset="1"><span class="anger-plate-preset-dot"></span><span class="anger-plate-preset-text"></span></div>
                    <div class="anger-plate-preset-option" role="option" aria-selected="false" data-anger-plate-preset="2"><span class="anger-plate-preset-dot"></span><span class="anger-plate-preset-text"></span></div>
                    <div class="anger-plate-preset-option" role="option" aria-selected="false" data-anger-plate-preset="3"><span class="anger-plate-preset-dot"></span><span class="anger-plate-preset-text"></span></div>
                    <div class="anger-plate-preset-option" role="option" aria-selected="false" data-anger-plate-preset="4"><span class="anger-plate-preset-dot"></span><span class="anger-plate-preset-text"></span></div>
                  </div>
                </template>
              </div>
`;

export interface AngerPlateMenuSettings {
  keyboardStyle?: 'default' | 'carnival';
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
  const mount = document.getElementById('anger-plate-mount');
  if (mount) mount.innerHTML = ANGER_PLATE_MENU_MARKUP;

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
