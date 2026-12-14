// Screenshots and photos. Herdr draws images only from files under ~/.config/herdr-app, so every image
// lives in mods/team-chat/images/ — staged (before sending) and downloaded (after). Pure helpers are
// unit-tested; the classes take injected `run(cmd, args) -> {code, stdout}` so no test touches the OS.
import { curlGuard } from "./net-safe.js";

const IMAGE_ID = /^[0-9a-f]{32}$/;
export const MAX_BYTES = 1_450_000;        // the server accepts 1.5 MB; leave headroom
export const MAX_STAGED = 3;
export const extOf = (mime) => (mime === "image/jpeg" ? "jpg" : "png");
export const mimeOf = (ext) => (ext === "jpg" ? "image/jpeg" : "image/png");

/** Scale (w,h) to fit inside maxW×maxH, keeping the aspect ratio, never enlarging. */
export function fit(w, h, maxW = 360, maxH = 260) {
  if (!(w > 0) || !(h > 0)) return { w: maxW, h: Math.round(maxH * 0.6) };
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** `sips -g pixelWidth -g pixelHeight` output → {w,h} | null. */
export function parseSips(out) {
  const w = /pixelWidth:\s*(\d+)/.exec(out ?? ""), h = /pixelHeight:\s*(\d+)/.exec(out ?? "");
  return w && h ? { w: Number(w[1]), h: Number(h[1]) } : null;
}

export const humanSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/**
 * Turn any image file (PNG/JPEG/HEIC/TIFF/…) into a PNG or JPEG under the server's size cap, longest side ≤ 1600 px.
 * Tries PNG first (crisp text in screenshots), then JPEG at falling quality/size. Returns {file, ext, size, w, h} or {error}.
 */
export async function normalizeImage(run, src, outBase) {
  const size = async (f) => { const r = await run("stat", ["-f%z", f]); return r.code === 0 ? Number(r.stdout.trim()) : NaN; };
  const attempts = [
    { ext: "png", args: ["-Z", "1600", "-s", "format", "png"] },
    { ext: "jpg", args: ["-Z", "1600", "-s", "format", "jpeg", "-s", "formatOptions", "82"] },
    { ext: "jpg", args: ["-Z", "1200", "-s", "format", "jpeg", "-s", "formatOptions", "70"] },
    { ext: "jpg", args: ["-Z", "800", "-s", "format", "jpeg", "-s", "formatOptions", "60"] },
  ];
  for (const a of attempts) {
    const out = `${outBase}.${a.ext}`;
    const r = await run("sips", [...a.args, src, "--out", out]);
    if (r.code !== 0) { if (a === attempts[0]) return { error: "not_an_image" }; continue; }
    const n = await size(out);
    if (!(n > 0)) return { error: "not_an_image" };
    if (n <= MAX_BYTES) {
      const d = parseSips((await run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", out])).stdout);
      return { file: out, ext: a.ext, size: n, w: d?.w ?? 0, h: d?.h ?? 0 };
    }
    await run("rm", ["-f", out]);
  }
  return { error: "too_large" };
}

/** Save the clipboard's image (a screenshot, or a copied photo) to `dest.png`. Falls back to a copied file. */
export async function clipboardImage(run, dest) {
  const png = `${dest}.png`;
  const r = await run("osascript", [
    "-e", `set f to (open for access POSIX file "${png}" with write permission)`,
    "-e", "set eof f to 0",
    "-e", "write (the clipboard as «class PNGf») to f",
    "-e", "close access f",
  ]);
  if (r.code === 0) {
    const n = await run("stat", ["-f%z", png]);
    if (n.code === 0 && Number(n.stdout.trim()) > 0) return { file: png };
  }
  await run("rm", ["-f", png]);
  const f = await run("osascript", ["-e", "POSIX path of (the clipboard as «class furl»)"]);   // a file copied in Finder/Photos
  const p = f.code === 0 ? f.stdout.trim() : "";
  return p && p.startsWith("/") ? { file: p } : { error: "no_image" };
}

/** Downloads attachments through short-lived signed URLs (no credentials ever appear in a command line). */
export class ImageStore {
  constructor({ run, dir, rel, getUrl, onChange, max = 3 }) {
    this.run = run; this.dir = dir; this.rel = rel; this.getUrl = getUrl; this.onChange = onChange; this.max = max;
    this.state = new Map(); this.queue = []; this.active = 0; this.madeDir = false;
  }
  abs(att) { return `${this.dir}/${att.id}.${extOf(att.mime)}`; }
  /** Relative path if the file is on disk, else null (and a download is queued the first time). */
  path(att, target) {
    if (!att || !IMAGE_ID.test(att.id ?? "")) return null;
    const s = this.state.get(att.id);
    if (s === "ok") return `${this.rel}/${att.id}.${extOf(att.mime)}`;
    if (!s) { this.state.set(att.id, "loading"); this.queue.push({ att, target }); this.pump(); }
    return null;
  }
  markLocal(att) { this.state.set(att.id, "ok"); }
  pump() {
    while (this.active < this.max && this.queue.length) {
      const job = this.queue.shift(); this.active++;
      this.fetchOne(job).then((ok) => { this.state.set(job.att.id, ok ? "ok" : "failed"); if (ok) this.onChange(); })
        .catch(() => this.state.set(job.att.id, "failed"))
        .finally(() => { this.active--; this.pump(); });
    }
  }
  async fetchOne({ att, target }) {
    const file = this.abs(att);
    if ((await this.run("test", ["-s", file])).code === 0) return true;
    if (!this.madeDir) { await this.run("mkdir", ["-p", this.dir]); this.madeDir = true; }
    const url = await this.getUrl(target, att.id);
    if (typeof url !== "string" || !url.startsWith("https://") && !url.startsWith("http://localhost")) return false;
    const tmp = `${file}.part`;
    const r = await this.run("curl", ["-fsSL", ...curlGuard(url), "--max-filesize", "2000000", "-m", "30", "-o", tmp, url]);
    if (r.code !== 0) { await this.run("rm", ["-f", tmp]); return false; }
    return (await this.run("mv", ["-f", tmp, file])).code === 0;
  }
}
