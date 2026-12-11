import { describe, expect, it, vi } from "vitest";
import { estimatedRecordingBytes, fetchDownload, localDateTimeValue, parseLocalDateTime, validateDownloadRange } from "../src/media/download";

describe("local recording downloads",()=>{
  it("uses native date-time values and validates range order, future, and length",()=>{const timestamp=new Date(2026,10,5,14,30).getTime()/1000;expect(parseLocalDateTime(localDateTimeValue(timestamp))).toBe(timestamp);expect(validateDownloadRange(20,10,100)).toContain("after start");expect(validateDownloadRange(10,102,100)).toContain("future");expect(validateDownloadRange(10,10+7201,20_000)).toContain("two hours")});
  it("estimates bytes from Frigate segment sizes",()=>{expect(estimatedRecordingBytes([{start_time:0,end_time:10,segment_size:1.5},{start_time:10,end_time:20,segment_size:.5}])).toBe(2*1024*1024)});
  it("streams a local blob and reports byte progress",async()=>{const progress:number[]=[];const fetcher=vi.fn(async()=>new Response(new Uint8Array([1,2,3,4]),{status:200,headers:{"content-type":"video/mp4","content-length":"4"}}));const blob=await fetchDownload("/clip",undefined,value=>progress.push(value),undefined,fetcher as typeof fetch);expect(blob.size).toBe(4);expect(progress.at(-1)).toBe(100);expect(fetcher).toHaveBeenCalledWith("/clip",expect.objectContaining({credentials:"same-origin"}))});
});
