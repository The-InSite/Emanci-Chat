// End-to-end test against a running `wrangler dev` (DEV_AUTH=1). Usage: node scripts/e2e.mjs [baseUrl]
import assert from "node:assert/strict";
const BASE = process.argv[2] ?? "http://localhost:8787";
let passed = 0;
const step = async (name, fn) => { try { await fn(); passed++; console.log("  ok  ", name); } catch (e) { console.error("  FAIL", name, "\n      ", e.message); process.exitCode = 1; } };

const post = (path, body, token) => fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const login = async (name) => (await post("/auth/dev/login", { login: name })).json();

class Client {
  frames = []; waiters = []; closed = null;
  static async connect(sess, room, { hello = true, helloExtra = {}, ticket } = {}) {
    const t = ticket ?? (await (await post("/rooms/ticket", { kind: "repo", ...room }, sess.access)).json());
    const c = new Client(); c.ticket = t;
    const url = new URL(t.ws_url); url.searchParams.set("ticket", t.ticket); url.searchParams.set("v", "1");
    c.ws = new WebSocket(url);
    c.ws.onmessage = (e) => { const f = JSON.parse(e.data); c.frames.push(f); c.waiters = c.waiters.filter((w) => !w(f)); };
    c.ws.onclose = (e) => { c.closed = e; c.waiters.forEach((w) => w(null)); };
    await new Promise((res, rej) => { c.ws.onopen = res; const prev = c.ws.onclose; c.ws.onerror = () => rej(new Error("ws error/upgrade rejected")); });
    if (hello) { c.send({ t: "hello", v: 1, ...helloExtra }); c.welcome = await c.wait((f) => f.t === "welcome"); }
    return c;
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 3000) {
    const hit = this.frames.find(pred); if (hit) { this.frames.splice(this.frames.indexOf(hit), 1); return Promise.resolve(hit); }
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error("timeout waiting for frame; got " + JSON.stringify(this.frames.slice(-3)))), ms);
      this.waiters.push((f) => { if (f && pred(f)) { clearTimeout(to); this.frames.splice(this.frames.indexOf(f), 1); res(f); return true; } return false; });
    });
  }
  async none(pred, ms = 400) { await new Promise((r) => setTimeout(r, ms)); assert.ok(!this.frames.some(pred), "unexpected frame " + JSON.stringify(this.frames.find(pred))); }
  close() { try { this.ws.close(); } catch {} }
}
const uid = () => crypto.randomUUID();
const room = { owner: "acme", repo: "api-" + Date.now().toString(36) };

console.log("server:", BASE);
await step("health", async () => assert.equal((await (await fetch(BASE + "/health")).json()).ok, true));

const alice = await login("alice"), bob = await login("bob");

await step("tickets need auth and valid input", async () => {
  assert.equal((await post("/rooms/ticket", { kind: "repo", ...room })).status, 401);
  assert.equal((await post("/rooms/ticket", { kind: "repo", owner: "../x", repo: "y" }, alice.access)).status, 400);
  assert.equal((await post("/rooms/ticket", { kind: "repo", owner: "a", repo: ".." }, alice.access)).status, 400);
});

await step("refresh rotates; replaying an old refresh token kills the family", async () => {
  const s = await login("rot");
  const r1 = await (await post("/auth/refresh", { refresh: s.refresh })).json();
  assert.ok(r1.access && r1.refresh && r1.refresh !== s.refresh);
  assert.equal((await post("/auth/refresh", { refresh: s.refresh })).status, 401);   // replay
  assert.equal((await post("/auth/refresh", { refresh: r1.refresh })).status, 401);  // family revoked
});

let a, b;
await step("two users join; second join is announced; welcome has presence", async () => {
  a = await Client.connect(alice, room, { helloExtra: { presence: { branch: "main" } } });
  assert.equal(a.welcome.me.login, "alice");
  assert.equal(a.welcome.gap, true);
  b = await Client.connect(bob, room);
  const j = await a.wait((f) => f.t === "presence.join");
  assert.equal(j.login, "bob");
  assert.deepEqual(b.welcome.online.map((p) => p.login).sort(), ["alice", "bob"]);
  assert.equal(b.welcome.online.find((p) => p.login === "alice").branch, "main");
});

let firstSeq;
await step("send → ack to sender, msg.new to everyone, same order", async () => {
  const cid = uid();
  a.send({ t: "msg.send", client_id: cid, body: "hello  team" });
  const ack = await a.wait((f) => f.t === "msg.ack");
  const na = await a.wait((f) => f.t === "msg.new"), nb = await b.wait((f) => f.t === "msg.new");
  assert.equal(ack.client_id, cid); assert.equal(na.message.seq, ack.seq); assert.equal(nb.message.body, "hello  team");
  firstSeq = ack.seq;
});

await step("idempotent resend by client_id does not duplicate", async () => {
  const cid = uid();
  a.send({ t: "msg.send", client_id: cid, body: "once" });
  const ack1 = await a.wait((f) => f.t === "msg.ack"); await b.wait((f) => f.t === "msg.new");
  a.send({ t: "msg.send", client_id: cid, body: "once" });
  const ack2 = await a.wait((f) => f.t === "msg.ack");
  assert.equal(ack2.seq, ack1.seq);
  await b.none((f) => f.t === "msg.new" && f.message.body === "once");
});

await step("@mentions resolve to member ids", async () => {
  b.send({ t: "msg.send", client_id: uid(), body: "ping @Alice and @ghost" });
  const m = await a.wait((f) => f.t === "msg.new" && f.message.author.login === "bob");
  assert.deepEqual(m.message.mentions, ["dev:alice"]);
});

await step("validation: empty, oversize, bad attachments", async () => {
  a.send({ t: "msg.send", client_id: uid(), body: "   " });
  assert.equal((await a.wait((f) => f.t === "msg.err")).code, "empty_body");
  a.send({ t: "msg.send", client_id: uid(), body: "x".repeat(4001) });
  assert.equal((await a.wait((f) => f.t === "msg.err")).code, "body_too_long");
  a.send({ t: "msg.send", client_id: uid(), body: "pr", ctx: [{ kind: "pr", number: 1, url: "https://github.com/evil/api/pull/1" }] });
  assert.equal((await a.wait((f) => f.t === "msg.err")).code, "invalid_frame");
  a.send({ t: "msg.send", client_id: uid(), body: "pr", ctx: [{ kind: "file_line", path: "../../etc/passwd", line: 1 }] });
  assert.equal((await a.wait((f) => f.t === "msg.err")).code, "invalid_frame");
  a.send({ t: "msg.send", client_id: uid(), body: "pr ok", ctx: [{ kind: "pr", number: 7, url: `https://github.com/acme/${room.repo}/pull/7` }] });
  await a.wait((f) => f.t === "msg.ack");
  await b.wait((f) => f.t === "msg.new" && f.message.body === "pr ok");
});

await step("edit/delete: only the author", async () => {
  b.send({ t: "msg.edit", seq: firstSeq, body: "hax" });
  assert.equal((await b.wait((f) => f.t === "msg.err")).code, "not_author");
  a.send({ t: "msg.edit", seq: firstSeq, body: "hello team (edited)" });
  assert.equal((await b.wait((f) => f.t === "msg.edited")).body, "hello team (edited)");
  a.send({ t: "msg.delete", seq: firstSeq });
  assert.equal((await b.wait((f) => f.t === "msg.deleted")).seq, firstSeq);
});

await step("typing is relayed to others, not echoed", async () => {
  a.send({ t: "typing", on: true });
  assert.equal((await b.wait((f) => f.t === "typing")).user_id, "dev:alice");
  await a.none((f) => f.t === "typing");
});

await step("presence.set updates branch and idle", async () => {
  a.send({ t: "presence.set", status: "idle", branch: "feat/x" });
  const u = await b.wait((f) => f.t === "presence.update");
  assert.equal(u.status, "idle"); assert.equal(u.branch, "feat/x");
});

await step("history.before pages backwards", async () => {
  b.send({ t: "history.before", before_seq: 1000, limit: 2 });
  const p = await b.wait((f) => f.t === "history.page");
  assert.equal(p.messages.length, 2); assert.ok(p.has_more); assert.ok(p.messages[0].seq < p.messages[1].seq);
});

await step("a ticket works exactly once", async () => {
  const t = await (await post("/rooms/ticket", { kind: "repo", ...room }, bob.access)).json();
  const c1 = await Client.connect(bob, room, { ticket: t });
  await assert.rejects(Client.connect(bob, room, { ticket: t }));
  c1.close();
});

await step("reconnect with last_seq gets only what was missed (gap=false)", async () => {
  const head = b.welcome.head_seq; b.close();
  await a.wait((f) => f.t === "typing" || true, 50).catch(() => {});
  a.send({ t: "msg.send", client_id: uid(), body: "while you were away" });
  await a.wait((f) => f.t === "msg.ack");
  const lastSeen = (await a.wait((f) => f.t === "msg.new" && f.message.body === "while you were away")).message.seq - 1;
  const b2 = await Client.connect(bob, room, { helloExtra: { last_seq: lastSeen } });
  assert.equal(b2.welcome.gap, false);
  assert.deepEqual(b2.welcome.backlog.map((m) => m.body), ["while you were away"]);
  b = b2;
});

await step("rate limit: one error per rejected send; persistent abuse is disconnected", async () => {
  const carol = await Client.connect(await login("carol"), room);
  for (let i = 0; i < 12; i++) carol.send({ t: "msg.send", client_id: uid(), body: "burst " + i });
  const e = await carol.wait((f) => f.t === "msg.err" && f.code === "rate_limited");
  assert.ok(e.retry_after_ms > 0 && e.client_id);
  for (let i = 0; i < 8; i++) carol.send({ t: "msg.send", client_id: uid(), body: "more " + i });
  assert.equal((await carol.wait((f) => f.t === "closing")).code, 4429);
});

await step("wrong protocol version is refused with a closing frame", async () => {
  const c = await Client.connect(alice, room, { hello: false });
  c.send({ t: "hello", v: 99 });
  const f = await c.wait((x) => x.t === "closing"); assert.equal(f.code, 4426);
  c.close();
});

await step("non-hello first frame and garbage are rejected", async () => {
  const c = await Client.connect(alice, room, { hello: false });
  c.send({ t: "msg.send", client_id: uid(), body: "x" });
  assert.equal((await c.wait((x) => x.t === "closing")).code, 4400);
  const d = await Client.connect(alice, room, { hello: false });
  d.ws.send("not json");
  assert.equal((await d.wait((x) => x.t === "closing")).code, 4400);
});

await step("silent socket is dropped after the hello timeout", async () => {
  const c = await Client.connect(alice, room, { hello: false });
  assert.equal((await c.wait((x) => x.t === "closing", 8000)).code, 4408);
});

await step("status: busy/away are shown; appearing offline hides you (join/leave, typing) and restores", async () => {
  a.send({ t: "presence.set", status: "busy" });
  assert.equal((await b.wait((f) => f.t === "presence.update" && f.user_id === "dev:alice")).status, "busy");
  a.send({ t: "presence.set", status: "away" });
  assert.equal((await b.wait((f) => f.t === "presence.update" && f.user_id === "dev:alice")).status, "away");
  a.send({ t: "presence.set", status: "invisible" });
  await b.wait((f) => f.t === "presence.leave" && f.user_id === "dev:alice");
  a.send({ t: "typing", on: true });
  await b.none((f) => f.t === "typing" && f.user_id === "dev:alice" && f.on === true, 500);
  const late = await Client.connect(await login("dora"), room);                 // a newcomer must not see alice online either
  assert.ok(!late.welcome.online.some((p) => p.user_id === "dev:alice"), "invisible user listed as online");
  late.close();
  a.send({ t: "presence.set", status: "active" });
  assert.equal((await b.wait((f) => f.t === "presence.join" && f.user_id === "dev:alice")).status, "active");
  a.send({ t: "presence.set", status: "bogus" });                                // unknown values fall back to active
  assert.equal((await b.wait((f) => f.t === "presence.update" && f.user_id === "dev:alice")).status, "active");
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const imgUp = async (sess, bytes) => {
  const u = await (await post("/rooms/image-upload", { kind: "repo", ...room }, sess.access)).json();
  return fetch(u.url, { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes });
};
await step("images: upload is validated by content; only the uploader can attach; members download via signed URL", async () => {
  assert.equal((await post("/rooms/image-upload", { kind: "repo", ...room })).status, 401);
  assert.equal((await fetch(BASE + "/img/up?t=forged", { method: "POST", body: PNG })).status, 401);
  assert.equal((await imgUp(alice, Buffer.from("<svg onload=alert(1)>"))).status, 415);
  assert.equal((await imgUp(alice, Buffer.alloc(1_600_000, 1))).status, 413);
  const ok = await imgUp(alice, PNG); assert.equal(ok.status, 200);
  const img = await ok.json(); assert.deepEqual([img.mime, img.w, img.h], ["image/png", 1, 1]);

  b.send({ t: "msg.send", client_id: uid(), body: "mine now", ctx: [{ kind: "image", id: img.id }] });     // bob can't claim alice's upload
  assert.equal((await b.wait((f) => f.t === "msg.err")).code, "invalid_frame");
  b.send({ t: "msg.send", client_id: uid(), body: "x", ctx: [{ kind: "image", id: "0".repeat(32) }] });
  assert.equal((await b.wait((f) => f.t === "msg.err")).code, "invalid_frame");

  a.send({ t: "msg.send", client_id: uid(), body: "", ctx: [{ kind: "image", id: img.id, w: 9999, mime: "text/html" }] });   // picture alone; client-supplied metadata ignored
  const m = (await b.wait((f) => f.t === "msg.new" && f.message.ctx.some((x) => x.kind === "image"))).message;
  assert.deepEqual(m.ctx[0], { kind: "image", id: img.id, mime: "image/png", w: 1, h: 1, bytes: PNG.length });

  const u = await (await post("/rooms/image-url", { kind: "repo", ...room, id: img.id }, bob.access)).json();
  const got = await fetch(u.url); assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "image/png"); assert.equal(got.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
  assert.equal((await post("/rooms/image-url", { kind: "repo", ...room, id: img.id })).status, 401);
  assert.equal((await post("/rooms/image-url", { kind: "repo", ...room, id: "../x" }, bob.access)).status, 400);
  assert.equal((await fetch(BASE + "/img/get?t=" + u.url.split("t=")[1] + "x")).status, 401);
});

await step("reactions: allowed set only, toggle, broadcast once, survive in backlog, cleared with the message", async () => {
  b.send({ t: "msg.send", client_id: uid(), body: "react to me" });
  const m = (await a.wait((f) => f.t === "msg.new" && f.message.body === "react to me")).message;
  a.send({ t: "react", seq: m.seq, emoji: "👍", on: true });
  const r1 = await b.wait((f) => f.t === "reaction"); assert.deepEqual([r1.seq, r1.user_id, r1.emoji, r1.on], [m.seq, "dev:alice", "👍", true]);
  a.send({ t: "react", seq: m.seq, emoji: "👍", on: true });                      // already set: no duplicate broadcast
  await b.none((f) => f.t === "reaction", 400);
  b.send({ t: "react", seq: m.seq, emoji: "👍", on: true });
  await a.wait((f) => f.t === "reaction" && f.user_id === "dev:bob");
  for (const bad of [{ emoji: "💩" }, { emoji: "👍👍" }, { emoji: "👍", on: "yes" }, { seq: 99999, emoji: "👍" }]) {
    a.send({ t: "react", seq: m.seq, on: true, ...bad });
    assert.equal((await a.wait((f) => f.t === "msg.err")).code, "invalid_frame", JSON.stringify(bad));
  }
  const late = await Client.connect(await login("erin"), room);
  const seen = late.welcome.backlog.find((x) => x.seq === m.seq);
  assert.deepEqual(seen.reactions, { "👍": ["dev:alice", "dev:bob"] });
  late.close();
  a.send({ t: "react", seq: m.seq, emoji: "👍", on: false });
  assert.equal((await b.wait((f) => f.t === "reaction" && f.user_id === "dev:alice")).on, false);
});

await step("replies: quote preview is attached, and replying notifies the parent's author", async () => {
  a.send({ t: "msg.send", client_id: uid(), body: "which file?\nsecond line" });
  const parent = (await b.wait((f) => f.t === "msg.new" && f.message.body.startsWith("which file?"))).message;
  b.send({ t: "msg.send", client_id: uid(), body: "src/app.ts", reply_to: parent.seq });
  const reply = (await a.wait((f) => f.t === "msg.new" && f.message.body === "src/app.ts")).message;
  assert.deepEqual(reply.reply, { seq: parent.seq, author: "alice", snippet: "which file?" });
  assert.ok(reply.mentions.includes("dev:alice"), "reply should count as a mention of the parent's author");
  b.send({ t: "msg.send", client_id: uid(), body: "orphan", reply_to: 424242 });
  assert.equal((await a.wait((f) => f.t === "msg.new" && f.message.body === "orphan")).message.reply, undefined);
});

await step("editing a reply keeps the parent mention and tells everyone the new mentions", async () => {
  a.send({ t: "msg.send", client_id: uid(), body: "question for edit test" });
  const parent = (await b.wait((f) => f.t === "msg.new" && f.message.body === "question for edit test")).message;
  b.send({ t: "msg.send", client_id: uid(), body: "first answer", reply_to: parent.seq });
  const reply = (await a.wait((f) => f.t === "msg.new" && f.message.body === "first answer")).message;
  b.send({ t: "msg.edit", seq: reply.seq, body: "better answer for @alice" });
  const ed = await a.wait((f) => f.t === "msg.edited" && f.seq === reply.seq);
  assert.equal(ed.body, "better answer for @alice"); assert.deepEqual(ed.mentions, ["dev:alice"]);
  b.send({ t: "msg.edit", seq: reply.seq, body: "plain again" });
  assert.deepEqual((await a.wait((f) => f.t === "msg.edited" && f.seq === reply.seq)).mentions, ["dev:alice"]);   // still notified as the parent's author
});

const SECRET = process.env.GH_WEBHOOK_SECRET ?? "dev-webhook-secret";
const hook = async (event, payload, { delivery = crypto.randomUUID(), secret = SECRET } = {}) => {
  const raw = JSON.stringify(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw))).toString("hex");
  return fetch(BASE + "/webhooks/github", { method: "POST", headers: { "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": delivery, "X-Hub-Signature-256": `sha256=${sig}` }, body: raw });
};
await step("GitHub activity: PR, review request, CI failure/recovery become system messages (deduped, mention the right people)", async () => {
  const repository = { id: 1, full_name: `${room.owner}/${room.repo}`, html_url: `https://github.com/${room.owner}/${room.repo}`, default_branch: "main" };
  const prObj = { number: 42, html_url: `${repository.html_url}/pull/42`, title: "Fix login race", user: { id: 1001, login: "alice" }, draft: false, merged: false };
  const bobU = { id: 1002, login: "bob" };
  assert.equal((await hook("pull_request", { action: "opened" }, { secret: "wrong" })).status, 401);

  const d1 = crypto.randomUUID();
  assert.equal((await hook("pull_request", { action: "opened", pull_request: prObj, repository, sender: bobU }, { delivery: d1 })).status, 200);
  const opened = (await a.wait((f) => f.t === "msg.new" && f.message.system)).message;
  assert.equal(opened.author.login, "GitHub"); assert.equal(opened.body, "bob opened a pull request"); assert.equal(opened.ctx[0].number, 42);
  await hook("pull_request", { action: "opened", pull_request: prObj, repository, sender: bobU }, { delivery: d1 });   // GitHub redelivers
  await a.none((f) => f.t === "msg.new" && f.message.system, 500);

  await hook("pull_request", { action: "review_requested", pull_request: prObj, repository, sender: bobU, requested_reviewer: { id: 1001, login: "alice" } });
  assert.ok((await a.wait((f) => f.t === "msg.new" && f.message.system)).message.mentions.includes("dev:alice"));

  const sha = "b".repeat(40);
  const cs = (conclusion, s = sha) => ({ action: "completed", repository, sender: bobU, check_suite: { conclusion, head_sha: s, head_branch: "feat/x", pull_requests: [{ number: 42 }] } });
  await hook("check_suite", cs("success"));                                      // green with no failure before: not news
  await a.none((f) => f.t === "msg.new" && f.message.system, 400);
  await hook("check_suite", cs("failure"));
  const fail = (await a.wait((f) => f.t === "msg.new" && f.message.system)).message;
  assert.equal(fail.body, "✗ Checks failed on a pull request"); assert.ok(fail.mentions.includes("dev:alice"), "PR author should be notified of the failure");
  await hook("check_suite", cs("failure"));                                      // another suite on the same commit
  await a.none((f) => f.t === "msg.new" && f.message.system, 400);
  await hook("check_suite", cs("success", "c".repeat(40)));
  assert.equal((await a.wait((f) => f.t === "msg.new" && f.message.system)).message.body, "✓ Checks are passing again on a pull request");
  await hook("check_suite", cs("success", "d".repeat(40)));
  await a.none((f) => f.t === "msg.new" && f.message.system, 400);

  assert.equal((await hook("pull_request", { action: "opened", pull_request: { ...prObj, html_url: "https://github.com/other/repo/pull/42" }, repository, sender: bobU })).status, 200);
  await a.none((f) => f.t === "msg.new" && f.message.system, 400);              // a link outside this repo is never posted
  assert.equal((await hook("pull_request", { action: "opened", pull_request: prObj, repository: { ...repository, full_name: "acme/never-opened" }, sender: bobU })).status, 200);
});

await step("leaving is announced after the grace period", async () => {
  b.close();
  await a.none((f) => f.t === "presence.leave" && f.user_id === "dev:bob", 2000);            // still within 8s grace
  const l = await a.wait((f) => f.t === "presence.leave" && f.user_id === "dev:bob", 10000);
  assert.equal(l.user_id, "dev:bob");
});

await step("roster: needs auth; lists everyone who joined, with last_seen", async () => {
  const noAuth = await fetch(BASE + "/rooms/roster", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "repo", ...room }) });
  assert.equal(noAuth.status, 401);
  const r = await fetch(BASE + "/rooms/roster", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${alice.access}` }, body: JSON.stringify({ kind: "repo", ...room }) });
  assert.equal(r.status, 200);
  const { members } = await r.json();
  const bobE = members.find((m) => m.user_id === "dev:bob");
  assert.ok(bobE && bobE.on_herdr && bobE.last_seen > 0, "bob joined earlier, so he has a last_seen");
});

await step("profile: only for people in the room; no lookup of strangers", async () => {
  const post2 = (body, tok = alice.access) => fetch(BASE + "/rooms/profile", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` }, body: JSON.stringify({ kind: "repo", ...room, ...body }) });
  assert.equal((await fetch(BASE + "/rooms/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
  const ok = await post2({ user_id: "dev:bob" });
  assert.equal(ok.status, 200);
  const { profile } = await ok.json();
  assert.equal(profile.login, "bob"); assert.equal(profile.on_herdr, true); assert.ok(!("email" in profile));
  assert.equal((await post2({ user_id: "12345" })).status, 404);
  assert.equal((await post2({})).status, 400);
});

a.close();
console.log(`\n${passed} steps passed${process.exitCode ? " — WITH FAILURES" : ""}`);
process.exit(process.exitCode ?? 0);
