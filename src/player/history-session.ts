import type { SourceAdapter } from "./source-adapter";
import { historicalVodWindow, type ResolvedRecordingTarget } from "./history-window";
import { resolveSeekableTarget, seekableRanges, verifiedSeek } from "./seek-verifier";
import { abortError, cancellable, retryWait } from "../state/async-request";
import { MediaMetadataTimeout } from "./frame-health";

type HistoryRange = { start: number; end: number; starter?: boolean };
export interface HistoryWindow extends HistoryRange { url: string }
export interface HistoryProgress {
  requested: number;
  target: number;
  span?: { start: number; end: number };
  window: HistoryRange;
  attempt: number;
  stage: "vod-url" | "media-metadata" | "decoded-frame" | "playback-start" | "complete";
  error?: unknown;
  actual?: number;
  elapsedMs: number;
  previousFailure?: string;
}
export interface HistoryRequest {
  requested: number;
  resolution: ResolvedRecordingTarget;
  window?: HistoryWindow;
  force: boolean;
  seek: boolean;
  paused: boolean | (() => boolean);
  signal: AbortSignal;
  owns: () => boolean;
  preferStarter?: boolean;
  buffer?: (percent: number | undefined) => void;
  url: (start: number, end: number) => Promise<string>;
  progress: (state: HistoryProgress) => void;
}

/** Owns finite VOD loading, window reuse, verified seeking and bounded retries.
 * No Lit/presentation state, camera configuration, gestures or fullscreen access.
 */
export class HistorySession {
  constructor(private readonly video: HTMLVideoElement, private readonly source: SourceAdapter) {}

  async seek(request: HistoryRequest): Promise<{ window: HistoryWindow; timestamp: number }> {
    const check = () => { if (request.signal.aborted || !request.owns()) throw abortError(); };
    const { timestamp: target, span, preference } = request.resolution;
    const wantsPlayback = () => !(typeof request.paused === "function" ? request.paused() : request.paused);
    const old = request.window;
    const reusable = !request.force && old && this.source.currentUrl === old.url &&
      target >= old.start && target < old.end - .05 && !this.video.error &&
      resolveSeekableTarget(seekableRanges(this.video), this.source.mediaTimeForTimestamp(target, old.start), 3, preference) !== undefined;
    // On native HLS, target a frame near the start of the first segment.
    // Safari can repeatedly fetch the previous segment at a VOD boundary.
    const nativeHls = request.seek && Boolean(this.video.canPlayType("application/vnd.apple.mpegurl"));
    let nativeLeadIn = 2;
    const fullWindow = () => historicalVodWindow(target, Date.now() / 1000, span, nativeHls ? nativeLeadIn : undefined);
    const normal = fullWindow();
    // Use a short initial VOD only where a full continuation is known. Never
    // trim a near-live tail or the successor window opened by rollover.
    const canStartShort = nativeHls && !request.force && !!span && normal.end >= target + 15;
    const starterWindow = (): HistoryRange => ({ ...normal, end: Math.ceil(target + 5), starter: true });
    let range: HistoryRange = reusable ? old : canStartShort && request.preferStarter ? starterWindow() : normal;
    let triedStarter = !!range.starter;
    const started = performance.now();
    let previousFailure: string | undefined;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const attemptStarted = performance.now();
      let observesBuffer = true;
      let stage: HistoryProgress["stage"] = "vod-url";
      const progress = (error?: unknown, actual?: number) => {
        if (request.owns() && !request.signal.aborted) request.progress({
          requested: request.requested, target, span, window: range, attempt, stage, error, actual,
          elapsedMs: Math.round(performance.now() - started), previousFailure,
        });
      };
      try {
        check();
        const url = reusable && attempt === 1 ? old.url :
          await cancellable(request.url(range.start, range.end), request.signal);
        check();
        stage = "media-metadata"; progress();
        // Any failed decoding/loading attempt gets a fresh source. A readyState
        // from the last frame is not proof that the old playlist is usable.
        if (!(reusable && attempt === 1)) {
          const force = request.force || attempt > 1 || !!this.video.error;
          if (request.buffer) {
            request.buffer(undefined);
            await this.source.loadHistorical(url, force, request.signal, percent => {
              if (observesBuffer && request.owns() && !request.signal.aborted) request.buffer?.(percent);
            }, attempt > 1);
          } else await this.source.loadHistorical(url, force, request.signal);
        }
        check();
        let actual = this.video.currentTime;
        if (request.seek) {
          stage = "decoded-frame"; progress();
          actual = await verifiedSeek(this.video, () => this.source.mediaTimeForTimestamp(target, range.start),
            request.signal, attempt === 1 ? 12_000 : 16_000, wantsPlayback, 3, preference);
        }
        check();
        // Program-date-time preserves wall-clock mapping across discontinuities.
        const timestamp = this.source.wallClockTimestamp(range.start) ?? range.start + actual;
        if (!Number.isFinite(timestamp) || Math.abs(timestamp - request.requested) > 3.1) {
          throw new Error("Decoded frame was outside the requested recording position");
        }
        if (wantsPlayback()) {
          stage = "playback-start"; progress();
          try {
            await cancellable(this.video.play(), request.signal, 8_000);
          } catch (error) {
            check();
            // An intentional pause can interrupt play() after the seek has decoded.
            if (wantsPlayback()) throw error;
          }
          check();
        }
        stage = "complete"; progress(undefined, timestamp);
        return { window: { ...range, url }, timestamp };
      } catch (error) {
        observesBuffer = false;
        check();
        request.buffer?.(undefined);
        // check() above distinguishes a superseded request from an interruption
        // reported by the browser while this request still owns playback.
        lastError = error instanceof DOMException && error.name === "AbortError"
          ? new Error(`Browser interrupted historical playback during ${stage}`, { cause: error })
          : error;
        previousFailure = `attempt ${attempt}, ${stage}, ${Math.round(performance.now() - attemptStarted)} ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`;
        progress(lastError);
        if (attempt < 3) {
          if (range.starter) {
            // A failed short playlist must never prevent ordinary playback.
            range = fullWindow();
          } else if (canStartShort && !triedStarter && error instanceof MediaMetadataTimeout) {
            range = starterWindow();
            triedStarter = true;
          } else if (nativeHls && stage === "decoded-frame") {
            // Reusing the failed boundaries can repeat the same segment loop.
            if (range !== old) nativeLeadIn += 3;
            range = fullWindow();
          }
          await retryWait(attempt === 1 ? 400 : 1_200, request.signal);
        }
      } finally {
        observesBuffer = false;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
