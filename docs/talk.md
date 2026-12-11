# Two-way audio

Talk is an optional feature on main, pending physical-device acceptance.
Add `talk: {stream_name: example_talk}` under a camera; see [configuration](configuration.md).

Tap the microphone to connect; tap again to stop. The control stays accessible with collapsed
controls and in fullscreen. Starting talk unmutes camera audio. It stays unmuted
after talk ends, and you can mute it any time with the video mute button.
A two-minute limit ends the session. Camera changes, history mode, background/pagehide,
offline events and removal stop microphone tracks. Network recovery never restarts the microphone.

Use HTTPS and grant microphone permission. The camera and go2rtc must support a working
backchannel. Prefer a dedicated talk stream separate from continuous recording/live streams;
some doorbells retain talk state when a backchannel is kept open.

The default route is a short-lived signed HA Frigate WebSocket. Set
`go2rtc_url: /go2rtc` inside `talk` only when that existing reverse proxy is configured.
No passwords or API keys belong in YAML. The card does not create or secure a proxy.

The sendonly microphone session is independent of video playback and retains the established
talk-button-card connection approach. Only one integrated talk session runs per page.
See More → Diagnostics for failures. Check real audibility, stop behavior, chime operation,
permissions and cellular connectivity on physical hardware before relying on talk.

## Playback loudness

The mic still unmutes playback when pressed. It does not change media volume;
only the microphone track is sent to the camera, and temporary video candidates
remain muted. Live WebRTC and recorded HLS can use different browser audio paths.
On iOS, starting microphone capture can also change system audio routing/volume
([WebKit issue 218012](https://bugs.webkit.org/show_bug.cgi?id=218012)).
Equal encoded audio levels do not guarantee equal physical speaker output across
these modes. No automatic gain compensation or global audio-session override is
applied. Compare live, history, mic-on and mic-off on the actual iPhone before
attributing a loudness change to the camera or changing its gain.
