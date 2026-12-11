import {describe,expect,it} from "vitest";
import {previewBucket,previewStep,previewWarmBuckets} from "../src/preview/sampling";
import {timelinePrefetchRange} from "../src/timeline/prefetch";

describe("bounded preview sampling",()=>{
  it("uses three times fewer preview buckets at 15 minutes without changing seek targets",()=>{
    const targets=Array.from({length:900},(_,i)=>1800+i);
    expect(new Set(targets.map(time=>previewBucket(time,15,5000))).size).toBe(150);
    expect(new Set(targets.map(time=>Math.floor(time/2)*2)).size).toBe(450);
    expect(previewStep(5)).toBe(2);
    expect(previewStep(1440)).toBe(30);
  });
  it("warms only exact scrub buckets and keeps all samples behind live",()=>{
    const buckets=previewWarmBuckets(5000,15,5000);
    expect(buckets).toHaveLength(11);
    for(const bucket of buckets){expect(bucket).toBe(previewBucket(bucket,15,5000));expect(bucket).toBeLessThanOrEqual(4997);}
    expect(previewBucket(6000,15,5000)).toBeLessThanOrEqual(4997);
  });
});
describe("incremental timeline prefetch",()=>{
  it("fetches only a missing edge with ten seconds of seam overlap",()=>{
    expect(timelinePrefetchRange(0,5400,{after:0,before:4500})).toEqual({after:4490,before:5400});
    expect(timelinePrefetchRange(0,5400,{after:900,before:5400})).toEqual({after:0,before:910});
  });
  it("skips cached ranges but never treats a disjoint range as covered",()=>{
    expect(timelinePrefetchRange(100,200,{after:0,before:300})).toBeUndefined();
    expect(timelinePrefetchRange(400,500,{after:0,before:300})).toEqual({after:400,before:500});
    expect(timelinePrefetchRange(400,500)).toEqual({after:400,before:500});
  });
  it("loads one side of a zoom expansion without declaring the other loaded",()=>{
    expect(timelinePrefetchRange(0,600,{after:100,before:400})).toEqual({after:390,before:600});
  });
});
