import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/ui/blue-frigate-card";
import type { SourceFailure, SourceFrame } from "../src/player/source-adapter";
import type { RecoveryBackoff } from "../src/player/recovery";

class TestResizeObserver { observe(){} disconnect(){} }
type ConnectionState = { backoff:RecoveryBackoff;phase:string;provider?:string;reason?:string;lastFrameAt?:number;connecting:boolean };
type CardInternals = HTMLElement & {
  hass?:{callWS<T>(message:Record<string,unknown>):Promise<T>};
  setConfig(config:unknown):void;
  updateComplete:Promise<boolean>;
  camera:string;
  connectionState(camera:string):ConnectionState;
  sourceFailure(event:CustomEvent<SourceFailure>):void;
  sourceFrame(event:CustomEvent<SourceFrame>):void;
  cameraChanged(event:Event):void;
  visibilityChanged():void;
  probeWebRtc(camera:string):Promise<void>;
  source:{probeWebRTC(url:string,autoplay:boolean):Promise<void>;destroy():void};
};

describe("connection recovery UI",()=>{
  beforeEach(()=>{Object.defineProperty(document,"visibilityState",{value:"visible",configurable:true});vi.stubGlobal("ResizeObserver",TestResizeObserver);vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>undefined);vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>undefined);vi.spyOn(HTMLMediaElement.prototype,"canPlayType").mockReturnValue("probably");});
  afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

  it("hides technical WebRTC errors behind a plain-language fallback state",async()=>{const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",entity:"camera.doorbell",live_url:"test.m3u8"}],controls_collapsed:true});document.body.append(card);await card.updateComplete;const state=card.connectionState("doorbell");state.connecting=false;card.sourceFailure(new CustomEvent<SourceFailure>("failure",{detail:{provider:"webrtc",reason:"go2rtc WebRTC did not produce a video frame"}}));await card.updateComplete;expect(card.shadowRoot!.textContent).toContain("Switching to a more reliable connection…");expect(card.shadowRoot!.querySelector(".status")?.textContent).not.toContain("go2rtc");expect(card.shadowRoot!.querySelector("img.keyframe")?.getAttribute("src")).toContain("camera_proxy");card.remove();});

  it("recovers from repeated HLS failures when advancing frames return",async()=>{vi.useFakeTimers();const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;const state=card.connectionState("doorbell");state.connecting=false;card.sourceFailure(new CustomEvent<SourceFailure>("failure",{detail:{provider:"hls",reason:"HLS frames stopped advancing"}}));await card.updateComplete;expect(state.phase).toBe("retrying");expect(state.backoff.nextRetryAt).toBeDefined();expect(card.shadowRoot!.textContent).toContain("Connection interrupted. Reconnecting…");card.sourceFrame(new CustomEvent<SourceFrame>("frame",{detail:{provider:"hls",at:Date.now(),mediaTime:12}}));await card.updateComplete;expect(state.phase).toBe("healthy");expect(state.backoff.nextRetryAt).toBeUndefined();expect(card.shadowRoot!.querySelector(".status")).toBeNull();card.remove();});

  it("cancels the previous camera retry when cameras change",async()=>{const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",live_url:"one.m3u8"},{name:"garage",live_url:"two.m3u8"}]});document.body.append(card);await card.updateComplete;const old=card.connectionState("doorbell"),cancel=vi.spyOn(old.backoff,"cancel");card.cameraChanged({target:{value:"garage"}} as unknown as Event);expect(cancel).toHaveBeenCalled();expect(card.camera).toBe("garage");card.remove();});

  it("pauses retries while hidden and revalidates when the dashboard returns",async()=>{const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;const state=card.connectionState("doorbell");state.backoff.schedule(()=>undefined);Object.defineProperty(document,"visibilityState",{value:"hidden",configurable:true});card.visibilityChanged();expect(state.backoff.nextRetryAt).toBeUndefined();Object.defineProperty(document,"visibilityState",{value:"visible",configurable:true});card.visibilityChanged();expect(state.phase).toBe("connecting");card.sourceFrame(new CustomEvent<SourceFrame>("frame",{detail:{provider:"hls",at:Date.now(),mediaTime:20}}));expect(state.phase).toBe("healthy");card.remove();});

  it("keeps healthy HLS visible until a verified WebRTC probe is ready",async()=>{const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",entity:"camera.doorbell"}]});document.body.append(card);await card.updateComplete;card.hass={callWS:vi.fn(async()=>({path:"/signed-go2rtc"}))} as unknown as CardInternals["hass"];const state=card.connectionState("doorbell");state.provider="hls";state.phase="healthy";let finish!:()=>void;const candidate=new Promise<void>(resolve=>finish=resolve);const probe=vi.fn(()=>candidate);card.source={probeWebRTC:probe,destroy:vi.fn()};const recovery=card.probeWebRtc("doorbell");await Promise.resolve();expect(state.provider).toBe("hls");expect(state.phase).toBe("healthy");finish();await recovery;expect(probe).toHaveBeenCalledTimes(1);expect(state.provider).toBe("webrtc");expect(state.phase).toBe("healthy");card.remove();});

  it("preserves retry escalation across repeated brief connections",async()=>{const card=document.createElement("blue-frigate-card") as unknown as CardInternals;card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;const state=card.connectionState("doorbell"),base=100_000;state.connecting=false;state.backoff.schedule(()=>undefined,base);card.sourceFrame(new CustomEvent<SourceFrame>("frame",{detail:{provider:"hls",at:base+1_000,mediaTime:1}}));expect(state.backoff.attempt).toBe(1);card.sourceFailure(new CustomEvent<SourceFailure>("failure",{detail:{provider:"hls",reason:"brief stall"}}));card.sourceFrame(new CustomEvent<SourceFrame>("frame",{detail:{provider:"hls",at:base+8_000,mediaTime:2}}));expect(state.backoff.attempt).toBe(2);card.sourceFrame(new CustomEvent<SourceFrame>("frame",{detail:{provider:"hls",at:base+28_001,mediaTime:22}}));expect(state.backoff.attempt).toBe(0);card.remove();});
});
