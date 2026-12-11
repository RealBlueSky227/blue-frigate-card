import { describe, expect, it, vi } from "vitest";
import { waitForExport } from "../src/media/export-screenshot";
import type { FrigateApi } from "../src/api/frigate-api";

describe("Frigate exports",()=>{
  it("accepts the Frigate 0.18 completed status",async()=>{const api={exportJob:vi.fn(async()=>({id:"x",status:"completed",progress_percent:100}))} as unknown as FrigateApi;await expect(waitForExport(api,"x")).resolves.toMatchObject({status:"completed"});});
  it("surfaces a bounded timeout",async()=>{const api={exportJob:vi.fn(async()=>({id:"x",status:"running"}))} as unknown as FrigateApi;await expect(waitForExport(api,"x",undefined,-1)).rejects.toThrow("timed out")});
});
