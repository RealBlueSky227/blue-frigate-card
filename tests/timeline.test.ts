import { describe, expect, it } from "vitest";
import { adjacentReview, localDayBounds, mergeTimeline, nextAvailable, recordingAvailability, recordingsCoverTimestamp, retainTimelineEdges } from "../src/timeline/model";

describe("timeline model", () => {
  it("merges adjacent recording segments, retains overlapping events, and fills gaps", () => {
    const spans=mergeTimeline([{start_time:10,end_time:20},{start_time:20.1,end_time:30},{start_time:40,end_time:50}],[{id:"a",camera:"front",start_time:18,end_time:25,severity:"alert"},{id:"d",camera:"front",start_time:45,end_time:46,severity:"detection"}],0,60);
    expect(spans.filter(s=>s.kind==="recording")).toEqual([expect.objectContaining({start:10,end:30}),expect.objectContaining({start:40,end:50})]);
    expect(spans.filter(s=>s.kind==="gap").map(s=>[s.start,s.end])).toEqual([[0,10],[30,40],[50,60]]);
    expect(spans.find(s=>s.id==="a")).toMatchObject({start:18,end:25,kind:"alert"});
  });
  it("finds available footage around gaps",()=>{const spans=mergeTimeline([{start_time:10,end_time:20},{start_time:40,end_time:50}],[],0,60);expect(nextAvailable(25,spans,1)).toBe(40);expect(nextAvailable(25,spans,-1)).toBe(20)});
  it("uses 23 and 25 hour local days across New York DST",()=>{const spring=localDayBounds("2026-03-08","America/New_York");const fall=localDayBounds("2026-11-01","America/New_York");expect(spring[1]-spring[0]).toBe(23*3600);expect(fall[1]-fall[0]).toBe(25*3600)});
  it("does not repeat the review event that supplied the current pre-roll",()=>{const reviews=[{id:"a",camera:"front",start_time:100,end_time:110,severity:"alert" as const},{id:"b",camera:"front",start_time:200,end_time:210,severity:"alert" as const}];expect(adjacentReview(reviews,95,1,"a")?.id).toBe("b");expect(adjacentReview(reviews,195,-1,"b")?.id).toBe("a")});
  it("distinguishes an unknown metadata result from a confirmed recording gap",()=>{const spans=mergeTimeline([{start_time:10,end_time:20}],[],0,30);expect(recordingAvailability(spans,25,false)).toBe("unknown");expect(recordingAvailability(spans,25,true)).toBe("gap");expect(recordingAvailability(spans,15,true)).toBe("available")});
  it("confirms narrow recording rows with segment-boundary tolerance",()=>{expect(recordingsCoverTimestamp([{start_time:100.2,end_time:109.9}],100)).toBe(true);expect(recordingsCoverTimestamp([{start_time:101,end_time:109.9}],100)).toBe(false)});
  it("does not retract confirmed recording coverage during a partial edge refresh",()=>{
    const existing=mergeTimeline([{start_time:100,end_time:200}],[],50,210);
    const retained=retainTimelineEdges(existing,{after:50,before:210},190,220,300);
    expect(retained.recordings).toEqual([{start_time:100,end_time:200}]);
    const refreshed=mergeTimeline([...retained.recordings,{start_time:201,end_time:220}],[],retained.after,retained.before);
    expect(refreshed.filter(span=>span.kind==="recording")).toEqual([
      expect.objectContaining({start:100,end:200}),
      expect.objectContaining({start:201,end:220}),
    ]);
    expect(recordingAvailability(refreshed,200.5,true)).toBe("gap");
  });
});
