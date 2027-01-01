// One physical click can be reported twice (the window's own `click` and the backend's native
// tap); the second report lands within a few milliseconds at the same spot and is an echo.

export const HEAD_CHAT_TAP = {
  maxIntervalMs: 400,
  maxDistancePx: 24,
  echoMs: 50,
  echoPx: 6,
  /** The chin keeps its own scratch reaction and does not count as the head. */
  zones: ['head', 'nose'],
} as const;

export type HeadTapZone = 'nose' | 'chin' | 'tail' | 'head' | 'body' | null;

export class HeadTapTracker {
  private firstAt = Number.NaN;
  private firstX = 0;
  private firstY = 0;
  private lastAt = Number.NaN;
  private lastX = 0;
  private lastY = 0;

  /** True only on the second qualifying tap. */
  public tap(atMs: number, x: number, y: number, zone: HeadTapZone, eligible: boolean): boolean {
    if (!eligible || zone === null || !(HEAD_CHAT_TAP.zones as readonly string[]).includes(zone)) {
      this.cancel();
      return false;
    }
    if (!Number.isNaN(this.firstAt) && atMs < this.firstAt) {
      this.firstAt = atMs;
      this.firstX = x;
      this.firstY = y;
      this.lastAt = atMs;
      this.lastX = x;
      this.lastY = y;
      return false;
    }
    if (!Number.isNaN(this.lastAt) && atMs - this.lastAt <= HEAD_CHAT_TAP.echoMs && this.near(this.lastX, this.lastY, x, y, HEAD_CHAT_TAP.echoPx)) {
      return false;
    }
    const pair = !Number.isNaN(this.firstAt) && atMs - this.firstAt <= HEAD_CHAT_TAP.maxIntervalMs && this.near(this.firstX, this.firstY, x, y, HEAD_CHAT_TAP.maxDistancePx);
    this.lastAt = atMs;
    this.lastX = x;
    this.lastY = y;
    if (pair) {
      this.firstAt = Number.NaN;
      return true;
    }
    this.firstAt = atMs;
    this.firstX = x;
    this.firstY = y;
    return false;
  }

  public cancel(): void {
    this.firstAt = Number.NaN;
    this.lastAt = Number.NaN;
  }

  private near(ax: number, ay: number, bx: number, by: number, limit: number): boolean {
    return Math.hypot(ax - bx, ay - by) <= limit;
  }
}

const tracker = new HeadTapTracker();

/** Feeds one reported tap; true when that tap completed a double-click on the head. */
export function headChatDoubleTap(atMs: number, x: number, y: number, zone: HeadTapZone, eligible: boolean): boolean {
  return tracker.tap(atMs, x, y, zone, eligible);
}
