const PEER_CONFIG: RTCConfiguration = {
  bundlePolicy: "max-bundle",
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
  ],
};

type SignalMessage = { type?: string; value?: string };

export class Go2RtcWebRtcSession extends EventTarget {
  private peer?: RTCPeerConnection;
  private socket?: WebSocket;
  private stream?: MediaStream;
  private candidates: RTCIceCandidateInit[] = [];
  private disconnectTimer?: number;
  private destroyed = false;
  private failureSent = false;
  private video: HTMLVideoElement;
  private cancelConnect?: () => void;

  constructor(video: HTMLVideoElement) { super(); this.video = video; }

  async moveTo(video: HTMLVideoElement, autoplay = true, detachPrevious = true): Promise<void> {
    if (!this.stream || this.destroyed) throw new Error("WebRTC candidate is no longer available");
    const previous = this.video;
    if (detachPrevious && previous !== video && previous.srcObject === this.stream) previous.srcObject = null;
    this.video = video;
    video.playsInline = true;
    video.srcObject = this.stream;
    if (autoplay) await video.play().catch(() => undefined);
    else video.pause();
  }

  async connect(url: string, autoplay = true, signal?: AbortSignal): Promise<void> {
    this.destroy();
    this.destroyed = false;
    this.failureSent = false;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const peer = new RTCPeerConnection(PEER_CONFIG);
    const socket = new WebSocket(url);
    const stream = new MediaStream();
    this.peer = peer;
    this.socket = socket;
    this.stream = stream;
    const current = () => !this.destroyed && this.peer === peer;

    peer.addTransceiver("video", { direction: "recvonly" });
    peer.addTransceiver("audio", { direction: "recvonly" });
    peer.onicecandidate = ({ candidate }) => {
      if (!current() || socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "webrtc/candidate", value: candidate?.candidate ?? "" }));
    };

    await new Promise<void>((resolve, reject) => {
      let answered = false;
      let videoReady = false;
      let settled = false;
      let timer:number;
      const mediaReady = () => { videoReady=true; cleanupMediaListeners(); maybeFinish(); };
      const cleanupMediaListeners=()=>{this.video.removeEventListener("loadeddata",mediaReady);this.video.removeEventListener("playing",mediaReady);};
      const maybeFinish=()=>{if(answered&&videoReady)finish();};
      const finish = (error?: Error) => {
        if(settled)return;
        settled=true;
        window.clearTimeout(timer);
        cleanupMediaListeners();
        signal?.removeEventListener("abort", abort);
        this.cancelConnect = undefined;
        if (error) reject(error);
        else resolve();
      };
      timer = window.setTimeout(() => finish(new Error("go2rtc WebRTC did not produce a video frame")), 8000);
      const abort = () => finish(new DOMException("Aborted", "AbortError"));
      this.cancelConnect = abort;
      signal?.addEventListener("abort", abort, { once: true });

      peer.ontrack = ({ track }) => {
        if (!current()) { track.stop(); return; }
        if (!stream.getTracks().some((existing) => existing.id === track.id)) stream.addTrack(track);
        if (this.video.srcObject !== stream) this.video.srcObject = stream;
        this.video.playsInline = true;
        if(track.kind==="video"){
          track.addEventListener("ended",()=>this.fail("WebRTC video track ended"),{once:true});
          if(this.video.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA&&(!autoplay||!this.video.paused))mediaReady();
          else{
            this.video.addEventListener(autoplay?"playing":"loadeddata",mediaReady,{once:true});
          }
        }
        if(autoplay)void this.video.play().catch(() => undefined);else this.video.pause();
      };
      socket.onerror = () => finish(new Error("Unable to connect to the Frigate go2rtc WebSocket"));
      socket.onclose = () => {
        if (!settled) finish(new Error("Frigate go2rtc closed before video started"));
        else this.fail("Frigate go2rtc signaling connection closed");
      };
      socket.onopen = async () => {
        try {
          const offer = await peer.createOffer();
          if (!current()) return;
          await peer.setLocalDescription(offer);
          if (!current()) return;
          socket.send(JSON.stringify({ type: "webrtc/offer", value: offer.sdp ?? "" }));
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      };
      socket.onmessage = async ({ data }) => {
        if (!current()) return;
        try {
          const message = JSON.parse(String(data)) as SignalMessage;
          if (message.type === "webrtc/answer" && message.value) {
            await peer.setRemoteDescription({ type: "answer", sdp: message.value });
            if (!current()) return;
            for (const candidate of this.candidates.splice(0)) await peer.addIceCandidate(candidate);
            answered = true;
            maybeFinish();
          } else if (message.type === "webrtc/candidate" && message.value) {
            const candidate = { candidate: message.value, sdpMid: "0" };
            if (peer.remoteDescription) await peer.addIceCandidate(candidate);
            else this.candidates.push(candidate);
          }
        } catch (error) {
          if (!answered) finish(error instanceof Error ? error : new Error(String(error)));
        }
      };
      peer.oniceconnectionstatechange = () => {
        if (current() && peer.iceConnectionState === "failed") finish(new Error("WebRTC ICE connection failed"));
      };
    }).catch((error) => {
      this.destroy();
      throw error;
    });
    peer.oniceconnectionstatechange=()=>{
      const state=peer.iceConnectionState;
      if(state==="connected"||state==="completed"){window.clearTimeout(this.disconnectTimer);this.disconnectTimer=undefined;}
      else if(state==="failed")this.fail("WebRTC ICE connection failed");
      else if(state==="disconnected"&&!this.disconnectTimer)this.disconnectTimer=window.setTimeout(()=>{if(peer.iceConnectionState==="disconnected")this.fail("WebRTC remained disconnected");},5000);
    };
  }

  private fail(reason:string):void{if(this.destroyed||this.failureSent)return;this.failureSent=true;this.dispatchEvent(new CustomEvent("failure",{detail:{reason}}));}

  destroy(): void {
    this.destroyed = true;
    this.cancelConnect?.(); this.cancelConnect = undefined;
    window.clearTimeout(this.disconnectTimer); this.disconnectTimer=undefined;
    this.socket?.close();
    this.peer?.close();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.video.srcObject === this.stream) this.video.srcObject = null;
    this.socket = undefined;
    this.peer = undefined;
    this.stream = undefined;
    this.candidates = [];
  }
}
