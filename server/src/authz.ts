// Pure decisions about GitHub API responses. No network here, so every branch is testable.
import type { ErrorCode } from "./protocol";

export type RoomGrant =
  | { ok: true; roomId: string; kind: "repo" | "org"; owner: string; repo?: string; display: string; mod: boolean }
  | { ok: false; code: ErrorCode };

export interface GhResp { status: number; body?: any }

/**
 * @param repoResp  GET /repos/{owner}/{repo} made with the USER's token
 * @param orgMember whether the user is an active member of the owning org (only consulted for public org repos)
 */
export function decideRepo(repoResp: GhResp, opts: { orgMember?: boolean; minPublic?: string } = {}): RoomGrant {
  const b = repoResp.body;
  // 401/403/404 all collapse to one answer so private repo existence is never leaked.
  if (repoResp.status !== 200 || !b || typeof b.id !== "number") return { ok: false, code: "not_a_member" };
  const p = b.permissions ?? {};
  const canRead = p.pull === true || p.push === true || p.admin === true;
  const canWrite = p.push === true || p.maintain === true || p.admin === true;
  let allowed: boolean;
  if (b.private === true) allowed = canRead;
  else allowed = canWrite || opts.orgMember === true || (opts.minPublic === "pull" && canRead);
  if (!allowed) return { ok: false, code: "not_a_member" };
  const [owner, repo] = String(b.full_name).split("/");
  // Moderators are people GitHub itself calls maintainers or admins of the repo.
  return { ok: true, roomId: `repo:${b.id}`, kind: "repo", owner, repo, display: b.full_name, mod: p.admin === true || p.maintain === true };
}

/** @param orgResp GET /orgs/{org}; @param memResp GET /user/memberships/orgs/{org} (user token) */
export function decideOrg(orgResp: GhResp, memResp: GhResp): RoomGrant {
  const o = orgResp.body;
  if (orgResp.status !== 200 || !o || typeof o.id !== "number") return { ok: false, code: "not_a_member" };
  if (memResp.status !== 200 || memResp.body?.state !== "active") return { ok: false, code: "not_a_member" };
  return { ok: true, roomId: `org:${o.id}`, kind: "org", owner: o.login, display: o.login, mod: memResp.body?.role === "admin" };
}

/** Distinguish "App not installed on this owner" from "not a member" for a friendlier message. */
export function refineDenied(owner: string, installationLogins: string[]): "app_not_installed" | "not_a_member" {
  return installationLogins.some((l) => l.toLowerCase() === owner.toLowerCase()) ? "not_a_member" : "app_not_installed";
}

export const validOwner = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(s);
export const validRepo = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(s) && s !== "." && s !== "..";
