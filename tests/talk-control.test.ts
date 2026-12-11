import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/ui/talk-control";
import "../src/ui/blue-frigate-card";
import { TalkSession } from "../src/talk/talk-session";
import type { TalkControl } from "../src/ui/talk-control";

class Resize { observe() {} disconnect() {} }
const drain = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };
let controls: TalkControl[] = [];
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", Resize);
  vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>undefined);
  vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>undefined);
});
afterEach(() => { document.body.replaceChildren(); controls=[]; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function control() {
  const element=document.createElement("blue-talk-control") as TalkControl;
  element.camera="doorbell"; element.config={stream_name:"doorbell_talk",go2rtc_url:"/go2rtc"};
  document.body.append(element); controls.push(element); await element.updateComplete; return element;
}
function begin(element: TalkControl) {
  const session=(element as any).session as TalkSession;
  (session as any).setStatus("talking","Microphone on · tap to stop");
  return session;
}

describe("talk UI lifecycle", () => {
  it("starts only after an explicit click and toggles stop with accessible state", async () => {
    const start=vi.spyOn(TalkSession.prototype,"start").mockResolvedValue();
    const element=await control(); expect(start).not.toHaveBeenCalled();
    const button=element.shadowRoot!.querySelector("button")!; button.click(); expect(start).toHaveBeenCalledOnce();
    const session=begin(element); await element.updateComplete;
    expect(button.getAttribute("aria-pressed")).toBe("true"); expect(button.getAttribute("aria-label")).toBe("Stop talking");
    button.click(); await element.updateComplete; expect(session.status.phase).toBe("idle");
  });
  it.each(["camera","stream","history","instance"] as const)("stops on %s changes", async kind => {
    const element=await control(), session=begin(element); await element.updateComplete;
    if(kind==="camera") element.camera="garage";
    if(kind==="stream") element.config={stream_name:"garage_talk"};
    if(kind==="history") element.available=false;
    if(kind==="instance") element.instance="other";
    await element.updateComplete; expect(session.active).toBe(false);
  });
  it("stops on background, pagehide, offline and detach without automatic resumption", async () => {
    const element=await control(), session=begin(element);
    vi.spyOn(document,"hidden","get").mockReturnValue(true); document.dispatchEvent(new Event("visibilitychange")); expect(session.active).toBe(false);
    vi.spyOn(document,"hidden","get").mockReturnValue(false); document.dispatchEvent(new Event("visibilitychange")); expect(session.active).toBe(false);
    begin(element); window.dispatchEvent(new Event("pagehide")); expect(session.active).toBe(false);
    begin(element); window.dispatchEvent(new Event("offline")); expect(session.active).toBe(false);
    begin(element); element.remove(); expect(session.active).toBe(false);
    document.body.append(element); await element.updateComplete; expect(session.active).toBe(false);
  });
  it("does not offer microphone activation while reviewing recorded footage", async () => {
    const start=vi.spyOn(TalkSession.prototype,"start").mockResolvedValue();
    const element=await control(); element.available=false; await element.updateComplete;
    const button=element.shadowRoot!.querySelector("button")!; expect(button.disabled).toBe(true); button.click(); expect(start).not.toHaveBeenCalled();
  });
  it("isolates pointer gestures from video zoom and preserves sessions on unrelated HA updates", async () => {
    const element=await control(), session=begin(element), pointer=vi.fn();
    document.body.addEventListener("pointerdown",pointer,{once:true});
    element.shadowRoot!.querySelector("button")!.dispatchEvent(new Event("pointerdown",{bubbles:true,composed:true}));
    expect(pointer).not.toHaveBeenCalled(); document.body.removeEventListener("pointerdown",pointer);
    element.hass={callWS:vi.fn(),callApi:vi.fn()}; await element.updateComplete;
    expect(session.active).toBe(true);
  });
});

describe("optional card talk overlay", () => {
  async function card(talk=false) {
    const element=document.createElement("blue-frigate-card") as any;
    element.load=vi.fn(); element.loadTimeline=vi.fn();
    element.setConfig({controls_collapsed:true,cameras:[{name:"doorbell",...(talk?{talk:{stream_name:"doorbell_talk",go2rtc_url:"/go2rtc"}}:{})}]});
    document.body.append(element); await element.updateComplete; await drain(); return element;
  }
  it("keeps existing configurations unchanged and rejects missing talk stream names", async () => {
    const element=await card(); expect(element.shadowRoot.querySelector("blue-talk-control")).toBeNull();
    expect(()=>element.setConfig({cameras:[{name:"doorbell",talk:{}}]})).toThrow("stream_name");
  });
  it("unmutes the live video as soon as talk starts and keeps it unmuted when talk stops", async () => {
    const element = await card(true);
    const video = element.shadowRoot.querySelector("video") as HTMLVideoElement;
    const talk = element.shadowRoot.querySelector("blue-talk-control") as TalkControl;
    const button = talk.shadowRoot!.querySelector("button")!;
    const start = vi.spyOn(TalkSession.prototype, "start").mockImplementation(async () => {
      expect(video.muted).toBe(false);
      begin(talk);
    });

    expect(video.muted).toBe(true);
    button.click();
    expect(start).toHaveBeenCalledOnce();
    expect(video.muted).toBe(false);
    await talk.updateComplete;
    button.click();
    await element.updateComplete;

    expect(video.muted).toBe(false);
    expect(element.shadowRoot.querySelector('button[aria-label="Mute"]')).toBeTruthy();
    expect(element.load).toHaveBeenCalledOnce();
  });
  it("keeps talk available with collapsed controls and preserves video, mute, zoom and talk through fullscreen", async () => {
    const element=await card(true),video=element.shadowRoot.querySelector("video"),talk=element.shadowRoot.querySelector("blue-talk-control") as TalkControl;
    begin(talk); await talk.updateComplete;
    video.muted=false; video.style.transform="scale(2)";
    element.shadowRoot.querySelector(".fullscreen-enter").click(); await element.updateComplete; await talk.updateComplete;
    expect(element.shadowRoot.querySelector("blue-talk-control")).toBe(talk); expect((talk as any).session.active).toBe(true);
    window.dispatchEvent(new Event("orientationchange")); await drain();
    expect(element.shadowRoot.querySelector("video")).toBe(video); expect(video.muted).toBe(false); expect(video.style.transform).toBe("scale(2)");
    expect(element.load).toHaveBeenCalledOnce();
    element.shadowRoot.querySelector(".fullscreen-exit").click(); await element.updateComplete; expect((talk as any).session.active).toBe(true);
  });
});
