import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  computeWornAccessoryBadgeCount,
  countWornNativeAccessories,
} from '../src/accessoryBadgeCount.ts';

test('#340: 0 worn accessories across cat, Naiwa, and DaFeiYu produces badge count 0', () => {
  for (const catBreed of ['black', 'naiwa', 'dafeiyu']) {
    const wornNative = countWornNativeAccessories({
      catBreed,
      collarColor: 'none',
      headphoneMode: 'auto',
      crownUnlocked: true,
      wearCrown: false,
      santaHatUnlocked: true,
      wearSantaHat: false,
      christmasScarfUnlocked: true,
      wearChristmasScarf: false,
    });
    assert.equal(wornNative, 0, `${catBreed} should have 0 worn native accessories`);
    assert.equal(
      computeWornAccessoryBadgeCount(catBreed, wornNative, [
        { slot: 'headTop', matchesDim: true, worn: false },
      ]),
      0,
    );
  }
});

test('#340: native-only gear counts accurately and respects breed restrictions', () => {
  // Naiwa wearing knitted Santa Hat (cat-only collar/headset/scarf must be ignored)
  const naiwaSanta = countWornNativeAccessories({
    catBreed: 'naiwa',
    collarColor: 'red',
    headphoneMode: 'on',
    santaHatUnlocked: true,
    wearSantaHat: true,
    christmasScarfUnlocked: true,
    wearChristmasScarf: true,
  });
  assert.equal(naiwaSanta, 1);
  assert.equal(computeWornAccessoryBadgeCount('naiwa', naiwaSanta, []), 1);

  // Naiwa wearing Crown + Santa Hat -> 2
  const naiwaBoth = countWornNativeAccessories({
    catBreed: 'naiwa',
    crownUnlocked: true,
    wearCrown: true,
    santaHatUnlocked: true,
    wearSantaHat: true,
  });
  assert.equal(naiwaBoth, 2);
  assert.equal(computeWornAccessoryBadgeCount('naiwa', naiwaBoth, []), 2);

  // Cat with collar, always-on headset, mutually exclusive crowns, Santa hat & scarf -> 5
  const catAll = countWornNativeAccessories({
    catBreed: 'black',
    collarColor: 'red',
    headphoneMode: 'on',
    crownUnlocked: true,
    wearCrown: true,
    diamondCrownUnlocked: true,
    wearDiamondCrown: true,
    twinCrownUnlocked: true,
    wearTwinCrown: true,
    santaHatUnlocked: true,
    wearSantaHat: true,
    christmasScarfUnlocked: true,
    wearChristmasScarf: true,
  });
  assert.equal(catAll, 5);

  // DaFeiYu ignores cat-only gear and all Plaza accessories
  const dafeiyuCrown = countWornNativeAccessories({
    catBreed: 'dafeiyu',
    collarColor: 'pink',
    headphoneMode: 'on',
    crownUnlocked: true,
    wearCrown: true,
    christmasScarfUnlocked: true,
    wearChristmasScarf: true,
  });
  assert.equal(dafeiyuCrown, 1);
  assert.equal(
    computeWornAccessoryBadgeCount('dafeiyu', dafeiyuCrown, [
      { slot: 'headTop', matchesDim: true, worn: true },
    ]),
    1,
  );
});

test('#340: Plaza-only and combined native + Plaza counts stay unified', () => {
  // 1 Plaza only on cat (dim mismatch ignored)
  assert.equal(
    computeWornAccessoryBadgeCount('black', 0, [
      { slot: 'headTop', matchesDim: true, worn: true },
      { slot: 'face', matchesDim: false, worn: true },
    ]),
    1,
  );

  // 1 native + 1 compatible Plaza on Naiwa (unsupported neck slot ignored) -> 2
  const naiwaNative = countWornNativeAccessories({
    catBreed: 'naiwa',
    santaHatUnlocked: true,
    wearSantaHat: true,
  });
  assert.equal(
    computeWornAccessoryBadgeCount('naiwa', naiwaNative, [
      { slot: 'face', matchesDim: true, worn: true },
      { slot: 'neck', matchesDim: true, worn: true },
    ]),
    2,
  );

  // 1 native + 1 Plaza on cat -> 2
  const catNative = countWornNativeAccessories({
    catBreed: 'ragdoll',
    collarColor: 'blue',
    headphoneMode: 'auto',
  });
  assert.equal(
    computeWornAccessoryBadgeCount('ragdoll', catNative, [
      { slot: 'headTop', matchesDim: true, worn: true },
    ]),
    2,
  );
});

test('#340: header row hides legacy Plaza-only summary pill to avoid contradicting #inline-acc-count', () => {
  const wardrobeTs = readFileSync(new URL('../src/menuInlineWardrobe.ts', import.meta.url), 'utf8');
  const menuMainTs = readFileSync(new URL('../src/menuMain.ts', import.meta.url), 'utf8');

  assert.ok(
    !wardrobeTs.includes("t('menu.inline_acc_worn_count'"),
    'menuInlineWardrobe.ts must not render a separate Plaza-only worn pill beside #inline-acc-count',
  );
  assert.ok(
    wardrobeTs.includes("accWornSummaryEl.classList.add('hidden');"),
    'renderAccCountBadge must keep #inline-acc-worn-summary hidden',
  );
  assert.ok(
    menuMainTs.includes('refreshInlineAccCount();'),
    'syncInteractCollapseUI must refresh #inline-acc-count when native gear or breed changes',
  );
});
