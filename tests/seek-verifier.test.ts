import { describe, expect, it } from "vitest";
import { mediaTimeForTimestamp, resolveSeekableTarget } from "../src/player/seek-verifier";
import { historicalVodWindow, HISTORY_LOAD_ERROR, HISTORY_WINDOW_SECONDS, resolveRecordingTarget } from "../src/player/history-window";

describe("historical seek verification",()=>{
  const ranges=[{start:5,end:20},{start:30,end:50}];
  it("accepts timestamps inside actual seekable ranges",()=>{expect(resolveSeekableTarget(ranges,12)).toBe(12);expect(resolveSeekableTarget(ranges,35)).toBe(35)});
  it("resolves a requested timestamp just outside a media range without crossing a large gap",()=>{expect(resolveSeekableTarget(ranges,4.5)).toBe(5);expect(resolveSeekableTarget(ranges,21,3,"earlier")).toBeCloseTo(19.95);expect(resolveSeekableTarget(ranges,25,3)).toBeUndefined()});
  it("maps wall-clock timestamps across discontinuous recording fragments",()=>{const fragments=[{programDateTime:1_700_000_000_000,start:0,duration:10},{programDateTime:1_700_000_030_000,start:10,duration:10}];expect(mediaTimeForTimestamp(fragments,1_700_000_035,1_700_000_000)).toBe(15)});
  it("prefers the playable side of exact recording boundaries",()=>{const spans=[{start:100,end:200},{start:205,end:300}];expect(resolveRecordingTarget(200,spans)).toMatchObject({timestamp:200,preference:"earlier",adjusted:false});expect(resolveRecordingTarget(202,spans)).toMatchObject({timestamp:199.95,preference:"earlier",adjusted:true});expect(resolveRecordingTarget(204,spans)).toMatchObject({timestamp:205,preference:"later",adjusted:true});expect(resolveRecordingTarget(400,spans)).toBeUndefined()});
});

describe("historical VOD windows",()=>{
  it("keeps VOD requests bounded around the requested timestamp",()=>{
    const target=1_700_000_000;
    expect(historicalVodWindow(target,target+86_400,{start:target-3_600,end:target+3_600})).toEqual({start:target-30,end:target+HISTORY_WINDOW_SECONDS});
  });
  it("stops at a known recording boundary",()=>{
    const target=1_700_000_000;
    expect(historicalVodWindow(target,target+86_400,{start:target-20,end:target+90})).toEqual({start:target-20,end:target+90});
  });
  it("keeps a near-live historical window behind the live edge",()=>{const now=1_700_000_100,target=now-4;const window=historicalVodWindow(target,now,{start:target-60,end:now});expect(window.end).toBeLessThanOrEqual(now-3);expect(window.start).toBeLessThan(target)});
  it("does not mislabel a player failure as a confirmed recording gap",()=>{
    expect(HISTORY_LOAD_ERROR).not.toContain("No footage");
    expect(HISTORY_LOAD_ERROR).toContain("temporarily unavailable");
  });
});
