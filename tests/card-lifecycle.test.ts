import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/ui/blue-frigate-card";
import type { BlueFrigateCard } from "../src/ui/blue-frigate-card";

class TestResizeObserver { observe(){} disconnect(){} }

describe("card lifecycle and compact UI",()=>{
  it("keeps fullscreen active while toggling the control drawer",async()=>{
    const card=document.createElement("blue-frigate-card") as any;
    card.load=vi.fn();card.loadTimeline=vi.fn();
    card.setConfig({cameras:[{name:"fixture"}]});document.body.append(card);await card.updateComplete;
    const video=card.shadowRoot.querySelector("video");
    card.shadowRoot.querySelector(".fullscreen-enter").click();await card.updateComplete;
    card.shadowRoot.querySelector('button[aria-label="Hide controls"]').click();await card.updateComplete;
    expect(card.shadowRoot.querySelector(".shell").classList.contains("custom-fullscreen")).toBe(true);
    expect(card.shadowRoot.querySelector("video")).toBe(video);
    expect(card.load).toHaveBeenCalledOnce();
  });
  beforeEach(()=>{vi.stubGlobal("ResizeObserver",TestResizeObserver);vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(()=>undefined);vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>undefined)});
  afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();vi.unstubAllGlobals()});
  it("exits fullscreen with the dedicated button even with the drawer collapsed",async()=>{
    const card=document.createElement("blue-frigate-card") as BlueFrigateCard;
    card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}],controls_collapsed:true});
    document.body.append(card);
    await card.updateComplete;
    const video=card.shadowRoot!.querySelector("video");
    card.shadowRoot!.querySelector<HTMLButtonElement>(".fullscreen-enter")!.click();
    await card.updateComplete;
    const exit=card.shadowRoot!.querySelector<HTMLButtonElement>(".shell > .fullscreen-exit")!;
    expect(exit).toBeTruthy();
    exit.click();
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector(".fullscreen-exit")).toBeNull();
    expect(card.shadowRoot!.querySelector("video")).toBe(video);
  });
  it("reconnects around the same persistent video without a one-camera header",async()=>{const card=document.createElement("blue-frigate-card") as BlueFrigateCard&{setConfig(config:unknown):void;updateComplete:Promise<boolean>};card.setConfig({cameras:[{name:"doorbell",title:"Doorbell",live_url:"test.m3u8"}],controls_collapsed:true});document.body.append(card);await card.updateComplete;const video=card.shadowRoot!.querySelector("video.media-video");expect(video).toBeTruthy();expect(card.shadowRoot!.querySelector(".camera-header")).toBeNull();expect(card.shadowRoot!.querySelector('button[aria-label="Settings"]')).toBeNull();expect(card.shadowRoot!.querySelector(".control-drawer")?.classList.contains("collapsed")).toBe(true);card.remove();document.body.append(card);await card.updateComplete;await Promise.resolve();expect(card.shadowRoot!.querySelector("video.media-video")).toBe(video);});
  it("uses the video menu to hide and restore every secondary control group",async()=>{const card=document.createElement("blue-frigate-card") as BlueFrigateCard&{setConfig(config:unknown):void;updateComplete:Promise<boolean>};card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;const drawer=card.shadowRoot!.querySelector(".control-drawer")!;expect(drawer.classList.contains("collapsed")).toBe(false);expect(drawer.querySelector(".timeline-panel")).toBeTruthy();expect(drawer.querySelector(".playback")).toBeTruthy();expect(drawer.querySelector(".bottom-nav")).toBeTruthy();(card.shadowRoot!.querySelector('button[aria-label="Hide controls"]') as HTMLButtonElement).click();await card.updateComplete;expect(drawer.classList.contains("collapsed")).toBe(true);(card.shadowRoot!.querySelector('button[aria-label="Show controls"]') as HTMLButtonElement).click();await card.updateComplete;expect(drawer.classList.contains("collapsed")).toBe(false);});
  it("covers the entire persistent-video viewport with a scrub frame",async()=>{const card=document.createElement("blue-frigate-card") as unknown as HTMLElement&{setConfig(config:unknown):void;updateComplete:Promise<boolean>;previewImageUrl:string;requestUpdate():void};card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;card.previewImageUrl="blob:test-preview";card.requestUpdate();await card.updateComplete;expect(card.shadowRoot!.querySelector(".viewport > .scrub-surface")).toBeTruthy();expect(card.shadowRoot!.querySelector(".scrub-surface > img.scrub-frame")?.getAttribute("src")).toBe("blob:test-preview");});
  it("removes Share and opens structured download choices",async()=>{const card=document.createElement("blue-frigate-card") as BlueFrigateCard&{setConfig(config:unknown):void;updateComplete:Promise<boolean>};card.setConfig({cameras:[{name:"doorbell",live_url:"test.m3u8"}]});document.body.append(card);await card.updateComplete;expect([...card.shadowRoot!.querySelectorAll(".nav-action span")].some(item=>item.textContent==="Share")).toBe(false);(card.shadowRoot!.querySelector('.nav-action ha-icon[icon="mdi:download-outline"]')!.parentElement as HTMLButtonElement).click();await card.updateComplete;expect(card.shadowRoot!.querySelector('[aria-label="Download recording"]')).toBeTruthy();expect([...card.shadowRoot!.querySelectorAll(".download-option strong")].map(item=>item.textContent)).toEqual(["Last 10 minutes","Date and time range","Select from timeline"]);});
});
