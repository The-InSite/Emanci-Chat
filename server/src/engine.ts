// Pure room logic: validation + rate limiting. No Cloudflare imports, so it is unit-testable.
import { LIMITS, type ErrorCode } from "./protocol";

export type Attachment =
  | { kind: "branch"; name: string; sha7?: string }
  | { kind: "file_line"; path: string; line: number; end_line?: number; sha7?: string; snippet?: string }
  | { kind: "pr"; number: number; url: string; title?: string }
  | { kind: "image"; id: string; mime?: string; w?: number; h?: number; bytes?: number };

export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; detail?: string };
const fail = (code: ErrorCode, detail?: string): Result<never> => ({ ok: false, code, detail });

// bidi overrides/isolates, zero-width chars, BOM
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
// C0/C1 controls except \n and \t
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export function cleanText(s: string): string {
  return s.normalize("NFC").replace(/\r\n?/g, "\n").replace(INVISIBLE, "").replace(CONTROL, "");
}

export function validateBody(raw: unknown): Result<string> {
  if (typeof raw !== "string") return fail("invalid_frame", "body");
  const body = cleanText(raw).trim();
  if (!body) return fail("empty_body");
  if ([...body].length > LIMITS.bodyMax) return fail("body_too_long");
  return { ok: true, value: body };
}

const SHA7 = /^[0-9a-f]{7}$/;
export const IMAGE_ID = /^[0-9a-f]{32}$/;
const isRepoPath = (p: string) =>
  p.length > 0 && p.length <= LIMITS.pathMax && !p.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(p) &&
  !p.includes("\\") && !p.split("/").some((seg) => seg === ".." || seg === "") && !/[\u0000-\u001F]/.test(p);

export interface RoomRepo { owner: string; repo?: string }

export function validateAttachments(raw: unknown, room: RoomRepo): Result<Attachment[]> {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw) || raw.length > LIMITS.ctxMax) return fail("invalid_frame", "ctx");
  const out: Attachment[] = [];
  for (const a of raw as any[]) {
    if (!a || typeof a !== "object") return fail("invalid_frame", "ctx item");
    if (a.kind === "branch") {
      if (typeof a.name !== "string" || !a.name || a.name.length > LIMITS.branchMax || /[\u0000-\u001F\u007F]/.test(a.name)) return fail("invalid_frame", "branch");
      if (a.sha7 !== undefined && !SHA7.test(a.sha7)) return fail("invalid_frame", "sha7");
      out.push({ kind: "branch", name: cleanText(a.name), sha7: a.sha7 });
    } else if (a.kind === "file_line") {
      if (typeof a.path !== "string" || !isRepoPath(a.path)) return fail("invalid_frame", "path");
      if (!Number.isInteger(a.line) || a.line < 1 || a.line > 10_000_000) return fail("invalid_frame", "line");
      if (a.end_line !== undefined && (!Number.isInteger(a.end_line) || a.end_line < a.line)) return fail("invalid_frame", "end_line");
      if (a.sha7 !== undefined && !SHA7.test(a.sha7)) return fail("invalid_frame", "sha7");
      if (a.snippet !== undefined && (typeof a.snippet !== "string" || a.snippet.length > LIMITS.snippetMax)) return fail("invalid_frame", "snippet");
      out.push({ kind: "file_line", path: a.path, line: a.line, end_line: a.end_line, sha7: a.sha7, snippet: a.snippet === undefined ? undefined : cleanText(a.snippet) });
    } else if (a.kind === "pr") {
      if (!Number.isInteger(a.number) || a.number < 1) return fail("invalid_frame", "pr number");
      if (typeof a.url !== "string" || !prUrlMatchesRoom(a.url, a.number, room)) return fail("invalid_frame", "pr url");
      if (a.title !== undefined && (typeof a.title !== "string" || a.title.length > 300)) return fail("invalid_frame", "pr title");
      out.push({ kind: "pr", number: a.number, url: a.url, title: a.title === undefined ? undefined : cleanText(a.title) });
    } else if (a.kind === "image") {
      if (typeof a.id !== "string" || !IMAGE_ID.test(a.id)) return fail("invalid_frame", "image id");
      out.push({ kind: "image", id: a.id });   // size/type/dimensions come from the stored upload, never from the client
    } else return fail("invalid_frame", "ctx kind");
  }
  return { ok: true, value: out };
}

/** PR cards must point at github.com PRs inside this room (prevents phishing cards). */
export function prUrlMatchesRoom(url: string, number: number, room: RoomRepo): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password || u.port) return false;
  const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(u.pathname);
  if (!m || Number(m[3]) !== number) return false;
  if (m[1].toLowerCase() !== room.owner.toLowerCase()) return false;
  return room.repo === undefined || m[2].toLowerCase() === room.repo.toLowerCase();
}

/** Logins mentioned in `body` that are in `members` (case-insensitive). Returns user ids, deduped. */
export function extractMentions(body: string, members: Map<string, string>): string[] {
  const found = new Set<string>();
  for (const m of body.matchAll(/(?<![A-Za-z0-9_`])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![A-Za-z0-9-])/g)) {
    const id = members.get(m[1].toLowerCase());
    if (id) found.add(id);
  }
  return [...found];
}

// ---- rate limiting -------------------------------------------------------------------------

export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(private capacity: number, private refillPerSec: number, now: number) {
    this.tokens = capacity;
    this.last = now;
  }
  /** Returns 0 if allowed, else ms until a token is available. */
  take(now: number, cost = 1): number {
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSec);
    this.last = now;
    if (this.tokens >= cost) { this.tokens -= cost; return 0; }
    return Math.ceil(((cost - this.tokens) / this.refillPerSec) * 1000);
  }
}

const SPEC = {
  send: { cap: 10, perSec: 1 },       // 5/5s sustained, burst 10
  edit: { cap: 20, perSec: 20 / 60 },
  typing: { cap: 2, perSec: 1 },
  presence: { cap: 6, perSec: 0.5 },
  history: { cap: 10, perSec: 1 },
  react: { cap: 20, perSec: 1 },
  read: { cap: 20, perSec: 2 },       // every `read` frame is a database write
  report: { cap: 5, perSec: 5 / 600 },
} as const;
export type Action = keyof typeof SPEC;

/** Per-user limiter; `strikes` counts violations in the last minute so the room can drop abusers. */
export class UserLimiter {
  private buckets = new Map<Action, TokenBucket>();
  private strikeTimes: number[] = [];
  private recent: { body: string; at: number }[] = [];
  private perMinute: number[] = [];

  check(action: Action, now: number): { ok: true } | { ok: false; retryAfterMs: number; abuse: boolean } {
    let b = this.buckets.get(action);
    if (!b) { b = new TokenBucket(SPEC[action].cap, SPEC[action].perSec, now); this.buckets.set(action, b); }
    let wait = b.take(now);
    if (!wait && action === "send") {
      this.perMinute = this.perMinute.filter((t) => now - t < 60_000);
      if (this.perMinute.length >= 60) wait = Math.max(1, 60_000 - (now - this.perMinute[0]));
      else this.perMinute.push(now);
    }
    if (!wait) return { ok: true };
    this.strikeTimes = this.strikeTimes.filter((t) => now - t < 60_000);
    this.strikeTimes.push(now);
    return { ok: false, retryAfterMs: wait, abuse: this.strikeTimes.length >= 5 };
  }

  /** true when the same body was already sent twice within 30 s (third copy is rejected). */
  isDuplicate(body: string, now: number): boolean {
    this.recent = this.recent.filter((r) => now - r.at < 30_000);
    const n = this.recent.filter((r) => r.body === body).length;
    this.recent.push({ body, at: now });
    return n >= 2;
  }
}

export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

// ---- roster: GitHub team ∪ people who have joined the room ----------------------------------
export interface RosterEntry { user_id: string; login: string; avatar: string; last_seen: number | null; on_herdr: boolean }

/**
 * @param gh    people GitHub says belong to the repo/org (id as string)
 * @param seen  people who have connected to this room, with last connection time
 * Everyone from either list appears once. `last_seen` is null when they never joined.
 */
export function mergeRoster(
  gh: { user_id: string; login: string; avatar: string }[],
  seen: { user_id: string; login: string; avatar: string; last_seen: number }[],
): RosterEntry[] {
  const out = new Map<string, RosterEntry>();
  for (const g of gh) out.set(g.user_id, { user_id: g.user_id, login: g.login, avatar: g.avatar, last_seen: null, on_herdr: false });
  for (const s of seen) {
    const e = out.get(s.user_id);
    if (e) { e.last_seen = s.last_seen; e.on_herdr = true; }
    else out.set(s.user_id, { user_id: s.user_id, login: s.login, avatar: s.avatar, last_seen: s.last_seen, on_herdr: true });
  }
  return [...out.values()].sort((a, b) => (b.last_seen ?? -1) - (a.last_seen ?? -1) || a.login.localeCompare(b.login));
}

// ---- profile card: only these public fields ever leave the server ---------------------------
export interface Profile {
  user_id: string; login: string; name: string | null; bio: string | null; company: string | null; location: string | null;
  blog: string | null; followers: number; public_repos: number; joined_github: string | null; html_url: string;
  last_seen: number | null; on_herdr: boolean;
}
const strOrNull = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? cleanText(v).trim().slice(0, max) || null : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** Links open in the user's browser, so accept only a real https URL (a bare "amy.dev" gets https://). */
function safeHttpsUrl(v: string | null): string | null {
  if (!v) return null;
  for (const cand of [v, `https://${v}`]) {
    try { const u = new URL(cand); if (u.protocol === "https:" && u.hostname.includes(".")) return u.toString(); } catch { /* try next */ }
  }
  return null;
}

/** Shape GET /user/{id} into a safe card. Email is deliberately never included. */
export function shapeProfile(gh: any, roster: { last_seen: number | null; on_herdr: boolean } | undefined): Profile {
  const login = String(gh.login ?? "");
  const blog = safeHttpsUrl(strOrNull(gh.blog, 200));
  return {
    user_id: String(gh.id), login, name: strOrNull(gh.name, 80), bio: strOrNull(gh.bio, 300), company: strOrNull(gh.company, 80),
    location: strOrNull(gh.location, 80), blog, followers: num(gh.followers), public_repos: num(gh.public_repos),
    joined_github: typeof gh.created_at === "string" ? gh.created_at.slice(0, 10) : null,
    html_url: `https://github.com/${encodeURIComponent(login)}`,
    last_seen: roster?.last_seen ?? null, on_herdr: roster?.on_herdr ?? false,
  };
}

// ---- images: trust the bytes, not the client -----------------------------------------------
export interface ImageInfo { mime: "image/png" | "image/jpeg"; w: number; h: number }

/** Identify a PNG or JPEG by its magic bytes and read the real dimensions. null = anything else. */
export function sniffImage(b: Uint8Array): ImageInfo | null {
  const u16 = (i: number) => (b[i] << 8) | b[i + 1];
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0, h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return w > 0 && h > 0 && w <= 20000 && h <= 20000 ? { mime: "image/png", w, h } : null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = u16(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const h = u16(i + 5), w = u16(i + 7);
        return w > 0 && h > 0 ? { mime: "image/jpeg", w, h } : null;
      }
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

/** Reject images whose decoded size would be huge even though the file is small (decompression bombs). */
export function imageWithinLimits(i: ImageInfo, side = LIMITS.imageSidePx, pixels = LIMITS.imagePixels): boolean {
  return i.w <= side && i.h <= side && i.w * i.h <= pixels;
}

export const STATUSES = ["active", "idle", "away", "busy", "invisible"] as const;
export type Status = (typeof STATUSES)[number];
export const parseStatus = (v: unknown): Status => ((STATUSES as readonly string[]).includes(v as string) ? (v as Status) : "active");

/**
 * The one status others see for a user with several sockets. Invisible sockets don't count: a user
 * with only invisible sockets is simply not online. Away/busy (a deliberate choice) beat idle/active.
 */
export function shownStatus(socks: { status: Status; presenceAt: number }[]): "active" | "idle" | "away" | "busy" | null {
  const vis = socks.filter((s) => s.status !== "invisible");
  if (!vis.length) return null;
  const latest = vis.reduce((a, b) => (b.presenceAt > a.presenceAt ? b : a));
  if (latest.status === "away" || latest.status === "busy") return latest.status;
  return vis.some((s) => s.status === "active") ? "active" : "idle";
}

/** One-line preview of a message for reply quotes. */
export function replySnippet(parent: { body: string; ctx: string; deleted: number }, max = 100): string {
  if (parent.deleted) return "message deleted";
  const line = parent.body.split("\n").find((l) => l.trim()) ?? "";
  if (line) return [...line.trim()].slice(0, max).join("") + ([...line.trim()].length > max ? "…" : "");
  try { if ((JSON.parse(parent.ctx) as any[]).some((a) => a.kind === "image")) return "📷 image"; } catch { /* ignore */ }
  return "";
}
