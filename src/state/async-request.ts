/** Consumer cancellation never cancels another consumer's shared metadata request. */
export function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export function cancellable<T>(promise: Promise<T>, signal?: AbortSignal, timeoutMs = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error !== undefined) reject(error); else resolve(value!);
    };
    const abort = () => finish(abortError());
    const timer = setTimeout(() => finish(new Error("Request timed out")), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    promise.then(value => finish(undefined, value), error => finish(error));
    if (signal?.aborted) abort();
  });
}

export function retryWait(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delay);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
