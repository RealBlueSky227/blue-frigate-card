export interface RecordingWindowSpan { start: number; end: number }
export interface ResolvedRecordingTarget { timestamp:number; span?:RecordingWindowSpan; adjusted:boolean; preference:"nearest"|"earlier"|"later" }

export const HISTORY_WINDOW_SECONDS = 10 * 60;
export const HISTORY_LOAD_ERROR = "This recording is temporarily unavailable. Please try again.";

export function resolveRecordingTarget(timestamp:number,spans:RecordingWindowSpan[],tolerance=3):ResolvedRecordingTarget|undefined{
  const exact=spans.find(span=>span.start<=timestamp&&span.end>=timestamp);
  if(exact){
    const fromStart=timestamp-exact.start,fromEnd=exact.end-timestamp;
    return{timestamp,span:exact,adjusted:false,preference:fromEnd<=tolerance?"earlier":fromStart<=tolerance?"later":"nearest"};
  }
  const candidates=spans.flatMap(span=>[
    {timestamp:span.start,span,adjusted:true,preference:"later" as const,distance:Math.abs(span.start-timestamp)},
    {timestamp:Math.max(span.start,span.end-.05),span,adjusted:true,preference:"earlier" as const,distance:Math.abs(span.end-timestamp)},
  ]).filter(candidate=>candidate.distance<=tolerance).sort((a,b)=>a.distance-b.distance);
  return candidates[0];
}

export function historicalVodWindow(
  timestamp: number,
  now: number,
  span?: RecordingWindowSpan,
  leadIn = span ? 30 : 10,
): { start: number; end: number } {
  const start = Math.max(0, Math.floor(Math.max(span?.start ?? 0, timestamp - leadIn)));
  const latest = now - 3;
  const recordingEnd = span?.end ?? Number.POSITIVE_INFINITY;
  const desiredEnd = Math.min(latest, recordingEnd, timestamp + HISTORY_WINDOW_SECONDS);
  const minimumEnd=Math.min(latest,recordingEnd,Math.max(start+.25,timestamp+.25));
  return { start, end: Math.max(start+1,Math.ceil(Math.max(minimumEnd,desiredEnd))) };
}
