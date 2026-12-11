import { describe, expect, it } from "vitest";
import { clampTimelineVelocity, inertiaFrame, inertiaLimits } from "../src/timeline/inertia";

describe("bounded timeline inertia",()=>{
  it("caps speed and coast distance for large timeline windows",()=>{expect(clampTimelineVelocity(50_000,86_400)).toBe(600);expect(inertiaLimits(86_400).maxTravel).toBe(180)});
  it("keeps a short Ring-like coast for five-minute windows",()=>{const limits=inertiaLimits(300);expect(limits.maxTravel).toBe(24);expect(clampTimelineVelocity(1_000,300)).toBe(165)});
  it("decelerates monotonically",()=>{const frame=inertiaFrame(100,1/60);expect(frame.velocity).toBeLessThan(100);expect(frame.velocity).toBeGreaterThan(0);expect(frame.delta).toBeGreaterThan(0)});
});
