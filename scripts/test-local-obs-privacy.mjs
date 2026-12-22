/**
 * 锁住 OBS 浏览器源的隐私行为：猫开隐私模式时气泡堆必须隐藏、且不出提示音。
 *
 *   node scripts/test-local-obs-privacy.mjs
 *
 * 调用链（每一环都可能被 merge 无声丢掉，所以两端都锁）：
 *   obs.rs set_privacy_active → broadcast_raw("privacy") → obsMain.ts 的 privacy 监听
 *   → AgentCompanionController.setPrivacyMode；agentEvent 监听 → handleEvent。
 * 源码断言先剥注释（strip-js-comments.mjs），注释里的同一串字不算门禁（GOTCHAS E2）。
 * 行为断言用 vite.ssrLoadModule 真的渲染 AgentCompanionController（同
 * test-local-bubble-features.mjs 的最小 document 替身），提示音用实例上的计数替身。
 * 显隐断言效果而不是类名（GOTCHAS E5）：obs.html 内联样式里的
 * `.agent-bubble-stack.hidden { display: none }` 与 `.hidden { display: none !important }`
 * 被解析成一个最小级联，getComputedStyle 由它算出 display；有 dist 时再对构建产物
 * 断言同一组规则仍在，没有 dist 就显式跳过并打印原因，不假装通过。
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { stripJsComments } from './strip-js-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `OBS 隐私定制丢了：${what}`;

// ---------------------------------------------------------------- 最小 document 替身（同 bubble-features）

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.title = '';
    this.textContent = '';
    this.style = { setProperty() {}, display: '' };
    this.offsetHeight = 0;
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((n) => this._classes.add(n)),
      remove: (...names) => names.forEach((n) => this._classes.delete(n)),
      contains: (name) => this._classes.has(name),
    };
  }
  get className() {
    return [...this._classes].join(' ');
  }
  set className(value) {
    this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  appendChild(child) {
    if (child.parentNode) {
      child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    }
    this.parentNode = null;
  }
  _walk(out = []) {
    for (const child of this.children) {
      out.push(child);
      child._walk(out);
    }
    return out;
  }
  querySelectorAll(selector) {
    const cls = selector.replace(/^\./, '');
    return this._walk().filter((el) => el._classes.has(cls));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const nativeSetTimeout = globalThis.setTimeout;
globalThis.window = {
  setTimeout: (fn, ms) => {
    const handle = nativeSetTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.document = { createElement: (tag) => new FakeEl(tag) };

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { AgentCompanionController } = await vite.ssrLoadModule('/src/agentCompanion.ts');

/** allowSound 开着，这样「暂停期间不响」只能由 privacyPaused 守卫解释，不是被开关挡住。 */
function makeController() {
  const host = new FakeEl('div');
  host.classList.add('agent-bubble-stack');
  const controller = new AgentCompanionController({
    bubbleEl: host,
    getTarget: () => null,
    is3DTarget: () => false,
    allowSound: () => true,
    isTypingBlocked: () => false,
    onLayoutChange: () => {},
  });
  const sounds = [];
  controller.playNoticeThrottled = (kind) => sounds.push(kind);
  return { host, controller, sounds };
}

let seqTs = 1_700_000_000_000;
function send(controller, key, status, extra = {}) {
  seqTs += 1000;
  controller.handleEvent({
    kind: 'status',
    status,
    session: key,
    source: 'Orca · sockeye',
    autoType: false,
    ttlMs: 180_000,
    ts: seqTs,
    ...extra,
  });
  controller.flushBubbleRender();
}

// ---------------------------------------------------------------- 1. 调用链还在（剥注释、按调用形态匹配）

/** Rust 注释与 JS 相同（// 与 /* … *\/），共用剥法。 */
function fnBody(code, headerRe) {
  const m = headerRe.exec(code);
  assert.ok(m, lost(`找不到函数头 ${headerRe}`));
  const start = code.indexOf('{', m.index);
  assert.ok(start >= 0, lost(`${headerRe} 后没有函数体`));
  let depth = 1;
  let i = start + 1;
  while (i < code.length && depth > 0) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') depth -= 1;
    i += 1;
  }
  return code.slice(start + 1, i - 1);
}

test('the privacy broadcast chain survives from Rust flag to OBS companion', () => {
  const obsRs = stripJsComments(read('src-tauri/src/obs.rs'));
  const privacyFn = fnBody(obsRs, /pub fn set_privacy_active\(active: bool\)/);
  assert.match(
    privacyFn,
    /^\s*broadcast_raw\("privacy",/m,
    lost('obs.rs 的 set_privacy_active 不再向 OBS 广播 privacy'),
  );

  const lib = stripJsComments(read('src-tauri/src/lib.rs'));
  const listenAt = lib.search(/handle\.listen\("kuro-privacy",/);
  assert.ok(listenAt >= 0, lost('lib.rs 没有 handle.listen("kuro-privacy")'));
  // 同一个回调里必须真的调到 obs::set_privacy_active：截到下一个 handle.listen 为止。
  const nextListen = lib.indexOf('handle.listen(', listenAt + 1);
  const callback = lib.slice(listenAt, nextListen === -1 ? undefined : nextListen);
  assert.match(
    callback,
    /^\s*obs::set_privacy_active\(active\);/m,
    lost('kuro-privacy 回调不再调用 obs::set_privacy_active'),
  );

  const obsMain = stripJsComments(read('src/obsMain.ts'));
  const privacyAt = obsMain.search(/es\.addEventListener\('privacy',/);
  assert.ok(privacyAt >= 0, lost('obsMain.ts 没有 privacy SSE 监听'));
  const privacyCb = obsMain.slice(privacyAt, obsMain.indexOf('es.addEventListener(', privacyAt + 1));
  assert.match(
    privacyCb,
    /^\s*obsAgentCompanion\.setPrivacyMode\(active\);/m,
    lost('privacy 监听不再把状态交给 obsAgentCompanion.setPrivacyMode'),
  );
  const agentAt = obsMain.search(/es\.addEventListener\('agentEvent',/);
  assert.ok(agentAt >= 0, lost('obsMain.ts 没有 agentEvent SSE 监听'));
  const agentCb = obsMain.slice(agentAt, obsMain.indexOf('es.addEventListener(', agentAt + 1));
  assert.match(
    agentCb,
    /^\s*obsAgentCompanion\.handleEvent\(payload\);/m,
    lost('agentEvent 监听不再交给 obsAgentCompanion.handleEvent'),
  );
});

// ---------------------------------------------------------------- 2. 行为：暂停后不出气泡、不出声

test('privacy pause hides the stack, mutes new events, and resumes only when bubbles remain', () => {
  const { host, controller, sounds } = makeController();
  send(controller, 'term_obs_a', 'waiting', { text: '等你确认操作' });
  assert.equal(host.classList.contains('hidden'), false, '隐私关闭时气泡堆应显示');

  controller.setPrivacyMode(true);
  assert.equal(host.classList.contains('hidden'), true, '暂停应立即隐藏气泡堆');

  sounds.length = 0;
  send(controller, 'term_obs_b', 'waiting', { text: '等你确认操作' });
  assert.equal(host.classList.contains('hidden'), true, '暂停期间新事件不得把气泡堆亮出来');
  assert.equal(sounds.length, 0, '暂停期间不得播放提示音（waiting 的 privacyPaused 守卫）');

  controller.setPrivacyMode(false);
  assert.equal(host.classList.contains('hidden'), false, '还有气泡时恢复应重新显示');

  // 气泡全部退场后再暂停/恢复：恢复不得把空堆亮出来。
  send(controller, 'term_obs_a', 'idle');
  send(controller, 'term_obs_b', 'idle');
  controller.flushBubbleRender();
  assert.equal(host.classList.contains('hidden'), true, '没有气泡时堆本来就应隐藏');
  controller.setPrivacyMode(true);
  controller.setPrivacyMode(false);
  assert.equal(host.classList.contains('hidden'), true, '一个气泡都没有时解除暂停，堆保持隐藏');
  controller.dispose();
});

// ---------------------------------------------------------------- 3. 显隐是效果：obs.html 的规则真的算出 display:none

/**
 * 从一份 HTML 的内联 <style> 里解析出「类选择器 → display」的最小级联。
 * 只收纯类选择器（.a / .a.b），@media 内的规则跳过（obs.html 的 media 只调字号/间距，
 * 若将来有人在 media 里改 display，这里会漏 —— 到时必须升级解析，不许放宽断言）。
 */
function displayRules(html) {
  const rules = [];
  for (const style of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    const css = style[1].replace(/\/\*[\s\S]*?\*\//g, '');
    // 去掉 @media 块（花括号配平）
    let flat = '';
    let i = 0;
    while (i < css.length) {
      const at = css.indexOf('@media', i);
      if (at === -1) {
        flat += css.slice(i);
        break;
      }
      flat += css.slice(i, at);
      let depth = 0;
      let j = css.indexOf('{', at);
      do {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') depth -= 1;
        j += 1;
      } while (j < css.length && depth > 0);
      i = j;
    }
    let from = 0;
    for (;;) {
      const open = flat.indexOf('{', from);
      if (open === -1) break;
      const close = flat.indexOf('}', open);
      if (close === -1) break;
      const selector = flat.slice(from, open).trim();
      const body = flat.slice(open + 1, close);
      from = close + 1;
      const decl = body.match(/(?:^|;)\s*display\s*:\s*([^;!]+)(!important)?/);
      if (!decl) continue;
      if (!/^(\.[\w-]+)+$/.test(selector)) continue; // 只收纯类组合
      const classes = selector.split('.').filter(Boolean);
      rules.push({
        classes,
        display: decl[1].trim(),
        important: Boolean(decl[2]),
        specificity: classes.length,
        order: rules.length,
      });
    }
  }
  return rules;
}

/** 最小级联：!important 优先，其次选择器类数，最后源顺序。只回答 display。 */
function computedDisplay(rules, el) {
  let best = null;
  for (const r of rules) {
    if (!r.classes.every((c) => el._classes.has(c))) continue;
    if (
      !best ||
      (r.important && !best.important) ||
      (r.important === best.important &&
        (r.specificity > best.specificity ||
          (r.specificity === best.specificity && r.order > best.order)))
    ) {
      best = r;
    }
  }
  return best ? best.display : 'block';
}

const sourceRules = displayRules(read('obs.html'));
globalThis.getComputedStyle = (el) => ({ display: computedDisplay(sourceRules, el) });

test('the obs stylesheet really hides the stack: computed display, not just the class', () => {
  assert.ok(
    sourceRules.some((r) => r.classes.join('.') === 'agent-bubble-stack.hidden' && r.display === 'none'),
    lost('obs.html 内联样式里没有 .agent-bubble-stack.hidden { display: none }'),
  );
  const { host, controller } = makeController();
  send(controller, 'term_vis', 'waiting', { text: '等你确认操作' });
  assert.equal(globalThis.getComputedStyle(host).display, 'flex', '显示中的堆应算出 display:flex');
  controller.setPrivacyMode(true);
  assert.equal(
    globalThis.getComputedStyle(host).display,
    'none',
    lost('hidden 类加上了但 obs.html 的规则没让它 display:none（第 54 轮的坑）'),
  );
  controller.setPrivacyMode(false);
  assert.equal(globalThis.getComputedStyle(host).display, 'flex', '恢复后应重新算出 display:flex');
  controller.dispose();
});

test('the built obs page still ships the hiding rules', (t) => {
  const distObs = path.join(ROOT, 'dist', 'obs.html');
  if (!existsSync(distObs)) {
    const reason = 'dist/obs.html 不在（没跑过 npm run build）——构建产物级 hidden 规则检查跳过；先构建再跑本条才会真正检查';
    console.log(`# skip: ${reason}`);
    t.skip(reason);
    return;
  }
  const built = displayRules(readFileSync(distObs, 'utf8'));
  assert.ok(
    built.some((r) => r.classes.join('.') === 'agent-bubble-stack.hidden' && r.display === 'none'),
    lost('dist/obs.html 里没有 .agent-bubble-stack.hidden { display: none }'),
  );
  assert.ok(
    built.some((r) => r.classes.join('.') === 'hidden' && r.display === 'none' && r.important),
    lost('dist/obs.html 里没有 .hidden { display: none !important }'),
  );
});