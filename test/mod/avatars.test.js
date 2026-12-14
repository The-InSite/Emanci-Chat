import { test } from "node:test";
import assert from "node:assert/strict";
import { avatarKey, avatarFetchUrl, AvatarCache } from "../../mods/team-chat/avatars.js";

test("avatarKey accepts only GitHub avatar URLs with a numeric id", () => {
  assert.equal(avatarKey("https://avatars.githubusercontent.com/u/12345?v=4"), "12345");
  assert.equal(avatarKey("https://avatars.githubusercontent.com/u/12345"), "12345");
  for (const bad of ["", null, undefined, "http://avatars.githubusercontent.com/u/1", "https://evil.com/u/1", "https://avatars.githubusercontent.com/u/../../x", "https://avatars.githubusercontent.com/u/1a", "https://avatars.githubusercontent.com.evil.com/u/1"])
    assert.equal(avatarKey(bad), null, String(bad));
  assert.equal(avatarFetchUrl("9"), "https://avatars.githubusercontent.com/u/9?s=96&v=4");
});

test("AvatarCache downloads once, serves the path afterwards, caps concurrency, survives failures", async () => {
  const calls = []; let live = 0, peak = 0; let changed = 0;
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]); live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--;
    if (cmd === "test") return { code: 1 };
    if (cmd === "curl" && args.at(-1).includes("/u/13?")) return { code: 22 };
    return { code: 0 };
  };
  const c = new AvatarCache({ run, dir: "/h/mods/team-chat/avatars", rel: "mods/team-chat/avatars", onChange: () => changed++, max: 2 });
  const urls = [1, 2, 3, 13].map((n) => `https://avatars.githubusercontent.com/u/${n}?v=4`);
  assert.equal(c.path(urls[0]), null);              // not there yet
  urls.slice(1).forEach((u) => c.path(u));
  assert.equal(c.path("https://example.com/x.png"), null);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(c.path(urls[0]), "mods/team-chat/avatars/1.png");
  assert.equal(c.path(urls[3]), null);              // failed: shown as letters, not retried in a loop
  assert.equal(calls.filter((x) => x[0] === "curl").length, 4);
  assert.ok(peak <= 2, `peak ${peak}`);
  assert.equal(changed, 3);
});
