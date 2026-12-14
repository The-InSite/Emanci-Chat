import { test } from "node:test";
import assert from "node:assert/strict";
import { Api, ApiError } from "../../mods/team-chat/api.js";
import { SharedStore } from "../../mods/team-chat/store.js";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const resp = (status, json) => ({ status, ok: status < 400, json: async () => json });
const login = (n = 1) => ({ access: "A" + n, refresh: "R" + n, expires_in: 1800, user: { user_id: "u", login: "me" } });

test("access() returns the cached token while fresh and refreshes near expiry, once", async () => {
  let t = 0, calls = 0;
  const api = new Api(mem(), () => "http://s", async (url) => { calls++; assert.ok(url.endsWith("/auth/refresh")); return resp(200, login(2)); }, () => t);
  api.save(login(1));
  assert.equal(await api.access(), "A1"); assert.equal(calls, 0);
  t = 1_750_000; // 50s left
  const [x, y] = await Promise.all([api.access(), api.access()]);
  assert.deepEqual([x, y, calls], ["A2", "A2", 1], "single-flight");
  assert.equal(api.session().refresh, "R2");
});

test("a 401 on refresh clears the session; a network error keeps it", async () => {
  let t = 0;
  let api = new Api(mem(), () => "http://s", async () => resp(401, { error: "unauthorized" }), () => t);
  api.save(login()); t = 2_000_000;
  await assert.rejects(api.access(), (e) => e.status === 401);
  assert.equal(api.hasSession(), false);

  t = 0;
  api = new Api(mem(), () => "http://s", async () => { throw new Error("offline"); }, () => t);
  api.save(login()); t = 2_000_000;
  await assert.rejects(api.access(), (e) => e.code === "network");
  assert.equal(api.hasSession(), true);
});

test("ticket errors carry the server's code and extras", async () => {
  const api = new Api(mem(), () => "http://s", async () => resp(403, { error: "app_not_installed", install_url: "https://x" }));
  api.save(login());
  await assert.rejects(api.ticket({ kind: "repo", owner: "a", repo: "b" }), (e) => e instanceof ApiError && e.code === "app_not_installed" && e.extra.install_url === "https://x");
});

test("authed sends the bearer token", async () => {
  let seen;
  const api = new Api(mem(), () => "http://s", async (_u, o) => { seen = o.headers.Authorization; return resp(200, { ok: 1 }); });
  api.save(login());
  await api.authed("/x", {}); assert.equal(seen, "Bearer A1");
});

test("devicePoll saves the session on success and reports pending/failed", async () => {
  const seq = [resp(200, { status: "pending" }), resp(400, { status: "failed", error: "expired_token" }), resp(200, { status: "ok", ...login(7) })];
  const api = new Api(mem(), () => "http://s", async () => seq.shift());
  assert.equal((await api.devicePoll("d")).status, "pending");
  assert.equal((await api.devicePoll("d")).error, "expired_token");
  assert.equal((await api.devicePoll("d")).status, "ok"); assert.equal(api.session().refresh, "R7");
});

const sharedDisk = () => { const d = { text: null }; return { d, read: async () => d.text, write: async (_p, text, expected) => { if (expected !== d.text) throw new Error("stale"); d.text = text; } }; };

test("two copies sharing one file: the second picks up the rotated token instead of replaying the old one", async () => {
  const { read, write } = sharedDisk(); let t = 0; const sent = [];
  const server = async (_u, o) => { const r = JSON.parse(o.body).refresh; sent.push(r); return r === "R1" ? resp(200, login(2)) : resp(401, { error: "unauthorized" }); };   // R1 is single-use
  const mk = async () => { const s = new SharedStore({ path: "p", read, write }); await s.load(); return { s, api: new Api(s, () => "http://s", server, () => t) }; };
  const a = await mk(); a.api.save(login(1)); await a.s.flush();
  const b = await mk();                                  // loaded the file while R1 was current
  t = 1_750_000;
  assert.equal(await a.api.access(), "A2"); await a.s.flush();
  assert.equal(await b.api.access(), "A2", "b must use a's fresh token, not replay R1");
  assert.deepEqual(sent, ["R1"]); assert.equal(b.api.hasSession(), true);
});

test("a 401 on refresh keeps the session if another copy rotated it meanwhile", async () => {
  const { read, write } = sharedDisk(); let t = 0;
  const s1 = new SharedStore({ path: "p", read, write }), s2 = new SharedStore({ path: "p", read, write });
  const a = new Api(s1, () => "http://s", async () => { s2.setItem("chat.session", JSON.stringify({ access: "A9", refresh: "R9", exp: 9e9, user: {} })); await s2.flush(); return resp(401, { error: "unauthorized" }); }, () => t);
  a.save(login(1)); await s1.flush(); await s2.load();
  t = 1_750_000;
  assert.equal(await a.access(), "A9"); assert.equal(a.hasSession(), true);
});

test("a copy that signs out removes the session for the others after they re-read", async () => {
  const { read, write } = sharedDisk();
  const s1 = new SharedStore({ path: "p", read, write }), s2 = new SharedStore({ path: "p", read, write });
  s1.setItem("chat.session", "x"); await s1.flush(); await s2.load(); assert.equal(s2.getItem("chat.session"), "x");
  s1.removeItem("chat.session"); await s1.flush(); await s2.reload(); assert.equal(s2.getItem("chat.session"), null);
});
