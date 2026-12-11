import type { RecordingSegment, RecordingSummaryDay } from "../types";

export interface CalendarDay { date: string; day: number; inMonth: boolean; future: boolean; hasRecording: boolean }

export function monthKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function shiftMonth(value: string, delta: number): string {
  const [year, month] = value.split("-").map(Number);
  return monthKey(new Date(year, month - 1 + delta, 1, 12));
}

export function calendarDays(value: string, now = new Date(), recordingDates: ReadonlySet<string> = new Set()): CalendarDay[] {
  const [year, month] = value.split("-").map(Number);
  const first = new Date(year, month - 1, 1, 12);
  const start = new Date(year, month - 1, 1 - first.getDay(), 12);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start); date.setDate(start.getDate() + index);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return {
      date: key,
      day: date.getDate(),
      inMonth: date.getMonth() === month - 1,
      future: date.getTime() > todayEnd,
      hasRecording: recordingDates.has(key),
    };
  });
}

export function monthBounds(value: string): { after: number; before: number } {
  const [year, month] = value.split("-").map(Number);
  return { after: new Date(year, month - 1, 1).getTime() / 1000, before: new Date(year, month, 1).getTime() / 1000 };
}

export function recordingDateKeys(recordings: RecordingSegment[]): Set<string> {
  return new Set(recordingDateStarts(recordings).keys());
}

export function summaryRecordingDates(summary:RecordingSummaryDay[],month:string):Set<string>{return new Set(summary.filter(day=>day.day.startsWith(`${month}-`)&&(day.hours?.some(hour=>hour.duration>0)??false)).map(day=>day.day));}

export function recordingDateStarts(recordings: RecordingSegment[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const recording of recordings) {
    const end = recording.end_time || recording.start_time + (recording.duration ?? 0);
    const cursor = new Date(recording.start_time * 1000);
    cursor.setHours(0, 0, 0, 0);
    const finalDay = new Date(Math.max(recording.start_time, end - 0.001) * 1000);
    finalDay.setHours(0, 0, 0, 0);
    while (cursor.getTime() <= finalDay.getTime()) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`;
      const first = Math.max(recording.start_time, cursor.getTime() / 1000);
      if (!result.has(key) || first < result.get(key)!) result.set(key, first);
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  return result;
}
