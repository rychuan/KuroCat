/**
 * Round 101: the scene half of the level-up punch — the desk hop and the cat's spring impulse.
 *
 * The plate's scale punch lives in `angerPlate.ts`; this file only holds the numbers the 3D engine
 * feeds `sDeskHop` / `sSquash` / `sYaw`, plus the two pure predicates that decide when a rise is a
 * punch and when the pet may react. Everything is a scalar; nothing here allocates per frame.
 */

/**
 * Owner feedback (round 102): the round-101 desk hop projected to under 0.1 px, so it was invisible.
 * The values below are **reverse-solved from the pixel targets**, using the real board transform
 * (board world centre ≈ `(0.24, 0.115, 2.18)`, `Spring1D(0, 9.2, 0.34)`) and the owner camera
 * (fov 22°, anchor `(0.06, 0.82, 0.36)`, `renderScale 0.5`):
 *
 *   kick   peak world   px @280×220   px @420×440
 *   0.12   0.001290     0.043         0.082
 *   0.24   0.002580     0.086         0.165
 *   0.40   0.004299     0.143         0.275
 *   0.60   0.006449     0.214         0.412
 *   0.80   0.008599     0.286         0.550
 *
 * Targets: 2.5–3.0 px small, 4.0–5.0 px large. The projection ratio is ~1.92×, so the small window
 * needs a slightly larger kick than the large one to hit its band:
 *   7.1 → 2.54 px small;  6.5 → 4.47 px large.
 * The cap on the fit's input is in `angerPlate.ts` (`ANGER_PLATE_DESK_HOP_CAP`).
 */
export const LEVEL_UP_PUNCH = {
  /** `sDeskHop.kick` — large window (420×440): 4.47 px projected. */
  deskKick: 6.5,
  /** `sDeskHop.kick` — small window (280×220): 2.54 px projected. */
  deskKickSmall: 7.1,
  /** `sSquash.kick` — negative tenses the pet up (round 102: one notch stronger than 0.6). */
  squashKick: -0.9,
  squashKickSmall: -0.6,
  /** `sYaw.kick` — a short head turn (round 102: one notch stronger than 0.8). */
  yawKick: 1.1,
  yawKickSmall: 0.75,
} as const;

/**
 * Round 102: rapid successive rises only reset the punch — they do not stack a second impulse inside
 * one punch window. Returns true when this rise may kick the desk/pet.
 */
export const LEVEL_UP_PUNCH_WINDOW_SEC = 0.12;

export function levelUpPunchImpulseDue(lastAt: number, t: number): boolean {
  return !(lastAt >= 0 && t - lastAt < LEVEL_UP_PUNCH_WINDOW_SEC);
}

/** Same small/large split the plate uses, from the window size (the engine has no plate height). */
export function levelUpPunchSmall(viewW: number, viewH: number): boolean {
  return viewW <= 320 || viewH <= 260;
}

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
