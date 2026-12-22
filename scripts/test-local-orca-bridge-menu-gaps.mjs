/**
 * T3 补锁：写者那套菜单测试（test-local-orca-bridge-menu.mjs）漏掉的三个可坏点。
 *
 *   node scripts/test-local-orca-bridge-menu-gaps.mjs
 *
 * 1. **单飞**：删掉 `if (inFlight) return inFlight;` 后写者的 8 条全绿（实测）。原因是它的
 *    invoke 替身在第一次调用时同步返回 pending Promise、重叠调用发生在同一个同步段里，
 *    节流阀（lastReadAt 先于 invoke 更新）恰好把第二次调用也挡住了——单飞守卫从未被单独考验。
 *    这里让第一次读取真正挂起、并把时钟推进到节流窗口之外再重叠调用：只有单飞守卫能解释
 *    calls === 1。
 * 2. **显隐是效果**（GOTCHAS E5）：写者的 getComputedStyle 是 `el.hidden ? 'none' : 'block'`
 *    的布尔替身，CSS 规则被删也恒真（它只在 wiring 测试里用正则锁了一条 [hidden] 规则的文本）。
 *    这里从真实的 menu-overrides.css 解析级联算 display，删规则必红。
 * 3. **异常色调**：is-warn / is-error 两个类连同 CSS 配色是 owner 可见的区分（橙=可恢复、
 *    红=错误），写者只断言了文字。这里同时锁类与从真实 CSS 算出的 color。
 *
 * 另补两条源码锁（剥注释、按行首调用形态）：menuMain.ts 的 syncOrcaBridgeMenu( 调用、
 * lib.rs 的命令登记。写者的 wiring 测试已有等价断言但没剥注释——注释掉的调用也能让它绿。
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { stripJsComments } from './strip-js-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `桥状态菜单补锁失守：${what}`;

// ---------------------------------------------------------------- 最小 DOM（同写者脚本的替身形状）

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.textContent = '';
    this.id = '';
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
      remove: (...names) => names.forEach((name) => this._classes.delete(name)),
      contains: (name) => this._classes.has(name),
      toggle: (name, force) => {
        if (force) this._classes.add(name);
        else this._classes.delete(name);
      },
    };
  }
  get parentElement() { return this.parentNode; }
  get className() { return [...this._classes].join(' '); }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get nextSibling() {
    if (!this.parentNode) return null;
    const index = this.parentNode.children.indexOf(this);
    return this.parentNode.children[index + 1] ?? null;
  }
  appendChild(child) {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  insertBefore(child, before) {
    child.remove();
    child.parentNode = this;
    const index = before ? this.children.indexOf(before) : -1;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  addEventListener() {}
  setAttribute(name, value) { this[name] = String(value); }
  walk(out = []) {
    for (const child of this.children) {
      out.push(child);
      child.walk(out);
    }
    return out;
  }
}

const body = new FakeEl('body');
globalThis.HTMLElement = FakeEl;
globalThis.document = {
  body,
  documentElement: new FakeEl('html'),
  createElement: (tag) => new FakeEl(tag),
  getElementById: (id) => [body, ...body.walk()].find((element) => element.id === id) ?? null,
};
globalThis.window = { document: globalThis.document };

// ---------------------------------------------------------------- 真实 CSS 的最小级联（显隐/配色断言用）

/**
 * 解析 menu-overrides.css 里 #orca-bridge-control 作用域的规则。
 * 选择器形态：#orca-bridge-control 后跟零或多个 .class / [hidden] / .class.class。
 * 只收本卡片自己的规则；命中要求 id 与全部类都满足、[hidden] 要求 el.hidden。
 */
function bridgeRules() {
  const css = read('src/local/menu-overrides.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let from = 0;
  for (;;) {
    const open = css.indexOf('{', from);
    if (open === -1) break;
    const close = css.indexOf('}', open);
    if (close === -1) break;
    const selector = css.slice(from, open).trim();
    const decls = css.slice(open + 1, close);
    from = close + 1;
    if (!selector.startsWith('#orca-bridge-control')) continue;
    const rest = selector.slice('#orca-bridge-control'.length).trim();
    const needsHidden = rest.includes('[hidden]');
    const classes = [...rest.replace(/\[hidden\]/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    const props = {};
    for (const decl of decls.split(';')) {
      const colon = decl.indexOf(':');
      if (colon > 0) props[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim();
    }
    rules.push({ classes, needsHidden, props, specificity: 100 + classes.length * 10 + (needsHidden ? 10 : 0), order: rules.length });
  }
  return rules;
}

function computed(el, prop, fallback) {
  const rules = bridgeRules();
  let best = null;
  for (const r of rules) {
    if (r.needsHidden && !el.hidden) continue;
    if (!r.classes.every((c) => el._classes.has(c))) continue;
    if (!(prop in r.props)) continue;
    if (!best || r.specificity > best.specificity || (r.specificity === best.specificity && r.order > best.order)) best = r;
  }
  return best ? best.props[prop] : fallback;
}

// 不模拟 UA 的 [hidden] 兜底：本锁要盯的就是作者 CSS。若有人删掉
// .orca-bridge-message[hidden] 规则、只靠 UA 默认，这里必须红（写者的布尔替身正是这样假绿的）。
globalThis.getComputedStyle = (el) => ({
  display: computed(el, 'display', 'block'),
  color: computed(el, 'color', ''),
  flexWrap: computed(el, 'flex-wrap', ''),
  overflowWrap: computed(el, 'overflow-wrap', ''),
  flex: computed(el, 'flex', ''),
});

// ---------------------------------------------------------------- 加载真实控制器

let row;
let hint;
function resetDom() {
  body.children = [];
  row = new FakeEl('div');
  row.className = 'mcp-copy-row';
  const button = new FakeEl('button');
  button.id = 'btn-copy-orca';
  hint = new FakeEl('span');
  hint.id = 'orca-copy-hint';
  button.appendChild(hint);
  row.appendChild(button);
  body.appendChild(row);
}
resetDom();

const vite = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const i18n = await vite.ssrLoadModule('/src/i18n.ts');
i18n.setActiveLocale('zh-CN');
const { createOrcaBridgeMenu } = await vite.ssrLoadModule('/src/local/orcaBridgeMenu.ts');

function readyStatus(extra = {}) {
  return {
    availability: 'ready',
    embeddedVersion: '0.2.8',
    installedVersion: '0.2.8',
    runningVersion: '0.2.8',
    scope: 'focused',
    focusedWorkspace: 'sockeye',
    focusedWorkspaceId: 'identity:wt2:local:1',
    message: '',
    ...extra,
  };
}

// ---------------------------------------------------------------- 1. 单飞（节流窗口外的重叠读取）

test('an overlapping read past the throttle window still shares the one in-flight command', async () => {
  resetDom();
  let now = 100_000;
  let calls = 0;
  let release;
  const menu = createOrcaBridgeMenu({
    invoke: () => {
      calls += 1;
      return new Promise((resolve) => {
        if (calls === 1) release = () => resolve(readyStatus());
        else resolve(readyStatus());
      });
    },
    now: () => now,
  });
  const first = menu.sync(hint);
  assert.equal(calls, 1);
  // 关键：时钟越过 10 秒节流窗口，第一次读取仍未完成。此时挡住第二次 fork 的只能是单飞守卫。
  now += 20_000;
  const overlapping = menu.sync(hint);
  assert.equal(calls, 1, lost('节流窗口外的重叠 sync 又 fork 了一条命令（单飞守卫没了）'));
  assert.equal(overlapping, first, '重叠的 sync 应返回同一个 in-flight Promise');
  release();
  await Promise.all([first, overlapping]);
  // 读取完成后（时钟已在窗口外）下一次 sync 应真的再读。
  await menu.sync(hint);
  assert.equal(calls, 2, '读取完成后过期状态应重新读取');
});

// ---------------------------------------------------------------- 2. 显隐/色调是效果（真实 CSS 级联）

test('the message hides and shows by real CSS, and warn/error tones are visibly distinct', async () => {
  resetDom();
  const menu = createOrcaBridgeMenu({ invoke: async () => readyStatus(), now: () => 100_000 });
  await menu.sync(hint);
  const message = document.getElementById('orca-bridge-message');
  const state = document.getElementById('orca-bridge-state');
  assert.equal(globalThis.getComputedStyle(message).display, 'none', lost('正常态的错误条应被 CSS 藏起来'));
  const install = document.getElementById('orca-bridge-install');
  assert.equal(globalThis.getComputedStyle(install).display, 'none', lost('已加载时安装按钮必须被真实 CSS 隐藏'));
  const head = document.querySelector?.('.orca-bridge-head') ?? document.getElementById('orca-bridge-control').children[0];
  const title = document.getElementById('orca-bridge-title');
  assert.equal(globalThis.getComputedStyle(head).flexWrap, 'wrap', lost('长标题的头部没有允许换行'));
  assert.equal(globalThis.getComputedStyle(title).overflowWrap, 'anywhere', lost('长标题没有断行兜底'));
  assert.equal(globalThis.getComputedStyle(state).flex, '0 0 auto', lost('状态标记仍会被标题压缩'));
  const normalColor = globalThis.getComputedStyle(state).color;
  assert.ok(normalColor.length > 0, lost('状态徽标没有从 CSS 算出颜色'));

  resetDom();
  const warnMenu = createOrcaBridgeMenu({
    invoke: async () => readyStatus({ availability: 'plugin_unavailable', runningVersion: null, scope: null, focusedWorkspace: null, focusedWorkspaceId: null, message: 'plugin_unavailable' }),
    now: () => 100_000,
  });
  await warnMenu.sync(hint);
  const warnMessage = document.getElementById('orca-bridge-message');
  const warnState = document.getElementById('orca-bridge-state');
  assert.equal(globalThis.getComputedStyle(warnMessage).display, 'block', lost('异常态错误条没显示（[hidden] 规则或 hidden 赋值坏了）'));
  assert.equal(warnState.classList.contains('is-warn'), true);
  assert.equal(warnState.classList.contains('is-error'), false);
  const warnColor = globalThis.getComputedStyle(warnState).color;
  assert.equal(warnColor, '#f3bf62', lost('is-warn 的 CSS 配色丢了'));
  assert.notEqual(warnColor, normalColor);

  resetDom();
  const errMenu = createOrcaBridgeMenu({
    invoke: async () => { throw new Error('boom'); },
    now: () => 100_000,
  });
  await errMenu.sync(hint);
  const errState = document.getElementById('orca-bridge-state');
  assert.equal(errState.classList.contains('is-error'), true);
  assert.equal(errState.classList.contains('is-warn'), false);
  const errColor = globalThis.getComputedStyle(errState).color;
  assert.equal(errColor, '#ffaaa5', lost('is-error 的 CSS 配色丢了'));
  assert.notEqual(errColor, warnColor, '警告与错误必须肉眼可分');
});

// ---------------------------------------------------------------- 3. 源码锁（剥注释、行首调用形态）

test('the menu call site and the Rust command registration survive as code, not comments', () => {
  const menuMain = stripJsComments(read('src/menuMain.ts'));
  assert.match(
    menuMain,
    /^\s*syncOrcaBridgeMenu\(orcaHint\);/m,
    lost('menuMain.ts 不再调用 syncOrcaBridgeMenu（或只剩注释）'),
  );
  const lib = stripJsComments(read('src-tauri/src/lib.rs'));
  assert.match(
    lib,
    /^\s*local::orca_bridge::local_orca_bridge_status,/m,
    lost('lib.rs 的 invoke_handler 不再登记 local_orca_bridge_status（或只剩注释）'),
  );
  assert.match(
    lib,
    /^\s*local::orca_bridge::local_orca_bridge_set_scope,/m,
    lost('lib.rs 的 invoke_handler 不再登记 local_orca_bridge_set_scope（或只剩注释）'),
  );
  assert.match(
    lib,
    /^\s*local::orca_bridge::local_orca_bridge_install,/m,
    lost('lib.rs 的 invoke_handler 不再登记 local_orca_bridge_install（或只剩注释）'),
  );
});