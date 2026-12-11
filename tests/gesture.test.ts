import { describe, expect, it } from "vitest";
import { TransformController } from "../src/gestures/transform-controller";

describe("video gestures",()=>{
  it("resets zoom and pan without replacing the target",()=>{const host=document.createElement("div"),target=document.createElement("video");Object.defineProperties(host,{clientWidth:{value:300},clientHeight:{value:200}});host.append(target);const controller=new TransformController(host,target);controller.value={scale:3,x:40,y:20};controller.reset();expect(controller.value).toEqual({scale:1,x:0,y:0});expect(host.firstElementChild).toBe(target);expect(host.style.touchAction).toBe("none");controller.destroy()});
});
