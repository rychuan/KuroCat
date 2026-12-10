import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_TIMER_MS,
  OUT_OF_ORDER_TOLERANCE_MS,
  PINNED_TTL_MS,
  advanceGuardTs,
  bubbleTtlMs,
  createCoalescer,
  elapsedLabel,
  foldWorkspaceGroups,
  isPinnedStatus,
  shouldDropOutOfOrder,
  withElapsed,
} from '../src/local/bubblePolicy.ts';

// These rules are ours, not upstream's: the tests live here so an upstream merge that drops a
// call site from agentCompanion.ts still fails loudly instead of silently losing the behaviour.
// scripts/test-local-customizations.mjs pins the call sites themselves.

test('out-of-order arrivals are tolerated, stale ones are dropped', () => {
  // Two producers (Orca's receivedAt, the bridge's Date.now()) are never perfectly ordered, so
  // the values here are real epoch milliseconds rather than toy numbers.
  const last = 1_796_575_658_974;
  assert.equal(shouldDropOutOfOrder(last - 1, last), false, 'a millisecond of skew still applies');
  assert.equal(
    shouldDropOutOfOrder(last - OUT_OF_ORDER_TOLERANCE_MS + 1, last),
    false,
    'inside the window'
  );
  assert.equal(shouldDropOutOfOrder(last - OUT_OF_ORDER_TOLERANCE_MS - 1, last), true);
  assert.equal(shouldDropOutOfOrder(0, last), false, 'an unstamped event is never dropped');
  assert.equal(shouldDropOutOfOrder(last, 0), false, 'the first event has nothing to beat');
});

test('the guard timestamp never moves backwards', () => {
  assert.equal(advanceGuardTs(0, 1234), 1234);
  assert.equal(advanceGuardTs(1234, 0), 1234, 'an unstamped event keeps the old fence');
  assert.equal(advanceGuardTs(1234, 1200), 1234, 'a tolerated arrival must not lower the fence');
  assert.equal(advanceGuardTs(1234, 5678), 5678);
});

test('a state that needs a person is pinned, and the pin has a real deadline', () => {
  assert.equal(isPinnedStatus('waiting'), true);
  assert.equal(isPinnedStatus('BLOCKED'), true);
  assert.equal(isPinnedStatus('working'), false);
  // Pinned means "silence does not retire it like a status ping", not "nothing ever retires it":
  // a pill armed for MAX_TIMER_MS sat on screen for ~24.8 days (item 44), so the pin now has a
  // finite backstop that every re-report refreshes.
  assert.equal(bubbleTtlMs('waiting', 180_000), PINNED_TTL_MS);
  assert.equal(bubbleTtlMs('blocked', 60_000), PINNED_TTL_MS);
  assert.equal(PINNED_TTL_MS, 1_800_000, '30 minutes, the bridge\'s PINNED_SAFETY_TTL_MS');
  assert.ok(
    bubbleTtlMs('waiting', 1) < MAX_TIMER_MS,
    'no lifetime may be the timer ceiling: that is a bubble that never comes down',
  );
  assert.equal(bubbleTtlMs('working', 60_000), 60_000);
  assert.equal(bubbleTtlMs('done', 6_500), 6_500);
  // The clamp still guards a nonsensical request.
  assert.equal(bubbleTtlMs('working', 10), 600);
  assert.equal(bubbleTtlMs('working', 999_999), 300_000);
});

test('a long turn says how long it has been running', () => {
  assert.equal(elapsedLabel(0, Date.now()), '');
  assert.equal(elapsedLabel(1000, 45_000), '', 'under a minute is noise');
  assert.equal(elapsedLabel(1000, 61_000), '1m');
  assert.equal(elapsedLabel(1000, 1000 + 125 * 60_000), '2h05m');
  assert.equal(elapsedLabel(1000, 1000 + 120 * 60_000), '2h');
  assert.equal(withElapsed('Bash 中…', 1000, 61_000), 'Bash 中… · 1m');
  assert.equal(withElapsed('Bash 中…', 1000, 30_000), 'Bash 中…');
});

test('a busy workspace folds into its first pills plus a count', () => {
  const groups = [
    { key: 'a', workspace: 'sockeye' },
    { key: 'b', workspace: 'sockeye' },
    { key: 'c', workspace: 'sockeye' },
    { key: 'w', workspace: 'sockeye', pinned: true },
    { key: 'd', workspace: 'agent-bot' },
  ];
  const { shown, folded } = foldWorkspaceGroups(groups, 2);
  assert.deepEqual(
    shown.map((g) => g.key),
    ['a', 'b', 'w', 'd'],
    'a pinned state keeps its own pill and never hides behind a count'
  );
  assert.deepEqual(folded.get('sockeye')?.map((g) => g.key), ['c']);
  assert.equal(folded.get('agent-bot'), undefined);

  // perWorkspace <= 0 disables folding entirely.
  const all = foldWorkspaceGroups(groups, 0);
  assert.equal(all.shown.length, groups.length);
  assert.equal(all.folded.size, 0);
});

test('the coalescer runs once per frame, not once per event', async () => {
  let flushes = 0;
  const coalescer = createCoalescer(() => {
    flushes += 1;
  });
  coalescer.schedule();
  coalescer.schedule();
  coalescer.schedule();
  assert.equal(flushes, 0, 'nothing runs synchronously');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(flushes, 1, 'three events in one frame cost one render');

  // A cancelled slot never fires, and the next schedule works again.
  coalescer.schedule();
  coalescer.cancel();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(flushes, 1);
  coalescer.schedule();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(flushes, 2);
});
