import test from "node:test";
import assert from "node:assert/strict";
import { curlGuard } from "../../mods/team-chat/net-safe.js";
import { SharedStore } from "../../mods/team-chat/store.js";

test("curlGuard: https only, redirects stay on https and are capped", () => {
  const g = curlGuard("https://example.com/a.png");
  assert.deepEqual(g.slice(0, 4), ["--proto", "=https", "--proto-redir", "=https"]);
  assert.ok(g.includes("--max-redirs"));
});
test("curlGuard: plain http only for a local dev server, and redirects still need https", () => {
  assert.equal(curlGuard("http://localhost:8787/img/get?x=1")[1], "=http,https");
  assert.equal(curlGuard("http://127.0.0.1:8787/img")[1], "=http,https");
  assert.equal(curlGuard("http://localhost.evil.com/x")[1], "=https");
  assert.equal(curlGuard("http://evil.com/x")[1], "=https");
  assert.equal(curlGuard("http://localhost:8787/x")[3], "=https");
});
test("SharedStore restricts the file after every successful write", async () => {
  let text = null; const secured = [];
  const s = new SharedStore({ path: "/p/shared.json", read: async () => text, write: async (_p, t) => { text = t; }, secure: async (p) => { secured.push(p); } });
  s.setItem("a", "1"); await s.flush();
  assert.deepEqual(secured, ["/p/shared.json"]);
  assert.equal(JSON.parse(text).a, "1");
});
test("SharedStore still saves when securing the file fails", async () => {
  let text = null;
  const s = new SharedStore({ path: "/p", read: async () => text, write: async (_p, t) => { text = t; }, secure: async () => { throw new Error("nope"); } });
  s.setItem("a", "1"); await s.flush();
  assert.equal(JSON.parse(text).a, "1");
  assert.equal(s.dirty.size, 0);
});

import { isImageId, isOwner, isRepoName, isPosInt, isFetchableUrl } from "../../mods/team-chat/net-safe.js";
import { RefCache } from "../../mods/team-chat/refs.js";

test("S-09 validators accept real values and refuse anything option-like or path-like", () => {
  assert.ok(isImageId("0123456789abcdef".repeat(2)));
  for (const bad of ["../../etc/passwd", "0123456789abcdef".repeat(2).slice(1), "0123456789abcdef".repeat(2).slice(0, 31) + "g", "-rf", "", null, undefined, 5, "a/b".padEnd(32, "a")]) assert.ok(!isImageId(bad), String(bad));
  assert.ok(isOwner("The-InSite") && isOwner("a"));
  for (const bad of ["-x", "--repo", "a/b", "a b", "", "x".repeat(40), "../x", null]) assert.ok(!isOwner(bad), String(bad));
  assert.ok(isRepoName("Emanci-Chat") && isRepoName("a.b_c-d") && isRepoName(".github"));
  for (const bad of ["-x", "--json", ".", "..", "a/b", "a b", "", "x".repeat(101), "a;b", null]) assert.ok(!isRepoName(bad), String(bad));
  assert.ok(isPosInt(1) && isPosInt(123456));
  for (const bad of [0, -1, 1.5, NaN, Infinity, "5", null, 2e9]) assert.ok(!isPosInt(bad), String(bad));
});
test("S-09 server-supplied URLs: https only, or plain http to a local dev server", () => {
  assert.ok(isFetchableUrl("https://x.workers.dev/img/up?t=a") && isFetchableUrl("http://localhost:8787/img/up?t=a") && isFetchableUrl("http://127.0.0.1:8787/x"));
  for (const bad of ["file:///etc/passwd", "http://evil.com/x", "http://localhost.evil.com/x", "ftp://x/y", "https://", "javascript:1", "", null, "https:// x/y"]) assert.ok(!isFetchableUrl(bad), String(bad));
});
test("S-09 gh is never called with option-like or malformed repo/PR values", async () => {
  const calls = [];
  const c = new RefCache({ run: async (cmd, args) => { calls.push([cmd, ...args]); return { code: 1, stdout: "" }; }, onChange() {} });
  for (const bad of [{ owner: "--repo", repo: "x", n: 1 }, { owner: "a", repo: "--json", n: 1 }, { owner: "a", repo: "b", n: "1; rm -rf" }, { owner: "a", repo: "b", n: -4 }, { owner: "a/b", repo: "c", n: 1 }]) {
    assert.equal(await c.fetchOne(bad), null);
  }
  assert.equal(calls.length, 0, JSON.stringify(calls));
  await c.fetchOne({ owner: "a", repo: "b", n: 7 });
  assert.ok(calls.length > 0 && calls.every((x) => x[0] === "gh" && x.includes("a/b")));
});

import { isGithubUrl, isDeviceUri, openGithub } from "../../mods/team-chat/net-safe.js";
test("S-18 only real github.com addresses are ever opened for the user", () => {
  assert.ok(isDeviceUri("https://github.com/login/device") && isDeviceUri("https://github.com/login/device/"));
  for (const bad of ["https://github.com.evil.com/login/device", "https://evil.com/login/device", "http://github.com/login/device", "https://github.com@evil.com/login/device", "https://github.com/login/device?x=1", "https://gist.github.com/login/device", "", null]) assert.ok(!isDeviceUri(bad), String(bad));
  assert.ok(isGithubUrl("https://github.com/a/b/pull/1") && isGithubUrl("https://github.com/apps/emanci-chat/installations/new"));
  for (const bad of ["https://github.com.evil.com/x", "https://github.com@evil.com/x", "http://github.com/x", "javascript:alert(1)", "https://githubusercontent.com/x", "https://github.com", "file:///etc/passwd", "https://github.com/a b", null, undefined]) assert.ok(!isGithubUrl(bad), String(bad));
});
test("S-18 openGithub refuses everything else without opening it", () => {
  const opened = []; const cx = { open_url: (u) => opened.push(u) };
  openGithub(cx, "https://evil.com/phish"); openGithub(cx, "javascript:1"); openGithub(cx, undefined);
  openGithub(cx, "https://github.com/login/device");
  assert.deepEqual(opened, ["https://github.com/login/device"]);
});
