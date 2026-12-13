/**
 * Round 76: how a shout's live `annoy` lifts the plate's intensity tier.
 *
 * The owner's 2026-12-13 decision: the menu's 「强度」 is a **baseline / lower bound**, and the anger
 * value at the moment the shout starts may raise it by at most two tiers. The value is read **once**,
 * when the run starts (`advance.started`), and the run then locks it — a decaying or rising `annoy`
 * cannot change the arcs or the plate's shake mid-shout. Pure functions, no imports, no allocation.
 *
 *   annoy a             bonus   low base (8)   mid base (12)   high base (16)
 *   0.45 ≤ a < 0.65      +0      8              12              16
 *   0.65 ≤ a < 0.85      +1      12             16              16
 *   0.85 ≤ a ≤ 1.0       +2      16             16              16
 *
 * Missing / non-finite / below-range `annoy` reads as 0.45, i.e. exactly the old behaviour.
 */

export const ANGER_PLATE_ANNOY = {
  /** The floor, and the value any invalid input reads as. */
  base: 0.45,
  /** First / second step boundaries — exact, no rounding. */
  step1: 0.65,
  step2: 0.85,
  /** `min(2, manual + bonus)`: two is the highest tier the product has. */
  maxTier: 2,
} as const;

/** A value inside the mapping's domain, or the floor for anything invalid/out of range. */
export function normalizeAngerAnnoy(annoy: unknown): number {
  if (typeof annoy !== 'number' || !Number.isFinite(annoy)) return ANGER_PLATE_ANNOY.base;
  if (annoy < ANGER_PLATE_ANNOY.base || annoy > 1) return ANGER_PLATE_ANNOY.base;
  return annoy;
}

/** 0 / 1 / 2 from the shout's anger. Boundaries are exact: 0.65 → 1, 0.85 → 2. */
export function angerPlateBonus(annoy: unknown): number {
  const a = normalizeAngerAnnoy(annoy);
  if (a < ANGER_PLATE_ANNOY.step1) return 0;
  if (a < ANGER_PLATE_ANNOY.step2) return 1;
  return 2;
}

/**
 * The effective tier for a run: `min(2, manualTier + bonus)` while 「跟随怒气」 is on, the manual tier
 * untouched while it is off (so the arcs, the plate's shake and the fit are all exactly the old
 * values).
 */
export function angerPlateTier(manualTier: number, annoy: unknown, followAnger: boolean): number {
  const manual = Math.max(0, Math.min(ANGER_PLATE_ANNOY.maxTier, Math.round(manualTier) || 0));
  if (!followAnger) return manual;
  return Math.min(ANGER_PLATE_ANNOY.maxTier, manual + angerPlateBonus(annoy));
}
