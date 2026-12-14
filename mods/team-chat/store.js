// A localStorage look-alike backed by one JSON file, shared by every copy of the mod.
// Herdr's own localStorage is per (mod, props), and a window, a resized window and a docked block all
// have different props, so the session and settings would not follow the chat between them.
export class SharedStore {
  /** read(path) → text|null (async), write(path, text, expectedText|null) → rejects if the file changed under us. */
  constructor({ path, read, write, secure }) { this.path = path; this.read = read; this.write = write; this.secure = secure; this.map = new Map(); this.dirty = new Set(); this.queue = Promise.resolve(); }

  parse(text) { try { const o = JSON.parse(text ?? "{}"); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; } }

  async load() {
    const o = this.parse(await this.read(this.path).catch(() => null));
    for (const k of [...this.map.keys()]) if (!(k in o) && !this.dirty.has(k)) this.map.delete(k);   // another copy removed it
    for (const [k, v] of Object.entries(o)) if (typeof v === "string" && !this.dirty.has(k)) this.map.set(k, v);
  }
  reload() { return this.load(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); this.dirty.add(k); this.flush(); }
  removeItem(k) { this.map.delete(k); this.dirty.add(k); this.flush(); }

  flush() { this.queue = this.queue.then(() => this.save()).catch(() => {}); return this.queue; }

  async save() {
    for (let attempt = 0; attempt < 4 && this.dirty.size; attempt++) {
      const keys = [...this.dirty];
      const current = await this.read(this.path).catch(() => null);
      const o = this.parse(current);
      for (const k of keys) { if (this.map.has(k)) o[k] = this.map.get(k); else delete o[k]; }
      try { await this.write(this.path, JSON.stringify(o), current); await Promise.resolve(this.secure?.(this.path)).catch(() => {}); for (const k of keys) this.dirty.delete(k); return; } catch { /* another copy wrote first: re-read and merge */ }
    }
  }
}
