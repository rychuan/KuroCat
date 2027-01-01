import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripJsComments } from './strip-js-comments.mjs';
import { HEAD_CHAT_TAP, HeadTapTracker } from '../src/local/headChatTap.ts';
import { parseInline, parseMarkdown } from '../src/local/chat/markdown.ts';
import { ChatModel, FILE_LIMIT, IMAGE_LIMITS, INLINE_FILE_BYTES, attachmentFromDataUrl, chatCopy, formatBytes, identityLabel, imageRejection, isBinaryFile, shortCwd, statusLabel } from '../src/local/chat/types.ts';

// The Hermes chat window: a double-click on the cat's head opens it, a resident `hermes acp`
// answers, and every reply is rendered as text. The rules that can be checked without a window
// are here; the Rust side (protocol, approvals, placement) is tested in hermes_acp.rs and chat_window.rs.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `Hermes 对话框丢了：${what}`;

const STATUS = {
  backend: 'hermes', supported: true, availability: 'idle', message: '', identity: { botName: '', cwd: '', profile: 'default' },
  bots: [], profiles: [], askEnabled: true, hideOnBlur: true, general: true, messageCount: 0,
  chats: [], selectedBotId: null, selectedSessionId: null, canCancel: false,
};

function assistant(id) {
  return { id, role: 'assistant', text: '', imageCount: 0, attachments: [], thought: null, tools: [], at: 2 };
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

test('an edge-docked double-click only restores the desktop in either event order', () => {
  for (const order of ['clicks-first', 'restore-first']) {
    const tracker = new HeadTapTracker();
    let docked = true;
    let chatOpens = 0;
    const results = [];
    const tap = (at, x = 100, y = 100) => {
      const opened = tracker.tap(at, x, y, 'head', !docked);
      if (opened) chatOpens += 1;
      results.push(opened);
      return opened;
    };
    const restore = (at) => {
      tracker.suppressRestoredDoubleTap(at, 100, 100);
      docked = false;
    };

    tap(1000);
    if (order === 'clicks-first') {
      tap(1200);
      restore(1210);
      tap(1216); // The native echo of the second click may arrive after dblclick.
    } else {
      restore(1200);
      // The restoring dblclick has already made docked false: the second click's late native
      // report is consumed by the one-shot marker, and the report after it starts a fresh pair
      // instead of completing one with the echo.
      assert.equal(tap(1205), false, lost('restore-first 的迟到原生回声被算成了一次点击'));
      assert.equal(tap(1265, 102, 101), false, lost('restore-first 的回声和下一路上报凑成了双击'));
    }
    assert.equal(docked, false, lost(`${order} 没有回桌面`));
    assert.equal(chatOpens, 0, lost(`${order} 的还原本击触发了 Agent Chat`));
    assert.deepEqual(results, [false, false, false], lost(`${order} 的某一下点击被算成了双击`));
  }
});

test('an edge-docked double-click on the head never opens chat; the next one on the desktop does', () => {
  // Item 189: while the cat is docked to an edge, both reports of each click are ineligible and
  // the browser dblclick restores the desktop. Nothing in that gesture may open Agent Chat.
  const tracker = new HeadTapTracker();
  let docked = true;
  let chatOpens = 0;
  const tap = (at, x = 100, y = 100) => {
    const opened = tracker.tap(at, x, y, 'head', !docked);
    if (opened) chatOpens += 1;
    return opened;
  };
  assert.equal(tap(1000), false, lost('收边状态下的第一下就算进了双击'));
  assert.equal(tap(1004), false, lost('收边状态下第一下点击的第二路上报没有作废'));
  assert.equal(tap(1200), false, lost('收边状态下的第二下就算进了双击'));
  assert.equal(tap(1203), false, lost('收边状态下第二下点击的第二路上报没有作废'));
  assert.equal(chatOpens, 0, lost('收边状态双击猫头弹出了 Agent Chat'));

  tracker.suppressRestoredDoubleTap(1210, 100, 100); // handleCanvasDblClick, then setAllPeekEdge('none')
  docked = false;
  assert.equal(tap(1216), false, lost('还原本击的迟到原生回声被算成了一次点击'));
  assert.equal(chatOpens, 0, lost('回桌面的双击触发了 Agent Chat'));
  // A single click soon after restoring must not pair with the restoring gesture's echo.
  assert.equal(tap(1300), false, lost('还原后紧接着的一次单击和回声凑成了双击'));
  assert.equal(chatOpens, 0, lost('还原后紧接着的一次单击弹出了 Agent Chat'));

  // Back on the desktop: a double-click at the very same spot opens the chat, once.
  assert.equal(tap(2000), false, lost('回桌面后的第一下就算进了双击'));
  assert.equal(tap(2200), true, lost('回桌面后再次双击猫头没有弹出 Agent Chat'));
  assert.equal(tap(2300), false, lost('弹窗之后的第三下又算进了一对'));
  assert.equal(chatOpens, 1, lost('回桌面后的双击弹窗次数不对'));

  // Restoring while docked twice in a row stays silent both times.
  for (const round of [1, 2]) {
    docked = true;
    assert.equal(tap(3000 * round), false);
    assert.equal(tap(3000 * round + 200), false);
    tracker.suppressRestoredDoubleTap(3000 * round + 210, 100, 100);
    docked = false;
    assert.equal(tap(3000 * round + 216), false, lost(`第 ${round} 次还原后的迟到回声被算成了一次点击`));
    assert.equal(tap(3000 * round + 300), false, lost(`第 ${round} 次还原后的单击和回声凑成了双击`));
  }
  assert.equal(chatOpens, 1, lost('再次收边还原时弹出了 Agent Chat'));
});

test('a head tap is eligible only on the desktop and outside privacy mode', () => {
  const main = stripJsComments(read('src/main.ts'));
  const header = 'function headChatTapEligible(): boolean {';
  const start = main.indexOf(header);
  assert.ok(start >= 0, lost('main.ts 没有 headChatTapEligible'));
  const body = main.slice(start + header.length, main.indexOf('\n}', start));
  const flat = body.replace(/\s+/g, ' ');
  assert.match(flat, /!privacyActive/, lost('头部双击判定丢了隐私模式条件'));
  assert.match(flat, /currentPeekEdge === 'none'/, lost('头部双击判定丢了收边状态条件'));
  assert.match(flat, /\(engine\?\.getPeekEdge\(\) \?\? 'none'\) === 'none'/, lost('头部双击判定丢了 2D 引擎的收边状态'));
  assert.match(flat, /\(engine3d\?\.getPeekEdge\(\) \?\? 'none'\) === 'none'/, lost('头部双击判定丢了 3D 引擎的收边状态'));
  assert.match(flat, /^ return !privacyActive && currentPeekEdge === 'none'/, lost('隐私与收边条件没有以 && 串联'));

  // The same body, run against every state: any state other than the desktop keeps the chat closed.
  const eligible = new Function('privacyActive', 'currentPeekEdge', 'engine', 'engine3d', body);
  const dockedAt = (edge) => ({ getPeekEdge: () => edge });
  assert.equal(eligible(false, 'none', dockedAt('none'), dockedAt('none')), true, lost('桌面状态下头部双击被拦下了'));
  assert.equal(eligible(false, 'none', undefined, undefined), true, lost('引擎还没建好时头部双击被拦下了'));
  assert.equal(eligible(true, 'none', dockedAt('none'), dockedAt('none')), false, lost('隐私模式下头部双击还能弹窗'));
  for (const edge of ['left', 'right']) {
    assert.equal(eligible(false, edge, dockedAt('none'), dockedAt('none')), false, lost(`前端收边（${edge}）时头部双击还能弹窗`));
    assert.equal(eligible(false, 'none', dockedAt(edge), dockedAt('none')), false, lost(`2D 引擎收边（${edge}）时头部双击还能弹窗`));
    assert.equal(eligible(false, 'none', dockedAt('none'), dockedAt(edge)), false, lost(`3D 引擎收边（${edge}）时头部双击还能弹窗`));
  }
});

test('a normal desktop double-click and the next one after restoring still open chat', () => {
  const normal = new HeadTapTracker();
  assert.equal(normal.tap(1000, 100, 100, 'head', true), false);
  assert.equal(normal.tap(1200, 100, 100, 'head', true), true, lost('正常桌面双击没有弹窗'));

  const restored = new HeadTapTracker();
  restored.tap(1000, 100, 100, 'head', false);
  restored.tap(1200, 100, 100, 'head', false);
  restored.suppressRestoredDoubleTap(1210, 100, 100);
  // No delayed native echo: the one-shot marker must not leak into the next gesture.
  assert.equal(restored.tap(1400, 100, 100, 'head', true), false);
  assert.equal(restored.tap(1600, 100, 100, 'head', true), true, lost('回桌面后的下一次双击被锁死'));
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
  assert.deepEqual(parseMarkdown('# Title\n1. first\n2. second\n> note\n| A | B |\n| --- | --- |\n| 1 | 2 |'), [
    { type: 'heading', level: 1, children: [{ type: 'text', text: 'Title' }] },
    { type: 'ol', items: [[{ type: 'text', text: 'first' }], [{ type: 'text', text: 'second' }]] },
    { type: 'quote', children: [{ type: 'text', text: 'note' }] },
    { type: 'table', headers: [[{ type: 'text', text: 'A' }], [{ type: 'text', text: 'B' }]], rows: [[[{ type: 'text', text: '1' }], [{ type: 'text', text: '2' }]]] },
  ], lost('标题/有序列表/引用/表格解析变了'));
  assert.deepEqual(parseInline('*em* ~~old~~ [ok](https://example.com) [bad](javascript:alert(1))'), [
    { type: 'em', text: 'em' },
    { type: 'text', text: ' ' },
    { type: 'del', text: 'old' },
    { type: 'text', text: ' ' },
    { type: 'link', text: 'ok', href: 'https://example.com/' },
    { type: 'text', text: ' ' },
    { type: 'text', text: '[bad](javascript:alert(1' },
    { type: 'text', text: '))' },
  ].reduce((acc, cur) => {
    const prev = acc[acc.length - 1];
    if (prev && prev.type === 'text' && cur.type === 'text') prev.text += cur.text;
    else acc.push({ ...cur });
    return acc;
  }, []), lost('行内样式或安全链接校验变了'));
});

test('the chat window builds its content from text nodes only', () => {
  for (const rel of ['src/local/chat/agentChatMain.ts', 'src/local/chat/markdown.ts', 'src/local/chat/types.ts', 'src/local/headChatTap.ts', 'src/local/hermesChatMenu.ts', 'src/local/strings.ts']) {
    const code = stripJsComments(read(rel));
    assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/, lost(`${rel} 开始拼 HTML 了`));
    assert.doesNotMatch(code, /window\.confirm\(|window\.alert\(|(?<![.\w])(?:confirm|alert)\s*\(/, lost(`${rel} 用了 WKWebView 会静默吞掉的 confirm/alert`));
  }
  const html = read('agent-chat.html');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, lost('agent-chat.html 里出现了内联事件'));
  assert.doesNotMatch(html, /kc-meta-hints|class="kc-meta"/, lost('底部快捷键提示区没有去掉'));
  assert.match(html, /class="kc-btn is-icon kc-pin"/, lost('头部缺少钉住按钮'));
  assert.match(html, /<script type="module" src="\/src\/local\/chat\/agentChatMain\.ts"><\/script>/, lost('浮窗入口没有加载 agentChatMain.ts'));
  assert.match(html, /id="agent-chat-root"/);
  assert.match(html, /kc-tool-select[\s\S]*kc-bot-select[\s\S]*kc-chat-select/, lost('顶部缺少工具、Bot 或会话直选'));
  assert.doesNotMatch(html, /type="file"|🎤|microphone/i, lost('旧文件输入或麦克风还在'));
  assert.match(html, /class="kc-composer-box"[\s\S]*class="kc-input"[\s\S]*class="kc-toolbar"/, lost('多行输入与操作栏不在同一个圆角盒里'));
  assert.match(html, /class="kc-toolbar-left"[\s\S]*kc-attach[\s\S]*kc-mode[\s\S]*kc-cwd[\s\S]*class="kc-toolbar-right"[\s\S]*kc-model[\s\S]*kc-send/, lost('底部操作栏左右分区或顺序变了'));
  assert.match(html, /class="kc-btn is-icon kc-pin"[\s\S]*<svg[\s\S]*<path d="M8 9\.5v4"/, lost('现网 SVG 图钉被替换成了字符'));
  assert.match(html, /class="kc-cwd-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="13" height="13"/, lost('目录芯片没有使用内联 SVG 文件夹图标'));
  assert.doesNotMatch(html, /kc-cwd-icon[^>]*>⌁/, lost('目录芯片仍在使用字符图标'));
  const directions = [...html.matchAll(/class="kc-resize" data-direction="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(directions, ['North', 'South', 'East', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest'], lost('八向缩放热区不完整'));
  const chatMain = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(chatMain, /startDragging\(/, lost('浮窗没有接入窗口拖动'));
  assert.match(chatMain, /local_hermes_set_hide_on_blur/, lost('钉住按钮没有持久化失焦行为'));
});

test('streamed updates fold into the message that is streaming', () => {
  const model = new ChatModel();
  assert.equal(model.load([{ ...assistant('old'), text: 'earlier', thought: 'kept', tools: [{ id: 't', name: 'Bash', detail: '', status: 'done' }] }]), 'messages');
  assert.deepEqual([model.messages.length, model.busy], [1, false]);
  assert.equal(model.apply({ type: 'turn', user: { id: 'u1', role: 'user', text: 'hi', imageCount: 2, attachments: [], thought: null, tools: [], at: 1 }, assistant: assistant('m1') }), 'messages');
  assert.deepEqual([model.messages.length, model.busy, model.streamingId], [3, true, 'm1']);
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
  assert.deepEqual([model.busy, model.streamingId, model.messages.length, model.messages[2]], [false, null, 3, final]);
  assert.equal(model.apply({ type: 'done', message: { ...assistant('m9'), text: 'late' }, stopReason: 'cancelled' }), 'messages');
  assert.equal(model.messages[3].text, 'late', lost('收尾时还没入列的消息丢了'));
  assert.equal(model.apply({ type: 'error', message: 'hermes acp exited' }), 'messages');
  assert.equal(model.lastError, 'hermes acp exited');
  assert.equal(model.apply({ type: 'info', title: 'T', used: 5, size: 9 }), 'info');
  assert.deepEqual(model.info, { title: 'T', used: 5, size: 9 });
  assert.equal(model.apply({ type: 'status', state: 'working' }), 'status');
  model.load([{ ...assistant('m-live'), text: 'hel' }], 'm-live', { title: 'Bash', detail: 'ls' });
  assert.deepEqual([model.busy, model.streamingId, model.permission], [true, 'm-live', { title: 'Bash', detail: 'ls' }]);
  assert.equal(model.apply({ type: 'delta', id: 'm-live', text: 'lo' }), 'stream');
  assert.equal(model.messages[0].text, 'hello', lost('重开恢复流式状态后增量丢失'));
  model.load([]);
  assert.deepEqual([model.messages.length, model.lastError, model.permission, model.streamingId], [0, null, null, null]);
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
    const bots = [{ id: 'bot-1', name: '小马哥', agent: 'hermes', paused: false }, { id: 'bot-2', name: '改造人', agent: 'antigravity', paused: true }];
    assert.equal(menu.identitySelection({ ...STATUS, general: true }), '', lost('通用助手没有对应到第一项'));
    assert.equal(menu.identitySelection({ ...STATUS, general: false, bots, identity: { ...STATUS.identity, cwd: '/Users/u/.orca/bots/bot-2' } }), menu.CUSTOM_IDENTITY, lost('旧 Bot 目录又回到了 Hermes 身份'));
    assert.equal(menu.identitySelection({ ...STATUS, general: false, bots, identity: { ...STATUS.identity, cwd: '/tmp/x' } }), menu.CUSTOM_IDENTITY, lost('其它目录没有落到自定义'));
    assert.equal(menu.identitySelection({ ...STATUS, backend: 'orca', bots, selectedBotId: 'bot-2' }), 'bot-2', lost('Orca Bot ID 没有对应到自己的选项'));
    assert.equal(menu.menuMessage({ ...STATUS }), '', lost('一切正常时也显示了提示'));
    assert.equal(menu.menuMessage({ ...STATUS, askEnabled: false }), copy.askOffBody);
    assert.equal(menu.menuMessage({ ...STATUS, askEnabled: false, message: 'save failed' }), 'save failed', lost('审批关闭时把报错消息盖住了'));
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
  for (const command of ['local_chat_toggle', 'local_chat_hide', 'local_chat_resize', 'local_chat_popover_height', 'local_chat_reset_size', 'local_chat_pick_files', 'local_chat_pick_directory', 'local_hermes_state', 'local_hermes_prepare', 'local_hermes_send', 'local_hermes_cancel', 'local_hermes_new_session', 'local_hermes_status', 'local_hermes_connect', 'local_hermes_describe_files', 'local_hermes_set_model', 'local_hermes_set_mode', 'local_hermes_set_cwd', 'local_hermes_set_profile', 'local_hermes_set_hide_on_blur', 'local_hermes_set_hotkey']) {
    const owner = command.startsWith('local_chat_pick_') ? 'native_picker' : command.startsWith('local_chat_') ? 'chat_window' : 'hermes_acp';
    assert.ok(lib.includes(`local::${owner}::${command},`), lost(`lib.rs 没有注册 ${command}`));
  }
  const exitBlock = lib.indexOf('tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }');
  assert.ok(exitBlock >= 0 && lib.slice(exitBlock, exitBlock + 600).includes('local::hermes_acp::shutdown();'), lost('退出时没有关闭 hermes acp 子进程'));
  const modules = stripJsComments(read('src-tauri/src/local/mod.rs'));
  assert.match(modules, /pub mod hermes_acp;/);
  assert.match(modules, /pub mod chat_window;/);
  assert.match(modules, /pub mod native_picker;/);
  const capabilities = JSON.parse(read('src-tauri/capabilities/default.json'));
  assert.ok(capabilities.permissions.includes('core:window:allow-start-resize-dragging'), lost('缺少八向原生缩放权限'));
  const main = stripJsComments(read('src/main.ts'));
  assert.match(main, /import \{[^}]*headChatDoubleTap[^}]*\} from '\.\/local';/, lost('main.ts 没有从本地入口引入 headChatDoubleTap'));
  assert.equal([...main.matchAll(/headChatDoubleTap\(/g)].length, 2, lost('两条点击路径没有都经过双击判定'));
  assert.equal([...main.matchAll(/headChatDoubleTap\([^\n]*headChatTapEligible\(\)\)/g)].length, 2, lost('两条点击路径没有同时检查收边状态'));
  assert.equal([...main.matchAll(/headChatDoubleTap\([^,\n]+, [^,\n]+, [^,\n]+, [^,\n]+, headChatTapEligible\(\)\)/g)].length, 2, lost('两条点击路径的 eligibility 参数不是 headChatTapEligible()'));
  assert.doesNotMatch(main, /headChatDoubleTap\([^\n]*!privacyActive/, lost('有点击路径退回了只检查隐私模式的旧判定'));
  assert.equal([...main.matchAll(/local_chat_toggle/g)].length, 2, lost('弹窗入口不止两条点击路径'));
  assert.match(main, /import \{[^}]*headChatSuppressRestoredDoubleTap[^}]*\} from '\.\/local';/, lost('还原本击没有接入本地抑制'));
  const dblStart = main.indexOf('const handleCanvasDblClick = (e: MouseEvent) => {');
  const dbl = main.slice(dblStart, main.indexOf('canvas3dDblClickListener = handleCanvasDblClick;', dblStart));
  const suppressAt = dbl.indexOf('headChatSuppressRestoredDoubleTap(performance.now(), e.clientX, e.clientY)');
  const restoreAt = dbl.indexOf("setAllPeekEdge('none')");
  assert.ok(suppressAt >= 0 && restoreAt > suppressAt, lost('还原前没有消费本次双击的迟到原生回声'));
  assert.match(stripJsComments(read('src/menuMain.ts')), /syncOrcaBridgeMenu\(orcaHint\);\s*syncHermesChatMenu\(\);/, lost('设置页没有同步桌宠对话框卡片'));
  const css = stripJsComments(read('src/local/menu-overrides.css'));
  assert.match(css, /#hermes-chat-control \.hermes-chat-state \{/);
  assert.doesNotMatch(css, /(?:^|[}])[^{}]*#hermes-chat-control[^{]*\{[^}]*font-size:/, lost('设置卡片自己设了字号（菜单那份不许设）'));
});

test('native file and directory panels are asynchronous, exclusive and focus safe', () => {
  const picker = stripJsComments(read('src-tauri/src/local/native_picker.rs'));
  assert.match(picker, /static PICKER_OPEN: AtomicBool = AtomicBool::new\(false\);/, lost('picker 互斥不是 AtomicBool 守卫'));
  assert.match(picker, /beginWithCompletionHandler/, lost('原生面板没有使用异步完成回调'));
  assert.doesNotMatch(picker, /runModal/, lost('原生面板阻塞了主线程'));
  assert.match(picker, /activateIgnoringOtherApps\(true\)/);
  assert.match(picker, /setLevel\(NSModalPanelWindowLevel \+ 1\)/);
  assert.match(picker, /orderFrontRegardless\(\)/);
  assert.match(picker, /compare_exchange\(false, true/, lost('原生面板没有连点互斥'));
  assert.match(picker, /CHAT_WINDOW_LABEL\)[\s\S]*set_focus\(\)/, lost('面板关闭后没有归还聊天窗焦点'));
  const cargo = read('src-tauri/Cargo.toml');
  assert.match(cargo, /url = "2"/);
  assert.match(cargo, /"NSOpenPanel"/);
  assert.match(cargo, /"NSURL"/);
  const begin = picker.indexOf('panel.beginWithCompletionHandler(&handler);');
  assert.ok(begin >= 0 && picker.indexOf('panel.setLevel(NSModalPanelWindowLevel + 1);', begin) > begin, lost('begin 后没有再次提升面板层级'));
  assert.ok(picker.indexOf('panel.orderFrontRegardless();', begin) > begin, lost('begin 后没有再次置前面板'));
  const focus = picker.indexOf('window.set_focus()');
  assert.ok(focus >= 0 && picker.indexOf('PICKER_OPEN.store(false, Ordering::Release)', focus) > focus, lost('焦点归还不早于 picker guard 释放'));
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const blurGuard = view.slice(view.indexOf('function maybeHideOnBlur('));
  assert.match(blurGuard.slice(0, blurGuard.indexOf('\n}')), /!view\.nativePickerOpen/, lost('失焦收起没有让位给原生面板'));
  const rustWindow = stripJsComments(read('src-tauri/src/local/chat_window.rs'));
  assert.match(rustWindow, /if !focused && crate::local::native_picker::is_open\(\) \{\s*return;/, lost('后端 blur-hide 没有让位给原生面板'));
});

test('file descriptors keep bitmap and common text attachments out of the binary fallback', () => {
  const rust = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  assert.match(rust, /fn file_mime_for_path[\s\S]{0,180}if let Some\(mime\) = image_mime_for_path\(path\)/, lost('图片没有优先走位图 MIME'));
  for (const mime of ['application/yaml', 'application/toml', 'application/sql', 'text/x-shellscript', 'image/svg+xml']) assert.ok(rust.includes(mime), lost(`缺少 ${mime}`));
  assert.equal(isBinaryFile({ mimeType: 'application/yaml', extension: 'yaml' }), false);
  assert.equal(isBinaryFile({ mimeType: 'application/toml', extension: 'toml' }), false);
  assert.equal(isBinaryFile({ mimeType: 'text/x-shellscript', extension: 'sh' }), false);
  assert.equal(isBinaryFile({ mimeType: 'image/svg+xml', extension: 'svg' }), false);
});

test('provider labels and setter replies preserve Hermes committed values', () => {
  const rust = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  assert.match(rust, /split\(\['\\n', '•', '·'\]\)/, lost('Provider 没有按真实 U+2022 分割'));
  assert.match(rust, /for separator in \[" · ", " • "\]/, lost('模型名没有剥离 Provider 前缀'));
  assert.match(rust, /fn policy_to_mode[\s\S]*"ask" => Some\("default"\)[\s\S]*"workspace_session" => Some\("accept_edits"\)[\s\S]*"session" => Some\("dont_ask"\)/);
  assert.match(rust, /fn apply_setter_reply[\s\S]*committed_model[\s\S]*committed_mode/);
  assert.match(rust, /apply_setter_reply\(&mut next, &reply, SetterTarget::Model\(model_id\)\)/);
  assert.match(rust, /apply_setter_reply\(&mut next, &reply, SetterTarget::Mode\(mode_id\)\)/);
  const setModel = rust.slice(rust.indexOf('pub async fn local_hermes_set_model('), rust.indexOf('pub async fn local_hermes_set_mode('));
  assert.match(setModel, /config_options\.iter\(\)\.any\(\|option\| option\.id == "model"\)[\s\S]*"session\/set_config_option"[\s\S]*"configId": "model"[\s\S]*"session\/set_model"/, lost('模型 setter 没有 stable config 优先 + legacy fallback'));
  const setMode = rust.slice(rust.indexOf('pub async fn local_hermes_set_mode('), rust.indexOf('pub fn local_hermes_set_hide_on_blur('));
  assert.match(setMode, /option\.id == "edit_approval_policy"[\s\S]*mode_to_policy\(&mode_id\)\.ok_or[\s\S]*"configId": "edit_approval_policy", "value": policy[\s\S]*"session\/set_mode"/, lost('盾牌 setter 没有把 mode 映射成 policy 再走 config'));
});

test('prepare is idempotent and session control updates bypass the empty-turn return', () => {
  const rust = stripJsComments(read('src-tauri/src/local/hermes_acp.rs'));
  assert.match(rust, /generation: u64/);
  assert.match(rust, /client_cwd: Option<String>/);
  assert.match(rust, /prepare_shortcut\(/);
  assert.match(rust, /client_can_be_reused\(/);
  const reuse = rust.slice(rust.indexOf('fn client_can_be_reused('), rust.indexOf('fn connect('));
  assert.match(reuse, /alive && client_profile == profile && client_cwd == Some\(cwd\)/, lost('client 复用没有同时校验 profile 与 cwd'));
  const shortcut = rust.slice(rust.indexOf('fn prepare_shortcut('), rust.indexOf('fn prepare_blocking('));
  assert.match(shortcut, /client_cwd == Some\(cwd\)[\s\S]*source == "live"/, lost('prepare 短路没有校验 cwd 与 live'));
  const setCwd = rust.slice(rust.indexOf('pub async fn local_hermes_set_cwd('), rust.indexOf('pub async fn local_hermes_set_profile('));
  assert.match(setCwd, /if canonical == previous \{\s*return Ok\(status_for\(&app, ""\)\);/, lost('相同 cwd 不该重启进程'));
  assert.match(setCwd, /s\.generation \+= 1;[\s\S]*s\.client_cwd = None;[\s\S]*s\.client\.take\(\)[\s\S]*old\.stop\(\);[\s\S]*prepare_blocking\(&app\)/, lost('cwd 变化没有停旧进程并重新 prepare'));
  assert.match(rust, /s\.generation \+= 1;/, lost('身份或新会话没有推进代际'));
  const update = rust.indexOf('fn handle_update(');
  const controls = rust.indexOf('kind == "config_option_update"', update);
  const emptyTurn = rust.indexOf('if turn_id.is_empty()', update);
  assert.ok(update >= 0 && controls > update && emptyTurn > controls, lost('控制更新仍被空 turn 早退吞掉'));
  assert.match(rust, /"currentModelId", "current_model_id"/);
  assert.match(rust, /"availableModels", "available_models"/);
  assert.match(rust, /"currentValue", "current_value"/);
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const shown = view.indexOf("'kuro-chat-shown'");
  const shownFlow = view.slice(shown);
  assert.ok(shownFlow.indexOf("'local_hermes_state'") >= 0 && shownFlow.indexOf("'local_hermes_state'") < shownFlow.indexOf('void prepare()'), lost('开窗没有先画缓存再 prepare'));
});

test('model popover supports recent items, groups, search and keyboard without optimistic switching', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /document\.body\.appendChild\(node\)/, lost('模型浮层没有挂到 body'));
  assert.match(view, /recentModels[\s\S]*slice\(0, 3\)/, lost('最近模型没有限制为三个'));
  assert.match(view, /collapsed\.has\(provider\)/, lost('provider 组头不能折叠'));
  assert.match(view, /`\$\{item\.name\} \$\{item\.provider\} \$\{item\.id\}`\.toLowerCase\(\)\.includes\(query\)/, lost('搜索没有同时匹配名称、provider 与 ID'));
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) assert.ok(view.includes(`'${key}'`), lost(`模型键盘导航缺少 ${key}`));
  assert.match(view, /view\.switching = 'model'[\s\S]*local_hermes_set_model[\s\S]*applySnapshot/, lost('模型切换没有等待 committed 快照'));
  assert.doesNotMatch(view, /view\.controls\.currentModelId\s*=/, lost('前端仍在乐观改当前模型'));
  assert.match(view, /document\.addEventListener\('scroll', queuePopoverPosition, true\)/, lost('捕获 scroll 没有只重定位'));
  assert.match(view, /'local_chat_popover_height', \{ height: POPOVER_HEIGHT \}/, lost('矮窗开浮层没有临时撑高'));
  assert.match(view, /closePopover\(popoverExpanded && !needsExpansion\)/, lost('模型切到盾牌时没有恢复临时高度'));
  assert.match(view, /path === null \? view\.general : \(!view\.general && path === view\.identity\.cwd\)/, lost('通用助手 ~ 没有当前打勾'));
});

test('attachments unify native picks, drops and paste while preserving failure drafts', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  for (const entry of ['local_chat_pick_files', "'tauri://drag-drop'", "document.addEventListener('paste', onPaste)"]) assert.ok(view.includes(entry), lost(`附件入口缺少 ${entry}`));
  assert.match(view, /local_hermes_describe_files/);
  assert.match(view, /const draftText = input\.value/);
  assert.match(view, /const draftAttachments = view\.pending\.map/);
  assert.match(view, /view\.pending = draftAttachments/, lost('发送失败没有恢复全部附件'));
  assert.equal(FILE_LIMIT, 8);
  assert.equal(INLINE_FILE_BYTES, 512 * 1024);
  assert.equal(isBinaryFile({ mimeType: 'application/octet-stream', extension: 'bin' }), true);
  assert.equal(isBinaryFile({ mimeType: 'text/plain', extension: 'log' }), false);
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(shortCwd({ botName: '小马哥', cwd: '/Users/u/.orca/bots/pony', profile: '' }, false), '小马哥');
  assert.equal(shortCwd({ botName: '', cwd: '/a/project/repo', profile: '' }, false), '…/project/repo');
  assert.equal(shortCwd({ botName: '', cwd: '/Users/u', profile: '' }, true), '~');
  assert.match(view, /copy\.folderDrop/);
  assert.doesNotMatch(view, /fileInput|type="file"/);
});

test('composer, popovers and manual conversation geometry stay usable at all widths', () => {
  const css = stripJsComments(read('src/local/chat/agentChat.css'));
  assert.match(css, /\.kc-composer-box:focus-within[\s\S]*var\(--kc-lime-ring\)/);
  assert.match(css, /\.kc-toolbar-right \{ flex: 1; margin-left: auto;/);
  assert.match(css, /\.kc-icon-action \{ flex: 0 0 28px;/);
  assert.match(css, /\.kc-send \{ flex: 0 0 32px;/);
  assert.match(css, /\.kc-model \{ flex: 0 1 auto; min-width: 0;/);
  assert.match(css, /\.kc-cwd \{ flex: 0 1 auto; max-width: var\(--cwd-width,120px\)/);
  assert.match(css, /\.kc-mode-mark:empty \{ display: none; \}/, lost('默认盾牌仍露出黑色圆点'));
  assert.match(css, /\.kc-popover \{ position: fixed;[\s\S]*max-height: calc\(100vh - 16px\)/);
  assert.match(css, /\.kc-popover-list \{ flex: 1; min-height: 0; overflow-y: auto;/);
  assert.match(css, /data-height-mode="manual"\] \.kc-drawer\.is-open \{ display: flex; flex: 1; min-height: 0;/);
  assert.match(css, /data-height-mode="manual"\] \.kc-scroll \{ flex: 1; min-height: 0; max-height: none;/);
  assert.match(css, /\.kc-scroll \{ max-height: 360px; overflow-y: auto; margin-right: 6px;/);
  assert.match(css, /\.kc-resize \{ position: absolute; z-index: 40; touch-action: none; \}/, lost('热区层级或 touch-action 变了'));
  assert.match(css, /\.kc-resize\[data-direction="North"\], #agent-chat-root \.kc-resize\[data-direction="South"\] \{ left: 12px; right: 12px; height: 6px; \}/, lost('上下热区不是 6px'));
  assert.match(css, /\.kc-resize\[data-direction="East"\], #agent-chat-root \.kc-resize\[data-direction="West"\] \{ top: 12px; bottom: 12px; width: 6px; \}/, lost('左右热区不是 6px'));
  assert.match(css, /"NorthEast"\], #agent-chat-root \.kc-resize\[data-direction="NorthWest"\], #agent-chat-root \.kc-resize\[data-direction="SouthEast"\], #agent-chat-root \.kc-resize\[data-direction="SouthWest"\] \{ width: 14px; height: 14px; \}/, lost('四角热区不是 14×14'));
  for (const [dir, cursor] of [['North', 'n'], ['South', 's'], ['East', 'e'], ['West', 'w'], ['NorthEast', 'ne'], ['NorthWest', 'nw'], ['SouthEast', 'se'], ['SouthWest', 'sw']]) {
    assert.match(css, new RegExp(`\\.kc-resize\\[data-direction="${dir}"\\] \\{[^}]*cursor: ${cursor}-resize;`), lost(`${dir} 热区光标不对`));
  }
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /const top = Math\.max\(8, Math\.min\(window\.innerHeight - height - 8, rect\.top - height - 8\)\);/, lost('浮层允许负 top 或超出底部了'));
  assert.match(view, /width <= 340 \? '72px' : width <= 450 \? '96px' : '120px'/);
  assert.match(view, /direction !== 'East' && direction !== 'West'[\s\S]*heightMode = 'manual'/, lost('改高没有切手动模式'));
});

test('window events consume expected values once and reset only size', () => {
  const rust = stripJsComments(read('src-tauri/src/local/chat_window.rs'));
  assert.equal([...rust.matchAll(/expected\.take\(\)\.is_some_and/g)].length, 2, lost('程序化位置/尺寸事件没有都单次消费'));
  assert.match(rust, /\.resizable\(true\)/);
  assert.match(rust, /if anchor\.is_some\(\)[\s\S]{0,180}custom_pos_store[\s\S]{0,100}= None;/, lost('双击猫头没有清空自定义位置'));
  const show = rust.slice(rust.indexOf('fn show('), rust.indexOf('pub fn toggle('));
  assert.doesNotMatch(show, /reset_config|height_mode = "auto"|config\.width = CHAT_WIDTH/, lost('双击猫头唤起不该重置持久化尺寸配置'));
  assert.match(show, /if config\.height_mode == "manual" \{ config\.height\.unwrap_or\(current\) \} else \{ current \}/, lost('唤起没有保留手动高度'));
  const reset = rust.indexOf('fn reset_config(');
  const resetBody = rust.slice(reset, rust.indexOf('#[tauri::command]', reset));
  assert.match(resetBody, /config\.width = CHAT_WIDTH/);
  assert.match(resetBody, /config\.height_mode = "auto"\.into\(\)/);
  assert.doesNotMatch(resetBody, /custom_pos/, lost('重置尺寸不该重置位置'));
});

test('native resize has multi-path cleanup and synchronizes height mode back to the view', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /for \(const type of \['mouseup', 'pointerup', 'mousemove', 'blur'\] as const\) window\.removeEventListener/);
  assert.match(view, /for \(const type of \['mouseup', 'pointerup', 'mousemove', 'blur'\] as const\) window\.addEventListener/, lost('缺少 mouseup/pointerup/mousemove/blur 多路收尾'));
  assert.match(view, /window\.setTimeout\(finish, 180\)/, lost('缺少 resize 180ms 空闲收尾'));
  assert.match(view, /activeResizeFinish\?\.\(\);[\s\S]{0,120}view\.resizing = false/, lost('resetSize 没有强制清理缩放态'));
  assert.match(view, /listenQuiet<ChatWindowConfig>\('kuro-chat-window'/, lost('前端没有监听窗口配置同步'));
  const rust = stripJsComments(read('src-tauri/src/local/chat_window.rs'));
  assert.match(rust, /emit_to\(CHAT_WINDOW_LABEL, "kuro-chat-window", crate::local::hermes_acp::window_config\(\)\)/);
});

test('the window height follows the conversation, not the space the window has left', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  const window = stripJsComments(read('src-tauri/src/local/chat_window.rs'));
  // The conversation is measured by its content height: a drawer squeezed into a one-line window
  // would otherwise report zero and the window could never grow.
  assert.match(view, /scroll\.scrollHeight/, lost('对话区的高度不再按内容量取'));
  assert.doesNotMatch(view, /card\.scrollHeight/, lost('又改回量整个卡片的高度了'));
  const tsCap = Number(/const AUTO_MAX_HEIGHT = (\d+);/.exec(view)?.[1]);
  const rustCap = Number(/AUTO_MAX_HEIGHT: f64 = ([\d.]+);/.exec(window)?.[1]);
  assert.equal(tsCap, 520, lost('自动高度上限不再是 520'));
  assert.equal(tsCap, rustCap, lost('前端与后端的自动窗口高度上限不一致'));
  assert.match(view, /const COMPACT_HEIGHT = 132;/, lost('空窗紧凑下限没有贴合内容'));
  assert.equal(Number(/COMPACT_HEIGHT: f64 = ([\d.]+);/.exec(window)?.[1]), 132, lost('后端紧凑下限不是 132'));
  assert.equal(Number(/const POPOVER_HEIGHT = (\d+);/.exec(view)?.[1]), 340, lost('浮层临时撑高不是 340'));
  assert.equal(Number(/POPOVER_HEIGHT: f64 = ([\d.]+);/.exec(window)?.[1]), 340, lost('后端浮层撑高常量不是 340'));
  assert.match(window, /MIN_MANUAL_HEIGHT: f64 = 160\.0;/, lost('手动最小高度不是 160'));
  assert.match(window, /if config\.height_mode != "auto"[\s\S]{0,80}return Ok\(\(\)\)/, lost('手动高度仍会被自动 resize 覆盖'));
});

test('busy turns lock model, shield and cwd, and the shield speaks three distinct modes', () => {
  const view = stripJsComments(read('src/local/chat/agentChatMain.ts'));
  assert.match(view, /modelButton\.disabled = busy \|\| switching \|\| !view\.supported;/, lost('生成中模型按钮没有禁用'));
  assert.match(view, /modeButton\.disabled = busy \|\| switching \|\| !view\.supported \|\| view\.controls\.source !== 'live';/, lost('生成中或非 live 盾牌没有禁用'));
  assert.match(view, /cwdButton\.disabled = busy \|\| switching \|\| !view\.supported;/, lost('生成中目录芯片没有禁用'));
  assert.match(view, /modeId === 'accept_edits' \? '✓' : modeId === 'dont_ask' \? '↯' : ''/, lost('盾牌三档标记变了'));
  assert.match(view, /const direction = handle\.dataset\.direction as ChatResizeDirection;[\s\S]*startResizeDragging\(direction\)/, lost('热区方向没有原样传给原生 API'));
  const css = stripJsComments(read('src/local/chat/agentChat.css'));
  assert.match(css, /\.kc-mode\[data-mode="accept_edits"\] \{ color: var\(--kc-lime\);/, lost('自动同意编辑没有青柠绿'));
  assert.match(css, /\.kc-mode\[data-mode="dont_ask"\] \{ color: var\(--kc-amber\);/, lost('免询问没有琥珀色'));
  assert.doesNotMatch(css, /\.kc-model \{[^}]*flex: 1/, lost('模型按钮又被拉宽了'));
  const zh = chatCopy('zh-CN');
  const en = chatCopy('en-US');
  for (const mode of ['default', 'accept_edits', 'dont_ask']) {
    assert.ok(zh.modeNames[mode] && zh.modeDetails[mode] && en.modeNames[mode] && en.modeDetails[mode], lost(`${mode} 缺文案`));
  }
  assert.equal(new Set(Object.values(zh.modeNames)).size, 3, lost('三档盾牌文案重复'));
  assert.match(zh.sensitiveNote, /敏感路径仍询问/);
  assert.equal(IMAGE_LIMITS.maxImages, 4);
  assert.equal(IMAGE_LIMITS.maxBytes, 8 * 1024 * 1024);
});
