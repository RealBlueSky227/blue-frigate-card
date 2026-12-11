import type { ExportJob, ExportRecord, RecordingSegment, RecordingSummaryDay, ReviewItem, StartExportResponse } from "../types";

export class FrigateApi {
  private cache = new Map<string, { expires: number; value: unknown }>();
  constructor(
    private readonly baseUrl = "",
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}
  private url(path: string): string { return `${this.baseUrl.replace(/\/$/, "")}${path}`; }
  private credentials(): RequestCredentials {
    if (!this.baseUrl || typeof location === "undefined") return "same-origin";
    try { return new URL(this.baseUrl, location.href).origin === location.origin ? "same-origin" : "omit"; }
    catch { return "same-origin"; }
  }
  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const fetcher = this.fetcher;
    const response = await fetcher(this.url(path), { credentials: this.credentials(), signal: AbortSignal.timeout(15_000), ...init });
    if (!response.ok) throw new Error(`Frigate ${response.status}: ${await response.text()}`);
    return response.json() as Promise<T>;
  }
  private async cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key); if (hit && hit.expires > Date.now()) return hit.value as T;
    const value = await load();
    for (const [entry, item] of this.cache) if (item.expires <= Date.now()) this.cache.delete(entry);
    if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { expires: Date.now() + ttl, value }); return value;
  }
  recordings(camera: string, after: number, before: number): Promise<RecordingSegment[]> {
    const bucket = `recordings:${camera}:${after}:${before}`;
    return this.cached(bucket, 30_000, () => this.json(`/api/${encodeURIComponent(camera)}/recordings?after=${after}&before=${before}`));
  }
  recordingSummary(camera:string,timeZone:string):Promise<RecordingSummaryDay[]>{return this.cached(`recording-summary:${camera}:${timeZone}`,300_000,()=>this.json(`/api/${encodeURIComponent(camera)}/recordings/summary?timezone=${encodeURIComponent(timeZone)}`));}
  reviews(camera: string, after: number, before: number): Promise<ReviewItem[]> {
    return this.cached(`reviews:${camera}:${after}:${before}`, 20_000, () => this.json(`/api/review?cameras=${encodeURIComponent(camera)}&after=${after}&before=${before}&limit=500`));
  }
  vodUrl(camera: string, start: number, end: number): string { return this.url(`/vod/${encodeURIComponent(camera)}/start/${start}/end/${end}/index.m3u8`); }
  previewUrl(camera: string, start: number, end: number): string { return this.url(`/api/${encodeURIComponent(camera)}/start/${start}/end/${end}/preview.mp4`); }
  clipUrl(camera: string, start: number, end: number): string { return this.url(`/api/${encodeURIComponent(camera)}/start/${start}/end/${end}/clip.mp4`); }
  snapshotUrl(camera: string, timestamp: number, height?: number): string {
    return this.url(`/api/${encodeURIComponent(camera)}/recordings/${timestamp}/snapshot.jpg${height ? `?height=${height}` : ""}`);
  }
  async startExport(camera: string, start: number, end: number, name?: string): Promise<{ id: string }> {
    const response=await this.json<StartExportResponse>(`/api/export/${encodeURIComponent(camera)}/start/${start}/end/${end}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "recordings", name: name ?? `Blue export ${camera}`, image_path: "" }) });
    if(!response.success||!response.export_id)throw new Error(response.message||"Frigate did not start the export");
    return {id:response.export_id};
  }
  exportJob(id: string): Promise<ExportJob> { return this.json(`/api/jobs/export/${encodeURIComponent(id)}`); }
  exportRecord(id:string):Promise<ExportRecord>{return this.json(`/api/exports/${encodeURIComponent(id)}`);}
  publicUrl(path:string):string{return this.url(path);}
}
