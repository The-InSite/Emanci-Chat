import { describe, it, expect } from "vitest";
import { signJWT, verifyJWT, encrypt, decrypt, hmacSha256Hex, timingSafeEqual, b64u, unb64u } from "../src/crypto";

describe("jwt", () => {
  it("round-trips", async () => {
    const t = await signJWT({ sub: "1" }, "s3cret", 60);
    expect(await verifyJWT(t, "s3cret")).toMatchObject({ sub: "1" });
  });
  it("rejects wrong secret, tampering, expiry, alg=none", async () => {
    const t = await signJWT({ sub: "1" }, "a", 60, 1_000_000);
    expect(await verifyJWT(t, "b", 1_000_000)).toBeNull();
    const [h, p, s] = t.split(".");
    const forged = b64u(new TextEncoder().encode(JSON.stringify({ sub: "2", exp: 9999999999 })));
    expect(await verifyJWT(`${h}.${forged}.${s}`, "a", 1_000_000)).toBeNull();
    expect(await verifyJWT(t, "a", 1_000_000 + 61_000)).toBeNull();
    const none = b64u(new TextEncoder().encode(JSON.stringify({ alg: "none" })));
    expect(await verifyJWT(`${none}.${p}.`, "a", 1_000_000)).toBeNull();
    expect(await verifyJWT("garbage", "a")).toBeNull();
  });
});

describe("aes-gcm", () => {
  it("round-trips and fails with the wrong key / tampering", async () => {
    const blob = await encrypt("gho_token", "k1");
    expect(await decrypt(blob, "k1")).toBe("gho_token");
    expect(await decrypt(blob, "k2")).toBeNull();
    expect(await decrypt(blob.slice(0, -2) + "AA", "k1")).toBeNull();
    expect(blob).not.toContain("gho_token");
  });
  it("uses a fresh IV each time", async () => expect(await encrypt("x", "k")).not.toBe(await encrypt("x", "k")));
});

describe("misc", () => {
  it("hmac matches GitHub's documented sha256 example", async () => {
    // From GitHub docs: secret "It's a Secret to Everybody", payload "Hello, World!"
    expect(await hmacSha256Hex("It's a Secret to Everybody", "Hello, World!")).toBe("757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17");
  });
  it("timingSafeEqual + b64u", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "ab")).toBe(false);
    expect([...unb64u(b64u(new Uint8Array([251, 255, 0, 1])))]).toEqual([251, 255, 0, 1]);
  });
});
