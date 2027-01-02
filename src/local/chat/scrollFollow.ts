export const FOLLOW_BOTTOM_THRESHOLD_PX = 32;

export class FrameCoalescer {
  private pending = false;

  schedule(request: (callback: () => void) => number, run: () => void): boolean {
    if (this.pending) return false;
    this.pending = true;
    request(() => {
      this.pending = false;
      run();
    });
    return true;
  }
}

export class FollowController {
  private following = true;
  private unread = 0;

  get isFollowing(): boolean { return this.following; }
  get unreadCount(): number { return this.unread; }

  onScroll(distanceFromBottom: number): void {
    this.following = distanceFromBottom <= FOLLOW_BOTTOM_THRESHOLD_PX;
    if (this.following) this.unread = 0;
  }

  onNewContent(count = 1): void {
    if (!this.following) this.unread += Math.max(0, count);
  }

  followBottom(): void {
    this.following = true;
    this.unread = 0;
  }
}
