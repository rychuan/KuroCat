/**
 * LOCAL FORK — anger plate content editor: pure draft helpers + DOM controller.
 */

import {
  ANGER_PLATE_COLOR_KEYS, ANGER_PLATE_CONTENT, ANGER_PLATE_EDGE, ANGER_PLATE_TEXT_LOCALES,
  ANGER_PLATE_TINTS, angerPlateLineAt, checkAngerPlateText, isAngerPlateHex, resolveAngerPlateLines,
  type AngerPlateColorKey, type AngerPlateLine,
} from './angerPlateContent.ts';
import { normalizeAngerPlateContent, type AngerPlateContentSettings } from './angerPlate.ts';
import type { AngerPlateEditorLabelKey } from './strings';

export type AngerPlateDraftIssue =
  | { kind: 'count'; count: number }
  | { kind: 'text'; index: number; reason: 'empty' | 'too-long' | 'control' }
  | { kind: 'color'; index: number; field: AngerPlateColorKey };

export function draftForLocale(content: AngerPlateContentSettings, locale: string): AngerPlateLine[] {
  const normalized = normalizeAngerPlateContent(content);
  return resolveAngerPlateLines(locale, normalized.linesByLocale[locale] ?? null).map((line) => ({ ...line }));
}

export function mergeLocaleDraft(
  content: AngerPlateContentSettings,
  locale: string,
  draft: readonly AngerPlateLine[],
): AngerPlateContentSettings {
  const normalized = normalizeAngerPlateContent(content);
  const linesByLocale: Record<string, AngerPlateLine[]> = {};
  for (const [key, rows] of Object.entries(normalized.linesByLocale)) {
    linesByLocale[key] = rows.map((row) => ({ ...row }));
  }
  linesByLocale[locale] = draft.map((row) => ({ ...row, text: checkAngerPlateText(row.text).text }));
  return { version: normalized.version, linesByLocale };
}

export const restoredAngerPlateContent = (): AngerPlateContentSettings => ({ version: 1, linesByLocale: {} });

export function validateAngerPlateDraft(draft: readonly AngerPlateLine[]): AngerPlateDraftIssue[] {
  if (draft.length < ANGER_PLATE_CONTENT.minLines || draft.length > ANGER_PLATE_CONTENT.maxLines) {
    return [{ kind: 'count', count: draft.length }];
  }
  const issues: AngerPlateDraftIssue[] = [];
  draft.forEach((line, index) => {
    const text = checkAngerPlateText(line.text);
    if (!text.ok) issues.push({ kind: 'text', index, reason: text.reason as 'empty' | 'too-long' | 'control' });
    for (const field of ANGER_PLATE_COLOR_KEYS) {
      if (!isAngerPlateHex(line[field])) issues.push({ kind: 'color', index, field });
    }
  });
  return issues;
}

export interface AngerPlateEditorCopy {
  label(key: AngerPlateEditorLabelKey): string;
  source(locale: string, from: string | null): string;
  lineLabel(line: number): string;
  presetLabel(index: number): string;
  customLabel(): string;
  textError(reason: 'empty' | 'too-long' | 'control', line: number): string;
  colorError(line: number, fieldLabel: string): string;
  countError(count: number): string;
  saved(): string;
  savedInFlight(): string;
  saveFailed(): string;
  confirmRestore(): string;
  confirmRestoreHint(): string;
}

export interface AngerPlateEditorOptions {
  getContent: () => unknown;
  getLocale: () => string;
  saveContent: (content: AngerPlateContentSettings) => Promise<AngerPlateContentSettings | null>;
  copy: AngerPlateEditorCopy;
}

export interface AngerPlateEditor { sync(): void; }

const COLOR_LABEL: Record<AngerPlateColorKey, AngerPlateEditorLabelKey> = {
  fillSolid: 'colorFill', edge: 'colorEdge', hardEdge: 'colorHardEdge',
  glow: 'colorGlow', extrudeFrom: 'colorExtrudeFrom', extrudeTo: 'colorExtrudeTo',
};
const LINE_SYMBOLS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'] as const;
const sameHex = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function presetLine(index: number): AngerPlateLine | null {
  const tint = ANGER_PLATE_TINTS[index];
  return tint ? { text: '', ...tint, edge: ANGER_PLATE_EDGE } : null;
}

function matchingPreset(line: AngerPlateLine): number | null {
  for (let i = 0; i < ANGER_PLATE_TINTS.length; i += 1) {
    const preset = presetLine(i)!;
    if (ANGER_PLATE_COLOR_KEYS.every((k) => sameHex(line[k], preset[k]))) return i;
  }
  return null;
}

function labelBtn(el: HTMLElement, text: string): void {
  el.setAttribute('aria-label', text);
  el.title = text;
}

export function initAngerPlateEditor(options: AngerPlateEditorOptions): AngerPlateEditor | null {
  if (typeof document === 'undefined') return null;
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
  const root = byId('anger-plate-content-editor');
  const template = byId<HTMLTemplateElement>('anger-plate-line-template');
  const presetTemplate = byId<HTMLTemplateElement>('anger-plate-preset-list-template');
  const linesEl = byId('anger-plate-lines');
  const dirtyEl = byId('anger-plate-content-dirty');
  const messageEl = byId('anger-plate-content-message');
  const addBtn = byId<HTMLButtonElement>('anger-plate-add-line');
  const saveBtn = byId<HTMLButtonElement>('anger-plate-save-content');
  const restoreBtn = byId<HTMLButtonElement>('anger-plate-restore-content');
  if (!root || !template || !presetTemplate || !linesEl || !dirtyEl || !messageEl || !addBtn || !saveBtn || !restoreBtn) {
    return null;
  }
  const lineSymbols = (linesEl.dataset.angerPlateSymbols ?? '').split('').filter(Boolean);
  const symbols = lineSymbols.length >= 8 ? lineSymbols : [...LINE_SYMBOLS];

  const { copy } = options;
  const presetList = (presetTemplate.content.cloneNode(true) as DocumentFragment)
    .querySelector<HTMLElement>('[data-anger-plate-preset-list]');
  if (!presetList) return null;
  document.body.appendChild(presetList);
  const presetOptions = [...presetList.querySelectorAll<HTMLElement>('[role="option"]')];

  const drafts = new Map<string, AngerPlateLine[]>();
  const dirty = new Set<string>();
  let currentLocale = '';
  let saving = false;
  let restoreArmed = false;
  let restoreArmTimer: ReturnType<typeof setTimeout> | null = null;
  let openRowIndex: number | null = null;
  let openChip: HTMLElement | null = null;
  let openedAt = 0;
  let scrollRaf = 0;
  const draftNow = (): AngerPlateLine[] | undefined => drafts.get(currentLocale);

  const setMessage = (text: string, isError: boolean): void => {
    messageEl.textContent = text;
    messageEl.classList.toggle('hidden', text.length === 0);
    messageEl.classList.toggle('is-error', isError);
  };

  function buildRow(line: AngerPlateLine, index: number, count: number): HTMLElement {
    const row = (template!.content.cloneNode(true) as DocumentFragment).querySelector<HTMLElement>('[data-anger-plate-line]')!;
    row.dataset.lineIndex = String(index);
    const indexEl = row.querySelector('[data-anger-plate-line-index]');
    if (indexEl) indexEl.textContent = symbols[index] ?? String(index + 1);
    const input = row.querySelector<HTMLInputElement>('[data-anger-plate-field="text"]')!;
    input.value = line.text;
    input.setAttribute('aria-label', copy.lineLabel(index + 1));
    const counter = row.querySelector('[data-anger-plate-count]');
    if (counter) counter.textContent = `${[...line.text].length}/${ANGER_PLATE_CONTENT.maxTextCodepoints}`;
    const chip = row.querySelector<HTMLButtonElement>('[data-action="toggle-anger-plate-presets"]')!;
    const match = matchingPreset(line);
    chip.style.background = line.fillSolid;
    chip.style.borderColor = line.glow;
    chip.setAttribute('aria-haspopup', 'listbox');
    chip.setAttribute('aria-expanded', openRowIndex === index ? 'true' : 'false');
    chip.setAttribute('aria-label', match === null ? copy.customLabel() : copy.presetLabel(match));
    chip.setAttribute('title', match === null ? copy.customLabel() : copy.presetLabel(match));
    const remove = row.querySelector<HTMLButtonElement>('[data-action="remove-anger-plate-line"]')!;
    remove.disabled = count <= ANGER_PLATE_CONTENT.minLines;
    remove.setAttribute('aria-label', copy.label('remove'));
    remove.setAttribute('title', copy.label('remove'));
    return row;
  }

  function updateHeader(): void {
    const own = (ANGER_PLATE_TEXT_LOCALES as readonly string[]).includes(currentLocale);
    root!.title = copy.source(currentLocale, own ? null : currentLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US');
    const otherDirty = [...dirty].filter((tag) => tag !== currentLocale);
    const currentDirty = dirty.has(currentLocale);
    dirtyEl!.classList.toggle('hidden', !currentDirty && otherDirty.length === 0);
    dirtyEl!.textContent = currentDirty
      ? copy.label('dirty')
      : otherDirty.length > 0 ? `${otherDirty.join(', ')}: ${copy.label('dirty')}` : '';
    const draft = draftNow();
    addBtn!.disabled = saving || !draft || draft.length >= ANGER_PLATE_CONTENT.maxLines;
    saveBtn!.disabled = saving || !draft;
    restoreBtn!.disabled = saving;
  }

  function render(): void {
    disarmRestore();
    const draft = draftNow();
    if (!draft) return;
    closePresetList();
    linesEl!.replaceChildren();
    draft.forEach((line, index) => linesEl!.appendChild(buildRow(line, index, draft.length)));
    for (const [btn, glyph, key] of [[addBtn!, '＋', 'add'], [saveBtn!, '💾', 'save'], [restoreBtn!, '↺', 'restore']] as const) {
      btn.textContent = glyph;
      btn.setAttribute('aria-label', copy.label(key));
      btn.title = copy.label(key);
    }
    setMessage('', false);
    updateHeader();
  }

  const markDirty = (): void => { dirty.add(currentLocale); setMessage('', false); updateHeader(); };

  function showIssues(issues: readonly AngerPlateDraftIssue[]): void {
    root!.querySelectorAll<HTMLElement>('[data-anger-plate-line-error]').forEach((el) => {
      el.textContent = '';
      el.classList.add('hidden');
    });
    let overall = '';
    for (const issue of issues) {
      if (issue.kind === 'count') { overall = copy.countError(issue.count); continue; }
      const el = root!.querySelector<HTMLElement>(`[data-anger-plate-line][data-line-index="${issue.index}"] [data-anger-plate-line-error]`);
      if (!el) continue;
      el.textContent = issue.kind === 'text'
        ? copy.textError(issue.reason, issue.index + 1)
        : copy.colorError(issue.index + 1, copy.label(COLOR_LABEL[issue.field]));
      el.classList.remove('hidden');
    }
    setMessage(overall, overall.length > 0);
  }

  function addLine(): void {
    const draft = draftNow();
    if (saving || !draft || draft.length >= ANGER_PLATE_CONTENT.maxLines) return;
    draft.push(angerPlateLineAt('', draft.length));
    markDirty();
    render();
    const inputs = linesEl!.querySelectorAll<HTMLInputElement>('[data-anger-plate-field="text"]');
    inputs[inputs.length - 1]?.focus();
  }

  function removeLine(index: number): void {
    const draft = draftNow();
    if (saving || !draft || draft.length <= ANGER_PLATE_CONTENT.minLines || index < 0 || index >= draft.length) return;
    draft.splice(index, 1);
    markDirty();
    render();
  }

  async function runSave(
    payload: AngerPlateContentSettings,
    onSaved: (saved: AngerPlateContentSettings) => void,
  ): Promise<void> {
    saving = true;
    updateHeader();
    let saved: AngerPlateContentSettings | null = null;
    try { saved = await options.saveContent(payload); } catch { saved = null; }
    saving = false;
    if (!saved) { setMessage(copy.saveFailed(), true); updateHeader(); return; }
    onSaved(saved);
  }

  async function saveCurrent(): Promise<void> {
    const draft = draftNow();
    if (saving || !draft) return;
    const issues = validateAngerPlateDraft(draft);
    showIssues(issues);
    if (issues.length > 0) return;
    const savedLocale = currentLocale;
    const draftAtSave = JSON.stringify(draft);
    const next = mergeLocaleDraft(normalizeAngerPlateContent(options.getContent()), savedLocale, draft);
    await runSave(next, (saved) => {
      if (JSON.stringify(drafts.get(savedLocale)) !== draftAtSave) {
        dirty.add(savedLocale);
        updateHeader();
        setMessage(copy.savedInFlight(), false);
        return;
      }
      dirty.delete(savedLocale);
      drafts.set(savedLocale, draftForLocale(saved, savedLocale));
      if (currentLocale === savedLocale) render();
      else updateHeader();
      setMessage(copy.saved(), false);
    });
  }

  function disarmRestore(): void {
    restoreArmed = false;
    if (restoreArmTimer !== null) { clearTimeout(restoreArmTimer); restoreArmTimer = null; }
    restoreBtn!.classList.remove('is-armed');
    restoreBtn!.textContent = '↺';
    labelBtn(restoreBtn!, copy.label('restore'));
    if (!saving) setMessage('', false);
  }

  async function onRestoreClick(): Promise<void> {
    if (saving) return;
    if (!restoreArmed) {
      restoreArmed = true;
      restoreBtn!.classList.add('is-armed');
      restoreBtn!.textContent = copy.confirmRestore();
      labelBtn(restoreBtn!, copy.confirmRestoreHint());
      setMessage(copy.confirmRestoreHint(), false);
      if (restoreArmTimer !== null) clearTimeout(restoreArmTimer);
      restoreArmTimer = setTimeout(() => { restoreArmTimer = null; disarmRestore(); }, 3000);
      return;
    }
    disarmRestore();
    await runSave(restoredAngerPlateContent(), (saved) => {
      drafts.clear();
      dirty.clear();
      drafts.set(currentLocale, draftForLocale(saved, currentLocale));
      render();
      setMessage(copy.saved(), false);
    });
  }

  function closePresetList(): void {
    openChip?.setAttribute('aria-expanded', 'false');
    openChip = null;
    openRowIndex = null;
    if (scrollRaf !== 0) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    presetList!.classList.add('hidden');
  }

  function positionPresetList(chip: HTMLElement): void {
    const rect = typeof chip.getBoundingClientRect === 'function' ? chip.getBoundingClientRect() : null;
    if (!rect) return;
    const listWidth = 168;
    const listHeight = presetOptions.length * 26 + 8;
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 298;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 600;
    const left = Math.max(8, Math.min(rect.left, vw - listWidth - 8));
    let top = rect.bottom + 4;
    if (top + listHeight > vh - 8) top = Math.max(8, rect.top - listHeight - 4);
    presetList!.style.left = `${left}px`;
    presetList!.style.top = `${top}px`;
  }

  function openPresetList(index: number, chip: HTMLElement): void {
    const line = draftNow()?.[index];
    if (!line) return;
    closePresetList();
    const match = matchingPreset(line);
    for (const [preset, option] of presetOptions.entries()) {
      const tint = ANGER_PLATE_TINTS[preset];
      if (!tint) continue;
      option.dataset.angerPlatePreset = String(preset);
      const dot = option.querySelector<HTMLElement>('.anger-plate-preset-dot');
      if (dot) { dot.style.background = tint.fillSolid; dot.style.borderColor = tint.glow; }
      const text = option.querySelector<HTMLElement>('.anger-plate-preset-text');
      if (text) text.textContent = copy.presetLabel(preset);
      option.setAttribute('aria-selected', preset === match ? 'true' : 'false');
      option.classList.toggle('is-selected', preset === match);
    }
    openRowIndex = index;
    openChip = chip;
    openedAt = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    chip.setAttribute('aria-expanded', 'true');
    presetList!.classList.remove('hidden');
    positionPresetList(chip);
  }

  linesEl.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement;
    const row = target.closest<HTMLElement>('[data-anger-plate-line]');
    if (!row || target.dataset.angerPlateField !== 'text') return;
    const index = Number(row.dataset.lineIndex);
    const draft = draftNow();
    if (!draft || !Number.isInteger(index) || index < 0 || index >= draft.length) return;
    draft[index].text = target.value;
    const counter = row.querySelector('[data-anger-plate-count]');
    if (counter) counter.textContent = `${[...target.value].length}/${ANGER_PLATE_CONTENT.maxTextCodepoints}`;
    const error = row.querySelector<HTMLElement>('[data-anger-plate-line-error]');
    if (error) { error.textContent = ''; error.classList.add('hidden'); }
    markDirty();
  });

  presetList.addEventListener('click', (event) => {
    const option = (event.target as HTMLElement).closest<HTMLElement>('[data-anger-plate-preset]');
    const draft = draftNow();
    if (!option || openRowIndex === null || !draft?.[openRowIndex]) return;
    const colours = presetLine(Number(option.dataset.angerPlatePreset));
    if (!colours) return;
    draft[openRowIndex] = { ...colours, text: draft[openRowIndex].text };
    closePresetList();
    markDirty();
    render();
  });

  root.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
    const action = button?.dataset.action;
    if (!button || !action) return;
    if (action === 'toggle-anger-plate-presets') {
      const row = button.closest<HTMLElement>('[data-anger-plate-line]');
      if (!row) return;
      const index = Number(row.dataset.lineIndex);
      if (openRowIndex === index) closePresetList();
      else openPresetList(index, button);
    } else if (action === 'add-anger-plate-line') addLine();
    else if (action === 'remove-anger-plate-line') {
      const row = button.closest<HTMLElement>('[data-anger-plate-line]');
      if (row) removeLine(Number(row.dataset.lineIndex));
    } else if (action === 'save-anger-plate-content') void saveCurrent();
    else if (action === 'restore-anger-plate-content') void onRestoreClick();
  });

  const onPointerDownOutside = (event: Event): void => {
    if (openRowIndex === null) return;
    const stamp = (event as PointerEvent).timeStamp;
    if (typeof stamp === 'number' && stamp <= openedAt) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.closest('[data-anger-plate-preset-list]') || target.closest('[data-action="toggle-anger-plate-presets"]'))) return;
    closePresetList();
  };
  const closeOnEscape = (event: Event): void => { if ((event as KeyboardEvent).key === 'Escape') closePresetList(); };
  const repositionOnScroll = (): void => {
    if (openRowIndex === null || !openChip || scrollRaf !== 0) return;
    const run = (): void => { scrollRaf = 0; if (openRowIndex !== null && openChip) positionPresetList(openChip); };
    scrollRaf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : (setTimeout(run, 0) as unknown as number);
  };
  const closeOnResize = (): void => { if (openRowIndex !== null) closePresetList(); };
  const closeWhenHidden = (): void => { if (typeof document !== 'undefined' && document.hidden === true) closePresetList(); };

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('pointerdown', onPointerDownOutside, true);
    document.addEventListener('keydown', closeOnEscape);
    document.addEventListener('scroll', repositionOnScroll, true);
    document.addEventListener('visibilitychange', closeWhenHidden);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', closeOnResize);
  }

  function sync(): void {
    const locale = options.getLocale();
    const content = normalizeAngerPlateContent(options.getContent());
    const switched = locale !== currentLocale;
    currentLocale = locale;
    if (saving && !switched) { updateHeader(); return; }
    if (switched) {
      if (!drafts.has(locale) || !dirty.has(locale)) drafts.set(locale, draftForLocale(content, locale));
      render();
      return;
    }
    if (!drafts.has(locale)) drafts.set(locale, draftForLocale(content, locale));
    const focused = root!.contains(document.activeElement) && document.activeElement !== document.body;
    if (!dirty.has(locale) && !focused) {
      const next = draftForLocale(content, locale);
      if (JSON.stringify(drafts.get(locale)) !== JSON.stringify(next)) {
        drafts.set(locale, next);
        render();
      } else {
        updateHeader();
      }
    } else {
      updateHeader();
    }
  }

  sync();
  return { sync };
}
