import {expect,test} from "@playwright/test";

test("one preview status, configurable group offsets and compact legend preserve the player",async({page})=>{
  await page.goto("/browser/harness.html");
  await page.waitForFunction(()=>Boolean((window as any).testMedia));
  await page.evaluate(async()=>{
    const card=document.createElement("blue-frigate-card") as any;let loads=0;
    card.load=async()=>{loads++;};card.loadTimeline=async()=>"ok";
    card.setConfig({cameras:[{name:"door",streams:{sd:{camera:"sd"},hd:{camera:"hd"}},
      overlays:[{entity:"binary_sensor.person",icon:"mdi:account"}],
      overlay_layout:{quality:{x:18,y:50,background_opacity:.2},fullscreen:{quality:{anchor:"bottom-left",y:80}}}
    }]});
    document.body.append(card);await card.updateComplete;
    card.keyframeUrl="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#40505b"/></svg>');
    card.connectionState("door").phase="connecting";card.requestUpdate();await card.updateComplete;
    (window as any).layoutFixture={card,main:card.shadowRoot.querySelector(".media-video"),loads:()=>loads};
  });
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  await expect(page.locator('[role="status"]')).toHaveText("Connecting · preview image");
  await expect(page.locator(".keyframe-note")).toHaveCount(0);
  await expect(page.locator(".quality-picker")).toHaveCSS("top","50px");
  const button=await page.getByRole("button",{name:"Video quality: SD. Switch to HD",exact:true}).boundingBox();
  expect(button!.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator(".quality-legend")).toHaveText("HD available");
  await page.locator(".fullscreen-enter").click();
  await page.setViewportSize({width:844,height:390});
  await expect(page.locator(".quality-picker")).toHaveCSS("bottom","80px");
  await page.locator(".fullscreen-exit").click();
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator(".quality-picker")).toHaveCSS("top","50px");
  expect(await page.evaluate(()=>{
    const f=(window as any).layoutFixture;return{same:f.main===f.card.shadowRoot.querySelector(".media-video"),loads:f.loads()};
  })).toEqual({same:true,loads:1});
  await page.screenshot({path:`test-results/overlay-${test.info().project.name}.png`,fullPage:true});
  await page.evaluate(()=>{
    const {card}=(window as any).layoutFixture;
    card.keyframeUrl="";card.connectionState("door").phase="healthy";card.requestUpdate();
  });
  await expect(page.locator('[role="status"]')).toHaveCount(0);
});

test("compact control row fits a narrow card with adjacent audio controls and stable media",async({page})=>{
  await page.goto("/browser/harness.html");
  await page.waitForFunction(()=>Boolean((window as any).testMedia));
  await page.evaluate(async()=>{
    const card=document.createElement("blue-frigate-card") as any;let loads=0;
    card.style.width="300px";
    card.load=async()=>{loads++;};card.loadTimeline=async()=>"ok";
    card.setConfig({controls_collapsed:true,cameras:[{name:"door",talk:{stream_name:"talk"},
      streams:{sd:{camera:"sd"},hd:{camera:"hd"}}}]});
    document.body.append(card);await card.updateComplete;
    card.switchQuality=async(quality:string)=>{card.activeQuality=quality;};
    (window as any).compactFixture={card,main:card.shadowRoot.querySelector(".media-video"),talk:card.shadowRoot.querySelector("blue-talk-control"),loads:()=>loads};
  });
  await expect(page.locator(".quality-picker button")).toHaveCount(1);
  await expect(page.locator(".quality-toggle")).toHaveCSS("font-size","16px");
  await expect(page.locator(".quality-toggle")).toHaveCSS("color","rgba(255, 255, 255, 0.65)");
  const geometry=await page.evaluate(()=>{
    const {card}= (window as any).compactFixture,r=card.shadowRoot;
    const rect=(element:Element)=>{const b=element.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width,height:b.height,right:b.right,bottom:b.bottom};};
    const row=r.querySelector(".viewer-controls");
    const buttons=Array.from(row.querySelectorAll(".control-group > *")).map((e:any)=>rect(e.matches(".quality-picker")?e.querySelector("button"):e.matches("blue-talk-control")?e.shadowRoot.querySelector("button"):e));
    return {viewport:rect(r.querySelector(".viewport")),buttons,order:Array.from(row.querySelectorAll(".control-group > *")).map((e:any)=>e.getAttribute("aria-label")||e.tagName.toLowerCase())};
  });
  expect(geometry.order).toEqual(["Enter fullscreen","div","Show controls","Unmute","blue-talk-control"]);
  for(const b of geometry.buttons){
    expect(b.width).toBe(44);expect(b.height).toBe(44);
    expect(b.y).toBeCloseTo(geometry.buttons[0].y,1);
    expect(b.x).toBeGreaterThanOrEqual(geometry.viewport.x);
    expect(b.right).toBeLessThanOrEqual(geometry.viewport.right);
  }
  expect(geometry.viewport.bottom-geometry.buttons[0].bottom).toBeCloseTo(14,1);
  expect(geometry.buttons[0].x-geometry.viewport.x).toBeCloseTo(14,1);
  expect(geometry.viewport.right-geometry.buttons.at(-1)!.right).toBeCloseTo(14,1);
  expect(geometry.buttons[3].x-geometry.buttons[2].right).toBeGreaterThan(6);
  expect(geometry.viewport.width/geometry.viewport.height).toBeCloseTo(4/3,2);
  await page.getByRole("button",{name:"Video quality: SD. Switch to HD",exact:true}).click();
  await expect(page.getByRole("button",{name:"Video quality: HD. Switch to SD",exact:true})).toHaveText("HD");
  await page.getByRole("button",{name:"Video quality: HD. Switch to SD",exact:true}).click();
  await expect(page.locator(".quality-toggle")).toHaveText("SD");
  await page.locator(".fullscreen-enter").click();
  await page.setViewportSize({width:844,height:390});
  await page.locator(".fullscreen-exit").click();
  expect(await page.evaluate(()=>{
    const f=(window as any).compactFixture;return{same:f.main===f.card.shadowRoot.querySelector(".media-video"),talkSame:f.talk===f.card.shadowRoot.querySelector("blue-talk-control"),loads:f.loads()};
  })).toEqual({same:true,talkSame:true,loads:1});
});
