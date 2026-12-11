# Configuration reference

The source contract is [src/types.ts](../src/types.ts). YAML is the complete configuration interface;
the visual editor currently exposes only the optional direct Frigate URL.

## Card options

| Option | Default | Meaning |
| --- | --- | --- |
| `type` | required in Lovelace | `custom:blue-frigate-card` |
| `cameras` | required | Nonempty camera list |
| `frigate_client_id` | `frigate` | Official integration instance ID |
| `frigate_url` | unset | Direct API base URL for development; subject to CORS/authentication |
| `initial_camera` | first camera | Camera name in the list |
| `initial_zoom` | `15` | Minutes: 5, 15, 60, 360 or 1440 |
| `controls_collapsed` | `false` | Initially hide timeline and secondary actions |
| `timeline_collapsed` | `false` | Deprecated alias; controls_collapsed takes precedence |
| `demo` | `false` | Synthetic metadata demonstration; not live validation |

## Camera options

| Option | Default | Meaning |
| --- | --- | --- |
| `name` | required | Exact Frigate camera name |
| `entity` | unset | HA camera entity; needed for HA HLS fallback and startup snapshots |
| `title` | name | Camera selector label |
| `go2rtc_stream` | name | Live go2rtc stream |
| `live_provider` | WebRTC first | `webrtc` or `hls` |
| `live_url` | unset | Explicit live media URL; bypasses automatic HA live-source selection |
| `overlays` | inferred entities | Array described below; use [] to disable |
| `talk` | absent | Optional microphone configuration |

`talk.stream_name` is required when talk is present. `talk.go2rtc_url` is an optional
proxy base such as `/go2rtc`; omission uses the signed HA Frigate proxy.
Each overlay has required `entity`, optional `icon` and optional `label`.

## Multiple cameras, overlays and talk

```yaml
type: custom:blue-frigate-card
frigate_client_id: frigate
initial_camera: example
initial_zoom: 15
controls_collapsed: true
cameras:
  - name: example
    title: Entrance
    entity: camera.example
    go2rtc_stream: example_sub
    live_provider: webrtc
    talk:
      stream_name: example_talk
    overlays:
      - entity: binary_sensor.example_person
        icon: mdi:account
        label: Person
  - name: second_example
    entity: camera.second_example
    go2rtc_stream: second_example_sub
    overlays: []
```

The selector appears only for multiple cameras. Switching in Live stays live;
switching during history keeps the selected UTC time. There is no simultaneous
multi-camera playback within one card. Separate cards can be placed in a dashboard grid.

## Stack cameras

Use Home Assistant's built-in vertical stack to give each camera its own card.
Set `controls_collapsed: true` for a compact view. Open a card's menu to show its timeline.

```yaml
type: vertical-stack
cards:
  - type: custom:blue-frigate-card
    controls_collapsed: true
    cameras:
      - name: sample_porch
        entity: camera.sample_porch
        go2rtc_stream: sample_porch_sub
  - type: custom:blue-frigate-card
    controls_collapsed: true
    cameras:
      - name: sample_driveway
        entity: camera.sample_driveway
        go2rtc_stream: sample_driveway_sub
```
