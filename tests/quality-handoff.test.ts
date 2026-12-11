import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {QualityHandoff} from "../src/player/quality-handoff";
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>resolve=done);return{promise,resolve};};
describe("decoded quality handoff",()=>{
  beforeEach(()=>{
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame",(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),16));
    vi.stubGlobal("cancelAnimationFrame",(id:number)=>clearTimeout(id));
  });
  afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();vi.unstubAllGlobals();});
  function fixture(){
    const viewport=document.createElement("div"),main=document.createElement("video");
    main.muted=false;main.style.transform="scale(2)";viewport.append(main);document.body.append(viewport);
    const source={destroy:vi.fn()},controller=new AbortController();
    const handoff=new QualityHandoff(()=>source as any);
    const options={main,viewport,signal:controller.signal,prepare:vi.fn().mockResolvedValue(undefined),
      promote:vi.fn().mockResolvedValue(undefined),rollback:vi.fn().mockResolvedValue(undefined),hold:vi.fn()};
    return{viewport,main,source,controller,handoff,options};
  }
  it("keeps the main feed until candidate decoding, always mutes the candidate, and removes it after main verification",async()=>{
    const f=fixture(),decoded=deferred(),painted=deferred();
    f.options.prepare.mockReturnValue(decoded.promise);f.options.promote.mockReturnValue(painted.promise);
    const pending=f.handoff.run(f.options);
    const candidate=f.viewport.querySelector(".quality-candidate") as HTMLVideoElement;
    expect(candidate.muted).toBe(true);expect(candidate.defaultMuted).toBe(true);
    expect(candidate.style.opacity).toBe("0.001");expect(f.main.muted).toBe(false);
    await vi.advanceTimersByTimeAsync(500);expect(f.options.promote).not.toHaveBeenCalled();
    decoded.resolve();await vi.advanceTimersByTimeAsync(40);
    expect(candidate.style.opacity).toBe("1");expect(candidate.style.transform).toBe("scale(2)");
    expect(f.options.promote).toHaveBeenCalledOnce();expect(candidate.isConnected).toBe(true);
    painted.resolve();await pending;
    expect(candidate.isConnected).toBe(false);expect(f.source.destroy).toHaveBeenCalledOnce();expect(f.main.isConnected).toBe(true);
  });
  it("cleans a canceled slow candidate without promoting or touching the main feed",async()=>{
    const f=fixture();f.options.prepare.mockReturnValue(new Promise(()=>undefined));
    const pending=f.handoff.run(f.options),assertion=expect(pending).rejects.toMatchObject({name:"AbortError"});
    f.controller.abort();await assertion;
    expect(f.options.promote).not.toHaveBeenCalled();expect(f.options.rollback).not.toHaveBeenCalled();
    expect(f.viewport.querySelector(".quality-candidate")).toBeNull();expect(f.main.isConnected).toBe(true);
  });
  it("keeps the decoded candidate visible through a failed promotion and rollback",async()=>{
    const f=fixture(),rollback=deferred();
    f.options.promote.mockRejectedValue(new Error("main decoder failed"));f.options.rollback.mockReturnValue(rollback.promise);
    const pending=f.handoff.run(f.options),assertion=expect(pending).rejects.toThrow("main decoder failed");
    await vi.advanceTimersByTimeAsync(40);
    expect(f.options.rollback).toHaveBeenCalledOnce();expect(f.viewport.querySelector(".quality-candidate")).not.toBeNull();
    rollback.resolve();await assertion;expect(f.options.hold).not.toHaveBeenCalled();
    expect(f.viewport.querySelector(".quality-candidate")).toBeNull();
  });
  it("preserves a verified still if both promotion and rollback fail",async()=>{
    const f=fixture();f.options.promote.mockRejectedValue(new Error("offline"));f.options.rollback.mockRejectedValue(new Error("offline"));
    const pending=f.handoff.run(f.options),assertion=expect(pending).rejects.toThrow("offline");
    await vi.advanceTimersByTimeAsync(40);await assertion;expect(f.options.hold).toHaveBeenCalledOnce();
    expect(f.viewport.querySelector(".quality-candidate")).toBeNull();
  });
  it("aborts the decoder lifetime on timeout so late work cannot reopen a candidate",async()=>{
    const f=fixture();let lifetime!:AbortSignal;
    f.options.prepare.mockImplementation(async(_source:any,_video:any,signal:AbortSignal)=>{
      lifetime=signal;await new Promise(()=>undefined);
    });
    const pending=f.handoff.run(f.options),assertion=expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(90_001);await assertion;
    expect(lifetime.aborted).toBe(true);expect(f.options.promote).not.toHaveBeenCalled();
    expect(f.viewport.querySelector(".quality-candidate")).toBeNull();
  });
});
