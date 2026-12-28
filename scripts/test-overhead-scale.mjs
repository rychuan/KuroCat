import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  OVERHEAD_BUBBLE_SCALE_FLOOR,
  OVERHEAD_BUBBLE_SCALE_FULL_PET,
  OVERHEAD_BUBBLE_SCALE_INTERACTIVE_FLOOR,
  OVERHEAD_BUBBLE_SCALE_MIN_PET,
  computeAgentBubbleAnchor,
  computeOverheadBubbleScale,
} from '../src/bubbleAnchor.ts';

test('computeOverheadBubbleScale: stays 1.0 at >= 85% and ramps smoothly down to floor (#331)', () => {
  assert.equal(computeOverheadBubbleScale(0.85), 1);
  assert.equal(computeOverheadBubbleScale(1.0), 1);
  assert.equal(computeOverheadBubbleScale(1.5), 1);
  assert.equal(computeOverheadBubbleScale(2.0), 1);

  // At 20% minimum pet scale, hits exact floor
  assert.equal(computeOverheadBubbleScale(0.2), OVERHEAD_BUBBLE_SCALE_FLOOR);
  assert.equal(computeOverheadBubbleScale(0.1), OVERHEAD_BUBBLE_SCALE_FLOOR);

  // At 30% pet scale: ~0.68 (shrinks a 280px pill to ~190px above a 126px cat)
  const at30 = computeOverheadBubbleScale(0.3);
  assert.ok(at30 >= 0.67 && at30 <= 0.69, `expected ~0.68 at 30%, got ${at30}`);
  const scaled280 = Math.round(280 * at30);
  assert.ok(scaled280 >= 188 && scaled280 <= 193, `expected ~190px width at 30%, got ${scaled280}`);

  // At 50% pet scale: smoothly between 30% and 85%
  const at50 = computeOverheadBubbleScale(0.5);
  assert.ok(at50 > at30 && at50 < 1, `expected strictly monotonic scale at 50%, got ${at50}`);
  assert.ok(Math.abs(at50 - 0.795) <= 0.005, `expected ~0.795 at 50%, got ${at50}`);

  // Monotonic across the entire range
  const samples = [0.2, 0.3, 0.4, 0.5, 0.65, 0.8, 0.85, 1.0, 1.5];
  for (let i = 1; i < samples.length; i += 1) {
    assert.ok(
      computeOverheadBubbleScale(samples[i]) >= computeOverheadBubbleScale(samples[i - 1]),
      `non-monotonic default scale between ${samples[i - 1]} and ${samples[i]}`,
    );
  }
});

test('computeOverheadBubbleScale: raises floor to 0.72 for interactive Ask / Update controls (#331)', () => {
  assert.equal(computeOverheadBubbleScale(0.2, true), OVERHEAD_BUBBLE_SCALE_INTERACTIVE_FLOOR);
  assert.equal(computeOverheadBubbleScale(0.85, true), 1);
  assert.equal(computeOverheadBubbleScale(1.0, true), 1);
  assert.equal(computeOverheadBubbleScale(1.5, true), 1);

  for (const s of [0.2, 0.3, 0.5]) {
    const defScale = computeOverheadBubbleScale(s, false);
    const intScale = computeOverheadBubbleScale(s, true);
    assert.ok(
      intScale > defScale,
      `interactive floor must stay larger than default at petScale=${s} (${intScale} vs ${defScale})`,
    );
  }

  // Non-finite inputs degrade safely to 1.0
  assert.equal(computeOverheadBubbleScale(Number.NaN), 1);
  assert.equal(computeOverheadBubbleScale(Number.POSITIVE_INFINITY, true), 1);
  assert.equal(OVERHEAD_BUBBLE_SCALE_MIN_PET, 0.2);
  assert.equal(OVERHEAD_BUBBLE_SCALE_FULL_PET, 0.85);
});

test('computeAgentBubbleAnchor: uses tightened 4px gap floor for tiny scaled stages (#331)', () => {
  // At 30% scale, a 440px tall stage is ~132px -> Math.round(132 * 0.024) = 3 -> clamped to 4px
  // For 3D 65% black cat (no headphones, no headwear): headTopFrac = 0.198 -> round(132 * 0.198) = 26
  // rawAnchorTopPx = 26 - 4 = 22 -> desiredBottomPx = 132 - 22 = 110, builtInHeadroomPx = 22 - 8 = 14
  const tiny = computeAgentBubbleAnchor({
    stageHeight: 132,
    peekEdge: 'none',
    is3D: true,
    keyboardLayout: '65',
    headphonesOn: false,
    catBreed: 'black',
    headwear: 'none',
    skinProfile: 'cat',
  });
  assert.equal(tiny.desiredBottomPx, 110);
  assert.equal(tiny.builtInHeadroomPx, 14);

  // At 100% scale (440px), Math.round(440 * 0.024) = 11 (unchanged within [4, 12])
  const full = computeAgentBubbleAnchor({
    stageHeight: 440,
    peekEdge: 'none',
    is3D: true,
    keyboardLayout: '65',
    headphonesOn: false,
    catBreed: 'black',
    headwear: 'none',
    skinProfile: 'cat',
  });
  // round(440 * 0.198) = 87, gap = 11 -> rawAnchorTopPx = 76 -> desiredBottomPx = 364
  assert.equal(full.desiredBottomPx, 364);
  assert.equal(full.builtInHeadroomPx, 68);
});

test('overhead scaling CSS & live-preview wiring regression guards (#331)', () => {
  const petCss = readFileSync(new URL('../src/pet.css', import.meta.url), 'utf8');
  const mainTs = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

  assert.ok(
    petCss.includes('transform-origin: center bottom;') &&
      petCss.includes('transform: translateX(-50%) scale(var(--overhead-scale, 1));') &&
      petCss.includes('width: calc((var(--pet-stage-w, 100vw) - 16px) / var(--overhead-scale, 1));'),
    'pet.css .overhead-stack must apply scale(--overhead-scale) with inverse layout width',
  );
  assert.ok(
    petCss.includes('transform-origin: left bottom;') &&
      petCss.includes('transform-origin: right bottom;') &&
      petCss.includes('width: calc((100vw - 12px) / var(--overhead-scale, 1));'),
    'pet.css edge-peek .overhead-stack must scale from left/right bottom with inverse width',
  );
  assert.ok(
    mainTs.includes("document.documentElement.style.setProperty('--overhead-scale'") &&
      mainTs.includes('Math.floor(agentBudget / overheadScale)') &&
      mainTs.includes('Math.round(minBubbleStageW * overheadScale)'),
    'main.ts must sync --overhead-scale, scale minBubbleStageW, and unscale agentBudget',
  );
});
