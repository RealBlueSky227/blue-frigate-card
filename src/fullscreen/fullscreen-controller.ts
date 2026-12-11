export class FullscreenController extends EventTarget {
  active = false;
  private previousOverflow = "";
  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    this.exit();
  };
  constructor(private readonly container: HTMLElement) { super(); }
  enter(): void {
    if (this.active) return; this.active = true; this.previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden"; this.container.classList.add("custom-fullscreen");
    this.container.setAttribute("role", "dialog"); this.container.setAttribute("aria-modal", "true");
    document.addEventListener("keydown", this.onKeyDown);
    this.notify();
  }
  exit(): void {
    if (!this.active) return; this.active = false; document.documentElement.style.overflow = this.previousOverflow;
    this.container.classList.remove("custom-fullscreen"); this.container.removeAttribute("role"); this.container.removeAttribute("aria-modal");
    document.removeEventListener("keydown", this.onKeyDown);
    this.notify();
  }
  toggle(): void { this.active ? this.exit() : this.enter(); }
  private notify(): void { this.dispatchEvent(new CustomEvent("change", { detail: this.active })); }
  destroy(): void { this.exit(); }
}
