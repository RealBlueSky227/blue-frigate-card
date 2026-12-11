import type { RecordingSegment, ReviewItem, TimeSpan, ZoomPreset } from "../types";

export const ZOOM_PRESETS: ZoomPreset[] = [5, 15, 60, 360, 1440];
export const secondsForZoom = (zoom: ZoomPreset): number => zoom * 60;

export function retainTimelineEdges(
  spans: TimeSpan[],
  previous: {after:number;before:number} | undefined,
  after: number,
  before: number,
  limit: number,
  window = {after, before},
) {
  if (!previous || previous.before < after || previous.after > before) {
    return { after, before, recordings: [] as RecordingSegment[] };
  }
  // A narrow edge fetch can be far from the playhead. Bound retained data
  // around the full timeline window so updating one edge preserves the other.
  const start = Math.min(after, Math.max(previous.after, window.after-limit));
  const end = Math.max(before, Math.min(previous.before, window.before+limit));
  const recordings: RecordingSegment[] = [];
  for (const span of spans) {
    if (span.kind !== "recording") continue;
    // Recording rows are immutable once observed. Keep confirmed coverage in
    // the overlap while a near-live edge refresh adds newer rows; Frigate can
    // briefly omit its newest row while that segment is being finalized.
    const retainedStart = Math.max(span.start,start);
    const retainedEnd = Math.min(span.end,end);
    if (retainedStart < retainedEnd) recordings.push({start_time:retainedStart,end_time:retainedEnd});
  }
  return {after:start,before:end,recordings};
}

export function mergeTimeline(recordings: RecordingSegment[], reviews: ReviewItem[], start: number, end: number): TimeSpan[] {
  const sorted = recordings
    .map((r, i) => ({ id: `recording-${i}`, start: r.start_time, end: r.end_time || r.start_time + (r.duration ?? 0), kind: "recording" as const }))
    .filter((r) => r.end > start && r.start < end).sort((a, b) => a.start - b.start);
  const merged: TimeSpan[] = [];
  for (const item of sorted) {
    const prev = merged.at(-1);
    if (prev && item.start <= prev.end + 0.25) prev.end = Math.max(prev.end, item.end);
    else merged.push({ ...item });
  }
  const coverage: TimeSpan[] = [];
  let cursor = start;
  for (const span of merged) {
    if (span.start > cursor) coverage.push({ id: `gap-${cursor}`, start: cursor, end: span.start, kind: "gap" });
    coverage.push(span); cursor = Math.max(cursor, span.end);
  }
  if (cursor < end) coverage.push({ id: `gap-${cursor}`, start: cursor, end, kind: "gap" });
  return coverage.concat(reviews.filter((r) => (r.end_time ?? r.start_time + 1) > start && r.start_time < end).map((r) => ({
    id: r.id, start: r.start_time, end: r.end_time ?? r.start_time + 1, kind: r.severity, label: r.severity,
  }))).sort((a, b) => a.start - b.start || a.end - b.end);
}

// Frigate can report about a second between adjoining recording segments.
// Round-ended bars exaggerate those seams. Only smooth the displayed coverage.
const DISPLAY_SEAM_SECONDS = 1.25;

export function timelineDisplaySpans(spans: TimeSpan[]): TimeSpan[] {
  const display: TimeSpan[] = [];
  let recording: TimeSpan | undefined;
  for (const span of spans) {
    if (span.kind === "gap") continue;
    if (span.kind !== "recording") {
      display.push(span);
      continue;
    }
    if (recording && span.start - recording.end <= DISPLAY_SEAM_SECONDS) {
      recording.end = Math.max(recording.end, span.end);
    } else {
      recording = { ...span };
      display.push(recording);
    }
  }
  return display;
}

export function nextAvailable(timestamp: number, spans: TimeSpan[], direction: -1 | 1): number | undefined {
  const recordings = spans.filter((s) => s.kind === "recording").sort((a, b) => a.start - b.start);
  if (direction > 0) return recordings.find((s) => s.end > timestamp)?.start;
  return recordings.reverse().find((s) => s.start < timestamp)?.end;
}

export function adjacentReview(reviews: ReviewItem[], timestamp: number, direction: -1 | 1, excludeId?: string): ReviewItem | undefined {
  const sorted=reviews.filter((item)=>item.id!==excludeId).sort((a,b)=>a.start_time-b.start_time);
  return direction>0?sorted.find((item)=>item.start_time>timestamp):sorted.reverse().find((item)=>item.start_time<timestamp);
}

export function recordingAvailability(spans:TimeSpan[],timestamp:number,metadataReliable:boolean):"available"|"gap"|"unknown"{
  if(!metadataReliable)return"unknown";
  return spans.some(span=>span.kind==="recording"&&span.start<=timestamp&&span.end>=timestamp)?"available":"gap";
}

export function recordingsCoverTimestamp(recordings:RecordingSegment[],timestamp:number,tolerance=.75):boolean{
  return recordings.some(recording=>{
    const end=recording.end_time||recording.start_time+(recording.duration??0);
    return recording.start_time<=timestamp+tolerance&&end>=timestamp-tolerance;
  });
}

export function localDayBounds(date: string, timeZone: string): [number, number] {
  const next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  const nextDate = next.toISOString().slice(0, 10);
  return [localDayStart(date, timeZone) / 1000, localDayStart(nextDate, timeZone) / 1000];
}

function localDayStart(date: string, timeZone: string): number {
  const desired = Date.UTC(+date.slice(0,4), +date.slice(5,7)-1, +date.slice(8,10));
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let guess = desired;
  for (let i=0;i<3;i++) {
    const parts=formatter.formatToParts(new Date(guess));
    const n=(t:string)=>Number(parts.find((p)=>p.type===t)?.value??0);
    const represented=Date.UTC(n("year"),n("month")-1,n("day"),n("hour"),n("minute"),n("second"));
    guess += desired-represented;
  }
  return guess;
}
