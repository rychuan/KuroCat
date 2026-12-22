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
  closest(selector) {
    if (selector !== '[data-action]') return null;
    let current = this;
    while (current) {
      if (current.dataset.action) return current;
      current = current.parentNode;
    }
    return null;
  }
  click() {
    // Dispatch even when disabled: the controller's own availability/single-flight guards need testing.
    const event = { target: this };
    let current = this;
    while (current) {
      for (const listener of current._listeners.get('click') ?? []) listener(event);
      current = current.parentNode;
    }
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
  button.dataset.action = 'copy-orca';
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
const { orcaBridgeCopyText } = await vite.ssrLoadModule('/src/local/orcaBridgeSetup.ts');
const { orcaBridgeLabel, orcaBridgeMenuCopy } = await vite.ssrLoadModule('/src/local/strings.ts');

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
    title: document.getElementById('orca-bridge-title'),
    version: document.getElementById('orca-bridge-version'),
    scope: document.getElementById('orca-bridge-scope'),
    focus: document.getElementById('orca-bridge-focus'),
    message: document.getElementById('orca-bridge-message'),
    install: document.getElementById('orca-bridge-install'),
    confirmBox: document.getElementById('orca-bridge-confirm'),
    confirmButton: document.getElementById('orca-bridge-confirm-action'),
  };
}

test('the card title says Orca connection in every localized label', () => {
  const locales = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU'];
  assert.deepEqual(locales.map((locale) => orcaBridgeLabel(locale)), [
    'Orca 连接', 'Orca 連接', 'Orca connection', 'Orca 接続', 'Orca 연결',
    'Orca-Verbindung', 'Conexión Orca', 'Conexão Orca', 'Подключение Orca',
  ]);
});

test('the copy button says copy for agent in every localized menu', () => {
  const locales = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU', 'ar-EG'];
  assert.deepEqual(locales.map((locale) => orcaBridgeMenuCopy(locale).copyButton), [
    '复制给agent', '複製給agent', 'Copy for agent', 'agentにコピー', 'agent에 복사',
    'Für Agent kopieren', 'Copiar para el agente', 'Copiar para o agente', 'Копировать агенту', 'نسخ إلى الوكيل',
  ]);
});

test('ready shows version, scope and focus, with no visible error', async () => {
  const dom = await show(readyStatus());
  assert.equal(body.children[0], row);
  assert.equal(body.children[1], dom.control, 'the control mounts immediately after the copy row');
  assert.equal(dom.state.textContent, '已连接');
  assert.equal(dom.title.textContent, 'Orca 连接（0.2.8）', '版本号进入标题而不是独立行');
  assert.equal(document.getElementById('orca-bridge-scope-focused').classList.contains('is-active'), true, '开关高亮当前范围');
  assert.equal(dom.focus.textContent, 'sockeye');
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'none');
  assert.equal(hint.textContent, '复制给agent');
  assert.equal(document.getElementById('orca-bridge-version'), null, '独立版本项已删除');
  assert.equal(document.getElementById('orca-bridge-scope'), null, '独立范围项已删除');
});

test('an installed bridge older than the app asks for a cat restart', async () => {
  const dom = await show(readyStatus({
    installedVersion: '0.2.7', runningVersion: '0.2.7', message: 'restart_cat',
  }));
  assert.equal(dom.state.textContent, '需要重启猫');
  assert.equal(dom.title.textContent, 'Orca 连接（0.2.7 → 0.2.8）');
  assert.match(dom.message.textContent, /装机副本过旧/);
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'block');
});

test('without a running version the installed copy supplies the title version', async () => {
  const dom = await show(readyStatus({
    runningVersion: null, installedVersion: '0.2.7', message: 'restart_cat',
  }));
  assert.equal(dom.title.textContent, 'Orca 连接（0.2.7 → 0.2.8）');
});

test('a current install running an old bridge asks for an Orca reload', async () => {
  const dom = await show(readyStatus({ runningVersion: '0.2.7', message: 'reload_bridge' }));
  assert.equal(dom.state.textContent, '需要重新连接');
  assert.equal(dom.title.textContent, 'Orca 连接（0.2.7 → 0.2.8）');
  assert.match(dom.message.textContent, /Orca 中仍在运行旧版连接/);
  assert.equal(globalThis.getComputedStyle(dom.message).display, 'block');
});

test('an old bridge without status is not shown as connected', async () => {
  const dom = await show(readyStatus({
    availability: 'status_unsupported', runningVersion: null, message: 'reload_bridge',
    scope: null, focusedWorkspace: null, focusedWorkspaceId: null,
  }));
  assert.equal(dom.state.textContent, '需要重新连接');
  assert.equal(dom.title.textContent, 'Orca 连接', '旧桥不支持状态时标题不带版本括号');
  assert.equal(dom.focus.textContent, '不可用');
});

test('plugin_unavailable and cli_missing keep their distinct visible reasons', async () => {
  const unloaded = await show(readyStatus({
    availability: 'plugin_unavailable', runningVersion: null, scope: null,
    focusedWorkspace: null, focusedWorkspaceId: null, message: 'plugin_unavailable',
  }));
  assert.equal(unloaded.state.textContent, '插件未运行');
  assert.match(unloaded.message.textContent, /批准或启用/);
  assert.equal(unloaded.title.textContent, 'Orca 连接', '需要批准时标题不显示版本');
  assert.equal(globalThis.getComputedStyle(unloaded.message).display, 'block');

  const missing = await show(readyStatus({
    availability: 'cli_missing', runningVersion: null, scope: null,
    focusedWorkspace: null, focusedWorkspaceId: null, message: 'cli_missing',
  }));
  assert.equal(missing.state.textContent, '找不到 orca 命令');
  assert.match(missing.message.textContent, /CLI 可用/);
  assert.equal(missing.title.textContent, 'Orca 连接', 'CLI 不可用时标题不显示版本');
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
  assert.equal(document.getElementById('orca-bridge-state').textContent, '读取连接状态失败');
  assert.equal(document.getElementById('orca-bridge-title').textContent, 'Orca 连接', '读取失败不能显示版本括号');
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
  assert.equal(document.getElementById('orca-bridge-scope-all').classList.contains('is-active'), true, '回包 all 应高亮全部');
  assert.equal(document.getElementById('orca-bridge-scope-focused').classList.contains('is-active'), false);
  assert.equal(document.getElementById('orca-bridge-focus').textContent, 'other');
  assert.equal(document.getElementById('orca-bridge-title').textContent, 'Orca 连接（0.2.8）');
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
  assert.equal(document.getElementById('orca-bridge-title').textContent, 'Orca 连接（0.2.8）');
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
  assert.equal(document.getElementById('orca-bridge-scope-focused').classList.contains('is-active'), true, '失败后仍高亮原范围');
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
  assert.equal(document.getElementById('orca-bridge-scope-focused').classList.contains('is-active'), true, 'no optimistic scope change');
  assert.equal(all.disabled, true);
  assert.equal(document.getElementById('orca-bridge-scope-focused').disabled, true);
  release();
  await flush();
  assert.equal(all.classList.contains('is-active'), true, '完成后高亮回包的全部范围');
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
  assert.equal(document.getElementById('orca-bridge-scope-all').classList.contains('is-active'), true);
  assert.equal(document.getElementById('orca-bridge-focus').textContent, 'new-window');
  assert.equal(body.children[1].id, 'orca-bridge-control');
});

test('only not_loaded shows the install button; loaded, unknown and unapproved states hide it', async () => {
  for (const availability of ['ready', 'error', 'plugin_unavailable']) {
    const dom = await show(readyStatus({
      availability,
      runningVersion: availability === 'ready' ? '0.2.8' : null,
      scope: availability === 'ready' ? 'focused' : null,
      focusedWorkspace: availability === 'ready' ? 'sockeye' : null,
      focusedWorkspaceId: null,
      message: availability === 'plugin_unavailable' ? 'plugin_unavailable' : '',
    }));
    assert.equal(dom.install.hidden, true, `${availability} must not show install`);
    assert.equal(globalThis.getComputedStyle(dom.install).display, 'none');
  }
  const unloaded = await show(readyStatus({
    availability: 'not_loaded', runningVersion: null, scope: null,
    focusedWorkspace: null, focusedWorkspaceId: null, message: 'not_loaded',
  }));
  assert.equal(unloaded.state.textContent, '完全未加载');
  assert.equal(unloaded.title.textContent, 'Orca 连接', '未加载时标题不带版本括号');
  assert.equal(unloaded.install.hidden, false);
  assert.equal(globalThis.getComputedStyle(unloaded.install).display, 'block');
  assert.equal(unloaded.install.disabled, false);
});

test('the first install click only arms confirmation; the second calls install once', async () => {
  resetDom();
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => {
      calls.push(command);
      return command === 'local_orca_bridge_install'
        ? readyStatus()
        : readyStatus({ availability: 'not_loaded', runningVersion: null, scope: null, focusedWorkspace: null, focusedWorkspaceId: null, message: 'not_loaded' });
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  calls.length = 0;
  document.getElementById('orca-bridge-install').click();
  assert.equal(calls.length, 0, '第一次点击不应调用安装命令');
  const box = document.getElementById('orca-bridge-confirm');
  assert.equal(globalThis.getComputedStyle(box).display, 'block');
  assert.equal(document.getElementById('orca-bridge-permissions').children.length, 3);
  assert.match(document.getElementById('orca-bridge-confirm-body').textContent, /第一次点击没有执行任何命令/);
  document.getElementById('orca-bridge-confirm-action').click();
  await flush();
  assert.deepEqual(calls, ['local_orca_bridge_install']);
  assert.equal(document.getElementById('orca-bridge-install').hidden, true);
});

test('confirmation expires after three seconds and the next click rearms without installing', async () => {
  resetDom();
  let now = 100_000;
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => {
      calls.push(command);
      return readyStatus({ availability: 'not_loaded', runningVersion: null, scope: null, focusedWorkspace: null, focusedWorkspaceId: null, message: 'not_loaded' });
    },
    now: () => now,
  });
  await menu.sync(hint);
  calls.length = 0;
  document.getElementById('orca-bridge-install').click();
  now += 3_001;
  document.getElementById('orca-bridge-confirm-action').click();
  await flush();
  assert.equal(calls.length, 0, '过期确认不得直接安装');
  document.getElementById('orca-bridge-confirm-action').click();
  await flush();
  assert.deepEqual(calls, ['local_orca_bridge_install'], '重新确认后才允许安装');
});

test('an install failure is visible and restores a clickable install button without retrying', async () => {
  resetDom();
  const calls = [];
  const menu = createOrcaBridgeMenu({
    invoke: async (command) => {
      calls.push(command);
      if (command === 'local_orca_bridge_install') throw new Error('private install failure');
      return readyStatus({ availability: 'not_loaded', runningVersion: null, scope: null, focusedWorkspace: null, focusedWorkspaceId: null, message: 'not_loaded' });
    },
    now: () => 100_000,
  });
  await menu.sync(hint);
  calls.length = 0;
  document.getElementById('orca-bridge-install').click();
  document.getElementById('orca-bridge-confirm-action').click();
  await flush();
  assert.deepEqual(calls, ['local_orca_bridge_install'], '失败不能自动重试');
  assert.equal(document.getElementById('orca-bridge-state').textContent, '安装失败');
  const message = document.getElementById('orca-bridge-message');
  assert.equal(globalThis.getComputedStyle(message).display, 'block');
  assert.doesNotMatch(message.textContent, /private install failure/);
  const install = document.getElementById('orca-bridge-install');
  assert.equal(globalThis.getComputedStyle(install).display, 'block');
  assert.equal(install.disabled, false);
});

test('the existing copy button moves into the card and still triggers delegated copying', async () => {
  resetDom();
  let copies = 0;
  body.addEventListener('click', (event) => {
    if (event.target.closest('[data-action]')?.dataset.action === 'copy-orca') copies += 1;
  });
  const dom = await show(readyStatus());
  const copy = document.getElementById('btn-copy-orca');
  assert.equal(copy.parentNode, dom.control, 'the existing button is inside the status card');
  assert.equal(row.children.includes(copy), false, 'the original row no longer contains it');
  copy.click();
  assert.equal(copies, 1, 'moving the button did not break the delegated copy click');
});

test('copy text uses install commands when loaded or unloaded, and read-only checks when unknown', () => {
  const install = 'INSTALL COMMANDS SENTINEL';
  for (const availability of ['ready', 'not_loaded', 'plugin_unavailable', 'status_unsupported']) {
    assert.equal(orcaBridgeCopyText({ availability }, install), install);
  }
  for (const availability of ['error', 'cli_missing']) {
    const text = orcaBridgeCopyText({ availability }, install);
    assert.match(text, /orca plugin list --json/);
    assert.match(text, /orca plugin dev request local\.kurocat-bridge status --json/);
    assert.doesNotMatch(text, /INSTALL COMMANDS SENTINEL/);
    assert.doesNotMatch(text, /dev load/);
  }
  assert.ok(read('src/local/orcaBridgeSetup.ts').includes('copy.copiedCheck'), '检查命令的复制成功提示丢失');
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
  const controller = read('src/local/orcaBridgeMenu.ts');
  assert.ok(!controller.includes("makeField('orca-bridge-version'"), '独立版本行不得回流');
  assert.ok(!controller.includes("makeField('orca-bridge-scope'"), '独立范围行不得回流');
  const styles = read('src/local/menu-overrides.css');
  const scoped = styles.slice(styles.indexOf('#orca-bridge-control'));
  assert.ok(!scoped.includes('.agent-bubble'));
  assert.ok(!scoped.includes('font-size'));
  assert.ok(!scoped.includes('white-space: nowrap'));
  assert.match(scoped, /\.orca-bridge-message\[hidden\]\s*\{\s*display:\s*none/);
});
