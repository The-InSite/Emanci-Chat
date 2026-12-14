import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
import { ROOM_SCHEMA } from "../src/schema";
import { pruneRoom, deleteMessageImages, type Sql } from "../src/retention";
import { LIMITS } from "../src/protocol";

// node:sqlite (Node 22+) is a real SQLite; vite cannot resolve it as an import, so load it directly.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => any };
const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function open() {
  const db = new DatabaseSync(":memory:");
  // like Cloudflare's SqlStorage.exec: the statement runs immediately; toArray() just hands back the rows
  const sql: Sql = { exec: (q, ...b) => { const rows = /^\s*select/i.test(q) ? (db.prepare(q).all(...b) as any[]) : (db.prepare(q).run(...b), []); return { toArray: () => rows }; } };
  for (const s of ROOM_SCHEMA) sql.exec(s);
  const msg = (seq: number, ts: number, author = "u1", ctx: unknown[] = []) =>
    db.prepare(`INSERT INTO messages (seq, id, client_id, author_id, author_login, author_avatar, body, ctx, ts) VALUES (?, ?, ?, ?, 'x', '', 'hello', ?, ?)`).run(seq, `m${seq}`, `c${seq}`, author, JSON.stringify(ctx), ts);
  const img = (id: string, uploader: string, ts: number) =>
    db.prepare(`INSERT INTO images (id, uploader, mime, w, h, size, data, ts) VALUES (?, ?, 'image/png', 1, 1, 3, x'010203', ?)`).run(id, uploader, ts);
  const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n as number;
  return { db, sql, msg, img, count };
}
const hex = (c: string) => c.repeat(32);

describe("pruneRoom", () => {
  let t: ReturnType<typeof open>;
  beforeEach(() => { t = open(); });

  it("removes messages and images older than the retention window, keeps newer ones", () => {
    t.msg(1, NOW - (LIMITS.retentionDays + 1) * DAY); t.msg(2, NOW - 1 * DAY);
    t.img(hex("a"), "u1", NOW - (LIMITS.retentionDays + 1) * DAY); t.img(hex("b"), "u1", NOW - DAY);
    pruneRoom(t.sql, NOW);
    expect(t.count("messages")).toBe(1);
    expect((t.db.prepare(`SELECT seq FROM messages`).get() as any).seq).toBe(2);
    expect(t.count("images")).toBe(1);
  });
  it("drops reactions whose message is gone", () => {
    t.msg(1, NOW - (LIMITS.retentionDays + 1) * DAY); t.msg(2, NOW);
    t.db.prepare(`INSERT INTO reactions VALUES (1, 'u1', '👍'), (2, 'u1', '👍')`).run();
    pruneRoom(t.sql, NOW);
    expect(t.count("reactions")).toBe(1);
  });
  it("caps the room at retentionMessages, newest kept", () => {
    const n = LIMITS.retentionMessages + 25;
    t.db.exec("BEGIN");
    for (let i = 1; i <= n; i++) t.msg(i, NOW - 1000);
    t.db.exec("COMMIT");
    pruneRoom(t.sql, NOW);
    expect(t.count("messages")).toBe(LIMITS.retentionMessages);
    expect((t.db.prepare(`SELECT MIN(seq) AS s FROM messages`).get() as any).s).toBe(n - LIMITS.retentionMessages + 1);
  });
  it("drops stale PR and CI bookkeeping after 60 days", () => {
    t.db.prepare(`INSERT INTO prs VALUES (1, 'a', ?), (2, 'b', ?)`).run(NOW - 61 * DAY, NOW - DAY);
    t.db.prepare(`INSERT INTO ci_state VALUES ('x', 'fail', ?), ('y', 'pass', ?)`).run(NOW - 61 * DAY, NOW);
    pruneRoom(t.sql, NOW);
    expect(t.count("prs")).toBe(1); expect(t.count("ci_state")).toBe(1);
  });
  it("is safe on an empty room", () => { pruneRoom(t.sql, NOW); expect(t.count("messages")).toBe(0); });
});

describe("deleteMessageImages", () => {
  it("removes the pictures a deleted message carried", () => {
    const t = open();
    t.img(hex("a"), "u1", NOW); t.img(hex("b"), "u1", NOW);
    t.msg(5, NOW, "u1", [{ kind: "image", id: hex("a") }]);
    deleteMessageImages(t.sql, 5, "u1");
    expect((t.db.prepare(`SELECT id FROM images`).all() as any[]).map((r) => r.id)).toEqual([hex("b")]);
  });
  it("never removes someone else's picture, even if a message references its id", () => {
    const t = open();
    t.img(hex("c"), "victim", NOW);
    t.msg(6, NOW, "mallory", [{ kind: "image", id: hex("c") }]);
    deleteMessageImages(t.sql, 6, "mallory");
    expect(t.count("images")).toBe(1);
  });
  it("ignores malformed context and ids", () => {
    const t = open();
    t.img(hex("d"), "u1", NOW);
    t.msg(7, NOW, "u1", [{ kind: "image", id: "../../x" }, { kind: "image", id: 5 }, null, "str"]);
    t.db.prepare(`INSERT INTO messages (seq, id, client_id, author_id, author_login, author_avatar, body, ctx, ts) VALUES (8, 'm8', 'c8', 'u1', 'x', '', '', 'not json', ?)`).run(NOW);
    expect(() => { deleteMessageImages(t.sql, 7, "u1"); deleteMessageImages(t.sql, 8, "u1"); deleteMessageImages(t.sql, 999, "u1"); }).not.toThrow();
    expect(t.count("images")).toBe(1);
  });
});
