import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TalkSession } from "../src/talk/talk-session";
import { talkWebSocketUrl } from "../src/talk/talk-url";
import type { Hass } from "../src/types";

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  onopen: any; onclose: any; onerror: any; onmessage: any;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; });
  constructor(readonly url: string) { Socket.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(type: string, value: string) { this.onmessage?.({ data: JSON.stringify({ type, value }) }); }
}
class Peer {
  static all: Peer[] = [];
  connectionState = "new"; iceConnectionState = "new";
  onconnectionstatechange: any; oniceconnectionstatechange: any; onicecandidate: any;
  direction = "sendonly";
  addTransceiver = vi.fn();
  getTransceivers = () => [{ currentDirection: this.direction }];
  createOffer = vi.fn(async () => ({ type: "offer", sdp: "offer" }));
  setLocalDescription = vi.fn(async () => undefined);
  setRemoteDescription = vi.fn(async (): Promise<void> => undefined);
  addIceCandidate = vi.fn(async () => undefined);
  close = vi.fn(() => { this.connectionState = "closed"; });
  constructor() { Peer.all.push(this); }
  state(value: string) { this.connectionState = this.iceConnectionState = value; this.onconnectionstatechange?.(); this.oniceconnectionstatechange?.(); }
}
const flush = async () => { for (let i=0;i<15;i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value:T)=>void; const promise = new Promise<T>(r=>resolve=r); return {promise,resolve}; }
function microphone() {
  const track = { kind:"audio", readyState:"live", enabled:true, onended:null, stop:vi.fn() };
  const stream = { getTracks:()=>[track], getAudioTracks:()=>[track] } as unknown as MediaStream;
  return { track, stream };
}
const sessions: TalkSession[] = [];
const session = () => { const result = new TalkSession(); sessions.push(result); return result; };
let mic: ReturnType<typeof microphone>, gum: ReturnType<typeof vi.fn>;
async function connect(talk = session()) {
  await talk.start(async () => "wss://example.test/go2rtc/api/ws?media=microphone");
  const ws = Socket.all.at(-1)!, pc = Peer.all.at(-1)!;
  ws.open(); await flush(); ws.message("webrtc/answer","answer"); await flush(); pc.state("connected");
  return { talk,ws,pc };
}

beforeEach(() => {
  vi.useFakeTimers(); Peer.all=[]; Socket.all=[];
  mic = microphone(); gum = vi.fn().mockResolvedValue(mic.stream);
  vi.stubGlobal("navigator", { mediaDevices:{getUserMedia:gum} });
  vi.stubGlobal("RTCPeerConnection", Peer); vi.stubGlobal("WebSocket", Socket);
});
afterEach(() => { sessions.splice(0).forEach(t=>t.stop()); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("microphone-only talk core", () => {
  it("uses the standalone card's mono microphone constraints, sendonly transport and tap-stop cleanup", async () => {
    const {talk,pc,ws} = await connect();
    expect(gum).toHaveBeenCalledWith({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false,channelCount:1},video:false});
    expect(pc.addTransceiver).toHaveBeenCalledExactlyOnceWith(mic.track,{direction:"sendonly"});
    expect(talk.status.phase).toBe("talking");
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({type:"webrtc/offer",value:"offer"});
    talk.stop();
    expect(mic.track.enabled).toBe(false); expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(pc.close).toHaveBeenCalledOnce(); expect(ws.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not claim talking before the answer and peer connection", async () => {
    const talk=session(); await talk.start(async()=>"wss://example.test");
    const pc=Peer.all[0],ws=Socket.all[0]; ws.open(); await flush();
    pc.state("connected"); expect(talk.status.phase).toBe("connecting");
    ws.message("webrtc/answer","answer"); await flush(); expect(talk.status.phase).toBe("talking");
  });
  it("rejects a camera that does not negotiate outgoing audio", async () => {
    const talk=session(); await talk.start(async()=>"wss://example.test");
    Peer.all[0].direction="inactive"; Socket.all[0].open(); await flush();
    Socket.all[0].message("webrtc/answer","answer"); await flush();
    expect(talk.status.phase).toBe("error"); expect(mic.track.stop).toHaveBeenCalledOnce();
  });
  it("stops permission results arriving after cancellation without opening a socket", async () => {
    const pending=deferred<MediaStream>(); gum.mockReturnValueOnce(pending.promise);
    const talk=session(),start=talk.start(async()=>"wss://example.test");
    talk.stop(); pending.resolve(mic.stream); await start;
    expect(mic.track.stop).toHaveBeenCalledOnce(); expect(Socket.all).toHaveLength(0); expect(talk.status.phase).toBe("idle");
  });
  it("ignores a stale permission result after a new user request", async () => {
    const pending=deferred<MediaStream>(),old=microphone(); gum.mockReturnValueOnce(pending.promise);
    const talk=session(),first=talk.start(async()=>"wss://old.test"); talk.stop();
    await connect(talk); pending.resolve(old.stream); await first;
    expect(old.track.stop).toHaveBeenCalledOnce(); expect(mic.track.stop).not.toHaveBeenCalled(); expect(talk.status.phase).toBe("talking");
  });
  it("cannot open a socket after canceled URL signing", async () => {
    const signed=deferred<string>(),talk=session(),start=talk.start(()=>signed.promise);
    await flush(); talk.stop(); signed.resolve("wss://example.test"); await start;
    expect(Socket.all).toHaveLength(0); expect(mic.track.stop).toHaveBeenCalledOnce();
  });
  it("a late old socket-open callback cannot clear the new connection timeout", async () => {
    const talk=session(); await talk.start(async()=>"wss://old.test");
    const lateOpen=Socket.all[0].onopen; talk.stop();
    gum.mockResolvedValueOnce(microphone().stream); await talk.start(async()=>"wss://new.test");
    await lateOpen(); await vi.advanceTimersByTimeAsync(5_000);
    expect(talk.status.phase).toBe("error"); expect(talk.status.reason).toContain("open timed out");
  });
  it("deduplicates starts and hands microphone ownership to another card", async () => {
    const {talk:first,pc}=await connect();
    await first.start(async()=>"wss://example.test"); expect(gum).toHaveBeenCalledOnce();
    const nextMic=microphone(); gum.mockResolvedValueOnce(nextMic.stream); const {talk:second}=await connect();
    expect(first.status.phase).toBe("idle"); expect(pc.close).toHaveBeenCalledOnce(); expect(second.status.phase).toBe("talking");
  });
  it("times out unopened signaling and releases the microphone without automatic restart", async () => {
    const talk=session(); await talk.start(async()=>"wss://example.test");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(talk.status.phase).toBe("error"); expect(mic.track.stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(120_000); expect(gum).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds connected signaling that never completes ICE", async () => {
    const talk=session(); await talk.start(async()=>"wss://example.test"); Socket.all[0].open(); await flush();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(talk.status.phase).toBe("error"); expect(Peer.all[0].close).toHaveBeenCalledOnce();
  });
  it("keeps the original two-minute hard limit", async () => {
    const {talk}=await connect(); await vi.advanceTimersByTimeAsync(120_000);
    expect(talk.active).toBe(false); expect(talk.status.message).toContain("time limit"); expect(mic.track.stop).toHaveBeenCalledOnce();
  });
  it("cleans up a microphone permission request that outlives the hard limit", async () => {
    const pending=deferred<MediaStream>(); gum.mockReturnValueOnce(pending.promise);
    const talk=session(),start=talk.start(async()=>"wss://example.test");
    await vi.advanceTimersByTimeAsync(120_000); pending.resolve(mic.stream); await start;
    expect(talk.status.phase).toBe("idle"); expect(mic.track.stop).toHaveBeenCalledOnce(); expect(Socket.all).toHaveLength(0);
  });
  it("allows a brief ICE interruption then stops after a sustained interruption", async () => {
    const {talk,pc}=await connect(); pc.state("disconnected"); await vi.advanceTimersByTimeAsync(2_000);
    pc.state("connected"); await vi.advanceTimersByTimeAsync(2_000); expect(talk.status.phase).toBe("talking");
    pc.state("disconnected"); await vi.advanceTimersByTimeAsync(3_000);
    expect(talk.status.phase).toBe("error"); expect(mic.track.stop).toHaveBeenCalledOnce();
  });
  it("queues candidates until the remote answer and tears down signaling errors", async () => {
    const talk=session(); await talk.start(async()=>"wss://example.test");
    const pc=Peer.all[0],ws=Socket.all[0]; ws.open(); await flush(); ws.message("webrtc/candidate","candidate"); await flush();
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    ws.message("webrtc/answer","answer"); await flush();
    expect(pc.addIceCandidate).toHaveBeenCalledExactlyOnceWith({candidate:"candidate",sdpMid:"0"});
    ws.message("error","No compatible audio"); await flush(); expect(talk.status.phase).toBe("error");
  });
  it("rejects stale asynchronous answers without stopping the next connection", async () => {
    const talk=session(); await talk.start(async()=>"wss://old.test");
    const answer=deferred<void>(),old=Peer.all[0],ws=Socket.all[0];
    old.setRemoteDescription.mockReturnValueOnce(answer.promise); ws.open(); await flush(); ws.message("webrtc/answer","answer"); await flush();
    talk.stop(); const newMic=microphone(); gum.mockResolvedValueOnce(newMic.stream); await connect(talk);
    answer.resolve(); await flush(); expect(talk.status.phase).toBe("talking"); expect(newMic.track.stop).not.toHaveBeenCalled();
  });
  it("reports denied permission without technical errors over the feed", async () => {
    gum.mockRejectedValueOnce(new DOMException("denied","NotAllowedError"));
    const talk=session(); await talk.start(async()=>"wss://example.test");
    expect(talk.status.message).toBe("Microphone permission denied. Allow access, then retry.");
    expect(Socket.all).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });
  it("releases active tracks on socket closure and does not re-open the microphone", async () => {
    const {talk,ws}=await connect(); ws.onclose(); await vi.advanceTimersByTimeAsync(180_000);
    expect(talk.status.phase).toBe("error"); expect(gum).toHaveBeenCalledOnce(); expect(mic.track.stop).toHaveBeenCalledOnce();
  });
});

describe("talk URLs", () => {
  it("retains the standalone /go2rtc proxy configuration", async () => {
    const url=await talkWebSocketUrl({go2rtc_url:"/go2rtc",stream_name:"doorbell_talk"},undefined,"frigate","https://ha.test");
    expect(url).toBe("wss://ha.test/go2rtc/api/ws?src=doorbell_talk&media=microphone");
  });
  it("signs the entire HA microphone-only query and preserves its signature", async () => {
    const callWS=vi.fn(async()=>({path:"/api/frigate/front/go2rtc/ws/api/ws?src=doorbell_talk&media=microphone&authSig=test"}));
    const url=await talkWebSocketUrl({stream_name:"doorbell_talk"},{callWS:callWS as Hass["callWS"],callApi:vi.fn()},"front","https://ha.test");
    expect(callWS).toHaveBeenCalledWith({type:"auth/sign_path",path:"/api/frigate/front/go2rtc/ws/api/ws?src=doorbell_talk&media=microphone",expires:180});
    expect(url).toContain("&authSig=test"); expect(url).toMatch(/^wss:/);
  });
  it("rejects credential URLs, insecure proxies and missing streams", async () => {
    await expect(talkWebSocketUrl({go2rtc_url:"https://u:p@example.test",stream_name:"talk"},undefined,"frigate","https://ha.test")).rejects.toThrow("credentials");
    await expect(talkWebSocketUrl({go2rtc_url:"http://example.test",stream_name:"talk"},undefined,"frigate","https://ha.test")).rejects.toThrow("secure");
    await expect(talkWebSocketUrl({stream_name:""})).rejects.toThrow("stream_name");
  });
});
