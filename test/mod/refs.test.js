import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand, parseFileArg, sliceLines, extractRefs, ciState, shapeRef, RefCache, stripAnsi, tailLines, fenced, splitFences, findSecrets, headLines } from "../../mods/team-chat/refs.js";

test("parseCommand", () => {
  assert.deepEqual(parseCommand("/pr please review"), { cmd: "pr", arg: "", rest: "please review" });
  assert.deepEqual(parseCommand("/pr"), { cmd: "pr", arg: "", rest: "" });
  assert.deepEqual(parseCommand("/branch on it"), { cmd: "branch", arg: "", rest: "on it" });
  assert.deepEqual(parseCommand("/file src/a.js:12-30 why is this slow?"), { cmd: "file", arg: "src/a.js:12-30", rest: "why is this slow?" });
  assert.deepEqual(parseCommand("/file src/a.js:3"), { cmd: "file", arg: "src/a.js:3", rest: "" });
  for (const b of ["hello /pr", "/prx", "/files a", "//pr"]) assert.equal(parseCommand(b), null, b);
});

test("parseFileArg", () => {
  assert.deepEqual(parseFileArg("src/a.js:12"), { path: "src/a.js", line: 12, end: undefined });
  assert.deepEqual(parseFileArg("a/b.c:5-9"), { path: "a/b.c", line: 5, end: 9 });
  assert.deepEqual(parseFileArg("a:5-5"), { path: "a", line: 5, end: undefined });
  for (const b of ["a.js", "a.js:0", "a.js:9-3", ":5", "a.js:x", ""]) assert.equal(parseFileArg(b), null, b);
});

test("sliceLines", () => {
  const t = "a\nb\nc\nd";
  assert.equal(sliceLines(t, 2), "b"); assert.equal(sliceLines(t, 2, 3), "b\nc"); assert.equal(sliceLines(t, 3, 99), "c\nd");
  assert.equal(sliceLines(t, 9), null);
  assert.equal(sliceLines("x".repeat(50), 1, 1, 10), "xxxxxxxxx…");
});

test("extractRefs: #n, owner/repo#n and URLs for this room only; code ignored; deduped; capped", () => {
  const room = { owner: "Acme", repo: "app" };
  assert.deepEqual(extractRefs("see #12 and (#13) and #12", room), [12, 13]);
  assert.deepEqual(extractRefs("acme/app#7 other/repo#8", room), [7]);
  assert.deepEqual(extractRefs("https://github.com/acme/app/pull/5 https://github.com/x/y/issues/6 https://github.com/Acme/App/issues/9/files", room), [5]);
  assert.deepEqual(extractRefs("`#1` and ```\n#2\n``` but #3", room), [3]);
  assert.deepEqual(extractRefs("#1 #2 #3 #4 #5", room), [1, 2, 3]);
  for (const b of ["a#1", "color #fff", "id#12", "#0", ""]) assert.deepEqual(extractRefs(b, room), [], b);
});

test("ciState", () => {
  assert.equal(ciState([]), null); assert.equal(ciState(undefined), null);
  assert.equal(ciState([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }]), "pass");
  assert.equal(ciState([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "IN_PROGRESS" }]), "pending");
  assert.equal(ciState([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }]), "fail");
  assert.equal(ciState([{ state: "FAILURE" }]), "fail");
});

test("shapeRef", () => {
  const base = { number: 4, title: "Fix it", url: "https://github.com/a/b/pull/4", author: { login: "amy" } };
  assert.deepEqual(shapeRef("pr", { ...base, state: "OPEN", isDraft: true }), { type: "pr", number: 4, title: "Fix it", state: "draft", url: base.url, author: "amy", ci: null, review: null });
  assert.equal(shapeRef("pr", { ...base, state: "MERGED" }).state, "merged");
  assert.equal(shapeRef("issue", { ...base, state: "CLOSED" }).state, "closed");
  assert.equal(shapeRef("pr", { ...base, state: "OPEN", reviewDecision: "APPROVED" }).review, "approved");
  assert.equal(shapeRef("pr", { ...base, url: "https://evil.com/x" }), null);
  assert.equal(shapeRef("pr", null), null);
});

test("RefCache: PR first, falls back to issue, caches, unavailable when gh fails, bounded", async () => {
  const calls = []; let now = 0; let changed = 0;
  const run = async (cmd, args) => {
    calls.push(args.slice(0, 3).join(" ")); await new Promise((r) => setTimeout(r, 2));
    const n = Number(args[2]);
    if (n === 9) return { code: 1, stdout: "" };
    if (args[0] === "pr" && n === 2) return { code: 1, stdout: "" };                         // #2 is an issue
    return { code: 0, stdout: JSON.stringify({ number: n, title: "T" + n, state: "OPEN", url: `https://github.com/a/b/${args[0] === "pr" ? "pull" : "issues"}/${n}` }) };
  };
  const c = new RefCache({ run, onChange: () => changed++, now: () => now });
  assert.equal(c.get("a", "b", 1), "loading");
  c.get("a", "b", 2); c.get("a", "b", 9);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(c.get("a", "b", 1).title, "T1");
  assert.equal(c.get("a", "b", 2).type, "issue");
  assert.equal(c.get("a", "b", 9), "unavailable");
  const n = calls.length; c.get("A", "B", 1); assert.equal(calls.length, n);                // case-insensitive cache hit
  now += 3 * 60_000;                                                                         // open items expire after 2 min
  assert.equal(c.get("a", "b", 1).title, "T1");                                              // stale card shown while refreshing
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls.length > n); assert.ok(changed >= 4);
});

test("parseCommand: /term and /code", () => {
  assert.deepEqual(parseCommand("/term"), { cmd: "term", arg: "", rest: "" });
  assert.deepEqual(parseCommand("/term 40"), { cmd: "term", arg: "40", rest: "" });
  assert.deepEqual(parseCommand("/term 40 why does this fail?"), { cmd: "term", arg: "40", rest: "why does this fail?" });
  assert.deepEqual(parseCommand("/term why"), { cmd: "term", arg: "", rest: "why" });
  assert.deepEqual(parseCommand("/code look at this"), { cmd: "code", arg: "", rest: "look at this" });
  assert.equal(parseCommand("/terminal"), null);
});

test("stripAnsi removes colours, cursor moves and OSC titles", () => {
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m \u001b[2K\u001b]0;title\u0007ok"), "red ok");
});

test("tailLines: last n lines, no trailing blanks, whole-line cut to fit", () => {
  assert.deepEqual(tailLines("a\nb\nc\n\n\n", 2), { text: "b\nc", lines: 2, cut: true });
  assert.deepEqual(tailLines("a\nb", 10), { text: "a\nb", lines: 2, cut: false });
  const long = Array.from({ length: 50 }, (_, i) => "line " + i + " ".repeat(0) + "x".repeat(60)).join("\n");
  const r = tailLines(long, 50, 500); assert.ok(r.text.length <= 500 && r.cut && r.text.endsWith("x".repeat(60)) && r.lines < 50);
  assert.equal(tailLines("x".repeat(100), 5, 20).text.length, 20);
});

test("fenced uses a longer fence than any backticks inside", () => {
  assert.equal(fenced("a"), "```\na\n```");
  assert.equal(fenced("```js\nx\n```", "txt"), "````txt\n```js\nx\n```\n````");
});

test("splitFences", () => {
  assert.deepEqual(splitFences("hello"), [{ type: "text", text: "hello" }]);
  assert.deepEqual(splitFences("see:\n```js\nlet a = 1;\n  b\n```\nthanks"), [
    { type: "text", text: "see:\n" }, { type: "code", lang: "js", text: "let a = 1;\n  b" }, { type: "text", text: "\nthanks" }]);
  assert.deepEqual(splitFences("```\nonly\n```"), [{ type: "code", lang: "", text: "only" }]);
  assert.deepEqual(splitFences("````\n```inner```\n````"), [{ type: "code", lang: "", text: "```inner```" }]);
  assert.deepEqual(splitFences("a ```inline``` b"), [{ type: "text", text: "a ```inline``` b" }]);
  assert.deepEqual(splitFences("```\nunclosed"), [{ type: "text", text: "```\nunclosed" }]);
  assert.equal(splitFences(fenced("x\n`y`")).filter((s) => s.type === "code").length, 1);
});

test("findSecrets flags credential shapes and stays quiet on ordinary output", () => {
  assert.deepEqual(findSecrets("token ghp_" + "a".repeat(36)), ["GitHub token", "password or secret"].filter((x) => x === "GitHub token"));
  assert.ok(findSecrets("AKIAABCDEFGHIJKLMNOP").includes("AWS key"));
  assert.ok(findSecrets("-----BEGIN RSA PRIVATE KEY-----").includes("private key"));
  assert.ok(findSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz").includes("bearer token"));
  assert.ok(findSecrets("DB_PASSWORD=hunter2hunter2").includes("password or secret"));
  assert.ok(findSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk").includes("JWT"));
  assert.deepEqual(findSecrets("npm ERR! code ELIFECYCLE\nTests: 3 failed, 12 passed\npassword reset flow"), []);
});

test("headLines keeps the start, cuts on a line boundary", () => {
  assert.deepEqual(headLines("a\nb\n\n"), { text: "a\nb", cut: false });
  assert.deepEqual(headLines("aaaa\nbbbb\ncccc", 10), { text: "aaaa\nbbbb", cut: true });
  assert.deepEqual(headLines("x".repeat(30), 10), { text: "xxxxxxxxx…", cut: true });
});
