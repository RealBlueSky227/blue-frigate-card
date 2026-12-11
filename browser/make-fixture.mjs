// Synthetic changing video, generated locally without camera data or network.
// Usage: node browser/make-fixture.mjs /path/to/ffmpeg
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const browser = await chromium.launch();
const page = await browser.newPage();
const frames = await page.evaluate(() => {
  const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 120;
  const context = canvas.getContext("2d");
  return Array.from({length:120}, (_, frame) => {
    context.fillStyle = `hsl(${frame * 3},70%,35%)`; context.fillRect(0,0,160,120);
    context.fillStyle = "white"; context.font = "32px sans-serif"; context.fillText((frame / 10).toFixed(1),30,65);
    return canvas.toDataURL("image/jpeg", .8).split(",")[1];
  });
});
await browser.close();
mkdirSync(new URL("fixtures/", import.meta.url), { recursive: true });
const result = spawnSync(process.argv[2] || "ffmpeg", ["-hide_banner","-f","image2pipe","-framerate","10","-c:v","mjpeg","-i","pipe:0","-c:v","libx264","-pix_fmt","yuv420p","-profile:v","baseline","-g","10","-movflags","+faststart","-y",fileURLToPath(new URL("fixtures/clock.mp4",import.meta.url))], {
  input:Buffer.concat(frames.map(frame => Buffer.from(frame,"base64"))),stdio:["pipe","inherit","inherit"],
});
process.exit(result.status ?? 1);
