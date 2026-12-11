import type { RecordingSegment } from "../types";

export const MAX_DOWNLOAD_SECONDS = 2 * 60 * 60;

export function localDateTimeValue(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function parseLocalDateTime(value: string): number {
  const milliseconds = new Date(value).getTime();
  return Number.isFinite(milliseconds) ? milliseconds / 1000 : Number.NaN;
}

export function validateDownloadRange(start: number, end: number, now = Date.now() / 1000): string | undefined {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "Choose a valid start and end date and time.";
  if (end <= start) return "End must be after start.";
  if (end > now + 1) return "End cannot be in the future.";
  if (end - start > MAX_DOWNLOAD_SECONDS) return "Choose a range of two hours or less.";
  return undefined;
}

export function estimatedRecordingBytes(recordings: RecordingSegment[]): number | undefined {
  const megabytes = recordings.reduce((total, recording) => total + (recording.segment_size ?? 0), 0);
  return megabytes > 0 ? megabytes * 1024 * 1024 : undefined;
}

export async function fetchDownload(
  url: string,
  estimatedBytes: number | undefined,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<Blob> {
  const response = await fetcher(url, { credentials: "same-origin", signal });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const headerBytes = Number(response.headers.get("content-length"));
  const total = headerBytes > 0 ? headerBytes : estimatedBytes;
  if (!response.body) {
    const blob = await response.blob();
    onProgress(100);
    return blob;
  }
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let received = 0;
  onProgress(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Uint8Array.from(value).buffer);
    received += value.byteLength;
    if (total) onProgress(Math.min(99, Math.round(received / total * 100)));
  }
  onProgress(100);
  return new Blob(chunks, { type: response.headers.get("content-type") ?? "video/mp4" });
}
