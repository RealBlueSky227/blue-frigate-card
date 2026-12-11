import type { ExportJob } from "../types";
import { FrigateApi } from "../api/frigate-api";
import { waitForMediaReady } from "../player/frame-health";
import { verifiedSeek } from "../player/seek-verifier";

export async function fetchRecordingJpeg(url:string,signal?:AbortSignal):Promise<Blob|undefined>{
  if(signal?.aborted)throw new DOMException("Aborted","AbortError");
  const controller=new AbortController();
  const abort=()=>controller.abort();
  const timer=setTimeout(abort,2_000);
  signal?.addEventListener("abort",abort,{once:true});
  try{
    const response=await fetch(url,{signal:controller.signal,credentials:"same-origin"}).catch(error=>{
      if(signal?.aborted)throw error;
      return undefined;
    });
    if(!response)return;
    const type=response.headers.get("Content-Type")?.split(";")[0];
    // An upstream Frigate gap is JSON. A missing HA route is a plain 404,
    // which allows older installations to fall back to the recording clip.
    if(response.status===404&&type==="application/json")throw new Error("No recording JPEG at this time");
    if(!response.ok||type!=="image/jpeg")return;
    const blob=await response.blob();
    return blob.size?blob:undefined;
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener("abort",abort);
  }
}

export async function screenshot(video: HTMLVideoElement, fallbackUrl?: string): Promise<Blob> {
  try {
    const canvas = document.createElement("canvas"); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    if (!canvas.width || !canvas.height) throw new Error("Video frame is not ready");
    canvas.getContext("2d")!.drawImage(video, 0, 0); return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Canvas export failed")), "image/jpeg", 0.92));
  } catch (error) {
    if(!fallbackUrl)throw error;
    const response = await fetch(fallbackUrl, { credentials: "same-origin" }); if (!response.ok) throw new Error("Server-side screenshot failed"); return response.blob();
  }
}

export async function waitForDecodedPreview(video:HTMLVideoElement,seekSeconds:number,signal?:AbortSignal,timeoutMs=12_000):Promise<number>{
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal?.addEventListener("abort",abort,{once:true});
  const timer=setTimeout(abort,timeoutMs);
  try{
    if(signal?.aborted)throw new DOMException("Aborted","AbortError");
    // A pending Safari play() promise must never block metadata, seeking, or
    // cancellation. Start its decoder before waiting for preload metadata.
    void video.play().catch(()=>undefined);
    await waitForMediaReady(video,controller.signal,timeoutMs);
    if(controller.signal.aborted)throw new DOMException("Aborted","AbortError");
    const target=Math.min(Math.max(0,seekSeconds),Number.isFinite(video.duration)?Math.max(0,video.duration-.05):seekSeconds);
    return await verifiedSeek(video,target,controller.signal,timeoutMs,true);
  }catch(error){
    if(controller.signal.aborted&&!signal?.aborted)throw new DOMException("Preview decoding timed out","TimeoutError");
    throw error;
  }finally{
    clearTimeout(timer);signal?.removeEventListener("abort",abort);video.pause();
  }
}

export async function screenshotFromVideoUrl(url:string,seekSeconds=1,timeoutMs=12_000,signal?:AbortSignal):Promise<Blob>{
  const video=document.createElement("video");
  video.muted=true;video.playsInline=true;video.preload="auto";video.crossOrigin="anonymous";
  // Keep the muted decoder inside the viewport so WebKit does not suspend an
  // offscreen video. The UI displays only the captured full-frame image.
  video.setAttribute("aria-hidden","true");video.tabIndex=-1;
  video.style.cssText="position:fixed;width:2px;height:2px;left:0;bottom:0;opacity:.01;pointer-events:none";
  document.body.append(video);
  try{
    video.src=url;video.load();
    await waitForDecodedPreview(video,seekSeconds,signal,timeoutMs);
    const canvas=document.createElement("canvas");canvas.width=video.videoWidth;canvas.height=video.videoHeight;if(!canvas.width||!canvas.height)throw new Error("Authenticated recording frame is empty");canvas.getContext("2d")!.drawImage(video,0,0);return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("Canvas export failed")),"image/jpeg",.85));
  }finally{video.pause();video.removeAttribute("src");video.load();video.remove();}
}

export async function waitForExport(api: FrigateApi, id: string, signal?: AbortSignal, timeoutMs=120_000): Promise<ExportJob> {
  const deadline=Date.now()+timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if(Date.now()>deadline)throw new Error("Frigate export timed out");
    const job = await api.exportJob(id); if (["complete","completed","failed","error"].includes(job.status.toLowerCase())) return job;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
