import test from "node:test";
import assert from "node:assert/strict";
import { prepareMarkdown, stripUnsafeLinks } from "../../mods/team-chat/markdown.js";
import { plainTrackedFile } from "../../mods/team-chat/refs.js";

test("unsafe link targets lose their link, text stays", () => {
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "file:///etc/passwd", "data:text/html;base64,AAAA", "vscode://x", "../../etc/passwd", "/Users/x/.ssh/id_rsa", "//evil.com/x", "ssh://host", " javascript:alert(1)"]) {
    const out = stripUnsafeLinks(`click [here](${bad}) now`);
    assert.ok(!out.includes("](") && out.includes("here (link removed)"), `${bad} → ${out}`);
  }
});
test("safe links are untouched", () => {
  for (const ok of ["https://github.com/a/b/pull/1", "http://localhost:8787/x", "mailto:a@b.co", "<https://example.com/a b>"]) {
    const s = `see [x](${ok}) ok`;
    assert.equal(stripUnsafeLinks(s), s);
  }
});
test("reference definitions and autolinks with unsafe targets are neutralised", () => {
  assert.equal(stripUnsafeLinks("[x]: javascript:alert(1)\n[y]: https://ok.dev"), "\n[y]: https://ok.dev");
  assert.equal(stripUnsafeLinks("<file:///etc/passwd>"), "`file:///etc/passwd`");
  assert.equal(stripUnsafeLinks("<https://ok.dev>"), "<https://ok.dev>");
});
test("code spans and fences are never rewritten", () => {
  const md = "use `[a](javascript:x)` and\n```\n[b](file:///x)\n```";
  assert.equal(prepareMarkdown(md), md);
});
test("images stay neutralised and links still work together", () => {
  assert.match(prepareMarkdown("![t](https://evil.com/p.png) [ok](https://a.dev)"), /!\\\[t\]/);
  assert.match(prepareMarkdown("[ok](https://a.dev)"), /\[ok\]\(https:\/\/a\.dev\)/);
});
test("plainTrackedFile accepts regular files only (no symlinks, submodules, or junk)", () => {
  const sha = "a".repeat(40);
  assert.deepEqual(plainTrackedFile(`100644 ${sha} 0\tsrc/a.js\n`), { mode: "100644", path: "src/a.js" });
  assert.deepEqual(plainTrackedFile(`100755 ${sha} 0\tbin/run\n`), { mode: "100755", path: "bin/run" });
  assert.equal(plainTrackedFile(`120000 ${sha} 0\tnotes.txt\n`), null);   // symlink
  assert.equal(plainTrackedFile(`160000 ${sha} 0\tvendor/lib\n`), null);  // submodule
  assert.equal(plainTrackedFile(""), null);
  assert.equal(plainTrackedFile("garbage"), null);
});
