# Playback architecture and reliability review

This review records the playback refactor preceding the first public beta.
Implementation and automated regression review are complete. Physical-device
acceptance remains separate. The first checkpoint was saved at `8cda910`.

## Baseline and reproduced failures

Before modification, all 108 tests across 24 files, TypeScript checking and the
production build passed. Three added regressions failed on the baseline:

1. Invalid HA WebSocket metadata was silently converted into an empty array,
   allowing an upstream failure to be interpreted as a recording gap.
2. Direct API recording cache keys rounded request boundaries to five-minute
   buckets. A narrower cached response could satisfy a different, wider request.
3. A delayed event-navigation response could override a newer selected time.

These three regressions now pass. They demonstrate defects in request ownership
and metadata handling, not a proven explanation for every reported iPhone stall.

## Implemented boundaries

- **PlaybackController** now owns camera, UTC timestamp, mode, pause and mute.
  The card reads those values through accessors instead of maintaining a second
  independent snapshot. Operation ownership and explicit phases reject obsolete
  transitions and abort prior work. One persistent main video remains attached.
- **HistorySession** handles finite VOD window selection, actual seekable-range
  checks before reuse, decoded-frame verification, bounded retries, cancellation
  and diagnostic progress. It has no UI, fullscreen or gesture responsibilities.
- **SourceAdapter** owns video transports and frame monitoring. Historical loading
  accepts cancellation. Fatal HLS errors no longer start a separate unbounded
  retry loop alongside application recovery. Failed attempts replace stale media.
- **MetadataRepository** handles HA/direct retrieval, validation, shared requests,
  consumer cancellation and timeouts. Request failures remain distinct from
  successful empty recording results. Exact-range direct caching is bounded.
- **TimelineView/model**, **TransformController** and **FullscreenController**
  retain their existing rendering, inertia, pinch/pan and presentation roles.
  Layout changes do not invoke transport loading.
- **BlueFrigateCard** remains the integration/presentation coordinator, including
  live recovery scheduling, preview/calendar warming, overlays and downloads.
  Additional extraction of those responsibilities should be guided by regressions,
  rather than mechanically relocating all remaining methods.

## Other reliability changes

- Event navigation is no longer limited to the prior seven days. Forward lookup
  handles newest-first pages and returns to Live only after a successful complete
  search finds no later event. Pre-roll stays inside known recording coverage.
- Camera changes invalidate outstanding playback, timeline and calendar work,
  including A-to-B-to-A transitions. Old preview and media ownership are cleared.
- Calendar date selection and connectivity verification reject outdated results.
- Historical playback participates in decoded-frame monitoring and bounded
  recovery after errors/offline/foreground transitions. Recent unfinalized
  recordings are treated as unknown availability, not a confirmed gap.
- WebRTC startup cancellation clears its timeout/listeners and rejects late
  track/signaling callbacks. Hidden probes remain muted and existing promotion
  verification/fallback behavior is retained.
- Metadata readiness checks reject empty media even if durationchange fires.
  HA URL signing and stream acquisition have bounded waits.

Frigate 0.18 review pagination/filter behavior was checked against its
[release source](https://github.com/blakeblackshear/frigate/blob/v0.18.0/frigate/api/review.py).
The transport recovery review used the [HLS.js API](https://hlsjs.video-dev.org/api-docs/hls.js.hls).

## Final regression findings

The resumed review reproduced and fixed additional defects:

- Canceling a scrub left a reused VOD's health check holding an already-aborted
  signal. Reused transports now receive a fresh verification signal, and HLS
  fatal-error listeners track transport identity rather than obsolete request IDs.
- The three-second nearest-frame allowance also accepted stale media before a
  seek completed. It now applies to target resolution; frame verification checks
  the resolved target. Partial ranges have a short opportunity to load the exact
  position before nearest-frame fallback is attempted.
- Browser ports without frame callbacks can verify a seek through seeked plus
  current decoded data. A moving clock without completed seeking is insufficient.
  Existing Safari overlay/callback handling remains intact.
- Pause changes during slow loading are read at seek time and applied on
  completion. Retired recordings are rechecked after exhausted transport retries;
  only successful metadata confirmation can enter the gap state.
- A control-drawer render could remove the fullscreen class. Fullscreen class
  rendering now follows the presentation state, preserving the same video.
- Recovery probes have explicit attempt ownership, including camera A-to-B-to-A
  changes and background cancellation.

## Validation

Final results: **137 tests across 28 files passed**, **10 browser tests passed**
(five each in Chromium and mobile WebKit), TypeScript checking passed, and the
production build passed (1,037.08 kB, 271.55 kB gzip). No test failures remain.
Existing tests cover seek races, gaps, native-seek simulations, recovery
backoff, muted probes, canceled promotion, previews, gestures and persistent video.
Added tests cover the three reproduced defects and playback operation ownership,
shared-consumer cancellation, retry cleanup and empty-media metadata events.

Browser tests use a generated 12-second H.264 clip with no camera data. They check
actual decoded image differences, paused and rapid seeks, canceled work,
fullscreen/rotation persistence, full-frame pointer-drag previews, slow/out-of-order
HTTP responses and simulated network disconnection/recovery.

The presentation test stubs camera transport while playing actual synthetic video.
Metadata network failures are simulated. VOD window transitions, WebRTC/HLS
fallback, probes and retry policy are covered by deterministic unit/integration
tests; these results do not establish native HLS or ICE behavior on real iPhones.

Windows Playwright WebKit decoded H.264 pixels but exposed no rVFC and zero frame
counters. Its browser fixture uses pixel changes to establish initial test-media
readiness. Production live health checks were not weakened to pass that test.
The earlier VP9 fixture is retained, but the tests use H.264 for portability.
Playwright's [WebKit documentation](https://playwright.dev/docs/browsers) explains
why desktop WebKit is distinct from physical iOS Safari.

Run `pnpm test`, `pnpm exec playwright install chromium webkit`,
`pnpm test:browser`, and `pnpm build`. Recreate the H.264 fixture with
`node browser/make-fixture.mjs /path/to/ffmpeg` (requires libx264).

## Remaining practical limits

### Near-live continuation correction (2026-11-26)

Reproduced failures with short finite playlists, a missing `ended` event, and
forced reloads that were not forwarded to the transport. The requested VOD end
could be later than the playable tail, incorrectly preventing continuation.
Previously queried metadata also needs revisiting as Frigate finalizes segments.

Continuation now checks the actual playback position against contiguous recording
coverage. A stationary finite tail is detected independently of `ended`, with no
rollover for a middle stall or a substantial recording gap. Recent availability
refreshes revisit the final minute every three seconds; older spans are retained.
Forced reloads reach the adapter, and repeated tail replacements are bounded by
a three-second cooldown owned by the current playback request.

Validation: 172 unit tests pass; production TypeScript/build passes. All 14
browser cases pass across Chromium and mobile WebKit (the new two tail cases
were rerun after initializing the synthetic decoder consistently with the other
fixtures). Six changed/new assertions failed before the production patch.
The browser regression checks real synthetic-media duration/time and persistent
element identity, but stubs the replacement transport. It does not prove native
Frigate HLS continuity or fixed 15-second latency on a physical iPhone.
Frigate finalization and decoder handoffs can still introduce brief waits.

### Device and transport acceptance

- Physical iPhone Companion tests are still required for native HLS/HEVC,
  real cellular ICE/fallback recovery, background/foreground transitions and
  repeated rotation while live or historical footage plays.
- Frigate's finite ENDLIST playlists still require source handoffs at VOD window
  boundaries. Verified seeks, serialized rollover and the held-frame overlay
  protect continuity, but do not prove zero decoder interruption on every device.
- This refactor leaves UI-specific downloads, calendar and preview warming in the
  card coordinator. Further splitting is a maintainability option, not evidence
  that another wholesale rewrite would improve playback.

For physical acceptance, test an event several weeks old, rapid repeated drags,
the last 10–30 seconds of recordings, a genuine retention gap, and uninterrupted
playback past a VOD window. Then switch cameras, toggle fullscreen/controls, rotate
repeatedly, disconnect/reconnect cellular or Wi-Fi, and background/foreground the
Companion App. Verify actual video timestamps and decoded images, not just clocks.
