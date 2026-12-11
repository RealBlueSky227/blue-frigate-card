import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { guard } from "lit/directives/guard.js";
import type { TimeSpan, ZoomPreset } from "../types";
import { secondsForZoom, timelineDisplaySpans } from "../timeline/model";
import { clampTimelineVelocity, inertiaFrame, inertiaLimits } from "../timeline/inertia";

const labelOptions: Intl.DateTimeFormatOptions = {
  weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",
};
const timeLabel = new Intl.DateTimeFormat(undefined,labelOptions);
const secondsLabel = new Intl.DateTimeFormat(undefined,{...labelOptions,second:"2-digit"});

@customElement("blue-timeline")
export class TimelineView extends LitElement {
  @property({ type: Number }) timestamp = Date.now() / 1000;
  @property({ type: Number }) zoom: ZoomPreset = 60;
  @property({ attribute: false }) spans: TimeSpan[] = [];
  @property({ attribute: false }) hdSpans: TimeSpan[] = [];
  @property({ attribute: false }) thumbnails: Map<string,string> = new Map();
  @property({ type: Boolean }) rangeSelection = false;
  @property({ type: Number }) selectionStart = 0;
  @property({ type: Number }) selectionEnd = 0;
  private dragging = false;
  private startX = 0; private startTimestamp = 0;
  private dragWidth = 1;
  private dragFrame?: number;
  private pendingTimestamp?: number;
  private lastMove?: { timestamp: number; time: number };
  private velocity = 0;
  private inertia?: number;
  private pointer?: number;
  private activeRangeHandle?: "start"|"end";
  private displaySpans: TimeSpan[] = [];
  private trackAnchor = Number.NaN;
  private trackSpans: TimeSpan[] = [];
  private trackHd: TimeSpan[] = [];
  static styles = css`
    .hd-coverage{position:absolute;top:62px;height:3px;background:#76e8e1;border-radius:1px;pointer-events:none}
    :host{display:block;position:relative;height:128px;overflow:hidden;background:#282b2f;color:white;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;border-radius:18px}
    .interaction{position:absolute;inset:0;z-index:5;touch-action:none}
    .ticks{position:absolute;inset:52px 0 0;overflow:hidden;cursor:ew-resize;background:repeating-linear-gradient(90deg,#17191c 0,#17191c calc(12.5% - 2px),#8b8e9144 calc(12.5% - 2px),#8b8e9144 12.5%)}
    .span{position:absolute;top:31px;height:28px;border-radius:8px;min-width:3px}.recording{background:#0a84ff;box-shadow:0 0 7px #0a84ff55}.gap{background:transparent}.detection,.alert{top:8px;height:62px;min-width:4px;border-radius:4px;z-index:2;box-sizing:border-box}.detection{background:#7a350099;border-bottom:2px solid #ff7900}.alert{background:#681d1daa;border-bottom:2px solid #ff453a}.detection::before,.alert::before{content:"";position:absolute;z-index:3;left:0;top:-3px;bottom:-3px;width:4px;border-radius:3px}.detection::before{background:#ff7900}.alert::before{background:#ff453a}.event-thumbnail{position:absolute;z-index:4;top:14px;width:54px;height:42px;transform:translateX(7px);border-radius:6px;object-fit:cover;border:1px solid #fff8;box-shadow:0 2px 6px #000b;background:#111;pointer-events:none}
    .playhead{pointer-events:none;position:absolute;left:50%;top:48px;bottom:0;width:3px;background:#d8d8d8;box-shadow:0 0 4px #000;z-index:3}.playhead::before,.playhead::after{content:"";position:absolute;left:50%;transform:translateX(-50%);border-left:6px solid transparent;border-right:6px solid transparent}.playhead::before{top:0;border-top:8px solid white}.playhead::after{bottom:0;border-bottom:8px solid white}
    .label{position:absolute;left:50%;transform:translateX(-50%);top:5px;background:#050505;color:#fff;border-radius:7px;padding:7px 11px;font:600 13px system-ui;white-space:nowrap;z-index:4;letter-spacing:.01em}
    .edge{position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,#282b2f 0,transparent 8%,transparent 92%,#282b2f 100%)}
    .range-fill{position:absolute;top:52px;bottom:0;z-index:5;background:#0a84ff38;border-top:2px solid #6db5ff;pointer-events:none}.range-handle{position:absolute;top:45px;bottom:0;z-index:7;width:32px;padding:0;transform:translateX(-50%);background:transparent;touch-action:none;cursor:ew-resize}.range-handle::before{content:"";position:absolute;left:14px;top:6px;bottom:0;width:4px;border-radius:3px;background:#fff;box-shadow:0 0 5px #000}.range-handle::after{content:"";position:absolute;left:8px;top:0;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 5px #000}.range-handle.start::before,.range-handle.start::after{background:#65b2ff}.range-handle.end::before,.range-handle.end::after{background:#ffb45e}
  `;
  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("spans")) this.displaySpans = timelineDisplaySpans(this.spans);
    const seconds = secondsForZoom(this.zoom);
    // Ordinary scroll frames only translate this buffered layer. Rebuild before
    // its edges enter the viewport, or when recording/event metadata changes.
    const rebase = !Number.isFinite(this.trackAnchor) || changed.has("zoom") || Math.abs(this.timestamp-this.trackAnchor)>seconds/2;
    if (rebase) this.trackAnchor = this.timestamp;
    if (rebase || changed.has("spans")) {
      this.trackSpans = this.displaySpans.filter(span=>span.kind!=="gap" && span.end>=this.trackAnchor-seconds*1.5 && span.start<=this.trackAnchor+seconds*1.5);
    }
    if (rebase || changed.has("hdSpans")) this.trackHd = timelineDisplaySpans(this.hdSpans).filter(span =>
      span.kind === "recording" && span.end >= this.trackAnchor-seconds*1.5 && span.start <= this.trackAnchor+seconds*1.5);
  }
  render() {
    const seconds = secondsForZoom(this.zoom); const start = this.timestamp - seconds / 2;
    const fmt = this.zoom<=15 ? secondsLabel : timeLabel;
    const trackStart=this.trackAnchor-seconds/2;
    const startPercent=Math.max(0,Math.min(100,(this.selectionStart-start)/seconds*100)),endPercent=Math.max(0,Math.min(100,(this.selectionEnd-start)/seconds*100));
    return html`<div class="interaction" @pointerdown=${this.down} @pointermove=${this.move} @pointerup=${this.release} @pointercancel=${this.cancel} @lostpointercapture=${this.cancel} @contextmenu=${(e:Event)=>e.preventDefault()} @wheel=${this.wheel}></div><div class="ticks">
      <div class="track" style=${`position:absolute;inset:0;will-change:transform;transform:translate3d(${(this.trackAnchor-this.timestamp)/seconds*100}%,0,0)`}>
      ${guard([this.trackSpans,this.trackHd,this.thumbnails,this.zoom],()=>html`
      ${repeat(this.trackHd,span=>span.id,span=>html`<div class="hd-coverage" title="HD recording available" style=${`left:${(Math.max(span.start,trackStart-seconds)-trackStart)/seconds*100}%;width:${(Math.min(span.end,trackStart+seconds*2)-Math.max(span.start,trackStart-seconds))/seconds*100}%`}></div>`)}
      ${repeat(this.trackSpans,span=>span.id,span=>{
        const left=(Math.max(span.start,trackStart-seconds)-trackStart)/seconds*100;
        const width=(Math.min(span.end,trackStart+seconds*2)-Math.max(span.start,trackStart-seconds))/seconds*100;
        return html`<div title=${span.label??span.kind} class="span ${span.kind}" style=${`left:${left}%;width:${Math.max(.2,width)}%`}></div>`;
      })}
      ${this.zoom<=60?repeat(this.trackSpans.filter(span=>span.start>=trackStart-seconds&&this.thumbnails.has(span.id)),span=>span.id,span=>{
        const left=(span.start-trackStart)/seconds*100;
        return html`<img class="event-thumbnail" style=${`left:${left}%`} src=${this.thumbnails.get(span.id)!} alt="${span.label??span.kind} event thumbnail">`;
      }):nothing}`)}
      </div>
    </div><div class="edge"></div>${this.rangeSelection?html`<div class="range-fill" style=${`left:${startPercent}%;width:${Math.max(0,endPercent-startPercent)}%`}></div><button class="range-handle start" aria-label="Adjust download start" style=${`left:${startPercent}%`} @pointerdown=${(event:PointerEvent)=>this.rangeDown(event,"start")} @pointermove=${this.rangeMove} @pointerup=${this.rangeUp} @pointercancel=${this.rangeUp}></button><button class="range-handle end" aria-label="Adjust download end" style=${`left:${endPercent}%`} @pointerdown=${(event:PointerEvent)=>this.rangeDown(event,"end")} @pointermove=${this.rangeMove} @pointerup=${this.rangeUp} @pointercancel=${this.rangeUp}></button>`:nothing}<div class="playhead"></div><div class="label">${fmt.format(new Date(this.timestamp*1000))}</div>`;
  }
  private down(e: PointerEvent){
    if(this.pointer!==undefined||e.button>0)return;
    e.preventDefault();
    cancelAnimationFrame(this.inertia??0);
    this.pointer=e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.dragging=true;
    this.dragWidth=this.clientWidth||1;
    this.startX=e.clientX;
    this.startTimestamp=this.timestamp;
    this.lastMove={timestamp:this.timestamp,time:e.timeStamp};
    this.velocity=0;
    this.emit(this.timestamp,true);
  }
  private move(e: PointerEvent){
    if(!this.dragging||e.pointerId!==this.pointer)return;
    e.preventDefault();
    const seconds=secondsForZoom(this.zoom);
    const value=this.startTimestamp-(e.clientX-this.startX)/this.dragWidth*seconds;
    if(this.lastMove&&e.timeStamp>this.lastMove.time){
      const sample=(value-this.lastMove.timestamp)/((e.timeStamp-this.lastMove.time)/1000);
      this.velocity=clampTimelineVelocity(this.velocity*.55+sample*.45,seconds);
    }
    this.lastMove={timestamp:value,time:e.timeStamp};
    this.pendingTimestamp=value;
    this.dragFrame??=requestAnimationFrame(this.flushDrag);
  }
  private flushDrag=()=>{
    if(this.dragFrame!==undefined)cancelAnimationFrame(this.dragFrame);
    this.dragFrame=undefined;
    const timestamp=this.pendingTimestamp;
    this.pendingTimestamp=undefined;
    if(timestamp!==undefined)this.emit(timestamp,true);
  };
  private release=(e:PointerEvent)=>{
    if(e.pointerId!==this.pointer)return;
    e.preventDefault();
    this.pointer=undefined;
    this.flushDrag();
    if(this.lastMove&&e.timeStamp-this.lastMove.time>90)this.velocity=0;
    this.up();
  };
  private cancel=(e:PointerEvent)=>{
    if(e.pointerId!==this.pointer)return;
    this.pointer=undefined;
    this.dragging=false;
    this.lastMove=undefined;
    this.flushDrag();
    this.emit(this.timestamp,false);
  };
  disconnectedCallback():void{
    super.disconnectedCallback();
    cancelAnimationFrame(this.inertia??0);
    cancelAnimationFrame(this.dragFrame??0);
    this.dragFrame=undefined;
    this.pendingTimestamp=undefined;
    this.pointer=undefined;
    this.dragging=false;
  }
  private up=()=>{
    if(!this.dragging)return;
    this.dragging=false;
    this.lastMove=undefined;
    const origin=this.timestamp,maxTravel=inertiaLimits(secondsForZoom(this.zoom)).maxTravel;
    const started=performance.now();
    let previous=started,velocity=this.velocity;
    const coast=(now:number)=>{
      const frame=inertiaFrame(velocity,(now-previous)/1000);
      previous=now;
      velocity=frame.velocity;
      const remaining=maxTravel-Math.abs(this.timestamp-origin);
      const delta=Math.sign(frame.delta)*Math.min(Math.abs(frame.delta),Math.max(0,remaining));
      const next=Math.min(Date.now()/1000,this.timestamp+delta);
      if(now-started>=280||remaining<=.01||Math.abs(velocity)<.8||next>=Date.now()/1000-.05){
        this.emit(next,false);
        return;
      }
      this.emit(next,true);
      this.inertia=requestAnimationFrame(coast);
    };
    if(Math.abs(velocity)>8)this.inertia=requestAnimationFrame(coast);
    else this.emit(this.timestamp,false);
  };
  private wheel(e: WheelEvent){
    e.preventDefault();
    this.emit(this.timestamp+e.deltaY/(this.clientWidth||1)*secondsForZoom(this.zoom)*.35,false,false);
  }
  private emit(timestamp:number,preview:boolean,immediate=!preview){
    this.timestamp=Math.min(Date.now()/1000,timestamp);
    this.dispatchEvent(new CustomEvent("timeline-seek",{detail:{timestamp:this.timestamp,preview,immediate},bubbles:true,composed:true}));
  }
  private rangeDown(event:PointerEvent,handle:"start"|"end"){event.preventDefault();event.stopPropagation();cancelAnimationFrame(this.inertia??0);this.activeRangeHandle=handle;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);this.updateRange(event,true)}
  private rangeMove=(event:PointerEvent)=>{if(!this.activeRangeHandle)return;event.preventDefault();event.stopPropagation();this.updateRange(event,true)};
  private rangeUp=(event:PointerEvent)=>{if(!this.activeRangeHandle)return;event.preventDefault();event.stopPropagation();this.updateRange(event,false);this.activeRangeHandle=undefined;};
  private updateRange(event:PointerEvent,preview:boolean){const rect=this.getBoundingClientRect(),seconds=secondsForZoom(this.zoom),windowStart=this.timestamp-seconds/2,raw=windowStart+(event.clientX-rect.left)/Math.max(1,rect.width)*seconds,now=Date.now()/1000;let start=this.selectionStart,end=this.selectionEnd;if(this.activeRangeHandle==="start")start=Math.min(Math.max(windowStart,raw),end-1);else end=Math.max(start+1,Math.min(now,raw));this.dispatchEvent(new CustomEvent("range-change",{detail:{start,end,active:this.activeRangeHandle,timestamp:this.activeRangeHandle==="start"?start:end,preview},bubbles:true,composed:true}))}
}
