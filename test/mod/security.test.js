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
