import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_GRUMPY_PRESET,
  GRUMPY_PRESETS,
  angerPerSecond,
  grumpyParams,
  isMashingBurst,
  outburstOver,
} from '../src/local/grumpy.ts';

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

// ------------------------------------------------------------------------------------------------
// Round 31: the anger plate owns the outburst's length
//
// The owner's words: 「让生气表情和字牌的时间一致」. `stepAngerPlate` hands the engine `popMs + holdMs +
// fadeMs` of the run that is on screen (0 when the plate is off), and these tests pin the rule that
// number drives. The three plate lifetimes are the menu's 「持续」 tiers, total = 2.48 / 3.48 / 5.48 s.
// ------------------------------------------------------------------------------------------------

const PLATE_SECS = [2.48, 3.48, 5.48];

test('with a plate up, the outburst lasts exactly as long as the plate', () => {
  const p = grumpyParams();
  for (const sec of PLATE_SECS) {
    assert.equal(outburstOver(sec - 1e-6, 0.99, p, sec), false, `${sec}s 的字牌还挂着，生气却结束了`);
    assert.equal(outburstOver(sec, 0.99, p, sec), true, `${sec}s 的字牌结束了，生气还留着`);
  }
  // Both directions, not just the cap: the 3.5 s `sensitive` cap must not outlive a 2.48 s plate…
  assert.equal(outburstOver(PLATE_SECS[0], 0.99, p), false, '没有字牌时 2.48 s 当然没到 3.5 s 上限');
  assert.equal(outburstOver(PLATE_SECS[0], 0.99, p, PLATE_SECS[0]), true, '字牌结束了还在等 3.5 s 的上限');
  // …and the anger that has faded long ago must not take the plate down with it.
  assert.equal(
    outburstOver(p.outburstEarlySec + 0.1, p.outburstEarlyBelow - 0.01, p),
    true,
    '没有字牌时照旧提前结束'
  );
  assert.equal(
    outburstOver(p.outburstEarlySec + 0.1, p.outburstEarlyBelow - 0.01, p, 3.48),
    false,
    '字牌还挂着，「提前结束」把生气掐掉了'
  );
});

test('a cap shorter than the plate cannot cut the plate short', () => {
  const p = grumpyParams();
  // A constructed preset whose cap is far below the longest plate (1 s vs 5.48 s).
  const shortCap = { ...p, outburstCapSec: 1 };
  assert.equal(outburstOver(1, 0.99, shortCap), true, '没有字牌时 1 s 上限照旧生效');
  assert.equal(outburstOver(1, 0.99, shortCap, PLATE_SECS[2]), false, '上限比字牌短，却把字牌掐掉了');
  assert.equal(outburstOver(PLATE_SECS[2] - 1e-6, 0.99, shortCap, PLATE_SECS[2]), false);
  assert.equal(outburstOver(PLATE_SECS[2], 0.99, shortCap, PLATE_SECS[2]), true);
  // The shipped cap is *also* irrelevant once a plate is up — the shorter direction of the same rule.
  assert.ok(p.outburstCapSec > PLATE_SECS[0] && p.outburstCapSec < PLATE_SECS[2]);
  assert.equal(outburstOver(p.outburstCapSec, 0.99, p, PLATE_SECS[2]), false, '5.48 s 的字牌被 3.5 s 上限掐掉');
});

test('switching the plate off leaves the outburst rule bit-for-bit as it was', () => {
  // The pre-plate rule, written out: this is what `outburstOver` did before round 31.
  const before = (ageSec, anger, p) =>
    ageSec >= p.outburstCapSec || (ageSec > p.outburstEarlySec && anger < p.outburstEarlyBelow);
  let compared = 0;
  for (const preset of Object.keys(GRUMPY_PRESETS)) {
    const p = GRUMPY_PRESETS[preset];
    for (let age = 0; age <= 12; age += 0.05) {
      for (const anger of [0, 0.05, p.outburstEarlyBelow - 0.01, p.outburstEarlyBelow, 0.5, 1]) {
        const want = before(age, anger, p);
        assert.equal(outburstOver(age, anger, p, 0), want, `${preset} 关了字牌在 ${age.toFixed(2)}s/${anger} 变了`);
        assert.equal(outburstOver(age, anger, p), want, `${preset} 的默认第四参数不再是「没有字牌」`);
        compared += 1;
      }
    }
  }
  assert.ok(compared > 700, `只对了 ${compared} 组`);
});
