import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

/**
 * v5.2.2 lifts the AI bubble above tall headwear (Golden Crown / Plaza hats / wizard, chef, halo
 * towers), and the multi-agent island change lets up to four agents' bubbles stack upward from
 * that same anchor. The two features meet here: with a tall hat *and* four pills at once, the
 * stack must still clear the hat and the top pill must never be clipped by the window.
 *
 * `computeAgentBubbleAnchor` and `computeAgentBubbleStackLayout` are pure, but `agentCompanion.ts`
 * imports the pet audio module (vite `?url` assets), so it is loaded through a Vite server the
 * same way `test-orca-bubble-priority.mjs` mounts the controller.
 */

const nativeSetTimeout = globalThis.setTimeout;
globalThis.window = {
  setTimeout: (fn, ms) => {
    const handle = nativeSetTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { computeAgentBubbleAnchor, computeAgentBubbleStackLayout } = await vite.ssrLoadModule(
  '/src/agentCompanion.ts',
);

/** A 1280×800 desktop pet: 200 px stage, 2D cat, 108-key layout, no headphones. */
const STAGE_H = 200;
const PILL_H = 23; // 4 px padding × 2 + 11.5 px × 1.3 line-height, rounded
const PILL_GAP = 4;
const TOP_MARGIN = 6;

const stackOf = (pills) => (pills > 0 ? pills * PILL_H + (pills - 1) * PILL_GAP : 0);

const anchorOf = (headwear, extra = {}) =>
  computeAgentBubbleAnchor({
    stageHeight: STAGE_H,
    peekEdge: 'none',
    is3D: false,
    keyboardLayout: '108',
    headphonesOn: false,
    catBreed: 'black',
    headwear,
    ...extra,
  });

const layoutOf = ({ headwear = 'tall', pills = 4, appliedHeadroomPx = 0, extra = {} } = {}) => {
  const anchor = anchorOf(headwear, extra);
  const stackHeightPx = stackOf(pills);
  return {
    anchor,
    stackHeightPx,
    ...computeAgentBubbleStackLayout({
      anchor,
      stackHeightPx,
      visible: pills > 0,
      stageHeight: STAGE_H,
      windowHeight: STAGE_H + appliedHeadroomPx,
      appliedHeadroomPx,
    }),
  };
};

test('tall headwear lifts the whole stack, and taller headwear lifts it further', () => {
  const none = anchorOf('none');
  const crown = anchorOf('crown');
  const hat = anchorOf('hat');
  const tall = anchorOf('tall');
  // Higher on screen == larger bottom offset.
  assert.ok(tall.desiredBottomPx > hat.desiredBottomPx, 'tall outranks a plain hat');
  assert.ok(hat.desiredBottomPx > crown.desiredBottomPx, 'hat outranks the crown');
  assert.ok(crown.desiredBottomPx > none.desiredBottomPx, 'any headwear outranks bare ears');
  // A hat that reaches past the top of the base stage leaves negative built-in headroom, which is
  // what pushes the pills into the apron the native window adds above the pet.
  assert.ok(tall.builtInHeadroomPx < 0, `a tall hat needs apron: ${tall.builtInHeadroomPx}`);
  assert.ok(none.builtInHeadroomPx > 0, 'bare ears leave room inside the stage');
});

test('the headroom request is a function of the whole stack, not of one bubble', () => {
  const one = layoutOf({ pills: 1 });
  const four = layoutOf({ pills: 4 });
  assert.equal(one.headroomPx, Math.ceil(one.stackHeightPx - one.anchor.builtInHeadroomPx));
  assert.equal(four.headroomPx, Math.ceil(four.stackHeightPx - four.anchor.builtInHeadroomPx));
  // Exactly the three extra pills plus their gaps: nothing about a single-bubble assumption here.
  assert.equal(
    four.headroomPx - one.headroomPx,
    stackOf(4) - stackOf(1),
    `four pills need ${four.headroomPx} px, one needs ${one.headroomPx} px`,
  );
  assert.ok(four.headroomPx > one.headroomPx, 'a taller stack must ask for more room');
});

test('a tall hat plus four bubbles: the hat stays clear once the window has grown', () => {
  const cold = layoutOf({ pills: 4 });
  // First pass: the window has not grown yet, so the stack is clamped down (it must not be clipped).
  assert.equal(cold.clamped, true, 'before the apron exists, the stack is moved down');
  assert.ok(cold.bottomPx < cold.anchor.desiredBottomPx);

  // Second pass, after `set_agent_bubble_headroom` granted what the first pass asked for.
  const warm = layoutOf({ pills: 4, appliedHeadroomPx: cold.headroomPx });
  assert.equal(warm.clamped, false, 'with the apron granted the anchor wins again');
  assert.equal(warm.bottomPx, warm.anchor.desiredBottomPx, 'hat clearance is preserved, not eaten by the stack');
  assert.equal(warm.headroomPx, cold.headroomPx, 'and the request is stable: no resize loop');

  // The top pill fits inside the grown window with the breathing margin to spare.
  const windowH = STAGE_H + warm.headroomPx;
  assert.ok(
    warm.bottomPx + warm.stackHeightPx + TOP_MARGIN <= windowH,
    `${warm.bottomPx} + ${warm.stackHeightPx} + ${TOP_MARGIN} must fit in ${windowH}`,
  );
});

test('all four pills stay visible when the pet is parked at the top of the screen', () => {
  // A window that cannot grow (work_area.top) still has to show every pill, so the stack moves
  // down over the headwear instead of losing its top bubble to `overflow: hidden`.
  const stuck = layoutOf({ pills: 4, appliedHeadroomPx: 0 });
  assert.equal(stuck.clamped, true);
  assert.equal(stuck.bottomPx, STAGE_H - stuck.stackHeightPx - TOP_MARGIN);
  assert.ok(stuck.bottomPx >= 0, 'the stack bottom stays inside the stage');
  assert.ok(stuck.bottomPx + stuck.stackHeightPx + TOP_MARGIN <= STAGE_H, 'the top pill is not clipped');
  assert.ok(
    stuck.bottomPx < stuck.anchor.desiredBottomPx,
    'and the documented tradeoff is that it then covers the hat',
  );
});

test('four bubbles in edge-peek mode hug the peeking head plus the hat', () => {
  const peekTall = layoutOf({ pills: 4, extra: { peekEdge: 'left' } });
  const peekBare = layoutOf({ pills: 4, headwear: 'none', extra: { peekEdge: 'left' } });
  assert.ok(
    peekTall.anchor.desiredBottomPx > peekBare.anchor.desiredBottomPx,
    'the hat still lifts the stack when the pet is peeking',
  );
  assert.ok(
    peekTall.anchor.desiredBottomPx !== layoutOf({ pills: 4 }).anchor.desiredBottomPx,
    'and peeking is its own anchor, not the seated one',
  );
  const warm = layoutOf({
    pills: 4,
    appliedHeadroomPx: peekTall.headroomPx,
    extra: { peekEdge: 'left' },
  });
  assert.equal(warm.bottomPx, warm.anchor.desiredBottomPx);
});

test('an empty stack leaves the anchor untouched and asks for no room', () => {
  const empty = layoutOf({ pills: 0 });
  assert.equal(empty.headroomPx, 0, 'no pills, no apron');
  assert.equal(empty.bottomPx, Math.max(0, Math.round(empty.anchor.desiredBottomPx)));
  assert.equal(empty.clamped, false);
});
