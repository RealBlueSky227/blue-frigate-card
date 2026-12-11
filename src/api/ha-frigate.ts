export function parseFrigateWsArray<T>(value: unknown): T[] {
  let current = value;
  for (let depth = 0; depth < 3; depth++) {
    if (Array.isArray(current)) return current as T[];
    if (typeof current === "string") {
      try { current = JSON.parse(current) as unknown; continue; }
      catch { throw new Error("Frigate returned invalid metadata"); }
    }
    if (current && typeof current === "object" && "result" in current) {
      current = (current as { result: unknown }).result;
      continue;
    }
    throw new Error("Frigate metadata response was not an array");
  }
  if (Array.isArray(current)) return current as T[];
  throw new Error("Frigate metadata response was not an array");
}
