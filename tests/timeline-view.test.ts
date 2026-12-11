import { afterEach, describe, expect, it } from "vitest";
import "../src/ui/timeline-view";
import type { TimelineView } from "../src/ui/timeline-view";
import { mergeTimeline, recordingAvailability } from "../src/timeline/model";

describe("timeline event presentation",()=>{
  afterEach(()=>document.body.replaceChildren());

  it("scrolls 100 events for 60 frames without rewriting their geometry",async()=>{
    const timeline=document.createElement("blue-timeline") as TimelineView;
    timeline.timestamp=1_000;timeline.zoom=15;
    timeline.spans=Array.from({length:100},(_,i)=>({id:`event-${i}`,start:600+i*8,end:604+i*8,kind:"alert" as const}));
    document.body.append(timeline);await timeline.updateComplete;
    const track=timeline.shadowRoot!.querySelector<HTMLElement>(".track")!;
    const bars=[...track.querySelectorAll<HTMLElement>(".span")];
    let geometryWrites=0;
    const observer=new MutationObserver(records=>{geometryWrites+=records.filter(record=>(record.target as HTMLElement).classList.contains("span")).length;});
    observer.observe(track,{attributes:true,subtree:true,attributeFilter:["style"]});
    for(let frame=1;frame<=60;frame++){timeline.timestamp=1_000+frame;await timeline.updateComplete;}
    observer.disconnect();
    expect(geometryWrites).toBe(0);
    expect([...track.querySelectorAll(".span")]).toEqual(bars);
    expect(track.style.transform).toBe(`translate3d(${-60/900*100}%,0,0)`);
  });

  it("pre-renders edge events, rebases large drags, and updates metadata and zoom",async()=>{
    const timeline=document.createElement("blue-timeline") as TimelineView;
    timeline.timestamp=1_000;timeline.zoom=5;
    timeline.spans=[{id:"edge",start:1200,end:1210,kind:"alert"}];
    document.body.append(timeline);await timeline.updateComplete;
    expect(timeline.shadowRoot!.querySelector(".alert")).toBeTruthy();
    timeline.timestamp=1300;await timeline.updateComplete;
    expect(timeline.shadowRoot!.querySelector<HTMLElement>(".track")!.style.transform).toBe("translate3d(0%,0,0)");
    expect(timeline.shadowRoot!.querySelector<HTMLElement>(".alert")!.style.left).toBe(`${50/300*100}%`);
    timeline.zoom=15;await timeline.updateComplete;
    expect(timeline.shadowRoot!.querySelector<HTMLElement>(".alert")!.style.width).toBe(`${10/900*100}%`);
    timeline.spans=[];await timeline.updateComplete;
    expect(timeline.shadowRoot!.querySelector(".alert")).toBeNull();
  });

  it("keeps the transform anchor stable when near-live metadata refreshes",async()=>{
    const timeline=document.createElement("blue-timeline") as TimelineView;
    timeline.timestamp=1_000;timeline.zoom=15;
    timeline.spans=[{id:"recording",start:100,end:1_200,kind:"recording"}];
    document.body.append(timeline);await timeline.updateComplete;
    timeline.timestamp=1_010;await timeline.updateComplete;
    const track=timeline.shadowRoot!.querySelector<HTMLElement>(".track")!;
    const transform=track.style.transform;
    expect((timeline as any).trackAnchor).toBe(1_000);
    timeline.spans=[{id:"recording",start:100,end:1_210,kind:"recording"}];
    await timeline.updateComplete;
    expect((timeline as any).trackAnchor).toBe(1_000);
    expect(track.style.transform).toBe(transform);
    expect(timeline.shadowRoot!.querySelector<HTMLElement>(".recording")!.style.width).toContain("123.333");
  });

  it("draws one bar across segment seams while preserving playback gaps", async () => {
    const timeline=document.createElement("blue-timeline") as TimelineView;
    timeline.timestamp=1_000;
    timeline.zoom=5;
    timeline.spans=mergeTimeline([
      {start_time:940,end_time:970},
      {start_time:971.0402,end_time:980.9902},
      {start_time:982.0245,end_time:1_000},
      {start_time:1_004,end_time:1_050},
    ], [], 850, 1150);
    document.body.append(timeline);
    await timeline.updateComplete;

    const bars=timeline.shadowRoot!.querySelectorAll<HTMLElement>(".recording");
    expect(bars).toHaveLength(2);
    expect(bars[0].style.width).toBe("20%");
    expect(bars[1].style.left).toBe(`${(1004-850)/300*100}%`);
    expect(recordingAvailability(timeline.spans,970.5,true)).toBe("gap");
    expect(recordingAvailability(timeline.spans,1002,true)).toBe("gap");
  });

  it("keeps event duration width and renders its authenticated thumbnail inline",async()=>{
    const timeline=document.createElement("blue-timeline") as TimelineView;
    timeline.timestamp=1_000;timeline.zoom=5;
    timeline.spans=[{id:"event-1",start:970,end:1_000,kind:"alert"}];
    timeline.thumbnails=new Map([["event-1","/signed/event.jpg"]]);
    document.body.append(timeline);await timeline.updateComplete;
    const event=timeline.shadowRoot!.querySelector<HTMLElement>(".alert")!;
    expect(event.style.width).toBe("10%");
    const thumbnail=timeline.shadowRoot!.querySelector<HTMLImageElement>("img.event-thumbnail")!;
    expect(thumbnail.getAttribute("src")).toBe("/signed/event.jpg");
    expect(event.contains(thumbnail)).toBe(false);
  });
  it("renders two independently adjustable download markers",async()=>{const timeline=document.createElement("blue-timeline") as TimelineView;timeline.timestamp=1_000;timeline.zoom=15;timeline.rangeSelection=true;timeline.selectionStart=800;timeline.selectionEnd=1_100;document.body.append(timeline);await timeline.updateComplete;expect(timeline.shadowRoot!.querySelectorAll(".range-handle")).toHaveLength(2);expect(timeline.shadowRoot!.querySelector('[aria-label="Adjust download start"]')).toBeTruthy();expect(timeline.shadowRoot!.querySelector('[aria-label="Adjust download end"]')).toBeTruthy();expect(timeline.shadowRoot!.querySelector(".range-fill")).toBeTruthy();});
  it("keeps the pointer session in preview mode and commits only on release",()=>{const timeline=new (customElements.get("blue-timeline")!)() as TimelineView,internal=timeline as unknown as Record<string,any>;timeline.timestamp=1_000;timeline.zoom=15;Object.defineProperty(timeline,"clientWidth",{value:300});const events:Array<{preview:boolean;timestamp:number}>=[];timeline.addEventListener("timeline-seek",event=>events.push((event as CustomEvent).detail));const capture={setPointerCapture:()=>undefined};internal.down({pointerId:7,button:0,clientX:150,timeStamp:0,currentTarget:capture,preventDefault:()=>undefined});internal.move({pointerId:7,clientX:100,timeStamp:20,preventDefault:()=>undefined});internal.velocity=0;internal.release({pointerId:7,preventDefault:()=>undefined});expect(events.map(event=>event.preview)).toEqual([true,true,false]);expect(events[1].timestamp).not.toBe(events[0].timestamp);});
  it("commits the selected time when iOS cancels the pointer session",()=>{const timeline=new (customElements.get("blue-timeline")!)() as TimelineView,internal=timeline as unknown as Record<string,any>;let commits=0;timeline.addEventListener("timeline-seek",event=>{if(!(event as CustomEvent).detail.preview)commits++;});internal.down({pointerId:3,button:0,clientX:10,timeStamp:0,currentTarget:{setPointerCapture:()=>undefined},preventDefault:()=>undefined});internal.cancel({pointerId:3});expect(commits).toBe(1);});
});
