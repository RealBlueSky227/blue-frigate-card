export class PreviewCache {
  private entries = new Map<string, { url: string; used: number }>();
  constructor(private readonly max = 24) {}
  async get(key: string, load: () => Promise<Blob>): Promise<string> {
    const hit = this.entries.get(key); if (hit) { hit.used = Date.now(); return hit.url; }
    const url = URL.createObjectURL(await load()); this.entries.set(key, { url, used: Date.now() }); this.trim(); return url;
  }
  private trim(): void {
    while (this.entries.size > this.max) {
      const oldest = [...this.entries.entries()].sort((a, b) => a[1].used - b[1].used)[0]; URL.revokeObjectURL(oldest[1].url); this.entries.delete(oldest[0]);
    }
  }
  clear(): void { this.entries.forEach((entry) => URL.revokeObjectURL(entry.url)); this.entries.clear(); }
}
