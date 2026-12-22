import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this._listeners = new Map();
    this.textContent = '';
    this.id = '';
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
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
  addEventListener(type, listener) {
    const listeners = this._listeners.get(type) ?? [];
    listeners.push(listener);
    this._listeners.set(type, listeners);
  }
  click() {
    // Dispatch even when disabled: the controller's own availability/single-flight guards need testing.
    for (const listener of this._listeners.get('click') ?? []) listener({ target: this });
  }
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
globalThis.getComputedStyle = (element) => ({ display: element.hidden ? 'none' : 'block' });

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

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function show(status) {
  resetDom();
  const menu = createOrcaBridgeMenu({ invoke: async () => status, now: () => 100_000 });
  await menu.sync(hint);
  return {
    control: document.getElementById('orca-bridge-control'),
    state: document.getElementById('orca-bridge-state'),
    version: document.getElementById('orca-bridge-version'),
    scope: document.getElementById('orca-bridge-scope'),
    focus: document.getElementById('orca-bridge-focus'),
    message: document.getElementById('orca-bridge-message'),
  };
}

test('ready shows version, scope and focus, with no visible error', async () => {
  const dom = await show(readyStatus());
  assert.equal(body.children[0], row);
  assert.equal(body.children[1], dom.control, 'the control mounts immediately after the copy row');
  assert.equal(dom.state.textContent, '已连接');
  assert.equal(dom.version.textContent, '0.2.8');
  assert.equal(dom.scope.textContent, '聚焦的工作区');
  assert.equal(dom.focus.textContent, 'sockeye');
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'none');
  assert.equal(hint.textContent, 'Orca 桥');
});

test('an installed bridge older than the app asks for a cat restart', async () => {
  const dom = await show(readyStatus({
    installedVersion: '0.2.7', runningVersion: '0.2.7', message: 'restart_cat',
  }));
  assert.equal(dom.state.textContent, '需要重启猫');
  assert.equal(dom.version.textContent, '0.2.7 → 0.2.8');
  assert.match(dom.message.textContent, /装机副本过旧/);
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'block');
});

test('a current install running an old bridge asks for an Orca reload', async () => {
  const dom = await show(readyStatus({ runningVersion: '0.2.7', message: 'reload_bridge' }));
  assert.equal(dom.state.textContent, '需要重新加载桥');
  assert.match(dom.message.textContent, /Orca 中仍在运行旧版桥/);
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'block');
});

test('an old bridge without status is not shown as connected', async () => {
  const dom = await show(readyStatus({
    availability: 'status_unsupported', runningVersion: null, message: 'reload_bridge',
    scope: null, focusedWorkspace: null, focusedWorkspaceId: null,
  }));
  assert.equal(dom.state.textContent, '需要重新加载桥');
  assert.equal(dom.scope.textContent, '不可用');
  assert.equal(dom.focus.textContent, '不可用');
});

test('plugin_unavailable and cli_missing keep their distinct visible reasons', async () => {
  const unloaded = await show(readyStatus({
    availability: 'plugin_unavailable', runningVersion: null, scope: null,
    focusedWorkspace: null, focusedWorkspaceId: null, message: 'plugin_unavailable',
  }));
  assert.equal(unloaded.state.textContent, '插件未加载');
  assert.match(unloaded.message.textContent, /加载并批准/);
  assert.equal(unloaded.scope.textContent, '不可用');
  assert.equal(globalThis.getComputedStyle(unloaded.message).display, 'block');

  const missing = await show(readyStatus({
    availability: 'cli_missing', runningVersion: null, scope: null,
    focusedWorkspace: null, focusedWorkspaceId: null, message: 'cli_missing',
  }));
  assert.equal(missing.state.textContent, '找不到 orca 命令');
  assert.match(missing.message.textContent, /CLI 可用/);
  assert.equal(missing.focus.textContent, '不可用');
  assert.equal(globalThis.getComputedStyle(missing.message).display, 'block');
});

test('a rejected read shows an error instead of a normal state', async () => {
  resetDom();
  const menu = createOrcaBridgeMenu({
    invoke: async () => { throw new Error('sensitive stderr'); },
    now: () => 100_000,
  });
  await menu.sync(hint);
  assert.equal(document.getElementById('orca-bridge-state').textContent, '读取桥状态失败');
  const message = document.getElementById('orca-bridge-message');
  assert.equal(globalThis.getComputedStyle(message).display, 'block');
  assert.match(message.textContent, /稍后重试/);
  assert.doesNotMatch(message.textContent, /sensitive stderr/);
});

test('status reads are single-flight and throttled for ten seconds', async () => {
  resetDom();
  let now = 100_000;
  let calls = 0;
  let release;
  const menu = createOrcaBridgeMenu({
    invoke: () => {
      calls += 1;
      if (calls === 1) return new Promise((resolve) => { release = () => resolve(readyStatus()); });
      return Promise.resolve(readyStatus());
    },
    now: () => now,
  });
  const first = menu.sync(hint);
  const overlapping = menu.sync(hint);
  assert.equal(calls, 1, 'an overlapping refresh shares the active read');
  release();
  await Promise.all([first, overlapping]);
  await menu.sync(hint);
  await menu.sync(hint);
  assert.equal(calls, 1, 'repeated menu syncs do not fork a command each time');
  now += 9_999;
  await menu.sync(hint);
  assert.equal(calls, 1, 'the cached state is still fresh');
  now += 2;
  await menu.sync(hint);
  assert.equal(calls, 2, 'a genuinely stale state is read again');
});

test('clicking all sends one setScope request and renders its returned all scope', async () => {
  resetDom();
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'local_orca_bridge_set_scope') {
        return readyStatus({ scope: 'all', focusedWorkspace: 'other', focusedWorkspaceId: 'identity:other' });
      }
      return readyStatus();
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  document.getElementById('orca-bridge-scope-all').click();
  await flush();
  const setCalls = calls.filter((call) => call.command === 'local_orca_bridge_set_scope');
  assert.deepEqual(setCalls, [{ command: 'local_orca_bridge_set_scope', args: { mode: 'all' } }]);
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '全部工作区');
  assert.equal(document.getElementById('orca-bridge-focus').textContent, 'other');
  assert.equal(document.getElementById('orca-bridge-version').textContent, '0.2.8');
});

test('the scope display follows the reply, not the requested value', async () => {
  resetDom();
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => command === 'local_orca_bridge_set_scope'
      ? readyStatus({ scope: 'focused' })
      : readyStatus(),
    now: () => 100_000,
  });
  await menu.sync(hint);
  document.getElementById('orca-bridge-scope-all').click();
  await flush();
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '聚焦的工作区');
  assert.equal(document.getElementById('orca-bridge-scope-focused').classList.contains('is-active'), true);
  assert.equal(document.getElementById('orca-bridge-scope-all').classList.contains('is-active'), false);
});

test('a failed switch keeps the old scope, shows a visible error and re-enables the buttons', async () => {
  resetDom();
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => {
      if (command === 'local_orca_bridge_set_scope') throw new Error('private failure');
      return readyStatus();
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  document.getElementById('orca-bridge-scope-all').click();
  await flush();
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '聚焦的工作区');
  assert.equal(document.getElementById('orca-bridge-state').textContent, '切换失败');
  const message = document.getElementById('orca-bridge-message');
  assert.equal(globalThis.getComputedStyle(message).display, 'block');
  assert.match(message.textContent, /范围保持原值/);
  assert.doesNotMatch(message.textContent, /private failure/);
  assert.equal(document.getElementById('orca-bridge-scope-all').disabled, false);
  assert.equal(document.getElementById('orca-bridge-scope-focused').disabled, false);
});

test('a non-ready bridge disables both scope buttons and ignores clicks', async () => {
  resetDom();
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => {
      calls.push(command);
      return readyStatus({
        availability: 'plugin_unavailable', runningVersion: null, scope: null,
        focusedWorkspace: null, focusedWorkspaceId: null, message: 'plugin_unavailable',
      });
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  const focused = document.getElementById('orca-bridge-scope-focused');
  const all = document.getElementById('orca-bridge-scope-all');
  assert.equal(focused.disabled, true, 'focused must be disabled by the actual DOM property');
  assert.equal(all.disabled, true, 'all must be disabled by the actual DOM property');
  all.click();
  await flush();
  assert.deepEqual(calls, ['local_orca_bridge_status'], 'no setScope request is allowed while unavailable');
});

test('two clicks during a switch share one request and stay non-optimistic until it resolves', async () => {
  resetDom();
  let release;
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: (command, args) => {
      calls.push({ command, args });
      if (command === 'local_orca_bridge_set_scope') {
        return new Promise((resolve) => { release = () => resolve(readyStatus({ scope: 'all' })); });
      }
      return Promise.resolve(readyStatus());
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  const all = document.getElementById('orca-bridge-scope-all');
  all.click();
  all.click();
  assert.equal(calls.filter((call) => call.command === 'local_orca_bridge_set_scope').length, 1, '重复点击又发了一次切换');
  assert.equal(document.getElementById('orca-bridge-state').textContent, '正在切换…');
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '聚焦的工作区', 'no optimistic scope change');
  assert.equal(all.disabled, true);
  assert.equal(document.getElementById('orca-bridge-scope-focused').disabled, true);
  release();
  await flush();
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '全部工作区');
  assert.equal(all.disabled, false);
});

test('a read completing after menu DOM replacement renders into the new DOM', async () => {
  resetDom();
  let release;
  const menu = createOrcaBridgeMenu({
    invoke: () => new Promise((resolve) => {
      release = () => resolve(readyStatus({ scope: 'all', focusedWorkspace: 'new-window' }));
    }),
    now: () => 100_000,
  });
  const reading = menu.sync(hint);
  resetDom();
  release();
  await reading;
  assert.equal(document.getElementById('orca-bridge-scope').textContent, '全部工作区');
  assert.equal(document.getElementById('orca-bridge-focus').textContent, 'new-window');
  assert.equal(body.children[1].id, 'orca-bridge-control');
});

test('menu wiring, scoped styles and Rust registration stay in their local homes', () => {
  const menuMain = read('src/menuMain.ts');
  assert.ok(menuMain.includes('syncOrcaBridgeMenu(orcaHint)'));
  assert.ok(menuMain.includes("from './local'"));
  assert.ok(!menuMain.includes("from './local/orcaBridgeMenu'"));
  assert.ok(read('src/local/index.ts').includes("export { syncOrcaBridgeMenu } from './orcaBridgeMenu'"));
  assert.ok(read('src-tauri/src/local/mod.rs').includes('pub mod orca_bridge;'));
  assert.ok(read('src-tauri/src/lib.rs').includes('local::orca_bridge::local_orca_bridge_status'));
  assert.ok(!read('menu.html').includes('orca-bridge-control'), 'menu.html must not gain static markup');
  const styles = read('src/local/menu-overrides.css');
  const scoped = styles.slice(styles.indexOf('#orca-bridge-control'));
  assert.ok(!scoped.includes('.agent-bubble'));
  assert.ok(!scoped.includes('font-size'));
  assert.ok(!scoped.includes('white-space: nowrap'));
  assert.match(scoped, /\.orca-bridge-message\[hidden\]\s*\{\s*display:\s*none/);
});
