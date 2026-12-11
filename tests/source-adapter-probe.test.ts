import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceAdapter } from "../src/player/source-adapter";

class FakeSession extends EventTarget {
  connect=vi.fn(async()=>undefined);
  moveTo=vi.fn(async(video:HTMLVideoElement)=>{video.srcObject={} as MediaStream;});
  destroy=vi.fn();
}

type AdapterInternals={kind:"hls";current:string;liveHealth:boolean;loadAbort:AbortController};

describe("transactional WebRTC recovery probes",()=>{
  beforeEach(()=>{vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>undefined);vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>undefined);});
  afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();});

  function activeAdapter(waiter:(video:HTMLVideoElement,signal?:AbortSignal)=>Promise<number>){
    const main=document.createElement("video");main.muted=false;
    const session=new FakeSession();let candidate:HTMLVideoElement|undefined;
    const adapter=new SourceAdapter(main,video=>{candidate=video;return session;},waiter);
    Object.assign(adapter as unknown as AdapterInternals,{kind:"hls",current:"https://example.test/live.m3u8",liveHealth:true,loadAbort:new AbortController()});
    return{main,session,adapter,get candidate(){return candidate;}};
  }

  it("always mutes the shadow candidate and restores the active player's preference",async()=>{
    const fixture=activeAdapter(async()=>1);
    await fixture.adapter.probeWebRTC("wss://example.test/ws");
    expect(fixture.candidate?.muted).toBe(true);
    expect(fixture.session.moveTo).toHaveBeenCalledWith(fixture.main,true,false);
    expect(fixture.main.muted).toBe(false);
    expect(fixture.adapter.sourceKind).toBe("webrtc");
    fixture.adapter.destroy();
  });

  it("restores HLS and destroys the candidate when main-element promotion fails",async()=>{
    let call=0;const fixture=activeAdapter(async()=>{call+=1;if(call===2)throw new Error("main video did not decode");return call;});
    await expect(fixture.adapter.probeWebRTC("wss://example.test/ws")).rejects.toThrow("main video did not decode");
    expect(call).toBe(3);
    expect(fixture.adapter.sourceKind).toBe("hls");
    expect(fixture.main.muted).toBe(false);
    expect(fixture.session.destroy).toHaveBeenCalled();
    expect(document.querySelectorAll("video")).toHaveLength(0);
    fixture.adapter.destroy();
  });

  it("cancels an in-flight handoff without restoring stale media or leaking a session",async()=>{
    let call=0;const fixture=activeAdapter((_video,signal)=>{call+=1;if(call===1)return Promise.resolve(1);return new Promise<number>((_resolve,reject)=>{if(signal?.aborted)reject(new DOMException("Aborted","AbortError"));else signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true});});});
    const promotion=fixture.adapter.probeWebRTC("wss://example.test/ws");
    await Promise.resolve();await Promise.resolve();
    fixture.adapter.destroy();
    await expect(promotion).rejects.toMatchObject({name:"AbortError"});
    expect(fixture.adapter.sourceKind).toBeUndefined();
    expect(fixture.session.destroy).toHaveBeenCalled();
    expect(document.querySelectorAll("video")).toHaveLength(0);
  });
});
