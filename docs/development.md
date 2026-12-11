# Development

Use Node.js 22.12+ and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm exec playwright install chromium webkit
pnpm test:browser
pnpm build
node scripts/check-docs.mjs
```

`pnpm dev` starts the existing interactive demo, which uses public sample video and synthetic
metadata. It is not a live Frigate acceptance test. Browser regressions use local generated H.264
footage in `browser/fixtures`. Recreate that fixture with
`node browser/make-fixture.mjs /path/to/ffmpeg` using an encoder with libx264.

Documentation screenshots use the real card with a generated camera still and
mocked timeline data. Recreate them with `node scripts/capture-docs.mjs` while Vite
runs on port 4177.

Keep tests deterministic, use controlled clocks/barriers for races, and preserve regressions.
Do not equate desktop WebKit with physical iOS.

![Mobile synthetic capture](images/mobile.png)
