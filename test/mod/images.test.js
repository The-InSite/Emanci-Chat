import { test } from "node:test";
import assert from "node:assert/strict";
import { fit, parseSips, humanSize, normalizeImage, clipboardImage, ImageStore, extOf, mimeOf } from "../../mods/team-chat/images.js";

test("fit never enlarges and keeps aspect", () => {
  assert.deepEqual(fit(100, 50), { w: 100, h: 50 });
  assert.deepEqual(fit(720, 520), { w: 360, h: 260 });
  assert.deepEqual(fit(1000, 100), { w: 360, h: 36 });
  assert.deepEqual(fit(100, 1000), { w: 26, h: 260 });
  assert.deepEqual(fit(0, 0), { w: 360, h: 156 });
});
test("parseSips / humanSize / ext", () => {
  assert.deepEqual(parseSips("/x.png\n  pixelWidth: 640\n  pixelHeight: 480\n"), { w: 640, h: 480 });
  assert.equal(parseSips("nope"), null);
  assert.equal(humanSize(900), "900 B"); assert.equal(humanSize(2048), "2 KB"); assert.equal(humanSize(1572864), "1.5 MB");
  assert.equal(extOf("image/jpeg"), "jpg"); assert.equal(extOf("image/png"), "png"); assert.equal(mimeOf("jpg"), "image/jpeg");
});

const fakeRun = (sizes) => {                                   // sizes: bytes sips "produces" per attempt, in order
  const calls = []; let attempt = 0; let lastOut = null;
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "sips" && args[0] === "-g") return { code: 0, stdout: "  pixelWidth: 800\n  pixelHeight: 600\n" };
    if (cmd === "sips") { if (sizes[attempt] === null) { attempt++; return { code: 13, stdout: "" }; } lastOut = args[args.indexOf("--out") + 1]; attempt++; return { code: 0, stdout: "" }; }
    if (cmd === "stat") return { code: 0, stdout: String(sizes[attempt - 1]) };
    return { code: 0, stdout: "" };
  };
  return { run, calls };
};
test("normalizeImage keeps a small PNG as PNG", async () => {
  const { run } = fakeRun([300_000]);
  assert.deepEqual(await normalizeImage(run, "/in.png", "/out/a"), { file: "/out/a.png", ext: "png", size: 300_000, w: 800, h: 600 });
});
test("normalizeImage falls back to JPEG, shrinking until it fits", async () => {
  const { run, calls } = fakeRun([3_000_000, 2_000_000, 900_000]);
  const r = await normalizeImage(run, "/in.png", "/out/a");
  assert.equal(r.ext, "jpg"); assert.equal(r.size, 900_000);
  assert.equal(calls.filter((c) => c[0] === "sips" && c[1] !== "-g").length, 3);
  assert.ok(calls.some((c) => c[0] === "rm"));                  // oversized intermediates are deleted
});
test("normalizeImage reports non-images and hopeless sizes", async () => {
  assert.deepEqual(await normalizeImage(fakeRun([null]).run, "/in.txt", "/o"), { error: "not_an_image" });
  assert.deepEqual(await normalizeImage(fakeRun([9e6, 9e6, 9e6, 9e6]).run, "/in.png", "/o"), { error: "too_large" });
});

test("clipboardImage: PNG data, else a copied file, else nothing", async () => {
  const mk = (map) => async (cmd, args) => map(cmd, args);
  assert.deepEqual(await clipboardImage(mk((c) => (c === "stat" ? { code: 0, stdout: "123" } : { code: 0, stdout: "" })), "/t/x"), { file: "/t/x.png" });
  const fileCopy = mk((c, a) => (c === "osascript" && a[1].startsWith("POSIX path") ? { code: 0, stdout: "/Users/me/photo.heic\n" } : c === "osascript" ? { code: 1, stdout: "" } : { code: 0, stdout: "" }));
  assert.deepEqual(await clipboardImage(fileCopy, "/t/x"), { file: "/Users/me/photo.heic" });
  assert.deepEqual(await clipboardImage(mk(() => ({ code: 1, stdout: "" })), "/t/x"), { error: "no_image" });
});

test("ImageStore downloads via a signed URL once, rejects bad ids and non-https URLs", async () => {
  const calls = []; let changed = 0;
  const run = async (cmd, args) => { calls.push([cmd, ...args]); return { code: cmd === "test" ? 1 : 0, stdout: "" }; };
  const urls = []; const getUrl = async (t, id) => { urls.push([t, id]); return id.startsWith("b") ? "ftp://x" : "https://h/img/get?t=1"; };
  const s = new ImageStore({ run, dir: "/d", rel: "mods/team-chat/images", getUrl, onChange: () => changed++ });
  const good = { id: "a".repeat(32), mime: "image/png" }, bad = { id: "b".repeat(32), mime: "image/png" };
  assert.equal(s.path(good, { owner: "o" }), null); s.path(bad, {}); assert.equal(s.path({ id: "../x" }, {}), null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.path(good), `mods/team-chat/images/${"a".repeat(32)}.png`);
  assert.equal(s.path(bad), null);
  assert.equal(calls.filter((c) => c[0] === "curl").length, 1); assert.equal(changed, 1);
  assert.deepEqual(urls[0], [{ owner: "o" }, "a".repeat(32)]);
  s.markLocal({ id: "c".repeat(32), mime: "image/jpeg" }); assert.equal(s.path({ id: "c".repeat(32), mime: "image/jpeg" }), `mods/team-chat/images/${"c".repeat(32)}.jpg`);
});
