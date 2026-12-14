import { describe, it, expect } from "vitest";
import { createAuthorizer, GRANT_TTL_MS } from "../src/access";
import type { GhResp } from "../src/authz";

type Role = "admin" | "write" | "read" | "none";
const perms = (r: Role) => ({ admin: r === "admin", maintain: r === "admin", push: r === "admin" || r === "write", triage: r !== "none", pull: r !== "none" });

/** A tiny fake GitHub: one org "Acme" with a private repo, a public repo, and per-user roles. */
function world(roles: Record<string, Record<string, Role>>, orgMembers: string[] = [], installed: string[] = ["Acme"], signedOut: string[] = []) {
  const calls: string[] = [];
  const repos: Record<string, { id: number; private: boolean }> = { "acme/secret": { id: 1, private: true }, "acme/open": { id: 2, private: false } };
  const gh = async (path: string, token: string): Promise<GhResp> => {
    calls.push(path);
    const user = token.replace("tok-", "");
    let m = path.match(/^\/repos\/([^/]+)\/([^/]+)$/);
    if (m) {
      const full = `${m[1]}/${m[2]}`.toLowerCase(); const r = repos[full]; const role = roles[user]?.[full] ?? "none";
      if (!r || (r.private && role === "none")) return { status: 404, body: { message: "Not Found" } };   // GitHub hides private repos
      return { status: 200, body: { id: r.id, private: r.private, full_name: full.replace("acme", "Acme"), owner: { type: "Organization" }, permissions: perms(role) } };
    }
    m = path.match(/^\/orgs\/([^/]+)$/);
    if (m) return m[1].toLowerCase() === "acme" ? { status: 200, body: { id: 7, login: "Acme" } } : { status: 404 };
    m = path.match(/^\/user\/memberships\/orgs\/([^/]+)$/);
    if (m) return orgMembers.includes(user) && m[1].toLowerCase() === "acme" ? { status: 200, body: { state: "active" } } : { status: 404 };
    if (path === "/user/installations") return { status: 200, body: { installations: installed.map((l) => ({ account: { login: l } })) } };
    return { status: 404 };
  };
  const tokenFor = async (id: string) => (signedOut.includes(id) ? null : `tok-${id}`);
  return { gh, tokenFor, calls, roles, orgMembers, signedOut, repos };
}
const make = (w: ReturnType<typeof world>, clock = { t: 1_000_000 }, minPublic?: string) =>
  ({ clock, authorize: createAuthorizer({ gh: w.gh, tokenFor: w.tokenFor, now: () => clock.t, minPublic }) });

describe("private repo × role", () => {
  const w = () => world({ owner: { "acme/secret": "admin" }, writer: { "acme/secret": "write" }, reader: { "acme/secret": "read" }, outsider: {} });
  for (const [who, allowed] of [["owner", true], ["writer", true], ["reader", true], ["outsider", false]] as const) {
    it(`${who}: ${allowed ? "joins" : "denied"}`, async () => {
      const g = await make(w()).authorize(who, "repo", "Acme", "secret", { fresh: true });
      expect(g.ok).toBe(allowed);
      if (g.ok) expect(g.roomId).toBe("repo:1");
    });
  }
  it("unknown user without a token is told to sign in again", async () => {
    const g = await make(world({}, [], ["Acme"], ["ghost"])).authorize("ghost", "repo", "Acme", "secret");
    expect(g).toEqual({ ok: false, code: "token_expired" });
  });
});

describe("public repo × role", () => {
  const w = () => world({ writer: { "acme/open": "write" }, reader: { "acme/open": "read" }, stranger: { "acme/open": "read" } }, ["member"]);
  it("writer joins; plain reader and stranger are denied by default", async () => {
    const a = make(w());
    expect((await a.authorize("writer", "repo", "Acme", "open")).ok).toBe(true);
    expect((await a.authorize("reader", "repo", "Acme", "open")).ok).toBe(false);
    expect((await a.authorize("stranger", "repo", "Acme", "open")).ok).toBe(false);
  });
  it("an active org member joins a public org repo", async () => expect((await make(w()).authorize("member", "repo", "Acme", "open")).ok).toBe(true));
  it("PUBLIC_REPO_MIN_PERMISSION=pull lets readers in", async () => expect((await make(w(), undefined, "pull").authorize("reader", "repo", "Acme", "open")).ok).toBe(true));
});

describe("org rooms", () => {
  const w = () => world({}, ["member"]);
  it("active member joins, non-member is denied", async () => {
    const a = make(w());
    expect(await a.authorize("member", "org", "Acme")).toMatchObject({ ok: true, roomId: "org:7" });
    expect((await a.authorize("nobody", "org", "Acme")).ok).toBe(false);
  });
});

describe("no leaks about private repos", () => {
  const w = () => world({ owner: { "acme/secret": "admin" } });
  it("denied-to-existing-private and does-not-exist give the identical answer", async () => {
    const a = make(w());
    const existing = await a.authorize("outsider", "repo", "Acme", "secret");
    const missing = await a.authorize("outsider", "repo", "Acme", "no-such-repo");
    expect(existing).toEqual(missing);
    expect(existing).toEqual({ ok: false, code: "not_a_member" });
  });
  it("owner not visible to the caller and app not installed there: same answer, not 'app_not_installed'", async () => {
    const g = await make(world({}, [], [])).authorize("outsider", "repo", "Hidden-Corp", "secret");
    expect(g).toEqual({ ok: false, code: "not_a_member" });
  });
  it("app not installed on a VISIBLE org is reported (a helpful message, no repo info)", async () => {
    const g = await make(world({}, [], [])).authorize("outsider", "repo", "Acme", "secret");
    expect(g).toEqual({ ok: false, code: "app_not_installed" });
  });
});

describe("removal takes effect", () => {
  it("a cached 'allowed' does not let a removed user mint a new ticket (fresh bypasses the cache)", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    expect((await a.authorize("dana", "repo", "Acme", "secret", { fresh: true })).ok).toBe(true);
    w.roles.dana = {};                                                      // removed from the repo on GitHub
    expect((await a.authorize("dana", "repo", "Acme", "secret")).ok).toBe(true);                    // cached read-only helpers may lag...
    expect((await a.authorize("dana", "repo", "Acme", "secret", { fresh: true })).ok).toBe(false);  // ...but ticket minting never does
  });
  it("the cache expires on its own after the TTL", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    await a.authorize("dana", "repo", "Acme", "secret");
    w.roles.dana = {};
    a.clock.t += GRANT_TTL_MS + 1;
    expect((await a.authorize("dana", "repo", "Acme", "secret")).ok).toBe(false);
  });
  it("a fresh denial replaces the cached allow for later cached calls too", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    await a.authorize("dana", "repo", "Acme", "secret");
    w.roles.dana = {};
    await a.authorize("dana", "repo", "Acme", "secret", { fresh: true });
    expect((await a.authorize("dana", "repo", "Acme", "secret")).ok).toBe(false);
  });
  it("signing out drops the cached allow", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    await a.authorize("dana", "repo", "Acme", "secret");
    w.signedOut.push("dana");
    expect(await a.authorize("dana", "repo", "Acme", "secret", { fresh: true })).toEqual({ ok: false, code: "token_expired" });
    expect(await a.authorize("dana", "repo", "Acme", "secret")).toEqual({ ok: false, code: "token_expired" });
  });
  it("one user's cached allow never answers for another user", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    await a.authorize("dana", "repo", "Acme", "secret");
    expect((await a.authorize("eve", "repo", "Acme", "secret")).ok).toBe(false);
  });
  it("names are matched case-insensitively and map to one room (rename-safe numeric id)", async () => {
    const w = world({ dana: { "acme/secret": "write" } });
    const a = make(w);
    const g1 = await a.authorize("dana", "repo", "ACME", "SECRET", { fresh: true });
    const g2 = await a.authorize("dana", "repo", "acme", "secret", { fresh: true });
    expect(g1.ok && g2.ok && g1.roomId === g2.roomId).toBe(true);
  });
});
