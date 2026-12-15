import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoomState, applyFrame, unreadCount, typingNames, typingLabel, peopleLists, queueSend, reconnectDelay, nextAction, shouldNotify, mentionsMe, seenLabel, pushRecent, profileLines, applyReaction, reactionChips, canEdit, canDelete, lastEditable, isMuted, muteLabel, blockFor, modEventText, groupReports, modLogText, EDIT_WINDOW_MS, showMessage, demoEvents } from "../../mods/team-chat/chat-state.js";
import * as P from "../../mods/team-chat/protocol.js";

const ME = { user_id: "dev:me", login: "me", avatar: "" };
const msg = (seq, o = {}) => ({ seq, id: "i" + seq, client_id: "c" + seq, author: { user_id: "dev:ana", login: "ana", avatar: "" }, body: "b" + seq, ctx: [], mentions: [], ts: seq, ...o });
const welcome = (o = {}) => ({ t: "welcome", room: { id: "r" }, me: ME, head_seq: 2, last_read_seq: 0, members: [{ user_id: "dev:ana", login: "ana", avatar: "", last_seen: 1 }], online: [{ user_id: "dev:me", login: "me", status: "active", since: 1 }], backlog: [msg(2), msg(1)], gap: true, ...o });

test("welcome with gap replaces the cache and sorts", () => {
  const rs = createRoomState(); rs.messages = [msg(99)];
  applyFrame(rs, welcome());
  assert.deepEqual(rs.messages.map((m) => m.seq), [1, 2]);
  assert.equal(rs.me.login, "me");
});

test("welcome without gap appends only unseen messages", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, welcome({ gap: false, backlog: [msg(2), msg(3)], head_seq: 3 }));
  assert.deepEqual(rs.messages.map((m) => m.seq), [1, 2, 3]);
});

test("msg.new: appends, dedupes, clears pending, reports mention events", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  queueSend(rs, { client_id: "c3", body: "mine" });
  const ev = applyFrame(rs, { t: "msg.new", message: msg(3, { client_id: "c3", author: ME, body: "mine" }) });
  assert.equal(rs.pending.length, 0); assert.deepEqual(ev, []);
  assert.equal(rs.lastReadSeq, 3, "own messages count as read");
  const ev2 = applyFrame(rs, { t: "msg.new", message: msg(4, { mentions: ["dev:me"] }) });
  assert.equal(ev2[0].mention, true);
  assert.deepEqual(applyFrame(rs, { t: "msg.new", message: msg(4) }), [], "duplicate ignored");
  assert.equal(rs.messages.length, 4);
});

test("out-of-order msg.new is sorted", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "msg.new", message: msg(5) }); applyFrame(rs, { t: "msg.new", message: msg(3) });
  assert.deepEqual(rs.messages.map((m) => m.seq), [1, 2, 3, 5]);
});

test("unreadCount ignores my messages and deleted ones; sending marks earlier ones read", () => {
  const rs = createRoomState(); applyFrame(rs, welcome({ last_read_seq: 1 }));
  assert.equal(unreadCount(rs), 1); // seq 2
  applyFrame(rs, { t: "msg.new", message: msg(4) });
  assert.equal(unreadCount(rs), 2);
  applyFrame(rs, { t: "msg.deleted", seq: 4 });
  assert.equal(unreadCount(rs), 1);
  applyFrame(rs, { t: "msg.new", message: msg(5, { author: ME }) });
  assert.equal(unreadCount(rs), 0);
});

test("errors: attached to the pending message, else room-level", () => {
  const rs = createRoomState(); applyFrame(rs, welcome()); queueSend(rs, { client_id: "x", body: "hi" });
  applyFrame(rs, { t: "msg.err", client_id: "x", code: "rate_limited", retry_after_ms: 900 });
  assert.equal(rs.pending[0].state, "failed"); assert.equal(rs.pending[0].retry_after_ms, 900);
  applyFrame(rs, { t: "msg.err", code: "not_author" });
  assert.equal(rs.error.code, "not_author");
});

test("edit and delete", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "msg.edited", seq: 1, body: "new", edited_at: 9 });
  assert.equal(rs.messages[0].body, "new"); assert.equal(rs.messages[0].edited_at, 9);
  applyFrame(rs, { t: "msg.deleted", seq: 1 });
  assert.equal(rs.messages[0].deleted, true); assert.equal(rs.messages[0].body, "");
});

test("presence and typing", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "presence.join", user_id: "dev:ana", login: "ana", avatar: "", status: "active", branch: "main", since: 5 });
  assert.equal(rs.online.get("dev:ana").branch, "main");
  applyFrame(rs, { t: "typing", user_id: "dev:ana", on: true }, 1000);
  assert.deepEqual(typingNames(rs, 2000), ["ana"]);
  assert.deepEqual(typingNames(rs, 9500), [], "expires after 8s");
  applyFrame(rs, { t: "typing", user_id: "dev:me", on: true }, 1000);
  assert.deepEqual(typingNames(rs, 2000), [], "never shows me");
  applyFrame(rs, { t: "presence.leave", user_id: "dev:ana" });
  assert.equal(rs.online.has("dev:ana"), false);
  const { online, offline } = peopleLists(rs);
  assert.deepEqual(online.map((p) => p.login), ["me"]); assert.deepEqual(offline.map((p) => p.login), ["ana"]);
});

test("typing labels", () => {
  assert.equal(typingLabel([]), ""); assert.equal(typingLabel(["a"]), "a is typing…");
  assert.equal(typingLabel(["a", "b"]), "a and b are typing…"); assert.equal(typingLabel(["a", "b", "c"]), "Several people are typing…");
});

test("history.page prepends and sets hasMore", () => {
  const rs = createRoomState(); applyFrame(rs, welcome({ backlog: [msg(10), msg(11)] }));
  applyFrame(rs, { t: "history.page", messages: [msg(8), msg(9)], has_more: false });
  assert.deepEqual(rs.messages.map((m) => m.seq), [8, 9, 10, 11]); assert.equal(rs.hasMore, false);
});

test("reconnect backoff doubles, caps at 30s, jitter ±30%", () => {
  assert.equal(reconnectDelay(0, () => 0.5), 500); assert.equal(reconnectDelay(3, () => 0.5), 4000);
  assert.equal(reconnectDelay(20, () => 0.5), 30000);
  assert.equal(reconnectDelay(2, () => 0), 1400); assert.equal(reconnectDelay(2, () => 1), 2600);
});

test("nextAction by close code", () => {
  assert.equal(nextAction(4403), "revoked"); assert.equal(nextAction(4426), "outdated");
  assert.equal(nextAction(4401), "retry_now"); assert.equal(nextAction(4409), "retry_now");
  assert.equal(nextAction(4429), "backoff"); assert.equal(nextAction(undefined), "backoff");
});

test("shouldNotify policy", () => {
  const base = { mention: false, mode: "mentions", focused: false, atBottom: false, dndUntil: null };
  assert.equal(shouldNotify(base), "none");
  assert.equal(shouldNotify({ ...base, mention: true }), "toast+sound");
  assert.equal(shouldNotify({ ...base, mention: true, focused: true, atBottom: true }), "none");
  assert.equal(shouldNotify({ ...base, mention: true, focused: true, atBottom: false }), "toast+sound");
  assert.equal(shouldNotify({ ...base, mode: "all" }), "toast");
  assert.equal(shouldNotify({ ...base, mode: "mute" }), "none");
  assert.equal(shouldNotify({ ...base, mode: "mute", mention: true }), "toast");
  assert.equal(shouldNotify({ ...base, mention: true, dndUntil: 5000 }, 1000), "none");
});

test("protocol constants match the server's", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../../server/src/protocol.ts", import.meta.url), "utf8");
  for (const [k, v] of Object.entries(P.LIMITS)) {
    const m = new RegExp(`\\b${k}:\\s*([0-9 *]+)`).exec(src);
    assert.ok(m, k); assert.equal(Function(`return ${m[1]}`)(), v, k);
  }
  for (const [k, v] of Object.entries(P.CLOSE)) assert.match(src, new RegExp(`${k}:\\s*${v}\\b`), k);
  assert.match(src, new RegExp(`PROTOCOL_VERSION = ${P.PROTOCOL_VERSION}`));
});

test("peopleLists uses the GitHub roster for offline, newest first, never-joined last", () => {
  const rs = createRoomState(); rs.me = ME;
  rs.online.set("1", { user_id: "1", login: "amy" });
  rs.roster = [
    { user_id: "1", login: "amy", last_seen: 5, on_herdr: true },
    { user_id: "2", login: "bob", last_seen: 100, on_herdr: true },
    { user_id: "3", login: "cat", last_seen: null, on_herdr: false },
    { user_id: "4", login: "dan", last_seen: 50, on_herdr: true },
  ];
  rs.members = [{ user_id: "4", login: "dan", last_seen: 900 }]; // joined live after the roster was fetched
  const { online, offline } = peopleLists(rs);
  assert.deepEqual(online.map((p) => p.login), ["amy"]);
  assert.deepEqual(offline.map((p) => p.login), ["dan", "bob", "cat"]);
});

test("seenLabel", () => {
  const now = 10_000_000;
  assert.equal(seenLabel(null, now), "not on Herdr yet");
  assert.equal(seenLabel(now - 5_000, now), "seen just now");
  assert.equal(seenLabel(now - 5 * 60_000, now), "seen 5m ago");
  assert.equal(seenLabel(now - 3 * 3600_000, now), "seen 3h ago");
  assert.equal(seenLabel(now - 2 * 86400_000, now), "seen 2d ago");
});

test("pushRecent dedupes case-insensitively and caps", () => {
  let l = [];
  l = pushRecent(l, { owner: "A", repo: "x" }, 1);
  l = pushRecent(l, { owner: "a", repo: "X" }, 2);
  assert.equal(l.length, 1); assert.equal(l[0].at, 2);
  for (let i = 0; i < 12; i++) l = pushRecent(l, { owner: "o", repo: "r" + i }, 3 + i);
  assert.equal(l.length, 8); assert.equal(l[0].repo, "r11");
});

test("profileLines shows only fields that exist", () => {
  const rows = profileLines({ company: null, location: "Berlin", blog: "https://amy.dev/", followers: 3, public_repos: 9, joined_github: "2015-03-04", on_herdr: true, last_seen: 1000 }, 1000 + 2 * 86400_000);
  assert.deepEqual(rows, [["Location", "Berlin"], ["Website", "amy.dev"], ["Followers", "3"], ["Repos", "9"], ["On GitHub", "since 2015"], ["On Herdr", "last 2d ago"]]);
  assert.deepEqual(profileLines({ followers: 0, public_repos: 0, on_herdr: false, last_seen: null }).at(-1), ["On Herdr", "not yet"]);
});

test("reactions: frames apply idempotently, chips are ordered and flag mine", () => {
  const rs = createRoomState(); rs.me = ME;
  applyFrame(rs, { t: "msg.new", message: msg(1) });
  const send = (user_id, emoji, on) => applyFrame(rs, { t: "reaction", seq: 1, user_id, emoji, on });
  send("a", "🚀", true); send("a", "🚀", true); send("b", "👍", true); send(ME.user_id, "👍", true);
  const order = ["👍", "🚀"];
  assert.deepEqual(reactionChips(rs.messages[0], ME.user_id, order), [{ emoji: "👍", count: 2, mine: true }, { emoji: "🚀", count: 1, mine: false }]);
  send("a", "🚀", false); send("a", "🚀", false);
  assert.deepEqual(reactionChips(rs.messages[0], "a", order).map((c) => c.emoji), ["👍"]);
  send("b", "👍", false); send(ME.user_id, "👍", false);
  assert.equal(rs.messages[0].reactions, undefined);
  assert.doesNotThrow(() => applyFrame(rs, { t: "reaction", seq: 99, user_id: "a", emoji: "👍", on: true }));   // unknown message
});

test("canEdit / canDelete / lastEditable", () => {
  const mine = (o) => ({ ...msg(1), author: ME, body: "hi", ts: 1000, ...o });
  const now = 1000 + 1000;
  assert.equal(canEdit(mine(), ME.user_id, now), true);
  assert.equal(canEdit(mine({ author: { user_id: "x", login: "x" } }), ME.user_id, now), false);
  assert.equal(canEdit(mine({ body: "" }), ME.user_id, now), false);                       // image-only
  assert.equal(canEdit(mine({ deleted: true }), ME.user_id, now), false);
  assert.equal(canEdit(mine(), ME.user_id, 1000 + EDIT_WINDOW_MS + 1), false);
  assert.equal(canDelete(mine({ body: "" }), ME.user_id), true);                           // can delete a picture
  assert.equal(canDelete(mine({ seq: undefined }), ME.user_id), false);
  const list = [mine({ seq: 1 }), mine({ seq: 2, author: { user_id: "x", login: "x" } }), mine({ seq: 3, deleted: true })];
  assert.equal(lastEditable(list, ME.user_id, now).seq, 1);
  assert.equal(lastEditable([], ME.user_id, now), null);
});

test("GitHub activity: system messages stay out of unread/notifications unless they mention me", () => {
  const rs = createRoomState(); applyFrame(rs, welcome({ backlog: [], head_seq: 0, gap: false }));
  const sys = (seq, mentions = []) => ({ ...msg(seq), author: { user_id: "system:github", login: "GitHub", avatar: "" }, system: true, mentions });
  assert.deepEqual(applyFrame(rs, { t: "msg.new", message: sys(1) }), []);
  assert.equal(unreadCount(rs), 0);
  const ev = applyFrame(rs, { t: "msg.new", message: sys(2, [ME.user_id]) });
  assert.equal(ev.length, 1); assert.equal(ev[0].mention, true); assert.equal(unreadCount(rs), 1);
});

test("showMessage honours the GitHub activity setting", () => {
  const sys = (mentions) => ({ system: true, mentions });
  assert.equal(showMessage({ mentions: [] }, "off", "me"), true);                // human messages always show
  assert.equal(showMessage(sys([]), "all", "me"), true);
  assert.equal(showMessage(sys([]), "mine", "me"), false); assert.equal(showMessage(sys(["me"]), "mine", "me"), true);
  assert.equal(showMessage(sys(["me"]), "off", "me"), false);
});

test("demoEvents look like real system messages and only some are about me", () => {
  const evs = demoEvents("dev:me", "acme", "api", 1000);
  assert.equal(evs.length, 6);
  for (const e of evs) { assert.equal(e.system, true); assert.equal(e.author.login, "GitHub"); assert.ok(e.body && Array.isArray(e.ctx)); }
  assert.deepEqual(evs.map((e) => e.mentions.length > 0), [false, true, true, true, true, false]);
  assert.equal(evs[0].ctx[0].url, "https://github.com/acme/api/pull/244");
  const rs = createRoomState(); rs.me = { user_id: "dev:me" };
  assert.equal(evs.filter((e) => showMessage(e, "mine", "dev:me")).length, 4);   // the "Only about me" setting keeps exactly the ones that notify
});

test("moderators can delete anyone's message; everyone else only their own", () => {
  const theirs = msg(5);
  assert.equal(canDelete(theirs, ME.user_id), false);
  assert.equal(canDelete(theirs, ME.user_id, true), true);
  assert.equal(canDelete(theirs, ME.user_id, "yes"), false);                              // only a real `true` counts
  assert.equal(canDelete(msg(6, { deleted: true }), ME.user_id, true), false);            // already gone
  assert.equal(canDelete(msg(7, { seq: undefined }), ME.user_id, true), false);           // not yet sent
});
test("a removal by a moderator is remembered so the timeline can say who did it", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "msg.deleted", seq: 2, by: "maria" });
  const m = rs.messages.find((x) => x.seq === 2);
  assert.equal(m.deleted, true); assert.equal(m.deleted_by, "maria"); assert.equal(m.body, "");
  applyFrame(rs, { t: "msg.deleted", seq: 1 });                                            // your own deletion has no "by"
  assert.equal(rs.messages.find((x) => x.seq === 1).deleted_by, undefined);
});

test("a mute arrives, blocks posting, and lifts", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  assert.equal(isMuted(rs), false);
  const until = Date.now() + 60_000;
  applyFrame(rs, { t: "you.muted", until }); assert.equal(isMuted(rs), true); assert.equal(isMuted(rs, until + 1), false);   // times out by itself
  applyFrame(rs, { t: "you.muted", until: 0 }); assert.equal(isMuted(rs, Date.now() + 9e9), true);                         // 0 means until unmuted
  applyFrame(rs, { t: "you.unmuted" }); assert.equal(isMuted(rs), false);
});
test("a rejected send tells us we are muted, even if we joined before the mute", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "msg.err", code: "muted", until: Date.now() + 5000 });
  assert.equal(isMuted(rs), true); assert.equal(rs.error.code, "muted");
});
test("welcome carries your mute, and a moderator's list of who is blocked", () => {
  const rs = createRoomState();
  applyFrame(rs, welcome({ me: { ...ME, mod: true }, blocks: [{ user_id: "dev:ana", login: "ana", kind: "mute", until: 0 }] }));
  assert.equal(blockFor(rs, "dev:ana").kind, "mute");
  const rs2 = createRoomState(); applyFrame(rs2, welcome({ me: { ...ME, muted_until: 0 } })); assert.equal(isMuted(rs2), true);
});
test("mod.event keeps the moderator's block list current and describes what happened", () => {
  const rs = createRoomState(); applyFrame(rs, welcome({ me: { ...ME, mod: true } }));
  const target = { user_id: "dev:ana", login: "ana" };
  let ev = applyFrame(rs, { t: "mod.event", action: "mute", target, by: "maria", until: Date.now() + 9e5 });
  assert.equal(blockFor(rs, "dev:ana").kind, "mute"); assert.match(ev[0].text, /maria muted ana until/);
  applyFrame(rs, { t: "mod.event", action: "remove", target, by: "maria" }); assert.equal(blockFor(rs, "dev:ana").kind, "ban");
  assert.equal(rs.blocks.length, 1);                                                      // one entry per person
  applyFrame(rs, { t: "mod.event", action: "restore", target, by: "maria" }); assert.equal(blockFor(rs, "dev:ana"), null);
  assert.equal(modEventText({ action: "unmute", target, by: "maria" }), "maria unmuted ana");
});
test("an expired mute is not shown as a block", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  rs.blocks = [{ user_id: "x", login: "x", kind: "mute", until: 5 }];
  assert.equal(blockFor(rs, "x", 10), null);
});
test("being removed ends the session instead of reconnecting", () => {
  assert.equal(nextAction(4410), "removed"); assert.equal(nextAction(4403), "revoked"); assert.equal(nextAction(4401), "retry_now");
});
test("mute labels read naturally", () => {
  assert.match(muteLabel(0), /until a moderator unmutes you/); assert.match(muteLabel(Date.now() + 3600_000), /^until /);
});

test("reports reach moderators, group by message, and disappear when resolved", () => {
  const rs = createRoomState(); applyFrame(rs, welcome({ me: { ...ME, mod: true }, reports: [{ id: 1, ts: 10, seq: 5, reporter: "ana", target_id: "u2", target: "bob", reason: "spam", excerpt: "buy now" }] }));
  applyFrame(rs, { t: "report.new", report: { id: 2, ts: 20, seq: 5, reporter: "cy", target_id: "u2", target: "bob", reason: "abusive", excerpt: "buy now" } });
  applyFrame(rs, { t: "report.new", report: { id: 2, ts: 20, seq: 5, reporter: "cy", target_id: "u2", target: "bob", reason: "abusive", excerpt: "buy now" } });   // a repeat is ignored
  applyFrame(rs, { t: "report.new", report: { id: 3, ts: 30, seq: 9, reporter: "ana", target_id: "u3", target: "dee", reason: "other", excerpt: "x" } });
  const g = groupReports(rs.reports);
  assert.equal(g.length, 2); assert.equal(g[0].seq, 9);                                   // newest message first
  assert.deepEqual(g[1].reporters, ["cy", "ana"]); assert.deepEqual(g[1].reasons.sort(), ["abusive", "spam"]); assert.deepEqual(g[1].ids.sort(), [1, 2]);
  applyFrame(rs, { t: "report.resolved", ids: [1, 2], by: "maria" });
  assert.equal(groupReports(rs.reports).length, 1);
});
test("a successful report tells the reporter; the log and its sentences", () => {
  const rs = createRoomState(); applyFrame(rs, welcome());
  applyFrame(rs, { t: "report.ok", seq: 3 }); assert.equal(rs.error.code, "reported");
  applyFrame(rs, { t: "mod.log", entries: [{ ts: 1, actor: "maria", action: "mute", target: "bob" }] }); assert.equal(rs.modLog.length, 1);
  assert.equal(modLogText({ actor: "maria", action: "mute", target: "bob" }), "maria muted bob");
  assert.equal(modLogText({ actor: "maria", action: "remove", target: "bob" }), "maria removed bob from the room");
  assert.equal(modLogText({ actor: "maria", action: "dismiss_report" }), "maria dismissed a report");
  assert.match(modLogText({ actor: "maria", action: "something_new", target: "bob" }), /maria/);       // unknown actions still read
});
test("report reasons match the server's", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../../server/src/protocol.ts", import.meta.url), "utf8");
  assert.match(src, new RegExp(`REPORT_REASONS = \\[${P.REPORT_REASONS.map((r) => `"${r}"`).join(", ")}\\]`));
});
