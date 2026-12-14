import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareMarkdown, linkRefs } from "../../mods/team-chat/markdown.js";

test("bolds mentions, not emails or code", () => {
  assert.equal(prepareMarkdown("hi @ana and @bo-x!"), "hi **@ana** and **@bo-x**!");
  assert.equal(prepareMarkdown("mail me@ana.com"), "mail me@ana.com");
  assert.equal(prepareMarkdown("run `@ana` ok"), "run `@ana` ok");
  assert.equal(prepareMarkdown("```\n@ana\n```\n@bo"), "```\n@ana\n```\n**@bo**");
});
test("neutralizes markdown images but keeps links", () => {
  assert.equal(prepareMarkdown("![x](http://t.example/p.png)"), "!\\[x](http://t.example/p.png)");
  assert.equal(prepareMarkdown("[x](https://a.b)"), "[x](https://a.b)");
});
test("links owner/repo#N", () => {
  assert.equal(linkRefs("see acme/api#12", "acme"), "see [acme/api#12](https://github.com/acme/api/pull/12)");
  assert.equal(linkRefs("see other/api#12", "acme"), "see other/api#12");
  assert.equal(linkRefs("`acme/api#12`", "acme"), "`acme/api#12`");
});
