/**
 * Round 105: double-click the cat's belly to snap the window into Edge-Peek.
 *
 * Owner rules:
 * - the first body tap keeps its original immediate feedback (`wake + sSquash.kick(0.55)`);
 * - a second body tap within 300 ms and 16 CSS px turns the pair into a peek, based on the click
 *   half of the window;
 * - already peeking → the second click reaches the upstream `dblclick` and restores the window
 *   (the 350ms suppression window has already expired).
 *
 * Everything here is scalar state, so an ordinary frame allocates nothing.
 */

export const BELLY_TAP = {
  /** Maximum time between the two taps (seconds, engine elapsed). */
  maxIntervalSec: 0.3,
  /** Maximum centroid distance between the two taps, CSS px. */
  maxDistancePx: 16,
  /** A native drag past this many px cancels the pending pair (the drag path owns it). */
  dragCancelPx: 6,
  /** Peek spring rate for the double-click gesture, and the normal drag rate to restore. */
  quickHz: 6.0,
  normalHz: 4.4,
  /** How long the quick rate stays on before the spring returns to the drag feel. */
  quickRestoreMs: 300,
  /** Round 109: the browser's `dblclick` must not cancel the peek a belly double-tap just asked for. */
  dblclickSuppressMs: 350,
} as const;

const MAX_DISTANCE_SQ = BELLY_TAP.maxDistancePx * BELLY_TAP.maxDistancePx;

/** The body zone is the whole belly; other zones never pair. */
export type BellyTapZone = 'body' | 'nose' | 'chin' | 'head' | 'tail' | null;

/**
 * Scalar double-tap detector. `tap` returns true only on the second qualifying body tap; a miss
 * (too slow, too far, wrong zone, not eligible) starts a new candidate from this tap, so a quick
 * third tap can still pair.
 */
export class BellyTapTracker {
  private firstAt = Number.NaN;
  private firstX = 0;
  private firstY = 0;

  public tap(atSec: number, x: number, y: number, zone: BellyTapZone, eligible: boolean): boolean {
    if (!eligible || zone !== 'body') {
      this.cancel();
      return false;
    }
    if (!Number.isNaN(this.firstAt)) {
      const dt = atSec - this.firstAt;
      const dx = x - this.firstX;
      const dy = y - this.firstY;
      if (dt >= 0 && dt <= BELLY_TAP.maxIntervalSec && dx * dx + dy * dy <= MAX_DISTANCE_SQ) {
        this.cancel();
        return true;
      }
    }
    this.firstAt = atSec;
    this.firstX = x;
    this.firstY = y;
    return false;
  }

  public cancel(): void {
    this.firstAt = Number.NaN;
  }

  public get pending(): boolean {
    return !Number.isNaN(this.firstAt);
  }
}

/**
 * Fallback only (round 111): the Rust `peek_edge_for_cursor` command picks the side from the
 * cursor's screen. This old clientX half-window rule is used when that command cannot tell (`""`,
 * including non-macOS or a command failure).
 */
export function bellyPeekEdge(clientX: number, windowWidth: number): 'left' | 'right' {
  return clientX < windowWidth / 2 ? 'left' : 'right';
}

/** Prefer the cursor-screen command; `""` (or anything unexpected) falls back to the half-window. */
export function resolveBellyPeekEdge(
  commandEdge: string,
  clientX: number,
  windowWidth: number,
): 'left' | 'right' {
  if (commandEdge === 'left' || commandEdge === 'right') return commandEdge;
  return bellyPeekEdge(clientX, windowWidth);
}

/** True inside the belly-tap suppression window: the synthetic `dblclick` must be ignored. */
export function bellyDblclickSuppressed(nowMs: number, suppressUntilMs: number): boolean {
  return nowMs < suppressUntilMs;
}
