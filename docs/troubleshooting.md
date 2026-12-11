# Troubleshooting

| Symptom | Check |
| --- | --- |
| Custom element not found | Module resource URL, downloaded bundle and browser cache; avoid duplicate resources |
| Live works but recordings fail | Frigate camera name, integration instance ID, retained recordings and signed proxy access |
| Timeline metadata unavailable | HA/Frigate connection and permissions; do not interpret this as a recording gap |
| Black or unsupported video | Test H.264; H.265 depends on the browser and source packaging |
| Static preview | A startup snapshot is labeled as a preview, not a healthy live stream |
| Slow scrub previews | Install the optional JPEG companion; cellular latency and missing media can require fallback |
| Microphone absent | Add talk configuration for that camera |
| Microphone cannot connect | HTTPS, permission, dedicated go2rtc stream, backchannel support and proxy routing |
| Calendar empty | Recording summary availability, retention and browser timezone |
| Download fails | Valid range, recording retention, response permissions and device storage |

Live failures trigger bounded recovery; Retry now remains available with controls collapsed.
Historical requests retry recoverable errors. More → Diagnostics provides provider and seek-stage
details. Include requested/resolved time, ranges, stage and browser version in a bug report,
but remove signed URLs, tokens, camera names and private footage.

Reload after replacing the module and changing its resource version. A physical iOS problem
may not reproduce in desktop WebKit; include Companion/browser and operating-system versions.
