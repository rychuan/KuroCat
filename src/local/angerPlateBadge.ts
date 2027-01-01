export const ANGER_PLATE_BADGE_GAP = 0;
export const ANGER_PLATE_BADGE_INK_GAP = 0;
export const ANGER_PLATE_BADGE_RIM_OVERLAP = 1;
export const ANGER_PLATE_BADGE_FONT_SCALE = 0.8;

export interface BadgeInk { left: number; right: number; top: number; bottom: number; }

export const badgeTopForInkContact = (platePaintTop: number, badgePaintBottomOffset: number, rimOverlap = 0): number =>
  platePaintTop - ANGER_PLATE_BADGE_INK_GAP - badgePaintBottomOffset + rimOverlap * ANGER_PLATE_BADGE_RIM_OVERLAP;

export function plateBadgePlacement(
  plateInk: BadgeInk, badgeWidth: number, badgeHeight: number,
  gap = ANGER_PLATE_BADGE_GAP, right = plateInk.right,
): BadgeInk {
  const bottom = plateInk.top - gap;
  return { right, bottom, left: right - badgeWidth, top: bottom - badgeHeight };
}

export function rectOverlapRatio(a: BadgeInk, b: BadgeInk): number {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return (w * h) / Math.max(1e-9, (a.right - a.left) * (a.bottom - a.top));
}

export const badgeInsideBox = (rect: BadgeInk, boxW: number, boxH: number): boolean =>
  rect.left >= -1e-6 && rect.top >= -1e-6 && rect.right <= boxW + 1e-6 && rect.bottom <= boxH + 1e-6;

export const badgeShiftIntoBox = (rect: BadgeInk, boxW: number, boxH: number): { dx: number; dy: number } => ({
  dx: rect.left < 0 ? -rect.left : rect.right > boxW ? boxW - rect.right : 0,
  dy: rect.top < 0 ? -rect.top : rect.bottom > boxH ? boxH - rect.bottom : 0,
});

export const badgeScaleLadder = (): readonly number[] => [ANGER_PLATE_BADGE_FONT_SCALE, 0.7, 0.6];

export function plateComponentUnion(plateInk: BadgeInk, badge: BadgeInk | null): { ink: BadgeInk; centerX: number; centerY: number } {
  const ink = badge
    ? {
        left: Math.min(plateInk.left, badge.left), right: Math.max(plateInk.right, badge.right),
        top: Math.min(plateInk.top, badge.top), bottom: Math.max(plateInk.bottom, badge.bottom),
      }
    : { ...plateInk };
  return { ink, centerX: (ink.left + ink.right) / 2, centerY: (ink.top + ink.bottom) / 2 };
}
