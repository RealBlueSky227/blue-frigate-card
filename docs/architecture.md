# Architecture

PlaybackController owns camera, mode, UTC time and explicit operation phases.
HistorySession owns finite VOD windows, retries and seek verification.
SourceAdapter owns transports and frame-health monitoring. MetadataRepository validates,
shares and bounds metadata requests; a malformed response never becomes confirmed empty footage.

The card coordinates these modules. Timeline rendering uses buffered geometry and UTC spans;
gesture and fullscreen controllers change presentation without remounting the persistent video.
Cancelable ownership rejects obsolete camera, seek and recovery responses.
Foreground seeks take precedence over warming. Finite VOD rollover may need transport replacement.

TalkSession owns a separate sendonly microphone connection and bounded lifetime.
It never adds microphone tracks to the persistent video transport. Preview caching, downloads
and calendar warming retain bounded work and teardown paths.

## Maintenance invariants

- One persistent main video; layout changes must not initialize transports.
- One authoritative UTC position; update it from verified playback.
- Failures and gaps are separate states.
- Every timer, listener, candidate connection and microphone track has an owner and cleanup path.
- Recovery candidates are muted; promote only after decoded frames reach the main element.
- No test uses production camera audio or credentials.

See [development](development.md) and the [regression review](../RELIABILITY_REVIEW.md).
