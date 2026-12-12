/**
 * LOCAL FORK — the anger plate's content editor (round 42). This file is OURS.
 *
 * Two halves, on purpose:
 *
 *   1. **Pure functions** — the draft model the editor needs (`draftForLocale`, `mergeLocaleDraft`,
 *      `validateAngerPlateDraft`, `restoredAngerPlateContent`). They are unit-tested without a DOM,
 *      and the merge is the piece that must never lose another language's rows (a shallow merge
 *      would). The effective values come from `angerPlateContent.ts` — the single default source.
 *   2. **A DOM controller** — `initAngerPlateEditor` binds the controls `menu.html` ships, keeps one
 *      draft per locale, and writes only through the injected `saveContent` callback (the menu's
 *      existing `update_settings` path; no new command or event).
 *
 * Explicit-save draft mode: text/colour edits never touch settings. `dirty` is per locale, and
 * `sync()` never overwrites a dirty or focused draft — an unrelated `kuro-settings` event must not
 * eat what the owner is typing. Switching language keeps that language's draft in the map and shows
 * it again on return; the header says which catalogue a fallback locale starts from.
 *
 * See `LOCAL_FORK.md` #23 and `/tmp/kurocat-plan/plan-01-anger-plate-config.md` §6.
 */

import {
  ANGER_PLATE_COLOR_KEYS,
  ANGER_PLATE_CONTENT,
  ANGER_PLATE_TEXT_LOCALES,
  angerPlateLineAt,
  checkAngerPlateText,
  isAngerPlateHex,
  resolveAngerPlateLines,
  type AngerPlateColorKey,
  type AngerPlateLine,
} from './angerPlateContent.ts';
import { normalizeAngerPlateContent, type AngerPlateContentSettings } from './angerPlate.ts';
import type { AngerPlateEditorLabelKey } from './strings';

/** What one draft row can be rejected for. Duplicate texts are deliberately not an issue. */
export type AngerPlateDraftIssue =
  | { kind: 'count'; count: number }
  | { kind: 'text'; index: number; reason: 'empty' | 'too-long' | 'control' }
  | { kind: 'color'; index: number; field: AngerPlateColorKey };

/**
 * The rows the editor starts from: the owner's override for this locale, repaired row by row against
 * the defaults, or the defaults themselves. Always a fresh array — a draft is mutable.
 */
export function draftForLocale(content: AngerPlateContentSettings, locale: string): AngerPlateLine[] {
  const normalized = normalizeAngerPlateContent(content);
  return resolveAngerPlateLines(locale, normalized.linesByLocale[locale] ?? null).map((line) => ({ ...line }));
}

/**
 * **The merge that must not be shallow**: copy every locale already in `content` first, then replace
 * only the one being saved. A `{ ...content.linesByLocale, [locale]: draft }` would look right and
 * still be right here (one key deep), but this keeps the copies fresh so a later mutation of the
 * draft cannot bleed into the object handed to `update_settings`.
 */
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
  linesByLocale[locale] = draft.map((row) => ({
    text: checkAngerPlateText(row.text).text,
    fillSolid: row.fillSolid,
    edge: row.edge,
    hardEdge: row.hardEdge,
    glow: row.glow,
    extrudeFrom: row.extrudeFrom,
    extrudeTo: row.extrudeTo,
  }));
  return { version: normalized.version, linesByLocale };
}

/** 「还原默认文字与颜色」 = drop every override; the single default source takes over again. */
export function restoredAngerPlateContent(): AngerPlateContentSettings {
  return { version: 1, linesByLocale: {} };
}

/** 3–8 rows, non-empty text of at most 16 code points, six `#RRGGBB` colours per row. */
export function validateAngerPlateDraft(draft: readonly AngerPlateLine[]): AngerPlateDraftIssue[] {
  if (
    draft.length < ANGER_PLATE_CONTENT.minLines ||
    draft.length > ANGER_PLATE_CONTENT.maxLines
  ) {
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

/** The copy the controller needs, supplied by `menuMain.ts` from `strings.ts`. */
export interface AngerPlateEditorCopy {
  label(key: AngerPlateEditorLabelKey): string;
  source(locale: string, from: string | null): string;
  lineLabel(line: number): string;
  textError(reason: 'empty' | 'too-long' | 'control', line: number): string;
  colorError(line: number, fieldLabel: string): string;
  countError(count: number): string;
  saved(): string;
  saveFailed(): string;
  restoreConfirm(): string;
}

export interface AngerPlateEditorOptions {
  /** The menu's current `settings.angerPlateContent` (raw or normalized). */
  getContent: () => unknown;
  getLocale: () => string;
  /** `update_settings`; resolves the content the server accepted, or `null` when it refused. */
  saveContent: (content: AngerPlateContentSettings) => Promise<AngerPlateContentSettings | null>;
  copy: AngerPlateEditorCopy;
}

export interface AngerPlateEditor {
  /** Redraw from settings unless the owner has a dirty (or focused) draft. Called from `syncUI`. */
  sync(): void;
}

const COLOR_LABEL: Record<AngerPlateColorKey, AngerPlateEditorLabelKey> = {
  fillSolid: 'colorFill',
  edge: 'colorEdge',
  hardEdge: 'colorHardEdge',
  glow: 'colorGlow',
  extrudeFrom: 'colorExtrudeFrom',
  extrudeTo: 'colorExtrudeTo',
};

/**
 * Bind the editor. Returns `null` when the markup is not on the page (the pet window never loads
 * `menu.html`), which keeps every caller a single `angerPlateEditor?.sync()`.
 */
export function initAngerPlateEditor(options: AngerPlateEditorOptions): AngerPlateEditor | null {
  if (typeof document === 'undefined') return null;
  const root = document.getElementById('anger-plate-content-editor') as HTMLElement | null;
  const template = document.getElementById('anger-plate-line-template') as HTMLTemplateElement | null;
  const linesEl = document.getElementById('anger-plate-lines');
  const titleEl = document.getElementById('anger-plate-content-title');
  const sourceEl = document.getElementById('anger-plate-content-source');
  const dirtyEl = document.getElementById('anger-plate-content-dirty');
  const messageEl = document.getElementById('anger-plate-content-message');
  const addBtn = document.getElementById('anger-plate-add-line') as HTMLButtonElement | null;
  const saveBtn = document.getElementById('anger-plate-save-content') as HTMLButtonElement | null;
  const restoreBtn = document.getElementById('anger-plate-restore-content') as HTMLButtonElement | null;
  if (!root || !template || !linesEl || !titleEl || !sourceEl || !dirtyEl || !messageEl || !addBtn || !saveBtn || !restoreBtn) {
    return null;
  }

  const { copy } = options;
  /** One unsaved draft per locale; a language switch keeps the old one here. */
  const drafts = new Map<string, AngerPlateLine[]>();
  /** Locales whose draft differs from what is saved. Per-locale, so switching never clears it. */
  const dirty = new Set<string>();
  let currentLocale = '';
  let saving = false;

  const draftNow = (): AngerPlateLine[] | undefined => drafts.get(currentLocale);

  function fillStatic(scope: ParentNode): void {
    scope.querySelectorAll<HTMLElement>('[data-anger-plate-editor-text]').forEach((el) => {
      const key = el.dataset.angerPlateEditorText as AngerPlateEditorLabelKey | undefined;
      if (key) el.textContent = copy.label(key);
    });
  }

  function colorLabel(field: AngerPlateColorKey): string {
    return copy.label(COLOR_LABEL[field]);
  }

  function buildRow(line: AngerPlateLine, index: number, count: number): HTMLElement {
    const fragment = template!.content.cloneNode(true) as DocumentFragment;
    fillStatic(fragment);
    const row = fragment.querySelector('[data-anger-plate-line]') as HTMLElement;
    row.dataset.lineIndex = String(index);
    const lineLabel = copy.lineLabel(index + 1);
    const indexEl = row.querySelector('[data-anger-plate-line-index]');
    if (indexEl) indexEl.textContent = lineLabel;
    const input = row.querySelector('[data-anger-plate-field="text"]') as HTMLInputElement;
    input.value = line.text;
    input.setAttribute('aria-label', lineLabel);
    const counter = row.querySelector('[data-anger-plate-count]');
    if (counter) counter.textContent = `${[...line.text].length}/${ANGER_PLATE_CONTENT.maxTextCodepoints}`;
    const remove = row.querySelector('[data-action="remove-anger-plate-line"]') as HTMLButtonElement;
    remove.textContent = copy.label('remove');
    remove.disabled = count <= ANGER_PLATE_CONTENT.minLines;
    for (const field of ANGER_PLATE_COLOR_KEYS) {
      const inputColor = row.querySelector(`[data-anger-plate-color="${field}"]`) as HTMLInputElement | null;
      if (!inputColor) continue;
      inputColor.value = isAngerPlateHex(line[field]) ? line[field] : '#000000';
      inputColor.setAttribute('aria-label', `${lineLabel} ${colorLabel(field)}`);
    }
    return row;
  }

  function updateHeader(): void {
    const locale = currentLocale;
    titleEl!.textContent = `${copy.label('contentTitle')}（${locale}）`;
    const own = (ANGER_PLATE_TEXT_LOCALES as readonly string[]).includes(locale);
    const from = own ? null : locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
    sourceEl!.textContent = copy.source(locale, from);
    const otherDirty = [...dirty].filter((tag) => tag !== locale);
    const currentDirty = dirty.has(locale);
    dirtyEl!.classList.toggle('hidden', !currentDirty && otherDirty.length === 0);
    dirtyEl!.textContent = currentDirty
      ? copy.label('dirty')
      : otherDirty.length > 0
        ? `${otherDirty.join(', ')}: ${copy.label('dirty')}`
        : '';
    const draft = draftNow();
    addBtn!.disabled = saving || !draft || draft.length >= ANGER_PLATE_CONTENT.maxLines;
    saveBtn!.disabled = saving || !draft;
    restoreBtn!.disabled = saving;
  }

  function render(): void {
    const draft = draftNow();
    if (!draft) return;
    linesEl!.replaceChildren();
    draft.forEach((line, index) => linesEl!.appendChild(buildRow(line, index, draft.length)));
    addBtn!.textContent = copy.label('add');
    saveBtn!.textContent = copy.label('save');
    restoreBtn!.textContent = copy.label('restore');
    setMessage('', false);
    updateHeader();
  }

  function renderFromContent(content: AngerPlateContentSettings): void {
    drafts.set(currentLocale, draftForLocale(content, currentLocale));
    render();
  }

  function setMessage(text: string, isError: boolean): void {
    messageEl!.textContent = text;
    messageEl!.classList.toggle('hidden', text.length === 0);
    messageEl!.classList.toggle('is-error', isError);
  }

  function clearRowErrors(): void {
    root!.querySelectorAll<HTMLElement>('[data-anger-plate-line-error]').forEach((el) => {
      el.textContent = '';
      el.classList.add('hidden');
    });
  }

  function markDirty(): void {
    dirty.add(currentLocale);
    setMessage('', false);
    updateHeader();
  }

  function showIssues(issues: readonly AngerPlateDraftIssue[]): void {
    clearRowErrors();
    let overall = '';
    for (const issue of issues) {
      if (issue.kind === 'count') {
        overall = copy.countError(issue.count);
        continue;
      }
      const row = root!.querySelector<HTMLElement>(`[data-anger-plate-line][data-line-index="${issue.index}"]`);
      const el = row?.querySelector<HTMLElement>('[data-anger-plate-line-error]');
      if (!el) continue;
      el.textContent =
        issue.kind === 'text'
          ? copy.textError(issue.reason, issue.index + 1)
          : copy.colorError(issue.index + 1, colorLabel(issue.field));
      el.classList.remove('hidden');
    }
    setMessage(overall, overall.length > 0);
  }

  function addLine(): void {
    if (saving) return;
    const draft = draftNow();
    if (!draft || draft.length >= ANGER_PLATE_CONTENT.maxLines) return;
    draft.push(angerPlateLineAt('', draft.length));
    markDirty();
    render();
    const inputs = linesEl!.querySelectorAll<HTMLInputElement>('[data-anger-plate-field="text"]');
    inputs[inputs.length - 1]?.focus();
  }

  function removeLine(index: number): void {
    if (saving) return;
    const draft = draftNow();
    if (!draft || draft.length <= ANGER_PLATE_CONTENT.minLines || index < 0 || index >= draft.length) return;
    draft.splice(index, 1);
    markDirty();
    render();
  }

  async function saveCurrent(): Promise<void> {
    if (saving) return;
    const draft = draftNow();
    if (!draft) return;
    const issues = validateAngerPlateDraft(draft);
    showIssues(issues);
    if (issues.length > 0) return;
    const next = mergeLocaleDraft(normalizeAngerPlateContent(options.getContent()), currentLocale, draft);
    saving = true;
    updateHeader();
    // Round 46: `saveContent` answers the block the **server** ended up with (or `null` on failure).
    // The editor renders from that answer, not from a second read of the menu's settings: a
    // `kuro-settings` push that arrived while the request was in flight may still carry the old
    // value, and reading it here would show the owner the save did not happen.
    const saved = await options.saveContent(next);
    saving = false;
    if (!saved) {
      setMessage(copy.saveFailed(), true);
      updateHeader();
      return;
    }
    dirty.delete(currentLocale);
    drafts.set(currentLocale, draftForLocale(saved, currentLocale));
    render();
    setMessage(copy.saved(), false);
  }

  async function restoreDefaults(): Promise<void> {
    if (saving) return;
    const confirmed =
      typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm(copy.restoreConfirm());
    if (!confirmed) return;
    saving = true;
    updateHeader();
    const saved = await options.saveContent(restoredAngerPlateContent());
    saving = false;
    if (!saved) {
      setMessage(copy.saveFailed(), true);
      updateHeader();
      return;
    }
    drafts.clear();
    dirty.clear();
    drafts.set(currentLocale, draftForLocale(saved, currentLocale));
    render();
    setMessage(copy.saved(), false);
  }

  // ---- events ---------------------------------------------------------------------------------

  linesEl.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement;
    const row = target.closest('[data-anger-plate-line]') as HTMLElement | null;
    if (!row) return;
    const index = Number(row.dataset.lineIndex);
    const draft = draftNow();
    if (!draft || !Number.isInteger(index) || index < 0 || index >= draft.length) return;
    if (target.dataset.angerPlateField === 'text') {
      draft[index].text = target.value;
      const counter = row.querySelector('[data-anger-plate-count]');
      if (counter) counter.textContent = `${[...target.value].length}/${ANGER_PLATE_CONTENT.maxTextCodepoints}`;
      const error = row.querySelector<HTMLElement>('[data-anger-plate-line-error]');
      if (error) {
        error.textContent = '';
        error.classList.add('hidden');
      }
    } else if (target.dataset.angerPlateColor) {
      draft[index][target.dataset.angerPlateColor as AngerPlateColorKey] = target.value;
    } else {
      return;
    }
    markDirty();
  });

  root.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'add-anger-plate-line') {
      addLine();
    } else if (action === 'remove-anger-plate-line') {
      const row = button.closest('[data-anger-plate-line]') as HTMLElement | null;
      if (row) removeLine(Number(row.dataset.lineIndex));
    } else if (action === 'save-anger-plate-content') {
      void saveCurrent();
    } else if (action === 'restore-anger-plate-content') {
      void restoreDefaults();
    }
  });

  // A locale change is a redraw; the old locale's draft stays in `drafts`/`dirty` untouched.
  function sync(): void {
    const locale = options.getLocale();
    const content = normalizeAngerPlateContent(options.getContent());
    const switched = locale !== currentLocale;
    currentLocale = locale;
    // Round 46: while a save is in flight the push handler may still be carrying the old block;
    // the draft on screen (and its dirty flag) wins until `saveContent` answers.
    if (saving && !switched) {
      updateHeader();
      return;
    }
    if (switched) {
      // Coming back to a language with an unsaved draft must show **that** draft, not the saved
      // content. A clean draft is safe to refresh from settings.
      if (!drafts.has(locale) || !dirty.has(locale)) drafts.set(locale, draftForLocale(content, locale));
      render();
      return;
    }
    if (!drafts.has(locale)) drafts.set(locale, draftForLocale(content, locale));
    const focused = root!.contains(document.activeElement) && document.activeElement !== document.body;
    if (!dirty.has(locale) && !focused) {
      // Round 46: an unrelated settings event must not rebuild identical rows. `replaceChildren`
      // would hand back new nodes and collapse every open `<details>` (the colour panel the owner
      // is looking at). Only a real content change redraws; otherwise just the header.
      const next = draftForLocale(content, locale);
      if (JSON.stringify(drafts.get(locale)) !== JSON.stringify(next)) {
        renderFromContent(content);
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
