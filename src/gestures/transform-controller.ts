export interface Transform { scale: number; x: number; y: number }

export class TransformController extends EventTarget {
  value: Transform = { scale: 1, x: 0, y: 0 };
  private pointers = new Map<number, PointerEvent>();
  private lastDistance?: number;
  private lastCenter?: [number, number];
  private lastTap = 0;
  constructor(private readonly host: HTMLElement, private readonly target: HTMLElement) {
    super(); host.style.touchAction = "none";
    host.addEventListener("pointerdown", this.down);
    host.addEventListener("pointermove", this.move);
    host.addEventListener("pointerup", this.up); host.addEventListener("pointercancel", this.up);
  }
  private down = (event: PointerEvent): void => {
    if ((event.target as Element | null)?.closest("button,select,input,label")) return;
    this.host.setPointerCapture(event.pointerId); this.pointers.set(event.pointerId, event);
    if (this.pointers.size === 1 && event.timeStamp - this.lastTap < 320) {
      this.value = this.value.scale > 1 ? { scale: 1, x: 0, y: 0 } : { scale: 2, x: 0, y: 0 }; this.apply();
    }
    this.lastTap = event.timeStamp;
  };
  private move = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return;
    const previous = this.pointers.get(event.pointerId)!; this.pointers.set(event.pointerId, event);
    const points = [...this.pointers.values()];
    if (points.length >= 2) {
      const [a, b] = points; const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const center: [number, number] = [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2];
      if (this.lastDistance) this.value.scale = Math.min(4, Math.max(1, this.value.scale * distance / this.lastDistance));
      if (this.lastCenter) { this.value.x += center[0] - this.lastCenter[0]; this.value.y += center[1] - this.lastCenter[1]; }
      this.lastDistance = distance; this.lastCenter = center;
    } else if (this.value.scale > 1) { this.value.x += event.clientX - previous.clientX; this.value.y += event.clientY - previous.clientY; }
    this.constrain(); this.apply();
  };
  private up = (event: PointerEvent): void => { this.pointers.delete(event.pointerId); this.lastDistance = undefined; this.lastCenter = undefined; };
  private constrain(): void {
    if (this.value.scale <= 1) { this.value = { scale: 1, x: 0, y: 0 }; return; }
    const maxX = this.host.clientWidth * (this.value.scale - 1) / 2;
    const maxY = this.host.clientHeight * (this.value.scale - 1) / 2;
    this.value.x = Math.max(-maxX, Math.min(maxX, this.value.x)); this.value.y = Math.max(-maxY, Math.min(maxY, this.value.y));
  }
  private apply(): void { this.target.style.transform = `translate3d(${this.value.x}px,${this.value.y}px,0) scale(${this.value.scale})`; this.dispatchEvent(new CustomEvent("change", { detail: { ...this.value } })); }
  reset(): void { this.value = { scale: 1, x: 0, y: 0 }; this.apply(); }
  destroy(): void { this.host.removeEventListener("pointerdown", this.down); this.host.removeEventListener("pointermove", this.move); this.host.removeEventListener("pointerup", this.up); this.host.removeEventListener("pointercancel", this.up); }
}
