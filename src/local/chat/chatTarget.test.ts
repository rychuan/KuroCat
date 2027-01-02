import { shouldPollExternalWorking } from './chatTarget.ts';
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

console.log(`chatTarget.test.ts: ${passed} passed, 0 failed`);
