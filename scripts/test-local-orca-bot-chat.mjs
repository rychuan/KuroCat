import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assistantTaskStatus, hasVisibleMessageContent, isLocalBusy, sameMessages, shouldAcceptSnapshot, shouldPollExternalWorking, targetKey, targetOptionsSignature } from '../src/local/chat/chatTarget.ts';
import { stripJsComments } from './strip-js-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `Orca Bot 对话框丢了：${what}`;
const message = (id, text = id) => ({ id, role: 'assistant', text, imageCount: 0, attachments: [], thought: null, tools: [], at: 0 });
const target = (backend = 'hermes') => ({
  backend, selectedBotId: backend === 'orca' ? 'bot-a' : null, selectedSessionId: backend === 'orca' ? 'chat-a' : null,
  identity: { botName: '', cwd: backend === 'hermes' ? '/tmp/a' : '', profile: 'default' },
});

test('chat targets isolate Hermes and every Orca Bot/chat draft', () => {
  const hermes = target();
  const orca = target('orca');
  assert.notEqual(targetKey(hermes), targetKey(orca));
  assert.notEqual(targetKey(orca), targetKey({ ...orca, selectedBotId: 'bot-b' }));
  assert.notEqual(targetKey(orca), targetKey({ ...orca, selectedSessionId: 'chat-b' }));
  assert.notEqual(targetKey(hermes), targetKey({ ...hermes, identity: { ...hermes.identity, cwd: '/tmp/b' } }));
});

test('target generation and read revision reject slow writes without blocking newer refreshes', () => {
  assert.equal(shouldAcceptSnapshot({ generation: 2, revision: 4 }, { generation: 1, revision: 99 }), false);
  assert.equal(shouldAcceptSnapshot({ generation: 2, revision: 4 }, { generation: 2, revision: 3 }), false);
  assert.equal(shouldAcceptSnapshot({ generation: 2, revision: 4 }, { generation: 2, revision: 4 }), true);
  assert.equal(shouldAcceptSnapshot({ generation: 2, revision: 4 }, { generation: 2, revision: 5 }), true);
  assert.equal(shouldAcceptSnapshot({ generation: 2, revision: 4 }, { generation: 3, revision: 0 }), true);
});

test('external working disables sending but not target switches; only local in-flight work locks targets', () => {
  assert.equal(isLocalBusy('orca', true, false), false, '外部 working 仍锁死工具/Bot/会话切换');
  assert.equal(isLocalBusy('orca', true, true), true, '本端在途请求没有锁目标切换');
  assert.equal(isLocalBusy('hermes', true, false), true, 'Hermes 本端轮次没有锁目标切换');
  assert.equal(isLocalBusy('orca', false, false), false);
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /toolSelect\.disabled = localBusy \|\| switching/);
  assert.match(view, /botSelect\.disabled = localBusy \|\| switching/);
  assert.match(view, /chatSelect\.disabled = localBusy \|\| switching/);
  assert.match(view, /sendButton\.disabled = busy \? !canStop/, '外部 working 没有继续禁发送');
  for (const guard of ['backend === view.backend', 'botId === view.selectedBotId', 'sessionId === view.selectedSessionId']) {
    assert.ok(view.includes(`view.switching || isLocallyBusy() || ${guard}`), `${guard} 仍使用旧 busy 短路`);
  }
  const menu = stripJsComments(read('src/local/hermesChatMenu.ts'));
  assert.match(menu, /const localBusy = isLocalBusy\(status\.backend, busy, status\.canCancel\)/);
  assert.match(menu, /const disabled = !available \|\| localBusy/);
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.match(rust, /can_cancel: state\.orca\.active\.is_some\(\)/);
});

test('unchanged polling messages compare equal; text, thought, tools and attachments stay substantive', () => {
  const first = message('m1', 'hello');
  assert.equal(sameMessages([first], [{ ...first }]), true);
  assert.equal(sameMessages([first], [{ ...first, text: 'changed' }]), false);
  assert.equal(sameMessages([first], [{ ...first, thought: 'thinking' }]), false);
  assert.equal(sameMessages([first], [{ ...first, tools: [{ id: 't', name: 'bash', detail: '', status: 'running' }] }]), false);
  assert.equal(sameMessages([first], [{ ...first, attachments: [{ kind: 'file', name: 'a', extension: 'ts', size: 1, path: '/tmp/a.ts' }] }]), false);
  assert.equal(sameMessages([first], [message('m2', 'hello')]), false);
});

test('Replace polling has a real no-redraw guard and target-scoped drafts', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /if \(event\.type === 'replace'\) \{ applySnapshot\(event\.snapshot\); return; \}/);
  assert.match(view, /const messagesChanged = !sameMessages\(model\.messages, snapshot\.messages\)/);
  assert.match(view, /if \(targetChanged \|\| messagesChanged \|\| streamingChanged \|\| activityChanged\) renderMessages\(\);\s*else renderPermission\(\)/, '无变化 Replace 仍整块重建消息 DOM');
  assert.match(view, /drafts\.set\(previousTarget/);
  assert.match(view, /const draft = drafts\.get\(nextTarget\)/);
  assert.match(view, /const targetChanged = previousTarget !== nextTarget/);
});

test('safe CLI argv, polling, errors and all new commands are locked in the backend', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.match(rust, /format!\("--text=\{text\}"\)/);
  assert.match(rust, /for text in \["- foo", "--help", "- 列表项", "普通文本"\]/);
  assert.match(rust, /POLL_INTERVAL: Duration = Duration::from_secs\(2\)/);
  assert.match(rust, /WAIT_TIMEOUT: Duration = Duration::from_secs\(600\)/);
  assert.match(rust, /can_apply_read\(state\.generation, generation, revision, state\.applied_revision\)/);
  assert.match(rust, /local_orca_open/);
  for (const command of ['local_chat_select_backend', 'local_orca_select_bot', 'local_orca_select_chat', 'local_orca_refresh', 'local_orca_open', 'local_orca_poll']) {
    assert.ok(read('src-tauri/src/lib.rs').includes(`local::orca_bot_chat::${command},`), `${command} 未注册`);
  }
  assert.match(read('src-tauri/src/local/mod.rs'), /pub mod orca_bot_chat;/);
});

test('old fake Hermes Bot discovery and trusted-hooks whitelist cannot come back', () => {
  const hermes = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  const orca = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.doesNotMatch(hermes, /scan_bots|bot\.json/);
  assert.doesNotMatch(hermes, /orca_bots_dir/);
  const start = hermes.indexOf('fn is_trusted_hooks_cwd_in(');
  const body = hermes.slice(start, hermes.indexOf('\n}', start));
  assert.doesNotMatch(body, /bots|starts_with/, 'trusted hooks 仍放行 Bot 目录');
  assert.doesNotMatch(orca, /read_to_string\([^\n]*bot\.json|bot\s+new-chat|new_chat/);
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.doesNotMatch(view, /Hermes Bots/);
});

test('backend switches, failed turns and closed-chat fallbacks cannot strand stale state or drafts', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.match(rust, /ensure_switch_idle\(state\.turn\.is_some\(\) \|\| state\.orca\.active\.is_some\(\)\)/, '外部 working 仍会锁死目标切换');
  assert.match(rust, /if backend == "hermes" \{[\s\S]*?hermes_acp::emit_state_sync\(app\);[\s\S]*?hermes_acp::local_hermes_state\(app\.clone\(\)\)/, '切回 Hermes 仍返回 Orca 快照');
  assert.match(rust, /state\.config\.orca_session_id = next;\s*state\.orca\.messages\.clear\(\);\s*state\.orca\.history_state\.clear\(\);/, '会话回退仍展示旧消息');
  assert.match(rust, /fn restore_failed_draft[\s\S]*?ChatEvent::RestoreDraft/, '未受理发送没有恢复完整草稿');
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /event\.type === 'restoreDraft'/);
  assert.match(view, /\.\.\.event\.images\.map/);
  assert.match(view, /\.\.\.event\.files\.map/);
});

test('legacy Bot directories are removed from every recent list and rejected as new Hermes cwd', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  const start = rust.indexOf('pub(crate) fn migrate_legacy_config(');
  const body = rust.slice(start, rust.indexOf('\n}', start));
  const retain = body.indexOf('config.recent_cwds.retain');
  const earlyReturn = body.indexOf('if !legacy');
  assert.ok(retain >= 0 && earlyReturn > retain, 'recent_cwds 仍在当前 cwd 非 Bot 目录时跳过清理');
  const hermes = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  const setStart = hermes.indexOf('pub async fn local_hermes_set_cwd(');
  const setBody = hermes.slice(setStart, hermes.indexOf('\n}', setStart));
  assert.match(setBody, /reject_legacy_bot_cwd\(Path::new\(&canonical\), &home_dir\(\)\)\?;/);
});

test('header exposes direct selection and Orca never uses new-chat', () => {
  const html = read('agent-chat.html');
  assert.match(html, /kc-tool-select[\s\S]*kc-bot-select[\s\S]*kc-chat-select[\s\S]*kc-open-orca/);
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /view\.backend === 'orca'\) \{ await refreshOrca\(\); return; \}/);
  assert.match(view, /local_orca_select_bot/);
  assert.match(view, /local_orca_select_chat/);
  assert.match(view, /local_orca_refresh/);
  assert.match(view, /isHeaderInteractive\(event\.target\)/);
  const menu = stripJsComments(read('src/local/hermesChatMenu.ts'));
  assert.match(menu, /current\.backend === 'orca' \? 'local_orca_select_chat' : 'local_hermes_set_profile'/);
  assert.doesNotMatch(menu, /bot\.json|\.orca\/bots/);
});

// The view functions themselves, lifted out of agentChatMain.ts and run against stub DOM nodes.
const VIEW_FUNCTIONS = ['isBusy', 'isLocallyBusy', 'currentModel', 'currentMode', 'selectedBot', 'fillTargetSelect', 'renderTargetOptions', 'updateComposer', 'applySnapshot', 'isHeaderInteractive', 'handleEvent'];

function functionSource(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, lost(`agentChatMain.ts 没有 ${name}`));
  const firstLineEnd = source.indexOf('\n', start + 1);
  const firstLine = source.slice(start + 1, firstLineEnd);
  if ((firstLine.match(/\{/g) ?? []).length === (firstLine.match(/\}/g) ?? []).length) return firstLine;
  const end = source.indexOf('\n}', start);
  return source.slice(start + 1, end + 2);
}

function elementStub() {
  const toggles = new Map();
  return {
    disabled: false, hidden: false, value: '', textContent: '', title: '', dataset: {}, style: {}, children: [], attrs: {}, toggles,
    classList: { toggle: (name, on) => toggles.set(name, Boolean(on)) },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll: () => [],
  };
}

async function loadView() {
  const source = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const functions = VIEW_FUNCTIONS.map((name) => functionSource(source, name));
  const modules = ['chatTarget.ts', 'types.ts'].map((rel) => pathToFileURL(path.join(ROOT, 'src/local/chat', rel)).href);
  const file = path.join(os.tmpdir(), `kc-view-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mts`);
  writeFileSync(file, `
import { isActiveConn, isLocalBusy, sameMessages, shouldAcceptSnapshot, targetKey, targetOptionsSignature } from '${modules[0]}';
import { ChatModel, chatCopy, shortCwd } from '${modules[1]}';
export ${functions.join('\nexport ')}
const elementStub = ${elementStub.toString()};
export const model = new ChatModel();
export const drafts = new Map();
export const calls = { renderMessages: 0, renderPermission: 0, renderAttachments: 0, renderStream: 0, flash: 0, applyStaticCopy: 0, autoResizeInput: 0, applyState: [] };
const elements = {};
const named = (selector) => (elements[selector] ??= elementStub());
const document = { createElement: () => ({ value: '', textContent: '' }) };
export const input = { value: '', disabled: false, placeholder: '', scrollHeight: 40, style: {} };
export const must = named;
export const toolSelect = named('.kc-tool-select'); export const botSelect = named('.kc-bot-select'); export const chatSelect = named('.kc-chat-select');
export const sendButton = named('.kc-send'); export const attachButton = named('.kc-attach'); export const attachments = elementStub();
export const openOrcaButton = named('.kc-open-orca'); export const newButton = named('.kc-new'); export const orcaTargets = named('.kc-orca-targets');
export const root = named('#agent-chat-root'); export const modelButton = named('.kc-model'); export const modeButton = named('.kc-mode');
export const cwdButton = named('.kc-cwd'); export const scroll = elementStub();
export const view = { backend: 'hermes', generation: 0, revision: 0, conn: 'idle', identity: { botName: '', cwd: '', profile: 'default' }, bots: [], chats: [],
  selectedBotId: null, selectedSessionId: null, canCancel: false, notice: null, general: true, hotkey: '', hideOnBlur: true, supported: true,
  controls: { currentModelId: '', availableModels: [], currentModeId: '', availableModes: [], configOptions: [], source: 'cached' },
  window: { width: 408, heightMode: 'auto', height: null }, recentModels: [], recentCwds: [], switching: '', armed: false, pending: [], lastHeight: 0 };
export let copy = chatCopy('zh-CN');
const emptyControls = () => ({ currentModelId: '', availableModels: [], currentModeId: '', availableModes: [], configOptions: [], source: 'cached' });
const updateCwdWidth = () => {};
const autoResizeInput = () => { calls.autoResizeInput += 1; };
const applyStaticCopy = () => { calls.applyStaticCopy += 1; };
const renderPinState = () => {};
const renderMessages = () => { calls.renderMessages += 1; };
const renderPermission = () => { calls.renderPermission += 1; };
const renderStream = () => { calls.renderStream += 1; };
const renderAttachments = () => { calls.renderAttachments += 1; };
const flash = () => { calls.flash += 1; };
const applyState = (next) => { calls.applyState.push(next); view.conn = next; };
`);
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    unlinkSync(file);
  }
}

const BOT = { id: 'bot-a', name: '小马哥', agent: 'hermes', paused: false, specialty: null, chatCount: 1, hasHome: true };
const CHATS = [{ id: 'chat-a', title: 'A', home: true, closed: false, lastActivityAt: 2, lastTurnState: 'settled' }, { id: 'chat-b', title: 'B', home: false, closed: false, lastActivityAt: 1, lastTurnState: '' }];
const snapshot = (overrides = {}) => ({
  backend: 'orca', generation: 1, revision: 1, state: 'ready', busy: false, streamingId: null, permission: null,
  identity: { botName: '小马哥', cwd: '', profile: 'default' }, messages: [], hideOnBlur: true, supported: true, locale: 'zh-CN',
  bots: [BOT], profiles: [], general: false, controls: { currentModelId: '', availableModels: [], currentModeId: '', availableModes: [], configOptions: [], source: 'unavailable' },
  window: { width: 408, heightMode: 'auto', height: null }, recentModels: [], recentCwds: [], chats: CHATS,
  selectedBotId: 'bot-a', selectedSessionId: 'chat-a', canCancel: false, notice: null, ...overrides,
});
const isToggled = (node, name) => node.toggles.get(name) === true;

test('external working keeps the Hermes/Orca, Bot and chat selects usable; local in-flight work locks them', async () => {
  const ui = await loadView();
  Object.assign(ui.view, { backend: 'orca', conn: 'working', canCancel: false, bots: [BOT], chats: CHATS, selectedBotId: 'bot-a', selectedSessionId: 'chat-a' });
  ui.updateComposer();
  assert.deepEqual([ui.toolSelect.disabled, ui.botSelect.disabled, ui.chatSelect.disabled], [false, false, false], lost('外部 working 锁死了工具/Bot/会话切换'));
  assert.equal(ui.sendButton.disabled, true, lost('外部 working 时发送键没有禁用'));
  assert.equal(isToggled(ui.sendButton, 'is-stop'), false, lost('外部 working 时发送键变成了停止键'));
  assert.equal(ui.sendButton.title, ui.copy.externalBusy, lost('外部 working 时没有提示可刷新或在 Orca 打开'));
  assert.equal(ui.attachButton.disabled, true, lost('外部 working 时仍可添加附件'));

  // The same external turn with a draft typed: still no sending, still switchable.
  ui.input.value = 'draft';
  ui.updateComposer();
  assert.equal(ui.sendButton.disabled, true, lost('外部 working 时有草稿就能发送'));
  assert.deepEqual([ui.toolSelect.disabled, ui.botSelect.disabled, ui.chatSelect.disabled], [false, false, false]);

  ui.view.canCancel = true; // A turn this app started: waiting on the real protocol with a local stop.
  ui.updateComposer();
  assert.deepEqual([ui.toolSelect.disabled, ui.botSelect.disabled, ui.chatSelect.disabled], [true, true, true], lost('本端在途请求没有锁住目标切换'));
  assert.equal(ui.sendButton.disabled, false, lost('本端在途时停止键被禁用'));
  assert.equal(isToggled(ui.sendButton, 'is-stop'), true, lost('本端在途时发送键没有切成停止'));
  assert.equal(ui.sendButton.textContent, '■');

  ui.view.canCancel = false;
  ui.view.backend = 'hermes';
  ui.updateComposer();
  assert.deepEqual([ui.toolSelect.disabled, ui.botSelect.disabled, ui.chatSelect.disabled], [true, true, true], lost('Hermes 轮次没有锁住目标切换'));
  assert.equal(isToggled(ui.sendButton, 'is-stop'), true, lost('Hermes 轮次没有停止键'));

  // Idle on Orca: targets are free, sending needs content and an unpaused Bot with a chat.
  Object.assign(ui.view, { backend: 'orca', conn: 'idle', selectedSessionId: 'chat-a' });
  ui.input.value = '';
  ui.updateComposer();
  assert.deepEqual([ui.toolSelect.disabled, ui.botSelect.disabled, ui.chatSelect.disabled], [false, false, false]);
  assert.equal(ui.sendButton.disabled, true, lost('空输入也能发送'));
  ui.input.value = 'hello';
  ui.updateComposer();
  assert.equal(ui.sendButton.disabled, false, lost('Orca 空闲时有内容却不能发送'));
  assert.equal(ui.attachButton.disabled, false, lost('Orca 空闲时不能添加附件'));
  assert.deepEqual(ui.chatSelect.children.map((option) => option.value), ['chat-a', 'chat-b'], lost('会话下拉没有列出所有未关闭会话'));
  ui.view.bots = [{ ...BOT, paused: true }];
  ui.updateComposer();
  assert.equal(ui.sendButton.disabled, true, lost('Bot 暂停时仍可发送'));
  assert.match(ui.botSelect.children[0].textContent, /已暂停/, lost('Bot 下拉没有标出暂停'));
  Object.assign(ui.view, { bots: [BOT], selectedSessionId: null });
  ui.updateComposer();
  assert.equal(ui.chatSelect.disabled, true, lost('没有选中会话时会话下拉没有禁用'));
  assert.equal(ui.sendButton.disabled, true, lost('没有选中会话时仍可发送'));

  const source = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(source, /if \(isBusy\(\)\) \{\s*if \(view\.backend !== 'orca' \|\| view\.canCancel\) void invoke\('local_hermes_cancel'\)/, lost('外部 working 时点击发送键会向本端发出取消'));
});

test('Orca drafts and pending attachments are saved and restored per chat, per Bot and per backend', async () => {
  const ui = await loadView();
  const file = (path) => ({ kind: 'file', path, name: path.split('/').pop(), extension: 'txt', size: 1 });
  const chat = (selectedSessionId, generation, selectedBotId = 'bot-a', backend = 'orca') =>
    snapshot({ backend, generation, selectedSessionId, selectedBotId, chats: backend === 'orca' ? CHATS : [] });

  ui.applySnapshot(chat('chat-a', 1));
  ui.input.value = '草稿 A';
  ui.view.pending = [file('/tmp/a.txt')];

  ui.applySnapshot(chat('chat-b', 2));
  assert.equal(ui.input.value, '', lost('切到另一个会话时带上了前一个会话的草稿'));
  assert.deepEqual(ui.view.pending, [], lost('切到另一个会话时带上了前一个会话的附件'));
  assert.deepEqual(ui.drafts.get('orca|bot-a|chat-a'), { text: '草稿 A', pending: [file('/tmp/a.txt')] }, lost('草稿没有按 targetKey 保存'));
  ui.input.value = '草稿 B';

  ui.applySnapshot(chat('chat-a', 3));
  assert.equal(ui.input.value, '草稿 A', lost('回到原会话时草稿没有恢复'));
  assert.deepEqual(ui.view.pending, [file('/tmp/a.txt')], lost('回到原会话时待发送附件没有恢复'));
  assert.equal(ui.drafts.get('orca|bot-a|chat-b').text, '草稿 B', lost('另一个会话的草稿被覆盖了'));

  ui.applySnapshot(chat('chat-b', 4));
  assert.equal(ui.input.value, '草稿 B', lost('两个会话之间的草稿串了'));
  assert.deepEqual(ui.view.pending, [], lost('待发送附件串到了别的会话'));

  // The same chat id under another Bot, and the Hermes side, are different targets.
  ui.applySnapshot(chat('chat-b', 5, 'bot-b'));
  assert.equal(ui.input.value, '', lost('另一个 Bot 的会话共用了草稿'));
  ui.input.value = 'hermes 草稿';
  ui.applySnapshot(chat(null, 6, 'bot-a', 'hermes'));
  assert.equal(ui.input.value, '', lost('Hermes 带上了 Orca 会话的草稿'));
  ui.input.value = 'hermes 草稿';
  ui.applySnapshot(chat('chat-b', 7, 'bot-a'));
  assert.equal(ui.input.value, '草稿 B', lost('切到 Hermes 后 Orca 会话草稿丢了'));
  ui.applySnapshot(chat(null, 8, 'bot-a', 'hermes'));
  assert.equal(ui.input.value, 'hermes 草稿', lost('Hermes 草稿没有按自己的 targetKey 保存'));

  // A Replace that keeps the target never touches the composer.
  ui.applySnapshot(chat('chat-a', 9, 'bot-a'));
  ui.input.value = '继续写';
  ui.applySnapshot(chat('chat-a', 10, 'bot-a'));
  assert.equal(ui.input.value, '继续写', lost('同 target 的 Replace 清空了正在输入的草稿'));
});

test('repeated composer updates never rebuild target options until a signature changes', async () => {
  const ui = await loadView();
  Object.assign(ui.view, { backend: 'orca', bots: [BOT], chats: CHATS, selectedBotId: 'bot-a', selectedSessionId: 'chat-a' });
  ui.updateComposer();
  let botRebuilds = 0;
  let chatRebuilds = 0;
  ui.botSelect.replaceChildren = (...children) => { botRebuilds += 1; ui.botSelect.children = children; };
  ui.chatSelect.replaceChildren = (...children) => { chatRebuilds += 1; ui.chatSelect.children = children; };
  for (let index = 0; index < 100; index += 1) ui.updateComposer();
  assert.deepEqual([botRebuilds, chatRebuilds], [0, 0], 'continuous input must not rebuild native options');
  ui.view.chats = CHATS.map((chat, index) => index === 0 ? { ...chat, lastTurnState: 'working' } : chat);
  ui.updateComposer();
  assert.deepEqual([botRebuilds, chatRebuilds], [1, 1], 'a real chats signature change must rebuild each target list exactly once');
  ui.view.selectedSessionId = 'chat-b';
  ui.updateComposer();
  assert.deepEqual([botRebuilds, chatRebuilds], [2, 2], 'a selection change must rebuild each target list exactly once');
});

test('an unchanged Replace snapshot does not rebuild the message list; new content does', async () => {
  const ui = await loadView();
  const messages = [message('m1', 'hello')];
  ui.applySnapshot(snapshot({ generation: 1, messages }));
  assert.equal(ui.calls.renderMessages, 1, lost('首次快照没有渲染消息'));
  const before = { ...ui.calls };
  ui.applySnapshot(snapshot({ generation: 1, revision: 2, messages: [message('m1', 'hello')] }));
  assert.equal(ui.calls.renderMessages, before.renderMessages, lost('无变化的 Replace 仍整块重建消息 DOM'));
  assert.equal(ui.calls.renderPermission, before.renderPermission + 1, lost('无变化的 Replace 没有刷新审批区'));
  assert.equal(ui.view.revision, 2, lost('无变化的 Replace 没有推进 revision'));
  ui.applySnapshot(snapshot({ generation: 1, revision: 3, messages: [message('m1', 'hello!')] }));
  assert.equal(ui.calls.renderMessages, before.renderMessages + 1, lost('内容变化的 Replace 没有重建消息'));
  const streamed = ui.calls.renderMessages;
  ui.applySnapshot(snapshot({ generation: 1, revision: 4, messages: [message('m1', 'hello!')], selectedSessionId: 'chat-b' }));
  assert.equal(ui.calls.renderMessages, streamed + 1, lost('切换 target 时没有重建消息'));
  assert.equal(ui.calls.renderAttachments >= 1, true, lost('切换 target 时没有重画附件区'));
  // A snapshot from an older target generation is dropped outright.
  const dropped = { ...ui.calls };
  ui.applySnapshot(snapshot({ generation: 0, revision: 99, messages: [message('old')] }));
  assert.deepEqual(ui.calls, dropped, lost('过期 generation 的快照被应用了'));
});

test('a double-click or drag on a header select never resets the window size or starts a drag', async () => {
  const ui = await loadView();
  const target = (tag) => ({ closest: (selector) => selector.split(',').map((item) => item.trim()).includes(tag) });
  for (const tag of ['select', 'option', 'button', 'input', 'textarea', 'a']) {
    assert.equal(ui.isHeaderInteractive(target(tag)), true, lost(`顶栏 <${tag}> 上的操作没有排除`));
  }
  assert.equal(ui.isHeaderInteractive(target('div')), false, lost('顶栏空白区域的拖动/双击被拦下了'));
  assert.equal(ui.isHeaderInteractive(null), false);
  const source = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const bind = source.slice(source.indexOf('function bindDom(): void {'));
  assert.match(bind, /header\.addEventListener\('mousedown', \(event\) => \{\s*if \(event\.button !== 0 \|\| isHeaderInteractive\(event\.target\)\) return;/, lost('顶栏按下拖动没有排除交互控件'));
  assert.match(bind, /header\.addEventListener\('dblclick', \(event\) => \{\s*if \(isHeaderInteractive\(event\.target\)\) return;\s*void resetSize\(\);/, lost('顶栏双击没有排除交互控件就复位窗口尺寸'));
  const html = read('agent-chat.html');
  assert.match(html, /<select[^>]*class="kc-tool-select"/, lost('顶栏没有工具直选下拉'));
  assert.match(html, /<select[^>]*class="[^"]*\bkc-bot-select\b[^"]*"/);
  assert.match(html, /<select[^>]*class="[^"]*\bkc-chat-select\b[^"]*"/);
});

test('no module rediscovers Bots by scanning directories or opens a chat through new-chat', () => {
  const production = ['src-tauri/src', 'src'].flatMap((dir) => walk(dir)).filter((file) => /\.(rs|ts)$/.test(file) && !file.endsWith('.d.ts'));
  const offenders = production.filter((file) => /scan_bots|orca_bots_dir|\bnew[-_]chat\b/.test(read(file)));
  assert.deepEqual(offenders, [], lost(`旧 Bot 目录假冒链路或 new-chat 回流：${offenders.join(', ')}`));
  const readers = production.filter((file) => /read_to_string\([^)]*bot\.json/.test(read(file)));
  assert.deepEqual(readers, [], lost(`有模块直接读取 bot.json：${readers.join(', ')}`));
});

function walk(relative) {
  const absolute = path.join(ROOT, relative);
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(relative, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(rel);
    return entry.isFile() ? [rel] : [];
  });
}

test('recent-cwd cleanup and the cwd rejection keep legacy Bot directories out unconditionally', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  const start = rust.indexOf('pub(crate) fn migrate_legacy_config(');
  const body = rust.slice(start, rust.indexOf('\n}', start));
  assert.match(body, /^\s*config\.recent_cwds\.retain\(\|cwd\| !is_legacy_bot_path\(cwd, home\)\);/m, lost('recent_cwds 不再无条件清理旧 Bot 目录'));
  const legacy = rust.slice(rust.indexOf('pub(crate) fn is_legacy_bot_path('), rust.indexOf('pub(crate) fn reject_legacy_bot_cwd('));
  assert.match(legacy, /starts_with\(home\.join\("\.orca"\)\.join\("bots"\)\)/, lost('旧 Bot 目录判定不再按 ~/.orca/bots 前缀'));
  const hermes = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  const setStart = hermes.indexOf('pub async fn local_hermes_set_cwd(');
  const setBody = hermes.slice(setStart, hermes.indexOf('\n}', setStart));
  assert.match(setBody, /reject_legacy_bot_cwd\(Path::new\(&canonical\), &home_dir\(\)\)\?;/, lost('local_hermes_set_cwd 不再拒绝旧 Bot 目录'));
  assert.ok(setBody.indexOf('reject_legacy_bot_cwd') < setBody.indexOf('s.client.take()'), lost('旧 Bot 目录检查晚于重启 Hermes 进程'));
});

test('Orca error banner keeps the real notice and offers refresh instead of Hermes reconnect copy', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const start = view.indexOf('function applyState(');
  const body = view.slice(start, view.indexOf('\n}', start));
  assert.match(body, /notice\?\.message \?\? \(view\.backend === 'orca' \? copy\.orcaOffline : copy\.offline\)/, 'Orca 错误横幅没有保留真实 notice');
  assert.match(body, /reconnectButton\.textContent = view\.backend === 'orca' \? copy\.refreshChats : copy\.reconnect/, 'Orca 按钮仍显示 Hermes 立即重连');
  const types = read('src/local/chat/types.ts');
  assert.match(types, /orcaOffline: 'Orca 未连接或返回错误'/);
});

test('stale reads, missing requestId and CLI envelopes are handled on the guarded paths', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  // A read that outlived its target must not write messages, history or state for the new target.
  assert.match(rust, /if !can_apply_read\(state\.generation, generation, revision, state\.applied_revision\) \{\s*return false;/, lost('过期 read 仍会覆盖新 target 的消息'));
  const readFn = rust.slice(rust.indexOf('fn read_and_commit('), rust.indexOf('pub(crate) fn select_bot('));
  assert.match(readFn, /if !current \{\s*return Err\("discarded stale Orca read"\.into\(\)\);/, lost('过期 read 仍把 Orca 快照交给新 target 调用方'));
  const early = readFn.slice(readFn.indexOf('let Some(session) = session else {'));
  assert.match(early, /if state\.generation == generation \{\s*state\.orca\.messages\.clear\(\);/, lost('过期 generation 仍会清空新 target 的消息'));
  // An accepted send without a requestId must not restore and risk a duplicate send; wait uses the structured evaluator.
  const flow = rust.slice(rust.indexOf('fn send_flow('), rust.indexOf('fn finish_turn('));
  assert.match(flow, /extract_send_request_id\(&value\)/, lost('send 没有使用嵌套回执提取'));
  assert.match(flow, /accepted_without_request_id\(&value\)/, lost('accepted 缺 requestId 没有单独识别'));
  assert.match(flow, /finish_accepted_untracked\(&app, id, generation\)/, lost('accepted 缺 requestId 被误当发送失败'));
  assert.match(flow, /evaluate_wait_result\(&value\)/, lost('wait 没有使用结构化结果判定'));
  assert.doesNotMatch(flow, /accepted_without_request_id[\s\S]{0,240}restore_failed_draft/, lost('accepted 缺 requestId 仍恢复草稿，可能诱发重复发送'));
});

test('bubble session key is opaque across the real companion label resolver', async () => {
  const rust = read('src-tauri/src/local/orca_bot_chat.rs');
  const session = /ORCA_AGENT_SESSION: &str = "([^"]+)"/.exec(rust)?.[1];
  assert.equal(session, 'sess_0c0ab07c4a70');
  assert.doesNotMatch(rust, /format!\("orca-bot-chat:/);
  const labels = await import('../src/agentCompanionLabel.ts');
  assert.equal(labels.isOpaqueSessionId(session), true);
  assert.equal(labels.resolveDisplayLabel(session, 'KuroCat 改造人 · 飞书私聊', session), 'KuroCat 改造人 · 飞书私聊');
});

test('completed tool history collapses to content while active work gets one compact status', () => {
  const tools = Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, name: 'bash', detail: '', status: 'completed' }));
  const completed = { ...message('m1', '正文'), tools };
  assert.equal(assistantTaskStatus(completed, { live: false, isLatestAssistant: true, conn: 'ready', backend: 'orca' }), null);
  assert.equal(hasVisibleMessageContent(completed, { live: false, isLatestAssistant: true, conn: 'ready', backend: 'orca' }), true);
  const history = { ...message('tools-only', ''), tools };
  assert.equal(assistantTaskStatus(history, { live: false, isLatestAssistant: true, conn: 'ready', backend: 'orca' }), null);
  assert.equal(hasVisibleMessageContent(history, { live: false, isLatestAssistant: true, conn: 'ready', backend: 'orca' }), false);
  const running = { ...history, tools: [{ id: 'r', name: 'bash', detail: '', status: 'running' }] };
  assert.equal(assistantTaskStatus(running, { live: false, isLatestAssistant: true, conn: 'working', backend: 'orca' }), 'running');
  const pending = { ...history, tools: [{ id: 'p', name: 'bash', detail: '', status: 'pending' }] };
  assert.equal(assistantTaskStatus(pending, { live: false, isLatestAssistant: true, conn: 'waiting', backend: 'hermes' }), 'pending');
  assert.equal(assistantTaskStatus(completed, { live: true, isLatestAssistant: true, conn: 'working', backend: 'hermes' }), null);
  assert.equal(assistantTaskStatus(message('new', ''), { live: true, isLatestAssistant: true, conn: 'busy', backend: 'orca' }), 'running');
  assert.equal(hasVisibleMessageContent({ ...message('user', ''), role: 'user' }, { live: false, isLatestAssistant: false, conn: 'ready' }), true);
});

test('message activity changes repaint once, while unchanged ready polling still preserves the DOM', async () => {
  const ui = await loadView();
  const messages = [message('m1', '')];
  ui.applySnapshot(snapshot({ generation: 1, state: 'working', streamingId: 'm1', messages }));
  const initial = ui.calls.renderMessages;
  ui.applySnapshot(snapshot({ generation: 1, revision: 2, state: 'ready', streamingId: null, messages }));
  assert.equal(ui.calls.renderMessages, initial + 1, lost('working→ready 没有清理任务状态'));
  ui.applySnapshot(snapshot({ generation: 1, revision: 3, state: 'ready', streamingId: null, messages }));
  assert.equal(ui.calls.renderMessages, initial + 1, lost('ready→ready 无变化轮询仍重建 DOM'));
  ui.applySnapshot(snapshot({ generation: 1, revision: 4, state: 'working', streamingId: 'm1', messages }));
  assert.equal(ui.calls.renderMessages, initial + 2, lost('streamingId 变化没有触发重绘'));
});

test('Hermes Done followed by Status(ready) clears task activity without redrawing duplicate ready states', async () => {
  const ui = await loadView();
  ui.view.conn = 'working';
  ui.model.load([{ ...message('m1', ''), tools: [{ id: 't1', name: 'bash', detail: '', status: 'completed' }] }], 'm1');
  ui.handleEvent({ type: 'done', message: ui.model.messages[0], stopReason: 'error' });
  const afterDone = ui.calls.renderMessages;
  ui.handleEvent({ type: 'status', state: 'ready' });
  assert.equal(ui.calls.renderMessages, afterDone + 1, lost('Status(ready) 没有重绘清理任务状态'));
  ui.handleEvent({ type: 'status', state: 'ready' });
  assert.equal(ui.calls.renderMessages, afterDone + 1, lost('重复 ready 状态仍触发消息重绘'));
});

test('chat renderer uses one task status and no static tool list', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.doesNotMatch(view, /for \(const tool of message\.tools\)/);
  assert.match(view, /assistantTaskStatus\(message, \{ live, isLatestAssistant:/);
  assert.match(view, /hasVisibleMessageContent\(message, \{/);
  assert.match(view, /el\('div', 'kc-task-status'\)/);
  assert.match(view, /targetChanged \|\| messagesChanged \|\| streamingChanged \|\| activityChanged/);
  const css = read('src/local/chat/agentChat.css');
  assert.doesNotMatch(css, /\.kc-tools\b|\.kc-tool-label|\.kc-tool-state|\.kc-tool\[/);
  assert.match(css, /\.kc-task-status/);
  assert.match(css, /\.kc-task-dot/);
});

// ---- Item 192: external working follow-up polling and the Orca-side draft restore ----

test('local_orca_poll is a registered blocking command that reads the current target and refuses other backends', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.match(rust, /fn require_orca_backend\(\) -> Result<\(\), String> \{\s*hermes_acp::with_state\(\|state\| \{\s*if state\.config\.backend == "orca" \{ Ok\(\(\)\) \} else \{ Err\("Orca backend is not selected"\.into\(\)\) \}\s*\}\)\s*\}/, lost('poll 没有拒绝非 Orca 后端'));
  const poll = rust.slice(rust.indexOf('pub(crate) fn poll('), rust.indexOf('fn set_ready('));
  assert.match(poll, /require_orca_backend\(\)\?;\s*let generation = hermes_acp::with_state\(\|state\| state\.generation\);\s*read_and_commit\(app, generation, None\)/, lost('poll 没有按当前 generation 做一次可丢弃的读取'));
  assert.match(rust, /pub async fn local_orca_poll\(app: AppHandle\) -> Result<HermesChatState, String> \{\s*tauri::async_runtime::spawn_blocking\(move \|\| poll\(&app\)\)\s*\.await\s*\.map_err\(\|error\| format!\("Orca poll task failed: \{error\}"\)\)\?/, lost('local_orca_poll 没有放到阻塞线程'));
  assert.equal(rust.match(/local_orca_poll\(/g).length, 1, lost('local_orca_poll 不止定义了一次'));
  assert.ok(read('src-tauri/src/lib.rs').includes('local::orca_bot_chat::local_orca_poll,'), lost('lib.rs 没有注册 local_orca_poll'));
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.equal(view.match(/invoke<HermesChatState>\('local_orca_poll'\)/g).length, 1, lost('前端调用 local_orca_poll 的地方不是恰好一处'));
  assert.match(view, /if \(view\.externalPollTimer\) return;\s*view\.externalPollTimer = window\.setInterval\(\(\) => \{ void pollExternalWorking\(\); \}, 3000\);/, lost('外部跟进不是 3 秒一次'));
  assert.doesNotMatch(view, /local_orca_refresh[\s\S]{0,200}setInterval|setInterval\([^\n]*local_orca_refresh/, lost('定时器改成了走 refresh 而不是 poll'));
});

test('selecting the Orca backend recycles an idle Hermes client before persisting', () => {
  const orca = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  const select = orca.slice(orca.indexOf('pub(crate) fn select_backend('), orca.indexOf('fn require_orca_backend('));
  assert.match(select, /begin_target\(&backend\)\?;\s*if backend == "orca" \{\s*hermes_acp::recycle_client\(app, "backend_orca"\);\s*\}\s*hermes_acp::persist\(\);\s*set_ready\(app\);/, lost('切到 Orca 时没有回收 Hermes client'));
  const rust = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  const recycle = rust.slice(rust.indexOf('pub(crate) fn recycle_client('), rust.indexOf('fn should_recycle_hidden('));
  const claim = recycle.indexOf('s.client.take()');
  const stop = recycle.indexOf('client.stop();');
  assert.ok(claim >= 0 && stop > recycle.indexOf('let Some(client) = client else { return false };') && recycle.indexOf('let Some(client)') > claim, lost('recycle_client 在 STATE 锁内 stop 子进程或没有先摘下 client'));
  assert.match(recycle, /if with_state\(\|s\| s\.config\.backend == "hermes"\) \{\s*set_state\(app, "offline"\);\s*emit_state_sync\(app\);\s*\}/, lost('回收后 Hermes 后端没有回到 offline'));
  assert.match(recycle, /if !can_recycle_client\(s\.turn\.is_some\(\), s\.permission\.is_some\(\)\) \{\s*return None;/, lost('有在途轮次或审批时也回收了 client'));
});

test('a failed Orca send publishes the corrected snapshot before the draft event, which carries no rollback ids', () => {
  const rust = stripJsComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  const restoreStart = rust.indexOf('fn restore_failed_draft(');
  assert.ok(restoreStart >= 0, lost('没有 restore_failed_draft'));
  const restore = rust.slice(restoreStart, rust.indexOf('\n}', restoreStart) + 2);
  assert.match(restore, /if state\.generation != generation \{\s*return false;\s*\}/, lost('过期的草稿恢复没有按 generation 丢弃'));
  assert.match(restore, /let Some\(active\) = state\.orca\.active\.take\(\)\.filter\(\|active\| active\.id == id\) else \{\s*return false;\s*\};\s*remove_optimistic\(&mut state\.orca\.messages, &active\.optimistic_ids\);/, lost('恢复草稿前没有移除乐观消息'));
  assert.match(restore, /emit_agent\(app, "error", None\);\s*emit\(app\);\s*hermes_acp::emit_chat\(app, &hermes_acp::ChatEvent::RestoreDraft \{ text: draft\.0, images: draft\.1, files: draft\.2, message: error\.message, rollback_ids: Vec::new\(\) \}\);/, lost('Orca 路径没有先发 Replace 快照再发带空 rollback_ids 的 RestoreDraft'));
  assert.equal(rust.match(/rollback_ids: Vec::new\(\)/g).length, 1, lost('Orca 路径开始传非空回滚 ID'));
});

test('an Orca RestoreDraft restores text, four images and eight files without redrawing or touching the streaming message', async () => {
  const ui = await loadView();
  Object.assign(ui.view, { backend: 'orca', conn: 'working' });
  ui.model.load([{ ...message('u-1'), role: 'user' }, message('m-1'), message('m-9')], 'm-9', { title: 'Bash', detail: 'ls' });
  const images = Array.from({ length: 4 }, (_, index) => ({ mimeType: 'image/png', data: 'AAAA', name: `p${index}.png`, size: 10 }));
  const files = Array.from({ length: 8 }, (_, index) => ({ name: `f${index}.txt`, extension: 'txt', size: 1, mimeType: 'text/plain', path: `/tmp/f${index}.txt`, uri: `file:///tmp/f${index}.txt` }));
  const before = { ...ui.calls };
  ui.handleEvent({ type: 'restoreDraft', text: '草稿', images, files, message: 'cli failed', rollbackIds: [] });
  assert.equal(ui.calls.renderMessages, before.renderMessages, lost('空 rollbackIds 的 RestoreDraft 重绘了消息列表'));
  assert.equal(ui.calls.renderStream, before.renderStream, lost('空 rollbackIds 的 RestoreDraft 触发了流式重绘'));
  assert.deepEqual([ui.model.streamingId, ui.model.messages.length], ['m-9', 3], lost('空 rollbackIds 的 RestoreDraft 动了 streamingId 或消息'));
  assert.deepEqual([ui.input.value, ui.view.pending.length], ['草稿', 12], lost('RestoreDraft 没有恢复文字与 4 图 + 8 文件'));
  assert.deepEqual(ui.view.pending.slice(0, 4).map((item) => item.kind), ['image', 'image', 'image', 'image']);
  assert.deepEqual(ui.view.pending.slice(4).map((item) => item.path), files.map((item) => item.path));
  assert.equal(ui.calls.renderAttachments, before.renderAttachments + 1, lost('RestoreDraft 没有重画附件区'));
  assert.equal(ui.calls.flash, before.flash + 1, lost('RestoreDraft 没有提示失败'));
  // Orca never hands rollback ids to the view; the view treats a missing field like an empty list.
  assert.equal(shouldPollExternalWorking({ visible: true, backend: 'orca', conn: 'working', canCancel: false }), true);
  ui.handleEvent({ type: 'restoreDraft', text: '旧后端', images: [], files: [], message: 'old' });
  assert.equal(ui.model.streamingId, 'm-9', lost('缺少 rollbackIds 的 RestoreDraft 清掉了 streamingId'));
});

// ---- Batch 2 (item 192): target option signature ----

test('the target option signature changes only when bots, chats or the selection change', () => {
  const base = { bots: [BOT], chats: CHATS, selectedBotId: 'bot-a', selectedSessionId: 'chat-a' };
  assert.equal(targetOptionsSignature(base), targetOptionsSignature({ ...base }), '同一组目标得到了不同签名');
  assert.notEqual(targetOptionsSignature(base), targetOptionsSignature({ ...base, chats: [...CHATS, { ...CHATS[0], id: 'chat-c' }] }), '新增会话没有改变签名');
  assert.notEqual(targetOptionsSignature(base), targetOptionsSignature({ ...base, bots: [{ ...BOT, paused: true }] }), 'Bot 暂停状态没有改变签名');
  assert.notEqual(targetOptionsSignature(base), targetOptionsSignature({ ...base, selectedSessionId: 'chat-b' }), '切换会话没有改变签名');
  assert.notEqual(targetOptionsSignature(base), targetOptionsSignature({ ...base, selectedBotId: 'bot-b' }), '切换 Bot 没有改变签名');
  assert.equal(targetOptionsSignature({ chats: CHATS }), targetOptionsSignature({ bots: [], chats: CHATS, selectedBotId: null, selectedSessionId: null }), '缺省字段没有归一化');
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const render = view.slice(view.indexOf('function renderTargetOptions('), view.indexOf('\n}', view.indexOf('function renderTargetOptions(')));
  assert.match(render, /const signature = targetOptionsSignature\(view\);\s*if \(signature === view\.targetOptionsSignature\) return;\s*view\.targetOptionsSignature = signature;\s*fillTargetSelect\(botSelect,[\s\S]*?fillTargetSelect\(chatSelect,/, '目标下拉没有按签名决定是否重建');
  assert.match(view, /function updateComposer\(\): void \{[\s\S]*?renderTargetOptions\(\);/, 'updateComposer 没有经过签名判定');
  assert.doesNotMatch(view, /fillTargetSelect\(botSelect[\s\S]{0,80}\n\s*fillTargetSelect\(chatSelect[^)]*\);\s*\n\s*\}\s*\n\s*for \(const button/, 'updateComposer 仍无条件重建目标下拉');
});
