import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameProgressTracker, MediaMetadataTimeout, waitForMediaReady } from "../src/player/frame-health";
import { connectionLabel, RecoveryBackoff, retryDelayMs } from "../src/player/recovery";
import { fragmentPercent } from "../src/player/source-adapter";

describe("live connection recovery", () => {
  afterEach(() => vi.useRealTimers());

  it("uses bounded exponential retry delays with deterministic jitter", () => {
    expect([1,2,3,4,5,6].map(attempt=>retryDelayMs(attempt,()=>.5))).toEqual([3000,7000,15000,30000,60000,60000]);
  });

  it("schedules, cancels, and resets attempts independently", () => {
    vi.useFakeTimers();
    const first = new RecoveryBackoff(()=>.5);
    const second = new RecoveryBackoff(()=>.5);
    const callback = vi.fn();
    first.schedule(callback, 1_000);
    second.schedule(callback, 1_000);
    first.cancel();
    vi.advanceTimersByTime(3_000);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(first.attempt).toBe(1);
    first.reset();
    expect(first.attempt).toBe(0);
  });

  it("uses only plain-language user status labels", () => {
    expect(connectionLabel("connecting")).toBe("Connecting to camera…");
    expect(connectionLabel("switching")).toBe("Switching to a more reliable connection…");
    expect(connectionLabel("retrying",1)).toBe("Connection interrupted. Reconnecting…");
    expect(connectionLabel("retrying",3)).toBe("Unable to connect. Retrying automatically…");
    expect(connectionLabel("healthy")).toBe("");
  });

  it("requires the media timestamp to continue advancing", () => {
    const tracker = new FrameProgressTracker();
    expect(tracker.observe(10, 1_000)).toBe(true);
    expect(tracker.observe(10, 5_000)).toBe(false);
    expect(tracker.stalled(11_001, 10_000)).toBe(true);
    expect(tracker.observe(10.1, 11_002)).toBe(true);
    expect(tracker.stalled(11_003, 10_000)).toBe(false);
  });

  it("does not accept an advancing audio/media clock when decoded video frames are frozen", () => {
    let frames = 12;
    const video={currentTime:10,getVideoPlaybackQuality:()=>({totalVideoFrames:frames})} as unknown as HTMLVideoElement;
    const tracker=new FrameProgressTracker();
    expect(tracker.observeVideo(video,1_000)).toBe(true);
    (video as unknown as {currentTime:number}).currentTime=15;
    expect(tracker.observeVideo(video,5_000)).toBe(false);
    expect(tracker.mode).toBe("presented-frames");
    frames+=1;
    expect(tracker.observeVideo(video,5_100)).toBe(true);
  });

  it("allows historical loading to become seekable before autoplay advances", async() => {
    const video=document.createElement("video");
    const ready=waitForMediaReady(video,undefined,1_000);
    Object.defineProperty(video,"readyState",{value:1,configurable:true});
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect(ready).resolves.toBeUndefined();
    expect(video.currentTime).toBe(0);
  });

  it("allows an active fragment transfer to cross the idle timeout", async () => {
    vi.useFakeTimers();
    const video = document.createElement("video");
    const activity = new EventTarget();
    const ready = waitForMediaReady(video, undefined, 20_000, {activity, maximumMs: 75_000});
    await vi.advanceTimersByTimeAsync(19_000);
    activity.dispatchEvent(new Event("progress"));
    await vi.advanceTimersByTimeAsync(16_000);
    Object.defineProperty(video, "readyState", {value: 1});
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect(ready).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the total metadata wait even if the browser keeps reporting progress", async () => {
    vi.useFakeTimers();
    const video = document.createElement("video");
    const ready = waitForMediaReady(video, undefined, 20_000, {activity: new EventTarget(), maximumMs: 75_000});
    const result = expect(ready).rejects.toBeInstanceOf(MediaMetadataTimeout);
    for (let i = 0; i < 7; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      video.dispatchEvent(new Event("progress"));
    }
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("measured historical buffering", () => {
  it("reports whole percentages from exact byte counts", () => {
    expect(fragmentPercent(4_397, 10_000, null)).toBe(43);
    expect(fragmentPercent(9_999, 10_000, null)).toBe(99);
    expect(fragmentPercent(10_000, 10_000, null)).toBe(100);
  });

  it("uses the returned byte range when transfer length is unavailable", () => {
    expect(fragmentPercent(500, 0, "bytes 1000-1999/12000")).toBe(50);
    expect(fragmentPercent(500, 0, "bytes 0-999/*")).toBe(50);
    expect(fragmentPercent(500, 0, null)).toBeUndefined();
    expect(fragmentPercent(1001, 0, "bytes 0-999/1000")).toBeUndefined();
  });
});
