import { describe, expect, it } from "vitest";
import { FullscreenController } from "../src/fullscreen/fullscreen-controller";

describe("custom fullscreen",()=>{
  it("toggles layout in place without moving or replacing the media element",()=>{const shell=document.createElement("div"),video=document.createElement("video");shell.append(video);const controller=new FullscreenController(shell);controller.enter();expect(shell.classList.contains("custom-fullscreen")).toBe(true);expect(shell.firstElementChild).toBe(video);controller.exit();expect(shell.classList.contains("custom-fullscreen")).toBe(false);expect(shell.firstElementChild).toBe(video);controller.destroy()});
});
