export type Mode = "live" | "history";
export type Severity = "recording" | "detection" | "alert" | "gap";

export interface Hass {
  callApi<T>(method: string, path: string, parameters?: unknown): Promise<T>;
  callWS<T>(message: Record<string, unknown>): Promise<T>;
  states?: Record<string,{state:string;attributes?:Record<string,unknown>}>;
  connection?: { subscribeMessage<T>(callback: (value: T) => void, message: Record<string, unknown>): Promise<() => void> };
}

export interface CameraOverlay { entity: string; icon?: string; label?: string }
export interface TalkConfig {
  /** Dedicated go2rtc talk stream. Never reuse the continuous recording stream. */
  stream_name: string;
  /** Optional existing reverse proxy, e.g. /go2rtc. Defaults to signed HA access. */
  go2rtc_url?: string;
}
export interface CameraConfig {
  name: string;
  entity?: string;
  title?: string;
  live_url?: string;
  go2rtc_stream?: string;
  live_provider?: "webrtc" | "hls";
  overlays?: CameraOverlay[];
  talk?: TalkConfig;
  /** Optional SD/HD sources under this logical camera. Both entries are required. */
  streams?: Record<VideoQuality, CameraStream>;
  default_quality?: VideoQuality;
  /** One canonical review source avoids duplicate detections from two encoders. */
  review_camera?: string;
  overlay_layout?: OverlayLayout;
}
export type OverlayGroup = "quality" | "detections" | "controls" | "status";
export interface OverlayPosition {
  anchor?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  /** Pixel insets from the anchored edges, in addition to the safe area. */
  x?: number;
  y?: number;
  background_opacity?: number;
}
export type OverlayGroups = Partial<Record<OverlayGroup, OverlayPosition>>;
export interface OverlayLayout extends OverlayGroups {
  fullscreen?: OverlayGroups;
}
export type VideoQuality = "sd" | "hd";
export interface CameraStream {
  /** Frigate recording camera name, distinct from a HA camera entity_id. */
  camera: string;
  entity?: string;
  go2rtc_stream?: string;
  live_url?: string;
  live_provider?: "webrtc" | "hls";
}
export interface CardConfig {
  type?: string;
  cameras: CameraConfig[];
  frigate_url?: string;
  frigate_client_id?: string;
  initial_camera?: string;
  initial_zoom?: ZoomPreset;
  controls_collapsed?: boolean;
  /** @deprecated Use controls_collapsed. */
  timeline_collapsed?: boolean;
  demo?: boolean;
}
export type ZoomPreset = 5 | 15 | 60 | 360 | 1440;
export interface TimeSpan { id: string; start: number; end: number; kind: Severity; label?: string }
export interface RecordingSegment { start_time: number; end_time: number; duration?: number; segment_size?: number; motion?: number; objects?: number }
export interface RecordingSummaryDay { day: string; hours?: Array<{ hour: string; duration: number }> }
export interface ReviewItem { id: string; camera: string; start_time: number; end_time?: number | null; severity: "alert" | "detection"; thumb_path?: string }
export interface StartExportResponse { success: boolean; message: string; export_id?: string | null; status?: string | null }
export interface ExportJob { id: string; status: string; progress_percent?: number; error_message?: string | null; results?: Record<string, unknown> | null }
export interface ExportRecord { id: string; camera: string; name: string; date: number; video_path: string; thumb_path: string; in_progress: boolean }
