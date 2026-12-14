import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionQuery, rankCandidates, mentionEdit } from "../../mods/team-chat/mention.js";

test("mentionQuery finds an @ being typed before the cursor", () => {
  assert.deepEqual(mentionQuery("@", 1), { start: 0, query: "" });
  assert.deepEqual(mentionQuery("hi @al", 6), { start: 3, query: "al" });
  assert.deepEqual(mentionQuery("hi (@al", 7), { start: 4, query: "al" });
  assert.deepEqual(mentionQuery("a\n@bo", 5), { start: 2, query: "bo" });
  assert.deepEqual(mentionQuery("hi @al and more", 6), { start: 3, query: "al" });   // only text before the cursor counts
  for (const [t, c] of [["me@example.com", 14], ["hi @al ", 7], ["no mention", 10], ["@a_b", 4], ["", 0]]) assert.equal(mentionQuery(t, c), null, t);
});

const people = [
  { user_id: "1", login: "alice", last_seen: 100 }, { user_id: "2", login: "bob-al", last_seen: 900 },
  { user_id: "3", login: "Alan", last_seen: 50 }, { user_id: "4", login: "zed", last_seen: null }, { user_id: "5", login: "me", last_seen: 1 },
];

test("rankCandidates: prefix first, online first, recent first, never me, deduped, limited", () => {
  const r = rankCandidates([...people, people[0]], "al", { meId: "5", online: new Set(["3"]) });
  assert.deepEqual(r.map((x) => x.login), ["Alan", "alice", "bob-al"]);        // Alan is online; bob-al only contains "al"
  assert.equal(r[0].online, true); assert.equal(r[1].online, false);
  assert.deepEqual(rankCandidates(people, "", { meId: "5", limit: 2 }).map((x) => x.login), ["bob-al", "alice"]);
  assert.deepEqual(rankCandidates(people, "q", { meId: "5" }), []);
});

test("mentionEdit replaces the typed @query", () => {
  assert.deepEqual(mentionEdit({ start: 3, query: "al" }, 6, "alice"), { range: { start: 3, end: 6 }, text: "@alice " });
});
