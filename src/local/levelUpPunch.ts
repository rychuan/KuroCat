/**
 * Round 101: the scene half of the level-up punch — the desk hop and the cat's spring impulse.
 *
 * The plate's scale punch lives in `angerPlate.ts`; this file only holds the numbers the 3D engine
 * feeds `sDeskHop` / `sSquash` / `sYaw`, plus the two pure predicates that decide when a rise is a
 * punch and when the pet may react. Everything is a scalar; nothing here allocates per frame.
 */

/** Owner-approved impulses (large window / small window). */
export const LEVEL_UP_PUNCH = {
  /** `sDeskHop.kick` — a small downward hop, not a board teleport. */
  deskKick: 0.12,
  deskKickSmall: 0.08,
  /** `sSquash.kick` — negative tenses the pet up. */
  squashKick: -0.6,
  squashKickSmall: -0.4,
  /** `sYaw.kick` — a short head turn. */
  yawKick: 0.8,
  yawKickSmall: 0.5,
} as const;

/**
 * A real rise into LV2 or LV3. LV0→LV1 already owns the plate's opening pop, so it does not stack a
 * second desk/pet punch; a reset to 0 is not a rise at all.
 */
export function levelUpPunchOnRise(prevLevel: number, level: number): boolean {
  return level > prevLevel && prevLevel >= 1;
}

/**
 * The pet reacts only while angry and when no other pose owns the spring channels. Positional on
 * purpose: a rise frame must not build an options object.
 */
export function petPunchEligible(
  isCross: boolean,
  privacy: boolean,
  asleep: boolean,
  scruffed: boolean,
  booped: boolean,
  dizzy: boolean,
  dragging: boolean,
  tailDemo: boolean,
  naiwa: boolean,
): boolean {
  return (
    isCross && !privacy && !asleep && !scruffed && !booped && !dizzy && !dragging && !tailDemo && !naiwa
  );
}
