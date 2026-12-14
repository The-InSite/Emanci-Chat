import { describe, it, expect } from "vitest";
import { validateBody, validateAttachments, extractMentions, TokenBucket, UserLimiter, cleanText, prUrlMatchesRoom } from "../src/engine";

const room = { owner: "Herdr-App", repo: "herdr" };

describe("validateBody", () => {
  it("accepts and trims", () => expect(validateBody("  hi  ")).toEqual({ ok: true, value: "hi" }));
  it("rejects empty / whitespace / non-string", () => {
    expect(validateBody("   ")).toMatchObject({ ok: false, code: "empty_body" });
    expect(validateBody(5)).toMatchObject({ ok: false, code: "invalid_frame" });
  });
  it("enforces 4000 code points", () => {
    expect(validateBody("a".repeat(4000)).ok).toBe(true);
    expect(validateBody("a".repeat(4001))).toMatchObject({ ok: false, code: "body_too_long" });
    expect(validateBody("😀".repeat(4000)).ok).toBe(true); // counted in code points, not UTF-16 units
  });
  it("strips bidi overrides, zero-width and control chars but keeps newlines/tabs", () => {
    expect(cleanText("a\u202Eb\u200Bc\u0000d\te\nf")).toBe("abcd\te\nf");
  });
  it("normalizes to NFC and CRLF", () => expect(cleanText("e\u0301\r\nx")).toBe("\u00e9\nx"));
});

describe("attachments", () => {
  it("empty/undefined ok", () => expect(validateAttachments(undefined, room)).toEqual({ ok: true, value: [] }));
  it("max 3", () => {
    const a = { kind: "branch", name: "x" };
    expect(validateAttachments([a, a, a], room).ok).toBe(true);
    expect(validateAttachments([a, a, a, a], room).ok).toBe(false);
  });
  it("file_line rejects absolute, traversal and windows paths", () => {
    for (const path of ["/etc/passwd", "../x", "a/../b", "C:\\x", "a\\b", "a//b", "", "a/\u0000"]) {
      expect(validateAttachments([{ kind: "file_line", path, line: 1 }], room).ok, path).toBe(false);
    }
    expect(validateAttachments([{ kind: "file_line", path: "src/net/ws.js", line: 142, sha7: "9f3c2a1" }], room).ok).toBe(true);
  });
  it("file_line validates line numbers and snippet size", () => {
    expect(validateAttachments([{ kind: "file_line", path: "a", line: 0 }], room).ok).toBe(false);
    expect(validateAttachments([{ kind: "file_line", path: "a", line: 5, end_line: 4 }], room).ok).toBe(false);
    expect(validateAttachments([{ kind: "file_line", path: "a", line: 1, snippet: "x".repeat(2001) }], room).ok).toBe(false);
  });
  it("unknown kind rejected", () => expect(validateAttachments([{ kind: "html" }], room).ok).toBe(false));
});

describe("PR url must match the room", () => {
  it("accepts same repo (case-insensitive) and org-level rooms", () => {
    expect(prUrlMatchesRoom("https://github.com/herdr-app/HERDR/pull/412", 412, room)).toBe(true);
    expect(prUrlMatchesRoom("https://github.com/herdr-app/other/pull/9", 9, { owner: "herdr-app" })).toBe(true);
  });
  it("rejects look-alikes", () => {
    for (const [u, n] of [
      ["https://github.com/herdr-app/other/pull/412", 412],
      ["https://github.com.evil.com/herdr-app/herdr/pull/412", 412],
      ["http://github.com/herdr-app/herdr/pull/412", 412],
      ["https://user@github.com/herdr-app/herdr/pull/412", 412],
      ["https://github.com/herdr-app/herdr/pull/413", 412],
      ["https://github.com/herdr-app/herdr/issues/412", 412],
      ["javascript:alert(1)", 1], ["not a url", 1],
    ] as const) expect(prUrlMatchesRoom(u, n, room), u).toBe(false);
  });
});

describe("mentions", () => {
  const members = new Map([["ana", "1"], ["bo", "2"]]);
  it("finds members case-insensitively and dedupes", () => expect(extractMentions("hey @Ana and @ana, @bo!", members).sort()).toEqual(["1", "2"]));
  it("ignores unknown, emails, and mentions inside inline code", () => {
    expect(extractMentions("@nobody", members)).toEqual([]);
    expect(extractMentions("mail me at x@ana.com", members)).toEqual([]);
    expect(extractMentions("`@ana`", members)).toEqual([]);
  });
});

describe("rate limiting", () => {
  it("token bucket refills over time", () => {
    const b = new TokenBucket(2, 1, 0);
    expect(b.take(0)).toBe(0); expect(b.take(0)).toBe(0);
    expect(b.take(0)).toBe(1000);
    expect(b.take(1000)).toBe(0);
  });
  it("send: burst of 10 then limited, retryAfter reported", () => {
    const l = new UserLimiter();
    for (let i = 0; i < 10; i++) expect(l.check("send", 0).ok).toBe(true);
    const r = l.check("send", 0);
    expect(r).toMatchObject({ ok: false, abuse: false });
    expect((r as any).retryAfterMs).toBeGreaterThan(0);
  });
  it("flags abuse after 5 violations within a minute", () => {
    const l = new UserLimiter();
    for (let i = 0; i < 10; i++) l.check("send", 0);
    let last: any;
    for (let i = 0; i < 5; i++) last = l.check("send", 0);
    expect(last.abuse).toBe(true);
  });
  it("60/minute ceiling even when the bucket keeps refilling", () => {
    const l = new UserLimiter();
    let ok = 0;
    for (let s = 0; s < 60; s++) for (let k = 0; k < 2; k++) if (l.check("send", s * 1000).ok) ok++;
    expect(ok).toBeLessThanOrEqual(61);
  });
  it("third identical message within 30s is a duplicate", () => {
    const l = new UserLimiter();
    expect([l.isDuplicate("x", 0), l.isDuplicate("x", 1000), l.isDuplicate("x", 2000)]).toEqual([false, false, true]);
    expect(l.isDuplicate("x", 40_000)).toBe(false);
  });
});

import { mergeRoster } from "../src/engine";
describe("mergeRoster", () => {
  it("unions github and seen, marks on_herdr, sorts by recency then name", () => {
    const r = mergeRoster(
      [{ user_id: "1", login: "zed", avatar: "" }, { user_id: "2", login: "amy", avatar: "" }, { user_id: "3", login: "bob", avatar: "" }],
      [{ user_id: "2", login: "amy", avatar: "", last_seen: 500 }, { user_id: "9", login: "ext", avatar: "", last_seen: 900 }],
    );
    expect(r.map((x) => x.login)).toEqual(["ext", "amy", "bob", "zed"]);
    expect(r.find((x) => x.login === "amy")).toMatchObject({ on_herdr: true, last_seen: 500 });
    expect(r.find((x) => x.login === "zed")).toMatchObject({ on_herdr: false, last_seen: null });
  });
});

import { shapeProfile } from "../src/engine";
describe("shapeProfile", () => {
  it("keeps public fields, drops email, cleans text, forces https", () => {
    const p = shapeProfile({ id: 7, login: "amy", name: "Amy‮ Lee", bio: "  hi  ", email: "a@b.c", blog: "amy.dev", company: "", followers: 3, public_repos: 9, created_at: "2015-03-04T01:02:03Z", location: null },
      { last_seen: 42, on_herdr: true });
    expect(p).not.toHaveProperty("email");
    expect(p).toMatchObject({ user_id: "7", name: "Amy Lee", bio: "hi", company: null, location: null, blog: "https://amy.dev/", followers: 3, joined_github: "2015-03-04", html_url: "https://github.com/amy", last_seen: 42, on_herdr: true });
  });
  it("rejects non-https blog schemes", () => {
    expect(shapeProfile({ id: 1, login: "x", blog: "javascript:alert(1)" }, undefined).blog).toBeNull();
    expect(shapeProfile({ id: 1, login: "x", blog: "http://x.io" }, undefined).blog).toBeNull();
  });
});

import { sniffImage, parseStatus, shownStatus } from "../src/engine";
describe("sniffImage", () => {
  const png = (w: number, h: number) => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b[19] = w; b[23] = h; return b; };
  it("reads PNG dimensions", () => expect(sniffImage(png(12, 7))).toEqual({ mime: "image/png", w: 12, h: 7 }));
  it("reads JPEG dimensions after other segments", () => {
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x2c, 0x02, 0x58, 3, 0, 0, 0, 0]);
    expect(sniffImage(jpg)).toEqual({ mime: "image/jpeg", w: 600, h: 300 });
  });
  it("rejects everything else", () => {
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    expect(sniffImage(png(0, 5))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
  });
  it("validateAttachments keeps only the id of an image", () => {
    const r = validateAttachments([{ kind: "image", id: "a".repeat(32), w: 1, mime: "text/html" }], room);
    expect(r).toEqual({ ok: true, value: [{ kind: "image", id: "a".repeat(32) }] });
    expect(validateAttachments([{ kind: "image", id: "../x" }], room).ok).toBe(false);
  });
});
describe("status", () => {
  it("parseStatus defaults to active", () => { expect(parseStatus("busy")).toBe("busy"); expect(parseStatus("root")).toBe("active"); expect(parseStatus(undefined)).toBe("active"); });
  it("shownStatus: invisible hides; away/busy win when latest; else active beats idle", () => {
    expect(shownStatus([{ status: "invisible", presenceAt: 1 }])).toBeNull();
    expect(shownStatus([{ status: "invisible", presenceAt: 9 }, { status: "idle", presenceAt: 1 }])).toBe("idle");
    expect(shownStatus([{ status: "active", presenceAt: 1 }, { status: "busy", presenceAt: 2 }])).toBe("busy");
    expect(shownStatus([{ status: "busy", presenceAt: 1 }, { status: "active", presenceAt: 2 }])).toBe("active");
    expect(shownStatus([{ status: "idle", presenceAt: 1 }, { status: "active", presenceAt: 2 }])).toBe("active");
  });
});

import { replySnippet } from "../src/engine";
describe("replySnippet", () => {
  it("first non-empty line, trimmed and capped; deleted and image-only parents handled", () => {
    expect(replySnippet({ body: "\n  hello world\nsecond", ctx: "[]", deleted: 0 })).toBe("hello world");
    expect(replySnippet({ body: "x".repeat(150), ctx: "[]", deleted: 0 })).toBe("x".repeat(100) + "…");
    expect(replySnippet({ body: "anything", ctx: "[]", deleted: 1 })).toBe("message deleted");
    expect(replySnippet({ body: "", ctx: '[{"kind":"image","id":"a"}]', deleted: 0 })).toBe("📷 image");
    expect(replySnippet({ body: "", ctx: "[]", deleted: 0 })).toBe("");
  });
});
