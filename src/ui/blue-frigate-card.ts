import { LitElement, css, html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import type { CameraConfig, CameraStream, VideoQuality, OverlayGroup, CameraOverlay, CardConfig, Hass, RecordingSegment, RecordingSummaryDay, ReviewItem, TimeSpan, ZoomPreset } from "../types";
import { PlaybackController } from "../state/playback-controller";
import { FrigateApi } from "../api/frigate-api";
import { MetadataRepository } from "../api/metadata-repository";
import { SourceAdapter, type SourceFailure, type SourceFrame, type SourceKind } from "../player/source-adapter";
import { connectionLabel, RecoveryBackoff, type ConnectionPhase } from "../player/recovery";
import { FullscreenController } from "../fullscreen/fullscreen-controller";
import { TransformController } from "../gestures/transform-controller";
import { adjacentReview, localDayBounds, mergeTimeline, recordingAvailability, recordingsCoverTimestamp, retainTimelineEdges, timelineDisplaySpans, secondsForZoom, ZOOM_PRESETS } from "../timeline/model";
import { fetchRecordingJpeg, screenshot, screenshotFromVideoUrl } from "../media/export-screenshot";
import { estimatedRecordingBytes, fetchDownload, localDateTimeValue, parseLocalDateTime, validateDownloadRange } from "../media/download";
import { parseFrigateWsArray } from "../api/ha-frigate";
import { historicalTimestamp, isNearLive } from "../player/media-clock";
import { seekableRanges, verifiedSeek } from "../player/seek-verifier";
import { historicalVodWindow, HISTORY_LOAD_ERROR, resolveRecordingTarget, type ResolvedRecordingTarget } from "../player/history-window";
import { HistorySession, type HistoryWindow } from "../player/history-session";
import { HistoryTail } from "../player/history-tail";
import { overlayStyle, validateOverlayLayout } from "./overlay-layout";
import { QualityHandoff } from "../player/quality-handoff";
import { availableQuality, cameraStream, recordingCameras, reviewCamera, validateQualityConfig, type QualityRecordings } from "../player/camera-quality";
import { cancellable } from "../state/async-request";
import { calendarDays, monthBounds, monthKey, recordingDateStarts, shiftMonth, summaryRecordingDates } from "./calendar-model";
import { previewBucket, previewWarmBuckets } from "../preview/sampling";
import { timelinePrefetchRange } from "../timeline/prefetch";
import "./timeline-view";
import "./talk-control";
import type { TalkStatus } from "../talk/talk-session";

type LiveIntent = "initial" | "fallback" | "retry";
type DownloadMode = "menu"|"range"|"timeline"|"progress";
const SUSTAINED_HEALTH_MS = 20_000;
const WEBRTC_PROBE_MS = 60_000;
const CALENDAR_MONTH_LABEL = new Intl.DateTimeFormat(undefined,{month:"long",year:"numeric"});
const EMPTY_SPANS: TimeSpan[] = [];
interface CameraConnectionState {
  backoff: RecoveryBackoff;
  phase: ConnectionPhase;
  provider?: SourceKind;
  reason?: string;
  lastFrameAt?: number;
  connecting: boolean;
  healthySince?: number;
  probeTimer?: ReturnType<typeof setTimeout>;
  probing: boolean;
  probeGeneration: number;
  nextProbeAt?: number;
}
interface TimelinePayload { qualityRecordings?:QualityRecordings; recordings:RecordingSegment[]; reviews:Promise<ReviewItem[]|undefined> }
interface TimelineRequest {
  camera:string;
  after:number;
  before:number;
  result:Promise<TimelinePayload>;
}

@customElement("blue-frigate-card")
export class BlueFrigateCard extends LitElement {
  private readonly playback = new PlaybackController("");
  constructor() {
    super();
    this.playback.addEventListener("change", () => this.requestUpdate());
  }
  @property({ attribute: false }) hass?: Hass;
  @state() private config?: CardConfig;
  private get timestamp(): number { return this.playback.snapshot.timestamp; }
  private set timestamp(value: number) { this.playback.updateTimestamp(value); }
  private get mode(): "live" | "history" { return this.playback.snapshot.mode; }
  private set mode(value: "live" | "history") { this.playback.setMode(value); }
  private get camera(): string { return this.playback.snapshot.camera; }
  private set camera(value: string) { this.playback.setCamera(value); }
  @state() private activeQuality: VideoQuality = "sd";
  private preferredQuality: VideoQuality = "sd";
  @state() private qualityBusy?: VideoQuality;
  @state() private qualityNote = "";
  @state() private qualityDiagnostic = "";
  @state() private qualitySpans: Partial<Record<VideoQuality,TimeSpan[]>> = {};
  private qualityAbort?: AbortController;
  private qualityPromoting = false;
  private readonly qualityHandoff = new QualityHandoff();
  @state() private zoom: ZoomPreset = 15;
  @state() private spans: TimeSpan[] = [];
  @state() private busy = false;
  @state() private startupBufferPercent?: number;
  @state() private error = "";
  private get paused(): boolean { return this.playback.snapshot.paused; }
  private set paused(value: boolean) { this.playback.setPaused(value); }
  private get muted(): boolean { return this.playback.snapshot.muted; }
  private set muted(value: boolean) { this.playback.setMuted(value); }
  @state() private exporting = "";
  @state() private previewImageUrl = "";
  @state() private previewTimestamp = Date.now()/1000;
  @state() private historyHandoff = false;
  @state() private timelineThumbnails = new Map<string,string>();
  @state() private toolsOpen = false;
  @state() private isFullscreen = false;
  @state() private controlsCollapsed = false;
  @state() private calendarOpen = false;
  @state() private calendarMonth = monthKey();
  @state() private calendarRecordingDates = new Set<string>();
  @state() private calendarLoading = false;
  @state() private calendarMessage = "";
  @state() private keyframeUrl = "";
  @state() private warning = "";
  @state() private historicalDiagnostic = "";
  @state() private previewDiagnostic = "";
  @state() private talkDiagnostic?: TalkStatus;
  @state() private downloadOpen = false;
  @state() private downloadMode: DownloadMode = "menu";
  @state() private downloadStart = 0;
  @state() private downloadEnd = 0;
  @state() private downloadStartInput = "";
  @state() private downloadEndInput = "";
  @state() private downloadMessage = "";
  @state() private downloadProgress = 0;
  @query("video.media-video") private video!: HTMLVideoElement;
  @query(".shell") private shell!: HTMLElement;
  @query(".viewport") private viewport!: HTMLElement;
  private api?: FrigateApi;
  private metadata?: MetadataRepository;
  private metadataApi?: FrigateApi;
  private metadataCall?: Hass["callWS"];
  private metadataInstance?: string;
  private source?: SourceAdapter;
  private fullscreen?: FullscreenController;
  private transform?: TransformController;
  private resize?: ResizeObserver;
  private reviews: ReviewItem[] = [];
  private loadToken = 0;
  private timelineToken = 0;
  private timelineForegroundToken = 0;
  private timelineRequests = new Set<TimelineRequest>();
  private historyRequestToken = 0;
  private scrubTimer?: number;
  private previewTimer?: number;
  private clock?: number;
  private timelineLoadedAt = 0;
  private timelineReliable = false;
  private timelineCoverage?: {camera:string;after:number;before:number;fetchedAt:number};
  private lastReviewId?: string;
  private previewKey = "";
  private previewInFlight = false;
  private previewUrls = new Map<string,{url:string;expires:number}>();
  private previewRequestToken = 0;
  private previewAbort?: AbortController;
  private thumbnailUrls = new Map<string,{url:string;expires:number}>();
  private runtimeActive = false;
  private historyWindow?: HistoryWindow;
  private verifiedHistorySpan?: TimeSpan;
  private historySeekAbort?: AbortController;
  private readonly slowHistoryUntil = new Map<string, number>();
  private historyRollover = false;
  private readonly historyTail = new HistoryTail();
  private historyRolloverAfter = 0;
  private historyRecovery = new RecoveryBackoff();
  private historyHealthySince?: number;
  private historyTimelineRefreshAt = 0;
  private historyTimelineRefresh?: Promise<unknown>;
  private historyHandoffReleaseTimer?: number;
  private calendarToken = 0;
  private calendarRecordingStarts = new Map<string,number>();
  private calendarCoverageKey = "";
  private connections = new Map<string,CameraConnectionState>();
  private backgroundPrefetchTimer?: number;
  private calendarPrefetchTimer?: number;
  private previewWarmTimer?: number;
  private timelineWarmTimer?: number;
  private timelineWarmRequest?: Promise<unknown>;
  private timelineWarmTarget?: number;
  private previewWarmAbort?: AbortController;
  private backgroundPrefetchKey = "";
  private downloadPreviewTimer?: number;
  private downloadPreviewAbort?: AbortController;
  private downloadAbort?: AbortController;

  static styles = css`
    :host{display:block;--accent:#168bff;--surface:#282b2f;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#f7f7f7}
    ha-card{display:block;background:transparent;border:0;box-shadow:none}
    .shell{position:relative;display:flex;flex-direction:column;gap:18px;padding:18px 12px 22px;background:#0f0f10;border-radius:24px;overflow:hidden;box-shadow:0 4px 24px #0005;box-sizing:border-box}
    .shell.custom-fullscreen{position:fixed!important;inset:0!important;z-index:99999;width:100vw;height:var(--viewport-height,100dvh);max-width:none!important;border-radius:0;padding:0;gap:0;overflow:hidden;background:#000;box-shadow:none}
    .viewer-control.fullscreen-exit{position:absolute;z-index:24;left:max(24px,calc(env(safe-area-inset-left) + 12px));top:max(20px,calc(env(safe-area-inset-top) + 12px));width:48px;height:48px;background:#15171ae6}
    .camera-header{display:flex;justify-content:center;align-items:center;min-height:52px}.camera-select{max-width:min(100%,320px);min-width:180px;height:52px;padding:0 48px 0 22px;border:0;border-radius:18px;background:var(--surface);color:#fff;font:600 18px system-ui;text-align:center;box-sizing:border-box}
    button{font:inherit;color:white;border:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
    button ha-icon{display:block;flex:0 0 auto;line-height:0}
    .has-talk .status{bottom:70px;max-width:calc(100% - 24px)}
    .custom-fullscreen blue-talk-control{--talk-size:40px}
    .viewer-wrap{position:relative}.viewport{position:relative;width:100%;aspect-ratio:4/3;overflow:hidden;background:#000;border-radius:18px;touch-action:none}
    video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:center;will-change:transform;background:#000}.media-video{z-index:1}.keyframe{position:absolute;inset:0;z-index:2;width:100%;height:100%;object-fit:contain;background:#000;pointer-events:none}.keyframe-note,.scrub-note{position:absolute;z-index:6;left:12px;top:12px;padding:5px 8px;border-radius:8px;background:#050505b8;color:#fff;font:600 11px system-ui;pointer-events:none}
    .viewer-controls{position:absolute;right:14px;bottom:14px;z-index:8;display:flex;gap:8px}.viewer-control{width:46px;height:46px;padding:0;border-radius:50%;background:#0009;display:flex;align-items:center;justify-content:center;line-height:0;font-size:24px;touch-action:manipulation}.viewer-control:hover,.viewer-control:active,.viewer-control.active{background:#25282dee}
    .status{position:absolute;left:12px;bottom:12px;z-index:7;display:flex;align-items:center;gap:8px;max-width:calc(100% - 190px);min-height:28px;padding:5px 8px;border-radius:9px;background:#050505c9;color:#fff;font-size:11px;line-height:1.2}.status.error{color:#ffd5d2}.status button{padding:4px 7px;border-radius:7px;background:#ffffff20;font-size:11px;white-space:nowrap}.status-dot{width:7px;height:7px;flex:0 0 auto;border-radius:50%;background:#f5b942}.status.error .status-dot{background:#ff6961}.scrub-surface{position:absolute!important;inset:0!important;z-index:5!important;display:grid;place-items:center;width:100%!important;height:100%!important;overflow:hidden;background:#000;pointer-events:none}.scrub-frame{display:block!important;width:100%!important;height:100%!important;max-width:none!important;object-fit:contain!important;border:0!important;border-radius:0!important;background:#000}.scrub-note{top:auto;bottom:12px;left:50%;transform:translateX(-50%);white-space:nowrap}.detections{position:absolute;left:12px;top:12px;z-index:9;display:flex;gap:8px;pointer-events:none}.detection-badge{width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:0;background:#0009;color:#aeb4bb}.detection-badge.active{color:#fff;background:#0a84ffdd}.detection-badge ha-icon{--mdc-icon-size:22px}
    .control-drawer{display:contents}.control-drawer.collapsed{display:none}.timeline-panel{display:flex;flex-direction:column;gap:8px}.timeline-row{display:grid;grid-template-columns:minmax(0,1fr) 108px;gap:10px;align-items:stretch}.live{border-radius:18px;background:var(--surface);font-size:20px;font-weight:700}.live.active{background:#29323a}.live.active::before{content:"";display:inline-block;width:8px;height:8px;background:#ff3b30;border-radius:50%;margin-right:8px;vertical-align:2px}
    .playback{display:flex;justify-content:center;align-items:center;gap:10px}.transport.step{width:44px;height:44px;flex-shrink:0}.transport{flex-shrink:1}.transport{width:68px;height:68px;border-radius:50%;background:var(--surface);display:flex;align-items:center;justify-content:center;line-height:0;font-size:28px;padding:0}.transport.primary{width:82px;height:82px;font-size:32px}.transport:hover,.transport:active{background:#363a3f}
    .tools{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;padding:12px;border-radius:16px;background:#191a1c}.tools button{border:0;border-radius:14px;background:var(--surface);color:white;padding:10px 13px;font:inherit}.tools .selected{background:var(--accent)}.diagnostics{width:min(100%,520px);font-size:12px;color:#c9cdd2}.diagnostics summary{cursor:pointer;color:#fff}.diagnostics-grid{display:grid;grid-template-columns:max-content 1fr;gap:4px 10px;margin-top:9px;overflow-wrap:anywhere}.diagnostics-grid dt{color:#9299a1}.diagnostics-grid dd{margin:0}
    .scale-picker{display:flex;justify-content:center;gap:6px;margin-top:-10px}.scale-picker button{min-width:42px;padding:7px 9px;border-radius:13px;background:var(--surface);font-size:12px}.scale-picker .selected{background:var(--accent);font-weight:700}
    .bottom-nav{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:2px}.nav-action{position:relative;display:flex;min-width:0;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:10px 2px;background:transparent;color:white;border:0;font:600 12px system-ui}.nav-action ha-icon{--mdc-icon-size:27px}.nav-action:hover,.nav-action:active{color:#6db5ff}
    .calendar-backdrop{position:fixed;inset:0;z-index:100020;display:grid;place-items:center;padding:20px;background:#0009}.calendar-dialog{width:min(360px,calc(100vw - 28px));padding:16px;border-radius:20px;background:#202327;box-shadow:0 12px 40px #000b}.calendar-head{display:grid;grid-template-columns:42px 1fr 42px;align-items:center;text-align:center;margin-bottom:10px}.calendar-head button{width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#30343a}.calendar-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:5px}.calendar-message{min-height:18px;margin:4px 0 8px;text-align:center;color:#abb1b8;font-size:12px}.weekday{text-align:center;color:#aeb4bb;font-size:11px;padding:4px}.day{aspect-ratio:1;border-radius:50%;display:flex;align-items:center;justify-content:center;background:transparent}.day.recorded{background:#0a84ff;color:#fff;font-weight:700}.day.outside{color:#777}.day:disabled{opacity:.22;cursor:default}.day.recorded:disabled{opacity:.5}.day:not(:disabled):hover,.day:not(:disabled):active{background:#3ba0ff}
    .download-dialog{width:min(390px,calc(100vw - 28px));padding:18px;border-radius:20px;background:#202327;box-shadow:0 12px 40px #000b}.download-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}.download-title h3{margin:0;font-size:18px}.dialog-close{width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#30343a}.download-options{display:grid;gap:9px}.download-option{display:flex;align-items:center;gap:12px;width:100%;padding:14px;border-radius:14px;background:#30343a;text-align:left}.download-option ha-icon{--mdc-icon-size:25px;color:#69b5ff}.download-form{display:grid;gap:11px}.download-form label{display:grid;gap:5px;color:#c8cdd2;font-size:12px}.download-form input{width:100%;box-sizing:border-box;padding:11px;border:1px solid #ffffff24;border-radius:10px;background:#141619;color:#fff;font:inherit;color-scheme:dark}.download-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:5px}.download-actions button,.download-selection button{padding:10px 14px;border-radius:12px;background:#30343a}.download-actions .primary,.download-selection .primary{background:var(--accent);font-weight:700}.download-message{min-height:18px;color:#ffaaa5;font-size:12px}.download-progress{display:grid;gap:10px;text-align:center}.download-progress progress{width:100%;height:12px;accent-color:var(--accent)}.download-percent{font-size:28px;font-weight:700}.download-selection{display:flex;align-items:center;justify-content:center;gap:9px;flex-wrap:wrap;padding:10px 12px;border-radius:14px;background:#191a1c}.range-time{padding:7px 9px;border-radius:9px;background:#282b2f;font-size:12px}.range-time.start{border-left:4px solid #65b2ff}.range-time.end{border-left:4px solid #ffb45e}
    .custom-fullscreen .camera-header{position:absolute;z-index:20;top:max(8px,env(safe-area-inset-top));left:max(8px,env(safe-area-inset-left));right:max(8px,env(safe-area-inset-right));min-height:42px;pointer-events:none}.custom-fullscreen .camera-select{pointer-events:auto;height:42px;max-width:260px;min-width:150px;padding:0 16px;border-radius:16px;background:#15171acc;font-size:15px}.custom-fullscreen .viewer-wrap{width:100%;min-height:0;flex:1 1 auto;align-self:stretch}.custom-fullscreen .viewport{width:100%;height:100%;max-height:none;aspect-ratio:auto;border-radius:0}.custom-fullscreen .viewer-controls .viewer-control{width:40px;height:40px;font-size:21px}.custom-fullscreen .timeline-panel{flex:0 0 auto;gap:0}.custom-fullscreen .timeline-row{width:100%;grid-template-columns:minmax(0,1fr) 92px;gap:0;margin:0;background:#17191c}.custom-fullscreen blue-timeline{height:104px;border-radius:0}.custom-fullscreen .live{border-radius:0;font-size:16px}.custom-fullscreen .scale-picker{margin:0;padding:4px 0 calc(4px + env(safe-area-inset-bottom));background:#0d0d0e;z-index:7}.custom-fullscreen .scale-picker button{padding:5px 8px;min-width:38px}.custom-fullscreen .playback{position:absolute;z-index:12;left:50%;bottom:158px;transform:translateX(-50%);gap:10px}.custom-fullscreen .transport{width:44px;height:44px;font-size:20px;background:#15171acc}.custom-fullscreen .transport.primary{width:52px;height:52px;font-size:23px}.custom-fullscreen .bottom-nav,.custom-fullscreen .tools{display:none}.custom-fullscreen .detections{top:max(62px,calc(env(safe-area-inset-top) + 54px))}
    @media(max-width:520px){.shell{padding:12px 8px 18px;gap:14px;border-radius:18px}.camera-select{height:48px;min-width:0;width:100%;font-size:16px}.timeline-row{grid-template-columns:minmax(0,1fr) 88px;gap:7px}.live{font-size:17px}.playback{gap:8px}.transport{width:62px;height:62px}.transport.primary{width:76px;height:76px}}
    @media(orientation:landscape) and (max-height:600px){.custom-fullscreen .timeline-panel{position:absolute;z-index:11;left:max(10px,env(safe-area-inset-left));right:max(10px,env(safe-area-inset-right));bottom:max(8px,env(safe-area-inset-bottom));border-radius:14px;overflow:hidden;background:#111d;box-shadow:0 4px 20px #0009}.custom-fullscreen blue-timeline{height:74px}.custom-fullscreen .scale-picker{padding:3px 0}.custom-fullscreen .playback{bottom:116px}.custom-fullscreen .camera-header{top:max(5px,env(safe-area-inset-top))}}

    .quality-picker{display:flex;flex:0 0 auto}
    .quality-picker.detached{position:absolute;z-index:10}
    .viewer-controls .quality-picker .quality-toggle,.quality-picker.detached .quality-toggle{font:500 16px/1 system-ui;color:rgb(255 255 255 / .65)}
    .quality-toggle:disabled{opacity:.65;cursor:wait}
    .viewer-control:focus-visible{outline:2px solid white;outline-offset:2px}
    .viewer-controls .viewer-control,.quality-picker.detached .viewer-control{background:var(--overlay-bg,#0f121659);box-shadow:inset 0 0 0 1px #ffffff30}
    .detection-badge{background:var(--overlay-bg,#0f121659)}
    .detection-badge.active{background:#0a84ff99}
    .status{background:var(--overlay-bg,#0f12167a);font-size:11px;padding:5px 8px}
    .buffer-status{display:grid;gap:4px;min-width:104px}
    .buffer-status progress{width:100%;height:4px;accent-color:var(--accent)}
    .status button{min-height:32px}
    .timeline-footer{display:flex;justify-content:center;align-items:center;gap:8px 16px;flex-wrap:wrap}
    .quality-legend{display:inline-flex;align-items:center;gap:6px;color:#c8cdd2;font:10px system-ui;white-space:nowrap}
    .hd-swatch{display:inline-block;width:20px;height:3px;border-radius:2px;background:#76e8e1}
    .scale-picker{margin:0;gap:5px}
    .scale-picker button{min-width:36px;min-height:36px;padding:6px}
    .viewer-controls{align-items:center;justify-content:space-between;gap:8px;pointer-events:none;--talk-size:44px;--talk-background:var(--overlay-bg)}
    .control-group{display:flex;align-items:center;gap:6px;pointer-events:auto}
    .viewer-controls .viewer-control,.quality-picker.detached .viewer-control{width:44px;height:44px;font-size:22px}
    .custom-fullscreen blue-talk-control{--talk-size:44px}
    .shell{gap:12px}
    .playback{gap:8px}
    .transport{width:56px;height:56px}
    .transport.primary{width:66px;height:66px}
    .bottom-nav .nav-action{padding:6px 2px;gap:4px}
    .custom-fullscreen .timeline-footer{gap:4px 10px;background:#0d0d0e}
    .custom-fullscreen .quality-legend{font-size:9px}
    .custom-fullscreen .viewer-controls .viewer-control,.quality-picker.detached .viewer-control{width:44px;height:44px}
    .custom-fullscreen .shell{gap:0}
  `;

  setConfig(config: CardConfig): void {
    if (!config.cameras?.length) throw new Error("blue-frigate-card requires at least one camera");
    for (const camera of config.cameras) {
      validateQualityConfig(camera);
      validateOverlayLayout(camera.overlay_layout);
      if (camera.talk && (typeof camera.talk.stream_name !== "string" || !camera.talk.stream_name.trim()))
        throw new Error("Camera talk requires a dedicated stream_name");
      if (camera.talk?.go2rtc_url !== undefined && typeof camera.talk.go2rtc_url !== "string")
        throw new Error("Camera talk go2rtc_url must be a proxy URL");
    }
    const first=!this.config;
    if (!first) {
      this.cancelQualitySwitch();
      this.timelineToken++;
      this.timelineForegroundToken = 0;
      this.timelineRequests.clear();
      this.timelineReliable = false;
      this.timelineCoverage = undefined;
      this.qualitySpans = {};
    }
    this.config=config;
    if(first){this.camera=config.initial_camera??config.cameras[0].name;this.zoom=config.initial_zoom??15;this.controlsCollapsed=config.controls_collapsed??config.timeline_collapsed??false;}
    if(first)this.activeQuality=this.preferredQuality=this.logicalCamera().default_quality??"sd";
    this.api=new FrigateApi(config.frigate_url??""); this.requestUpdate();
  }
  getCardSize(): number { return 8; }
  static getConfigElement(): HTMLElement { return document.createElement("blue-frigate-card-editor"); }
  static getStubConfig(): CardConfig { return { cameras:[{name:"front_door",entity:"camera.front_door"}], demo:true }; }
  connectedCallback():void{super.connectedCallback();if(this.hasUpdated)void this.updateComplete.then(()=>this.setupRuntime());}
  protected firstUpdated(): void {this.setupRuntime();}
  private setupRuntime():void{
    if(this.runtimeActive||!this.playback||!this.video)return;
    this.runtimeActive=true;this.playback.attach(this.video);this.source=new SourceAdapter(this.video);this.source.addEventListener("failure",this.sourceFailure);this.source.addEventListener("frame",this.sourceFrame);
    this.fullscreen=new FullscreenController(this.shell);this.fullscreen.addEventListener("change",event=>this.isFullscreen=(event as CustomEvent<boolean>).detail);
    this.transform=new TransformController(this.viewport,this.video);this.resize=new ResizeObserver(()=>this.updateViewport());this.resize.observe(this.shell);
    window.visualViewport?.addEventListener("resize",this.updateViewport);window.addEventListener("orientationchange",this.updateViewport);window.addEventListener("online",this.connectionReturned);window.addEventListener("offline",this.connectionLost);window.addEventListener("pageshow",this.connectionReturned);document.addEventListener("visibilitychange",this.visibilityChanged);
    this.video.addEventListener("timeupdate",this.mediaTimeUpdate);this.video.addEventListener("ended",this.mediaEnded);
    this.clock=window.setInterval(()=>{
      if(this.mode==="live"){
        this.timestamp=Date.now()/1000;
        if(this.timestamp-this.timelineLoadedAt>=15)void this.loadTimeline();
        if(this.toolsOpen||this.connectionState(this.camera).phase!=="healthy")this.requestUpdate();
      }else if(!this.paused&&this.video.dataset.mode==="history"){
        this.refreshHistoricalTimeline(this.timestamp);
        this.mediaEnded();
      }
    },1000);
    void this.load(this.mode==="history");void this.loadTimeline();
  }
  disconnectedCallback(): void {
    this.cancelPlayback("detached");
    super.disconnectedCallback();this.runtimeActive=false;this.loadToken++;this.timelineToken++;this.historyRequestToken++;this.calendarToken++;this.previewRequestToken++;this.previewAbort?.abort();this.downloadPreviewAbort?.abort();this.downloadAbort?.abort();this.previewUrls.forEach(entry=>URL.revokeObjectURL(entry.url));this.previewUrls.clear();this.historySeekAbort?.abort();this.timelineRequests.clear();this.connections.forEach(state=>this.cancelConnectionTimers(state));this.resize?.disconnect();this.transform?.destroy();this.fullscreen?.destroy();this.source?.destroy();this.source=undefined;
    this.timelineForegroundToken=0;this.previewInFlight=false;this.backgroundPrefetchKey="";this.historyRollover=false;this.historyHandoff=false;this.previewImageUrl="";this.historyWindow=undefined;
    this.video?.removeEventListener("timeupdate",this.mediaTimeUpdate);this.video?.removeEventListener("ended",this.mediaEnded);
    window.clearInterval(this.clock);window.clearTimeout(this.scrubTimer);window.clearTimeout(this.previewTimer);window.clearTimeout(this.downloadPreviewTimer);window.clearTimeout(this.backgroundPrefetchTimer);window.clearTimeout(this.calendarPrefetchTimer);window.clearTimeout(this.previewWarmTimer);window.clearTimeout(this.timelineWarmTimer);window.clearTimeout(this.historyHandoffReleaseTimer);this.timelineWarmTimer=undefined;this.timelineWarmRequest=undefined;this.timelineWarmTarget=undefined;this.historyTimelineRefresh=undefined;this.historyHandoffReleaseTimer=undefined;this.previewWarmAbort?.abort();
    window.visualViewport?.removeEventListener("resize",this.updateViewport);window.removeEventListener("orientationchange",this.updateViewport);window.removeEventListener("online",this.connectionReturned);window.removeEventListener("offline",this.connectionLost);window.removeEventListener("pageshow",this.connectionReturned);document.removeEventListener("visibilitychange",this.visibilityChanged);
  }
  private updateViewport=()=>this.shell?.style.setProperty("--viewport-height",`${window.visualViewport?.height??window.innerHeight}px`);
  private async signed(path: string, expires = 3600): Promise<string> {
    if (!this.hass) return path;
    const result = await cancellable(this.hass.callWS<{path?: string}>({type: "auth/sign_path", path, expires}));
    if (!result?.path) throw new Error("Home Assistant did not authorize the media URL");
    return result.path;
  }

  render() {
    if(!this.config)return nothing;
    const talk = this.config.cameras.find(camera => camera.name === this.camera)?.talk;
    const overlays=this.cameraOverlays();
    const layout=this.logicalCamera().overlay_layout;
    const detachedQuality=!!(layout?.quality||(this.isFullscreen&&layout?.fullscreen?.quality));
    const connection=this.connectionState(this.camera);
    let liveStatus=this.mode==="live"?connectionLabel(connection.phase,connection.backoff.attempt):"";
    if(this.mode==="live"&&this.keyframeUrl)liveStatus=connection.phase==="connecting"?"Connecting · preview image":liveStatus?`${liveStatus} · preview image`:"Preview image";
    const buffering=this.mode==="history"&&this.busy&&(!this.historyHandoff||!!this.historyWindow?.starter);
    const statusText=this.mode==="live"?(liveStatus||this.qualityNote):
      (buffering?"Buffering footage…":this.error||this.warning||this.qualityNote);
    const statusError=this.mode==="live"?connection.backoff.attempt>=3:!!this.error;
    const days=this.calendarOpen?calendarDays(this.calendarMonth,new Date(),this.calendarRecordingDates):[];
    const monthLabel=this.calendarOpen?CALENDAR_MONTH_LABEL.format(new Date(`${this.calendarMonth}-01T12:00:00`)):"";
    return html`<ha-card><div class="shell ${this.isFullscreen?"custom-fullscreen":""} ${this.controlsCollapsed?"controls-collapsed":""} ${talk?"has-talk":""}">
      ${this.isFullscreen?html`<button class="viewer-control fullscreen-exit" aria-label="Exit fullscreen" @click=${this.toggleFullscreen}><ha-icon icon="mdi:fullscreen-exit"></ha-icon></button>`:nothing}
      ${this.config.cameras.length>1?html`<div class="camera-header"><select class="camera-select" aria-label="Camera" .value=${this.camera} @change=${this.cameraChanged}>${this.config.cameras.map(c=>html`<option value=${c.name}>${c.title??c.name}</option>`)}</select></div>`:nothing}
      <div class="viewer-wrap"><div class="viewport">
        <video class="media-video" playsinline ?muted=${this.muted}></video>
        ${detachedQuality?this.renderQualityToggle(true):nothing}
        ${this.keyframeUrl&&this.mode==="live"?html`<img class="keyframe" src=${this.keyframeUrl} alt="Camera preview image" @error=${()=>this.keyframeUrl=""}>`:nothing}
        ${this.previewImageUrl?html`<div class="scrub-surface"><img class="scrub-frame" src=${this.previewImageUrl} alt="Decoded recording preview">${this.historyHandoff?nothing:html`<span class="scrub-note">Preview · ${new Date(this.previewTimestamp*1000).toLocaleTimeString()}</span>`}</div>`:nothing}
        ${overlays.length?html`<div class="detections" style=${this.overlayPosition("detections")}>${overlays.map(item=>html`<div class="detection-badge ${this.hass?.states?.[item.entity]?.state==="on"?"active":""}" title=${item.label??item.entity}><ha-icon icon=${item.icon??"mdi:motion-sensor"}></ha-icon></div>`)}</div>`:nothing}
        ${statusText?html`<div class="status ${statusError?"error":""}" style=${this.overlayPosition("status")} role="status" @pointerdown=${this.stopControlPointer}><span class="status-dot"></span>${buffering?html`
          <span class="buffer-status">
            <span>${statusText}<span aria-hidden="true">${this.startupBufferPercent===undefined?nothing:` ${this.startupBufferPercent}%`}</span></span>
            <progress aria-label="Footage buffering" max="100" value=${ifDefined(this.startupBufferPercent)}></progress>
          </span>
        `:html`<span>${statusText}</span>`}${this.mode==="live"&&(connection.phase==="retrying"||connection.phase==="interrupted")?html`<button @click=${this.retryNow}>Retry now</button>`:nothing}</div>`:nothing}
        <div class="viewer-controls" style=${this.overlayPosition("controls")} @pointerdown=${this.stopControlPointer}>
          <div class="control-group controls-left">
            <button class="viewer-control fullscreen-enter" aria-label=${this.isFullscreen?"Exit fullscreen":"Enter fullscreen"} @click=${this.toggleFullscreen}><ha-icon icon=${this.isFullscreen?"mdi:fullscreen-exit":"mdi:fullscreen"}></ha-icon></button>
            ${detachedQuality?nothing:this.renderQualityToggle(false)}
          <button class="viewer-control ${this.controlsCollapsed?"":"active"}" aria-label=${this.controlsCollapsed?"Show controls":"Hide controls"} title=${this.controlsCollapsed?"Show controls":"Hide controls"} @click=${this.toggleControls}><ha-icon icon="mdi:menu"></ha-icon></button>
          </div>
          <div class="control-group controls-right">
          <button class="viewer-control" aria-label=${this.muted?"Unmute":"Mute"} @click=${this.toggleMute}><ha-icon icon=${this.muted?"mdi:volume-off":"mdi:volume-high"}></ha-icon></button>
          ${talk?html`<blue-talk-control .config=${talk} .hass=${this.hass}
            .camera=${this.camera} .instance=${this.config.frigate_client_id??"frigate"}
            .available=${this.mode==="live"&&!this.config.demo}
            @talk-start=${()=>{if(this.muted)this.muted=false;}}
            @talk-status=${(event:CustomEvent<TalkStatus>)=>this.talkDiagnostic=event.detail}></blue-talk-control>`:nothing}
          </div>
        </div>
      </div></div>
      <div class="control-drawer ${this.controlsCollapsed?"collapsed":""}">
      <div class="timeline-panel"><div class="timeline-row"><blue-timeline .timestamp=${this.timestamp} .zoom=${this.zoom} .spans=${this.spans} .hdSpans=${this.qualitySpans.hd??EMPTY_SPANS} .thumbnails=${this.timelineThumbnails} .rangeSelection=${this.downloadOpen&&this.downloadMode==="timeline"} .selectionStart=${this.downloadStart} .selectionEnd=${this.downloadEnd} @timeline-seek=${this.timelineSeek} @range-change=${this.downloadRangeChanged}></blue-timeline><button class="live ${this.mode==="live"?"active":""}" @click=${this.goLive}>Live</button></div>
        <div class="timeline-footer">${this.logicalCamera().streams?html`<span class="quality-legend" title="The thin line marks times with HD recordings"><span class="hd-swatch" aria-hidden="true"></span>HD available</span>`:nothing}
        <div class="scale-picker">${ZOOM_PRESETS.map(z=>html`<button class=${z===this.zoom?"selected":""} @click=${()=>{this.zoom=z;this.timelineCoverage=undefined;this.backgroundPrefetchKey="";void this.loadTimeline();}}>${z<60?`${z}m`:z<1440?`${z/60}h`:"24h"}</button>`)}</div></div>
      </div>
      ${this.downloadOpen&&this.downloadMode==="timeline"?html`<div class="download-selection"><span class="range-time start">Start ${new Date(this.downloadStart*1000).toLocaleString()}</span><span class="range-time end">End ${new Date(this.downloadEnd*1000).toLocaleString()}</span><button @click=${this.closeDownload}>Cancel</button><button class="primary" @click=${()=>this.downloadClip(this.downloadStart,this.downloadEnd)}>Download</button></div>`:nothing}
      <div class="playback">
        <button class="transport" @click=${this.previousEvent} aria-label="Previous event"><ha-icon icon="mdi:skip-previous"></ha-icon></button>
        <button class="transport step" @click=${this.rewind} aria-label=${this.mode==="live"?"Back 30 seconds":"Back 15 seconds"}><ha-icon icon=${this.mode==="live"?"mdi:rewind-30":"mdi:rewind-15"}></ha-icon></button>
        <button class="transport primary" @click=${this.togglePause} aria-label=${this.paused?"Play":"Pause"}><ha-icon icon=${this.paused?"mdi:play":"mdi:pause"}></ha-icon></button>
        <button class="transport step" @click=${()=>this.skipSeconds(15)} aria-label="Forward 15 seconds"><ha-icon icon="mdi:fast-forward-15"></ha-icon></button>
        <button class="transport" @click=${this.nextEvent} aria-label="Next event"><ha-icon icon="mdi:skip-next"></ha-icon></button>
      </div>
      ${this.toolsOpen?html`<div class="tools"><button @click=${()=>this.transform?.reset()}><ha-icon icon="mdi:magnify-remove-outline"></ha-icon> Reset zoom</button><details class="diagnostics"><summary>Diagnostics</summary>${this.renderDiagnostics(connection)}</details></div>`:nothing}
      <div class="bottom-nav">
        <button class="nav-action" @click=${this.openDownload}><ha-icon icon="mdi:download-outline"></ha-icon><span>${this.exporting||"Download"}</span></button>
        <button class="nav-action" @click=${this.takeScreenshot}><ha-icon icon="mdi:camera-outline"></ha-icon><span>Photo</span></button>
        <button class="nav-action" @click=${this.openCalendar}><ha-icon icon="mdi:calendar-month-outline"></ha-icon><span>Calendar</span></button>
        <button class="nav-action" @click=${this.toggleTools}><ha-icon icon="mdi:dots-horizontal"></ha-icon><span>More</span></button>
      </div>
      </div>
      ${this.calendarOpen?html`<div class="calendar-backdrop" @click=${()=>this.calendarOpen=false}><div class="calendar-dialog" role="dialog" aria-modal="true" aria-label="Choose date" @click=${(event:Event)=>event.stopPropagation()}><div class="calendar-head"><button aria-label="Previous month" @click=${()=>this.changeCalendarMonth(-1)}><ha-icon icon="mdi:chevron-left"></ha-icon></button><strong>${monthLabel}</strong><button aria-label="Next month" @click=${()=>this.changeCalendarMonth(1)}><ha-icon icon="mdi:chevron-right"></ha-icon></button></div><div class="calendar-message">${this.calendarLoading?"Checking recording availability…":this.calendarMessage}</div><div class="calendar-grid">${["S","M","T","W","T","F","S"].map(day=>html`<div class="weekday">${day}</div>`)}${days.map(day=>html`<button class="day ${day.inMonth?"":"outside"} ${day.hasRecording?"recorded":""}" ?disabled=${day.future||!day.hasRecording} @click=${()=>this.selectCalendarDate(day.date)}>${day.day}</button>`)}</div></div></div>`:nothing}
      ${this.downloadOpen&&this.downloadMode!=="timeline"?html`<div class="calendar-backdrop" @click=${this.closeDownload}><div class="download-dialog" role="dialog" aria-modal="true" aria-label="Download recording" @click=${(event:Event)=>event.stopPropagation()}><div class="download-title"><h3>Download recording</h3><button class="dialog-close" aria-label="Close download" @click=${this.closeDownload}><ha-icon icon="mdi:close"></ha-icon></button></div>${this.downloadMode==="menu"?html`<div class="download-options"><button class="download-option" @click=${this.downloadLastTenMinutes}><ha-icon icon="mdi:history"></ha-icon><span><strong>Last 10 minutes</strong><br><small>Up to the current time</small></span></button><button class="download-option" @click=${this.openDownloadRange}><ha-icon icon="mdi:calendar-clock"></ha-icon><span><strong>Date and time range</strong><br><small>Choose validated start and end fields</small></span></button><button class="download-option" @click=${this.openTimelineDownload}><ha-icon icon="mdi:timeline-clock-outline"></ha-icon><span><strong>Select from timeline</strong><br><small>Adjust both markers with keyframe previews</small></span></button></div>`:this.downloadMode==="range"?html`<div class="download-form"><label>Start<input type="datetime-local" .value=${this.downloadStartInput} max=${localDateTimeValue(Date.now()/1000)} @input=${(event:Event)=>this.downloadStartInput=(event.target as HTMLInputElement).value}></label><label>End<input type="datetime-local" .value=${this.downloadEndInput} max=${localDateTimeValue(Date.now()/1000)} @input=${(event:Event)=>this.downloadEndInput=(event.target as HTMLInputElement).value}></label><div class="download-message">${this.downloadMessage}</div><div class="download-actions"><button @click=${()=>this.downloadMode="menu"}>Back</button><button class="primary" @click=${this.downloadEnteredRange}>Download</button></div></div>`:html`<div class="download-progress"><div>${this.downloadMessage}</div><div class="download-percent">${this.downloadProgress}%</div><progress max="100" .value=${this.downloadProgress}></progress>${this.downloadProgress<100?html`<div class="download-actions"><button @click=${this.closeDownload}>Cancel</button></div>`:html`<div class="download-actions"><button class="primary" @click=${this.closeDownload}>Done</button></div>`}</div>`}</div></div>`:nothing}
    </div></ha-card>`;
  }

  private stopControlPointer=(event:Event)=>event.stopPropagation();
  private toggleFullscreen=(event?:Event)=>{
    event?.stopPropagation();
    this.fullscreen?.toggle();
    void this.updateComplete.then(()=>{
      this.updateViewport();
      this.renderRoot.querySelector<HTMLElement>(this.isFullscreen?".fullscreen-exit":".fullscreen-enter")?.focus({preventScroll:true});
    });
  };
  private toggleControls=()=>{this.controlsCollapsed=!this.controlsCollapsed;if(this.controlsCollapsed)this.toolsOpen=false;};
  private toggleTools=()=>{this.controlsCollapsed=false;this.toolsOpen=!this.toolsOpen;};
  private openDownload=()=>{this.downloadAbort?.abort();this.downloadOpen=true;this.downloadMode="menu";this.downloadMessage="";this.downloadProgress=0;};
  private closeDownload=()=>{this.downloadAbort?.abort();this.downloadAbort=undefined;this.downloadPreviewAbort?.abort();this.downloadPreviewAbort=undefined;window.clearTimeout(this.downloadPreviewTimer);this.downloadOpen=false;this.downloadMode="menu";this.downloadMessage="";this.exporting="";this.previewImageUrl="";};
  private openDownloadRange=()=>{const end=Math.min(Date.now()/1000,this.mode==="history"?this.timestamp+30:Date.now()/1000),start=Math.max(0,end-600);this.downloadStartInput=localDateTimeValue(start);this.downloadEndInput=localDateTimeValue(end);this.downloadMessage="";this.downloadMode="range";};
  private downloadEnteredRange=()=>{const start=parseLocalDateTime(this.downloadStartInput),end=parseLocalDateTime(this.downloadEndInput),error=validateDownloadRange(start,end);if(error){this.downloadMessage=error;return;}void this.downloadClip(start,end);};
  private downloadLastTenMinutes=()=>{const end=Date.now()/1000;void this.downloadClip(end-600,end);};
  private openTimelineDownload=()=>{const now=Date.now()/1000,anchor=Math.min(now,this.timestamp),start=Math.max(0,anchor-300),end=Math.min(now,anchor+300);this.downloadStart=start;this.downloadEnd=Math.max(start+1,end);this.downloadMode="timeline";this.downloadMessage="";this.previewTimestamp=this.downloadEnd;void this.loadDownloadBoundaryPreview(this.downloadEnd);};
  private downloadRangeChanged=(event:CustomEvent<{start:number;end:number;timestamp:number;preview:boolean}>)=>{this.downloadStart=event.detail.start;this.downloadEnd=event.detail.end;this.previewTimestamp=event.detail.timestamp;window.clearTimeout(this.downloadPreviewTimer);this.downloadPreviewTimer=window.setTimeout(()=>void this.loadDownloadBoundaryPreview(event.detail.timestamp),event.detail.preview?45:0);};
  private async loadDownloadBoundaryPreview(timestamp:number){const camera=this.camera,bucket=Math.round(timestamp/5)*5,key=this.previewCacheKey(camera,bucket);this.downloadPreviewAbort?.abort();const controller=new AbortController();this.downloadPreviewAbort=controller;try{const entry=await this.createPreviewEntry(camera,bucket,key,controller.signal,9_000);if(!controller.signal.aborted&&this.downloadOpen&&this.downloadMode==="timeline"&&camera===this.camera){this.previewTimestamp=timestamp;this.previewImageUrl=entry.url;}}catch(error){if(!(error instanceof DOMException&&error.name==="AbortError"))this.downloadMessage="Preview is still loading; the selected range is preserved.";}finally{if(this.downloadPreviewAbort===controller)this.downloadPreviewAbort=undefined;}}
  private async downloadClip(start:number,end:number){
    if(!this.api||!this.config)return;
    const validation=validateDownloadRange(start,end);
    if(validation){this.downloadMessage=validation;return;}
    const logical=this.camera,preferred=this.activeQuality;
    this.downloadOpen=true;this.downloadMode="progress";this.downloadProgress=0;
    this.downloadMessage="Preparing clip…";this.exporting="0%";
    this.downloadPreviewAbort?.abort();this.previewImageUrl="";
    const controller=new AbortController();this.downloadAbort=controller;
    try{
      let recordingCamera=this.videoStream(preferred,logical).camera,recordings:RecordingSegment[];
      if(this.logicalCamera(logical).streams){
        const rows=await this.qualityRecordings(logical,Math.floor(start),Math.ceil(end),controller.signal);
        const quality=availableQuality(preferred,rows,start,end);
        if(!quality)throw new Error("Neither SD nor HD covers the entire download range. Select a shorter range.");
        recordingCamera=this.videoStream(quality,logical).camera;recordings=rows[quality];
        this.downloadMessage=`Downloading ${quality.toUpperCase()} to this device…`;
      }else{
        recordings=await this.metadataRepository.recordings(recordingCamera,Math.floor(start),Math.ceil(end),controller.signal);
        this.downloadMessage="Downloading to this device…";
      }
      if(controller.signal.aborted)return;
      const estimatedBytes=estimatedRecordingBytes(recordings),startSecond=Math.floor(start),endSecond=Math.ceil(end);
      const path=`${this.integrationPrefix()}recording/${encodeURIComponent(recordingCamera)}/start/${startSecond}/end/${endSecond}?download=1`;
      const url=this.hass&&!this.config.frigate_url?await this.signed(path,3600):this.api.clipUrl(recordingCamera,startSecond,endSecond);
      const blob=await fetchDownload(url,estimatedBytes,percent=>{
        if(controller.signal.aborted)return;this.downloadProgress=percent;this.exporting=`${percent}%`;
      },controller.signal);
      if(controller.signal.aborted)return;
      const objectUrl=URL.createObjectURL(blob),anchor=document.createElement("a"),stamp=new Date(start*1000).toISOString().replace(/[:.]/g,"-");
      anchor.href=objectUrl;anchor.download=`${logical}-${stamp}.mp4`;
      document.body.append(anchor);anchor.click();anchor.remove();
      setTimeout(()=>URL.revokeObjectURL(objectUrl),60_000);
      this.downloadProgress=100;this.exporting="100%";
      this.downloadMessage="Download ready. Your device should now offer the file for saving.";
    }catch(error){
      if(error instanceof DOMException&&error.name==="AbortError")return;
      this.exporting="";this.downloadMessage=error instanceof Error?error.message:String(error);
      this.error="Unable to download the selected recording.";
    }finally{if(this.downloadAbort===controller)this.downloadAbort=undefined;}
  }
  private connectionState(camera:string):CameraConnectionState{const key=this.logicalCamera(camera).streams?`${camera}:${this.activeQuality}`:camera;let state=this.connections.get(key);if(!state){state={backoff:new RecoveryBackoff(),phase:"connecting",connecting:false,probing:false,probeGeneration:0};this.connections.set(key,state);}return state;}
  private renderDiagnostics(state:CameraConnectionState){const now=Date.now(),elapsed=state.lastFrameAt===undefined?"Never":`${Math.max(0,Math.round((now-state.lastFrameAt)/1000))}s ago`,next=state.backoff.nextRetryAt?new Date(state.backoff.nextRetryAt).toLocaleTimeString():"None";return html`<dl class="diagnostics-grid">${this.qualityDiagnostic?html`<dt>Quality switch</dt><dd>${this.qualityDiagnostic}</dd>`:nothing}${this.talkDiagnostic?html`<dt>Talk</dt><dd>${this.talkDiagnostic.phase}${this.talkDiagnostic.reason?html` · ${this.talkDiagnostic.reason}`:nothing}</dd>`:nothing}<dt>Provider</dt><dd>${this.mode==="history"?"Historical HLS":state.provider??"Not connected"}</dd><dt>Last failure</dt><dd>${state.reason??"None"}</dd><dt>Attempt</dt><dd>${state.backoff.attempt}</dd><dt>Last frame</dt><dd>${state.lastFrameAt?new Date(state.lastFrameAt).toLocaleTimeString():"Never"}</dd><dt>Frame age</dt><dd>${elapsed}</dd><dt>Next retry</dt><dd>${next}</dd>${this.previewDiagnostic?html`<dt>Scrub preview</dt><dd>${this.previewDiagnostic}</dd>`:nothing}${this.historicalDiagnostic?html`<dt>Historical seek</dt><dd>${this.historicalDiagnostic}</dd>`:nothing}</dl>`;}
  private refreshKeyframe():void{const cameraName=this.videoStream().camera,camera=this.videoStream();if(!camera)return;const cache=Date.now();if(this.config?.frigate_url){this.keyframeUrl=this.api!.publicUrl(`/api/${encodeURIComponent(cameraName)}/latest.jpg?height=720&cache=${cache}`);return;}if(!camera.entity)return;const path=`/api/camera_proxy/${encodeURIComponent(camera.entity)}`,token=this.hass?.states?.[camera.entity]?.attributes?.access_token;if(typeof token==="string"&&token)this.keyframeUrl=`${path}?token=${encodeURIComponent(token)}&cache=${cache}`;else void this.signed(path,60).then(url=>{if(this.videoStream().camera===cameraName)this.keyframeUrl=`${url}${url.includes("?")?"&":"?"}cache=${cache}`;});}
  private cameraOverlays():CameraOverlay[]{const camera=this.config?.cameras.find(item=>item.name===this.camera);if(!camera)return[];if(camera.overlays)return camera.overlays;const states=this.hass?.states;if(!states)return[];const base=camera.entity?.split(".").pop()??camera.name;return[{entity:`binary_sensor.${base}_visitor`,icon:"mdi:bell",label:"Visitor"},{entity:`binary_sensor.${base}_person`,icon:"mdi:account",label:"Person"}].filter(item=>item.entity in states);}
  private cancelPlayback(phase: "idle" | "scrubbing" | "suspended" | "detached" = "idle"): void {
    this.cancelQualitySwitch();
    this.loadToken++; this.historyRequestToken++;
    this.playback?.cancel(phase); this.historySeekAbort?.abort();
    this.source?.cancelPending?.(); this.historyRecovery.cancel(); this.historyHealthySince = undefined;
    this.historyTail.reset();
    this.historyRolloverAfter = 0;
    this.historyRollover = false;
    this.cancelConnectionTimers(this.connectionState(this.camera));
    this.connectionState(this.camera).connecting = false;
    window.clearTimeout(this.scrubTimer); this.scrubTimer = undefined;
  }
  private renderQualityToggle(detached: boolean) {
    if(!this.logicalCamera().streams)return nothing;
    const next=this.activeQuality==="sd"?"hd":"sd";
    const label=`Video quality: ${this.activeQuality.toUpperCase()}. Switch to ${next.toUpperCase()}`;
    return html`<div class="quality-picker ${detached?"detached":""}" style=${detached?this.overlayPosition("quality"):""} @pointerdown=${this.stopControlPointer}>
      <button class="viewer-control quality-toggle" aria-label=${label} title=${label}
        aria-busy=${this.qualityBusy?"true":"false"} ?disabled=${this.busy||!!this.qualityBusy||this.qualityPromoting}
        @click=${()=>void this.switchQuality(next)}>${this.activeQuality.toUpperCase()}${this.qualityBusy?"…":""}</button>
    </div>`;
  }
  private overlayPosition(group: OverlayGroup): string {
    return overlayStyle(group,this.logicalCamera().overlay_layout,this.isFullscreen,!!this.logicalCamera().talk);
  }
  private logicalCamera(name = this.camera): CameraConfig {
    return this.config?.cameras?.find(camera => camera.name === name) ?? {name};
  }
  private videoStream(quality = this.activeQuality, name = this.camera): CameraStream {
    return cameraStream(this.logicalCamera(name), quality);
  }
  private async qualityRecordings(camera: string, after: number, before: number, signal?: AbortSignal): Promise<QualityRecordings> {
    const config = this.logicalCamera(camera);
    const [sd, hd] = await Promise.all((["sd","hd"] as const).map(quality =>
      this.metadataRepository.recordings(cameraStream(config, quality).camera, after, before, signal)));
    return {sd, hd};
  }
  private cachedHistoryQuality(target: number): {quality: VideoQuality; resolution: ResolvedRecordingTarget} | undefined {
    const coverage = this.timelineCoverage;
    // Leave room for a successor frame at a cache boundary. Retry/rollover
    // loads also bypass this shortcut so they can find newly finalized rows.
    if (!this.timelineReliable || coverage?.camera !== this.camera ||
        target < coverage.after || target + 5 > coverage.before) return;

    const preferred = this.preferredQuality;
    const alternate = preferred === "sd" ? "hd" : "sd";
    for (const quality of [preferred, alternate] as const) {
      const spans = this.qualitySpans[quality];
      if (!spans) return;
      // Near live, missing preferred coverage can mean the row is still finalizing.
      if (quality === alternate && Date.now() / 1000 - target < 90) return;
      if (recordingAvailability(spans, target, true) !== "available") continue;
      const resolution = resolveRecordingTarget(target, timelineDisplaySpans(spans), 3);
      if (resolution) return {quality, resolution};
    }
  }
  private async allRecordings(camera: string, after: number, before: number, signal?: AbortSignal): Promise<RecordingSegment[]> {
    const names = recordingCameras(this.logicalCamera(camera));
    return (await Promise.all(names.map(name => this.metadataRepository.recordings(name, after, before, signal)))).flat();
  }
  private previewCamera(camera: string, timestamp: number): string {
    const config = this.logicalCamera(camera);
    if (!config.streams) return camera;
    const sd = this.qualitySpans.sd;
    const hd = this.qualitySpans.hd;
    const quality = hd?.some(span=>span.kind==="recording"&&span.start<=timestamp&&span.end>=timestamp) &&
      !sd?.some(span=>span.kind==="recording"&&span.start<=timestamp&&span.end>=timestamp) ? "hd" : "sd";
    return cameraStream(config, quality).camera;
  }
  private cancelQualitySwitch(): void {
    if(this.qualityPromoting){
      this.holdDisplayedFrame(this.viewport?.querySelector<HTMLVideoElement>(".quality-candidate")??this.video);
      this.source?.stop();this.historyWindow=undefined;
      this.video.dataset.mode=this.mode==="history"?"history-load-error":"loading-live";
    }
    this.qualityAbort?.abort(); this.qualityAbort = undefined;
    this.qualityBusy = undefined; this.qualityPromoting = false;
  }
  private async qualityWebRtcUrl(stream: CameraStream): Promise<string> {
    const path = `${this.integrationPrefix()}go2rtc/ws/api/ws?src=${encodeURIComponent(stream.go2rtc_stream ?? stream.camera)}`;
    const url = new URL(await this.signed(path, 300), window.location.origin);
    url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  }
  /** This loader never touches logical camera, talk, fullscreen or timeline state. */
  private async openQuality(source: SourceAdapter, video: HTMLVideoElement, quality: VideoQuality,
    mode: "live"|"history", target: number, signal: AbortSignal, resolution?: ResolvedRecordingTarget) {
    const check = () => { if (signal.aborted) throw new DOMException("Aborted","AbortError"); };
    const stream = this.videoStream(quality);
    const cancel = () => source.cancelPending();
    signal.addEventListener("abort", cancel, {once:true});
    try {
      check();
      if (mode === "live") {
        let connected = false;
        if (!stream.live_url && stream.live_provider !== "hls" && this.hass) {
          try {
            const url = await cancellable(this.qualityWebRtcUrl(stream), signal); check();
            await source.loadWebRTC(url, true, true); check(); connected = true;
          } catch (error) { check(); this.qualityDiagnostic = error instanceof Error ? error.message : String(error); }
        }
        if (!connected) {
          const url = stream.live_url ?? (stream.entity && this.hass ? (await cancellable(
            this.hass.callWS<{url:string}>({type:"camera/stream",entity_id:stream.entity,format:"hls"}),signal)).url : undefined);
          check();
          if (!url) throw new Error("Quality requires entity, live_url, or an authenticated go2rtc stream");
          await source.load(url, true, true); check();
        }
        if (this.paused) video.pause();
        return undefined;
      }
      if (!resolution) {
        const rows = await this.metadataRepository.recordings(stream.camera, Math.floor(target-30), Math.ceil(Math.min(Date.now()/1000,target+600)), signal);
        check();
        const spans = timelineDisplaySpans(mergeTimeline(rows,[],target-30,target+600)).filter(span=>span.kind==="recording");
        resolution = resolveRecordingTarget(target, spans, 3);
      }
      if (!resolution) throw new Error("The selected quality has no footage at this time");
      return await new HistorySession(video, source).seek({
        requested:target, resolution, force:true, seek:true, paused:()=>this.paused, signal,
        owns:()=>!signal.aborted,
        url:async(start,end)=>this.config!.frigate_url ? this.api!.vodUrl(stream.camera,start,end) :
          this.signed(`${this.integrationPrefix()}vod/${encodeURIComponent(stream.camera)}/start/${start}/end/${end}/index.m3u8`),
        progress:state=>{if(video===this.video)this.historicalDiagnostic=this.historyDiagnostic(state.requested,state.target,state.span,state.window,state.attempt,state.stage,state.error,state.actual);},
      });
    } finally { signal.removeEventListener("abort", cancel); }
  }
  private async switchQuality(requested: VideoQuality): Promise<void> {
    if (this.qualityPromoting || !this.logicalCamera().streams || !this.source || !this.runtimeActive) return;
    this.cancelQualitySwitch();
    if (requested === this.activeQuality && this.video.dataset.mode === this.mode) { this.preferredQuality=requested; this.qualityNote=""; return; }
    const controller = new AbortController(), signal = controller.signal;
    this.qualityAbort = controller; this.qualityBusy = requested;
    const camera = this.camera, mode = this.mode, oldQuality = this.activeQuality;
    const current = () => !signal.aborted && camera === this.camera && mode === this.mode;
    const check = () => { if (!current()) throw new DOMException("Aborted","AbortError"); };
    this.qualityNote = `Switching to ${requested.toUpperCase()}…`;
    this.source.cancelRecoveryProbe();
    let selected = requested;
    const apply = (quality: VideoQuality, result?: {window:{start:number;end:number;url:string};timestamp:number}) => {
      check(); this.activeQuality = quality; this.video.muted = this.muted;
      this.video.dataset.mode = mode; this.historyWindow = result?.window;
      if (result) {
        this.video.dataset.start=String(result.window.start);
        this.timestamp=result.timestamp; this.playback.setTimestamp(result.timestamp);
        this.source!.monitorHistory(); this.historyTail.reset();
      } else {
        delete this.video.dataset.start;
        const state=this.connectionState(this.camera);
        state.provider=this.source!.sourceKind; state.phase="healthy"; state.connecting=false;
        state.lastFrameAt=this.source!.lastSuccessfulFrameAt; state.healthySince=Date.now();
      }
      if(this.paused)this.video.pause();
      this.error=""; this.warning=""; this.previewImageUrl=""; this.keyframeUrl="";
    };
    try {
      if (mode === "history") {
        const rows = await this.qualityRecordings(camera,Math.floor(this.timestamp-30),Math.ceil(Math.min(Date.now()/1000,this.timestamp+30)),signal);
        check();
        const available = availableQuality(requested,rows,this.timestamp);
        if (!available) throw new Error("Neither recording source covers the selected time");
        selected=available;
        if(selected===oldQuality){this.preferredQuality=requested;this.qualityNote=`Using ${selected.toUpperCase()} · ${requested.toUpperCase()} unavailable here`;return;}
      }
      await this.qualityHandoff.run({
        main:this.video,viewport:this.viewport,signal,
        prepare:async(source,video,candidateSignal)=>{
          const result=await this.openQuality(source,video,selected,mode,this.timestamp,candidateSignal);check();
          // The old historical stream kept playing during candidate startup.
          // Catch the candidate up before putting it over the main element.
          if(result)await verifiedSeek(video,()=>source.mediaTimeForTimestamp(this.timestamp,result.window.start),candidateSignal,12_000,()=>!this.paused,3);
          check();
        },
        promote:async()=>{
          check(); this.qualityPromoting=true;
          this.loadToken++; this.historySeekAbort?.abort(); this.historyRecovery.cancel();
          this.cancelConnectionTimers(this.connectionState(camera));
          this.video.dataset.mode="quality-switch";
          const operation=this.playback.begin("loading");
          const result=await this.openQuality(this.source!,this.video,selected,mode,this.timestamp,signal);
          apply(selected,result);
          this.playback.transition(operation,this.paused?"paused":"playing");
        },
        rollback:async()=>{
          check();
          const result=await this.openQuality(this.source!,this.video,oldQuality,mode,this.timestamp,signal);
          apply(oldQuality,result);
          const operation=this.playback.begin("loading");this.playback.transition(operation,this.paused?"paused":"playing");
        },
        hold:video=>{this.previewImageUrl="";this.holdDisplayedFrame(video);this.qualityNote="Connection interrupted. Tap a quality to retry.";},
      });
      check(); this.preferredQuality=requested;
      this.qualityNote=selected===requested?"":`Using ${selected.toUpperCase()} · ${requested.toUpperCase()} unavailable here`;
    } catch (error) {
      if(current()){
        this.qualityDiagnostic=error instanceof Error?error.message:String(error);
        this.qualityNote="Could not switch quality. Tap to retry.";
        if(this.video.dataset.mode==="quality-switch") {
          if(mode==="live")this.scheduleRecovery(this.qualityDiagnostic);
          else this.scheduleHistoryRecovery(this.qualityDiagnostic);
        }
      }
    } finally {
      if(this.qualityAbort===controller){
        this.qualityAbort=undefined;this.qualityBusy=undefined;this.qualityPromoting=false;
        if(mode==="live"&&this.source?.sourceKind==="hls")this.scheduleWebRtcProbe(camera);
      }
    }
  }

  private cameraChanged(e: Event): void {
    this.cancelPlayback();
    this.cancelPreview(); this.previewInFlight = false; this.previewWarmAbort?.abort();
    this.downloadPreviewAbort?.abort(); this.downloadAbort?.abort();
    this.calendarToken++; this.timelineToken++; this.timelineForegroundToken = 0;
    this.timelineRequests.clear();
    for (const timer of [this.backgroundPrefetchTimer, this.calendarPrefetchTimer, this.previewWarmTimer, this.timelineWarmTimer, this.historyHandoffReleaseTimer]) window.clearTimeout(timer);
    this.backgroundPrefetchTimer = this.calendarPrefetchTimer = this.previewWarmTimer = this.timelineWarmTimer = this.historyHandoffReleaseTimer = undefined;
    this.timelineWarmRequest = undefined; this.timelineWarmTarget = undefined;
    this.historyTimelineRefresh = undefined; this.historyHandoff = false; this.historyRollover = false;
    this.historyTimelineRefreshAt = 0; this.backgroundPrefetchKey = "";
    this.timelineCoverage = undefined; this.timelineReliable = false; this.spans = []; this.reviews = [];
    this.calendarCoverageKey = ""; this.calendarRecordingStarts = new Map(); this.calendarRecordingDates = new Set(); this.calendarLoading = false;
    this.lastReviewId = undefined; this.historyWindow = undefined; this.verifiedHistorySpan = undefined;
    this.historicalDiagnostic = ""; this.keyframeUrl = ""; this.timelineThumbnails = new Map();
    this.source?.stop(); this.historyRecovery.reset();
    this.camera = (e.target as HTMLSelectElement).value;
    this.activeQuality=this.preferredQuality=this.logicalCamera().default_quality??"sd";
    this.qualitySpans={};this.qualityNote="";this.qualityDiagnostic="";
    this.playback?.setCamera(this.camera);
    if (this.mode === "live") { void this.load(false, false, "initial"); void this.loadTimeline(); }
    else void this.commitHistoricalSeek(this.timestamp, this.historyRequestToken);
  }
  private async goLive(): Promise<void> {
    const state = this.connectionState(this.camera);
    if (this.mode === "live" && state.phase === "healthy" && this.source?.sourceKind) return;
    this.cancelPlayback(); this.cancelPreview(); this.historyRecovery.reset();
    window.clearTimeout(this.historyHandoffReleaseTimer); this.historyHandoffReleaseTimer = undefined;
    this.lastReviewId = undefined; this.historyHandoff = false; this.historyRollover = false;
    this.historyWindow = undefined; this.verifiedHistorySpan = undefined; this.historicalDiagnostic = "";
    this.mode = "live"; this.timestamp = Date.now() / 1000; this.playback?.goLive();
    await Promise.all([this.load(false, false, "retry"), this.loadTimeline()]);
  }
  private async togglePause(){this.paused=!this.paused;this.playback?.setPaused(this.paused);await this.source?.pause(this.paused);if(!this.paused&&this.mode==="live")this.source?.verifyHealthy(5_000).catch(error=>this.scheduleRecovery(error instanceof Error?error.message:String(error)));}
  private toggleMute(){this.muted=!this.muted;this.playback?.setMuted(this.muted);}
  private openCalendar=()=>{this.calendarMonth=monthKey(new Date(this.timestamp*1000));this.calendarOpen=true;if(this.calendarCoverageKey!==`${this.camera}:${this.calendarMonth}`)void this.loadCalendarCoverage();};
  private changeCalendarMonth(delta:number){this.calendarMonth=shiftMonth(this.calendarMonth,delta);void this.loadCalendarCoverage();}
  private async selectCalendarDate(value: string): Promise<void> {
    const camera = this.camera, token = ++this.calendarToken, request = this.historyRequestToken;
    const current = () => camera === this.camera && token === this.calendarToken && request === this.historyRequestToken;
    let timestamp = this.calendarRecordingStarts.get(value);
    if (timestamp === undefined) { this.calendarMessage = "No footage is available on that date."; return; }
    if (!Number.isFinite(timestamp)) {
      this.calendarLoading = true; this.calendarMessage = "Finding the first recording…";
      try {
        const [after, before] = localDayBounds(value, Intl.DateTimeFormat().resolvedOptions().timeZone);
        const rows = await this.allRecordings(camera, after, before);
        if (!current()) return;
        timestamp = rows.slice().sort((a, b) => a.start_time - b.start_time)[0]?.start_time;
        if (timestamp === undefined) { this.calendarMessage = "No footage is available on that date."; return; }
        this.calendarRecordingStarts.set(value, timestamp);
      } catch {
        if (current()) this.calendarMessage = "Recording availability is temporarily unavailable.";
        return;
      } finally { if (token === this.calendarToken) this.calendarLoading = false; }
    }
    if (!current()) return;
    this.calendarOpen = false; this.lastReviewId = undefined;
    if (isNearLive(timestamp)) { void this.goLive(); return; }
    this.cancelPlayback(); this.cancelPreview();
    this.timestamp = timestamp; this.mode = "history"; this.playback?.setTimestamp(timestamp);
    void this.commitHistoricalSeek(timestamp, this.historyRequestToken);
  }
  private async loadCalendarCoverage(background=false):Promise<void>{
    if(!this.config||!this.api)return;
    const token=++this.calendarToken,month=this.calendarMonth,camera=this.camera;
    const current=()=>token===this.calendarToken&&month===this.calendarMonth&&camera===this.camera;
    const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    if(!background){this.calendarLoading=true;this.calendarMessage="";this.calendarRecordingDates=new Set();}
    try{
      const summaries=await Promise.all(recordingCameras(this.logicalCamera(camera)).map(async name=>{
        if(this.hass)return parseFrigateWsArray<RecordingSummaryDay>(await this.hass.callWS({
          type:"frigate/recordings/summary",instance_id:this.config!.frigate_client_id??"frigate",camera:name,timezone:timeZone}));
        return this.api!.recordingSummary(name,timeZone);
      }));
      if(!current())return;
      const dates=summaryRecordingDates(summaries.flat(),month);
      this.calendarRecordingDates=dates;
      this.calendarRecordingStarts=new Map([...dates].map(date=>[date,Number.NaN]));
      this.calendarCoverageKey=`${camera}:${month}`;
      this.calendarMessage=dates.size?"Only dates with footage are selectable.":"No footage is available this month.";
    }catch{
      if(!current())return;
      try{
        const {after,before}=monthBounds(month);
        const recordings=await this.allRecordings(camera,after,before);
        if(!current())return;
        this.calendarRecordingStarts=recordingDateStarts(recordings);
        this.calendarRecordingDates=new Set(this.calendarRecordingStarts.keys());
        this.calendarCoverageKey=`${camera}:${month}`;
        this.calendarMessage=this.calendarRecordingDates.size?"Only dates with footage are selectable.":"No footage is available this month.";
      }catch{
        if(!current()||background)return;
        this.calendarRecordingStarts=new Map();this.calendarRecordingDates=new Set();
        this.calendarMessage="Recording dates are temporarily unavailable.";
      }
    }finally{if(current()&&!background)this.calendarLoading=false;}
  }
  private timelineSeek(e: CustomEvent<{timestamp: number; preview: boolean; immediate?: boolean}>): void {
    const target = Math.min(e.detail.timestamp, Date.now() / 1000);
    window.clearTimeout(this.historyHandoffReleaseTimer); this.historyHandoffReleaseTimer = undefined; this.historyHandoff = false;
    if (!e.detail.preview && isNearLive(target)) { window.clearTimeout(this.scrubTimer); this.cancelPreview(); void this.goLive(); return; }
    this.cancelPlayback("scrubbing");
    const request = this.historyRequestToken;
    if (this.video.dataset.mode !== "scrubbing") { this.holdDisplayedFrame(); this.video.pause(); }
    this.previewWarmAbort?.abort(); this.lastReviewId = undefined; this.verifiedHistorySpan = undefined; this.error = "";
    this.video.dataset.mode = "scrubbing"; this.timestamp = target; this.mode = "history"; this.playback?.setTimestamp(target);
    this.ensureTimelineWarm(target); window.clearTimeout(this.previewTimer);
    if (e.detail.preview) {
      const bucket = this.scrubBucket(target); this.previewKey = this.previewCacheKey(this.camera, bucket);
      const warm = this.nearestCachedPreview(target);
      if (warm) { this.previewImageUrl = warm.url; this.previewTimestamp = warm.timestamp; }
      void this.loadPreview();
    } else {
      this.cancelPreview(true);
      const warm = this.nearestCachedPreview(target);
      if (warm && (!this.previewImageUrl || Math.abs(warm.timestamp - target) < Math.abs(this.previewTimestamp - target))) {
        this.previewImageUrl = warm.url;
        this.previewTimestamp = warm.timestamp;
      }
      if (e.detail.immediate) void this.commitHistoricalSeek(target, request);
      else this.scrubTimer = window.setTimeout(() => void this.commitHistoricalSeek(target, request), 100);
    }
  }
  private rewind=():void=>this.skipSeconds(this.mode==="live"?-30:-15);
  private skipSeconds(delta:number):void{this.timelineSeek(new CustomEvent("timeline-seek",{detail:{timestamp:(this.mode==="live"?Date.now()/1000:this.timestamp)+delta,preview:false}}));}
  private holdDisplayedFrame(video=this.video):void{
    if(this.previewImageUrl||!video.videoWidth||video.readyState<2)return;
    try{const canvas=document.createElement("canvas");canvas.width=Math.min(960,video.videoWidth);canvas.height=canvas.width*video.videoHeight/video.videoWidth;canvas.getContext("2d")!.drawImage(video,0,0,canvas.width,canvas.height);this.previewImageUrl=canvas.toDataURL("image/jpeg",.7);this.previewTimestamp=this.timestamp;}catch{/* Cross-origin media may prevent frame capture. Keep the existing preview. */}
  }
  private nearestCachedPreview(target:number):{url:string;timestamp:number}|undefined{
    let best:{url:string;timestamp:number}|undefined;
    for(const[key,entry]of this.previewUrls){const parts=key.split(":");if(parts[0]!==this.camera||entry.expires<=Date.now())continue;const timestamp=Number(parts[1]);if(Math.abs(timestamp-target)<=30&&(!best||Math.abs(timestamp-target)<Math.abs(best.timestamp-target)))best={url:entry.url,timestamp};}return best;
  }
  private cancelPreview(keepFrame=false):void{this.previewRequestToken++;this.previewAbort?.abort();this.previewAbort=undefined;if(!keepFrame)this.previewImageUrl="";this.previewKey="";}
  private previewCacheKey(camera:string,bucket:number):string{return`${camera}:${bucket}:${this.config?.frigate_url?"direct":"ha"}:${this.previewCamera(camera,bucket)}`;}
  private nearestWarmReview(timestamp:number):string|undefined{const item=this.reviews.filter(review=>this.timelineThumbnails.has(review.id)).sort((a,b)=>Math.abs(a.start_time-timestamp)-Math.abs(b.start_time-timestamp))[0];return item&&Math.abs(item.start_time-timestamp)<=180?this.timelineThumbnails.get(item.id):undefined;}
  private async createPreviewEntry(camera:string,bucket:number,key:string,signal?:AbortSignal,timeout=9_000):Promise<{url:string;expires:number;format?:string}>{
    const cached=this.previewUrls.get(key);
    if(cached&&cached.expires>Date.now())return cached;
    if(!this.config||!this.api)throw new Error("Preview unavailable");

    camera=this.previewCamera(camera,bucket);
    const encodedCamera=encodeURIComponent(camera);
    const instance=encodeURIComponent(this.config.frigate_client_id??"frigate");
    const direct=!!this.config.frigate_url;
    if(!direct&&!this.hass)throw new Error("No authenticated preview route");
    const jpegUrl=direct
      ?this.api.snapshotUrl(camera,bucket,360)
      :await this.signed(`/api/blue_frigate_preview/${instance}/frame/${encodedCamera}/${bucket}.jpg`,180);
    const jpeg=await fetchRecordingJpeg(jpegUrl,signal);
    let blob=jpeg;
    if(!blob){
      const mediaUrl=direct
        ?this.api.previewUrl(camera,bucket-1,bucket+1)
        :await this.signed(`${this.integrationPrefix()}recording/${encodedCamera}/start/${bucket-1}/end/${bucket+1}`,180);
      blob=await screenshotFromVideoUrl(mediaUrl,1,timeout,signal);
    }
    if(signal?.aborted)throw new DOMException("Aborted","AbortError");
    const entry={url:URL.createObjectURL(blob),expires:Date.now()+600_000,format:jpeg?"recording JPEG":"video frame"};
    const previous=this.previewUrls.get(key);
    if(previous)URL.revokeObjectURL(previous.url);
    this.previewUrls.delete(key);
    this.previewUrls.set(key,entry);
    if(this.previewUrls.size>120){
      const oldest=this.previewUrls.keys().next().value!;
      URL.revokeObjectURL(this.previewUrls.get(oldest)!.url);
      this.previewUrls.delete(oldest);
    }
    return entry;
  }
  private scrubBucket(timestamp:number):number{return previewBucket(timestamp,this.zoom);}
  private async loadPreview(){
    if(!this.config||!this.api||this.previewInFlight||!this.previewKey)return;
    const timestamp=this.timestamp,camera=this.camera,bucket=this.scrubBucket(timestamp),key=this.previewCacheKey(camera,bucket),token=this.previewRequestToken;
    const cached=this.previewUrls.get(key);if(cached&&cached.expires>Date.now()){this.previewImageUrl=cached.url;this.previewTimestamp=bucket;return;}
    this.previewDiagnostic=`Loading keyframe at ${bucket}`;
    this.previewInFlight=true;const controller=new AbortController();this.previewAbort=controller;
    try{
      // Let one coarse frame finish during a drag instead of canceling every move.
      const entry=await this.createPreviewEntry(camera,bucket,key,controller.signal,6_000);
      if(token===this.previewRequestToken&&camera===this.camera&&this.video.dataset.mode==="scrubbing"){this.previewImageUrl=entry.url;this.previewTimestamp=bucket;this.previewDiagnostic=`${entry.format??"Recording frame"} at ${bucket}`;}
    }catch(error){if(token===this.previewRequestToken&&!controller.signal.aborted)this.previewDiagnostic=`Preview ${bucket}: ${error instanceof Error?error.message:String(error)}`;/* Keep the last image while the next coarse sample loads. */}
    finally{this.previewInFlight=false;if(this.previewAbort===controller)this.previewAbort=undefined;if(this.previewKey&&this.previewCacheKey(this.camera,this.scrubBucket(this.timestamp))!==key&&this.video.dataset.mode==="scrubbing")void this.loadPreview();}
  }
  private async warmScrubPreviews():Promise<void>{
    // Background stills yield to playback and user input, with one request at a
    // time. Do not compete for bandwidth when the device requests data savings.
    if((navigator as Navigator&{connection?:{saveData?:boolean}}).connection?.saveData)return;
    this.previewWarmAbort?.abort();
    const controller=new AbortController();this.previewWarmAbort=controller;
    const camera=this.camera;
    for(const bucket of previewWarmBuckets(this.timestamp,this.zoom)){
      if(controller.signal.aborted||!this.canBackgroundWarm()||camera!==this.camera)break;
      if(!this.recordingSpanAt(bucket))continue;
      const key=this.previewCacheKey(camera,bucket);
      try{await this.createPreviewEntry(camera,bucket,key,controller.signal,6_000);}
      catch(error){if(error instanceof DOMException&&error.name==="AbortError")break;}
    }
    if(this.previewWarmAbort===controller)this.previewWarmAbort=undefined;
  }
  private async useReviewPreview(token=this.previewRequestToken,timestamp=this.timestamp,camera=this.camera){const nearest=this.reviews.filter(item=>item.thumb_path).sort((a,b)=>Math.abs(a.start_time-timestamp)-Math.abs(b.start_time-timestamp))[0];if(!nearest?.thumb_path){if(token===this.previewRequestToken)this.previewImageUrl="";return;}try{const relative=nearest.thumb_path.replace(/^\/media\/frigate\/clips\//,"").replace(/^\/?clips\//,"");const url=this.config?.frigate_url?this.api!.publicUrl(`/clips/${relative}`):await this.signed(`${this.integrationPrefix()}clips/${relative.split("/").map(encodeURIComponent).join("/")}`,300);if(token===this.previewRequestToken&&camera===this.camera)this.previewImageUrl=url;}catch{if(token===this.previewRequestToken)this.previewImageUrl="";}}
  private previousEvent=()=>void this.jumpEvent(-1); private nextEvent=()=>void this.jumpEvent(1);
  private get metadataRepository(): MetadataRepository {
    const instance = this.config?.frigate_client_id ?? "frigate";
    if (!this.metadata || this.metadataApi !== this.api || this.metadataCall !== this.hass?.callWS || this.metadataInstance !== instance) {
      this.metadata = new MetadataRepository(this.api ?? new FrigateApi(), this.hass, instance);
      this.metadataApi = this.api; this.metadataCall = this.hass?.callWS; this.metadataInstance = instance;
    }
    return this.metadata;
  }

  private async jumpEvent(direction: -1 | 1): Promise<void> {
    const camera = this.camera, timestamp = this.timestamp, request = ++this.historyRequestToken;
    const current = () => camera === this.camera && request === this.historyRequestToken;
    try {
      const item = await this.metadataRepository.adjacentEvent(reviewCamera(this.logicalCamera(camera)), timestamp, direction, this.lastReviewId);
      if (!current()) return;
      if (!item) {
        if (direction > 0) await this.goLive();
        else this.warning = "No earlier review event found.";
        return;
      }
      let target = item.start_time;
      try {
        const rows = await this.allRecordings(camera, Math.floor(target - 6), Math.ceil(target + 1));
        const recording = rows.find(row => row.start_time <= target && row.end_time >= target);
        if (recording) target = Math.max(target - 5, recording.start_time);
      } catch { /* Event time is safer than unverified pre-roll when metadata fails. */ }
      if (!current()) return;
      if (isNearLive(target)) { await this.goLive(); return; }
      this.cancelPlayback(); this.cancelPreview();
      this.lastReviewId = item.id; this.timestamp = target; this.mode = "history";
      this.playback?.setTimestamp(target);
      await this.commitHistoricalSeek(target, this.historyRequestToken);
    } catch {
      if (current()) this.warning = "Review events are temporarily unavailable.";
    }
  }
  private integrationPrefix():string{const id=this.config?.frigate_client_id??"frigate";return `/api/frigate/${encodeURIComponent(id)}/`;}
  private go2rtcStream():string{const cam=this.videoStream();return cam.go2rtc_stream??cam.camera;}
  private async webRtcUrl():Promise<string>{const path=`${this.integrationPrefix()}go2rtc/ws/api/ws?src=${encodeURIComponent(this.go2rtcStream())}`;const signed=await this.signed(path,300);const url=new URL(signed,window.location.origin);url.protocol=window.location.protocol==="https:"?"wss:":"ws:";return url.toString();}
  private recordingSpanAt(timestamp:number):TimeSpan|undefined{if(this.verifiedHistorySpan&&this.verifiedHistorySpan.start<=timestamp&&this.verifiedHistorySpan.end>=timestamp)return this.verifiedHistorySpan;return this.timelineReliable?this.spans.find(span=>span.kind==="recording"&&span.start<=timestamp&&span.end>=timestamp):undefined;}
  private continuousRecordingSpan(span:{start:number;end:number}|undefined):{start:number;end:number}|undefined{
    if(!span)return undefined;
    let start=span.start,end=span.end,changed=true;
    const recordings=this.spans.filter(item=>item.kind==="recording").sort((a,b)=>a.start-b.start);
    while(changed){changed=false;for(const item of recordings){if(item.start<=end+1.25&&item.end>=start-1.25&&(item.start<start||item.end>end)){start=Math.min(start,item.start);end=Math.max(end,item.end);changed=true;}}}
    return{start,end};
  }
  private async confirmRecordingAt(timestamp: number): Promise<"available" | "gap" | "unknown"> {
    if (!this.config || !this.api) return "unknown";
    const camera = this.camera, request = this.historyRequestToken;
    try {
      const recordings = await this.allRecordings(camera, Math.floor(timestamp - 30), Math.ceil(Math.min(Date.now() / 1000, timestamp + 600)));
      if (camera !== this.camera || request !== this.historyRequestToken) return "unknown";
      if (!recordingsCoverTimestamp(recordings, timestamp)) return timestamp >= Date.now() / 1000 - 30 ? "unknown" : "gap";
      this.verifiedHistorySpan = mergeTimeline(recordings, [], timestamp - 30, timestamp + 600)
        .find(span => span.kind === "recording" && span.start <= timestamp + .75 && span.end >= timestamp - .75);
      return this.verifiedHistorySpan ? "available" : "unknown";
    } catch { return "unknown"; }
  }
  private async commitHistoricalSeek(target = this.timestamp, request = ++this.historyRequestToken): Promise<void> {
    const camera = this.camera;
    const current = () => request === this.historyRequestToken && camera === this.camera && this.mode === "history";
    if (!current()) return;
    this.cancelConnectionTimers(this.connectionState(camera));
    this.playback?.begin("resolving"); this.historyRecovery.cancel();
    this.video.dataset.mode = "resolving-history";
    const coverage = this.timelineCoverage;
    if (this.timelineReliable && coverage?.camera === camera && target >= coverage.after && target <= coverage.before && this.recordingSpanAt(target)) {
      void this.loadTimeline(false, target); await this.load(true); return;
    }
    let status = await this.loadTimeline(false, target);
    if (status === "stale" && current()) status = await this.loadTimeline(false, target);
    if (!current()) return;
    let availability = recordingAvailability(this.spans, target, status === "ok" && this.timelineReliable);
    if (availability === "gap") availability = await this.confirmRecordingAt(target);
    if (!current()) return;
    if (availability === "gap") {
      this.showRecordingGap(target);
      return;
    }
    if (availability === "unknown") this.warning = "Recording availability could not be checked. Trying the requested time…";
    await this.load(true);
  }
  private showRecordingGap(target: number): void {
    this.historyRecovery.cancel(); this.source?.stop();
    this.historyWindow = undefined; this.previewImageUrl = ""; this.historyHandoff = false;
    this.busy = false; this.warning = "";
    this.video.dataset.mode = "history-gap"; this.playback.cancel("gap");
    this.error = "No footage is available at the requested time.";
    this.historicalDiagnostic = `requested=${target.toFixed(3)}; stage=recording-metadata; result=confirmed-gap`;
  }
  private sourceFrame=(event:Event)=>{if(!this.runtimeActive||this.qualityPromoting)return;if(this.mode==="history"){if(this.video.dataset.mode==="history"){this.warning="";if(this.historyHealthySince!==undefined&&Date.now()-this.historyHealthySince>=SUSTAINED_HEALTH_MS)this.historyRecovery.reset();}return;}const detail=(event as CustomEvent<SourceFrame>).detail,state=this.connectionState(this.camera),continued=state.phase==="healthy"&&state.provider===detail.provider;state.backoff.cancel();state.provider=detail.provider;state.lastFrameAt=detail.at;state.phase="healthy";state.connecting=false;if(!continued||state.healthySince===undefined)state.healthySince=detail.at;if(detail.at-state.healthySince>=SUSTAINED_HEALTH_MS)state.backoff.reset();this.keyframeUrl="";this.busy=false;this.warning="";if(detail.provider==="hls")this.scheduleWebRtcProbe(this.camera);else this.cancelProbeTimer(state);this.scheduleBackgroundPrefetch();this.requestUpdate();};
  private sourceFailure=(event:Event)=>{if(!this.runtimeActive||this.qualityPromoting)return;
    // The old main transport can fail while the automatic SD/HD replacement
    // is decoding. Its failure has no ownership over the pending history seek.
    if(this.qualityAbort && this.qualityAbort===this.historySeekAbort)return;
    this.cancelQualitySwitch();
    if(this.mode==="history"){if(this.video.dataset.mode==="history")this.scheduleHistoryRecovery((event as CustomEvent<SourceFailure>).detail.reason);return;}
    const detail=(event as CustomEvent<SourceFailure>).detail,state=this.connectionState(this.camera);state.provider=detail.provider??this.source?.sourceKind;state.reason=detail.reason;state.healthySince=undefined;this.cancelProbeTimer(state);if(state.connecting){this.requestUpdate();return;}if(state.provider==="webrtc"){state.phase="switching";this.refreshKeyframe();this.requestUpdate();void this.load(false,false,"fallback");}else this.scheduleRecovery(detail.reason);};
  private scheduleRecovery(reason:string){const state=this.connectionState(this.camera);state.reason=reason;state.connecting=false;state.healthySince=undefined;this.cancelProbeTimer(state);this.refreshKeyframe();if(document.visibilityState==="hidden"||navigator.onLine===false){state.phase="interrupted";state.backoff.cancel();this.requestUpdate();return;}state.phase="retrying";state.backoff.schedule(()=>{if(this.runtimeActive&&this.mode==="live"&&this.camera)this.load(false,false,"retry");});this.requestUpdate();}
  private canProbeWebRtc(camera:string):boolean{const cam=this.config?.cameras.find(item=>item.name===camera);return Boolean(this.hass&&cam&&!cam.live_url&&cam.live_provider!=="hls");}
  private scheduleWebRtcProbe(camera:string,delay=WEBRTC_PROBE_MS):void{const state=this.connectionState(camera);if(!this.canProbeWebRtc(camera)||state.provider!=="hls"||state.probing||state.probeTimer||document.visibilityState==="hidden"||navigator.onLine===false)return;state.nextProbeAt=Date.now()+delay;state.probeTimer=setTimeout(()=>{state.probeTimer=undefined;state.nextProbeAt=undefined;void this.probeWebRtc(camera);},delay);}
  private async probeWebRtc(camera: string): Promise<void> {
    const state = this.connectionState(camera);
    if (this.qualityBusy || !this.runtimeActive || this.mode !== "live" || this.camera !== camera || state.provider !== "hls" || state.probing || !this.source || this.paused || document.hidden) return;
    const token = this.loadToken, generation = ++state.probeGeneration;
    const current = () => this.runtimeActive && this.mode === "live" && this.camera === camera && token === this.loadToken && generation === state.probeGeneration;
    state.probing = true;
    try {
      const url = await this.webRtcUrl();
      if (!current()) return;
      await this.source.probeWebRTC(url, !this.paused);
      if (!current()) return;
      state.provider = "webrtc"; state.phase = "healthy"; state.healthySince = Date.now(); state.reason = undefined;
      this.requestUpdate();
    } catch (error) {
      if (current()) state.reason = `WebRTC recovery probe: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      if (current()) {
        state.probing = false;
        if (state.provider === "hls" && !state.probeTimer) this.scheduleWebRtcProbe(camera);
      }
    }
  }
  private cancelProbeTimer(state:CameraConnectionState):void{state.probeGeneration++;if(state.probeTimer!==undefined)clearTimeout(state.probeTimer);state.probeTimer=undefined;state.nextProbeAt=undefined;state.probing=false;}
  private cancelConnectionTimers(state:CameraConnectionState):void{state.backoff.cancel();this.cancelProbeTimer(state);}
  private retryNow=()=>{const state=this.connectionState(this.camera);state.backoff.cancel();state.phase="connecting";void this.load(false,false,"retry");};
  private connectionLost = (): void => {
    this.cancelQualitySwitch();
    if (this.mode === "history") {
      this.historyRecovery.cancel(); this.historyHealthySince = undefined;
      if (this.busy) { this.cancelPlayback("suspended"); this.busy = false; this.video.dataset.mode = "history-load-error"; }
      if (this.video.dataset.mode !== "history-gap" && this.video.dataset.mode !== "scrubbing") this.warning = "Connection interrupted. Reconnecting…";
      return;
    }
    const state = this.connectionState(this.camera);
    state.reason = "Browser reported an offline state"; state.phase = "interrupted"; state.healthySince = undefined;
    if (state.connecting) { this.cancelPlayback("suspended"); this.busy = false; }
    this.cancelConnectionTimers(state); this.refreshKeyframe(); this.requestUpdate();
  };
  private connectionReturned = (): void => {
    if (!this.runtimeActive || document.visibilityState === "hidden") return;
    const camera = this.camera, mode = this.mode, token = this.loadToken;
    const current = () => this.runtimeActive && token === this.loadToken && camera === this.camera && mode === this.mode;
    if (mode === "history") {
      if (this.video.dataset.mode === "scrubbing" || this.video.dataset.mode === "history-gap" || this.busy || this.paused) return;
      this.historyRecovery.cancel();
      if (this.video.ended) { this.refreshHistoricalTimeline(this.timestamp); this.mediaEnded(); return; }
      if (this.video.dataset.mode === "history-load-error") { void this.load(true, true); return; }
      void this.source?.verifyHealthy(5_000).then(() => { if (current()) this.source?.monitorHistory(); })
        .catch(error => { if (current()) this.scheduleHistoryRecovery(String(error)); });
      return;
    }
    const state = this.connectionState(camera);
    state.backoff.cancel();
    if (state.connecting || this.paused) return;
    state.phase = "connecting"; this.requestUpdate();
    if (this.source?.sourceKind) {
      void this.source.verifyHealthy(5_000).then(() => {
        if (!current()) return;
        state.phase = "healthy";
        if (state.provider === "hls") this.scheduleWebRtcProbe(camera, 5_000);
        this.requestUpdate();
      }).catch(error => { if (current()) this.scheduleRecovery(String(error)); });
    } else void this.load(false, false, "retry");
  };
  private visibilityChanged = (): void => {
    if (document.visibilityState === "hidden") {
      this.cancelQualitySwitch();
      this.cancelConnectionTimers(this.connectionState(this.camera)); this.historyRecovery.cancel();
      this.source?.cancelRecoveryProbe();
      this.previewWarmAbort?.abort(); return;
    }
    this.connectionReturned();
  };

  private scheduleHistoryRecovery(reason: string): void {
    if (!this.runtimeActive || this.mode !== "history") return;
    this.connectionState(this.camera).reason = reason; this.historyHealthySince = undefined;
    this.holdDisplayedFrame(); this.video.dataset.mode = "history-load-error";
    this.error = ""; this.warning = "Connection interrupted. Reconnecting…";
    this.playback?.cancel("recovering");
    if (this.paused || document.hidden || navigator.onLine === false || this.historyRecovery.nextRetryAt) return;
    const camera = this.camera, request = this.historyRequestToken;
    this.historyRecovery.schedule(() => {
      if (this.runtimeActive && this.mode === "history" && camera === this.camera && request === this.historyRequestToken) void this.load(true, true);
    });
  }
  private canExtendHistoryWindow():boolean{
    if(!this.historyWindow)return false;
    const now=Date.now()/1000,span=this.continuousRecordingSpan(this.recordingSpanAt(this.timestamp));
    // A near-live playlist can end before the URL's requested boundary. Use
    // the actual playback position when checking for finalized continuation.
    if(span)return Math.min(span.end,now-3)>this.timestamp+1;
    const probe=this.historyWindow.end+.25,coverage=this.timelineCoverage;
    if(this.timelineReliable&&coverage?.camera===this.camera&&coverage.before>=probe)return false;
    return historicalVodWindow(this.timestamp,now).end>this.historyWindow.end+1;
  }
  private refreshHistoricalTimeline(timestamp:number):void{
    const now=Date.now()/1000;
    const recent=now-timestamp<90;
    const interval=recent?3:this.video.ended?5:15;
    if(this.historyTimelineRefresh||now-this.historyTimelineRefreshAt<interval)return;

    const coverage=this.timelineCoverage;
    const halfWindow=secondsForZoom(this.zoom)/2;
    // Keep a little coverage ahead of the visible window as its playhead advances.
    const after=Math.floor(timestamp-halfWindow);
    const before=Math.ceil(Math.min(now,timestamp+halfWindow+15));
    if(!recent&&coverage?.camera===this.camera&&coverage.after<=after&&coverage.before>=before)return;

    this.historyTimelineRefreshAt=now;
    const request=recent?this.loadTimeline(true,timestamp,true):this.loadTimeline(true,timestamp);
    this.historyTimelineRefresh=request;
    void request.then(status=>{
      if(this.historyTimelineRefresh!==request)return;
      this.historyTimelineRefresh=undefined;
      if(status==="ok")this.mediaEnded();
    });
  }
  private async prepareHistoryHandoffFrame(timestamp:number):Promise<void>{
    this.historyHandoff=true;
    this.holdDisplayedFrame();
    if(this.previewImageUrl)return;
    const camera=this.camera,token=this.loadToken,bucket=this.scrubBucket(timestamp),key=this.previewCacheKey(camera,bucket),controller=new AbortController();
    const timeout=window.setTimeout(()=>controller.abort(),1_500);
    try{
      const entry=await this.createPreviewEntry(camera,bucket,key,controller.signal,1_500);
      if(!controller.signal.aborted&&token===this.loadToken&&this.mode==="history"&&this.camera===camera&&this.historyRollover){this.previewImageUrl=entry.url;this.previewTimestamp=bucket;}
    }catch{/* The current video frame remains visible until the actual source handoff starts. */}
    finally{window.clearTimeout(timeout);}
  }
  private releaseHistoryHandoff(token:number):void{
    window.clearTimeout(this.historyHandoffReleaseTimer);
    this.historyHandoffReleaseTimer=window.setTimeout(()=>{
      this.historyHandoffReleaseTimer=undefined;
      if(token!==this.loadToken||this.mode!=="history"||this.video.dataset.mode!=="history")return;
      const release=()=>{if(token!==this.loadToken||this.mode!=="history")return;this.previewImageUrl="";this.historyHandoff=false;};
      requestAnimationFrame(()=>requestAnimationFrame(release));
    },180);
  }
  private async rolloverHistory():Promise<void>{
    if(this.paused||this.qualityBusy||document.hidden||this.historyRollover||Date.now()<this.historyRolloverAfter||!this.canExtendHistoryWindow())return;
    this.historyRollover=true;
    const target=this.timestamp;
    const token=this.loadToken;
    const request=this.historyRequestToken;
    try{
      await this.prepareHistoryHandoffFrame(target);
      if(token!==this.loadToken||this.mode!=="history"||this.video.dataset.mode!=="history")return;
      await this.load(true,true);
    }finally{
      // A finalized row can briefly precede playable media. Do not spin on the
      // same tail while waiting for Frigate to publish the next segment.
      if(request===this.historyRequestToken){this.historyRollover=false;this.historyRolloverAfter=Date.now()+3000;}
    }
  }
  private mediaTimeUpdate=()=>{
    if(this.mode!=="history"||this.video.dataset.mode!=="history"||this.video.seeking)return;
    const start=Number(this.video.dataset.start);
    const timestamp=this.source?.wallClockTimestamp(start)??historicalTimestamp(this.video.dataset.start,this.video.currentTime);
    if(timestamp===undefined)return;
    if(isNearLive(timestamp)){void this.goLive();return;}
    this.timestamp=timestamp;
    this.playback?.setTimestamp(timestamp);
  };
  private mediaEnded=()=>{
    if(this.mode==="history"&&this.video.dataset.mode==="history"&&!this.paused&&this.historyTail.exhausted(this.video))void this.rolloverHistory();
  };
  private async load(seek:boolean,forceHistoryWindow=false,liveIntent:LiveIntent="initial"){
    if(!this.config||!this.source)return;
    const liveState=this.mode==="live"?this.connectionState(this.camera):undefined;
    if(liveState?.connecting)return;
    const token=++this.loadToken;
    const operation=liveState?this.playback.begin("loading"):undefined;
    this.historySeekAbort?.abort();
    this.startupBufferPercent=undefined;
    this.busy=true;
    this.error="";
    try{
      let url:string;
      if(this.mode==="live"){
        const state=liveState!;state.connecting=true;state.phase=liveIntent==="fallback"?"switching":liveIntent==="retry"?"retrying":"connecting";state.backoff.cancel();this.refreshKeyframe();this.requestUpdate();
        this.historyWindow=undefined;
        const cam=this.videoStream();
        this.video.dataset.mode="loading-live";
        delete this.video.dataset.start;
        if(liveIntent!=="fallback"&&!cam.live_url&&cam.live_provider!=="hls"&&this.hass){
          try{
            const webRtcUrl=await this.webRtcUrl();
            if(token!==this.loadToken)return;
            await this.source.loadWebRTC(webRtcUrl,!this.paused,liveIntent==="retry");
            if(token!==this.loadToken)return;
            this.video.dataset.mode="live";
            if(operation)this.playback.transition(operation,this.paused?"paused":"playing");
            if(this.paused){state.provider="webrtc";state.phase="healthy";state.healthySince=Date.now();}
            return;
          }catch(error){
            if(token!==this.loadToken)return;state.reason=error instanceof Error?error.message:String(error);state.phase="switching";this.refreshKeyframe();this.requestUpdate();
          }
        }
        if(cam.live_url)url=cam.live_url;
        else if(cam.entity&&this.hass){
          const stream=await cancellable(this.hass.callWS<{url:string}>({type:"camera/stream",entity_id:cam.entity,format:"hls"}),operation?.signal);
          url=stream.url;
        }else throw new Error("Configure camera.entity or live_url for live playback");
        if(token!==this.loadToken)return;
        await this.source.load(url,!this.paused,liveIntent!=="initial");
        if(token!==this.loadToken)return;
        this.video.dataset.mode="live";
        if(operation)this.playback.transition(operation,this.paused?"paused":"playing");
        if(this.paused){state.provider="hls";state.phase="healthy";state.healthySince=Date.now();this.scheduleWebRtcProbe(this.camera);}
      }else{
        const target=this.timestamp;
        await this.loadHistoricalPlayback(target,token,seek,forceHistoryWindow);
      }
    }catch(e){
      if(token!==this.loadToken||e instanceof DOMException&&e.name==="AbortError")return;
      if(this.mode==="history"){
        const target=this.timestamp,reason=`Historical ${Math.floor(target)}: ${e instanceof Error?e.message:String(e)}`;
        // A failed playlist is not gap evidence. Revalidate after the bounded
        // transport retries, including recordings retired since cache warming.
        const availability=navigator.onLine===false?"unknown":await this.confirmRecordingAt(target);
        if(token!==this.loadToken)return;
        if(availability==="gap"){this.showRecordingGap(target);return;}
        this.connectionState(this.camera).reason=reason;this.video.dataset.mode="history-load-error";
        this.error=HISTORY_LOAD_ERROR;this.scheduleHistoryRecovery(reason);
      }
      else this.scheduleRecovery(e instanceof Error?e.message:String(e));
    }finally{
      if(liveState&&token===this.loadToken)liveState.connecting=false;
      if(token===this.loadToken){this.busy=false;this.requestUpdate();}
    }
  }
  private async loadHistoricalPlayback(requested: number, token: number, seek: boolean, forceHistoryWindow: boolean): Promise<void> {
    if (!this.source || !this.config) return;
    const previousQuality=this.activeQuality;
    const previousTime=this.source.wallClockTimestamp(this.historyWindow?.start)??requested;
    const hadSource=!!this.source.currentUrl;
    const multistream = Boolean(this.logicalCamera().streams);
    let recordingSpans = this.spans.filter(span => span.kind === "recording");
    const cached = multistream && !forceHistoryWindow ? this.cachedHistoryQuality(requested) : undefined;
    if (multistream) {
      let quality = cached?.quality;
      if (!quality) {
        const after = Math.floor(requested - 30);
        const before = Math.ceil(Math.min(Date.now() / 1000, requested + 600));
        const rows = await this.qualityRecordings(this.camera, after, before);
        if (token !== this.loadToken) return;
        quality = availableQuality(this.preferredQuality, rows, requested) ?? this.preferredQuality;
        recordingSpans = timelineDisplaySpans(mergeTimeline(rows[quality], [], after, before));
      }
      if (quality !== this.activeQuality) {
        this.historyWindow = undefined;
        this.verifiedHistorySpan = undefined;
      }
      this.activeQuality = quality;
      this.qualityNote = quality === this.preferredQuality ? "" :
        `Using ${quality.toUpperCase()} · ${this.preferredQuality.toUpperCase()} unavailable here`;
    }
    const recordingCamera = this.videoStream().camera;
    const connection = (navigator as Navigator & {connection?: {downlink?: number}}).connection;
    const lowBandwidth = typeof connection?.downlink === "number" && connection.downlink > 0 && connection.downlink <= 2;
    const preferStarter = lowBandwidth || (this.slowHistoryUntil.get(recordingCamera) ?? 0) > Date.now();
    const resolution = cached?.resolution ?? resolveRecordingTarget(requested, recordingSpans, 3)
      ?? { timestamp: requested, span: multistream ? undefined : this.recordingSpanAt(requested), adjusted: false, preference: "nearest" as const };
    if (!multistream) resolution.span = this.continuousRecordingSpan(resolution.span);
    const controller = new AbortController();
    this.historySeekAbort?.abort(); this.historySeekAbort = controller;
    const operation = this.playback?.begin("loading");
    const cancel = () => controller.abort();
    operation?.signal.addEventListener("abort", cancel, { once: true });
    const camera = this.camera;
    try {
      const session = new HistorySession(this.video, this.source);
      const seekMain = async () => {
        this.holdDisplayedFrame();this.video.pause();
        return session.seek({
        requested, resolution, window: this.historyWindow, force: forceHistoryWindow,
        seek, preferStarter, paused: () => this.paused, signal: controller.signal,
        owns: () => token === this.loadToken && camera === this.camera,
        url: async (start, end) => this.config!.frigate_url ? this.api!.vodUrl(recordingCamera, start, end)
          : this.signed(`${this.integrationPrefix()}vod/${encodeURIComponent(recordingCamera)}/start/${start}/end/${end}/index.m3u8`),
        buffer: percent => { this.startupBufferPercent = percent; },
        progress: state => {
          if (!state.window.starter && state.elapsedMs >= 8_000 && (state.stage === "decoded-frame" || state.stage === "media-metadata" && state.error)) {
            this.slowHistoryUntil.set(recordingCamera, Date.now() + 5 * 60_000);
          }
          this.video.dataset.mode = "loading-history";
          this.video.dataset.start = String(state.window.start);
          this.historicalDiagnostic = this.historyDiagnostic(state.requested, state.target, state.span, state.window, state.attempt, state.stage, state.error, state.actual) +
            `; sessionElapsedMs=${state.elapsedMs}${state.previousFailure ? `; previousFailure=${state.previousFailure}` : ""}`;
        },
        });
      };
      let result: Awaited<ReturnType<HistorySession["seek"]>>;
      if(hadSource&&previousQuality!==this.activeQuality){
        const selected=this.activeQuality;
        this.qualityAbort=controller;this.qualityBusy=selected;
        // Automatic recording fallback gets the same decoded handoff as an
        // explicit quality press; it cannot blank the main player on startup.
        await this.qualityHandoff.run({
          main:this.video,viewport:this.viewport,signal:controller.signal,
          prepare:async(source,video,candidateSignal)=>{
            await this.openQuality(source,video,selected,"history",requested,candidateSignal,resolution.span?resolution:undefined);
          },
          promote:async()=>{this.qualityPromoting=true;result=await seekMain();},
          rollback:async()=>{
            this.activeQuality=previousQuality;
            await this.openQuality(this.source!,this.video,previousQuality,"history",previousTime,controller.signal);
          },
          hold:video=>{this.previewImageUrl="";this.holdDisplayedFrame(video);},
        });
      }else result=await seekMain();
      if (token !== this.loadToken || controller.signal.aborted) return;
      this.historyWindow = result!.window;
      this.historyTail.reset();
      this.video.dataset.mode = "history";
      this.timestamp = result!.timestamp; this.previewTimestamp = result!.timestamp;
      this.playback?.setTimestamp(result!.timestamp);
      if (operation) this.playback?.transition(operation, this.paused ? "paused" : "playing");
      if (!this.historyHandoff) this.previewImageUrl = "";
      this.error = ""; this.warning = "";
      if (this.paused) this.video.pause();
      this.source.monitorHistory?.();
      this.historyHealthySince = Date.now();
      if (this.historyHandoff) this.releaseHistoryHandoff(token);
    } finally {
      if(this.qualityAbort===controller){this.qualityAbort=undefined;this.qualityBusy=undefined;}
      if(token===this.loadToken)this.qualityPromoting=false;
      operation?.signal.removeEventListener("abort", cancel);
    }
  }
  private historyDiagnostic(requested:number,resolved:number,span:{start:number;end:number}|undefined,windowRange:{start:number;end:number},attempt:number,stage:string,error?:unknown,actual?:number):string{const ranges=seekableRanges(this.video).map(range=>`${range.start.toFixed(2)}-${range.end.toFixed(2)}`).join(",")||"none",message=error instanceof Error?error.message:error===undefined?"none":String(error),status=message.match(/(?:HTTP|Frigate|status)\D*(\d{3})/i)?.[1]??"not reported";return`requested=${requested.toFixed(3)}; resolved=${resolved.toFixed(3)}${actual===undefined?"":`; decoded=${actual.toFixed(3)}`}; segment=${span?`${span.start.toFixed(3)}-${span.end.toFixed(3)}`:"unknown"}; vod=${windowRange.start}-${windowRange.end}; HTTP=${status}; seekable=${ranges}; currentTime=${this.video.currentTime.toFixed(3)}; mappedTarget=${this.source?.mediaTimeForTimestamp(resolved,windowRange.start).toFixed(3)}; readyState=${this.video.readyState}; seeking=${this.video.seeking}; paused=${this.video.paused}; decodedFrames=${(this.video as HTMLVideoElement&{webkitDecodedFrameCount?:number}).webkitDecodedFrameCount??this.video.getVideoPlaybackQuality?.().totalVideoFrames??"unreported"}; mediaError=${this.video.error?.code??"none"}; attempt=${attempt}; stage=${stage}; error=${message}`;}
  private scheduleBackgroundPrefetch():void{const currentMonth=monthKey(new Date(this.timestamp*1000)),key=`${this.camera}:${this.zoom}:${currentMonth}`;if(this.backgroundPrefetchKey===key)return;this.backgroundPrefetchKey=key;window.clearTimeout(this.backgroundPrefetchTimer);window.clearTimeout(this.calendarPrefetchTimer);window.clearTimeout(this.previewWarmTimer);this.backgroundPrefetchTimer=window.setTimeout(async()=>{this.backgroundPrefetchTimer=undefined;if(!this.canBackgroundWarm())return;await this.loadTimeline(true);},150);this.calendarPrefetchTimer=window.setTimeout(async()=>{this.calendarPrefetchTimer=undefined;if(!this.canBackgroundWarm()||this.calendarOpen)return;this.calendarMonth=currentMonth;await this.loadCalendarCoverage(true);},1_200);this.previewWarmTimer=window.setTimeout(()=>{this.previewWarmTimer=undefined;if(this.canBackgroundWarm())void this.warmScrubPreviews();},2_500);}
  private canBackgroundWarm():boolean{return this.runtimeActive&&this.mode==="live"&&!document.hidden&&this.connectionState(this.camera).phase==="healthy";}
  private ensureTimelineWarm(timestamp:number):void {
    this.timelineWarmTarget=timestamp;
    const margin=secondsForZoom(this.zoom);
    const coverage=this.timelineCoverage;
    const right=Math.min(timestamp+margin,Date.now()/1000-15);
    if(coverage?.camera===this.camera&&timestamp-margin>=coverage.after&&right<=coverage.before)return;
    if(this.timelineWarmTimer!==undefined||this.timelineWarmRequest)return;
    this.timelineWarmTimer=window.setTimeout(()=>{
      this.timelineWarmTimer=undefined;
      const anchor=this.timelineWarmTarget??this.timestamp;
      const request=this.loadTimeline(true,anchor);
      this.timelineWarmRequest=request;
      void request.finally(()=>{
        if(this.timelineWarmRequest!==request)return;
        this.timelineWarmRequest=undefined;
        if(this.timelineWarmTarget!==undefined&&Math.abs(this.timelineWarmTarget-anchor)>margin/2){
          this.ensureTimelineWarm(this.timelineWarmTarget);
        }
      });
    },70);
  }

  private async loadTimeline(prefetch=false,anchor=this.timestamp,refreshRecent=false):Promise<"ok"|"error"|"stale"> {
    if(!this.config||!this.api)return"error";
    const camera=this.camera,seconds=secondsForZoom(this.zoom),now=Date.now()/1000;
    const coverage=this.timelineCoverage;
    const visibleAfter=Math.floor(anchor-seconds/2),visibleBefore=Math.ceil(Math.min(now,anchor+seconds/2));
    this.timelineLoadedAt=now;
    if(!prefetch&&coverage?.camera===camera&&coverage.after<=visibleAfter&&coverage.before>=visibleBefore&&(this.mode==="history"||now-coverage.fetchedAt<30)){
      this.timelineReliable=true;
      return"ok";
    }
    if(prefetch&&this.timelineForegroundToken!==0)return"stale";
    const token=prefetch?this.timelineToken:++this.timelineToken;
    if(!prefetch)this.timelineForegroundToken=token;
    const isStale=()=>camera!==this.camera||token!==this.timelineToken||(prefetch&&this.timelineForegroundToken!==0);
    const edgeMargin=Math.min(seconds*2.5,6*3600);
    const radius=seconds/2+(prefetch?edgeMargin:0);
    const windowBounds={after:Math.floor(anchor-radius),before:Math.ceil(Math.min(now,anchor+radius))};
    let {after,before}=windowBounds;
    if(prefetch&&refreshRecent&&coverage?.camera===camera){
      // Completed segments can appear inside a previously queried interval.
      // Refresh the final minute while retaining older timeline geometry.
      after=Math.max(after,Math.min(coverage.before-60,now-60));
    }else if(prefetch){
      const fresh=coverage?.camera===camera&&now-coverage.fetchedAt<30;
      const range=timelinePrefetchRange(after,before,fresh?coverage:undefined);
      if(!range)return "ok";
      ({after,before}=range);
    }

    try{
      if(this.config.demo){
        const recordings=[{start_time:after+radius*.05,end_time:before-radius*.15},{start_time:anchor+radius*.2,end_time:before-radius*.02}];
        this.reviews=[{id:"demo-alert",camera,start_time:anchor-radius*.12,end_time:anchor-radius*.08,severity:"alert"},{id:"demo-detection",camera,start_time:anchor+radius*.3,end_time:anchor+radius*.31,severity:"detection"}];
        this.spans=mergeTimeline(recordings,this.reviews,after,before);
        this.timelineCoverage={camera,after,before,fetchedAt:now};
        this.timelineReliable=true;
        return"ok";
      }

      let request=[...this.timelineRequests].find(item=>item.camera===camera&&item.after<=after&&item.before>=before);
      if(!request){
        const pending={camera,after,before,result:this.fetchTimelinePayload(camera,after,before)};
        request=pending;
        this.timelineRequests.add(pending);
        void pending.result.finally(()=>this.timelineRequests.delete(pending)).catch(()=>undefined);
      }
      const payload=await request.result;
      if(isStale())return"stale";
      const previous=this.timelineCoverage;
      const edges=retainTimelineEdges(this.spans,previous?.camera===camera?previous:undefined,request.after,request.before,edgeMargin,windowBounds);
      const applied={camera,after:edges.after,before:edges.before,fetchedAt:now};
      const recordings=edges.recordings.concat(payload.recordings);
      if(payload.qualityRecordings){
        const qualitySpans: Partial<Record<VideoQuality,TimeSpan[]>>={};
        for(const quality of ["sd","hd"] as const){
          const retained=retainTimelineEdges(this.qualitySpans[quality]??[],previous?.camera===camera?previous:undefined,request.after,request.before,edgeMargin,windowBounds);
          qualitySpans[quality]=mergeTimeline(retained.recordings.concat(payload.qualityRecordings[quality]),[],applied.after,applied.before);
        }
        this.qualitySpans=qualitySpans;
      }
      const oldReviews=this.reviews.filter(item=>item.camera===camera&&item.start_time<applied.before&&(item.end_time??item.start_time+1)>applied.after);
      this.reviews=oldReviews;
      this.spans=mergeTimeline(recordings,oldReviews,applied.after,applied.before);
      this.timelineCoverage=applied;
      this.timelineReliable=true;
      if(this.warning==="Recording availability is temporarily unavailable.")this.warning="";

      void payload.reviews.then(reviews=>{
        if(this.timelineCoverage!==applied||camera!==this.camera||token!==this.timelineToken)return;
        if(reviews){
          const retained=oldReviews.filter(item=>item.start_time>=request.before||(item.end_time??item.start_time+1)<=request.after);
          this.reviews=[...new Map([...retained,...reviews].map(item=>[item.id,item])).values()];
          this.spans=mergeTimeline(recordings,this.reviews,applied.after,applied.before);
          if(this.warning.startsWith("Review"))this.warning="";
        }else{
          this.warning="Review events are temporarily unavailable; recording coverage is still current.";
        }
        void this.loadTimelineThumbnails(this.reviews,token);
      });
      return"ok";
    }catch{
      if(isStale())return"stale";
      if(!prefetch){
        this.timelineReliable=this.timelineCoverage?.camera===camera;
        this.warning="Recording availability is temporarily unavailable.";
      }
      return"error";
    }finally{
      if(!prefetch&&this.timelineForegroundToken===token)this.timelineForegroundToken=0;
    }
  }

  private async fetchTimelinePayload(camera:string,after:number,before:number):Promise<TimelinePayload> {
    const repository=this.metadataRepository,config=this.logicalCamera(camera);
    const reviews=repository.reviews(reviewCamera(config),after,before)
      .then(rows=>rows.map(row=>({...row,camera}))).catch(()=>undefined);
    if(config.streams){
      const qualityRecordings=await this.qualityRecordings(camera,after,before);
      return {recordings:[...qualityRecordings.sd,...qualityRecordings.hd],qualityRecordings,reviews};
    }
    return {recordings:await repository.recordings(camera,after,before),reviews};
  }
  private async loadTimelineThumbnails(reviews:ReviewItem[],token:number):Promise<void>{const coverage=this.timelineCoverage,candidates=reviews.filter(item=>item.thumb_path).sort((a,b)=>Math.abs(a.start_time-this.timestamp)-Math.abs(b.start_time-this.timestamp)).slice(0,12);const entries=await Promise.all(candidates.map(async item=>{const path=item.thumb_path!;try{let cached=this.thumbnailUrls.get(path);if(!cached||cached.expires<=Date.now()){const relative=path.replace(/^\/media\/frigate\/clips\//,"").replace(/^\/?clips\//,"");const url=this.config?.frigate_url?this.api!.publicUrl(`/clips/${relative}`):await this.signed(`${this.integrationPrefix()}clips/${relative.split("/").map(encodeURIComponent).join("/")}`,300);cached={url,expires:Date.now()+240_000};this.thumbnailUrls.set(path,cached);}return[item.id,cached.url] as const;}catch{return undefined;}}));if(token!==this.timelineToken||coverage!==this.timelineCoverage)return;this.timelineThumbnails=new Map(entries.filter((entry):entry is readonly[string,string]=>entry!==undefined));}
  private async takeScreenshot(){try{let blob:Blob;try{blob=await screenshot(this.video,this.config?.frigate_url?this.api!.snapshotUrl(this.videoStream().camera,this.timestamp):undefined);}catch{if(!this.hass)throw new Error("Screenshot unavailable");const start=Math.max(0,Math.floor(this.timestamp-5)),end=Math.max(start+1,Math.min(Math.ceil(Date.now()/1000),Math.ceil(this.timestamp+1))),path=`${this.integrationPrefix()}recording/${encodeURIComponent(this.videoStream().camera)}/start/${start}/end/${end}`;blob=await screenshotFromVideoUrl(await this.signed(path,180),Math.min(this.timestamp-start,end-start-.05));}const file=new File([blob],`${this.camera}-${Math.floor(this.timestamp)}.jpg`,{type:blob.type});if(navigator.share&&navigator.canShare?.({files:[file]}))await navigator.share({files:[file]});else{const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}}catch(e){this.error=e instanceof Error?e.message:String(e);}}
}

@customElement("blue-frigate-card-editor")
export class BlueFrigateCardEditor extends LitElement {
  @property({attribute:false}) hass?:Hass; @state() private config?:CardConfig;
  setConfig(config:CardConfig){this.config=config;}
  render(){return html`<label>Optional direct Frigate URL <input .value=${this.config?.frigate_url??""} @change=${this.change}></label><p>By default, Blue uses the authenticated Home Assistant Frigate integration.</p>`;}
  private change=(e:Event)=>{const config={...this.config,frigate_url:(e.target as HTMLInputElement).value} as CardConfig;this.config=config;this.dispatchEvent(new CustomEvent("config-changed",{detail:{config},bubbles:true,composed:true}));};
}
