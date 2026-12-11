import { describe, expect, it } from "vitest";
import { calendarDays, monthBounds, recordingDateKeys, shiftMonth, summaryRecordingDates } from "../src/ui/calendar-model";

describe("platform-independent calendar",()=>{
  it("renders a complete six-week grid and disables future days",()=>{const days=calendarDays("2026-11",new Date(2026,10,3,12));expect(days).toHaveLength(42);expect(days.find(day=>day.date==="2026-11-03")?.future).toBe(false);expect(days.find(day=>day.date==="2026-11-04")?.future).toBe(true)});
  it("moves across year boundaries",()=>{expect(shiftMonth("2026-01",-1)).toBe("2025-12");expect(shiftMonth("2026-12",1)).toBe("2027-01")});
  it("highlights only dates backed by recording metadata",()=>{const dates=recordingDateKeys([{start_time:new Date(2026,10,2,23,59).getTime()/1000,end_time:new Date(2026,10,3,0,1).getTime()/1000}]);const days=calendarDays("2026-11",new Date(2026,10,5,12),dates);expect(days.find(day=>day.date==="2026-11-02")?.hasRecording).toBe(true);expect(days.find(day=>day.date==="2026-11-03")?.hasRecording).toBe(true);expect(days.find(day=>day.date==="2026-11-04")?.hasRecording).toBe(false)});
  it("uses local month boundaries",()=>{const bounds=monthBounds("2026-11");expect(new Date(bounds.after*1000).getDate()).toBe(1);expect(new Date(bounds.before*1000).getMonth()).toBe(11)});
  it("uses compact recording summaries for calendar availability",()=>{const dates=summaryRecordingDates([{day:"2026-11-03",hours:[{hour:"01",duration:0},{hour:"02",duration:12}]},{day:"2026-11-04",hours:[{hour:"03",duration:0}]},{day:"2026-10-31",hours:[{hour:"23",duration:10}]}],"2026-11");expect([...dates]).toEqual(["2026-11-03"])});
});
