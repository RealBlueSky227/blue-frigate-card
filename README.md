# Blue Frigate Card

**A Ring-inspired camera timeline for Home Assistant and Frigate.** Watch live, drag back through your recordings, and see what happened without leaving your dashboard.

[![Public beta](https://img.shields.io/badge/release-v0.1.0--beta.1-blue)](https://github.com/RealBlueSky227/blue-frigate-card/releases/tag/v0.1.0-beta.1)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![Blue Frigate Card showing the recording timeline and playback controls](docs/images/overview.png)

*Actual card interface with an AI-generated fictional camera scene and sample timeline data.*

- **Find the moment.** Drag under a fixed playhead with full-frame scrubbing previews, event markers, thumbnails, and a calendar that highlights dates with footage.
- **Go from live to history in one card.** Use live WebRTC with HLS fallback, then jump to a recording or step through nearby events.
- **Look closer.** Pinch to zoom, pan, or go fullscreen. Optional SD and HD sources share a single timeline.
- **Act from the dashboard.** Capture a still, download a selected clip, or use optional push-to-talk with a compatible camera.

## Install the beta

Download `blue-frigate-card.js` from the [first public beta](https://github.com/RealBlueSky227/blue-frigate-card/releases/tag/v0.1.0-beta.1). Copy it to `/config/www/` and register `/local/blue-frigate-card.js?v=0.1.0-beta.1` as a JavaScript module in Home Assistant's dashboard resources.

You can also add this repository to HACS as a custom **Dashboard** repository and select the prerelease. See [installation](docs/installation.md) for both methods and the optional preview companion.

## Start with one camera

Use Frigate 0.18 and the Home Assistant Frigate integration. Replace the example names with your Frigate camera, Home Assistant entity, and go2rtc stream.

```yaml
type: custom:blue-frigate-card
cameras:
  - name: example
    entity: camera.example
    go2rtc_stream: example_sub
```

- [Configuration](docs/configuration.md) · [SD/HD sources](docs/multi-stream.md) · [Overlays](docs/overlays.md)
- [Playback and downloads](docs/playback.md) · [Two-way audio](docs/talk.md) · [Troubleshooting](docs/troubleshooting.md)
- [Compatibility](docs/compatibility.md) · [Architecture](docs/architecture.md) · [Development](docs/development.md)

## Stack cameras on a dashboard

Give each camera its own card in a Home Assistant vertical stack. Start with compact controls and open the timeline only on the camera you want to review. [Copy the dashboard YAML](docs/configuration.md#stack-cameras).

<img src="docs/images/stacked.png" width="370" alt="Two compact Blue Frigate Cards stacked vertically with generated front porch and driveway feeds">

## Beta feedback

Frigate 0.18 is the tested API target. H.265 depends on the device and browser. Real-world mobile playback, two-way audio, and recovery across networks are still being evaluated. Include your device, browser, Frigate version, and sanitized diagnostics when [reporting a bug](https://github.com/RealBlueSky227/blue-frigate-card/issues). See [security reporting](SECURITY.md) for vulnerabilities.

Blue Frigate Card is an independent project. Ring is referenced to describe the timeline interaction.

**Primary maintainer** [RealBlueSky227](https://github.com/RealBlueSky227), with development assistance from OpenAI Codex. Distributed under the [MIT License](LICENSE) with [third-party notices](THIRD_PARTY_NOTICES.md).
