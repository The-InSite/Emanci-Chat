import test from "node:test";
import assert from "node:assert/strict";
import { inviteTeammate, inviteOwner, PROJECT_URL } from "../../mods/team-chat/invite.js";

test("teammate invite names the repo and the project, and nothing else", () => {
  const m = inviteTeammate("acme", "payments-api");
  assert.match(m, /acme\/payments-api/);
  assert.ok(m.includes(PROJECT_URL));
  assert.ok(!/token|secret|http:\/\/(?!localhost)/i.test(m));
});
test("invites refuse values that aren't a valid owner/repo or a github.com install link", () => {
  assert.equal(inviteTeammate("acme; rm -rf", "x"), null);
  assert.equal(inviteTeammate("acme", "../x"), null);
  assert.equal(inviteTeammate(undefined, undefined), null);
  assert.equal(inviteOwner("acme", "https://evil.example/apps/x"), null);
  assert.equal(inviteOwner("-bad", "https://github.com/apps/emanci-chat/installations/new"), null);
  assert.equal(inviteOwner("acme", null), null);
});
test("owner note carries the install link and says what access the app needs", () => {
  const m = inviteOwner("acme", "https://github.com/apps/emanci-chat/installations/new");
  assert.match(m, /acme/);
  assert.match(m, /installations\/new/);
  assert.match(m, /read-only/);
});
