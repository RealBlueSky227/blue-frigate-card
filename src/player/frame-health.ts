type VideoWithFrameMetrics = HTMLVideoElement & {
  webkitDecodedFrameCount?: number;
  requestVideoFrameCallback?: (callback: (now: number, metadata: VideoFrameCallbackMetadata) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export interface VideoFrameCallbackMetadata { mediaTime?: number; presentedFrames?: number }
export type FrameProgressMode = "presented-frames" | "decoded-frames" | "media-time";

export class FrameProgressTracker {
  lastMediaTime?: number;
  lastFrameAt?: number;
  mode: FrameProgressMode = "media-time";
  private lastPresentedFrames?: number;
  private lastDecodedFrames?: number;

  observe(mediaTime: number, now = Date.now()): boolean {
    this.mode = "media-time";
    if (!Number.isFinite(mediaTime)) return false;
    const advanced = this.lastMediaTime === undefined || Math.abs(mediaTime - this.lastMediaTime) >= 0.04;
    if (advanced) this.mark(mediaTime, now);
    return advanced;
  }

  observeVideo(video: HTMLVideoElement, now = Date.now()): boolean {
    const quality = video.getVideoPlaybackQuality?.();
    if (quality && Number.isFinite(quality.totalVideoFrames)) {
      this.mode = "presented-frames";
      const advanced = this.lastPresentedFrames === undefined || quality.totalVideoFrames > this.lastPresentedFrames;
      this.lastPresentedFrames = quality.totalVideoFrames;
      if (advanced) this.mark(video.currentTime, now);
      return advanced;
    }
    const decoded = (video as VideoWithFrameMetrics).webkitDecodedFrameCount;
    if (Number.isFinite(decoded)) {
      this.mode = "decoded-frames";
      const advanced = this.lastDecodedFrames === undefined || decoded! > this.lastDecodedFrames!;
      this.lastDecodedFrames = decoded;
      if (advanced) this.mark(video.currentTime, now);
      return advanced;
    }
    return this.observe(video.currentTime, now);
  }

  observeCallback(metadata: VideoFrameCallbackMetadata, fallbackMediaTime: number, now = Date.now()): boolean {
    this.mode = "presented-frames";
    const count = metadata.presentedFrames;
    const mediaTime = Number.isFinite(metadata.mediaTime) ? metadata.mediaTime! : fallbackMediaTime;
    const advanced = count === undefined || this.lastPresentedFrames === undefined || count > this.lastPresentedFrames;
    if (count !== undefined) this.lastPresentedFrames = count;
    if (advanced) this.mark(mediaTime, now);
    return advanced;
  }

  stalled(now = Date.now(), thresholdMs = 10_000): boolean {
    return this.lastFrameAt !== undefined && now - this.lastFrameAt >= thresholdMs;
  }

  private mark(mediaTime: number, now: number): void {
    if (Number.isFinite(mediaTime)) this.lastMediaTime = mediaTime;
    this.lastFrameAt = now;
  }
}

export async function waitForFrameAdvance(video: HTMLVideoElement, signal?: AbortSignal, timeoutMs = 10_000): Promise<number> {
  const frameVideo = video as VideoWithFrameMetrics;
  const initialTime = video.currentTime;
  const initialQuality = video.getVideoPlaybackQuality?.().totalVideoFrames;
  const initialDecoded = frameVideo.webkitDecodedFrameCount;
  return new Promise<number>((resolve, reject) => {
    let settled = false;
    let frameId: number | undefined;
    const cleanup = () => {
      clearInterval(poll); clearTimeout(timeout);
      if (frameId !== undefined) frameVideo.cancelVideoFrameCallback?.(frameId);
      video.removeEventListener("error", onError); signal?.removeEventListener("abort", onAbort);
    };
    const finish = (value?: number, error?: Error) => { if (settled) return; settled = true; cleanup(); error ? reject(error) : resolve(value ?? video.currentTime); };
    const metricsAdvanced = () => {
      const quality = video.getVideoPlaybackQuality?.().totalVideoFrames;
      if (initialQuality !== undefined && quality !== undefined) return quality > initialQuality;
      const decoded = frameVideo.webkitDecodedFrameCount;
      if (initialDecoded !== undefined && decoded !== undefined) return decoded > initialDecoded;
      return Math.abs(video.currentTime - initialTime) >= 0.04;
    };
    const check = () => { if (signal?.aborted) return onAbort(); if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && metricsAdvanced()) finish(video.currentTime); };
    const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
      if (signal?.aborted) return onAbort();
      const advanced = initialQuality === undefined || metadata.presentedFrames === undefined || metadata.presentedFrames > initialQuality;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && advanced) finish(metadata.mediaTime ?? video.currentTime);
      else if (!settled) frameId = frameVideo.requestVideoFrameCallback?.(onFrame);
    };
    const onAbort = () => finish(undefined, new DOMException("Aborted", "AbortError"));
    const onError = () => finish(undefined, new Error("Media element reported an error"));
    const poll = setInterval(check, 100);
    const timeout = setTimeout(() => finish(undefined, new Error("Video frames did not advance")), timeoutMs);
    video.addEventListener("error", onError, { once: true }); signal?.addEventListener("abort", onAbort, { once: true });
    if (frameVideo.requestVideoFrameCallback) frameId = frameVideo.requestVideoFrameCallback(onFrame);
    check();
  });
}

export class MediaMetadataTimeout extends Error {
  constructor() { super("Historical media metadata timed out"); }
}

export async function waitForMediaReady(
  video: HTMLVideoElement,
  signal?: AbortSignal,
  timeoutMs = 15_000,
  transfer?: { activity: EventTarget; maximumMs: number },
): Promise<void> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return;
  await new Promise<void>((resolve, reject) => {
    let idleTimer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(idleTimer); clearTimeout(deadline);
      video.removeEventListener("loadedmetadata", ready); video.removeEventListener("durationchange", ready);
      video.removeEventListener("error", failed); signal?.removeEventListener("abort", aborted);
      video.removeEventListener("progress", progressing); transfer?.activity.removeEventListener("progress", progressing);
    };
    const finish = (error?: Error) => { cleanup(); error ? reject(error) : resolve(); };
    const ready = () => { if (video.readyState >= HTMLMediaElement.HAVE_METADATA) finish(); };
    const failed = () => finish(new Error("Historical media failed to load"));
    const aborted = () => finish(new DOMException("Aborted", "AbortError"));
    const timedOut = () => finish(new MediaMetadataTimeout());
    const progressing = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(timedOut, timeoutMs);
    };
    const deadline = transfer ? setTimeout(timedOut, transfer.maximumMs) : undefined;
    progressing();
    if (transfer) {
      video.addEventListener("progress", progressing);
      transfer.activity.addEventListener("progress", progressing);
    }
    video.addEventListener("loadedmetadata", ready); video.addEventListener("durationchange", ready);
    video.addEventListener("error", failed, { once: true }); signal?.addEventListener("abort", aborted, { once: true });
  });
}
