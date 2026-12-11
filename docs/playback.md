# Timeline and playback

Drag the horizontal timeline beneath the fixed playhead. Bounded momentum continues after release.
While dragging, decoded keyframes replace the whole displayed frame; coarse preview sampling
keeps requests bounded. Playback commits after the interaction settles.

Blue spans mark recording availability, orange marks detections, red marks alerts, and
unavailable intervals remain uncolored. Event shading shows duration; thumbnails depend on
available review media. Small recording metadata seams may be joined, but substantial gaps
are not silently crossed. A metadata error is not evidence of missing footage.

Choose 5m, 15m, 1h, 6h or 24h. Calendar dates are selectable only when metadata confirms
recordings. Times display in the browser's local timezone; internal timestamps use UTC.
Future seeks and positions within three seconds of now return to Live.

Previous/next navigate review events with up to five seconds of available pre-roll.
Next returns to Live after a complete search confirms there are no later events.
The 15-second buttons move through time independently of events.

Pinch to zoom about 1–4×, drag to pan while zoomed, and double-tap to zoom/reset.
Custom fullscreen keeps the existing video node; landscape timeline controls overlay the video.
The menu collapses timeline, playback controls and secondary actions.

## Save media

Download offers the last ten minutes, validated local date/time inputs, or two draggable
timeline range markers with previews. Clips download to the device through authenticated
recording media paths; they do not require visiting Frigate's exports page.
Progress can be estimated when an exact response size is unavailable.

Photo captures the displayed video frame; a server/clip fallback handles browser capture
restrictions. Device sharing may be offered by the browser. Frigate export helpers exist
internally, but there is no separate export-job management UI.
