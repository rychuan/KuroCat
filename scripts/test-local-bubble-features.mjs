/**
 * Locks the five bubble features this fork adds on top of upstream's agent pills.
 *
 *   node scripts/test-local-bubble-features.mjs
 *
 * Each feature has a home of its own — `src/local/bubblePolicy.ts` for the rules,
 * `src/local/bubbleUi.ts` for the DOM, `src-tauri/src/local/*.rs` for the native half — and only a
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
  MAX_PILLS_PER_WORKSPACE,
  PINNED_TTL_MS,
  PHASE_CLOCK_MAX_GAP_MS,
  PHASE_CLOCK_MAX_SESSIONS,
  PhaseClock,
  FOLD_PILL_MARK,
  selectVisiblePills,
  SUB_AGENT_HINT,
  SUB_AGENT_NEEDS_YOU_HINT,
  bubbleText,
  hasRunningStatus,
  phaseHint,
  phaseHintText,
  wantsElapsedLabel,
} from '../src/local/bubblePolicy.ts';
import {
  bubbleTooltipText,
  jumpTargetOf,
  stackHitRect,
} from '../src/local/bubbleUi.ts';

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
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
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
  // No stage element (OBS source, early boot) or a zero-sized one is not a frame to normalize
  // against: reporting pixels where the native side expects 0..1 left the pill unclickable
  // (audit F4). Claim nothing, the same answer a hidden stack gives.
  assert.equal(stackHitRect(host, null), null, '没有 stage 就不该上报命中框');
  const zeroed = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
  assert.equal(stackHitRect(host, zeroed), null, 'stage 零尺寸同样不可归一化');
  assert.equal(stackHitRect(host, undefined), null);
  // A hidden stack measures zero and must claim nothing at all.
  const hidden = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
  assert.equal(stackHitRect(hidden, stage), null);
  assert.equal(stackHitRect(null, stage), null);
});

test('the pill, not the stack, takes the mouse back from click-through', () => {
  const css = read('src/local/overrides.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(
    css,
    /\.agent-bubble\s*\{[^}]*pointer-events:\s*auto/,
    lost('src/local/overrides.css 没有为 .agent-bubble 恢复 pointer-events: auto'),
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
  const rustLocalMod = read('src-tauri/src/local/mod.rs');
  assert.match(lib, /^mod local;$/m, lost('lib.rs 里没有 mod local'));
  assert.match(
    rustLocalMod,
    /^pub mod bubble_hit;$/m,
    lost('src-tauri/src/local/mod.rs 里没有 pub mod bubble_hit'),
  );
  assert.match(
    lib,
    /local::bubble_hit::cursor_over\(rx, ry\)/,
    lost('lib.rs 的穿透判定不再问 local::bubble_hit'),
  );
  assert.match(
    lib,
    /local::bubble_hit::set_bubble_hit_rect/,
    lost('lib.rs 没注册 set_bubble_hit_rect'),
  );
  assert.match(
    rustLocalMod,
    /^pub mod orca_jump;$/m,
    lost('src-tauri/src/local/mod.rs 里没有 pub mod orca_jump'),
  );
  assert.match(lib, /local::orca_jump::local_orca_jump/, lost('lib.rs 没注册 local_orca_jump'));

  // Wiring: delegated once on the stack, never per pill.
  const main = read('src/main.ts');
  assert.match(main, /attachBubbleStack\(agentBubbleEl\)/, lost('main.ts 没有挂上气泡的悬停/点击'));
  assert.match(main, /reportBubbleHitRect\(agentBubbleEl\)/, lost('main.ts 不再上报气泡堆的命中框'));
  const ui = read('src/local/bubbleUi.ts');
  assert.match(ui, /addEventListener\('click'/, lost('src/local/bubbleUi.ts 没有点击处理'));
  assert.match(ui, /closest\?\.\('\.agent-bubble'\)/, lost('src/local/bubbleUi.ts 不是委托式的点击处理'));

  // The render loop stamps the two attributes produced by the local view mapper.
  const companion = read('src/agentCompanion.ts');
  const render = read('src/local/bubbleRender.ts');
  assert.match(companion, /el\.dataset\.jumpKey = view\.jumpKey/, lost('气泡不再带跳转用的会话 key'));
  assert.match(companion, /el\.title = view\.tooltip/, lost('气泡不再设置悬停全文（title）'));
  assert.match(render, /jumpKey: pill\.sessionKey/, lost('local 视图映射丢了会话 key'));
  assert.match(render, /tooltip: bubbleTooltipText\(/, lost('local 视图映射丢了悬停全文'));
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

test('a full clock forgets the session seen longest ago, not the first one it met', () => {
  // Found in the audit of local/5.3.1-2: when the map was full the first-inserted session was
  // dropped, however busy it was, so its `2m` clock restarted on the next report.
  const clock = new PhaseClock();
  const t0 = 9_000_000;
  for (let i = 0; i < PHASE_CLOCK_MAX_SESSIONS; i += 1) clock.enter(`pane-${i}`, 'working', t0 + i);
  // The first session in is the one still reporting; the second one in has reported least recently.
  const busy = 'pane-0';
  const quiet = 'pane-1';
  clock.enter(busy, 'working', t0 + 10_000);
  clock.enter('pane-new', 'working', t0 + 10_000);
  assert.equal(clock.startedAt(busy), t0, 'the busy session lost its clock');
  assert.equal(clock.startedAt(quiet), 0, 'the quiet session should be the one forgotten');
  assert.equal(clock.startedAt('pane-new'), t0 + 10_000);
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
    // A finished turn is a snapshot, so its age goes away. (Upstream 5.2.3 localizes the
    // built-in status lines at display time, so assert on the age suffix, not the wording.)
    send(controller, 'term_long', 'done', { text: '任务完成！' });
    assert.ok(
      !/·\s*\d+[smh]$/.test(visible(host)[0]),
      `no age on done: ${visible(host)[0]}`,
    );
    controller.dispose();
  } finally {
    Date.now = realNow;
  }
});

test('the age refresh lives in the policy module, not in the render loop', () => {
  const companion = read('src/agentCompanion.ts');
  const render = read('src/local/bubbleRender.ts');
  const wiring = read('src/local/companionWiring.ts');
  // One hook at the render-loop side, the clock itself in our own module.
  assert.match(
    companion,
    /localAfterBubbleShown\(this, entry, ttlMs, !this\.privacyPaused && this\.allowSound\(\)\)/,
    lost('showBubble 里不再记录状态开始时间'),
  );
  assert.match(
    wiring,
    /host\.phaseClock\.enter\(entry\.key, entry\.status, Date\.now\(\)\)/,
    lost('不再记录状态开始时间'),
  );
  assert.match(companion, /bubblePillView\(g, Date\.now\(\)\)/, lost('渲染入口不再读取本地耗时视图'));
  assert.match(render, /bubbleText\(pill\.text, pill\.tone, pill\.startedAt \?\? 0, now\)/, lost('local 视图映射不再显示耗时'));
  assert.match(companion, /createPhaseTicker\(/, lost('每秒刷新耗时的 ticker 不见了'));
  assert.match(
    companion,
    /hasRunningStatus\(this\.bubbles\.values\(\)\)/,
    lost('ticker 不再只在有长任务时才刷新'),
  );
});

// ---------------------------------------------------------------- 2b. how long a pin stays

/**
 * A clock the test owns: `window.setTimeout` fires only when the test advances it, and `Date.now`
 * moves with it. The pin has a deadline measured in tens of minutes, so the only honest way to
 * test it is to take the clock away from the real one (no test waits 30 minutes).
 */
function fakeClock(start = 1_700_000_000_000) {
  const realNow = Date.now;
  const realSetTimeout = globalThis.window.setTimeout;
  const realClearTimeout = globalThis.window.clearTimeout;
  const timers = new Map();
  let now = start;
  let seq = 0;
  globalThis.window.setTimeout = (fn, ms) => {
    const id = ++seq;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
    return { id, unref() {} };
  };
  globalThis.window.clearTimeout = (handle) => {
    timers.delete(handle?.id ?? handle);
  };
  Date.now = () => now;
  return {
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let due = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!due || timer.at < due.timer.at)) due = { id, timer };
        }
        if (!due) break;
        timers.delete(due.id);
        now = Math.max(now, due.timer.at);
        due.timer.fn();
      }
      now = target;
    },
    pending: () => timers.size,
    restore() {
      Date.now = realNow;
      globalThis.window.setTimeout = realSetTimeout;
      globalThis.window.clearTimeout = realClearTimeout;
    },
  };
}

test('a pin nobody refreshes comes down on its own', () => {
  const clock = fakeClock();
  try {
    const { host, controller } = makeController();
    send(controller, 'term_pin', 'waiting', { text: '等你确认操作' });
    assert.equal(visible(host).length, 1, `the question is on screen: ${JSON.stringify(visible(host))}`);

    // A pill armed for the timer ceiling sat here for ~24.8 days (item 44): the deadline is real
    // now, and one millisecond before it the pill is still exactly where the person left it.
    clock.advance(PINNED_TTL_MS - 1);
    controller.flushBubbleRender();
    assert.equal(visible(host).length, 1, 'still pinned just before the cap');

    clock.advance(1);
    controller.flushBubbleRender();
    assert.deepEqual(visible(host), [], 'at the cap the pin retires itself');
    assert.equal(controller.getStatus(), 'idle', 'and the pet is idle again');
    controller.dispose();
  } finally {
    clock.restore();
  }
});

test('a waiting that is still true keeps the pin past the cap', () => {
  const clock = fakeClock();
  try {
    const { host, controller } = makeController();
    send(controller, 'term_pin', 'waiting', { text: '等你确认操作' });

    // Orca re-reports the same state while the agent is still parked on the question; every report
    // is a new deadline, which is what makes a finite cap safe rather than a race against a person.
    clock.advance(20 * 60_000);
    send(controller, 'term_pin', 'waiting', { text: '等你确认操作' });
    clock.advance(20 * 60_000);
    controller.flushBubbleRender();
    assert.equal(
      visible(host).length,
      1,
      `a re-reported waiting is still pinned 40 minutes in: ${JSON.stringify(visible(host))}`,
    );

    // From the *last* report: 30 silent minutes is the cap, not 30 from the first pill.
    clock.advance(10 * 60_000 - 1);
    controller.flushBubbleRender();
    assert.equal(visible(host).length, 1, 'refreshed deadline, still pinned');
    clock.advance(1);
    controller.flushBubbleRender();
    assert.deepEqual(visible(host), [], 'the last report is what the cap is measured from');
    controller.dispose();
  } finally {
    clock.restore();
  }
});

test('the cap is the bridge\'s own safety net, not a number of our own', () => {
  // Two ends, two languages: the pet must not outlive the promise the bridge already made
  // (`PINNED_SAFETY_TTL_MS`), or a reload that wipes the bridge's memory leaves a pin nobody owns.
  const bridge = read('orca-plugin/kurocat-bridge/src/kurocat.ts');
  const declared = bridge.match(/export const PINNED_SAFETY_TTL_MS = ([0-9_]+)/);
  assert.ok(declared, lost('桥端不再声明 PINNED_SAFETY_TTL_MS'));
  assert.equal(
    Number(declared[1].replace(/_/g, '')),
    PINNED_TTL_MS,
    lost(`pet 的钉住上限和桥端兜底不一致（pet ${PINNED_TTL_MS}）`),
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
  // The same split reaches the pet as `thinking` for a chat turn, so that case speaks too.
  send(controller, 'term_think', 'thinking', { text: '思考中…', mainAgentState: 'blocked' });
  assert.ok(
    visible(host).some((t) => t.includes(SUB_AGENT_HINT)),
    `thinking also names the split: ${JSON.stringify(visible(host))}`,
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

// ---------------------------------------------------------------- 4. a busy workspace folds to +N

/** A ranked pill, the way the render loop hands them over. */
function pill(index, over = {}) {
  const tone = over.tone ?? 'working';
  return {
    groupKey: `${tone}\0ws\0text-${index}\0`,
    label: over.workspace ?? 'sockeye',
    text: `text-${index}`,
    meta: '',
    tone,
    count: 1,
    priority: over.priority ?? 2,
    seq: over.seq ?? index,
    workspace: over.workspace ?? 'sockeye',
    pinned: over.pinned ?? false,
    sessionKey: over.sessionKey ?? `term_${index}`,
    startedAt: 1_000,
  };
}

test('a workspace with more than three pills keeps three and counts the rest', () => {
  assert.equal(MAX_PILLS_PER_WORKSPACE, 3, 'the owner asked for three per workspace');
  const ranked = [0, 1, 2, 3, 4, 5].map((i) => pill(i));
  const visible = selectVisiblePills(ranked, MAX_PILLS_PER_WORKSPACE, 4);
  assert.equal(visible.length, 4, 'three pills plus one count, and the stack still caps at four');
  const fold = visible.find((g) => g.groupKey.startsWith(FOLD_PILL_MARK));
  assert.ok(fold, `some pills must fold: ${JSON.stringify(visible.map((g) => g.text))}`);
  assert.equal(fold.text, '+3');
  assert.equal(fold.label, 'sockeye', 'the fold says which workspace it stands for');
  assert.equal(fold.count, 1, 'the count lives in the text, not in a second ×N prefix');
  assert.equal(fold.workspace, 'sockeye');
  assert.equal(fold.pinned, false);
  assert.equal(fold.sessionKey, ranked[3].sessionKey, 'a click raises the most urgent folded session');
  assert.equal(fold.startedAt, 0, 'a folded pill has no turn of its own to time');
  // The three survivors are the three most urgent, and equal priority still renders newest first.
  assert.deepEqual(
    visible.filter((g) => !g.groupKey.startsWith(FOLD_PILL_MARK)).map((g) => g.text),
    ['text-2', 'text-1', 'text-0'],
  );
});

test('two workspaces fold separately and four pills never fold', () => {
  const one = selectVisiblePills([pill(0), pill(1), pill(2)], MAX_PILLS_PER_WORKSPACE, 4);
  assert.equal(one.length, 3);
  assert.ok(!one.some((g) => g.groupKey.startsWith(FOLD_PILL_MARK)), 'three is not too many');

  const two = selectVisiblePills(
    [pill(0), pill(1), pill(2), pill(3, { workspace: 'other' }), pill(4, { workspace: 'other' }),
     pill(5, { workspace: 'other' }), pill(6, { workspace: 'other' })],
    MAX_PILLS_PER_WORKSPACE,
    4,
  );
  const folds = two.filter((g) => g.groupKey.startsWith(FOLD_PILL_MARK));
  assert.equal(folds.length, 1, 'only the over-full workspace folds');
  assert.equal(folds[0].label, 'other');
  assert.equal(folds[0].text, '+1');
  assert.equal(two.length, 4, 'the four-slot cap holds across workspaces');
});

test('an agent that needs a person never folds away', () => {
  // Four waiting agents in one workspace, all ranked before a busy one: a pinned pill is the one
  // thing a person has to act on, so folding must never hide it behind a count.
  const ranked = [
    pill(0, { tone: 'waiting', priority: 0, pinned: true }),
    pill(1, { tone: 'waiting', priority: 0, pinned: true }),
    pill(2, { tone: 'waiting', priority: 0, pinned: true }),
    pill(3, { tone: 'waiting', priority: 0, pinned: true }),
    pill(4),
    pill(5),
    pill(6),
    pill(7),
  ];
  const visible = selectVisiblePills(ranked, MAX_PILLS_PER_WORKSPACE, 4);
  assert.equal(visible.length, 4);
  assert.deepEqual(
    visible.slice(0, 4).map((g) => g.tone),
    ['waiting', 'waiting', 'waiting', 'waiting'],
    'pinned pills take the slots first',
  );
  const fold = selectVisiblePills(ranked, MAX_PILLS_PER_WORKSPACE, 8).find((g) =>
    g.groupKey.startsWith(FOLD_PILL_MARK),
  );
  assert.ok(fold, 'the unpinned surplus still folds');
  assert.equal(fold.tone, 'working');
  assert.equal(fold.text, '+1');
});

test('the +N pill wears the colour of the most urgent pill it hides', () => {
  // Ranked input: a failure first, then running work, then a finished turn.
  const ranked = [
    pill(0, { tone: 'error', priority: 1 }),
    pill(1),
    pill(2),
    pill(3),
    pill(4, { tone: 'done', priority: 3 }),
  ];
  const visible = selectVisiblePills(ranked, MAX_PILLS_PER_WORKSPACE, 8);
  const fold = visible.find((g) => g.groupKey.startsWith(FOLD_PILL_MARK));
  assert.ok(fold);
  // The count hides running work and a finished turn, so it is tinted green-white, not grey.
  assert.equal(fold.tone, 'working');
  assert.equal(fold.priority, 2);
  assert.equal(fold.seq, 4, 'a count is as new as the newest pill it hides');

  // A failure is never *inside* a count while a slot is free: `error` outranks running work.
  assert.equal(visible[0].tone, 'error');
});

test('five agents in one workspace show as three pills and a count', () => {
  const { host, controller } = makeController();
  // Opaque handles, exactly as Orca sends them: the label falls back to the workspace name, which
  // is what folding groups by.
  for (let i = 0; i < 5; i++) {
    send(controller, `term_pane_${i}`, 'working', { text: `job ${i}` });
  }
  const texts = visible(host);
  assert.equal(texts.length, 4, `three pills plus the count: ${JSON.stringify(texts)}`);
  const fold = texts.find((t) => t.includes('+2'));
  assert.ok(fold, `the surplus folded into +2: ${JSON.stringify(texts)}`);
  assert.ok(fold.includes('sockeye'), `the count names its workspace: ${fold}`);

  // The fold pill is clickable too, and it carries the tooltip of the session it raises.
  const foldEl = host.children.find(
    (el) => (el.querySelector('.agent-bubble-text')?.textContent ?? '').includes('+2'),
  );
  assert.ok(foldEl.dataset.jumpKey?.startsWith('term_pane_'), `fold pill has a handle: ${foldEl.dataset.jumpKey}`);
  controller.dispose();
});

// ---------------------------------------------------------------- 5. OBS gets one frame per burst

test('the OBS source hears the last agent event of a burst, not all of them', () => {
  const lib = read('src-tauri/src/lib.rs');
  assert.match(
    read('src-tauri/src/local/mod.rs'),
    /^pub mod obs_gate;$/m,
    lost('src-tauri/src/local/mod.rs 里没有 pub mod obs_gate'),
  );
  assert.match(
    lib,
    /local::obs_gate::emit_agent_event\(&ev\)/,
    lost('lib.rs 不再走合帧的 agentEvent 出口'),
  );
  // Nothing else may broadcast agentEvent straight to OBS any more: that is the frame storm.
  const agentBroadcasts = [
    ...lib.matchAll(/obs::broadcast_raw\(\s*"agentEvent"/g),
  ];
  assert.equal(
    agentBroadcasts.length,
    0,
    lost('lib.rs 又直接向 OBS 广播 agentEvent（每事件一帧）'),
  );

  const gate = read('src-tauri/src/local/obs_gate.rs');
  assert.match(gate, /AGENT_EVENT_WINDOW_MS: u64 = 100/, lost('合帧窗口不再是 100ms'));
  assert.match(gate, /if !crate::obs::has_clients\(\)/, lost('OBS 关着时不再是零开销的早退'));
  assert.match(gate, /broadcast_raw\("agentEvent"/, lost('合帧模块不再真正发送 agentEvent'));
  assert.match(read('src-tauri/src/obs.rs'), /pub fn has_clients\(\)/, lost('obs.rs 没有 has_clients'));
});

test('the pet window still gets every event, unfiltered', () => {
  // The coalescer is for OBS only: a dropped event there costs a repaint, a dropped event in the
  // pet would cost a bubble.
  const lib = read('src-tauri/src/lib.rs');
  assert.match(
    lib,
    /agent_handle\.emit\("kuro-agent-event", &ev\);\s*\n\s*\/\/ LOCAL-FORK/,
    lost('kuro-agent-event 的直发被合帧吃掉了'),
  );
});
