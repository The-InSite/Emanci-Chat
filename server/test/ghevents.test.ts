import { describe, it, expect } from "vitest";
import { eventToMessage } from "../src/ghevents";

const pr = { number: 42, html_url: "https://github.com/acme/api/pull/42", title: "Fix login race", user: { id: 7, login: "amy" }, draft: false, merged: false };
const sender = { login: "bob", id: 8 };
const sha = "a".repeat(40);

describe("eventToMessage: pull requests", () => {
  it("opened / draft / merged / closed", () => {
    expect(eventToMessage("pull_request", { action: "opened", pull_request: pr, sender }, "d1")).toMatchObject({ body: "bob opened a pull request", key: "d:d1", remember: { pr: 42, author: "7" }, ctx: [{ kind: "pr", number: 42, title: "Fix login race" }] });
    expect(eventToMessage("pull_request", { action: "opened", pull_request: { ...pr, draft: true }, sender }, "d")?.body).toBe("bob opened a draft pull request");
    expect(eventToMessage("pull_request", { action: "closed", pull_request: { ...pr, merged: true }, sender }, "d")?.body).toBe("bob merged a pull request");
    expect(eventToMessage("pull_request", { action: "closed", pull_request: pr, sender }, "d")?.body).toBe("bob closed a pull request");
  });
  it("review requested notifies the reviewer; teams don't notify", () => {
    const r = eventToMessage("pull_request", { action: "review_requested", pull_request: pr, sender, requested_reviewer: { id: 9, login: "cat" } }, "d")!;
    expect(r.body).toBe("bob requested a review from @cat"); expect(r.notify).toEqual(["9"]);
    const t = eventToMessage("pull_request", { action: "review_requested", pull_request: pr, sender, requested_team: { name: "Core <b>team</b>" } }, "d")!;
    expect(t.notify).toEqual([]); expect(t.body).toBe("bob requested a review from the Core bteamb team");
  });
  it("ignores other actions, junk and unsafe logins", () => {
    expect(eventToMessage("pull_request", { action: "labeled", pull_request: pr, sender }, "d")).toBeNull();
    expect(eventToMessage("pull_request", { action: "opened", pull_request: { number: "x" }, sender }, "d")).toBeNull();
    expect(eventToMessage("pull_request", null, "d")).toBeNull();
    expect(eventToMessage("pull_request", { action: "opened", pull_request: pr, sender: { login: "bob\n@everyone", id: 1 } }, "d")!.body).toBe("someone opened a pull request");
    expect(eventToMessage("issues", { action: "opened" }, "d")).toBeNull();
  });
});

describe("eventToMessage: reviews", () => {
  const ev = (state: string, reviewerId = 8) => eventToMessage("pull_request_review", { action: "submitted", pull_request: pr, review: { state, user: { id: reviewerId, login: "bob" } }, sender }, "d");
  it("approved and changes requested notify the PR author", () => {
    expect(ev("approved")).toMatchObject({ body: "bob approved a pull request", notify: ["7"] });
    expect(ev("CHANGES_REQUESTED")).toMatchObject({ body: "bob requested changes on a pull request", notify: ["7"] });
  });
  it("skips plain comments, and doesn't notify you about your own review", () => {
    expect(ev("commented")).toBeNull();
    expect(ev("approved", 7)!.notify).toEqual([]);
  });
});

describe("eventToMessage: checks", () => {
  const cs = (o: any) => ({ action: "completed", repository: { html_url: "https://github.com/acme/api", default_branch: "main" }, sender,
    check_suite: { conclusion: "failure", head_sha: sha, head_branch: "feat/x", pull_requests: [{ number: 42 }], ...o } });
  it("failure and success on a PR", () => {
    expect(eventToMessage("check_suite", cs({}), "d")).toMatchObject({ body: "✗ Checks failed on a pull request", key: `ci:fail:pr42:${sha}`, ci: { id: "pr:42", result: "fail", pr: 42 }, ctx: [{ kind: "pr", number: 42, url: "https://github.com/acme/api/pull/42" }] });
    expect(eventToMessage("check_suite", cs({ conclusion: "success" }), "d")).toMatchObject({ ci: { result: "pass" }, body: "✓ Checks are passing again on a pull request" });
    expect(eventToMessage("check_suite", cs({ conclusion: "timed_out" }), "d")!.ci!.result).toBe("fail");
  });
  it("default branch without a PR is reported; other branches and odd conclusions are not", () => {
    const main = eventToMessage("check_suite", cs({ pull_requests: [], head_branch: "main" }), "d")!;
    expect(main.body).toBe("✗ Checks failed on main"); expect(main.ctx[0]).toEqual({ kind: "branch", name: "main", sha7: "aaaaaaa" });
    expect(eventToMessage("check_suite", cs({ pull_requests: [], head_branch: "feat/x" }), "d")).toBeNull();
    for (const c of ["neutral", "skipped", "cancelled", "stale", "action_required", null]) expect(eventToMessage("check_suite", cs({ conclusion: c }), "d")).toBeNull();
    expect(eventToMessage("check_suite", { ...cs({}), action: "requested" }, "d")).toBeNull();
    expect(eventToMessage("check_suite", cs({ head_sha: "nothex" }), "d")).toBeNull();
  });
});
