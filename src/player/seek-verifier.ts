export interface SeekRange { start: number; end: number }
export interface ProgramFragment { programDateTime?: number|string|null; start: number; duration: number }
export type SeekPreference = "nearest"|"earlier"|"later";

export function seekableRanges(media: Pick<HTMLMediaElement, "seekable">): SeekRange[] {
  const ranges: SeekRange[] = [];
  for (let index = 0; index < media.seekable.length; index++) ranges.push({ start: media.seekable.start(index), end: media.seekable.end(index) });
  return ranges;
}

export function resolveSeekableTarget(ranges: SeekRange[], target: number, tolerance = 0.75, preference:SeekPreference="nearest"): number | undefined {
  for (const range of ranges) {
    if (target >= range.start && target <= range.end) return Math.min(target,Math.max(range.start,range.end-.05));
  }
  const candidates=ranges.flatMap(range=>[
    {value:range.start,distance:Math.abs(range.start-target),direction:"later" as const},
    {value:Math.max(range.start,range.end-.05),distance:Math.abs(range.end-target),direction:"earlier" as const},
  ]).filter(candidate=>candidate.distance<=tolerance);
  const preferred=preference==="nearest"?candidates:candidates.filter(candidate=>candidate.direction===preference);
  return (preferred.length?preferred:candidates).sort((a,b)=>a.distance-b.distance)[0]?.value;
}

export function mediaTimeForTimestamp(fragments:ProgramFragment[],timestamp:number,fallbackStart:number):number{
  for(const fragment of fragments){const raw=fragment.programDateTime;const programStart=typeof raw==="number"?raw/1000:Date.parse(String(raw))/1000;if(Number.isFinite(programStart)&&timestamp>=programStart-.25&&timestamp<=programStart+fragment.duration+.25)return fragment.start+Math.max(0,timestamp-programStart);}
  return Math.max(0,timestamp-fallbackStart);
}

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export async function verifiedSeek(video: HTMLVideoElement, target: number | (() => number), signal?: AbortSignal, timeoutMs = 12_000, resumePlayback: boolean | (() => boolean) = false, tolerance=3, preference:SeekPreference="nearest"): Promise<number> {
  const shouldResume = () => typeof resumePlayback === "function" ? resumePlayback() : resumePlayback;
  return new Promise<number>((resolve, reject) => {
    let settled = false;
    let seekingStarted = false;
    let seekIssuedAt = 0;
    let reapplied = false;
    let frameAfterSeek = false;
    let frameId: number | undefined;
    let decodedTime: number | undefined;
    let seekCompleted=false;
    let seekCompletedAt=0;
    let selectedTarget: number | undefined;
    const decodedCount=():number|undefined=>{
      const native=(video as HTMLVideoElement&{webkitDecodedFrameCount?:number}).webkitDecodedFrameCount;
      return native??video.getVideoPlaybackQuality?.().totalVideoFrames;
    };
    let initialFrames=decodedCount();
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const frameVideo = video as VideoWithFrameCallback;
    const supportsFrames=typeof frameVideo.requestVideoFrameCallback==="function";
    const cleanup = () => {
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      video.removeEventListener("loadeddata", onSeeked);
      video.removeEventListener("seeked", seekComplete);
      signal?.removeEventListener("abort", onAbort);
      if (frameId !== undefined) frameVideo.cancelVideoFrameCallback?.(frameId);
    };
    const finish = (value?: number, error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error); else resolve(value ?? (typeof target === "function" ? target() : target));
    };
    const onAbort = () => finish(undefined, new DOMException("Aborted", "AbortError"));
    const onError = () => finish(undefined, new Error("Historical video could not be decoded"));
    const seekComplete=()=>{seekCompleted=true;seekCompletedAt=Date.now();onSeeked();};
    // Arm before currentTime is assigned: Safari may present a paused seek frame
    // before delivering seeked. Retain that frame and validate after seeking ends.
    const watchFrame = () => {
      if(!frameVideo.requestVideoFrameCallback||settled)return;
      frameId=frameVideo.requestVideoFrameCallback((_now,metadata)=>{
        frameId=undefined;
        const time=(metadata as {mediaTime?:number}|undefined)?.mediaTime;
        frameAfterSeek = seekCompleted && !video.seeking;
        decodedTime=typeof time==="number"?time:video.currentTime;
        onSeeked();
        if(!settled)watchFrame();
      });
    };
    const onSeeked = () => {
      if(!seekingStarted||video.seeking||settled)return;
      const requested = typeof target === "function" ? target() : target;
      // Native WebKit may suppress compositor callbacks behind the full-frame
      // preview. A completed seek plus new decoded frames is equivalent evidence.
      const frames=decodedCount(),advanced=initialFrames!==undefined&&frames!==undefined&&frames>initialFrames;
      const position=video.currentTime,atTarget=selectedTarget!==undefined&&Math.abs(position-selectedTarget)<=.75;
      // seeked is dispatched after the seek algorithm has decoded the target
      // data. Give rVFC a short grace period, then accept that completion with
      // current video data and a buffered target when the compositor is idle.
      let buffered=false;
      for(let i=0;i<(video.buffered?.length??0);i++)if(position>=video.buffered.start(i)&&position<=video.buffered.end(i))buffered=true;
      // Ports without rVFC may also omit counters/buffered ranges. A completed
      // seek with HAVE_CURRENT_DATA is their decoded-frame contract. Mere clock
      // progression (without seeked) must never satisfy this branch.
      const completedFrame=seekCompleted&&atTarget&&video.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA&&video.videoWidth>0&&(advanced||!supportsFrames||(Date.now()-seekCompletedAt>=250&&buffered));
      const callbackAtTarget=decodedTime!==undefined&&selectedTarget!==undefined&&Math.abs(decodedTime-selectedTarget)<=.75;
      // A low-rate stream can present its next frame after the tight seek
      // tolerance. Require a post-seek presentation on the same seekable range.
      const nearbyPlayingFrame = !callbackAtTarget && shouldResume() && frameAfterSeek &&
        decodedTime !== undefined && selectedTarget !== undefined &&
        decodedTime >= selectedTarget && decodedTime - selectedTarget <= tolerance &&
        Math.abs(position - decodedTime) <= .75 &&
        seekableRanges(video).some(range => range.start <= selectedTarget! && decodedTime! <= range.end);
      const actual = supportsFrames && (callbackAtTarget || nearbyPlayingFrame) ? decodedTime :
        completedFrame ? position : undefined;
      if(actual===undefined)return;
      if(Math.abs(actual-requested)>tolerance+.1)return;
      finish(actual);
    };
    const attempt = () => {
      if (settled || signal?.aborted) { if (signal?.aborted) onAbort(); return; }
      if (Date.now() >= deadline) { finish(undefined, new Error(seekingStarted?"Historical seek timed out before a decoded frame was ready":"Historical timestamp is not seekable")); return; }
      if (seekingStarted) {
        onSeeked();
        if (settled || reapplied || video.seeking || selectedTarget === undefined ||
            Date.now() - seekIssuedAt < 1500 || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
            Math.abs(video.currentTime - selectedTarget) <= tolerance) return;
        // The player has current data but landed elsewhere. Seek once on the
        // existing source before falling back to the session's playlist retry.
        reapplied = true;
        seekCompleted = false;
        frameAfterSeek = false;
        decodedTime = undefined;
        seekingStarted = false;
      }
      if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;
      const requested = typeof target === "function" ? target() : target;
      const ranges = seekableRanges(video);
      // A growing range is not a recording boundary. Give the exact position a
      // chance to arrive before applying the bounded nearest-frame fallback.
      const contains = ranges.some(range => requested >= range.start && requested <= range.end);
      if (!contains && Date.now()-startedAt < Math.min(1_000,timeoutMs/3)) return;
      const actual = resolveSeekableTarget(ranges, requested,tolerance,preference);
      if (actual === undefined) return;
      // An already displayed paused frame need not generate another callback.
      if(!video.seeking&&video.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA&&video.videoWidth>0&&Math.abs(video.currentTime-actual)<.025){finish(video.currentTime);return;}
      video.removeEventListener("seeked", onSeeked);
      video.addEventListener("seeked", seekComplete);
      try {
        seekingStarted=true;
        selectedTarget=actual;
        initialFrames=decodedCount();
        seekIssuedAt = Date.now();
        if (frameId === undefined) watchFrame();
        video.currentTime = actual;
        if (shouldResume()) void video.play().catch(() => undefined);
        if (!video.seeking && Math.abs(video.currentTime - actual) <= 0.1) onSeeked();
      } catch (error) {
        finish(undefined, error instanceof Error ? error : new Error(String(error)));
      }
    };
    const poll = window.setInterval(attempt, 100);
    const timeout = window.setTimeout(()=>finish(undefined,new Error("Historical seek timed out before a decoded frame was ready")),timeoutMs);
    video.addEventListener("error", onError, { once: true });
    video.addEventListener("loadeddata", onSeeked);
    signal?.addEventListener("abort", onAbort, { once: true });
    // Native HLS can withhold seekable ranges while paused. Starting playback
    // only after a range exists creates a circular wait on iOS.
    attempt();
    if (!settled && !seekingStarted && shouldResume() && !signal?.aborted) void video.play().catch(() => undefined);
  });
}
