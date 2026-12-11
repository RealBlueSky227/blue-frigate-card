import type { Hass, RecordingSegment, ReviewItem } from "../types";
import type { FrigateApi } from "./frigate-api";
import { parseFrigateWsArray } from "./ha-frigate";
import { cancellable } from "../state/async-request";
import { adjacentReview } from "../timeline/model";

/** Transport, response validation and shared requests, independent of UI/playback intent. */
export class MetadataRepository {
  private pending = new Map<string, Promise<unknown>>();

  constructor(private readonly api: FrigateApi, private readonly hass?: Hass, private readonly instance = "frigate") {}

  private shared<T>(key: string, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let request = this.pending.get(key) as Promise<T> | undefined;
    if (!request) {
      request = cancellable(load(), undefined, 15_000);
      this.pending.set(key, request);
      const own = request;
      void request.finally(() => { if (this.pending.get(key) === own) this.pending.delete(key); }).catch(() => undefined);
    }
    return cancellable(request, signal, 16_000);
  }

  recordings(camera: string, after: number, before: number, signal?: AbortSignal): Promise<RecordingSegment[]> {
    return this.shared(`recordings:${camera}:${after}:${before}`, async () => {
      const value = this.hass
        ? await this.hass.callWS({ type: "frigate/recordings/get", instance_id: this.instance, camera, after, before })
        : await this.api.recordings(camera, after, before);
      const rows = parseFrigateWsArray<RecordingSegment>(value);
      if (rows.some(row => !row || !Number.isFinite(row.start_time) ||
        !Number.isFinite(row.end_time || row.start_time + (row.duration ?? Number.NaN)))) {
        throw new Error("Frigate recording timestamps were invalid");
      }
      return rows;
    }, signal);
  }

  reviews(camera: string, after: number, before: number, signal?: AbortSignal): Promise<ReviewItem[]> {
    return this.shared(`reviews:${camera}:${after}:${before}`, async () => {
      const value = this.hass
        ? await this.hass.callWS({ type: "frigate/reviews/get", instance_id: this.instance, cameras: [camera], after, before, limit: 500 })
        : await this.api.reviews(camera, after, before);
      const rows = parseFrigateWsArray<ReviewItem>(value);
      if (rows.some(row => !row || !row.id || !Number.isFinite(row.start_time))) throw new Error("Frigate review timestamps were invalid");
      return rows;
    }, signal);
  }

  async adjacentEvent(camera: string, timestamp: number, direction: -1 | 1, excludeId?: string, signal?: AbortSignal): Promise<ReviewItem | undefined> {
    const now = Date.now() / 1000;
    // A zero 'after' is interpreted as "last 24 hours" by Frigate 0.18.
    if (direction < 0) return adjacentReview(await this.reviews(camera, 1, timestamp, signal), timestamp, -1, excludeId);
    let after = timestamp;
    let width = 86400;
    for (let window = 0; after < now && window < 16; window++) {
      const end = Math.min(now, after + width);
      let before = end;
      let nearest: ReviewItem | undefined;
      // Frigate returns newest-first. Walk full pages so we do not skip the
      // earliest event in a busy window. A bounded/incomplete search is an error.
      for (let page = 0; page < 20; page++) {
        const rows = await this.reviews(camera, after, before, signal);
        const item = adjacentReview(rows, timestamp, 1, excludeId);
        if (item && (!nearest || item.start_time < nearest.start_time)) nearest = item;
        if (rows.length < 500) {
          if (nearest) return nearest;
          break;
        }
        const oldest = Math.min(...rows.map(row => row.start_time));
        if (oldest <= after) return nearest;
        if (oldest >= before || page === 19) throw new Error("Review event search was incomplete");
        before = oldest;
      }
      if (end === now) return undefined;
      after = end;
      width *= 4;
    }
    if (after < now) throw new Error("Review event search was incomplete");
    return undefined;
  }
}
