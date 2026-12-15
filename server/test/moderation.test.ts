import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { decideRepo, decideOrg } from "../src/authz";
import { ROOM_SCHEMA } from "../src/schema";
import { pruneRoom, type Sql } from "../src/retention";

const repo = (private_: boolean, permissions: Record<string, boolean>) =>
  decideRepo({ status: 200, body: { id: 5, private: private_, full_name: "acme/app", owner: { type: "Organization" }, permissions } }, { orgMember: true });

describe("who is a moderator", () => {
  it("repo admins and maintainers are, writers and readers are not", () => {
    expect(repo(true, { admin: true, push: true, pull: true })).toMatchObject({ ok: true, mod: true });
    expect(repo(true, { maintain: true, push: true, pull: true })).toMatchObject({ ok: true, mod: true });
    expect(repo(true, { push: true, pull: true })).toMatchObject({ ok: true, mod: false });
    expect(repo(true, { pull: true })).toMatchObject({ ok: true, mod: false });
  });
  it("triage is not enough", () => expect(repo(true, { triage: true, pull: true })).toMatchObject({ ok: true, mod: false }));
  it("a missing or odd permissions object never makes someone a moderator", () => {
    expect(decideRepo({ status: 200, body: { id: 5, private: false, full_name: "a/b", owner: { type: "User" }, permissions: { admin: "true" } } }, { orgMember: true })).toMatchObject({ mod: false });
    expect(decideRepo({ status: 200, body: { id: 5, private: false, full_name: "a/b", owner: { type: "Organization" } } }, { orgMember: true })).toMatchObject({ ok: true, mod: false });
  });
  it("in an org room only org admins are", () => {
    const org = { status: 200, body: { id: 7, login: "Acme" } };
    expect(decideOrg(org, { status: 200, body: { state: "active", role: "admin" } })).toMatchObject({ ok: true, mod: true });
    expect(decideOrg(org, { status: 200, body: { state: "active", role: "member" } })).toMatchObject({ ok: true, mod: false });
    expect(decideOrg(org, { status: 200, body: { state: "pending", role: "admin" } })).toEqual({ ok: false, code: "not_a_member" });
  });
  it("a denied person gets no moderator flag at all", () => expect(decideRepo({ status: 404 })).toEqual({ ok: false, code: "not_a_member" }));
});

describe("moderation log", () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => any };
  it("is pruned after 90 days, not before", () => {
    const db = new DatabaseSync(":memory:");
    const sql: Sql = { exec: (q, ...b) => { const rows = /^\s*select/i.test(q) ? (db.prepare(q).all(...b) as any[]) : (db.prepare(q).run(...b), []); return { toArray: () => rows }; } };
    for (const s of ROOM_SCHEMA) sql.exec(s);
    const NOW = 1_800_000_000_000, DAY = 86_400_000;
    const add = db.prepare(`INSERT INTO mod_log (ts, actor_id, actor_login, action, target_seq) VALUES (?, 'u', 'mod', 'delete', 1)`);
    add.run(NOW - 91 * DAY); add.run(NOW - 10 * DAY);
    pruneRoom(sql, NOW);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM mod_log`).get() as any).n).toBe(1);
  });
  it("drops mutes that have run out, keeps open-ended mutes, active mutes and bans", () => {
    const db = new DatabaseSync(":memory:");
    const sql: Sql = { exec: (q, ...b) => { const rows = /^\s*select/i.test(q) ? (db.prepare(q).all(...b) as any[]) : (db.prepare(q).run(...b), []); return { toArray: () => rows }; } };
    for (const s of ROOM_SCHEMA) sql.exec(s);
    const NOW = 1_800_000_000_000;
    const add = db.prepare(`INSERT INTO blocks (user_id, login, kind, until, by_login, ts) VALUES (?, ?, ?, ?, 'mod', 1)`);
    add.run("expired", "a", "mute", NOW - 1000); add.run("active", "b", "mute", NOW + 1000); add.run("forever", "c", "mute", 0); add.run("banned", "d", "ban", 0);
    pruneRoom(sql, NOW);
    expect((db.prepare(`SELECT user_id FROM blocks ORDER BY user_id`).all() as any[]).map((x) => x.user_id)).toEqual(["active", "banned", "forever"]);
  });
});
