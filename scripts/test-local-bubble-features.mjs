/**
 * Locks the five bubble features this fork adds on top of upstream's agent pills.
 *
 *   node scripts/test-local-bubble-features.mjs
 *
 * Each feature has a home of its own — `src/localBubblePolicy.ts` for the rules,
 * `src/localBubbleUi.ts` for the DOM, `src-tauri/src/local_*.rs` for the native half — and only a
 * one-line call site inside the upstream hot files. The tests below lock BOTH halves: the rule
 * itself (pure functions, loaded straight from the `.ts` sources) and the call site (read as text,
 * because a merge can drop a line without breaking a type).
 *
 * See LOCAL_FORK.md for the merge table this mirrors.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import {
  PHASE_CLOCK_MAX_GAP_MS,
  PHASE_CLOCK_MAX_SESSIONS,
  PhaseClock,
  SUB_AGENT_HINT,
  SUB_AGENT_NEEDS_YOU_HINT,
  bubbleText,
  hasRunningStatus,
  phaseHint,
  phaseHintText,
  wantsElapsedLabel,
} from '../src/localBubblePolicy.ts';
import {
  bubbleTooltipText,
  jumpTargetOf,
  stackHitRect,
} from '../src/localBubbleUi.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `本地气泡定制丢了：${what}`;

/*
 * `AgentCompanionController` touches the DOM only through `document.createElement` and the bubble
 * host, so a small shim drives the real render path under Node (same arrangement as
 * `scripts/test-orca-bubble-priority.mjs`). Proving the call site renders is worth more than
 * proving the pure rule in isolation: a merge that drops the call site leaves the rule intact.
 */
class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.title = '';
    this.textContent = '';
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
globalThis.document = { createElement: (tag) => new FakeEl(tag) };

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { AgentCompanionController } = await vite.ssrLoadModule('/src/agentCompanion.ts');

function makeController() {
  const host = new FakeEl('div');
  host.classList.add('agent-bubble-host');
  const controller = new AgentCompanionController({
    bubbleEl: host,
    getTarget: () => null,
    is3DTarget: () => false,
    allowSound: () => false,
    isTypingBlocked: () => false,
    onLayoutChange: () => {},
  });
  return { host, controller };
}

function send(controller, key, status, extra = {}) {
  controller.handleEvent({
    kind: 'status',
    status,
    session: key,
    source: 'Orca · sockeye',
    autoType: false,
    ttlMs: 180_000,
    ts: Date.now(),
    ...extra,
  });
  controller.flushBubbleRender();
}

/** Visible pill texts, in on-screen order. */
function visible(host) {
  return host.children
    .filter((el) => !el.classList.contains('leaving'))
    .map((el) => el.querySelector('.agent-bubble-text')?.textContent ?? '');
}

// ---------------------------------------------------------------- 1. hover + click

test('a clipped pill explains itself in full on hover', () => {
  // The pill is one 8.5px nowrap line, so the tooltip is the only place the whole sentence fits.
  assert.equal(
    bubbleTooltipText({ label: 'sockeye', text: 'Bash 中… · 2m' }),
    'sockeye · Bash 中… · 2m',
  );
  assert.equal(bubbleTooltipText({ label: '', text: 'Bash 中…' }), 'Bash 中…');
  assert.equal(bubbleTooltipText({ label: 'sockeye', text: '' }), 'sockeye');
  // A merged group says how many sessions it stands for, and the cost pill keeps its own line.
  assert.equal(
    bubbleTooltipText({ label: 'sockeye', text: 'Bash 中…', meta: '¥0.0012 · 缓存 83%', count: 3 }),
    'sockeye · Bash 中…\n共 3 个会话\n¥0.0012 · 缓存 83%',
  );
  // The label is not repeated when the text already starts with it (upstream groups do that).
  assert.equal(bubbleTooltipText({ label: 'sockeye', text: 'sockeye · 写代码中' }), 'sockeye · 写代码中');
  assert.equal(bubbleTooltipText({}), '', 'an empty pill has an empty tooltip');
});

test('a pill names the session a click should raise', () => {
  assert.deepEqual(
    jumpTargetOf({ jumpKey: 'term_abc', tip: 'sockeye · Bash 中…' }),
    { sessionKey: 'term_abc', tip: 'sockeye · Bash 中…' },
  );
  assert.deepEqual(jumpTargetOf({ jumpKey: '  term_x  ' }), { sessionKey: 'term_x', tip: '' });
  assert.equal(jumpTargetOf({ jumpKey: '' }), null, 'a pill with no handle is not clickable');
  assert.equal(jumpTargetOf({}), null);
  assert.equal(jumpTargetOf(null), null);
});

test('the reported hit box is normalized to the pet stage', () => {
  const stage = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 400, height: 300 }) };
  const host = { getBoundingClientRect: () => ({ left: 200, top: 200, width: 200, height: 60 }) };
  assert.deepEqual(stackHitRect(host, stage), [0.25, 0, 0.5, 0.2]);
  // No stage element (OBS source, early boot): fall back to the viewport frame.
  assert.deepEqual(stackHitRect(host, null), [200, 200, 200, 60]);
  // A hidden stack measures zero and must claim nothing at all.
  const hidden = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
  assert.equal(stackHitRect(hidden, stage), null);
  assert.equal(stackHitRect(null, stage), null);
});

test('the pill, not the stack, takes the mouse back from click-through', () => {
  const css = read('src/local-overrides.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(
    css,
    /\.agent-bubble\s*\{[^}]*pointer-events:\s*auto/,
    lost('local-overrides.css 没有为 .agent-bubble 恢复 pointer-events: auto'),
  );
  // Upstream keeps the stack itself transparent to clicks: the gaps must stay click-through.
  const pet = read('src/pet.css');
  assert.match(
    pet,
    /\.agent-bubble-stack\s*\{[^}]*pointer-events:\s*none/,
    lost('上游 .agent-bubble-stack 的 pointer-events: none 被动过了（猫的点击穿透会坏）'),
  );

  // The native hit test may only stop being click-through over the reported box.
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /^mod local_bubble_hit;$/m, lost('lib.rs 里没有 mod local_bubble_hit'));
  assert.match(
    lib,
    /local_bubble_hit::cursor_over\(rx, ry\)/,
    lost('lib.rs 的穿透判定不再问 local_bubble_hit'),
  );
  assert.match(lib, /local_bubble_hit::set_bubble_hit_rect/, lost('lib.rs 没注册 set_bubble_hit_rect'));
  assert.match(lib, /^mod local_orca_jump;$/m, lost('lib.rs 里没有 mod local_orca_jump'));
  assert.match(lib, /local_orca_jump::local_orca_jump/, lost('lib.rs 没注册 local_orca_jump'));

  // Wiring: delegated once on the stack, never per pill.
  const main = read('src/main.ts');
  assert.match(main, /attachBubbleStack\(agentBubbleEl\)/, lost('main.ts 没有挂上气泡的悬停/点击'));
  assert.match(main, /reportBubbleHitRect\(agentBubbleEl\)/, lost('main.ts 不再上报气泡堆的命中框'));
  const ui = read('src/localBubbleUi.ts');
  assert.match(ui, /addEventListener\('click'/, lost('localBubbleUi.ts 没有点击处理'));
  assert.match(ui, /closest\?\.\('\.agent-bubble'\)/, lost('localBubbleUi.ts 不是委托式的点击处理'));

  // The render loop only stamps the two attributes the UI needs.
  const companion = read('src/agentCompanion.ts');
  assert.match(companion, /el\.dataset\.jumpKey = g\.sessionKey/, lost('气泡不再带跳转用的会话 key'));
  assert.match(companion, /el\.title = tip/, lost('气泡不再设置悬停全文（title）'));
});

// ---------------------------------------------------------------- 2. how long this turn has run

test('only a busy turn says how long it has been running', () => {
  // `done`/`error` are moments, and a pinned `waiting` already asks for a person: an age there
  // reads as nagging instead of information.
  assert.equal(wantsElapsedLabel('working'), true);
  assert.equal(wantsElapsedLabel('thinking'), true);
  assert.equal(wantsElapsedLabel('done'), false);
  assert.equal(wantsElapsedLabel('error'), false);
  assert.equal(wantsElapsedLabel('waiting'), false);
  assert.equal(wantsElapsedLabel('blocked'), false);
  assert.equal(wantsElapsedLabel('idle'), false);
  assert.equal(wantsElapsedLabel(''), false);
  assert.equal(wantsElapsedLabel(undefined), false);
  assert.equal(hasRunningStatus([{ status: 'done' }, { status: 'working' }]), true);
  assert.equal(hasRunningStatus([{ status: 'done' }]), false);
  assert.equal(hasRunningStatus([]), false);
});

test('the age is appended to a long turn and to nothing else', () => {
  const started = 1_000_000;
  assert.equal(bubbleText('Bash 中…', 'working', started, started + 125_000), 'Bash 中… · 2m');
  assert.equal(bubbleText('Bash 中…', 'working', started, started + 45_000), 'Bash 中…');
  assert.equal(bubbleText('任务完成！', 'done', started, started + 125_000), '任务完成！');
  assert.equal(bubbleText('任务出错了', 'error', started, started + 125_000), '任务出错了');
  assert.equal(bubbleText('等你确认操作', 'waiting', started, started + 600_000), '等你确认操作');
  assert.equal(bubbleText('Bash 中…', 'working', 0, started), 'Bash 中…', 'no clock, no age');
});

test('the clock times the turn, not the event that just arrived', () => {
  const clock = new PhaseClock();
  const t0 = 5_000_000;
  assert.equal(clock.enter('term_a', 'working', t0), t0);
  // Orca re-reports `working` about once a second; each report must not restart the age.
  assert.equal(clock.enter('term_a', 'working', t0 + 1_000), t0);
  assert.equal(clock.startedAt('term_a'), t0);
  // A real transition starts a new clock.
  assert.equal(clock.enter('term_a', 'thinking', t0 + 2_000), t0 + 2_000);
  assert.equal(clock.startedAt('term_a'), t0 + 2_000);
  // Silence longer than the gap means this is a different turn, not a long one.
  assert.equal(
    clock.enter('term_a', 'thinking', t0 + 2_000 + PHASE_CLOCK_MAX_GAP_MS + 1),
    t0 + 2_000 + PHASE_CLOCK_MAX_GAP_MS + 1,
  );
  assert.equal(clock.startedAt('term_nothing'), 0, 'an untracked session has no start');
  // The map stays bounded on a machine that has seen a lot of agents.
  for (let i = 0; i < PHASE_CLOCK_MAX_SESSIONS + 20; i++) clock.enter(`pane-${i}`, 'working', t0);
  assert.ok(
    clock.tracked <= PHASE_CLOCK_MAX_SESSIONS,
    `the clock must stay bounded, tracked ${clock.tracked}`,
  );
});

test('a two-minute turn shows its age on the pill', () => {
  const realNow = Date.now;
  let fake = 1_700_000_000_000;
  Date.now = () => fake;
  try {
    const { host, controller } = makeController();
    send(controller, 'term_long', 'working', { text: 'Bash 中…' });
    assert.ok(
      visible(host)[0].includes('Bash 中…'),
      `the pill renders the tool line: ${JSON.stringify(visible(host))}`,
    );
    assert.ok(!visible(host)[0].includes('· 2m'), 'no age under a minute');
    fake += 125_000;
    // A re-report of the same state keeps the clock, and the age shows up in the pill text.
    send(controller, 'term_long', 'working', { text: 'Bash 中…' });
    assert.ok(
      visible(host)[0].includes('· 2m'),
      `the finished tool line carries the age: ${JSON.stringify(visible(host))}`,
    );
    // A finished turn is a snapshot, so its age goes away.
    send(controller, 'term_long', 'done', { text: '任务完成！' });
    assert.match(visible(host)[0], /任务完成！$/, `no age on done: ${visible(host)[0]}`);
    controller.dispose();
  } finally {
    Date.now = realNow;
  }
});

test('the age refresh lives in the policy module, not in the render loop', () => {
  const companion = read('src/agentCompanion.ts');
  assert.match(companion, /this\.phaseClock\.enter\(key, status, Date\.now\(\)\)/, lost('不再记录状态开始时间'));
  assert.match(companion, /bubbleText\(g\.text, g\.tone, g\.startedAt, Date\.now\(\)\)/, lost('气泡不再显示耗时'));
  assert.match(companion, /createPhaseTicker\(/, lost('每秒刷新耗时的 ticker 不见了'));
  assert.match(
    companion,
    /hasRunningStatus\(this\.bubbles\.values\(\)\)/,
    lost('ticker 不再只在有长任务时才刷新'),
  );
});

// ---------------------------------------------------------------- 3. main agent vs sub-agent

test('a pane that handed its work to a sub-agent says so', () => {
  // Orca's top-level state counts the sub-agents' work, so `working` + a waiting main agent means
  // the main agent is parked: that disagreement is the whole signal.
  assert.equal(phaseHint('working', 'waiting'), SUB_AGENT_HINT);
  assert.equal(phaseHint('thinking', 'blocked'), SUB_AGENT_HINT);
  // The mirror case: the pane wants a person while the main agent is still running.
  assert.equal(phaseHint('waiting', 'working'), SUB_AGENT_NEEDS_YOU_HINT);
  assert.equal(phaseHint('blocked', 'thinking'), SUB_AGENT_NEEDS_YOU_HINT);

  // Agreement, absence and unrelated pairs all leave the ordinary sentence alone.
  assert.equal(phaseHint('working', 'working'), '');
  assert.equal(phaseHint('waiting', 'waiting'), '');
  assert.equal(phaseHint('done', 'done'), '');
  assert.equal(phaseHint('working', undefined), '');
  assert.equal(phaseHint(undefined, 'waiting'), '');
  assert.equal(phaseHint('working', ''), '');
  assert.equal(phaseHint('done', 'working'), '');
  assert.equal(phaseHint('working', 'done'), '');

  // Case and padding come from two different producers, so neither may matter.
  assert.equal(phaseHint(' Working ', 'WAITING'), SUB_AGENT_HINT);

  assert.equal(phaseHintText('working', 'waiting', '写代码中…'), SUB_AGENT_HINT);
  assert.equal(phaseHintText('working', 'working', '写代码中…'), '写代码中…');
});

test('the sub-agent sentence replaces the copy and nothing else', () => {
  const { host, controller } = makeController();
  send(controller, 'term_split', 'working', { text: 'Bash 中…', mainAgentState: 'waiting' });
  assert.ok(
    visible(host)[0].includes(SUB_AGENT_HINT),
    `the pill says which agent is busy: ${JSON.stringify(visible(host))}`,
  );
  const pill = host.children.find((el) => !el.classList.contains('leaving'));
  assert.equal(pill.dataset.tone, 'working', 'tone stays the pane state, not the hint');
  assert.equal(controller.getStatus(), 'working', 'priority is untouched');

  // With the two states in agreement the pill is the ordinary sentence again.
  send(controller, 'term_split', 'working', { text: 'Bash 中…', mainAgentState: 'working' });
  assert.ok(
    visible(host)[0].includes('Bash 中…'),
    `agreement keeps the plain copy: ${JSON.stringify(visible(host))}`,
  );
  controller.dispose();
});

test('the sub-agent state reaches the pet from Orca intact', () => {
  const orca = read('src-tauri/src/orca.rs');
  assert.match(orca, /fn orca_main_agent_state/, lost('orca.rs 不再读取 mainAgent.state'));
  assert.match(orca, /main_agent_state: orca_main_agent_state\(payload\)/, lost('orca.rs 不再转发 mainAgent.state'));
  const mcp = read('src-tauri/src/mcp.rs');
  assert.match(mcp, /pub main_agent_state: Option<String>/, lost('AgentCompanionEvent 丢了 main_agent_state'));
  const bridge = read('orca-plugin/kurocat-bridge/src/kurocat.ts');
  assert.match(bridge, /event\.mainAgentState = payload\.mainAgent\.state/, lost('桥插件不再转发 mainAgent.state'));
  const companion = read('src/agentCompanion.ts');
  assert.match(companion, /phaseHintText\(status, ev\.mainAgentState/, lost('气泡不再套用 phaseHint'));
});
