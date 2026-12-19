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

/**
 * Round 59 (gap 3) scenario: menuMain's keepContent effect, driven through the REAL menuMain.ts
 * under vite SSR with the fake DOM and stubbed Tauri APIs. Runs as a CHILD PROCESS of
 * test-local-anger-plate-editor-dom.mjs (test 28) because menuMain's bootstrap leaves pending
 * timers/promises that would keep the parent runner's event loop alive. Exit 0 = all assertions
 * passed; exit 1 = an assertion failed (message on stderr). The fake-DOM helpers below are the
 * same ones the parent suite uses (extracted verbatim; keep in sync when the harness changes).
 */
import assert from 'node:assert/strict';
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
    removeAttribute(name) { delete this.attributes[name]; },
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


// --- scenario body (extracted from the parent test) ---
  // menuMain's bootstrap leaves pending timers/promises (skill refresh, locale loaders) that keep
  // the event loop alive; this test owns its exit. All assertions run before the exit below.
  const { createServer } = await import('vite');
  const dom = installEditorDom();
  const doc = globalThis.document;
  // Reparent the editor under a context-menu element seeded BEFORE menuMain loads, so the
  // module-level menuEl (click delegation) is the same object the editor tree lives under.
  const menuEl = makeEl('div');
  menuEl.attributes.id = 'context-menu';
  const block = doc.body.children.find((c) => c.attributes.id === 'anger-plate-block');
  doc.body.replaceChildren(menuEl);
  menuEl.appendChild(block);
  const origById = doc.getElementById;
  const vivified = new Map([['context-menu', menuEl]]);
  const enhance = (e) => {
    if (e.style && !e.style.setProperty) e.style.setProperty = () => {};
    if (!e.scrollIntoView) e.scrollIntoView = () => {};
    return e;
  };
  doc.getElementById = (id) => {
    const hit = origById(id);
    if (hit) return enhance(hit);
    if (!vivified.has(id)) {
      const e = makeEl('div');
      e.attributes.id = id;
      vivified.set(id, enhance(e));
    }
    return vivified.get(id);
  };
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.createElement = (t) => enhance(makeEl(t));
  globalThis.window.localStorage = { getItem: () => null, setItem() {} };
  globalThis.window.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.window.location = { search: '' };
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN', languages: ['zh-CN'], platform: 'MacIntel', userAgent: 'node' },
    configurable: true,
  });
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = clearTimeout;

  const invokes = [];
  const listeners = {};
  const state = { hook: null, settings: { language: 'zh-CN', angerPlateEnabled: true, angerPlateContent: { version: 1, linesByLocale: {} } } };
  globalThis.__qaInvokes = invokes;
  globalThis.__qaListeners = listeners;
  globalThis.__qaState = state;

  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
    ssr: { noExternal: ['@tauri-apps/api'] },
    plugins: [{
      name: 'qa-stub-tauri',
      enforce: 'pre',
      resolveId(id) {
        if (id === '@tauri-apps/api/core' || id === '@tauri-apps/api/event') return '\0' + id;
        return null;
      },
      load(id) {
        if (id === '\0@tauri-apps/api/core') {
          return `export const invoke = async (cmd, args) => {
            globalThis.__qaInvokes.push({ cmd, args });
            const st = globalThis.__qaState;
            if (cmd === 'update_settings') return st.hook ? st.hook(args) : args.patch;
            if (cmd === 'get_settings') return st.settings;
            if (cmd === 'get_cats') return [];
            if (cmd === 'get_app_version') return '5.2.4';
            if (cmd === 'get_resolved_locale') return 'zh-CN';
            if (cmd === 'get_admin_status') return { supported: false, elevated: false };
            if (cmd === 'get_pet_runtime_status') return { visible: true, pausedGuard: false };
            if (cmd === 'get_display_selector_state') return { supported: false, selectedId: null, displays: [] };
            return null;
          };`;
        }
        if (id === '\0@tauri-apps/api/event') {
          return `export const listen = async (name, fn) => { (globalThis.__qaListeners[name] ??= []).push(fn); return () => {}; }; export const emit = async () => {};`;
        }
        return null;
      },
    }],
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const mkRows = (first) => Array.from({ length: 5 }, (_, i) => ({
    text: i === 0 ? first : `旧推送句${i + 1}!!`,
    fillSolid: '#FFFFFF', edge: '#D946EF', hardEdge: '#7C3AED',
    glow: '#D946EF', extrudeFrom: '#7C3AED', extrudeTo: '#4C1D95',
  }));
  try {
    await vite.ssrLoadModule('/src/menuMain.ts');
    // bootstrap() is void-called; give its locale import and initReady time to settle.
    await wait(500);
    const lines = doc.getElementById('anger-plate-lines');
    assert.equal(lines.children.length, 5, 'menuMain 没有把编辑器渲染出 5 行');
    const rowInput = () => lines.children[0].querySelector('[data-anger-plate-field="text"]');
    const push = (payload) => { for (const fn of listeners['kuro-settings'] ?? []) fn({ payload }); };
    assert.ok((listeners['kuro-settings'] ?? []).length >= 1, 'kuro-settings 监听没有注册');

    // Hold update_settings open; type a new draft and save it.
    let release;
    let lastPatch;
    state.hook = async (args) => {
      lastPatch = args.patch;
      await new Promise((r) => { release = r; });
      return args.patch;
    };
    const inp = rowInput();
    inp.value = '在途新内容!!';
    inp.fire('input');
    await tick();
    doc.getElementById('anger-plate-save-content').fire('click');
    await tick(); await tick();
    assert.equal(lastPatch?.angerPlateContent?.linesByLocale?.['zh-CN']?.[0]?.text, '在途新内容!!', '保存没有把新草稿写进 patch');

    // An old-content push lands mid-flight (the pet window may still carry the previous block).
    push({ ...lastPatch, angerPlateContent: { version: 1, linesByLocale: { 'zh-CN': mkRows('旧推送!!') } } });
    await tick();
    assert.equal(rowInput().value, '在途新内容!!', '在途推送把编辑器视图盖回旧内容');

    // Supersede the held save with another control's patch (the anger-plate toggle). Its payload
    // carries settings.angerPlateContent — the keepContent observable.
    const sw = makeEl('button');
    sw.attributes.id = 'sw-anger-plate';
    sw.dataset.action = 'toggle-anger-plate';
    menuEl.appendChild(sw);
    let supersedePatch;
    state.hook = async (args) => { supersedePatch = args.patch; return args.patch; };
    sw.fire('click');
    for (let i = 0; i < 50 && !supersedePatch; i += 1) await wait(100);
    assert.ok(supersedePatch, 'supersede patch 没有发出（initReady 未就绪？）');
    assert.equal(
      supersedePatch.angerPlateContent?.linesByLocale?.['zh-CN']?.[0]?.text,
      '在途新内容!!',
      '保存期间的推送把已保存内容回滚了：supersede patch 带的是旧推送而不是新草稿（keepContent 失守）',
    );
    // The superseding patch still follows the push for every OTHER field.
    assert.equal(supersedePatch.angerPlateEnabled, false, '推送的非 content 字段没有生效（keepContent 只保 content）');

    release();
    await tick(); await tick();
    assert.equal(rowInput().value, '在途新内容!!', '保存完成后视图不是新内容');
    await vite.close();
    delete globalThis.__qaInvokes;
    delete globalThis.__qaListeners;
    delete globalThis.__qaState;
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
    else delete globalThis.navigator;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
    dom.restore();
    process.exit(0);
  } catch (err) {
    await vite.close().catch(() => {});
    dom.restore();
    console.error(err);
    process.exit(1);
  }

