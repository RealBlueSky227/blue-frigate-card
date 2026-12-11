# Compatibility and validation

| Area | Evidence / limit |
| --- | --- |
| Frigate | Targets 0.18 API shapes; other releases are not certified |
| Home Assistant | Official Frigate integration required for default paths; minimum supported HA version is not established |
| Chromium | Automated synthetic-media browser regressions |
| WebKit | Desktop Playwright mobile emulation; not physical Safari acceptance |
| Firefox | Informal reports only; no automated project matrix |
| iPhone / Android | Physical talk, rotation, foreground recovery and decoder acceptance pending |
| H.264 | Synthetic browser decoding exercised |
| H.265 | Hardware/browser/packaging dependent; not certified |
| Remote HTTPS | Authenticated route design implemented; cellular ICE and actual network conditions need device tests |

Tests simulate metadata, microphone, ICE and network failures; no production camera is a test dependency.

## Physical-device acceptance

On both iPhone Companion and Android, verify live and historical playback, an old event,
rapid scrubbing, near-live recording rollover and real gaps. Repeat portrait/landscape rotation
and fullscreen transitions while zoomed, muted/unmuted and paused/playing.
Check actual decoded imagery and timestamps, not just a moving UI clock.
Test Wi-Fi/cellular changes, offline recovery, app background/foreground, downloads, screenshots,
microphone permissions, audible talk and prompt microphone teardown.
