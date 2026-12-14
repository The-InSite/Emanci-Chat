// Room authorization against GitHub, with its short cache. Dependencies are injected so the whole
// decision path (not just the pure helpers in authz.ts) can be tested against fake GitHub responses.
import { decideOrg, decideRepo, refineDenied, type GhResp, type RoomGrant } from "./authz";

export const GRANT_TTL_MS = 60_000;

export interface AccessDeps {
  /** GET a GitHub API path with the USER's token. */
  gh(path: string, token: string): Promise<GhResp>;
  /** The user's GitHub token, or null when there is none (signed out / revoked). */
  tokenFor(userId: string): Promise<string | null>;
  now(): number;
  /** Set PUBLIC_REPO_MIN_PERMISSION=pull to let readers of public repos in. */
  minPublic?: string;
}

export function createAuthorizer(deps: AccessDeps) {
  const cache = new Map<string, { at: number; grant: RoomGrant }>();

  /**
   * @param fresh skip the cache. Use it wherever a decision grants NEW access (minting a socket ticket): a cached "allowed"
   *              must not let someone who was just removed straight back in. Cached answers are fine for read-only helpers.
   */
  return async function authorize(userId: string, kind: "repo" | "org", owner: string, repo?: string, opts: { fresh?: boolean } = {}): Promise<RoomGrant> {
    const key = `${userId}|${kind}|${owner}|${repo}`.toLowerCase();
    const hit = cache.get(key);
    if (!opts.fresh && hit && deps.now() - hit.at < GRANT_TTL_MS) return hit.grant;

    const token = await deps.tokenFor(userId);
    if (!token) { cache.delete(key); return { ok: false, code: "token_expired" }; }
    let grant: RoomGrant;
    if (kind === "org") {
      const [o, m] = await Promise.all([deps.gh(`/orgs/${owner}`, token), deps.gh(`/user/memberships/orgs/${owner}`, token)]);
      grant = decideOrg(o, m);
    } else {
      const r = await deps.gh(`/repos/${owner}/${repo}`, token);
      let orgMember: boolean | undefined;
      if (r.status === 200 && r.body?.private === false && r.body?.owner?.type === "Organization") {
        orgMember = (await deps.gh(`/user/memberships/orgs/${owner}`, token)).body?.state === "active";
      }
      grant = decideRepo(r, { orgMember, minPublic: deps.minPublic });
    }
    if (!grant.ok) {
      // Only say "app not installed" when the caller can see the org itself; otherwise keep the
      // generic answer so the existence of private repos is not leaked.
      const inst = await deps.gh(`/user/installations`, token);
      const logins: string[] = (inst.body?.installations ?? []).map((i: any) => String(i.account?.login ?? ""));
      if (inst.status === 200 && refineDenied(owner, logins) === "app_not_installed" && (await deps.gh(`/orgs/${owner}`, token)).status === 200) {
        grant = { ok: false, code: "app_not_installed" };
      }
    }
    cache.set(key, { at: deps.now(), grant });
    if (cache.size > 2000) cache.clear();
    return grant;
  };
}
