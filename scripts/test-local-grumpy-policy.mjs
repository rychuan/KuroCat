import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_GRUMPY_PRESET,
  GRUMPY_PRESETS,
  angerPerSecond,
  grumpyParams,
  isMashingBurst,
  outburstOver,
} from '../src/localGrumpyPolicy.ts';

// The three tiers the owner picked between. A merge that drops the engines' LOCAL-FORK call
// fails in scripts/test-local-customizations.mjs; these tests pin the numbers themselves.

test('the owner-requested tier is the one this build runs', () => {
  assert.equal(ACTIVE_GRUMPY_PRESET, 'sensitive');
  const p = grumpyParams();
  assert.equal(p.cpsThreshold, 5, 'ordinary fast typing is enough');
  assert.equal(p.cooldownSec, 5, 'the cat holds the grudge for five seconds, not eight');
});

test('the tiers get progressively easier to annoy and progressively forget', () => {
  const { mellow, standard, sensitive } = GRUMPY_PRESETS;
  // Lower thresholds and a lower anger bar as you go from mellow to sensitive.
  assert.ok(mellow.cpsThreshold > standard.cpsThreshold);
  assert.ok(standard.cpsThreshold > sensitive.cpsThreshold);
  assert.ok(mellow.angerThreshold > standard.angerThreshold);
  assert.ok(standard.angerThreshold > sensitive.angerThreshold);
  // And a shorter outburst with a shorter cooldown: a touchier cat.
  assert.ok(mellow.outburstCapSec > sensitive.outburstCapSec);
  assert.ok(mellow.cooldownSec > standard.cooldownSec);
  assert.ok(standard.cooldownSec > sensitive.cooldownSec);
  // Mashing takes fewer keys in the touchier tiers than upstream's four.
  assert.equal(mellow.burstKeys, 4);
  assert.equal(sensitive.burstKeys, 3);
});

test('typing below the threshold accrues nothing', () => {
  const p = grumpyParams();
  assert.equal(angerPerSecond(4.9, p), 0);
  assert.equal(angerPerSecond(5, p), 0, 'the threshold itself is not "over"');
  assert.ok(angerPerSecond(6, p) > 0);
  // 9 keys/second at the sensitive tier: 0.36 anger/second, so ~1.3 s to the 0.45 bar.
  assert.equal(Number(angerPerSecond(9, p).toFixed(4)), 0.36);
  const secondsToAnger = p.angerThreshold / angerPerSecond(9, p);
  assert.ok(secondsToAnger > 1 && secondsToAnger < 1.5, `took ${secondsToAnger}s`);
});

test('mashing bursts are shorter at the sensitive tier', () => {
  const p = grumpyParams();
  assert.equal(isMashingBurst(2, p), false);
  assert.equal(isMashingBurst(3, p), true, 'three keys inside 200 ms is a mash now');
  assert.equal(isMashingBurst(3, GRUMPY_PRESETS.mellow), false, 'upstream needed four');
});

test('an outburst ends at the cap or when anger fades, then the cooldown applies', () => {
  const p = grumpyParams();
  assert.equal(outburstOver(1, 0.9, p), false);
  assert.equal(outburstOver(p.outburstCapSec, 0.9, p), true, 'hard cap');
  assert.equal(
    outburstOver(p.outburstEarlySec + 0.1, p.outburstEarlyBelow - 0.01, p),
    true,
    'faded early'
  );
  assert.equal(outburstOver(p.outburstEarlySec + 0.1, p.outburstEarlyBelow + 0.01, p), false);
  assert.equal(p.cooldownSec, 5);
});
