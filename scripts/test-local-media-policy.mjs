import assert from 'node:assert/strict';
import test from 'node:test';
import { MEDIA_OFF_DELAY_MS, MEDIA_ON_DELAY_MS, createMediaGate } from '../src/local/media.ts';

// The headphones-while-playing rule: a notification blip must not count, a pause must not strip
// the cans instantly. Timers are injected, so these run in microseconds.

function harness(options = {}) {
  const pending = new Map();
  let nextId = 1;
  const flips = [];
  const gate = createMediaGate({
    ...options,
    onChange: (active) => flips.push(active),
    timers: {
      setTimeout: (handler) => {
        const id = nextId++;
        pending.set(id, handler);
        return id;
      },
      clearTimeout: (id) => pending.delete(id),
    },
  });
  const advance = () => {
    const handlers = [...pending.values()];
    pending.clear();
    handlers.forEach((handler) => handler());
  };
  return { gate, flips, advance, pending };
}

test('the delays are the ones the plan promised', () => {
  assert.equal(MEDIA_ON_DELAY_MS, 2_000);
  assert.equal(MEDIA_OFF_DELAY_MS, 6_000);
});

test('a short blip never puts the headphones on', () => {
  const { gate, flips, advance } = harness();
  gate.setRaw(true); // notification sound
  gate.setRaw(false); // and it is over before the delay
  advance(); // nothing is pending any more
  assert.equal(gate.current(), false);
  assert.deepEqual(flips, [], 'no change event at all');
});

test('sustained playback wears them, silence takes them off again', () => {
  const { gate, flips, advance, pending } = harness();
  gate.setRaw(true);
  assert.equal(gate.current(), false, 'not before the on-delay');
  assert.equal(pending.size, 1);
  advance();
  assert.equal(gate.current(), true);
  assert.deepEqual(flips, [true]);

  gate.setRaw(false); // paused
  advance();
  assert.equal(gate.current(), false);
  assert.deepEqual(flips, [true, false], 'the pause is honoured after its own delay');
});

test('the startup pull wears them at once when music was already playing', () => {
  const { gate, flips, pending } = harness();
  gate.setRaw(true, true);
  assert.equal(gate.current(), true, 'no on-delay for sound that predates the app');
  assert.deepEqual(flips, [true]);
  assert.equal(pending.size, 0, 'nothing is left armed');
});

test('a pause inside the off-delay keeps them on', () => {
  const { gate, advance } = harness();
  gate.setRaw(true);
  advance();
  gate.setRaw(false); // pause begins, off-delay armed
  gate.setRaw(true); // resumed before it elapsed
  advance();
  assert.equal(gate.current(), true, 'a brief pause must not flicker the cans off');
});

test('a long playback does not keep restarting its own deadline', () => {
  const { gate, advance, pending } = harness();
  gate.setRaw(true);
  const firstDeadline = [...pending.keys()][0];
  gate.setRaw(true); // the poller reports the same state again
  gate.setRaw(true);
  assert.deepEqual([...pending.keys()], [firstDeadline], 'still one timer, still the first one');
  advance();
  assert.equal(gate.current(), true);
});

test('dispose stops a pending change', () => {
  const { gate, flips, pending } = harness();
  gate.setRaw(true);
  assert.equal(pending.size, 1);
  gate.dispose();
  assert.equal(pending.size, 0);
  assert.deepEqual(flips, []);
  assert.equal(gate.current(), false);
});
