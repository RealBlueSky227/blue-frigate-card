import { afterEach, describe, expect, it, vi } from "vitest";
import { FrigateApi } from "../src/api/frigate-api";
import { parseFrigateWsArray } from "../src/api/ha-frigate";
import { BlueFrigateCard } from "../src/ui/blue-frigate-card";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("architecture review regressions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not interpret malformed HA metadata as confirmed empty recordings", () => {
    expect(() => parseFrigateWsArray({ success: false, error: "unavailable" })).toThrow();
    expect(() => parseFrigateWsArray("upstream timeout")).toThrow();
    expect(parseFrigateWsArray("[]")).toEqual([]);
  });

  it("never aliases distinct recording ranges within a five-minute cache bucket", async () => {
    const fetcher = vi.fn(async () => new Response("[]"));
    const api = new FrigateApi("/frigate", fetcher as typeof fetch);
    await api.recordings("doorbell", 100, 110);
    await api.recordings("doorbell", 100, 200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not apply a delayed event result after a different seek", async () => {
    const card = new BlueFrigateCard() as any;
    const pending = deferred<unknown>();
    const commit = vi.fn();
    Object.assign(card, {
      config: { cameras: [{ name: "doorbell" }] }, camera: "doorbell",
      mode: "history", timestamp: 1_790_000_000,
      hass: { callWS: vi.fn(() => pending.promise) }, commitHistoricalSeek: commit,
    });
    const navigation = card.jumpEvent(-1);
    card.timestamp = 1_790_001_000;
    card.historyRequestToken++;
    pending.resolve([{ id: "old", camera: "doorbell", start_time: 1_789_999_000, severity: "alert" }]);
    await navigation;
    expect(commit).not.toHaveBeenCalled();
    expect(card.timestamp).toBe(1_790_001_000);
  });
});
