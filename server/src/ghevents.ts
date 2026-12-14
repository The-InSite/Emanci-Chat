// GitHub webhook payload → a chat message for the repo's room. Pure: no network, no Cloudflare imports.
import type { Attachment } from "./engine";

export interface RoomEvent {
  body: string;
  ctx: Attachment[];
  /** GitHub user ids to @-notify (the room keeps only members). */
  notify: string[];
  /** Idempotency key: GitHub redeliveries and duplicate check suites collapse to one message. */
  key: string;
  /** Learn who authored a PR, so later CI events can notify them. */
  remember?: { pr: number; author: string };
  /** CI result for the "recovered" logic: failures always post, passes only after a failure. */
  ci?: { id: string; result: "fail" | "pass"; pr?: number };
}

const login = (u: any): string | null => (typeof u?.login === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(u.login) ? u.login : null);
const gid = (u: any): string | null => (Number.isInteger(u?.id) && u.id > 0 ? String(u.id) : null);

function prAttachment(pr: any): Attachment | null {
  if (!pr || !Number.isInteger(pr.number) || typeof pr.html_url !== "string") return null;
  return { kind: "pr", number: pr.number, url: pr.html_url, title: typeof pr.title === "string" ? pr.title.slice(0, 300) : undefined };
}

export function eventToMessage(name: string, p: any, delivery: string, defaultBranchOverride?: string): RoomEvent | null {
  if (!p || typeof p !== "object") return null;
  const actor = login(p.sender) ?? "someone";

  if (name === "pull_request") {
    const pr = p.pull_request; const att = prAttachment(pr); if (!att) return null;
    const author = gid(pr.user);
    const base = { ctx: [att], notify: [] as string[], key: `d:${delivery}`, remember: author ? { pr: pr.number, author } : undefined };
    switch (p.action) {
      case "opened": return { ...base, body: `${actor} opened ${pr.draft ? "a draft " : "a "}pull request` };
      case "reopened": return { ...base, body: `${actor} reopened a pull request` };
      case "ready_for_review": return { ...base, body: `${actor} marked a pull request ready for review` };
      case "closed": return { ...base, body: pr.merged ? `${actor} merged a pull request` : `${actor} closed a pull request` };
      case "review_requested": {
        const who = login(p.requested_reviewer);
        if (who) return { ...base, body: `${actor} requested a review from @${who}`, notify: [gid(p.requested_reviewer)!].filter(Boolean) };
        const team = typeof p.requested_team?.name === "string" ? p.requested_team.name.replace(/[^\w .-]/g, "").slice(0, 60) : null;
        return team ? { ...base, body: `${actor} requested a review from the ${team} team` } : null;
      }
      default: return null;
    }
  }

  if (name === "pull_request_review" && p.action === "submitted") {
    const att = prAttachment(p.pull_request); if (!att) return null;
    const state = String(p.review?.state ?? "").toLowerCase();
    const reviewer = login(p.review?.user) ?? actor;
    const author = gid(p.pull_request?.user);
    const notify = author && author !== gid(p.review?.user) ? [author] : [];
    if (state === "approved") return { body: `${reviewer} approved a pull request`, ctx: [att], notify, key: `d:${delivery}` };
    if (state === "changes_requested") return { body: `${reviewer} requested changes on a pull request`, ctx: [att], notify, key: `d:${delivery}` };
    return null;                                                     // plain review comments are too chatty
  }

  if (name === "check_suite" && p.action === "completed") {
    const cs = p.check_suite; const repoUrl = p.repository?.html_url;
    if (!cs || typeof cs.head_sha !== "string" || !/^[0-9a-f]{40}$/.test(cs.head_sha) || typeof repoUrl !== "string") return null;
    const result = cs.conclusion === "failure" || cs.conclusion === "timed_out" ? "fail" : cs.conclusion === "success" ? "pass" : null;
    if (!result) return null;                                        // neutral, skipped, cancelled, stale, action_required…
    const prNum = Array.isArray(cs.pull_requests) && Number.isInteger(cs.pull_requests[0]?.number) ? (cs.pull_requests[0].number as number) : undefined;
    const branch = typeof cs.head_branch === "string" ? cs.head_branch : "";
    const sha7 = cs.head_sha.slice(0, 7);
    const defaultBranch = defaultBranchOverride ?? p.repository?.default_branch;
    if (prNum !== undefined) {
      const att: Attachment = { kind: "pr", number: prNum, url: `${repoUrl}/pull/${prNum}` };
      return { body: result === "fail" ? "✗ Checks failed on a pull request" : "✓ Checks are passing again on a pull request", ctx: [att], notify: [],
        key: `ci:${result}:pr${prNum}:${cs.head_sha}`, ci: { id: `pr:${prNum}`, result, pr: prNum } };
    }
    if (branch && branch === defaultBranch && branch.length <= 200 && !/[\u0000-\u001F]/.test(branch)) {
      return { body: result === "fail" ? `✗ Checks failed on ${branch}` : `✓ Checks are passing again on ${branch}`, ctx: [{ kind: "branch", name: branch, sha7 }], notify: [],
        key: `ci:${result}:br:${branch}:${cs.head_sha}`, ci: { id: `br:${branch}`, result } };
    }
    return null;                                                     // checks on some other branch without a PR: not the room's business
  }
  return null;
}
