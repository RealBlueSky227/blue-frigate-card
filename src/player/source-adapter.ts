import Hls from "hls.js";
import { Go2RtcWebRtcSession } from "./go2rtc-webrtc";
import { FrameProgressTracker, waitForFrameAdvance, waitForMediaReady, type VideoFrameCallbackMetadata } from "./frame-health";
import { mediaTimeForTimestamp } from "./seek-verifier";

export type SourceKind = "webrtc" | "hls";
export interface SourceFailure { provider?: SourceKind; reason: string }
export interface SourceFrame { provider?: SourceKind; at: number; mediaTime: number }

export function fragmentPercent(loaded: number, total: number, contentRange: string | null): number | undefined {
  const range = contentRange?.match(/^bytes (\d+)-(\d+)\/(?:\d+|\*)$/);
  const size = total || (range ? Number(range[2]) - Number(range[1]) + 1 : 0);
  if (!Number.isSafeInteger(size) || size <= 0 || loaded < 0 || loaded > size) return undefined;
  return Math.floor(100 * loaded / size);
}

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: VideoFrameCallbackMetadata) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};
type WebRtcSession = Pick<Go2RtcWebRtcSession,"connect"|"moveTo"|"destroy"|"addEventListener">;
type WebRtcSessionFactory = (video:HTMLVideoElement)=>WebRtcSession;
type FrameWaiter = typeof waitForFrameAdvance;

export class SourceAdapter extends EventTarget {
  private hls?: Hls;
  private previousRemotePlayback?: boolean;
  private webRtc?: WebRtcSession;
  private probeSession?: WebRtcSession;
  private probeVideo?: HTMLVideoElement;
  private probeAbort?: AbortController;
  private current?: string;
  private kind?: SourceKind;
  private generation = 0;
  private loadAbort?: AbortController;
  private healthTimer?: ReturnType<typeof setInterval>;
  private frameCallbackId?: number;
  private tracker = new FrameProgressTracker();
  private failureSent = false;
  private nativeCleanup: Array<() => void> = [];
  private nativeStallTimer?: ReturnType<typeof setTimeout>;
  private liveHealth = false;
  private lastFrameDispatchAt = 0;

  constructor(private readonly video: HTMLVideoElement,private readonly sessionFactory:WebRtcSessionFactory=video=>new Go2RtcWebRtcSession(video),private readonly waitForFrames:FrameWaiter=waitForFrameAdvance) { super(); }
  get currentUrl(): string | undefined { return this.current; }
  get sourceKind(): SourceKind | undefined { return this.kind; }
  get lastSuccessfulFrameAt(): number | undefined { return this.tracker.lastFrameAt; }
  get supportsMeasuredHistory(): boolean {
    return "ManagedMediaSource" in globalThis && Hls.isSupported();
  }

  wallClockTimestamp(fallbackStart?: number): number | undefined {
    const playingDate=this.hls?.playingDate;if(playingDate instanceof Date&&Number.isFinite(playingDate.getTime()))return playingDate.getTime()/1000;
    const nativeStart=(this.video as HTMLVideoElement&{getStartDate?:()=>Date}).getStartDate?.();if(nativeStart instanceof Date&&Number.isFinite(nativeStart.getTime()))return nativeStart.getTime()/1000+this.video.currentTime;
    return fallbackStart===undefined?undefined:fallbackStart+this.video.currentTime;
  }

  mediaTimeForTimestamp(timestamp:number,fallbackStart:number):number{
    const details=this.hls?.levels?.[this.hls.currentLevel]?.details;
    if(details){const mapped=mediaTimeForTimestamp(details.fragments,timestamp,Number.NaN);if(Number.isFinite(mapped))return mapped;}
    const nativeStart=(this.video as HTMLVideoElement&{getStartDate?:()=>Date}).getStartDate?.();if(nativeStart instanceof Date&&Number.isFinite(nativeStart.getTime()))return Math.max(0,timestamp-nativeStart.getTime()/1000);
    return Math.max(0,timestamp-fallbackStart);
  }

  async loadWebRTC(url: string, autoplay = true, force = false): Promise<void> {
    if (!force && url === this.current && this.webRtc) { if (autoplay) await this.verifyHealthy(); return; }
    const generation = this.beginLoad("webrtc", url, true);
    this.clearHls(); this.webRtc?.destroy(); this.video.removeAttribute("src");
    const session = this.sessionFactory(this.video);
    this.webRtc = session;
    session.addEventListener("failure", event => { if (generation === this.generation) this.fail((event as CustomEvent<{reason:string}>).detail.reason); });
    try {
      await session.connect(url, autoplay, this.loadAbort?.signal);
      if (generation !== this.generation) throw new DOMException("Aborted", "AbortError");
      if (autoplay) await this.waitForFrames(this.video, this.loadAbort?.signal, 9_000);
      if (generation !== this.generation) throw new DOMException("Aborted", "AbortError");
      this.markFrame(); this.startHealthMonitor();
    } catch (error) {
      if (generation === this.generation) session.destroy();
      throw error;
    }
  }

  async load(url: string, autoplay = true, force = false): Promise<void> {
    if (!force && url === this.current && this.kind === "hls" && this.liveHealth) { if (autoplay) await this.verifyHealthy(); return; }
    const generation = this.beginLoad("hls", url, true);
    this.webRtc?.destroy(); this.webRtc = undefined; this.video.srcObject = null;
    this.attachHls(url, true);
    if (autoplay) {
      await this.video.play().catch(() => undefined);
      await this.waitForFrames(this.video, this.loadAbort?.signal, 12_000);
    }
    if (generation !== this.generation) throw new DOMException("Aborted", "AbortError");
    this.markFrame(); this.startHealthMonitor();
  }

  async loadHistorical(
    url: string, force = false, signal?: AbortSignal, onBuffer?: (percent: number | undefined) => void,
    preferNative = false,
  ): Promise<void> {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (!force && url === this.current && this.kind === "hls" && !this.liveHealth && !this.video.error && this.video.readyState >= HTMLMediaElement.HAVE_METADATA) return;
    const generation = this.beginLoad("hls", url, false);
    this.webRtc?.destroy(); this.webRtc = undefined; this.video.srcObject = null;
    this.video.preload="auto";
    const abort = () => { if (generation === this.generation) this.cancelPending(); };
    signal?.addEventListener("abort", abort, { once: true });
    let failed!: (error: Error) => void;
    const failure = new Promise<never>((_resolve, reject) => { failed = reject; });
    const onFailure = (event: Event) => failed(new Error((event as CustomEvent<SourceFailure>).detail.reason));
    this.addEventListener("failure", onFailure);
    const activity = new EventTarget();
    const measured = !!onBuffer && !preferNative && this.supportsMeasuredHistory;
    const native = !measured && Boolean(this.video.canPlayType("application/vnd.apple.mpegurl"));
    let observeTransfer = true;
    let startupUrl: string | undefined;
    try {
      this.attachHls(url, false, native ? undefined : (xhr, requestUrl) => {
        // Frigate offers the browser a separate init file and media fragments.
        // The first media fragment is the one that gates startup.
        if (!/\/seg-[^/?]+\.(m4s|ts)(?:[?#]|$)/i.test(requestUrl)) return;
        startupUrl ??= requestUrl;
        if (requestUrl === startupUrl) onBuffer?.(undefined);
        let lastBytes = 0;
        xhr.addEventListener("progress", event => {
          if (!observeTransfer || signal?.aborted || generation !== this.generation ||
            xhr.status < 200 || xhr.status >= 300 || event.loaded <= lastBytes) return;
          lastBytes = event.loaded;
          activity.dispatchEvent(new Event("progress"));
          if (requestUrl === startupUrl) {
            const percent = fragmentPercent(event.loaded, event.lengthComputable ? event.total : 0, xhr.getResponseHeader("Content-Range"));
            onBuffer?.(percent);
          }
        });
      }, measured);
      // Safari can keep the initial fragment download opaque until metadata is
      // ready. Allow it to finish a large transfer without a 20-second restart.
      await Promise.race([
        waitForMediaReady(this.video, this.loadAbort?.signal, native ? 45_000 : 20_000, { activity, maximumMs: 75_000 }),
        failure,
      ]);
      if (generation !== this.generation || signal?.aborted) throw new DOMException("Aborted", "AbortError");
    } catch (error) {
      observeTransfer = false;
      if (generation === this.generation) this.loadAbort?.abort();
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.removeEventListener("failure", onFailure);
    }
  }

  async probeWebRTC(url: string, autoplay = true): Promise<void> {
    if (this.kind !== "hls" || !this.liveHealth) throw new Error("HLS is no longer the active live source");
    this.cancelProbe();
    const generation = this.generation;
    const probeVideo = document.createElement("video");
    probeVideo.muted = true; probeVideo.playsInline = true;
    probeVideo.style.cssText = "position:fixed;width:2px;height:2px;left:-4px;bottom:0;opacity:.01;pointer-events:none";
    document.body.append(probeVideo);
    const session = this.sessionFactory(probeVideo);
    const controller = new AbortController();
    let handoffStarted=false;
    this.probeVideo = probeVideo; this.probeSession = session; this.probeAbort = controller;
    try {
      await session.connect(url, true, controller.signal);
      await this.waitForFrames(probeVideo, controller.signal, 10_000);
      if (generation !== this.generation || this.kind !== "hls" || !this.liveHealth) throw new DOMException("Aborted", "AbortError");
      const activeMuted=this.video.muted;
      this.stopHealthMonitor(); this.removeNativeMediaListeners();
      handoffStarted=true;
      await session.moveTo(this.video, autoplay, false);
      this.video.muted=activeMuted;
      await this.waitForFrames(this.video,controller.signal,7_000);
      if(generation!==this.generation||this.kind!=="hls")throw new DOMException("Aborted","AbortError");
      this.generation += 1; this.loadAbort?.abort(); this.loadAbort = new AbortController();
      probeVideo.srcObject=null;probeVideo.remove();
      this.clearHls(); this.webRtc?.destroy(); this.webRtc = session;
      this.probeSession = undefined; this.probeVideo = undefined; this.probeAbort = undefined;
      this.kind = "webrtc"; this.current = url; this.failureSent = false; this.tracker = new FrameProgressTracker();
      session.addEventListener("failure", event => { if (this.webRtc === session) this.fail((event as CustomEvent<{reason:string}>).detail.reason); });
      this.markFrame(); this.startHealthMonitor();
    } catch (error) {
      const ownsAttempt=this.probeSession===session;
      if(ownsAttempt){controller.abort();session.destroy();probeVideo.srcObject=null;probeVideo.remove();this.probeSession=undefined;this.probeVideo=undefined;this.probeAbort=undefined;}
      else session.destroy();
      if(handoffStarted&&generation===this.generation&&this.kind==="hls"&&this.liveHealth){
        try{await this.restoreHlsAfterPromotion(this.video.muted);}catch(restoreError){this.fail(`HLS did not resume after WebRTC promotion failed: ${restoreError instanceof Error?restoreError.message:String(restoreError)}`);}
      }
      throw error;
    }
  }

  async verifyHealthy(timeoutMs = 6_000): Promise<void> {
    if (document.visibilityState === "hidden") return;
    const generation = this.generation;
    if (!this.loadAbort || this.loadAbort.signal.aborted) this.loadAbort = new AbortController();
    const signal = this.loadAbort.signal;
    if (this.video.paused) await this.video.play().catch(() => undefined);
    await this.waitForFrames(this.video, signal, timeoutMs);
    if (generation !== this.generation || signal.aborted) throw new DOMException("Aborted", "AbortError");
    this.removeNativeMediaListeners(); this.installNativeMediaListeners(this.liveHealth);
    this.startHealthMonitor(this.liveHealth);
  }

  async pause(paused: boolean): Promise<void> {
    if (paused) this.video.pause();
    else { await this.video.play().catch(() => undefined); if (this.liveHealth) this.markFrame(); }
  }

  /** Cancel callbacks/waits without discarding the last displayed source/frame. */
  cancelPending(): void {
    this.generation++; this.loadAbort?.abort(); this.cancelProbe();
    this.stopHealthMonitor(); this.removeNativeMediaListeners();
  }

  monitorHistory(): void {
    if (!this.loadAbort || this.loadAbort.signal.aborted) this.loadAbort = new AbortController();
    this.removeNativeMediaListeners(); this.installNativeMediaListeners(false); this.startHealthMonitor(false);
  }
  cancelRecoveryProbe(): void { this.cancelProbe(); }

  stop(): void {
    this.generation += 1; this.loadAbort?.abort(); this.loadAbort = undefined; this.cancelProbe();
    this.stopHealthMonitor(); this.removeNativeMediaListeners();
    this.webRtc?.destroy(); this.webRtc=undefined; this.clearHls();
    this.current=undefined; this.kind=undefined; this.liveHealth=false;
    this.video.pause(); this.video.srcObject=null; this.video.removeAttribute("src"); this.video.load();
  }

  destroy(): void { this.stop(); }

  private beginLoad(kind: SourceKind, url: string, liveHealth: boolean): number {
    this.generation += 1; this.loadAbort?.abort(); this.cancelProbe();
    this.loadAbort = new AbortController(); this.stopHealthMonitor(); this.removeNativeMediaListeners();
    this.kind = kind; this.current = url; this.liveHealth = liveHealth;
    this.failureSent = false; this.tracker = new FrameProgressTracker(); this.lastFrameDispatchAt = 0;
    return this.generation;
  }

  private attachHls(url: string, live: boolean, xhrSetup?: (xhr: XMLHttpRequest, url: string) => void, measured = false): void {
    this.installNativeMediaListeners(live);
    if (!measured && this.video.canPlayType("application/vnd.apple.mpegurl")) {
      this.clearHls(); this.video.src = url; this.video.load();
    } else if (Hls.isSupported()) {
      this.clearHls();
      if (measured) {
        this.previousRemotePlayback = this.video.disableRemotePlayback;
        this.video.disableRemotePlayback = true;
      }
      const hls = new Hls({ maxBufferLength: 30, backBufferLength: 30, enableWorker: true, xhrSetup, preferManagedMediaSource: measured });
      this.hls = hls;
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || this.hls !== hls) return;
        // The playback owner performs bounded recovery. Restarting here too
        // creates two competing retry loops, especially while offline.
        this.fail(`HLS ${data.type}: ${data.details}`);
      });
      hls.loadSource(url); hls.attachMedia(this.video);
    } else throw new Error("HLS is not supported by this browser");
  }

  private async restoreHlsAfterPromotion(muted:boolean):Promise<void>{
    this.video.srcObject=null;this.video.muted=muted;this.failureSent=false;this.tracker=new FrameProgressTracker();this.lastFrameDispatchAt=0;
    this.installNativeMediaListeners(true);
    if(this.hls)this.hls.startLoad();
    else if(this.current&&this.video.src!==this.current){this.video.src=this.current;this.video.load();}
    await this.video.play().catch(()=>undefined);
    await this.waitForFrames(this.video,this.loadAbort?.signal,8_000);
    this.markFrame();this.startHealthMonitor();
  }

  private installNativeMediaListeners(live: boolean): void {
    const generation = this.generation;
    const error = () => { if (generation === this.generation) this.fail("Native media playback error"); };
    const ended = () => { if (live) this.fail("Live media ended unexpectedly"); };
    const progressing = () => { if(this.nativeStallTimer!==undefined)clearTimeout(this.nativeStallTimer);this.nativeStallTimer=undefined; };
    const stalled = () => { if(!live)return;progressing();const observedAt=this.tracker.lastFrameAt;this.nativeStallTimer=setTimeout(()=>{if(!this.video.paused&&document.visibilityState!=="hidden"&&this.tracker.lastFrameAt===observedAt)this.fail("Native HLS playback stalled");},5_000); };
    this.video.addEventListener("error", error); this.video.addEventListener("ended", ended); this.video.addEventListener("stalled", stalled); this.video.addEventListener("waiting", stalled); this.video.addEventListener("playing", progressing);
    this.nativeCleanup.push(() => this.video.removeEventListener("error", error), () => this.video.removeEventListener("ended", ended), () => this.video.removeEventListener("stalled", stalled), () => this.video.removeEventListener("waiting", stalled), () => this.video.removeEventListener("playing", progressing));
  }

  private cancelProbe(): void { this.probeAbort?.abort(); this.probeSession?.destroy(); this.probeVideo?.remove(); this.probeAbort=undefined; this.probeSession=undefined; this.probeVideo=undefined; }
  private removeNativeMediaListeners(): void { if(this.nativeStallTimer!==undefined)clearTimeout(this.nativeStallTimer);this.nativeStallTimer=undefined;this.nativeCleanup.splice(0).forEach(cleanup => cleanup()); }
  private clearHls(): void {
    this.hls?.destroy();
    this.hls = undefined;
    if (this.previousRemotePlayback !== undefined) {
      this.video.disableRemotePlayback = this.previousRemotePlayback;
      this.previousRemotePlayback = undefined;
    }
  }
  private stopHealthMonitor(): void {
    if (this.healthTimer !== undefined) clearInterval(this.healthTimer); this.healthTimer=undefined;
    const frameVideo=this.video as FrameVideo;if(this.frameCallbackId!==undefined)frameVideo.cancelVideoFrameCallback?.(this.frameCallbackId);this.frameCallbackId=undefined;
  }

  private markFrame(): void { if (this.tracker.observeVideo(this.video)) this.emitFrame(); }
  private emitFrame(): void {
    if(this.tracker.lastFrameAt===undefined||this.tracker.lastFrameAt-this.lastFrameDispatchAt<750)return;
    this.lastFrameDispatchAt=this.tracker.lastFrameAt;this.failureSent=false;
    this.dispatchEvent(new CustomEvent<SourceFrame>("frame", { detail:{provider:this.kind,at:this.tracker.lastFrameAt,mediaTime:this.tracker.lastMediaTime??this.video.currentTime} }));
  }

  private startHealthMonitor(live = true): void {
    this.stopHealthMonitor(); this.liveHealth=live; this.markFrame();
    const frameVideo=this.video as FrameVideo;
    const generation=this.generation;
    if(frameVideo.requestVideoFrameCallback){
      const callback=(_now:number,metadata:VideoFrameCallbackMetadata)=>{if(generation!==this.generation)return;if(this.tracker.observeCallback(metadata,this.video.currentTime))this.emitFrame();this.frameCallbackId=frameVideo.requestVideoFrameCallback?.(callback);};
      this.frameCallbackId=frameVideo.requestVideoFrameCallback(callback);
    }
    this.healthTimer = setInterval(() => {
      if (this.video.paused || this.video.ended || document.visibilityState === "hidden") return;
      if (!frameVideo.requestVideoFrameCallback && this.tracker.observeVideo(this.video)) this.emitFrame();
      else if (this.tracker.stalled(Date.now(), 10_000)) this.fail(`${this.kind ?? "Video"} frames stopped advancing`);
    }, 1_000);
  }

  private fail(reason: string): void { if (this.failureSent) return; this.failureSent = true; this.dispatchEvent(new CustomEvent<SourceFailure>("failure", { detail:{provider:this.kind,reason} })); }
}
