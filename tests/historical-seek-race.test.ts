import { afterEach, describe, expect, it, vi } from "vitest";
import { BlueFrigateCard } from "../src/ui/blue-frigate-card";

function deferred<T>(){let resolve!:(value:T)=>void,reject!:(reason?:unknown)=>void;const promise=new Promise<T>((ok,no)=>{resolve=ok;reject=no;});return{promise,resolve,reject};}
function cardAt(target:number){const card=new BlueFrigateCard() as unknown as Record<string,unknown>;const load=vi.fn().mockResolvedValue(undefined);Object.assign(card,{config:{cameras:[{name:"doorbell"}]},api:{recordings:vi.fn(),reviews:vi.fn()},camera:"doorbell",mode:"history",timestamp:target,zoom:15,spans:[],timelineReliable:false,historyRequestToken:1,load});Object.defineProperty(card,"video",{value:{dataset:{}},configurable:true});return{card,load,api:card.api as {recordings:ReturnType<typeof vi.fn>;reviews:ReturnType<typeof vi.fn>}};}

describe("authoritative historical timeline seeks",()=>{
  afterEach(()=>vi.useRealTimers());

  it("prefetches during a drag and reuses overlapping in-flight coverage for playback",async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-08T18:00:00Z"));
    const target=Date.now()/1000-3600,{card,load,api}=cardAt(target),recordings=deferred<Array<{start_time:number;end_time:number}>>();
    const reviews=deferred<[]>();
    api.recordings.mockReturnValue(recordings.promise);api.reviews.mockReturnValue(reviews.promise);
    (card.ensureTimelineWarm as(timestamp:number)=>void)(target);
    vi.advanceTimersByTime(40);
    (card.ensureTimelineWarm as(timestamp:number)=>void)(target+30);
    vi.advanceTimersByTime(30);
    expect(api.recordings).toHaveBeenCalledTimes(1);
    const seek=(card.commitHistoricalSeek as(target:number,request:number)=>Promise<void>)(target,1);
    recordings.resolve([{start_time:target-30,end_time:target+30}]);
    await seek;
    expect(api.recordings).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(true);
    reviews.resolve([]);
  });

  it("cancels obsolete rapid drags and only starts playback for the latest target",async()=>{
    const firstTarget=1_793_931_000,secondTarget=firstTarget+120,{card,load,api}=cardAt(firstTarget),first=deferred<Array<{start_time:number;end_time:number}>>(),second=deferred<Array<{start_time:number;end_time:number}>>();
    api.recordings.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);api.reviews.mockResolvedValue([]);
    const firstSeek=(card.commitHistoricalSeek as(target:number,request:number)=>Promise<void>)(firstTarget,1);
    card.timestamp=secondTarget;card.historyRequestToken=2;
    const secondSeek=(card.commitHistoricalSeek as(target:number,request:number)=>Promise<void>)(secondTarget,2);
    second.resolve([{start_time:secondTarget-30,end_time:secondTarget+30}]);await secondSeek;
    first.resolve([{start_time:firstTarget-30,end_time:firstTarget+30}]);await firstSeek;
    expect(load).toHaveBeenCalledTimes(1);
    expect(card.timestamp).toBe(secondTarget);
  });

  it("preserves the already loaded edge when expanding an overlapping recording window",async()=>{
    const target=1_793_931_000,{card,api}=cardAt(target);
    api.reviews.mockResolvedValue([]);
    api.recordings.mockResolvedValueOnce([{start_time:target-60,end_time:target+60}])
      .mockResolvedValueOnce([{start_time:target+2400,end_time:target+2600}]);
    const loadTimeline=card.loadTimeline as (prefetch:boolean,anchor:number)=>Promise<string>;
    await loadTimeline.call(card,true,target);
    await loadTimeline.call(card,false,target+2500);
    expect(card.spans).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:"recording",start:target-60,end:target+60}),
      expect.objectContaining({kind:"recording",start:target+2400,end:target+2600}),
    ]));
  });

  it("keeps recent coverage visible across successive edge prefetches during playback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T04:27:00Z"));
    const now = Date.now() / 1000;
    let target = now - 300;
    const { card, api } = cardAt(target);
    const loadTimeline = card.loadTimeline as (prefetch: boolean, anchor: number) => Promise<string>;
    api.reviews.mockResolvedValue([]);
    // Frigate has continuous footage. Each response only contains the requested range.
    api.recordings.mockImplementation(async (_camera: string, after: number, before: number) => [
      { start_time: after, end_time: before - 1 },
    ]);
    await loadTimeline.call(card, true, target);

    for (let tick = 0; tick < 4; tick++) {
      vi.advanceTimersByTime(5_000);
      target += 5;
      await loadTimeline.call(card, true, target);
      const recordings = (card.spans as Array<{ kind: string; end: number }>).filter(span => span.kind === "recording");
      expect(Math.max(...recordings.map(span => span.end))).toBe(Date.now() / 1000 - 1);
    }

    expect(api.recordings.mock.calls.slice(1).map(([, after, before]) => before - after)).toEqual([15, 15, 15, 15]);
  });
});
