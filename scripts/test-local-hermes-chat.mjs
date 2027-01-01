import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripJsComments } from './strip-js-comments.mjs';
import { HEAD_CHAT_TAP, HeadTapTracker } from '../src/local/headChatTap.ts';
import { parseInline, parseMarkdown } from '../src/local/chat/markdown.ts';
import { ChatModel, attachmentFromDataUrl, chatCopy, identityLabel, imageRejection, statusLabel } from '../src/local/chat/types.ts';

// The Hermes chat window: a double-click on the cat's head opens it, a resident `hermes acp`
// answers, and every reply is rendered as text. The rules that can be checked without a window
// are here; the Rust side (protocol, approvals, placement) is tested in hermes_acp.rs and chat_window.rs.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `Hermes 对话框丢了：${what}`;

const STATUS = {
  supported: true, availability: 'idle', message: '', identity: { botName: '', cwd: '', profile: 'default' },
  bots: [], profiles: [], askEnabled: true, hideOnBlur: true, general: true, messageCount: 0,
};

function assistant(id) {
  return { id, role: 'assistant', text: '', imageCount: 0, thought: null, tools: [], at: 2 };
}

test('two taps on the head open the chat; other zones never pair', () => {
  const tracker = new HeadTapTracker();
  for (const zone of HEAD_CHAT_TAP.zones) {
    assert.equal(tracker.tap(1000, 100, 100, zone, true), false, lost(`${zone} 的第一下就不该触发`));
    assert.equal(tracker.tap(1250, 108, 104, zone, true), true, lost(`${zone} 的第二下没有触发`));
    assert.equal(tracker.tap(1300, 108, 104, zone, true), false, lost('触发之后的第三下又算进了上一对'));
  }
  for (const zone of ['chin', 'tail', 'body', null]) {
    const other = new HeadTapTracker();
    assert.equal(other.tap(1000, 100, 100, 'head', true), false);
    assert.equal(other.tap(1250, 100, 100, zone, true), false, lost(`${zone} 和头部凑成了一对`));
    assert.equal(other.tap(1350, 100, 100, 'head', true), false, lost(`点了 ${zone} 之后，之前那一下头部没有被作废`));
  }
  assert.deepEqual([...HEAD_CHAT_TAP.zones], ['head', 'nose'], lost('头部命中区变了'));
});

test('a slow or distant second tap starts a new pair instead of opening the chat', () => {
  assert.equal(HEAD_CHAT_TAP.maxIntervalMs, 400);
  assert.equal(HEAD_CHAT_TAP.maxDistancePx, 24);
  const slow = new HeadTapTracker();
  slow.tap(1000, 100, 100, 'head', true);
  assert.equal(slow.tap(1000 + HEAD_CHAT_TAP.maxIntervalMs + 1, 100, 100, 'head', true), false, lost('隔太久的两下也算双击'));
  assert.equal(slow.tap(1000 + HEAD_CHAT_TAP.maxIntervalMs + 1 + 200, 100, 100, 'head', true), true, lost('第二次点击没有重新开始一对'));

  const far = new HeadTapTracker();
  far.tap(1000, 100, 100, 'nose', true);
  assert.equal(far.tap(1200, 100 + HEAD_CHAT_TAP.maxDistancePx + 1, 100, 'nose', true), false, lost('隔太远的两下也算双击'));

  const backwards = new HeadTapTracker();
  backwards.tap(1000, 100, 100, 'head', true);
  assert.equal(backwards.tap(900, 100, 100, 'head', true), false, lost('时间倒流的一对也算双击'));
});

test('one click reported through both paths counts once', () => {
  // The pet window's own click and the backend's native tap describe the same physical click.
  const tracker = new HeadTapTracker();
  assert.equal(tracker.tap(1000, 200, 200, 'head', true), false);
  assert.equal(tracker.tap(1032, 201, 199, 'head', true), false, lost('同一次点击的第二路上报被算成了第二下'));
  assert.equal(tracker.tap(1300, 203, 201, 'head', true), true, lost('真正的第二下没有触发'));
  const apart = new HeadTapTracker();
  apart.tap(1000, 200, 200, 'head', true);
  assert.equal(apart.tap(1032, 260, 200, 'head', true), false, lost('相隔很远的上报被当成了同一次点击'));
});

test('a tap that is not eligible cancels the pending first tap', () => {
  const tracker = new HeadTapTracker();
  tracker.tap(1000, 100, 100, 'head', true);
  assert.equal(tracker.tap(1100, 100, 100, 'head', false), false);
  assert.equal(tracker.tap(1200, 100, 100, 'head', true), false, lost('隐私状态下的一次点击没有被作废'));
});

test('markdown keeps every reply as text', () => {
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const nodes = parseMarkdown(hostile);
  assert.deepEqual(nodes, [{ type: 'p', children: [{ type: 'text', text: hostile }] }], lost('回复里的 HTML 被当成了结构'));
  assert.deepEqual(parseInline('**a** and `b` & <c>'), [
    { type: 'strong', text: 'a' }, { type: 'text', text: ' and ' }, { type: 'code', text: 'b' }, { type: 'text', text: ' & <c>' },
  ], lost('行内代码或粗体解析变了'));
});

test('markdown renders lists, fenced code, and an open fence while streaming', () => {
  const source = 'Intro\n\n```rust\nfn main() {}\n```\n\nafter\n- one\n- two\n\n**done**';
  assert.deepEqual(parseMarkdown(source), [
    { type: 'p', children: [{ type: 'text', text: 'Intro' }] },
    { type: 'code', lang: 'rust', text: 'fn main() {}' },
    { type: 'p', children: [{ type: 'text', text: 'after' }] },
    { type: 'ul', items: [[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }]] },
    { type: 'p', children: [{ type: 'strong', text: 'done' }] },
  ], lost('段落、代码块或列表的解析变了'));
  assert.deepEqual(parseMarkdown('text\n```sh\necho hel'), [
    { type: 'p', children: [{ type: 'text', text: 'text' }] },
    { type: 'code', lang: 'sh', text: 'echo hel' },
  ], lost('流式输出中还没闭合的代码块没有按代码渲染'));
  assert.deepEqual(parseMarkdown('```'), [{ type: 'code', lang: 'text', text: '' }]);
  assert.deepEqual(parseMarkdown('- a\n- b\npara'), [
    { type: 'ul', items: [[{ type: 'text', text: 'a' }], [{ type: 'text', text: 'b' }]] },
    { type: 'p', children: [{ type: 'text', text: 'para' }] },
  ], lost('列表紧跟段落时，列表被丢了'));
  assert.deepEqual(parseMarkdown('a\n```\nA\n```\nb\n```py\nB\n```\nc'), [
    { type: 'p', children: [{ type: 'text', text: 'a' }] },
    { type: 'code', lang: 'text', text: 'A' },
    { type: 'p', children: [{ type: 'text', text: 'b' }] },
    { type: 'code', lang: 'py', text: 'B' },
    { type: 'p', children: [{ type: 'text', text: 'c' }] },
  ], lost('连续两个代码块的解析变了'));
});

test('the chat window builds its content from text nodes only', () => {
  for (const rel of ['src/local/chat/agentChatMain.ts', 'src/local/chat/markdown.ts']) {
    assert.doesNotMatch(stripJsComments(read(rel)), /innerHTML|insertAdjacentHTML|outerHTML|document\.write/, lost(`${rel} 开始拼 HTML 了`));
  }
  const html = read('agent-chat.html');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, lost('agent-chat.html 里出现了内联事件'));
  assert.match(html, /<script type="module" src="\/src\/local\/chat\/agentChatMain\.ts"><\/script>/, lost('浮窗入口没有加载 agentChatMain.ts'));
  assert.match(html, /id="agent-chat-root"/);
});

test('streamed updates fold into the message that is streaming', () => {
  const model = new ChatModel();
  assert.equal(model.load([{ ...assistant('old'), text: 'earlier', thought: 'kept', tools: [{ id: 't', name: 'Bash', detail: '', status: 'done' }] }]), 'messages');
  assert.deepEqual((model.messages.length, model.busy), (1, false));
  assert.equal(model.apply({ type: 'turn', user: { id: 'u1', role: 'user', text: 'hi', imageCount: 2, thought: null, tools: [], at: 1 }, assistant: assistant('m1') }), 'messages');
  assert.deepEqual((model.messages.length, model.busy, model.streamingId), (3, true, 'm1'));
  assert.equal(model.apply({ type: 'delta', id: 'm1', text: 'po' }), 'stream');
  model.apply({ type: 'thought', id: 'm1', text: 'thinking' });
  model.apply({ type: 'delta', id: 'm1', text: 'ng' });
  model.apply({ type: 'delta', id: 'old', text: 'misplaced' });
  assert.equal(model.messages[2].text, 'pong', lost('流式增量没有落到正在生成的那条消息上'));
  assert.equal(model.messages[1].text, 'hi', lost('增量写进了别的消息'));
  assert.equal(model.messages[0].text, 'earlier', lost('发给别的消息 id 的增量写进了历史消息'));
  assert.equal(model.messages[2].thought, 'thinking');
  assert.equal(model.apply({ type: 'delta', id: 'm1', text: '' }), 'stream');

  assert.equal(model.apply({ type: 'tool', id: 'm1', tool: { id: 't1', name: 'Bash', detail: 'ls', status: 'running' } }), 'stream');
  assert.equal(model.apply({ type: 'tool', id: 'm1', tool: { id: 't1', name: 'Bash', detail: 'ls', status: 'done' } }), 'stream');
  assert.deepEqual(model.messages[2].tools, [{ id: 't1', name: 'Bash', detail: 'ls', status: 'done' }], lost('工具状态更新没有合并到同一个工具上'));
  assert.equal(model.apply({ type: 'tool', id: 'm1', tool: { id: 't2', name: 'Read', detail: 'a.rs', status: 'running' } }), 'stream');
  assert.equal(model.messages[2].tools.length, 2);

  assert.equal(model.apply({ type: 'permission', waiting: true, title: 'Bash · run', detail: 'ls' }), 'permission');
  assert.deepEqual(model.permission, { title: 'Bash · run', detail: 'ls' });
  assert.equal(model.apply({ type: 'permission', waiting: false, title: '', detail: '' }), 'permission');
  assert.equal(model.permission, null);

  const final = { ...assistant('m1'), text: 'pong', thought: 'thinking', tools: model.messages[2].tools, at: 9 };
  assert.equal(model.apply({ type: 'done', message: final, stopReason: 'end_turn' }), 'messages');
  assert.deepEqual((model.busy, model.streamingId, model.messages.length, model.messages[2]), (false, null, 3, final));
  assert.equal(model.apply({ type: 'done', message: { ...assistant('m9'), text: 'late' }, stopReason: 'cancelled' }), 'messages');
  assert.equal(model.messages[3].text, 'late', lost('收尾时还没入列的消息丢了'));
  assert.equal(model.apply({ type: 'error', message: 'hermes acp exited' }), 'messages');
  assert.equal(model.lastError, 'hermes acp exited');
  assert.equal(model.apply({ type: 'info', title: 'T', used: 5, size: 9 }), 'info');
  assert.deepEqual(model.info, { title: 'T', used: 5, size: 9 });
  assert.equal(model.apply({ type: 'status', state: 'working' }), 'status');
  model.load([]);
  assert.deepEqual((model.messages.length, model.lastError, model.permission), (0, null, null));
});

test('images are limited by type, count and size', () => {
  assert.equal(imageRejection({ type: 'image/png', size: 10 }, 0), null);
  assert.equal(imageRejection({ type: 'image/svg+xml', size: 10 }, 0), 'mime', lost('SVG 被当成图片放行了'));
  assert.equal(imageRejection({ type: 'image/png', size: 10 }, 4), 'count');
  assert.equal(imageRejection({ type: 'image/png', size: 8 * 1024 * 1024 + 1 }, 0), 'size');
  assert.deepEqual(attachmentFromDataUrl('data:image/png;base64,AAAA'), { mimeType: 'image/png', data: 'AAAA' });
  assert.equal(attachmentFromDataUrl('data:image/png,urlencoded,x'), null);
  assert.equal(attachmentFromDataUrl('AAAA'), null);
});

test('labels name the identity and follow the language', () => {
  const zh = chatCopy('zh-CN');
  const en = chatCopy('en-US');
  assert.equal(statusLabel('ready', { botName: '小马哥', cwd: '/b', profile: 'default' }, zh), '就绪 · 小马哥');
  assert.equal(statusLabel('waiting', { botName: '', cwd: '/', profile: 'default' }, zh), `等待桌宠审批… · ${zh.generalIdentity}`);
  assert.equal(identityLabel({ botName: '', cwd: '/', profile: 'default' }, en), en.generalIdentity);
  assert.notEqual(zh.states.ready, en.states.ready);
  for (const state of ['offline', 'connecting', 'ready', 'busy', 'working', 'waiting', 'error']) {
    assert.ok(zh.states[state] && en.states[state], lost(`状态 ${state} 没有文案`));
  }
});

test('the settings card maps the stored folder to an option and shows the most urgent message', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false } });
  try {
    const menu = await vite.ssrLoadModule('/src/local/hermesChatMenu.ts');
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    const copy = strings.hermesChatMenuCopy();
    const bots = [{ id: '/Users/u/.orca/bots/bot', name: '小马哥' }, { id: '/Users/u/.orca/bots/bot-2', name: '小扫' }];
    assert.equal(menu.identitySelection({ ...STATUS, general: true }), '', lost('通用助手没有对应到第一项'));
    assert.equal(menu.identitySelection({ ...STATUS, general: false, bots, identity: { ...STATUS.identity, cwd: bots[1].id } }), bots[1].id, lost('Bot 目录没有对应到自己的选项'));
    assert.equal(menu.identitySelection({ ...STATUS, general: false, bots, identity: { ...STATUS.identity, cwd: '/tmp/x' } }), menu.CUSTOM_IDENTITY, lost('其它目录没有落到自定义'));
    assert.equal(menu.menuMessage({ ...STATUS }), '', lost('一切正常时也显示了提示'));
    assert.equal(menu.menuMessage({ ...STATUS, askEnabled: false }), copy.askOffBody);
    assert.equal(menu.menuMessage({ ...STATUS, askEnabled: false, availability: 'busy' }), copy.busyBody, lost('回复中的提示没有盖过审批提示'));
    assert.equal(menu.menuMessage({ ...STATUS, availability: 'cli_missing' }), copy.cliMissingBody);
    assert.equal(menu.menuMessage({ ...STATUS, supported: false }), copy.unsupportedBody);
    assert.equal(menu.menuMessage({ ...STATUS, message: 'saved' }), 'saved');
    for (const locale of ['zh-CN', 'zh-TW', 'en-US']) {
      const local = strings.hermesChatMenuCopy(locale);
      assert.ok(local.title && local.open && local.states.cliMissing, lost(`${locale} 的设置卡片文案不全`));
    }
    assert.equal(strings.hermesChatMenuCopy('fr-FR').title, strings.hermesChatMenuCopy('en-US').title, lost('其它语言没有回落到英文'));
  } finally {
    await vite.close();
  }
});

test('the window, its capability, its entry point and its commands are all wired', () => {
  assert.ok(JSON.parse(read('src-tauri/capabilities/default.json')).windows.includes('agent-chat'), lost('capabilities 里没有 agent-chat 窗口'));
  assert.match(read('vite.config.ts'), /agentChat:\s*path\.resolve\(__dirname,\s*'agent-chat\.html'\)/, lost('vite 没有 agentChat 入口'));
  const lib = stripJsComments(read('src-tauri/src/lib.rs'));
  for (const command of ['local_chat_toggle', 'local_chat_hide', 'local_chat_resize', 'local_hermes_state', 'local_hermes_send', 'local_hermes_cancel', 'local_hermes_new_session', 'local_hermes_status', 'local_hermes_connect', 'local_hermes_set_cwd', 'local_hermes_set_profile', 'local_hermes_set_hide_on_blur']) {
    const owner = command.startsWith('local_chat_') ? 'chat_window' : 'hermes_acp';
    assert.ok(lib.includes(`local::${owner}::${command},`), lost(`lib.rs 没有注册 ${command}`));
  }
  const exitBlock = lib.indexOf('tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }');
  assert.ok(exitBlock >= 0 && lib.slice(exitBlock, exitBlock + 600).includes('local::hermes_acp::shutdown();'), lost('退出时没有关闭 hermes acp 子进程'));
  const modules = stripJsComments(read('src-tauri/src/local/mod.rs'));
  assert.match(modules, /pub mod hermes_acp;/);
  assert.match(modules, /pub mod chat_window;/);
  const main = stripJsComments(read('src/main.ts'));
  assert.match(main, /import \{[^}]*headChatDoubleTap[^}]*\} from '\.\/local';/, lost('main.ts 没有从本地入口引入 headChatDoubleTap'));
  assert.equal([...main.matchAll(/headChatDoubleTap\(/g)].length, 2, lost('两条点击路径没有都经过双击判定'));
  assert.match(stripJsComments(read('src/menuMain.ts')), /syncOrcaBridgeMenu\(orcaHint\);\s*syncHermesChatMenu\(\);/, lost('设置页没有同步桌宠对话框卡片'));
  const css = stripJsComments(read('src/local/menu-overrides.css'));
  assert.match(css, /#hermes-chat-control \.hermes-chat-state \{/);
  assert.doesNotMatch(css, /(?:^|[}])[^{}]*#hermes-chat-control[^{]*\{[^}]*font-size:/, lost('设置卡片自己设了字号（菜单那份不许设）'));
});

test('the window height follows the conversation, not the space the window has left', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const window = stripJsComments(read('src-tauri/src/local/chat_window.rs'));
  // The conversation is measured by its content height: a drawer squeezed into a one-line window
  // would otherwise report zero and the window could never grow.
  assert.match(view, /scroll\.scrollHeight/, lost('对话区的高度不再按内容量取'));
  assert.doesNotMatch(view, /card\.scrollHeight/, lost('又改回量整个卡片的高度了'));
  const tsCap = Number(/const MAX_HEIGHT = (\d+);/.exec(view)?.[1]);
  const rustCap = Number(/MAX_HEIGHT: f64 = ([\d.]+);/.exec(window)?.[1]);
  assert.ok(tsCap > 0, lost('前端没有窗口高度上限'));
  assert.equal(tsCap, rustCap, lost('前端与后端的窗口高度上限不一致'));
});
