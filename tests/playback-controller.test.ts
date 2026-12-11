import { describe, expect, it, vi } from "vitest";
import { PlaybackController } from "../src/state/playback-controller";

describe("persistent playback controller",()=>{
  it("never replaces the media element during layout/orientation changes",()=>{const c=new PlaybackController("front",100);const v=document.createElement("video");c.attach(v);c.attach(v);window.dispatchEvent(new Event("orientationchange"));window.dispatchEvent(new Event("resize"));expect(c.element).toBe(v);expect(c.attachmentCount).toBe(1);expect(()=>c.attach(document.createElement("video"))).toThrow(/replace/)});
  it("preserves the selected UTC timestamp while switching cameras",()=>{const c=new PlaybackController("front",100);c.setTimestamp(1234.5);c.setCamera("driveway");expect(c.snapshot).toMatchObject({camera:"driveway",timestamp:1234.5,mode:"history"})});
  it("preserves live mode on camera switch",()=>{vi.spyOn(Date,"now").mockReturnValue(500_000);const c=new PlaybackController("front");c.goLive();c.setCamera("driveway");expect(c.snapshot.mode).toBe("live")});
});
