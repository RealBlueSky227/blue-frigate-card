/**
 * Microphone-only core adapted from the pre-existing talk-button-card implementation.
 * Keep this session separate from the persistent video/receive-audio transport.
 */
export type TalkPhase = "idle" | "requesting" | "connecting" | "talking" | "error";
export interface TalkStatus { phase: TalkPhase; message: string; reason?: string }
let activeSession: TalkSession | undefined;

const PEER_CONFIG: RTCConfiguration = {
  bundlePolicy: "max-bundle",
  iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }],
};
const LIMIT_MS = 120_000;

export class TalkSession extends EventTarget {
  status: TalkStatus = { phase: "idle", message: "Tap to talk" };
  private generation = 0;
  private stream?: MediaStream;
  private peer?: RTCPeerConnection;
  private socket?: WebSocket;
  private limitTimer?: ReturnType<typeof setTimeout>;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private socketTimer?: ReturnType<typeof setTimeout>;
  private disconnectTimer?: ReturnType<typeof setTimeout>;

  get active(): boolean { return ["requesting", "connecting", "talking"].includes(this.status.phase); }

  // Call directly from a user gesture; never acquire the microphone on reconnect.
  async start(resolveUrl: () => Promise<string>): Promise<void> {
    if (this.active) return;
    activeSession?.stop();
    activeSession = this;
    const generation = ++this.generation;
    const current = () => generation === this.generation && activeSession === this;
    this.setStatus("requesting", "Allow microphone access…");
    this.limitTimer = setTimeout(() => this.stop("Microphone off · time limit reached"), LIMIT_MS);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("microphone-unavailable");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
        video: false,
      });
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") throw new Error("No microphone audio track");
      track.onended = () => { if (current()) this.fail("Microphone track ended", "Microphone disconnected. Tap to retry."); };
      this.setStatus("connecting", "Connecting microphone…");
      this.startupTimer = setTimeout(() => this.fail("Talk signaling/ICE startup timed out"), 15_000);
      const url = await resolveUrl();
      if (!current()) return;
      const peer = this.peer = new RTCPeerConnection(PEER_CONFIG);
      peer.addTransceiver(track, { direction: "sendonly" });
      // No receiving audio/video transceivers or secondary media elements.
      const socket = this.socket = new WebSocket(url);
      let answered = false, offerSent = false;
      const incoming: RTCIceCandidateInit[] = [], outgoing: string[] = [];
      let messages = Promise.resolve();
      const send = (type: string, value: string) => {
        if (current() && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, value }));
      };
      const connected = () => {
        if (!current()) return;
        const state = peer.connectionState, ice = peer.iceConnectionState;
        if (state === "failed" || state === "closed" || ice === "failed" || ice === "closed") {
          this.fail("Talk peer failed: " + state + "/" + ice); return;
        }
        if (state === "disconnected" || ice === "disconnected") {
          if (!this.disconnectTimer) this.disconnectTimer = setTimeout(() => {
            if (current()) this.fail("Talk ICE did not recover within 3 seconds");
          }, 3_000);
          return;
        }
        if (answered && (state === "connected" || ice === "connected" || ice === "completed")) {
          clearTimeout(this.disconnectTimer); this.disconnectTimer = undefined;
          clearTimeout(this.startupTimer); this.startupTimer = undefined;
          this.setStatus("talking", "Microphone on · tap to stop");
        }
      };
      peer.onconnectionstatechange = connected;
      peer.oniceconnectionstatechange = connected;
      peer.onicecandidate = event => {
        if (!current()) return;
        const value = event.candidate?.candidate ?? "";
        if (offerSent) send("webrtc/candidate", value); else outgoing.push(value);
      };
      socket.onerror = () => { if (current()) this.fail("Talk WebSocket error"); };
      socket.onclose = () => { if (current()) this.fail("Talk WebSocket closed"); };
      this.socketTimer = setTimeout(() => this.fail("Talk WebSocket open timed out"), 5_000);
      socket.onopen = async () => {
        if (!current()) return;
        clearTimeout(this.socketTimer); this.socketTimer = undefined;
        try {
          const offer = await peer.createOffer();
          if (!current()) return;
          await peer.setLocalDescription(offer);
          if (!current()) return;
          send("webrtc/offer", offer.sdp ?? "");
          offerSent = true;
          outgoing.splice(0).forEach(value => send("webrtc/candidate", value));
        } catch (error) { if (current()) this.fail(String(error)); }
      };
      socket.onmessage = event => {
        // Preserve answer/candidate order, including slow setRemoteDescription.
        messages = messages.then(async () => {
          if (!current() || typeof event.data !== "string") return;
          const message = JSON.parse(event.data) as { type?: string; value?: string };
          if (message.type === "error") throw new Error(message.value || "go2rtc rejected talk");
          if (message.type === "webrtc/answer" && message.value) {
            await peer.setRemoteDescription({ type: "answer", sdp: message.value });
            if (!current()) return;
            const directions = peer.getTransceivers().map(item => item.currentDirection);
            if (!directions.some(direction => direction === "sendonly" || direction === "sendrecv"))
              throw new Error("Camera did not negotiate microphone audio");
            answered = true;
            for (const candidate of incoming.splice(0)) {
              if (!current()) return;
              await peer.addIceCandidate(candidate);
            }
            connected();
          } else if (message.type === "webrtc/candidate" && message.value) {
            const candidate = { candidate: message.value, sdpMid: "0" };
            if (answered) await peer.addIceCandidate(candidate); else incoming.push(candidate);
          }
        }).catch(error => { if (current()) this.fail(String(error)); });
      };
    } catch (error) {
      if (!current()) return;
      const denied = error instanceof DOMException && ["NotAllowedError", "SecurityError"].includes(error.name);
      const missing = error instanceof Error && error.message === "microphone-unavailable";
      this.fail(String(error), denied ? "Microphone permission denied. Allow access, then retry."
        : missing ? "Microphone access needs HTTPS and browser permission."
        : "Unable to start talk. Tap to retry.");
    }
  }

  stop(message = "Tap to talk"): void { this.release(); this.setStatus("idle", message); }

  private fail(reason: string, message = "Talk disconnected. Tap to retry."): void {
    this.release();
    // Signed WebSocket URLs must not appear in diagnostics.
    this.setStatus("error", message, reason.replace(/(?:wss?|https?):\/\/\S+/g, "[connection URL]"));
  }

  private release(): void {
    ++this.generation;
    if (activeSession === this) activeSession = undefined;
    clearTimeout(this.limitTimer); clearTimeout(this.startupTimer);
    clearTimeout(this.socketTimer); clearTimeout(this.disconnectTimer);
    this.limitTimer = this.startupTimer = this.socketTimer = this.disconnectTimer = undefined;
    this.stream?.getTracks().forEach(track => { track.onended = null; track.enabled = false; track.stop(); });
    this.stream = undefined;
    if (this.peer) {
      this.peer.onicecandidate = this.peer.oniceconnectionstatechange = this.peer.onconnectionstatechange = null;
      this.peer.close(); this.peer = undefined;
    }
    if (this.socket) {
      this.socket.onopen = this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
      this.socket.close(); this.socket = undefined;
    }
  }

  private setStatus(phase: TalkPhase, message: string, reason?: string): void {
    this.status = { phase, message, reason };
    this.dispatchEvent(new CustomEvent<TalkStatus>("change", { detail: this.status }));
  }
}
