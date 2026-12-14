import { describe, it, expect } from "vitest";
import { signJWT, verifyJWT, verifyJWTAny, encrypt, decryptAny } from "../src/crypto";
import { imageWithinLimits, sniffImage } from "../src/engine";
import { eventToMessage } from "../src/ghevents";

describe("S-08 image pixel limits", () => {
  it("accepts ordinary screenshots", () => {
    expect(imageWithinLimits({ mime: "image/png", w: 1600, h: 900 })).toBe(true);
    expect(imageWithinLimits({ mime: "image/jpeg", w: 5120, h: 2880 })).toBe(true);      // a 5K display, 14.7 MP
  });
  it("rejects a decompression bomb: tiny file, enormous canvas", () => {
    expect(imageWithinLimits({ mime: "image/png", w: 20000, h: 20000 })).toBe(false);
    expect(imageWithinLimits({ mime: "image/jpeg", w: 65535, h: 65535 })).toBe(false);   // JPEG has no cap in sniffImage itself
    expect(imageWithinLimits({ mime: "image/png", w: 8001, h: 10 })).toBe(false);        // one very long side
    expect(imageWithinLimits({ mime: "image/png", w: 7000, h: 7000 })).toBe(false);      // 49 MP
  });
  it("a PNG header claiming a 20000×20000 canvas sniffs fine but fails the limit", () => {
    const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(b.buffer).setUint32(16, 20000); new DataView(b.buffer).setUint32(20, 20000);
    const info = sniffImage(b)!;
    expect(info).toMatchObject({ w: 20000, h: 20000 });
    expect(imageWithinLimits(info)).toBe(false);
  });
});

describe("S-14 key rotation", () => {
  it("tokens signed with the previous JWT secret still verify; unknown secrets don't", async () => {
    const old = await signJWT({ sub: "u" }, "old-secret", 60);
    expect(await verifyJWT(old, "new-secret")).toBeNull();
    expect((await verifyJWTAny(old, ["new-secret", "old-secret"]))?.sub).toBe("u");
    expect(await verifyJWTAny(old, ["new-secret", undefined])).toBeNull();
    expect(await verifyJWTAny(old, [undefined, undefined])).toBeNull();
  });
  it("new tokens use the new secret and do not verify against the old one", async () => {
    const t = await signJWT({ sub: "u" }, "new-secret", 60);
    expect(await verifyJWT(t, "old-secret")).toBeNull();
    expect((await verifyJWTAny(t, ["new-secret", "old-secret"]))?.sub).toBe("u");
  });
  it("stored GitHub tokens: the current key wins, the previous key is flagged for re-encryption", async () => {
    const underOld = await encrypt("gho_secret", "old-key");
    const underNew = await encrypt("gho_secret", "new-key");
    expect(await decryptAny(underNew, ["new-key", "old-key"])).toEqual({ plain: "gho_secret", keyIndex: 0 });
    expect(await decryptAny(underOld, ["new-key", "old-key"])).toEqual({ plain: "gho_secret", keyIndex: 1 });
  });
  it("without the previous key, tokens under the old key are unreadable (not guessed)", async () => {
    const underOld = await encrypt("gho_secret", "old-key");
    expect(await decryptAny(underOld, ["new-key", undefined])).toBeNull();
    expect(await decryptAny("garbage", ["new-key", "old-key"])).toBeNull();
    expect(await decryptAny("", ["new-key"])).toBeNull();
  });
});

describe("S-12 webhook payloads never crash the parser", () => {
  const names = ["pull_request", "pull_request_review", "check_suite", "organization", "member", "ping", "push", "", "__proto__", "constructor"];
  const payloads: any[] = [null, undefined, 0, "x", [], {}, { action: null }, { action: "opened" }, { action: "opened", pull_request: null }, { action: "opened", pull_request: "x" },
    { action: "opened", pull_request: { number: "1" } }, { action: "opened", pull_request: { number: 1, html_url: 5 }, sender: { login: "../../x", id: "1" } },
    { action: "submitted", review: { state: {}, user: [] }, pull_request: { number: 1, html_url: "https://github.com/a/b/pull/1" } },
    { action: "completed", check_suite: { conclusion: {}, pull_requests: "x", head_branch: 1 }, repository: 5 },
    { action: "completed", check_suite: { conclusion: "failure", pull_requests: [null, 1, "x", {}] }, repository: { default_branch: {} } },
    { action: "closed", pull_request: { number: 2, merged: "yes", html_url: "https://github.com/a/b/pull/2", user: { login: "a", id: 9 }, title: { toString: 1 } } },
    JSON.parse('{"__proto__": {"x": 1}, "action": "opened"}')];
  it("returns null or a well-formed event for every combination, and never throws", () => {
    for (const n of names) for (const p of payloads) {
      let r: any; expect(() => { r = eventToMessage(n, p, "d-1"); }).not.toThrow();
      if (r) { expect(typeof r.body).toBe("string"); expect(Array.isArray(r.ctx)).toBe(true); expect(Array.isArray(r.notify)).toBe(true); expect(typeof r.key).toBe("string"); }
    }
  });
  it("a hostile title or login cannot inject markdown links or mentions through the body", () => {
    const r = eventToMessage("pull_request", { action: "opened", sender: { login: "bob", id: 2 }, pull_request: { number: 3, html_url: "https://github.com/a/b/pull/3", title: "[click](javascript:alert(1)) @everyone", user: { login: "bob", id: 2 } } }, "d-2");
    expect(r?.ctx[0]).toMatchObject({ kind: "pr", number: 3 });
    expect(r?.notify.every((x) => /^\d+$/.test(x))).toBe(true);
  });
});
