import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  testMatch: "**/*.spec.ts",
  timeout: 30_000,
  workers: 2,
  use: { baseURL: "http://127.0.0.1:4177", trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"], browserName: "webkit" } },
  ],
  webServer: {
    command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4177 --strictPort",
    url: "http://127.0.0.1:4177/browser/harness.html",
    reuseExistingServer: false,
  },
});
