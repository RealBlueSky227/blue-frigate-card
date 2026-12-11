export type ConnectionPhase = "healthy" | "connecting" | "switching" | "interrupted" | "retrying";

export const RETRY_DELAYS_MS = [3_000, 7_000, 15_000, 30_000, 60_000] as const;

export function retryDelayMs(attempt: number, random = Math.random): number {
  const base = RETRY_DELAYS_MS[Math.min(Math.max(0, attempt - 1), RETRY_DELAYS_MS.length - 1)];
  const jitter = 0.85 + Math.max(0, Math.min(1, random())) * 0.3;
  return Math.round(base * jitter);
}

export function connectionLabel(phase: ConnectionPhase, attempt = 0): string {
  if (phase === "connecting") return "Connecting to camera…";
  if (phase === "switching") return "Switching to a more reliable connection…";
  if (phase === "interrupted" || phase === "retrying" && attempt < 3) return "Connection interrupted. Reconnecting…";
  if (phase === "retrying") return "Unable to connect. Retrying automatically…";
  return "";
}

export class RecoveryBackoff {
  attempt = 0;
  nextRetryAt?: number;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly random = Math.random,
    private readonly setTimer: typeof setTimeout = setTimeout,
    private readonly clearTimer: typeof clearTimeout = clearTimeout,
  ) {}

  schedule(callback: () => void, now = Date.now()): number {
    this.cancel();
    this.attempt += 1;
    const delay = retryDelayMs(this.attempt, this.random);
    this.nextRetryAt = now + delay;
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.nextRetryAt = undefined;
      callback();
    }, delay);
    return delay;
  }

  cancel(): void {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    this.nextRetryAt = undefined;
  }

  reset(): void {
    this.cancel();
    this.attempt = 0;
  }
}
