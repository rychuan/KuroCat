/**
 * Round 95: the LV badge is part of the plate component (plan-15 route B). It is still its own small
 * bake, but it is drawn **inside the plate's transform** — same translate/rotate/scale/opacity — so
 * the whole component pops, shakes and fades together. This file owns only the pure geometry; the
 * host (`angerPlate.ts`) owns the bake and the draw.
 *
 * Coordinates are the plate's local draw space: origin at the quad centre, x right, y **down**
 * (canvas), the quad spanning `[-w/2, w/2] × [-h/2, h/2]`.
 */

/**
 * Box-level gap kept for the pure placement helper. Round 99: the host no longer uses it for the
 * vertical position — it aligns the **painted alpha ink** instead (see `ANGER_PLATE_BADGE_INK_GAP`).
 */
export const ANGER_PLATE_BADGE_GAP = 0;

/** Owner, 2026-12-22: the two painted ink edges touch exactly, with no CSS-pixel gap. */
export const ANGER_PLATE_BADGE_INK_GAP = 0;

/** Owner, 2026-12-23: 1 overlaps both coloured rims completely; 0 only touches their outer edges. */
export const ANGER_PLATE_BADGE_RIM_OVERLAP = 1;

/**
 * The badge's draw-top so its painted bottom sits `INK_GAP` above the plate's painted top, then moves
 * down by both rim widths. `badgePaintBottomOffset` is in the badge's own drawn CSS coordinates.
 */
export function badgeTopForInkContact(
  platePaintTop: number,
  badgePaintBottomOffset: number,
  rimOverlap = 0,
): number {
  return platePaintTop - ANGER_PLATE_BADGE_INK_GAP - badgePaintBottomOffset + rimOverlap * ANGER_PLATE_BADGE_RIM_OVERLAP;
}

/**
 * Owner decision, 2026-12-23: the badge uses **0.80 ×** the plate's font size. This is only the
 * baseline; a window that cannot fit it still uses the shrink ladder below, after trying to move the
 * whole component, and never hides it.
 */
export const ANGER_PLATE_BADGE_FONT_SCALE = 0.8;

export interface BadgeInk {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * One line above the plate, right edges aligned: `badge.right = plateInk.right`,
 * `badge.bottom = plateInk.top - gap`. A badge wider than the plate extends to the left; it is never
 * clipped by the plate's width.
 */
export function plateBadgePlacement(
  plateInk: BadgeInk,
  badgeWidth: number,
  badgeHeight: number,
  gap = ANGER_PLATE_BADGE_GAP,
  /** Round 97: default is the plate's ink right; the host passes the window's right edge instead. */
  right = plateInk.right,
): BadgeInk {
  const bottom = plateInk.top - gap;
  return { right, bottom, left: right - badgeWidth, top: bottom - badgeHeight };
}

/** Overlap area of two rects divided by the first rect's area (0…1) — the cat-silhouette report. */
export function rectOverlapRatio(a: BadgeInk, b: BadgeInk): number {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const area = Math.max(1e-9, (a.right - a.left) * (a.bottom - a.top));
  return (w * h) / area;
}

/** True when `rect` (already in screen space) is fully inside the overlay box. */
export function badgeInsideBox(rect: BadgeInk, boxW: number, boxH: number): boolean {
  return rect.left >= -1e-6 && rect.top >= -1e-6 && rect.right <= boxW + 1e-6 && rect.bottom <= boxH + 1e-6;
}

/** The smallest translation (applied to the whole component) that puts the badge inside the box. */
export function badgeShiftIntoBox(rect: BadgeInk, boxW: number, boxH: number): { dx: number; dy: number } {
  const dx = rect.left < 0 ? -rect.left : rect.right > boxW ? boxW - rect.right : 0;
  const dy = rect.top < 0 ? -rect.top : rect.bottom > boxH ? boxH - rect.bottom : 0;
  return { dx, dy };
}

/**
 * The space-deficiency ladder, as multiples of the plate's font: the first entry is the 0.80 baseline
 * `ANGER_PLATE_BADGE_FONT_SCALE`, then 0.70 and 0.60. Translate first (the caller); the ladder only
 * shrinks the badge and never hides it. The baseline and the ladder are different things: the baseline
 * is the normal look, the ladder only engages when the window cannot fit it.
 */
export function badgeScaleLadder(): readonly number[] {
  return [ANGER_PLATE_BADGE_FONT_SCALE, 0.7, 0.6];
}

/**
 * Union of the plate ink and the badge ink, in local draw space — the arc field's new envelope and
 * centre. `fxCenterX/Y` is the union centre, which is what makes the arcs surround the whole
 * component instead of only the lettering.
 */
export function plateComponentUnion(
  plateInk: BadgeInk,
  badge: BadgeInk | null,
): { ink: BadgeInk; centerX: number; centerY: number } {
  const ink = badge
    ? {
        left: Math.min(plateInk.left, badge.left),
        right: Math.max(plateInk.right, badge.right),
        top: Math.min(plateInk.top, badge.top),
        bottom: Math.max(plateInk.bottom, badge.bottom),
      }
    : { ...plateInk };
  return { ink, centerX: (ink.left + ink.right) / 2, centerY: (ink.top + ink.bottom) / 2 };
}
