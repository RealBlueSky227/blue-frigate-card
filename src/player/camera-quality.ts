import type { CameraConfig, CameraStream, RecordingSegment, VideoQuality } from "../types";
import { mergeTimeline, timelineDisplaySpans } from "../timeline/model";

export type QualityRecordings = Record<VideoQuality, RecordingSegment[]>;
export function validateQualityConfig(camera: CameraConfig): void {
  if (camera.review_camera !== undefined && (typeof camera.review_camera !== "string" || !camera.review_camera.trim()))
    throw new Error("review_camera must be a Frigate camera name");
  if (camera.default_quality !== undefined && camera.default_quality !== "sd" && camera.default_quality !== "hd")
    throw new Error("default_quality must be sd or hd");
  if (!camera.streams) return;
  for (const quality of ["sd", "hd"] as const) {
    const stream = camera.streams[quality];
    if (!stream || typeof stream.camera !== "string" || !stream.camera.trim())
      throw new Error("streams requires sd.camera and hd.camera Frigate names");
    for (const key of ["entity", "go2rtc_stream", "live_url"] as const)
      if (stream[key] !== undefined && (typeof stream[key] !== "string" || !stream[key]!.trim()))
        throw new Error(`streams.${quality}.${key} must be a non-empty string`);
    if (stream.live_provider !== undefined && stream.live_provider !== "webrtc" && stream.live_provider !== "hls")
      throw new Error("live_provider must be webrtc or hls");
  }
}
export function cameraStream(camera: CameraConfig, quality: VideoQuality): CameraStream {
  // Do not inherit SD live URLs/entities into HD: that silently mislabels video.
  return camera.streams?.[quality] ?? {
    camera: camera.name, entity: camera.entity, live_url: camera.live_url,
    go2rtc_stream: camera.go2rtc_stream, live_provider: camera.live_provider,
  };
}
export function reviewCamera(camera: CameraConfig): string {
  return camera.review_camera ?? cameraStream(camera, "sd").camera;
}
export function recordingCameras(camera: CameraConfig): string[] {
  return [...new Set(camera.streams ? [camera.streams.sd.camera, camera.streams.hd.camera] : [camera.name])];
}
export function coversRange(rows: RecordingSegment[], start: number, end = start): boolean {
  const spans = timelineDisplaySpans(mergeTimeline(rows, [], start - 1, end + 1));
  return spans.some(span => span.kind === "recording" && span.start <= start && span.end >= end);
}
/** Only call with successful metadata from both sources. Unknown is not a gap. */
export function availableQuality(preferred: VideoQuality, rows: QualityRecordings, start: number, end = start): VideoQuality | undefined {
  if (coversRange(rows[preferred], start, end)) return preferred;
  const alternate = preferred === "hd" ? "sd" : "hd";
  return coversRange(rows[alternate], start, end) ? alternate : undefined;
}
