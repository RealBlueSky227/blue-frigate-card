import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/browser/harness.html");
  await page.waitForFunction(() => Boolean((window as any).testMedia));
});

test("shows indeterminate buffering until bytes are measurable and hides it on playback", async ({ page }) => {
  await page.evaluate(async () => {
    const card = document.createElement("blue-frigate-card") as any;
    card.load = async () => undefined;
    card.loadTimeline = async () => "ok";
    card.setConfig({cameras: [{name: "fixture"}], controls_collapsed: true});
    document.body.append(card);
    await card.updateComplete;
    card.mode = "history";
    card.busy = true;
  });
  const bar = page.getByRole("progressbar", {name: "Footage buffering"});
  await expect(bar).toBeVisible();
  await expect(bar).not.toHaveAttribute("value");
  await page.evaluate(() => (document.querySelector("blue-frigate-card") as any).startupBufferPercent = 25);
  await expect(bar).toHaveAttribute("value", "25");
  await expect(page.locator(".buffer-status")).toContainText("25%");
  await page.evaluate(() => (document.querySelector("blue-frigate-card") as any).busy = false);
  await expect(bar).toHaveCount(0);
});

test("finite recording tail recovers without an ended event on the same video", async ({ page }) => {
  await page.evaluate(async () => {
    const card = document.createElement("blue-frigate-card") as any;
    card.load = async () => undefined; card.loadTimeline = async () => "ok";
    card.setConfig({ cameras: [{name:"fixture"}] });
    document.body.append(card); await card.updateComplete;
    const video = card.shadowRoot.querySelector("video") as HTMLVideoElement;
    video.src = "/browser/fixtures/clock.mp4"; video.muted = true;
    await (window as any).testMedia.waitForMediaReady(video);
    const frame = (window as any).fixtureFrame(video);
    await video.play(); await frame; video.pause();
    await (window as any).testMedia.verifiedSeek(video, video.duration-.2, undefined, 8000, false);
    const now=Date.now()/1000, target=now-15;
    card.mode="history"; card.paused=false; card.timestamp=target;
    video.dataset.mode="history"; video.dataset.start=String(target-video.currentTime);
    card.historyWindow={start:target-video.currentTime,end:now-3,url:"fixture"};
    card.timelineReliable=true;card.spans=[{kind:"recording",start:now-60,end:now-5}];
    card.prepareHistoryHandoffFrame=async()=>undefined;
    let loads=0;
    card.load=async(seek:boolean,force:boolean)=>{
      if(seek&&force)loads++;
      // Stop this simulated handoff at the transport boundary.
      video.dataset.mode="loading-history";
    };
    (window as any).tailFixture={card,video,loads:()=>loads};
  });
  await expect.poll(()=>page.evaluate(()=>(window as any).tailFixture.loads()),{timeout:6000}).toBe(1);
  expect(await page.evaluate(()=>{
    const f=(window as any).tailFixture;
    return {same:f.video===f.card.shadowRoot.querySelector("video"),ended:f.video.ended};
  })).toEqual({same:true,ended:false});
});

test("talk can cancel delayed microphone access without replacing the fullscreen video", async ({ page }) => {
  await page.evaluate(async () => {
    // No real microphone or camera is used.
    let resolveMic: (value: unknown) => void = () => undefined, stopped = 0, loads = 0;
    // Windows WebKit has no mediaDevices; provide the entire simulated surface.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true, value: { getUserMedia: () => new Promise(resolve => { resolveMic = resolve; }) },
    });
    const card = document.createElement("blue-frigate-card") as any;
    card.load = async () => { loads++; }; card.loadTimeline = async () => "ok";
    card.setConfig({ controls_collapsed: true, cameras: [{ name: "fixture", talk: {stream_name:"fixture_talk",go2rtc_url:"/go2rtc"} }] });
    document.body.append(card); await card.updateComplete;
    (window as any).talkFixture = {
      card, video: card.shadowRoot.querySelector("video"), loads: () => loads, stopped: () => stopped,
      resolve: () => resolveMic({getTracks:()=>[{stop:()=>stopped++}]}),
    };
  });
  const talk = page.locator("blue-talk-control button");
  await talk.click();
  await expect(talk).toHaveAttribute("aria-label","Stop talking");
  await expect(page.locator("blue-talk-control .note")).toHaveText("Allow microphone access…");
  await page.locator(".fullscreen-enter").click();
  await page.setViewportSize({width:844,height:390});
  await expect(talk).toBeVisible();
  await talk.click();
  await page.evaluate(() => (window as any).talkFixture.resolve());
  await expect.poll(() => page.evaluate(() => (window as any).talkFixture.stopped())).toBe(1);
  await expect(talk).toHaveAttribute("aria-pressed","false");
  await page.locator(".fullscreen-exit").click();
  expect(await page.evaluate(() => {
    const f=(window as any).talkFixture;
    return {same:f.video===f.card.shadowRoot.querySelector("video"),loads:f.loads()};
  })).toEqual({same:true,loads:1});
});


test("slow out-of-order metadata and network loss preserve the latest request", async ({ page }) => {
  let disconnected = false;
  await page.route("**/mock/api/a/recordings?**", async route => {
    if(disconnected) { await route.abort("internetdisconnected"); return; }
    const after=Number(new URL(route.request().url()).searchParams.get("after"));
    if(after===100)await new Promise(resolve=>setTimeout(resolve,350));
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify([{start_time:after,end_time:after+100}])});
  });
  expect(await page.evaluate(async () => {
    const {MetadataRepository,FrigateApi,PlaybackController}=(window as any).testRequests;
    const repository=new MetadataRepository(new FrigateApi("/mock")), playback=new PlaybackController("a",100);
    (window as any).networkFixture={repository,playback};
    const old=playback.begin("resolving");
    const first=repository.recordings("a",100,200,old.signal).catch((e:Error)=>e.name);
    playback.setTimestamp(250);const latest=playback.begin("resolving");
    const rows=await repository.recordings("a",200,300,latest.signal);
    playback.transition(latest,"playing");
    return {old:await first,time:playback.snapshot.timestamp,recording:rows[0].start_time};
  })).toEqual({old:"AbortError",time:250,recording:200});
  disconnected=true;
  expect(await page.evaluate(async () => {
    try{await (window as any).networkFixture.repository.recordings("a",300,400);return "gap";}
    catch{return "unknown";}
  })).toBe("unknown");
  disconnected=false;
  expect(await page.evaluate(async () => (await (window as any).networkFixture.repository.recordings("a",300,400))[0].start_time)).toBe(300);
});

test("repeated paused seeks produce distinct decoded frames", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { verifiedSeek, waitForMediaReady, waitForFrameAdvance } = (window as any).testMedia;
    const video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.src = "/browser/fixtures/clock.mp4";
    document.body.append(video);
    await waitForMediaReady(video);
    const firstFrame = (window as any).fixtureFrame(video);
    await video.play(); await firstFrame; video.pause();
    const positions = [], colors = [];
    const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 120;
    for (const target of [1, 8, 4, 4, 11.9, 2]) {
      positions.push(await verifiedSeek(video, target, undefined, 8_000, false));
      canvas.getContext("2d")!.drawImage(video, 0, 0);
      colors.push([...canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data]);
    }
    return { positions, colors, paused: video.paused };
  });
  result.positions.forEach((position, index) => expect(position).toBeCloseTo([1,8,4,4,11.9,2][index], 0));
  expect(result.colors[0]).not.toEqual(result.colors[1]);
  expect(result.colors[1]).not.toEqual(result.colors[2]);
  expect(result.paused).toBe(true);
});

test("rapid seeks cancel obsolete decoding and keep the latest frame", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { verifiedSeek, waitForMediaReady } = (window as any).testMedia;
    const video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.src = "/browser/fixtures/clock.mp4";
    document.body.append(video); await waitForMediaReady(video);
    const controller = new AbortController();
    const obsolete = verifiedSeek(video, 9, controller.signal).catch((error: Error) => error.name);
    controller.abort();
    const actual = await verifiedSeek(video, 3, undefined, 8_000, true);
    video.pause();
    return { obsolete: await obsolete, actual };
  });
  expect(result.obsolete).toBe("AbortError");
  expect(result.actual).toBeCloseTo(3, 0);
});

test("fullscreen and repeated rotations retain the main playing video", async ({ page }) => {
  await page.evaluate(async () => {
    const card = document.createElement("blue-frigate-card") as any;
    // Transport is deliberately stubbed here. Native decoding uses the synthetic
    // fixture; this tests presentation continuity, not production HLS/WebRTC.
    let loads = 0;
    card.load = async () => { loads++; };
    card.loadTimeline = async () => "ok";
    card.setConfig({ cameras: [{ name: "fixture" }] });
    document.body.append(card); await card.updateComplete;
    const video = card.shadowRoot.querySelector("video") as HTMLVideoElement;
    video.src = "/browser/fixtures/clock.mp4"; video.muted = true; video.loop = true;
    const frame = (window as any).fixtureFrame(video);
    await video.play(); await frame;
    card.transform.value = { scale: 2, x: 15, y: 10 }; card.transform.apply();
    (window as any).fixture = { card, video, initialTime: video.currentTime, loads: () => loads };
  });
  await page.locator(".fullscreen-enter").click();
  for (const size of [{width:844,height:390},{width:390,height:844},{width:844,height:390},{width:390,height:844}]) {
    await page.setViewportSize(size);
    await page.evaluate(() => window.dispatchEvent(new Event("orientationchange")));
  }
  await expect(page.locator(".fullscreen-exit")).toBeVisible();
  await page.locator(".fullscreen-exit").click();
  await expect.poll(() => page.evaluate(() => {
    const f = (window as any).fixture;
    return f.video.currentTime > f.initialTime + .2;
  })).toBe(true);
  expect(await page.evaluate(() => {
    const f = (window as any).fixture;
    return { same: f.video === f.card.shadowRoot.querySelector("video"), loads: f.loads(), muted: f.video.muted,
      scale: f.card.transform.value.scale, paused: f.video.paused };
  })).toEqual({ same: true, loads: 1, muted: true, scale: 2, paused: false });
});

test("a held timeline drag shows changing full-frame previews before release", async ({ page }) => {
  await page.evaluate(async () => {
    const card = document.createElement("blue-frigate-card") as any;
    let commits = 0;
    card.load = async () => undefined; card.loadTimeline = async () => "ok";
    card.ensureTimelineWarm = () => undefined;
    card.commitHistoricalSeek = async () => { commits++; };
    card.createPreviewEntry = async (_camera: string, bucket: number) => ({
      url: "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="hsl(${bucket % 360},70%,40%)"/></svg>`),
      expires: Date.now() + 10000,
    });
    card.setConfig({ cameras: [{name:"fixture"}] }); document.body.append(card); await card.updateComplete;
    (window as any).fixture = { card, commits: () => commits };
  });
  const bounds = (await page.locator("blue-timeline").boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + 90);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .6, bounds.y + 90, { steps: 5 });
  await expect(page.locator(".scrub-frame")).toBeVisible();
  const first = await page.locator(".scrub-frame").getAttribute("src");
  await page.mouse.move(bounds.x + bounds.width * .8, bounds.y + 90, { steps: 5 });
  await expect.poll(() => page.locator(".scrub-frame").getAttribute("src")).not.toBe(first);
  expect(await page.evaluate(() => (window as any).fixture.commits())).toBe(0);
  const frame = (await page.locator(".scrub-surface").boundingBox())!;
  const viewport = (await page.locator(".viewport").boundingBox())!;
  expect(frame.width).toBeCloseTo(viewport.width, 0);
  expect(frame.height).toBeCloseTo(viewport.height, 0);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).fixture.commits())).toBe(1);
});
