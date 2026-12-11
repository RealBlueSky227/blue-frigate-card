import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaybackController } from "../src/state/playback-controller";
import { cancellable, retryWait } from "../src/state/async-request";
import { waitForMediaReady } from "../src/player/frame-health";

describe("playback operation ownership", () => {
  afterEach(() => vi.useRealTimers());

  it("revokes an earlier seek before the next one can change phase", () => {
    const state = new PlaybackController("doorbell", 100);
    state.setTimestamp(90);
    const old = state.begin("loading");
    state.setTimestamp(80);
    const latest = state.begin("resolving");
    expect(old.signal.aborted).toBe(true);
    expect(state.transition(old, "playing")).toBe(false);
    expect(state.transition(latest, "loading")).toBe(true);
    expect(state.snapshot).toMatchObject({ timestamp: 80, phase: "loading" });
  });

  it("cancels camera A even if the user switches A to B and back to A", () => {
    const state = new PlaybackController("a", 100);
    const old = state.begin("loading");
    state.setCamera("b"); state.setCamera("a");
    expect(state.owns(old)).toBe(false);
    expect(state.snapshot.timestamp).toBe(100);
  });

  it("cancels one shared-request consumer without canceling another", async () => {
    let resolve!: (value: number) => void;
    const shared = new Promise<number>(done => { resolve = done; });
    const controller = new AbortController();
    const old = cancellable(shared, controller.signal);
    const latest = cancellable(shared);
    const canceled = expect(old).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    resolve(42);
    await canceled;
    await expect(latest).resolves.toBe(42);
  });

  it("removes pending retry timers on teardown", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const result = retryWait(7_000, controller.signal);
    const canceled = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await canceled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not accept durationchange as metadata while the media is still empty", async () => {
    const video = document.createElement("video"), controller = new AbortController();
    const completed = vi.fn();
    const result = waitForMediaReady(video, controller.signal).then(completed);
    const canceled = expect(result).rejects.toMatchObject({ name: "AbortError" });
    video.dispatchEvent(new Event("durationchange"));
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    controller.abort();
    await canceled;
  });
});
