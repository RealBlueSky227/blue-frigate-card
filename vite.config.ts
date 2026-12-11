import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// HACS and manual installs may distribute the JavaScript file by itself.
const licenseBanner = "/*!\n" + [
  "LICENSE",
  "docs/licenses/lit.txt",
  "docs/licenses/hls.js.txt",
  "docs/licenses/apache-2.0.txt",
].map(path => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n").trim().replaceAll("*/", "* /")).join("\n\n") + "\n*/";

export default defineConfig({
  plugins: [{
    name: "standalone-license-notices",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const card = bundle["blue-frigate-card.js"];
      if (card?.type === "chunk") card.code = licenseBanner + card.code;
    },
  }],
  build: {
    lib: { entry: "src/index.ts", formats: ["es"], fileName: () => "blue-frigate-card.js" },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  test: { include: ["tests/**/*.test.ts"], environment: "jsdom", coverage: { reporter: ["text", "html"] } },
});
