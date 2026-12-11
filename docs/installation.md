# Installation

## Manual installation

1. Download `blue-frigate-card.js` from the [public beta release](https://github.com/RealBlueSky227/blue-frigate-card/releases/tag/v0.1.0-beta.1).
2. Copy it into Home Assistant's `/config/www/`.
3. Under **Settings → Dashboards → Resources**, add `/local/blue-frigate-card.js?v=0.1.0-beta.1` as a **JavaScript module**.
4. Reload the dashboard and add the [example card configuration](../README.md#start-with-one-camera).

On upgrades, replace the file and update the resource's version query to clear browser caches. Keep the previous bundle for rollback.

## HACS custom repository

1. Open **HACS → ⋮ → Custom repositories**.
2. Add `https://github.com/RealBlueSky227/blue-frigate-card` as a **Dashboard** repository.
3. Open Blue Frigate Card and select `v0.1.0-beta.1` in the version selector. If your HACS version hides betas, enable the repository's prerelease option or select **Need a different version?** in the download dialog.
4. Reload the dashboard, then add the card configuration. Use a single resource registration if migrating from a manual install.

Blue Frigate Card is distributed through this custom repository. For issues finding the prerelease, use the manual download above.

## Build from source

With Node.js 22.12 or newer and pnpm, run `pnpm install --frozen-lockfile` and `pnpm build`. Use `dist/blue-frigate-card.js` in the manual installation steps.

## Optional recording-preview companion

Copy `home-assistant/custom_components/blue_frigate_preview` from the matching release source into `/config/custom_components/`. Add the following to Home Assistant configuration and restart.

```yaml
blue_frigate_preview:
```

The optional companion uses the existing Frigate connection to return authenticated timestamped JPEGs. The card can also extract stills from short recordings if the companion route is unavailable. The companion uses Frigate integration internals, so verify scrubbing after integration upgrades.

Use the authenticated Home Assistant route over HTTPS for remote viewing.
