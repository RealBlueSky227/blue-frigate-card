import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {availableQuality, cameraStream, validateQualityConfig} from "../src/player/camera-quality";
import {BlueFrigateCard} from "../src/ui/blue-frigate-card";
import {HistorySession} from "../src/player/history-session";
import type {CameraConfig} from "../src/types";

const config:CameraConfig={name:"door",entity:"camera.door",talk:{stream_name:"door_talk"},streams:{
  sd:{camera:"door_sd",entity:"camera.door_sd",go2rtc_stream:"door_sub"},
  hd:{camera:"door_hd",entity:"camera.door_hd",go2rtc_stream:"door_main"},
}};
const row=(start:number,end:number)=>({start_time:start,end_time:end});
describe("logical camera qualities",()=>{
  beforeEach(()=>{
    vi.stubGlobal("ResizeObserver",class{observe(){}disconnect(){}});
    vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>undefined);
    vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>undefined);
  });
  afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();vi.unstubAllGlobals();});
  async function card(camera:CameraConfig=config){
    const element=new BlueFrigateCard() as any;
    element.load=vi.fn();element.loadTimeline=vi.fn();
    element.setConfig({cameras:[camera],controls_collapsed:true});
    document.body.append(element);await element.updateComplete;
    return element;
  }
  it("defaults to SD, accepts HD, rejects invalid mappings, and does not inherit the wrong live URL",async()=>{
    const sd=await card();expect(sd.activeQuality).toBe("sd");
    expect(sd.shadowRoot.querySelectorAll(".quality-picker button")).toHaveLength(1);
    const hd=await card({...config,default_quality:"hd"});expect(hd.activeQuality).toBe("hd");
    const legacy=await card({name:"old",live_url:"old.m3u8"});
    expect(legacy.shadowRoot.querySelector(".quality-picker")).toBeNull();
    expect(cameraStream({...config,live_url:"wrong.m3u8"},"hd").live_url).toBeUndefined();
    expect(()=>validateQualityConfig({...config,default_quality:"auto" as any})).toThrow("default_quality");
    expect(()=>validateQualityConfig({...config,streams:{sd:config.streams!.sd} as any})).toThrow("hd.camera");
  });
  it("falls back only inside confirmed footage and refuses to bridge real gaps or mixed-quality downloads",()=>{
    const rows={sd:[row(100,200)],hd:[row(150,250)]};
    expect(availableQuality("hd",rows,110)).toBe("sd");
    expect(availableQuality("sd",rows,220)).toBe("hd");
    expect(availableQuality("hd",rows,160)).toBe("hd");
    expect(availableQuality("sd",rows,110,240)).toBeUndefined();
    expect(availableQuality("sd",{sd:[row(100,110),row(120,130)],hd:[]},115)).toBeUndefined();
  });
  it("unifies recordings but requests only the canonical review source",async()=>{
    const element=await card({...config,review_camera:"door_hd"});
    const recordings=vi.fn(async(name:string)=>name==="door_sd"?[row(100,200)]:[row(150,250)]);
    const reviews=vi.fn().mockResolvedValue([{id:"event",camera:"door_hd",start_time:160,severity:"alert"}]);
    Object.defineProperty(element,"metadataRepository",{value:{recordings,reviews}});
    const payload=await element.fetchTimelinePayload("door",90,260);
    expect(recordings.mock.calls.map(call=>call[0])).toEqual(["door_sd","door_hd"]);
    expect(payload.recordings).toHaveLength(2);
    expect(await payload.reviews).toEqual([expect.objectContaining({id:"event",camera:"door"})]);
    expect(reviews).toHaveBeenCalledExactlyOnceWith("door_hd",90,260);
  });
  it("does not turn a failed HD metadata request into an empty successful timeline",async()=>{
    const element=await card();
    Object.defineProperty(element,"metadataRepository",{value:{
      recordings:vi.fn(async(name:string)=>{if(name==="door_hd")throw new Error("offline");return[row(100,200)];}),
      reviews:vi.fn().mockResolvedValue([]),
    }});
    await expect(element.fetchTimelinePayload("door",90,260)).rejects.toThrow("offline");
  });
  it("preserves logical identity, mute, zoom, persistent video and an active talk session on a quality switch",async()=>{
    const element=await card(),video=element.video,talk=element.shadowRoot.querySelector("blue-talk-control");
    await talk.updateComplete;
    talk.session.setStatus("talking","Microphone on");await talk.updateComplete;
    element.muted=false;video.style.transform="scale(2)";
    element.qualityHandoff.run=vi.fn(async(options:any)=>{await options.prepare({},{muted:true});await options.promote();});
    element.openQuality=vi.fn().mockResolvedValue(undefined);
    element.source.verifyHealthy=vi.fn().mockResolvedValue(undefined);
    await element.switchQuality("hd");await element.updateComplete;await talk.updateComplete;
    expect(element.camera).toBe("door");expect(element.activeQuality).toBe("hd");
    expect(talk.session.active).toBe(true);expect(element.shadowRoot.querySelector("blue-talk-control")).toBe(talk);
    expect(element.video).toBe(video);expect(video.muted).toBe(false);expect(video.style.transform).toBe("scale(2)");
    expect(element.openQuality.mock.calls.map((call:any[])=>call[2])).toEqual(["hd","hd"]);
  });
  it("keeps the old quality and video when a candidate fails",async()=>{
    const element=await card(),video=element.video;
    element.qualityHandoff.run=vi.fn().mockRejectedValue(new Error("decode failed"));
    await element.switchQuality("hd");
    expect(element.activeQuality).toBe("sd");expect(element.video).toBe(video);
    expect(element.qualityNote).toContain("Could not switch");expect(element.qualityDiagnostic).toBe("decode failed");
  });
  it("uses confirmed SD recordings at the same UTC time when HD is absent",async()=>{
    const element=await card({...config,default_quality:"hd"}),target=Date.now()/1000-300;
    element.mode="history";element.timestamp=target;
    element.qualityRecordings=vi.fn().mockResolvedValue({sd:[row(target-100,target+100)],hd:[]});
    const seek=vi.spyOn(HistorySession.prototype,"seek").mockResolvedValue({window:{start:target-30,end:target+100,url:"sd"},timestamp:target});
    element.signed=vi.fn(async(path:string)=>path);
    await element.loadHistoricalPlayback(target,element.loadToken,true,true);
    expect(element.activeQuality).toBe("sd");expect(element.timestamp).toBe(target);
    const request=seek.mock.calls[0][0];
    expect(await request.url(target-30,target+100)).toContain("/vod/door_sd/");
    expect(request.resolution.span?.end).toBe(target+100);
  });
  it("starts a covered seek and reuses its open VOD window without rereading SD/HD metadata", async () => {
    const element = await card();
    const target = Date.now() / 1000 - 300;
    const window = {start: target - 30, end: target + 95, url: "open.m3u8"};
    element.mode = "history";
    element.timestamp = target;
    element.historyWindow = window;
    element.timelineReliable = true;
    element.timelineCoverage = {camera: "door", after: target - 60, before: target + 120};
    element.qualitySpans = {sd: [{kind: "recording", start: target - 60, end: target + 95}], hd: []};
    element.qualityRecordings = vi.fn().mockResolvedValue({sd: [row(target - 60, target + 95)], hd: []});
    const seek = vi.spyOn(HistorySession.prototype, "seek").mockResolvedValue({window, timestamp: target});

    await element.loadHistoricalPlayback(target, element.loadToken, true, false);

    expect(element.qualityRecordings).not.toHaveBeenCalled();
    expect(seek).toHaveBeenCalledWith(expect.objectContaining({
      requested: target, window, force: false,
      resolution: expect.objectContaining({span: expect.objectContaining({end: target + 95})}),
    }));
  });

  it("refreshes a cached alternate near live when the preferred recording could still finalize", async () => {
    const element = await card({...config, default_quality: "hd"});
    const now = Date.now() / 1000;
    const target = now - 20;
    element.mode = "history";
    element.timelineReliable = true;
    element.timelineCoverage = {camera: "door", after: target - 60, before: now};
    element.qualitySpans = {sd: [{kind: "recording", start: target - 60, end: now}], hd: []};
    element.qualityRecordings = vi.fn().mockResolvedValue({
      sd: [row(target - 60, now)], hd: [row(target - 60, now)],
    });
    const seek = vi.spyOn(HistorySession.prototype, "seek").mockResolvedValue({
      window: {start: target - 30, end: now, url: "hd"}, timestamp: target,
    });
    element.signed = vi.fn(async (path: string) => path);

    await element.loadHistoricalPlayback(target, element.loadToken, true, false);

    expect(element.qualityRecordings).toHaveBeenCalledOnce();
    expect(element.activeQuality).toBe("hd");
    expect(await seek.mock.calls[0][0].url(target - 30, now)).toContain("/vod/door_hd/");
  });

  it("uses SD preview frames for speed and HD frames where only HD was recorded",async()=>{
    const element=await card();
    element.qualitySpans={sd:[{kind:"recording",start:100,end:200}],hd:[{kind:"recording",start:150,end:250}]};
    expect(element.previewCamera("door",170)).toBe("door_sd");
    expect(element.previewCamera("door",220)).toBe("door_hd");
  });
  it("cancels a slow obsolete quality request when SD is selected again",async()=>{
    const element=await card();
    element.video.dataset.mode="live";
    let release!:()=>void,signal!:AbortSignal;
    const gate=new Promise<void>(resolve=>release=resolve);
    element.qualityHandoff.run=vi.fn(async(options:any)=>{
      signal=options.signal;await gate;signal.throwIfAborted();await options.promote();
    });
    element.openQuality=vi.fn();
    const obsolete=element.switchQuality("hd");
    await Promise.resolve();await element.switchQuality("sd");
    expect(signal.aborted).toBe(true);release();await obsolete;
    expect(element.openQuality).not.toHaveBeenCalled();
    expect(element.activeQuality).toBe("sd");expect(element.qualityNote).toBe("");
  });
  it("uses a decoded candidate for automatic recording-quality fallback too",async()=>{
    const element=await card({...config,default_quality:"hd"}),target=Date.now()/1000-300;
    element.mode="history";element.timestamp=target;
    Object.defineProperty(element.source,"currentUrl",{get:()=>"old-hd"});
    element.qualityRecordings=vi.fn().mockResolvedValue({sd:[row(target-100,target+100)],hd:[]});
    element.timelineReliable = true;
    element.timelineCoverage = {camera: "door", after: target - 120, before: target + 120};
    element.qualitySpans = {sd: [{kind: "recording", start: target - 100, end: target + 100}], hd: []};
    const order:string[]=[];
    vi.spyOn(HistorySession.prototype,"seek").mockImplementation(async()=>{
      order.push("main");return{window:{start:target-30,end:target+100,url:"sd"},timestamp:target};
    });
    element.openQuality=vi.fn(async()=>{order.push("candidate");});
    element.qualityHandoff.run=vi.fn(async(options:any)=>{
      // A failure on the outgoing stream must not cancel the candidate seek.
      element.source.dispatchEvent(new CustomEvent("failure", {detail: {reason: "old transport ended"}}));
      expect(options.signal.aborted).toBe(false);
      await options.prepare({},document.createElement("video"),options.signal);await options.promote();
    });
    await element.loadHistoricalPlayback(target,element.loadToken,true,false);
    expect(element.qualityRecordings).not.toHaveBeenCalled();
    expect(element.openQuality.mock.calls[0][6]).toMatchObject({timestamp: target, span: {end: target + 100}});
    expect(order).toEqual(["candidate","main"]);expect(element.activeQuality).toBe("sd");
  });
  it("highlights calendar dates recorded by either quality",async()=>{
    const element=await card();
    element.calendarMonth="2026-11";
    element.hass={callApi:vi.fn(),callWS:vi.fn(async(message:any)=>[
      {day:message.camera==="door_sd"?"2026-11-01":"2026-11-02",hours:[{hour:"00",duration:20}]},
    ])};
    await element.loadCalendarCoverage();
    expect([...element.calendarRecordingDates].sort()).toEqual(["2026-11-01","2026-11-02"]);
  });
});
