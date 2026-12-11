import {expect,test} from "@playwright/test";

test("SD/HD handoff keeps moving old video, talk and fullscreen until new frames arrive",async({page})=>{
  await page.goto("/browser/harness.html");
  await page.waitForFunction(()=>Boolean((window as any).testMedia));
  await page.evaluate(async()=>{
    const card=document.createElement("blue-frigate-card") as any;
    card.load=async()=>undefined;card.loadTimeline=async()=>"ok";
    card.setConfig({controls_collapsed:true,cameras:[{name:"door",talk:{stream_name:"talk"},streams:{
      sd:{camera:"door_sd",live_url:"fixture-sd"},hd:{camera:"door_hd",live_url:"fixture-hd"},
    }}]});
    document.body.append(card);await card.updateComplete;
    const main=card.shadowRoot.querySelector(".media-video") as HTMLVideoElement;
    main.src="/browser/fixtures/clock.mp4";main.muted=true;main.loop=true;
    const frame=(window as any).fixtureFrame(main);
    await main.play();await frame;main.dataset.mode="live";
    const talk=card.shadowRoot.querySelector("blue-talk-control");
    await talk.updateComplete;
    // Simulate microphone state, without accessing physical microphone hardware.
    talk.session.setStatus("talking","Microphone on");await talk.updateComplete;
    card.transform.value={scale:2,x:10,y:10};card.transform.apply();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>release=resolve);
    let opens=0;
    card.openQuality=async(_source:unknown,video:HTMLVideoElement,quality:string,_mode:string,_time:number,signal:AbortSignal)=>{
      opens++;
      if(video!==main)await gate;
      if(signal.aborted)throw new DOMException("Aborted","AbortError");
      video.src="/browser/fixtures/clock.mp4?quality="+quality;video.loop=false;
      await (window as any).testMedia.waitForMediaReady(video,signal);
      const decoded=(window as any).fixtureFrame(video);
      await video.play();await decoded;
      await (window as any).testMedia.verifiedSeek(video,quality==="hd"?7:2,signal,8000,true);
    };
    (window as any).qualityFixture={card,main,talk,release,opens:()=>opens};
  });
  await page.getByRole("button",{name:"Video quality: SD. Switch to HD",exact:true}).click();
  await expect(page.locator(".quality-candidate")).toHaveCSS("opacity","0.001");
  const time=await page.evaluate(()=>(window as any).qualityFixture.main.currentTime);
  await expect.poll(()=>page.evaluate(()=>(window as any).qualityFixture.main.currentTime)).toBeGreaterThan(time+.2);
  await page.locator(".fullscreen-enter").click();
  await page.setViewportSize({width:844,height:390});
  await page.evaluate(()=>window.dispatchEvent(new Event("orientationchange")));
  expect(await page.evaluate(()=>(window as any).qualityFixture.opens())).toBe(1);
  await page.evaluate(()=>(window as any).qualityFixture.release());
  await expect(page.getByRole("button",{name:"Video quality: HD. Switch to SD",exact:true})).toHaveText("HD",{timeout:15000});
  await expect(page.locator(".quality-candidate")).toHaveCount(0);
  expect(await page.evaluate(()=>{
    const {card,main,talk,opens}=(window as any).qualityFixture;
    return {same:main===card.shadowRoot.querySelector(".media-video"),talkSame:talk===card.shadowRoot.querySelector("blue-talk-control"),
      talking:talk.session.active,quality:card.activeQuality,logical:card.camera,scale:card.transform.value.scale,opens:opens(),time:main.currentTime};
  })).toMatchObject({same:true,talkSame:true,talking:true,quality:"hd",logical:"door",scale:2,opens:2,time:expect.any(Number)});
  await expect(page.locator(".fullscreen-exit")).toBeVisible();
  await page.locator(".fullscreen-exit").click();
});

test("one timeline marks HD availability without duplicating review events",async({page})=>{
  await page.goto("/browser/harness.html");
  await page.waitForFunction(()=>Boolean((window as any).testMedia));
  await page.evaluate(async()=>{
    const card=document.createElement("blue-frigate-card") as any,now=Date.now()/1000;
    card.load=async()=>undefined;
    card.setConfig({cameras:[{name:"door",streams:{sd:{camera:"sd"},hd:{camera:"hd"}}}]});
    card.hass={callApi:async()=>undefined,callWS:async(message:any)=>{
      if(message.type==="frigate/recordings/get")return [{start_time:now-400,end_time:message.camera==="sd"?now-20:now-100}];
      if(message.type==="frigate/reviews/get")return [{id:"one-person",camera:"sd",start_time:now-180,end_time:now-160,severity:"alert"}];
      throw new Error("Unexpected API");
    }};
    document.body.append(card);await card.updateComplete;
  });
  await expect(page.locator("blue-timeline .span.alert")).toHaveCount(1);
  await expect(page.locator("blue-timeline .hd-coverage")).toHaveCount(1);
  await expect(page.locator(".quality-legend")).toContainText("HD available");
});

test("paused historical quality switching retains the selected UTC position",async({page})=>{
  await page.goto("/browser/harness.html");
  await page.waitForFunction(()=>Boolean((window as any).testMedia));
  await page.evaluate(async()=>{
    const card=document.createElement("blue-frigate-card") as any,target=Date.now()/1000-300;
    card.load=async()=>undefined;card.loadTimeline=async()=>"ok";
    card.setConfig({cameras:[{name:"door",streams:{sd:{camera:"sd"},hd:{camera:"hd"}}}]});
    document.body.append(card);await card.updateComplete;
    const main=card.shadowRoot.querySelector(".media-video") as HTMLVideoElement;
    main.src="/browser/fixtures/clock.mp4";main.muted=true;
    const frame=(window as any).fixtureFrame(main);await main.play();await frame;main.pause();
    card.mode="history";card.timestamp=target;card.paused=true;
    main.dataset.mode="history";main.dataset.start=String(target-main.currentTime);
    card.qualityRecordings=async()=>({
      sd:[{start_time:target-30,end_time:target+30}],hd:[{start_time:target-30,end_time:target+30}],
    });
    card.openQuality=async(_source:unknown,video:HTMLVideoElement,_quality:string,_mode:string,time:number,signal:AbortSignal)=>{
      video.src="/browser/fixtures/clock.mp4";
      await (window as any).testMedia.waitForMediaReady(video,signal);
      const decoded=(window as any).fixtureFrame(video);await video.play();await decoded;video.pause();
      await (window as any).testMedia.verifiedSeek(video,2,signal,8000,false);
      return {window:{start:time-2,end:time+10,url:"fixture"},timestamp:time};
    };
    (window as any).pausedQuality={card,main,target};
  });
  await page.getByRole("button",{name:"Video quality: SD. Switch to HD",exact:true}).click();
  await expect(page.getByRole("button",{name:"Video quality: HD. Switch to SD",exact:true})).toHaveText("HD",{timeout:15000});
  await expect(page.locator(".quality-candidate")).toHaveCount(0);
  expect(await page.evaluate(()=>{
    const {card,main,target}=(window as any).pausedQuality;
    return {same:main===card.shadowRoot.querySelector(".media-video"),paused:main.paused,time:card.timestamp===target,mode:card.mode};
  })).toEqual({same:true,paused:true,time:true,mode:"history"});
});
