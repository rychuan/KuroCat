export const BELLY_TAP = {
  maxIntervalSec: 0.3, maxDistancePx: 16, dragCancelPx: 6,
  quickHz: 6.0, normalHz: 4.4, quickRestoreMs: 300, dblclickSuppressMs: 350,
} as const;

const MAX_DISTANCE_SQ = BELLY_TAP.maxDistancePx * BELLY_TAP.maxDistancePx;
export type BellyTapZone = 'body' | 'nose' | 'chin' | 'head' | 'tail' | null;

export class BellyTapTracker {
  private firstAt = Number.NaN;
  private firstX = 0;
  private firstY = 0;

  public tap(atSec: number, x: number, y: number, zone: BellyTapZone, eligible: boolean): boolean {
    if (!eligible || zone !== 'body') { this.cancel(); return false; }
    if (!Number.isNaN(this.firstAt)) {
      const dt = atSec - this.firstAt, dx = x - this.firstX, dy = y - this.firstY;
      if (dt >= 0 && dt <= BELLY_TAP.maxIntervalSec && dx * dx + dy * dy <= MAX_DISTANCE_SQ) { this.cancel(); return true; }
    }
    this.firstAt = atSec; this.firstX = x; this.firstY = y;
    return false;
  }

  public cancel(): void { this.firstAt = Number.NaN; }
  public get pending(): boolean { return !Number.isNaN(this.firstAt); }
}

export const bellyPeekEdge = (clientX: number, windowWidth: number): 'left' | 'right' => (clientX < windowWidth / 2 ? 'left' : 'right');
export const resolveBellyPeekEdge = (commandEdge: string, clientX: number, windowWidth: number): 'left' | 'right' =>
  commandEdge === 'left' || commandEdge === 'right' ? commandEdge : bellyPeekEdge(clientX, windowWidth);
export const bellyDblclickSuppressed = (nowMs: number, suppressUntilMs: number): boolean => nowMs < suppressUntilMs;
