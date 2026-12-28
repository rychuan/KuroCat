/**
 * The upstream `notail_blink` art is a happy closed-eye expression (it also
 * turns the mouth into a smile and adds blush). Using it as a routine blink
 * makes the face briefly change expression every few seconds. Keep the crisp
 * idle art and borrow only the closed eyelid regions, feathered into the
 * unchanged face, for a neutral blink.
 */
export interface DaFeiYuBlinkRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Inclusive pixel bounds in the native 224x278 sprite. The mouth/cheeks and the
// original centre bangs remain from `notail_idle`; only the two eye patches are
// taken from `notail_blink`.
export const DA_FEIYU_NEUTRAL_BLINK_EYE_RECTS: readonly DaFeiYuBlinkRect[] = [
  { left: 62, top: 120, right: 105, bottom: 151 },
  { left: 119, top: 120, right: 158, bottom: 151 },
];

export const DA_FEIYU_NEUTRAL_BLINK_FEATHER = 3;

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Returns the closed-eyelid compositing weight for a native sprite pixel.
 * 1 = fully use the blink eyelid patch, 0 = fully keep the idle sprite.
 */
export function daFeiYuNeutralBlinkMaskWeight(x: number, y: number): number {
  let weight = 0;
  for (const r of DA_FEIYU_NEUTRAL_BLINK_EYE_RECTS) {
    const outsideX = Math.max(r.left - x, x - r.right, 0);
    const outsideY = Math.max(r.top - y, y - r.bottom, 0);
    const outside = Math.max(outsideX, outsideY);
    weight = Math.max(
      weight,
      1 - smoothstep01(outside / DA_FEIYU_NEUTRAL_BLINK_FEATHER),
    );
  }
  return weight;
}
