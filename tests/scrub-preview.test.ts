import { describe,expect,it,vi } from "vitest";
import { waitForDecodedPreview } from "../src/media/export-screenshot";

class PreviewVideo extends EventTarget {
  readyState=HTMLMediaElement.HAVE_METADATA;duration=6;seeking=false;paused=true;
  seekable={length:1,start:()=>0,end:()=>6};
  private time=0;frameCallback?:()=>void;
  get currentTime(){return this.time;}
  set currentTime(value:number){this.time=value;this.seeking=true;queueMicrotask(()=>{this.seeking=false;this.dispatchEvent(new Event("seeked"));});}
  play=vi.fn(async()=>{this.paused=false;});pause=vi.fn(()=>{this.paused=true;});
  requestVideoFrameCallback=(callback:()=>void)=>{this.frameCallback=callback;return 1;};
  cancelVideoFrameCallback=vi.fn();
}

describe("scrub preview decoding",()=>{
  it("decodes a preview even when Safari leaves play() pending",async()=>{
    const video=new PreviewVideo();
    video.play=vi.fn(()=>new Promise<void>(()=>{}));
    const result=waitForDecodedPreview(video as unknown as HTMLVideoElement,3,undefined,1000);
    await vi.waitFor(()=>expect(video.frameCallback).toBeTypeOf("function"));
    video.frameCallback?.();
    await expect(result).resolves.toBe(3);
    expect(video.pause).toHaveBeenCalled();
  });
  it("cancels a preview with a permanently pending play() promise",async()=>{
    const video=new PreviewVideo(),controller=new AbortController();
    video.play=vi.fn(()=>new Promise<void>(()=>{}));
    const result=waitForDecodedPreview(video as unknown as HTMLVideoElement,3,controller.signal,1000);
    await vi.waitFor(()=>expect(video.frameCallback).toBeTypeOf("function"));controller.abort();
    await expect(result).rejects.toMatchObject({name:"AbortError"});
    expect(video.pause).toHaveBeenCalled();
  });
  it("bounds a stalled preview and releases the decoder",async()=>{
    const video=new PreviewVideo();
    video.play=vi.fn(()=>new Promise<void>(()=>{}));
    await expect(waitForDecodedPreview(video as unknown as HTMLVideoElement,3,undefined,50)).rejects.toMatchObject({name:"TimeoutError"});
    expect(video.pause).toHaveBeenCalled();
  });
  it("does not expose a preview until the seeked frame is decoded",async()=>{
    const video=new PreviewVideo();let settled=false;
    const result=waitForDecodedPreview(video as unknown as HTMLVideoElement,3).then(value=>{settled=true;return value;});
    await vi.waitFor(()=>expect(video.frameCallback).toBeTypeOf("function"));
    expect(settled).toBe(false);
    video.frameCallback?.();
    await expect(result).resolves.toBe(3);
    expect(video.pause).toHaveBeenCalled();
  });

  it("rejects stale preview decoding when its request is canceled",async()=>{
    const video=new PreviewVideo(),controller=new AbortController();
    const result=waitForDecodedPreview(video as unknown as HTMLVideoElement,3,controller.signal);
    await vi.waitFor(()=>expect(video.frameCallback).toBeTypeOf("function"));controller.abort();
    await expect(result).rejects.toMatchObject({name:"AbortError"});
  });
});
