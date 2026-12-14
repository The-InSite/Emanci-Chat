import test from "node:test";
import assert from "node:assert/strict";
import { SIZES, sizeKey, nearestSize, withDock, hasDock, DOCK_ID } from "../../mods/team-chat/dock.js";

const tree = () => ({ id: "root", type: "row", children: [{ id: "work", type: "column", children: [{ id: "sheet", type: "row", children: [{ id: "main", type: "block" }, { id: "panel", type: "column", size: { px: 368 } }] }] }] });

test("sizeKey falls back to normal", () => { assert.equal(sizeKey("large"), "large"); assert.equal(sizeKey("huge"), "normal"); assert.equal(sizeKey(null), "normal"); });

test("nearestSize notices a stale window size", () => {
  assert.deepEqual(nearestSize(780, 560), { key: "normal", exact: true });
  assert.deepEqual(nearestSize(960, 640), { key: "large", exact: true });
  assert.deepEqual(nearestSize(600, 420), { key: "compact", exact: false });
});

test("withDock adds one block to sheet, leaves the input alone, and is idempotent", () => {
  const t = tree(); const before = JSON.stringify(t);
  const d = withDock(t, 420);
  assert.equal(JSON.stringify(t), before);
  const sheet = d.children[0].children[0];
  assert.deepEqual(sheet.children.map((c) => c.id), ["main", "panel", DOCK_ID]);
  assert.deepEqual(sheet.children[2], { id: DOCK_ID, type: "block", size: { px: 420 }, content: { mod: "team-chat" } });
  assert.ok(hasDock(d)); assert.ok(!hasDock(t));
  assert.equal(JSON.stringify(withDock(d)), JSON.stringify(d));
});

test("withDock refuses a layout without a sheet", () => {
  assert.equal(withDock({ id: "root", type: "row", children: [] }), null);
  assert.equal(withDock(null), null);
});

test("presets are ordered small to large", () => {
  const w = Object.values(SIZES).map((s) => s.window[0]); const d = Object.values(SIZES).map((s) => s.dock);
  assert.deepEqual(w, [...w].sort((a, b) => a - b)); assert.deepEqual(d, [...d].sort((a, b) => a - b));
});

