# Release procedure

1. Align the version in `package.json` and the optional preview companion manifest.
2. Run the [development checks](development.md) and commit the rebuilt `dist/blue-frigate-card.js`. HACS uses it when a first prerelease is filtered out during setup.
3. Tag the tested commit. For a beta, mark its GitHub release as a prerelease.
4. Attach `dist/blue-frigate-card.js` as `blue-frigate-card.js`, along with `LICENSE` and `THIRD_PARTY_NOTICES.md`. The standalone JavaScript includes the project and runtime license texts for manual and HACS installations.
5. Check public download links and compare the release asset hash with the tested build. Verify an install through the [manual and HACS procedures](installation.md) when those environments are available.
6. Document physical-device, codec, and mobile-network testing in [compatibility](compatibility.md). Review public sample imagery and release materials for identifying details before publishing.
