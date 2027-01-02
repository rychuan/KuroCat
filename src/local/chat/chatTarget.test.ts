import { escapeAction, isInitialSessionAssignment, latestUserText, shouldPollExternalWorking, targetKey, usagePercent } from './chatTarget.ts';
import { isLocalPathToken, localPathSpans } from './markdown.ts';
import { FollowController, FrameCoalescer } from './scrollFollow.ts';
import { ChatModel, type StoredMessage } from './types.ts';

let passed = 0;
function test(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

test('external Orca polling follows native visibility, not focus', () => {
  const working = { visible: true, backend: 'orca', conn: 'working', canCancel: false } as const;
  equal(shouldPollExternalWorking(working), true, 'visible external working must poll even when the window is unfocused');
  equal(shouldPollExternalWorking({ ...working, visible: false }), false, 'hidden window must stop');
  equal(shouldPollExternalWorking({ ...working, backend: 'hermes' }), false, 'backend switch must stop');
  equal(shouldPollExternalWorking({ ...working, conn: 'ready' }), false, 'ready must stop');
  equal(shouldPollExternalWorking({ ...working, canCancel: true }), false, 'the local in-flight loop owns polling while cancellable');
});

test('rollback removes exactly the optimistic pair and clears its streaming owner', () => {
  const message = (id: string, role: 'user' | 'assistant'): StoredMessage => ({ id, role, text: id, imageCount: 0, attachments: [], thought: null, tools: [], at: 0 });
  const model = new ChatModel();
  model.load([message('u-7', 'user'), message('m-7', 'assistant'), message('older', 'assistant')], 'm-7');
  equal(model.rollback(['u-7', 'm-7']), true, 'the optimistic pair must be removed');
  equal(model.messages.length, 1, 'unrelated history must remain');
  equal(model.messages[0].id, 'older', 'rollback must not remove unrelated history');
  equal(model.streamingId, null, 'rollback must clear the removed streaming turn');
  equal(model.rollback(['u-7', 'm-7']), false, 'repeated rollback must be idempotent');
});

test('scroll follow pauses above 32px, counts unread and returns cleanly', () => {
  const follow = new FollowController();
  follow.onScroll(33);
  equal(follow.isFollowing, false, '33px must pause following');
  follow.onNewContent(); follow.onNewContent(2);
  equal(follow.unreadCount, 3, 'paused deltas must accumulate');
  follow.onScroll(32);
  equal(follow.isFollowing, true, '32px must resume following');
  equal(follow.unreadCount, 0, 'resuming must clear unread');
  follow.onScroll(100); follow.onNewContent(); follow.followBottom();
  equal(follow.isFollowing, true, 'the capsule/send path must force following');
  equal(follow.unreadCount, 0, 'programmatic bottom must not become a user scroll');
});

test('stream scheduling coalesces an entire burst into one animation frame', () => {
  const coalescer = new FrameCoalescer();
  const callbacks: Array<() => void> = [];
  let renders = 0;
  for (let index = 0; index < 20; index += 1) {
    coalescer.schedule((callback) => { callbacks.push(callback); return callbacks.length; }, () => { renders += 1; });
  }
  equal(callbacks.length, 1, 'twenty deltas must request only one frame');
  callbacks[0]();
  equal(renders, 1, 'the requested frame must render exactly once');
});

test('usage percent handles normal, warning, clamped and missing values', () => {
  equal(usagePercent(34, 100), 34, 'normal usage');
  equal(usagePercent(840, 1000), 84, 'warning usage');
  equal(usagePercent(120, 100), 100, 'usage must clamp high');
  equal(usagePercent(-2, 100), 0, 'usage must clamp low');
  equal(usagePercent(2, 0), null, 'zero context size must hide');
  equal(usagePercent(null, 100), null, 'missing used must hide');
});

test('Hermes draft targets are isolated by session id as well as profile and cwd', () => {
  const target = { backend: 'hermes', selectedBotId: null, selectedSessionId: 's1', identity: { botName: '', cwd: '/tmp/a', profile: 'default' } } as const;
  const first = targetKey(target);
  equal(first, 'hermes|default|/tmp/a|s1', 'target key must include the active session');
  equal(first === targetKey({ ...target, selectedSessionId: 's2' }), false, 'archived sessions must not share drafts');
  equal(first === targetKey({ ...target, backend: 'orca' }), false, 'backend must stay isolated');
});

test('empty-to-assigned session ids migrate without a false target switch', () => {
  const before = { backend: 'hermes', selectedBotId: null, selectedSessionId: null, identity: { botName: '', cwd: '/tmp/a', profile: 'default' } } as const;
  const assigned = { ...before, selectedSessionId: 's1' };
  equal(isInitialSessionAssignment(before, assigned, targetKey(assigned)), true, 'the first lazy session id must migrate the existing target');
  equal(isInitialSessionAssignment({ ...before, selectedSessionId: 'old' }, assigned, targetKey(assigned)), false, 'a real old-to-new session switch must not be hidden');
  equal(isInitialSessionAssignment({ ...before, backend: 'orca' }, assigned, targetKey(assigned)), false, 'Orca must not use the Hermes migration');
});

test('permission clearing is scoped to the matching ask id', () => {
  const model = new ChatModel();
  model.load([], 'm1', { title: 'Bash', detail: 'ls', askId: 42 });
  model.apply({ type: 'permission', waiting: false, title: '', detail: '', askId: 41 });
  equal(model.permission?.askId, 42, 'a stale clear must not remove the active approval');
  model.apply({ type: 'permission', waiting: false, title: '', detail: '', askId: 42 });
  equal(model.permission, null, 'the matching clear must remove the approval');
});

test('escape layers protect busy windows and drafts, and user recall falls back safely', () => {
  const base = { pathOpen: false, popoverOpen: false, armed: false, busy: false, hasDraft: false, hideArmed: false };
  equal(escapeAction({ ...base, pathOpen: true }), 'path', 'path overlay closes first');
  equal(escapeAction({ ...base, popoverOpen: true }), 'popover', 'popover closes next');
  equal(escapeAction({ ...base, armed: true }), 'disarm', 'confirmation disarms before hiding');
  equal(escapeAction({ ...base, busy: true, hasDraft: true }), 'busy', 'busy windows must not hide');
  equal(escapeAction({ ...base, hasDraft: true }), 'arm-hide', 'the first draft escape only arms');
  equal(escapeAction({ ...base, hasDraft: true, hideArmed: true }), 'hide', 'the second draft escape hides');
  const user = (id: string): StoredMessage => ({ id, role: 'user', text: id, imageCount: 0, attachments: [], thought: null, tools: [], at: 0 });
  equal(latestUserText([user('first'), user('last')]), 'last', 'recall must use the latest user text');
  equal(latestUserText([]), null, 'empty history has no fallback');
});

test('path tokens accept local absolute forms without treating URLs as files', () => {
  equal(isLocalPathToken('/tmp/a file.rs'), true, 'absolute paths may contain spaces in inline code');
  equal(isLocalPathToken('~/work/a.rs'), true, 'home-relative paths');
  equal(isLocalPathToken('relative/a.rs'), false, 'relative paths are not actionable');
  equal(isLocalPathToken('https://example.com/a'), false, 'URLs are not local paths');
  equal(isLocalPathToken('/tmp/a\nb'), false, 'multiline input is not one path token');
});

test('plain text path spans ignore prose, arithmetic and comments', () => {
  for (const text of ['允许/拒绝这一步', 'yes/no', '/* comment */', 'n = 1/2', 'a/b/c', '../x.ts', '读/写文件', '和/或']) {
    equal(localPathSpans(text).length, 0, `must not create a path button for ${text}`);
  }
  equal(localPathSpans('/tmp/a file.rs')[0]?.path, '/tmp/a file.rs', 'a whole path line may contain spaces');
  equal(localPathSpans('~/work/a.rs')[0]?.path, '~/work/a.rs', 'home path span');
  equal(localPathSpans('see /tmp/a.rs and /custom/b.ts')[1]?.path, '/custom/b.ts', 'absolute paths with extensions remain actionable');
});

test('error events clear any pending approval', () => {
  const model = new ChatModel();
  model.load([], 'm1', { title: 'Bash', detail: 'ls', askId: 42 });
  model.apply({ type: 'error', message: 'acp exited' });
  equal(model.permission, null, 'a terminal error must dismiss the stale approval');
  equal(model.lastError, 'acp exited', 'the original error must remain visible');
});

test('full-width punctuation terminates path buttons without swallowing following prose', () => {
  const first = localPathSpans('已写入 /var/log/app.log，请查看');
  equal(first[0]?.path, '/var/log/app.log', 'Chinese comma must terminate the path');
  const second = localPathSpans('（/tmp/a.txt）');
  equal(second[0]?.path, '/tmp/a.txt', 'full-width parentheses must not join the path');
});

console.log(`chatTarget.test.ts: ${passed} passed, 0 failed`);
