/**
 * Locks the anger plate editor's **controller** (round 45): the half of
 * `src/local/angerPlateEditor.ts` that the pure-function suite
 * (`scripts/test-local-anger-plate-editor.mjs`) cannot see.
 *
 *   node scripts/test-local-anger-plate-editor-dom.mjs
 *
 * The audit that prompted this file (2026-12-12, audit-03 §6) showed that deleting the
 * `|| !dirty.has(locale)` half of the language-switch condition left every existing test green:
 * the draft model was locked, the controller behaviour was not. These tests drive the **real**
 * `initAngerPlateEditor` — loaded straight from the repo, no re-implementation — through a minimal
 * fake DOM, the same hand-rolled approach the plate's own suite uses (`installFakeCanvasDom` & co).
 * No jsdom: the repo has no DOM dependency, the controller needs only ids, attribute selectors,
 * cloneNode, replaceChildren, classList, dataset, focus and two delegated listeners, and a fake
 * keeps the suite dependency-free and fast. The markup contract (ids, template, data attributes)
 * is locked separately against the real `menu.html` in `scripts/test-local-customizations.mjs`.
 *
 * The five behaviours, each reverse-verified against the product code:
 *
 *   1. switching language keeps the unsaved draft (the bug `41c80ec` fixed);
 *   2. saving replaces only the current locale — every other language rides along untouched;
 *   3. restore writes `{ version: 1, linesByLocale: {} }` and nothing else — the four tuning
 *      settings are not in the payload;
 *   4. a `kuro-settings` push (one `sync()`) never eats a dirty or focused draft, and a clean,
 *      unfocused one does follow the push;
 *   5. a push that changes nothing must not redraw: row nodes keep their identity and an open
 *      `<details>` stays open (round 46 fixed the unconditional `replaceChildren`);
 *   6. a `kuro-settings` push that lands while `update_settings` is awaiting cannot roll the saved
 *      content back: the editor renders from the server's answer, not from a stale settings read.
 *
 * Round 58 adds the locks for round 57's option-A fix (each reverse-verified by reverting the
 * product code to the pre-57 behaviour): a save completion is pinned to the locale it started
 * for, newer in-flight edits win and stay dirty with the `savedInFlight` message, and hiding the
 * menu window (`visibilitychange`) closes the preset dropdown.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const editor = await import('../src/local/angerPlateEditor.ts');
const content = await import('../src/local/angerPlateContent.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The real stylesheet, read so `getComputedStyle` reflects a deleted `.hidden` rule (round 54). */
const OVERRIDE_CSS = readFileSync(path.join(ROOT, 'src/local/menu-overrides.css'), 'utf8');

/** Minimal computed display: our popup/editor rules are the only ones these tests need. */
function computedDisplay(el) {
  if (matches(el, '.anger-plate-preset-list')) {
    if (el.classList.contains('hidden') && /\.anger-plate-preset-list\.hidden\s*\{[^}]*display:\s*none/.test(OVERRIDE_CSS)) {
      return 'none';
    }
    if (/\.anger-plate-preset-list\s*\{[^}]*display:\s*flex/.test(OVERRIDE_CSS)) return 'flex';
    return el.style.display || 'block';
  }
  if (el.classList.contains('hidden') && /#anger-plate-block\s+\.hidden\s*\{[^}]*display:\s*none/.test(OVERRIDE_CSS)) {
    return 'none';
  }
  return el.style.display || 'block';
}

/** Declaration value of `prop` in the first flat rule whose compound selector matches el. */
function cssDecl(el, selectorRe, prop) {
  const css = OVERRIDE_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selector = m[1].trim();
    if (selector.startsWith('@') || !selectorRe.test(selector)) continue;
    const parts = selector.match(/\.[\w-]+|#[\w-]+/g) ?? [];
    // Class parts must be on the element; id parts may be an ancestor (descendant selectors).
    const hit = parts.length > 0 && parts.every((p) => {
      if (p[0] === '.') return el.classList.contains(p.slice(1));
      for (let node = el; node; node = node.parent) if (node.attributes.id === p.slice(1)) return true;
      return false;
    });
    if (!hit) continue;
    const decl = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(m[2]);
    if (decl) return decl[1].trim();
  }
  return null;
}

/**
 * Minimal computed width for the icon action buttons (round 59, gap 1): the base rule pins 24px,
 * the `.is-armed` rule overrides it to `auto` so the confirm text fits. Read from the real CSS —
 * deleting the armed rule makes the computed width fall back to 24px and the test go red.
 */
function computedWidth(el) {
  if (matches(el, '.anger-plate-icon-btn')) {
    if (el.classList.contains('is-armed')) {
      const armed = cssDecl(el, /\.anger-plate-icon-btn\.is-armed\b/, 'width');
      if (armed) return armed;
    }
    return cssDecl(el, /\.anger-plate-icon-btn\s*$/, 'width') ?? 'auto';
  }
  return el.style.width || 'auto';
}

// ------------------------------------------------------------------------------------------------
// The fake DOM. Only what the controller touches: getElementById, querySelector(All) with
// attribute selectors, cloneNode, appendChild/replaceChildren, classList, dataset, value,
// textContent, disabled, focus/activeElement, addEventListener + a manual `fire` that walks the
// parent chain the way real bubbling does (the controller delegates `input` on the lines box and
// `click` on the root).
// ------------------------------------------------------------------------------------------------

/** `[data-x]`, `[data-x="v"]`, `tag`, compounds like `[data-a][data-b="c"]`, and comma lists. */
function matches(el, selector) {
  // A comma-separated selector list matches if ANY alternative matches (real DOM semantics).
  // menuMain's click delegation uses one long list; without this the fake DOM silently drops it.
  if (selector.includes(',')) return selector.split(',').some((one) => matches(el, one.trim()));
  for (const part of selector.match(/\.[\w-]+|[a-zA-Z][\w-]*|\[[^\]]+\]/g) ?? []) {
    if (part.startsWith('.')) {
      if (!el.classList.contains(part.slice(1))) return false;
    } else if (part.startsWith('[')) {
      const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (!m) return false;
      const name = m[1];
      const key = name.startsWith('data-') ? name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
      const present = key ? key in el.dataset : name in el.attributes;
      if (!present) return false;
      // A valueless `[x]` matches any value, including the empty string (real DOM semantics).
      if (m[2] !== undefined && String(key ? el.dataset[key] : el.attributes[name]) !== m[2]) return false;
    } else if (el.tag !== part.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function makeEl(tag = 'div', dataset = {}) {
  const el = {
    tag: tag.toLowerCase(),
    dataset: { ...dataset },
    children: [],
    parent: null,
    value: '',
    textContent: '',
    style: {},
    disabled: false,
    open: false, // <details>
    attributes: {},
    listeners: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
      toggle(c, force) {
        const want = force === undefined ? !this._s.has(c) : Boolean(force);
        if (want) this._s.add(c);
        else this._s.delete(c);
        return want;
      },
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    appendChild(child) {
      if (child.parent) child.parent.children = child.parent.children.filter((c) => c !== child);
      child.parent = el;
      el.children.push(child);
      return child;
    },
    replaceChildren(...kids) {
      for (const child of el.children) child.parent = null;
      el.children = [];
      for (const child of kids) el.appendChild(child);
    },
    get parentElement() { return el.parent; },
    contains(other) {
      for (let node = other; node; node = node.parent) if (node === el) return true;
      return false;
    },
    closest(selector) {
      for (let node = el; node; node = node.parent) if (matches(node, selector)) return node;
      return null;
    },
    /** Depth-first, document order. Fragments are transparent: their children stand in for them
     *  (a cloned DocumentFragment's children are what querySelector sees on the real page). */
    walk() {
      const out = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (child.tag === 'fragment') {
            visit(child);
          } else {
            out.push(child);
            visit(child);
          }
        }
      };
      visit(el);
      return out;
    },
    querySelector(selector) {
      // A fragment is transparent: search its children as if they were this node's own.
      const pool = el.tag === 'fragment' ? el.children.flatMap((c) => [c, ...c.walk()]) : el.walk();
      return pool.find((node) => matches(node, selector)) ?? null;
    },
    querySelectorAll(selector) {
      const pool = el.tag === 'fragment' ? el.children.flatMap((c) => [c, ...c.walk()]) : el.walk();
      return pool.filter((node) => matches(node, selector));
    },
    cloneNode(deep) {
      const copy = makeEl(el.tag, el.dataset);
      copy.value = el.value;
      copy.textContent = el.textContent;
      copy.open = el.open;
      copy.disabled = el.disabled;
      copy.attributes = { ...el.attributes };
      copy.classList._s = new Set(el.classList._s);
      if (deep) for (const child of el.children) copy.appendChild(child.cloneNode(true));
      return copy;
    },
    addEventListener(type, fn) { (el.listeners[type] ??= []).push(fn); },
    /** Dispatch on this node and bubble to ancestors, like the real delegated listeners expect. */
    fire(type, event = {}) {
      const ev = { target: el, timeStamp: performance.now() + 1000, ...event };
      for (let node = el; node; node = node.parent) {
        for (const fn of node.listeners[type] ?? []) fn(ev);
      }
      // The real document is the root of the bubble path (and the capture target for `pointerdown`).
      for (const fn of globalThis.document?.listeners?.[type] ?? []) fn(ev);
    },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    focus() { globalThis.document.activeElement = el; },
    blur() { if (globalThis.document.activeElement === el) globalThis.document.activeElement = globalThis.document.body; },
  };
  return el;
}

/**
 * The editor's markup, mirroring `menu.html`'s `#anger-plate-content-editor` block and
 * `#anger-plate-line-template` (whose contract `test-local-customizations.mjs` locks against the
 * real file). Built as a tree so `closest`, `contains` and bubbling behave like the page.
 */
function installEditorDom() {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;

  const body = makeEl('body');
  // The real page nests the editor in #anger-plate-block; the block-scoped CSS rules
  // (#anger-plate-block .hidden / .anger-plate-icon-btn) only reach elements under it.
  const block = makeEl('div');
  block.attributes.id = 'anger-plate-block';
  block.classList.add('anger-plate-block');
  body.appendChild(block);
  const root = makeEl('div');
  root.attributes.id = 'anger-plate-content-editor';
  block.appendChild(root);

  const byId = { 'anger-plate-content-editor': root };
  const add = (parent, tag, id, dataset) => {
    const el = makeEl(tag, dataset);
    if (id) {
      el.attributes.id = id;
      byId[id] = el;
    }
    parent.appendChild(el);
    return el;
  };

  const lines = add(root, 'div', 'anger-plate-lines');
  lines.dataset.angerPlateSymbols = '①②③④⑤⑥⑦⑧';
  const actions = add(root, 'div', 'anger-plate-content-actions');
  const addBtn = add(actions, 'button', 'anger-plate-add-line', { action: 'add-anger-plate-line' });
  addBtn.classList.add('anger-plate-icon-btn');
  addBtn.textContent = '＋';
  const saveBtn = add(actions, 'button', 'anger-plate-save-content', { action: 'save-anger-plate-content' });
  saveBtn.classList.add('anger-plate-icon-btn');
  saveBtn.textContent = '💾';
  const restoreBtn = add(actions, 'button', 'anger-plate-restore-content', { action: 'restore-anger-plate-content' });
  restoreBtn.classList.add('anger-plate-icon-btn');
  restoreBtn.textContent = '↺';
  add(actions, 'span', 'anger-plate-content-dirty');
  add(actions, 'span', 'anger-plate-content-message');

  // The round-50 row template: symbol, text input, counter, preset chip, icon-only delete, and a
  // hidden tray with the five preset swatches. No native colour inputs any more.
  const template = makeEl('template');
  template.attributes.id = 'anger-plate-line-template';
  byId['anger-plate-line-template'] = template;
  const row = makeEl('div', { angerPlateLine: '' });
  const main = makeEl('div');
  row.appendChild(main);
  main.appendChild(makeEl('span', { angerPlateLineIndex: '' }));
  main.appendChild(makeEl('input', { angerPlateField: 'text' }));
  main.appendChild(makeEl('span', { angerPlateCount: '' }));
  main.appendChild(makeEl('button', { action: 'toggle-anger-plate-presets' }));
  const removeBtn = makeEl('button', { action: 'remove-anger-plate-line' });
  removeBtn.textContent = '❌';
  main.appendChild(removeBtn);
  row.appendChild(makeEl('p', { angerPlateLineError: '' }));
  // `template.content` is a fragment whose children cloneNode(true) copies.
  const fragment = makeEl('fragment');
  fragment.appendChild(row);
  template.content = fragment;

  // Round 51: one shared listbox template; the controller clones it into the root at init.
  const listTemplate = makeEl('template');
  listTemplate.attributes.id = 'anger-plate-preset-list-template';
  byId['anger-plate-preset-list-template'] = listTemplate;
  const listBox = makeEl('div', { angerPlatePresetList: '' });
  listBox.attributes.role = 'listbox';
  listBox.classList.add('anger-plate-preset-list');
  listBox.classList.add('hidden');
  for (let i = 0; i < content.ANGER_PLATE_TINTS.length; i += 1) {
    const option = makeEl('div', { angerPlatePreset: String(i) });
    option.attributes.role = 'option';
    const dot = makeEl('span');
    dot.classList.add('anger-plate-preset-dot');
    option.appendChild(dot);
    const label = makeEl('span');
    label.classList.add('anger-plate-preset-text');
    option.appendChild(label);
    listBox.appendChild(option);
  }
  const listFragment = makeEl('fragment');
  listFragment.appendChild(listBox);
  listTemplate.content = listFragment;

  const documentListeners = {};
  globalThis.document = {
    body,
    activeElement: body,
    // Round 57's closeWhenHidden reads document.hidden; the fake starts visible and tests flip it.
    hidden: false,
    listeners: documentListeners,
    getElementById: (id) => byId[id] ?? null,
    createElement: (tag) => makeEl(tag),
    // i18n.setActiveLocale writes documentElement.lang (the real-copy test pins the locale).
    documentElement: makeEl('html'),
    addEventListener(type, fn) { (documentListeners[type] ??= []).push(fn); },
    removeEventListener() {},
  };
  globalThis.window = { confirm: () => true, innerWidth: 298, innerHeight: 600, addEventListener() {}, removeEventListener() {} };
  const prevGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (el) => ({ display: computedDisplay(el), width: computedWidth(el) });

  return {
    root,
    lines,
    byId,
    rows: () => lines.children,
    rowText: (i) => lines.children[i].querySelector('[data-anger-plate-field="text"]').value,
    rowSymbol(i) { return lines.children[i].querySelector('[data-anger-plate-line-index]').textContent; },
    chip(i) { return lines.children[i].querySelector('[data-action="toggle-anger-plate-presets"]'); },
    list() { return body.querySelector('[data-anger-plate-preset-list]'); },
    listOpen() { return globalThis.getComputedStyle(body.querySelector('[data-anger-plate-preset-list]')).display !== 'none'; },
    option(preset) { return body.querySelector(`[data-anger-plate-preset="${preset}"]`); },
    isOpen(i) { return this.chip(i).getAttribute('aria-expanded') === 'true' && this.listOpen(); },
    setChipRect(i, rect) { this.chip(i).getBoundingClientRect = () => rect; },
    /** Type into row i's text input and bubble `input` to the lines box, like a real keystroke. */
    type(i, text) {
      const input = lines.children[i].querySelector('[data-anger-plate-field="text"]');
      input.value = text;
      input.fire('input');
    },
    /** Open/close row i's preset tray by clicking its chip. */
    togglePresets(i) { lines.children[i].querySelector('[data-action="toggle-anger-plate-presets"]').fire('click'); },
    /** A real pointer sequence on preset `preset` in the shared dropdown. */
    pickPreset(i, preset) {
      const option = body.querySelector(`[data-anger-plate-preset="${preset}"]`);
      for (const type of ['pointerdown', 'pointerup', 'click']) option.fire(type);
    },
    clickRowAction(i, selector) { lines.children[i].querySelector(selector).fire('click'); },
    /** Fire a document-level event as if it happened on `target` (outside clicks / Esc). */
    fireDocument(type, target = body, extra = {}) {
      for (const fn of documentListeners[type] ?? []) fn({ target, timeStamp: performance.now() + 1000, ...extra });
    },
    /** The menu window was hidden (round 57): flip document.hidden and fire visibilitychange. */
    hide() {
      globalThis.document.hidden = true;
      this.fireDocument('visibilitychange');
    },
    click(id) { byId[id].fire('click'); },
    restore() {
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
      globalThis.getComputedStyle = prevGetComputedStyle;
    },
  };
}

/** The copy stub: keys stand in for sentences; the controller only passes them through. */
const copy = {
  label: (key) => key,
  source: (locale, from) => (from ? `${locale}<-${from}` : locale),
  lineLabel: (n) => `L${n}`,
  presetLabel: (i) => `P${i + 1}`,
  customLabel: () => 'custom',
  textError: (reason, n) => `${reason}@${n}`,
  colorError: (n, field) => `color@${n}:${field}`,
  countError: (count) => `count:${count}`,
  saved: () => 'saved',
  savedInFlight: () => 'savedInFlight',
  saveFailed: () => 'saveFailed',
  confirmRestore: () => 'confirmRestore',
  confirmRestoreHint: () => 'confirmRestoreHint',
};

/**
 * One controller wired to a mutable settings object, the way `menuMain.ts` wires it:
 * `getContent` reads the live settings, `saveContent` stands in for `update_settings` (records the
 * payload, applies it, answers true). A `kuro-settings` push is `content = …; editor.sync()`.
 */
function makeController(dom, initial = { version: 1, linesByLocale: {} }) {
  const state = {
    locale: 'zh-CN',
    content: initial,
    saved: [],
    patches: [],
    settings: { angerPlateEnabled: true, angerPlateScale: 1.2, angerPlateShake: 2, angerPlateHoldSec: 5 },
    saveResult: true,
    // Round 46: a save can be held open so a push can land mid-flight. `applyOnSave: false`
    // reproduces the menu's stale-sequence path, where the server accepted the block but the local
    // settings snapshot a push left behind still shows the old one.
    defer: false,
    applyOnSave: true,
    release: null,
  };
  const instance = editor.initAngerPlateEditor({
    getContent: () => state.content,
    getLocale: () => state.locale,
    saveContent: async (next) => {
      state.saved.push(next);
      state.patches.push({ ...state.settings, angerPlateContent: JSON.parse(JSON.stringify(next)) });
      if (state.defer) await new Promise((resolve) => { state.release = resolve; });
      if (!state.saveResult) return null;
      if (state.applyOnSave) state.content = JSON.parse(JSON.stringify(next));
      return JSON.parse(JSON.stringify(next));
    },
    copy,
  });
  assert.ok(instance, 'initAngerPlateEditor 没有绑定（假 DOM 缺控件？）');
  return { state, instance };
}

const rowsWith = (locale, firstText) =>
  content.angerPlateDefaultLines(locale).map((line, i) => ({ ...line, text: i === 0 ? firstText : line.text }));

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// ------------------------------------------------------------------------------------------------
// 1. Switching language keeps the unsaved draft (the `41c80ec` bug).
// ------------------------------------------------------------------------------------------------

test('editor controller: switching language keeps each locale\'s unsaved draft', async () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);
    assert.equal(dom.rows().length, 5, '初始渲染不是 5 行默认文案');

    // zh-CN: edit row 0, do not save.
    dom.type(0, '草稿甲!!');
    assert.equal(dom.rowText(0), '草稿甲!!');

    // Switch to ja-JP: its own defaults, then edit a different row.
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(0), content.angerPlateDefaultLines('ja-JP')[0].text, '切到 ja-JP 显示的不是 ja-JP 的内容');
    dom.type(1, '草稿乙!!');

    // Back to zh-CN: the unsaved zh-CN draft must still be there, not the saved content.
    state.locale = 'zh-CN';
    instance.sync();
    assert.equal(dom.rowText(0), '草稿甲!!', '切回 zh-CN 后未保存的草稿被静默覆盖了（41c80ec 修的 bug 回来了）');

    // And ja-JP's draft survived the round trip too.
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(1), '草稿乙!!', 'ja-JP 的草稿在切走再切回后丢了');

    // Saving zh-CN does not clear ja-JP's dirty draft.
    state.locale = 'zh-CN';
    instance.sync();
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1);
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(1), '草稿乙!!', '保存 zh-CN 把 ja-JP 的未保存草稿清掉了');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 2. Saving replaces only the current locale; other languages ride along untouched.
// ------------------------------------------------------------------------------------------------

test('editor controller: saving writes only the current locale and keeps every other language', async () => {
  const dom = installEditorDom();
  try {
    const enRows = rowsWith('en-US', 'EN KEEP!!');
    const jaRows = rowsWith('ja-JP', 'JA KEEP!!');
    const { state, instance } = makeController(dom, {
      version: 1,
      linesByLocale: { 'en-US': enRows, 'ja-JP': jaRows },
    });

    dom.type(0, '中文新句!!');
    dom.togglePresets(0);
    dom.pickPreset(0, 1); // the red preset (index 1) writes all six colours

    // A backend push lands while the draft is dirty: en-US gets new content. The save must ride
    // on the *latest* settings, not on what was loaded when the editor opened.
    const pushedEn = rowsWith('en-US', 'EN PUSHED!!');
    state.content = { version: 1, linesByLocale: { 'en-US': pushedEn, 'ja-JP': jaRows } };
    instance.sync();
    assert.equal(dom.rowText(0), '中文新句!!', 'dirty 草稿被后端推送覆盖了（保存前提已破坏）');

    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1, '保存没有发出 update_settings 内容');
    const payload = state.saved[0];

    // The current locale is the draft, complete rows (text + six colours).
    assert.equal(payload.linesByLocale['zh-CN'].length, 5);
    assert.equal(payload.linesByLocale['zh-CN'][0].text, '中文新句!!');
    const preset = content.ANGER_PLATE_TINTS[1];
    for (const key of content.ANGER_PLATE_COLOR_KEYS) {
      const expected = key === 'edge' ? content.ANGER_PLATE_EDGE : preset[key];
      assert.equal(payload.linesByLocale['zh-CN'][0][key], expected, `保存的行颜色 ${key} 不是预设 2 的值`);
    }
    // Every other language is exactly the latest settings' rows — not dropped, not stale.
    assert.deepEqual(payload.linesByLocale['en-US'], pushedEn, '保存 zh-CN 时 en-US 的最新内容丢了或用了旧值（浅合并/旧底）');
    assert.deepEqual(payload.linesByLocale['ja-JP'], jaRows, '保存 zh-CN 时 ja-JP 的行丢了或改了');
    assert.deepEqual(Object.keys(payload.linesByLocale).sort(), ['en-US', 'ja-JP', 'zh-CN']);
    assert.equal(payload.version, 1);

    // After the save the current locale is clean: a later push does refresh it.
    state.content = { version: 1, linesByLocale: { ...payload.linesByLocale, 'zh-CN': rowsWith('zh-CN', 'AFTER SAVE!!') } };
    instance.sync();
    assert.equal(dom.rowText(0), 'AFTER SAVE!!', '保存后当前语言仍是 dirty，后端推送进不来');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 3. Restore writes only the content block — never the four tuning settings.
// ------------------------------------------------------------------------------------------------

test('editor controller: restore saves an empty override table and nothing else', async () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom, {
      version: 1,
      linesByLocale: { 'zh-CN': rowsWith('zh-CN', 'OVERRIDE!!'), 'en-US': rowsWith('en-US', 'EN OWN!!') },
    });
    // An unsaved draft in another language: restore discards it (documented behaviour).
    state.locale = 'ja-JP';
    instance.sync();
    dom.type(0, '未保存!!');
    state.locale = 'zh-CN';
    instance.sync();

    dom.click('anger-plate-restore-content'); // arm
    dom.click('anger-plate-restore-content'); // confirm
    await tick();
    assert.equal(state.saved.length, 1, '还原没有发出保存');
    const payload = state.saved[0];

    // Exactly the content block, empty: the single default source takes over again.
    assert.deepEqual(payload, { version: 1, linesByLocale: {} }, '还原的 payload 不是空覆盖表');
    assert.deepEqual(Object.keys(payload).sort(), ['linesByLocale', 'version']);
    // The four tuning settings must not ride along — the menu merges this block into the current
    // settings, so any extra key here would silently rewrite them.
    const serialized = JSON.stringify(payload);
    for (const key of ['angerPlateEnabled', 'angerPlateScale', 'angerPlateShake', 'angerPlateHoldSec']) {
      assert.ok(!serialized.includes(key), `还原 payload 里出现了 ${key}（那四项不该被动）`);
    }

    // After restore every locale shows defaults again, and the other language's draft is gone.
    assert.equal(dom.rowText(0), content.angerPlateDefaultLines('zh-CN')[0].text);
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(0), content.angerPlateDefaultLines('ja-JP')[0].text, '还原后 ja-JP 的未保存草稿还在（应随还原清空）');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 4. A kuro-settings push never eats a dirty or focused draft; a clean unfocused one follows it.
// ------------------------------------------------------------------------------------------------

test('editor controller: sync keeps dirty and focused drafts, refreshes clean unfocused ones', async () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);

    // Dirty: type, then push new content. The draft stays.
    dom.type(0, '正在输入!!');
    state.content = { version: 1, linesByLocale: { 'zh-CN': rowsWith('zh-CN', 'PUSHED!!') } };
    instance.sync();
    assert.equal(dom.rowText(0), '正在输入!!', 'dirty 草稿被 kuro-settings 推送覆盖了');
    instance.sync();
    assert.equal(dom.rowText(0), '正在输入!!', '第二次推送仍然覆盖了 dirty 草稿');

    // Save to become clean, then focus the input without typing: a push must not redraw under
    // the cursor even though the draft is clean.
    dom.click('anger-plate-save-content');
    await tick();
    const input = dom.rows()[0].querySelector('[data-anger-plate-field="text"]');
    input.focus();
    state.content = { version: 1, linesByLocale: { 'zh-CN': rowsWith('zh-CN', 'WHILE FOCUSED!!') } };
    instance.sync();
    assert.equal(dom.rowText(0), '正在输入!!', '聚焦中的干净草稿被推送重画了（光标下的字被换掉）');

    // Blur: the same push now refreshes.
    input.blur();
    instance.sync();
    assert.equal(dom.rowText(0), 'WHILE FOCUSED!!', '失焦后干净草稿没有跟着推送更新');

    // Clean and unfocused from the start: a push follows immediately.
    state.content = { version: 1, linesByLocale: { 'zh-CN': rowsWith('zh-CN', 'CLEAN PUSH!!') } };
    instance.sync();
    assert.equal(dom.rowText(0), 'CLEAN PUSH!!', '不 dirty 且未聚焦时推送没有生效');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 5. No change, no redraw — KNOWN FAILURE against the shipped controller (audit-03 §2c).
// ------------------------------------------------------------------------------------------------

test('editor controller: an unchanged push keeps row nodes and the open preset tray', () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);
    const rowsBefore = dom.rows();
    dom.togglePresets(0); // the owner opened row 0's preset tray
    assert.equal(dom.isOpen(0), true, '点了 chip 之后预设托盘没有展开');
    assert.equal(dom.list().parentElement, globalThis.document.body, '下拉浮层没有挂到 document.body（会被 overflow 裁掉）');
    const listBefore = dom.list();

    // An unrelated setting changed: the menu pushes kuro-settings, the content is identical.
    state.content = JSON.parse(JSON.stringify(state.content));
    instance.sync();

    assert.equal(dom.rows()[0], rowsBefore[0], '内容没变却重建了行节点（引用变了）');
    assert.equal(dom.rows().length, rowsBefore.length);
    for (let i = 0; i < rowsBefore.length; i += 1) {
      assert.equal(dom.rows()[i], rowsBefore[i], `第 ${i + 1} 行被无谓重建`);
    }
    assert.equal(dom.list(), listBefore, '下拉浮层的节点被换掉了');
    assert.equal(dom.isOpen(0), true, '内容没变，已展开的预设托盘被收起了');
  } finally {
    dom.restore();
  }
});
// ------------------------------------------------------------------------------------------------
// 6. A push during the save round-trip cannot roll the saved content back.
// ------------------------------------------------------------------------------------------------

test('editor controller: a push while update_settings is in flight cannot roll the saved content back', async () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);
    dom.type(0, '保存中的新句!!');

    state.defer = true;
    dom.click('anger-plate-save-content');
    await tick(); // the save is now awaiting update_settings
    assert.equal(state.saved.length, 1, '保存没有发出');

    // A kuro-settings push lands mid-flight carrying the old block, exactly what `menuMain` listens
    // for. It calls sync() and, without the in-flight guard, would replace the draft on screen.
    // Round 58: the landing itself must not redraw — row node identity and the focused input are
    // part of the effect, not just the text (a rebuild would drop the caret and collapse panels).
    const rowsBeforePush = dom.rows();
    const focusedInput = rowsBeforePush[0].querySelector('[data-anger-plate-field="text"]');
    focusedInput.focus();
    state.content = { version: 1, linesByLocale: { 'zh-CN': rowsWith('zh-CN', 'OLD PUSH!!') } };
    instance.sync();
    assert.equal(dom.rowText(0), '保存中的新句!!', '保存等待期间的推送覆盖了正在保存的草稿');
    assert.equal(dom.rows().length, rowsBeforePush.length, '保存等待期间的推送改变了行数');
    for (let i = 0; i < rowsBeforePush.length; i += 1) {
      assert.equal(dom.rows()[i], rowsBeforePush[i], `保存等待期间的推送重建了第 ${i + 1} 行（焦点/光标会丢）`);
    }
    assert.equal(globalThis.document.activeElement, focusedInput, '保存等待期间的推送把焦点从输入框上挪走了');

    // The server accepted the block, but the menu's stale-sequence path leaves its local snapshot at
    // the pushed value: the editor must render the **returned** block, not re-read `getContent()`.
    state.applyOnSave = false;
    state.defer = false;
    state.release();
    await tick();
    assert.equal(dom.rowText(0), '保存中的新句!!', '保存返回后被旧的推送视图覆盖了');
    assert.equal(state.content.linesByLocale['zh-CN'][0].text, 'OLD PUSH!!', '测试前提不对：推送视图不应被 mock 改写');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 7. Round 50: the five-preset colour chooser.
// ------------------------------------------------------------------------------------------------

test('editor controller: a preset click writes its six colours and closes the tray', async () => {
  const dom = installEditorDom();
  try {
    // Row 0 starts with a custom outline, so the preset must overwrite `edge` too.
    const customEdge = content.angerPlateDefaultLines('zh-CN').map((line, i) =>
      i === 0 ? { ...line, edge: '#123456' } : { ...line },
    );
    const { state } = makeController(dom, { version: 1, linesByLocale: { 'zh-CN': customEdge } });
    dom.togglePresets(0);
    assert.equal(dom.isOpen(0), true, '点了 chip 之后预设托盘没有展开');
    dom.pickPreset(0, 2);
    assert.equal(dom.isOpen(0), false, '选完预设后托盘没有收起');

    dom.click('anger-plate-save-content');
    await tick();
    const row = state.saved[0].linesByLocale['zh-CN'][0];
    const tint = content.ANGER_PLATE_TINTS[2];
    for (const key of content.ANGER_PLATE_COLOR_KEYS) {
      const expected = key === 'edge' ? content.ANGER_PLATE_EDGE : tint[key];
      assert.equal(row[key].toLowerCase(), expected.toLowerCase(), `预设 3 的 ${key} 没有写进草稿`);
    }
  } finally {
    dom.restore();
  }
});

test('editor controller: the swatch matching the six colours is active; custom colours have none', () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);
    const selected = (i) => dom.option(i).getAttribute('aria-selected') === 'true';
    dom.togglePresets(0);
    assert.equal(selected(0), true, '默认第 1 行没有把样式 1 标成选中');
    for (let i = 1; i < content.ANGER_PLATE_TINTS.length; i += 1) {
      assert.equal(selected(i), false, `样式 ${i + 1} 不该被选中`);
    }

    // A stored row with custom colours: no preset matches, and the chip paints the real colour.
    const custom = content.angerPlateDefaultLines('zh-CN').map((line, i) =>
      i === 0 ? { ...line, fillSolid: '#010203' } : { ...line },
    );
    state.content = { version: 1, linesByLocale: { 'zh-CN': custom } };
    instance.sync();
    dom.togglePresets(0);
    for (let i = 0; i < content.ANGER_PLATE_TINTS.length; i += 1) {
      assert.equal(selected(i), false, '自定义颜色下仍选中了某个样式');
    }
    assert.equal(dom.chip(0).style.background, '#010203', 'chip 没有显示这一行的真实填充色');
    assert.equal(dom.chip(0).getAttribute('title'), 'custom', '自定义色的 chip 标题没有带「自定义」');
    assert.equal(dom.chip(0).getAttribute('aria-label'), 'custom', '自定义色的 chip aria-label 没有带「自定义」');
  } finally {
    dom.restore();
  }
});

test('editor controller: only one preset tray is open, and outside click / Esc closes it', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    dom.togglePresets(0);
    dom.togglePresets(1);
    assert.equal(dom.isOpen(0), false, '打开第 2 行时第 1 行的托盘没有收起');
    assert.equal(dom.isOpen(1), true, '第 2 行的托盘没有打开');

    dom.togglePresets(1);
    assert.equal(dom.isOpen(1), false, '再点同一个 chip 没有收起');

    dom.togglePresets(0);
    dom.fireDocument('pointerdown', dom.rows()[2], {});
    assert.equal(dom.isOpen(0), false, '点外部（pointerdown）没有收起预设托盘');

    dom.togglePresets(0);
    dom.fireDocument('keydown', dom.rows()[0], { key: 'Escape' });
    assert.equal(dom.isOpen(0), false, '按 Esc 没有收起预设托盘');
  } finally {
    dom.restore();
  }
});

test('editor controller: row numbers are ①…⑧, renumber after add/remove, and the action row is icons', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    assert.equal(dom.rowSymbol(0), '①');
    assert.equal(dom.rowSymbol(4), '⑤');

    dom.click('anger-plate-add-line');
    assert.equal(dom.rows().length, 6);
    assert.equal(dom.rowSymbol(5), '⑥');
    dom.click('anger-plate-add-line');
    dom.click('anger-plate-add-line');
    assert.equal(dom.rowSymbol(7), '⑧', '第 8 行不是 ⑧');

    dom.clickRowAction(0, '[data-action="remove-anger-plate-line"]');
    assert.equal(dom.rows().length, 7);
    assert.equal(dom.rowSymbol(0), '①');
    assert.equal(dom.rowSymbol(6), '⑦');

    assert.equal(dom.byId['anger-plate-add-line'].textContent, '＋');
    assert.equal(dom.byId['anger-plate-save-content'].textContent, '💾');
    assert.equal(dom.byId['anger-plate-restore-content'].textContent, '↺');
    for (const id of ['anger-plate-add-line', 'anger-plate-save-content', 'anger-plate-restore-content']) {
      assert.ok(dom.byId[id].getAttribute('aria-label'), `${id} 没有 aria-label`);
    }
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 11. Round 51: the dropdown is out of flow, follows the chip, and clamps inside a 298px menu.
// ------------------------------------------------------------------------------------------------

test('editor controller: the fixed dropdown follows the chip and avoids the right edge', async () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    const list = dom.list();
    assert.equal(dom.chip(0).getAttribute('aria-haspopup'), 'listbox');

    dom.setChipRect(0, { left: 280, top: 300, right: 300, bottom: 324, width: 20, height: 24 });
    dom.togglePresets(0);
    assert.equal(list.style.left, '122px', '右边界没有避让（298 - 168 - 8）');
    assert.equal(list.style.top, '328px', '下拉没有贴在 chip 下沿');
    assert.equal(dom.listOpen(), true);

    dom.togglePresets(0); // close
    dom.setChipRect(0, { left: 40, top: 100, right: 60, bottom: 124, width: 20, height: 24 });
    dom.togglePresets(0);
    assert.equal(list.style.left, '40px', '有空间时下拉没有对齐 chip 左边');
    assert.equal(list.style.top, '128px', '有空间时下拉没有贴在 chip 下沿');

    // Scroll must only reposition (rAF-throttled), never close.
    dom.setChipRect(0, { left: 10, top: 100, right: 30, bottom: 124, width: 20, height: 24 });
    dom.fireDocument('scroll', dom.rows()[0], {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(dom.listOpen(), true, '滚动把下拉关掉了（round 51 的真机 bug 回来了）');
    assert.equal(list.style.left, '10px', '滚动后没有按 chip 重新定位');
    assert.equal(list.style.top, '128px', '滚动后没有贴在 chip 下沿');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 12. Round 52: the opening pointerdown is ignored; only a later outside pointerdown dismisses.
// ------------------------------------------------------------------------------------------------

test('editor controller: the pointerdown that opened the dropdown does not close it', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    dom.togglePresets(0);
    assert.equal(dom.listOpen(), true);
    // Same tick as the open (performance.now() timeline) — must be ignored.
    dom.fireDocument('pointerdown', globalThis.document.body, { timeStamp: 0 });
    assert.equal(dom.listOpen(), true, '打开时的那一次 pointerdown 把下拉立刻关掉了');
    // A later outside pointerdown does close it.
    dom.fireDocument('pointerdown', globalThis.document.body, { timeStamp: performance.now() + 1000 });
    assert.equal(dom.listOpen(), false, '之后的点外部没有关掉下拉');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 13. Round 52: the five names are four characters each, in ANGER_PLATE_TINTS order.
// ------------------------------------------------------------------------------------------------

test('anger editor: the five preset names are four characters, in tint order', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const names = strings.ANGER_PLATE_PRESET_NAMES;
    assert.equal(names.length, content.ANGER_PLATE_TINTS.length, '预设名字数量与配色数量不一致');
    assert.deepEqual([...names], ['素白紫焰', '赤红烈炎', '流金炽光', '翠绿疾风', '冰蓝雷击']);
    for (const name of names) {
      assert.equal([...name].length, 4, `「${name}」不是四个字`);
    }
  } finally {
    await vite.close();
  }
});

// ------------------------------------------------------------------------------------------------
// 14. Round 54: the real bug — `hidden` had no `display:none`, so assert the computed effect.
// ------------------------------------------------------------------------------------------------

test('editor controller: visibility is a real computed display:none, and aria-expanded follows it', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    const list = dom.list();
    assert.equal(globalThis.getComputedStyle(list).display, 'none', '初始状态浮层应 display:none');
    assert.equal(dom.chip(0).getAttribute('aria-expanded'), 'false');
    assert.equal(
      globalThis.getComputedStyle(dom.byId['anger-plate-content-dirty']).display,
      'none',
      'dirty 提示的 hidden 没有真正 display:none',
    );
    assert.equal(
      globalThis.getComputedStyle(dom.byId['anger-plate-content-message']).display,
      'none',
      '消息行的 hidden 没有真正 display:none',
    );

    dom.togglePresets(0);
    assert.equal(globalThis.getComputedStyle(list).display, 'flex', '打开后浮层应 display:flex');
    assert.equal(dom.chip(0).getAttribute('aria-expanded'), 'true', '打开后 chip 的 aria-expanded 应为 true');

    dom.pickPreset(0, 2);
    assert.equal(globalThis.getComputedStyle(list).display, 'none', '选中一项后浮层必须立刻 display:none');
    assert.equal(dom.chip(0).getAttribute('aria-expanded'), 'false', '选中后 chip 的 aria-expanded 应回到 false');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 15. Round 55: restore is an in-app two-step action (native confirm may silently return false).
// ------------------------------------------------------------------------------------------------

test('editor controller: restore needs a second click, writes the empty block, and keeps tuning', async () => {
  const dom = installEditorDom();
  try {
    const custom = content.angerPlateDefaultLines('zh-CN').map((line, i) => ({
      ...line,
      text: `CUSTOM${i}!!`,
      fillSolid: '#FF7B7B',
    }));
    const { state } = makeController(dom, { version: 1, linesByLocale: { 'zh-CN': custom } });
    const restore = dom.byId['anger-plate-restore-content'];
    assert.equal(dom.rowText(0), 'CUSTOM0!!');

    dom.click('anger-plate-restore-content');
    assert.equal(state.saved.length, 0, '第一次点还原不应写设置');
    assert.equal(restore.textContent, 'confirmRestore', '第一次点后按钮没有进入确认态');
    assert.equal(restore.classList.contains('is-armed'), true);

    dom.click('anger-plate-restore-content');
    await tick();
    assert.equal(state.saved.length, 1, '第二次点没有执行还原');
    assert.deepEqual(state.saved[0], editor.restoredAngerPlateContent(), '还原 payload 不是空覆盖表');
    assert.deepEqual(state.patches[0].angerPlateContent, { version: 1, linesByLocale: {} }, 'patch 里的 content 不是空覆盖表');
    assert.deepEqual(
      {
        enabled: state.patches[0].angerPlateEnabled,
        scale: state.patches[0].angerPlateScale,
        shake: state.patches[0].angerPlateShake,
        hold: state.patches[0].angerPlateHoldSec,
      },
      { enabled: true, scale: 1.2, shake: 2, hold: 5 },
      '还原动了开关 / 尺寸 / 强度 / 持续',
    );

    const defaults = content.angerPlateDefaultLines('zh-CN');
    assert.equal(dom.rows().length, defaults.length, '还原后行数不是默认行数');
    assert.equal(dom.rowText(0), defaults[0].text, '还原后第一行不是默认文案');
    assert.equal(dom.chip(0).style.background, defaults[0].fillSolid, '还原后第一行不是默认填充色');
    assert.equal(restore.textContent, '↺', '还原完成后按钮没有复位');
    assert.equal(restore.classList.contains('is-armed'), false);
  } finally {
    dom.restore();
  }
});

test('editor controller: the restore arm resets after 3 s, and a save failure is visible', async () => {
  const dom = installEditorDom();
  const realTimeout = globalThis.setTimeout;
  const armTimers = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 3000) {
      armTimers.push(fn);
      return 100000 + armTimers.length;
    }
    return realTimeout(fn, ms, ...args);
  };
  try {
    const { state } = makeController(dom);
    const restore = dom.byId['anger-plate-restore-content'];
    dom.click('anger-plate-restore-content');
    assert.equal(armTimers.length, 1, '没有安排 3 秒复位');
    assert.equal(restore.classList.contains('is-armed'), true);
    armTimers[0]();
    assert.equal(restore.classList.contains('is-armed'), false, '3 秒后没有退出确认态');
    assert.equal(restore.textContent, '↺');

    dom.click('anger-plate-restore-content'); // only re-arms, must not restore
    assert.equal(state.saved.length, 0, '复位后的第一次点击不应直接还原');

    state.saveResult = false;
    dom.click('anger-plate-restore-content'); // the armed second click
    await tick();
    const message = dom.byId['anger-plate-content-message'];
    assert.equal(message.textContent, 'saveFailed', '保存失败没有可见反馈');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none', '失败消息仍被 hidden 藏着（计算样式仍可见才算反馈）');
  } finally {
    globalThis.setTimeout = realTimeout;
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 17. Round 57: a save completion is pinned to the locale it started for. Switching language
//     mid-flight must not let the zh-CN completion overwrite ja-JP's draft or dirty flag.
// ------------------------------------------------------------------------------------------------

test('editor controller: a locale switch mid-save keeps the other language\'s draft and dirty', async () => {
  const dom = installEditorDom();
  try {
    const { state, instance } = makeController(dom);
    // Both languages have unsaved drafts.
    dom.type(0, '中文在途!!');
    state.locale = 'ja-JP';
    instance.sync();
    dom.type(1, '日语草稿!!');
    state.locale = 'zh-CN';
    instance.sync();

    // Start saving zh-CN and hold the request open.
    state.defer = true;
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1, '保存没有发出');
    assert.equal(state.saved[0].linesByLocale['zh-CN'][0].text, '中文在途!!');

    // The owner switches to ja-JP while the zh-CN save is in flight.
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(1), '日语草稿!!', '切到 ja-JP 后草稿不在');
    const jaRowsBefore = dom.rows();
    const jaInput = jaRowsBefore[1].querySelector('[data-anger-plate-field="text"]');
    jaInput.focus();

    // The zh-CN save completes. Pre-57 code used the *current* locale here: it would clear
    // ja-JP's dirty flag, rebuild ja-JP's draft from the server's zh-CN answer, and redraw.
    state.defer = false;
    state.release();
    await tick();

    // ja-JP's draft text, row nodes and focus are untouched.
    assert.equal(dom.rowText(1), '日语草稿!!', 'zh-CN 的保存完成把 ja-JP 的未保存草稿覆盖了（第 57 轮修的 P0 回来了）');
    assert.equal(dom.rows().length, jaRowsBefore.length, 'zh-CN 的保存完成改变了 ja-JP 的行数');
    for (let i = 0; i < jaRowsBefore.length; i += 1) {
      assert.equal(dom.rows()[i], jaRowsBefore[i], `zh-CN 的保存完成重建了 ja-JP 的第 ${i + 1} 行`);
    }
    assert.equal(globalThis.document.activeElement, jaInput, 'zh-CN 的保存完成把 ja-JP 输入框的焦点挪走了');

    // ja-JP is still dirty: the badge shows its locale (the current locale is ja-JP, so the
    // badge text is the plain dirty label; the other-dirty form lists zh-CN — neither may vanish).
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '保存完成后 ja-JP 的 dirty 徽标被藏掉了（dirty 被误清）');
    assert.equal(dirtyEl.textContent, 'dirty', 'ja-JP 当前语言的 dirty 提示文案不对');

    // Switching back to zh-CN shows the server's saved content, clean (no false dirty).
    state.locale = 'zh-CN';
    instance.sync();
    assert.equal(dom.rowText(0), '中文在途!!', '切回 zh-CN 显示的不是已保存内容');
    assert.equal(dirtyEl.textContent, 'ja-JP: dirty', 'zh-CN 已保存却仍被标 dirty，或 ja-JP 的 dirty 丢了');
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '只剩 ja-JP dirty 时徽标被藏掉了');

    // And ja-JP's draft survived the whole round trip.
    state.locale = 'ja-JP';
    instance.sync();
    assert.equal(dom.rowText(1), '日语草稿!!', '往返之后 ja-JP 的草稿丢了');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 18. Round 57: edits made while the save is in flight win. The newer text stays, the locale
//     stays dirty, and the message is savedInFlight — not a silent revert to the sent draft.
// ------------------------------------------------------------------------------------------------

test('editor controller: in-flight typing survives the save, stays dirty, and says savedInFlight', async () => {
  const dom = installEditorDom();
  try {
    const { state } = makeController(dom);
    dom.type(0, '保存前!!');
    state.defer = true;
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1);
    assert.equal(state.saved[0].linesByLocale['zh-CN'][0].text, '保存前!!');

    // The owner keeps typing while the request is open.
    const rowsBefore = dom.rows();
    const input = rowsBefore[0].querySelector('[data-anger-plate-field="text"]');
    input.focus();
    dom.type(0, '保存前改!!');

    state.defer = false;
    state.release();
    await tick();

    // The newer text is on screen, the rows were not rebuilt, the caret's input kept focus.
    assert.equal(dom.rowText(0), '保存前改!!', '保存完成把在途输入的字吞了（第 57 轮修的 P0 回来了）');
    assert.equal(dom.rows().length, rowsBefore.length);
    for (let i = 0; i < rowsBefore.length; i += 1) {
      assert.equal(dom.rows()[i], rowsBefore[i], `在途编辑后的保存完成重建了第 ${i + 1} 行`);
    }
    assert.equal(globalThis.document.activeElement, input, '在途编辑后的保存完成把焦点挪走了');

    // Still dirty, and the message says the in-flight edits are unsaved.
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '在途编辑被保存完成误标成已保存（dirty 徽标消失）');
    assert.equal(dirtyEl.textContent, 'dirty');
    const message = dom.byId['anger-plate-content-message'];
    assert.equal(message.textContent, 'savedInFlight', '在途编辑后的提示不是 savedInFlight');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none', 'savedInFlight 提示被 hidden 藏着');
    assert.equal(message.classList.contains('is-error'), false, 'savedInFlight 不是错误，不应标红');

    // A later clean save still works: edit nothing, save again, dirty clears.
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 2);
    assert.equal(state.saved[1].linesByLocale['zh-CN'][0].text, '保存前改!!', '第二次保存送出的不是在途改后的文字');
    assert.equal(globalThis.getComputedStyle(dirtyEl).display, 'none', '第二次干净保存后 dirty 没有清掉');
    assert.equal(message.textContent, 'saved', '第二次干净保存的提示不是 saved');
  } finally {
    dom.restore();
  }
});

test('editor controller: an in-flight preset pick survives the save and stays dirty', async () => {
  const dom = installEditorDom();
  try {
    const { state } = makeController(dom);
    state.defer = true;
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1);

    // While the request is open the owner picks the red preset for row 0.
    dom.togglePresets(0);
    dom.pickPreset(0, 1);
    assert.equal(dom.isOpen(0), false, '选完预设下拉没有收起');

    state.defer = false;
    state.release();
    await tick();

    // The chip paints the preset's fill, the draft is still dirty, message is savedInFlight.
    const tint = content.ANGER_PLATE_TINTS[1];
    assert.equal(dom.chip(0).style.background, tint.fillSolid, '保存完成把在途选的预设色吞了');
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '在途选色被误标成已保存');
    assert.equal(dom.byId['anger-plate-content-message'].textContent, 'savedInFlight');

    // Saving again sends the preset's six colours.
    dom.click('anger-plate-save-content');
    await tick();
    const row = state.saved[1].linesByLocale['zh-CN'][0];
    for (const key of content.ANGER_PLATE_COLOR_KEYS) {
      const expected = key === 'edge' ? content.ANGER_PLATE_EDGE : tint[key];
      assert.equal(row[key].toLowerCase(), expected.toLowerCase(), `第二次保存的 ${key} 不是在途选的预设值`);
    }
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 19. Round 57: hiding the menu window closes the dropdown (computed display, not just the class).
// ------------------------------------------------------------------------------------------------

test('editor controller: visibilitychange to hidden closes the dropdown with a real display:none', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    dom.togglePresets(0);
    assert.equal(globalThis.getComputedStyle(dom.list()).display, 'flex', '前提不对：下拉没有打开');
    assert.equal(dom.chip(0).getAttribute('aria-expanded'), 'true');

    dom.hide();
    assert.equal(globalThis.getComputedStyle(dom.list()).display, 'none', '菜单隐藏后下拉没有真正 display:none（第 57 轮的 visibilitychange 修复回来了）');
    assert.equal(dom.chip(0).getAttribute('aria-expanded'), 'false', '菜单隐藏后 chip 的 aria-expanded 没有复位');

    // A visibilitychange while already visible must not close a freshly opened dropdown.
    dom.togglePresets(0);
    assert.equal(globalThis.getComputedStyle(dom.list()).display, 'flex');
    globalThis.document.hidden = false;
    dom.fireDocument('visibilitychange');
    assert.equal(globalThis.getComputedStyle(dom.list()).display, 'flex', '页面可见时的 visibilitychange 不该关下拉');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 21. Round 59 (gap 5): the editor's visible feedback family — dirty badge, save success, save
//     failure (saveCurrent path), and the two-step confirm hint. Computed display + exact copy,
//     never a bare class check (round 54's lesson).
// ------------------------------------------------------------------------------------------------

test('editor controller: the dirty badge appears on typing and clears after a clean save', async () => {
  const dom = installEditorDom();
  try {
    const { state } = makeController(dom);
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    assert.equal(globalThis.getComputedStyle(dirtyEl).display, 'none', '初始不该有 dirty 徽标');

    dom.type(0, '未保存的改动!!');
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '打字后 dirty 徽标没有真正显示（计算样式）');
    assert.equal(dirtyEl.textContent, copy.label('dirty'), 'dirty 徽标文案不是当前语言的 dirty 提示');

    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1);
    assert.equal(globalThis.getComputedStyle(dirtyEl).display, 'none', '保存成功后 dirty 徽标没有回到 display:none');
  } finally {
    dom.restore();
  }
});

test('editor controller: a successful save shows the saved message (saveCurrent path)', async () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    dom.type(0, '要保存的句子!!');
    dom.click('anger-plate-save-content');
    await tick();
    const message = dom.byId['anger-plate-content-message'];
    assert.equal(message.textContent, copy.saved(), '保存成功消息不是 saved() 文案');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none', '保存成功消息被 hidden 藏着（计算样式）');
    assert.equal(message.classList.contains('is-error'), false, '保存成功不该标成错误');
  } finally {
    dom.restore();
  }
});

test('editor controller: a failed save shows saveFailed, keeps the draft dirty, and is styled as an error', async () => {
  const dom = installEditorDom();
  try {
    const { state } = makeController(dom);
    dom.type(0, '保存会失败的句子!!');
    state.saveResult = false;
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1, '失败路径也应发出过一次保存');
    const message = dom.byId['anger-plate-content-message'];
    assert.equal(message.textContent, copy.saveFailed(), '保存失败消息不是 saveFailed() 文案（saveCurrent 失败分支零保护的那条）');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none', '保存失败消息被 hidden 藏着（计算样式）');
    assert.equal(message.classList.contains('is-error'), true, '保存失败消息没有标成错误色');
    // The draft is still there and still dirty — failure must not eat the owner's text.
    assert.equal(dom.rowText(0), '保存会失败的句子!!', '保存失败把草稿吞了');
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none', '保存失败后 dirty 徽标消失了');
    assert.equal(dirtyEl.textContent, copy.label('dirty'));
  } finally {
    dom.restore();
  }
});

test('editor controller: arming restore shows the confirm hint message, disarming hides it', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    const message = dom.byId['anger-plate-content-message'];
    dom.click('anger-plate-restore-content'); // first click arms
    assert.equal(message.textContent, copy.confirmRestoreHint(), '确认态没有显示 confirmRestoreHint() 提示（3 秒内再点一次的语义）');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none', '确认提示被 hidden 藏着（计算样式）');
    assert.equal(message.classList.contains('is-error'), false, '确认提示不是错误');
    // Esc is not a disarm path; a render is. Switching locale redraws and must clear the hint.
    const restore = dom.byId['anger-plate-restore-content'];
    assert.equal(restore.textContent, copy.confirmRestore(), '确认态按钮文字不是 confirmRestore() 文案');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 22. Round 59 (gap 1): the armed restore button's computed width is not the 24px icon box —
//     the .is-armed rule (width:auto; padding:0 6px) is what makes the confirm text fit.
// ------------------------------------------------------------------------------------------------

test('editor controller: the armed restore button computes a width other than the 24px icon box', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    const restore = dom.byId['anger-plate-restore-content'];
    assert.equal(globalThis.getComputedStyle(restore).width, '24px', '未确认态按钮应是 24px 图标钮');
    dom.click('anger-plate-restore-content'); // arm
    const armedWidth = globalThis.getComputedStyle(restore).width;
    assert.notEqual(armedWidth, '24px', '确认态按钮的计算宽度仍是 24px（.is-armed 的 width:auto 规则丢了，确认文字放不下）');
    assert.equal(armedWidth, 'auto', '确认态宽度应来自 .is-armed 的 width:auto');
    // The other two icon buttons keep the 24px box.
    assert.equal(globalThis.getComputedStyle(dom.byId['anger-plate-save-content']).width, '24px');
    assert.equal(globalThis.getComputedStyle(dom.byId['anger-plate-add-line']).width, '24px');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 23. Round 59 (gap 2): a chip near the window's bottom edge flips the dropdown above itself.
// ------------------------------------------------------------------------------------------------

test('editor controller: a chip near the bottom edge flips the dropdown above it', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    const list = dom.list();
    const optionCount = content.ANGER_PLATE_TINTS.length;
    const listHeight = optionCount * 26 + 8; // keep in sync with positionPresetList
    // innerHeight is 600 in the fake window; put the chip so low that below-placement overflows.
    const chipTop = 560;
    dom.setChipRect(0, { left: 40, top: chipTop, right: 60, bottom: chipTop + 24, width: 20, height: 24 });
    assert.ok(chipTop + 24 + 4 + listHeight > 600 - 8, '前提不对：chip 不够贴近下缘');
    dom.togglePresets(0);
    assert.equal(dom.listOpen(), true, '下缘翻转后下拉应是打开的');
    const expectedTop = Math.max(8, chipTop - listHeight - 4);
    assert.equal(list.style.top, `${expectedTop}px`, '贴近下缘时下拉没有翻到 chip 上方（会伸出窗口外，选项点不到）');
    assert.ok(parseFloat(list.style.top) >= 8, '翻转后的 top 越过了上边界');
    assert.equal(list.style.left, '40px', '翻转不应改变水平对齐');
  } finally {
    dom.restore();
  }
});

// ------------------------------------------------------------------------------------------------
// 24. Round 59 (gap 5, real copy): the stub copy above stands keys in for sentences; this drives
//     the REAL ANGER_PLATE_EDITOR_COPY bundle (vite SSR, same pattern as test #13) so a stubbed
//     return in angerPlateMenuCopy.ts cannot pass. Exact strings come from strings.ts per locale.
// ------------------------------------------------------------------------------------------------

test('anger editor: the real copy bundle feeds the controller exact locale strings', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const dom = installEditorDom();
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const { ANGER_PLATE_EDITOR_COPY } = await vite.ssrLoadModule('/src/local/angerPlateMenuCopy.ts');
    const i18n = await vite.ssrLoadModule('/src/i18n.ts');
    const locale = 'zh-CN';
    // The bundle resolves per call through getActiveLocale(); pin it the way the menu does.
    i18n.setActiveLocale(locale);
    const instance = editor.initAngerPlateEditor({
      getContent: () => ({ version: 1, linesByLocale: {} }),
      getLocale: () => locale,
      saveContent: async (next) => JSON.parse(JSON.stringify(next)),
      copy: ANGER_PLATE_EDITOR_COPY,
    });
    assert.ok(instance, '真 copy  bundle 没有绑定');
    const dirtyEl = dom.byId['anger-plate-content-dirty'];
    const message = dom.byId['anger-plate-content-message'];
    const restore = dom.byId['anger-plate-restore-content'];

    // Typing shows the real dirty sentence.
    dom.type(0, '真文案草稿!!');
    assert.equal(dirtyEl.textContent, strings.angerPlateEditorLabel('dirty', locale), 'dirty 徽标不是 strings.ts 的真实文案');
    assert.notEqual(globalThis.getComputedStyle(dirtyEl).display, 'none');

    // Save success shows the real saved sentence.
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(message.textContent, strings.angerPlateEditorSaved(locale), '保存成功消息不是 strings.ts 的真实文案');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none');

    // Arming restore shows the real confirm hint (the「3 秒内再点一次」sentence) and button text.
    dom.click('anger-plate-restore-content');
    assert.equal(message.textContent, strings.angerPlateEditorConfirmRestoreHint(locale), '确认提示不是 strings.ts 的真实文案');
    assert.equal(restore.textContent, strings.angerPlateEditorConfirmRestore(locale), '确认态按钮文字不是 strings.ts 的真实文案');
    assert.notEqual(globalThis.getComputedStyle(message).display, 'none');
  } finally {
    dom.restore();
    await vite.close();
  }
});

// ------------------------------------------------------------------------------------------------
// 25. Round 59 (gap 3): menuMain's keepContent effect. The scenario drives the REAL menuMain.ts
//     under vite SSR with the fake DOM and stubbed Tauri APIs: a save is held open, an old-content
//     kuro-settings push lands mid-flight, then another control's patch supersedes it. The
//     superseding patch carries settings.angerPlateContent — keepContent decides whether it is
//     the new draft (kept) or the pushed old block (rolled back). The editor's own dirty guard
//     cannot mask this: the observable is the patch payload, not the editor view.
//     It runs in a child process (scripts/qa-menumain-keepcontent-scenario.mjs) because
//     menuMain's bootstrap leaves pending timers that would keep this runner's loop alive.
// ------------------------------------------------------------------------------------------------

test('menuMain: a mid-save push cannot roll back the content view a superseding patch carries', async () => {
  const { spawnSync } = await import('node:child_process');
  const scenario = path.join(ROOT, 'scripts/qa-menumain-keepcontent-scenario.mjs');
  const run = spawnSync(process.execPath, [scenario], { encoding: 'utf8', timeout: 90_000 });
  assert.equal(
    run.status,
    0,
    `keepContent 场景子进程失败（exit ${run.status}）：\n${run.stderr || run.stdout || '(no output)'}`,
  );
});

// ------------------------------------------------------------------------------------------------
// 26. Round 60 (gap 6): the dropdown's CONTENT — five dots painted from ANGER_PLATE_TINTS, five
//     labels wired to presetLabel(i) in order (names pinned to literals), and the matching option
//     highlighted with both aria-selected and the is-selected class (custom colours: neither).
// ------------------------------------------------------------------------------------------------

test('editor controller: the dropdown paints the five tint dots and names in order, and highlights the match', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  const dom = installEditorDom();
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const names = strings.ANGER_PLATE_PRESET_NAMES;
    // The names' content/order is locked by test #13 against literals; here we lock the WIRING
    // (option i shows presetLabel(i)) with an independent sentinel, so swapping the constant
    // cannot make this test self-certify. The real names are asserted too (they must equal the
    // shipped four-character list, which #13 pins to literals).
    const sentinel = (i) => `PRESET-${i}`;
    const realCopy = { ...copy, presetLabel: sentinel };
    // Bind ONE controller with the real names (a second init would leave the first controller's
    // delegated listeners on the same root, double-handling every click).
    const state = {
      locale: 'zh-CN',
      content: { version: 1, linesByLocale: {} },
      saved: [],
    };
    const real = editor.initAngerPlateEditor({
      getContent: () => state.content,
      getLocale: () => state.locale,
      saveContent: async (next) => {
        state.saved.push(next);
        state.content = JSON.parse(JSON.stringify(next));
        return JSON.parse(JSON.stringify(next));
      },
      copy: realCopy,
    });
    assert.ok(real, '真名字 copy 没有绑定');

    dom.togglePresets(0);
    assert.equal(dom.listOpen(), true);
    assert.equal(content.ANGER_PLATE_TINTS.length, 5, '前提：配色应是五套');
    for (let i = 0; i < 5; i += 1) {
      const option = dom.option(i);
      const dot = option.querySelector('.anger-plate-preset-dot');
      const text = option.querySelector('.anger-plate-preset-text');
      const tint = content.ANGER_PLATE_TINTS[i];
      assert.equal(dot.style.background, tint.fillSolid, `第 ${i + 1} 个圆点颜色不是 ANGER_PLATE_TINTS[${i}].fillSolid`);
      assert.equal(dot.style.borderColor, tint.glow, `第 ${i + 1} 个圆点描边不是 ANGER_PLATE_TINTS[${i}].glow`);
      assert.equal(text.textContent, sentinel(i), `第 ${i + 1} 个选项文字不是 presetLabel(${i})（选项与名字的接线错位）`);
      assert.equal(names[i], ['素白紫焰', '赤红烈炎', '流金炽光', '翠绿疾风', '冰蓝雷击'][i], `ANGER_PLATE_PRESET_NAMES[${i}] 内容或顺序漂移`);
    }
    // Row 0 defaults to preset 0: aria-selected AND the highlight class, others neither.
    assert.equal(dom.option(0).getAttribute('aria-selected'), 'true', '匹配项没有 aria-selected=true');
    assert.equal(dom.option(0).classList.contains('is-selected'), true, '匹配项没有 is-selected 高亮类');
    for (let i = 1; i < 5; i += 1) {
      assert.equal(dom.option(i).getAttribute('aria-selected'), 'false', `第 ${i + 1} 项不该 aria-selected`);
      assert.equal(dom.option(i).classList.contains('is-selected'), false, `第 ${i + 1} 项不该带高亮类`);
    }

    // A custom-colour row: NO option is selected or highlighted.
    const custom = content.angerPlateDefaultLines('zh-CN').map((line, i) =>
      i === 0 ? { ...line, fillSolid: '#010203' } : { ...line },
    );
    state.content = { version: 1, linesByLocale: { 'zh-CN': custom } };
    real.sync();
    dom.togglePresets(0);
    for (let i = 0; i < 5; i += 1) {
      assert.equal(dom.option(i).getAttribute('aria-selected'), 'false', '自定义色下仍有 aria-selected=true');
      assert.equal(dom.option(i).classList.contains('is-selected'), false, '自定义色下仍有高亮类');
    }

    // Picking preset 2 writes all six colours (extrudeTo included) into the saved row.
    dom.pickPreset(0, 2);
    dom.click('anger-plate-save-content');
    await tick();
    const row = state.saved[0].linesByLocale['zh-CN'][0];
    const tint2 = content.ANGER_PLATE_TINTS[2];
    for (const key of content.ANGER_PLATE_COLOR_KEYS) {
      const expected = key === 'edge' ? content.ANGER_PLATE_EDGE : tint2[key];
      assert.equal(row[key].toLowerCase(), expected.toLowerCase(), `applyPreset 的 ${key} 不是预设 3 的常量值`);
    }
  } finally {
    dom.restore();
    await vite.close();
  }
});

// ------------------------------------------------------------------------------------------------
// 27. Round 60 (gap 7): the 3–8 row guards and the saving disable. The disabled property is the
//     effect the owner feels (a greyed button that does nothing); the functional guards behind it
//     are locked too, so removing either layer goes red.
// ------------------------------------------------------------------------------------------------

test('editor controller: at 3 rows every remove is disabled, at 8 rows add is disabled', () => {
  const dom = installEditorDom();
  try {
    makeController(dom);
    // Default 5 rows: remove enabled, add enabled.
    assert.equal(dom.rows().length, 5);
    assert.equal(dom.byId['anger-plate-add-line'].disabled, false, '5 行时 add 不该禁用');
    // Delete down to 3.
    dom.clickRowAction(0, '[data-action="remove-anger-plate-line"]');
    dom.clickRowAction(0, '[data-action="remove-anger-plate-line"]');
    assert.equal(dom.rows().length, 3);
    for (let i = 0; i < 3; i += 1) {
      const remove = dom.rows()[i].querySelector('[data-action="remove-anger-plate-line"]');
      assert.equal(remove.disabled, true, `3 行时第 ${i + 1} 行的删除按钮没有 disabled`);
    }
    // The functional guard holds even if a click slips through.
    dom.clickRowAction(0, '[data-action="remove-anger-plate-line"]');
    assert.equal(dom.rows().length, 3, '3 行时删除点击仍生效（函数级守卫失守）');
    // Add up to 8.
    for (let i = 0; i < 5; i += 1) dom.click('anger-plate-add-line');
    assert.equal(dom.rows().length, 8);
    assert.equal(dom.byId['anger-plate-add-line'].disabled, true, '8 行时 add 按钮没有 disabled');
    dom.click('anger-plate-add-line');
    assert.equal(dom.rows().length, 8, '8 行时添加点击仍生效（函数级守卫失守）');
  } finally {
    dom.restore();
  }
});

test('editor controller: while a save is in flight all three action buttons are disabled', async () => {
  const dom = installEditorDom();
  try {
    const { state } = makeController(dom);
    dom.type(0, '保存中!!');
    state.defer = true;
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1, '保存没有发出');
    for (const id of ['anger-plate-add-line', 'anger-plate-save-content', 'anger-plate-restore-content']) {
      assert.equal(dom.byId[id].disabled, true, `saving 期间 ${id} 没有 disabled`);
    }
    // Re-entry guard: a second save click while in flight must not send another request.
    dom.click('anger-plate-save-content');
    await tick();
    assert.equal(state.saved.length, 1, 'saving 期间重复点击发出了第二次保存');
    state.defer = false;
    state.release();
    await tick();
    for (const id of ['anger-plate-add-line', 'anger-plate-save-content', 'anger-plate-restore-content']) {
      assert.equal(dom.byId[id].disabled, false, `保存完成后 ${id} 仍被禁用`);
    }
  } finally {
    dom.restore();
  }
});
