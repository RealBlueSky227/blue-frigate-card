import { SourceAdapter } from "./source-adapter";
import { abortError, cancellable } from "../state/async-request";

/** Temporary, always-muted decoder. The main element never moves or remounts. */
export class QualityHandoff {
  constructor(private readonly makeSource = (video: HTMLVideoElement) => new SourceAdapter(video)) {}

  async run(options: {
    main: HTMLVideoElement; viewport: HTMLElement; signal: AbortSignal;
    prepare: (source: SourceAdapter, video: HTMLVideoElement, signal: AbortSignal) => Promise<void>;
    promote: () => Promise<void>;
    rollback: () => Promise<void>;
    hold: (video: HTMLVideoElement) => void;
  }): Promise<void> {
    const {main, viewport, signal} = options;
    const candidate = document.createElement("video");
    candidate.className = "quality-candidate";
    candidate.muted = true; candidate.defaultMuted = true; candidate.playsInline = true;
    candidate.setAttribute("aria-hidden", "true");
    candidate.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;z-index:6;opacity:.001;pointer-events:none;background:#000";
    viewport.append(candidate);
    const source = this.makeSource(candidate);
    const lifetime = new AbortController();
    let frame = 0, paint = 0, promoted = false;
    const check = () => { if (signal.aborted) throw abortError(); };
    const sync = () => { candidate.style.transform = main.style.transform; frame = requestAnimationFrame(sync); };
    const abort = () => { lifetime.abort(); source.destroy(); };
    signal.addEventListener("abort", abort, {once:true});
    try {
      check(); sync();
      // prepare must prove decoded frames, including a verified historical seek.
      await cancellable(options.prepare(source, candidate, lifetime.signal), signal, 90_000); check();
      candidate.style.opacity = "1";
      // Paint the verified replacement before touching the old transport.
      await cancellable(new Promise<void>(resolve => {
        paint=requestAnimationFrame(() => {paint=requestAnimationFrame(() => resolve());});
      }), signal);
      check(); promoted = true;
      await options.promote(); check();
    } catch (error) {
      if (promoted && !signal.aborted) {
        try { await options.rollback(); }
        catch { if (!signal.aborted) options.hold(candidate); }
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      lifetime.abort();
      cancelAnimationFrame(frame); cancelAnimationFrame(paint); source.destroy(); candidate.remove();
    }
  }
}
