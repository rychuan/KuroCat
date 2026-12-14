/**
 * The anger plate's effect units (round 66).
 *
 * The plate itself (layout, bake, pool, lifecycle, placement) lives in `angerPlate.ts`; an effect is
 * one small file that owns its own constants, its own preallocated state and its own drawing, and
 * knows nothing about its siblings. The host keeps one instance per mount and runs a fixed list:
 *
 *   schedule(ctx)  once per shout (or when a switch re-enables the effect)
 *   draw(ctx)      every visible frame, once per pass (`back` → plate → `front`)
 *   release()      when the switch turns off or the mount hides; never touches the plate's pool,
 *                  its line cursor or the content revision
 *
 * The context is a single object per mount, written in place every frame — no per-frame allocation,
 * no per-frame context or effect construction. Adding a second effect is a new file plus one entry
 * in `createPlateFx()`; the host does not grow a field per effect.
 */

import { createArcFx } from './angerPlateFxArc.ts';

/** Which side of the plate's `drawImage` an effect is painting. */
type FxPass = 'back' | 'front';

/** Per-mount frame context, mutated in place by the host. All sizes are the plate's local CSS px. */
export interface FxFrameContext {
  /** The overlay's 2D context; the host has already translated/rotated it onto the plate's centre. */
  ctx: CanvasRenderingContext2D | null;
  pass: FxPass;
  /** Seconds since the shout started (the plate's own age; < 0 when nothing is on screen). */
  ageSec: number;
  /** True on the first frame of a fresh shout. */
  started: boolean;
  /** The plate's drawn height `H` (the quad's, before the phase's pop scale). */
  hCss: number;
  /** Half the visible ink box, the anchors' radii. */
  halfInkW: number;
  halfInkH: number;
  /** Round 78: the run's live effective anger level, 0…3 (already capped by the manual tier). */
  level: number;
  /**
   * Round 84: the plate's own opacity this frame (1 through the hold, `1 − t²` over the fade). Effects
   * multiply their alpha by it so a topped-up plate's final fade takes the arcs with it.
   */
  plateOpacity: number;
  /** Round 95: the union centre of the plate ink and the LV badge, in plate-local CSS px. */
  centerX: number;
  centerY: number;
  /**
   * Round 101: the run age (seconds) of the last level-up punch, or `-1`. The arc effect reads it
   * for its 100 ms burst; purely a scalar, nothing is allocated for it.
   */
  punchAt: number;
}

/** The settings slice an effect may gate itself on. */
export interface FxSettings {
  arcs: boolean;
}

/** One effect unit. Sibling effects never see each other. */
export interface FxUnit {
  readonly id: string;
  isEnabled(settings: FxSettings): boolean;
  schedule(ctx: FxFrameContext): void;
  draw(ctx: FxFrameContext): void;
  release(): void;
}

/**
 * The effects a mount owns, in draw order within a pass. Adding one is: a new file with a factory,
 * one entry here, and the switch's field in `FxSettings`. The host never grows a field per effect.
 */
export function createPlateFx(): FxUnit[] {
  return [createArcFx()];
}
