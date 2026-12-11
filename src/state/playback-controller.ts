import type { Mode } from "../types";

export type PlaybackPhase = "idle" | "resolving" | "loading" | "playing" | "paused" | "scrubbing" | "gap" | "recovering" | "suspended" | "detached";
export interface PlaybackOperation {
  readonly id: number;
  readonly signal: AbortSignal;
  readonly camera: string;
  readonly mode: Mode;
  readonly timestamp: number;
}

export interface PlaybackSnapshot {
  mode: Mode; camera: string; timestamp: number; paused: boolean; muted: boolean;
  phase: PlaybackPhase;
}

export class PlaybackController extends EventTarget {
  private state: PlaybackSnapshot;
  private video?: HTMLVideoElement;
  private initializationCount = 0;
  private revision = 0;
  private request?: AbortController;

  constructor(camera: string, timestamp = Date.now() / 1000) {
    super();
    this.state = { mode: "live", camera, timestamp, paused: false, muted: true, phase: "idle" };
  }
  attach(video: HTMLVideoElement): void {
    if (this.video === video) return;
    if (this.video) throw new Error("PlaybackController cannot replace its persistent video element");
    this.video = video; this.initializationCount++;
    video.playsInline = true; video.muted = this.state.muted;
  }
  get element(): HTMLVideoElement | undefined { return this.video }
  get snapshot(): Readonly<PlaybackSnapshot> { return { ...this.state } }
  get attachmentCount(): number { return this.initializationCount }
  updateTimestamp(timestamp: number): void {
    if (!Number.isFinite(timestamp) || timestamp === this.state.timestamp) return;
    this.state.timestamp = timestamp; this.changed();
  }
  setMode(mode: Mode): void { if (this.state.mode !== mode) { this.state.mode = mode; this.changed(); } }
  /** Every new intent synchronously revokes the previous operation's ownership. */
  begin(phase: PlaybackPhase): PlaybackOperation {
    this.cancel();
    this.request = new AbortController();
    this.state.phase = phase;
    this.changed();
    return { id: this.revision, signal: this.request.signal, camera: this.state.camera, mode: this.state.mode, timestamp: this.state.timestamp };
  }
  owns(operation: PlaybackOperation): boolean {
    return operation.id === this.revision && !operation.signal.aborted;
  }
  transition(operation: PlaybackOperation, phase: PlaybackPhase): boolean {
    if (!this.owns(operation)) return false;
    this.state.phase = phase; this.changed(); return true;
  }
  cancel(phase?: PlaybackPhase): void {
    this.revision++; this.request?.abort(); this.request = undefined;
    if (phase) { this.state.phase = phase; this.changed(); }
  }
  setTimestamp(timestamp: number): void { this.setMode("history"); this.updateTimestamp(timestamp); }
  goLive(): void { this.cancel(); this.state.mode = "live"; this.state.timestamp = Date.now() / 1000; this.changed(); }
  setCamera(camera: string): void { if (camera !== this.state.camera) this.cancel(); this.state.camera = camera; this.changed(); }
  setPaused(paused: boolean): void { this.state.paused = paused; if (this.state.phase === "playing" || this.state.phase === "paused") this.state.phase = paused ? "paused" : "playing"; this.changed(); }
  setMuted(muted: boolean): void { this.state.muted = muted; if (this.video) this.video.muted = muted; this.changed(); }
  private changed(): void { this.dispatchEvent(new CustomEvent("change", { detail: this.snapshot })); }
}
