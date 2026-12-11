import { describe, expect, it } from "vitest";
import { historicalTimestamp, isNearLive } from "../src/player/media-clock";

describe("historicalTimestamp", () => {
  it("rejects a missing VOD start instead of jumping to the Unix epoch", () => {
    expect(historicalTimestamp(undefined, 42, 2_000_000_000)).toBeUndefined();
  });

  it("keeps a valid VOD timestamp authoritative", () => {
    expect(historicalTimestamp("1700000000", 12.5, 2_000_000_000)).toBe(1700000012.5);
  });

  it("rejects timestamps in the future", () => {
    expect(historicalTimestamp("1700000000", 500, 1700000100)).toBeUndefined();
  });

  it("treats future and three-second-edge selections as live",()=>{expect(isNearLive(100,100)).toBe(true);expect(isNearLive(97,100)).toBe(true);expect(isNearLive(96.9,100)).toBe(false)});
});
