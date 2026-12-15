// Abuse tests against a running `wrangler dev` (DEV_AUTH=1): WebSocket protocol abuse (S-11) and webhook edge cases (S-12).
// Usage: node scripts/abuse.mjs [baseUrl]     (webhook checks read GH_WEBHOOK_SECRET from server/.dev.vars; it is never printed)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { mkApi, Client } from "./lib/ws-client.mjs";

const BASE = process.argv[2] ?? "http://localhost:8787";
const api = mkApi(BASE);
let n = 0; const failed = [];
const step = async (name, fn) => { try { await fn(); n++; console.log("  ok  ", name); } catch (e) { failed.push(name); console.error("  FAIL", name, "\n      ", e.message); } };
const room = () => ({ owner: "acme", repo: "abuse-" + Math.random().toString(36).slice(2, 8) });
const isErr = (f) => f.t === "msg.err" || f.t === "error";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = async () => assert.equal((await (await fetch(BASE + "/health")).json()).ok, true, "server stopped answering");

console.log("server:", BASE);
const alice = await api.login("alice-" + Date.now().toString(36)), bob = await api.login("bob-" + Date.now().toString(36));

console.log("\n-- tickets");
await step("a ticket works once; reuse is refused", async () => {
  const r = room(); const t = await api.ticket(alice, r);
  const a = await Client.open(t); assert.ok(a.opened);
  const b = await Client.open(t); assert.ok(!b.opened, "second use of the same ticket was accepted");
  a.close();
});
await step("a tampered ticket (payload or signature) is refused", async () => {
  const r = room(); const t = await api.ticket(alice, r);
  const [h, p, s] = t.ticket.split(".");
  const flip = (x) => x.slice(0, -2) + (x.endsWith("A") ? "B" : "A") + x.slice(-1);
  assert.ok(!(await Client.open({ ...t, ticket: `${h}.${flip(p)}.${s}` })).opened, "tampered payload accepted");
  assert.ok(!(await Client.open({ ...t, ticket: `${h}.${p}.${flip(s)}` })).opened, "tampered signature accepted");
  assert.ok(!(await Client.open({ ...t, ticket: `${h}.${p}.` })).opened, "empty signature accepted");
  assert.ok(!(await Client.open({ ...t, ticket: "garbage" })).opened, "garbage accepted");
});
await step("alg=none and a swapped algorithm are refused", async () => {
  const r = room(); const t = await api.ticket(alice, r);
  const [, p] = t.ticket.split(".");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  assert.ok(!(await Client.open({ ...t, ticket: `${none}.${p}.` })).opened);
  const rs = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  assert.ok(!(await Client.open({ ...t, ticket: `${rs}.${p}.AAAA` })).opened);
});
await step("an access token (or any other JWT type) is not a ticket", async () => {
  const r = room(); const t = await api.ticket(alice, r);
  assert.ok(!(await Client.open({ ...t, ticket: alice.access })).opened);
  const up = await (await api.post("/rooms/image-upload", { kind: "repo", ...r }, alice.access)).json();
  assert.ok(!(await Client.open({ ...t, ticket: new URL(up.url).searchParams.get("t") })).opened);
});
await step("a wrong protocol version is refused at the upgrade", async () => {
  const t = await api.ticket(alice, room());
  assert.ok(!(await Client.open(t, { v: 99 })).opened);
});

console.log("\n-- frames");
await step("a connection that never says hello is dropped", async () => {
  const c = await Client.open(await api.ticket(alice, room()));
  // 5 s by design; `wrangler dev` runs alarms a little late (≈15 s), so allow for that
  const e = await c.waitClose(20000); assert.equal(e.code, 4408);
});
await step("sending a message before hello is not accepted", async () => {
  const r = room(), c = await Client.open(await api.ticket(bob, r));
  c.send({ t: "msg.send", client_id: crypto.randomUUID(), body: "sneaky" });
  const e = await c.waitClose(3000).catch(() => null);
  assert.ok(e || !c.frames.some((f) => f.t === "msg.new"), "message accepted before hello");
  c.close();
});
await step("oversized frame (> 16 KB) closes the socket with 4400", async () => {
  const c = await Client.join(api, alice, room());
  c.send(JSON.stringify({ t: "msg.send", client_id: crypto.randomUUID(), body: "x".repeat(20_000) }));
  assert.equal((await c.waitClose()).code, 4400);
});
await step("non-JSON, JSON that is not an object, and binary frames close the socket", async () => {
  for (const payload of ["not json", "42", "null", "[]", new Uint8Array([1, 2, 3])]) {
    const c = await Client.join(api, alice, room());
    c.send(payload);
    const e = await c.waitClose().catch(() => null);
    assert.ok(e, `socket stayed open after ${typeof payload === "string" ? JSON.stringify(payload) : "binary"}`);
  }
});
await step("unknown frame types close the socket", async () => {
  const c = await Client.join(api, alice, room());
  c.send({ t: "admin.delete_everything" }); assert.equal((await c.waitClose()).code, 4400);
});
await step("prototype-pollution style keys do not break anything", async () => {
  const c = await Client.join(api, alice, room());
  c.send('{"t":"msg.send","client_id":"' + crypto.randomUUID() + '","body":"hi","__proto__":{"x":1},"constructor":{"prototype":{"y":2}}}');
  await c.wait((f) => f.t === "msg.new" || f.t === "error"); await alive(); c.close();
});
await step("body over 4000 characters is rejected, not truncated", async () => {
  const c = await Client.join(api, alice, room());
  c.send({ t: "msg.send", client_id: crypto.randomUUID(), body: "y".repeat(4001) });
  const f = await c.wait((f) => f.t === "msg.err" || f.t === "msg.new");
  assert.equal(f.t, "msg.err"); assert.equal(f.code, "body_too_long"); c.close();
});
await step("invalid reactions, edits and deletes of other people's messages are refused", async () => {
  const r = room(); const a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
  const cid = crypto.randomUUID(); a.send({ t: "msg.send", client_id: cid, body: "mine" });
  const ack = await a.wait((f) => f.t === "msg.new" && f.message?.client_id === cid); const seq = ack.message.seq;
  assert.ok(seq, "no seq in " + JSON.stringify(ack));
  b.send({ t: "msg.edit", seq, body: "hijacked" });  assert.equal((await b.wait(isErr)).code, "not_author");
  b.send({ t: "msg.delete", seq });                  assert.equal((await b.wait(isErr)).code, "not_author");
  b.send({ t: "react", seq, emoji: "<script>", on: true }); assert.equal((await b.wait(isErr)).code, "invalid_frame");
  a.close(); b.close();
});
await step("message flood: only the burst allowance is accepted, then rate_limited, then the socket is dropped (4429)", async () => {
  const c = await Client.join(api, alice, room());
  for (let i = 0; i < 60; i++) { try { c.send({ t: "msg.send", client_id: crypto.randomUUID(), body: "flood " + i }); } catch { break; } }
  await sleep(800);
  const accepted = c.frames.filter((f) => f.t === "msg.new").length;
  assert.ok(accepted <= 12, `${accepted} of 60 flooded messages were accepted`);
  assert.ok(c.frames.some((f) => isErr(f) && f.code === "rate_limited"), "no rate_limited error seen");
  assert.equal(c.closed?.code, 4429, "an abusive socket was not dropped");
  await alive();
});
await step("a flood of `read` frames (each is a database write) is limited too", async () => {
  const c = await Client.join(api, alice, room());
  const started = Date.now();
  for (let i = 0; i < 3000; i++) c.send({ t: "read", seq: 0 });
  await sleep(500);
  const e = await c.waitClose(1500).catch(() => null);
  const limited = e || c.frames.some((f) => isErr(f) && f.code === "rate_limited");
  assert.ok(limited, "3000 read frames in " + (Date.now() - started) + " ms were all processed (unbounded database writes)");
  await alive();
});
await step("a flood of typing and presence frames is limited and harmless", async () => {
  const r = room(); const a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
  for (let i = 0; i < 500; i++) { a.send({ t: "typing", on: true }); a.send({ t: "presence.set", status: i % 2 ? "busy" : "active" }); }
  await sleep(500);
  assert.ok(b.frames.filter((f) => f.t === "typing").length < 50, "typing frames were relayed unchecked");
  await alive(); a.close(); b.close();
});
await step("more than 5 sockets for one user in one room: the oldest are replaced", async () => {
  const r = room(); const socks = [];
  for (let i = 0; i < 7; i++) socks.push(await Client.join(api, alice, r));
  await sleep(300);
  assert.equal(socks.filter((s) => s.closed).length, 2, "expected exactly the 2 oldest to be closed");
  assert.ok(!socks[6].closed); socks.forEach((s) => s.close());
});
await step("history paging can't be asked for more than the page limit", async () => {
  const c = await Client.join(api, alice, room());
  c.send({ t: "history.before", before_seq: 1e12, limit: 1e9 });
  const p = await c.wait((f) => f.t === "history.page"); assert.ok(p.messages.length <= 100); c.close();
});

console.log("\n-- webhooks");
let secret = null;
try { secret = /^GH_WEBHOOK_SECRET\s*=\s*"?([^"\n]+)"?/m.exec(readFileSync(new URL("../server/.dev.vars", import.meta.url), "utf8"))?.[1] ?? null; } catch { /* no local secret */ }
const hook = (body, { event = "pull_request", sig, raw = false, extra = {} } = {}) => {
  const text = raw ? body : JSON.stringify(body);
  const signature = sig ?? (secret ? "sha256=" + createHmac("sha256", secret).update(text).digest("hex") : "sha256=00");
  return fetch(BASE + "/webhooks/github", { method: "POST", headers: { "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": crypto.randomUUID(), "X-Hub-Signature-256": signature, ...extra }, body: text });
};
await step("missing or wrong signatures are refused", async () => {
  assert.equal((await hook({ a: 1 }, { sig: "" })).status, 401);
  assert.equal((await hook({ a: 1 }, { sig: "sha256=" + "0".repeat(64) })).status, 401);
  assert.equal((await hook({ a: 1 }, { sig: "sha1=abc" })).status, 401);
});
await step("a payload over the size cap is refused before it is parsed", async () => {
  const big = "x".repeat(2_100_000);
  assert.equal((await hook(`{"pad":"${big}"}`, { raw: true })).status, 413);
});
if (!secret) console.log("   (no GH_WEBHOOK_SECRET in server/.dev.vars: skipping the signed-payload checks)");
else {
  await step("signed but malformed bodies: bad JSON, null, arrays, numbers → 400, never 500", async () => {
    for (const raw of ["{nope", "null", "[]", "42", '"str"', ""]) assert.equal((await hook(raw, { raw: true })).status, 400, `body ${JSON.stringify(raw)}`);
  });
  await step("signed events with missing or hostile fields are ignored without errors", async () => {
    for (const [event, body] of [["pull_request", {}], ["pull_request", { action: "opened", pull_request: null }], ["check_suite", { action: "completed", check_suite: "x" }],
      ["member", { action: "removed" }], ["organization", { action: "member_removed", organization: {}, membership: {} }], ["pull_request_review", { action: [], review: 5 }],
      ["unknown_event", { a: 1 }], ["ping", { zen: "x" }], ["", {}], ["pull_request", JSON.parse('{"__proto__":{"a":1},"action":"opened"}')]]) {
      const r = await hook(body, { event }); assert.ok(r.status < 500, `${event} ${JSON.stringify(body).slice(0, 50)} → ${r.status}`);
    }
  });
  await step("a replayed delivery does not create a second message", async () => {
    const r = room(); const a = await Client.join(api, alice, r);
    const body = { action: "opened", number: 7, repository: { id: 1, full_name: `${r.owner}/${r.repo}` }, sender: { login: "carol", id: 3 },
      pull_request: { number: 7, title: "Replay", html_url: `https://github.com/${r.owner}/${r.repo}/pull/7`, user: { login: "carol", id: 3 }, merged: false, draft: false } };
    const id = crypto.randomUUID();
    for (let i = 0; i < 3; i++) await hook(body, { extra: { "X-GitHub-Delivery": id } });
    await sleep(500);
    const got = a.frames.filter((f) => f.t === "msg.new" && /Replay/.test(JSON.stringify(f)));
    assert.equal(got.length, 1, `saw ${got.length} copies`); a.close();
  });
}

console.log("\n-- moderation");
{
  const suffix = Date.now().toString(36);
  const mod = await api.login("mod-" + suffix);                      // dev logins starting with "mod" are moderators
  const send = async (c, body) => { const cid = crypto.randomUUID(); c.send({ t: "msg.send", client_id: cid, body }); return (await c.wait((f) => f.t === "msg.new" && f.message.client_id === cid)).message.seq; };

  await step("a moderator is told so in the welcome; other people are not", async () => {
    const r = room(); const m = await Client.join(api, mod, r), a = await Client.join(api, alice, r);
    assert.equal(m.welcome.me.mod, true); assert.equal(a.welcome.me.mod, false); m.close(); a.close();
  });
  await step("a moderator can delete someone else's message, and everyone sees who did it", async () => {
    const r = room(); const m = await Client.join(api, mod, r), a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
    const seq = await send(a, "please remove me");
    m.send({ t: "msg.delete", seq });
    const seenByB = await b.wait((f) => f.t === "msg.deleted" && f.seq === seq);
    assert.equal(seenByB.by, mod.user?.login ?? seenByB.by); assert.ok(seenByB.by.startsWith("mod-"), "the broadcast does not name the moderator");
    m.close(); a.close(); b.close();
  });
  await step("an ordinary member cannot delete someone else's message", async () => {
    const r = room(); const a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
    const seq = await send(a, "mine");
    b.send({ t: "msg.delete", seq });
    const e = await b.wait(isErr); assert.equal(e.code, "not_author");
    a.close(); b.close();
  });
  await step("deleting your own message still works and does not claim a moderator did it", async () => {
    const r = room(); const a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
    const seq = await send(a, "mine too");
    a.send({ t: "msg.delete", seq });
    const d = await b.wait((f) => f.t === "msg.deleted" && f.seq === seq); assert.equal(d.by, undefined);
    a.close(); b.close();
  });
  await step("a message the moderator removed stays removed for people who join later", async () => {
    const r = room(); const m = await Client.join(api, mod, r), a = await Client.join(api, alice, r);
    const seq = await send(a, "secret"); m.send({ t: "msg.delete", seq }); await a.wait((f) => f.t === "msg.deleted");
    const late = await Client.join(api, bob, r);
    const row = late.welcome.backlog.find((x) => x.seq === seq);
    assert.ok(row?.deleted && row.body === "", "deleted message came back with its text");
    m.close(); a.close(); late.close();
  });
  const mkMod = () => api.login("mod-" + Math.random().toString(36).slice(2, 8));          // a fresh moderator per check: tickets are rate limited per person
  const mkUser = (p) => api.login(p + "-" + Math.random().toString(36).slice(2, 8));
  const idOf = (sess) => sess.user?.id ?? `dev:${sess.login ?? ""}`.toLowerCase();
  const uidOf = async (c) => c.welcome.me.user_id;

  await step("only a moderator can mute, unmute or remove", async () => {
    const r = room(); const a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
    for (const t of ["mod.mute", "mod.unmute", "mod.remove", "mod.restore"]) { a.send({ t, user_id: await uidOf(b), minutes: 60 }); assert.equal((await a.wait(isErr)).code, "not_moderator", t); }
    a.close(); b.close();
  });
  await step("a muted person can read but not post, react or edit, and sees the mute at once", async () => {
    const r = room(); const m = await Client.join(api, mod, r), a = await Client.join(api, alice, r), b = await Client.join(api, bob, r);
    const seq = await send(a, "before the mute");
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 60 });
    const told = await a.wait((f) => f.t === "you.muted"); assert.ok(told.until > Date.now());
    const ev = await b.wait((f) => f.t === "mod.event"); assert.equal(ev.action, "mute"); assert.ok(ev.by.startsWith("mod-"));
    a.send({ t: "msg.send", client_id: crypto.randomUUID(), body: "can I still talk?" }); assert.equal((await a.wait(isErr)).code, "muted");
    a.send({ t: "react", seq, emoji: "👍", on: true }); assert.equal((await a.wait(isErr)).code, "muted");
    a.send({ t: "msg.edit", seq, body: "edited" }); assert.equal((await a.wait(isErr)).code, "muted");
    const bs = await send(b, "bob keeps talking"); await a.wait((f) => f.t === "msg.new" && f.message.seq === bs);   // still reads
    m.close(); a.close(); b.close();
  });
  await step("a mute survives reconnecting, and unmuting restores posting", async () => {
    const r = room(); const m = await Client.join(api, mod, r); let a = await Client.join(api, alice, r);
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 0 }); await a.wait((f) => f.t === "you.muted"); a.close();
    a = await Client.join(api, alice, r); assert.equal(a.welcome.me.muted_until, 0);
    m.send({ t: "mod.unmute", user_id: await uidOf(a) }); await a.wait((f) => f.t === "you.unmuted");
    await send(a, "back again"); m.close(); a.close();
  });
  await step("moderators see who is blocked in the welcome; other people do not", async () => {
    const mm = await mkMod(), aa = await mkUser("ann"), bb = await mkUser("ben");
    const r = room(); const m = await Client.join(api, mm, r), a = await Client.join(api, aa, r);
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 60 }); await a.wait((f) => f.t === "you.muted"); m.close();
    const m2 = await Client.join(api, mm, r); assert.equal(m2.welcome.blocks.length, 1); assert.equal(m2.welcome.blocks[0].kind, "mute");
    const b = await Client.join(api, bb, r); assert.equal(b.welcome.blocks, undefined); m2.close(); a.close(); b.close();
  });
  await step("moderators cannot be muted or removed, and nobody targets themselves, a stranger or a bad duration", async () => {
    const mm = await mkMod(), aa = await mkUser("ann"), bb = await mkUser("ben");
    const r = room(); const m = await Client.join(api, mm, r), m2sess = await api.login("mod2-" + suffix), m2 = await Client.join(api, m2sess, r), a = await Client.join(api, aa, r);
    m.send({ t: "mod.mute", user_id: await uidOf(m2), minutes: 60 }); assert.equal((await m.wait(isErr)).code, "target_is_moderator");
    m.send({ t: "mod.remove", user_id: await uidOf(m2) }); assert.equal((await m.wait(isErr)).code, "target_is_moderator");
    m.send({ t: "mod.mute", user_id: await uidOf(m), minutes: 60 }); assert.equal((await m.wait(isErr)).code, "invalid_frame");
    m.send({ t: "mod.mute", user_id: "dev:nobody-here", minutes: 60 }); assert.equal((await m.wait(isErr)).code, "invalid_frame");
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 7 }); assert.equal((await m.wait(isErr)).code, "invalid_frame");
    m.send({ t: "mod.mute", user_id: { x: 1 }, minutes: 60 }); assert.equal((await m.wait(isErr)).code, "invalid_frame");
    m.close(); m2.close(); a.close();
  });
  await step("removing someone closes their connection and keeps them out until restored", async () => {
    const r = room(); const m = await Client.join(api, mod, r), b = await Client.join(api, bob, r);
    m.send({ t: "mod.remove", user_id: await uidOf(b) });
    const closing = await b.wait((f) => f.t === "closing"); assert.equal(closing.code, 4410);
    const again = await api.ticket(bob, r); assert.equal(again.error, "removed", "a removed person still got a ticket");
    m.send({ t: "mod.restore", user_id: await uidOf(b) }); await m.wait((f) => f.t === "mod.event" && f.action === "restore");
    const back = await Client.join(api, bob, r); assert.ok(back.welcome); m.close(); back.close();
  });
  await step("a removal in one room does not affect another room", async () => {
    const r1 = room(), r2 = room(); const m = await Client.join(api, mod, r1), b = await Client.join(api, bob, r1);
    m.send({ t: "mod.remove", user_id: await uidOf(b) }); await b.wait((f) => f.t === "closing");
    const other = await Client.join(api, bob, r2); assert.ok(other.welcome); m.close(); other.close();
  });
  await step("a muted person cannot upload a picture", async () => {
    const mm = await mkMod(), aa = await mkUser("ann"), bb = await mkUser("ben");
    const r = room(); const m = await Client.join(api, mm, r), a = await Client.join(api, aa, r);
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 60 }); await a.wait((f) => f.t === "you.muted");
    const up = await (await api.post("/rooms/image-upload", { kind: "repo", ...r }, aa.access)).json();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const put = await fetch(up.url, { method: "POST", headers: { "Content-Type": "image/png" }, body: png });
    assert.equal(put.status, 403, `muted upload gave ${put.status}`); m.close(); a.close();
  });
  const trio = async () => ({ mm: await mkMod(), aa: await mkUser("ann"), bb: await mkUser("ben") });
  await step("anyone can report someone else's message; only moderators hear about it", async () => {
    const { mm, aa, bb } = await trio(); const r = room(); const m = await Client.join(api, mm, r), a = await Client.join(api, aa, r), b = await Client.join(api, bb, r);
    const seq = await send(b, "  spammy   message\n with   gaps  " + "x".repeat(400));
    a.send({ t: "msg.report", seq, reason: "spam" });
    assert.equal((await a.wait((f) => f.t === "report.ok")).seq, seq);
    const rep = (await m.wait((f) => f.t === "report.new")).report;
    assert.equal(rep.reason, "spam"); assert.equal(rep.seq, seq); assert.ok(rep.reporter.startsWith("ann-")); assert.ok(rep.target.startsWith("ben-"));
    assert.ok(rep.excerpt.length <= 200 && !/\s{2}/.test(rep.excerpt), "excerpt not capped or not tidied");
    await new Promise((r2) => setTimeout(r2, 300));
    assert.ok(!b.frames.some((f) => f.t === "report.new") && !a.frames.some((f) => f.t === "report.new"), "a report leaked to ordinary members");
    m.close(); a.close(); b.close();
  });
  await step("you cannot report your own message, a missing one, a deleted one, or use an odd reason; and not twice", async () => {
    const { aa, bb } = await trio(); const cc = await mkUser("cat"); const r = room();
    const a = await Client.join(api, aa, r), b = await Client.join(api, bb, r), c = await Client.join(api, cc, r);
    const mine = await send(a, "mine"); const theirs = await send(b, "theirs"); const gone = await send(b, "will be deleted");
    b.send({ t: "msg.delete", seq: gone }); await a.wait((f) => f.t === "msg.deleted" && f.seq === gone);
    for (const f of [{ seq: mine, reason: "spam" }, { seq: 99999, reason: "spam" }, { seq: gone, reason: "spam" }, { seq: theirs, reason: "because" }]) {
      a.send({ t: "msg.report", ...f }); assert.equal((await a.wait(isErr)).code, "invalid_frame", JSON.stringify(f));
    }
    for (const f of [{ seq: theirs, reason: { a: 1 } }, { seq: "x", reason: "spam" }]) { c.send({ t: "msg.report", ...f }); assert.equal((await c.wait(isErr)).code, "invalid_frame", JSON.stringify(f)); }
    c.send({ t: "msg.report", seq: theirs, reason: "other" }); await c.wait((f) => f.t === "report.ok");
    c.send({ t: "msg.report", seq: theirs, reason: "spam" }); assert.equal((await c.wait(isErr)).code, "duplicate");
    c.close();
    a.close(); b.close();
  });
  await step("moderators get open reports in the welcome; deleting the message or dismissing resolves them", async () => {
    const { mm, aa, bb } = await trio(); const r = room(); let m = await Client.join(api, mm, r); const a = await Client.join(api, aa, r), b = await Client.join(api, bb, r);
    const s1 = await send(b, "one"), s2 = await send(b, "two");
    a.send({ t: "msg.report", seq: s1, reason: "abusive" }); a.send({ t: "msg.report", seq: s2, reason: "spam" });
    const first = (await m.wait((f) => f.t === "report.new")).report, second = (await m.wait((f) => f.t === "report.new")).report;
    m.close(); m = await Client.join(api, mm, r); assert.equal(m.welcome.reports.length, 2); const bj = await Client.join(api, bb, r); assert.equal(bj.welcome.reports, undefined); bj.close();
    m.send({ t: "msg.delete", seq: s1 }); const gone = await m.wait((f) => f.t === "report.resolved"); assert.deepEqual(gone.ids, [first.id]);
    m.send({ t: "mod.resolve", id: second.id }); assert.deepEqual((await m.wait((f) => f.t === "report.resolved")).ids, [second.id]);
    m.send({ t: "mod.resolve", id: second.id }); assert.equal((await m.wait(isErr)).code, "invalid_frame");     // already done
    a.send({ t: "mod.resolve", id: first.id }); assert.equal((await a.wait(isErr)).code, "not_moderator");
    m.close(); a.close(); b.close();
  });
  await step("the moderation log lists what moderators did, for moderators only", async () => {
    const { mm, aa, bb } = await trio(); const r = room(); const m = await Client.join(api, mm, r), a = await Client.join(api, aa, r);
    m.send({ t: "mod.mute", user_id: await uidOf(a), minutes: 60 }); await m.wait((f) => f.t === "mod.event");
    m.send({ t: "mod.log" }); const log = await m.wait((f) => f.t === "mod.log");
    assert.equal(log.entries[0].action, "mute"); assert.ok(log.entries[0].actor.startsWith("mod-")); assert.ok(log.entries[0].target.startsWith("ann-"));
    a.send({ t: "mod.log" }); assert.equal((await a.wait(isErr)).code, "not_moderator"); m.close(); a.close();
  });
  await step("report floods are rate limited", async () => {
    const { mm, aa, bb } = await trio(); const r = room(); const a = await Client.join(api, aa, r), b = await Client.join(api, bb, r);
    const seqs = []; for (let i = 0; i < 8; i++) seqs.push(await send(b, "m" + i + Math.random()));
    for (const q of seqs) a.send({ t: "msg.report", seq: q, reason: "spam" });
    await sleep(600); const limited = a.frames.filter((f) => isErr(f) && f.code === "rate_limited").length;
    assert.ok(limited >= 1, "8 rapid reports were all accepted"); a.close(); b.close();
  });
  await step("a moderator cannot delete a message that does not exist", async () => {
    const r = room(); const m = await Client.join(api, mod, r);
    m.send({ t: "msg.delete", seq: 99999 }); assert.equal((await m.wait(isErr)).code, "invalid_frame"); m.close();
  });
}

console.log(`\n${n} passed, ${failed.length} failed`);
if (failed.length) { console.error("failed:", failed.join(" | ")); process.exit(1); }
process.exit(0);                       // a check may leave a socket open; do not wait for it
