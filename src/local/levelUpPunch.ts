/**
 * Level-up punch impulses (reverse-solved from pixel targets):
 *   7.1 → 2.54 px small;  6.5 → 4.47 px large.
 */
export const LEVEL_UP_PUNCH = {
  deskKick: 6.5,
  deskKickSmall: 7.1,
  squashKick: -0.9,
  squashKickSmall: -0.6,
  yawKick: 1.1,
  yawKickSmall: 0.75,
} as const;

export const LEVEL_UP_PUNCH_WINDOW_SEC = 0.12;

export const levelUpPunchImpulseDue = (lastAt: number, t: number): boolean =>
  !(lastAt >= 0 && t - lastAt < LEVEL_UP_PUNCH_WINDOW_SEC);

export const levelUpPunchSmall = (viewW: number, viewH: number): boolean => viewW <= 320 || viewH <= 260;

export const levelUpPunchOnRise = (prevLevel: number, level: number): boolean => level > prevLevel && prevLevel >= 1;

export const petPunchEligible = (
  isCross: boolean, privacy: boolean, asleep: boolean, scruffed: boolean,
  booped: boolean, dizzy: boolean, dragging: boolean, tailDemo: boolean, naiwa: boolean,
): boolean => isCross && !privacy && !asleep && !scruffed && !booped && !dizzy && !dragging && !tailDemo && !naiwa;
