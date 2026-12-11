import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { Hass, TalkConfig } from "../types";
import { TalkSession, type TalkStatus } from "../talk/talk-session";
import { talkWebSocketUrl } from "../talk/talk-url";

@customElement("blue-talk-control")
export class TalkControl extends LitElement {
  @property({ attribute: false }) config?: TalkConfig;
  @property({ attribute: false }) hass?: Hass;
  @property() camera = "";
  @property() instance = "frigate";
  @property({ type: Boolean }) available = true;
  @state() private status: TalkStatus = { phase: "idle", message: "Tap to talk" };
  private readonly session = new TalkSession();
  private context = "";

  constructor() {
    super();
    this.session.addEventListener("change", event => {
      this.status = (event as CustomEvent<TalkStatus>).detail;
      this.dispatchEvent(new CustomEvent("talk-status", { detail: this.status, bubbles: true, composed: true }));
    });
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.visibilityChanged);
    window.addEventListener("pagehide", this.stop);
    window.addEventListener("offline", this.stop);
  }

  disconnectedCallback(): void {
    this.stop();
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    window.removeEventListener("pagehide", this.stop);
    window.removeEventListener("offline", this.stop);
    super.disconnectedCallback();
  }

  protected willUpdate(_changed: PropertyValues): void {
    const context = JSON.stringify([this.camera, this.instance, this.config?.stream_name, this.config?.go2rtc_url, this.available]);
    if (context !== this.context) { this.context = context; this.stop(); }
  }

  private visibilityChanged = (): void => { if (document.hidden) this.stop(); };
  private stop = (): void => { this.session.stop(); };
  private isolate = (event: Event): void => { event.stopPropagation(); };
  private toggle = (event: Event): void => {
    event.stopPropagation();
    if (this.session.active) { this.stop(); return; }
    if (!this.available || !this.config || !this.isConnected || document.hidden || navigator.onLine === false) return;
    const config = this.config, hass = this.hass, instance = this.instance;
    this.dispatchEvent(new Event("talk-start"));
    void this.session.start(() => talkWebSocketUrl(config, hass, instance));
  };

  static styles = css`
    :host{display:block;position:relative;flex:0 0 auto}
    button{display:flex;align-items:center;justify-content:center;width:var(--talk-size,44px);height:var(--talk-size,44px);box-sizing:border-box;padding:0;border:0;border-radius:50%;box-shadow:inset 0 0 0 1px #ffffff30;background:var(--talk-background,#15171acc);color:#fff;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none}
    button:focus-visible{outline:2px solid #fff;outline-offset:2px}
    button:disabled{opacity:.4;cursor:default}
    button.connecting,button.requesting{background:#806100}
    button.talking{background:#d92d3a}
    button.error{box-shadow:inset 0 0 0 2px #ffaaa5}
    svg{width:24px;height:24px;display:block;fill:currentColor;pointer-events:none}
    .note{position:absolute;right:0;bottom:calc(var(--talk-size,44px) + 8px);width:max-content;max-width:210px;box-sizing:border-box;border-radius:9px;background:#101113ed;color:#fff;padding:7px 9px;font:12px/1.35 system-ui;pointer-events:none}
  `;

  render() {
    const active = this.session.active;
    const label = active ? "Stop talking" : this.available ? "Tap to talk" : "Talk is available in Live";
    return html`<button type="button" class=${this.status.phase} aria-label=${label}
      aria-pressed=${active ? "true" : "false"} title=${this.status.message}
      ?disabled=${!this.available && !active} @click=${this.toggle}
      @pointerdown=${this.isolate} @pointerup=${this.isolate} @pointercancel=${this.isolate}
      @contextmenu=${(event:Event)=>event.preventDefault()}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zM17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
    </button>
    ${this.status.phase !== "idle" || this.status.message !== "Tap to talk" ? html`<span class="note" role="status" aria-live="polite">${this.status.message}</span>` : nothing}`;
  }
}
