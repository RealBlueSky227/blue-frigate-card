# Entity overlays

Each camera accepts `overlays` entries with `entity`, optional `icon` (default
`mdi:motion-sensor`) and optional `label` (default entity ID).
Badges appear over the video and highlight when the HA entity state is exactly `on`.
They are indicators, not controls.

Without an explicit list, existing `binary_sensor.<base>_visitor` and
`binary_sensor.<base>_person` entities are inferred, where base is the camera entity's
object ID or the configured camera name. Different integration naming requires explicit entries.
Use `overlays: []` to hide them. See the [advanced example](configuration.md).
