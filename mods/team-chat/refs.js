// Code-aware chat helpers, pure and unit-tested: slash commands, #123 references, file snippets, PR/issue cards.
import { isOwner, isRepoName, isPosInt } from "./net-safe.js";

const CODE = /(```[\s\S]*?```|`[^`\n]+`)/;

/** "/pr text", "/file src/a.js:12-30 text", "/term 40 text", "/code text", "/branch text" → {cmd, arg, rest}; otherwise null. */
export function parseCommand(body) {
  const m = /^\/(branch|pr|file|term|code|demo|center)\b[ \t]*(.*)$/s.exec(body);
  if (!m) return null;
  const [, cmd, tail] = m;
  if (cmd === "term") { const n = /^(\d{1,3})(?:\s+|$)/.exec(tail); return n ? { cmd, arg: n[1], rest: tail.slice(n[0].length).trim() } : { cmd, arg: "", rest: tail.trim() }; }
  if (cmd !== "file") return { cmd, arg: "", rest: tail.trim() };
  const sp = tail.search(/\s/);
  return sp < 0 ? { cmd, arg: tail, rest: "" } : { cmd, arg: tail.slice(0, sp), rest: tail.slice(sp).trim() };
}

/** "src/a.js:12" or "src/a.js:12-30" → {path, line, end}; null if malformed. A Windows-style "C:" is not supported. */
export function parseFileArg(arg) {
  const m = /^(.+?):(\d{1,7})(?:-(\d{1,7}))?$/.exec(arg ?? "");
  if (!m) return null;
  const line = Number(m[2]); const end = m[3] ? Number(m[3]) : undefined;
  if (line < 1 || (end !== undefined && end < line)) return null;
  return { path: m[1], line, end: end === line ? undefined : end };
}

/** Lines line..end (1-based, inclusive) of `text`, capped at `max` characters. null when out of range. */
export function sliceLines(text, line, end = line, max = 2000) {
  const lines = text.split("\n");
  if (line > lines.length) return null;
  let out = lines.slice(line - 1, Math.min(end, lines.length)).join("\n");
  if (out.length > max) out = out.slice(0, max - 1) + "…";
  return out;
}

/**
 * Issue/PR numbers mentioned in a message, at most `limit`: "#123", "owner/repo#123" (this room's repo
 * only) and github.com/<owner>/<repo>/(pull|issues)/N URLs for this room. Code is ignored.
 */
export function extractRefs(body, room, limit = 3) {
  if (!room?.owner || !room?.repo || !body) return [];
  const own = `${room.owner}/${room.repo}`.toLowerCase();
  const found = [];
  const add = (n) => { const x = Number(n); if (x > 0 && x < 1e7 && !found.includes(x)) found.push(x); };
  body.split(CODE).forEach((seg, i) => {
    if (i % 2 === 1) return;
    for (const m of seg.matchAll(/https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/(\d+)(?![\w/])/g))
      if (`${m[1]}/${m[2]}`.toLowerCase() === own) add(m[3]);
    for (const m of seg.matchAll(/(^|[\s(])([\w.-]+\/[\w.-]+)?#(\d+)(?![\w-])/g))
      if (!m[2] || m[2].toLowerCase() === own) add(m[3]);
  });
  return found.slice(0, limit);
}

const FAIL = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
/** CI summary from `gh pr view --json statusCheckRollup`: "fail" | "pending" | "pass" | null (no checks). */
export function ciState(rollup) {
  if (!Array.isArray(rollup) || !rollup.length) return null;
  let pending = false;
  for (const c of rollup) {
    const concl = String(c.conclusion ?? "").toUpperCase(), st = String(c.status ?? "").toUpperCase(), state = String(c.state ?? "").toUpperCase();
    if (FAIL.has(concl) || FAIL.has(state)) return "fail";
    if ((st && st !== "COMPLETED") || state === "PENDING" || state === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "pass";
}

const GH = /^https:\/\/github\.com\//;
/** Normalize `gh pr view` / `gh issue view` JSON into what a card shows. */
export function shapeRef(type, j) {
  if (!j || typeof j.number !== "number" || typeof j.title !== "string" || !GH.test(String(j.url))) return null;
  const st = String(j.state ?? "").toUpperCase();
  const state = type === "pr" && j.isDraft && st === "OPEN" ? "draft" : st === "MERGED" ? "merged" : st === "CLOSED" ? "closed" : "open";
  return {
    type, number: j.number, title: j.title.slice(0, 200), state, url: j.url,
    author: typeof j.author?.login === "string" ? j.author.login : null,
    ci: type === "pr" ? ciState(j.statusCheckRollup) : null,
    review: type === "pr" && typeof j.reviewDecision === "string" && j.reviewDecision ? j.reviewDecision.toLowerCase() : null,
  };
}

/**
 * Looks refs up through `gh` with a TTL cache and bounded concurrency. `run(cmd,args)` → {code, stdout}.
 * get() returns the cached card data, "loading", or "unavailable" (and starts a fetch when needed).
 */
export class RefCache {
  constructor({ run, onChange, now = () => Date.now(), max = 3 }) { this.run = run; this.onChange = onChange; this.now = now; this.max = max; this.map = new Map(); this.queue = []; this.active = 0; }

  get(owner, repo, n) {
    const key = `${owner}/${repo}#${n}`.toLowerCase(); const e = this.map.get(key); const t = this.now();
    if (e && e.until > t) return e.data;
    if (!e || (!e.busy && e.until <= t)) {
      const stale = e?.data && typeof e.data === "object" ? e.data : null;      // keep showing the old card while refreshing
      this.map.set(key, { data: stale ?? "loading", until: stale ? t + 5_000 : Infinity, busy: true });
      this.queue.push({ key, owner, repo, n }); this.pump();
      return stale ?? "loading";
    }
    return e.data;
  }

  pump() {
    while (this.active < this.max && this.queue.length) {
      const job = this.queue.shift(); this.active++;
      this.fetchOne(job).then((data) => {
        const ttl = !data ? 10 * 60_000 : data.state === "open" || data.state === "draft" ? 2 * 60_000 : 30 * 60_000;
        this.map.set(job.key, { data: data ?? "unavailable", until: this.now() + ttl, busy: false }); this.onChange();
      }).catch(() => this.map.set(job.key, { data: "unavailable", until: this.now() + 10 * 60_000, busy: false }))
        .finally(() => { this.active--; this.pump(); });
    }
  }

  async fetchOne({ owner, repo, n }) {
    if (!isOwner(owner) || !isRepoName(repo) || !isPosInt(n)) return null;   // strict shapes: nothing option-like reaches gh
    const slug = `${owner}/${repo}`;
    const tryOne = async (type, fields) => {
      const r = await this.run("gh", [type, "view", String(n), "--repo", slug, "--json", fields]);
      if (r.code !== 0) return null;
      try { return shapeRef(type, JSON.parse(r.stdout)); } catch { return null; }
    };
    return (await tryOne("pr", "number,title,state,isDraft,author,url,statusCheckRollup,reviewDecision")) ?? (await tryOne("issue", "number,title,state,author,url"));
  }
}

// ---- sharing terminal output as code ------------------------------------------------------------

const ANSI = /\u001b(?:\[[0-9;?]*[ -\/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
export const stripAnsi = (s) => s.replace(ANSI, "");

/**
 * The last `n` lines of terminal text, ANSI removed, trailing blank lines dropped, and cut from the top
 * so the result fits `maxChars` (whole lines only). Returns {text, lines, cut}.
 */
export function tailLines(raw, n = 25, maxChars = 3600) {
  const all = stripAnsi(raw).replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  while (all.length && !all[all.length - 1]) all.pop();
  let lines = all.slice(-Math.max(1, n));
  let cut = all.length > lines.length;
  while (lines.length > 1 && lines.join("\n").length > maxChars) { lines = lines.slice(1); cut = true; }
  if (lines.join("\n").length > maxChars) { lines = [lines[0].slice(0, maxChars - 1) + "…"]; cut = true; }
  return { text: lines.join("\n"), lines: lines.length, cut };
}

/** A fenced block that cannot be closed early by backticks inside the text. */
export function fenced(text, lang = "") {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(Math.max(3, longest + 1));
  return `${f}${lang}\n${text}\n${f}`;
}

/** Split a message body into text and fenced-code segments (unclosed fences stay text). */
export function splitFences(body) {
  const out = []; let last = 0;
  const re = /(^|\n)(`{3,})([^\n`]*)\n([\s\S]*?)\n?\2[ \t]*(?=\n|$)/g;
  for (let m; (m = re.exec(body)); ) {
    const start = m.index + m[1].length;
    if (start > last) out.push({ type: "text", text: body.slice(last, start) });
    out.push({ type: "code", lang: m[3].trim(), text: m[4] });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ type: "text", text: body.slice(last) });
  return out.length ? out : [{ type: "text", text: body }];
}

const SECRETS = [
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["API key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+\/=-]{20,}/],
  ["password or secret", /(?<![A-Za-z])(?:password|passwd|secret|token|api[_-]?key)["']?\s*[=:]\s*["']?[^\s"']{8,}/i],
];
/** Labels of things in `text` that look like credentials (for a warning, not a guarantee). */
export function findSecrets(text) { return SECRETS.filter(([, re]) => re.test(text)).map(([label]) => label); }

/** The first lines of `text` that fit `maxChars` (whole lines), with whether anything was cut. For pasted selections. */
export function headLines(text, maxChars = 3600) {
  const t = text.replace(/\r/g, "").replace(/\s+$/, "");
  if (t.length <= maxChars) return { text: t, cut: false };
  const at = t.lastIndexOf("\n", maxChars);
  return { text: at > 0 ? t.slice(0, at) : t.slice(0, maxChars - 1) + "…", cut: true };
}

/**
 * First entry of `git ls-files -s --full-name` output → { mode, path }, or null when it is missing or is not a plain file.
 * Mode 120000 is a symlink and 160000 a submodule: reading those would follow a link out of the repo (e.g. to ~/.ssh).
 */
export function plainTrackedFile(stdout) {
  const line = String(stdout ?? "").split("\n")[0];
  const m = /^(\d{6}) [0-9a-f]{40,64} \d\t(.+)$/.exec(line);
  if (!m) return null;
  return m[1] === "100644" || m[1] === "100755" ? { mode: m[1], path: m[2] } : null;
}
