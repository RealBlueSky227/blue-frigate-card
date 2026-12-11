# AGENTS.md

## Project invariants

- PlaybackController owns the authoritative playback snapshot and operation phases. Card accessors are views of that state; do not add another timestamp/mode copy.
- Optional TalkSession is separate from video playback. It only sends microphone audio after an explicit gesture, never auto-restarts it, and stops all tracks on cancellation, camera/history changes, hidden/pagehide/offline, or detach. Preserve the dedicated talk stream, two-minute cap, and sendonly transceiver; do not add it to the continuous video session.
- SD/HD sources are children of one logical camera. Quality changes must not change TalkControl's camera/config/availability or remount it. Default quality is configurable per camera and otherwise SD. Only explicitly configured pairs show buttons.
- QualityHandoff owns one temporary always-muted decoder. Verify the candidate before replacing the main source, cover the persistent main element until its frames are verified, and dispose candidates on success, failure, abort and timeout. Camera/seek/hidden/offline changes cancel stale handoffs; orientation changes never do.
- Recording coverage is a union for display, but VOD windows, previews and downloads must use an actual mapped recording camera. Keep per-quality coverage separate. Fetch one configured canonical review camera (SD by default), mapping its events to logical identity, rather than duplicating or heuristically merging SD/HD detections.
- HistorySession owns historical VOD loading/retry/verification. SourceAdapter owns transports; never add a competing unbounded retry loop there.
- MetadataRepository validates shared recording/review requests. Malformed metadata must throw, never become an empty successful recording list. Direct recording caches must retain exact requested boundaries.
- See RELIABILITY_REVIEW.md for the completed automated review and physical-device acceptance still required. Run pnpm test:browser for Chromium/mobile WebKit synthetic-media regressions.

- `PlaybackController.attach()` owns exactly one persistent video element. Never conditionally render, reparent, or replace it for fullscreen, resize, or orientation changes.
- Presentation state (fullscreen, viewport size, orientation, zoom/pan) must not call `SourceAdapter.load()`.
- `timestamp` is Unix seconds in UTC everywhere. Format only at the UI boundary.
- Camera changes preserve `timestamp` and mode. History gaps remain visible; never silently jump.
- A metadata request failure is not evidence of a recording gap. Only stop playback for a gap after a successful recording-coverage response.
- Historical playback should reuse its current VOD window when the target is seekable and use HLS program-date-time metadata across discontinuities.
- While historical video plays, advance the authoritative timestamp from decoded media and refresh only the recent timeline edge. Near-live Frigate VOD playlists are finite, so serialize rollover, hold a verified full-frame overlay until the replacement paints, and never expose a source reset or loading label during the handoff.
- Near-live metadata revisits the last minute every three seconds to discover late-finalized recordings. Rollover eligibility uses the actual media position, not the requested URL end. HistoryTail detects a stationary finite tail when Safari omits `ended`; never use it to skip middle stalls or genuine gaps. Forced HistorySession replacement must reach SourceAdapter even for an identical URL. Bound repeat tail reloads and cancel their ownership on new playback intent.
- Frigate recording rows can have roughly one-second metadata seams even when VOD is continuous. Playback windows may bridge seams up to 1.25 seconds; confirmed larger gaps remain unavailable and must not be crossed silently.
- Live health means decoded/presented video frames continue advancing. Prefer `requestVideoFrameCallback` or decoded-frame counters; media time is only a fallback because an audio clock can advance over frozen video.
- Keep recovery state and backoff per camera. Never expose technical provider errors in the normal camera overlay; retain them in Diagnostics.
- Reset retry escalation only after sustained healthy playback. A WebRTC recovery probe must use a separate always-muted candidate, leave healthy HLS untouched until decoded frames are proven on both the candidate and persistent main video, restore HLS after a failed promotion, and clean up every failed candidate.
- Historical HLS loading waits for metadata/seekability, not autoplay frame progression; seek verification owns decoded-frame readiness after the timestamp is selected.
- Native Safari historical seeks must not depend exclusively on compositor callbacks while covered by the full-frame scrub preview. Accept a completed seek with newly decoded frames, or after a short callback grace period with current video data, nonzero dimensions, and a buffered target. Never accept time progression alone. Start intended playback before waiting for native seekable ranges. Final historical retry must replace a stalled source even when MediaError is null.
- Scrub previews are cancellable decoded stills: never replace the displayed frame until the requested seek completes and a decoded frame is available.
- Prefer timestamped recording JPEGs for scrub previews. The optional Home Assistant companion registers one authenticated, fixed-size snapshot route using the official Frigate integration connection. It avoids native browser video seeking for each preview. Clip decoding remains a fallback.
- A timeline pointer session is preview-only from pointerdown through drag and bounded inertia. Capture the pointer, suppress iOS page gestures over the timeline, display each completed coarse keyframe full-frame even when the finger has moved onward, chase the latest bucket, and commit playback only when the pointer session ends.
- Background calendar/timeline/preview warming starts only after live frames are healthy. Use `frigate/recordings/summary` for calendar highlighting and fetch exact day segments only after a date is selected. Timeline metadata warms six visible windows and refetches near cache edges. Timeline thumbnails are independent overlay items anchored to event starts, not children of potentially narrow duration spans.
- Keep Frigate API credentials out of frontend configuration. Prefer Home Assistant's authenticated integration media proxy or a same-origin authenticated reverse proxy.

## Verified Frigate 0.18 routes (2026-11-03)

- `GET /api/{camera}/recordings?after=&before=` recording rows.
- `GET /api/review?cameras=&after=&before=` review items.
- `GET /vod/{camera}/start/{start}/end/{end}/index.m3u8` historical VOD.
- `GET /api/{camera}/start/{start}/end/{end}/preview.mp4` scrub preview.
- `GET /api/{camera}/recordings/{timestamp}/snapshot.jpg` recording frame.
- `POST /api/export/{camera}/start/{start}/end/{end}` and export job polling.
- The installed official HA integration exposes scoped `/api/frigate[/instance]/vod`, `recording`, `clips`, `go2rtc`, and media routes; it does not proxy Frigate's low-resolution `preview.mp4`, arbitrary recording snapshot, or export APIs.
- Live go2rtc WebRTC signaling uses a signed `/api/frigate/{instance}/go2rtc/ws/api/ws?src={stream}` WebSocket. Send `webrtc/offer` and `webrtc/candidate` JSON messages; receive `webrtc/answer` and candidates.
- Frigate 0.18 export start responses use `export_id`; job completion is reported as `completed`, and the finished media path comes from `GET /api/exports/{export_id}`.
- The official HA integration proxies review thumbnails at `/api/frigate/{instance}/clips/{path}` and recording clips at `/api/frigate/{instance}/recording/{camera}/start/{start}/end/{end}`. It does not proxy the arbitrary timestamp snapshot or export APIs.
- Local downloads use the authenticated recording clip proxy (or direct `/api/{camera}/start/{start}/end/{end}/clip.mp4`) and stream to a browser Blob with progress estimated from recording `segment_size`; they do not create Frigate export records.

## Commands

`pnpm install`, `pnpm dev`, `pnpm test`, `pnpm build`.

Physical iOS Companion testing is mandatory before claiming orientation, HEVC, fullscreen, or remote-access acceptance.

## Performance invariants

- Timeline geometry lives in a three-window buffered track. Timestamp-only updates translate the track; Lit guard preserves span and thumbnail geometry until metadata, zoom, or the half-window rebase threshold changes. Keep the playhead and download handles outside the translated track.
- Scrub stills use the shared previewBucket sampler (2–30 seconds depending on scale). Warmers must use identical buckets. Historical playback remains exact independently of preview resolution. Compare the latest computed bucket when chasing requests, not an obsolete previewKey after a zoom change.
- Background metadata prefetch requests only an uncovered edge with ten seconds of overlap when coverage is fresh. Never label an unfetched edge as covered or let prefetch supersede foreground seeks.
- Preview warming is sequential, stops on interaction/hidden/unhealthy live state, and respects Save-Data. Blob cache remains bounded (120 images, ten-minute expiry) and is cleared on teardown.
