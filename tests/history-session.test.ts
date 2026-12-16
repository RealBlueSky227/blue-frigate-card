import { afterEach, describe, expect, it, vi } from "vitest";
import { HistorySession, type HistoryRequest } from "../src/player/history-session";
import { MediaMetadataTimeout } from "../src/player/frame-health";
import type { SourceAdapter } from "../src/player/source-adapter";
import { cancellable } from "../src/state/async-request";

function fixture() {
  const video=document.createElement("video");
  Object.defineProperties(video,{readyState:{value:4},videoWidth:{value:160},seekable:{value:{length:1,start:()=>0,end:()=>60}}});
  const source={
    currentUrl:"old",loadHistorical:vi.fn().mockResolvedValue(undefined),
    mediaTimeForTimestamp:(target:number,start:number)=>target-start,
    wallClockTimestamp:vi.fn(()=>1005),
  };
  const request:HistoryRequest={
    requested:1005,resolution:{timestamp:1005,span:{start:1000,end:1100},adjusted:false,preference:"nearest"},
    window:{start:1000,end:1060,url:"old"},force:false,seek:false,paused:true,
    signal:new AbortController().signal,owns:()=>true,url:vi.fn(async()=>"new"),progress:vi.fn(),
  };
  return {video,source,request,session:new HistorySession(video,source as unknown as SourceAdapter)};
}
describe("historical playback sessions",()=>{
  afterEach(()=>vi.useRealTimers());
  it("reuses an already working seekable window",async()=>{
    const {source,request,session}=fixture();
    await expect(session.seek(request)).resolves.toMatchObject({timestamp:1005,window:{url:"old"}});
    expect(source.loadHistorical).not.toHaveBeenCalled();
  });
  it("opens a replacement when metadata coverage extends beyond actual seekable media",async()=>{
    const {source,request,session}=fixture();
    request.requested=1080;request.resolution.timestamp=1080;request.window!.end=1100;
    source.wallClockTimestamp.mockReturnValue(1080);
    await session.seek(request);
    expect(source.loadHistorical).toHaveBeenCalledOnce();
  });
  it("opens a native HLS seek inside the first segment near the requested time", async () => {
    const {video, request, session} = fixture();
    vi.spyOn(video, "canPlayType").mockReturnValue("maybe");
    request.window = undefined;
    request.seek = true;
    video.currentTime = 2;
    request.resolution.span = {start: 900, end: 1100};

    await session.seek(request);

    expect(request.url).toHaveBeenCalledExactlyOnceWith(1003, 1100);
  });

  it("starts with a short native window on a slow link and opens a full window on rollover", async () => {
    const {video, request, source, session} = fixture();
    vi.spyOn(video, "canPlayType").mockReturnValue("maybe");
    Object.assign(request, {window: undefined, seek: true, preferStarter: true});
    video.currentTime = 2;
    const first = await session.seek(request);
    expect(first.window).toMatchObject({start: 1003, end: 1010, starter: true});
    expect(first.timestamp).toBe(1005);
    request.window = first.window;
    request.force = true;
    request.requested = request.resolution.timestamp = 1010;
    source.wallClockTimestamp.mockReturnValue(1010);
    const second = await session.seek(request);
    expect(second.window).toMatchObject({start: 1008, end: 1100});
    expect(second.window.starter).toBeUndefined();
    expect(second.timestamp).toBe(1010);
  });

  it("recovers a timed-out native fragment with a short playlist and falls back if that fails", async () => {
    vi.useFakeTimers();
    const {video, request, source, session} = fixture();
    vi.spyOn(video, "canPlayType").mockReturnValue("maybe");
    Object.assign(request, {window: undefined, seek: true});
    video.currentTime = 2;
    source.loadHistorical.mockRejectedValueOnce(new MediaMetadataTimeout()).mockRejectedValueOnce(new Error("HTTP 503"));
    const pending = session.seek(request);
    await vi.advanceTimersByTimeAsync(1600);
    await expect(pending).resolves.toMatchObject({timestamp: 1005, window: {end: 1100}});
    expect(request.url).toHaveBeenNthCalledWith(1, 1003, 1100);
    expect(request.url).toHaveBeenNthCalledWith(2, 1003, 1010);
    expect(request.url).toHaveBeenNthCalledWith(3, 1003, 1100);
  });

  it("switches to native fallback after a measured load failure and ignores superseded progress", async () => {
    vi.useFakeTimers();
    const {request, source, session} = fixture();
    request.force = true;
    request.buffer = vi.fn();
    let obsoleteProgress!: (percent: number) => void;
    source.loadHistorical.mockImplementationOnce(async (_url, _force, _signal, report) => {
      obsoleteProgress = report;
      report(21);
      throw new Error("Media source codec rejected");
    });
    const pending = session.seek(request);
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toMatchObject({timestamp: 1005});
    expect(source.loadHistorical.mock.calls.map(call => call[4])).toEqual([false, true]);
    obsoleteProgress(90);
    expect(request.buffer).toHaveBeenCalledWith(21);
    expect(request.buffer).not.toHaveBeenCalledWith(90);
  });

  it("opens a differently aligned native playlist after an in-window seek stalls", async () => {
    vi.useFakeTimers();
    const {video, source, request, session} = fixture();
    vi.spyOn(video, "canPlayType").mockReturnValue("maybe");
    request.seek = true;
    request.resolution.span = {start: 900, end: 1100};
    let time = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => time,
      set: (target: number) => {
        if (!source.loadHistorical.mock.calls.length) return;
        time = target;
        video.dispatchEvent(new Event("seeked"));
      },
    });

    const pending = session.seek(request);
    await vi.advanceTimersByTimeAsync(12_500);
    await expect(pending).resolves.toMatchObject({window: {start: 1003}});
    expect(request.url).toHaveBeenCalledExactlyOnceWith(1003, 1100);
    expect(source.loadHistorical).toHaveBeenCalledOnce();
  });

  it("changes the native playlist boundaries when a fresh seek stalls", async () => {
    vi.useFakeTimers();
    const {video, source, request, session} = fixture();
    vi.spyOn(video, "canPlayType").mockReturnValue("maybe");
    request.window = undefined;
    request.seek = true;
    request.resolution.span = {start: 900, end: 1100};
    let time = -1;
    Object.defineProperty(video, "currentTime", {
      get: () => time,
      set: (target: number) => {
        if (source.loadHistorical.mock.calls.length < 2) return;
        time = target;
        video.dispatchEvent(new Event("seeked"));
      },
    });

    const pending = session.seek(request);
    await vi.advanceTimersByTimeAsync(12_500);
    await expect(pending).resolves.toMatchObject({window: {start: 1000}});
    expect(request.url).toHaveBeenNthCalledWith(1, 1003, 1100);
    expect(request.url).toHaveBeenNthCalledWith(2, 1000, 1100);
  });

  it("replaces a failed source on retry rather than trusting stale readyState",async()=>{
    vi.useFakeTimers();
    const {source,request,session}=fixture();request.force=true;
    source.loadHistorical.mockRejectedValueOnce(new Error("HTTP 503"));
    const pending=session.seek(request);
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toMatchObject({timestamp:1005});
    expect(source.loadHistorical.mock.calls.map(call=>call[1])).toEqual([true,true]);
  });
  it("cancels slow source loading without applying late diagnostic completion",async()=>{
    const {source,request,session}=fixture();request.force=true;
    const controller=new AbortController();request.signal=controller.signal;
    let resolve!:()=>void;
    const slow=new Promise<void>(done=>{resolve=done;});
    source.loadHistorical.mockImplementation((_url,_force,signal)=>cancellable(slow,signal));
    const pending=session.seek(request), canceled=expect(pending).rejects.toMatchObject({name:"AbortError"});
    await Promise.resolve();await Promise.resolve();
    controller.abort();resolve();await canceled;
    expect((request.progress as any).mock.calls.some(([step]:any[])=>step.stage==="complete")).toBe(false);
  });
  it.each(["interrupted", "pending"])("recovers when playback start is %s after verifying the target", async failure => {
    vi.useFakeTimers();
    const {video, source, request, session} = fixture();
    request.paused = false;
    const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
    if (failure === "pending") play.mockImplementationOnce(() => new Promise<void>(() => {}));
    else play.mockRejectedValueOnce(new DOMException("Media startup interrupted", "AbortError"));

    const pending = session.seek(request);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({timestamp: request.requested});
    expect(play).toHaveBeenCalledTimes(2);
    expect(source.loadHistorical).toHaveBeenCalledOnce();
    expect(request.progress).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 1, stage: "playback-start", error: expect.anything(),
    }));
  });

  it("cancels a pending playback start without retrying a superseded target", async () => {
    const {video, source, request, session} = fixture();
    const controller = new AbortController();
    request.signal = controller.signal;
    request.paused = false;
    const play = vi.spyOn(video, "play").mockImplementation(() => new Promise<void>(() => {}));
    const pending = session.seek(request);
    await Promise.resolve();
    expect(play).toHaveBeenCalledOnce();
    controller.abort();
    await expect(pending).rejects.toMatchObject({name: "AbortError"});
    expect(source.loadHistorical).not.toHaveBeenCalled();
  });

  it("keeps a successor VOD timestamp aligned while crossing a finite window",async()=>{
    const {source,request,session}=fixture();
    request.requested=1059.95;request.resolution.timestamp=1059.95;request.force=true;
    source.wallClockTimestamp.mockReturnValue(1059.95);
    const result=await session.seek(request);
    expect(result.timestamp).toBe(1059.95);
    expect(result.window.end).toBeGreaterThan(request.window!.end);
    expect(result.window.end).toBeLessThanOrEqual(1100);
  });
  it("forces a fresh playlist even when its URL matches an exhausted source",async()=>{
    const {source,request,session}=fixture();
    request.force=true;request.url=vi.fn(async()=>"old");
    await session.seek(request);
    expect(source.loadHistorical).toHaveBeenCalledWith("old",true,request.signal);
  });
});
