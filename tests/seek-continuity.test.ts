import {afterEach,describe,expect,it,vi} from "vitest";
import {verifiedSeek} from "../src/player/seek-verifier";
import {BlueFrigateCard} from "../src/ui/blue-frigate-card";

class SeekVideo extends EventTarget{
  readyState=4;seeking=false;seekable={length:1,start:()=>5,end:()=>20};
  time=0;callback?:VideoFrameRequestCallback;
  get currentTime(){return this.time;}
  set currentTime(value:number){this.seeking=true;this.time=value;this.frame(value);this.seeking=false;this.dispatchEvent(new Event("seeked"));}
  frame(time:number){this.callback?.(0,{mediaTime:time} as VideoFrameCallbackMetadata);}
  requestVideoFrameCallback=(callback:VideoFrameRequestCallback)=>{this.callback=callback;return 1;};
  cancelVideoFrameCallback=vi.fn();play=vi.fn().mockResolvedValue(undefined);
}
describe("seek continuity",()=>{
  afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
  it("does not spin when a zoom change leaves the pending preview key at an old resolution",async()=>{
    const card=new BlueFrigateCard() as any;
    Object.assign(card,{camera:"doorbell",zoom:15,config:{},api:{},timestamp:100,previewKey:"doorbell:100:ha",createPreviewEntry:vi.fn().mockResolvedValue({url:"blob:sample",expires:Infinity})});
    Object.defineProperty(card,"video",{value:{dataset:{mode:"scrubbing"}}});
    await card.loadPreview();
    expect(card.createPreviewEntry).toHaveBeenCalledTimes(1);
    expect(card.previewTimestamp).toBe(96);
  });
  it("accepts a frame delivered before seeked, including a two-second boundary adjustment",async()=>{
    const video=new SeekVideo();
    await expect(verifiedSeek(video as unknown as HTMLVideoElement,3,undefined,500)).resolves.toBe(5);
    expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
  });
  it("reuses an already displayed paused frame without waiting for a new callback",async()=>{
    const video=new SeekVideo();video.time=10;
    Object.defineProperty(video,"videoWidth",{value:640});
    await expect(verifiedSeek(video as unknown as HTMLVideoElement,10,undefined,500)).resolves.toBe(10);
    expect(video.callback).toBeUndefined();
  });
  it("does not repeatedly reopen the same short VOD at its recording end",()=>{
    const card=new BlueFrigateCard() as any,target=1700000000;
    Object.assign(card,{mode:"history",timestamp:target,historyWindow:{start:target-30,end:target+1,url:"vod"},timelineReliable:true,spans:[{kind:"recording",start:target-30,end:target+1}],source:{wallClockTimestamp:()=>target},load:vi.fn()});
    Object.defineProperty(card,"video",{value:{dataset:{mode:"history",start:String(target-30)},currentTime:30,seeking:false}});
    card.mediaTimeUpdate();card.mediaEnded();expect(card.load).not.toHaveBeenCalled();
  });
  it("keeps metadata off the media timeupdate path and throttles recent edge refreshes",async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-12T18:00:00Z"));
    const now=Date.now()/1000,card=new BlueFrigateCard() as any,loadTimeline=vi.fn().mockResolvedValue("ok");
    Object.assign(card,{mode:"history",camera:"doorbell",timestamp:now-10,timelineReliable:true,timelineCoverage:{camera:"doorbell",after:now-900,before:now-10,fetchedAt:now-10},source:{wallClockTimestamp:()=>now-9},loadTimeline});
    vi.spyOn(card.playback,"setTimestamp");
    Object.defineProperty(card,"video",{value:{dataset:{mode:"history",start:String(now-30)},currentTime:21,seeking:false,ended:false}});
    card.mediaTimeUpdate();card.mediaTimeUpdate();
    expect(card.timestamp).toBe(now-9);
    expect(card.playback.setTimestamp).toHaveBeenCalledWith(now-9);
    expect(loadTimeline).not.toHaveBeenCalled();
    card.refreshHistoricalTimeline(card.timestamp);
    expect(loadTimeline).toHaveBeenCalledTimes(1);
    expect(loadTimeline).toHaveBeenCalledWith(true,now-9,true);
    await Promise.resolve();
    vi.advanceTimersByTime(2_000);
    card.refreshHistoricalTimeline(now-7);
    expect(loadTimeline).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    card.refreshHistoricalTimeline(now-6);
    expect(loadTimeline).toHaveBeenCalledTimes(2);
  });
  it("does not poll while the visible historical window is already cached",()=>{
    const now=Date.now()/1000,card=new BlueFrigateCard() as any,loadTimeline=vi.fn();
    Object.assign(card,{camera:"doorbell",zoom:15,loadTimeline,timelineCoverage:{camera:"doorbell",after:now-9_000,before:now-2_000,fetchedAt:now-300}});
    Object.defineProperty(card,"video",{value:{ended:false}});
    card.refreshHistoricalTimeline(now-3_600);
    expect(loadTimeline).not.toHaveBeenCalled();
  });
  it("lets the playlist finish and coalesces duplicate end events into one rollover",async()=>{
    const target=Date.now()/1000-10,card=new BlueFrigateCard() as any;
    let finish!:()=>void;const pending=new Promise<void>(resolve=>finish=resolve),load=vi.fn(()=>pending);
    Object.assign(card,{mode:"history",camera:"doorbell",timestamp:target,historyWindow:{start:target-30,end:target+.5,url:"old"},timelineReliable:false,source:{wallClockTimestamp:()=>target},load,prepareHistoryHandoffFrame:vi.fn().mockResolvedValue(undefined)});
    const video={dataset:{mode:"history",start:String(target-30)},currentTime:30,seeking:false,ended:false};
    Object.defineProperty(card,"video",{value:video});
    card.mediaTimeUpdate();await Promise.resolve();
    expect(card.prepareHistoryHandoffFrame).not.toHaveBeenCalled();
    video.ended=true;
    card.mediaEnded();card.mediaEnded();await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(true,true);
    finish();await pending;await Promise.resolve();
  });
  it("checks for new footage sooner after the finite playlist has ended",async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-12T18:00:00Z"));
    const now=Date.now()/1000,card=new BlueFrigateCard() as any;
    const loadTimeline=vi.fn().mockResolvedValue("ok"),rolloverHistory=vi.fn();
    Object.assign(card,{mode:"history",camera:"doorbell",historyTimelineRefreshAt:now,loadTimeline,rolloverHistory});
    Object.defineProperty(card,"video",{value:{dataset:{mode:"history"},ended:true}});
    vi.advanceTimersByTime(5_000);
    card.refreshHistoricalTimeline(now-10);
    await Promise.resolve();
    expect(loadTimeline).toHaveBeenCalledOnce();
    expect(rolloverHistory).toHaveBeenCalledOnce();
  });
  it("keeps the handoff frame over the player until the replacement has painted",async()=>{
    vi.useFakeTimers();vi.stubGlobal("requestAnimationFrame",(callback:FrameRequestCallback)=>{callback(0);return 1;});
    const target=1_793_931_000,card=new BlueFrigateCard() as any,video=document.createElement("video");
    Object.assign(card,{mode:"history",camera:"doorbell",config:{frigate_url:"http://frigate",cameras:[{name:"doorbell"}]},api:{vodUrl:()=>"new.m3u8"},timestamp:target,spans:[{kind:"recording",start:target-30,end:target+30}],loadToken:1,paused:true,historyHandoff:true,previewImageUrl:"data:image/jpeg,held"});
    Object.defineProperties(video,{readyState:{value:4},seeking:{value:false},seekable:{value:{length:1,start:()=>0,end:()=>40}}});Object.defineProperty(card,"video",{value:video});
    card.source={currentUrl:undefined,loadHistorical:vi.fn().mockResolvedValue(undefined),wallClockTimestamp:()=>target,mediaTimeForTimestamp:()=>30};
    await card.loadHistoricalPlayback(target,1,false,true);
    expect(card.previewImageUrl).toBe("data:image/jpeg,held");
    vi.advanceTimersByTime(179);expect(card.previewImageUrl).toBe("data:image/jpeg,held");
    vi.advanceTimersByTime(1);expect(card.previewImageUrl).toBe("");expect(card.historyHandoff).toBe(false);
  });
  it("treats only sub-second recording seams as one continuous playback window",()=>{
    const card=new BlueFrigateCard() as any;
    card.spans=[{kind:"recording",start:100,end:200},{kind:"recording",start:201.04,end:300},{kind:"recording",start:304,end:400}];
    expect(card.continuousRecordingSpan(card.spans[0])).toEqual({start:100,end:300});
  });
  it("extends a short actual playlist even when the requested VOD end is later",()=>{
    const now=Date.now()/1000,card=new BlueFrigateCard() as any;
    Object.assign(card,{timestamp:now-15,camera:"doorbell",timelineReliable:true,
      historyWindow:{start:now-60,end:now-3,url:"old"},
      spans:[{kind:"recording",start:now-60,end:now-5}]});
    expect(card.canExtendHistoryWindow()).toBe(true);
    card.spans=[{kind:"recording",start:now-60,end:now-15},{kind:"recording",start:now-10,end:now-5}];
    expect(card.canExtendHistoryWindow()).toBe(false);
  });
  it("rolls over a frozen Safari tail without an ended event, but never a middle stall",async()=>{
    vi.useFakeTimers();
    const card=new BlueFrigateCard() as any,rolloverHistory=vi.fn();
    Object.assign(card,{mode:"history",paused:false,rolloverHistory});
    const video={dataset:{mode:"history"},currentTime:29.7,duration:30,ended:false,seeking:false};
    Object.defineProperty(card,"video",{value:video});
    card.mediaEnded();expect(rolloverHistory).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);card.mediaEnded();expect(rolloverHistory).toHaveBeenCalledOnce();
    rolloverHistory.mockClear();video.currentTime=15;
    card.mediaEnded();vi.advanceTimersByTime(20_000);card.mediaEnded();
    expect(rolloverHistory).not.toHaveBeenCalled();
    video.currentTime=29.7;video.seeking=true;
    card.mediaEnded();vi.advanceTimersByTime(2_000);card.mediaEnded();
    expect(rolloverHistory).not.toHaveBeenCalled();
  });
  it("revisits recently queried coverage to discover late finalized recordings",async()=>{
    const now=Date.now()/1000,card=new BlueFrigateCard() as any;
    const fetchTimelinePayload=vi.fn().mockResolvedValue({recordings:[],reviews:Promise.resolve([])});
    Object.assign(card,{mode:"history",camera:"doorbell",config:{},api:{},zoom:15,
      timelineCoverage:{camera:"doorbell",after:now-2700,before:now,fetchedAt:now},fetchTimelinePayload});
    await card.loadTimeline(true,now-15,true);
    expect(fetchTimelinePayload).toHaveBeenCalledOnce();
    const [,after,before]=fetchTimelinePayload.mock.calls[0];
    expect(after).toBeCloseTo(now-60,0);expect(before).toBeGreaterThanOrEqual(now);
  });
  it("coalesces fast scrub requests and keeps a full-frame preview while the latest frame loads",async()=>{
    const card=new BlueFrigateCard() as any;let finish!:(value:any)=>void;
    const pending=new Promise(resolve=>finish=resolve);
    Object.assign(card,{camera:"doorbell",zoom:5,config:{},api:{},timestamp:100,previewKey:"doorbell:100:ha",previewImageUrl:"blob:previous",createPreviewEntry:vi.fn().mockReturnValueOnce(pending).mockResolvedValue({url:"blob:latest",expires:Infinity})});
    Object.defineProperty(card,"video",{value:{dataset:{mode:"scrubbing"}}});
    const first=card.loadPreview();card.timestamp=200;card.previewKey="doorbell:200:ha";await card.loadPreview();
    expect(card.createPreviewEntry).toHaveBeenCalledTimes(1);expect(card.previewImageUrl).toBe("blob:previous");
    finish({url:"blob:first",expires:Infinity});await first;
    await vi.waitFor(()=>expect(card.previewImageUrl).toBe("blob:latest"));
    expect(card.createPreviewEntry).toHaveBeenCalledTimes(2);
  });
  it("rewinds thirty seconds from live then fifteen seconds during history",()=>{
    vi.spyOn(Date, "now").mockReturnValue(1_793_931_000_000);
    const card=new BlueFrigateCard() as any;
    const now=Date.now()/1000;
    Object.assign(card,{mode:"live",timelineSeek:vi.fn()});
    card.rewind();
    expect(card.timelineSeek.mock.calls[0][0].detail).toEqual({timestamp:now-30,preview:false});
    card.mode="history";card.timestamp=now-30;card.rewind();
    expect(card.timelineSeek.mock.calls[1][0].detail).toEqual({timestamp:now-45,preview:false});
  });
  it("seeks fifteen seconds either way, using the normal authoritative seek path",()=>{
    const card=new BlueFrigateCard() as any;
    Object.assign(card,{timestamp:100,mode:"history",timelineSeek:vi.fn()});
    card.skipSeconds(-15);card.skipSeconds(15);
    expect(card.timelineSeek.mock.calls.map((call:any[])=>call[0].detail)).toEqual([{timestamp:85,preview:false},{timestamp:115,preview:false}]);
  });
  it("shows a signed timestamped JPEG while dragging without opening a video",async()=>{
    const card=new BlueFrigateCard() as any;
    const jpeg=new Blob(["recording image"],{type:"image/jpeg"});
    const fetchFrame=vi.fn().mockResolvedValue({
      ok:true,headers:new Headers({"Content-Type":"image/jpeg"}),blob:async()=>jpeg,
    });
    const createObjectURL=vi.fn().mockReturnValue("blob:recording");
    vi.stubGlobal("fetch",fetchFrame);
    vi.stubGlobal("URL",{createObjectURL});
    const sign=vi.fn().mockImplementation(async ({path})=>({path:`${path}?authSig=test`}));
    Object.assign(card,{
      camera:"doorbell",zoom:5,config:{frigate_client_id:"frigate"},api:{},
      hass:{callWS:sign},timestamp:201.5,previewKey:"doorbell:200:ha",
    });
    Object.defineProperty(card,"video",{value:{dataset:{mode:"scrubbing"}}});

    await card.loadPreview();

    expect(sign).toHaveBeenCalledWith({
      type:"auth/sign_path",path:"/api/blue_frigate_preview/frigate/frame/doorbell/200.jpg",expires:180,
    });
    expect(fetchFrame).toHaveBeenCalledWith(
      "/api/blue_frigate_preview/frigate/frame/doorbell/200.jpg?authSig=test",
      expect.objectContaining({credentials:"same-origin"}),
    );
    expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({type:"image/jpeg",size:jpeg.size}));
    expect(card.previewImageUrl).toBe("blob:recording");
    expect(card.previewTimestamp).toBe(200);
  });
});
