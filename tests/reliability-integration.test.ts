import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetadataRepository } from "../src/api/metadata-repository";
import { FrigateApi } from "../src/api/frigate-api";
import { SourceAdapter } from "../src/player/source-adapter";
import { BlueFrigateCard } from "../src/ui/blue-frigate-card";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("metadata/navigation integration", () => {
  afterEach(() => vi.useRealTimers());
  it("finds events older than a week without accepting Frigate's zero-after default", async () => {
    const reviews = vi.fn().mockResolvedValue([{id:"old",camera:"a",start_time:100,end_time:110,severity:"alert"}]);
    const repository = new MetadataRepository({reviews} as unknown as FrigateApi);
    await expect(repository.adjacentEvent("a", 3_000_000, -1)).resolves.toMatchObject({id:"old"});
    expect(reviews).toHaveBeenCalledWith("a", 1, 3_000_000);
  });
  it("paginates newest-first results to find the nearest future event", async () => {
    const page = Array.from({length:500}, (_, i) => ({id:String(i),camera:"a",start_time:1000+i,end_time:1001+i,severity:"alert"}));
    const reviews = vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce([{id:"nearest",camera:"a",start_time:105,end_time:110,severity:"alert"}]);
    const repository = new MetadataRepository({reviews} as unknown as FrigateApi);
    await expect(repository.adjacentEvent("a",100,1)).resolves.toMatchObject({id:"nearest"});
    expect(reviews.mock.calls[1]).toEqual(["a",100,1000]);
  });
  it("shares slow recordings while cancellation of a foreground consumer leaves warming intact", async () => {
    const pending = deferred<any[]>(), recordings = vi.fn(() => pending.promise);
    const repository = new MetadataRepository({recordings} as unknown as FrigateApi);
    const abort = new AbortController();
    const first = repository.recordings("a",100,200,abort.signal);
    const warming = repository.recordings("a",100,200);
    const canceled = expect(first).rejects.toMatchObject({name:"AbortError"});
    abort.abort(); pending.resolve([{start_time:100,end_time:200}]);
    await canceled; await expect(warming).resolves.toHaveLength(1);
    expect(recordings).toHaveBeenCalledOnce();
  });
  it("times out a disconnected metadata request and allows a fresh request", async () => {
    vi.useFakeTimers();
    const recordings = vi.fn().mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue([]);
    const repository = new MetadataRepository({recordings} as unknown as FrigateApi);
    const request = repository.recordings("a",100,200);
    const timeout = expect(request).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(15_000); await timeout;
    await expect(repository.recordings("a",100,200)).resolves.toEqual([]);
  });
  it("switches forward to Live only after successful empty event metadata", async () => {
    const card = new BlueFrigateCard() as any;
    card.camera="a";card.mode="history";card.timestamp=Date.now()/1000-100;
    const goLive = vi.fn(); card.goLive=goLive;
    Object.defineProperty(card,"metadataRepository",{value:{adjacentEvent:vi.fn().mockResolvedValue(undefined)}});
    await card.jumpEvent(1); expect(goLive).toHaveBeenCalledOnce();
    card.metadataRepository.adjacentEvent.mockRejectedValue(new Error("disconnected"));
    await card.jumpEvent(1); expect(goLive).toHaveBeenCalledOnce();
    expect(card.warning).toContain("temporarily unavailable");
  });
});

describe("historical reconnect ownership", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math,"random").mockReturnValue(.5); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  function fixture() {
    const card = new BlueFrigateCard() as any, video = document.createElement("video");
    video.dataset.mode="history";
    Object.defineProperty(card,"video",{value:video});
    Object.assign(card,{runtimeActive:true,camera:"a",mode:"history",timestamp:100,load:vi.fn().mockResolvedValue(undefined)});
    return {card,video};
  }
  it("recovers without a second user drag and escalates repeated brief failures", async () => {
    const {card}=fixture();
    card.scheduleHistoryRecovery("stall");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(card.load).toHaveBeenCalledWith(true,true);
    card.scheduleHistoryRecovery("again");
    await vi.advanceTimersByTimeAsync(6_999);expect(card.load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);expect(card.load).toHaveBeenCalledTimes(2);
  });
  it("cancels retry work on a newer seek", async () => {
    const {card}=fixture();
    card.scheduleHistoryRecovery("stall");card.cancelPlayback("scrubbing");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(card.load).not.toHaveBeenCalled();
  });
  it("retries an interrupted recording promptly when connectivity returns", async () => {
    const {card,video}=fixture();
    video.dataset.mode="history-load-error";
    card.connectionReturned();
    expect(card.load).toHaveBeenCalledWith(true,true);
  });
  it("ignores an old foreground verification result after switching camera", async () => {
    const {card}=fixture(), pending=deferred<void>();
    card.source={verifyHealthy:()=>pending.promise};card.scheduleHistoryRecovery=vi.fn();
    card.connectionReturned();card.camera="b";card.loadToken++;
    pending.reject(new Error("late error"));await Promise.resolve();await Promise.resolve();
    expect(card.scheduleHistoryRecovery).not.toHaveBeenCalled();
  });
});

describe("reused transport health", () => {
  afterEach(() => vi.restoreAllMocks());
  it("verifies a reused historical source with a fresh cancellation signal", async () => {
    const video=document.createElement("video");
    vi.spyOn(video,"play").mockResolvedValue();
    const waiter=vi.fn(async (_video:HTMLVideoElement,signal?:AbortSignal) => {
      if(signal?.aborted) throw new DOMException("Aborted","AbortError");
      return 5;
    });
    const source=new SourceAdapter(video,undefined,waiter);
    (source as any).loadAbort=new AbortController();
    source.cancelPending();
    source.monitorHistory();
    await expect(source.verifyHealthy()).resolves.toBeUndefined();
    (source as any).stopHealthMonitor();
  });
});
