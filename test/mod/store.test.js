import test from "node:test";
import assert from "node:assert/strict";
import { SharedStore } from "../../mods/team-chat/store.js";

const disk = (initial = null) => {
  const d = { text: initial, writes: 0, failNext: 0 };
  return { d, read: async () => d.text, write: async (_p, text, expected) => { if (d.failNext > 0) { d.failNext--; d.text = JSON.stringify({ ...JSON.parse(d.text ?? "{}"), other: "x" }); throw new Error("stale"); } if (expected !== d.text) throw new Error("stale"); d.text = text; d.writes++; } };
};

test("load, get, set, remove persist through the file", async () => {
  const { d, read, write } = disk(JSON.stringify({ a: "1", junk: 5 }));
  const s = new SharedStore({ path: "p", read, write }); await s.load();
  assert.equal(s.getItem("a"), "1"); assert.equal(s.getItem("junk"), null); assert.equal(s.getItem("nope"), null);
  s.setItem("b", { x: 1 }); s.setItem("n", 7); await s.flush();
  assert.deepEqual(JSON.parse(d.text), { a: "1", junk: 5, b: "[object Object]", n: "7" });
  s.removeItem("a"); await s.flush(); assert.equal(JSON.parse(d.text).a, undefined);
});

test("two copies see each other's keys and don't clobber them", async () => {
  const { d, read, write } = disk(null);
  const a = new SharedStore({ path: "p", read, write }), b = new SharedStore({ path: "p", read, write });
  await a.load(); await b.load();
  a.setItem("session", "S1"); await a.flush();
  b.setItem("size", "large"); await b.flush();
  assert.deepEqual(JSON.parse(d.text), { session: "S1", size: "large" });
  const c = new SharedStore({ path: "p", read, write }); await c.load(); assert.equal(c.getItem("session"), "S1");
});

test("a write that loses a race is retried against the fresh file", async () => {
  const { d, read, write } = disk("{}"); d.failNext = 2;
  const s = new SharedStore({ path: "p", read, write }); await s.load();
  s.setItem("k", "v"); await s.flush();
  assert.equal(JSON.parse(d.text).k, "v"); assert.equal(JSON.parse(d.text).other, "x");
});

test("corrupt or missing files are treated as empty; read errors don't throw", async () => {
  const s = new SharedStore({ path: "p", read: async () => "{not json", write: async () => {} }); await s.load(); assert.equal(s.getItem("a"), null);
  const t = new SharedStore({ path: "p", read: async () => { throw new Error("x"); }, write: async () => {} }); await t.load(); assert.equal(t.getItem("a"), null);
});

test("a value set before load finishes is not overwritten by the file", async () => {
  const { read, write } = disk(JSON.stringify({ k: "old" }));
  const s = new SharedStore({ path: "p", read, write }); s.setItem("k", "new"); await s.load(); assert.equal(s.getItem("k"), "new");
});
