const MIN_REASONABLE_EPOCH = 946684800; // 2000-01-01 UTC

export function historicalTimestamp(startValue: string | undefined, currentTime: number, now = Date.now() / 1000): number | undefined {
  const start = Number(startValue);
  const timestamp = start + currentTime;
  if (!Number.isFinite(start) || start < MIN_REASONABLE_EPOCH) return undefined;
  if (!Number.isFinite(currentTime) || currentTime < 0) return undefined;
  if (!Number.isFinite(timestamp) || timestamp > now + 2) return undefined;
  return timestamp;
}

export function isNearLive(timestamp:number,now=Date.now()/1000,thresholdSeconds=3):boolean{return timestamp>=now-thresholdSeconds;}
