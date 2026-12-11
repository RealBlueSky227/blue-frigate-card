import type { ZoomPreset } from "../types";

// About one sample per two screen pixels on a typical phone. Exact historical
// playback still uses the requested timestamp; only stills are coarsened.
export function previewStep(zoom: ZoomPreset): number {
  return Math.max(2, Math.min(30, Math.floor(zoom*60/150/2)*2));
}

export function previewBucket(timestamp: number, zoom: ZoomPreset, now=Date.now()/1000): number {
  const step=previewStep(zoom);
  return Math.floor(Math.min(timestamp,now-3)/step)*step;
}

export function previewWarmBuckets(timestamp: number, zoom: ZoomPreset, now=Date.now()/1000): number[] {
  const step=previewStep(zoom);
  return [...new Set([1,2,3,5,8,13,21,34,55,89,144].map(offset=>previewBucket(timestamp-offset*step,zoom,now)))];
}
