// Pre-publish check: run `node scripts/check-publish.mjs` from the repo root before pushing to GitHub.
// Verifies the marketplace files exist, nothing private would be published, and the mod loads.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
let bad = 0;
const fail = (m) => { bad++; console.log("  FAIL  " + m); };
const ok = (m) => console.log("  ok    " + m);

// What .gitignore keeps out of the repository (kept in step with it).
const IGNORED = [/(^|\/)node_modules(\/|$)/, /(^|\/)\.wrangler(\/|$)/, /^server\/\.dev\.vars$/, /^server\/wrangler\.toml$/, /^mods\/team-chat\/config\.json$/,
  /^mods\/team-chat\/(avatars|images)(\/|$)/, /^mods\/team-chat\/(gpui-kit\.d\.ts|jsconfig\.json)$/, /(^|\/)\.DS_Store$/, /(^|\/)package-lock\.json$/, /^\.git(\/|$)/];
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n), rel = relative(root, p);
    if (IGNORED.some((re) => re.test(rel))) continue;
    if (statSync(p).isDirectory()) walk(p); else files.push(rel);
  }
})(root);

// 1. Required files
for (const f of ["README.md", "RECIPE.md", "SELF-HOSTING.md", "LICENSE", "preview.png", "mods/team-chat/mod.json", "mods/team-chat/main.js", "server/wrangler.example.toml"])
  existsSync(join(root, f)) ? ok(f) : fail(`missing ${f}`);
if (existsSync(join(root, "preview.png"))) {
  const b = readFileSync(join(root, "preview.png"));
  b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? ok("preview.png is a PNG") : fail("preview.png is not a PNG");
}
if (existsSync(join(root, "mods/team-chat/mod.json"))) {
  try { const m = JSON.parse(readFileSync(join(root, "mods/team-chat/mod.json"), "utf8")); m.title ? ok("mod.json parses, has a title") : fail("mod.json has no title"); }
  catch { fail("mod.json is not valid JSON"); }
}

// 2. Nothing private in what would be published
const TEXT = /\.(js|mjs|ts|json|md|toml|html|sql|example|txt)$|LICENSE$/;
const RULES = [
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["real-looking secret assignment", /\b(?:SECRET|TOKEN|PASSWORD)[A-Z_]*\s*[=:]\s*["']?(?!dev-|REPLACE|\$|<|\.\.\.|…)[A-Za-z0-9+\/_-]{24,}/],
  ["absolute home path", /\/Users\/[a-z0-9._-]+\//i],
  ["Cloudflare account id / D1 id", /\b[0-9a-f]{32}\b|\bdatabase_id\s*=\s*"[0-9a-f]{8}-[0-9a-f]{4}-/],
  ["a workers.dev address (use the <your-subdomain> placeholder)", /https:\/\/[a-z0-9-]+\.(?!YOUR-SUBDOMAIN|<|example)[a-z0-9-]+\.workers\.dev/i],
  ["email address", /\b(?!git@)[A-Za-z0-9._%+-]+@(?!github\.com|users\.noreply|example\.)[A-Za-z0-9.-]+\.(?:com|org|net|io|dev)\b/],
];
const SKIP_SCAN = new Set(["scripts/check-publish.mjs"]);
// Tests hold deliberate fake credentials, emails and paths: only the rules for real secrets apply there.
const REAL_ONLY = new Set(["GitHub token", "real-looking secret assignment", "Cloudflare account id / D1 id"]);
const isTest = (f) => /^(test|server\/test)\//.test(f);
let scanned = 0, hits = 0;
for (const f of files) {
  if (!TEXT.test(f) || SKIP_SCAN.has(f)) continue;
  const txt = readFileSync(join(root, f), "utf8"); scanned++;
  txt.split("\n").forEach((line, i) => {
    for (const [label, re] of RULES) if ((!isTest(f) || REAL_ONLY.has(label)) && re.test(line)) { hits++; fail(`${f}:${i + 1} looks like ${label}: ${line.trim().slice(0, 90)}`); }
  });
}
if (!hits) ok(`no secrets or personal details in ${scanned} text files`);

// 3. The mod loads in Herdr
const r = spawnSync("herdr-app", ["check", join(root, "mods/team-chat")], { encoding: "utf8" });
if (r.error) console.log("  skip  herdr-app not found: run `herdr-app check mods/team-chat` yourself");
else r.status === 0 ? ok("herdr-app check mods/team-chat") : fail("herdr-app check failed:\n" + (r.stdout + r.stderr).trim());

console.log(bad ? `\n${bad} problem(s): fix them before publishing.` : "\nReady to publish.");
process.exit(bad ? 1 : 0);
