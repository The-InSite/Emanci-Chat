// Avatar cache. Herdr draws images only from files under ~/.config/herdr-app, so avatars are
// downloaded (once per GitHub account, kept across sessions) into mods/team-chat/avatars/.
// Pure helpers are exported for tests; `AvatarCache` does the I/O through injected functions.
import { curlGuard } from "./net-safe.js";

const HOST = "https://avatars.githubusercontent.com/";

/** Cache key from a GitHub avatar URL, or null when it is anything else (dev users, other hosts). */
export function avatarKey(url) {
  if (typeof url !== "string" || !url.startsWith(HOST)) return null;
  const m = /^https:\/\/avatars\.githubusercontent\.com\/u\/(\d{1,12})(?:[?#].*)?$/.exec(url);
  return m ? m[1] : null;
}

/** The URL actually fetched: a small square, so cache files stay tiny. */
export function avatarFetchUrl(key) { return `${HOST}u/${key}?s=96&v=4`; }

export class AvatarCache {
  /** @param {{run:(cmd:string,args:string[])=>Promise<{code:number}>, dir:string, rel:string, onChange:()=>void, max?:number}} o */
  constructor({ run, dir, rel, onChange, max = 4 }) {
    this.run = run; this.dir = dir; this.rel = rel; this.onChange = onChange; this.max = max;
    this.state = new Map();   // key -> "ok" | "loading" | "failed"
    this.queue = []; this.active = 0; this.madeDir = false;
  }

  /** Path relative to the app home when the picture is on disk, else null (and a download is queued). */
  path(url) {
    const key = avatarKey(url);
    if (!key) return null;
    const s = this.state.get(key);
    if (s === "ok") return `${this.rel}/${key}.png`;
    if (!s) { this.state.set(key, "loading"); this.queue.push(key); this.pump(); }
    return null;
  }

  pump() {
    while (this.active < this.max && this.queue.length) {
      const key = this.queue.shift(); this.active++;
      this.fetchOne(key).then((ok) => { this.state.set(key, ok ? "ok" : "failed"); if (ok) this.onChange(); })
        .catch(() => this.state.set(key, "failed"))
        .finally(() => { this.active--; this.pump(); });
    }
  }

  async fetchOne(key) {
    const file = `${this.dir}/${key}.png`;
    if ((await this.run("test", ["-s", file])).code === 0) return true;
    if (!this.madeDir) { await this.run("mkdir", ["-p", this.dir]); this.madeDir = true; }
    const tmp = `${file}.part`;
    const r = await this.run("curl", ["-fsSL", ...curlGuard(avatarFetchUrl(key)), "--max-filesize", "1000000", "-m", "15", "-o", tmp, avatarFetchUrl(key)]);
    if (r.code !== 0) { await this.run("rm", ["-f", tmp]); return false; }
    return (await this.run("mv", ["-f", tmp, file])).code === 0;
  }
}
