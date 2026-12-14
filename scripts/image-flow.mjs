// Runs the mod's real image pipeline (sips + curl) against a server: normalize → upload via signed URL → download via signed URL.
// Needs a dev server (DEV_AUTH=1): node scripts/image-flow.mjs [base-url]
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { normalizeImage, ImageStore, mimeOf } from "../mods/team-chat/images.js";

const BASE = process.argv[2] ?? "http://localhost:8787";
const sh = promisify(execFile);
const run = async (cmd, args) => { try { const r = await sh(cmd, args); return { code: 0, stdout: r.stdout }; } catch (e) { return { code: e.code ?? 1, stdout: e.stdout ?? "" }; } };
const post = (p, b, tok) => fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(b) }).then((r) => r.json());

const dir = await mkdtemp(`${tmpdir()}/imgflow-`);
// A real, large-ish screenshot-like PNG: a 3000x2000 BMP-ish gradient converted by sips.
const w = 3000, h = 2000; const bmp = Buffer.alloc(54 + w * h * 3);
bmp.write("BM"); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
for (let i = 54; i < bmp.length; i++) bmp[i] = (i * 7 + (i >> 9)) & 255;       // noisy, so PNG can't shrink it much
await writeFile(`${dir}/in.bmp`, bmp);

const norm = await normalizeImage(run, `${dir}/in.bmp`, `${dir}/staged`);
console.log("normalized:", norm);
assert.ok(!norm.error, "normalize failed: " + norm.error);
assert.ok(norm.size <= 1_450_000 && Math.max(norm.w, norm.h) <= 1600, "not shrunk enough");

const sess = await post("/auth/dev/login", { login: "imgtester" });
const room = { kind: "repo", owner: "acme", repo: "img-" + Date.now().toString(36) };
const { url: upUrl } = await post("/rooms/image-upload", room, sess.access);
const up = await run("curl", ["-fsS", "-m", "60", "-X", "POST", "-H", `Content-Type: ${mimeOf(norm.ext)}`, "--data-binary", `@${norm.file}`, upUrl]);
assert.equal(up.code, 0, "curl upload failed");
const meta = JSON.parse(up.stdout);
console.log("uploaded:", meta);
assert.equal(meta.w, norm.w); assert.equal(meta.h, norm.h); assert.equal(meta.mime, mimeOf(norm.ext));

const store = new ImageStore({ run, dir: `${dir}/cache`, rel: "cache", getUrl: async (t, id) => (await post("/rooms/image-url", { ...t, id }, sess.access)).url, onChange: () => {} });
const att = { id: meta.id, mime: meta.mime };
assert.equal(store.path(att, room), null);
await new Promise((r) => setTimeout(r, 1500));
assert.equal(store.path(att, room), `cache/${meta.id}.${norm.ext}`);
const got = await readFile(`${dir}/cache/${meta.id}.${norm.ext}`), sent = await readFile(norm.file);
assert.ok(got.equals(sent), "downloaded bytes differ from uploaded bytes");
console.log("round trip OK:", (await stat(`${dir}/cache/${meta.id}.${norm.ext}`)).size, "bytes");
