import {describe,expect,it} from "vitest";
import {overlayStyle,validateOverlayLayout} from "../src/ui/overlay-layout";

describe("presentation-only overlay layout",()=>{
  it("uses local insets for embedded cards without duplicating device safe areas",()=>{
    expect(overlayStyle("quality")).toContain("top:38px");
    expect(overlayStyle("quality")).toContain("right:12px");
    expect(overlayStyle("controls")).toContain("bottom:14px");
    expect(overlayStyle("status",undefined,false,true)).toContain("bottom:70px");
  });
  it("merges fullscreen overrides without discarding configured shared offsets",()=>{
    const layout={quality:{anchor:"bottom-left" as const,x:20,y:30,background_opacity:.2},fullscreen:{quality:{y:80}}};
    expect(overlayStyle("quality",layout)).toContain("bottom:30px");
    const style=overlayStyle("quality",layout,true);
    expect(style).toContain("bottom:calc(env(safe-area-inset-bottom, 0px) + 80px)");
    expect(style).toContain("left:calc(env(safe-area-inset-left, 0px) + 20px)");
    expect(style).toContain("/ 0.2)");
    expect(overlayStyle("controls",layout)).toContain("bottom:14px");
  });
  it.each([
    {quality:{anchor:"center"}},{quality:{x:"20px"}},{quality:{y:-1}},
    {quality:{background_opacity:2}},{quality:{x:NaN}},{buttons:{}},{fullscreen:{quality:{left:20}}},
  ])("rejects invalid or arbitrary CSS configuration %j",layout=>{
    expect(()=>validateOverlayLayout(layout as any)).toThrow();
  });
});
