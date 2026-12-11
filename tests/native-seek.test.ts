import {afterEach,describe,expect,it,vi} from "vitest";
import {verifiedSeek} from "../src/player/seek-verifier";

class NativeVideo extends EventTarget{
  readyState=2;videoWidth=640;seeking=false;paused=true;time=0;frames=10;
  ranges=true;complete=true;hasBuffer=true;decode=true;
  seekable={get length(){return 1;},start:()=>0,end:()=>345.6};
  get buffered(){return{length:this.hasBuffer?1:0,start:()=>0,end:()=>345.6};}
  getVideoPlaybackQuality=()=>({totalVideoFrames:this.frames});
  get currentTime(){return this.time;}
  set currentTime(value:number){this.time=value;this.seeking=true;queueMicrotask(()=>{if(!this.complete)return;if(this.decode)this.frames++;this.seeking=false;this.dispatchEvent(new Event("seeked"));});}
  requestVideoFrameCallback=vi.fn(()=>1);cancelVideoFrameCallback=vi.fn();
  play=vi.fn(async()=>{this.paused=false;});
}
describe("native iOS historical seek",()=>{
  afterEach(()=>vi.useRealTimers());
  it("seeks before starting playback when native HLS already exposes the target", async () => {
    const video = new NativeVideo();
    const positions: number[] = [];
    video.play.mockImplementation(async () => { positions.push(video.currentTime); video.paused = false; });
    await verifiedSeek(video as unknown as HTMLVideoElement, 30, undefined, 1000, true);
    expect(positions).toEqual([30]);
  });
  it("reapplies an ignored seek on the same loaded source", async () => {
    vi.useFakeTimers();
    const video = new NativeVideo();
    let writes = 0;
    Object.defineProperty(video, "currentTime", {
      get: () => video.time,
      set: (value: number) => {
        if (++writes === 1) return;
        video.time = value;
        video.frames++;
        video.dispatchEvent(new Event("seeked"));
      },
    });
    const done = vi.fn();
    const pending = verifiedSeek(video as unknown as HTMLVideoElement, 30, undefined, 12_000, true).then(done);
    await vi.advanceTimersByTimeAsync(1600);
    expect(done).toHaveBeenCalledWith(30);
    await pending;
    expect(writes).toBe(2);
  });
  it("accepts a newly presented playing frame slightly past a completed seek", async () => {
    const video = new NativeVideo();
    let callback!: VideoFrameRequestCallback;
    Object.defineProperty(video, "requestVideoFrameCallback", {value: (fn: VideoFrameRequestCallback) => { callback = fn; return 1; }});
    Object.defineProperty(video, "currentTime", {
      get: () => video.time,
      set: (value: number) => {
        video.time = value + 1.2;
        video.dispatchEvent(new Event("seeked"));
        callback(0, {mediaTime: video.time} as VideoFrameCallbackMetadata);
      },
    });
    await expect(verifiedSeek(video as unknown as HTMLVideoElement, 30, undefined, 300, true)).resolves.toBe(31.2);
  });
  it("honors a pause made while a slow seek is waiting for metadata",async()=>{
    vi.useFakeTimers();const video=new NativeVideo();video.readyState=0;
    let resume=true;
    const result=verifiedSeek(video as unknown as HTMLVideoElement,4,undefined,1000,()=>resume);
    expect(video.play).toHaveBeenCalledOnce();
    resume=false;video.readyState=2;
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe(4);
    expect(video.play).toHaveBeenCalledOnce();
  });
  it("uses completed-seek current data when frame callbacks and buffered reporting are unavailable",async()=>{
    const video=new NativeVideo();video.decode=false;video.hasBuffer=false;
    Object.defineProperty(video,"requestVideoFrameCallback",{value:undefined});
    await expect(verifiedSeek(video as unknown as HTMLVideoElement,4,undefined,1000)).resolves.toBe(4);
  });
  it("does not accept an old frame merely because it is within the three-second rounding allowance",async()=>{
    vi.useFakeTimers();const video=new NativeVideo();video.complete=false;
    Object.defineProperty(video,"currentTime",{get:()=>0,set:()=>undefined});
    Object.defineProperty(video,"requestVideoFrameCallback",{value:undefined});
    const result=verifiedSeek(video as unknown as HTMLVideoElement,2.5,undefined,500);
    const rejected=expect(result).rejects.toThrow("decoded frame");
    await vi.advanceTimersByTimeAsync(500);await rejected;
  });
  it("accepts decoded video after seeked when an overlay suppresses compositor callbacks",async()=>{
    const video=new NativeVideo();
    await expect(verifiedSeek(video as unknown as HTMLVideoElement,30.524,undefined,1000,true)).resolves.toBe(30.524);
    expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
  });
  it("accepts a completed buffered seek after the callback grace period even if counters are unchanged",async()=>{
    vi.useFakeTimers();const video=new NativeVideo();video.decode=false;
    const result=verifiedSeek(video as unknown as HTMLVideoElement,30.524,undefined,1000);
    await vi.advanceTimersByTimeAsync(400);
    await expect(result).resolves.toBe(30.524);
  });
  it("rejects a frozen old frame without completed seek or decoded data",async()=>{
    vi.useFakeTimers();const video=new NativeVideo();video.complete=false;
    const result=verifiedSeek(video as unknown as HTMLVideoElement,30.524,undefined,500);
    const rejected=expect(result).rejects.toThrow("decoded frame");
    await vi.advanceTimersByTimeAsync(500);await rejected;
  });
  it("starts playback before waiting for native seekable ranges",async()=>{
    const video=new NativeVideo();Object.defineProperty(video,"seekable",{get:()=>({length:video.paused?0:1,start:()=>0,end:()=>345.6})});
    await expect(verifiedSeek(video as unknown as HTMLVideoElement,30.524,undefined,1000,true)).resolves.toBe(30.524);
    expect(video.play).toHaveBeenCalled();
  });
  it("cancels a stalled native seek without leaving callbacks behind",async()=>{
    const video=new NativeVideo();video.complete=false;const abort=new AbortController();
    const result=verifiedSeek(video as unknown as HTMLVideoElement,30,abort.signal,1000);abort.abort();
    await expect(result).rejects.toMatchObject({name:"AbortError"});expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
  });
});
