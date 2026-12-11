# Optional SD/HD streams

Enable SD/HD sources with a `streams` mapping on a logical camera.

Configure two sources under one logical camera. The card displays one **quality button** showing SD or HD, including when the timeline menu is collapsed. Existing camera
configurations show no quality buttons and retain their current behavior.

```yaml
type: custom:blue-frigate-card
frigate_client_id: frigate
controls_collapsed: true
cameras:
  - name: doorbell
    title: Doorbell
    entity: camera.doorbell
    default_quality: sd
    review_camera: doorbell_sd
    streams:
      sd:
        camera: doorbell_sd
        entity: camera.doorbell_sd
        go2rtc_stream: doorbell_sub
        live_provider: webrtc
      hd:
        camera: doorbell_hd
        entity: camera.doorbell_hd
        go2rtc_stream: doorbell_main
        live_provider: webrtc
    talk:
      stream_name: doorbell_talk
      go2rtc_url: /go2rtc
    overlays:
      - entity: binary_sensor.doorbell_visitor
        icon: mdi:bell
        label: Visitor
      - entity: binary_sensor.doorbell_person
        icon: mdi:account
        label: Person
```

Replace the example names with your own:

| Option | Meaning |
| --- | --- |
| `name` | Stable logical camera identity, shared by the timeline, talk and overlays. |
| `default_quality` | `sd` or `hd`; omitted means **SD**. Applied when the card starts or a different logical camera is selected. |
| `streams.sd.camera`, `streams.hd.camera` | Frigate camera names used for recordings. Both mappings are required. These are not HA entity IDs. |
| `streams.*.entity` | HA camera entity for that quality's authenticated HLS fallback and startup image. |
| `streams.*.go2rtc_stream` | Live go2rtc stream name; defaults to the mapped Frigate camera name. |
| `streams.*.live_provider` | `webrtc` or `hls`, as for existing cameras. |
| `streams.*.live_url` | Optional existing compatible stream URL. Per-source mappings deliberately do not inherit the logical camera's live URL/entity. |
| `review_camera` | One canonical Frigate review source. Defaults to `streams.sd.camera`. Use the source that performs your detections. |

The card does not create cameras or configure Frigate recording/retention. SD and
HD may have different retention periods. Mapping both qualities to the same
Frigate camera shares one recording archive; it does not create lower-resolution
recordings from an HD archive.

## Switching and playback

Press the quality button to switch between SD and HD. The old feed remains visible while an always-muted candidate
connects and verifies decoded video. The candidate covers the persistent main
player during its source change, then is closed after main-player verification.
There is no steady-state second video connection and no competing candidate
audio. A failed candidate leaves the old feed in place; a failed main promotion
attempts to restore the previous source while the candidate remains visible.

Switches preserve the logical camera, historical UTC position, mute preference,
paused state, zoom/pan and fullscreen. Quality is independent of the microphone
session, so changing it does not stop talk. Changing logical cameras, leaving
Live, hiding the app, or disconnecting still stops the microphone as before.

If the preferred quality has no recording at a selected time but the other
quality does, the card uses that source and identifies it in the quality control.
It does not jump across a real gap. Metadata failure is not treated as confirmed
absence. The selected preference is used again on subsequent historical seeks;
quality does not oscillate between streams while a working window is playing.

## One timeline

Blue coverage represents the union of both recording archives. A thin cyan line
marks HD recording availability. Events and thumbnails come only from
`review_camera`; the card does not heuristically merge potentially different
detections from two cameras. Set that option to your detection camera to avoid
missing its events.

The calendar includes dates from either archive. Full-frame scrub previews prefer
SD for speed and use HD where cached availability shows that only HD exists.
Downloads use the active quality when it covers the entire requested range, or
the alternative if it does. A range requiring concatenation of different
qualities is rejected with instructions to choose a shorter range; the card
does not transcode or create a second NVR.

## Overlay appearance and positioning

The single quality toggle sits in the bottom row: fullscreen, SD/HD and menu on the left; speaker and optional microphone
on the right. It shows the active quality and switches to the other
quality on tap. All controls have matching translucent backgrounds and 44-pixel
touch targets. The top of the image stays clear for camera timestamps. Connection and
preview information share one status badge; it clears when verified video starts.
The timeline uses a small swatch labeled **HD available** beside its scales.

Each camera may configure `overlay_layout` groups: `quality`, `detections`,
`controls` (the bottom button row), and `status`. Setting `quality` explicitly
places the quality button separately, preserving existing custom positions.
Omit `quality` to keep it in the bottom row. Each accepts
`anchor` (`top-left`, `top-right`, `bottom-left`, `bottom-right`),
`x`/`y` pixel insets (0–500), and `background_opacity` (0–1).
Insets are measured inward from the selected edges. Device safe-area insets
are added only in fullscreen; embedded cards use their local insets. Fullscreen overrides inherit unspecified values from the regular group.
Positioning changes presentation only, never the player session. Keep groups
clear of one another and of your camera's burned-in timestamp.

```yaml
type: custom:blue-frigate-card
cameras:
  - name: doorbell
    streams:
      sd:
        camera: doorbell
        entity: camera.doorbell
        go2rtc_stream: doorbell_sub
      hd:
        camera: doorbell_hd
        entity: camera.doorbell_hd
        go2rtc_stream: doorbell_hd
    overlay_layout:
      quality:
        anchor: top-right
        x: 12
        y: 48
        background_opacity: 0.25
      detections:
        anchor: top-left
        x: 12
        y: 12
      controls:
        anchor: bottom-right
        x: 14
        y: 14
        background_opacity: 0.35
      status:
        anchor: bottom-left
        x: 12
        y: 70
      fullscreen:
        quality:
          y: 40
        detections:
          y: 68
```

## Validation and remaining device checks

Automated tests use controlled metadata, simulated microphone state and generated
H.264 video. Browser tests exercise candidate delay, moving old video, persistent
element identity, fullscreen/rotation, and talk-state preservation in Chromium
and mobile WebKit. They do not connect to production cameras or microphones.

Before using on a physical phone, test your actual SD/HD codecs and routes over
Wi-Fi and cellular. Switch repeatedly during talk, pause and switch historical
recordings, test dates retained by only one source, rotate during startup, and
background/foreground during a switch. Confirm one audio source, a preserved
microphone session during quality changes, and no leftover candidate connections.
Native iOS HLS decoder handoffs and physical talk have not been validated by
these simulated browser tests.
