import { describe, expect, it, vi } from "vitest";
import { BlueFrigateCard } from "../src/ui/blue-frigate-card";

describe("historical playback gate", () => {
  it("clears obsolete loading state when a recording gap is confirmed",()=>{
    const card=new BlueFrigateCard() as any;
    Object.defineProperty(card,"video",{value:{dataset:{}}});
    card.busy=true;card.warning="old warning";card.showRecordingGap(100);
    expect(card.busy).toBe(false);expect(card.warning).toBe("");
    expect(card.playback.snapshot.phase).toBe("gap");
  });
  it("revalidates retired footage after exhausted VOD retries without retrying a confirmed gap",async()=>{
    const card=new BlueFrigateCard() as any;
    Object.defineProperty(card,"video",{value:{dataset:{}}});
    Object.assign(card,{camera:"a",mode:"history",timestamp:100,config:{cameras:[{name:"a"}]},source:{stop:vi.fn()},
      confirmRecordingAt:vi.fn().mockResolvedValue("gap"),loadHistoricalPlayback:vi.fn().mockRejectedValue(new Error("HTTP 404")),
      scheduleHistoryRecovery:vi.fn()});
    await card.load(true);
    expect(card.source.stop).toHaveBeenCalledOnce();
    expect(card.scheduleHistoryRecovery).not.toHaveBeenCalled();
    expect(card.error).toContain("No footage");
  });
  it("does not silently jump across a confirmed recording gap", async () => {
    const card = new BlueFrigateCard() as unknown as Record<string, unknown>;
    const target = 1_793_931_117;
    const load = vi.fn().mockResolvedValue(undefined);
    const stop = vi.fn();
    Object.assign(card, {
      camera: "pool", mode: "history", timestamp: target, timelineReliable: true,
      spans: [{ id: "gap", kind: "gap", start: target - 10, end: target + 10 }],
      source: { stop },
      loadTimeline: vi.fn().mockResolvedValue("ok"),
      confirmRecordingAt: vi.fn().mockResolvedValue("gap"), load,
    });
    Object.defineProperty(card, "video", { value: { dataset: {} }, configurable: true });
    await (card.commitHistoricalSeek as () => Promise<void>)();
    expect(load).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(card.error).toBe("No footage is available at the requested time.");
  });

  it("still attempts VOD when recording metadata is unavailable",async()=>{const card=new BlueFrigateCard() as unknown as Record<string,unknown>;const target=1_793_931_117,load=vi.fn().mockResolvedValue(undefined);Object.assign(card,{camera:"pool",mode:"history",timestamp:target,timelineReliable:false,spans:[],loadTimeline:vi.fn().mockResolvedValue("error"),load});Object.defineProperty(card,"video",{value:{dataset:{}},configurable:true});await(card.commitHistoricalSeek as()=>Promise<void>)();expect(load).toHaveBeenCalledWith(true);expect(card.warning).toContain("could not be checked");});
});
