import { describe, expect, it } from "vitest";
import { parseFrigateWsArray } from "../src/api/ha-frigate";

describe("Home Assistant Frigate WebSocket payloads", () => {
  it("decodes the JSON strings returned by decode_json=False handlers", () => {
    expect(parseFrigateWsArray<{ start_time: number }>(`[{"start_time":42}]`)).toEqual([{ start_time: 42 }]);
  });
  it("accepts direct and result-wrapped arrays", () => {
    expect(parseFrigateWsArray({ result: "[1,2]" })).toEqual([1, 2]);
    expect(parseFrigateWsArray([3])).toEqual([3]);
  });
});
