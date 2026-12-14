import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRemote, roomKey, detectRoom } from "../../mods/team-chat/remote.js";

const ok = (host, owner, repo) => ({ host, owner, repo });

test("parses scp-like, https, ssh, git urls", () => {
  assert.deepEqual(parseRemote("git@github.com:herdr-app/herdr.git"), ok("github.com", "herdr-app", "herdr"));
  assert.deepEqual(parseRemote("https://github.com/herdr-app/herdr"), ok("github.com", "herdr-app", "herdr"));
  assert.deepEqual(parseRemote("https://github.com/herdr-app/herdr.git/"), ok("github.com", "herdr-app", "herdr"));
  assert.deepEqual(parseRemote("ssh://git@github.com/herdr-app/herdr.git"), ok("github.com", "herdr-app", "herdr"));
  assert.deepEqual(parseRemote("ssh://git@github.com:22/herdr-app/herdr.git"), ok("github.com", "herdr-app", "herdr"));
  assert.deepEqual(parseRemote("git://github.com/a/b.git"), ok("github.com", "a", "b"));
});

test("keeps dots in repo names, strips only a trailing .git", () => {
  assert.deepEqual(parseRemote("git@github.com:o/my.repo.git"), ok("github.com", "o", "my.repo"));
  assert.deepEqual(parseRemote("https://github.com/o/.github"), ok("github.com", "o", ".github"));
});

test("credentials are dropped and never appear in the result", () => {
  const r = parseRemote("https://ghp_SECRET123@github.com/o/r.git");
  assert.deepEqual(r, ok("github.com", "o", "r"));
  assert.ok(!JSON.stringify(r).includes("SECRET"));
  assert.deepEqual(parseRemote("https://user:pw@github.com/o/r"), ok("github.com", "o", "r"));
});

test("host is lowercased; other hosts parse but are not github.com", () => {
  assert.equal(parseRemote("git@GitHub.com:o/r.git").host, "github.com");
  assert.equal(parseRemote("git@gitlab.com:o/r.git").host, "gitlab.com");
});

test("rejects garbage", () => {
  for (const bad of ["", "   ", null, undefined, "/local/path", "file:///x/y", "github.com", "https://github.com/onlyowner", "git@github.com:a/b/c/d"]) {
    assert.equal(parseRemote(bad), null, String(bad));
  }
});

test("roomKey lowercases", () => assert.equal(roomKey(ok("github.com", "Herdr-App", "Herdr")), "herdr-app/herdr"));

const fakeExec = (map) => async (_cmd, args) => {
  const hit = map[args.join(" ")];
  if (hit === "throw") throw new Error("boom");
  return hit ?? { code: 1, stdout: "", stderr: "" };
};
const out = (s) => ({ code: 0, stdout: s + "\n", stderr: "" });

test("detectRoom: ok via origin", async () => {
  const r = await detectRoom(fakeExec({ "rev-parse --is-inside-work-tree": out("true"), "remote get-url origin": out("git@github.com:a/b.git") }), "/x");
  assert.deepEqual(r, { status: "ok", remote: ok("github.com", "a", "b") });
});

test("detectRoom: falls back to first remote", async () => {
  const r = await detectRoom(fakeExec({ "rev-parse --is-inside-work-tree": out("true"), remote: out("up"), "remote get-url up": out("https://github.com/a/b") }), "/x");
  assert.equal(r.status, "ok");
});

test("detectRoom: not a repo / no remote / unsupported host", async () => {
  assert.equal((await detectRoom(fakeExec({ "rev-parse --is-inside-work-tree": "throw" }), "/x")).status, "not_a_repo");
  assert.equal((await detectRoom(fakeExec({}), "/x")).status, "not_a_repo");
  assert.equal((await detectRoom(fakeExec({ "rev-parse --is-inside-work-tree": out("true") }), "/x")).status, "no_remote");
  assert.equal((await detectRoom(fakeExec({ "rev-parse --is-inside-work-tree": out("true"), "remote get-url origin": out("git@gitlab.com:a/b.git") }), "/x")).status, "unsupported_host");
});
