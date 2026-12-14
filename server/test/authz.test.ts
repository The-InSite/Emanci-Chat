import { describe, it, expect } from "vitest";
import { decideRepo, decideOrg, refineDenied, validOwner, validRepo } from "../src/authz";

const repo = (o: any) => ({ status: 200, body: { id: 42, full_name: "Acme/Api", private: true, permissions: { pull: true }, ...o } });

describe("decideRepo", () => {
  it("private: read access is enough", () => expect(decideRepo(repo({}))).toMatchObject({ ok: true, roomId: "repo:42", owner: "Acme", repo: "Api" }));
  it("private: no pull permission is denied", () => expect(decideRepo(repo({ permissions: { pull: false } }))).toEqual({ ok: false, code: "not_a_member" }));
  it("404 / 403 / 401 / malformed all look the same", () => {
    for (const status of [404, 403, 401, 500]) expect(decideRepo({ status })).toEqual({ ok: false, code: "not_a_member" });
    expect(decideRepo({ status: 200, body: {} })).toEqual({ ok: false, code: "not_a_member" });
  });
  it("public: read-only stranger denied by default, writer allowed", () => {
    expect(decideRepo(repo({ private: false }))).toMatchObject({ ok: false });
    expect(decideRepo(repo({ private: false, permissions: { pull: true, push: true } }))).toMatchObject({ ok: true });
  });
  it("public: org member allowed; min=pull allows readers", () => {
    expect(decideRepo(repo({ private: false }), { orgMember: true }).ok).toBe(true);
    expect(decideRepo(repo({ private: false }), { minPublic: "pull" }).ok).toBe(true);
  });
  it("room id is the numeric id so renames keep history", () => {
    expect(decideRepo(repo({ full_name: "Acme/Renamed" }))).toMatchObject({ roomId: "repo:42" });
  });
});

describe("decideOrg", () => {
  const org = { status: 200, body: { id: 7, login: "acme" } };
  it("active member ok", () => expect(decideOrg(org, { status: 200, body: { state: "active" } })).toMatchObject({ ok: true, roomId: "org:7" }));
  it("pending / non-member / missing org denied", () => {
    expect(decideOrg(org, { status: 200, body: { state: "pending" } }).ok).toBe(false);
    expect(decideOrg(org, { status: 404 }).ok).toBe(false);
    expect(decideOrg({ status: 404 }, { status: 200, body: { state: "active" } }).ok).toBe(false);
  });
});

describe("helpers", () => {
  it("refineDenied", () => {
    expect(refineDenied("Acme", ["other"])).toBe("app_not_installed");
    expect(refineDenied("Acme", ["acme"])).toBe("not_a_member");
  });
  it("owner/repo validation blocks path tricks", () => {
    expect(validOwner("acme")).toBe(true);
    expect(validOwner("../x")).toBe(false);
    expect(validRepo("my.repo-1")).toBe(true);
    for (const bad of ["..", ".", "a/b", "a b", "", "x".repeat(101)]) expect(validRepo(bad)).toBe(false);
  });
});
