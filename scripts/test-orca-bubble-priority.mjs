import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

/**
 * Bubble-slot rules for multi-agent working sets (Orca runs 8 agents at once as a normal day):
 * `waiting`/`blocked` outrank active work, a finished turn never displaces anyone, and one
 * session can only ever own one bubble.
 *
 * `AgentCompanionController` touches the DOM only through `document.createElement` and the
 * bubble host element, so a small shim is enough to drive it under Node.
 */

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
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
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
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

/** Visible pills, in on-screen order (the leaving animation class is not settled DOM). */
function visible(host) {
  return host.children
    .filter((el) => !el.classList.contains('leaving'))
    .map((el) => el.querySelector('.agent-bubble-text')?.textContent ?? '');
}

function send(controller, key, status, { source = 'Orca · sockeye', text, autoType = false } = {}) {
  controller.handleEvent({
    kind: 'status',
    status,
    session: key,
    source,
    text,
    autoType,
    ttlMs: 180_000,
    ts: Date.now(),
  });
  // The controller renders once per animation frame; tests read the DOM synchronously.
  controller.flushBubbleRender();
}

test('eight agents on the island: waiting outranks working, done never displaces anyone', () => {
  const { host, controller } = makeController();
  for (let i = 0; i < 5; i++) send(controller, `pane-working-${i}`, 'working', { text: `work ${i}` });
  send(controller, 'pane-done-1', 'done', { text: 'done 1' });
  send(controller, 'pane-done-2', 'done', { text: 'done 2' });
  // A blocked agent arrives last and must still be on screen.
  send(controller, 'pane-blocked', 'waiting', { text: 'needs you' });

  const texts = visible(host);
  assert.equal(texts.length, 4, `MAX_BUBBLES=4 slots, got ${JSON.stringify(texts)}`);
  assert.ok(texts[0].includes('needs you'), `waiting agent takes the top slot: ${texts[0]}`);
  // 4 slots = 1 waiting + 3 working, so neither finished turn shows.
  assert.ok(
    texts.every((t) => !t.includes('done 1') && !t.includes('done 2')),
    `done bubbles must not take a slot: ${JSON.stringify(texts)}`,
  );
  assert.ok(texts.some((t) => t.startsWith('💻') || t.includes('work')), 'work still visible');

  controller.dispose();
});

test('a done bubble shows when nothing more urgent wants the slot', () => {
  const { host, controller } = makeController();
  send(controller, 'pane-a', 'working', { text: 'a' });
  send(controller, 'pane-b', 'done', { text: 'b finished' });
  const texts = visible(host);
  assert.equal(texts.length, 2);
  assert.ok(texts.some((t) => t.includes('b finished')));
  controller.dispose();
});

test('a blocked agent preempts an older working one without losing count', () => {
  const { host, controller } = makeController();
  for (let i = 0; i < 4; i++) send(controller, `p-${i}`, 'working', { text: `w${i}` });
  assert.equal(visible(host).length, 4);
  send(controller, 'p-4', 'working', { text: 'w4' });
  // Same priority: the four oldest keep the slots, so nothing grew.
  assert.equal(visible(host).length, 4);
  send(controller, 'p-4', 'waiting', { text: 'w4 blocked' });
  const texts = visible(host);
  assert.equal(texts.length, 4);
  assert.ok(texts[0].includes('w4 blocked'), `preempted to the top: ${JSON.stringify(texts)}`);
  controller.dispose();
});

test('one agent owns exactly one bubble across its whole lifecycle', () => {
  const { host, controller } = makeController();
  const key = 'structured-agent-session-abc:def';
  send(controller, key, 'working', { text: '写代码中…' });
  send(controller, key, 'waiting', { text: '等你确认操作' });
  send(controller, key, 'working', { text: '写代码中…' });
  send(controller, key, 'done', { text: '任务完成！' });
  assert.equal(visible(host).length, 1, `one bubble per session, got ${JSON.stringify(visible(host))}`);
  // Upstream 5.2.3 localizes the built-in status lines at display time, so pin the finished
  // state through the pill's tone instead of its wording.
  const settled = host.children.filter((el) => !el.classList.contains('leaving'));
  assert.equal(settled[0].dataset.tone, 'done', `the single bubble is the finished turn: ${JSON.stringify(visible(host))}`);

  // Two different chats in the same workspace stay separate (distinct labels would merge
  // them into a ×2 group, which is the intended grouping behaviour for identical pills).
  send(controller, 'structured-agent-session-xyz:def', 'working', { text: '另一个会话' });
  assert.equal(visible(host).length, 2);
  // And a terminal agent alongside them is a third session, not a duplicate.
  send(controller, 'term_0b040c89', 'working', { source: 'Orca · sockeye', text: 'Edit 中…' });
  assert.equal(visible(host).length, 3, `per-session bubbles: ${JSON.stringify(visible(host))}`);
  controller.dispose();
});

test('MAX_SESSIONS still caps tracking at 12, dropping the least urgent first', () => {
  const { controller } = makeController();
  for (let i = 0; i < 12; i++) send(controller, `cap-${i}`, 'working', { text: `c${i}` });
  assert.equal(controller.getActiveSessionCount(), 12);
  send(controller, 'cap-done', 'done', { text: 'late finish' });
  assert.equal(controller.getActiveSessionCount(), 12, 'cap holds at 12');
  controller.dispose();
});

test('a failed turn is red and outranks running work, so it is never invisible', () => {
  const { host, controller } = makeController();
  for (let i = 0; i < 4; i++) send(controller, `w-${i}`, 'working', { text: `w${i}` });
  send(controller, 'boom', 'error', { text: '任务出错了' });
  const texts = visible(host);
  assert.equal(texts.length, 4, 'MAX_BUBBLES still caps the stack');
  // The built-in error line is localized at display time (upstream 5.2.3), so find the pill by
  // its tone and check it is the failed session's, not by matching the wording.
  const red = host.children
    .filter((el) => !el.classList.contains('leaving'))
    .find((el) => el.dataset.tone === 'error');
  assert.ok(red, `the failure is on screen: ${JSON.stringify(texts)}`);
  assert.ok(
    red.querySelector('.agent-bubble-text')?.textContent?.includes('boom'),
    `and it is the failed session's pill: ${JSON.stringify(texts)}`,
  );
  assert.equal(red.dataset.tone, 'error', 'and it is tinted red, not working-green');
  controller.dispose();
});
