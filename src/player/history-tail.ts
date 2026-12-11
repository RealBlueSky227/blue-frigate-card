/** Detect finite VOD exhaustion even when Safari never dispatches `ended`.
 * A stalled middle segment is a transport failure, not a window boundary.
 */
export class HistoryTail {
  private time?: number;
  private advancedAt = 0;

  reset(): void { this.time = undefined; this.advancedAt = 0; }

  exhausted(video: Pick<HTMLVideoElement, "currentTime" | "duration" | "ended" | "seeking">, now = Date.now()): boolean {
    if (video.seeking) { this.reset(); return false; }
    if (this.time === undefined || Math.abs(video.currentTime - this.time) > .02) {
      this.time = video.currentTime;
      this.advancedAt = now;
    }
    return video.ended || (Number.isFinite(video.duration) && video.duration > 0 &&
      video.currentTime >= video.duration - .75 && now - this.advancedAt >= 1500);
  }
}
